import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dbHealthHandler from './api/db-health.js';
import authHandler from './api/auth.js';
import syncHandler from './api/sync.js';
import botHandler from './api/bot.js';
import { APP_VERSION, BOT_TICK_INTERVAL_MS, LIVE_TRADING_ENABLED, PAPER_ONLY } from './api/_lib/constants.js';
import { getRuntime, withModeRuntime } from './api/_lib/runtime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

// Zero-dependency .env loader (never overrides already-set environment variables).
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || process.env[key] !== undefined) continue;
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  } catch (err) {
    console.warn(`[NEXO env] Could not read ${path.basename(filePath)}:`, err?.message || err);
  }
}

loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(path.join(__dirname, '.env.local'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function attachSecurityHeaders(res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function decorateResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(payload));
    }
    return res;
  };
  return res;
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return resolve('');
    }
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.status = 413;
        req.destroy(err);
        return reject(err);
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function parseQuery(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) {
    out[k] = v;
  }
  return out;
}

function resolveApiRoute(pathname) {
  // Direct Vercel serverless routes
  if (pathname === '/api/db-health') return { handler: dbHealthHandler, action: null, params: {} };
  if (pathname === '/api/auth') return { handler: authHandler, action: null, params: {} };
  if (pathname === '/api/sync') return { handler: syncHandler, action: null, params: {} };
  if (pathname === '/api/bot') return { handler: botHandler, action: null, params: {} };

  // Exact vercel.json rewrite mirrors
  const sessionMatch = pathname.match(/^\/api\/auth\/sessions\/([^/]+)$/);
  if (sessionMatch) {
    return {
      handler: authHandler,
      action: 'revoke',
      params: { sessionId: decodeURIComponent(sessionMatch[1]) },
    };
  }
  const authMatch = pathname.match(/^\/api\/auth\/([^/]+)$/);
  if (authMatch) {
    return {
      handler: authHandler,
      action: decodeURIComponent(authMatch[1]),
      params: {},
    };
  }
  const botMatch = pathname.match(/^\/api\/bot\/([^/]+)$/);
  if (botMatch) {
    return {
      handler: botHandler,
      action: decodeURIComponent(botMatch[1]),
      params: {},
    };
  }
  const syncMatch = pathname.match(/^\/api\/sync\/([^/]+)$/);
  if (syncMatch) {
    return {
      handler: syncHandler,
      action: decodeURIComponent(syncMatch[1]),
      params: {},
    };
  }
  return null;
}

function serveStaticFile(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    res.statusCode = 400;
    return res.end('Bad Request');
  }

  const candidate = path.resolve(publicDir, `.${decoded}`);
  if (candidate !== publicDir && !candidate.startsWith(publicDir + path.sep)) {
    res.statusCode = 403;
    return res.end('Forbidden');
  }

  let target = candidate;
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const indexCandidate = path.join(publicDir, 'index.html');
    if (pathname.startsWith('/api/')) {
      return decorateResponse(res).status(404).json({ ok: false, error: 'not_found' });
    }
    target = indexCandidate;
  }

  const ext = path.extname(target).toLowerCase();
  res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=300');
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    return res.end();
  }
  const stream = fs.createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Internal Server Error');
    }
  });
  return stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  attachSecurityHeaders(res);
  decorateResponse(res);

  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    return res.status(400).json({ ok: false, error: 'INVALID_URL' });
  }

  const route = resolveApiRoute(url.pathname);
  if (!route) {
    return serveStaticFile(req, res, url.pathname);
  }

  try {
    const raw = await readRawBody(req);
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (raw && contentType.includes('application/json')) {
      try {
        req.body = JSON.parse(raw);
      } catch {
        return res.status(400).json({ ok: false, error: 'INVALID_JSON', message: 'Dữ liệu JSON không hợp lệ.' });
      }
    } else if (raw) {
      try {
        req.body = JSON.parse(raw);
      } catch {
        req.body = {};
      }
    } else {
      req.body = {};
    }

    req.query = parseQuery(url.searchParams);
    req.params = route.params;
    if (route.action) req._nexoAction = route.action;
    if (route.params.sessionId && !req.query.sessionId) {
      req.query.sessionId = route.params.sessionId;
    }

    await route.handler(req, res);
  } catch (err) {
    if (err?.status === 413) {
      if (!res.headersSent) {
        return res.status(413).json({ ok: false, error: 'PAYLOAD_TOO_LARGE', message: 'Payload vượt quá 4MB.' });
      }
      return;
    }
    console.error('[NEXO API error]', err?.message || err);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: 'Lỗi xử lý phía server.' });
    }
  }
});

async function bootstrap() {
  const { storage } = getRuntime();
  await storage.init();

  const schedulerDisabled = String(process.env.DISABLE_IN_PROCESS_SCHEDULER || '').toLowerCase() === 'true';
  let tickTimer = null;

  // Browser-independent server-side BOT scheduler (SERVER_IN_PROCESS mode).
  // Runs even when all Desktop/Mobile browser tabs are closed.
  if (!schedulerDisabled) {
    tickTimer = setInterval(() => {
      withModeRuntime({ mutation: true }, runtime => runtime.botEngine.runTick({ reason: 'SERVER_INTERVAL' })).catch((err) => {
        console.error('[NEXO BOT tick]', err?.message || err);
      });
    }, BOT_TICK_INTERVAL_MS);
    if (typeof tickTimer.unref === 'function') tickTimer.unref();
  }

  const shutdown = () => {
    if (tickTimer) clearInterval(tickTimer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.listen(PORT, '0.0.0.0', () => {
    const info = storage.getInfo();
    console.log(
      `NEXO Trade AI V${APP_VERSION} listening on http://0.0.0.0:${PORT} [${info.backend} | ${info.runtimeMode} | scheduler=${schedulerDisabled ? 'EXTERNAL' : 'IN_PROCESS'} | PAPER_ONLY=${PAPER_ONLY} | LIVE=${LIVE_TRADING_ENABLED}]`
    );
  });
}

bootstrap().catch((err) => {
  console.error(`Failed to bootstrap NEXO Trade AI V${APP_VERSION} server:`, err);
  process.exit(1);
});
