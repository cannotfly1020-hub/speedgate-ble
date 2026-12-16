import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const host = '127.0.0.1';
const port = 8647;
const origin = process.hrtime.bigint();

function nowUs() {
  return Number((process.hrtime.bigint() - origin) / 1000n);
}

const child = spawn(join(root, 'build', 'engine_cli'), [], {
  stdio: ['pipe', 'pipe', 'inherit'],
});

let buffer = '';
const waiters = [];

child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  for (;;) {
    const idx = buffer.indexOf('\n');
    if (idx < 0) break;
    const line = buffer.slice(0, idx).replace(/\r$/, '');
    buffer = buffer.slice(idx + 1);
    const waiter = waiters.shift();
    if (waiter) waiter(line);
  }
});

child.on('exit', (code) => {
  console.error('engine_cli exited', code);
  process.exit(code || 1);
});

let chain = Promise.resolve();

function rpc(line) {
  const run = chain.then(
    () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('engine timeout')), 3000);
        waiters.push((row) => {
          clearTimeout(timer);
          resolve(row);
        });
        child.stdin.write(`${line}\n`);
      }),
  );
  chain = run.then(
    () => {},
    () => {},
  );
  return run;
}

function crossSite(req) {
  const value = req.headers['sec-fetch-site'];
  if (!value) return false;
  return value !== 'same-origin' && value !== 'none';
}

function sendJson(res, code, body) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

const htmlPath = join(root, 'web', 'index.html');

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${host}`);
    const path = url.pathname;
    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      const html = await readFile(htmlPath);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'POST' && crossSite(req)) {
      sendJson(res, 403, { ok: false, error: 'cross-site' });
      return;
    }
    if (req.method === 'GET' && path === '/api/state') {
      const line = await rpc(`sync ${nowUs()}`);
      if (!line.startsWith('{')) {
        sendJson(res, 500, { ok: false, error: 'state' });
        return;
      }
      sendJson(res, 200, line);
      return;
    }
    if (req.method === 'POST' && path === '/api/start') {
      const line = await rpc(`start ${nowUs()}`);
      if (line.startsWith('ERR')) sendJson(res, 409, { ok: false, error: 'busy' });
      else sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && path === '/api/reset') {
      await rpc(`abort ${nowUs()}`);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && path === '/api/records/clear') {
      await rpc('clear');
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && path === '/api/mode/dash') {
      const line = await rpc('mode dash');
      if (line.startsWith('ERR')) sendJson(res, 409, { ok: false, error: 'busy' });
      else sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && path === '/api/mode/shuttle') {
      const line = await rpc('mode shuttle');
      if (line.startsWith('ERR')) sendJson(res, 409, { ok: false, error: 'busy' });
      else sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && path === '/api/test-break') {
      await rpc('level 1');
      const line = await rpc(`beam ${nowUs()}`);
      const result = line.startsWith('OK') ? line.split(/\s+/)[1] || 'ignored' : 'ignored';
      setTimeout(() => {
        rpc('level 0').catch(() => {});
      }, 220);
      sendJson(res, 200, { ok: true, result });
      return;
    }
    if (req.method === 'GET') {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    sendJson(res, 404, { ok: false, error: 'not-found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: 'preview' });
  }
});

server.listen(port, host, () => {
  console.log(`preview http://${host}:${port}`);
});
