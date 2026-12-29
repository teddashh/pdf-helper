// Use the same four local fonts, canvas size and character cells as _marks.py.
const faces = new Map([
  ["wenkai", "LXGWWenKaiTC-Medium.ttf"],
  ["chenyu", "ChenYuluoyan-2.0-Thin.ttf"],
  ["mashan", "MaShanZheng-Regular.ttf"],
  ["zhimang", "ZhiMangXing-Regular.ttf"]
]);
const loaded = new Map();

// A canvas silently substitutes other fonts, even when FontFace.load succeeds.
// Check the selected TTF's Unicode mapping first. The bundled fonts have a
// Windows format 12 subtable (full Unicode) or format 4 (BMP only).
function coverage(buffer) {
  let view = new DataView(buffer);
  const u16 = offset => view.getUint16(offset);
  const u32 = offset => view.getUint32(offset);
  // Only retain the small mapping table after FontFace has loaded.
  let mapSize = 0;
  for (let i = 0; i < u16(4); i++) {
    const entry = 12 + 16 * i;
    if (u32(entry) !== 0x636d6170) continue;
    const offset = u32(entry + 8);
    mapSize = u32(entry + 12);
    view = new DataView(buffer.slice(offset, offset + mapSize));
    break;
  }
  if (!mapSize) throw Error("cmap");
  let bmp = 0;
  for (let i = 0; i < u16(2); i++) {
    const entry = 4 + 8 * i;
    if (u16(entry) !== 3) continue;
    const map = u32(entry + 4);
    if (u16(entry + 2) === 10 && u16(map) === 12) {
      return code => {
        let low = 0, high = u32(map + 12);
        while (low < high) {
          const mid = (low + high) >> 1;
          const group = map + 16 + 12 * mid;
          if (code < u32(group)) high = mid;
          else if (code > u32(group + 4)) low = mid + 1;
          else return u32(group + 8) + code - u32(group) !== 0;
        }
        return false;
      };
    }
    if (u16(entry + 2) === 1 && u16(map) === 4) bmp = map;
  }
  if (!bmp) throw Error("cmap");
  const span = u16(bmp + 6);
  return code => {
    if (code >= 0xffff) return false;
    let low = 0, high = span / 2;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (u16(bmp + 14 + mid * 2) < code) low = mid + 1;
      else high = mid;
    }
    const entry = bmp + 16 + span + low * 2;
    const start = u16(entry);
    if (code < start) return false;
    const offset = entry + span * 2;
    const glyph = u16(offset) ? u16(offset + u16(offset) + 2 * (code - start)) : code;
    return glyph !== 0 && ((glyph + u16(entry + span)) & 0xffff) !== 0;
  };
}

export async function loadFont(key, signal) {
  const file = faces.get(key);
  if (!file) throw Error("Unknown font / 請選擇字型");
  if (loaded.has(key)) return loaded.get(key);
  try {
    const res = await fetch(new URL("./fonts/" + file, import.meta.url), {signal, mode:"same-origin"});
    if (!res.ok) throw Error("font");
    const bytes = await res.arrayBuffer();
    const face = await new FontFace("StudioMark-" + key, bytes).load();
    signal?.throwIfAborted();
    if (!loaded.has(key)) {
      loaded.set(key, {family:face.family, has:coverage(bytes)});
      document.fonts.add(face);
    }
    return loaded.get(key);
  } catch {
    signal?.throwIfAborted();
    throw Error("Cannot load the font. Retry or choose another. / 無法載入字型，請重試或改選字型。");
  }
}

function drawing(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

function glyph(text, family, size, stroke) {
  const ctx = drawing(1, 1);
  const font = size + "px " + family;
  ctx.font = font;
  const m = ctx.measureText(text);
  const width = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  if (!(width > 0 && height > 0)) throw Error("No visible ink / 請輸入可見文字");
  const pad = stroke / 2 + 1;
  ctx.canvas.width = Math.ceil(width) + pad * 2;
  ctx.canvas.height = Math.ceil(height) + pad * 2;
  ctx.font = font;
  ctx.fillStyle = ctx.strokeStyle = "#1c2433";
  const x = m.actualBoundingBoxLeft + pad, y = m.actualBoundingBoxAscent + pad;
  if (stroke) {
    ctx.lineWidth = stroke;
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y);
  }
  ctx.fillText(text, x, y);
  return ctx.canvas;
}

function cells(n, rows) {
  if (n === 1) return [[0,0,2,2]];
  if (n === 2) return rows ? [[0,0,1,2],[1,0,1,2]] : [[1,0,1,2],[0,0,1,2]];
  if (n === 3) return rows ? [[0,0,2,1],[0,1,1,1],[1,1,1,1]] : [[1,0,1,2],[0,0,1,1],[0,1,1,1]];
  return rows ? [[0,0,1,1],[1,0,1,1],[0,1,1,1],[1,1,1,1]] : [[1,0,1,1],[1,1,1,1],[0,0,1,1],[0,1,1,1]];
}

// A repeatable pressure field in RGB: red and green shift the carved edges,
// blue controls density. Superimpose just enough grain to break up solid ink.
function makeTexture(size, worn) {
  const offsets = new Int16Array(size * size);
  const weights = new Uint8Array(size * size);
  const ctx = drawing(size, size);
  let seed = 117;
  function sample() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed >>> 24;
  }
  const mesh = drawing(36, 36);
  const pattern = mesh.createImageData(36, 36);
  for (let i = 0; i < pattern.data.length; i++) pattern.data[i] = i % 4 === 3 ? 255 : sample();
  mesh.putImageData(pattern, 0, 0);
  ctx.globalCompositeOperation = "copy";
  ctx.drawImage(mesh.canvas, 0, 0, size, size);
  const field = ctx.getImageData(0, 0, size, size);
  const pixels = field.data;
  const intensity = worn ? 32 : 64;
  for (let i = 0; i < pixels.length; i += 4) {
    const dx = Math.round((pixels[i] - 128) / intensity);
    const dy = Math.round((pixels[i+1] - 128) / intensity);
    const grain = sample();
    // The frame has a 26 px transparent margin. Keep the 4 px shift in bounds.
    if (i < size * 20 || i >= pixels.length - size * 20) continue;
    offsets[i/4] = (dx + dy * size) * 4;
    weights[i/4] = grain < (worn ? 12 : 3) ? 32 : 255 - (grain >> 4) - (pixels[i+2] >> (worn ? 2 : 3));
  }
  ctx.canvas.width = 1;
  return {worn, offsets, weights};
}

// Keep just the last impression texture (3.8 MiB), never the user's artwork.
let texture;
function applyInk(ctx, worn) {
  const size = ctx.canvas.width;
  if (texture?.worn !== worn) texture = makeTexture(size, worn);
  const {offsets, weights} = texture;
  const mask = ctx.getImageData(0, 0, size, size).data;
  const field = ctx.createImageData(size, size);
  const pixels = field.data;
  for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
    pixels[i] = 188;
    pixels[i+1] = 36;
    pixels[i+2] = 23;
    pixels[i+3] = mask[i + offsets[p] + 3] * weights[p] / 255;
  }
  ctx.putImageData(field, 0, 0);
}

function seal(chars, family, options) {
  const size = 1152;
  const ctx = drawing(size, size);
  const round = options.shape === "round";
  const cut = options.style !== "red";
  if (round) ctx.arc(576, 576, 531, 0, 2 * Math.PI);
  else ctx.roundRect(45, 45, size - 90, size - 90, 10);
  ctx.lineWidth = 38;
  ctx.stroke();
  if (cut) {
    ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
  }
  const inset = round ? (cut ? 201 : 223) : (cut ? 76 : 95);
  const unit = size / 2 - inset;
  const positions = cells(chars.length, options.order === "rows");
  chars.forEach((char, i) => {
    const [x,y,w,h] = positions[i];
    const mark = glyph(char, family, 480, 6);
    // Limit the stretch to keep horizontal strokes like 一 recognizable.
    const scale = 1.45 * Math.min((w*unit-30)/mark.width, (h*unit-30)/mark.height);
    const width = Math.min(w*unit-30, mark.width * scale);
    const height = Math.min(h*unit-30, mark.height * scale);
    ctx.drawImage(mark, inset + x*unit + (w*unit-width)/2, inset + y*unit + (h*unit-height)/2, width, height);
  });
  ctx.globalCompositeOperation = "source-over";
  applyInk(ctx, options.texture === "worn");
  return ctx.canvas;
}

export async function renderImpression(options) {
  const {kind = "seal", font = "wenkai", signal} = options;
  signal?.throwIfAborted();
  const text = options.text?.trim() || "";
  const chars = Array.from(text);
  const limit = kind === "type" ? 32 : 4;
  if (!text || chars.length > limit || (kind !== "type" && /\s/.test(text))) {
    throw Error(`Enter 1–${limit} characters / 請輸入 1 至 ${limit} 個字`);
  }
  const face = await loadFont(font, signal);
  signal?.throwIfAborted();
  const missing = [...new Set(chars)].filter(char => !face.has(char.codePointAt(0)));
  if (missing.length) {
    const names = missing.map(char => {
      const code = "U+" + char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
      return /\p{C}/u.test(char) ? code : char + " (" + code + ")";
    });
    throw Error("Missing glyphs / 此字型缺字：" + names.join("、") + "。請改選字型 / Choose another font.");
  }
  if (kind !== "type") return seal(chars, face.family, options);
  const mark = glyph(text, face.family, Math.min(440, Math.floor(4800 / chars.length)), 0);
  const scale = Math.min(1, 2800 / mark.width, 520 / mark.height);
  const ctx = drawing(Math.round(mark.width * scale)+44, Math.round(mark.height * scale)+44);
  ctx.drawImage(mark, 22, 22, ctx.canvas.width-44, ctx.canvas.height-44);
  return ctx.canvas;
}
