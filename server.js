"use strict";

const express = require("express");
const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { createDoctoolsRouter } = require("./lib/doctools/routes");

function start(port = 3000, directory = process.env.PDF_DATA_DIR || path.join(os.homedir(), ".pdf-helper")) {
  const workerEnv = { ...process.env };
  configureTranslation(workerEnv);
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const host = req.get("host");
    const origin = req.get("origin");
    if (![ "127.0.0.1", "localhost" ].some(name => host === name + ":" + req.socket.localPort) ||
        (origin && origin !== "http://" + host) || req.get("sec-fetch-site") === "cross-site") {
      return res.sendStatus(403);
    }
    res.set({
      "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    });
    const cookie = /(?:^|;\s*)pdf_owner=([a-f0-9]{64})(?:;|$)/.exec(req.get("cookie") || "");
    res.locals.owner = cookie ? cookie[1] : crypto.randomBytes(32).toString("hex");
    if (!cookie) res.cookie("pdf_owner", res.locals.owner, { httpOnly: true, sameSite: "strict", maxAge: 30 * 86400000 });
    next();
  });
  const { router, queue, uploads } = createDoctoolsRouter({
    directory: path.resolve(directory),
    workerEnv,
    // Never restore keys to the translation environment to enable Q&A.
    docAskEnv: process.env.PDF_ENABLE_DOC_ASK === "1" ? { ...process.env } : workerEnv,
    gate: (_req, _res, next) => next(),
    userOf: req => req.res.locals.owner,
  });
  app.use("/api/apps/doctools", router);
  const web = path.join(__dirname, "public");
  app.use("/studio/fonts", express.static(path.join(__dirname, "lib/doctools/fonts"), { index: false }));
  app.use("/studio", express.static(path.join(web, "studio"), { index: false }));
  app.get("/", (_req, res) => res.redirect("/apps/pdf"));
  for (const page of ["pdf", "doctools", "convert"]) {
    app.get("/apps/" + page, (_req, res) => res.sendFile(path.join(web, "app-" + page + ".html")));
  }
  app.get(/^\/[a-z0-9-]+\.(?:css|js|html)$/, express.static(web));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
    res.status(status).json({ error: status === 413 ? "File too large" : "Request failed" });
  });
  function sweep() {
    try {
      queue.sweep();
      uploads.sweep(Date.now(), queue.activeInputs());
    } catch (error) {
      console.error("Cleanup failed", error.code);
    }
  }
  sweep();
  const interval = setInterval(sweep, 600000).unref();
  const server = app.listen(port, "127.0.0.1");
  server.once("close", () => {
    clearInterval(interval);
    queue.close();
  });
  return server;
}

function configureTranslation(env) {
  if (env.PDF_ENABLE_TRANSLATION === "1") return;
  const { providers } = require("./lib/ai/agents.config.json");
  for (const provider of Object.values(providers)) delete env[provider.api_key_env];
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const server = start(port);
  server.once("listening", () => console.log("PDF Helper http://127.0.0.1:" + port));
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
}

module.exports = { start, configureTranslation };
