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
