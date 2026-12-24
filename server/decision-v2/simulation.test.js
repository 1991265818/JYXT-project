import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { indicators } from '../decision.js'
import {
  balance,
  cancel,
  closeBar,
  createRun,
  demo,
  hour,
  quote,
  replay,
  review,
  validate,
} from './engine.js'
import { createSimulation, spotReader } from './service.js'

const btc = 'BTCUSDT',
  end = Date.UTC(2026, 0, 5, 2)
const bar = (i, c = 99) => ({ t: end + (i - 31) * hour, o: 99, h: c, l: 99, c, v: 1 })
const warm = Array.from({ length: 30 }, (_, i) => bar(i))
const rows = (bars) => bars.map(({ t, o, h, l, c, v }) => [t, o, h, l, c, v, t + hour - 1])
const cross = [...warm, bar(30, 100)]
const free = { fee: '0', slip: '0', step: '0.01' }
function start() {
  const s = createRun('固定演示', free)
  for (const b of cross) closeBar(s, btc, b, b.t + hour)
  return s
}
test('旧 EMA 上涨、下跌及水平样本', () => {
  for (const dir of [-1, 0, 1]) {
    const { fast, slow } = indicators(warm.map((_, i) => [0, 0, 0, 0, 100 + i * dir]))
    assert.equal(Math.sign(fast - slow), dir)
  }
})
test('第 13.3 节：单次上穿，A 止损，B 越界，末次报价重放不重复', () => {
  const s = demo()
  quote(s, btc, 98, end + 300000)
  assert.equal(s.signals.length, 1)
  assert.deepEqual(
    s.plans.map((p) => [p.status, p.risk, p.qty]),
    [
      ['已平', '4.998', '2.38'],
      ['失效', '4.998', '2.38'],
    ],
  )
  assert.deepEqual(
    s.ledger.map((r) => r.cash),
    ['762', '995.24'],
  )
  assert.equal(s.accounts.B.cash, '1000')
  assert.match(s.plans[1].reason, /越界/)
  assert.equal(s.signals[0].fast.toFixed(6), '99.153846')
})
test('忽略未收线和重复，拒绝冲突、错序、缺口和无效价格', () => {
  const data = rows(cross)
  assert.equal(validate(data, end - 1).length, 30)
  assert.equal(validate([...data, data.at(-1)], end).length, 31)
  assert.throws(() => validate([...data, ...rows([bar(30, 101)])], end), /冲突/)
  assert.throws(
    () =>
      validate(
        data.filter((_, i) => i !== 3),
        end,
      ),
    /缺口/,
  )
  assert.throws(() => validate(rows([...warm, bar(30, 0)]), end), /OHLCV/)
})
test('无未来数据，同方向不重复，末根信号不回填', () => {
  const a = replay(btc, cross, free),
    b = replay(btc, [...cross, bar(31, 120), bar(32, 190)], free)
  assert.deepEqual(a.signals, b.signals)
  assert.equal(a.ledger.length, 0)
  assert.equal(a.plans[0].status, '已预留')
  assert.equal(b.plans[0].status, '失效')
  assert.equal(
    replay(
      btc,
      Array.from({ length: 40 }, (_, i) => bar(i, 100 + i)),
      free,
    ).signals.length,
    0,
  )
})
test('人工拒绝不影响自动账户，错误版本与过期均拒绝', () => {
  const s = start(),
    p = s.plans[1]
  const b = { planId: p.id, revision: 1, accountId: 'B', decision: 'reject' }
  assert.throws(() => review(s, { ...b, revision: 0 }, end + 1))
  review(s, b, end + 2)
  quote(s, btc, 100, end + 3)
  assert.equal(p.status, '拒绝')
  assert.equal(s.plans[0].status, '持仓')
  assert.equal(+balance(s, s.accounts.B).frozen, 0)
  assert.throws(() => review(start(), b, end + 900000))
})
test('审批后只使用新报价，暂停释放冻结且保留退出', () => {
  const s = start()
  quote(s, btc, 100, end + 1)
  review(s, { planId: s.plans[1].id, accountId: 'B', decision: 'approve', revision: 1 }, end + 3)
  quote(s, btc, 100, end + 2)
  assert.equal(s.ledger.length, 1)
  assert.equal(String(balance(s, s.accounts.B).frozen), '238.238')
  cancel(s, end + 4, '暂停')
  assert.equal(+balance(s, s.accounts.B).frozen, 0)
  quote(s, btc, 104, end + 5)
  assert.equal(s.ledger.length, 2)
})
test('8.4 固定量成交核算、歧义、跳空和费用', () => {
  for (const [high, low, expected, fee] of [
    [105, 99, '1010', '0'],
    [103, 97, '995', '0'],
    [105, 97, '995', '0'],
    [103, 99, '990', '0'],
    [105, 99, '1009.49', '0.001'],
  ]) {
    const s = start(),
      p = s.plans[0]
    // Fixed-quantity accounting fixture uses an exact 100 limit and zero entry slippage.
    p.max = '100'
    p.qty = '2.5'
    if (+fee) {
      p.fee = fee
      p.stop = '98.20'
    }
    quote(s, btc, 100, end + 1, { t: end, h: high, l: low, c: 100 })
    if (p.status === '持仓') quote(s, btc, 96, end + hour + 1)
    assert.equal(s.accounts.A.cash, expected)
    if (+fee) assert.equal(s.accounts.A.fees, '0.51')
    if (high === 105 && low === 97) assert.equal(p.reason, 'AMBIGUOUS_BAR')
  }
})
function fixture() {
  let at = end - 1000,
    price = '99',
    list = [btc],
    lag = 0,
    offline = false
  const file = join(mkdtempSync(join(tmpdir(), 'decision-')), 'test.sqlite')
  const options = {
    file,
    interval: 0,
    now: () => at,
    watch: () => list,
    read: async (k, kind, start) => {
      if (offline) throw Error('断网')
      assert.equal(k, btc)
      if (kind === 'bars') return { source: 'mock', rows: rows(start ? [cross.at(-1)] : warm) }
      if (kind === 'spec') return { step: '0.01', tick: '0.01', minimum: '5' }
      assert.equal(kind, 'quote')
      return { price, time: at - lag, source: 'mock' }
    },
  }
  let app = createSimulation(options)
  const send = async (path, body) => {
    const url = '/api/system/decision/v2/' + path
    const res = await new Map(app.handlers).get(url)(
      new Request(
        'http://localhost' + url,
        body
          ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {},
      ),
    )
    const result = await res.json()
    if (!res.ok) throw Error(result.message)
    return result
  }
  return {
    file,
    send,
    another: () => createSimulation(options),
    close: () => app.close(),
    bind: () => send('bindings', { requestId: 'bind', enabled: true, symbol: btc, ...free }),
    restart() {
      app.close()
      app = createSimulation(options)
    },
    tick(ms, x) {
      at = end + ms
      price = String(x)
      return app.scan()
    },
    unwatch() {
      list = []
    },
    lag(ms) {
      lag = ms
    },
    disconnect() {
      offline = true
    },
  }
}
test('独立 SQLite 重启、租约和重复审批幂等', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  await f.tick(3000, 100)
  const other = f.another()
  try {
    assert.equal(await other.scan(), false)
  } finally {
    other.close()
  }
  await f.tick(5000, 100)
  assert.equal((await f.send('ledger')).length, 0)
  assert.equal((await f.send('plans')).length, 1)
  const p = (await f.send('plans'))[0]
  const body = { requestId: 'ok', planId: p.id, accountId: 'B', revision: 1, decision: 'approve' }
  await Promise.all([f.send('review', body), f.send('review', body)])
  await assert.rejects(f.send('review', { ...body, decision: 'reject' }), /冲突/)
  await f.tick(6000, 100)
  f.restart()
  await f.tick(6000, 100)
  await f.tick(7000, 98)
  f.restart()
  await f.tick(7000, 98)
  const s = await f.send('status')
  assert.equal(s.signals.length, 1)
  assert.equal(s.ledger.length, 2)
  assert.deepEqual(
    s.accounts.map((a) => a.cash),
    ['995.24'],
  )
  const db = new DatabaseSync(f.file, { readOnly: true })
  assert.equal(db.prepare('select count(*) n from ledger_entries').get().n, 2)
  db.close()
})
test('移除自选后不再新增，保留已有仓位退出', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  await f.tick(3000, 100)
  await f.tick(5000, 100)
  await approve(f)
  f.unwatch()
  await f.tick(7000, 98)
  const s = await f.send('status')
  assert.equal(s.markets[btc].enabled, false)
  assert.equal(s.ledger.length, 2)
  assert.equal(s.plans[0].status, '已平')
})
test('断网不成交，固定演示与实时隔离', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  await f.tick(3000, 100)
  f.disconnect()
  await f.tick(5000, 100)
  await f.send('replays', { requestId: 'demo', mode: 'demo' })
  const s = await f.send('status')
  assert.equal(s.ledger.length, 0)
  assert.equal(s.markets[btc].error, '断网')
  assert.equal((await f.send('reports')).length, 2)
})
test('行情适配器只能读取公开现货接口', async () => {
  const calls = []
  const transport = {
    fetch: async (url, init) => {
      assert.equal(init.method, undefined)
      calls.push(url.pathname)
      return Response.json([])
    },
  }
  const read = spotReader({}, transport, transport)
  await read(btc, 'bars')
  await read(btc, 'quote')
  await assert.rejects(read(btc, 'spec'))
  assert.deepEqual(calls, ['/api/v3/klines', '/api/v3/trades', '/api/v3/exchangeInfo'])
})

test('停用、暂停后方可归档；批次资金、成本、账本相互隔离', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  await f.tick(3000, 100)
  await f.tick(5000, 100)
  await approve(f)
  await f.tick(8000, 98)
  await assert.rejects(f.send('runs', { requestId: 'bad' }))
  await f.send('pause', { requestId: 'pause', paused: true })
  await f.send('bindings', { requestId: 'stop', enabled: false, symbol: btc })
  await f.send('runs', { requestId: 'archive' })
  f.restart()
  assert.equal((await f.send('ledger')).length, 0)
  assert.equal((await f.send('status')).accounts[0].cash, '1000')
  const db = new DatabaseSync(f.file, { readOnly: true })
  const archived = JSON.parse(db.prepare("select body from runs where id!='live'").get().body)
  assert.equal(archived.accounts.B.cash, '995.24')
  assert.equal(archived.ledger.length, 2)
  assert.equal(db.prepare('select count(*) n from quotes').get().n, 3)
  db.close()
})
test('离线 CSV 校验、重复冲突隔离、未知标的禁用', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.tick(3000, 100)
  const csv =
    'symbol,market,interval,open_time_utc_ms,open,high,low,close,volume\n' +
    rows(cross)
      .map((r) => 'BTCUSDT,spot,1h,' + r.slice(0, 6).join(','))
      .join('\n')
  await f.send('replays', { mode: 'csv', requestId: 'csv', csv, symbol: btc })
  await assert.rejects(
    f.send('replays', {
      mode: 'csv',
      requestId: 'csv2',
      csv: csv + '\nBTCUSDT,spot,1h,' + (end - hour) + ',99,101,99,101,1',
      symbol: btc,
    }),
    /冲突/,
  )
  await assert.rejects(f.send('bindings', { requestId: 'alt', enabled: true, symbol: 'SOLUSDT' }))
  assert.equal((await f.send('reports')).length, 2)
  assert.equal((await f.send('ledger')).length, 0)
})
test('账户日损触限后锁定，跨日保留冷静期，恢复后退出不受限', () => {
  const s = start()
  quote(s, btc, 100, end + 1)
  const a = s.accounts.A
  a.losses = 1
  const midnight = Date.UTC(2026, 0, 5, 16)
  quote(s, btc, 85, midnight - 1000)
  assert.equal(a.cool, midnight - 1000 + hour)
  assert.equal(a.lock, true)
  const copy = JSON.parse(JSON.stringify(s))
  quote(copy, btc, 101, midnight + 1)
  assert.equal(copy.accounts.A.lock, false)
  assert.equal(copy.accounts.A.cool, a.cool)
  assert.equal(copy.accounts.A.count, 0)
  assert.equal(copy.accounts.A.start, a.cash)
})
test('仅剩一笔的日损预算先预留后拦截，取消准确释放', () => {
  const s = createRun('固定演示', free)
  for (const k of [btc, 'ETHUSDT']) for (const b of warm) closeBar(s, k, b, b.t + hour)
  const a = s.accounts.A
  quote(s, btc, 99, end - 1)
  a.cash = '985'
  for (const k of [btc, 'ETHUSDT']) closeBar(s, k, cross.at(-1), end)
  assert.equal(s.plans[0].status, '已预留')
  assert.equal(s.plans[2].status, '拦截')
  cancel(s, end + 1, '暂停')
  assert.equal(+balance(s, a).frozen, 0)
})
test('旧人工库可重复打开和续录，旧扫描的净值重复行为与模拟隔离', async () => {
  const { createDecision } = await import('../decision.js')
  const file = join(mkdtempSync(join(tmpdir(), 'decision-legacy-')), 'orders.sqlite')
  const latest = Math.floor(Date.now() / hour) * hour
  const candles = Array.from({ length: 32 }, (_, i) => [
    latest - (32 - i) * hour,
    99,
    140,
    98,
    100 + i,
    1,
    latest - (31 - i) * hour - 1,
  ])
  const open = () =>
    createDecision({
      databaseFile: file,
      publicMarket: async () => Response.json({ source: 'fixture', data: candles }),
    })
  let handle = open()
  const call = async (body) => {
    const r = await handle(
      new Request(
        'http://localhost/api/system/decision',
        body ? { method: 'POST', body: JSON.stringify(body) } : {},
      ),
    )
    const data = await r.json()
    assert.ok(r.ok, data.message)
    return data
  }
  try {
    await call({ action: 'rule', direction: 'long', symbol: btc, risk: 0.5, stop_pct: 2, reward: 2 })
    for (const equity of [1000, 1000, 1100, 1200]) await call({ action: 'scan', equity })
    const { plans } = await call()
    assert.equal(plans.length, 3)
    for (const { id } of plans) await call({ action: 'approve', id, confirm: true })
    for (const { id } of plans.slice(0, 2)) await call({ action: 'execute', id, quantity: 1, entry: 100 })
    const close = (id) => call({ action: 'close', id, exit: 104, fees: 1, funding: 0 })
    await close(plans[0].id)
    for (let i = 0; i < 2; i++) {
      handle.close()
      handle = open()
      const data = await call()
      assert.equal(data.summary.net, 3)
      assert.deepEqual(
        data.plans.map((p) => p.status),
        ['closed', 'executed', 'approved'],
      )
    }
    await close(plans[1].id)
    assert.equal((await call()).summary.net, 6)
  } finally {
    handle.close()
  }
})
test('60 天分页按末根开盘时间推进，客户端不能伪造资金或选择 ST-001', async (t) => {
  const starts = []
  const app = createSimulation({
    file: ':memory:',
    interval: 0,
    now: () => end,
    watch: () => [],
    read: async (symbol, kind, start) => {
      starts.push(start)
      return {
        source: 'fixture',
        rows: Array.from({ length: Math.min(1000, (end - start) / hour) }, (_, i) => {
          const at = start + i * hour
          return [at, 99, 99, 99, 99, 1, at + hour - 1]
        }),
      }
    },
  })
  t.after(app.close)
  const path = '/api/system/decision/v2/replays'
  const post = (body) =>
    new Map(app.handlers).get(path)(
      new Request('http://localhost' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ symbol: btc, requestId: 'history', mode: 'history', days: 60, ...body }),
      }),
    )
  assert.equal((await post({ strategy: 'ST-001' })).status, 409)
  assert.equal((await post({ equity: 50000 })).status, 409)
  assert.equal((await post({})).status, 200)
  assert.deepEqual(starts, [end - 1440 * hour, end - 440 * hour])
})

test('按北京时间限制新增，在指定整点后的首个报价退出', () => {
  const s = replay(btc, cross, { ...free, cutoff: 11, exitHour: 12 })
  quote(s, btc, 100, end + 1)
  assert.equal(s.plans[0].deadline, end + 2 * hour)
  quote(s, btc, 101, end + 2 * hour + 1)
  assert.equal(s.ledger[1].reason, '定时退出')
  assert.equal(replay(btc, cross, { ...free, cutoff: 10, exitHour: 11 }).plans[0].status, '拦截')
})

async function approve(f) {
  const p = (await f.send('plans'))[0]
  await f.send('review', {
    planId: p.id,
    revision: p.revision,
    decision: 'approve',
    accountId: 'B',
    requestId: 'approve',
  })
  await f.tick(6000, 100)
}
test('实时计划在审批前、重启后和拒绝后均无订单', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  await f.tick(3000, 100)
  await f.tick(5000, 100)
  f.restart()
  const [p] = await f.send('plans')
  assert.equal(p.status, '待审')
  await f.send('review', {
    planId: p.id,
    revision: p.revision,
    decision: 'reject',
    accountId: 'B',
    requestId: 'reject',
  })
  await f.tick(6000, 100)
  assert.deepEqual(await f.send('ledger'), [])
})
test('趋势跟随等待回调，突破回踩不能在突破当根追入', () => {
  const bars = [...warm, bar(30, 101), { ...bar(31, 99.12), o: 100, h: 101, l: 99 }, bar(32, 101)]
  const run = (strategy, data) => replay(btc, data, { ...free, strategy })
  assert.equal(run('trend', cross).signals.length, 0)
  assert.equal(run('trend', bars).signals.at(-1)?.end, end + 2 * hour)
  assert.equal(run('breakout', cross).signals.length, 0)
  const b = run('breakout', [...cross, { ...bar(31, 100), o: 99.5 }])
  assert.equal(b.signals[0].end, end + hour)
  assert.match(b.signals[0].reason, /回踩/)
})
test('MACD 与看涨吞没独立判断并冻结止损和目标', () => {
  const data = [...warm, bar(30), bar(31), bar(32), bar(33), bar(34, 100)]
  assert.equal(replay(btc, data, { strategy: 'macd' }).signals.length, 1)
  const bars = [...warm.slice(0, -1), { ...bar(29), o: 100, h: 100 }, cross.at(-1)]
  const s = replay(btc, bars, { strategy: 'candle', stopPct: 1, reward: 3 })
  assert.equal(s.plans[0].stop, '99')
  assert.equal(s.plans[0].target, '103')
  assert.equal(replay(btc, cross, { strategy: 'candle' }).signals.length, 0)
})
test('旧版自动预留升级后失效，已成交仓位仍可退出', async () => {
  const { migrateApprovals } = await import('./engine.js')
  const s = start()
  s.mode = '实时'
  migrateApprovals(s, end + 1)
  quote(s, btc, 100, end + 2)
  assert.equal(s.plans[0].status, '失效')
  assert.equal(s.ledger.length, 0)
  const held = start()
  quote(held, btc, 100, end + 1)
  held.mode = '实时'
  migrateApprovals(held, end + 2)
  quote(held, btc, 104, end + 3)
  assert.equal(held.plans[0].status, '已平')
})
test('复盘 CSV 包含拒绝和已平交易、审批、指标及净收益', async () => {
  const { reviewCsv } = await import('./export.js')
  const s = demo()
  const csv = reviewCsv({ ...s, accounts: Object.values(s.accounts) })
  assert.equal(csv.split('\r\n').length, 3)
  for (const value of ['触发依据', 'EMA12 上穿 EMA26', '-4.76', '价格越界', '预计净R', '实际R'])
    assert.ok(csv.includes(value))
})

test('同标的独立监控、周期校验、跨重启和单独停用', async (t) => {
  const f = fixture()
  t.after(() => f.close())
  await f.bind()
  const b = { symbol: btc, independent: true, strategy: 'breakout', enabled: true }
  await f.send('bindings', { ...b, requestId: 'second' })
  await assert.rejects(f.send('bindings', { ...b, requestId: 'duplicate' }))
  await assert.rejects(f.send('bindings', { ...b, interval: '2m', requestId: 'bad' }))
  f.restart()
  await f.tick(3500, 100)
  const snapshot = await f.send('status')
  const key = btc + ':breakout:1h'
  assert.equal(snapshot.markets[key].end, end)
  assert.equal(snapshot.markets[btc].end, end)
  assert.equal(snapshot.markets[key].level.price, 99)
  await f.send('bindings', { ...b, enabled: false, requestId: 'disable' })
  const { markets } = await f.send('status')
  assert.equal(markets[key].enabled, false)
  assert.equal(markets[btc].enabled, true)
})
test('15m/1h/4h/日线突破回踩均使用对应收盘时刻和原压力位止损', () => {
  for (const [interval, ms] of Object.entries({
    '15m': hour / 4,
    '1h': hour,
    '4h': 4 * hour,
    '1d': 24 * hour,
  })) {
    const s = createRun('实时', free)
    s.markets[btc] = { bars: [], n: 0, spec: { strategy: 'breakout', interval } }
    const bars = [...cross, { ...bar(31, 100), o: 99.5 }]
    bars.forEach((b, i) => closeBar(s, btc, { ...b, t: i * ms }, (i + 1) * ms))
    assert.equal(s.plans[0].end, 32 * ms)
    assert.equal(s.plans[0].stop, '99')
    assert.match(s.plans[0].evidence, /均量/)
  }
})

test('日线过滤，4h 拐点须右侧两根收盘，浮盈才上移止损', async () => {
  const { trendContext, trail } = await import('./bindings.js')
  const days = Array.from({ length: 25 }, (_, i) => ({ t: i * 24 * hour, c: 100 + i }))
  const four = [10, 11, 14, 11, 9, 6, 9, 12, 16, 12, 10, 8, 11, 12].map((c, i) => ({
    t: 24 * 24 * hour + i * 4 * hour,
    c,
    h: c + 1,
    l: c - 1,
  }))
  const at = four.at(-1).t + 4 * hour
  assert.ok(trendContext(days, four, at - 1).reason)
  assert.ok(trendContext(days.slice().reverse(), four, at).reason)
  const context = trendContext(days, four, at)
  assert.equal(context.reason, '')
  assert.equal(context.support, 7)
  const plan = { entry: '10', stop: '5' }
  trail(plan, 7, 9)
  assert.equal(plan.stop, '5')
  trail(plan, 7, 11)
  trail(plan, 6, 12)
  assert.equal(plan.stop, '7')
  assert.equal(plan.initialStop, '5')
})

test('双向现货模拟空单需审批，冻结本金，买回结算双边手续费和滑点', async () => {
  const { reviewCsv } = await import('./export.js')
  for (const win of [true, false]) {
    const s = createRun('实时', { bias: 'both' })
    for (const b of [...warm, { ...bar(30, 98), l: 98, h: 99 }]) closeBar(s, btc, b, b.t + hour)
    const p = s.plans[0]
    assert.equal(p.d, -1)
    assert.equal(p.status, '待审')
    assert.ok(+p.stop > 98 && +p.target < 98)
    quote(s, btc, 98, end + 100)
    assert.equal(s.ledger.length, 0)
    review(s, { planId: p.id, accountId: 'B', revision: p.revision, decision: 'approve' }, end + 200)
    assert.ok(+balance(s, s.accounts.B).frozen > 0)
    quote(s, btc, 98, end + 300)
    assert.equal(p.status, '持仓')
    assert.ok(+p.entry < 98 && +s.accounts.B.cash < 1000)
    quote(s, btc, 97, end + 400)
    assert.ok(+balance(s, s.accounts.B).equity > 1000)
    quote(s, btc, win ? 90 : 105, end + 500)
    assert.equal(p.status, '已平')
    assert.equal(+p.pnl > 0, win)
    assert.deepEqual(
      s.ledger.map((x) => x.side),
      ['卖', '买'],
    )
    assert.ok(Math.abs(+p.pnl - ((p.entry - p.exitPrice) * p.qty - Number(s.accounts.B.fees))) < 1e-8)
    assert.ok(Math.abs(+s.accounts.B.cash - 1000 - p.pnl) < 1e-8)
    const csv = reviewCsv({ ...s, accounts: Object.values(s.accounts) })
    assert.match(csv, /模拟空/)
    assert.doesNotMatch(csv, /"-0.01"/)
  }
})
test('仅做空过滤金叉，双向识别死叉、看跌吞没、跌破反抽和下降趋势', async () => {
  const { evaluate, parameters } = await import('./strategies.js')
  assert.throws(() => parameters({ bias: 'bad' }))
  const run = (strategy, bars, bias = 'both') => {
    const s = createRun('实时', { strategy, bias, ...free })
    for (const b of bars) closeBar(s, btc, b, b.t + hour)
    return s
  }
  assert.equal(run('EMA-ENTRY-01', cross, 'short').plans.length, 0)
  const down = { ...bar(30, 98), h: 99, l: 98 }
  assert.equal(run('macd', [...Array.from({ length: 35 }, (_, i) => bar(i - 5)), down]).plans[0].d, -1)
  assert.equal(run('candle', [...cross, { ...down, t: end, o: 100, h: 100 }]).plans[0].d, -1)
  const retest = run('breakout', [...warm, down, { ...down, t: end, o: 98.5 }]).plans[0]
  assert.equal(retest.stop, '99')
  assert.equal(retest.d, -1)
  const m = {
    n: 60,
    bars: [{ c: 102 }, { c: 97 }],
    fast: 98,
    slow: 100,
    shortContext: { support: 105, reason: '' },
  }
  assert.ok(
    evaluate(m, parameters({ strategy: 'trend', multi: true, bias: 'both' }), { fast: 101, slow: 102 }),
  )
  assert.equal(m.d, -1)
  assert.equal(m.support, 105)
})
test('空头趋势使用下行日线和降低的结构高点，止损只下移', async () => {
  const { trendContext, trail } = await import('./bindings.js')
  const days = Array.from({ length: 25 }, (_, i) => ({ t: i * 24 * hour, c: 150 - i }))
  const four = [10, 11, 14, 11, 9, 6, 9, 12, 16, 12, 10, 8, 11, 12].map((c, i) => ({
    t: 24 * 24 * hour + i * 4 * hour,
    c: 100 - c,
    h: 101 - c,
    l: 99 - c,
  }))
  const ctx = trendContext(days, four, four.at(-1).t + 4 * hour, -1)
  assert.equal(ctx.reason, '')
  assert.equal(ctx.support, 93)
  const p = { entry: '94', d: -1, stop: '97' }
  trail(p, 96, 95)
  assert.equal(p.stop, '97')
  trail(p, 93, 90)
  trail(p, 94, 90)
  assert.equal(p.stop, '93')
})

test('ETH 空单低于入场下限 0.13 时记录提前失效，不产生模拟成交', () => {
  const s = createRun('实时', { bias: 'both' })
  const key = 'ETHUSDT'
  for (const b of [...warm, { ...bar(30, 98), l: 98, h: 99 }]) closeBar(s, key, b, b.t + hour)
  const p = s.plans[0]
  Object.assign(p, { min: '1516.41', max: '1519.43', stop: '1548.28', target: '1457.21' })
  quote(s, key, '1516.28000000', end + 5000)
  assert.equal(p.status, '失效')
  assert.match(p.reason, /低于下限 0\.13$/)
  assert.equal(s.events.at(-1).at, end + 5000)
  assert.equal(p.approvedAt, undefined)
  assert.equal(s.ledger.length, 0)
})
test('待审状态区分等待新报价和可以审核', async (t) => {
  const f = fixture()
  t.after(() => f.close())
  await f.bind()
  await f.tick(3000, 100)
  assert.match((await f.send('status')).plans[0].approvalWait, /等待/)
  await f.tick(6000, 100)
  assert.equal((await f.send('status')).plans[0].approvalWait, '')
})
test('超时信息标注交易对与行情类型', async () => {
  const mock = {
    fetch: async () => {
      throw new DOMException('timeout', 'TimeoutError')
    },
  }
  const reader = spotReader({}, mock, mock)
  await assert.rejects(reader(btc, 'quote'), /BTCUSDT 成交报价请求超时/)
  await assert.rejects(reader(btc, 'bars', undefined, '4h'), /4h K 线请求超时/)
})

test('收盘时成交过旧先保留边界，恢复后只评估一次，审批再次核价', async (t) => {
  const f = fixture()
  t.after(f.close)
  await f.bind()
  f.lag(12000)
  await f.tick(3000, 100)
  const pending = await f.send('status')
  assert.match(pending.markets[btc].error, /滞后 12 秒/)
  assert.equal(pending.markets[btc].end, end - hour)
  assert.equal(pending.plans.length, 0)
  f.lag(0)
  await f.tick(6000, 100)
  await f.tick(9000, 100)
  const s = await f.send('status')
  assert.equal(s.plans.length, 1)
  assert.equal(s.markets[btc].missed, undefined)
  f.lag(20000)
  await assert.rejects(approve(f), /滞后/)
  assert.equal((await f.send('ledger')).length, 0)
})
test('成交时间过旧时从同一现货源查询聚合成交，保留交易所时间', async () => {
  const at = Date.now(),
    calls = []
  const mock = {
    fetch: async (url) => {
      calls.push(url.pathname)
      return Response.json(calls.length === 1 ? [{ time: at - 30000, price: '98' }] : [{ T: at, p: '100' }])
    },
  }
  const q = await spotReader({}, mock, mock)(btc, 'quote')
  assert.equal(q.time, at)
  assert.equal(q.price, '100')
  assert.deepEqual(calls, ['/api/v3/trades', '/api/v3/aggTrades'])
})
test('现货结构定价：双向按 ATR 限价，使用未触及的目标，净空间不足拦截', () => {
  for (const d of [1, -1])
    for (const distance of [20, 3, 0]) {
      const key = btc + ':EMA-ENTRY-01',
        s = createRun('实时', { ...free, bias: 'both' })
      const prices = Array.from({ length: 31 }, (_, i) => ({ ...bar(i), o: 100, c: 100, h: 101, l: 99 }))
      prices[17].l = d === 1 ? 98 : 100 - distance
      prices[17].h = d === 1 ? 100 + distance : 102
      if (!distance) {
        prices[17].h = d === 1 ? 101 : 102
        prices[17].l = d === 1 ? 98 : 99
      }
      prices[30].c = 100 + d * 0.5
      for (const b of prices) closeBar(s, key, b, b.t + hour)
      if (!distance) {
        assert.equal(s.plans.length, 0)
        assert.match(s.markets[key].condition, /没有未触及/)
        continue
      }
      const p = s.plans[0]
      assert.equal(p.d, d)
      assert.equal(+p.target, 100 + d * distance)
      assert.equal(p.pricing.anchor, 100 - d * 2)
      assert.ok(d * (p.pricing.anchor - p.stop) >= 0.5 * p.pricing.atr - 1e-8)
      assert.ok(+p.max - p.min <= 0.1 * p.pricing.atr + 1e-8)
      assert.equal(p.status, distance === 20 ? '待审' : '拦截')
      if (distance === 3) assert.match(p.reason, /净盈亏比/)
    }
})
