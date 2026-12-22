import { scanReader, asset, bindingKey, checkDuplicate } from '../decision-v2/bindings.js'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { boundary, step, symbols, evaluate, periods } from './signal.js'
import { load, processBars } from './feed.js'
import { run, options, expire, summary, quote, approve, reject, recheckable, recheck } from './paper.js'
import { exportRun } from './csv.js'

const base = '/api/system/decision/st001/'
const routes = ['status', 'bind', 'pause', 'scan', 'review', 'exit', 'replay', 'export']
const active = (p) => ['PENDING', 'APPROVED', 'OPEN'].includes(p.state) || recheckable(p)
function market(config, spec, at, source) {
  return { config, spec, frames: {}, source, bound: at, enabled: true }
}
export function lazyContract(options) {
  let api
  const get = () => (api ??= createContract(options))
  if (existsSync(options.file)) get()
  return {
    handlers: routes.map((path) => [
      base + (options.marketType === 'coinm' ? 'coinm/' : '') + path,
      (request) => get().handle(path, request),
    ]),
    close: () => api?.close(),
  }
}

export function createContract({
  file,
  watch,
  read,
  wall = Date.now,
  interval = 1000,
  marketType = 'usdm',
  allowed = symbols,
  source = 'https://fapi.binance.com',
}) {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file),
    owner = randomUUID()
  db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS lease(id INTEGER PRIMARY KEY,owner TEXT,epoch INTEGER,until INTEGER);
 CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,created INTEGER,body TEXT);
 CREATE TABLE IF NOT EXISTS bars(source TEXT,market TEXT,symbol TEXT,period TEXT,t INTEGER,body TEXT,
 PRIMARY KEY(source,market,symbol,period,t));
 CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,body TEXT,result TEXT);`)
  const get = (id = 'live') =>
    JSON.parse(db.prepare('SELECT body FROM batches WHERE id=?').get(id)?.body ?? 'null')
  const save = (s) =>
    db
      .prepare('INSERT INTO batches VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
      .run(s.id, s.created, JSON.stringify(s))
  let closed = false,
    job,
    stop,
    offset = 0,
    synced = null
  const now = () => wall() + offset
  function tx(fn) {
    if (closed) throw Error('服务已关闭')
    db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      db.exec('COMMIT')
      return r
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  tx(() => {
    if (!get()) save({ ...run(), id: 'live', created: wall() })
  })
  function claim() {
    return db
      .prepare(
        `INSERT INTO lease VALUES(1,?,1,?) ON CONFLICT(id) DO UPDATE SET
    owner=excluded.owner,epoch=epoch+1,until=excluded.until WHERE owner=excluded.owner OR until<=?
    RETURNING epoch`,
      )
      .get(owner, wall() + 30000, wall())?.epoch
  }
  function verify(epoch) {
    if (!db.prepare('SELECT 1 FROM lease WHERE owner=? AND epoch=? AND until>?').get(owner, epoch, wall()))
      throw Error('扫描租约已失效')
  }
  const check = db.prepare(
    'SELECT body FROM bars WHERE source=? AND market=? AND symbol=? AND period=? AND t=?',
  )
  const put = db.prepare('INSERT OR IGNORE INTO bars VALUES(?,?,?,?,?,?)')
  function cache(k, pack) {
    for (const [period, list] of Object.entries(pack))
      for (const b of list) {
        const body = JSON.stringify(b),
          args = [source, marketType, k, period, b.t]
        const old = check.get(...args)
        if (old && old.body !== body) throw Error(period + ' K 线冲突 ' + b.t)
        if (!old) put.run(...args, body)
      }
  }
  async function clock(force = false) {
    if (!force && synced != null && wall() >= synced && wall() - synced < 30000) return now()
    const start = wall(),
      server = await read('clock'),
      finish = wall()
    if (
      !Number.isSafeInteger(server) ||
      Math.abs(server - finish) > 60000 ||
      server <= 0 ||
      finish < start ||
      finish - start > 1500
    )
      throw Error('交易所校时不可信')
    offset = server - Math.round((start + finish) / 2)
    synced = finish
    return now()
  }
  function fresh(q, at) {
    if (
      !Number.isSafeInteger(q?.time) ||
      q.time > at + 250 ||
      at - q.time > 10000 ||
      !Number.isFinite(+q.price) ||
      +q.price <= 0
    )
      throw Error('报价过期或无效')
  }
  function failed(k, reason, epoch, bound) {
    tx(() => {
      verify(epoch)
      const s = get(),
        m = s.markets[k]
      if (m?.bound !== bound) return
      m.error = reason.message
      m.failedAt ??= wall()
      m.retries = (m.retries ?? 0) + 1
      m.retryAt = wall() + Math.max(reason.wait || 0, [2000, 5000, 10000, 20000][Math.min(3, m.retries - 1)])
      expire(s, now(), 'DATA_UNAVAILABLE', k)
      for (const p of s.plans) if (p.symbol === k && p.state === 'OPEN') p.uncertain = true
      save(s)
    })
  }
  async function scan() {
    const initial = get(),
      keys = Object.keys(initial.markets).filter(
        (k) => initial.markets[k]?.enabled || initial.plans.some((p) => p.symbol === k && active(p)),
      )
    if (!keys.length) return false
    const epoch = claim()
    if (!epoch) return false
    const renew = setInterval(() => {
      if (!closed)
        db.prepare('UPDATE lease SET until=? WHERE owner=? AND epoch=? AND until>?').run(
          wall() + 30000,
          owner,
          epoch,
          wall(),
        )
    }, 8000)
    try {
      const shared = scanReader(read)
      for (const k of keys) {
        if (closed) return false
        const old = initial.markets[k]
        try {
          const followed = watch().includes(asset(k))
          if (!followed && old.enabled)
            tx(() => {
              verify(epoch)
              const s = get(),
                m = s.markets[k]
              if (m?.bound === old.bound) {
                m.enabled = false
                m.error = '已移除合约自选'
                expire(s, now(), 'UNFOLLOWED', k)
                save(s)
              }
            })
          if (wall() < old.retryAt) continue
          const need = initial.plans.some((p) => p.symbol === k && active(p))
          const enabled = initial.scanning && old.enabled && followed
          if (!enabled && !need) continue
          const at = await clock(),
            end = boundary(at - old.config.delay * 1000, step)
          const due = enabled && end > old.end
          const fetchQuote = need && (!old.checked || at - old.checked >= 3000)
          if (!due && !fetchQuote) continue
          let pack, spec, q
          let barError
          if (due) {
            try {
              spec = await shared('spec', asset(k))
              pack = await load(shared, asset(k), old, old.end, end)
            } catch (e) {
              if (!initial.plans.some((p) => p.symbol === k && p.state === 'OPEN')) throw e
              barError = e
            }
          }
          if (fetchQuote || due) q = await read('quote', asset(k))
          if (closed) return false
          const time = await clock()
          if (q) fresh(q, time)
          tx(() => {
            verify(epoch)
            const s = get(),
              m = s.markets[k]
            if (!m || m.bound !== old.bound || m.end !== old.end) return
            expire(s, time)
            if (m.enabled && !watch().includes(asset(k))) {
              m.enabled = false
              expire(s, time, 'UNFOLLOWED', k)
            }
            if (need && time - m.quoteAt > 15000) {
              expire(s, time, 'QUOTE_GAP', k)
              for (const p of s.plans) if (p.symbol === k && p.state === 'OPEN') p.uncertain = true
            }
            if (pack && m.enabled && s.scanning) {
              cache(asset(k), pack)
              if (JSON.stringify(m.spec) !== JSON.stringify(spec)) expire(s, time, 'SPEC_CHANGED', k)
              m.spec = spec
              const missed =
                m.bound >= end ||
                !!m.failedAt ||
                end - old.end > step ||
                time - end > 60000 ||
                m.resumeAfter >= end
              if (missed) m.missed = end
              processBars(s, k, pack, old.end, end, time, missed)
              m.lastSuccess = time
            }
            if (q && (m.quoteAt == null || q.time > m.quoteAt)) {
              // Do not enter on a quote from a new interval before its higher frames are complete.
              const pending = s.plans.some((p) => p.symbol === k && p.state === 'APPROVED')
              if (!pending || m.end >= boundary(time, step)) quote(s, k, q.price, q.time)
            }
            m.checked = time
            if (barError) {
              for (const p of s.plans) if (p.symbol === k && p.state === 'OPEN') p.uncertain = true
              save(s)
              return
            }
            if (m.enabled) m.error = ''
            m.failedAt = null
            m.retryAt = 0
            m.retries = 0
            save(s)
          })
          if (barError) failed(k, barError, epoch, old.bound)
        } catch (e) {
          if (!closed) failed(k, e, epoch, old.bound)
        }
      }
      if (!closed)
        tx(() => {
          verify(epoch)
          const s = get()
          if (
            !s.heartbeat ||
            wall() - s.heartbeat >= 5000 ||
            s.plans.some((p) => active(p) && p.state !== 'OPEN' && p.until <= now())
          ) {
            s.heartbeat = wall()
            s.offset = offset
            s.synced = synced
            expire(s, now())
            save(s)
          }
        })
      return true
    } finally {
      clearInterval(renew)
    }
  }
  function tick() {
    if (closed) return Promise.resolve(false)
    if (!job)
      job = scan().finally(() => {
        job = null
      })
    return job
  }
  const timer = interval
    ? setInterval(
        () =>
          tick().catch((e) => {
            if (!closed) console.error('ST-001', e.message)
          }),
        interval,
      )
    : null
  timer?.unref()
  async function action(path, b) {
    const id = b.requestId,
      body = JSON.stringify([path, b]),
      k = path === 'bind' ? bindingKey(b, allowed, options(b)) : b.symbol
    if (typeof id !== 'string' || !id || id.length > 100) throw Error('无效请求编号')
    function cached() {
      const r = db.prepare('SELECT * FROM requests WHERE id=?').get(id)
      if (r && r.body !== body) throw Error('请求冲突')
      return r && JSON.parse(r.result)
    }
    const prior = cached()
    if (prior) return prior
    let binding, history, pack, q, spec
    if (path === 'scan') await tick()
    if (path === 'bind' || path === 'replay') {
      if (!allowed.includes(asset(k))) throw Error('标的不在白名单')
      if (path === 'replay' || b.enabled === true) {
        const config = options(b)
        if (path === 'bind' && !watch().includes(asset(k))) throw Error('请先加入对应市场自选')
        const previous = path === 'replay' && b.sample ? get(b.sample) : null
        if (b.sample && (!previous || previous.mode !== '历史' || !previous.markets[k]))
          throw Error('样本与标的不匹配')
        const at = previous ? wall() : await clock(true)
        spec = previous?.markets[k].spec ?? (await read('spec', asset(k)))
        const end = previous?.end ?? boundary(at - config.delay * 1000, step)
        const days = path === 'bind' ? 0 : b.days
        if (!previous && (![0, 7, 30, 60].includes(days) || (path === 'replay' && !days)))
          throw Error('回放时间范围无效')
        const from = previous?.from ?? end - days * 86400000
        binding = market(config, spec, at, source)
        const local = async (kind, symbol, period, start, until) => {
          const rows = db
            .prepare(
              'SELECT body FROM bars WHERE source=? AND market=? AND symbol=? AND period=? AND t>=? AND t<? ORDER BY t',
            )
            .all(source, marketType, symbol, period, start, until)
          return rows.map((row) => {
            const bar = JSON.parse(row.body)
            return [bar.t, bar.o, bar.h, bar.l, bar.c, bar.v, bar.t + periods[period] - 1]
          })
        }
        pack = await load(previous ? local : read, asset(k), binding, from, end)
        if (path === 'bind') {
          q = await read('quote', asset(k))
          fresh(q, await clock(true))
          binding.price = q.price
          binding.quoteAt = q.time
          processBars({ markets: { [k]: binding } }, k, pack, from, end, now())
          evaluate(binding, end)
          delete binding.touch
          binding.view.state = 'WATCHING'
          binding.view.reason = '预热完成，等待启用后的新闭线'
        } else {
          history = { ...run('历史'), id: randomUUID(), created: at, from, end, sample: previous?.id }
          history.markets[k] = binding
          processBars(history, k, pack, from, end, at)
        }
      } else if (b.enabled !== false) throw Error('请明确启停状态')
    }
    if (path === 'review' && ['approve', 'recheck'].includes(b.decision)) {
      const plan = get().plans.find((p) => p.id === b.planId)
      if (!plan || !(b.decision === 'recheck' ? recheckable(plan) : plan.state === 'PENDING'))
        throw Error(plan?.reason || '计划不存在')
      await clock(true)
      spec = await read('spec', asset(plan.symbol))
      q = await read('quote', asset(plan.symbol))
      fresh(q, now())
    }
    const result = tx(() => {
      const prior = cached()
      if (prior) return prior
      const s = get(),
        at = now(),
        m = s.markets[k]
      let error
      if (pack && !history?.sample) cache(asset(k), pack)
      if (path === 'bind') {
        if (binding) {
          checkDuplicate(s.markets, k, binding.config)
          if (
            !watch().includes(asset(k)) ||
            (m?.enabled && !b.replace) ||
            s.plans.some((p) => p.symbol === k && p.state === 'OPEN')
          )
            throw Error('检查自选、已有绑定或持仓')
          expire(s, at, 'CONFIG_CHANGED', k)
          binding.bound = at
          s.markets[k] = binding
        } else if (m) {
          m.enabled = false
          expire(s, at, 'DISABLED', k)
        }
      } else if (path === 'pause') {
        if (!['paused', 'scanning'].includes(b.scope) || typeof b.value !== 'boolean')
          throw Error('开关参数错误')
        s[b.scope] = b.value
        if (!s.scanning || s.paused) expire(s, at, 'PAUSED')
        if (b.scope === 'scanning' && s.scanning)
          for (const market of Object.values(s.markets)) market.resumeAfter = at
      } else if (path === 'review' || path === 'exit') {
        const p = s.plans.find((p) => p.id === b.planId)
        if (!p || p.revision !== b.revision)
          throw Error(p?.state === 'EXPIRED' ? p.reason : 'VERSION_CONFLICT')
        const market = s.markets[p.symbol]
        if (path === 'exit') {
          if (p.state !== 'OPEN') throw Error('持仓已关闭')
          p.exitRequested = at
        } else {
          if (!(b.decision === 'recheck' ? recheckable(p) : p.state === 'PENDING'))
            throw Error('VERSION_CONFLICT')
          p.note = String(b.note ?? '').slice(0, 300)
          if (b.decision === 'reject') reject(s, p, at)
          else if (['approve', 'recheck'].includes(b.decision)) {
            if (
              !watch().includes(asset(p.symbol)) ||
              !market.enabled ||
              JSON.stringify(spec) !== JSON.stringify(p.spec)
            )
              expire(s, at, 'BINDING_CHANGED', p.symbol)
            else if (market.end < boundary(at, step) || market.error || !s.scanning)
              throw Error('等待新闭线核对')
            else {
              expire(s, at)
              quote(s, p.symbol, q.price, q.time)
            }
            try {
              if (b.decision === 'recheck') recheck(s, p, at)
              else approve(s, p, at)
            } catch (e) {
              error = e.message
            }
          } else throw Error('无效审批')
        }
      } else if (history) save(history)
      else if (path !== 'scan') throw Error('无效操作')
      save(s)
      const reply = { runId: history?.id ?? 'live', error }
      db.prepare('INSERT INTO requests VALUES(?,?,?)').run(id, body, JSON.stringify(reply))
      return reply
    })
    return result
  }
  async function handle(path, req) {
    try {
      if (path === 'status' || path === 'export') {
        if (req.method !== 'GET') throw Error('仅限读取')
        const s = get(new URL(req.url).searchParams.get('id') || 'live')
        if (!s) throw Error('批次不存在')
        if (path === 'export')
          return new Response(exportRun(s, marketType), {
            headers: { 'content-type': 'text/csv;charset=utf-8', 'cache-control': 'no-store' },
          })
        for (const p of s.plans) p.recheckable = recheckable(p)
        const markets = Object.fromEntries(
          Object.entries(s.markets).map(([k, { frames, ...m }]) => [
            k,
            { ...m, next: m.end + step + m.config.delay * 1000 },
          ]),
        )
        return Response.json(
          {
            ...s,
            markets,
            ...summary(s),
            reports: db
              .prepare(
                "SELECT id,created,json_extract(body,'$.from') AS start,json_extract(body,'$.end') AS end,CASE WHEN json_type(body,'$.markets.BTCUSDT') IS NOT NULL THEN 'BTCUSDT' ELSE 'ETHUSDT' END AS symbol FROM batches ORDER BY created DESC",
              )
              .all(),
          },
          { headers: { 'cache-control': 'no-store' } },
        )
      }
      if (req.method !== 'POST' || req.headers.get('content-type')?.split(';')[0] !== 'application/json')
        throw Error('请求方法错误')
      const reply = await action(path, await req.json())
      if (reply.error) throw Error(reply.error)
      return Response.json(reply)
    } catch (e) {
      return Response.json({ message: e.message }, { status: 409 })
    }
  }
  function close() {
    if (stop) return stop
    closed = true
    clearInterval(timer)
    stop = Promise.resolve(job)
      .catch(() => {})
      .then(() => {
        db.prepare("UPDATE lease SET owner='',until=0 WHERE owner=?").run(owner)
        db.close()
      })
    return stop
  }
  return { handle, tick, close }
}
