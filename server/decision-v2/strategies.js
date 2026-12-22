import { durations } from './bindings.js'
export const names = {
  trend: '趋势跟随',
  breakout: '突破回踩',
  candle: 'K 线看涨吞没',
  macd: 'MACD 金叉',
  'EMA-ENTRY-01': 'EMA 上穿',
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
  let hit = false,
    reason = '',
    waiting = ''
  const warmup = Math.max(
    30,
    strategy === 'breakout'
      ? lookback
      : strategy === 'candle'
        ? 2
        : slowPeriod + (strategy === 'macd' ? signalPeriod - 1 : 0),
  )
  if (strategy === 'breakout') {
    // Freeze the prior high on breakout. Never use the breakout bar as its own retest.
    const high = Math.max(...m.bars.slice(-lookback - 1, -1).map((b) => +b.h))
    if (m.level && (m.n > m.level.expires || c < m.level.price)) delete m.level
    if (m.level) {
      const level = m.level.price
      hit = +bar.l <= level && c > level && c > +bar.o
      reason = '突破后回踩 ' + level + '，阳线收回突破位上方'
      waiting = '等待回踩 ' + level + ' 并收阳'
      if (hit) {
        const recent = m.bars.slice(-21, -1)
        const avg = recent.reduce((sum, x) => sum + +x.v, 0) / recent.length
        m.support = level
        reason += ' · 回踩量/前20根均量 ' + (avg ? (+bar.v / avg).toFixed(2) + '倍' : '未知')
        delete m.level
      }
    } else {
      if (m.n > lookback && c > high) m.level = { price: high, expires: m.n + retest }
      waiting = m.level ? '已突破，等待后续回踩 ' + high : '等待收盘突破前 ' + lookback + ' 根高点 ' + high
    }
  } else if (strategy === 'trend') {
    hit =
      previous.fast > previous.slow &&
      m.fast > m.slow &&
      m.slow > previous.slow &&
      +prev?.c <= previous.fast &&
      c > m.fast
    reason = '快线在慢线上方，慢线上行，收盘重新站上快线'
    waiting = '等待上升趋势中的回调结束'
    if (config.multi) {
      waiting = m.context?.reason || waiting
      m.support = m.context?.support
      hit = hit && !!m.context && !m.context.reason && m.support < c
      reason = '日线向上、4 小时结构抬高、1 小时收回快线'
    }
  } else if (strategy === 'candle') {
    hit = prev && +prev.c < +prev.o && c > +bar.o && +bar.o <= +prev.c && c >= +prev.o
    reason = '阳线实体完全覆盖前一根阴线实体'
    waiting = '等待看涨吞没形态'
  } else if (strategy === 'macd') {
    hit = prevHist <= 0 && m.hist > 0
    reason = 'DIF ' + dif.toFixed(6) + ' 上穿 DEA ' + m.dea.toFixed(6)
    waiting = '等待 DIF 上穿 DEA'
  } else {
    hit = previous.fast <= previous.slow && dif > 0
    reason = 'EMA' + config.fastPeriod + ' 上穿 EMA' + config.slowPeriod
    waiting = '等待均线上穿'
  }
  m.condition = m.n <= warmup ? '预热 ' + m.n + '/' + warmup : hit ? reason : waiting
  return m.n > warmup && hit
}
