import { sourceConfig } from '../public-market.js'
import { periods, boundary, parseBar, symbols, step, advance } from './signal.js'
import { quote, onClose } from './paper.js'

export function futuresReader(env, transport, direct, market = 'usdm', allowed = symbols) {
  const pending = new Map()
  return async function read(kind, k, interval, start, end, limit) {
    const source = sourceConfig(env, market)
    const path = { clock: '/time', spec: '/exchangeInfo', bars: '/klines', quote: '/trades' }[kind]
    if (!path || (k && !allowed.includes(k))) throw Error('无效合约请求')
    const url = new URL(source.rest + source.prefix + path)
    if (kind === 'bars')
      url.search = new URLSearchParams({ symbol: k, interval, startTime: start, endTime: end - 1, limit })
    if (kind === 'quote') url.search = new URLSearchParams({ symbol: k, limit: 1 })
    const key = market + '|' + url.href
    if (!pending.has(key)) {
      const task = (async () => {
        const r = await (source.mode === 'direct' ? direct : transport).fetch(url, {
          method: 'GET',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        })
        if (!r.ok) {
          const e = Error('合约 ' + path + ' HTTP ' + r.status)
          e.wait = Number(r.headers.get('retry-after')) * 1000
          throw e
        }
        const json = await r.json()
        if (json?.stale || Number(r.headers.get('age')) > 1) throw Error('合约行情已过期')
        return json
      })().finally(() => pending.delete(key))
      pending.set(key, task)
    }
    const data = await pending.get(key)
    if (kind === 'clock') return data.serverTime
    if (kind === 'quote') return data[0]
    if (kind === 'spec') {
      const item = data.symbols?.find(
        (x) =>
          x.symbol === k &&
          x.status === 'TRADING' &&
          x.contractType === 'PERPETUAL' &&
          x.quoteAsset === (market === 'coinm' ? 'USD' : 'USDT'),
      )
      const filter = (n) => item?.filters.find((f) => f.filterType === n)
      const lot = filter('LOT_SIZE')
      const spec = {
        tick: filter('PRICE_FILTER')?.tickSize,
        step: lot?.stepSize,
        minQty: lot?.minQty,
        maximum: lot?.maxQty,
        minimum: market === 'coinm' ? '1' : filter('MIN_NOTIONAL')?.notional,
        ...(market === 'coinm' && { contractSize: item?.contractSize }),
      }
      if (!Object.values(spec).every((x) => Number.isFinite(+x) && +x > 0)) throw Error('未验证永续合约规格')
      return spec
    }
    return data
  }
}

// Fetch only complete intervals. Keep fixed indicator seeds on subsequent updates.
export async function load(read, k, m, from, to) {
  const result = {}
  for (const [interval, ms] of Object.entries(periods)) {
    let cursor = m.frames[interval]?.end ?? boundary(from, ms) - 250 * ms
    const end = boundary(to, ms),
      list = (result[interval] = [])
    while (cursor < end) {
      const limit = Math.min(499, (end - cursor) / ms)
      const next = cursor + ms * limit
      const rows = await read('bars', k, interval, cursor, next, limit)
      if (!Array.isArray(rows) || !rows.length) throw Error(interval + ' 缺线 ' + cursor)
      for (const row of rows) {
        const b = parseBar(row, interval, to)
        if (b.t !== cursor || b.end > next) throw Error(interval + ' 重复、缺线或错位 ' + cursor + ' → ' + b.t)
        list.push(b)
        cursor = b.end
      }
      if (cursor !== next) throw Error(interval + ' 缺线 ' + cursor + ' → ' + next)
    }
  }
  return result
}

export function processBars(s, k, bars, from, to, now, missed = false) {
  const m = s.markets[k],
    idx = {}
  function update(t) {
    for (const [period, list] of Object.entries(bars)) {
      idx[period] ??= 0
      while (list[idx[period]]?.end <= t) advance(m.frames, period, list[idx[period]++])
    }
  }
  update(from)
  for (let t = from + step; t <= to; t += step) {
    update(t)
    const b = m.frames['5m'].rows.at(-1)
    if (b.end !== t) throw Error('5m 缺口')
    if (s.mode === '历史') quote(s, k, b.o, b.t + 1, b)
    onClose(s, k, t, s.mode === '历史' ? t : now, missed || (s.mode === '实时' && t < to))
  }
  m.end = to
}
