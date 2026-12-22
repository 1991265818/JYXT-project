import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSystemSettings, readSettings } from './system-settings.js'
test('settings persist, mask secrets, preserve blank secrets, reject unknown fields, clear',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'trade-settings-'))
 try {
 const handle=createSystemSettings({env:{},databaseFile:join(dir,'orders.sqlite'),transport:{}})
 const put=body=>handle(new Request('http://localhost/api/system/settings',{method:'PUT',body:JSON.stringify(body)}))
 let r=await put({group:'account',values:{BINANCE_API_KEY:'test-key',BINANCE_API_SECRET:'test-secret'}})
 assert.equal(r.status,200);let state=await r.json();assert.equal(state.fields.BINANCE_API_SECRET,'');assert.equal(state.configured.BINANCE_API_SECRET,true);assert.equal(state.restartRequired,true)
 await put({group:'account',values:{BINANCE_API_KEY:'',BINANCE_API_SECRET:''}})
 assert.equal(readSettings(join(dir,'system-settings.json')).BINANCE_API_SECRET,'test-secret')
 assert.equal((await put({group:'account',values:{OTHER:'x'}})).status,400)
 await put({group:'account',values:{},clear:true});assert.equal(readSettings(join(dir,'system-settings.json')).BINANCE_API_SECRET,'')
 } finally {rmSync(dir,{recursive:true,force:true})}
})
test('diagnostics classify 451 and valid JSON without private credentials',async()=>{
 const handle=createSystemSettings({env:{HTTPS_PROXY:'http://localhost:7897'},databaseFile:'/unused/orders.sqlite',transport:{fetch:async url=>url.hostname==='fapi.binance.com'?new Response('{}',{status:451}):Response.json({})}})
 const r=await handle(new Request('http://localhost/api/system/diagnostics',{method:'POST'}));const data=await r.json();assert.equal(data.rows.length,13);assert.equal(data.proxyConfigured,true);assert.equal(data.rows.find(x=>x.status===451).result,'地区服务限制')
})
test('refresh setting validates, persists and takes effect without restart',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'trade-refresh-'));try{
 const env={}, databaseFile=join(dir,'orders.sqlite');const h=createSystemSettings({env,databaseFile,transport:{}});
 const get=()=>h(new Request('http://localhost/api/system/settings'));
 const put=v=>h(new Request('http://localhost/api/system/settings',{method:'PUT',body:JSON.stringify({group:'refresh',values:{PUBLIC_REFRESH_SECONDS:v}})}));
 assert.equal((await (await get()).json()).refreshSeconds,3);
 for(const v of ['0','61','1.5','abc',''])assert.equal((await put(v)).status,400);
 const state=await (await put('1')).json();assert.equal(state.refreshSeconds,1);assert.equal(state.restartRequired,false);assert.equal(env.PUBLIC_REFRESH_SECONDS,'1');assert.equal(readSettings(join(dir,'system-settings.json')).PUBLIC_REFRESH_SECONDS,'1');
 }finally{rmSync(dir,{recursive:true,force:true})}
})
