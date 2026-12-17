// Actual page/client in an isolated synthetic runtime. No real records or network.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(process.env.GR_PLANNING_HTML||path.join(__dirname,'../index.html'),'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(match=>match[1]).filter(source=>source.trim());
const tick=()=>new Promise(setImmediate),response=(status,data)=>({ok:status<400,status,json:async()=>data});
const planned={success:true,deliveryPlanning:{sampleCount:8,vendorCount:1},planByUid:{'plan-item':{expectedDate:'',plannedDate:'2026-10-14',planSource:'estimated_p75',daysUntil:1}}};
function rig(){
 const nodes=new Map(),calls=[],routes=[],storage=new Map();let stamp='main-one',handler=async()=>response(200,planned);
 const node=id=>{if(!nodes.has(id)){const classes=new Set(['hidden']);nodes.set(id,{value:'',innerHTML:'',innerText:'',textContent:'',disabled:false,style:{},classList:{add(...names){names.forEach(name=>classes.add(name));},remove(...names){names.forEach(name=>classes.delete(name));},contains:name=>classes.has(name),toggle(name,value){value?classes.add(name):classes.delete(name);}},setAttribute(){},removeAttribute(){},addEventListener(){},appendChild(){},querySelector:()=>node(id+'-child'),querySelectorAll:()=>[],focus(){}});}return nodes.get(id);};
 const owner={id:'fixture',identityId:'00000000-0000-4000-8000-000000000001',sessionVersion:1,authorizationRevision:'one',roles:['ADMIN'],perms:{'app-gr':['receiveGR','approveGR']},token:'fixture-token'};
 const window={appSession:owner,location:{search:'',hostname:'fixture.invalid',pathname:'/GR/',href:'https://fixture.invalid/GR/'},scrollTo(){},addEventListener(){},AkraModule:{embedded:false,sessionStamp:()=>stamp,home:()=>routes.push('home'),authRequired:()=>routes.push('auth')}};
 const c=vm.createContext({window,self:window,document:{getElementById:node,querySelector:()=>node('query'),querySelectorAll:()=>[],createElement:node,body:node('body'),head:node('head'),addEventListener(){}},
  localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)},Date,Intl,URL,URLSearchParams,AbortController,Error,TypeError,Promise,
  console:{log(){},error(){},warn(){}},navigator:{onLine:true},lucide:{createIcons(){}},setInterval(){},clearInterval(){},setTimeout:(fn,ms)=>setTimeout(fn,ms<1000?0:ms),clearTimeout,requestAnimationFrame:fn=>fn(),fetch:async(_url,options)=>{const call=JSON.parse(options.body);calls.push(call);return handler(call,options);}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/supabase-gr-client.js'),'utf8'),c);for(const source of scripts)vm.runInContext(source,c);
 vm.runInContext('AppVersionGuard.blockIfStale=async()=>false;',c);c.appData={products:[],pendingPOs:[{uid:'plan-item',product:'Fixture product',quantity:1,status:'Pending GR',vendor:'Fixture Vendor',poNumber:'PO fixture',expectedDate:''}]};
 node('receiving-list-view').classList.remove('hidden');c.groupPendingPOs();
 return{c,window,owner,node,calls,routes,setHandler:fn=>handler=fn,setStamp:value=>stamp=value,markup:()=>node('delivery-plan-summary').innerHTML};
}
for(const warm of [false,true])for(const failure of ['server','network'])test((warm?'warm':'cold')+' '+failure+' planning failure is persistent and never becomes a successful empty plan',async()=>{
 const f=rig();if(warm)await f.c.loadGRDeliveryPlanningBackground(true);
 const old=f.c.appData.pendingPOs[0].plannedDate;f.setHandler(async()=>{if(failure==='network')throw new TypeError('private offline exception');return response(500,{success:false,message:'private server detail'});});
 await f.c.loadGRDeliveryPlanningBackground(true);assert.equal(f.c.grDeliveryPlanningLoaded,warm);assert.match(f.markup(),/role="alert"/);assert.match(f.markup(),failure==='network'?/เชื่อมต่อไม่ได้/:/ระบบขัดข้องชั่วคราว/);assert.doesNotMatch(f.markup(),/private/);
 if(warm){assert.equal(f.c.appData.pendingPOs[0].plannedDate,old);assert.match(f.markup(),/แผนที่โหลดไว้ก่อนหน้านี้/);}else assert.doesNotMatch(f.markup(),/Vendor ยืนยัน 0|0 ตัวอย่าง/);
 f.setHandler(async()=>response(200,planned));const before=f.calls.length,p=f.c.retryGRDeliveryPlanning();f.c.retryGRDeliveryPlanning();await p;assert.equal(f.calls.length,before+1);assert.ok(f.calls.every(call=>call.action==='getDeliveryPlanning'));assert.equal(f.c.grDeliveryPlanningLoaded,true);assert.doesNotMatch(f.markup(),/role="alert"/);
});
test('current 401 retires the existing page and cannot mark cold planning loaded or start a retry',async()=>{
 const f=rig();f.setHandler(async()=>response(401,{reason:'invalid_or_expired_token'}));await f.c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.window.appSession,null);assert.equal(f.c.grDeliveryPlanningLoaded,false);assert.equal(f.node('app-content').classList.contains('hidden'),true);assert.match(f.node('error-message').innerText,/เข้าสู่ระบบ BUYMORETH อีกครั้ง/);
 const before=f.calls.length;await f.c.retryGRDeliveryPlanning();await f.c.loadGRDeliveryPlanningBackground(true);assert.equal(f.calls.length,before);
});
test('intentional cancellation stays distinct, stops loading and never retries without a new action',async()=>{
 const f=rig();f.setHandler(async()=>{throw Object.assign(new Error('private cancellation'),{name:'AbortError'});});await f.c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.calls.length,1);assert.equal(f.c.grDeliveryPlanningLoading,false);assert.equal(f.c.grDeliveryPlanningLoaded,false);assert.match(f.markup(),/ยกเลิกการโหลดแล้ว/);assert.match(f.markup(),/role="status"/);assert.doesNotMatch(f.markup(),/เชื่อมต่อไม่ได้|private cancellation/);
});
test('planning deadline is a persistent network failure after its bounded read attempts',async()=>{
 const f=rig();f.c.setTimeout=(fn,ms)=>setTimeout(fn,ms<1000?0:5);f.setHandler((_call,options)=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('private deadline'),{name:'AbortError'})))));
 await f.c.loadGRDeliveryPlanningBackground(true);assert.equal(f.calls.length,2);assert.equal(f.c.grDeliveryPlanningLoaded,false);assert.equal(f.c.grDeliveryPlanningLoading,false);assert.match(f.markup(),/เชื่อมต่อไม่ได้/);assert.doesNotMatch(f.markup(),/private deadline/);
});
test('denied planning drops permitted-plan reuse and offers Main; retry cannot query denied data',async()=>{
 const f=rig();await f.c.loadGRDeliveryPlanningBackground(true);f.setHandler(async()=>response(403,{reason:'permission_denied',message:'private denied'}));await f.c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.c.grDeliveryPlanningLoaded,false);assert.equal(f.c.appData.pendingPOs[0].plannedDate,undefined);assert.match(f.markup(),/ไม่มีสิทธิ์ใช้ส่วนนี้/);assert.match(f.markup(),/กลับหน้าหลัก/);assert.doesNotMatch(f.markup(),/แผนที่โหลดไว้ก่อนหน้านี้|private denied/);assert.doesNotMatch(f.c.deliveryPlanBadge(f.c.groupedPOs[0]),/2026|2569|เข้าไว/);
 const before=f.calls.length;await f.c.retryGRDeliveryPlanning();assert.equal(f.calls.length,before);assert.deepEqual(f.routes,['home']);
});
test('fresh malformed planning success remains error; explicit successful empty response is distinct',async()=>{
 const f=rig();f.setHandler(async()=>response(200,{success:true}));await f.c.loadGRDeliveryPlanningBackground();assert.equal(f.c.grDeliveryPlanningLoaded,false);assert.match(f.markup(),/โหลดแผนรับสินค้าไม่สำเร็จ/);
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{sampleCount:0,vendorCount:0},planByUid:{}}));await f.c.retryGRDeliveryPlanning();assert.equal(f.c.grDeliveryPlanningLoaded,true);assert.doesNotMatch(f.markup(),/role="alert"/);assert.match(f.markup(),/มีงานรอรับ แต่ยังไม่มีวันที่ใช้จัดลงปฏิทิน/);
});
test('successful empty planning after a warm plan removes obsolete derived hints without changing receiving fields',async()=>{
 const f=rig();f.c.appData.pendingPOs[0].remark='unchanged draft';await f.c.loadGRDeliveryPlanningBackground(true);
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{sampleCount:0,vendorCount:0},planByUid:{}}));await f.c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.c.grDeliveryPlanningLoaded,true);assert.equal(f.c.appData.pendingPOs[0].plannedDate,undefined);assert.equal(f.c.appData.pendingPOs[0].expectedDate,'');assert.equal(f.c.appData.pendingPOs[0].remark,'unchanged draft');assert.match(f.markup(),/คาดการณ์ 0/);assert.doesNotMatch(f.markup(),/role="alert"/);
});
for(const drift of ['owner','token','stamp','active-generation','unavailable-shell-token'])test('late planning response after '+drift+' cannot modify current data or notice',async()=>{
 const f=rig();let resolve,tokenUnavailable=false;if(drift==='unavailable-shell-token'){f.window.AkraModule.embedded=true;f.window.AkraModule.getToken=()=>{if(tokenUnavailable)throw new Error('shell_session_unavailable');return f.owner.token;};}f.setHandler(()=>new Promise(done=>resolve=done));const pending=f.c.loadGRDeliveryPlanningBackground(true);await tick();
 if(drift==='owner')f.window.appSession={...f.owner,identityId:'00000000-0000-4000-8000-000000000002'};if(drift==='token')f.owner.token='refreshed-token';if(drift==='stamp')f.setStamp('main-two');if(drift==='active-generation')f.c.grActiveDataRequestGeneration++;if(drift==='unavailable-shell-token')tokenUnavailable=true;
 f.c.appData={products:[],pendingPOs:[{uid:'replacement',plannedDate:'new-owner-data'}]};f.node('delivery-plan-summary').innerHTML='replacement notice';resolve(response(200,planned));await pending;assert.equal(f.c.appData.pendingPOs[0].uid,'replacement');assert.equal(f.markup(),'replacement notice');assert.equal(f.c.grDeliveryPlanningLoaded,false);
});
test('a newer planning read supersedes an older active-data generation, and current request coalesces',async()=>{
 const f=rig(),pending=[];f.setHandler(()=>new Promise(resolve=>pending.push(resolve)));const old=f.c.loadGRDeliveryPlanningBackground(true);await tick();f.c.grActiveDataRequestGeneration++;const fresh=f.c.loadGRDeliveryPlanningBackground(true),duplicate=f.c.loadGRDeliveryPlanningBackground(true);await tick();assert.equal(pending.length,2);
 pending[1](response(200,{...planned,deliveryPlanning:{sampleCount:12,vendorCount:1}}));await Promise.all([fresh,duplicate]);pending[0](response(500,{reason:'internal_error'}));await old;assert.equal(f.c.appData.deliveryPlanning.sampleCount,12);assert.doesNotMatch(f.markup(),/role="alert"/);
});
test('active refresh preserves previous permitted plan across data replacement when its planning refresh fails',async()=>{
 const f=rig();await f.c.loadGRDeliveryPlanningBackground(true);const active=JSON.parse(JSON.stringify(f.c.appData));delete active.deliveryPlanning;for(const item of active.pendingPOs){delete item.plannedDate;delete item.planSource;delete item.daysUntil;}
 f.c.loadGRProductsBackground=()=>{};f.setHandler(async call=>call.action==='getInitialData'?response(200,{success:true,...active}):response(500,{reason:'internal_error'}));await f.c.openReceiving(true);await tick();
 assert.equal(f.c.appData.pendingPOs[0].plannedDate,'2026-10-14');assert.equal(f.c.grDeliveryPlanningLoaded,true);assert.match(f.markup(),/แผนที่โหลดไว้ก่อนหน้านี้/);assert.equal(f.calls.filter(call=>call.action==='getInitialData').length,1);
});
test('failed planning retry starts a fresh read after active generation changes while the same owner remains current',async()=>{
 const f=rig();f.setHandler(async()=>response(500,{reason:'internal_error'}));await f.c.loadGRDeliveryPlanningBackground(true);
 f.c.grActiveDataRequestGeneration++;f.setHandler(async()=>response(200,planned));const before=f.calls.length;
 await f.c.retryGRDeliveryPlanning();assert.equal(f.calls.length,before+1,'visible retry must issue a fresh planning read');assert.ok(f.calls.every(call=>call.action==='getDeliveryPlanning'));
 assert.equal(f.c.appData.pendingPOs[0].plannedDate,'2026-10-14');assert.equal(f.c.grDeliveryPlanningLoading,false);assert.doesNotMatch(f.markup(),/role="alert"/);
});
test('warm failed planning refresh leaves a newly read bill unknown until its own planning read succeeds',async()=>{
 const f=rig();await f.c.loadGRDeliveryPlanningBackground(true);const active=JSON.parse(JSON.stringify(f.c.appData));delete active.deliveryPlanning;
 for(const item of active.pendingPOs){delete item.plannedDate;delete item.planSource;delete item.daysUntil;}
 active.pendingPOs.push({uid:'new-item',product:'New fixture product',quantity:2,status:'Draft GR',vendor:'New fixture vendor',poNumber:'New PO fixture',expectedDate:'2026-10-20',remark:'keep draft'});
 f.c.loadGRProductsBackground=()=>{};f.setHandler(async call=>call.action==='getInitialData'?response(200,{success:true,...active}):response(500,{reason:'internal_error'}));await f.c.openReceiving(true);await tick();
 const oldBill=f.c.groupedPOs.find(group=>group.items.some(item=>item.uid==='plan-item')),newBill=f.c.groupedPOs.find(group=>group.items.some(item=>item.uid==='new-item'));
 assert.match(f.c.deliveryPlanBadge(oldBill),/2026|2569/);assert.match(f.c.deliveryPlanBadge(newBill),/ยังไม่ทราบแผนรับสินค้า/);assert.doesNotMatch(f.c.deliveryPlanBadge(newBill),/ยังไม่มีแผนรับ/);assert.match(f.c.deliveryPlanText(newBill),/ยังไม่ทราบแผนรับสินค้า/);
 assert.equal(newBill.items[0].expectedDate,'2026-10-20');assert.equal(newBill.items[0].remark,'keep draft');
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{sampleCount:0,vendorCount:0},planByUid:{}}));await f.c.retryGRDeliveryPlanning();
 const refreshed=f.c.groupedPOs.find(group=>group.items.some(item=>item.uid==='new-item'));assert.match(f.c.deliveryPlanBadge(refreshed),/ยังไม่มีแผนรับ/);assert.doesNotMatch(f.c.deliveryPlanBadge(refreshed),/ยังไม่ทราบ/);
 assert.equal(refreshed.items[0].expectedDate,'2026-10-20');assert.equal(refreshed.items[0].remark,'keep draft');assert.equal(refreshed.items[0].status,'Draft GR');
});
for(const drift of ['token','stamp'])test('failed planning retry after '+drift+' change cannot query with its obsolete authority',async()=>{
 const f=rig();f.setHandler(async()=>response(500,{reason:'internal_error'}));await f.c.loadGRDeliveryPlanningBackground(true);f.c.grActiveDataRequestGeneration++;
 if(drift==='token')f.owner.token='replacement-token';else f.setStamp('replacement-main');const before=f.calls.length;await f.c.retryGRDeliveryPlanning();assert.equal(f.calls.length,before);
});
test('completed receiving history outside active planning coverage retains its existing plan and received label',async()=>{
 const f=rig();await f.c.loadGRDeliveryPlanningBackground(true);f.c.appData.grCompleted=[{uid:'completed-item',product:'Historical fixture',quantity:1,status:'GR Completed',vendor:'Historical vendor',poNumber:'Historical PO',expectedDate:'2026-10-10',plannedDate:'2026-10-10',planSource:'confirmed'}];f.c.groupPendingPOs();
 const completed=f.c.groupedPOs.find(group=>group.status==='GR Completed');assert.equal(f.c.deliveryPlanText(completed),'รับเข้าแล้ว');assert.match(f.c.deliveryPlanBadge(completed),/2026|2569/);assert.doesNotMatch(f.c.deliveryPlanBadge(completed),/ยังไม่ทราบ/);
 assert.equal(completed.items[0].expectedDate,'2026-10-10');assert.equal(completed.items[0].status,'GR Completed');
});
test('obsolete failed read retry cannot run under a replacement owner and hidden detail view is never rerendered',async()=>{
 const f=rig();f.node('receiving-list-view').classList.add('hidden');f.setHandler(async()=>response(500,{reason:'internal_error'}));await f.c.loadGRDeliveryPlanningBackground(true);assert.equal(f.c.grDeliveryPlanRenderPending,true);assert.equal(f.markup(),'');
 f.c.renderDeliveryPlanSummary();const before=f.calls.length;f.window.appSession={...f.owner,identityId:'00000000-0000-4000-8000-000000000002'};await f.c.retryGRDeliveryPlanning();assert.equal(f.calls.length,before);
});
test('explicit local demo still loads fictional planning with no token, session cache or network',async()=>{
 const f=rig();f.window.location.hostname='127.0.0.1';f.window.location.search='?demo=1';f.window.appSession=f.c.getLocalPreviewSession();f.c.appData=f.c.getLocalPreviewData();
 await f.c.loadGRDeliveryPlanningBackground(true);assert.equal(f.c.grDeliveryPlanningLoaded,true);assert.equal(f.calls.length,0);assert.equal(f.c.appData.deliveryPlanning.sampleCount,48);assert.doesNotMatch(f.markup(),/role="alert"/);
});

test('today filter excludes unknown dates instead of coercing null to zero',async()=>{
 const f=rig();f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{pendingItemCount:1,confirmedCount:0},planByUid:{'plan-item':{plannedDate:'',daysUntil:null,planSource:'no_data',planReason:'model_not_validated'}}}));
 await f.c.loadGRDeliveryPlanningBackground(true);f.c.setDeliveryPlanDayFilter(0);
 assert.equal(f.c.getFilteredReceivingGroups().length,0,'unknown is not today');
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{pendingItemCount:1,confirmedCount:1},planByUid:{'plan-item':{expectedDate:'2026-10-23',plannedDate:'2026-10-23',daysUntil:0,planSource:'confirmed'}}}));
 await f.c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.c.getFilteredReceivingGroups().length,1,'real zero days remains today');
});

test('a historical estimate includes the supplier basis and never follows a changed PO or receipt', async()=>{
 const f=rig(), item=f.c.appData.pendingPOs[0];
 Object.assign(item,{poId:'original',poDate:'14/12/2026',vendor:'Vendor A'});
 const projection={basisPoId:item.poId,basisPoDate:item.poDate,basisVendor:item.vendor,basisStatus:item.status,
   plannedDate:'14/12/2026',daysUntil:0,planSource:'estimated_p75',vendorLeadSampleCount:5,vendorP75LeadDays:0,vendorLeadConfidence:'limited'};
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{},planByUid:{[item.uid]:projection}}));
 await f.c.loadGRDeliveryPlanningBackground(true);
 const group=f.c.groupedPOs[0];
 assert.equal(group.vendorP75LeadDays,0);
 assert.match(f.c.deliveryPlanDetail(group),/คาดการณ์รับครั้งแรก/);
 assert.match(f.c.deliveryPlanDetail(group),/5 บิล/);
 assert.match(f.c.deliveryPlanDetail(group),/ประวัติยังน้อย/);
 const original={...item};
 for(const change of [{poId:'different'},{vendor:'Vendor B'},{poDate:'15/12/2026'},{status:'Draft GR'},{expectedDate:'17/12/2026'},{spacePreparation:{sourceRevision:'changed'}}]){
   Object.assign(item,original,change);
   f.c.restoreGRDeliveryPlanning();
   assert.ok(!item.plannedDate,'stale estimate after '+JSON.stringify(change));
   assert.equal(item.expectedDate,change.expectedDate||'');
 }
});

test('a split confirmation appears once on each confirmed calendar day and filters open the whole card',()=>{
 const f=rig(), c=f.c, first=c.appData.pendingPOs[0];
 Object.assign(first,{expectedDate:'15/12/2026',plannedDate:'15/12/2026',planSource:'confirmed',daysUntil:0});
 c.appData.pendingPOs.push({...first,uid:'duplicate-day'}, {...first,uid:'next',expectedDate:'17/12/2026',plannedDate:'17/12/2026',daysUntil:2});
 c.groupPendingPOs();
 const entries=c.deliveryCalendarEntries(c.getActiveReceivingBillGroups());
 assert.deepEqual(Array.from(entries,e=>e.plannedDate),['15/12/2026','17/12/2026']);
 assert.deepEqual(Array.from(entries,e=>e.items.length),[2,1]);
 assert.equal(entries[0].index,entries[1].index);
 for(const offset of [0,2,2]){c.setDeliveryPlanDayFilter(offset);assert.equal(c.deliveryPlanFilter,'day');assert.equal(c.getFilteredReceivingGroups()[0].items.length,3);}
});

test('cold plan finishes on the open bill without replacing the receiving form or PO remark',async()=>{
 const f=rig(),c=f.c;
 f.node('receiving-list-view').classList.add('hidden');
 f.node('receiving-detail-view').classList.remove('hidden');
 f.node('r-delivery-plan').innerHTML='PO remark';
 f.node('r-remark').value='unfinished input';
 c.currentActiveGroup=c.groupedPOs[0];
 await c.loadGRDeliveryPlanningBackground();
 assert.match(f.node('gr-detail-delivery-estimate').innerHTML,/คาดการณ์รับครั้งแรก/);
 assert.equal(f.node('r-delivery-plan').innerHTML,'PO remark');
 assert.equal(f.node('r-remark').value,'unfinished input');
 f.node('gr-detail-delivery-estimate').innerHTML='other bill';
 c.currentActiveGroup={items:[{uid:'another'}],status:'Pending GR'};
 await c.loadGRDeliveryPlanningBackground(true);
 assert.equal(f.node('gr-detail-delivery-estimate').innerHTML,'other bill');
});

test('orange follow-up covers only pending past estimates, once per bill, with independent warehouse/search and reset',()=>{
 const f=rig(), c=f.c, today='15/12/2026', past='14/12/2026';
 c.grDeliveryPlanningLoaded=true;
 const add=(id,source,day,offset,props={})=>({...c.appData.pendingPOs[0],uid:id,poNumber:id,refPrUid:id,warehouse:'W1',
    plannedDate:day,expectedDate:source==='confirmed'?day:'',planSource:source,daysUntil:offset,isPlanOverdue:offset<0,...props});
 const old=add('past','estimated_p75',past,-1);
 c.appData.pendingPOs=[old,{...old,uid:'past-2'},add('other','estimated_p75',past,-1,{warehouse:'W2'}),
    add('today','estimated_p75',today,0),add('later','estimated_p75','16/12/2026',1),
    add('confirmed','confirmed',past,-1),add('unknown','no_data','',null),
    add('partial','confirmed',past,-1),add('part2','no_data','',null,{refPrUid:'partial',poNumber:'partial'}),
    add('review','estimated_p75',past,-1,{status:'Pending Review'}),add('draft','estimated_p75',past,-1,{status:'Draft GR'})];
 c.groupPendingPOs();c.renderPOListForReceiving();
 assert.match(f.markup(),/เลยวันคาดการณ์ · รอติดตาม 2 บิล/);
 assert.match(f.markup(),/เลยวันยืนยัน 2 บิล/);
 c.setDeliveryPlanDayFilter(0);
 c.setDeliveryPlanFilter('followup');
 const visible=()=>Array.from(c.getFilteredReceivingGroups(),g=>g.poNumber);
 assert.deepEqual(visible(),['past','other']);
 assert.match(c.deliveryPlanDetail(c.getFilteredReceivingGroups()[0]),/เลยวันคาดการณ์ · รอติดตาม/);
 assert.equal(c.getFilteredReceivingGroups()[0].items.length,2);
 f.node('r-warehouse-filter').value='W2';assert.deepEqual(visible(),['other']);
 f.node('r-search-input').value='past';assert.deepEqual(visible(),[]);
 c.setDeliveryPlanFilter('followup');assert.equal(c.deliveryPlanFilter,'');
 assert.equal(f.node('r-warehouse-filter').value,'W2');
 c.clearReceivingFilters();c.setDeliveryPlanFilter('overdue');
 assert.deepEqual(visible(),['confirmed','partial']);
 c.setDeliveryPlanFilter('followup');c.clearReceivingFilters();
 assert.equal(c.deliveryPlanFilter,'');assert.equal(visible().length,9);
});

test('undated detail explains the next step once, including sparse or missing history',()=>{
 const f=rig();f.c.grDeliveryPlanningLoaded=true;
 const bill=f.c.groupedPOs[0];
 for(const [planReason,expected] of [['insufficient_history',/ประวัติ.*2 บิล/],['history_unavailable',/โหลดประวัติ/],['receiving_in_progress',/เริ่มรับ/]]){
    const view=f.c.deliveryPlanDetail({...bill,planReason,vendorLeadSampleCount:2});
    assert.match(view,expected);assert.doesNotMatch(view,/ยังประเมินไม่ได้|ข้อมูลไม่พอ|ยังไม่มีแผนรับ|ค่าคาดการณ์ยังไม่ผ่าน/);
 }
});

test('P50 is the scheduled arrival, P75 is the last day before a follow-up, even on a warm plan',async()=>{
 const f=rig(),{c}=f, item=c.appData.pendingPOs[0];
 Object.assign(item,{poId:'original',poDate:'29/12/2026',warehouse:'W2'});
 const plan={basisPoId:item.poId,basisPoDate:item.poDate,basisVendor:item.vendor,basisStatus:item.status,
   plannedDate:'01/01/2027',planSource:'estimated_p50',vendorLeadSampleCount:8,vendorLeadConfidence:'limited',
   vendorP50LeadDays:3,vendorP75LeadDays:5,followUpDate:'03/01/2027',daysUntil:-1,followUpDaysUntil:1};
 f.setHandler(async()=>response(200,{success:true,deliveryPlanning:{modelStatus:'historical_p50'},planByUid:{[item.uid]:plan}}));
 for(const remaining of [1,0,-1]){
   Object.assign(plan,{daysUntil:remaining-2,followUpDaysUntil:remaining,isPlanOverdue:remaining<0});
   await c.loadGRDeliveryPlanningBackground(true);
   assert.equal(f.calls.at(-1).data.forecastModel,'p50');
   const [group]=c.getActiveReceivingBillGroups();
   assert.equal(group.planSource,'estimated_p50');assert.equal(group.plannedDate,'01/01/2027');
   assert.equal(group.prepareDate,'31/12/2026');assert.equal(group.followUpDate,'03/01/2027');
   assert.equal(c.needsDeliveryFollowUp(group),remaining<0);
   assert.equal(!!c.deliveryCalendarEntries([group])[0].followUp,remaining<0);
   const card=c.deliveryPlanBadge(group),detail=c.deliveryPlanDetail(group);
   assert.match(card,/คาดรับ 01\/01\/2027/);assert.match(card,/เตรียมพื้นที่ 31\/12\/2026/);
   assert.doesNotMatch(card,/ประวัติ|03\/01\/2027|ติดตามหากเลย|เลยเกณฑ์ติดตาม/);
   assert.match(detail,/8 บิล/);assert.match(detail,/ประวัติยังน้อย/);
   assert.match(detail,/P50/);assert.match(detail,/P75/);assert.match(detail,/03\/01\/2027/);
   assert.equal(card.includes('รอติดตาม'),remaining<0);
   c.setDeliveryPlanFilter('followup');assert.equal(c.getFilteredReceivingGroups().length,remaining<0?1:0);
   c.clearReceivingFilters();
 }
 item.spacePreparation={sourceRevision:'new'}; c.restoreGRDeliveryPlanning();
 for(const key of ['plannedDate','vendorP50LeadDays','followUpDate','followUpDaysUntil'])assert.equal(item[key],undefined);
});

test('same-day receipt never asks for preparation before the PO, including detail and calendar',()=>{
 const f=rig(), {c}=f, item=c.appData.pendingPOs[0];
 Object.assign(item,{poDate:'15/12/2026',plannedDate:'15/12/2026',planSource:'estimated_p50',daysUntil:0,
   vendorLeadSampleCount:45,vendorP50LeadDays:0,vendorP75LeadDays:7,followUpDate:'22/12/2026',followUpDaysUntil:7});
 c.grDeliveryPlanningLoaded=true;c.groupPendingPOs();c.renderPOListForReceiving();
 const [group]=c.getActiveReceivingBillGroups(), card=f.node('po-list-container').innerHTML;
 assert.equal(group.prepareDate,'15/12/2026');
 assert.equal(c.deliveryCalendarEntries([group])[0].prepareDate,'15/12/2026');
 assert.match(card,/คาดรับ 15\/12\/2026/);assert.match(card,/เตรียมวันนี้/);
 assert.doesNotMatch(card,/14\/12\/2026|22\/12\/2026|45 บิล|ข้อมูลเพียงพอ/);
 const detail=c.deliveryPlanDetail(group);
 assert.match(detail,/เตรียมพื้นที่ 15\/12\/2026/);assert.match(detail,/45 บิล/);
 assert.match(detail,/วันที่รับตรงกับวันที่ใน PO/);assert.match(detail,/22\/12\/2026/);
 assert.doesNotMatch(detail,/14\/12\/2026|ข้อมูลเพียงพอ/);
});

test('confirmed split dates respect the order day without changing the supplier dates',()=>{
 const {c}=rig(),item=c.appData.pendingPOs[0];
 Object.assign(item,{poDate:'2026-12-15',expectedDate:'15/12/2026',plannedDate:'15/12/2026',planSource:'confirmed',daysUntil:0});
 c.appData.pendingPOs.push({...item,uid:'second',expectedDate:'18/12/2026',plannedDate:'18/12/2026',daysUntil:3});
 c.groupPendingPOs();const [group]=c.getActiveReceivingBillGroups();
 assert.equal(group.prepareDate,'15/12/2026');
 assert.deepEqual(Array.from(c.deliveryCalendarEntries([group]),g=>[g.plannedDate,g.prepareDate]),
    [['15/12/2026','15/12/2026'],['18/12/2026','17/12/2026']]);
 assert.equal(c.preparationDay('2026-12-16','15/12/2026'),'15/12/2026');
 assert.equal(c.preparationDay('14/12/2026','15/12/2026'),'');
 assert.equal(c.preparationDay('31/02/2026','15/02/2026'),'');
});

test('confirmed item wins even with a stale estimate on the same bill, preparation rolls over correctly',()=>{
 const f=rig(), {c}=f, item=c.appData.pendingPOs[0];c.grDeliveryPlanningLoaded=true;
 const confirmed={...item,uid:'conf',expectedDate:'01/03/2024',plannedDate:'01/03/2024',planSource:'confirmed',daysUntil:1};
 Object.assign(item,{plannedDate:'25/02/2024',planSource:'estimated_p50',daysUntil:-4,followUpDaysUntil:-1,followUpDate:'28/02/2024',isPlanOverdue:true});
 c.appData.pendingPOs.push(confirmed);c.groupPendingPOs();
 const [group]=c.getActiveReceivingBillGroups();
 assert.equal(group.planSource,'partial');assert.equal(group.prepareDate,'29/02/2024');
 assert.equal(c.needsDeliveryFollowUp(group),false);assert.equal(c.isConfirmedDeliveryOverdue(group),false);
 assert.doesNotMatch(c.deliveryPlanDetail(group),/P50|P75/);
 assert.equal(c.deliveryCalendarEntries([group])[0].prepareDate,'29/02/2024');
});

test('completed search auto-pages the matched server results, keeps whole events and restores the default window',async()=>{
 const f=rig(),{c,node}=f, active=c.appData.pendingPOs;
 const receipt=(uid,sku,receivingEventId,poNumber='PO old')=>({uid,poNumber,sku,product:'แป้ง',status:'GR Completed',vendor:'Vendor',receivingEventId,warehouse:'W1'});
 const first=receipt('recent','NEW','recent','PO recent');
 c.appData.grCompleted=[first];c.grCompletedLoaded=true;c.grCompletedHasMore=true;c.grCompletedNextOffset=200;c.grCompletedTotal=760;
 node('r-status-filter').value='GR Completed';node('r-search-input').value='  Old%_  ';
 f.setHandler(async({data})=>{
   const second=data.completedOffset>0;
   return response(200,{success:true,grCompletedSearch:data.completedSearch,grCompletedTotal:201,grCompletedHasMore:!second,
     grCompletedNextOffset:second?201:200,grCompleted:second?[receipt('other','OLD%_','evt3','PO older')]:
     [receipt('found','old%_','evt1'),receipt('sibling','different','evt1'),receipt('unrelated','new','evt2')]});
 });
 await c.handleStatusFilterChange();
 assert.deepEqual(f.calls.map(x=>[x.data.completedSearch,x.data.completedOffset||0]),[['Old%_',0],['Old%_',200]]);
 assert.equal(c.getFilteredReceivingGroups().length,2);
 assert.equal(c.getFilteredReceivingGroups().find(g=>g.receivingEventId==='evt1').items.length,2);
 assert.equal(c.appData.pendingPOs,active);
 assert.doesNotMatch(node('po-list-container').innerHTML,/โหลดประวัติเพิ่ม/);
 node('r-search-input').value='';await c.handleStatusFilterChange();
 assert.deepEqual(Array.from(c.getFilteredReceivingGroups(),g=>g.poNumber),['PO recent']);
 assert.equal(c.grCompletedNextOffset,200);assert.equal(f.calls.length,2);
});

test('stale history requests, clearing, a new session and an old API cannot silently replace complete results',async()=>{
 const f=rig(),{c,node}=f; const input=node('r-search-input');
 node('r-status-filter').value='GR Completed';
 const result=q=>response(200,{success:true,grCompletedSearch:q,grCompletedTotal:1,grCompletedHasMore:false,grCompletedNextOffset:1,
   grCompleted:[{uid:q,vendor:q,poNumber:q,status:'GR Completed',product:q}]});
 let release;f.setHandler(({data})=>data.completedSearch==='old'?new Promise(resolve=>{release=()=>resolve(result('old'));}):result(data.completedSearch));
 input.value='old';const delayed=c.handleStatusFilterChange();await tick();
 input.value='new';await c.handleStatusFilterChange();release();await delayed;
 assert.deepEqual(Array.from(c.getFilteredReceivingGroups(),g=>g.poNumber),['new']);
 input.value='old';const reset=c.handleStatusFilterChange();await tick();c.clearReceivingFilters();release();await reset;
 assert.equal(c.getFilteredReceivingGroups()[0].status,'Pending GR');
 node('r-status-filter').value='GR Completed';input.value='old';
 const outdated=c.handleStatusFilterChange();await tick();f.setStamp('main-two');release();await outdated;
 assert.equal(c.groupedPOs.some(g=>g.poNumber==='old'),false);
 f.setHandler(()=>response(200,{success:true,grCompleted:[],grCompletedHasMore:false}));
 input.value='legacy';await c.handleStatusFilterChange();
 assert.match(node('po-list-container').innerHTML,/ค้นหาประวัติไม่สำเร็จ/);
});

test('a token refresh during a history request and a changed owner on a warm rebuild discard the old results',async()=>{
 const f=rig(),{c,node}=f;node('r-status-filter').value='GR Completed';node('r-search-input').value='test';
 const result=()=>response(200,{success:true,grCompletedSearch:'test',grCompletedTotal:1,grCompletedHasMore:false,grCompletedNextOffset:1,
   grCompleted:[{uid:'matched',poNumber:'test',status:'GR Completed',product:'test'}]});
 let release;f.setHandler(()=>new Promise(resolve=>{release=()=>resolve(result());}));
 const request=c.handleStatusFilterChange();await tick();f.owner.token='changed';release();await request;
 assert.equal(c.groupedPOs.some(g=>g.poNumber==='test'),false);
 f.setHandler(result);await c.handleStatusFilterChange();assert.equal(c.getFilteredReceivingGroups().length,1);
 f.window.appSession={...f.owner,identityId:'00000000-0000-4000-8000-000000000002'};
 c.groupPendingPOs();assert.equal(c.groupedPOs.some(g=>g.poNumber==='test'),false);
});
