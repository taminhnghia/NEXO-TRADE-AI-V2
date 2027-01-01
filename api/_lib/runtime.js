import { createStorage } from './storage.js';
import { createBotEngine } from './botEngine.js';
import { createExecutionRouter } from './execution.js';
import { resolveExecutionMode } from './bitgetAdapter.js';

let singletonStorage = null;
let singletonRouter = null;
let singletonEngine = null;

export function getRuntime() {
  if (!singletonStorage) {
    singletonStorage = createStorage();
  }
  if (!singletonRouter) {
    singletonRouter = createExecutionRouter({
      mode: resolveExecutionMode(),
      storage: singletonStorage,
    });
  }
  if (!singletonEngine) {
    singletonEngine = createBotEngine(singletonStorage, {
      executionRouter: singletonRouter,
    });
  }
  return {
    storage: singletonStorage,
    executionRouter: singletonRouter,
    botEngine: singletonEngine,
  };
}

const modeRuntimes = new Map();
export function getModeRuntime(mode) {
  const base = getRuntime();
  if (!mode || mode === base.executionRouter.mode) return base;
  if (!['paper','bitget-demo'].includes(mode)) throw Error('Invalid stored mode');
  if (!modeRuntimes.has(mode)) {
    const executionRouter = createExecutionRouter({ mode, storage: base.storage });
    modeRuntimes.set(mode, { storage: base.storage, executionRouter, botEngine: createBotEngine(base.storage, { executionRouter }) });
  }
  return modeRuntimes.get(mode);
}
export async function withModeRuntime({ mutation = false }, fn) {
  const { storage } = getRuntime();
  if (!mutation) {
    const control = await storage.getModeControl();
    return fn(getModeRuntime(control.activeMode));
  }
  const operation = await storage.acquireModeOperation();
  if (!operation.acquired) return { ok:false, status:409, error:'MODE_OPERATION_BUSY', message:'Đang xử lý một thao tác Cloud khác. Hãy thử lại sau.', modeBusy:true };
  try {
    return await storage.inModeOperation(operation.token, () => fn(getModeRuntime(operation.activeMode)));
  } finally {
    // A crashed invocation deliberately leaves a durable lock for operator recovery.
    await storage.releaseModeOperation(operation.token);
  }
}

export async function modeHttpResponse(options, handler, res) {
  // Don't send the response before releasing the durable operation lock.
  const headers = {};
  const capture = {
    statusCode: 200, headersSent: false, payload: null,
    setHeader(name, value) { headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; this.headersSent = true; return this; },
    end(raw) { this.payload = JSON.parse(raw); this.headersSent = true; },
  };
  const result = await withModeRuntime(options, runtime => handler(runtime, capture));
  if (result?.modeBusy) return result;
  for (const [name, value] of Object.entries(headers)) res.setHeader(name,value);
  if (typeof res.status === 'function' && typeof res.json === 'function') res.status(capture.statusCode).json(capture.payload);
  else { res.statusCode = capture.statusCode; res.end(JSON.stringify(capture.payload)); }
  return null;
}
