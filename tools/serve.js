const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { ASSETS } = require('../server/public-assets');
const mime = {
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

http.createServer((request, response) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
  catch { response.writeHead(400).end('Bad request'); return; }

  const source = ASSETS.get(pathname);
  if (!source) { response.writeHead(403).end('Forbidden'); return; }
  fs.readFile(path.join(root, source), (error, contents) => {
    if (error) { response.writeHead(404).end('Not found'); return; }
    response.writeHead(200, {
      'Content-Type': mime[path.extname(source).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(contents);
  });
}).listen(4173, '127.0.0.1', () => {
  process.stdout.write('Slink preview: http://127.0.0.1:4173\n');
});
