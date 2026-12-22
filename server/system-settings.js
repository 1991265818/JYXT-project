import { accountDiagnostics } from './account-diagnostics.js'
import { sources, sourceConfig, validPublicSetting, probeSocket, refreshSeconds } from './public-market.js'
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'


const groups = { account: ['BINANCE_API_KEY','BINANCE_API_SECRET'], mail: ['MONITOR_EMAIL_TO','MONITOR_EMAIL_SMTP_HOST','MONITOR_EMAIL_SMTP_PORT','MONITOR_EMAIL_SMTP_USER','MONITOR_EMAIL_SMTP_PASSWORD','MONITOR_EMAIL_FROM'] }
groups.public = Object.keys(sources).flatMap(m=>["REST","WS","NETWORK"].map(k=>"PUBLIC_"+m.toUpperCase()+"_"+k))
groups.refresh = ['PUBLIC_REFRESH_SECONDS']
const secret = new Set(['BINANCE_API_KEY','BINANCE_API_SECRET','MONITOR_EMAIL_SMTP_PASSWORD'])
const keys = Object.values(groups).flat()
export function readSettings(file) {
  try { const data = JSON.parse(readFileSync(file, 'utf8')); return Object.fromEntries(keys.filter(k => typeof data[k] === 'string').map(k => [k,data[k]])) }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e }
}
export function saveSettings(file, values) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try { writeFileSync(tmp, JSON.stringify(values, null, 2), { mode: 0o600, flag: 'wx' }); renameSync(tmp,file) }
  finally { rmSync(tmp,{force:true}) }
}
const probes = [
 ['币安现货 REST','https://api.binance.com/api/v3/ping'],
 ['币安 U 本位交易对','https://fapi.binance.com/fapi/v1/exchangeInfo'],
 ['币安币本位交易对','https://dapi.binance.com/dapi/v1/exchangeInfo'],
 ['币安校时','https://fapi.binance.com/fapi/v1/time'],
 ['Alpha 代币','https://www.binance.com/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list'],
 ['Alpha 交易对','https://www.binance.com/bapi/defi/v1/public/alpha-trade/get-exchange-info'],
]
export function createSystemSettings({env, databaseFile, transport, localAccount, directTransport=transport}) {
  const file = join(dirname(databaseFile),'system-settings.json')
  const response = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
  let running = false
  function state() {
    const saved = {...env,...readSettings(file)}
    return { refreshSeconds:refreshSeconds(env), fields:Object.fromEntries(keys.map(k=>[k,secret.has(k)?'':saved[k]??''])), configured:Object.fromEntries(keys.map(k=>[k,Boolean(saved[k])])), restartRequired:keys.some(k=>(saved[k]??'')!==(env[k]??'')) }
  }
  async function probe([name,url,body,t=transport]) {
    const start=Date.now(); let status=null, result='网络异常'
    try {
      const r=await t.fetch(new URL(url),{redirect:'error',signal:AbortSignal.timeout(12000),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
      status=r.status
      if(r.ok){ const data=await r.json(); result=data && typeof data==='object' && data.success!==false && !(typeof data.code==='number'&&data.code<0) && !(typeof data.code==='string'&&data.code!=='000000'&&data.code!=='0')?'JSON 响应正常（未验证完整业务字段）':'业务响应异常' }
      else { await r.body?.cancel(); result=status===451?'地区服务限制':status===429?'频率限制':'HTTP 异常' }
    } catch { if(status!==null) result='响应解析失败' }
    return {name,url,status,result,ms:Date.now()-start}
  }
  return async request=>{
    const path=new URL(request.url).pathname
    if(path.endsWith('/diagnostics')) {
      if(request.method!=='POST') return response({message:'请求方法无效'},405)
      if(running) return response({message:'诊断正在运行'},409)
      running=true
      try { return response({at:Date.now(),rows:await Promise.all([...probes.map(probe), ...Object.keys(sources).flatMap(m=>{const c=sourceConfig(env,m),t=c.mode==='direct'?directTransport:transport,symbol=m==='coinm'?'BTCUSD_PERP':'BTCUSDT',url=c.ws+'/ws/'+symbol.toLowerCase()+'@aggTrade';return [probe([m+' 公共 REST',c.rest+c.prefix+'/exchangeInfo',null,t]),probeSocket(t,url,symbol).then(r=>({...r,name:m+' 公共 WS',url}))]})]),proxyConfigured:Boolean(env.https_proxy||env.HTTPS_PROXY||env.http_proxy||env.HTTP_PROXY)}) }
      finally {running=false}
    }
    if(path.endsWith('/account-check')) {
      if(request.method!=='POST') return response({message:'请求方法无效'},405)
      return response(await accountDiagnostics({env,saved:{...env,...readSettings(file)},transport,localAccount}))
    }
    if(request.method==='GET') return response(state())
    if(request.method!=='PUT') return response({message:'请求方法无效'},405)
    let data; try {data=await request.json()} catch{return response({message:'配置格式错误'},400)}
    if(!data || !Object.hasOwn(groups,data.group) || !data.values || typeof data.values!=='object' || Array.isArray(data.values)) return response({message:'配置格式错误'},400)
    const allowed=groups[data.group], values=readSettings(file)
    for(const [k,v] of Object.entries(data.values)) {
      if(!allowed.includes(k)||typeof v!=='string'||v.length>1024||/[\r\n\0]/.test(v)) return response({message:'配置字段无效'},400)
      if(secret.has(k)&&!v&&!data.clear) continue
      if(data.group==='refresh'&&(data.clear||!/^(?:[1-9]|[1-5][0-9]|60)$/.test(v))) return response({message:'刷新间隔必须为 1 至 60 的整数秒'},400)
      if(data.group==='public'&&!validPublicSetting(k,v)) return response({message:'仅支持列出的官方公共接口及网络模式'},400)
      values[k]=v.trim()
    }
    if(data.group==='refresh'&&data.clear) return response({message:'刷新配置不可清除'},400)
    if(data.clear===true) for(const k of allowed) values[k]=''
    const merged={...env,...values}
    if(data.group==='account' && !data.clear && ['BINANCE_API_KEY','BINANCE_API_SECRET'].some(k=>merged[k]&&!/^[!-~]{1,256}$/.test(merged[k]))) return response({message:'密钥格式无效'},400)
    if(data.group==='account' && Boolean(merged.BINANCE_API_KEY)!==Boolean(merged.BINANCE_API_SECRET)) return response({message:'API Key 和 Secret 必须成对配置'},400)
    if(data.group==='mail' && merged.MONITOR_EMAIL_SMTP_PORT && !/^[0-9]+$/.test(merged.MONITOR_EMAIL_SMTP_PORT)) return response({message:'SMTP 端口无效'},400)
    if(data.group==='mail' && merged.MONITOR_EMAIL_SMTP_PORT && !(Number(merged.MONITOR_EMAIL_SMTP_PORT)>=1&&Number(merged.MONITOR_EMAIL_SMTP_PORT)<=65535)) return response({message:'SMTP 端口无效'},400)
    saveSettings(file,values)
    if(data.group==='refresh') env.PUBLIC_REFRESH_SECONDS=values.PUBLIC_REFRESH_SECONDS||'3'
    return response(state())
  }
}
