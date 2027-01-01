import assert from 'node:assert/strict';
import { defaultWorkspaceState } from '../api/_lib/constants.js';
import { switchExecutionMode } from '../api/_lib/modeProfiles.js';
let now=100000, state=defaultWorkspaceState(now);
state.cash=92.85;state.closed=20;state.locked=true;
let snapshot={state, importedEventKeys:['legacy-1'], revision:81, activeMode:null, profiles:{}, unresolved:false, demoHistory:false};
let bot={state:'STOPPED',execId:null}, flat=true, verified=true, available=0, commits=0;
const storage={
 getModeControl:async()=>({supported:true}),
 getModeSnapshot:async()=>structuredClone(snapshot),
 getBotLock:async()=>bot,
 commitModeProfile:async arg=>{commits++;snapshot={...snapshot,state:arg.state,profiles:arg.profiles,activeMode:arg.targetMode,importedEventKeys:arg.importedEventKeys,revision:arg.expectedRevision+1};return {ok:true,revision:snapshot.revision};}
};
const adapter={isConfigured:()=>true,checkFlatAccount:async()=>({flat,verified}),getBalance:async()=>({mode:'bitget-demo',available})};
const go=(targetMode,extra={})=>switchExecutionMode({storage,targetMode,configuredMode:'bitget-demo',expectedRevision:snapshot.revision,confirm:true,now,adapter,...extra});
assert.equal((await go('live')).error,'MODE_CONFIRMATION_REQUIRED');
assert.equal((await go('paper',{expectedRevision:80})).error,'REVISION_CONFLICT');
snapshot.demoHistory=true;assert.equal((await go('paper')).error,'LEGACY_PROVENANCE_UNKNOWN');snapshot.demoHistory=false;
flat=false;assert.equal((await go('bitget-demo')).error,'DEMO_EXPOSURE_UNVERIFIED');flat=true;
snapshot.unresolved=true;assert.equal((await go('paper')).error,'LOCAL_EXPOSURE');snapshot.unresolved=false;
bot.state='RUNNING';assert.equal((await go('paper')).error,'BOT_NOT_STOPPED');bot.state='STOPPED';
flat=false;assert.equal((await go('paper')).ok,true);flat=true;assert.equal(snapshot.state.cash,92.85);assert.equal(snapshot.state.closed,20);assert.deepEqual(snapshot.importedEventKeys,['legacy-1']);assert.equal(snapshot.state.locked,true);
assert.equal((await go('bitget-demo')).error,'DEMO_BALANCE_UNAVAILABLE');
available=25;assert.equal((await go('bitget-demo')).ok,true);assert.equal(snapshot.state.cash,25);assert.equal(snapshot.state.closed,0);assert.equal(snapshot.state.locked,true);assert.equal(snapshot.profiles.paper.state.cash,92.85);
snapshot.state.cash=22;snapshot.state.closed=2;flat=false;assert.equal((await go('paper')).error,'DEMO_EXPOSURE_UNVERIFIED');flat=true;assert.equal((await go('paper')).ok,true);assert.equal(snapshot.state.cash,92.85);assert.equal(snapshot.state.closed,20);assert.equal(snapshot.profiles['bitget-demo'].state.cash,22);
assert.equal((await go('bitget-demo')).ok,true);assert.equal(snapshot.state.cash,22);assert.equal(snapshot.state.closed,2);assert.equal(snapshot.state.locked,true);assert.equal(commits,4);
console.log('Mode profiles: independent histories, legacy safety, zero balance, stopped BOT and locked risk PASS');

const { createBitgetDemoAdapter } = await import('../api/_lib/bitgetAdapter.js');
let planData=[], positionsData=[];
const mockAdapter=createBitgetDemoAdapter({env:{BITGET_DEMO_API_KEY:'key',BITGET_DEMO_API_SECRET:'secret',BITGET_DEMO_PASSPHRASE:'pass',BITGET_DEMO_API_VERSION:'v3-uta'},fetchFn:async (url,opts)=>{
  const path=new URL(url).pathname;assert.equal(opts.method,'GET');assert.equal(opts.headers.paptrading,'1');
  const data=path.endsWith('/settings')?{holdMode:'hedge_mode'}:path.endsWith('/current-position')?positionsData:path.endsWith('/unfilled-orders')?{list:[]}:path.endsWith('/unfilled-strategy-orders')?planData:null;
  return {ok:true,status:200,json:async()=>({code:'00000',data})};
}});
assert.equal((await mockAdapter.checkFlatAccount()).flat,true);
planData=[{orderId:'pending'}];assert.equal((await mockAdapter.checkFlatAccount()).flat,false);
planData=[];positionsData={unexpected:[]};assert.equal((await mockAdapter.checkFlatAccount()).verified,false);
console.log('Full USDT Futures exposure check fails closed on pending plans/malformed response PASS');
