import { structure } from './levels.js'
import { scanReader, asset, bindingKey, checkDuplicate, durations } from '../decision-v2/bindings.js'
import { reviewCsv } from './export.js'
import { parameters } from './strategies.js'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { sourceConfig } from '../public-market.js'
import {
  approvalWait,
  balance,
  cancel,
  closeBar,
  createRun,
  migrateApprovals,
  demo,
  expire,
  hour,
  quote,
  replay,
  review,
  symbols,
  validate,
} from './engine.js'

export function spotReader(env, transport, direct) {
  return async function request(symbol, kind, startTime, interval = '1h') {
    if (!symbols.includes(symbol)) throw Error('仅限 BTCUSDT / ETHUSDT 现货')
    const c = sourceConfig(env, 'spot')
    const path = { spec: '/exchangeInfo', quote: '/trades', aggregate: '/aggTrades', bars: '/klines' }[kind]
    const url = new URL(c.rest + c.prefix + path)
    url.searchParams.set('symbol', symbol)
    if (kind === 'bars') {
      url.searchParams.set('interval', interval)
      url.searchParams.set('limit', startTime ? '1000' : '100')
      if (startTime) url.searchParams.set('startTime', String(startTime))
    }
    if (kind === 'quote' || kind === 'aggregate') url.searchParams.set('limit', '1')
    try {
      const r = await (c.mode === 'direct' ? direct : transport).fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!r.ok) {
        const error = Error('币安现货 HTTP ' + r.status)
        error.retry = Number(r.headers.get('retry-after')) * 1000
        throw error
      }
      const data = await r.json()
      if (kind === 'bars') return { source: c.rest, rows: data }
      if (kind === 'aggregate') return { source: c.rest, price: data[0]?.p, time: data[0]?.T }
      if (kind === 'quote') {
        const q = { source: c.rest, price: data[0]?.price, time: data[0]?.time }
        if (q.time && Date.now() - q.time > 10000) {
          const next = await request(symbol, 'aggregate')
          if (next.source === q.source && next.time > q.time) return next
        }
        return q
      }
      const item = data.symbols?.find(
        (x) => x.symbol === symbol && x.status === 'TRADING' && x.isSpotTradingAllowed,
      )
      const filter = (name) => item?.filters.find((f) => f.filterType === name)
      const spec = {
        minQty: filter('LOT_SIZE')?.minQty,
        maximum: filter('LOT_SIZE')?.maxQty,
        step: filter('LOT_SIZE')?.stepSize,
        tick: filter('PRICE_FILTER')?.tickSize,
        minimum: (filter('NOTIONAL') ?? filter('MIN_NOTIONAL'))?.minNotional,
      }
      if (!Object.values(spec).every((x) => Number(x) > 0 && Number.isFinite(+x))) throw Error('缺少现货规格')
      return spec
    } catch (e) {
      if (e.name === 'TimeoutError' || /timeout|timed out/i.test(e.message)) {
        const item = kind === 'bars' ? interval + ' K 线' : kind !== 'spec' ? '成交报价' : '交易规则'
        throw Error(symbol + ' ' + item + '请求超时（8 秒）')
      }
      throw e
    }
  }
}
function fresh(q, at) {
  if (Number.isSafeInteger(q.time)) {
    if (q.time > at) throw Error('成交时间领先本机 ' + (q.time - at) + ' 毫秒，请检查系统校时')
    if (at - q.time > 10000)
      throw Error('成交报价已滞后 ' + Math.floor((at - q.time) / 1000) + ' 秒，超过 10 秒限制')
  }
  if (
    !Number.isSafeInteger(q.time) ||
    q.time > at ||
    at - q.time > 10000 ||
    !(+q.price > 0) ||
    !Number.isFinite(+q.price)
  )
    throw Error('成交报价缺少有效价格或交易时间')
}
function report(s) {
  return { ...s, accounts: Object.values(s.accounts).map((a) => ({ ...a, ...balance(s, a) })) }
}
function costs(b) {
  const { fee = '0.001', slip = '0.0003' } = b
  if (![fee, slip].every((x) => /^0(\.\d{1,8})?$/.test(String(x)) && +x <= 0.01))
    throw Error('成本范围 0～1%')
  const cutoff = b.cutoff ?? null,
    exitHour = b.exitHour ?? null
  if (cutoff !== null || exitHour !== null) {
    if (
      !Number.isInteger(cutoff) ||
      !Number.isInteger(exitHour) ||
      cutoff < 1 ||
      exitHour > 23 ||
      cutoff >= exitHour
    )
      throw Error('请选择有效的北京时间开仓截止和退出整点')
  }
  return { ...parameters(b), fee: String(fee), slip: String(slip), cutoff, exitHour }
}
function csvBars(csv, symbol, at) {
  const [header, ...lines] = csv.trim().split(/\r?\n/)
  if (header !== 'symbol,market,interval,open_time_utc_ms,open,high,low,close,volume' || lines.length > 2000)
    throw Error('CSV 表头不符或超过 2000 行')
  return validate(
    lines.map((line) => {
      const [name, market, interval, t, o, h, l, c, v, ...other] = line.split(',')
      if (name !== symbol || market !== 'spot' || interval !== '1h' || other.length)
        throw Error('标的、市场、周期或列数不符')
      return [+t, o, h, l, c, v, +t + hour - 1]
    }),
    at,
  )
}

const base = '/api/system/decision/v2/'
const routes = [
  'status',
  'reports',
  'plans',
  'ledger',
  'opportunities',
  'positions',
  'bindings',
  'scan',
  'review',
  'pause',
  'paper-exit',
  'replays',
  'strategies',
  'runs',
]

// Resume prior bindings at startup. Legacy-only workspaces need no new files.
export function lazySimulation(options) {
  let service
  const start = () => (service ??= createSimulation(options))
  if (existsSync(options.file)) start()
  const handlers = [...routes, 'diagnostics'].map((path) => [
    base + path,
    (request) => {
      const handler = new Map(start().handlers).get(base + path)
      return handler(request)
    },
  ])
  return { handlers, close: () => service?.close() }
}

export function createSimulation({ file, read, watch, now = Date.now, interval = 3000 }) {
  mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS schema_versions(version INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO schema_versions VALUES(1);
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,at INTEGER,body TEXT);
    CREATE TABLE IF NOT EXISTS strategy_versions(version INTEGER PRIMARY KEY,at INTEGER,body TEXT);
    CREATE TABLE IF NOT EXISTS quotes(batch TEXT,symbol TEXT,at INTEGER,price TEXT,PRIMARY KEY(batch,symbol,at));
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,body TEXT,result TEXT);
    CREATE TABLE IF NOT EXISTS task_leases(task TEXT PRIMARY KEY,owner TEXT,until INTEGER);
    CREATE TABLE IF NOT EXISTS ledger_entries(run TEXT,id TEXT,side TEXT,body TEXT,PRIMARY KEY(run,id,side));`)
  const owner = randomUUID()
  const get = (id) => {
    const state = JSON.parse(db.prepare('SELECT body FROM runs WHERE id=?').get(id)?.body ?? 'null')
    return state && { quotes: [], bindings: [], ...state }
  }
  function save(s) {
    s.batch ??= s.id
    if (s.mode === '实时') {
      const add = db.prepare('INSERT OR IGNORE INTO quotes VALUES(?,?,?,?)')
      for (const q of s.quotes) add.run(s.batch, q.symbol, q.at, q.price)
      s.quotes = []
    }
    const insert = db.prepare('INSERT INTO ledger_entries VALUES(?,?,?,?)')
    for (const row of s.ledger.slice(s.saved ?? 0)) insert.run(s.batch, row.id, row.side, JSON.stringify(row))
    s.saved = s.ledger.length
    db.prepare('INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(
      s.id,
      s.created,
      JSON.stringify(s),
    )
  }
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  tx(() => {
    const live = get('live') ?? { ...createRun(), id: 'live', created: now() }
    migrateApprovals(live, now())
    save(live)
  })
  let stopped = false,
    busy = false
  async function higher(k, source, at, previous) {
    const [days, four] = await Promise.all(
      ['1d', '4h'].map(async (interval) => {
        const cached = interval === '1d' ? previous?.days : previous?.four
        const period = durations[interval]
        if (cached?.at(-1)?.t + period === Math.floor(at / period) * period) return cached
        const data = await read(asset(k), 'bars', undefined, interval)
        const ms = durations[interval],
          bars = validate(data.rows, at, ms)
        if (data.source !== source || bars.at(-1).t + ms !== Math.floor(at / ms) * ms)
          throw Error(interval + ' 收盘数据不完整')
        return bars
      }),
    )
    return { days, four }
  }
  const held = (s, k) => s.plans.some((p) => p.symbol === k && p.status === '持仓')
  function lease() {
    return db
      .prepare(
        `INSERT INTO task_leases VALUES('scan',?,?)
      ON CONFLICT(task) DO UPDATE SET owner=excluded.owner,until=excluded.until
      WHERE owner=excluded.owner OR until<=?`,
      )
      .run(owner, now() + 30000, now()).changes
  }
  async function scan() {
    if (stopped || busy) return false
    const initial = get('live')
    const keys = Object.keys(initial.markets).filter((k) => initial.markets[k]?.enabled || held(initial, k))
    if (!keys.length || !lease()) return false
    busy = true
    try {
      const shared = scanReader(read)
      const packets = await Promise.all(
        keys.map(async (k) => {
          const m = initial.markets[k],
            interval = m.spec.interval ?? '1h',
            period = durations[interval],
            packet = { k, period }
          const needsQuote = initial.plans.some(
            (p) => p.symbol === k && ['持仓', '待审', '已预留'].includes(p.status),
          )
          if (
            now() < m.retryAt ||
            (!needsQuote && now() - m.quoteAt < 6000 && m.end >= Math.floor((now() - 3000) / period) * period)
          )
            return { ...packet, idle: true }
          if (m.enabled && m.end < Math.floor(now() / period) * period) {
            try {
              const [data, spec] = await Promise.all([
                shared(asset(k), 'bars', m.end, interval),
                shared(asset(k), 'spec'),
              ])
              if (data.source !== m.source) throw Error('来源变化，请重新绑定')
              const rows = m.bars.slice(-30).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v, b.t + period - 1])
              packet.bars = validate([...rows, ...data.rows], now(), period).slice(30)
              if (m.spec.multi) packet.higher = await higher(k, m.source, now(), m.higher)
              packet.spec = spec
              if (!packet.bars.length) throw Error('缺少最新闭线 ' + m.end)
            } catch (e) {
              packet.bars = undefined
              packet.error = e.message
              packet.retry = Math.max(packet.retry || 0, e.retry || 0)
            }
          }
          return packet
        }),
      )
      // Fetch quotes after slower candle requests so all bindings see the same fresh trade.
      await Promise.all(
        packets.map(async (packet) => {
          if (packet.idle) return
          try {
            packet.q = await shared(asset(packet.k), 'quote')
          } catch (e) {
            packet.bars = undefined
            packet.error = e.message
            packet.retry = Math.max(packet.retry || 0, e.retry || 0)
          }
          return packet
        }),
      )
      if (stopped) return false
      return tx(() => {
        if (
          !db.prepare("SELECT 1 FROM task_leases WHERE task='scan' AND owner=? AND until>?").get(owner, now())
        )
          return false
        const s = get('live'),
          at = now(),
          list = watch()
        expire(s, at)
        for (const packet of packets) {
          const { k, q } = packet,
            m = s.markets[k]
          if (!m || m.bound !== initial.markets[k].bound) continue
          if (m.enabled && !list.includes(asset(k))) {
            m.enabled = false
            s.bindings.push({ symbol: k, at, disabled: true })
            cancel(s, at, '移除自选', k)
          }
          if (packet.idle) continue
          if (at - m.quoteAt > 15000) {
            cancel(s, at, '报价路径中断', k)
            if (held(s, k)) m.uncertain = true
          }
          try {
            fresh(q ?? {}, at)
            if (packet.bars?.length && q.time < packet.bars.at(-1).t + packet.period)
              throw Error('等待收盘后的首笔成交报价')
            if (q.source !== m.source) throw Error('来源变化')
          } catch (e) {
            packet.error = packet.error || e.message
            packet.q = null
            // Keep the latest boundary available for a short retry. Never replay old entries.
            if (packet.bars?.length && at - (packet.bars.at(-1).t + packet.period) < 60000)
              packet.bars = undefined
          }
          m.error = packet.error || ''
          if (m.error) {
            m.failures = (m.failures || 0) + 1
            m.retryAt =
              at + Math.max(packet.retry || 0, [2000, 5000, 10000, 20000][Math.min(3, m.failures - 1)])
            cancel(s, at, m.error, k)
          } else {
            m.failures = 0
            m.retryAt = 0
          }
        }
        const unsafe = Object.entries(s.markets).some(([k, m]) => held(s, k) && (m.error || m.uncertain))
        if (unsafe) cancel(s, at, '持仓行情中断，暂停新增')
        for (const { k, q, bars, spec, period, higher } of packets) {
          const m = s.markets[k]
          if (!m || m.bound !== initial.markets[k].bound) continue
          if (q && q.time > m.bound) quote(s, k, q.price, q.time)
          if (m.enabled && bars) {
            if (higher) m.higher = higher
            m.spec = { ...m.spec, ...spec }
            for (const bar of bars) {
              const allow =
                bar.t + period === Math.floor(at / period) * period &&
                at - (bar.t + period) < 60000 &&
                !m.error &&
                !unsafe &&
                bar.t >= m.bound - period &&
                at - Math.max(s.heartbeat || 0, m.bound) < 15000
              if (!allow || at >= bar.t + period + 900000) {
                m.missed = bar.t + period
                m.missedReason =
                  m.error ||
                  (unsafe
                    ? '持仓行情中断'
                    : at >= m.missed + 900000
                      ? '补线时已过 15 分钟有效期'
                      : at - m.missed >= 60000
                        ? '收盘数据延迟超过 60 秒'
                        : bar.t + period < m.bound
                          ? '启用前的历史收盘'
                          : '扫描心跳间隔达到 15 秒')
              }
              closeBar(s, k, bar, at, allow)
              if (allow) m.lastEvaluation = at
            }
          }
        }
        s.heartbeat = at
        save(s)
        return true
      })
    } finally {
      busy = false
    }
  }
  const timer = interval
    ? setInterval(() => scan().catch((e) => console.error('模拟扫描失败', e.message)), interval)
    : null
  timer?.unref()
  async function history(b) {
    if (b.mode === 'demo') return demo()
    if (!['history', 'csv'].includes(b.mode) || (b.mode === 'csv' && !b.csv)) throw Error('请选择回放数据')
    const k = b.symbol
    if (!symbols.includes(k)) throw Error('仅支持现货 BTCUSDT / ETHUSDT')
    let bars, source
    if (b.mode === 'csv') {
      bars = csvBars(b.csv, k, now())
      source = 'CSV'
    } else {
      const days = Number(b.days || 0)
      if (![0, 7, 30, 60].includes(days)) throw Error('历史范围无效')
      const at = now(),
        end = Math.floor(at / hour) * hour
      let cursor = days ? end - days * 24 * hour : undefined
      const rows = []
      do {
        const data = await read(k, 'bars', cursor)
        if (source && data.source !== source) throw Error('数据源变化')
        source = data.source
        if (!Array.isArray(data.rows) || !data.rows.length) throw Error('空行情页')
        if (cursor && data.rows[0][0] !== cursor) throw Error('缺口 ' + cursor)
        rows.push(...data.rows)
        if (!days) break
        const next = data.rows.at(-1)[0] + hour
        if (!Number.isSafeInteger(next) || next <= cursor) throw Error('历史游标未推进')
        cursor = next
      } while (cursor < end)
      bars = validate(rows, at)
      if (bars.at(-1).t + hour !== end) throw Error('最新闭线缺失')
    }
    const s = replay(k, bars, costs(b))
    s.markets[k].source = source
    for (const sig of s.signals) sig.source = source
    return s
  }
  async function action(path, b) {
    const { requestId } = b
    const config = parameters(b),
      period = durations[config.interval ?? '1h']
    const k = path === 'bindings' ? bindingKey(b, symbols, config) : b.symbol
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) throw Error('缺少请求号')
    if (
      ['cash', 'equity', 'price', 'qty', 'quantity', 'fill', 'now', 'execute', 'permission'].some((key) =>
        Object.hasOwn(b, key),
      )
    )
      throw Error('不能指定资金、时间或成交')
    if (path === 'replays' && (config.multi || period !== hour)) throw Error('现货历史回放仅支持单周期小时线')
    if (path === 'replays' && b.mode === 'preview') {
      if (!symbols.includes(k)) throw Error('标的无效')
      const bars = csvBars(b.csv, k, now())
      return {
        symbol: k,
        start: bars[0].t,
        end: bars.at(-1).t + hour,
        count: bars.length,
        ignored: b.csv.trim().split(/\r?\n/).length - 1 - bars.length,
      }
    }
    const body = JSON.stringify([path, b])
    function cached() {
      const row = db.prepare('SELECT * FROM requests WHERE id=?').get(requestId)
      if (row && row.body !== body) throw Error('请求号冲突')
      return row && JSON.parse(row.result)
    }
    const prior = cached()
    if (prior) return prior
    let data, spec, q, run, scanned, context
    if (path === 'bindings') {
      if (!symbols.includes(asset(k)) || typeof b.enabled !== 'boolean') throw Error('绑定参数错误')
      if (b.enabled) {
        if (!watch().includes(asset(k))) throw Error('请先添加现货自选')
        ;[data, spec] = await Promise.all([
          read(asset(k), 'bars', undefined, config.interval ?? '1h'),
          read(asset(k), 'spec'),
        ])
        if (config.multi) context = await higher(k, data.source, now())
        q = await read(asset(k), 'quote')
      }
    }
    if (path === 'review' && b.decision === 'approve') {
      const pending = get('live').plans.find((x) => x.id === b.planId)
      if (pending?.status === '待审' && pending.until > now()) q = await read(asset(pending.symbol), 'quote')
    }
    if (path === 'replays') run = await history(b)
    if (path === 'scan') scanned = await scan()
    if (stopped) throw Error('服务已关闭')
    return tx(() => {
      const previous = cached()
      if (previous) return previous
      const s = get('live'),
        at = now()
      expire(s, at)
      if (path === 'bindings') {
        if (b.enabled) {
          if (!watch().includes(asset(k)) || s.markets[k]?.enabled || held(s, k))
            throw Error('自选已移除、已启用或仍持仓')
          fresh(q, at)
          checkDuplicate(s.markets, k, config)
          const bars = validate(data.rows, at, period)
          if (bars.at(-1).t + period !== Math.floor(at / period) * period || data.source !== q.source)
            throw Error('最新闭线缺失或来源变化')
          const parameters = { ...costs(b), structure: !!b.independent }
          const version = db
            .prepare('INSERT INTO strategy_versions(at,body) VALUES(?,?)')
            .run(at, JSON.stringify(parameters)).lastInsertRowid
          const m = (s.markets[k] = {
            bars: [],
            n: 0,
            enabled: true,
            bound: at,
            higher: context,
            source: data.source,
            spec: { ...spec, ...parameters, version },
          })
          for (const bar of bars) closeBar(s, k, bar, at, false)
          m.price = q.price
          m.quoteAt = q.time
          s.bindings.push({ symbol: k, at, source: m.source, spec: m.spec, bars })
        } else if (s.markets[k]) {
          s.markets[k].enabled = false
          s.bindings.push({ symbol: k, at, disabled: true })
          cancel(s, at, '已停用', k)
        }
      } else if (path === 'strategies') {
        const params = costs(b)
        db.prepare('INSERT INTO strategy_versions(at,body) VALUES(?,?)').run(at, JSON.stringify(params))
      } else if (path === 'runs') {
        if (
          !s.paused ||
          s.plans.some((p) => p.status === '持仓') ||
          Object.values(s.markets).some((m) => m.enabled)
        )
          throw Error('请先暂停、退出全部仓位并停用绑定')
        const archived = randomUUID()
        save({ ...s, mode: '已归档', id: archived })
        Object.assign(s, createRun(), { created: at, batch: randomUUID(), heartbeat: null, saved: 0 })
      } else if (path === 'review') {
        const p = s.plans.find((x) => x.id === b.planId)
        if (b.decision === 'approve' && (!p || !watch().includes(asset(p.symbol)))) throw Error('自选已移除')
        if (q && p?.status === '待审') {
          const market = s.markets[p.symbol]
          fresh(q, at)
          if (q.source !== market.source || q.time < market.quoteAt)
            throw Error('报价来源变化或时间倒退，等待重新核验')
          if (q.time === market.quoteAt && +q.price !== +market.price) throw Error('同一时刻的成交报价冲突')
          market.price = q.price
          market.quoteAt = q.time
        }
        review(s, b, at)
      } else if (path === 'pause') {
        if (typeof b.paused !== 'boolean') throw Error('暂停参数错误')
        s.paused = b.paused
        if (s.paused) cancel(s, at, '暂停新增')
      } else if (path === 'paper-exit') {
        const p = s.plans.find((x) => x.id === b.positionId && x.status === '持仓')
        if (!p) throw Error('无持仓')
        p.exit = at
      } else if (run) {
        run.id = randomUUID()
        run.created = at
        save(run)
      } else if (path !== 'scan') throw Error('操作无效')
      save(s)
      const result = { runId: run?.id ?? 'live', scanned }
      db.prepare('INSERT INTO requests VALUES(?,?,?)').run(requestId, body, JSON.stringify(result))
      return result
    })
  }
  const handlers = routes.map((path, i) => [
    '/api/system/decision/v2/' + path,
    async (request) => {
      try {
        if (i < 6 && request.method === 'GET') {
          const id = new URL(request.url).searchParams.get('runId') || 'live'
          const s = get(id)
          if (!s) throw Error('批次不存在')
          if (id === 'live') {
            const at = now()
            expire(s, at)
            for (const p of s.plans)
              if (p.status === '待审') p.approvalWait = approvalWait(p, s.markets[p.symbol], at)
            if (path === 'status')
              for (const [key, m] of Object.entries(s.markets)) {
                if (key.includes(':') && !m.levels) m.levels = structure(m.bars)
              }
            s.versions = db
              .prepare('SELECT version,at,body FROM strategy_versions ORDER BY version DESC')
              .all()
              .map((v) => ({ ...JSON.parse(v.body), version: v.version, at: v.at }))
          }
          if (
            new URL(request.url).searchParams.has('quotes') &&
            s.batch &&
            ['实时', '已归档'].includes(s.mode)
          ) {
            s.quotes = db
              .prepare('SELECT symbol,at,price FROM quotes WHERE batch=? ORDER BY at DESC LIMIT 1000')
              .all(s.batch)
          }
          if (path === 'status' && new URL(request.url).searchParams.get('format') === 'csv') {
            return new Response(reviewCsv(report(s)), {
              headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store' },
            })
          }
          const results = {
            status: () => report(s),
            reports: () =>
              db.prepare("SELECT id,at,json_extract(body,'$.mode') mode FROM runs ORDER BY at DESC").all(),
            plans: () => s.plans,
            ledger: () => s.ledger,
            opportunities: () => s.signals,
            positions: () => s.plans.filter((p) => p.status === '持仓'),
          }
          return Response.json(results[path](), { headers: { 'Cache-Control': 'no-store' } })
        }
        if (
          i < 6 ||
          request.method !== 'POST' ||
          request.headers.get('content-type')?.split(';')[0] !== 'application/json'
        )
          return Response.json({ message: '请求方法错误' }, { status: 405 })
        return Response.json(await action(path, await request.json()))
      } catch (e) {
        return Response.json({ message: e.message }, { status: 409 })
      }
    },
  ])
  handlers.push([
    '/api/system/decision/v2/diagnostics',
    async (request) => {
      if (request.method !== 'GET') return Response.json({ message: '仅支持读取' }, { status: 405 })
      const snapshot = get('live')
      const checks = await Promise.all(
        symbols.map(async (symbol) => {
          try {
            const data = await read(symbol, 'bars')
            const bars = validate(data.rows, now()),
              end = bars.at(-1).t + hour
            return {
              symbol,
              source: data.source,
              end,
              count: bars.length,
              error: end !== Math.floor(now() / hour) * hour ? '末根过期' : snapshot.markets[symbol]?.error,
            }
          } catch (e) {
            return { symbol, error: e.message }
          }
        }),
      )
      return Response.json(
        { heartbeat: snapshot.heartbeat, checks },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    },
  ])
  return {
    handlers,
    scan,
    close() {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      db.prepare('DELETE FROM task_leases WHERE owner=?').run(owner)
      db.close()
    },
  }
}
