<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'

type View = {
  d: number
  env: number
  day: number
  state: string
  score: number
  reason: string
  remaining?: number
  distance?: number
  volumeRatio: number | null
  zone?: { low: number; high: number; atr: number; touch: number }
  parts: Record<string, number | null>
  times: Record<string, number>
}
type Config = Partial<typeof defaults> & {
  eventStart?: number
  eventEnd?: number
  cost: number
  funding: number
  fixed: number
  cutoff: number
  delay: number
}
type Market = {
  enabled: boolean
  view: View
  price: string
  quoteAt: number
  config: Config
  failedAt: number
  error: string
  lastSuccess: number
  next: number
  missed: number
}
type Plan = {
  config?: Config
  recheckable: boolean
  id: string
  symbol: string
  d: number
  state: string
  reason: string
  revision: number
  signal: number
  until: number
  evidence: View
  min: string
  max: string
  stop: string
  target: string
  qty: string
  risk: string
  netR: string
  profit: string
  entry: string
  exit: string
  openedAt: number
  closedAt: number
  cost: string
  pnl: string
  actualR: string
  floating: string
  mark: string
  note: string
  outside: boolean
  uncertain: boolean
  exitRequested?: number
  trace: { at: number; state: string; reason: string }[]
}
type Batch = {
  id: string
  mode: string
  created: number
  scanning: boolean
  paused: boolean
  heartbeat: number
  synced: number
  offset: number
  markets: Record<string, Market>
  plans: Plan[]
  cash: string
  equity: string
  reserved: string
  available: string
  drawdown: string
  reports: { id: string; created: number; symbol: string; start: number; end: number }[]
}
const props = defineProps<{ page: number; initial: string; market: string }>()
const emit = defineEmits<{ navigate: [number]; consumed: [] }>()
const titles = ['策略监控', '交易计划与审批', '模拟交易单']
const states: Record<string, string> = {
  WATCHING: '观察中',
  WAIT_PULLBACK: '等待回踩',
  WAIT_TRIGGER: '等待确认',
  BLOCKED: '已拦截',
  PENDING: '待审批',
  APPROVED: '待成交',
  EXPIRED: '已失效',
  REJECTED: '已拒绝',
  OPEN: '持仓中',
  CLOSED: '已平仓',
}
const labels: Record<string, string> = {
  direction: '方向',
  structure: '结构',
  position: '位置',
  trigger: '确认',
  macd: 'MACD',
  netR: '净 R',
}
const reasons: Record<string, string> = {
  EVENT_WINDOW: '手工事件禁入时段',
  PAUSED: '已暂停新增',
  POSITION_UNCERTAIN: '持仓路径不确定',
  DUPLICATE_POSITION: '已有同标的敞口',
  NET_R_BELOW_2: '预计净盈亏比低于 2',
  PRICE_OUT_OF_RANGE: '价格超过追价边界',
  TIMEOUT: '超出 15 分钟有效期',
  MISSED_SCAN: '漏扫，仅留档',
  RISK_BUDGET: '风险或数量不足',
  WAIT_PRICE_RETURN: '等待价格回到区间',
  OUTSIDE_SESSION: '已过开仓截止时间',
  STALE_QUOTE: '无可信新报价',
  QUOTE_GAP: '报价中断',
  ACCOUNT_LIMIT: '账户风控限制',
  DATA_UNAVAILABLE: '合约数据不可用',
  STOP_GAP: '止损或跳空',
  TARGET: '止盈',
  STOP: '止损',
  AMBIGUOUS_BAR: '同根双触发，先止损',
  OPEN_OUT_OF_RANGE: '开盘价不在区间',
  STRUCTURE_OR_PRICE_INVALID: '结构或价格失效',
  MANUAL_EXIT: '人工退出',
}
const reason = (key: string) => reasons[key] || key
const config = ref<Config>({ cost: 10, funding: 0, fixed: 0, cutoff: 23, delay: 3 })
const strategies = [
  ['trend', '趋势跟随', '上升趋势中，回调后重新收在快线上方'],
  ['breakout', '突破回踩', '突破前高后，回踩并收回突破位上方'],
  ['candle', 'K 线看涨吞没', '阳线实体覆盖上一根阴线实体'],
  ['macd', 'MACD 金叉', 'DIF 上穿 DEA'],
  ['EMA-ENTRY-01', 'EMA 上穿', '快线从下方上穿慢线'],
  ['ST-001', 'ST-001 多周期回调', '4h 过滤、1h 定向、15m 定位、5m 确认'],
]
const defaults = {
  strategy: 'trend',
  fastPeriod: 12,
  slowPeriod: 26,
  signalPeriod: 9,
  lookback: 20,
  retest: 5,
  stopPct: 2,
  reward: 2,
}
const entry = ref({ ...defaults })
const dialog = ref<HTMLDialogElement>()
const costDefaults = { cost: 10, funding: 0, fixed: 0, cutoff: 23, delay: 3 }
function configure(key?: string) {
  if (key) symbol.value = key
  const saved = batch.value?.markets[symbol.value]?.config
  entry.value = { ...defaults }
  if (saved) {
    const {
      strategy = 'ST-001',
      fastPeriod = 12,
      slowPeriod = 26,
      signalPeriod = 9,
      lookback = 20,
      retest = 5,
      stopPct = 2,
      reward = 2,
    } = saved
    entry.value = { strategy, fastPeriod, slowPeriod, signalPeriod, lookback, retest, stopPct, reward }
  }
  config.value = { ...costDefaults, ...saved }
  const localInput = (at?: number) => (at ? new Date(at + 28800000).toISOString().slice(0, 16) : '')
  eventStart.value = localInput(saved?.eventStart)
  eventEnd.value = localInput(saved?.eventEnd)
  dialog.value?.showModal()
}
const strategyName = (key?: string) => strategies.find((item) => item[0] === (key ?? 'ST-001'))?.[1]
const eventStart = ref(''),
  eventEnd = ref('')
const controls = computed(() => ({
  ...config.value,
  ...entry.value,
  eventStart: eventStart.value ? Date.parse(eventStart.value + '+08:00') : null,
  eventEnd: eventEnd.value ? Date.parse(eventEnd.value + '+08:00') : null,
}))
const symbols = props.market === 'coinm' ? ['BTCUSD_PERP', 'ETHUSD_PERP'] : ['BTCUSDT', 'ETHUSDT']
const symbol = ref(symbols.includes(props.initial) ? props.initial : symbols[0]),
  batch = ref<Batch>(),
  notes = ref<Record<string, string>>({})
const error = ref(''),
  busy = ref(false),
  now = ref(Date.now()),
  notice = ref('')
const notification = ref('')
const seen = new Set<string>()
function announce(s: Batch) {
  if (s.id !== 'live') return
  for (const plan of s.plans) {
    if (plan.state !== 'PENDING' || seen.has(plan.id) || plan.until <= Date.now() + (s.offset || 0)) continue
    seen.add(plan.id)
    try {
      if (localStorage.getItem(plan.id)) continue
      localStorage.setItem(plan.id, 'seen')
    } catch {}
    notification.value = plan.symbol + ' · ' + (plan.d === 1 ? '做多' : '做空') + '计划待审批'
  }
  if (!s.plans.some((p) => p.state === 'PENDING')) notification.value = ''
}
const path = '/api/system/decision/st001/' + (props.market === 'coinm' ? 'coinm/' : '')
const time = (at?: number) =>
  at ? new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const fmt = (x?: number | string | null) =>
  x == null ? '—' : Number(x).toLocaleString('zh-CN', { maximumFractionDigits: 5 })
const side = (d: number) => (d === 1 ? '多' : d === -1 ? '空' : '中性')
const current = computed(() => batch.value?.markets[symbol.value])
const pending = computed(() => batch.value?.plans.filter((p) => p.state === 'PENDING') || [])
const items = computed(
  () =>
    batch.value?.plans
      .filter((p) => props.page !== 2 || ['APPROVED', 'OPEN', 'CLOSED'].includes(p.state))
      .slice()
      .reverse() || [],
)
const closed = computed(() => batch.value?.plans.filter((p) => p.state === 'CLOSED') || [])
const winRate = computed(() =>
  closed.value.length
    ? ((100 * closed.value.filter((p) => Number(p.pnl) > 0).length) / closed.value.length).toFixed(1) + '%'
    : '—',
)
let sequence = 0,
  timer = 0
async function load() {
  const seq = ++sequence,
    id = 'live'
  try {
    const r = await fetch(path + 'status?id=' + encodeURIComponent(id), { cache: 'no-store' })
    const data = await r.json()
    if (!r.ok) throw Error(data.message)
    if (seq === sequence) {
      batch.value = data
      announce(data)
      error.value = ''
    }
  } catch (e) {
    if (seq === sequence) error.value = String(e)
  }
}
watch(
  () => props.page,
  () => {
    batch.value = undefined
    notice.value = ''
    void load()
  },
  { immediate: true },
)
onMounted(() => {
  if (props.initial) configure(props.initial)
  emit('consumed')
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (!busy.value) void load()
  }, 3000)
})
onUnmounted(() => clearInterval(timer))
async function act(action: string, body: object = {}) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    const response = await fetch(path + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, requestId: crypto.randomUUID() }),
    })
    const result = await response.json()
    if (!response.ok) throw Error(reason(result.message))
    if (action === 'bind') dialog.value?.close()
    notice.value = action === 'review' ? '审核已记录' : '已处理'
  } catch (e) {
    notice.value = String(e)
  } finally {
    busy.value = false
    await load()
  }
}
</script>

<template>
  <div class="contract">
    <header class="page-heading">
      <div>
        <h1>{{ titles[page] }}</h1>
        <p>{{ market === 'coinm' ? '币本位永续 · USD 折算' : 'U 本位永续' }} · 模拟 · 北京时间</p>
      </div>
    </header>
    <button v-if="notification && page !== 1" class="btn primary" role="status" @click="emit('navigate', 1)">
      {{ notification }} · 前往审批
    </button>
    <p v-if="error || notice || busy" class="notice warning" role="status">
      {{ error || notice || '正在校时、读取行情并核对数据…' }}
    </p>
    <section v-if="batch" class="panel">
      <div class="tools">
        <b
          >{{ batch.scanning ? '扫描开启' : '扫描暂停' }} · {{ batch.paused ? '暂停新增风险' : '允许生成计划' }}</b
        >
        <button class="btn" @click="emit('navigate', 1)">待审批 {{ pending.length }}</button>
        <button class="btn" @click="emit('navigate', 2)">
          模拟单 {{ batch.plans.filter((p) => ['OPEN', 'APPROVED'].includes(p.state)).length }}
        </button>
      </div>
      <p>
        服务心跳 {{ time(batch.heartbeat) }}　最近校时 {{ time(batch.synced) }}　时差 {{ batch.offset ?? '—' }} ms
      </p>
      <div v-for="(m, k) in batch.markets" :key="k">
        <p>
          {{ k }} · {{ m.enabled ? '已绑定' : '已停用' }}　上次成功 {{ time(m.lastSuccess) }}　下次
          {{ batch.scanning && m.enabled ? time(m.next) : '暂停' }}　漏扫 {{ time(m.missed) }}
        </p>
        <p v-if="m.error" class="bad" role="alert">
          {{ m.failedAt && now - m.failedAt >= 60000 ? '告警 · 异常超过 60 秒 · ' : '' }}{{ m.error }}
        </p>
      </div>
    </section>
    <fieldset :disabled="busy">
      <dialog ref="dialog" class="panel config-dialog" @cancel.prevent="!busy && dialog?.close()">
        <fieldset :disabled="busy">
          <div class="tools">
            <h2>配置入场策略</h2>
            <button class="btn" @click="dialog?.close()">关闭</button>
          </div>
          <p v-if="notice" role="status">{{ notice }}</p>
          <div class="choices">
            <button
              v-for="[id, name, description] in strategies"
              :key="id"
              class="btn"
              :class="{ primary: entry.strategy === id }"
              :aria-pressed="entry.strategy === id"
              @click="entry.strategy = id"
            >
              <b>{{ name }}</b><small>{{ description }}</small>
            </button>
          </div>
          <div class="tools">
            <label
              >标的<select v-model="symbol">
                <option v-for="k in symbols" :key="k">{{ k }}</option>
              </select></label
            >
            <template v-if="['trend', 'macd', 'EMA-ENTRY-01'].includes(entry.strategy)">
              <label>快线周期<input type="number" v-model.number="entry.fastPeriod" min="2" max="30" /></label>
              <label>慢线周期<input type="number" v-model.number="entry.slowPeriod" min="3" max="60" /></label>
              <label v-if="entry.strategy === 'macd'"
                >信号周期<input type="number" v-model.number="entry.signalPeriod" min="2" max="20"
              /></label>
            </template>
            <template v-if="entry.strategy === 'breakout'">
              <label>前高周期<input type="number" v-model.number="entry.lookback" min="3" max="60" /></label>
              <label>回踩期限（根）<input type="number" v-model.number="entry.retest" min="1" max="12" /></label>
            </template>
            <template v-if="entry.strategy !== 'ST-001'">
              <label
                >止损 %<input type="number" v-model.number="entry.stopPct" min=".2" max="10" step=".1"
              /></label>
              <label>目标 R<input type="number" v-model.number="entry.reward" min="1" max="5" step=".1" /></label>
            </template>
            <label>扫描延迟（秒）<input type="number" v-model.number="config.delay" min="1" max="30" /></label>
            <label
              >截止开仓（北京时间）<input type="number" v-model.number="config.cutoff" min="1" max="24"
            /></label>
            <label
              >往返手续费与滑点（基点）<input type="number" v-model.number="config.cost" min="0" max="200"
            /></label>
            <label
              >固定往返成本（每单位）<input type="number" v-model.number="config.fixed" min="0" max="10000"
            /></label>
            <label>事件禁入开始<input type="datetime-local" v-model="eventStart" /></label>
            <label>事件禁入结束<input type="datetime-local" v-model="eventEnd" /></label>
            <label
              >预计资金费（基点）<input type="number" v-model.number="config.funding" min="0" max="200"
            /></label>
          </div>
          <p>请先关注对应市场的标的。保存配置后开始监控，每个标的启用一个策略。</p>
          <div class="tools">
            <button
              class="btn primary"
              @click="act('bind', { ...controls, symbol, enabled: true, replace: !!current?.enabled })"
            >
              保存并启用
            </button>
            <button v-if="current?.enabled" class="btn" @click="act('bind', { symbol, enabled: false })">
              停用策略
            </button>
          </div>
        </fieldset>
      </dialog>
      <template v-if="page === 0 && batch">
        <section class="panel">
          <div class="tools">
            <button class="btn" @click="act('pause', { scope: 'scanning', value: !batch.scanning })">
              {{ batch.scanning ? '暂停扫描' : '恢复扫描' }}
            </button>
            <button class="btn" @click="act('pause', { scope: 'paused', value: !batch.paused })">
              {{ batch.paused ? '恢复新增风险' : '暂停新增风险' }}
            </button>
            <button class="btn" @click="act('scan')">检查到期任务</button
            ><button class="btn primary" @click="configure()">配置策略</button>
          </div>
          <p>任一暂停开关都会撤销未成交计划，持仓退出仍继续跟踪。</p>
        </section>
        <section class="panel table-scroll">
          <table>
            <thead>
              <tr>
                <th>标的</th>
                <th>入场策略</th>
                <th>状态</th>
                <th>最新报价</th>
                <th>监控结果</th>
                <th>最近扫描</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(m, k) in batch.markets" :key="k">
                <td>{{ k }}</td>
                <td>{{ strategyName(m.config.strategy) }}</td>
                <td>{{ m.enabled ? (m.error ? '异常' : states[m.view.state] || m.view.state) : '已停用' }}</td>
                <td>
                  {{ m.price }}<small>{{ time(m.quoteAt) }}</small>
                </td>
                <td>
                  {{ m.error || reason(m.view.reason) }}
                  <span v-if="m.view.score != null">· {{ m.view.score }} / 10</span>
                </td>
                <td>{{ time(m.lastSuccess) }}</td>
                <td><button class="btn" @click="configure(k)">配置</button></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!Object.keys(batch.markets).length">暂无策略。点击配置策略添加监控。</p>
        </section>
      </template>
      <section v-if="page >= 1 && batch" class="panel">
        <div class="tools">
          <b>权益 {{ fmt(batch.equity) }} U</b><span>已实现 {{ fmt(+batch.cash - 1000) }} U</span
          ><span>已占风险 {{ fmt(batch.reserved) }} U</span><span>剩余预算 {{ fmt(batch.available) }} U</span
          ><span>最大回撤 {{ fmt(+batch.drawdown * 100) }}%</span
          ><span>平仓 {{ closed.length }} 笔 · 胜率 {{ winRate }}</span>
        </div>
        <p v-if="!items.length">暂无记录</p>
        <article v-for="p in items" :key="p.id">
          <h2>
            {{ p.symbol }} · {{ strategyName(p.config?.strategy) }} · {{ side(p.d) }} · {{ states[p.state] }}
            <span v-if="p.evidence.score != null">· {{ p.evidence.score }} / 10</span>
          </h2>
          <p>{{ time(p.signal) }}　{{ reason(p.reason) }}　{{ p.uncertain ? '行情中断，持仓路径待核对' : '' }}</p>
          <p>
            入场 {{ fmt(p.min) }} ～ {{ fmt(p.max) }}　止损 {{ fmt(p.stop) }}　目标 {{ fmt(p.target) }}　数量
            {{ fmt(p.qty) }}　预计风险 {{ fmt(p.risk) }} U　净 R {{ fmt(p.netR) }}　预计净利 {{ fmt(p.profit) }} U
          </p>
          <details>
            <summary>信号依据与审核轨迹</summary>
            <div class="tools">
              <span v-for="(value, key) in p.evidence.parts" :key="key"
                >{{ labels[key] }} {{ value ?? '待计算' }}</span
              >
            </div>
            <p>
              冻结 ATR {{ fmt(p.evidence.zone?.atr) }} · 触区 {{ time(p.evidence.zone?.touch) }} · 量比
              {{ fmt(p.evidence.volumeRatio) }} · 备注 {{ p.note || '—' }}
            </p>
            <p v-for="e in p.trace" :key="e.at + e.state">
              {{ time(e.at) }}　{{ states[e.state] }} · {{ reason(e.reason) }}
            </p>
          </details>
          <button
            v-if="page === 1 && p.recheckable"
            class="btn"
            @click="act('review', { decision: 'recheck', planId: p.id, revision: p.revision })"
          >
            按原期限重新检查
          </button>
          <div v-if="page === 1 && p.state === 'PENDING'" class="tools">
            <span
              >截止 {{ time(p.until) }} · 剩余
              {{ Math.max(0, Math.ceil((p.until - now - (batch.offset || 0)) / 1000)) }} 秒</span
            >
            <input v-model="notes[p.id]" placeholder="审批备注" maxlength="300" />
            <button
              v-for="d in ['approve', 'reject']"
              :key="d"
              class="btn"
              :class="{ primary: d === 'approve' }"
              :disabled="d === 'approve' && (p.outside || !!error || now + (batch.offset || 0) >= p.until)"
              @click="act('review', { planId: p.id, revision: p.revision, decision: d, note: notes[p.id] })"
            >
              {{ d === 'reject' ? '拒绝' : p.outside ? '等待价格回区' : '复核并批准模拟' }}
            </button>
          </div>
          <p v-if="p.entry">入场 {{ time(p.openedAt) }} · {{ p.entry }}　往返成本 {{ fmt(p.cost) }} U</p>
          <div v-if="p.state === 'OPEN'" class="tools">
            <span>估值 {{ p.mark }}　浮盈亏 {{ fmt(p.floating) }} U</span
            ><button
              v-if="page === 2"
              class="btn"
              :disabled="!!p.exitRequested"
              @click="act('exit', { planId: p.id, revision: p.revision })"
            >
              下次报价全平
            </button>
          </div>
          <p v-if="p.state === 'CLOSED'">
            平仓 {{ time(p.closedAt) }} · {{ p.exit }}　净盈亏 {{ fmt(p.pnl) }} U　实际 R {{ fmt(p.actualR) }}
          </p>
        </article>
      </section>
    </fieldset>
  </div>
</template>
<style scoped>
.config-dialog {
  width: min(980px, 94vw);
  max-height: 88vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 14px;
}
.config-dialog::backdrop {
  background: #142a2480;
}
.choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.choices button {
  text-align: left;
  display: block;
  white-space: normal;
  padding: 14px;
}
small {
  display: block;
  margin-top: 6px;
}
td,
th {
  text-align: left;
  padding: 12px;
}
table {
  width: 100%;
  border-collapse: collapse;
}
tr {
  border-bottom: 1px solid var(--line);
}

.contract,
fieldset {
  display: grid;
  gap: 16px;
  border: 0;
  min-width: 0;
  padding: 0;
  margin: 0;
}
.panel {
  padding: 22px;
  min-width: 0;
}
.tools,
.flow {
  display: flex;
  gap: 14px;
  align-items: center;
  flex-wrap: wrap;
  margin: 14px 0;
}
.flow div {
  background: #e9f3ef;
  color: var(--green);
  border-radius: 10px;
  padding: 16px;
  flex: 1 1 155px;
  font-weight: 600;
}
h2 {
  font-size: 17px;
  margin: 14px 0;
}
p,
summary,
.tools {
  font-size: 14px;
  line-height: 1.8;
  overflow-wrap: anywhere;
  color: var(--muted);
}
label {
  display: grid;
  gap: 4px;
}
input,
select {
  padding: 9px;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: 8px;
}
article {
  border-top: 1px solid var(--line);
  margin: 18px 0;
}
summary {
  cursor: pointer;
  color: var(--green);
}
.bad {
  color: #a33921;
}
</style>
