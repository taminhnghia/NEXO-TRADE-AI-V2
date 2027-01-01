import assert from 'node:assert/strict';
import { createBitgetDemoAdapter, createLiveAdapter } from '../api/_lib/bitgetAdapter.js';

export async function testUtaDemoPreflight() {
  const env = { BITGET_DEMO_API_KEY:'mock', BITGET_DEMO_API_SECRET:'mock', BITGET_DEMO_PASSPHRASE:'mock', BITGET_DEMO_API_VERSION:'v3-uta' };
  const calls = [];
  let available = '0';
  let holdMode = 'hedge_mode';
  let mismatch = false;
  let absent = false;
  const response = (data, code='00000', msg='success') => ({ok:true,status:200,json:async()=>({code,msg,data})});
  const fetchFn = async (url, opts) => {
    const path = new URL(url).pathname;
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({path,body,method:opts.method});
    assert.equal(opts.headers.paptrading,'1');
    assert.ok(!path.includes('/api/v2/'), 'UTA must not fall back to Classic');
    if(path.endsWith('/account/settings')) return response({holdMode});
    if(path.endsWith('/market/instruments')) {
      if(absent) return response(null,'40034','Parameter does not exist');
      return response([{symbol:mismatch?'ETHUSDT':'BTCUSDT',minOrderQty:'0.001',maxOrderQty:'2',minOrderAmount:'5',quantityPrecision:'3',pricePrecision:'2',maxLeverage:'125'}]);
    }
    if(path.endsWith('/account/assets')) return response({accountEquity:available,assets:[{coin:'USDT',equity:available,available}]});
    if(path.endsWith('/trade/place-order')) return response({orderId:'mock-order',clientOid:body.clientOid});
    throw Error('unexpected mock request '+path);
  };
  const adapter = createBitgetDemoAdapter({env,fetchFn});
  const order = {symbol:'BTCUSDT',side:'buy',qty:0.002,clientOid:'test_one',stopLoss:90000,takeProfit:110000};
  const posts = () => calls.filter(c=>c.method==='POST');
  const inst = await adapter.getInstrument('BTCUSDT');
  assert.equal(inst.minTradeNum,0.001); assert.equal(inst.maxTradeNum,2); assert.equal(inst.tradeNumScale,3); assert.equal(inst.priceScale,2); assert.equal(inst.minTradeAmount,5);
  await assert.rejects(()=>adapter.placeOrder(order),{code:'DEMO_NO_AVAILABLE_BALANCE'});
  mismatch=true; await assert.rejects(()=>adapter.placeOrder(order),{code:'DEMO_SYMBOL_UNAVAILABLE'}); mismatch=false;
  absent=true; await assert.rejects(()=>adapter.getInstrument('ZECUSDT'),{code:'DEMO_SYMBOL_UNAVAILABLE'}); absent=false;
  assert.equal(posts().length,0);
  available='100';
  await assert.rejects(()=>adapter.placeOrder({...order,qty:0.0001}),{code:'QTY_BELOW_MIN'});
  await assert.rejects(()=>adapter.placeOrder({...order,qty:0.0015}),{code:'INVALID_QTY_PRECISION'});
  await adapter.placeOrder(order);
  assert.equal(posts().at(-1).body.posSide,'long'); assert.equal(posts().at(-1).body.reduceOnly,undefined);
  assert.equal(posts().at(-1).body.stopLoss,'90000'); assert.equal(posts().at(-1).body.takeProfit,'110000');
  await adapter.placeOrder({...order,side:'sell',clientOid:'test_short'});
  assert.equal(posts().at(-1).body.posSide,'short');
  available='0';
  await adapter.closePosition({symbol:'BTCUSDT',side:1,qty:0.002,clientOid:'close_long'});
  assert.equal(posts().at(-1).body.side,'sell'); assert.equal(posts().at(-1).body.posSide,'long');
  await adapter.closePosition({symbol:'BTCUSDT',side:-1,qty:0.002,clientOid:'close_short'});
  assert.equal(posts().at(-1).body.side,'buy'); assert.equal(posts().at(-1).body.posSide,'short');
  holdMode='one_way_mode';
  const oneWay = createBitgetDemoAdapter({env,fetchFn});
  await oneWay.closePosition({symbol:'BTCUSDT',side:1,qty:0.002,clientOid:'one_way_close'});
  assert.equal(posts().at(-1).body.reduceOnly,'yes'); assert.equal(posts().at(-1).body.posSide,undefined);
  await assert.rejects(()=>createLiveAdapter().placeOrder(order),{code:'LIVE_TRADING_DISABLED'});
  console.log('UTA Demo preflight: PASS (mocked, no external orders)');
}

await testUtaDemoPreflight();
