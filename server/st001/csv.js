const date = (at) => (at ? new Date(at + 28800000).toISOString().slice(0, 23).replace('T', ' ') : '')
const cell = (x) => {
  let v = String(x ?? '')
  if (/^\s*[=+@-]/.test(v) && !/^[-+]?\d+(\.\d+)?$/.test(v)) v = "'" + v
  return '"' + v.replaceAll('"', '""') + '"'
}
export function exportRun(s, market = 'usdm') {
  const rows = (
    s.plans.length ? s.plans : Object.keys(s.markets).map((symbol) => ({ symbol, state: '无机会' }))
  ).map((p) => {
    const m = s.markets[p.symbol],
      v = p.evidence ?? m.view ?? {},
      z = v.zone ?? {},
      config = p.config ?? m.config
    return {
      批次: s.id,
      模式: s.mode,
      样本起点: date(s.from ?? m.bound),
      样本终点: date(s.end ?? m.end),
      初始权益: 1000,
      最大回撤比例: s.drawdown,
      策略: config.strategy ?? 'ST-001',
      市场: market,
      周期: config.multi
        ? '1d/4h/1h'
        : (config.interval ?? (config.strategy && config.strategy !== 'ST-001' ? '1h' : '5m')),
      标的: p.symbol.split(':')[0],
      来源: p.source ?? m.source,
      方向: v.d === 1 ? '多' : v.d === -1 ? '空' : '',
      编号: p.id,
      信号北京时间: date(p.signal),
      状态: p.state,
      原因: p.reason,
      得分: v.score,
      分项: JSON.stringify(v.parts),
      日线背景: v.day,
      四小时方向: v.env,
      小时EMA20: v.trend?.e20,
      小时EMA50: v.trend?.e50,
      五根前EMA50: v.ema50Before,
      高点: JSON.stringify(v.highs),
      低点: JSON.stringify(v.lows),
      触区: date(z.touch),
      锚点: z.anchor?.price,
      ATR14: z.atr,
      区域下沿: z.low,
      区域上沿: z.high,
      触发开: v.bar?.o,
      触发高: v.bar?.h,
      触发低: v.bar?.l,
      触发价: v.bar?.c,
      目标拐点: JSON.stringify(v.targetPivot),
      到期: date(p.until),
      版本: p.revision,
      MACD柱: v.bar?.hist,
      量比: v.volumeRatio,
      各周期水位: JSON.stringify(v.times),
      下限: p.min,
      上限: p.max,
      初始止损: p.initialStop ?? p.stop,
      止损: p.stop,
      目标: p.target,
      数量: p.qty,
      预算风险: p.risk,
      预计净R: p.netR,
      预计净利: p.profit,
      模拟参数: JSON.stringify(config),
      合约规格: JSON.stringify(p.spec ?? m.spec),
      审批时间: date(p.approvedAt),
      审批备注: p.note,
      入场: date(p.openedAt),
      入场价: p.entry,
      退出: date(p.closedAt),
      退出价: p.exit,
      往返费用含滑点资金费: p.cost,
      浮盈亏: p.state === 'OPEN' ? p.floating : '',
      净盈亏: p.pnl,
      实际R: p.actualR,
      平仓余额: p.balance,
      路径不确定: p.uncertain,
      状态轨迹: JSON.stringify(p.trace),
    }
  })
  if (!rows.length) throw Error('暂无记录')
  return (
    '\uFEFF' +
    [Object.keys(rows[0]), ...rows.map((row) => Object.values(row))]
      .map((row) => row.map(cell).join(','))
      .join('\r\n')
  )
}
