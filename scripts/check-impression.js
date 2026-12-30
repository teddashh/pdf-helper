"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { chromium } = require("playwright");
const express = require("express");

async function checkImpression() {
  const app = express();
  app.get("/", (_req, res) => res.send("<!doctype html><title>Studio</title>"));
  app.use("/studio/fonts", express.static("lib/doctools/fonts"));
  app.use("/studio", express.static("public/studio"));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = await chromium.launch();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const page = await browser.newPage();
    const base = "http://127.0.0.1:" + address.port;
    const urls = [];
    page.on("request", req => urls.push(req.method() + " " + req.url().slice(base.length)));
    await page.goto(base);
    const render = await page.evaluateHandle(async url => (await import(url)).renderImpression, "/studio/impression.mjs");
    assert.deepEqual(urls, ["GET /", "GET /studio/impression.mjs", "GET /studio/typefaces.mjs"]);
    const failure = options => render.evaluate(async (render, options) => {
      try { await render(options); }
      catch (err) { return err.message; }
    }, options);
    for (const text of ["", "王 明", "12345"]) assert.match(await failure({text}), /1.*4/);
    assert.match(await failure({text:"Q".repeat(33), kind:"type"}), /32/);
    assert.match(await failure({text:"春", font:"invalid"}), /font/i);
    assert.equal(urls.length, 4);
    assert.equal(urls[3],"GET /studio/fonts/faces.json");

    await page.route("**/fonts/*.ttf", route => route.abort(), { times: 1 });
    assert.match(await failure({text:"春"}), /font/i);
    // Retry after an interrupted download. Type 12 covers non-BMP characters.
    const inspect = options => render.evaluate(async (render, options) => {
      const canvas = await render(options);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const image = await globalThis.createImageBitmap(png);
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0);
      image.close();
      const data = ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let ink = 0, holes = 0;
      const shades = new Set();
      for (let i = 3; i < data.length; i+=4) {
        if (data[i] > 127) {
          ink++;
          shades.add(data[i]);
        } else if (data[i] > 0) holes++;
      }
      return {width:canvas.width, height:canvas.height, ink, holes, shades:shades.size,
        clear:data[3] === 0, hash:Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await png.arrayBuffer())))};
    }, options);
    const initial = await inspect({text:"𠮷明印"});
    assert.equal(initial.width, 1152);
    assert.equal(initial.height, 1152);
    assert(initial.clear && initial.shades > 30 && initial.ink > 300000);
    assert.deepEqual(await inspect({text:"𠮷明印"}), initial);
    const distressed = await inspect({text:"𠮷明印", texture:"worn"});
    assert(distressed.holes > initial.holes && distressed.ink < initial.ink);
    const circle = await inspect({text:"𠮷明印", shape:"round"});
    assert(circle.ink < initial.ink);
    const framed = await inspect({text:"一", style:"red"});
    assert(framed.ink < initial.ink / 2);
    const letters = await inspect({text:"春日平安", style:"red", order:"rows"});
    assert.notDeepEqual(letters.hash, (await inspect({text:"春日平安", style:"red"})).hash);
    for (const font of ["wenkai","mashan","zhimang","chenyu"]) {
      const signature = await inspect({text:"王小明 Chen", font, kind:"type"});
      assert(signature.clear && signature.ink > 1000 && signature.width <= 2844 && signature.height <= 564);
      assert.match(await failure({text:"💡",font}), /缺字.*💡.*U\+1F4A1/);
    }
    assert.match(await failure({text:"陳𠮷陳",font:"zhimang"}), /陳.*U\+9673.*𠮷.*U\+20BB7/);
    const samples = new Set();
    for (const font of ["shuowen","lxgwseal","jingfeng","bopokai","mobo","bakudai"]) {
      const sample = await inspect({text:"春日平安",font,style:"red"});
      assert(sample.clear && sample.ink > 1000, font);
      samples.add(sample.hash.join(","));
    }
    assert.equal(samples.size, 6);
    assert.match(await failure({text:"丫印",font:"shuowen"}), /丫.*U\+4E2B/);
    assert.match(await failure({text:"陳",font:"jingfeng"}), /陳.*U\+9673/);
    assert.match(await failure({kind:"type",text:"王ﬁ",font:"bakudai"}), /ﬁ.*U\+FB01/);
    assert.equal(urls.length, 15);
    for (const url of urls.slice(4)) assert.match(url, /^GET \/studio\/fonts\/[\w.-]+\.ttf$/);
    console.log("All ten browser fonts verified, including glyph checks, local-only rendering, transparent PNGs and retry.");
  } finally {
    await browser.close();
    server.close();
  }
}

checkImpression().catch(error => { console.error(error); process.exitCode = 1; });
