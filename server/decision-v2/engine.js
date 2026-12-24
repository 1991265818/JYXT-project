import { structure, priceLevels } from './levels.js'
import { asset, trail, durations, trendContext } from '../decision-v2/bindings.js'
import { evaluate, parameters, names, shortNames } from './strategies.js'
import Decimal from 'decimal.js'

const D = Decimal.clone({ precision: 36 })
export const hour = 3600000
export const symbols = ['BTCUSDT', 'ETHUSDT']
export const defaults = { fee: '0.001', slip: '0.0003', step: '0.00001', tick: '0.01', minimum: '5' }
const pending = (p) => ['待审', '已预留'].includes(p.status)
const open = (p) => p.status === '持仓'
const sum = (rows, fn) => rows.reduce((total, row) => total.plus(fn(row)), D(0))
const floor = (value, step) => D(value).div(step).floor().mul(step)
const day = (at) => Math.floor((at + 8 * hour) / (24 * hour))

export function createRun(mode = '实时', config = {}) {
  const accounts = {}
  for (const id of mode === '历史' ? ['A'] : mode === '实时' ? ['B'] : ['A', 'B']) {
    accounts[id] = { id, cash: '1000', fees: '0', peak: '1000', drawdown: '0', cool: 0, losses: 0, count: 0 }
  }
  return {
    mode,
    config: { ...defaults, ...config },
    strategy: (config.strategy ?? 'EMA-ENTRY-01') + '@1',
    accounts,
    markets: {},
    quotes: [],
    bindings: [],
    signals: [],
    plans: [],
    ledger: [],
    events: [],
    curve: [],
    paused: false,
  }
}

export function validate(rows, at, period = hour) {
  const bars = []
  for (const row of rows) {
    const [t, o, h, l, c, v, end] = row
    if (!Number.isSafeInteger(t) || t < 0 || t % period || end !== t + period - 1) throw Error('K 线边界无效')
    if (t + period > at) continue
    if (
      ![o, h, l, c, v].every((x) => /^\d{1,15}(\.\d{1,18})?$/.test(String(x))) ||
      +l <= 0 ||
      +l > Math.min(+o, +c) ||
      +h < Math.max(+o, +c)
    )
      throw Error('OHLCV 无效 ' + t)
    const last = bars.at(-1)
    const bar = { t, o: String(o), h: String(h), l: String(l), c: String(c), v: String(v) }
    if (last?.t === t) {
      if (JSON.stringify(bar) !== JSON.stringify(last)) throw Error('重复数据冲突 ' + t)
      continue
    }
    if (last && last.t + period !== t) throw Error('缺口或乱序 ' + (last.t + period) + ' → ' + t)
    bars.push(bar)
  }
  if (bars.length < 30) throw Error('预热不足 30 根')
  return bars
}

// Synthetic shorts lock one notional in cash. Sale proceeds cannot be reused.
function valueAt(p, price) {
  return p.d === -1 ? D(p.entry).mul(2).minus(price) : D(price)
}
function stopped(p, price) {
  return p.d === -1 ? D(price).gte(p.stop) : D(price).lte(p.stop)
}
function entryAt(p, price) {
  const short = p.d === -1
  const entry = D(price)
    .mul(short ? D(1).minus(p.slip) : D(1).plus(p.slip))
    .toNearest(p.tick, short ? D.ROUND_FLOOR : D.ROUND_CEIL)
  if (
    stopped(p, price) ||
    (short ? D(price).lte(p.target) : D(price).gte(p.target)) ||
    D(price).lt(p.min) ||
    D(price).gt(p.max) ||
    entry.lt(p.min) ||
    entry.gt(p.max)
  )
    return null
  return entry
}
function exitPrice(p, price) {
  if (p.d === -1) return D(price).mul(D(1).plus(p.slip)).toNearest(p.tick, D.ROUND_CEIL)
  return floor(D(price).mul(D(1).minus(p.slip)), p.tick)
}
function proceeds(p, price) {
  if (p.d === -1) return exitPrice(p, price).mul(D(1).plus(p.fee))
  return exitPrice(p, price).mul(D(1).minus(p.fee))
}
function cost(p, price) {
  return D(price).mul(D(1).plus(p.fee))
}
export function balance(s, a) {
  const plans = s.plans.filter((p) => p.account === a.id)
  const held = plans.filter(open),
    reserved = plans.filter((p) => p.status === '已预留')
  const market = sum(held, (p) => valueAt(p, p.mark).mul(p.qty))
  const frozen = sum(reserved, (p) => cost(p, p.max).mul(p.qty))
  const risk = sum(reserved, (p) => p.risk).plus(
    sum(held, (p) =>
      D.max(
        0,
        D(p.mark)
          .minus(proceeds(p, p.stop))
          .mul(p.d ?? 1),
      ).mul(p.qty),
    ),
  )
  const equity = market.plus(a.cash)
  return {
    market,
    frozen,
    risk,
    equity,
    available: D(a.cash).minus(frozen),
    realized: sum(plans, (p) => p.pnl || 0),
  }
}
function checkpoint(s, a, at) {
  const b = balance(s, a)
  if (a.day !== day(at)) {
    a.day = day(at)
    a.start = b.equity.toString()
    a.count = 0
    a.lock = false
  }
  a.peak = D.max(a.peak, b.equity).toString()
  a.drawdown = D.max(a.drawdown, D(a.peak).minus(b.equity).div(a.peak)).toString()
  if (b.equity.lte(D(a.start).mul('.98'))) a.lock = true
  return b
}
function transition(s, p, status, at, reason = status) {
  p.status = status
  p.reason = reason
  p.revision++
  s.events.push({ id: p.id, at, status, reason, revision: p.revision, qty: p.qty, risk: p.risk })
}
export function migrateApprovals(s, at) {
  for (const p of s.plans) {
    if (p.status !== '已预留' || p.approvedAt) continue
    const approved = s.events.find((e) => e.id === p.id && e.reason === '人工批准' && p.account === 'B')
    if (approved) p.approvedAt = approved.at
    else transition(s, p, '失效', at, '升级后停止自动入场')
  }
}
export function cancel(s, at, reason, symbol) {
  for (const p of s.plans)
    if (pending(p) && (!symbol || symbol === p.symbol)) transition(s, p, '失效', at, reason)
}
export function expire(s, at) {
  for (const p of s.plans) if (pending(p) && at >= p.until) transition(s, p, '失效', at, '已到期')
}
function size(s, p, at) {
  const a = s.accounts[p.account]
  const { equity, risk, available } = checkpoint(s, a, at)
  if (s.paused) return '暂停新增'
  if (p.cutoff != null && (Math.floor(at / hour) + 8) % 24 >= p.cutoff) return '已过开仓截止时间'
  if (a.lock) return '日损达到 2%'
  if (a.count >= 3) return '当日已开仓 3 次'
  if (a.cool > at) return '亏损冷静期'
  if (D(p.min).gt(p.max) || D(p.stop).lte(0) || D(p.target).lte(0)) return '价格刻度不满足条件'
  if (
    s.plans.some(
      (x) => x !== p && x.account === a.id && asset(x.symbol) === asset(p.symbol) && (open(x) || pending(x)),
    )
  )
    return '同标的已有持仓或计划'
  const budget = D.min(
    equity.mul('.005'),
    equity.mul('.01').minus(risk),
    D(a.start)
      .mul('.02')
      .minus(D.max(0, D(a.start).minus(equity)))
      .minus(risk),
  )
  if (p.pricing && !entryAt(p, p.d === 1 ? p.min : p.max)) return '入场区间不足以覆盖滑点和价格刻度'
  const unit = cost(p, p.max),
    worst = p.d === -1 ? D(p.min).mul(D(1).minus(p.fee)) : unit,
    loss = worst.minus(proceeds(p, p.stop)).mul(p.d ?? 1),
    gain = proceeds(p, p.target)
      .minus(worst)
      .mul(p.d ?? 1)
  if (loss.lte(0) || gain.lte(0) || budget.lte(0)) return '净收益或可用风险不足'
  const qty = floor(
    D.min(p.qty ?? Infinity, p.maximum ?? Infinity, budget.div(loss), available.div(unit)),
    p.step,
  )
  if (qty.lte(0) || qty.lt(p.minQty ?? 0) || qty.mul(p.min).lt(p.minimum)) return '低于最小交易量或名义额'
  p.budget = String(budget)
  p.qty = qty.toString()
  p.risk = qty.mul(loss).toString()
  p.netR = gain.div(loss).toString()
  if (p.pricing && D(p.netR).lt(2)) return '扣除费用与滑点后净盈亏比不足 2，放弃入场'
}
export function approvalWait(p, m, at) {
  if (at >= p.until) return '已到期'
  if (!m || m.error || !m.quoteAt || at - m.quoteAt > 10000 || m.quoteAt > at)
    return m?.error || '等待 10 秒内的有效成交价'
  if (m.quoteAt <= p.after || !entryAt(p, m.price)) return '请等待计划生成后的区间内报价'
  return ''
}
export function review(s, b, at) {
  expire(s, at)
  const p = s.plans.find((x) => x.id === b.planId && x.account === 'B')
  if (!p || p.status !== '待审' || p.revision !== b.revision || b.accountId !== 'B')
    throw Error('已失效或版本冲突')
  const note = String(b.reason ?? '')
    .trim()
    .slice(0, 300)
  if (b.decision === 'reject') {
    p.reviewNote = note
    return transition(s, p, '拒绝', at, '人工拒绝')
  }
  if (b.decision !== 'approve') throw Error('审核参数错误')
  const wait = approvalWait(p, s.markets[p.symbol], at)
  if (wait) throw Error(wait)
  const reason = size(s, p, at)
  if (reason) throw Error(reason)
  p.reviewNote = note
  p.approvedAt = at
  p.after = at
  transition(s, p, '已预留', at, '人工批准')
}

export function closeBar(s, symbol, bar, at, allow = true) {
  const m = (s.markets[symbol] ??= { bars: [], n: 0 })
  const end = bar.t + durations[m.spec?.interval ?? '1h']
  if (end <= m.end) return
  if (m.end && m.end !== bar.t) throw Error('缺口 ' + m.end + ' → ' + bar.t)
  const raw = { ...s.config, ...m.spec }
  const config = { ...raw, ...parameters(raw) }
  const previous = { fast: m.fast, slow: m.slow }
  const ema = (prev, n) => (m.n ? prev + ((+bar.c - prev) * 2) / (n + 1) : +bar.c)
  m.fast = ema(m.fast, config.fastPeriod)
  m.slow = ema(m.slow, config.slowPeriod)
  m.end = end
  m.n++
  m.bars.push(bar)
  if (m.n >= 30) {
    m.base ??= { long: 0, short: 0, neutral: 0 }
    m.base[m.fast > m.slow ? 'long' : m.fast < m.slow ? 'short' : 'neutral']++
  }
  m.direction = m.fast > m.slow ? '多' : m.fast < m.slow ? '空' : '中性'
  const useStructure =
    config.structure === true || (s.mode === '实时' && symbol.includes(':') && config.structure !== false)
  if (useStructure) m.levels = structure(m.bars)
  if (config.multi && m.higher) {
    m.context = trendContext(m.higher.days, m.higher.four, end)
    m.shortContext = trendContext(m.higher.days, m.higher.four, end, -1)
    for (const plan of s.plans)
      if (plan.symbol === symbol && open(plan) && end > plan.entryAt) {
        const anchor = plan.d === -1 ? m.shortContext.support : m.context.support
        if (!plan.pricing) trail(plan, anchor, +bar.c)
        else if (anchor && m.levels?.atr) {
          const candidate = D(anchor)
            .minus(D(m.levels.atr).mul(0.5 * plan.d))
            .toNearest(plan.tick, plan.d === 1 ? D.ROUND_FLOOR : D.ROUND_CEIL)
          trail(plan, +candidate, +bar.c)
        }
      }
  }
  const hit = evaluate(m, config, previous)
  if (!allow || !hit || s.paused || at >= end + 900000) return
  if (s.signals.some((x) => x.symbol === symbol && x.end === end)) return
  const id = [config.strategy + '@' + (config.version ?? 1), 'spot', symbol, end].join('/')
  const d = m.d
  s.signals.push({
    d,
    id,
    symbol,
    end,
    at,
    source: m.source,
    bound: m.bound,
    rangeStart: m.bars[0].t,
    strategy: config.strategy,
    reason: m.condition,
    bar,
    dea: m.dea,
    dif: m.fast - m.slow,
    fast: m.fast,
    slow: m.slow,
    price: bar.c,
  })

  const levels = useStructure ? priceLevels(m, config) : null
  if (levels?.blocked) {
    m.condition += ' · 不生成计划，' + levels.blocked
    s.signals.at(-1).blocked = levels.blocked
    return
  }
  let prices = levels
  if (!prices) {
    const price = D(bar.c)
    const stop =
      config.multi || config.strategy === 'breakout'
        ? D(m.support)
        : price.mul(D(1).minus(D(config.stopPct).mul(d).div(100)))
    const down = (k) => floor(price.mul(k), config.tick).toString()
    prices = {
      min: price.mul('.999').toNearest(config.tick, D.ROUND_CEIL).toString(),
      max: down('1.001'),
      stop: stop.toNearest(config.tick, d === -1 ? D.ROUND_CEIL : D.ROUND_FLOOR).toString(),
      target: price
        .plus(price.minus(stop).mul(config.reward))
        .toNearest(config.tick, d === -1 ? D.ROUND_CEIL : D.ROUND_FLOOR)
        .toString(),
    }
  }
  for (const account of s.mode === '实时' ? ['B'] : Object.keys(s.accounts)) {
    const p = {
      ...config,
      d,
      id: id + '/' + account,
      account,
      symbol,
      end,
      after: at,
      until: end + 900000,
      ...prices,
      strategyName: (d === -1 ? shortNames : names)[config.strategy],
      evidence: m.condition,
      revision: 0,
    }
    const outside =
      p.pricing &&
      m.quoteAt >= end &&
      (d === 1
        ? +m.price > +p.max || +m.price <= p.pricing.anchor
        : +m.price < +p.min || +m.price >= p.pricing.anchor)
    const reason = outside ? '收盘后报价已越过追价边界或跌破/升破结构位' : size(s, p, at)
    if (reason && p.pricing) m.condition += ' · ' + reason
    s.plans.push(p)
    transition(s, p, reason ? '拦截' : account === 'A' ? '已预留' : '待审', at, reason)
  }
}

function fill(s, p, price, at, reason) {
  const a = s.accounts[p.account],
    entering = !open(p)
  const amount = D(price).mul(p.qty),
    fee = amount.mul(p.fee)
  const delta = (entering ? amount.neg() : valueAt(p, price).mul(p.qty)).minus(fee)
  a.cash = D(a.cash).plus(delta).toString()
  a.fees = D(a.fees).plus(fee).toString()
  if (entering) {
    p.entry = String(price)
    p.entryAt = at
    p.basis = delta.neg().toString()
    p.mark = String(price)
    a.count++
    if (p.exitHour != null) p.deadline = (day(at) * 24 - 8 + p.exitHour) * hour
  } else {
    p.exitPrice = String(price)
    p.closedAt = at
    p.pnl = delta.minus(p.basis).toString()
    p.actualR = D(p.pnl).div(p.risk).toString()
    a.losses = D(p.pnl).lt(0) ? a.losses + 1 : 0
    if (a.losses >= 2 || stopped(p, price)) a.cool = at + (a.losses >= 2 ? hour : 900000)
  }
  transition(s, p, entering ? '持仓' : '已平', at, reason)
  s.ledger.push({
    id: p.id,
    at,
    side: entering !== (p.d === -1) ? '买' : '卖',
    d: p.d ?? 1,
    price: String(price),
    qty: p.qty,
    fee: String(fee),
    delta: String(delta),
    cash: a.cash,
    reason,
  })
  checkpoint(s, a, at)
}

export function quote(s, symbol, price, at, range = null) {
  const m = s.markets[symbol]
  if (at <= m.quoteAt || !D(price).isFinite() || D(price).lte(0)) return
  expire(s, at)
  m.quoteAt = at
  m.price = String(price)
  if (!range && s.plans.some((p) => p.symbol === symbol && (open(p) || pending(p))))
    s.quotes.push({ symbol, at, price: m.price })
  for (const a of Object.values(s.accounts)) checkpoint(s, a, at)
  const plans = s.plans.filter((p) => p.symbol === symbol)
  for (const p of plans.filter(open)) {
    p.mark = String(price)
    const due = p.deadline != null && at >= p.deadline
    if (
      stopped(p, price) ||
      (p.d === -1 ? D(price).lte(p.target) : D(price).gte(p.target)) ||
      (p.exit && at > p.exit) ||
      due
    )
      fill(
        s,
        p,
        exitPrice(p, p.d === -1 ? D.max(price, p.target) : D.min(price, p.target)),
        at,
        stopped(p, price)
          ? '止损或跳空'
          : due
            ? at - p.deadline > 10000
              ? '定时退出延迟'
              : '定时退出'
            : p.exit && at > p.exit
              ? '人工退出'
              : '止盈',
      )
  }
  for (const p of plans.filter(pending)) {
    if (s.mode === '实时' && p.status === '已预留' && (p.account !== 'B' || !p.approvedAt)) {
      transition(s, p, '失效', at, '缺少人工审批')
      continue
    }
    if (at <= p.after) continue
    const entry = entryAt(p, price)
    if (!entry) {
      const raw = D(price)
      // A pullback may return inside the band, but a broken anchor or chase ends the setup.
      if (
        p.pricing &&
        p.status === '待审' &&
        !stopped(p, price) &&
        (p.d === 1 ? raw.lt(p.min) && raw.gt(p.pricing.anchor) : raw.gt(p.max) && raw.lt(p.pricing.anchor))
      )
        continue
      const gap = raw.lt(p.min)
        ? '低于下限 ' + D(p.min).minus(raw)
        : raw.gt(p.max)
          ? '高于上限 ' + raw.minus(p.max)
          : '触及退出条件或计入滑点后无法在区间内成交'
      transition(s, p, '失效', at, '价格越界 ' + price + ' · ' + gap)
      continue
    }
    if (p.status === '待审') continue
    // Recheck without counting this reservation twice.
    p.status = '复核'
    const reason = size(s, p, at)
    if (reason) transition(s, p, '失效', at, reason)
    else fill(s, p, entry, at, '模拟入场')
  }
  for (const p of plans.filter(open)) {
    p.mark = String(range?.c ?? price)
    if (!range) continue
    const stop = stopped(p, p.d === -1 ? range.h : range.l),
      target = p.d === -1 ? D(range.l).lte(p.target) : D(range.h).gte(p.target)
    if (stop || target)
      fill(
        s,
        p,
        exitPrice(p, stop ? p.stop : p.target),
        range.t + hour - 1,
        stop && target ? 'AMBIGUOUS_BAR' : stop ? '止损' : '止盈',
      )
  }
  for (const a of Object.values(s.accounts)) {
    const b = checkpoint(s, a, at)
    if (s.mode !== '实时' || s.curve.at(-2)?.bucket !== Math.floor(at / hour))
      s.curve.push({
        at: range ? range.t + hour : at,
        account: a.id,
        equity: String(b.equity),
        bucket: Math.floor(at / hour),
      })
  }
}

export function replay(symbol, bars, config) {
  const s = createRun('历史', config)
  for (const bar of bars) {
    if (s.markets[symbol]) quote(s, symbol, bar.o, bar.t + 1, bar)
    closeBar(s, symbol, bar, bar.t + hour)
  }
  return s
}
export function demo() {
  const s = createRun('固定演示', { fee: '0', slip: '0', step: '0.01' })
  const end = Date.UTC(2026, 0, 5, 2)
  for (let i = 31; i > 0; i--) {
    const c = i === 1 ? '100' : '99'
    closeBar(
      s,
      'BTCUSDT',
      { t: end - i * hour, o: '99', h: c, l: '99', c, v: '1' },
      end - (i - 1) * hour + 3000,
    )
  }
  for (const [ms, price] of [
    [5000, 100],
    [120000, 100.2],
    [300000, 98],
  ])
    quote(s, 'BTCUSDT', price, end + ms)
  return s
}
