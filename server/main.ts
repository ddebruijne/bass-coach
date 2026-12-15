// Production server: serves the built app from dist/ and the MyTabs library at
// /library. No dependencies; runs with Node's built-in TypeScript support
// (`node server/main.ts`).
import { createReadStream, statSync, type Stats } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { createGzip } from 'node:zlib';
import { libraryHandler, scanLibrary } from './library.ts';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';
const ROOT = resolve(process.env.BASS_COACH_DIST ?? join(import.meta.dirname, '..', 'dist'));
const LIBRARY = process.env.BASS_COACH_LIBRARY ?? '/library';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.sf2': 'application/octet-stream',
  '.sf3': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.md', '.otf', '.eot', '.sf2']);

function cacheControl(pathname: string): string {
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable'; // content-hashed names
  if (pathname.endsWith('.html')) return 'no-cache';
  return 'public, max-age=86400';
}

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = resolve(ROOT, `.${pathname}`);
  let stats: Stats;
  try {
    if (!file.startsWith(ROOT + sep)) throw new Error('outside root');
    stats = statSync(file);
    if (!stats.isFile()) throw new Error('not a file');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }

  const ext = extname(file).toLowerCase();
  const lastModified = stats.mtime.toUTCString();
  res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', cacheControl(pathname));
  res.setHeader('Last-Modified', lastModified);
  const since = req.headers['if-modified-since'];
  if (since && Date.parse(since) >= Math.floor(stats.mtimeMs / 1000) * 1000) {
    res.writeHead(304).end();
    return;
  }

  const gzip = COMPRESSIBLE.has(ext) && stats.size > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
  res.setHeader('Vary', 'Accept-Encoding');
  if (gzip) res.setHeader('Content-Encoding', 'gzip');
  else res.setHeader('Content-Length', stats.size);
  res.writeHead(200);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(file).on('error', () => res.destroy());
  (gzip ? stream.pipe(createGzip()) : stream).pipe(res);
}

const library = libraryHandler(LIBRARY);

const server = createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    return;
  }
  library(req, res, () => serveStatic(req, res));
});

server.listen(PORT, HOST, () => {
  console.log(`Bass Coach listening on http://${HOST}:${PORT}, serving ${ROOT}`);
  const index = scanLibrary(LIBRARY);
  if (!index.available) console.warn(`Library ${LIBRARY}: not available (${index.error}). Mount the itsmytabs "tabs" folder there.`);
  else console.log(`Library ${LIBRARY}: ${index.tabs.length} tabs${index.error ? `; warning: ${index.error}` : ''}`);
});

// Exit promptly on `docker stop` (Node as PID 1 ignores SIGTERM otherwise).
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
