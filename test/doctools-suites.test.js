"use strict";

// The assistants: which tools each one gathers, and the promises the assistant
// pages are built on. A suite is only a grouping, so what is worth pinning is
// that the grouping stays honest — no tool named twice, none named that does
// not exist, and the output formats the conversion page draws as cards still
// being formats its tools accept.

const test = require("node:test");
const assert = require("node:assert");
const registry = require("../lib/doctools/registry");

const byId = new Map(registry.TOOLS.map((tool) => [tool.id, tool]));
const choices = (id, key) =>
  (byId.get(id).options.find((option) => option.key === key).choices || []).map((c) => c.value);

test("every suite names tools that exist, and names none of them twice", () => {
  const seen = new Map();
  for (const suite of registry.SUITES) {
    assert.ok(suite.tools.length, `${suite.id} gathers nothing`);
    for (const id of suite.tools) {
      assert.ok(byId.has(id), `${suite.id} names ${id}, which is not a tool`);
      assert.ok(!seen.has(id), `${id} is in both ${seen.get(id)} and ${suite.id}`);
      seen.set(id, suite.id);
    }
  }
});

test("every suite is named in both languages", () => {
  for (const suite of registry.SUITES) {
    for (const field of [suite.en, suite.zh, suite.desc.en, suite.desc.zh]) {
      assert.ok(field && field.trim(), `${suite.id} is missing wording`);
    }
  }
});

test("the catalogue marks each tool with its suite and lists the suites without them", () => {
  const catalogue = registry.catalogue();
  const owned = new Map(
    registry.SUITES.flatMap((suite) => suite.tools.map((id) => [id, suite.id]))
  );
  for (const tool of catalogue.tools) {
    assert.strictEqual(tool.suite, owned.get(tool.id), `${tool.id} is filed under the wrong suite`);
  }
  assert.deepStrictEqual(
    catalogue.suites.map((suite) => suite.id),
    registry.SUITES.map((suite) => suite.id)
  );
  // The membership is the portal's business, not the browser's: the assistant
  // page reads it off the tools themselves.
  for (const suite of catalogue.suites) assert.ok(!("tools" in suite));
});

// The conversion page turns these into the cards a reader picks between. A tool
// that drops one of them would leave a card that submits a job it cannot run.
test("the conversion assistant's output formats are ones its tools accept", () => {
  assert.deepStrictEqual(choices("office-convert", "target"), [
    "pdf", "docx", "odt", "rtf", "xlsx", "ods", "pptx", "odp",
  ]);
  assert.deepStrictEqual(choices("pdf-to-doc", "target"), ["docx", "pptx", "md", "xlsx"]);
  assert.deepStrictEqual(choices("pdf-to-image", "format"), ["png", "jpg"]);
  assert.deepStrictEqual(choices("markdown-to-doc", "target"), ["docx", "pdf"]);
  // Images have one destination and no format to choose, so the page offers PDF
  // outright rather than reading it off an option.
  assert.ok(!byId.get("image-to-pdf").options.some((option) => option.key === "target"));
});

test("every file the conversion assistant can be given reaches one of its tools", () => {
  const accepted = new Set(
    registry.SUITES.find((suite) => suite.id === "convert")
      .tools.flatMap((id) => byId.get(id).accepts)
  );
  // The families the page sorts uploads into, which is what decides the cards.
  const sorted = [
    "pdf",
    "png", "jpg", "gif", "bmp", "tif", "webp",
    "doc", "docx", "odt", "rtf",
    "xls", "xlsx", "ods", "csv",
    "ppt", "pptx", "odp",
    "txt", "md",
  ];
  for (const kind of sorted) assert.ok(accepted.has(kind), `nothing converts a ${kind}`);
  for (const kind of accepted) assert.ok(sorted.includes(kind), `${kind} is accepted but never offered`);
});

test("PDF passwords are declared as masked form fields", () => {
  const password = byId.get("pdf-password");
  for (const key of ["userPassword", "ownerPassword", "password"]) {
    assert.strictEqual(
      password.options.find((option) => option.key === key).type,
      "password",
      `${key} must not render as ordinary text`
    );
  }
});
