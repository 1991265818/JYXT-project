import { trendContext } from '../decision-v2/bindings.js'
import { evaluate as evaluateEntry } from '../decision-v2/strategies.js'

export const step = 300000
export const periods = { '1d': 288 * step, '4h': 48 * step, '1h': 12 * step, '15m': 3 * step, '5m': step }
export const boundary = (at, period) => Math.floor(at / period) * period
export const symbols = ['BTCUSDT', 'ETHUSDT']

export function parseBar(row, interval, now) {
  const [t, ...values] = row
  const [o, h, l, c, v] = values.slice(0, 5).map(Number)
  const end = t + periods[interval]
  if (
    !Number.isSafeInteger(t) ||
    t < 0 ||
    t % periods[interval] ||
    row[6] !== end - 1 ||
    end > now ||
    values.slice(0, 5).some((x) => !/^\d+(\.\d+)?$/.test(String(x))) ||
    ![o, h, l, c, v].every(Number.isFinite) ||
    l <= 0 ||
    v < 0 ||
    l > Math.min(o, c) ||
    h < Math.max(o, c)
  )
    throw Error(interval + ' 无效或未收盘 K 线 ' + t)
  return { t, end, o, h, l, c, v }
}

function ema(s, key, value, n) {
  const e = (s[key] ??= { count: 0, sum: 0 })
  if (e.count < n) {
    e.sum += value
    if (++e.count === n) e.value = e.sum / n
  } else e.value += ((value - e.value) * 2) / (n + 1)
  return e.value
}

export function advance(frames, interval, b) {
  const f = (frames[interval] ??= { rows: [], n: 0, highs: [], lows: [], indicators: {}, start: b.t })
  if (f.end != null && f.end !== b.t) throw Error(interval + ' 缺线 ' + f.end + ' → ' + b.t)
  const rows = f.rows,
    prev = rows.at(-1),
    d = f.indicators
  const e20 = ema(d, 'ema20', b.c, 20),
    e50 = ema(d, 'ema50', b.c, 50)
  const old = rows.at(-5)?.e50
  const direction = b.c > e20 && e20 > e50 && e50 > old ? 1 : b.c < e20 && e20 < e50 && e50 < old ? -1 : 0
  const fast = ema(d, 'fast', b.c, 12),
    slow = ema(d, 'slow', b.c, 26)
  const dif = fast - slow,
    dea = Number.isFinite(dif) ? ema(d, 'dea', dif, 9) : undefined
  const hist = dea == null ? undefined : dif - dea
  const tr = prev ? Math.max(b.h - b.l, Math.abs(b.h - prev.c), Math.abs(b.l - prev.c)) : b.h - b.l
  if (f.n < 14) {
    f.sum = (f.sum ?? 0) + tr
    if (f.n === 13) f.atr = f.sum / 14
  } else f.atr = (f.atr * 13 + tr) / 14
  const mean = rows.length < 20 ? 0 : rows.slice(-20).reduce((a, r) => a + r.v, 0) / 20
  rows.push({ ...b, e20, e50, direction, hist, volumeRatio: mean ? b.v / mean : null })
  f.end = b.end
  f.n++
  if (rows.length > 100) rows.shift()
  if (interval === '15m' && rows.length >= 5) {
    const five = rows.slice(-5),
      p = five[2]
    for (const [key, field, sign] of [
      ['highs', 'h', 1],
      ['lows', 'l', -1],
    ]) {
      if (five.every((r, i) => i === 2 || sign * (p[field] - r[field]) > 0))
        f[key].push({ price: p[field], pivotTime: p.t, confirmedAt: b.end })
      f[key] = f[key].filter((q) => q.pivotTime >= rows[0].t)
    }
  }
}
const last = (f) => f.rows.at(-1)
const rising = (p, d) => p.length >= 2 && d * (p.at(-1).price - p.at(-2).price) > 0
export function evaluate(m, at) {
  const frames = m.frames
  for (const [k, period] of Object.entries(periods)) {
    if (!(frames[k]?.n >= 250) || frames[k].end !== boundary(at, period))
      throw Error(k + ' 数据不足或闭线未到齐')
  }
  if (m.config?.strategy && m.config.strategy !== 'ST-001') {
    const hourly = frames[m.config.interval ?? '1h']
    const state = (m.entryState ??= { n: 0 })
    let triggered = false
    for (const bar of hourly.rows) {
      if (state.end != null && bar.end <= state.end) continue
      const previous = { fast: state.fast, slow: state.slow }
      state.fast = state.n ? state.fast + ((bar.c - state.fast) * 2) / (m.config.fastPeriod + 1) : bar.c
      state.slow = state.n ? state.slow + ((bar.c - state.slow) * 2) / (m.config.slowPeriod + 1) : bar.c
      state.n++
      state.end = bar.end
      state.bars = hourly.rows.filter((row) => row.end <= bar.end)
      if (m.config.multi) {
        state.context = trendContext(frames['1d'].rows, frames['4h'].rows, bar.end)
        state.shortContext = trendContext(frames['1d'].rows, frames['4h'].rows, bar.end, -1)
      }
      triggered = evaluateEntry(state, m.config, previous) && bar.end === at
    }
    const bar = hourly.rows.at(-1),
      price = bar.c
    const stop =
      triggered && (m.config.multi || m.config.strategy === 'breakout')
        ? state.support
        : price * (1 - (state.d * m.config.stopPct) / 100)
    return (m.view = {
      at,
      d: triggered ? state.d : 0,
      env: 0,
      day: frames['1d'].rows.at(-1).direction,
      bar,
      state: triggered ? 'TRIGGER' : 'WATCHING',
      reason: state.condition,
      strategy: m.config.strategy,
      score: null,
      parts: {},
      times: Object.fromEntries(Object.entries(frames).map(([key, frame]) => [key, frame.end])),
      min: price * 0.999,
      max: price * 1.001,
      stop,
      target: price + (price - stop) * m.config.reward,
    })
  }
  const f = frames['15m'],
    rows = frames['5m'].rows,
    b = rows.at(-1),
    prev = rows.at(-2)
  const d = last(frames['1h']).direction,
    env = last(frames['4h']).direction
  const structure = rising(f.highs, d) && rising(f.lows, d)
  const macd = d !== 0 && d * (b.hist - prev.hist) > 0 && d * (prev.hist - rows.at(-3).hist) > 0
  const anchor = d === 1 ? f.lows.at(-1) : f.highs.at(-1)
  const ctx = {
    at,
    d,
    env,
    structure,
    macd,
    volumeRatio: b.volumeRatio,
    day: last(frames['1d']).direction,
    times: Object.fromEntries(Object.entries(frames).map(([k, x]) => [k, x.end])),
    trend: last(frames['1h']),
    ema50Before: frames['1h'].rows.at(-6).e50,
    highs: f.highs.slice(-2),
    lows: f.lows.slice(-2),
    bar: b,
    prev,
  }
  const finish = (state, reason, zone, trigger = false, extra = {}) => {
    const parts = {
      direction: d ? 2 : 0,
      structure: structure ? 2 : 0,
      position: zone?.touch ? 2 : 0,
      trigger: trigger ? 2 : 0,
      macd: macd ? 1 : 0,
      netR: null,
    }
    return (m.view = {
      ...ctx,
      state,
      reason,
      zone,
      parts,
      score: Object.values(parts).reduce((a, v) => a + (v ?? 0), 0),
      ...extra,
    })
  }
  if ((m.config?.bias === 'long' && d === -1) || (m.config?.bias === 'short' && d === 1)) {
    delete m.touch
    return finish('WATCHING', '当前趋势与配置方向不符')
  }
  if (!d || env === -d || !structure) {
    delete m.touch
    return finish('WATCHING', !d ? '1h 趋势未成立' : env === -d ? '4h 趋势相反' : '15m 高低点结构未成立')
  }
  const atr = f.atr
  const zone = {
    d,
    anchor,
    atr,
    low: anchor.price - 0.25 * atr,
    high: anchor.price + 0.25 * atr,
    stop: anchor.price - d * 0.5 * atr,
  }
  const outside = (r, z) => (d === 1 ? r.l > z.high : r.h < z.low)
  const broken = (z) => (d === 1 ? b.l <= z.stop : b.h >= z.stop)
  if (m.touch) {
    const z = m.touch
    const age = (at - z.touch) / step
    z.extreme = d === 1 ? Math.max(z.extreme, b.h) : Math.min(z.extreme, b.l)
    if (d !== z.d || broken(z) || age > 6 || d * (anchor.price - z.anchor.price) < 0) {
      delete m.touch
      return finish('EXPIRED', '方向、结构、止损或等待期限失效', z)
    }
    if (age >= 1 && d * (b.c - b.o) > 0 && d * (b.c - (d === 1 ? prev.h : prev.l)) > 0) {
      delete m.touch
      const target = (d === 1 ? f.highs : f.lows).findLast((p) => d * (p.price - b.c) > 0)
      const min = d === 1 ? b.c : b.c - 0.1 * z.atr,
        max = d === 1 ? b.c + 0.1 * z.atr : b.c
      const error = !target
        ? '无可用结构目标'
        : d * (z.extreme - target.price) >= 0
          ? '目标已触及'
          : d * (b.c - z.stop) <= 0
            ? '止损方向无效'
            : ''
      return finish(error ? 'BLOCKED' : 'TRIGGER', error || '5m 触区后确认', z, true, {
        min,
        max,
        stop: z.stop,
        target: target?.price,
        targetPivot: target,
      })
    }
    if (age >= 6) {
      delete m.touch
      return finish('EXPIRED', '6 根内未确认', z)
    }
    return finish('WAIT_TRIGGER', '等待下一根方向确认', z, false, { remaining: 6 - age })
  }
  if (outside(prev, zone) && b.l <= zone.high && b.h >= zone.low && !broken(zone)) {
    m.touch = { ...zone, touch: at, extreme: d === 1 ? b.h : b.l }
    return finish('WAIT_TRIGGER', '已触区，等待后续 5m 确认', m.touch, false, { remaining: 6 })
  }
  return finish('WAIT_PULLBACK', '等待从区域外回踩', zone, false, {
    distance: Math.max(0, b.l - zone.high, zone.low - b.h),
  })
}
