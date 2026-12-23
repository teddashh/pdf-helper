"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const { chromium } = require("playwright");
const express = require("express");

async function rotate(page) {
  const stats = await page.evaluate(async () => {
    const prior = [...globalThis.document.querySelectorAll(".sheet canvas")];
    const start = performance.now();
    globalThis.document.getElementById("ps-turn").click();
    while (globalThis.document.querySelectorAll(".sheet canvas[data-painted]").length !== 6) {
      if (performance.now() - start > 20000) throw new Error("Render timed out");
      await new Promise(resolve => globalThis.requestAnimationFrame(resolve));
    }
    return { elapsed: performance.now() - start, retained: prior.filter(el => el.isConnected).length };
  });
  // Compare lossless images outside the timing interval.
  const pixels = await page.locator(".sheet canvas").evaluateAll(nodes => nodes.map(node => {
    if (!(node instanceof globalThis.HTMLCanvasElement)) throw new Error("Missing canvas");
    return node.toDataURL();
  }));
  return { ...stats, pixels };
}

async function benchmark() {
  if (!process.argv[2]) throw new Error("Pass the path to a trusted local checkout of the earlier version");
  const app = express();
  for (const [name, root] of [["before", process.argv[2]], ["after", process.cwd()]]) {
    app.get("/" + name + "/", (_, res) => res.send(
      '<html lang="en"><link rel="stylesheet" href="teams.css"><link rel="stylesheet" href="studio/panel.css">' +
      '<section id="studio"></section><script type="module" src="studio/workbench.mjs"></script></html>'
    ));
    app.use("/" + name, express.static(path.resolve(root, "public")));
  }
  const browser = await chromium.launch();
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const pages = new Map();
    const timings = { before: [], after: [] };
    for (const name of Object.keys(timings)) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      await page.goto("http://127.0.0.1:" + addr.port + "/" + name + "/");
      await page.waitForFunction(() => globalThis.document.querySelectorAll(".sheet canvas[data-painted]").length === 6);
      pages.set(name, page);
    }
    for (let i = 0; i <= 7; i++) {
      const images = [];
      for (const name of i % 2 ? ["after", "before"] : ["before", "after"]) {
        const { elapsed, retained, pixels } = await rotate(pages.get(name));
        if (name === "after") assert.equal(retained, 5);
        if (i) timings[name].push(elapsed);
        images.push(pixels);
      }
      assert(images[0].every((value, k) => value === images[1][k]), "Thumbnail pixels differ");
    }
    for (const [name, samples] of Object.entries(timings)) {
      console.log(name, samples.sort((a,b) => a-b)[3].toFixed(1), "ms median");
    }
    console.log("Seven alternating measured pairs. Five retained thumbnails per turn. All six images matched.");
  } finally {
    server.close();
    await browser.close();
  }
}

benchmark().catch(error => { console.error(error); process.exitCode = 1; });
