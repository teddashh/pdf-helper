"use strict";

// Upload intake for the document toolbox.
//
// Following the house pattern, a file arrives as a raw request body (one file
// per request, no multipart parser) and its type is decided from the *bytes*,
// never from the client's Content-Type or the filename. The filename is only
// used for display and to pick between the ZIP-based Office formats, and is
// sanitized before it is ever written down.
//
// Uploads are staged per account under data/doctools/uploads/<owner-hash>/ and
// swept on a TTL: this is a scratch area for in-flight jobs, not storage.

const { isUtf8 } = require("node:buffer");
const crypto = require("crypto");
const fs = require("fs");
const { pipeline } = require("node:stream/promises");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_DIR = path.join(ROOT, "data", "doctools", "uploads");
const UPLOAD_TTL_MS = Number(process.env.DOCTOOLS_UPLOAD_TTL_MS || 12 * 60 * 60 * 1000);
// Display names later seed worker output names. Keep enough byte headroom for
// suffixes such as "_searchable.pdf" under the filesystem's 255-byte basename
// ceiling; counting JavaScript code units can both exceed it and split emoji.
const MAX_NAME_BYTES = 200;
const SAFE_ID_RE = /^[a-f0-9]{32}$/;

// Extensions we accept for the container formats that share a magic number.
const OOXML_BY_EXT = {
  docx: "docx",
  xlsx: "xlsx",
  pptx: "pptx",
  docm: "docx",
  xlsm: "xlsx",
  pptm: "pptx",
};
const ODF_BY_MIME = {
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.oasis.opendocument.presentation": "odp",
};
const TEXT_EXTENSIONS = new Set(["txt", "csv", "md", "json", "xml"]);
const OLE_EXTENSIONS = new Set(["doc", "xls", "ppt"]);

class UploadError extends Error {
  constructor(message, statusCode = 400, code = "bad_upload") {
    super(message);
    this.name = "UploadError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function startsWith(buf, bytes) {
  if (buf.length < bytes.length) return false;
  return bytes.every((b, i) => buf[i] === b);
}

// An ODF package stores an uncompressed "mimetype" entry as its first member, so
// the media type sits at a fixed offset and can be read without unzipping.
function odfKind(buf) {
  if (buf.length < 70) return null;
  if (buf.toString("latin1", 30, 38) !== "mimetype") return null;
  const mime = buf.toString("latin1", 38, 100).match(/^[a-z.\-+/]+/);
  return mime && Object.hasOwn(ODF_BY_MIME, mime[0]) ? ODF_BY_MIME[mime[0]] : null;
}

// Decide a file's kind from its leading bytes. `name` only breaks ties between
// formats that are indistinguishable by magic (the OOXML family) — it can never
// promote a file to a type its bytes contradict.
function sniff(buf, name = "") {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  const ext = String(name).toLowerCase().split(".").pop();

  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46])) return "pdf"; // %PDF
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return "jpg";
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return "gif";
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) return "tif";
  if (startsWith(buf, [0x42, 0x4d])) return "bmp";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    return "webp";
  }
  if (startsWith(buf, [0x7b, 0x5c, 0x72, 0x74, 0x66])) return "rtf"; // {\rtf
  // OLE2 compound file: legacy .doc/.xls/.ppt. Which one needs the directory
  // stream, so the extension decides and the worker rejects a mismatch.
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return OLE_EXTENSIONS.has(ext) ? ext : "ole";
  }
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) {
    return odfKind(buf) || (Object.hasOwn(OOXML_BY_EXT, ext) ? OOXML_BY_EXT[ext] : "zip");
  }
  // Sampling a prefix can cut through a UTF-8 character or miss a binary tail.
  if (TEXT_EXTENSIONS.has(ext) && !buf.includes(0) && isUtf8(buf)) return ext;
  return null;
}

// Keep a recognizable display name without letting it reach the filesystem:
// path separators, control characters and leading dots are all removed.
function utf8Prefix(value, maxBytes) {
  let result = "";
  let used = 0;
  for (const character of value) {
    const bytes = Buffer.byteLength(character, "utf8");
    if (used + bytes > maxBytes) break;
    result += character;
    used += bytes;
  }
  return result;
}

function boundedName(value, maxBytes) {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const extension = path.extname(value);
  const extensionBytes = Buffer.byteLength(extension, "utf8");
  if (!extension || extensionBytes >= maxBytes) return utf8Prefix(value, maxBytes);
  return utf8Prefix(value.slice(0, -extension.length), maxBytes - extensionBytes) + extension;
}

function safeName(name, kind) {
  const base = path
    .basename(String(name || ""))
    .replace(/\p{Cc}/gu, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (base) return boundedName(base, MAX_NAME_BYTES);
  return `upload.${kind}`;
}

// Accounts are directories, so the account name must not be one. Hashing gives a
// fixed-length, path-safe key and keeps the UPN out of the filesystem.
function ownerKey(owner) {
  if (!owner) throw new UploadError("sign-in required", 401, "no_owner");
  return crypto.createHash("sha256").update(String(owner).toLowerCase()).digest("hex").slice(0, 32);
}

// Acquire ownership before writing so cleanup cannot unlink someone else's file.
function writeNew(file, data) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    fs.rmSync(file, { force: true });
    throw error;
  }
}

class UploadStore {
  constructor({ directory = DEFAULT_DIR, ttlMs = UPLOAD_TTL_MS } = {}) {
    this.directory = directory;
    this.ttlMs = ttlMs;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  #ownerDir(owner) {
    return path.join(this.directory, ownerKey(owner));
  }

  // Store `buf` for `owner`. Returns a handle the caller passes to a job.
  put(owner, buf, name) {
    const dir = this.#ownerDir(owner);
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      throw new UploadError("no file data received");
    }
    const kind = sniff(buf, name);
    if (!kind || kind === "ole" || kind === "zip") {
      throw new UploadError("that file type is not supported", 415, "unsupported_type");
    }
    const file = this.#reserve(dir, name, kind, buf.length);
    writeNew(path.join(dir, file.id + ".bin"), buf);
    return this.#publish(dir, file);
  }

  #reserve(dir, name, kind, bytes) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return { id: crypto.randomBytes(16).toString("hex"), name: safeName(name, kind), kind, bytes };
  }

  // Publish metadata last, so a partial copy can never be read by a worker.
  #publish(dir, file) {
    try {
      writeNew(path.join(dir, file.id + ".json"), JSON.stringify({ ...file, at: Date.now() }));
    } catch (error) {
      fs.rmSync(path.join(dir, file.id + ".bin"), { force: true });
      throw error;
    }
    return file;
  }

  // Result retention is independent of upload retention. Stream into a fresh
  // owner-scoped input without allocating a whole PDF or extending its job TTL.
  async stagePdf(owner, source, name, limit, kind = "pdf") {
    const dir = this.#ownerDir(owner);
    const handle = await fs.promises.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new UploadError("no such file", 404);
      if (info.size > limit) throw new UploadError("this result exceeds the upload limit", 413);
      const expected = kind === "png" ? Buffer.from("89504e470d0a1a0a","hex") : Buffer.from("%PDF-");
      const head = Buffer.alloc(expected.length);
      await handle.read(head, 0, head.length, 0);
      if (!head.equals(expected)) throw new UploadError("expected a " + kind.toUpperCase() + " result", 415);
      const file = this.#reserve(dir, name, kind, info.size);
      const binary = path.join(dir, file.id + ".bin");
      const target = fs.createWriteStream(binary, { flags: "wx", mode: 0o600 });
      let owned = false;
      target.once("open", () => { owned = true; });
      try {
        await pipeline(handle.createReadStream({ start: 0, end: info.size - 1 }), target);
        if (target.bytesWritten !== info.size) throw new UploadError("incomplete result", 410);
      } catch (err) {
        if (owned) fs.rmSync(binary, { force: true });
        throw err;
      }
      return this.#publish(dir, file);
    } finally {
      await handle.close();
    }
  }

  // Resolve an upload id for `owner`. Ids are opaque and scoped to the account,
  // so another user's id is simply "not found".
  get(owner, id) {
    if (typeof id !== "string" || !SAFE_ID_RE.test(id)) throw new UploadError("no such upload", 404, "not_found");
    const dir = this.#ownerDir(owner);
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"));
    } catch {
      throw new UploadError("no such upload", 404, "not_found");
    }
    const file = path.join(dir, `${id}.bin`);
    if (!fs.existsSync(file)) throw new UploadError("no such upload", 404, "not_found");
    return { ...meta, path: file };
  }

  remove(owner, id) {
    if (typeof id !== "string" || !SAFE_ID_RE.test(id)) return false;
    const dir = this.#ownerDir(owner);
    let removed = false;
    for (const suffix of [".bin", ".json"]) {
      try {
        fs.unlinkSync(path.join(dir, id + suffix));
        removed = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return removed;
  }

  // Delete staged files past their TTL across all accounts.
  sweep(now = Date.now(), activeInputs = []) {
    const protectedFiles = new Set();
    for (const { owner, uploadIds } of activeInputs) {
      const key = ownerKey(owner);
      for (const id of uploadIds) protectedFiles.add(key + "/" + id);
    }
    let removed = 0;
    for (const owner of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!owner.isDirectory() || !SAFE_ID_RE.test(owner.name)) continue;
      const dir = path.join(this.directory, owner.name);
      const files = new Set(fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile()).map(entry => entry.name));
      for (const name of files) {
        const match = /^([a-f0-9]{32})\.(bin|json)$/.exec(name);
        if (!match) continue;
        const [, id, kind] = match;
        if (protectedFiles.has(owner.name + "/" + id)) continue;
        // Age a pair by the binary. A lone metadata row can expire on its own.
        if (kind === "json" && files.has(id + ".bin")) continue;
        const full = path.join(dir, name);
        const info = fs.lstatSync(full, { throwIfNoEntry: false });
        if (!info?.isFile() || now - info.mtimeMs < this.ttlMs) continue;
        fs.rmSync(full, { force: true });
        if (kind === "bin" && files.has(id + ".json")) {
          fs.rmSync(path.join(dir, id + ".json"), { force: true });
        }
        removed++;
      }
    }
    return removed;
  }
}

module.exports = { UploadStore, UploadError, sniff, safeName };
