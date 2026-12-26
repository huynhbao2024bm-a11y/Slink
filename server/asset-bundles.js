'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { ASSETS, BUNDLE_CSS_FILES, BUNDLE_JS_FILES } = require('./public-assets');

function buildConcatenatedCss(appRoot) {
  return BUNDLE_CSS_FILES
    .map((file) => fs.readFileSync(path.join(appRoot, ASSETS.get('/' + file)), 'utf8'))
    .join('\n');
}

function buildConcatenatedJs(appRoot) {
  const combined = BUNDLE_JS_FILES
    .map((file) => fs.readFileSync(path.join(appRoot, ASSETS.get('/' + file)), 'utf8'))
    .join('\n;\n');
  new vm.Script(combined, { filename: 'slink-app.js' });
  return combined;
}

function rewriteHtmlWithBundles(html, queryParamName, versionHash) {
  const suffix = `?${queryParamName}=${versionHash}`;
  let out = html.replace(
    /^[ \t]*<link rel="stylesheet" href="\.\/styles\.css" \/>\r?\n[ \t]*<link rel="stylesheet" href="\.\/workspace\.css" \/>/m,
    `    <link rel="stylesheet" href="./slink-app.css${suffix}" />`
  );
  const scriptBlockRe = /(<script src="\.\/purchase-units\.js" defer><\/script>[\s\S]*?<script src="\.\/register-sw\.js" defer><\/script>)/;
  out = out.replace(scriptBlockRe, `<script src="./slink-app.js${suffix}" defer></script>`);
  return out;
}

module.exports = {
  BUNDLE_CSS_FILES,
  BUNDLE_JS_FILES,
  buildConcatenatedCss,
  buildConcatenatedJs,
  rewriteHtmlWithBundles,
};
