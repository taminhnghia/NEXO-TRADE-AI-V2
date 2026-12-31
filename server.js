import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dbHealthHandler from './api/db-health.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.use((_req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.all('/api/db-health', async (req, res) => {
  try {
    await dbHealthHandler(req, res);
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ ok: false, database: 'error' });
    }
  }
});

app.use(express.static(publicDir, { index: 'index.html' }));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'not_found' });
  }
  return res.sendFile(path.join(publicDir, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`NEXO Trade AI V5.8.4 listening on http://0.0.0.0:${PORT}`);
});
