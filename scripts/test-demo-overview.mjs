import assert from 'node:assert/strict';
import { readDemoOverview, createBitgetDemoAdapter } from '../api/_lib/bitgetAdapter.js';
const env = { BITGET_DEMO_API_KEY:'mock-key', BITGET_DEMO_API_SECRET:'mock-secret', BITGET_DEMO_PASSPHRASE:'mock-pass', BITGET_DEMO_API_VERSION:'v3-uta' };
const calls=[];
let authFail=false, assetFail=false;
const reply = (data,code='00000') => ({ok:true,status:200,json:async()=>({code,data})});
const adapter = createBitgetDemoAdapter({env,fetchFn:async(url,opts)=>{
  const u=new URL(url); calls.push(u.pathname);
  assert.equal(opts.method,'GET');assert.equal(opts.headers.paptrading,'1');
  if(u.pathname.endsWith('/account/settings')) return authFail?reply(null,'40009'):reply({holdMode:'hedge_mode'});
  if(u.pathname.endsWith('/account/assets')) return assetFail?reply(null,'40009'):reply({accountEquity:'0',assets:[]});
  if(u.pathname.endsWith('/market/instruments')){
    const sym=u.searchParams.get('symbol');
    if(sym==='ZECUSDT')return reply(null,'40034');
    if(sym==='SOLUSDT')throw Error('network unavailable');
    if(sym==='XRPUSDT')return reply([{symbol:sym,symbolStatus:'suspend'}]);
    return reply([{symbol:sym,minOrderQty:'0.001',quantityPrecision:'3',pricePrecision:'2'}]);
  }
  throw Error('unexpected call');
}});
let d=await readDemoOverview(adapter,123);
assert.equal(d.authenticated,true);
assert.equal(d.balanceStatus,'zero_or_unavailable');
assert.deepEqual(d.balance,{equity:0,available:0});
assert.equal(d.symbols.find(x=>x.symbol==='ZECUSDT').status,'unsupported');
assert.equal(d.symbols.find(x=>x.symbol==='BTCUSDT').status,'supported');
assert.equal(d.symbols.find(x=>x.symbol==='SOLUSDT').status,'unknown');
assert.equal(d.symbols.find(x=>x.symbol==='XRPUSDT').status,'not_trading');
assert.equal(d.ok,false);
assert.ok(!JSON.stringify(d).includes('mock-secret'));
assetFail=true; d=await readDemoOverview(adapter);assert.equal(d.balance,null);assert.equal(d.balanceStatus,'unknown');
authFail=true; const count=calls.length;d=await readDemoOverview(adapter);assert.equal(d.authenticated,false);assert.equal(calls.length,count+1);
const noKeys=await readDemoOverview(createBitgetDemoAdapter({env:{}}));assert.equal(noKeys.configured,false);
console.log('Demo overview: PASS (read-only mock)');
