<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
const props=defineProps<{section:'account-settings'|'mail-settings'|'diagnostics'}>()
const publicOptions=[{market:'SPOT',name:'现货',rest:['https://data-api.binance.vision','https://api.binance.com','https://api1.binance.com','https://api2.binance.com','https://api3.binance.com','https://api4.binance.com','https://api-gcp.binance.com'],ws:['wss://data-stream.binance.vision','wss://stream.binance.com:9443']},{market:'USDM',name:'U 本位',rest:['https://fapi.binance.com'],ws:['wss://fstream.binance.com']},{market:'COINM',name:'币本位',rest:['https://dapi.binance.com'],ws:['wss://dstream.binance.com']}]
function savePublic(){void run(async()=>{const v:Record<string,string>={};for(const o of publicOptions){const k='PUBLIC_'+o.market;v[k+'_REST']=values.value[k+'_REST']||o.rest[0];v[k+'_WS']=values.value[k+'_WS']||o.ws[0];v[k+'_NETWORK']=values.value[k+'_NETWORK']||'system'}apply(await call('system/settings','PUT',{group:'public',values:v}));message.value='公共数据源配置已保存，安全停止任务后重启生效。'})}
const refreshInterval=ref('3')
function saveRefresh(){void run(async()=>{const n=Number(refreshInterval.value);if(!Number.isInteger(n)||n<1||n>60)throw new Error('请输入 1 至 60 的整数秒');apply(await call('system/settings','PUT',{group:'refresh',values:{PUBLIC_REFRESH_SECONDS:String(n)}}));message.value='行情刷新间隔已保存，重新进入市场行情页面生效。'})}
const account=computed(()=>props.section==='account-settings')
const fields=computed(()=>account.value?[
 {key:'BINANCE_API_KEY',label:'API Key',secret:true},{key:'BINANCE_API_SECRET',label:'API Secret',secret:true}
]:[
 {key:'MONITOR_EMAIL_TO',label:'收件邮箱（逗号分隔）'},{key:'MONITOR_EMAIL_SMTP_HOST',label:'SMTP 服务器'},{key:'MONITOR_EMAIL_SMTP_PORT',label:'SMTP 端口（默认 465）'}, {key:'MONITOR_EMAIL_SMTP_USER',label:'SMTP 用户名'},{key:'MONITOR_EMAIL_SMTP_PASSWORD',label:'SMTP 授权码 / 密码',secret:true},{key:'MONITOR_EMAIL_FROM',label:'发件邮箱（可留空）'}
])
const values=ref<Record<string,string>>({}), configured=ref<Record<string,boolean>>({})
const restart=ref(false), busy=ref(false), ready=ref(false), message=ref('')
const rows=ref<{name:string,url:string,status:number|null,result:string,ms:number}[]>([])
const accountRows=ref<{name:string,result:string,detail:string,url:string,status:number|null,code:string,ms:number}[]>([])
const at=ref(0), proxy=ref(false)
async function call(path:string,method='GET',body?:unknown){
 const r=await fetch('/api/'+path,{method,cache:'no-store',headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
 const data=await r.json(); if(!r.ok) throw new Error(data.message||'请求失败'); return data
}
function apply(data:{fields:Record<string,string>,configured:Record<string,boolean>,restartRequired:boolean,refreshSeconds:number}){refreshInterval.value=String(data.refreshSeconds||3);values.value=data.fields;configured.value=data.configured;restart.value=data.restartRequired;ready.value=true}
async function run(fn:()=>Promise<void>){if(busy.value)return;busy.value=true;message.value='';try{await fn()}catch(e){message.value=e instanceof Error?e.message:'请求失败'}finally{busy.value=false}}
onMounted(()=>{void run(async()=>apply(await call('system/settings')))})
function save(clear=false){if(clear&&!window.confirm('清除该组配置？重启后生效。请先确认没有运行中的实盘策略。'))return;void run(async()=>{apply(await call('system/settings','PUT',{group:account.value?'account':'mail',values:Object.fromEntries(fields.value.map(f=>[f.key,values.value[f.key]||''])),clear}));message.value='配置已保存。请确认没有运行中的实盘任务，再重启服务。'})}
function check(){void run(async()=>{const data=await call(account.value?'system/account-check':'monitor/test-mail','POST');message.value=data.message;accountRows.value=data.rows||[]})}
const simulationCheck=ref<{heartbeat:number,checks:{symbol:string,source:string,count:number,end:number,error:string}[]}>()
function checkSpot(){void run(async()=>{simulationCheck.value=await call('system/decision/v2/diagnostics')})}
function diagnose(){void run(async()=>{const data=await call('system/diagnostics','POST');rows.value=data.rows;at.value=data.at;proxy.value=data.proxyConfigured})}
function download(){const url=URL.createObjectURL(new Blob([JSON.stringify({at:at.value,proxyConfigured:proxy.value,rows:rows.value},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='interface-diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
</script>
<template>
 <header class="page-heading"><div><h1>{{section==='diagnostics'?'接口诊断':account?'币安账户配置':'邮箱配置'}}</h1><p>本地工作台 · 系统管理</p></div></header>
 <section class="panel settings-panel" v-if="section==='diagnostics'">
  <div class="settings-heading"><h2>公共行情数据源配置</h2><p class="muted">仅影响新增公共行情与对应诊断，不改变交易接口。</p></div>
  <div v-if="ready" class="market-settings-grid">
   <section v-for="o in publicOptions" :key="o.market" class="market-settings-card">
    <h3>{{o.name}}</h3>
    <label class="field">REST 接口<select v-model="values['PUBLIC_'+o.market+'_REST']" :disabled="busy"><option value="">默认 · {{o.rest[0]}}</option><option v-for="v in o.rest" :key="v">{{v}}</option></select></label>
    <label class="field">WebSocket 接口<select v-model="values['PUBLIC_'+o.market+'_WS']" :disabled="busy"><option value="">默认 · {{o.ws[0]}}</option><option v-for="v in o.ws" :key="v">{{v}}</option></select></label>
    <label class="field">网络访问方式<select v-model="values['PUBLIC_'+o.market+'_NETWORK']" :disabled="busy"><option value="">默认（沿用代理配置）</option><option value="system">沿用系统/环境代理</option><option value="direct">应用层直连</option></select></label>
   </section>
  </div>
  <div class="settings-actions"><button class="btn primary" :disabled="busy||!ready" @click="savePublic">保存数据源配置</button><p v-if="restart" class="muted">配置待重启生效</p></div>
  <div class="diagnostics-heading"><h2>行情刷新设置</h2></div>
  <form v-if="ready" class="settings-form" @submit.prevent="saveRefresh">
   <label class="field">REST 刷新间隔（秒）<input v-model="refreshInterval" type="number" min="1" max="60" step="1" required :disabled="busy"></label>
   <p class="muted">默认 3 秒，适用于三个市场。请求未完成时跳过重叠刷新；保存后重新进入市场行情页面即可。</p>
   <div class="settings-actions"><button class="btn primary" :disabled="busy" type="submit">保存刷新设置</button></div>
  </form>
  <div class="diagnostics-heading"><h2>现货模拟 · 1h</h2></div>
  <button class="btn" :disabled="busy" @click="checkSpot">只读检查最近闭线</button>
  <template v-if="simulationCheck">
    <p>任务心跳 {{simulationCheck.heartbeat ? new Date(simulationCheck.heartbeat).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}) : '暂无'}}</p>
    <p v-for="r in simulationCheck.checks" :key="r.symbol">{{r.symbol}}　{{r.source}}　{{r.count||0}} 根　{{r.end ? new Date(r.end).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}) : '—'}}　{{r.error||'连续'}}</p>
  </template>
  <div class="diagnostics-heading"><h2>接口连通性检测</h2></div>
  <p>检测公共 REST 与 WS 成交消息，不发送交易请求或密钥。</p>
  <div class="settings-actions"><button class="btn primary" :disabled="busy" @click="diagnose">{{busy?'检测中…':'一键检测'}}</button><button class="btn" :disabled="!rows.length||busy" @click="download">导出诊断报告</button></div>
  <p v-if="at">检测时间：{{new Date(at).toLocaleString()}} · 显式代理：{{proxy?'已配置':'未配置（可能使用系统代理）'}}</p>
  <div class="table-scroll" v-if="rows.length"><table><thead><tr><th>接口</th><th>HTTP</th><th>结果</th><th>耗时</th></tr></thead><tbody><tr v-for="row in rows" :key="row.url"><td>{{row.name}}<small class="endpoint">{{row.url}}</small></td><td>{{row.status??'无响应'}}</td><td>{{row.result}}</td><td>{{row.ms}} ms</td></tr></tbody></table></div>
  <p class="muted">HTTP 451 表示地区服务限制；HTTP 200 不代表交易权限或完整业务数据有效。WS 检测以实际成交消息为准；应用层直连不排除系统 TUN。</p>
 </section>
 <section v-else class="panel settings-panel">
  <p class="notice warning">配置仅保存在本机服务端，重启后生效。密钥不回显；留空保留已保存的密钥。请勿共享配置文件。</p>
  <p v-if="restart" class="notice warning">存在尚未生效的配置，请安全停止实盘任务后重启。</p>
  <form v-if="ready" @submit.prevent="save()" class="settings-form" autocomplete="off">
   <label v-for="field in fields" :key="field.key" class="field">{{field.label}} <small v-if="field.secret">{{configured[field.key]?'（已配置）':'（未配置）'}}</small><input v-model="values[field.key]" :type="field.secret?'password':'text'" :placeholder="field.secret&&configured[field.key]?'留空保留原值':''" autocomplete="new-password" :disabled="busy"></label>
   <div class="settings-actions"><button class="btn primary" :disabled="busy" type="submit">保存配置</button><button class="btn" type="button" :disabled="busy||restart" @click="check">{{account?'检查当前账户':'发送测试邮件'}}</button><button class="btn" type="button" :disabled="busy" @click="save(true)">清除配置</button></div>
  </form>
  <div v-if="account && accountRows.length" class="table-scroll"><table><thead><tr><th>检测项</th><th>结果</th><th>HTTP / 错误码</th><th>详情</th><th>耗时</th></tr></thead><tbody><tr v-for="r in accountRows" :key="r.name"><td>{{r.name}}<small class="endpoint">{{r.url}}</small></td><td>{{r.result}}</td><td>{{r.status??'—'}} {{r.code}}</td><td>{{r.detail}}</td><td>{{r.ms}} ms</td></tr></tbody></table></div><p v-if="account">建议试运行仅使用读取权限，禁止提现。账户检查使用当前运行会话，不会下单。</p>
  <p v-else>465 使用 TLS，其他端口要求 STARTTLS；邮件服务器需允许本机访问。</p>
 </section>
 <p v-if="message" class="notice" role="status">{{message}}</p>
</template>
<style scoped>
.settings-panel{padding:24px;display:grid;gap:16px}.settings-form{display:grid;gap:16px;max-width:680px}.settings-actions{display:flex;gap:10px;flex-wrap:wrap}.endpoint{display:block;overflow-wrap:anywhere;color:var(--muted);font-size:11px;max-width:420px}.settings-panel p{margin:0}

.settings-heading h2,.diagnostics-heading h2{font-size:18px;margin:0 0 6px}.settings-heading p,.muted{color:var(--muted);font-size:13px;line-height:1.6}.market-settings-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:16px}.market-settings-card{display:grid;gap:14px;min-width:0;padding:18px;border:1px solid var(--line);border-radius:10px;background:#f7faf8}.market-settings-card h3{font-size:15px;margin:0;color:var(--ink)}.market-settings-card select{text-overflow:ellipsis}.settings-actions{align-items:center}.diagnostics-heading{border-top:1px solid var(--line);padding-top:20px;margin-top:4px}.settings-panel .table-scroll{overflow-x:auto;min-width:0}@media(max-width:570px){.settings-panel{padding:16px}.market-settings-card{padding:14px}}
</style>
