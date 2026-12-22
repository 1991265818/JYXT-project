export const strategies = [
  ['trend', '趋势跟随', '日线定向、4 小时确认结构、1 小时回调入场'],
  ['breakout', '突破回踩', '向上突破后回踩，或向下跌破后反抽'],
  ['candle', 'K 线吞没', '看涨吞没做多，看跌吞没做空'],
  ['macd', 'MACD 交叉', 'DIF 上穿 DEA 做多，下穿做空'],
  ['EMA-ENTRY-01', 'EMA 交叉', '快线上穿慢线做多，下穿做空'],
  ['ST-001', 'ST-001 多周期回调', '4h 过滤、1h 定向、15m 定位、5m 确认'],
]
export const defaults = {
  bias: 'both',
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

export const biasLabel = (config?: Partial<typeof defaults>) => {
  const bias = config?.bias ?? (config?.strategy === 'ST-001' ? 'both' : 'long')
  return bias === 'both' ? '双向' : bias === 'short' ? '仅做空' : '仅做多'
}
