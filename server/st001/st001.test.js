import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { advance, boundary, evaluate, parseBar, periods, step } from './signal.js'
import { load, processBars } from './feed.js'
import { run, budget, options, opportunity, approve, quote, summary } from './paper.js'
import { createContract } from './service.js'
import { exportRun } from './csv.js'

const t = Date.UTC(2026, 0, 5, 2, 35),
  k = 'BTCUSDT'
const spec = { tick: '0.1', step: '0.001', maximum: '100', minimum: '5', minQty: '0.001' }
const config = options({ fixed: 50 })
const signal = {
  at: t,
  state: 'TRIGGER',
  score: 8,
  parts: { netR: null },
  d: 1,
  min: 49980,
  max: 50000,
  stop: 49500,
  target: 51250,
}
function setup(d = 1) {
  const s = run()
  s.markets[k] = { spec, config, source: 'mock', enabled: true, frames: {} }
  opportunity(
    s,
    k,
    structuredClone(
      d === 1 ? signal : { ...signal, d: -1, min: 50000, max: 50020, stop: 50500, target: 48750 },
    ),
    t,
  )
  return s
}
test('4.3 预算与净 R，净空间不够时不能放宽目标', () => {
  const p = budget(signal, spec, config, 1000)
  assert.equal(p.qty, '0.009')
  assert.equal(p.risk, '4.95')
  assert.equal(p.profit, '10.8')
  assert.equal(Number(p.netR).toFixed(2), '2.18')
  assert.equal(budget({ ...signal, target: 51100 }, spec, config, 1000).blocked, 'NET_R_BELOW_2')
})
test('双向越界终结，反向离区暂停，批准前零成交，批准后只用新报价', () => {
  for (const d of [1, -1]) {
    const s = setup(d),
      p = s.plans[0]
    quote(s, k, 50000 - 30 * d, t + 1)
    assert.throws(() => approve(s, p, t + 2), /WAIT_PRICE_RETURN/)
    quote(s, k, 50000, t + 3)
    assert.equal(p.state, 'PENDING')
    approve(s, p, t + 4)
    assert.equal(summary(s).reserved, '4.95')
    quote(s, k, 50000, t + 4)
    assert.equal(p.state, 'APPROVED')
    quote(s, k, 50000, t + 5)
    assert.equal(p.state, 'OPEN')
    quote(s, k, 50000 + d * 1300, t + 6)
    assert.equal(p.pnl, '10.8')
    assert.equal(s.cash, '1010.8')
    assert.match(exportRun(s), /人工批准/)
    const other = setup(d)
    quote(other, k, 50000 + 500 * d, t + 10)
    assert.throws(() => approve(other, other.plans[0], t + 11), /PRICE_OUT_OF_RANGE/)
    assert.equal(summary(other).reserved, '0')
  }
})
test('严格两根右侧确认，等高不计，EMA 前 N 根均值初始化', () => {
  const frames = {}
  for (let i = 0; i < 50; i++) {
    const ms = periods['15m']
    const c = i + 1
    advance(frames, '15m', {
      t: i * ms,
      end: (i + 1) * ms,
      c,
      o: c,
      h: i === 2 ? 100 : i === 8 || i === 9 ? 103 : c,
      l: c - 1,
      v: 1,
    })
    if (i === 3) assert.equal(frames['15m'].highs.length, 0)
  }
  assert.deepEqual(frames['15m'].highs, [
    { pivotTime: 2 * periods['15m'], confirmedAt: 5 * periods['15m'], price: 100 },
  ])
  assert.equal(frames['15m'].rows.at(-1).e50, 25.5)
})
function mockFrames(d = 1) {
  const frames = {}
  for (const [interval, ms] of Object.entries(periods)) {
    const end = boundary(t, ms)
    frames[interval] = {
      n: 250,
      end,
      rows: Array.from({ length: 10 }, (_, i) => ({
        direction: d,
        hist: i * d,
        h: 103,
        l: 101.5,
        c: 102,
        o: 102,
      })),
    }
  }
  const f = frames['15m']
  f.atr = 4
  f.highs = [{ price: 110 - d }, { price: d === 1 ? 110 : 100 }]
  f.lows = [{ price: d === 1 ? 99 : 91 }, { price: d === 1 ? 100 : 90 }]
  if (d === -1) frames['5m'].rows.at(-2).h = 98
  Object.assign(frames['5m'].rows.at(-1), { o: 100, c: 100, h: 101, l: 99 })
  return { frames }
}
function shift(m, i, row) {
  for (const [interval, ms] of Object.entries(periods)) m.frames[interval].end = boundary(t + i * step, ms)
  m.frames['5m'].rows.push(row)
  return evaluate(m, t + i * step)
}
test('10:35 水位、触区冻结、次根才确认，4h 缺失不计算', () => {
  for (const d of [1, -1]) {
    const m = mockFrames(d),
      v = evaluate(m, t)
    assert.equal(v.state, 'WAIT_TRIGGER')
    assert.equal(v.parts.trigger, 0)
    assert.equal(v.times['15m'], t - step)
    assert.equal(v.times['1h'], t - 7 * step)
    assert.equal(v.times['4h'], t - 31 * step)
    m.frames['15m'].atr = 20
    const next = shift(m, 1, { o: 100, c: 100 + 2 * d, h: 102, l: 98.5, hist: 11 * d })
    if (d === 1) {
      assert.equal(next.state, 'TRIGGER')
      assert.equal(next.stop, 98)
    } else assert.equal(next.state, 'EXPIRED')
    m.frames['4h'].end -= periods['4h']
    assert.throws(() => evaluate(m, t + step), /4h/)
  }
})
test('触区后第六根未触发则超时，不能在区内反复触发', () => {
  const m = mockFrames()
  evaluate(m, t)
  for (let i = 1; i <= 7; i++) {
    const v = shift(m, i, { c: 100, o: 100, h: 101, l: 99, hist: 1 })
    assert.equal(v.state, i === 6 ? 'EXPIRED' : i > 6 ? 'WAIT_PULLBACK' : 'WAIT_TRIGGER')
  }
})
function bars(interval, start, n) {
  const ms = periods[interval]
  return Array.from({ length: n }, (_, i) => [
    start + i * ms,
    '100',
    '101',
    '99',
    '100',
    '3',
    start + (i + 1) * ms - 1,
  ])
}
test('不接受负成交量、未来数据、缺线及重复', async () => {
  const row = bars('5m', t, 1)[0]
  assert.throws(() => parseBar(row, '5m', t))
  row[5] = -1
  assert.throws(() => parseBar(row, '5m', t + step))
  for (const duplicate of [false, true]) {
    await assert.rejects(
      load(
        async (kind, s, interval, start, end, n) => {
          const rows = bars(interval, start, n)
          if (interval === '5m') {
            if (duplicate) rows[1] = rows[0]
            else rows.pop()
          }
          return rows
        },
        k,
        { frames: {} },
        t,
        t,
      ),
      /缺线|错位/,
    )
  }
})
test('历史与逐根推进得到同一指标状态', async () => {
  const read = async (kind, s, interval, start, end, n) => bars(interval, start, n)
  const a = run('历史'),
    b = run()
  for (const s of [a, b]) s.markets[k] = { frames: {}, spec, config }
  const end = t + 55 * step
  processBars(a, k, await load(read, k, a.markets[k], t, end), t, end, end)
  for (let at = t; at < end; at += step)
    processBars(b, k, await load(read, k, b.markets[k], at, at + step), at, at + step, at + step + 3000)
  assert.deepEqual(a.markets[k].view, b.markets[k].view)
})
test('租约独占、仅启用关注合约、审批越界写入、重复关闭与恢复', async () => {
  let now = t + 3000,
    price = 50000,
    list = [],
    count = 0
  const file = join(mkdtempSync(join(tmpdir(), 'st001-')), 'sim.sqlite')
  const deps = {
    file,
    interval: 0,
    wall: () => now,
    watch: () => list,
    read: async (kind, key, interval, start, end, n) => {
      if (kind === 'clock') return now
      if (kind === 'spec') return spec
      if (kind === 'quote') return { price, time: now }
      count++
      return bars(interval, start, n)
    },
  }
  const send = async (app, path, body) =>
    app.handle(
      path,
      new Request('http://localhost/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const app = createContract(deps)
  const bind = { symbol: k, enabled: true, requestId: '1', fixed: 50 }
  assert.equal((await send(app, 'bind', bind)).status, 409)
  assert.equal(count, 0)
  list = [k]
  assert.equal((await send(app, 'bind', bind)).status, 200)
  assert.equal(count, 5)
  now += step
  await app.tick()
  const second = createContract(deps)
  assert.equal(await second.tick(), false)
  await Promise.all([app.close(), app.close()])
  await second.tick()
  const db = new DatabaseSync(file)
  const get = () => JSON.parse(db.prepare("select body from batches where id='live'").get().body)
  const live = get()
  opportunity(live, k, { ...structuredClone(signal), at: now - 3000 }, now)
  db.prepare("update batches set body=? where id='live'").run(JSON.stringify(live))
  now += 3000
  price = 50500
  const p = live.plans[0]
  const response = await send(second, 'review', {
    requestId: 'rev',
    decision: 'approve',
    planId: p.id,
    revision: p.revision,
  })
  assert.equal((await response.json()).message, 'PRICE_OUT_OF_RANGE')
  assert.equal(get().plans[0].state, 'EXPIRED')
  list = []
  await second.tick()
  assert.equal(get().markets[k].enabled, false)
  db.close()
  await second.close()
})

test('事件禁入可按原期限复核，不提前批准或重复通知', async () => {
  const { recheck } = await import('./paper.js')
  const s = run()
  s.markets[k] = { spec, config: { ...config, eventStart: t, eventEnd: t + 2000 } }
  opportunity(s, k, structuredClone(signal), t)
  const p = s.plans[0]
  assert.equal(p.state, 'BLOCKED')
  assert.throws(() => recheck(s, p, t + 1000), /EVENT_WINDOW/)
  quote(s, k, 50000, t + 2500)
  recheck(s, p, t + 3000)
  assert.equal(p.state, 'PENDING')
  assert.equal(p.until, t + 3 * step)
  assert.equal(s.events.filter((x) => x.state === 'PENDING').length, 1)
  assert.throws(() => recheck(s, p, t + 3100))
})
test('租约被其他代次接管后旧任务不可提交', async () => {
  let now = t + 3000,
    steal = false
  const file = join(mkdtempSync(join(tmpdir(), 'st-fence-')), 'sim.sqlite')
  const app = createContract({
    file,
    interval: 0,
    watch: () => [k],
    wall: () => now,
    read: async (kind, key, period, start, end, n) => {
      if (kind === 'clock') return now
      if (kind === 'spec') return spec
      if (kind === 'quote') return { price: 100, time: now }
      if (steal) db.exec("UPDATE lease SET epoch=epoch+1,owner='other'")
      return bars(period, start, n)
    },
  })
  const db = new DatabaseSync(file)
  try {
    const response = await app.handle(
      'bind',
      new Request('http://localhost/bind', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: k, enabled: true, requestId: 'test' }),
      }),
    )
    assert.ok(response.ok)
    steal = true
    now += step
    await assert.rejects(app.tick(), /租约已失效/)
    assert.equal(
      JSON.parse(db.prepare("select body from batches where id='live'").get().body).markets[k].end,
      t,
    )
  } finally {
    await app.close()
    db.close()
  }
})

test('历史批次离线重复回放沿用相同的合约 K 线、预热和规格', async (t) => {
  let offline = false
  const app = createContract({
    file: ':memory:',
    interval: 0,
    wall: () => 1700000000000,
    watch: () => [],
    read: async (kind, key, period, start, end, n) => {
      if (offline) throw Error('离线模式不应联网')
      if (kind === 'clock') return 1700000000000
      if (kind === 'spec') return spec
      return bars(period, start, n)
    },
  })
  t.after(app.close)
  async function replay(id, sample) {
    const r = await app.handle(
      'replay',
      new Request('http://localhost/replay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: k, requestId: id, days: 7, sample }),
      }),
    )
    const data = await r.json()
    assert.equal(r.status, 200, data.message)
    return (await app.handle('status', new Request('http://localhost/status?id=' + data.runId))).json()
  }
  const a = await replay('1')
  offline = true
  const b = await replay('2', a.id)
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.markets[k].view, b.markets[k].view)
})

test('币本位使用张数预算与反向合约 USD 折算盈亏', () => {
  const s = run()
  const inverse = { ...spec, step: '1', minQty: '1', contractSize: 100 }
  s.markets[k] = { spec: inverse, config: options({ cost: 0 }), source: 'mock' }
  opportunity(s, k, structuredClone(signal), t)
  const p = s.plans[0]
  assert.equal(p.qty, '5')
  assert.equal(p.risk, '5')
  quote(s, k, 50000, t + 1)
  approve(s, p, t + 2)
  quote(s, k, 50000, t + 3)
  quote(s, k, 51250, t + 4)
  assert.equal(p.pnl, '12.5')
})

test('小时 EMA 策略生成待审批计划，未批准不成交', async () => {
  const s = run(),
    config = options({ strategy: 'EMA-ENTRY-01', cost: 0 })
  const end = boundary(t, periods['1h']),
    start = end - periods['1h']
  s.markets[k] = { frames: {}, spec, config, source: 'mock' }
  const read = async (kind, symbol, period, from, to, n) =>
    bars(period, from, n).map((row) =>
      period === '1h' && row[0] === start ? [row[0], '100', '101', '99', '101', '3', row[6]] : row,
    )
  const pack = await load(read, k, s.markets[k], start, end)
  processBars(s, k, pack, start, end, end + 3000)
  assert.equal(s.plans.length, 1)
  assert.equal(s.plans[0].state, 'PENDING')
  quote(s, k, 101, end + 5000)
  assert.equal(s.plans[0].state, 'PENDING')
})

test('同合约不同周期独立扫描，向交易所仅请求原始合约名', async (ctx) => {
  let now = t + 3000
  const app = createContract({
    file: ':memory:',
    interval: 0,
    wall: () => now,
    watch: () => [k],
    read: async (kind, key, interval, start, end, n) => {
      if (kind === 'clock') return now
      assert.equal(key, k)
      if (kind === 'spec') return spec
      if (kind === 'quote') return { time: now, price: 50000 }
      return bars(interval, start, n)
    },
  })
  ctx.after(() => app.close())
  const bind = async (interval, enabled = true) => {
    const response = await app.handle(
      'bind',
      new Request('http://localhost/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: interval + enabled,
          symbol: k,
          strategy: 'breakout',
          independent: true,
          interval,
          enabled,
        }),
      }),
    )
    assert.equal(response.status, 200, await response.text())
  }
  await bind('15m')
  await bind('4h')
  await bind('15m', false)
  now += step
  await app.tick()
  const { markets } = await (await app.handle('status', new Request('http://localhost/status'))).json()
  assert.equal(markets[k + ':breakout:15m'].enabled, false)
  assert.equal(markets[k + ':breakout:4h'].end, t + step)
})

test('双向合约 EMA 下穿生成空单，审批后下跌止盈', async () => {
  const s = run(),
    config = options({ strategy: 'EMA-ENTRY-01', bias: 'both', cost: 0 })
  const end = boundary(t, periods['1h']),
    start = end - periods['1h']
  s.markets[k] = { frames: {}, spec, config, source: 'mock' }
  const read = async (kind, symbol, period, from, to, n) =>
    bars(period, from, n).map((row) =>
      period === '1h' && row[0] === start ? [row[0], '100', '101', '98', '99', '3', row[6]] : row,
    )
  processBars(s, k, await load(read, k, s.markets[k], start, end), start, end, end + 3000)
  const p = s.plans[0]
  assert.equal(p.d, -1)
  assert.equal(p.state, 'PENDING')
  assert.ok(+p.stop > 99 && +p.target < 99)
  quote(s, k, 99, end + 4000)
  approve(s, p, end + 5000)
  quote(s, k, 99, end + 6000)
  quote(s, k, 90, end + 7000)
  assert.equal(p.state, 'CLOSED')
  assert.ok(+p.pnl > 0)
})
