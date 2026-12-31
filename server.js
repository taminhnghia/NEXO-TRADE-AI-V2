import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dbHealthHandler from './api/db-health.js';
import authHandler from './api/auth.js';
import syncHandler from './api/sync.js';
import botHandler from './api/bot.js';
import { APP_VERSION, BOT_TICK_INTERVAL_MS, LIVE_TRADING_ENABLED, PAPER_ONLY } from './api/_lib/constants.js';
import { getRuntime } from './api/_lib/runtime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Preserve exact security headers from vercel.json
app.use((_req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

const wrap = (handler, fixedAction = null) => async (req, res) => {
  if (fixedAction) req._nexoAction = fixedAction;
  try {
    await handler(req, res);
  } catch (err) {
    console.error('[NEXO API error]', err?.message || err);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', message: 'Lỗi xử lý phía server.' });
    }
  }
};

// Direct Vercel-compatible endpoints
app.all('/api/db-health', wrap(dbHealthHandler));
app.all('/api/auth', wrap(authHandler));
app.all('/api/sync', wrap(syncHandler));
app.all('/api/bot', wrap(botHandler));

// Clean REST aliases mapping to the exact same 4 serverless handlers
app.get('/api/auth/status', wrap(authHandler, 'status'));
app.post('/api/auth/setup', wrap(authHandler, 'setup'));
app.post('/api/auth/login', wrap(authHandler, 'login'));
app.post('/api/auth/logout', wrap(authHandler, 'logout'));
app.delete('/api/auth/sessions/:sessionId', wrap(authHandler, 'revoke'));

app.post('/api/sync/import-legacy', wrap(syncHandler, 'import-legacy'));

app.post('/api/bot/start', wrap(botHandler, 'start'));
app.post('/api/bot/resume', wrap(botHandler, 'resume'));
app.post('/api/bot/pause', wrap(botHandler, 'pause'));
app.post('/api/bot/stop', wrap(botHandler, 'stop'));
app.post('/api/bot/heartbeat', wrap(botHandler, 'heartbeat'));
app.post('/api/bot/takeover', wrap(botHandler, 'takeover'));
app.all('/api/bot/tick', wrap(botHandler, 'tick'));

app.use(express.static(publicDir, { index: 'index.html' }));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'not_found' });
  }
  return res.sendFile(path.join(publicDir, 'index.html'));
});

async function bootstrap() {
  const { storage, botEngine } = getRuntime();
  await storage.init();

  // Browser-independent server-side BOT scheduler (SERVER_IN_PROCESS mode).
  // Runs even when all Desktop/Mobile browser tabs are closed.
  const tickTimer = setInterval(() => {
    botEngine.runTick({ reason: 'SERVER_INTERVAL' }).catch((err) => {
      console.error('[NEXO BOT tick]', err?.message || err);
    });
  }, BOT_TICK_INTERVAL_MS);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();

  app.listen(PORT, '0.0.0.0', () => {
    const info = storage.getInfo();
    console.log(
      `NEXO Trade AI V${APP_VERSION} listening on http://0.0.0.0:${PORT} [${info.backend} | ${info.runtimeMode} | PAPER_ONLY=${PAPER_ONLY} | LIVE=${LIVE_TRADING_ENABLED}]`
    );
  });
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap NEXO Trade AI V5.9.0 server:', err);
  process.exit(1);
});
