const js = require("@eslint/js");
const globals = require("globals");
module.exports = [
  { ignores: ["public/studio/vendor/**"] },
  js.configs.recommended,
  { languageOptions: { globals: globals.node } },
  { files: ["public/**/*.js", "public/**/*.mjs", "docs/**/*.js"], languageOptions: { globals: globals.browser } },
];
