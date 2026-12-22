const js = require("@eslint/js");
const globals = require("globals");
module.exports = [
  js.configs.recommended,
  { languageOptions: { globals: globals.node } },
  { files: ["public/**/*.js", "docs/**/*.js"], languageOptions: { globals: globals.browser } },
];
