"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const layout = (payload) => runWorker("pdf_layout.py", payload);

let work;
let SEVEN; // seven pages reading "Page 1" ... "Page 7"
let TWO;
let TITLED;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-layout-"));
  SEVEN = { path: path.join(work, "seven.pdf"), name: "seven.pdf" };
  TWO = { path: path.join(work, "two.pdf"), name: "two.pdf" };
  TITLED = { path: path.join(work, "titled.pdf"), name: "board-pack.pdf" };
  await probe({ op: "make", path: SEVEN.path, pages: 7, label: "Page " });
  await probe({ op: "make", path: TWO.path, pages: 2, label: "Other " });
  await probe({
    op: "make",
    path: TITLED.path,
    pages: 1,
    label: "Document ",
    metadata: { title: "董事會資料" },
  });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

function section(report, title) {
  const found = (report.sections || []).find((s) => s.title.en === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

const dump = (file) => probe({ op: "dump", path: file.path });

// --- watermark --------------------------------------------------------------

test("the watermark text lands on every page", async () => {
  const { files, report } = await layout({
    op: "watermark",
    inputs: [SEVEN],
    outDir: outDir("wm"),
    options: { text: "CONFIDENTIAL", outputName: "review.txt" },
  });
  assert.strictEqual(files[0].name, "review.pdf");
  assert.strictEqual(pair(report, "Result", "Pages stamped"), "7");
  const { pages } = await dump(files[0]);
  assert.ok(pages.every((p) => p.text.includes("CONFIDENTIAL")));
  assert.ok(pages[0].text.includes("Page 1"), "the original content survives");
});

test("a page range limits where the watermark goes", async () => {
  const { files, report } = await layout({
    op: "watermark",
    inputs: [SEVEN],
    outDir: outDir("wm-range"),
    options: { text: "DRAFT", pages: "1-2" },
  });
  assert.strictEqual(pair(report, "Result", "Pages stamped"), "2");
  const { pages } = await dump(files[0]);
  assert.ok(pages[0].text.includes("DRAFT"));
  assert.ok(!pages[2].text.includes("DRAFT"));
});

test("Chinese watermark text is not turned into dots", async () => {
  const { files } = await layout({
    op: "watermark",
    inputs: [SEVEN],
    outDir: outDir("wm-cjk"),
    options: { text: "機密", pages: "1" },
  });
  const { pages } = await dump(files[0]);
  // Helvetica has no CJK glyphs and renders these as "··", so the worker has
  // to have picked the Chinese font instead.
  assert.ok(pages[0].text.includes("機密"), `got ${JSON.stringify(pages[0].text)}`);
});

test("tiling repeats the text many times on one page", async () => {
  const { files } = await layout({
    op: "watermark",
    inputs: [SEVEN],
    outDir: outDir("wm-tiled"),
    options: { text: "DRAFT", layout: "tiled", size: 18, pages: "1" },
  });
  const { pages } = await dump(files[0]);
  assert.ok(
    (pages[0].text.match(/DRAFT/g) || []).length > 5,
    "a tiled watermark should appear many times"
  );
});

test("a batch stamps every file and keeps their names apart", async () => {
  const { files, report } = await layout({
    op: "watermark",
    inputs: [SEVEN, TWO],
    outDir: outDir("wm-batch"),
    options: { text: "DRAFT" },
  });
  assert.strictEqual(pair(report, "Result", "Files stamped"), "2");
  assert.deepStrictEqual(
    files.map((f) => f.name).sort(),
    ["seven_watermark.pdf", "two_watermark.pdf"]
  );
});

test("same-named files in a batch are never overwritten", async (t) => {
  const inputs = [{ ...SEVEN, name: "report.pdf" }, { ...TWO, name: "report.pdf" }];
  for (const [op, suffix, options] of [
    ["watermark", "watermark", { text: "DRAFT" }],
    ["page-numbers", "numbered", { footerCenter: "{n}" }],
    ["border", "framed", {}],
  ]) {
    await t.test(op, async () => {
      const { files } = await layout({ op, inputs, outDir: outDir(`same-${op}`), options });
      assert.deepStrictEqual(
        files.map((file) => file.name),
        [`report_${suffix}.pdf`, `report_${suffix} (2).pdf`]
      );
      assert.deepStrictEqual(
        await Promise.all(files.map(async (file) => (await dump(file)).count)),
        [7, 2]
      );
    });
  }
});

test("an empty watermark is refused rather than stamping nothing", async () => {
  await assert.rejects(
    () => layout({ op: "watermark", inputs: [SEVEN], outDir: outDir("wm-empty"), options: { text: "  " } }),
    /watermark text/
  );
});

// --- page numbers -----------------------------------------------------------

test("page numbers are written in the chosen format", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [SEVEN],
    outDir: outDir("no"),
    options: { footerCenter: "{n} / {total}" },
  });
  const { pages } = await dump(files[0]);
  assert.ok(pages[0].text.includes("1 / 7"));
  assert.ok(pages[6].text.includes("7 / 7"));
});

test("the default remains one page number centred in the footer", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [TWO],
    outDir: outDir("no-default"),
  });
  const spans = await probe({ op: "spans", path: files[0].path });
  const number = spans.pages[0].find((span) => span.text === "1");
  assert.ok(number, "the first page should carry its number");
  assert.ok(number.x > 290 && number.baseline > 760, `number landed at ${number.x}, ${number.baseline}`);
});

test("six independent slots substitute office-friendly tokens and render a Chinese title", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [TITLED],
    outDir: outDir("headers"),
    options: {
      headerLeft: "{title}",
      headerCenter: "{date}",
      headerRight: "{time}",
      footerLeft: "{filename}",
      footerCenter: "{n} / {total}",
      footerRight: "機密",
    },
  });
  const { pages } = await dump(files[0]);
  assert.ok(pages[0].text.includes("董事會資料"), `got ${JSON.stringify(pages[0].text)}`);
  assert.ok(pages[0].text.includes("board-pack.pdf"));
  assert.match(pages[0].text, /\d{4}\/\d{2}\/\d{2}/);
  assert.match(pages[0].text, /\d{2}:\d{2}/);
  assert.ok(pages[0].text.includes("1 / 1"));
  assert.ok(pages[0].text.includes("機密"));
});

test("numbering can start at any number", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [SEVEN],
    outDir: outDir("no-start"),
    options: { footerCenter: "{n}", startAt: 10 },
  });
  const { pages } = await dump(files[0]);
  assert.match(pages[0].text, /10$/);
});

test("the total follows a non-one starting number", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [TWO],
    outDir: outDir("no-start-total"),
    options: { footerCenter: "{n} / {total}", startAt: 7 },
  });
  const { pages } = await dump(files[0]);
  assert.ok(pages[0].text.includes("7 / 8"));
  assert.ok(pages[1].text.includes("8 / 8"));
});

test("the cover page can be left unnumbered", async () => {
  const { files, report } = await layout({
    op: "page-numbers",
    inputs: [SEVEN],
    outDir: outDir("no-skip"),
    options: { footerCenter: "p{n}", skipFirst: true },
  });
  assert.strictEqual(pair(report, "Result", "Pages numbered"), "6");
  const { pages } = await dump(files[0]);
  assert.strictEqual(pages[0].text, "Page 1", "the first page is untouched");
  assert.ok(pages[1].text.includes("p2"), "and the second still reads as page 2");
});

test("a batch numbers straight through the files", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [TWO, SEVEN],
    outDir: outDir("no-batch"),
    options: { footerCenter: "#{n}" },
  });
  const first = await dump(files[0]);
  const second = await dump(files[1]);
  assert.ok(first.pages[1].text.includes("#2"));
  assert.ok(second.pages[0].text.includes("#3"), "the second file carries on from the first");
});

test("a batch uses one total across every source file", async () => {
  const { files } = await layout({
    op: "page-numbers",
    inputs: [TWO, SEVEN],
    outDir: outDir("no-batch-total"),
    options: { footerCenter: "{n} / {total}" },
  });
  const first = await dump(files[0]);
  const second = await dump(files[1]);
  assert.ok(first.pages[0].text.includes("1 / 9"));
  assert.ok(second.pages[0].text.includes("3 / 9"));
  assert.ok(second.pages[6].text.includes("9 / 9"));
});

test("a token nobody defined is refused instead of being printed literally", async () => {
  await assert.rejects(
    () => layout({
      op: "page-numbers",
      inputs: [SEVEN],
      outDir: outDir("no-bad"),
      options: { headerLeft: "{department}", footerCenter: "{n}" },
    }),
    (e) => e.code === "bad_options" && /\{department\}/.test(e.message)
  );
});

// --- N-up -------------------------------------------------------------------

test("four pages land on one sheet in reading order", async () => {
  const { files, report } = await layout({
    op: "nup",
    inputs: [SEVEN],
    outDir: outDir("nup"),
    options: { perSheet: 4 },
  });
  assert.strictEqual(pair(report, "Result", "Sheets written"), "2");
  const { pages, count } = await dump(files[0]);
  assert.strictEqual(count, 2);
  assert.strictEqual(pages[0].text, "Page 1Page 2Page 3Page 4");
  assert.strictEqual(pages[1].text, "Page 5Page 6Page 7");
});

test("two-up turns the sheet on its side", async () => {
  const { files } = await layout({
    op: "nup",
    inputs: [SEVEN],
    outDir: outDir("nup2"),
    options: { perSheet: 2 },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.deepStrictEqual(sizes[0], [842, 595], "A4 landscape");
});

test("an unsupported sheet count is refused", async () => {
  await assert.rejects(
    () => layout({ op: "nup", inputs: [SEVEN], outDir: outDir("nup-bad"), options: { perSheet: 5 } }),
    /2, 4, 6, 8, 9 or 16/
  );
});

test("the widest margins the form allows still leave usable cells", async () => {
  const { files } = await layout({
    op: "nup",
    inputs: [SEVEN],
    outDir: outDir("nup-margin"),
    options: { perSheet: 16, margin: 40, gap: 30 },
  });
  const { pages } = await dump(files[0]);
  assert.ok(pages[0].text.includes("Page 1"), "the pages are still placed, however small");
});

// --- page size --------------------------------------------------------------

test("mixed pages come out at one paper size", async () => {
  const { files, report } = await layout({
    op: "page-size",
    inputs: [SEVEN],
    outDir: outDir("size"),
    options: { paper: "letter" },
  });
  assert.strictEqual(pair(report, "Result", "Pages rebuilt"), "7");
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.ok(sizes.every((s) => s[0] === 612 && s[1] === 792));
});

test("landscape can be forced regardless of the source", async () => {
  const { files } = await layout({
    op: "page-size",
    inputs: [SEVEN],
    outDir: outDir("size-land"),
    options: { paper: "a4", orientation: "landscape" },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.ok(sizes.every((s) => s[0] === 842 && s[1] === 595));
});

test("resizing keeps the text rather than flattening it", async () => {
  const { files } = await layout({
    op: "page-size",
    inputs: [SEVEN],
    outDir: outDir("size-text"),
    options: { paper: "a3" },
  });
  const { pages } = await dump(files[0]);
  assert.strictEqual(pages[0].text, "Page 1", "the text is still selectable, not an image");
});

test("an unknown paper size is refused", async () => {
  await assert.rejects(
    () => layout({ op: "page-size", inputs: [SEVEN], outDir: outDir("size-bad"), options: { paper: "b7" } }),
    /unsupported paper size/
  );
});

test("image watermark rejects missing, corrupt, and excessive tiling inputs", async () => {
  const pdf = { ...SEVEN, kind: "pdf" };
  const logo = { path: path.join(work, "logo.png"), name: "logo.png", kind: "png" };
  const run = (inputs) => layout({ op: "watermark", inputs, outDir: outDir("wm-invalid"),
    options: { mode: "image", layout: "tiled", angle: 0, gap_mm: 0, size_mm: 10 } });
  await assert.rejects(() => run([pdf]), /one image/);
  fs.writeFileSync(logo.path, "Not an image");
  await assert.rejects(() => run([pdf, logo]), /read.*image/);
  await probe({ op: "make_image", path: logo.path, width: 1000, height: 3 });
  await assert.rejects(() => run([pdf, logo]), /too many tiles/);
});
