'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { buildConcatenatedCss, buildConcatenatedJs, rewriteHtmlWithBundles } = require('../server/asset-bundles');

const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'android/app/src/main/assets/web');
const { ASSETS, BUNDLE_CSS_FILES, BUNDLE_JS_FILES } = require('../server/public-assets');
const files = [
  'index.html', ...BUNDLE_CSS_FILES, 'app.js', 'offline-store.js',
  'assets/fonts/JetBrains-Mono-OFL.txt', 'assets/fonts/Plus-Jakarta-Sans-OFL.txt',
  ...Array.from(ASSETS.keys()).filter(route => route.startsWith('/assets/fonts/')).map(route => route.slice(1)),
  'assets/vendor/gsap.min.js',
  // Retain the installed Android asset hashing order. Script execution follows the bundle.
  'offline-ledger.js',
  ...BUNDLE_JS_FILES.filter(file => !['offline-store.js', 'offline-ledger.js', 'app.js'].includes(file)),
  'sw.js', 'manifest.webmanifest',
  'assets/slink-icon.svg', 'assets/slink-icon-180.png', 'assets/slink-icon-192.png',
  'assets/slink-icon-512.png', 'assets/slink-icon-maskable-512.png',
  'assets/slink-showcase-web-pos.webp',
];
const sourceFile = file => path.join(root, ASSETS.get('/' + file) || file);

const bundledCss = buildConcatenatedCss(root);
const bundledJs = buildConcatenatedJs(root);
const version = createHash('sha256');
for (const file of files) version.update(fs.readFileSync(sourceFile(file)));
version.update(bundledCss);
version.update(bundledJs);
const hash = version.digest('hex').slice(0, 20);

for (const file of files) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (file === 'sw.js') {
    fs.writeFileSync(target, fs.readFileSync(sourceFile(file), 'utf8').replaceAll('__SLINK_ASSET_VERSION__', hash));
  } else if (file === 'index.html') {
    const rawHtml = fs.readFileSync(sourceFile(file), 'utf8');
    const bundledHtml = rewriteHtmlWithBundles(rawHtml, 'appAssets', hash);
    const versionedHtml = bundledHtml.replace(/\b(src|href)="\.\/([^"?]+)"/g, (match, attribute, asset) =>
      files.includes(asset) ? `${attribute}="./${asset}?appAssets=${hash}"` : match);
    fs.writeFileSync(target, versionedHtml);
  } else fs.copyFileSync(sourceFile(file), target);
}
fs.writeFileSync(path.join(destination, 'slink-app.css'), bundledCss, 'utf8');
fs.writeFileSync(path.join(destination, 'slink-app.js'), bundledJs, 'utf8');

const iconDir = path.join(root, 'android/app/src/main/res/mipmap-xxxhdpi');
fs.mkdirSync(iconDir, { recursive: true });
fs.copyFileSync(path.join(root, 'assets/slink-icon-192.png'), path.join(iconDir, 'ic_launcher.png'));
console.log('Prepared Android app assets ' + hash);
