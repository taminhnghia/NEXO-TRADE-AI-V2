import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createBotHandler } from '../api/bot.js';

const root = path.resolve(import.meta.dirname, '..');

function loadBrowserScript(relPath, targetCtx) {
  const code = fs.readFileSync(path.join(root, relPath), 'utf-8');
  vm.runInContext(code, targetCtx, { filename: relPath });
}

const ctx = vm.createContext({ Math, Number, Date, Array, Map, Set, Object, isFinite, console });
ctx.window = ctx;
ctx.globalThis = ctx;

loadBrowserScript('public/chart-layout.js', ctx);
loadBrowserScript('public/orderflow.js', ctx);

const L = ctx.NexoLayoutState;
const OF = ctx.NexoOrderFlow;

// 1. Dynamic Price Axis Width (no bloated fixed 72px, safe 4-6px right padding, zero clipping)
{
  const fakeMeasure = (s) => s.length * 5.8;
  const wCompact = L.computeAxisWidth(['100', '70', '30', '00:00'], fakeMeasure, { paddingLeft: 5, paddingRight: 5, minWidth: 46, maxWidth: 96 });
  const wMid = L.computeAxisWidth(['1,050.25', '1,048.10', '00:00'], fakeMeasure, { paddingLeft: 5, paddingRight: 5, minWidth: 46, maxWidth: 96 });
  const wBtc = L.computeAxisWidth(['98,450.25', '97,880.00', '10:59'], fakeMeasure, { paddingLeft: 5, paddingRight: 5, minWidth: 46, maxWidth: 96 });
  const wHuge = L.computeAxisWidth(['123,456,789.123456'], fakeMeasure, { paddingLeft: 5, paddingRight: 5, minWidth: 46, maxWidth: 96 });

  assert.equal(wCompact % 2, 0);
  assert.ok(wCompact < 72, `compact axis should be tighter than 72px (got ${wCompact})`);
  assert.ok(wMid > wCompact, `mid price axis (${wMid}) should exceed compact (${wCompact})`);
  assert.ok(wBtc > wMid, `BTC axis (${wBtc}) should exceed mid price axis (${wMid})`);
  assert.ok(wBtc >= fakeMeasure('98,450.25') + 10, 'BTC axis must include >= 10px total safe padding');
  assert.equal(wHuge, 96, 'axis width must cap cleanly at maxWidth');

  // Verify no leftover hardcoded 72px price axis offsets in runtime files
  const futuresSrc = fs.readFileSync(path.join(root, 'public/futures.js'), 'utf-8');
  const layoutSrc = fs.readFileSync(path.join(root, 'public/chart-layout.js'), 'utf-8');
  const ctSrc = fs.readFileSync(path.join(root, 'public/chart-trading.js'), 'utf-8');
  assert.ok(!futuresSrc.includes('r.width-72'), 'futures.js must not hardcode r.width-72');
  assert.ok(!layoutSrc.includes('r.width-72'), 'chart-layout.js must not hardcode r.width-72');
  assert.ok(!ctSrc.includes('right:72px'), 'chart-trading.js must use --nexo-axis-w instead of 72px');
  assert.ok(ctSrc.includes('.nexo-ct-pill{position:absolute;right:0;width:var(--nexo-axis-w'), 'nexo-ct-pill must bind width to --nexo-axis-w');
  assert.ok(ctSrc.includes('.nexo-ch-pill{position:absolute;right:0;width:var(--nexo-axis-w'), 'nexo-ch-pill must bind width to --nexo-axis-w');
}

// 2. Right-axis pill collision resolution (ENTRY, TP, SL, live price + countdown)
{
  const items = [
    { id: 'tp', y: 100, priority: 2, heightAfter: 16 },
    { id: 'entry', y: 104, priority: 3, heightAfter: 16 },
    { id: 'live', y: 105, priority: 5, heightAfter: 29 },
    { id: 'sl', y: 112, priority: 2, heightAfter: 16 },
  ];
  const resolved = L.resolveAxisPills(items, 16, 10, 260);
  assert.equal(resolved.length, 4);
  for (let i = 1; i < resolved.length; i++) {
    const prev = resolved[i - 1];
    assert.ok(
      resolved[i].resolvedY - prev.resolvedY >= prev.heightAfter - 1e-6,
      `pill ${resolved[i].id} overlaps ${prev.id}`
    );
  }
  assert.ok(resolved[0].resolvedY >= 10);
  assert.ok(resolved[resolved.length - 1].resolvedY <= 260);

  // Near-bottom clamp preserves non-overlap by nudging upward
  const nearBottom = L.resolveAxisPills(
    [
      { id: 'a', y: 248, priority: 2, heightAfter: 16 },
      { id: 'b', y: 254, priority: 5, heightAfter: 29 },
    ],
    16,
    10,
    260
  );
  assert.ok(nearBottom[1].resolvedY <= 260);
  assert.ok(nearBottom[1].resolvedY - nearBottom[0].resolvedY >= 16);
}

// 3. Adjustable future whitespace separated from price axis
{
  const norm = L.normalize({ futureSpace: 12 });
  assert.equal(norm.futureSpace, 12);
  assert.equal(L.normalize({ futureSpace: 999 }).futureSpace, 40);
  assert.equal(L.normalize({ futureSpace: -5 }).futureSpace, 0);
  const r = L.range(100, 65, -12);
  assert.equal(r.offset, -12);
  assert.equal(r.end, 100);
}

// 4. Market Order Flow pure math (Order Book, Buy/Sell Ratio, Volume Delta, CVD, Observed Clusters)
{
  const asks = [
    [1050.5, 1.0],
    [1050.2, 2.0],
    [1050.8, 12.0], // liquidity cluster
  ];
  const bids = [
    [1050.0, 3.0],
    [1049.8, 2.0],
    [1049.5, 15.0], // liquidity cluster
  ];
  const ob = OF.analyzeOrderBook(asks, bids, { levels: 6 });
  assert.equal(ob.bestAsk, 1050.2);
  assert.equal(ob.bestBid, 1050.0);
  assert.ok(Math.abs(ob.spread - 0.2) < 1e-9);
  assert.equal(ob.askVol, 15.0);
  assert.equal(ob.bidVol, 20.0);
  assert.ok(Math.abs(ob.buyRatio + ob.sellRatio - 1) < 1e-9);
  assert.ok(ob.imbalance > 0);
  assert.ok(ob.liquidityClusters.length >= 2);
  assert.ok(ob.liquidityClusters.every((z) => z.origin === 'OBSERVED'));

  const fills = [
    { id: 'f1', price: 1050.1, size: 2.5, side: 'buy', ts: 1000 },
    { id: 'f2', price: 1050.0, size: 1.0, side: 'sell', ts: 1001 },
    { id: 'f3', price: 1050.2, size: 3.5, side: 'buy', ts: 1002 },
  ];
  const fl = OF.analyzeFills(fills);
  assert.equal(fl.buyVol, 6.0);
  assert.equal(fl.sellVol, 1.0);
  assert.equal(fl.delta, 5.0);
  assert.equal(fl.cvd, 5.0);
  assert.equal(fl.cvdSeries.length, 3);

  // Deduplication check
  const tracker = { seen: new Set(), sessionCvd: 0, history: [] };
  const m1 = OF.mergeCvdTracker(tracker, fills);
  assert.equal(m1.added, 3);
  assert.equal(m1.sessionCvd, 5.0);
  const m2 = OF.mergeCvdTracker(tracker, fills); // repeated poll
  assert.equal(m2.added, 0);
  assert.equal(m2.sessionCvd, 5.0);
}

// 5. API proxy /api/bot?action=orderflow (fail-closed, zero mock fallback, no new Vercel function)
{
  function makeMockRes() {
    return {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(p) { this.body = p; return this; },
    };
  }

  // Upstream failure returns 503 with observed: false (no fake numbers)
  const failHandler = createBotHandler({
    orderFlowProvider: async () => { throw new Error('Bitget timeout'); },
  });
  const resFail = makeMockRes();
  await failHandler({ method: 'GET', _nexoAction: 'orderflow', query: { symbol: 'ZECUSDT' }, headers: {} }, resFail);
  assert.equal(resFail.statusCode, 503);
  assert.equal(resFail.body.ok, false);
  assert.equal(resFail.body.observed, false);

  // Invalid symbol rejected
  const badHandler = createBotHandler({
    orderFlowProvider: async () => {
      const e = new Error('Cặp không hợp lệ');
      e.status = 400;
      e.code = 'INVALID_SYMBOL';
      throw e;
    },
  });
  const resBad = makeMockRes();
  await badHandler({ method: 'GET', _nexoAction: 'orderflow', query: { symbol: 'FAKEUSDT' }, headers: {} }, resBad);
  assert.equal(resBad.statusCode, 400);
  assert.equal(resBad.body.error, 'INVALID_SYMBOL');

  // Verify exactly 4 Vercel serverless functions remain in api/*.js
  const apiFiles = fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.js')).sort();
  assert.deepEqual(apiFiles, ['auth.js', 'bot.js', 'db-health.js', 'sync.js']);
}

// 6. Active BOT strategy unchanged (V5.9.2 intact; V5.9.3 adaptive-risk kept separate) & zero innerHTML in new module
{
  const botEngineSrc = fs.readFileSync(path.join(root, 'api/_lib/botEngine.js'), 'utf-8');
  assert.ok(!botEngineSrc.includes('libs.adaptive.evaluate'), 'Active BOT runTick must keep V5.9.2 strategy unchanged');
  const ofSrc = fs.readFileSync(path.join(root, 'public/orderflow.js'), 'utf-8');
  assert.ok(!/\.innerHTML\b/.test(ofSrc), 'orderflow.js must use safe DOM APIs (zero innerHTML)');
}

console.log('V5.9.2.1 terminal suite: dynamic price axis, right alignment, pill collision guard, future space, Order Flow/CVD/clusters, fail-closed proxy & V5.9.2 BOT integrity PASS');
