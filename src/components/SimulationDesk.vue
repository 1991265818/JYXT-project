<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import DecisionDesk from './DecisionDesk.vue'

type Plan = {
  id: string
  symbol: string
  account: string
  status: string
  reason: string
  end: number
  until: number
  revision: number
  min: string
  max: string
  stop: string
  target: string
  qty: string
  risk: string
  netR: string
  actualR: string
  pnl: string
  exit?: number
}
type Account = {
  id: string
  cash: string
  frozen: string
  market: string
  equity: string
  realized: string
  fees: string
  drawdown: string
  cool: number
  count: number
  lock: boolean
}
type Bar = { t: number; o: string; h: string; l: string; c: string }
type Market = {
  base?: { long: number; short: number; neutral: number }
  missed?: number
  enabled: boolean
  source: string
  price: string
  end: number
  quoteAt: number
  fast: number
  slow: number
  direction: string
  error: string
  uncertain: boolean
  bars: Bar[]
  spec?: { fee: string; slip: string; version: number }
}
type Run = {
  quotes: { symbol: string; at: number; price: string }[]
  versions: { cutoff?: number; exitHour?: number; version: number; fee: string; slip: string }[]
  id: string
  mode: string
  paused: boolean
  heartbeat: number
  markets: Record<string, Market>
  accounts: Account[]
  plans: Plan[]
  signals: { id: string; symbol: string; end: number; fast: number; slow: number; price: string }[]
  ledger: {
    id: string
    at: number
    side: string
    qty: string
    price: string
    fee: string
    delta: string
    cash: string
    reason: string
  }[]
  events: { id: string; at: number; status: string; reason: string }[]
  curve: { equity: string; account: string; at: number }[]
}
const props = defineProps<{ initial: string }>()
const emit = defineEmits<{ consumed: [] }>()
const tabs = ['机会监控', '策略配置', '交易计划', '模拟交易', '回测复盘', '历史人工记录']
const tab = ref(props.initial ? 1 : 0),
  symbol = ref(props.initial || 'BTCUSDT')
const live = ref<Run>(),
  report = ref<Run>(),
  runs = ref<{ id: string; at: number; mode: string }[]>([])
const fee = ref('0.001'),
  slip = ref('0.0003'),
  message = ref(''),
  error = ref(''),
  busy = ref(false),
  now = ref(Date.now())
const preview = ref<{ symbol: string; start: number; end: number; count: number; ignored: number }>()
const intraday = ref(false),
  cutoff = ref(21),
  exitHour = ref(23)
const schedule = computed(() => (intraday.value ? { cutoff: cutoff.value, exitHour: exitHour.value } : {}))
const days = ref(0),
  csv = ref(''),
  cursor = ref(0),
  selected = ref('live')
const active = computed(() => Object.entries(live.value?.markets ?? {}).filter(([, m]) => m.enabled))
const pending = computed(() => live.value?.plans.filter((p) => p.status === '待审') ?? [])
const positions = computed(() => live.value?.plans.filter((p) => p.status === '持仓') ?? [])
const time = (t: number) =>
  t ? new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const fmt = (n: string | number, d = 4) =>
  n == null ? '—' : Number(n).toLocaleString('zh-CN', { maximumFractionDigits: d })
const reportSymbol = ref('')
const bars = computed(() => report.value?.markets[reportSymbol.value]?.bars ?? [])
const path = computed(() => {
  const data = (report.value?.curve ?? []).filter((x) => x.account === 'A').map((x) => Number(x.equity))
  const low = Math.min(...data, 1000),
    high = Math.max(...data, 1000)
  return data
    .map((n, i) =>
      [(i * 600) / Math.max(1, data.length - 1), high === low ? 50 : 96 - ((n - low) * 92) / (high - low)].join(
        ',',
      ),
    )
    .join(' ')
})
async function api(path: string, body?: object) {
  const r = await fetch(
    '/api/system/decision/v2/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, requestId: crypto.randomUUID() }),
        }
      : { cache: 'no-store' },
  )
  const data = await r.json()
  if (!r.ok) throw Error(data.message || '模拟服务不可用')
  return data
}
let seq = 0
async function refresh() {
  const n = ++seq
  try {
    const data = await api('status')
    if (seq === n) {
      live.value = data
      error.value = ''
    }
  } catch (e) {
    if (seq === n) error.value = String(e)
  }
}
async function loadReport(id: string) {
  selected.value = id
  try {
    const data = await api('status?runId=' + encodeURIComponent(id) + '&quotes=1')
    if (id === selected.value) {
      report.value = data
      reportSymbol.value = Object.keys(data.markets)[0] || ''
      cursor.value = 0
    }
    runs.value = await api('reports')
  } catch (e) {
    message.value = String(e)
  }
}
function change(i: number) {
  tab.value = i
  message.value = ''
  if (i === 4) void loadReport(selected.value)
}
async function act(action: string, body: object = {}) {
  busy.value = true
  message.value = ''
  try {
    const r = await api(action, body)
    if (action === 'replays') {
      tab.value = 4
      await loadReport(r.runId)
    } else message.value = r.scanned === false ? '没有可扫描的绑定或任务正在运行' : '已处理'
  } catch (e) {
    message.value = String(e)
  } finally {
    await refresh()
    busy.value = false
  }
}
function archive() {
  if (confirm('归档当前双账户批次，并创建新的 A/B 模拟账户？旧记录保留在回测复盘。')) void act('runs')
}
function replay(mode: string) {
  void act('replays', {
    mode,
    ...schedule.value,
    days: days.value,
    symbol: symbol.value,
    fee: fee.value,
    slip: slip.value,
    csv: mode === 'csv' ? csv.value : undefined,
  })
}
async function upload(e: Event) {
  csv.value = ''
  preview.value = undefined
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (file.size > 480000) {
    message.value = '文件过大，请拆分至 480 KB 以内'
    return
  }
  try {
    const text = await file.text()
    preview.value = await api('replays', { mode: 'preview', csv: text, symbol: symbol.value })
    csv.value = text
    message.value = ''
  } catch (e) {
    message.value = String(e)
  }
}
function download() {
  if (!report.value) return
  const rows = report.value.ledger.map((r) =>
    [r.id, r.at, r.side, r.price, r.qty, r.fee, r.delta, r.cash, r.reason].join(','),
  )
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob(['\uFEFF编号,UTC毫秒,方向,成交价,数量,费用,现金变动,余额,原因\n' + rows.join('\n')], {
      type: 'text/csv',
    }),
  )
  a.download = 'spot-' + report.value.id + '.csv'
  a.click()
  URL.revokeObjectURL(a.href)
}
let timer: number
onMounted(() => {
  emit('consumed')
  void refresh()
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (!busy.value && tab.value < 4) void refresh()
  }, 3000)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="sim">
    <header class="page-heading">
      <div>
        <h1>交易决策与复盘</h1>
        <p>现货模拟 · 1h 已收盘行情 · 北京时间 · 无实盘下单权限</p>
      </div>
    </header>
    <nav>
      <button v-for="(name, i) in tabs" :key="name" class="btn" :class="{ primary: i === tab }" @click="change(i)">
        {{ name }} {{ i === 2 && pending.length ? pending.length : '' }}
      </button>
    </nav>
    <template v-if="tab === 5"
      ><p>现货参考 · 线下登记 · 与模拟账户分开统计</p>
      <DecisionDesk
    /></template>
    <template v-else>
      <p v-if="error || message" role="status" class="notice warning">{{ error || message }}</p>
      <fieldset :disabled="busy">
        <template v-if="tab === 0">
          <div class="stats">
            <div
              v-for="(v, k) in {
                监控标的: active.length,
                等待上穿: active.filter(([, m]) => !m.error).length,
                待审计划: pending.length,
                模拟持仓: positions.length,
                异常: Object.values(live?.markets || {}).filter((m) => m.error || m.uncertain).length,
              }"
              :key="k"
            >
              {{ k }}<strong>{{ v }}</strong>
            </div>
          </div>
          <section class="panel">
            <div class="tools">
              <h2>{{ live?.paused ? '已暂停新增' : 'EMA-ENTRY-01 · 仅做多' }}</h2>
              <button class="btn" @click="act('scan')">立即扫描</button
              ><button class="btn primary" @click="change(1)">配置策略</button
              ><button class="btn" @click="replay('demo')">运行固定演示</button>
            </div>
            <p>
              服务端心跳 {{ time(live?.heartbeat || 0) }} · 每小时检测 EMA12 上穿 EMA26 ·
              采样报价模拟，可能遗漏短暂穿价
            </p>
            <p v-if="pending.length" role="status">
              <button class="btn primary" @click="change(2)">{{ pending.length }} 条模拟计划待审</button>
            </p>
            <p v-if="!active.length">暂无监控。先配置已关注的现货标的，或用固定演示查看 A/B 成交差异。</p>
            <article v-for="[k, m] in active" :key="k">
              <b>{{ k }} · {{ m.direction }}</b
              >　{{ m.price }}　{{ m.source }}　报价 {{ time(m.quoteAt) }}
              <p>
                闭线 {{ time(m.end) }} · EMA12 {{ fmt(m.fast) }} / EMA26 {{ fmt(m.slow) }} ·
                {{ m.error || '等待下一次上穿' }}
              </p>
              <p v-if="m.missed">最近漏扫 {{ time(m.missed) }}，未追溯开仓。</p>
              <p>参数版本 {{ m.spec?.version }}　费率 {{ m.spec?.fee }}　滑点 {{ m.spec?.slip }}</p>
              <p v-if="m.uncertain">持仓期间行情中断，退出路径不确定，停止新增。</p>
              <button class="btn" @click="act('bindings', { symbol: k, enabled: false })">停用绑定</button>
            </article>
          </section></template
        >
        <section v-if="tab === 1" class="panel">
          <h2>EMA-ENTRY-01 · v1　现货研究</h2>
          <p>
            30 根预热，首次启用不追单。上穿后 15 分钟内允许偏离 ±0.1%，止损 2%，目标 4%，毛 2R。ST-001
            需要多周期数据，暂不可用。
          </p>
          <div class="tools">
            <label
              >标的
              <select v-model="symbol">
                <option>BTCUSDT</option>
                <option>ETHUSDT</option>
              </select></label
            >
            <label><input type="checkbox" v-model="intraday" /> 日内退出</label>
            <template v-if="intraday"
              ><label>截止开仓（时）<input type="number" min="1" max="22" v-model.number="cutoff" /></label
              ><label>退出（时）<input type="number" min="2" max="23" v-model.number="exitHour" /></label
            ></template>
            <span v-else>允许跨日持仓</span>
            <label>单边费率 <input v-model="fee" inputmode="decimal" /></label
            ><label>单边滑点 <input v-model="slip" inputmode="decimal" /></label>
          </div>
          <p>
            按小数填写，0.001 表示 0.1%。A 自动、B 逐笔审核，各 1000 U。单笔风险上限 0.5%，组合 1%，日损
            2%，每日最多 3 次。仅使用公开行情。
          </p>
          <div class="tools">
            <button
              class="btn primary"
              :disabled="!!live?.markets[symbol]?.enabled"
              @click="act('bindings', { symbol, fee, slip, ...schedule, enabled: true })"
            >
              {{ live?.markets[symbol]?.enabled ? '已启用' : '校验并启用' }}</button><select
              v-model="days"
              aria-label="历史范围"
            >
              <option :value="0">最近 100 根</option>
              <option v-for="d in [7, 30, 60]" :key="d" :value="d">近 {{ d }} 天</option></select
            ><button class="btn" @click="replay('history')">历史回放</button
            ><button class="btn" @click="replay('demo')">运行固定演示</button>
          </div>
          <article>
            <div class="tools">
              <button class="btn" @click="act('strategies', { fee, slip, ...schedule })">另存参数版本</button>
              <select
                aria-label="载入历史成本参数"
                @change="
                  (e) => {
                    const v = live?.versions[Number((e.target as HTMLSelectElement).value)]
                    if (v) {
                      fee = v.fee
                      slip = v.slip
                      intraday = v.cutoff != null
                      cutoff = v.cutoff ?? 21
                      exitHour = v.exitHour ?? 23
                    }
                  }
                "
              >
                <option value="-1">载入历史参数</option>
                <option v-for="(v, i) in live?.versions" :key="v.version" :value="i">
                  v{{ v.version }} · 费率 {{ v.fee }} / 滑点 {{ v.slip }}
                </option>
              </select>
            </div>
            <p>载入后可回放。若要更改正在运行的参数，请先停用对应绑定，待持仓退出后重新启用。</p>
          </article>
          <article>
            <h2>离线回放</h2>
            <p>仅限所选标的、spot、1h，30～2000 根连续闭线。CSV 表头如下</p>
            <code>symbol,market,interval,open_time_utc_ms,open,high,low,close,volume</code>
            <div class="tools">
              <p v-if="preview">
                {{ preview.symbol }}　{{ time(preview.start) }} 至 {{ time(preview.end) }}　{{
                  preview.count
                }}
                根连续闭线　跳过重复或未收线 {{ preview.ignored }} 根
              </p>
              <input type="file" accept=".csv" @change="upload" /><button
                class="btn"
                :disabled="!csv || preview?.symbol !== symbol"
                @click="replay('csv')"
              >
                确认独立回放
              </button>
            </div>
          </article>
        </section>
        <section v-if="tab === 2" class="panel">
          <h2>交易计划 · 实时模拟</h2>
          <p v-if="!live?.plans.length">暂无计划。演示和历史批次请到回测复盘查看。</p>
          <article v-for="p in live?.plans.slice().reverse()" :key="p.id">
            <b>{{ p.symbol }} · {{ p.account }}　{{ p.status }}</b
            >　{{ time(p.end) }}　{{ p.reason }}
            <p>
              区间 {{ p.min }}～{{ p.max }}　数量 {{ p.qty || '—' }}　止损 {{ p.stop }}　目标 {{ p.target }}　风险
              {{ fmt(p.risk) }} U　净 R {{ fmt(p.netR) }}
            </p>
            <div v-if="p.status === '待审'" class="tools">
              剩余 {{ Math.max(0, Math.ceil((p.until - now) / 1000)) }} 秒
              <button
                v-for="d in ['approve', 'reject']"
                :key="d"
                class="btn"
                :disabled="now >= p.until || !!error"
                @click="act('review', { decision: d, planId: p.id, accountId: 'B', revision: p.revision })"
              >
                {{ d === 'approve' ? '批准模拟' : '拒绝' }}
              </button>
            </div>
          </article>
        </section>
        <template v-if="tab === 3 || tab === 4">
          <section v-if="tab === 4" class="panel">
            <div class="tools">
              <select v-model="selected" @change="loadReport(selected)">
                <option v-for="r in runs" :key="r.id" :value="r.id">
                  {{ r.mode }} · {{ time(r.at) }}
                </option></select
              ><button class="btn" @click="replay('demo')">运行固定演示</button
              ><button class="btn" @click="download">导出流水 CSV</button>
            </div>
            <p>
              {{ report?.mode }} · {{ bars.length }} 根 · {{ report?.signals.length }} 次上穿 ·
              {{ report?.plans.length }} 个计划 · {{ report?.ledger.length }} 笔成交
            </p>
            <p>
              {{
                report?.mode === '历史'
                  ? '仅 A 账户，下一根开盘模拟，双触发先止损。小时线无法复原审核过程。'
                  : report?.mode === '固定演示'
                    ? '合成数据 · 仅验证流程，不代表策略表现。'
                    : '实时批次快照'
              }}
            </p>
            <select v-if="bars.length" v-model="reportSymbol" aria-label="回放标的" @change="cursor = 0">
              <option v-for="(_, k) in report?.markets" :key="k">{{ k }}</option>
            </select>
            <template v-if="bars.length"
              ><input v-model.number="cursor" aria-label="逐根查看" type="range" min="0" :max="bars.length - 1" />
              <p v-if="bars[cursor]">
                {{ time(bars[cursor].t) }}　开 {{ bars[cursor].o }}　高 {{ bars[cursor].h }}　低
                {{ bars[cursor].l }}　收 {{ bars[cursor].c }}
              </p></template
            >
            <p v-if="report?.markets[reportSymbol]?.base">
              EMA-BASE-01 方向频次 · 多 {{ report.markets[reportSymbol].base?.long }} / 空
              {{ report.markets[reportSymbol].base?.short }} / 中性
              {{ report.markets[reportSymbol].base?.neutral }} · 仅作对照
            </p>
            <div v-if="path">
              A 净值走势<svg viewBox="0 0 600 100">
                <polyline :points="path" stroke="#166650" fill="none" stroke-width="2" />
              </svg>
            </div>
          </section>
          <section v-else class="panel">
            <p v-for="(m, k) in live?.markets" :key="k">
              <span v-if="m.error || m.uncertain">{{ k }} · 估值待核对 · {{ m.error || '报价中断' }}</span>
            </p>
            <div class="tools">
              <h2>实时模拟 · 独立现金账户</h2>
              <button class="btn" @click="act('pause', { paused: !live?.paused })">
                {{ live?.paused ? '恢复新增' : '暂停新增' }}
              </button>
              <button
                class="btn"
                :disabled="!live?.paused || !!positions.length || !!active.length"
                @click="archive"
              >
                归档并新建批次
              </button>
            </div>
            <article v-for="p in positions" :key="p.id">
              {{ p.account }} · {{ p.symbol }}　{{ p.qty }}　止损 {{ p.stop }}　目标 {{ p.target }}
              <button class="btn" :disabled="!!p.exit" @click="act('paper-exit', { positionId: p.id })">
                {{ p.exit ? '等待报价' : '下次报价模拟全平' }}
              </button>
            </article>
          </section>
          <template v-for="s in [tab === 3 ? live : report]" :key="s?.id"
            ><template v-if="s">
              <div class="stats">
                <div v-for="a in s.accounts" :key="a.id">
                  {{ a.id }} · {{ a.id === 'A' ? '自动' : '审核' }}　净值 (U)<strong>{{ fmt(a.equity) }}</strong>
                  <p>现金 {{ fmt(a.cash) }}　冻结 {{ fmt(a.frozen) }}　市值 {{ fmt(a.market) }}</p>
                  <p>
                    已实现 {{ fmt(a.realized) }}　浮盈亏 {{ fmt(+a.equity - 1000 - Number(a.realized)) }}　费用
                    {{ fmt(a.fees) }}
                  </p>
                  <p>
                    最大回撤 {{ fmt(+a.drawdown * 100) }}%　今日开仓 {{ a.count }} / 3　{{
                      a.lock ? '已锁定' : a.cool > now ? '冷静至 ' + time(a.cool) : ''
                    }}
                  </p>
                </div>
              </div>
              <section class="panel">
                <h2>成交流水</h2>
                <div class="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>标的 / 账户</th>
                        <th>动作</th>
                        <th>价格 × 数量</th>
                        <th>费用</th>
                        <th>现金变动</th>
                        <th>余额</th>
                        <th>依据</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in s.ledger" :key="r.id + r.side">
                        <td>{{ time(r.at) }}</td>
                        <td>{{ r.id.split('/')[2] }} / {{ r.id.slice(-1) }}</td>
                        <td>{{ r.side }}</td>
                        <td>{{ r.price }} × {{ r.qty }}</td>
                        <td>{{ fmt(r.fee, 8) }}</td>
                        <td>{{ fmt(r.delta) }}</td>
                        <td>{{ fmt(r.cash) }}</td>
                        <td>{{ r.reason }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
              <details v-if="tab === 4 && s.quotes?.length" class="panel">
                <summary>盘中报价 · 最近 {{ s.quotes.length }} 条</summary>
                <p v-for="q in s.quotes" :key="q.symbol + q.at">{{ time(q.at) }}　{{ q.symbol }}　{{ q.price }}</p>
              </details>
              <section v-if="tab === 4" class="panel">
                <h2>机会与审批轨迹</h2>
                <article v-for="sig in s.signals" :key="sig.id">
                  <b>{{ sig.symbol }}　{{ time(sig.end) }}　参考 {{ sig.price }}</b>
                  <p>EMA12 {{ fmt(sig.fast, 6) }} / EMA26 {{ fmt(sig.slow, 6) }}　{{ sig.id }}</p>
                  <div v-for="p in s.plans.filter((x) => x.id.startsWith(sig.id + '/'))" :key="p.id">
                    <b>{{ p.account }} · {{ p.status }}</b
                    >　预计风险 {{ fmt(p.risk) }} U　净盈亏 {{ fmt(p.pnl) }}　实际 R {{ fmt(p.actualR) }}
                    <p v-for="e in s.events.filter((e) => e.id === p.id)" :key="e.at + e.status">
                      {{ time(e.at) }}　{{ e.status }} · {{ e.reason }}
                    </p>
                  </div>
                </article>
              </section>
            </template></template
          ></template
        >
      </fieldset></template
    >
  </div>
</template>
<style scoped>
.sim,
fieldset {
  display: grid;
  gap: 16px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
nav,
.tools,
.stats {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
}
.stats > div,
.panel {
  background: white;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 14px;
  min-width: 0;
}
.stats > div {
  flex: 1 1 140px;
  color: var(--muted);
  font-size: 13px;
}
strong {
  display: block;
  font-size: 26px;
  color: var(--green);
  margin-top: 6px;
}
article {
  border-top: 1px solid var(--line);
  padding-top: 16px;
  margin-top: 16px;
}
h2 {
  font-size: 16px;
  margin-right: auto;
}
p,
code {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.8;
  margin: 8px 0;
  overflow-wrap: anywhere;
}
input,
select {
  max-width: 100%;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
input[inputmode] {
  width: 100px;
}
svg,
input[type='range'] {
  display: block;
  width: 100%;
  margin: 12px 0;
}
svg {
  background: #f4f8f6;
  max-height: 150px;
}
</style>
