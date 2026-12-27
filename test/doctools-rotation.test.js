"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const run = (script, op, inputs, options, outDir) =>
  runWorker(script, { op, inputs, options: options || {}, outDir });

let work;
let blank;
let textPage;
let markers;
let chop;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-rotation-"));
  blank = { path: path.join(work, "blank-r90.pdf"), name: "blank-r90.pdf", kind: "pdf" };
  textPage = { path: path.join(work, "text-r90.pdf"), name: "text-r90.pdf", kind: "pdf" };
  markers = { path: path.join(work, "markers-r90.pdf"), name: "markers-r90.pdf", kind: "pdf" };
  chop = { path: path.join(work, "wide-chop.png"), name: "wide-chop.png", kind: "png" };
  await probe({ op: "make_blank", path: blank.path, rotation: 90 });
  await probe({ op: "make", path: textPage.path, pages: 1, label: "ROTATED ", rotation: 90 });
  await probe({ op: "make_markers", path: markers.path, rotation: 90 });
  await probe({ op: "make_chop", path: chop.path, width: 240, height: 120 });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

async function bbox(file, colour = "ink") {
  return probe({ op: "render_bbox", path: file.path, colour });
}

function centre(box) {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

test("stamps and seam seals use the visible edges of a rotated page", async () => {
  const stamped = await run(
    "pdf_stamp.py",
    "stamp",
    [blank, chop],
    { position: "bottom-right", size: 30, margin: 15, keepBackground: true },
    outDir("stamp")
  );
  const red = await bbox(stamped.files[0], "red");
  assert.ok(red.count > 0, "the stamp is visible");
  assert.ok(red.normalised[0] > 0.75 && red.normalised[1] > 0.8, red.normalised);
  assert.ok(
    red.bbox[2] - red.bbox[0] > red.bbox[3] - red.bbox[1],
    "a wide stamp stays visually horizontal"
  );

  const sealed = await run(
    "pdf_stamp.py",
    "seam-stamp",
    [blank, chop],
    { edge: "right", size: 40, keepBackground: true },
    outDir("seam")
  );
  const strip = await bbox(sealed.files[0], "red");
  assert.ok(strip.count > 0, "the seam seal is visible");
  assert.ok(strip.normalised[2] > 0.99, strip.normalised);
});

test("watermarks, page numbers and borders follow a rotated visual page", async () => {
  const watermarked = await run(
    "pdf_layout.py",
    "watermark",
    [blank],
    { text: "ROTATION", angle: 0, opacity: 100, size: 60 },
    outDir("watermark")
  );
  const watermark = await bbox(watermarked.files[0]);
  const watermarkCentre = centre(watermark.normalised);
  assert.ok(Math.abs(watermarkCentre[0] - 0.5) < 0.08, watermark.normalised);
  assert.ok(Math.abs(watermarkCentre[1] - 0.5) < 0.08, watermark.normalised);
  assert.ok(watermark.bbox[2] - watermark.bbox[0] > watermark.bbox[3] - watermark.bbox[1]);

  const numbered = await run(
    "pdf_layout.py",
    "page-numbers",
    [blank],
    { footerRight: "R90", size: 20, margin: 12 },
    outDir("numbers")
  );
  const number = await bbox(numbered.files[0]);
  assert.ok(number.normalised[0] > 0.8 && number.normalised[1] > 0.9, number.normalised);

  const bordered = await run(
    "pdf_layout.py",
    "border",
    [blank],
    { inset: 10, width: 3 },
    outDir("border")
  );
  const border = await bbox(bordered.files[0]);
  assert.ok(border.normalised[0] < 0.08 && border.normalised[1] < 0.08, border.normalised);
  assert.ok(border.normalised[2] > 0.92 && border.normalised[3] > 0.92, border.normalised);
});

test("the editor reports and applies coordinates in the rotated preview space", async () => {
  const opened = await run("pdf_editor.py", "open", [textPage], {}, outDir("editor-open"));
  const layoutFile = opened.files.find((file) => file.name === "layout.json");
  const layout = JSON.parse(fs.readFileSync(layoutFile.path, "utf8"));
  assert.equal(layout.pages[0].width, 842);
  assert.equal(layout.pages[0].height, 595);
  const span = layout.pages[0].text.find((entry) => entry.text.includes("ROTATED"));
  assert.ok(span.x > 700 && span.y < 150, span);
  assert.ok(span.h > span.w, "the hitbox turns with the rendered text");

  const edited = await run(
    "pdf_editor.py",
    "apply",
    [blank],
    {
      items: [
        { type: "rect", page: 1, x: 700, y: 500, w: 100, h: 50, colour: "#ff0000", width: 8 },
      ],
    },
    outDir("editor-apply")
  );
  const placed = await bbox(edited.files[0], "red");
  assert.ok(placed.count > 0);
  assert.ok(placed.normalised[0] > 0.8 && placed.normalised[1] > 0.8, placed.normalised);
  assert.ok(placed.bbox[2] - placed.bbox[0] > placed.bbox[3] - placed.bbox[1]);
});

for (const operation of ["nup", "page-size"]) {
  test(`${operation} preserves the whole visual orientation of rotated source pages`, async () => {
    const options = operation === "nup"
      ? { perSheet: 2, paper: "a4", margin: 0, gap: 0 }
      : { paper: "a4", orientation: "landscape", mode: "fit" };
    const result = await run("pdf_layout.py", operation, [markers], options, outDir(operation));
    const red = await bbox(result.files[0], "red");
    const blue = await bbox(result.files[0], "blue");
    assert.ok(red.count > 0 && blue.count > 0, "neither far corner may be clipped");
    const [redX, redY] = centre(red.normalised);
    const [blueX, blueY] = centre(blue.normalised);
    assert.ok(redX > blueX && redY < blueY, { red: red.normalised, blue: blue.normalised });
  });
}

test("scan merge trims and places a rotated source without producing a blank sheet", async () => {
  const result = await run(
    "pdf_scan.py",
    "merge",
    [markers],
    { trim: true, layout: "stack", perSheet: 1, margin: 0, gap: 0 },
    outDir("scan")
  );
  const red = await bbox(result.files[0], "red");
  const blue = await bbox(result.files[0], "blue");
  assert.ok(red.count > 0 && blue.count > 0, "the visual clip keeps both distant markers");
  const [redX, redY] = centre(red.normalised);
  const [blueX, blueY] = centre(blue.normalised);
  assert.ok(redX > blueX && redY < blueY, { red: red.normalised, blue: blue.normalised });
});

test("hidden-content scanning compares extracted text in the same rotated space", async () => {
  const visible = {
    path: path.join(work, "visible-r90.pdf"),
    name: "visible-r90.pdf",
    kind: "pdf",
  };
  const outside = {
    path: path.join(work, "outside-r90.pdf"),
    name: "outside-r90.pdf",
    kind: "pdf",
  };
  await probe({
    op: "make",
    path: visible.path,
    pages: 1,
    label: "VISIBLE_ROT90 ",
    at: [72, 700],
    rotation: 90,
  });
  await probe({
    op: "make",
    path: outside.path,
    pages: 1,
    label: "OFFPAGE_ROT90 ",
    at: [700, 100],
    rotation: 90,
  });
  const clean = await run("pdf_security.py", "hidden-scan", [visible], {}, outDir("visible"));
  const found = await run("pdf_security.py", "hidden-scan", [outside], {}, outDir("outside"));
  assert.doesNotMatch(JSON.stringify(clean.report), /VISIBLE_ROT90/);
  assert.match(JSON.stringify(found.report), /OFFPAGE_ROT90/);
});

test("an image watermark stays centred and proportional after flattening a rotated page", async () => {
  for (const flatten of [false, true]) {
    const result = await run("pdf_layout.py", "watermark", [chop, blank], {
      mode: "image", angle: 0, size_mm: 50.8, opacity: 100, flatten, dpi: 100,
    }, outDir("watermark-logo"));
    const { normalised } = await bbox(result.files[0], "red");
    const [x, y] = centre(normalised);
    assert.ok(Math.abs(x - 0.5) < 0.01 && Math.abs(y - 0.5) < 0.01);
    assert.ok(normalised[2] - normalised[0] > normalised[3] - normalised[1]);
  }
});
