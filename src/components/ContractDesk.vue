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
type Config = { cost: number; funding: number; fixed: number; cutoff: number; delay: number }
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
const props = defineProps<{ page: number; initial: string }>()
const emit = defineEmits<{ navigate: [number]; consumed: [] }>()
const titles = ['策略监控', '策略配置', '交易计划与审批', '模拟交易单', '回测复盘']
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
const eventStart = ref(''),
  eventEnd = ref('')
const controls = computed(() => ({
  ...config.value,
  eventStart: eventStart.value ? Date.parse(eventStart.value + '+08:00') : null,
  eventEnd: eventEnd.value ? Date.parse(eventEnd.value + '+08:00') : null,
}))
const symbol = ref(props.initial || 'BTCUSDT'),
  days = ref(30),
  batch = ref<Batch>(),
  selected = ref('live'),
  notes = ref<Record<string, string>>({})
const sample = ref('')
watch(symbol, () => (sample.value = ''))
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
    notification.value = plan.symbol + ' · ST-001 ' + (plan.d === 1 ? '做多' : '做空') + '计划待审批'
  }
  if (!s.plans.some((p) => p.state === 'PENDING')) notification.value = ''
}
const path = '/api/system/decision/st001/'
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
      .filter((p) => props.page !== 3 || ['APPROVED', 'OPEN', 'CLOSED'].includes(p.state))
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
    id = props.page === 4 ? selected.value : 'live'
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
  emit('consumed')
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (!busy.value && (props.page !== 4 || selected.value === 'live')) void load()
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
    if (action === 'replay') {
      selected.value = result.runId
      emit('navigate', 4)
    } else notice.value = action === 'review' ? '审核已记录，请查看模拟交易单。' : '已处理'
  } catch (e) {
    notice.value = String(e)
  } finally {
    busy.value = false
    await load()
  }
}
async function download() {
  try {
    const r = await fetch(path + 'export?id=' + encodeURIComponent(selected.value), { cache: 'no-store' })
    if (!r.ok) throw Error((await r.json()).message)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await r.blob())
    a.download = 'ST-001-' + selected.value + '-' + Date.now() + '.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  } catch (e) {
    notice.value = String(e)
  }
}
</script>

<template>
  <div class="contract">
    <header class="page-heading">
      <div>
        <h1>{{ titles[page] }}</h1>
        <p>ST-001 · U 本位永续 · 日内趋势回调 · 仅模拟 · 北京时间</p>
      </div>
    </header>
    <button v-if="notification && page !== 2" class="btn primary" role="status" @click="emit('navigate', 2)">
      {{ notification }} · 前往审批
    </button>
    <p v-if="error || notice || busy" class="notice warning" role="status">
      {{ error || notice || '正在校时、读取行情并核对数据…' }}
    </p>
    <section v-if="page !== 4 && batch" class="panel">
      <div class="tools">
        <b
          >{{ batch.scanning ? '扫描开启' : '扫描暂停' }} · {{ batch.paused ? '暂停新增风险' : '允许生成计划' }}</b
        >
        <button class="btn" @click="emit('navigate', 2)">待审批 {{ pending.length }}</button>
        <button class="btn" @click="emit('navigate', 3)">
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
      <section v-if="page === 1" class="panel">
        <h2>趋势回调 · 多空双向</h2>
        <div class="flow">
          <div
            v-for="item in ['4h 过滤反向趋势', '1h EMA20 / 50 定向', '15m 结构与 ATR 定位', '5m 触区后确认']"
            :key="item"
          >
            {{ item }}
          </div>
        </div>
        <p>
          日线只记录背景。确认后按最近结构目标测算，预计净 R 至少为 2。等待最长 6 根，审批有效期 15
          分钟，成交后按原止损或目标全平。
        </p>
        <p>
          请先在市场行情的 U 本位页添加自选。启用时校验合约规格和各周期 250 根闭线。仅现货可用时请切换至现货策略。
        </p>
        <div class="tools">
          <label
            >合约<select v-model="symbol">
              <option>BTCUSDT</option>
              <option>ETHUSDT</option>
            </select></label
          >
          <label>扫描延迟（秒）<input type="number" min="1" max="30" v-model.number="config.delay" /></label>
          <label>截止开仓（时）<input type="number" min="1" max="24" v-model.number="config.cutoff" /></label>
        </div>
        <div class="tools">
          <label>事件禁入开始（可选，北京时间）<input type="datetime-local" v-model="eventStart" /></label
          ><label>禁入结束<input type="datetime-local" v-model="eventEnd" /></label>
        </div>
        <h2>模拟成本与风险</h2>
        <p>
          初始权益 1000 U，单笔 0.5%，组合 1%，日损 2%，每日最多 3 笔。固定成本大于零时覆盖两个费率项。1 基点 =
          0.01%。
        </p>
        <div class="tools">
          <label
            >往返手续费及滑点（基点）<input type="number" v-model.number="config.cost" min="0" max="200"
          /></label>
          <label
            >预计不利资金费（基点）<input type="number" min="0" max="200" v-model.number="config.funding"
          /></label>
          <label>固定往返成本（U / 单位）<input type="number" min="0" v-model.number="config.fixed" /></label>
        </div>
        <p v-if="current?.enabled">
          已冻结参数 · 延迟 {{ current.config.delay }} 秒 · 截止 {{ current.config.cutoff }} 时 · 费率
          {{ current.config.cost }} + {{ current.config.funding }} 基点 · 固定
          {{ current.config.fixed }} U。表单更改仅用于新回测或下次启用。
        </p>
        <div class="tools">
          <button
            v-if="!current?.enabled"
            class="btn primary"
            @click="act('bind', { ...controls, symbol, enabled: true })"
          >
            校验并启用
          </button>
          <button v-else class="btn" @click="act('bind', { symbol, enabled: false })">停用并撤销未成交计划</button>
          <button class="btn" @click="emit('navigate', 0)">策略监控</button>
          <select v-model="sample" aria-label="回测数据来源">
            <option value="">在线获取合约 K 线</option>
            <option
              v-for="r in batch?.reports.filter((r) => r.id !== 'live' && r.symbol === symbol)"
              :key="r.id"
              :value="r.id"
            >
              本地样本 {{ time(r.start) }} 至 {{ time(r.end) }} · {{ r.id.slice(0, 6) }}
            </option>
          </select>
          <select v-if="!sample" v-model="days" aria-label="回测范围">
            <option v-for="n in [7, 30, 60]" :key="n" :value="n">近 {{ n }} 天</option>
          </select>
          <button class="btn" @click="act('replay', { ...controls, symbol, days, sample })">历史回测</button>
        </div>
      </section>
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
            ><button class="btn primary" @click="emit('navigate', 1)">配置策略</button>
          </div>
          <p>任一暂停开关都会撤销未成交计划，持仓退出仍继续跟踪。</p>
        </section>
        <section v-for="(m, k) in batch.markets" :key="k" class="panel">
          <p>最近报价 {{ m.price }}　{{ time(m.quoteAt) }}</p>
          <h2>{{ k }} · {{ states[m.view.state] }} · {{ m.view.score }} / 10</h2>
          <p>
            {{ reason(m.view.reason) }}　距离 {{ fmt(m.view.distance) }}　剩余 {{ m.view.remaining ?? '—' }} 根
          </p>
          <p>
            日线 {{ side(m.view.day) }}　4h {{ side(m.view.env) }}　1h {{ side(m.view.d) }}　量比
            {{ fmt(m.view.volumeRatio) }}
          </p>
          <p v-if="m.view.zone">
            区域 {{ fmt(m.view.zone.low) }} ～ {{ fmt(m.view.zone.high) }} · ATR {{ fmt(m.view.zone.atr) }} · 触区
            {{ time(m.view.zone.touch) }}
          </p>
          <div class="tools">
            <span v-for="(value, key) in m.view.parts" :key="key">{{ labels[key] }} {{ value ?? '待计算' }}</span>
          </div>
          <p v-for="(at, key) in m.view.times" :key="key">{{ key }} 最近闭线 {{ time(at) }}</p>
        </section></template
      >
      <section v-if="page === 4" class="panel">
        <div class="tools">
          <select v-model="selected" @change="load" aria-label="选择批次">
            <option v-for="r in batch?.reports" :key="r.id" :value="r.id">
              {{ r.id === 'live' ? '实时模拟' : r.symbol + ' · 历史回测 ' + r.id.slice(0, 6) }} ·
              {{ time(r.created) }}
            </option>
          </select>
          <button class="btn primary" @click="download">导出复盘 CSV</button
          ><button class="btn" @click="emit('navigate', 1)">新建回测</button>
        </div>
        <p>
          历史回测假设下一根开盘入场，双触发按先止损。人工审批仅适用于实时模拟。导出包含信号证据、拦截原因、参数、审批和盈亏。
        </p>
      </section>
      <section v-if="page >= 2 && batch" class="panel">
        <div class="tools">
          <b>权益 {{ fmt(batch.equity) }} U</b><span>已实现 {{ fmt(+batch.cash - 1000) }} U</span
          ><span>已占风险 {{ fmt(batch.reserved) }} U</span><span>剩余预算 {{ fmt(batch.available) }} U</span
          ><span>最大回撤 {{ fmt(+batch.drawdown * 100) }}%</span
          ><span>平仓 {{ closed.length }} 笔 · 胜率 {{ winRate }}</span>
        </div>
        <p v-if="!items.length">暂无记录</p>
        <article v-for="p in items" :key="p.id">
          <h2>{{ p.symbol }} · {{ side(p.d) }} · {{ states[p.state] }} · {{ p.evidence.score }} / 10</h2>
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
            v-if="page === 2 && p.recheckable"
            class="btn"
            @click="act('review', { decision: 'recheck', planId: p.id, revision: p.revision })"
          >
            按原期限重新检查
          </button>
          <div v-if="page === 2 && p.state === 'PENDING'" class="tools">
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
              v-if="page === 3"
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
