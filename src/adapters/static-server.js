import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

// Returns the physical path of target, or null when a link takes it outside root.
function physicalPath(root, target) {
  const physical = fs.realpathSync.native(target);
  return isInside(root, physical) ? physical : null;
}

function readRequest(root, url) {
  try {
    const { pathname } = new URL(url, 'http://localhost');
    let requested = path.resolve(root, ...decodeURIComponent(pathname).split('/').filter(Boolean));
    if (!isInside(root, requested)) return null;
    let physical = physicalPath(root, requested);
    if (physical && fs.statSync(physical).isDirectory()) {
      requested = path.join(requested, 'index.html');
      physical = physicalPath(root, requested);
    }
    if (!physical || !fs.statSync(physical).isFile()) return null;
    return { extension: path.extname(requested).toLowerCase(), body: fs.readFileSync(physical) };
  } catch {
    return null;
  }
}

// Server port: start(rootDir) -> { baseUrl, close() }. Serves rootDir read-only on loopback.
// The path is checked before it is read, so rootDir must be trusted and must not change while it is served.
export function createHttpStaticServer() {
  return {
    async start(rootDir) {
      const root = fs.realpathSync.native(rootDir);
      const server = http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405).end();
          return;
        }
        const file = readRequest(root, req.url);
        if (!file) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
          return;
        }
        res.writeHead(200, {
          'content-type': TYPES[file.extension] ?? 'application/octet-stream',
          'content-length': file.body.length,
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : file.body);
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const { port } = server.address();
      return {
        baseUrl: `http://127.0.0.1:${port}/`,
        close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
      };
    },
  };
}

export function createMockServer(baseUrl = 'http://127.0.0.1:4173/') {
  const started = [];
  return {
    started,
    async start(rootDir) {
      started.push(rootDir);
      return { baseUrl, close: async () => {} };
    },
  };
}
