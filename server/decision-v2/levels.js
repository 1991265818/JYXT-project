import Decimal from 'decimal.js'

// Use only closed bars. A pivot becomes available after two more closes.
export function structure(bars) {
  const rows = bars.slice(-100)
  if (rows.length < 15) return null
  let atr = 0
  for (let i = 1; i < rows.length; i++) {
    const b = rows[i],
      prev = +rows[i - 1].c
    const tr = Math.max(+b.h, prev) - Math.min(+b.l, prev)
    atr = i <= 14 ? atr + tr / 14 : (13 * atr + tr) / 14
  }
  const price = +rows.at(-1).c
  function nearest(field, d) {
    const candidates = []
    for (let i = 2; i < rows.length - 2; i++) {
      const level = +rows[i][field]
      if (d * (level - price) <= 0) continue
      if (![-2, -1, 1, 2].every((j) => d * (level - rows[i + j][field]) > 0)) continue
      if (rows.slice(i + 3).some((b) => d * (b[field] - level) >= 0)) continue
      candidates.push(level)
    }
    return candidates.sort((a, b) => d * (a - b))[0]
  }
  return { price, atr, support: nearest('l', -1), resistance: nearest('h', 1) }
}

export function priceLevels(m, config) {
  const { d, levels } = m
  if (!levels || !(levels.atr > 0)) return { blocked: '波动数据不足' }
  const { price, atr, support, resistance } = levels
  const anchor = config.multi || config.strategy === 'breakout' ? m.support : d === 1 ? support : resistance
  const target = d === 1 ? resistance : support
  if (!anchor || d * (price - anchor) <= 0) return { blocked: '缺少有效的止损结构位' }
  if (!target) return { blocked: d === 1 ? '上方没有未触及的确认压力位' : '下方没有未触及的确认支撑位' }
  const round = (n, mode) => new Decimal(n).toNearest(config.tick, mode).toString()
  const limit = price + d * 0.1 * atr
  const min = round(Math.min(price, limit), Decimal.ROUND_CEIL)
  const max = round(Math.max(price, limit), Decimal.ROUND_FLOOR)
  const stop = round(anchor - d * 0.5 * atr, d === 1 ? Decimal.ROUND_FLOOR : Decimal.ROUND_CEIL)
  const worst = d === 1 ? +max : +min
  if (+stop <= 0 || +min > +max || d * (target - worst) <= 0 || d * (worst - stop) <= 0)
    return { blocked: '入场区间与止损或目标冲突' }
  return {
    min,
    max,
    stop,
    target: String(target),
    pricing: {
      ...levels,
      anchor,
      rule: config.multi ? '4 小时结构位' : config.strategy === 'breakout' ? '突破回测位' : '确认拐点',
    },
  }
}
