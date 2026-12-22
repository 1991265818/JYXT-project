import { durations } from './bindings.js'
export const names = {
  trend: '趋势跟随',
  breakout: '突破回踩',
  candle: 'K 线看涨吞没',
  macd: 'MACD 金叉',
  'EMA-ENTRY-01': 'EMA 上穿',
}

export function directionMode(value = 'long') {
  if (!['long', 'short', 'both'].includes(value)) throw Error('无效交易方向')
  return value
}
export const shortNames = {
  trend: '趋势跟随',
  breakout: '跌破反抽',
  candle: 'K 线看跌吞没',
  macd: 'MACD 死叉',
  'EMA-ENTRY-01': 'EMA 下穿',
}
export function parameters(body) {
  const strategy = body.strategy ?? 'EMA-ENTRY-01'
  if (typeof strategy !== 'string' || !Object.hasOwn(names, strategy)) throw Error('策略不可用')
  const {
    fastPeriod = 12,
    slowPeriod = 26,
    signalPeriod = 9,
    lookback = 20,
    retest = 5,
    stopPct = 2,
    reward = 2,
  } = body
  for (const [value, min, max] of [
    [fastPeriod, 2, 30],
    [slowPeriod, 3, 60],
    [signalPeriod, 2, 20],
    [lookback, 3, 60],
    [retest, 1, 12],
  ]) {
    if (!Number.isInteger(value) || value < min || value > max) throw Error('策略周期超出范围')
  }
  if (fastPeriod >= slowPeriod) throw Error('快线周期须小于慢线周期')
  if (
    !Number.isFinite(stopPct) ||
    stopPct < 0.2 ||
    stopPct > 10 ||
    !Number.isFinite(reward) ||
    reward < 1 ||
    reward > 5
  )
    throw Error('止损或目标倍数超出范围')
  const interval = strategy === 'breakout' ? (body.interval ?? '1h') : '1h'
  if (typeof interval !== 'string' || !Object.hasOwn(durations, interval)) throw Error('无效 K 线周期')
  return {
    ...(strategy === 'breakout' ? { interval } : {}),
    ...(strategy === 'trend' && body.multi === true ? { multi: true } : {}),
    bias: directionMode(body.bias),
    strategy,
    fastPeriod,
    slowPeriod,
    signalPeriod,
    lookback,
    retest,
    stopPct,
    reward,
  }
}

// Called once per closed bar, including warmup. State is persisted with the market.
export function evaluate(m, config, previous) {
  const { strategy, lookback, retest, signalPeriod, slowPeriod } = config
  const bar = m.bars.at(-1),
    prev = m.bars.at(-2),
    c = +bar.c
  const dif = m.fast - m.slow
  const prevHist = m.hist
  m.dea = m.dea == null ? dif : m.dea + ((dif - m.dea) * 2) / (signalPeriod + 1)
  m.hist = dif - m.dea

  const warmup = Math.max(
    30,
    strategy === 'breakout'
      ? lookback
      : strategy === 'candle'
        ? 2
        : slowPeriod + (strategy === 'macd' ? signalPeriod - 1 : 0),
  )
  m.d = 0
  const reasons = []
  for (const d of config.bias === 'both' ? [1, -1] : config.bias === 'short' ? [-1] : [1]) {
    const long = d === 1,
      label = long ? '多' : '空'
    let hit = false,
      reason = '',
      waiting = ''
    if (strategy === 'breakout') {
      const key = long ? 'level' : 'shortLevel'
      const recent = m.bars.slice(-lookback - 1, -1)
      const edge = long ? Math.max(...recent.map((x) => +x.h)) : Math.min(...recent.map((x) => +x.l))
      if (m[key] && (m.n > m[key].expires || d * (c - m[key].price) < 0)) delete m[key]
      if (m[key]) {
        const level = m[key].price
        hit = (long ? +bar.l <= level : +bar.h >= level) && d * (c - level) > 0 && d * (c - bar.o) > 0
        waiting = long ? '等待回踩 ' + level + ' 并收阳' : '等待反抽 ' + level + ' 并收阴'
        if (hit) {
          const avg = m.bars.slice(-21, -1).reduce((sum, x) => sum + +x.v, 0) / 20
          m.support = level
          reason =
            (long ? '突破后回踩收阳 ' : '跌破后反抽收阴 ') +
            level +
            ' · 前20根均量比 ' +
            (avg ? (+bar.v / avg).toFixed(2) + '倍' : '未知')
          delete m[key]
        }
      } else {
        if (m.n > lookback && d * (c - edge) > 0) m[key] = { price: edge, expires: m.n + retest }
        waiting = m[key]
          ? (long ? '已突破，等待回踩 ' : '已跌破，等待反抽 ') + edge
          : (long ? '等待突破前高 ' : '等待跌破前低 ') + edge
      }
    } else if (strategy === 'trend') {
      hit =
        d * (previous.fast - previous.slow) > 0 &&
        d * dif > 0 &&
        d * (m.slow - previous.slow) > 0 &&
        d * (prev?.c - previous.fast) <= 0 &&
        d * (c - m.fast) > 0
      reason = long ? '上涨趋势中重新站上快线' : '下跌趋势中重新跌破快线'
      waiting = long ? '等待上涨回调结束' : '等待下跌反弹结束'
      if (config.multi) {
        const context = long ? m.context : m.shortContext
        waiting = context?.reason || waiting
        hit = hit && !!context && !context.reason && d * (c - context.support) > 0
        if (hit) m.support = context.support
        reason = long
          ? '日线向上、4 小时结构抬高、1 小时收回快线'
          : '日线向下、4 小时结构降低、1 小时跌回快线下方'
      }
    } else if (strategy === 'candle') {
      hit =
        prev &&
        d * (prev.c - prev.o) < 0 &&
        d * (c - bar.o) > 0 &&
        d * (bar.o - prev.c) <= 0 &&
        d * (c - prev.o) >= 0
      reason = long ? '阳线实体吞没前一根阴线' : '阴线实体吞没前一根阳线'
      waiting = long ? '等待看涨吞没' : '等待看跌吞没'
    } else if (strategy === 'macd') {
      hit = d * prevHist <= 0 && d * m.hist > 0
      reason = long ? 'DIF 上穿 DEA' : 'DIF 下穿 DEA'
      waiting = '等待 ' + reason
    } else {
      hit = d * (previous.fast - previous.slow) <= 0 && d * dif > 0
      reason = 'EMA' + config.fastPeriod + (long ? ' 上穿 EMA' : ' 下穿 EMA') + config.slowPeriod
      waiting = '等待' + reason
    }
    if (hit && m.n > warmup) {
      m.d = d
      m.condition = label + ' · ' + reason
    }
    reasons.push(label + ' · ' + waiting)
  }
  if (!m.d) m.condition = m.n <= warmup ? '预热 ' + m.n + '/' + warmup : reasons.join(' / ')
  return !!m.d
}
