export const strategies = [
  ['trend', '趋势跟随', '日线定向、4 小时确认结构、1 小时回调入场'],
  ['breakout', '突破回踩', '突破前高，回踩收阳并收复支撑，记录量比'],
  ['candle', 'K 线看涨吞没', '阳线实体覆盖上一根阴线实体'],
  ['macd', 'MACD 金叉', 'DIF 上穿 DEA'],
  ['EMA-ENTRY-01', 'EMA 上穿', '快线从下方上穿慢线'],
  ['ST-001', 'ST-001 多周期回调', '4h 过滤、1h 定向、15m 定位、5m 确认'],
]
export const defaults = {
  strategy: 'trend',
  interval: '1h',
  multi: true,
  fastPeriod: 12,
  slowPeriod: 26,
  signalPeriod: 9,
  lookback: 20,
  retest: 5,
  stopPct: 2,
  reward: 2,
}

export const ticker = (key: string) => key.split(':')[0]
export const timeframe = (config?: Partial<typeof defaults>) =>
  config?.strategy === 'breakout'
    ? (config.interval ?? '1h')
    : config?.strategy === 'trend' && config.multi
      ? '1d / 4h / 1h'
      : config?.strategy === 'ST-001'
        ? '多周期'
        : '1h'
