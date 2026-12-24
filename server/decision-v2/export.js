import Decimal from 'decimal.js'
import { names } from './strategies.js'
const date = (t) => (t ? new Date(t + 28800000).toISOString().slice(0, 23).replace('T', ' ') : '')
function cell(x) {
  let value = String(x ?? '')
  if (/^\s*[=+@-]/.test(value) && !/^[-+]?\d+(\.\d+)?$/.test(value)) value = "'" + value
  return '"' + value.replaceAll('"', '""') + '"'
}
export function reviewCsv(s) {
  const rows = []
  const records = s.plans.length
    ? s.plans
    : Object.keys(s.markets).map((symbol) => ({ symbol, status: '无计划' }))
  for (const p of records) {
    const m = s.markets[p.symbol]
    const sig = s.signals.find((x) => x.symbol === p.symbol && x.end === p.end)
    const bar = sig?.bar
    const config = p.id ? p : { ...s.config, ...m.spec }
    const events = s.events.filter((x) => x.id === p.id)
    const decision = events.find((e) => e.reason === '人工批准' || e.status === '拒绝')
    const fills = s.ledger.filter((x) => x.id === p.id)
    const buy = fills.find((x) => x.side === '买'),
      sell = fills.find((x) => x.side === '卖')
    const account = s.accounts.find((a) => a.id === p.account)
    rows.push({
      批次: s.batch || s.id,
      模式: s.mode,
      市场: 'spot',
      方向: p.id ? (p.d === -1 ? '模拟空' : '多') : (config.bias ?? 'long'),
      标的: p.symbol.split(':')[0],
      周期: config.multi ? '1d/4h/1h' : (config.interval ?? '1h'),
      数据源: sig?.source ?? m?.source ?? s.mode,
      策略: p.strategyName ?? names[config.strategy] ?? 'EMA 上穿',
      规则: config.strategy ?? 'EMA-ENTRY-01',
      参数版本: config.version,
      快线: config.fastPeriod,
      慢线: config.slowPeriod,
      信号线: config.signalPeriod,
      突破周期: config.lookback,
      回踩期限: config.retest,
      信号收盘价: p.pricing?.price,
      波动幅度ATR14: p.pricing?.atr,
      支撑: p.pricing?.support,
      压力: p.pricing?.resistance,
      止损依据: p.pricing?.rule,
      止损参考位: p.pricing?.anchor,
      止损百分比: p.pricing ? undefined : config.stopPct,
      目标倍数: p.pricing ? undefined : config.reward,
      单边费率: config.fee,
      单边滑点: config.slip,
      开仓截止小时: config.cutoff,
      退出小时: config.exitHour,
      数据起点: date(sig?.rangeStart ?? m?.bars[0]?.t),
      数据截止: date(m?.end),
      账户: p.account,
      计划编号: p.id,
      信号时间北京时间: date(p.end),
      触发依据: p.evidence ?? sig?.reason,
      开: bar?.o,
      高: bar?.h,
      低: bar?.l,
      收: sig?.price,
      快线值: sig?.fast,
      慢线值: sig?.slow,
      DIF: sig?.dif,
      DEA: sig?.dea,
      入场下限: p.min,
      入场上限: p.max,
      初始止损: p.initialStop ?? p.stop,
      止损: p.stop,
      目标: p.target,
      计划数量: p.qty,
      预计风险U: p.risk,
      预计净R: p.netR,
      到期: date(p.until),
      审批: decision?.reason ?? (p.account === 'A' ? '无需审批' : ''),
      审批时间: date(decision?.at),
      审批备注: p.reviewNote,
      状态: p.status,
      原因: p.reason,
      买入时间: date(buy?.at),
      买入价: buy?.price,
      成交量: fills[0]?.qty,
      卖出时间: date(sell?.at),
      卖出价: sell?.price,
      持仓分钟: sell && buy ? ((fills[1].at - fills[0].at) / 60000).toFixed(2) : '',
      开仓费: fills[0]?.fee,
      平仓费: fills[1]?.fee,
      净盈亏U: p.pnl,
      实际R: p.actualR,
      持仓估值价格: p.status === '持仓' ? p.mark : '',
      浮盈亏U:
        p.status === '持仓'
          ? new Decimal(p.d === -1 ? new Decimal(p.entry).mul(2).minus(p.mark) : p.mark)
              .mul(p.qty)
              .minus(p.basis)
              .toString()
          : '',
      成交后现金: fills.at(-1)?.cash,
      批次账户净值: account?.equity,
      账户最大回撤比例: account?.drawdown,
      状态轨迹: events.map((e) => date(e.at) + ' ' + e.status + ' ' + e.reason).join(' | '),
    })
  }
  if (!rows.length) throw Error('暂无可导出的计划或数据')
  return (
    '\uFEFF' +
    [Object.keys(rows[0]), ...rows.map((r) => Object.values(r))]
      .map((r) => r.map(cell).join(','))
      .join('\r\n')
  )
}
