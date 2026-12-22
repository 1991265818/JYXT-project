export const strategies = [
  ['trend', '趋势跟随', '上升趋势中，回调后重新收在快线上方'],
  ['breakout', '突破回踩', '突破前高后，回踩并收回突破位上方'],
  ['candle', 'K 线看涨吞没', '阳线实体覆盖上一根阴线实体'],
  ['macd', 'MACD 金叉', 'DIF 上穿 DEA'],
  ['EMA-ENTRY-01', 'EMA 上穿', '快线从下方上穿慢线'],
  ['ST-001', 'ST-001 多周期回调', '4h 过滤、1h 定向、15m 定位、5m 确认'],
]
export const defaults = {
  strategy: 'trend',
  fastPeriod: 12,
  slowPeriod: 26,
  signalPeriod: 9,
  lookback: 20,
  retest: 5,
  stopPct: 2,
  reward: 2,
}
