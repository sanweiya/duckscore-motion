/**
 * Minimal static file handler for the app's static directory (no dependencies).
 *
 * Used by `scripts/serve.mjs` (`npm start` / `npm run serve`, plus optional TLS)
 * and by the LAN test server, so both share one request-handling implementation.
 *
 * The app needs a real http origin: alphaTab fetches its worker script, fonts
 * and soundfont, and WebCodecs/workers/clipboard all prefer a secure context.
 * `http://127.0.0.1` counts as secure in Chromium, so plain http is enough.
 */
'use strict';

const { createReadStream } = require('node:fs');
const { stat } = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const MIME_TYPES = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.sf2': 'application/octet-stream',
  '.sf3': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
}));

/** Build an http request handler that serves `root` (never above it). */
function createStaticHandler(rootArg) {
  const root = path.resolve(rootArg);
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, {
        allow: 'GET, HEAD',
        'content-type': 'text/plain; charset=utf-8',
      }).end('Method not allowed');
      return;
    }
    let url;
    try {
      // A malformed `Host` header (e.g. `[`) makes this throw. Outside a try it
      // became an unhandled rejection and killed the whole dev server.
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad request');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      // Malformed percent-encoding (e.g. "/%"): reject instead of crashing.
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad request');
      return;
    }
    if (pathname.includes('\0')) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad request');
      return;
    }
    if (pathname.endsWith('/')) pathname += 'index.html';

    const target = path.resolve(root, `.${pathname}`);
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    let info;
    try {
      info = await stat(target);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    if (!info.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }

    res.writeHead(200, {
      'content-type': MIME_TYPES.get(path.extname(target).toLowerCase()) ?? 'application/octet-stream',
      'content-length': String(info.size),
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = createReadStream(target);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
}

/** Create an http.Server serving `root` (start listening yourself). */
function createStaticServer(rootArg) {
  const server = http.createServer(createStaticHandler(rootArg));
  // A hanging-up client (Chromium likes to preconnect and abort) otherwise
  // crashes the process on an unhandled `error` event (Node throws when no
  // listener exists) - observed intermittently right after window startup.
  server.on('clientError', (err, socket) => {
    // Parse errors arrive as plain `Error`s carrying HPE_* codes, so the old
    // "anything but a SyntaxError counts as headers-sent" test was always true
    // and the 400 below was dead code (every malformed request got an RST).
    if (err.code === 'ECONNRESET' || !socket.writable) {
      socket.destroy();
      return;
    }
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  server.on('error', (err) => {
    console.error('[static-server] error:', err?.message ?? err);
    // Without this a failed bind (EADDRINUSE, EACCES) left a process that looks
    // alive but serves nothing, or exited with a success code.
    process.exitCode = 1;
    try { server.close(); } catch { /* never listened */ }
  });
  return server;
}

module.exports = { MIME_TYPES, createStaticHandler, createStaticServer };
