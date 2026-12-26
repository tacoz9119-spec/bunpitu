/* Regression of the real Bunpitu sync call site, not just the shared helper.
   The app's inline scripts are extracted unchanged; every cloud operation is
   simulated in memory. No production project, credentials or network access. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const html=fs.readFileSync(process.env.BUNPITU_TEST_HTML||path.join(__dirname,'index.html'),'utf8');
const section=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i+a.length);assert.ok(i>=0&&j>i,[a,b]);return html.slice(i,j)};
const iife=marker=>{const i=html.indexOf(marker),a=html.lastIndexOf('(function(g){',i),b=html.indexOf('})(globalThis);',i);assert.ok(a>=0&&b>i,marker);return html.slice(a,b+'})(globalThis);'.length)};
const root='https://firestore.googleapis.com/v1/projects/fixture/databases/(default)/documents';
const prefix='projects/fixture/databases/(default)/documents/';
const target='users/test/bunpitu/shared-id', other='users/test/docs/shared-id';
const stamp='2026-12-26T00:00:00.123456Z';
const parent=(rev=10)=>({title:'fixture',parts:1,updatedAt:rev,deleted:false});
const encode=v=>typeof v==='number'?{integerValue:String(v)}:typeof v==='boolean'?{booleanValue:v}:{stringValue:v};
const decode=v=>v.stringValue??(v.integerValue!==undefined?Number(v.integerValue):v.booleanValue);
const restDoc=(name,v)=>({name:prefix+name,updateTime:stamp,fields:Object.fromEntries(Object.entries(v).map(([k,val])=>[k,encode(val)]))});
const snap=v=>({exists:()=>v!==undefined,data:()=>v});
const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
async function fixture({missing=false,revision=10,child='body',rejectCommit=false,failRead=false}={}){
  // Identical ID, revision and body in two distinct apps; any wrong target
  // would pass all ordinary conditional-delete checks.
  const cloud=new Map([[other,parent()],[other+'/parts/0',{text:'body'}]]);
  if(!missing){cloud.set(target,parent(revision));cloud.set(target+'/parts/0',{text:child})}
  const calls=[],local=new Map(),sentParts=new Map(),removed=[],messages=[];
  const route=(kind,p)=>{calls.push({kind,path:p});assert.ok(p===target||p.startsWith(target+'/'), 'wrong cloud path: '+p)};
  const fetch=async(url,opt={})=>{
    assert.ok(url.startsWith(root),'unexpected network destination');
    const p=url.slice(root.length+1);
    if(opt.method==='POST'){
      assert.equal(url,root+':commit');
      const writes=JSON.parse(opt.body).writes;
      for(const w of writes){
        const name=w.delete||w.update?.name;
        assert.ok(name.startsWith(prefix));
        route('commit',name.slice(prefix.length));
        assert.equal(w.currentDocument?.updateTime,stamp);
      }
      if(rejectCommit)return json({error:{status:'FAILED_PRECONDITION'}},400);
      for(const w of writes){
        if(w.delete)cloud.delete(w.delete.slice(prefix.length));
        else cloud.set(w.update.name.slice(prefix.length),Object.fromEntries(Object.entries(w.update.fields).map(([k,v])=>[k,decode(v)])));
      }
      return json({});
    }
    const [name,qs]=p.split('?');
    route('rest-get',name);
    if(failRead) return json({error:{status:'UNAVAILABLE'}},503);
    if(qs){
      assert.equal(qs,'pageSize=300');
      return json({documents:[...cloud].filter(([k])=>k.startsWith(name+'/')).map(([k,v])=>restDoc(k,v))});
    }
    return cloud.has(name)?json(restDoc(name,cloud.get(name))):json({},404);
  };
  const FB={
    doc:(_,...p)=>p.join('/'),
    collection:(_,...p)=>p.join('/'),
    getDoc:async p=>{route('sdk-get',p);return snap(cloud.get(p))},
    setDoc:async(p,v)=>{route('sdk-set',p);cloud.set(p,v)},
    deleteDoc:async p=>{route('sdk-delete',p);cloud.delete(p)},
    onSnapshot:(p)=>{assert.equal(p,'users/test/bunpitu');calls.push({kind:'subscribe',path:p});return ()=>{}}
  };
  const ctx=vm.createContext({TextEncoder,TextDecoder,crypto:webcrypto,AbortController,setTimeout,clearTimeout,fetch,CFG:{projectId:'fixture'},FB,fdb:{},uid:'test',auth:{currentUser:{uid:'test',getIdToken:async()=>'fixture-only'}},
    recs:local,sentParts,PART:30000,countArr:a=>({net:a.length}),DEVICE:()=>'test',withTimeout:p=>p,idbPut:async r=>local.set(r.id,r),idbDel:async id=>{removed.push(id);local.delete(id)},toast:m=>messages.push(m),
    mode:'online',navigator:{onLine:true},unsubRemote:null,onRemote:()=>{},updateSave:()=>{},schedulePush:()=>{},checking:false,curId:'shared-id',setWait:()=>{},remoteQueue:Promise.resolve(),applyRemote:async()=>{}});
  vm.runInContext(iife('g.BackupV1='),ctx);
  vm.runInContext(iife('g.HistoryV2='),ctx);
  const declaration=html.match(/^const SYNC_COLLECTION=.+$/m)?.[0]||'';
  vm.runInContext(declaration+'\n'+section('async function pushOne(r){','let remoteQueue=')+
    section('function startSync(){','/* 起動時やアプリに戻ったときは、最新の版を確かめ終えるまで')+
    section('async function checkLatest(){',"document.addEventListener('visibilitychange',"),ctx);
  const r={id:'shared-id',title:'fixture',d:'body',updatedAt:12,remoteAt:10,rparts:1,deleted:true,dirty:true,deleteFingerprint:await ctx.HistoryV2.expectedPairs([['0','body']])};
  local.set(r.id,r);
  const otherBefore=JSON.stringify([cloud.get(other),cloud.get(other+'/parts/0')]);
  return {r,cloud,calls,local,sentParts,removed,messages,ctx,
    push:()=>ctx.pushOne(r),
    checkOther:()=>assert.equal(JSON.stringify([cloud.get(other),cloud.get(other+'/parts/0')]),otherBefore,'Hongaki must remain untouched')};
}
test('actual Bunpitu pushOne deletes only Bunpitu; identical Hongaki stays intact',async()=>{
  const f=await fixture();await f.push();
  assert.equal(f.cloud.get(target).deleted,true);
  assert.equal(f.cloud.has(target+'/parts/0'),false);
  assert.equal(f.calls.filter(c=>c.kind==='commit').length,2);
  assert.deepEqual(f.removed,['shared-id']);assert.equal(f.local.has('shared-id'),false);
  f.checkOther();
});
test('Bunpitu absent: no writes even when matching Hongaki exists',async()=>{
  const f=await fixture({missing:true});await f.push();
  assert.equal(f.calls.some(c=>c.kind==='commit'),false);assert.deepEqual(f.removed,['shared-id']);f.checkOther();
});
for(const [label,options,body] of [
  ['newer revision',{revision:11},'body'],['changed child',{child:'different'},'different'],['server rejects version precondition',{rejectCommit:true},'body']
]){
  test('actual pushOne conflict: '+label,async()=>{
    const f=await fixture(options);await f.push();
    assert.equal(f.cloud.get(target).deleted,false);assert.equal(f.local.get('shared-id').d,body);
    assert.equal(f.local.get('shared-id').deleted,false);assert.equal(f.removed.length,0);
    assert.equal(f.messages.length,1);assert.equal(f.calls.some(c=>c.kind==='commit'),!!options.rejectCommit);f.checkOther();
  });
}
test('read failure leaves local pending deletion without touching either app',async()=>{
  const f=await fixture({failRead:true});await assert.rejects(f.push(),/同期先の確認に失敗/);
  assert.equal(f.local.get('shared-id'),f.r);assert.equal(f.removed.length,0);assert.equal(f.cloud.get(target).deleted,false);f.checkOther();
});
test('normal save, read, subscribe and latest check use the exact same Bunpitu path',async()=>{
  const f=await fixture();
  Object.assign(f.r,{deleted:false,d:'new',rparts:2});
  f.cloud.set(target+'/parts/1',{text:'stale'});
  await f.push();
  assert.equal(f.cloud.get(target+'/parts/0').text,'new');assert.equal(f.cloud.has(target+'/parts/1'),false);
  assert.equal(f.cloud.get(target).deleted,false);
  const loaded=await f.ctx.fetchRemote('shared-id',f.cloud.get(target));assert.equal(loaded.d,'new');
  f.ctx.startSync();await f.ctx.checkLatest();
  for(const k of ['sdk-set','sdk-delete','sdk-get','subscribe'])assert.ok(f.calls.some(c=>c.kind===k),k);
  f.checkOther();
});
