'use strict';
(()=>{
const $=id=>document.getElementById(id),format=n=>Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6}), money=n=>Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),set=(id,v)=>$(id).textContent=v;
let pair=$('marketSymbol').value,frame=$('fFrame').value,bars=[],quote=null,fetching=false,token=0,historyOk=false,running=false,positions={Bot:null,"Thủ công":null},pendingCloseOrders=[],base=100,cash=100,closed=0,wins=0,locked=false,logs=[],lastSignal=0,pending=0,lastBar=0,cfg=null,note='Đợi dữ liệu thật.',coolUntil=0,lastPaint=0,cycle=0,session=Date.now(),targetHit=false,signalSide=0,storageIssue=false,unusedCloudFlag=false;
const ms=()=>({'1m':60000,'5m':300000,'15m':900000,'1H':3600000}[frame]),fresh=()=>quote&&quote.symbol===pair&&Date.now()-quote.ts<=20000&&quote.ts<=Date.now()+20000,validHistory=()=>historyOk&&bars.length>=80&&Date.now()-bars.at(-1).t<=2*ms()+15000;
const active=()=>Object.values(positions).filter(Boolean),bot=()=>positions.Bot,manualPos=()=>positions["Thủ công"],any=()=>active().length>0,P=window.NexoPortfolio;
let cloudReady=false, cloudBotState=null, cloudHealth=null, cloudRevision=-1, cloudPair=null, cloudFrame=null, cloudStrategyKey=null, cloudLastError='', cloudLastErrorCode='', cloudRetryCount=0, cloudSchemaReady=true, cloudSchemaMissing=[];
function setCloudState(e){
 const d=e.detail||{},ws=d.workspace,s=ws?.state;
 cloudLastError=d.lastSyncError||'';
 cloudLastErrorCode=d.lastSyncErrorCode||'';
 cloudRetryCount=Number(d.syncRetryCount||0);
 cloudSchemaReady=d.schemaReadiness?.ready!==false;
 cloudSchemaMissing=cloudSchemaReady?[]:[...(d.schemaReadiness?.missingTables||[]),...(d.schemaReadiness?.missingColumns||[]),...(d.schemaReadiness?.rlsIssues||[])];
 cloudReady=d.ready===true && !!s;
 if(!cloudReady){running=false;cloudBotState=null;cloudHealth=null;cloudRevision=-1;cloudPair=null;cloudFrame=null;cloudStrategyKey=null;positions={Bot:null,'Thủ công':null};pendingCloseOrders=[];logs=[];closed=wins=0;note=cloudLastError?(cloudLastErrorCode?`[${cloudLastErrorCode}] ${cloudLastError}`:cloudLastError):cloudRetryCount>0?`Đang thử đồng bộ lại (${cloudRetryCount})…`:'Chưa nhận được dữ liệu Neon; không thao tác giao dịch.';render();draw();return;}
 if(Number(ws.revision)<cloudRevision)return;
 cloudRevision=Number(ws.revision);
 base=s.base;cash=s.cash;closed=s.closed;wins=s.wins;locked=!!s.locked;targetHit=!!s.targetHit;logs=s.logs||[];positions=s.positions||{Bot:null,'Thủ công':null};pendingCloseOrders=s.pendingCloseOrders||[];cycle=s.cycle;session=s.session;
 running=d.bot?.state==='RUNNING';cloudBotState=d.bot?.state||'STOPPED';cloudHealth=d.executionHealth;
 note='Dữ liệu Neon · rev '+cloudRevision; $('fCapital').value=base;
 const st=s.strategy||{}, key=JSON.stringify(st);
 if(key!==cloudStrategyKey){cloudStrategyKey=key;for(const [id,k,m] of [['fMargin','margin',1],['fLev','lev',1],['fFee','fee',100],['fTp','tp',100],['fSl','sl',100],['fRisk','risk',1],['fTarget','target',1],['fEarly','early',1],['fPeak','peak',1],['fRecover','recover',1],['fMaxHold','maxHold',1]])if(Number.isFinite(st[k]))$(id).value=st[k]*m;$('fMode').value=s.marginMode||'isolated';}
 if(s.pair!==cloudPair||s.frame!==cloudFrame||((running||any())&&(pair!==s.pair||frame!==s.frame))){
   cloudPair=s.pair;cloudFrame=s.frame;const changedPair=pair!==s.pair,changedFrame=frame!==s.frame;pair=s.pair;frame=s.frame;$('marketSymbol').value=pair;$('fPair').value=pair;$('fFrame').value=frame;set('fPairTitle',pair);$('exchangeLink').href='https://www.bitget.com/vi/futures/usdt/'+pair;if(changedPair||changedFrame){bars=[];historyOk=false;quote=null;token++;$('marketSymbol').dispatchEvent(new Event('change'));loadBars();}
 }
 paintQuote();render();draw();
}
window.addEventListener('nexo-cloud-state',setCloudState);
const serverAction=async(action,detail)=>window.NexoCloud?.tradeAction?.(action,detail)||{ok:false,message:'Cloud chưa kết nối.'};
function showResult(r,msg){if(!r?.ok)window.NexoNotify?.push(r?.message||'Máy chủ chưa xác nhận thao tác.','bad');else window.NexoNotify?.push(msg,'good');render();draw();}
function strategyDirty(){try{const c=read(),st=JSON.parse(cloudStrategyKey||'{}');return c.mode!==st.marginMode||Object.keys(c).some(k=>k!=='mode'&&Math.abs(Number(c[k])-Number(st[k]))>1e-9);}catch{return true;}}
const cloudTradeReady=()=>cloudReady&&cloudSchemaReady&&window.NexoCloud?.isReady?.()===true&&pair===cloudPair&&frame===cloudFrame;
// Protective exits and SL/TP management remain available even when risk lock, BOT stop, 48h expiry, or pair/frame mismatch blocks new entries.
const cloudExitReady=()=>cloudReady&&(typeof window.NexoCloud?.canProtectiveExit==='function'?window.NexoCloud.canProtectiveExit()===true:window.NexoCloud?.isReady?.()===true);
function change(){let next=$('marketSymbol').value;if(any()||running){$('marketSymbol').value=pair;$('fPair').value=pair;return}pair=next;frame=$('fFrame').value;$('fPair').value=pair;$('exchangeLink').href='https://www.bitget.com/vi/futures/usdt/'+pair;set('fPairTitle',pair);bars=[];historyOk=false;$('marketAnalysis').textContent='Đợi dữ liệu của cặp mới.';$('fibAnalysis').textContent='Đợi dữ liệu của cặp mới.';quote=null;lastSignal=0;lastBar=0;token++;paintQuote();draw();loadBars()}
$('fPair').onchange=()=>{$('marketSymbol').value=$('fPair').value;$('marketSymbol').dispatchEvent(new Event('change'))};
$('marketSymbol').addEventListener('change',change);$('fFrame').onchange=change;
let signalReason='Đợi đủ dữ liệu';
function signal(){let result=window.NexoProtection.signal(bars,window.NexoIndicators.compute(bars));signalReason=result.reason;return result.side}
function botStats(){return window.NexoProtection.stats(logs,session,'Bot')}
async function loadBars(){if(fetching)return;fetching=true;let k=token,m=ms(),s=pair,f=frame;try{
 let end=Math.floor(Date.now()/m)*m,latest=bars.length?bars.at(-1).t:0,merged=new Map(bars.map(x=>[x.t,x])),need=bars.length<600?6:1;
 for(let page=0;page<need;page++){
  let u=new URL('https://api.bitget.com/api/v3/market/history-candles');Object.entries({category:'USDT-FUTURES',symbol:s,interval:f,endTime:end,limit:100,type:'market'}).forEach(([a,b])=>u.searchParams.set(a,b));
  let r=await fetch(u,{cache:'no-store',signal:AbortSignal.timeout(12000)}),j=await r.json();if(k!==token)return;if(!r.ok||j.code!=='00000'||!Array.isArray(j.data)){if(page===0)throw Error('API chưa trả nến');break}
  let batch=j.data.map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:window.NexoCandleInspector.numberOrNull(x[5]),turnover:window.NexoCandleInspector.numberOrNull(x[6])})).filter(x=>x.t+m<=Date.now()&&x.t<end);
  if(!batch.length)break;for(let x of batch)merged.set(x.t,x);let next=Math.min(...batch.map(x=>x.t));if(next>=end)break;end=next;if(merged.size>=600&&page>0)break;
 }
 let sorted=[...merged.values()].sort((a,b)=>a.t-b.t),a=[];for(let i=sorted.length-1;i>=0;i--){let x=sorted[i];if(![x.t,x.o,x.h,x.l,x.c].every(Number.isFinite)||x.l<=0||x.h<Math.max(x.o,x.c)||x.l>Math.min(x.o,x.c)||(a.length&&a[0].t-x.t!==m))break;a.unshift(x);if(a.length>=800)break}
 if(a.length<80||Date.now()-a.at(-1).t>2*m+15000)throw Error('Nến thiếu, quá hạn hoặc không hợp lệ');
 bars=a;historyOk=true;set('fCandleStatus',a.length+' nến đã đóng · '+s+' · '+f+' · '+new Date(a.at(-1).t+m).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}));lastBar=a.at(-1).t;signalSide=signal();renderAnalysis();renderFib();draw();render()
 }catch(e){if(k===token){historyOk=false;$('marketAnalysis').textContent='Luồng nến không hợp lệ; không dùng phân tích cũ.';$('fibAnalysis').textContent='Luồng nến không hợp lệ.';set('fCandleStatus','Không tải được nến thật: '+e.message);draw();render()}}finally{fetching=false;if(k!==token)loadBars()}}
function renderFib(){let box=$('fibAnalysis'),r=window.NexoFibonacci.analyze(bars,ms()),f=v=>Number.isFinite(v)?format(v):'—';box.replaceChildren();let t=document.createElement('table'),head=t.insertRow();for(let label of ['Khung / nến','Nhịp xác nhận','Golden Pocket','38,2 / 50 / 78,6%','127,2 / 161,8 / 261,8%','Trạng thái']){let th=document.createElement('th');th.textContent=label;head.append(th)}for(let row of r.rows){let g=row.swing,levels=g?Object.fromEntries(g.levels.map(x=>[x.ratio,x.price])):{},tr=t.insertRow();for(let v of [row.frame+' / '+row.count,g?(g.direction===1?'Tăng ':'Giảm ')+f(g.start.price)+' → '+f(g.end.price):'Chưa đủ pivot',g?g.golden.map(f).join(' – '):'—',[levels[.382],levels[.5],levels[.786]].map(f).join(' / '),g?g.extensions.map(x=>f(x.price)).join(' / '):'—',g?({within:'Trong nhịp',invalidated:'Đã vượt điểm gốc',extended:'Đã vượt cực trị'}[g.status])+' · hồi '+(g.retrace*100).toFixed(1)+'%':'Chưa đủ dữ liệu'])tr.insertCell().textContent=v}box.append(t);let caption=document.createElement('p');caption.textContent=r.clusters.length?'Vùng hội tụ gần giá: '+r.clusters.map(x=>f(x.price)+' ('+x.frames.join(', ')+')').join(' · '):'Chưa có cụm hội tụ từ ít nhất hai khung hợp lệ.';box.append(caption)}
function renderAnalysis(){let x=window.NexoMarketAnalysis.compute(bars,ms()),box=$('marketAnalysis');if(!x){box.textContent='Chưa đủ 201 nến.';return}let f=v=>Number.isFinite(v)?format(v):'Chưa đủ dữ liệu',gap=g=>g?(g.side===1?'Gap tăng ':'Gap giảm ')+f(g.lo)+' – '+f(g.hi):'Không phát hiện';let rows=[['Dow / HH–HL',x.trend],['MSB · phá pivot',x.msb],['Swing high / low',f(x.h)+' / '+f(x.l)],['EQH / EQL (ngưỡng 0,15 ATR)',f(x.eqh)+' / '+f(x.eql)],['FVG chưa chạm',gap(x.fvg)],['IFVG · gap đã bị đóng xuyên',gap(x.ifvg)],['PDH / PDL · UTC',f(x.pdh)+' / '+f(x.pdl)],['VWAP ngày · ước tính OHLCV',f(x.vwap)],['ATR14 / ADX14',f(x.atr)+' / '+f(x.adx)],['+DI / −DI',f(x.diPlus)+' / '+f(x.diMinus)],['Williams %R14',f(x.wr)],['KAMA 10/2/30',f(x.kama)],['Ichimoku Tenkan / Kijun',f(x.tenkan)+' / '+f(x.kijun)],['Heikin Ashi',x.ha],['LinReg20 · dốc giá/nến',f(x.linreg)],['Hộp 20 nến · xấp xỉ Darvas',f(x.darvasHigh)+' / '+f(x.darvasLow)],['Fibo 100 nến · 38,2/50/61,8%',f(x.fib382)+' / '+f(x.fib50)+' / '+f(x.fib618)]];let tb=document.createElement('table');for(let [k,v] of rows){let r=tb.insertRow();r.insertCell().textContent=k;r.insertCell().textContent=v}box.replaceChildren(tb)}
function read(manual=false){let get=(i,a,b)=>{let v=Number($(i).value);if(!Number.isFinite(v)||v<a||v>b)throw Error('Thông số ngoài giới hạn: '+i);return v};let margin=get(manual?'mMargin':'fMargin',1,Math.min(base,100000)),lev=get(manual?'mLev':'fLev',1,30),fee=get('fFee',0,.5)/100,tp=get('fTp',.2,3)/100,sl=get('fSl',.2,3)/100,risk=get('fRisk',.5,10),target=get('fTarget',.1,30),early=get('fEarly',5,50),peak=get('fPeak',5,50),recover=get('fRecover',1,20),maxHold=get('fMaxHold',0,240);if(tp<=fee*2)throw Error('TP1 phải lớn hơn phí hai chiều.');if(manual&&!$('mStop').value&&!$('mTake').value&&margin*lev*(sl+2*fee)>base*risk/100)throw Error('Lỗ ước tính ở SL với toàn bộ vị thế vượt giới hạn phiên. Giảm ký quỹ hoặc đòn bẩy.');return{margin,lev,fee,tp,sl,risk,target,early,peak,recover,maxHold,mode:window.NexoMarginMode.normalize($('fMode').value)}}
const markPrice=()=>Number.isFinite(quote?.mark)&&quote.mark>0?quote.mark:quote?.p;
$('labRun').onclick=()=>{const box=$('labResult');try{if(!validHistory()||bars.length<250)throw Error('Cần ít nhất 250 nến đã đóng hợp lệ.');const series=bars.slice(),d=window.NexoIndicators.compute(series),atr=[];let avg=0;for(let i=0;i<series.length;i++){const b=series[i],p=series[i-1];const tr=Math.max(b.h-b.l,p?Math.abs(b.h-p.c):0,p?Math.abs(b.l-p.c):0);avg=i<14?(avg*i+tr)/(i+1):(avg*13+tr)/14;atr.push(i>=13?avg:null)}const config=read(),out=window.NexoStrategyLab.runParallelSimulation(series,d,atr,window.NexoStrategyLab.STRATEGY_IDS,{base,lev:config.lev,fee:config.fee,sl:config.sl,stepMs:ms(),startIdx:Math.max(201,Math.floor(series.length*.8)),riskPct:Math.min(config.risk,.75),slip:.0002,spread:.0001,funding:.0001});box.replaceChildren();const p=document.createElement('p');p.textContent=pair+' · '+frame+' · 20% nến cuối · Chia ngân sách rủi ro cho '+out.riskSplitFactor+' chiến lược. Không thay đổi BOT.';box.append(p);const t=document.createElement('table'),head=t.insertRow();for(const v of ['Chiến lược','Lệnh đã đóng','Lãi/lỗ (USDT)','Profit factor','Drawdown %']){const th=document.createElement('th');th.textContent=v;head.append(th)}const fmt=v=>Number.isFinite(v)?v.toFixed(3):'—';for(const x of out.strategies){const row=t.insertRow();const values=x.strategyId==='ORDER_FLOW'?[x.strategyId,'—','Thiếu snapshot thật','—','—']:[x.strategyId,x.trades,fmt(x.netProfit),fmt(x.profitFactor),fmt(x.maxDrawdownPct)];for(const v of values)row.insertCell().textContent=String(v??'—')}box.append(t)}catch(e){box.textContent=e.message}};
$('edgeRun').onclick=()=>{try{if(!validHistory())throw Error('Cần dữ liệu nến đã đóng hợp lệ.');const config=read(),result=window.NexoEdgeResearch.compare(bars,{sl:config.sl,tp:config.tp,fee:config.fee,slip:.0002}),box=$('edgeResult');if(!result)throw Error('Cần ít nhất 400 nến đã đóng.');box.replaceChildren();const t=document.createElement('table'),head=t.insertRow();for(const name of ['Bộ lọc','Tập dữ liệu','Số lệnh','Win rate','Net R','Expectancy R/lệnh','Profit factor','Drawdown R','Thua liên tiếp','Đang mở']){let th=document.createElement('th');th.textContent=name;head.append(th)}for(const x of result.rows){const row=t.insertRow(),num=v=>Number.isFinite(v)?v.toFixed(2):'—';for(const v of [x.name,x.sample,x.count,x.winRate===null?'—':(100*x.winRate).toFixed(1)+'%',num(x.net),num(x.expectancy),num(x.pf),num(x.drawdown),x.maxStreak,x.open?'1':'0'])row.insertCell().textContent=v}box.append(t);const note=document.createElement('p');note.textContent=pair+' · '+frame+' · '+result.total+' nến · R = rủi ro SL ban đầu trước phí. Mẫu ngắn, không đủ để khẳng định edge. Chỉ nghiên cứu; không thay đổi BOT.';box.append(note)}catch(e){set('edgeResult',e.message)}};
const unreal=(p)=>fresh()?(p?P.pnl(p,markPrice()):P.unreal(active(),markPrice())):0;
function liquidation(p){return p.cfg.mode==='cross'?P.crossPool(cash,active(),markPrice()||p.entry).price:window.NexoMarginMode.liquidation({entry:p.entry,qty:p.qty,side:p.side,mode:p.cfg.mode,cash,margin:p.margin})}
function paintQuote(){let q=fresh()?quote:null;for(let [id,n] of [['fPrice',q?.p],['fMark',q?.mark],['fBid',q?.b],['fAsk',q?.a]])set(id,Number.isFinite(n)&&n>0?format(n):'—');set('fFunding',q&&Number.isFinite(q.funding)?(q.funding*100).toFixed(4)+'%':'—');set('fFresh',q?'Giá thật · '+q.transport+' · '+new Date(q.ts).toLocaleTimeString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})+' ICT':'Không có giá mới — không khớp lệnh ảo')}
function renderDemoPreflight(block){
 const ui=window.NexoTerminalUI;if(!ui||!document.documentElement)return;
 const mode=ui.getExecutionMode?.(),overview=ui.getDemoPreflight?.(),demo=mode==='bitget-demo';
 const status=$('demoTradeStatus'),balance=$('demoTradeBalance'),refresh=$('demoTradeRefresh'),save=$('demoTradeSave');
 if(!status||!balance||!refresh||!save)return;
 const item=overview?.symbols?.find(x=>x.symbol===pair),supported=overview?.symbols?.filter(x=>x.status==='supported').map(x=>x.symbol)||[];
 status.hidden=mode==='paper';
 $('demoTradeActions').hidden=!demo;
 $('demoTradeBalances').hidden=!demo;
 const en=document.documentElement.lang==='en';
 const stateText=block||(en?'Demo contract verified; server checks still apply.':'Hợp đồng Demo đã xác minh; máy chủ vẫn kiểm tra khi đặt lệnh.');
 status.textContent=stateText+(demo&&item?.status==='unsupported'&&supported.length?(en?' Supported: ':' Cặp được hỗ trợ: ')+supported.join(', '):'');
 status.className=block?'notice bad':'notice';
 const avail=overview?.balance?.available;
 balance.textContent=avail!=null&&Number.isFinite(Number(avail))?money(Number(avail))+' USDT':'—';
 $('demoTradeBalanceLabel').textContent=en?'Available on Bitget Demo: ':'Khả dụng trên Bitget Demo: ';
 $('cloudFreeLabel').textContent=demo?(en?'Cloud ledger (not exchange funds): ':'Sổ Cloud (không phải tiền trên sàn): '):(en?'Available in Paper: ':'Khả dụng mô phỏng: ');
 refresh.textContent=en?'Refresh Demo check':'Kiểm tra lại Demo';
 save.textContent=en?'Save Cloud settings':'Lưu cấu hình Cloud';
 save.hidden=pair===cloudPair&&frame===cloudFrame;
 save.disabled=!cloudReady||!window.NexoCloud?.canOpenNewOrders?.()||running||any();
 $('fLong').textContent=demo?'LONG Demo':(en?'LONG Paper':'LONG ảo');
 $('fShort').textContent=demo?'SHORT Demo':(en?'SHORT Paper':'SHORT ảo');
}
function render(){let mm=Number($('mMargin').value),ml=Number($('mLev').value),mn=mm*ml,manualError='';try{let mc=read(true);if(P.free(cash,active(),markPrice()||0)<mc.margin*(1+mc.lev*mc.fee))throw Error('Không đủ số dư cho ký quỹ và phí.')}catch(e){manualError=e.message}set('mNotional',Number.isFinite(mn)&&mn>0?money(mn)+' USDT':'—');let approx=mn*(Number($('fSl').value)/100+2*Number($('fFee').value)/100);set('mRisk',manualError||($('mStop').value||$('mTake').value?'SL/TP riêng: xác thực khi mở lệnh.':'Lỗ tại SL (ước tính, gồm phí): '+money(approx)+' USDT · chưa tính trượt giá.'));$('mRisk').className=manualError?'bad':'';let n=Number($('fMargin').value)*Number($('fLev').value),sl=Number($('fSl').value)/100,fee=Number($('fFee').value)/100,limit=base*Number($('fRisk').value)/100;set('fRiskPreview','Giá trị yêu cầu '+money(n)+' USDT · V5.1 tự giảm ký quỹ BOT theo ngân sách rủi ro 0,5% vốn và hạn mức phiên; chưa tính trượt giá.');set('fBotState',!cloudReady?(cloudLastErrorCode?'Chưa đồng bộ ('+cloudLastErrorCode+')':'Đang đồng bộ Cloud'):cloudHealth?.tickOverdue?'BOT mất nhịp':cloudBotState==='RUNNING'?'BOT Cloud hoạt động':cloudBotState==='PAUSED'?'BOT tạm dừng':'BOT đã dừng');set('fInfo',note+((cloudReady&&(strategyDirty()||pair!==cloudPair||frame!==cloudFrame))?' · Cấu hình thay đổi: lưu Cloud trước khi chạy BOT.':'')+(storageIssue?' · Không lưu được vào thiết bị; hãy xuất CSV.':''));set('fNav',cloudReady&&(fresh()||!any())?money(cash+unreal()):'—');set('fPnl',cloudReady?money(cash-base)+' ('+((cash-base)/base*100).toFixed(2)+'%)':'—');set('fWin',cloudReady&&closed?(wins/closed*100).toFixed(1)+'%':'—');set('fCount',cloudReady?closed:'—');let bs=botStats(),manualStats=window.NexoProtection.stats(logs,session,'Thủ công');set('fBotStats',!cloudReady?'—':bs.closed+' vị thế · '+bs.wins+' thắng / '+bs.losses+' thua · '+money(bs.net)+' USDT');set('fManualStats',!cloudReady?'—':manualStats.closed+' vị thế · '+manualStats.wins+' thắng / '+manualStats.losses+' thua · '+money(manualStats.net)+' USDT');
const canOpen=window.NexoCloud?.canOpenNewOrders?.()===true,canExit=cloudExitReady(),mp=manualPos(),entryBlock=window.NexoTerminalUI?.getEntryBlock?.(pair)||'';
renderDemoPreflight(entryBlock);
const schemaReason=!cloudSchemaReady?('DB_SCHEMA_MISSING'+(cloudSchemaMissing.length?' ('+cloudSchemaMissing.join(', ')+')':'')):'';
const botReasons=[];if(!cloudReady)botReasons.push(cloudLastErrorCode||'chưa đồng bộ Cloud');else{if(!cloudSchemaReady)botReasons.push(schemaReason);if(pair!==cloudPair||frame!==cloudFrame)botReasons.push('chưa lưu cặp/khung');if(!canOpen)botReasons.push('cần xác thực 48h');if(running)botReasons.push('BOT đang chạy');if(locked)botReasons.push('khóa bảo vệ vốn');if(bs.streak>=2)botReasons.push('chuỗi lỗ 2/2');}
const manualReasons=[];if(!cloudReady)manualReasons.push(cloudLastErrorCode||'chưa đồng bộ Cloud');else{if(!cloudSchemaReady)manualReasons.push(schemaReason);if(pair!==cloudPair||frame!==cloudFrame)manualReasons.push('cần lưu cặp/khung');if(!canOpen)manualReasons.push('cần xác thực 48h');if(mp)manualReasons.push('đã có vị thế thủ công');if(!fresh())manualReasons.push('chờ giá mới');if(manualError)manualReasons.push(manualError);}
if(entryBlock){botReasons.push(entryBlock);manualReasons.push(entryBlock);}
const exitHint=canExit&&any()?(fresh()?'Đóng/SL-TP bảo vệ khả dụng':'Đóng lệnh chờ báo giá mới'):(locked&&any()?'Vẫn ưu tiên đóng bảo vệ khi có báo giá':'');
set('fProtection',signalReason+' · Chuỗi lỗ BOT: '+bs.streak+'/2'+(botReasons.length&&!running?' · Chặn BOT: '+botReasons.join(', '):'')+(manualReasons.length?' · Chặn mở tay: '+manualReasons.join(', '):'')+(exitHint?' · '+exitHint:''));
$('fStart').disabled=!cloudTradeReady()||!canOpen||running||locked||bs.streak>=2||!!entryBlock;$('fStart').title=botReasons.join(' · ');
$('fStop').disabled=!cloudReady||cloudBotState==='STOPPED';
$('fClose').disabled=!canExit||!mp||!fresh();$('fCloseBot').disabled=!canExit||!bot()||!fresh();$('fCloseAll').disabled=!canExit||!any()||!fresh();
$('fClose').title=$('fClose').disabled?(!mp?'Chưa có vị thế thủ công':!fresh()?'Chờ báo giá mới':(cloudLastErrorCode||'Chưa đồng bộ Cloud')):'Đóng bảo vệ vị thế thủ công';
$('fCloseBot').title=$('fCloseBot').disabled?(!bot()?'Chưa có vị thế BOT':!fresh()?'Chờ báo giá mới':(cloudLastErrorCode||'Chưa đồng bộ Cloud')):'Đóng bảo vệ vị thế BOT';
$('fCloseAll').title=$('fCloseAll').disabled?(!any()?'Không có vị thế mở':!fresh()?'Chờ báo giá mới':(cloudLastErrorCode||'Chưa đồng bộ Cloud')):'Đóng bảo vệ tất cả vị thế';
$('mStop').disabled=$('mTake').disabled=!!mp;let edit=$('manualEdit');edit.hidden=!mp;$('mEditApply').disabled=!canExit||!fresh()||!mp;
if(mp&&render.editId!==mp.id){$('mEditStop').value=mp.stop;$('mEditTake').value=mp.cfg.manualProtection?.target??mp.entry*(1+mp.side*mp.cfg.tp);render.editId=mp.id}if(!mp)render.editId=null;
$('fLong').disabled=$('fShort').disabled=!cloudTradeReady()||!canOpen||!!mp||!fresh()||!!manualError||!!entryBlock;
$('fLong').title=$('fShort').title=manualReasons.join(' · ');
$('fReset').disabled=!cloudReady||!canOpen||cloudBotState!=='STOPPED'||any();
for(let id of ['fPair','marketSymbol','fFrame','fFee','fRisk','fTp','fSl','fTarget','fCapital','fEarly','fPeak','fRecover','fMaxHold'])$(id).disabled=running||any();
$('fCapital').disabled=true;
 for(let id of ['fMargin','fLev'])$(id).disabled=running||!!bot();
for(let id of ['mMargin','mLev'])$(id).disabled=!!mp;
function positionText(p,id){
 const el=$(id),en=document.documentElement.lang==='en',t=(vi,eng)=>en?eng:vi;
 if(!p){el.className='empty';set(id,cloudReady?t('Chưa có vị thế','No open position'):t('Chưa có dữ liệu Cloud','Cloud data unavailable'));return}
 el.className='positionSummary nexo-position-card';
 const valid=n=>typeof n==='number'&&Number.isFinite(n),price=n=>valid(n)&&n>0?format(n):'—',signed=(n,d=4)=>valid(n)?(n>0?'+':'')+n.toFixed(d):'—',tone=n=>!valid(n)?'':n>=0?'good':'bad';
 const mark=fresh()?markPrice():null,pnl=valid(mark)?unreal(p):null,roe=valid(pnl)&&p.margin>0?pnl/p.margin*100:null,liq=p.cfg.mode==='cross'&&!valid(mark)?null:liquidation(p),target=p.cfg.manualProtection?.target??(p.stage<3?p.entry*(1+p.side*p.cfg.tp*[1,1.5,2][p.stage]):null);
 const make=(tag,cls,txt)=>{const n=document.createElement(tag);n.className=cls;if(txt!==undefined)n.textContent=txt;return n};
 const metric=(label,value,cls='')=>{const n=make('div','nexo-position-metric');n.append(make('span','',label),make('strong',cls,value));return n};
 const head=make('div','nexo-position-head');head.append(make('strong','',pair),make('span',p.side===1?'nexo-side good':'nexo-side bad',p.side===1?'LONG':'SHORT'),make('span','nexo-position-chip',p.cfg.lev+'×'),make('span','nexo-position-chip',p.cfg.mode==='cross'?'Cross':'Isolated'));
 const profit=make('div','nexo-position-profit');profit.append(metric(t('Lãi/lỗ chưa ghi nhận','Unrealized P/L'),signed(pnl)+' USDT',tone(pnl)),metric('ROE',valid(roe)?signed(roe,2)+'%':'—',tone(roe)));
 const grid=make('div','nexo-position-grid');grid.append(metric(t('Khối lượng','Quantity'),valid(p.qty)?p.qty.toLocaleString('en-US',{maximumFractionDigits:8})+' '+pair.replace(/USDT$/,''):'—'),metric(t('Ký quỹ','Margin'),valid(p.margin)?money(p.margin)+' USDT':'—'),metric(t('Giá vào','Entry price'),price(p.entry)),metric(t('Giá đánh dấu','Mark price'),price(mark)),metric(t('Thanh lý ước tính','Est. liquidation'),price(liq),'nexo-liquidation'),metric(t('Lãi/lỗ đã ghi nhận','Realized P/L'),signed(p.real)+' USDT',tone(p.real)));
 const protect=make('div','nexo-position-protect');protect.append(metric(t('Chốt lời (TP)','Take profit (TP)'),valid(target)?price(target):t('Dừng động','Trailing')),metric(t('Cắt lỗ (SL)','Stop loss (SL)'),price(p.stop)));
 el.replaceChildren(head,profit,grid,protect);
 if(!valid(mark))el.append(make('span','nexo-position-stale',t('Chờ giá mới — không tính lãi/lỗ','Waiting for fresh price — P/L unavailable')));
}
positionText(bot(),'fPosBot');positionText(mp,'fPos');const posEn=document.documentElement.lang==='en';$('fBotSlot').hidden=!bot();$('fManualSlot').hidden=!mp;$('fPosEmpty').hidden=!!any();$('fPosEmpty').textContent=cloudReady?(posEn?'No open positions':'Chưa có vị thế'):(posEn?'Cloud data unavailable':'Chưa có dữ liệu Cloud');$('fManualSlotTitle').textContent=posEn?'Manual':'Thủ công';$('fTradeRail').classList.toggle('has-manual-position',!!mp);if(mp&&render.compactManualId!==mp.id){render.autoCollapsedTicket=$('manualTicket').open===true;$('manualTicket').open=false;edit.open=false;render.compactManualId=mp.id;}if(!mp&&render.compactManualId!=null){if(render.autoCollapsedTicket)$('manualTicket').open=true;render.compactManualId=null;render.autoCollapsedTicket=false;edit.open=false;}$('fPositionCount').textContent=String(active().length);$('fPositionPnl').textContent=cloudReady&&!any()?'0.00 USDT':cloudReady&&fresh()?(unreal()>=0?'+':'')+money(unreal())+' USDT':'—';$('fPositionPnl').className=cloudReady&&fresh()&&any()?(unreal()>=0?'good':'bad'):'';$('fPositionPnlLabel').textContent=posEn?'Total unrealized P/L':'Tổng lãi/lỗ chưa ghi nhận';$('fPosEdit').hidden=!mp;$('fPosEdit').disabled=!canExit||!fresh()||!mp;$('fPosEdit').textContent=posEn?'Edit TP/SL':'Chỉnh TP/SL';$('fClose').textContent=posEn?'Close position':'Đóng vị thế';$('fCloseBot').textContent=posEn?'Close BOT':'Đóng BOT';set('fFree',cloudReady?money(P.free(cash,active(),markPrice()||0))+' USDT':'—');
const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),table=(rows)=>rows.length?'<table><thead><tr><th>Thời gian</th><th>Nguồn / mã</th><th>Cặp</th><th>Sự kiện</th><th>Chiều</th><th>Ký quỹ</th><th>Đòn bẩy</th><th>Ký quỹ tối đa</th><th>Giá</th><th>Phí</th><th>P/L USDT</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(new Date(x.ts).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}))+'</td><td>'+esc(x.source)+' / '+esc(x.cycle)+'</td><td>'+esc(x.symbol)+'</td><td>'+esc(x.event)+'</td><td>'+esc(x.side)+'</td><td>'+window.NexoMarginMode.label(x.marginMode)+'</td><td>'+esc(x.leverage??'—')+'×</td><td>'+(x.marginLimit==null?'—':money(x.marginLimit))+'</td><td>'+format(x.price)+'</td><td>'+money(x.fee)+'</td><td>'+money(x.pl)+'</td></tr>').join('')+'</tbody></table>':(cloudReady?'Chưa có giao dịch.':'Chưa có dữ liệu Cloud.');
if(logs[0]!==render.lastEvent||render.lastCount===undefined||render.lastSession!==session){$('fLog').innerHTML=table(logs.slice(0,8));$('fFullLog').innerHTML=table(logs.slice(0,250));render.lastCount=logs.length;render.lastEvent=logs[0];render.lastSession=session}}
for(let id of ['mStop','mTake','mMargin','mLev','fMargin','fLev','fTp','fSl','fFee','fRisk','fTarget','fEarly','fPeak','fRecover','fMaxHold'])$(id).addEventListener('input',render);
$('fMode').addEventListener('change',render);
$('fStart').onclick=async()=>{const block=window.NexoTerminalUI?.getEntryBlock?.(pair);if(block){window.NexoNotify?.push(block,'bad');return;}if(!cloudTradeReady()||strategyDirty()){window.NexoNotify?.push('Lưu cấu hình Cloud trước khi chạy BOT.','bad');return;}const r=await window.NexoCloud?.botAction?.(cloudBotState==='PAUSED'?'resume':'start');showResult(r,'BOT Cloud đã nhận lệnh chạy.');};
$('fStop').onclick=async()=>{const r=await window.NexoCloud?.botAction?.('stop');showResult(r,'BOT Cloud đã dừng.');};
const openClose=(source)=>{if(!cloudExitReady()||!positions[source])return;window.NexoPositionClose?.open({source,mode:'single',defaultRatio:1});};
$('fPosEdit').onclick=()=>{if(!manualPos()||!cloudExitReady()||!fresh())return;const edit=$('manualEdit');edit.open=true;edit.scrollIntoView({block:'nearest'});$('mEditStop').focus({preventScroll:true});};
$('fClose').onclick=()=>openClose('Thủ công');$('fCloseBot').onclick=()=>openClose('Bot');
$('fCloseAll').onclick=()=>{if(cloudExitReady()&&any())window.NexoPositionClose?.open({mode:'group',group:'ALL'});};
async function manual(side){try{const block=window.NexoTerminalUI?.getEntryBlock?.(pair);if(block)throw Error(block);if(!cloudTradeReady()||manualPos()||!fresh())throw Error('Cần Cloud và báo giá mới, lưu cặp/khung trước khi mở lệnh.');let c=read(true),entry=side===1?quote.a:quote.b,stop=$('mStop').value,take=$('mTake').value;if((stop&&!take)||(!stop&&take))throw Error('Điền cả SL và TP.');const r=await serverAction('place-chart-order',{pair,side,price:entry,margin:c.margin,lev:c.lev,marginMode:c.mode,stop:stop?Number(stop):entry*(1-side*c.sl),target:take?Number(take):entry*(1+side*c.tp),reason:'Lệnh thủ công'});showResult(r,'Máy chủ đã mở lệnh mô phỏng.');}catch(e){window.NexoNotify?.push(e.message,'bad');}}
$('mEditApply').onclick=async()=>{if(!cloudExitReady()||!manualPos()||!fresh())return;showResult(await serverAction('adjust-protection',{source:'Thủ công',stop:Number($('mEditStop').value),target:Number($('mEditTake').value),currentPrice:markPrice()}),'Đã cập nhật SL/TP trên Cloud.');};
$('fLong').onclick=()=>manual(1);$('fShort').onclick=()=>manual(-1);
$('fReset').onclick=async()=>{try{const c=read();showResult(await serverAction('strategy-settings',{strategy:{...c,pair,frame,marginMode:c.mode}}),'Đã lưu cấu hình Cloud.');}catch(e){window.NexoNotify?.push(e.message,'bad');}};
$('fExport').onclick=()=>{let csv=['timestamp,session,cycle,source,symbol,event,side,margin_mode,leverage,margin_limit,price,quantity,fee_usdt,pnl_usdt',...logs.slice().reverse().map(x=>[new Date(x.ts).toISOString(),x.session,x.cycle,x.source,x.symbol,x.event,x.side,window.NexoMarginMode.normalize(x.marginMode),x.leverage,x.marginLimit,x.price,x.qty,x.fee,x.pl].map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(','))].join('\n');let u=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}));let a=document.createElement('a');a.href=u;a.download='nexo-futures-journal.csv';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};
function receive(q){if(q.symbol!==pair)return;quote=q;if(Date.now()-lastPaint>250){lastPaint=Date.now();paintQuote();render();draw()}}
window.addEventListener('nexo-demo-preflight',render);
$('demoTradeRefresh')?.addEventListener('click',async()=>{const btn=$('demoTradeRefresh');btn.disabled=true;try{await window.NexoTerminalUI?.refreshDemoPreflight?.();}finally{btn.disabled=false;render();}});
$('demoTradeSave')?.addEventListener('click',()=>{if(!$('fReset').disabled)$('fReset').click();});
window.addEventListener('nexo-quote',e=>receive(e.detail));window.addEventListener('nexo-stale',()=>{quote=null;paintQuote();render();draw()});
let indicatorBars=null,indicatorData=null,indActive='all',inspectPointer=null,inspectRaf=0,currentAxisWidth=56;
const inspector=window.NexoCandleInspector,tip=$('candleInspector');
function hideInspector(){tip.hidden=true;$('fChart').parentElement.classList.remove('inspecting');window.NexoUnifiedCandle=null}
function updateInspector(start,end,slots,plotWidth,rect,Y,top,bottom){
 if(!inspectPointer||!inspector){hideInspector();return null}
 const source=$(inspectPointer.id),r=source?.getBoundingClientRect();
 if(!r?.width||!r.height){hideInspector();return null}
 const x=inspectPointer.x-r.left,y=inspectPointer.y-r.top;
 const selected=inspector.indexAt(x,r.width-currentAxisWidth,start,end,slots);
 if(selected==null||y<0||y>=r.height-(source.id==='fChart'?25:0)){hideInspector();return null}
 const bar=bars[selected],m=inspector.metrics(bar);if(!m){hideInspector();return null}
 const priceX=(selected-start+.5)*plotWidth/slots;
 const cross={index:selected,priceX,priceY:source.id==='fChart'?y:null};
 const bodyTop=Math.min(Y(bar.o),Y(bar.c)),bodyBottom=bodyTop+Math.max(1,Math.abs(Y(bar.o)-Y(bar.c)));
 const onCandle=source.id==='fChart'&&(inspectPointer.pointerType==='touch'||(Math.abs(x-priceX)<=Math.max(.5,plotWidth/slots*.35)&&y>=Math.min(Y(bar.h),bodyTop)-4&&y<=Math.max(Y(bar.l),bodyBottom)+4))&&y>=top&&y<=bottom;
 // Publish structured candle metrics for the unified chart tooltip (prevents duplicate overlapping boxes).
 window.NexoUnifiedCandle=onCandle?{bar,metrics:m,frame,pair,historyOk,index:selected,priceX,priceY:y}:null;
 if(!onCandle){tip.hidden=true;$('fChart').parentElement.classList.remove('inspecting');return cross}
 // When the unified tooltip in chart-trading.js is active, suppress the legacy #candleInspector box.
 if(window.NexoChartTrading?.renderUnifiedTooltip){
  tip.hidden=true;
  $('fChart').parentElement.classList.add('inspecting');
  window.NexoChartTrading.renderUnifiedTooltip({x:priceX,y});
  return cross;
 }

 const fmt=v=>Number.isFinite(v)?format(v):'—',signed=(v,suffix='')=>(v>0?'+':'')+fmt(v)+suffix;
 set('ciTime',new Date(bar.t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',year:'numeric'})+' ICT · '+frame+(historyOk?'':' · dữ liệu cũ'));
 for(const [id,value] of Object.entries({ciOpen:fmt(bar.o),ciClose:fmt(bar.c),ciHigh:fmt(bar.h),ciLow:fmt(bar.l),ciChange:signed(m.change),ciPercent:signed(m.percent,'%'),ciRange:fmt(m.rangePercent)+'%',ciVolume:m.volume==null?'—':fmt(m.volume)+' '+pair.replace('USDT',''),ciTurnover:m.turnover==null?'—':fmt(m.turnover)+' USDT'}))set(id,value);
 for(const id of ['ciChange','ciPercent'])$(id).className=m.change>0?'good':m.change<0?'bad':'';
 tip.hidden=false;$('fChart').parentElement.classList.add('inspecting');
 const wrap=$('fChart').parentElement,wr=wrap.getBoundingClientRect(),ox=rect.left-wr.left,oy=rect.top-wr.top;
 const tw=tip.offsetWidth,th=tip.offsetHeight,gap=12;
 const anchorX=ox+priceX,anchorY=oy+(source.id==='fChart'?y:rect.height*.35);
 const maxX=Math.max(4,ox+plotWidth-tw-4),maxY=Math.max(4,oy+rect.height-th-4);
 const left=anchorX+gap+tw<=ox+plotWidth?anchorX+gap:anchorX-gap-tw;
 tip.classList.remove('on-right');tip.style.right='auto';
 tip.style.left=Math.max(4,Math.min(maxX,left))+'px';
 tip.style.top=Math.max(4,Math.min(maxY,anchorY-th/2))+'px';
 return {index:selected,priceX,priceY:source.id==='fChart'?y:null};
}
function crosshair(c,x,top,bottom){c.save();c.strokeStyle='#bacaddb0';c.lineWidth=1;c.setLineDash([3,4]);c.beginPath();c.moveTo(x,top);c.lineTo(x,bottom);c.stroke();c.restore()}
window.addEventListener('nexo-inspect',e=>{inspectPointer=e.detail;cancelAnimationFrame(inspectRaf);inspectRaf=requestAnimationFrame(draw)});

const ind=()=>{if(indicatorBars!==bars){indicatorBars=bars;indicatorData=window.NexoIndicators.compute(bars)}return indicatorData};
const indValue=v=>Number.isFinite(v)?Number(v).toFixed(2):'—';
const indAxisLabel=v=>Number(v).toLocaleString('en-US',{maximumFractionDigits:2,notation:Math.abs(v)>10000?'compact':'standard'});
// Numeric axes share the exact same dynamic right edge on every chart pane with 5px safe right margin.
function axisText(c,canvasWidth,label,y,axisW=currentAxisWidth){c.save();c.textAlign='right';c.fillText(label,canvasWidth-5,y,Math.max(24,axisW-10));c.restore()}
function buildIndicatorPlots(data){return [{id:'fRsi',series:[data.rsi6,data.rsi12,data.rsi24],colors:['#e9be72','#f183c6','#b59cff'],bounds:[0,100],guides:[30,70]},{id:'fMfi',series:[data.mfi],colors:['#e9be72'],bounds:[0,100],guides:[20,80]},{id:'fMacd',series:[data.dif,data.dea],colors:['#e9be72','#f183c6'],hist:data.hist,guides:[0]},{id:'fVol',series:[data.vol5,data.vol10],colors:['#e9be72','#f183c6'],hist:data.v,volume:true,guides:[0]}]}
function paintIndicators(data,start,end,slots,selected=null,axisW=currentAxisWidth){
 const last=x=>x[selected??end-1];set('fRsiValue','RSI (6/12/24): '+[data.rsi6,data.rsi12,data.rsi24].map(x=>indValue(last(x))).join(' / '));set('fMfiValue','MFI (14): '+indValue(last(data.mfi)));set('fMacdValue','MACD / DIF / DEA: '+[data.hist,data.dif,data.dea].map(x=>indValue(last(x))).join(' / '));set('fVolValue','Volume / MA5 / MA10: '+[data.v,data.vol5,data.vol10].map(x=>indValue(last(x))).join(' / ')+' '+pair.replace('USDT',''));
 let trend=data.st.dir[end-1],flip=data.st.flips.slice(0,end).findLastIndex(x=>x!==0),alert=$('fTrendAlert');alert.className='trendAlert '+(trend===1?'good':trend===-1?'bad':'');let flipText=flip>=0?' · '+(data.st.flips[flip]===1?'▲ MUA':'▼ BÁN')+' '+new Date(bars[flip].t+ms()).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):' · Chưa có đảo chiều trong lịch sử';set('fTrendAlert','Supertrend 10/3: '+(trend===1?'Tăng':trend===-1?'Giảm':'—')+flipText+(historyOk?'':' · Nến quá hạn'));
 set('fEmaValues','EMA 89: '+indValue(data.ema89[end-1])+' · EMA 200: '+indValue(data.ema200[end-1])+(bars.length<200?' · Chưa đủ 200 nến':''));
 const plots=buildIndicatorPlots(data);
 for(let p of plots){let cv=$(p.id),r=cv.getBoundingClientRect();if(!r.width||!r.height)continue;let d=Math.min(devicePixelRatio||1,2);cv.width=r.width*d;cv.height=r.height*d;let c=cv.getContext('2d');c.scale(d,d);c.font='10px system-ui';let series=p.series.map(x=>x.slice(start,end)),hist=p.hist?.slice(start,end),values=[...series.flat(),...(hist||[]),...(p.guides||[])].filter(Number.isFinite);if(!values.length||p.volume&&!hist.some(Number.isFinite)){c.fillStyle='#95a8b8';c.fillText('Không đủ dữ liệu thật',5,18);continue}let lo=p.bounds?.[0]??Math.min(...values),hi=p.bounds?.[1]??Math.max(...values);if(hi===lo){hi+=1;lo-=1}let w=r.width-axisW,h=r.height-6,Y=v=>4+(hi-v)/(hi-lo)*(h-6),dx=w/slots;c.strokeStyle='#223240';c.beginPath();c.moveTo(w+.5,0);c.lineTo(w+.5,r.height);c.stroke();for(let v of [...new Set([lo,hi,...p.guides])]){c.strokeStyle='#293746';c.beginPath();c.moveTo(0,Y(v));c.lineTo(w,Y(v));c.stroke();c.fillStyle='#a6b5c2';axisText(c,r.width,indAxisLabel(v),Y(v)+3,axisW)}if(hist)hist.forEach((v,i)=>{if(!Number.isFinite(v))return;let b=bars[start+i];c.fillStyle=(p.volume?b.c>=b.o:v>=0)?'#60c9b3':'#d92b47';c.fillRect(i*dx+1,Math.min(Y(0),Y(v)),Math.max(1,dx-2),Math.max(1,Math.abs(Y(v)-Y(0))))});series.forEach((line,j)=>{c.strokeStyle=p.colors[j];c.beginPath();let prev=false;line.forEach((v,i)=>{if(!Number.isFinite(v)){prev=false;return}let x=(i+.5)*dx;prev?c.lineTo(x,Y(v)):c.moveTo(x,Y(v));prev=true});c.stroke()});if(selected!==null)crosshair(c,(selected-start+.5)*dx,0,r.height)}
}
document.querySelectorAll('[data-ind]').forEach(b=>b.onclick=()=>{indActive=b.dataset.ind;document.querySelectorAll('[data-ind]').forEach(x=>x.classList.toggle('active',x.dataset.ind===indActive));draw()});
function draw(){
 $('chartInfoOverlay').classList.toggle('data-stale',!validHistory());const cv=$('fChart'),r=cv.getBoundingClientRect();if(!r.width||!r.height){hideInspector();return}const d=Math.min(devicePixelRatio||1,2);cv.width=r.width*d;cv.height=r.height*d;const c=cv.getContext('2d');c.scale(d,d);c.font='11px system-ui';
 if(!bars.length){hideInspector();set('fTrendAlert','Supertrend · đang đợi nến');set('fEmaValues','EMA 89 / 200: đang tải lịch sử');for(let id of ['fRsiValue','fMfiValue','fMacdValue','fVolValue'])set(id,'Chưa có dữ liệu thật');for(let id of ['fRsi','fMfi','fMacd','fVol']){let x=$(id),r=x.getBoundingClientRect();if(r.width){x.width=r.width;x.height=r.height}}c.fillStyle='#a6b5c2';c.textAlign='center';c.fillText('Đang chờ nến thật từ Bitget…',r.width/2,r.height/2);return}
 const viewport=window.NexoChartLayout?.setHistory(bars.length,bars.at(-1).t,ms())||{start:Math.max(0,bars.length-65),end:bars.length,offset:0}, {start,end,offset}=viewport,a=bars.slice(start,end),slots=a.length+Math.max(0,-offset),h=r.height-25,top=9,bottom=h-13,data=ind(),e5=data.ema5.slice(start,end),e20=data.ema20.slice(start,end),e89=data.ema89.slice(start,end),e200=data.ema200.slice(start,end),st=data.st.line.slice(start,end),q=offset<=0&&fresh()?quote:null,lines=[];

 if(q)lines.push({v:q.p,color:'#70e3cf',name:'Giá'});
 if(offset<=0)for(const pos of active()){lines.push({v:pos.entry,color:'#7ab4ff',name:'Entry'},{v:pos.stop,color:'#ff909e',name:'SL'});if(pos.cfg.manualProtection)lines.push({v:pos.cfg.manualProtection.target,color:'#82d6a5',name:'TP'});else if(pos.stage<3)lines.push({v:pos.entry*(1+pos.side*pos.cfg.tp*[1,1.5,2][pos.stage]),color:'#82d6a5',name:'TP'+(pos.stage+1)})}
 $('fChartPosition').hidden=!any()||offset>0;
 let values=a.flatMap(x=>[x.l,x.h]).concat(e5,e20,e89,e200,st,lines.map(x=>x.v)).filter(Number.isFinite),lo=Math.min(...values),hi=Math.max(...values),pad=Math.max((hi-lo)*.08,hi*.0002,1e-8);lo-=pad;hi+=pad;const yz=window.NexoChartLayout?.getYZoom()||1;if(yz!==1){let autoCenter=(lo+hi)/2,center=yz>1?autoCenter+(a.at(-1).c-autoCenter)*(1-1/yz):autoCenter,half=(hi-lo)/2/yz;lo=center-half;hi=center+half}const yShift=(window.NexoChartLayout?.getYPan()||0)*(hi-lo);lo+=yShift;hi+=yShift;const axis=v=>v.toLocaleString('en-US',{maximumFractionDigits:v<1?6:v<100?3:2});
 // Measure actual formatted label widths across Price, positions, countdown & all indicator panes so right axis is minimal & unified.
 c.font='bold 10px system-ui';
 const measureLabels=['00:00'];
 for(let i=0;i<5;i++)measureLabels.push(axis(hi-(hi-lo)*i/4));
 for(const ln of lines)measureLabels.push(axis(ln.v));
 if(q&&Number.isFinite(markPrice()))measureLabels.push(axis(markPrice()));
 for(const p of buildIndicatorPlots(data)){
  if(p.bounds){measureLabels.push(indAxisLabel(p.bounds[0]),indAxisLabel(p.bounds[1]));for(const g of p.guides||[])measureLabels.push(indAxisLabel(g))}
  else{
   const iv=[...p.series.flatMap(x=>x.slice(start,end)),...(p.hist?p.hist.slice(start,end):[]),...(p.guides||[])].filter(Number.isFinite);
   if(iv.length)measureLabels.push(indAxisLabel(Math.min(...iv)),indAxisLabel(Math.max(...iv)));
  }
 }
 const axisW=window.NexoLayoutState?.computeAxisWidth?window.NexoLayoutState.computeAxisWidth(measureLabels,s=>c.measureText(s).width,{paddingLeft:5,paddingRight:5,minWidth:46,maxWidth:96}):Math.min(96,Math.max(46,Math.ceil(Math.max(...measureLabels.map(s=>c.measureText(s).width))+10)));
 currentAxisWidth=window.NexoChartLayout?.setAxisWidth?window.NexoChartLayout.setAxisWidth(axisW):axisW;
 const w=r.width-currentAxisWidth;
 const Y=v=>top+(hi-v)/(hi-lo)*(bottom-top),dx=w/slots;c.font='11px system-ui';c.textAlign='left';
 const selected=updateInspector(start,end,slots,w,r,Y,top,bottom);
 c.strokeStyle='#223240';c.beginPath();c.moveTo(w+.5,0);c.lineTo(w+.5,h);c.stroke();
 for(let i=0;i<5;i++){let v=hi-(hi-lo)*i/4,y=Y(v);c.strokeStyle='#263745';c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();c.fillStyle='#a6b5c2';axisText(c,r.width,axis(v),y+3,currentAxisWidth)}
 c.save();c.beginPath();c.rect(0,top,w,bottom-top);c.clip();
 for(let [i,x] of a.entries()){let px=(i+.5)*dx;c.fillStyle=c.strokeStyle=x.c>=x.o?'#6be0c6':'#e12d48';c.beginPath();c.moveTo(px,Y(x.h));c.lineTo(px,Y(x.l));c.stroke();c.fillRect(px-dx*.31,Math.min(Y(x.o),Y(x.c)),Math.max(1,dx*.62),Math.max(1,Math.abs(Y(x.o)-Y(x.c))))}
 for(const [series,color] of [[e5,'#e9be72'],[e20,'#b59cff'],[e89,'#4f9cf9'],[e200,'#26d6f0']]){c.strokeStyle=color;c.lineWidth=1.5;c.beginPath();let prev=false;series.forEach((v,i)=>{if(!Number.isFinite(v)){prev=false;return}prev?c.lineTo((i+.5)*dx,Y(v)):c.moveTo((i+.5)*dx,Y(v));prev=true});c.stroke()}
 for(let i=1;i<st.length;i++){if(!Number.isFinite(st[i])||!Number.isFinite(st[i-1])||data.st.dir[start+i]!==data.st.dir[start+i-1])continue;c.strokeStyle=data.st.dir[start+i]===1?'#6be0c6':'#f4899a';c.lineWidth=2;c.beginPath();c.moveTo((i-.5)*dx,Y(st[i-1]));c.lineTo((i+.5)*dx,Y(st[i]));c.stroke()}
 for(let i=0;i<a.length;i++){let f=data.st.flips[start+i];if(!f)continue;let x=(i+.5)*dx,anchor=Y(f===1?a[i].l:a[i].h);if(anchor<top||anchor>bottom)continue;let label=f===1?'BUY':'SELL';c.font='bold 10px system-ui';let bw=c.measureText(label).width+12,bh=17,bx=Math.min(w-bw,Math.max(0,x-bw/2)),by=f===1?Math.min(bottom-bh,anchor+7):Math.max(top,anchor-bh-7);c.fillStyle=f===1?'#178657':'#dc3d50';c.beginPath();c.roundRect(bx,by,bw,bh,4);c.fill();c.beginPath();let tip=Math.min(bx+bw-4,Math.max(bx+4,x));c.moveTo(tip-4,f===1?by:by+bh);c.lineTo(tip+4,f===1?by:by+bh);c.lineTo(tip,f===1?by-5:by+bh+5);c.closePath();c.fill();c.fillStyle='#fff';c.textAlign='center';c.fillText(label,bx+bw/2,by+12);c.textAlign='left'}c.font='11px system-ui';paintIndicators(data,start,end,slots,selected?.index??null,currentAxisWidth)
 if(a.length){const extrema=[{i:a.reduce((j,b,i)=>b.h>a[j].h?i:j,0),high:true},{i:a.reduce((j,b,i)=>b.l<a[j].l?i:j,0),high:false}];for(const {i,high} of extrema){const v=high?a[i].h:a[i].l,x=(i+.5)*dx,y=Y(v);if(y<top||y>bottom)continue;c.font='bold 11px system-ui';const label=axis(v),tw=c.measureText(label).width;const right=x+tw+15<w,tx=right?x+12:x-12-tw,ty=Math.max(top+12,Math.min(bottom-3,y+(high?-7:13)));c.strokeStyle='#d5e0e9';c.lineWidth=1;c.beginPath();c.moveTo(x,y);c.lineTo(right?x+9:x-9,ty-4);c.stroke();c.fillStyle='#e8eff6';c.textAlign='left';c.fillText(label,Math.max(0,tx),ty)}c.font='11px system-ui'}
 c.lineWidth=1;c.setLineDash([4,4]);for(let line of lines){const y=Y(line.v);c.strokeStyle=line.color;c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke()}c.setLineDash([]);c.restore();
 if(selected){
  crosshair(c,selected.priceX,top,bottom);
  if(selected.priceY!=null&&selected.priceY>=top&&selected.priceY<=bottom){const y=selected.priceY,p=hi-(y-top)/(bottom-top)*(hi-lo);c.save();c.setLineDash([3,4]);c.strokeStyle='#bacaddb0';c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();c.setLineDash([]);c.fillStyle='#30475c';c.fillRect(w+1,y-8,currentAxisWidth-2,16);c.fillStyle='#edf5ff';axisText(c,r.width,axis(p),y+4,currentAxisWidth);c.restore()}
 }
 c.fillStyle='#a6b5c2';for(let i of [0,Math.floor(a.length/2),a.length-1]){let label=new Date(a[i].t).toLocaleTimeString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',...(offset>0?{day:'2-digit',month:'2-digit'}:{})});c.textAlign=i===0?'left':i===a.length-1?'right':'center';c.fillText(label,(i+.5)*dx,h+12)}c.textAlign='left';
 window.NexoChartBridge={
  coords:{lo,hi,top,bottom,plotWidth:w,axisWidth:currentAxisWidth,fullWidth:r.width,height:r.height,offset,pair,frame,fresh:fresh(),mark:markPrice()},
  getPositions:()=>active(),
  getAccount:()=>({base:cloudReady?base:0,cash:cloudReady?cash:0,session,cycle,marginMode:window.NexoMarginMode.normalize($('fMode').value)}),
  getBars:()=>({bars,ms:ms(),ind:data}),
  getGuardianMode:()=>{try{return localStorage.getItem('nexo-guardian-mode')||'advisory'}catch{return 'advisory'}},
  setGuardianMode:(m)=>{if(['manual','advisory','auto'].includes(m)){try{localStorage.setItem('nexo-guardian-mode',m)}catch{}window.NexoNotify?.push('AI Position Guardian: '+m,'info')}},
   adjustPosition:async(source,stop,target)=>{
    if(!cloudExitReady()||!fresh()||!positions[source])return{ok:false,message:'Cloud hoặc báo giá chưa sẵn sàng.'};
    return serverAction('adjust-protection',{source,stop,target,currentPrice:markPrice()});
   },
   closePosition:(source,ratio,reason)=>window.NexoChartBridge.closePositionAdvanced({source,ratio,reason}),
   closePositionAdvanced:async({source,ratio,qty,orderType='market',limitPrice,closeId,reason}={})=>{
    const p=positions[source];
    if(!cloudExitReady()||!p||!fresh())return{ok:false,message:'Cần vị thế Cloud và báo giá mới.'};
    const id=closeId||'cls_'+Date.now()+'_'+Math.random().toString(36).slice(2);
    const data={source,ratio,qty,closeId:id,reason,reduceOnly:true};
    return orderType==='limit'?serverAction('limit-close',{...data,id:'lmt_'+id,limitPrice}):serverAction('partial-close',{...data,price:p.side===1?quote.b:quote.a});
   },
   batchClosePositions:async({group,closeId,reason}={})=>{
    if(!cloudExitReady()||!fresh())return{ok:false,message:'Cần Cloud và báo giá mới.'};
    return serverAction('batch-close',{group,closeId,reason,price:markPrice(),pricesBySource:Object.fromEntries(active().map(p=>[p.source,p.side===1?quote.b:quote.a])),reduceOnly:true});
   },
   getPendingCloseOrders:()=>pendingCloseOrders.slice(),
   cancelLimitClose:async(id)=>serverAction('cancel-limit-close',{id}),
   placeOrderAtPrice:async(side,margin,lev,stop,target,reason)=>{
    if(!cloudTradeReady()||!fresh()||manualPos())return{ok:false,message:'Cần Cloud và báo giá mới, không có vị thế thủ công.'};
    return serverAction('place-chart-order',{pair,side,price:side===1?quote.a:quote.b,margin,lev,marginMode:$('fMode').value,stop,target,reason});
   }
 };
 window.NexoChartTrading?.render();
}
document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{let demo=b.dataset.tab==='overview';$('demoHeading').hidden=$('demoStats').hidden=!demo;if(b.dataset.tab==='futures')requestAnimationFrame(draw);else{inspectPointer=null;hideInspector()}}));document.querySelectorAll('#futures details').forEach(d=>d.addEventListener('toggle',()=>requestAnimationFrame(draw)));window.addEventListener('resize',draw);window.addEventListener('nexo-layout',draw);setInterval(()=>{if(!fresh())paintQuote();render();draw()},1000);setInterval(loadBars,15000);if(window.NexoQuote&&window.NexoQuote.symbol===pair)receive(window.NexoQuote);else if(pair!=='ZECUSDT')$('marketSymbol').dispatchEvent(new Event('change'));if(window.NexoCloud?.getSnapshot)setCloudState({detail:window.NexoCloud.getSnapshot()});loadBars();render();
})();
