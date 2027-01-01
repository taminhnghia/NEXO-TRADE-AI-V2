import crypto from 'node:crypto';

export function makeCorrelationId() {
  return crypto.randomBytes(6).toString('hex');
}

export function sendJson(res, status, payload) {
  if (!res) return null;
  if (!res.headersSent && typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
  }
  const safePayload = payload && typeof payload === 'object' ? payload : { ok: status < 400 };
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(status).json(safePayload);
  }
  if (typeof res.status === 'function') {
    res.status(status);
  } else {
    res.statusCode = status;
  }
  if (typeof res.end === 'function' && !res.headersSent) {
    res.end(JSON.stringify(safePayload));
  }
  return res;
}

const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

export function parseApiPath(pathname = '') {
  const clean = String(pathname || '').split('?')[0];
  const sessionMatch = clean.match(/^\/api\/auth\/sessions\/([^/]+)\/?$/);
  if (sessionMatch) {
    try {
      return { action: 'revoke', sessionId: decodeURIComponent(sessionMatch[1]) };
    } catch {
      return { action: 'revoke', sessionId: sessionMatch[1] };
    }
  }
  const match = clean.match(/^\/api\/(?:auth|bot|sync)\/([^/]+)\/?$/);
  if (match) {
    try {
      return { action: decodeURIComponent(match[1]).trim().toLowerCase(), sessionId: null };
    } catch {
      return { action: match[1].trim().toLowerCase(), sessionId: null };
    }
  }
  return { action: '', sessionId: null };
}

export function getAction(req, fallback = '') {
  if (typeof req?._nexoAction === 'string' && req._nexoAction.trim()) {
    return req._nexoAction.trim().toLowerCase();
  }
  const fromQuery = req?.query?.action;
  if (typeof fromQuery === 'string' && fromQuery.trim()) return fromQuery.trim().toLowerCase();
  if (req?.url) {
    try {
      const u = new URL(req.url, 'http://localhost');
      const a = u.searchParams.get('action');
      if (a && a.trim()) return a.trim().toLowerCase();
      const fromPath = parseApiPath(u.pathname);
      if (fromPath.action) return fromPath.action;
    } catch {}
  }
  const bodyAction = req?.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)
    ? req.body.action
    : '';
  return String(bodyAction || fallback || '').trim().toLowerCase();
}

function readStreamText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      total += buf.length;
      if (total > MAX_JSON_BODY_BYTES) {
        cleanup();
        const err = new Error('PAYLOAD_TOO_LARGE');
        err.status = 413;
        return reject(err);
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf-8'));
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function parseJsonString(raw, req) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (req) req._nexoInvalidJson = true;
    return {};
  } catch {
    if (req) req._nexoInvalidJson = true;
    return {};
  }
}

export async function readJsonBody(req) {
  if (!req) return {};
  if (req._nexoBodyParsed) return req.body && typeof req.body === 'object' ? req.body : {};
  if (Buffer.isBuffer(req.body)) {
    const parsed = parseJsonString(req.body.toString('utf-8'), req);
    req.body = parsed;
    req._nexoBodyParsed = true;
    return parsed;
  }
  if (req.body && typeof req.body === 'object') {
    req._nexoBodyParsed = true;
    return req.body;
  }
  if (typeof req.body === 'string') {
    const parsed = parseJsonString(req.body, req);
    req.body = parsed;
    req._nexoBodyParsed = true;
    return parsed;
  }
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && typeof req.on === 'function' && !req.readableEnded) {
    try {
      const raw = await readStreamText(req);
      const parsed = parseJsonString(raw, req);
      req.body = parsed;
      req._nexoBodyParsed = true;
      return parsed;
    } catch (err) {
      if (err?.status === 413) {
        req._nexoPayloadTooLarge = true;
      } else {
        req._nexoInvalidJson = true;
      }
      req._nexoBodyParsed = true;
      return {};
    }
  }
  req._nexoBodyParsed = true;
  return {};
}
