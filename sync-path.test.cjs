/* Regression of actual Bunpitu call sites with identically named Hongaki
   records. All REST/SDK boundaries and local storage are isolated. */
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{webcrypto}=require('node:crypto');
const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
const section=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i+a.length);assert.ok(i>=0&&j>i,[a,b]);return html.slice(i,j)};
const iife=m=>{const i=html.indexOf(m),a=html.lastIndexOf('(function(g){',i),b=html.indexOf('})(globalThis);',i);return html.slice(a,b+'})(globalThis);'.length)};
const root='projects/fixture/databases/(default)/documents/',target=root+'users/test/bunpitu/shared-id',other=root+'users/test/docs/shared-id';
const response=(v,status=200)=>new Response(JSON.stringify(v),{status});
function fixture(opts={}){
 let rev=0;const calls=[],cloud=new Map(),recs=new Map(),user={uid:'test',getIdToken:async()=>'fixture-only'};
 const stamp=()=>new Date(1800000000000+(++rev)*1000).toISOString(),sv=s=>({stringValue:s});
 const wire=(name,fields)=>({name,fields,updateTime:stamp()});
 const seed=(name,revision=10,text='body')=>{cloud.set(name,wire(name,{title:sv('fixture'),parts:{integerValue:'1'},updatedAt:{integerValue:String(revision)},deleted:{booleanValue:false}}));cloud.set(name+'/parts/0',wire(name+'/parts/0',{text:sv(text)}))};
 seed(other);if(!opts.missing)seed(target,opts.revision,opts.child);
 const otherBefore=JSON.stringify([cloud.get(other),cloud.get(other+'/parts/0')]);
 const fetch=async(url,opt)=>{
  const p=decodeURIComponent(new URL(url).pathname.slice('/v1/'.length));assert.equal(opt.headers.Authorization,'Bearer fixture-only');
  calls.push({p,method:opt.method});
  if(opt.method==='GET'){assert.ok(p===target||p.startsWith(target+'/'),p);if(opts.failRead)return response({},503);if(p.endsWith('/parts'))return response({documents:[...cloud.values()].filter(x=>x.name.startsWith(p+'/'))});return cloud.has(p)?response(cloud.get(p)):response({},404)}
  assert.equal(p,root.slice(0,-1)+':commit');const writes=JSON.parse(opt.body).writes;
  for(const w of writes){const p=w.update?.name||w.delete,a=cloud.get(p),pre=w.currentDocument;assert.ok(p===target||p.startsWith(target+'/'),p);assert.ok(pre);if(opts.rejectCommit||(pre.exists===false?!!a:a?.updateTime!==pre.updateTime))return response({error:{status:'FAILED_PRECONDITION'}},400)}
  for(const w of writes){if(w.delete)cloud.delete(w.delete);else cloud.set(w.update.name,wire(w.update.name,w.update.fields))}
  return response({});
 };
 // In-memory device storage; never access actual browser storage.
 const storage=new Map();
 if(opts.recoveryRoute)storage.set('fresh-sync-workspace-v1-bunpitu',JSON.stringify(opts.recoveryRoute));
 const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,val)=>storage.set(key,String(val)),removeItem:key=>storage.delete(key)};
 const ctx=vm.createContext({localStorage,TextEncoder,TextDecoder,crypto:webcrypto,AbortController,setTimeout,clearTimeout,fetch,CFG:{projectId:'fixture'},ownerBinding:{matches:(uid,project)=>uid==='test'&&project==='fixture'},
  uid:'test',auth:{currentUser:user},userEmail:'',mode:'online',recs,sentParts:new Map(),PART:30000,countArr:a=>({net:a.length}),DEVICE:()=>'fixture',
  idbPut:async()=>{},idbDel:async id=>recs.delete(id),requireSaved:async()=>{},V:{lock:async fn=>fn(),stageDelete:async()=>{}},
  toast:()=>{},schedulePush:()=>{},histSave:async()=>{},histWarnCut:()=>{},curId:'not-current',BAK_APP:'bunpitu',liveList:()=>[],newId:()=>crypto.randomUUID(),localPending:false,backupDoc:x=>({id:x.id,title:x.title||'',d:x.d,y:x.y||'',p:x.p||'',n:x.n||{},updatedAt:x.updatedAt})});
 vm.runInContext(iife('g.BackupV1=')+iife('g.AtomicSyncV1=')+"\nconst BAK=BackupV1;\n"+html.match(/^const SYNC_COLLECTION=.+$/m)[0]+'\n'+section('const RECOVERY_ROUTE_KEY=','async function createFreshWorkspace(')+'\n'+section('const AS=AtomicSyncV1;','let remoteQueue='),ctx);
 const r={id:'shared-id',title:'fixture',d:'body',y:'',p:'',n:{},updatedAt:12,remoteAt:10,rparts:1,deleted:true,dirty:true};recs.set(r.id,r);
 return {ctx,cloud,recs,r,calls,push:()=>ctx.pushOne(recs.get(r.id)),check:()=>assert.equal(JSON.stringify([cloud.get(other),cloud.get(other+'/parts/0')]),otherBefore)};
}
test('actual Bunpitu deletion touches only its own collection',async()=>{const f=fixture();await f.push();assert.equal(f.cloud.get(target).fields.deleted.booleanValue,true);assert.ok(!f.cloud.has(target+'/parts/0'));assert.ok(!f.recs.has('shared-id'));f.check()});
test('absent Bunpitu cannot delete same-ID Hongaki',async()=>{const f=fixture({missing:true});await f.push();assert.ok(!f.recs.has('shared-id'));assert.ok(!f.calls.some(c=>c.method==='POST'));f.check()});
for(const opts of [{revision:11},{child:'different'}])test('changed Bunpitu is retained '+JSON.stringify(opts),async()=>{const f=fixture(opts);await f.push();assert.equal(f.recs.get('shared-id').deleted,false);assert.equal(f.cloud.get(target).fields.deleted.booleanValue,false);assert.ok(!f.calls.some(c=>c.method==='POST'));f.check()});
test('failed precondition keeps pending local deletion and both apps',async()=>{const f=fixture({rejectCommit:true});await assert.rejects(f.push(),/再確認/);assert.equal(f.recs.get('shared-id').deleted,true);assert.equal(f.cloud.get(target).fields.deleted.booleanValue,false);f.check()});
test('read error leaves both apps and pending local deletion intact',async()=>{const f=fixture({failRead:true});await assert.rejects(f.push(),/同期先の操作に失敗/);assert.equal(f.recs.get('shared-id').deleted,true);f.check()});
test('actual normal save uses exactly the same collection, and updates parts atomically',async()=>{const f=fixture();const AS=f.ctx.AtomicSyncV1,s=f.ctx.syncSession();const before=await AS.read(s,'shared-id','parts');Object.assign(f.r,{deleted:false,d:'new',syncFP:before.fp});await f.push();assert.equal(f.cloud.get(target+'/parts/0').fields.text.stringValue,'new');assert.equal(f.recs.get('shared-id').dirty,false);assert.equal(f.cloud.get(target).fields.deleted.booleanValue,false);f.check()});

test('normal and recovery workspaces have separate sync confirmation keys',()=>{
 const route={v:1,id:'01234567-89ab-cdef-0123-456789abcdef',uid:'test',project:'fixture'};
 const normal=fixture(),recovery=fixture({recoveryRoute:route});
 assert.equal(vm.runInContext('SYNC_STAMP_KEY',normal.ctx),'sync-confirmed-v1-Bunpitu');
 assert.equal(vm.runInContext('SYNC_STAMP_KEY',recovery.ctx),'sync-confirmed-v1-Bunpitu-recovery-'+route.id);
 assert.equal(vm.runInContext("workspaceName('bunpitu-docs')",normal.ctx),'bunpitu-docs');
 assert.equal(vm.runInContext("workspaceName('bunpitu-docs')",recovery.ctx),'bunpitu-docs-recovery-'+route.id);
});
