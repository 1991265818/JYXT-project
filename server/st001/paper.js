import { asset, trail } from '../decision-v2/bindings.js'
import { parameters, directionMode } from '../decision-v2/strategies.js'
import Decimal from 'decimal.js'
import { step, evaluate } from './signal.js'
const D = Decimal.clone({ precision: 32 })
const open = (p) => p.state === 'OPEN'
export const recheckable = (p) =>
  p.state === 'BLOCKED' &&
  [
    'PAUSED',
    'ACCOUNT_LIMIT',
    'EVENT_WINDOW',
    'POSITION_UNCERTAIN',
    'DUPLICATE_POSITION',
    'OUTSIDE_SESSION',
  ].includes(p.reason)
const waiting = (p) => ['APPROVED', 'PENDING'].includes(p.state) || recheckable(p)
const day = (at) => Math.floor((at + 28800000) / 86400000)
export function run(mode = '实时') {
  return {
    mode,
    cash: '1000',
    start: '1000',
    count: 0,
    losses: 0,
    plans: [],
    markets: {},
    events: [],
    scanning: true,
    paused: false,
    peak: '1000',
    drawdown: '0',
  }
}
export function options(b) {
  const { cost = 10, funding = 0, fixed = 0, cutoff = 23, delay = 3, eventStart = null, eventEnd = null } = b
  if (
    (eventStart !== null || eventEnd !== null) &&
    (!Number.isSafeInteger(eventStart) || !Number.isSafeInteger(eventEnd) || eventStart >= eventEnd)
  )
    throw Error('事件禁入时段无效')
  for (const [v, max] of [
    [cost, 200],
    [funding, 200],
    [fixed, 10000],
    [cutoff, 24],
    [delay, 30],
  ])
    if (!Number.isFinite(v) || v < 0 || v > max) throw Error('模拟参数无效')
  if (!Number.isInteger(cutoff) || cutoff < 1 || !Number.isInteger(delay) || delay < 1)
    throw Error('时段或延迟无效')
  return {
    cost,
    funding,
    fixed,
    cutoff,
    delay,
    eventStart,
    eventEnd,
    ...(b.strategy && b.strategy !== 'ST-001'
      ? parameters(b)
      : { strategy: 'ST-001', bias: directionMode(b.bias ?? 'both') }),
  }
}
// Cost in basis points of entry notional, or an explicit unit cost for the fixed-cost experiment.
// Inverse settlement converted to quote currency at the valuation/exit price.
const movement = (entry, exit, direction, spec) =>
  D(exit)
    .minus(entry)
    .mul(direction)
    .mul(spec.contractSize ? D(spec.contractSize).div(entry) : 1)
const unit = (price, c, spec) =>
  c.fixed
    ? D(c.fixed)
    : D(spec.contractSize ?? price)
        .mul(D(c.cost).plus(c.funding))
        .div(10000)
export function budget(v, spec, config, equity, available = Infinity) {
  const { d } = v
  const round = (x, mode) => D(x).toNearest(spec.tick, mode)
  const min = round(v.min, D.ROUND_CEIL),
    max = round(v.max, D.ROUND_FLOOR)
  const stop = round(v.stop, d === 1 ? D.ROUND_FLOOR : D.ROUND_CEIL),
    target = round(v.target, d === 1 ? D.ROUND_FLOOR : D.ROUND_CEIL)
  const entry = d === 1 ? max : min,
    fee = unit(entry, config, spec)
  const loss = movement(entry, stop, d, spec).neg().plus(fee),
    gain = movement(entry, target, d, spec).minus(fee)
  if (min.gt(max) || entry.minus(stop).mul(d).lte(0) || stop.lte(0) || target.lte(0))
    throw Error('INVALID_RANGE')
  const riskBudget = D.min(D(equity).mul('.005'), available)
  const qty = D.max(0, D.min(riskBudget.div(loss), spec.maximum))
    .div(spec.step)
    .floor()
    .mul(spec.step)
  const ratio = gain.div(loss)
  const blocked =
    ratio.lte(0) || ((!config.strategy || config.strategy === 'ST-001') && ratio.lt(2))
      ? 'NET_R_BELOW_2'
      : qty.lt(spec.minQty) || qty.mul(spec.contractSize ?? min).lt(spec.minimum) || !qty.gt(0)
        ? 'RISK_BUDGET'
        : ''
  return {
    min: String(min),
    max: String(max),
    stop: String(stop),
    target: String(target),
    qty: String(qty),
    netR: String(ratio),
    risk: String(qty.mul(loss)),
    profit: String(qty.mul(gain)),
    unitCost: String(fee),
    loss: String(loss),
    blocked,
  }
}
export function summary(s) {
  let equity = D(s.cash),
    reserved = D(0)
  for (const p of s.plans) {
    if (open(p)) {
      const mark = D(p.mark)
      equity = equity.plus(p.floating)
      reserved = reserved.plus(D.max(0, movement(mark, p.stop, p.d, p.spec).neg()).mul(p.qty))
    } else if (p.state === 'APPROVED') reserved = reserved.plus(p.risk)
  }
  const daily = D(s.start)
    .mul('.02')
    .minus(D.max(0, D(s.start).minus(equity)))
  return {
    equity: String(equity),
    reserved: String(reserved),
    available: String(D.min(daily, equity.mul('.01')).minus(reserved)),
  }
}
function checkpoint(s, at) {
  const { equity } = summary(s)
  if (s.day !== day(at)) {
    s.day = day(at)
    s.count = 0
    s.start = equity
    s.lock = false
  }
  if (D(equity).lte(D(s.start).mul('.98'))) s.lock = true
  s.peak = String(D.max(s.peak, equity))
  s.drawdown = String(D.max(s.drawdown, D(s.peak).minus(equity).div(s.peak)))
}
function set(s, p, state, at, reason) {
  p.state = state
  p.reason = reason
  p.revision++
  const event = { id: p.id, state, at, reason }
  p.trace.push(event)
  if (s.mode === '实时') s.events.push(event)
  const v = s.markets[p.symbol].view
  if (v && v.at === p.signal) {
    v.state = state
    v.reason = reason
  }
}
function policy(s, p, at) {
  if (s.paused || !s.scanning) return 'PAUSED'
  if (p.config.eventStart != null && at >= p.config.eventStart && at < p.config.eventEnd)
    return 'EVENT_WINDOW'
  if (s.lock || s.count >= 3 || at < s.cool) return 'ACCOUNT_LIMIT'
  if ((Math.floor(at / 3600000) + 8) % 24 >= p.config.cutoff) return 'OUTSIDE_SESSION'
  if (
    s.plans.some(
      (x) =>
        x !== p &&
        asset(x.symbol) === asset(p.symbol) &&
        (['PENDING', 'APPROVED'].includes(x.state) || open(x)),
    )
  )
    return 'DUPLICATE_POSITION'
  if (s.plans.some((x) => open(x) && (x.uncertain || s.markets[x.symbol].error))) return 'POSITION_UNCERTAIN'
  const b = summary(s)
  if (D(p.risk).gt(D.min(D(b.equity).mul('.005'), D(b.available).plus(p.state === 'APPROVED' ? p.risk : 0))))
    return 'RISK_BUDGET'
  return ''
}
export function expire(s, at, reason, symbol) {
  for (const p of s.plans)
    if (waiting(p) && (!symbol || symbol === p.symbol) && (reason || at >= p.until))
      set(s, p, 'EXPIRED', at, reason || 'TIMEOUT')
}
export function opportunity(s, k, v, at, missed = false) {
  const m = s.markets[k],
    id = [m.config.strategy ?? 'ST-001', 'v1', k, v.at, v.d].join('/')
  if (s.plans.some((p) => p.id === id)) return
  const p = {
    id,
    symbol: k,
    d: v.d,
    signal: v.at,
    until: v.at + 3 * step,
    config: { ...m.config },
    spec: { ...m.spec },
    source: m.source,
    evidence: structuredClone(v),
    revision: 0,
    trace: [],
  }
  let reason = v.state === 'BLOCKED' ? v.reason : ''
  if (!reason) {
    const b = summary(s)
    try {
      Object.assign(p, budget(v, p.spec, p.config, b.equity, b.available))
      v.parts.netR = D(p.netR).gte(2) ? 1 : 0
      if (v.score != null) v.score += v.parts.netR
      p.evidence.score = v.score
      p.evidence.parts.netR = v.parts.netR
      reason = p.blocked || policy(s, p, at)
    } catch (e) {
      reason = e.message
    }
  }
  s.plans.push(p)
  if (missed || at >= p.until) set(s, p, 'EXPIRED', at, 'MISSED_SCAN')
  else if (reason) set(s, p, 'BLOCKED', at, reason)
  else if (s.mode === '历史') set(s, p, 'APPROVED', at, '历史回放假设入场')
  else set(s, p, 'PENDING', at, '等待人工审核')
  v.state = p.state
  v.reason = p.reason
}
export function onClose(s, k, t, now, missed) {
  const m = s.markets[k]
  checkpoint(s, t)
  expire(s, t)
  const v = evaluate(m, t)
  if (m.config.multi)
    for (const plan of s.plans) {
      if (plan.symbol === k && open(plan))
        trail(
          plan,
          (plan.d === -1 ? m.entryState?.shortContext : m.entryState?.context)?.support,
          m.frames['5m'].rows.at(-1).c,
        )
    }
  for (const p of s.plans.filter((p) => p.symbol === k && waiting(p))) {
    const b = m.frames['5m'].rows.at(-1)
    if (
      ((!p.config.strategy || p.config.strategy === 'ST-001') &&
        (v.d !== p.d || v.env === -p.d || !v.structure)) ||
      (p.d === 1
        ? b.l <= +p.stop || b.h >= +p.target || b.h > +p.max
        : b.h >= +p.stop || b.l <= +p.target || b.l < +p.min)
    )
      set(s, p, 'EXPIRED', t, 'STRUCTURE_OR_PRICE_INVALID')
  }
  if (['TRIGGER', 'BLOCKED'].includes(v.state)) opportunity(s, k, v, now, missed)
}
function close(s, p, price, at, reason) {
  p.exit = String(price)
  p.closedAt = at
  p.pnl = String(movement(p.entry, price, p.d, p.spec).mul(p.qty).minus(p.cost))
  p.actualR = String(D(p.pnl).div(p.risk))
  s.cash = String(D(s.cash).plus(p.pnl))
  p.balance = s.cash
  s.losses = D(p.pnl).lt(0) ? s.losses + 1 : 0
  if (s.losses >= 2 || D(price).minus(p.stop).mul(p.d).lte(0))
    s.cool = at + (s.losses >= 2 ? 3600000 : 900000)
  set(s, p, 'CLOSED', at, reason)
  checkpoint(s, at)
}
export function quote(s, k, price, at, bar = null) {
  const m = s.markets[k]
  if (at <= m.quoteAt || !(+price > 0) || !Number.isFinite(+price)) return
  checkpoint(s, at)
  m.quoteAt = at
  m.price = String(price)
  expire(s, at)
  for (const p of s.plans.filter(
    (x) => x.symbol === k && (['PENDING', 'APPROVED'].includes(x.state) || open(x)),
  )) {
    if (at <= p.signal) continue
    const d = p.d
    if (waiting(p)) {
      if (d === 1 ? +price > +p.max : +price < +p.min) {
        set(s, p, 'EXPIRED', at, 'PRICE_OUT_OF_RANGE')
        continue
      }
      if (d === 1 ? +price <= +p.stop : +price >= +p.stop) {
        set(s, p, 'EXPIRED', at, 'STOP_BREACHED')
        continue
      }
      p.outside = +price < +p.min || +price > +p.max
      if (p.outside) {
        if (bar) set(s, p, 'EXPIRED', at, 'OPEN_OUT_OF_RANGE')
        continue
      }
      if (p.state !== 'APPROVED' || (s.mode === '实时' && (!p.approvedAt || at <= p.approvedAt))) continue
      const reason = policy(s, p, at)
      if (reason) {
        set(s, p, 'EXPIRED', at, reason)
        continue
      }
      p.entry = String(price)
      p.openedAt = at
      p.cost = String(unit(price, p.config, p.spec).mul(p.qty))
      s.count++
      set(s, p, 'OPEN', at, '模拟入场')
    }
    p.mark = String(bar?.c ?? price)
    p.floating = String(movement(p.entry, p.mark, d, p.spec).mul(p.qty).minus(p.cost))
    if (d * (+price - p.stop) <= 0) close(s, p, price, at, 'STOP_GAP')
    else if (d * (+price - p.target) >= 0) close(s, p, p.target, at, 'TARGET')
    else if (p.exitRequested && at > p.exitRequested) close(s, p, price, at, 'MANUAL_EXIT')
    else if (bar) {
      const stop = d === 1 ? bar.l <= +p.stop : bar.h >= +p.stop,
        target = d === 1 ? bar.h >= +p.target : bar.l <= +p.target
      if (stop || target)
        close(
          s,
          p,
          stop ? p.stop : p.target,
          bar.end - 1,
          stop && target ? 'AMBIGUOUS_BAR' : stop ? 'STOP' : 'TARGET',
        )
    }
  }
  checkpoint(s, at)
}
export function recheck(s, p, at) {
  if (!recheckable(p) || at >= p.until) throw Error(p.reason)
  if (p.outside) throw Error('WAIT_PRICE_RETURN')
  const reason = policy(s, p, at)
  if (reason) throw Error(reason)
  set(s, p, 'PENDING', at, '复核通过，等待人工批准')
}
export function approve(s, p, at) {
  if (p.state !== 'PENDING' || at >= p.until) throw Error(p.reason || 'EXPIRED')
  const m = s.markets[p.symbol]
  if (!m.quoteAt || m.quoteAt <= p.signal || at - m.quoteAt > 10000 || m.error) throw Error('STALE_QUOTE')
  if (p.outside) throw Error('WAIT_PRICE_RETURN')
  const reason = policy(s, p, at)
  if (reason) throw Error(reason)
  p.approvedAt = at
  set(s, p, 'APPROVED', at, '人工批准')
}
export function reject(s, p, at) {
  set(s, p, 'REJECTED', at, '人工拒绝')
}
