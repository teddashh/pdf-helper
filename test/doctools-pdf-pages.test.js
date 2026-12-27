"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
let work;
let A;
let B;

// Page text is the assertion surface: "a1".."a3" and "b1".."b2" let every op be
// checked for the exact pages it kept and the order it kept them in.
test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-pdf-"));
  A = { path: path.join(work, "a.pdf"), name: "a.pdf" };
  B = { path: path.join(work, "b.pdf"), name: "b.pdf" };
  await probe({ op: "make", path: A.path, pages: 3, label: "a" });
  await probe({ op: "make", path: B.path, pages: 2, label: "b" });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function probe(payload) {
  return runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
}

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

async function pagesOf(file) {
  return (await probe({ op: "dump", path: file.path })).pages.map((p) => p.text);
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const section = report.sections.find((s) => s.title.en === title);
  assert.ok(section, `expected a "${title}" section`);
  const row = section.rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

const pdf = (payload) => runWorker("pdf_pages.py", payload);

test("merge concatenates every page in input order", async () => {
  const dir = outDir("merge");
  const { files } = await pdf({ op: "merge", inputs: [A, B], outDir: dir });
  assert.strictEqual(files.length, 1);
  assert.deepStrictEqual(await pagesOf(files[0]), ["a1", "a2", "a3", "b1", "b2"]);
});

test("merge honours a per-input page selection and its order", async () => {
  const dir = outDir("merge-sel");
  const { files } = await pdf({
    op: "merge",
    inputs: [{ ...A, pages: "3,1" }, { ...B, pages: "2" }],
    outDir: dir,
  });
  assert.deepStrictEqual(await pagesOf(files[0]), ["a3", "a1", "b2"]);
});

test("merge can bookmark each source at the page it starts on", async () => {
  const dir = outDir("merge-toc");
  const { files } = await pdf({ op: "merge", inputs: [A, B], outDir: dir, options: { bookmarkPerFile: true } });
  const { toc } = await probe({ op: "dump", path: files[0].path });
  assert.deepStrictEqual(toc, [
    [1, "a", 1],
    [1, "b", 4],
  ]);
});

test("split writes one file per page by default", async () => {
  const dir = outDir("split-each");
  const { files } = await pdf({ op: "split", inputs: [A], outDir: dir, options: { splitBy: "each" } });
  assert.deepStrictEqual(files.map((f) => f.name), ["a_1.pdf", "a_2.pdf", "a_3.pdf"]);
  assert.deepStrictEqual(await pagesOf(files[1]), ["a2"]);
});

test("split by fixed size leaves the remainder in a shorter last file", async () => {
  const dir = outDir("split-every");
  const { files } = await pdf({ op: "split", inputs: [A], outDir: dir, options: { splitBy: "every", size: 2 } });
  assert.deepStrictEqual(files.map((f) => f.name), ["a_1-2.pdf", "a_3.pdf"]);
  assert.deepStrictEqual(await pagesOf(files[0]), ["a1", "a2"]);
  assert.deepStrictEqual(await pagesOf(files[1]), ["a3"]);
});

test("split by explicit ranges", async () => {
  const dir = outDir("split-ranges");
  const { files } = await pdf({
    op: "split",
    inputs: [A],
    outDir: dir,
    options: { splitBy: "ranges", ranges: ["1-2", "3"] },
  });
  assert.deepStrictEqual(await pagesOf(files[0]), ["a1", "a2"]);
  assert.deepStrictEqual(await pagesOf(files[1]), ["a3"]);
});

test("repeated split ranges keep both requested outputs", async () => {
  const dir = outDir("split-repeat");
  const { files } = await pdf({
    op: "split",
    inputs: [A],
    outDir: dir,
    options: { splitBy: "ranges", ranges: ["1-2", "1-2"] },
  });
  assert.deepStrictEqual(files.map((file) => file.name), ["a_1-2.pdf", "a_1-2 (2).pdf"]);
  assert.deepStrictEqual(await pagesOf(files[1]), ["a1", "a2"]);
});

test("a PDF output cannot be given a misleading suffix", async () => {
  const { files } = await pdf({
    op: "merge",
    inputs: [A, B],
    outDir: outDir("merge-name"),
    options: { outputName: "joined.docx" },
  });
  assert.strictEqual(files[0].name, "joined.pdf");
});

test("rotate turns only the selected pages and accumulates by default", async () => {
  const dir = outDir("rotate");
  const { files } = await pdf({ op: "rotate", inputs: [A], outDir: dir, options: { angle: 90, pages: "1,3" } });
  const { pages } = await probe({ op: "dump", path: files[0].path });
  assert.deepStrictEqual(pages.map((p) => p.rotation), [90, 0, 90]);

  const again = await pdf({
    op: "rotate",
    inputs: [{ path: files[0].path, name: "a.pdf" }],
    outDir: outDir("rotate2"),
    options: { angle: 90, pages: "1" },
  });
  const second = await probe({ op: "dump", path: again.files[0].path });
  assert.strictEqual(second.pages[0].rotation, 180, "a second turn should add to the first");
});

test("absolute rotation sets the angle instead of adding to it", async () => {
  const dir = outDir("rotate-abs");
  const first = await pdf({ op: "rotate", inputs: [A], outDir: dir, options: { angle: 90 } });
  const second = await pdf({
    op: "rotate",
    inputs: [{ path: first.files[0].path, name: "a.pdf" }],
    outDir: outDir("rotate-abs2"),
    options: { angle: 270, absolute: true },
  });
  const { pages } = await probe({ op: "dump", path: second.files[0].path });
  assert.deepStrictEqual(pages.map((p) => p.rotation), [270, 270, 270]);
});

test("crop trims the chosen edges in millimetres and reports the new size", async () => {
  const { files, report } = await pdf({
    op: "crop",
    inputs: [A],
    outDir: outDir("crop"),
    options: { top: 10, bottom: 5, left: 20, right: 15, pages: "1-2" },
  });
  assert.strictEqual(pair(report, "Result", "Pages cropped"), "2");
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.deepStrictEqual(sizes, [[496, 799], [496, 799], [595, 842]]);
  assert.strictEqual(pair(report, "Result", "New page size"), "174.9 × 282.0 mm");
});

test("pages that end up different sizes are listed one by one instead", async () => {
  const mixed = { path: path.join(work, "mixed.pdf"), name: "mixed.pdf" };
  await probe({ op: "make_paper", path: mixed.path, pages: ["a4", "a3"] });
  const { report } = await pdf({
    op: "crop",
    inputs: [mixed],
    outDir: outDir("crop-mixed"),
    options: { top: 10 },
  });
  assert.deepStrictEqual(
    report.sections.find((s) => s.title.en === "Resulting page sizes").rows.map((r) => r[0]),
    ["1", "2"]
  );
});

test("crop reduces an existing crop and follows the visible edges of a rotated page", async () => {
  const first = await pdf({
    op: "crop",
    inputs: [A],
    outDir: outDir("crop-existing"),
    options: { top: 10, pages: "1" },
  });
  const turned = await pdf({
    op: "rotate",
    inputs: [{ path: first.files[0].path, name: "a.pdf" }],
    outDir: outDir("crop-turned"),
    options: { angle: 90, pages: "1" },
  });
  const cropped = await pdf({
    op: "crop",
    inputs: [{ path: turned.files[0].path, name: "a.pdf" }],
    outDir: outDir("crop-after-turn"),
    options: { top: 5, left: 7, pages: "1" },
  });
  const { sizes } = await probe({ op: "page_sizes", path: cropped.files[0].path });
  assert.deepStrictEqual(sizes, [[794, 581], [595, 842], [595, 842]]);
});

test("one crop box can make a batch of scans the same size", async () => {
  const prepared = await pdf({
    op: "crop",
    inputs: [A],
    outDir: outDir("crop-prepared"),
    options: { top: 5, left: 10, pages: "1" },
  });
  const { files } = await pdf({
    op: "crop",
    inputs: [{ path: prepared.files[0].path, name: "scans.pdf" }],
    outDir: outDir("crop-same"),
    options: { right: 5, sameBox: true },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.deepStrictEqual(sizes, [[552, 828], [552, 828], [552, 828]]);
});

test("a crop larger than the page is refused with advice to reduce it", async () => {
  await assert.rejects(
    () => pdf({ op: "crop", inputs: [A], outDir: outDir("crop-too-far"), options: { left: 150, right: 150 } }),
    (e) => e.code === "bad_options" && /removes all.*reduce/.test(e.message)
  );
});

test("select keeps the chosen pages in the order requested", async () => {
  const dir = outDir("select");
  const { files } = await pdf({ op: "select", inputs: [A], outDir: dir, options: { pages: "3,1" } });
  assert.deepStrictEqual(await pagesOf(files[0]), ["a3", "a1"]);
});

test("delete drops the chosen pages and keeps the rest in order", async () => {
  const dir = outDir("delete");
  const { files } = await pdf({ op: "delete", inputs: [A], outDir: dir, options: { pages: "2" } });
  assert.deepStrictEqual(await pagesOf(files[0]), ["a1", "a3"]);
});

test("reorder moves the listed pages to the front, keeping the others behind", async () => {
  const dir = outDir("reorder");
  const { files } = await pdf({ op: "reorder", inputs: [A], outDir: dir, options: { order: "3" } });
  assert.deepStrictEqual(await pagesOf(files[0]), ["a3", "a1", "a2"]);
});

test("odd and even select alternating pages", async () => {
  const dir = outDir("odd");
  const odd = await pdf({ op: "select", inputs: [A], outDir: dir, options: { pages: "odd" } });
  assert.deepStrictEqual(await pagesOf(odd.files[0]), ["a1", "a3"]);
  const even = await pdf({ op: "select", inputs: [A], outDir: outDir("even"), options: { pages: "even" } });
  assert.deepStrictEqual(await pagesOf(even.files[0]), ["a2"]);
});

test("open-ended ranges run to the start and to the end", async () => {
  const from = await pdf({ op: "select", inputs: [A], outDir: outDir("from"), options: { pages: "2-" } });
  assert.deepStrictEqual(await pagesOf(from.files[0]), ["a2", "a3"]);
  const to = await pdf({ op: "select", inputs: [A], outDir: outDir("to"), options: { pages: "-2" } });
  assert.deepStrictEqual(await pagesOf(to.files[0]), ["a1", "a2"]);
});

test("rejects bad input with an actionable message", async () => {
  const dir = outDir("bad");
  const cases = [
    [{ op: "merge", inputs: [], outDir: dir }, "no_input"],
    [{ op: "nope", inputs: [A], outDir: dir }, "bad_op"],
    [{ op: "merge", inputs: [A] }, "bad_request"],
    [{ op: "select", inputs: [A], outDir: dir, options: { pages: "99" } }, "bad_pages"],
    [{ op: "select", inputs: [A], outDir: dir, options: { pages: "0" } }, "bad_pages"],
    [{ op: "select", inputs: [A], outDir: dir, options: { pages: "abc" } }, "bad_pages"],
    [{ op: "delete", inputs: [A], outDir: dir, options: { pages: "all" } }, "empty_result"],
    [{ op: "rotate", inputs: [A], outDir: dir, options: { angle: 45 } }, "bad_options"],
    [{ op: "split", inputs: [A, B], outDir: dir }, "one_input_only"],
    [{ op: "split", inputs: [A], outDir: dir, options: { splitBy: "every", size: 0 } }, "bad_options"],
    [{ op: "merge", inputs: [{ path: "/nope/missing.pdf", name: "x.pdf" }], outDir: dir }, "missing_input"],
  ];
  for (const [payload, code] of cases) {
    await assert.rejects(
      () => pdf(payload),
      (e) => e.code === code,
      `expected ${code} for ${JSON.stringify(payload.op)} ${JSON.stringify(payload.options || {})}`
    );
  }
});

test("refuses to write outside the output directory", async () => {
  const dir = outDir("escape");
  const { files } = await pdf({
    op: "select",
    inputs: [A],
    outDir: dir,
    options: { pages: "1", outputName: "../escaped.pdf" },
  });
  assert.strictEqual(path.dirname(files[0].path), fs.realpathSync(dir));
  assert.strictEqual(files[0].name, "escaped.pdf");
});

test("merge preserves mixed runs, rotations and reused inputs, deduplicating within each range", async () => {
  const rotated = { path: path.join(work, "tilted.pdf"), name: "tilted.pdf" };
  await probe({ op: "make", path: rotated.path, pages: 7, label: "p", rotation: 90 });
  const { files } = await pdf({
    op: "merge",
    inputs: [{ ...rotated, pages: "5-7,3-1,2,4" }, { ...rotated, pages: "1-2" }, B],
    options: { bookmarkPerFile: true },
    outDir: outDir("runs"),
  });
  const { pages, toc } = await probe({ op: "dump", path: files[0].path });
  assert.deepStrictEqual(pages.map((p) => p.text), [
    "p5", "p6", "p7", "p3", "p2", "p1", "p4", "p1", "p2", "b1", "b2",
  ]);
  assert.deepStrictEqual(pages.map((p) => p.rotation), [...Array(9).fill(90), 0, 0]);
  assert.deepStrictEqual(toc, [[1, "tilted", 1], [1, "tilted", 8], [1, "b", 10]]);
});

test("merge keeps editable fields, links and annotations in a multi-page form", async () => {
  const form = { path: path.join(work, "fields.pdf"), name: "fields.pdf" };
  const rich = { path: path.join(work, "marked.pdf"), name: "marked.pdf" };
  await probe({ op: "make_form", path: form.path });
  await probe({ op: "make_rich", path: rich.path });
  const first = await pdf({ op: "merge", inputs: [form, rich], outDir: outDir("combine") });
  const { files } = await pdf({ op: "merge", inputs: [A, ...first.files], outDir: outDir("append") });
  const { fields } = await probe({ op: "form_fields", path: files[0].path });
  assert.deepStrictEqual(fields.map((field) => field.name), ["name", "company", "agreed", "dept"]);
  const { report } = await runWorker("pdf_security.py", {
    op: "hidden-scan", inputs: files, outDir: outDir("scan-merged"),
  });
  assert.strictEqual(pair(report, "Summary", "External links"), "1");
  assert.strictEqual(pair(report, "Summary", "Annotations"), "2");
});

test("disjoint ranges remap outlines and jump links in extracted, split and merged PDFs", async()=>{
  const file = {name:"outline.pdf",path:path.join(work,"outline.pdf")};
  await probe({op:"nav_sample",path:file.path});
  for (const op of ["select","split","merge"]) {
    const merge = op==="merge";
    const result=await pdf({op,inputs:merge?[B,{...file,pages:"1,3"}]:[file],outDir:outDir(op),
      options:{pages:"1,3",splitBy:"ranges",ranges:["1,3","1"],bookmarkPerFile:true}});
    const check=async i=>probe({op:"nav_dump",path:result.files[i].path});
    const details=await check(0);
    const offset=merge?2:0;
    assert.deepEqual(details.links,[[offset+1,offset+2]]);
    assert.deepEqual(details.toc.slice(-2),[[merge?2:1,"Chapter",offset+1],[merge?3:2,"Details",offset+2]]);
    if (op==="split") assert.deepEqual(await check(1),{toc:[[1,"Chapter",1]],links:[]});
  }
});
