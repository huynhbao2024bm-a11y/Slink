'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const BUNDLE_CSS_FILES = [
  'styles.css',
  'workspace.css',
];

const BUNDLE_JS_FILES = [
  'purchase-units.js',
  'money-inputs.js',
  'offline-ledger.js',
  'offline-store.js',
  'offline-sync.js',
  'offline-conflict-ui.js',
  'supplier-returns-ui.js',
  'barcode-tools.js',
  'banks-vn.js',
  'vietqr-tools.js',
  'escpos-printer.js',
  'integrations-ui.js',
  'finance-vouchers-ui.js',
  'firebase-auth-ui.js',
  'legal-content.js',
  'sync-bus.js',
  'pos-hardware.js',
  'receipt-image.js',
  'client/core.js',
  'client/charts.js',
  'client/landing.js',
  'client/shell.js',
  'client/dashboard.js',
  'client/pos.js',
  'client/products.js',
  'client/orders.js',
  'client/inventory.js',
  'client/image-compress.js',
  'client/sik-chat.js',
  'client/customers.js',
  'client/finance.js',
  'client/reports.js',
  'client/staff.js',
  'client/settings.js',
  'client/lodging.js',
  'client/lodging-folio.js',
  'client/dining.js',
  'client/wholesale.js',
  'client/workflow-profile.js',
  'client/actions.js',
  'app.js',
  'register-sw.js',
];

function buildConcatenatedCss(appRoot) {
  return BUNDLE_CSS_FILES
    .map((file) => fs.readFileSync(path.join(appRoot, file), 'utf8'))
    .join('\n');
}

function buildConcatenatedJs(appRoot) {
  const combined = BUNDLE_JS_FILES
    .map((file) => fs.readFileSync(path.join(appRoot, file), 'utf8'))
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
