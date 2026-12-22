export const durations = { '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 }
export const asset = (key) => key.split(':')[0]
export function identity(symbol, config) {
  const name = config.strategy ?? 'EMA-ENTRY-01'
  return [symbol, name, ...(name === 'breakout' ? [config.interval ?? '1h'] : [])].join(':')
}
// Keep legacy symbol-only rows addressable until the user disables them.
export function bindingKey(body, allowed, config) {
  if (!allowed.includes(body.symbol)) throw Error('标的不在白名单')
  if (!body.independent) return body.symbol
  return identity(body.symbol, config)
}
export function checkDuplicate(markets, key, config) {
  const id = identity(asset(key), config)
  for (const [other, m] of Object.entries(markets)) {
    if (other !== key && m.enabled && identity(asset(other), m.config ?? m.spec) === id)
      throw Error('该标的已启用相同入场条件和周期')
  }
}
// Only confirmed 4h swings, with two closed bars on each side.
export function trendContext(days, four, end, d = 1) {
  const closed = (rows, ms) => rows.filter((b) => b.t + ms <= end)
  const daily = closed(days, durations['1d']),
    rows = closed(four, durations['4h'])
  const avg = (offset) =>
    daily.slice(-20 - offset, offset ? -offset : undefined).reduce((s, b) => s + Number(b.c), 0) / 20
  const rising = daily.length >= 21 && d * (daily.at(-1).c - avg(0)) > 0 && d * (avg(0) - avg(1)) > 0
  function swings(field, sign) {
    return rows
      .filter(
        (b, i) =>
          i >= 2 &&
          i + 2 < rows.length &&
          [-2, -1, 1, 2].every((j) => sign * (b[field] - rows[i + j][field]) > 0),
      )
      .map((b) => +b[field])
  }
  const highs = swings('h', 1),
    lows = swings('l', -1)
  const support = (d === 1 ? lows : highs).at(-1)
  const structure =
    d * (highs.at(-1) - highs.at(-2)) > 0 &&
    d * (lows.at(-1) - lows.at(-2)) > 0 &&
    d * (rows.at(-1).c - support) > 0
  return {
    support,
    reason: !rising
      ? d === 1
        ? '等待日线收于上行的 20 日均线上方'
        : '等待日线收于下行的 20 日均线下方'
      : !structure
        ? d === 1
          ? '等待 4 小时高低点同时抬高'
          : '等待 4 小时高低点同时降低'
        : '',
  }
}
export function trail(plan, support, close) {
  const d = plan.d ?? 1
  if (d * (close - plan.entry) > 0 && d * (support - plan.stop) > 0 && d * (close - support) > 0) {
    plan.initialStop ??= plan.stop
    plan.stop = String(support)
  }
}

// A scanner pass is scoped to one feed and market. Never reuse a quote across passes.
export function scanReader(read) {
  const cache = new Map()
  return (...args) => {
    const key = JSON.stringify(args)
    if (!cache.has(key)) cache.set(key, read(...args))
    return cache.get(key)
  }
}
