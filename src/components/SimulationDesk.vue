<script setup lang="ts">
import { computed, watch, onMounted, onUnmounted, ref } from 'vue'
import { strategies, defaults, ticker, timeframe, biasLabel } from './entryStrategies'
import EntryFields from './EntryFields.vue'
import './styles/entry-dialog.css'
type Params = typeof defaults
const params = ref({ ...defaults })
const nameOf = (key?: string) => strategies.find((t) => t[0] === (key || 'EMA-ENTRY-01'))?.[1]
type Levels = { price: number; atr: number; support?: number; resistance?: number }
type Plan = {
  pricing?: Levels & { anchor: number; rule: string }
  approvalWait?: string
  d?: number
  reviewNote?: string
  strategyName?: string
  interval?: string
  evidence?: string
  entry?: string
  entryAt?: number
  approvedAt?: number
  exitPrice?: string
  closedAt?: number
  mark?: string
  basis?: string
  version?: number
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
type Bar = { v: string; t: number; o: string; h: string; l: string; c: string }
type Market = {
  levels?: Levels
  lastEvaluation?: number
  condition?: string
  base?: { long: number; short: number; neutral: number }
  missed?: number
  missedReason?: string
  retryAt?: number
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
  spec?: Partial<Params> & { fee: string; slip: string; version: number }
}
type Run = {
  config: Partial<Params>
  quotes: { symbol: string; at: number; price: string }[]
  versions: (Partial<Params> & {
    cutoff?: number
    exitHour?: number
    version: number
    fee: string
    slip: string
  })[]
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
    d?: number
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
const props = defineProps<{ initial: string; page: number }>()
const emit = defineEmits<{ consumed: []; plans: [] }>()
const tabs = ['策略监控', '交易计划与审批', '模拟交易单']
const dialog = ref<HTMLDialogElement>()
const symbol = ref(props.initial || 'BTCUSDT')
const live = ref<Run>()
const fee = ref('0.001'),
  slip = ref('0.0003'),
  message = ref(''),
  error = ref(''),
  busy = ref(false),
  now = ref(Date.now())
const intraday = ref(false),
  cutoff = ref(21),
  exitHour = ref(23)
const schedule = computed(() => (intraday.value ? { cutoff: cutoff.value, exitHour: exitHour.value } : {}))
const active = computed(() => Object.entries(live.value?.markets ?? {}).filter(([, m]) => m.enabled))
const notes = ref<Record<string, string>>({})
const pending = computed(() => live.value?.plans.filter((p) => p.status === '待审') ?? [])
const positions = computed(() => live.value?.plans.filter((p) => p.status === '持仓') ?? [])
const time = (t: number) =>
  t ? new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const fmt = (n: string | number, d = 4) =>
  n == null ? '—' : Number(n).toLocaleString('zh-CN', { maximumFractionDigits: d })
const ordered = computed(
  () =>
    live.value?.plans
      .slice()
      .reverse()
      .sort((a, b) => Number(b.status === '待审') - Number(a.status === '待审')) ?? [],
)
const latest = computed(() => ordered.value[0])
const history = (p: Plan) => live.value?.events.filter((e) => e.id === p.id) ?? []
const marketError = (message: string) => (/timeout|timed out/i.test(message) ? '行情请求超时' : message)
function explanation(p: Plan) {
  if (
    p.status === '待审' &&
    live.value?.markets[p.symbol] &&
    now.value - live.value.markets[p.symbol].quoteAt > 10000
  )
    return '正在等待新成交价，审批时会重新获取报价。'
  if (p.status === '待审') return p.approvalWait || '可以审批。批准后还会用下一笔新报价复核。'
  if (p.status === '已预留') return '已批准，等待下一笔有效报价，尚未成交。'
  if (p.status !== '失效') return marketError(p.reason)
  const stage = p.approvedAt ? '批准后、成交前' : '审批前'
  const raw = p.reason.match(/^价格越界 ([0-9.]+)/)?.[1]
  if (!raw) return stage + '失效，未成交。原因是' + marketError(p.reason) + '。'
  const gap =
    Number(raw) < Number(p.min)
      ? '低于下限 ' + fmt(Number(p.min) - Number(raw), 8)
      : Number(raw) > Number(p.max)
        ? '高于上限 ' + fmt(Number(raw) - Number(p.max), 8)
        : '触及退出条件或计入滑点后不符合入场要求'
  return stage + '失效，未成交。报价 ' + fmt(raw, 8) + '，' + gap + '，系统已取消这笔计划。'
}
function nextClose(m: Market) {
  const ms = ({ '15m': 900000, '1h': 3600000, '4h': 14400000, '1d': 86400000 } as Record<string, number>)[
    m.spec?.interval ?? '1h'
  ]
  return m.end + ms
}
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

watch(
  () => props.page,
  () => {
    message.value = ''
    void refresh()
  },
)
const editing = ref('')
function configure(key?: string) {
  editing.value = key ?? ''
  message.value = ''
  if (key) symbol.value = ticker(key)
  const saved = live.value?.markets[editing.value]?.spec
  loadVersion(saved ?? { ...defaults, version: 0, fee: '0.001', slip: '0.0003' })
  dialog.value?.showModal()
}
function loadVersion(v: Run['versions'][number]) {
  const {
    strategy = 'EMA-ENTRY-01',
    fastPeriod = 12,
    slowPeriod = 26,
    signalPeriod = 9,
    lookback = 20,
    retest = 5,
    stopPct = 2,
    reward = 2,
    interval = '1h',
    multi = false,
    bias = 'long',
  } = v
  params.value = {
    strategy,
    fastPeriod,
    slowPeriod,
    signalPeriod,
    lookback,
    retest,
    stopPct,
    reward,
    interval,
    multi,
    bias,
  }
  fee.value = v.fee
  slip.value = v.slip
  intraday.value = v.cutoff != null
  cutoff.value = v.cutoff ?? 21
  exitHour.value = v.exitHour ?? 23
}
async function act(action: string, body: object = {}) {
  busy.value = true
  message.value = ''
  try {
    const r = await api(action, body)
    if (action === 'bindings') dialog.value?.close()
    message.value = r.scanned === false ? '没有可扫描的绑定或任务正在运行' : '已处理'
  } catch (e) {
    message.value = String(e)
  } finally {
    await refresh()
    busy.value = false
  }
}
async function download() {
  if (!live.value) return
  const id = live.value.id
  try {
    const response = await fetch(
      '/api/system/decision/v2/status?format=csv&runId=' + encodeURIComponent(id),
      {
        cache: 'no-store',
      },
    )
    if (!response.ok) throw Error((await response.json()).message)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(await response.blob())
    a.download = '交易复盘-' + id + '-' + Date.now() + '.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  } catch (e) {
    message.value = String(e)
  }
}
let timer: number
onMounted(() => {
  const initial = props.initial
  emit('consumed')
  void refresh().then(() => {
    if (initial) configure()
  })
  timer = window.setInterval(() => {
    now.value = Date.now()
    if (!busy.value) void refresh()
  }, 3000)
})
onUnmounted(() => clearInterval(timer))
</script>

<template>
  <div class="sim">
    <header class="page-heading">
      <div>
        <h1>{{ tabs[page] }}</h1>
        <p>现货行情 · 模拟空头按 1 倍资金占用，不借币、不计借币利息 · 北京时间</p>
      </div>
    </header>
    <p v-if="error || message" role="status" class="notice warning">{{ error || message }}</p>
    <fieldset :disabled="busy">
      <div class="tools notice" v-if="page !== 1 && latest" role="status" aria-live="polite">
        <b
          >{{ pending.length ? pending.length + ' 条待审' : '最近计划' }} · {{ ticker(latest.symbol) }} ·
          {{ latest.strategyName }} · {{ latest.status }}</b
        >
        <span>{{ explanation(latest) }}</span>
        <button class="btn primary" @click="emit('plans')">
          {{ pending.length ? '前往审批' : '查看详情' }}
        </button>
      </div>
      <template v-if="page === 0">
        <section class="panel">
          <div class="tools">
            <h2>{{ live?.paused ? '已暂停新增' : '现货策略监控' }}</h2>
            <button class="btn" @click="act('scan')">立即扫描</button>
            <button class="btn primary" @click="configure()">添加策略</button>
          </div>
          <p>
            收盘时判断信号。支撑和压力取最近 100 根内未被再次触及的确认低点和高点。ATR14
            表示最近的波动幅度。审批和成交都需要 10 秒内的成交价。
          </p>
          <div class="table-scroll">
            <table class="monitor-grid">
              <thead>
                <tr>
                  <th>标的</th>
                  <th>入场策略</th>
                  <th>最新报价</th>
                  <th>监控结果</th>
                  <th>最近收盘</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="[k, m] in active" :key="k">
                  <td>{{ ticker(k) }}</td>
                  <td>
                    {{ nameOf(m.spec?.strategy) }} · {{ timeframe(m.spec) }} · {{ biasLabel(m.spec) }} · v{{
                      m.spec?.version
                    }}
                  </td>
                  <td>
                    {{ m.price ? fmt(m.price, 8) : '—' }}
                    <p>{{ time(m.quoteAt) }}</p>
                    <p v-if="m.quoteAt" :class="{ warn: now - m.quoteAt > 10000 }">
                      {{ Math.max(0, Math.floor((now - m.quoteAt) / 1000)) }} 秒前成交 ·
                      {{ now - m.quoteAt > 10000 ? '等待更新' : '10 秒内' }}
                    </p>
                  </td>
                  <td>
                    <p v-if="m.error" class="warn">
                      {{ marketError(m.error) }} · 暂停新增，{{
                        m.retryAt && m.retryAt > now ? '下次重试 ' + time(m.retryAt) : '等待重试'
                      }}
                    </p>
                    {{ m.error ? '上次判断 · ' : '' }}{{ m.condition || '等待下一根收盘' }}
                    <p v-if="m.uncertain">持仓期间行情中断，暂停新增。</p>
                    <p v-if="m.levels">
                      收盘 {{ fmt(m.levels.price, 8) }} · ATR14 {{ fmt(m.levels.atr) }}<br />支撑
                      {{ m.levels.support ?? '暂无' }} · 压力 {{ m.levels.resistance ?? '暂无' }}
                    </p>
                    <details v-if="m.missed">
                      <summary>历史漏扫记录</summary>
                      <p>{{ time(m.missed) }} · {{ m.missedReason }}。此记录不代表当前报价状态。</p>
                    </details>
                  </td>
                  <td>
                    {{ time(m.end) }}
                    <p v-if="m.lastEvaluation">最近判断 {{ time(m.lastEvaluation) }}</p>
                    <p>{{ nextClose(m) <= now ? '等待补线' : '下次收盘' }} {{ time(nextClose(m)) }}</p>
                  </td>
                  <td>
                    <button class="btn" @click="configure(k)">查看配置</button>
                    <button
                      class="btn"
                      @click="
                        act('bindings', {
                          symbol: ticker(k),
                          independent: k.includes(':'),
                          strategy: m.spec?.strategy,
                          interval: m.spec?.interval,
                          enabled: false,
                        })
                      "
                    >
                      停用
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="!active.length">暂无策略。请先关注现货交易对，再点击「添加策略」。</p>
        </section>
        <dialog
          class="panel entry-dialog"
          ref="dialog"
          aria-label="配置现货入场策略"
          @cancel.prevent="!busy && dialog?.close()"
        >
          <fieldset :disabled="busy">
            <div class="dialog-head">
              <h2>配置入场策略 · 现货</h2>
              <button class="btn" @click="dialog?.close()">关闭</button>
            </div>
            <div class="fields">
              <label
                >标的<select v-model="symbol" :disabled="!!editing" @change="configure()">
                  <option>BTCUSDT</option>
                  <option>ETHUSDT</option></select
                ><small>请先在现货行情中关注该交易对。</small></label
              >
            </div>
            <fieldset :disabled="!!live?.markets[editing]?.enabled">
              <EntryFields v-model="params" spot />
              <h3>持仓时段 · 北京时间</h3>
              <label><input type="checkbox" v-model="intraday" /> 日内退出（关闭时允许跨日持仓）</label>
              <div class="fields" v-if="intraday">
                <label
                  >截止开仓（时）<input type="number" min="1" max="22" v-model.number="cutoff" /><small
                    >每天从该整点起停止开仓。</small
                  ></label
                >
                <label
                  >退出时间（时）<input type="number" min="2" max="23" v-model.number="exitHour" /><small
                    >到点后按有效报价模拟退出，须晚于截止开仓时间。</small
                  ></label
                >
              </div>
            </fieldset>
            <p>
              按收盘价向交易方向最多延伸 0.1 倍 ATR14 入场，止损放在结构位外 0.5 倍
              ATR14。目标取最近有效压力或支撑，扣费后至少 2 倍风险才可待审。15 分钟内有效，审批后再等新报价。
            </p>
            <div class="dialog-actions">
              <span role="status">{{ message || error }}</span>
              <span v-if="live?.markets[editing]?.enabled">该策略已启用，如需修改请先停用。</span>
              <button
                v-else
                class="btn primary"
                :disabled="!live || !!error"
                @click="
                  act('bindings', {
                    symbol,
                    independent: true,
                    fee,
                    slip,
                    ...params,
                    ...schedule,
                    enabled: true,
                  })
                "
              >
                保存并启用
              </button>
            </div>
          </fieldset>
        </dialog></template
      >
      <section v-if="page === 1" class="panel">
        <h2>待审批 {{ pending.length }} · 共 {{ live?.plans.length ?? 0 }} 条计划</h2>
        <p>收盘后最多保留 15 分钟。报价越界、计入滑点后无法入场或行情中断都可能提前失效。失效后不再成交。</p>
        <p v-if="!ordered.length">暂无计划。请在策略监控查看下一次收盘和等待原因。</p>
        <article v-for="p in ordered" :key="p.id">
          <b
            >{{ ticker(p.symbol) }} · {{ p.d === -1 ? '模拟做空' : '模拟做多' }} ·
            {{ p.strategyName || 'EMA 上穿' }} · {{ p.interval || '1h' }} · {{ p.status }}</b
          >
          <p class="outcome" :class="{ warn: p.status === '失效' }">{{ explanation(p) }}</p>
          <p>
            信号收盘 {{ time(p.end) }}　最晚入场 {{ time(p.until) }}
            <span v-if="p.status === '失效' && history(p).length"
              >　记录失效 {{ time(history(p).at(-1)!.at) }}</span
            >
          </p>
          <p>
            触发条件 · {{ p.evidence || '未记录' }}。{{
              p.d === -1 ? '预期价格下跌，模拟卖出后低价买回获利。' : '预期价格上涨，模拟买入后高价卖出获利。'
            }}
          </p>
          <p v-if="p.pricing">
            收盘 {{ p.pricing.price }}，波动幅度 ATR14 为 {{ fmt(p.pricing.atr) }}。入场最多{{
              p.d === 1 ? '上浮' : '下浮'
            }}
            0.1 倍 ATR。止损以{{ p.pricing.rule }} {{ p.pricing.anchor }} 为基准，向{{
              p.d === 1 ? '下' : '上'
            }}留出 0.5 倍 ATR。目标取最近未触及的{{ p.d === 1 ? '压力' : '支撑' }}位。
          </p>
          <p v-if="p.status === '待审' && live?.markets[p.symbol]">
            最近成交 {{ live.markets[p.symbol].price }} · {{ time(live.markets[p.symbol].quoteAt) }} ·
            点击批准时重新核价
          </p>
          <div class="terms">
            <div>
              允许入场价（USDT）<b>{{ p.min }} ～ {{ p.max }}</b>
            </div>
            <div>
              计划数量<b>{{ p.qty || '—' }} {{ ticker(p.symbol).replace(/USDT$/, '') }}</b>
            </div>
            <div>
              止损价 / 目标价<b>{{ p.stop }} / {{ p.target }}</b>
            </div>
            <div>
              预计止损 / 目标净利（USDT）<b
                >{{ fmt(p.risk) }} / {{ p.netR ? fmt(Number(p.risk) * Number(p.netR), 2) : '—' }}</b
              >
            </div>
          </div>
          <p v-if="p.netR">
            净盈亏比 {{ fmt(p.netR) }}，即每承担 1 USDT 预计风险，达到目标时预计净赚
            {{ fmt(p.netR, 2) }} USDT。实际成交可能有偏差。
          </p>
          <details>
            <summary>查看审批记录 · 策略参数版本 {{ p.version || 1 }}</summary>
            <p v-for="(e, i) in history(p)" :key="i">
              {{ time(e.at) }} · {{ e.status }} {{ marketError(e.reason) }}
            </p>
            <p v-if="p.reviewNote">审批备注 · {{ p.reviewNote }}</p>
          </details>
          <div v-if="p.status === '待审'" class="tools">
            <input
              v-model="notes[p.id]"
              maxlength="300"
              placeholder="审批备注（可选）"
              aria-label="审批备注"
            />
            剩余 {{ Math.max(0, Math.ceil((p.until - now) / 1000)) }} 秒
            <button
              v-for="d in ['approve', 'reject']"
              :key="d"
              class="btn"
              :disabled="now >= p.until || !!error || (d === 'approve' && !!p.approvalWait)"
              @click="
                act('review', {
                  decision: d,
                  reason: notes[p.id],
                  planId: p.id,
                  accountId: 'B',
                  revision: p.revision,
                })
              "
            >
              {{ d === 'approve' ? '批准模拟' : '拒绝' }}
            </button>
          </div>
        </article>
      </section>

      <template v-if="page === 2">
        <section class="panel">
          <p v-for="(m, k) in live?.markets" :key="k">
            <span v-if="m.error || m.uncertain"
              >{{ ticker(k) }} · 估值待核对 · {{ m.error || '报价中断' }}</span
            >
          </p>
          <div class="tools">
            <h2>实时模拟 · 独立现金账户</h2>
            <button class="btn" @click="act('pause', { paused: !live?.paused })">
              {{ live?.paused ? '恢复新增' : '暂停新增' }}
            </button>
            <button class="btn" @click="download">导出 CSV</button>
          </div>
          <p>审批通过后进入待成交。报价越界或超时会取消入场，已持仓可按下一次报价模拟全平。</p>
          <article v-for="p in live?.plans.filter((x) => x.status === '已预留')" :key="p.id">
            {{ ticker(p.symbol) }} · {{ p.d === -1 ? '模拟空' : '多' }} · {{ p.strategyName }}
            {{ p.interval }} · 待成交　批准于 {{ time(p.approvedAt || 0) }}　数量 {{ p.qty }}　有效区间
            {{ p.min }}～{{ p.max }}
          </article>
          <article v-for="p in positions" :key="p.id">
            {{ ticker(p.symbol) }} · {{ p.d === -1 ? '模拟空' : '多' }} · {{ p.strategyName }}
            {{ p.interval }}　{{ p.qty }}
            <p>
              开仓 {{ p.entry }} · 最新估值 {{ p.mark }} · 浮盈亏
              {{
                fmt(
                  (p.d === -1 ? 2 * Number(p.entry) - Number(p.mark) : Number(p.mark)) * Number(p.qty) -
                    Number(p.basis),
                )
              }}
              U
            </p>
            　止损 {{ p.stop }}　目标 {{ p.target }}
            <button class="btn" :disabled="!!p.exit" @click="act('paper-exit', { positionId: p.id })">
              {{ p.exit ? '等待报价' : '下次报价模拟全平' }}
            </button>
          </article>
        </section>
        <template v-for="s in [live]" :key="s?.id">
          ><template v-if="s">
            <div class="stats">
              <div v-for="a in s.accounts" :key="a.id">
                {{ a.id }} ·
                {{
                  a.id === 'A' ? (s.mode === '实时' ? '旧自动账户 · 只退出' : '回测对照') : '人工审批'
                }}　净值 (U)<strong>{{ fmt(a.equity) }}</strong>
                <p>
                  已平仓
                  {{ s.plans.filter((p) => p.account === a.id && p.status === '已平').length }} 笔　盈利
                  {{ s.plans.filter((p) => p.account === a.id && Number(p.pnl) > 0).length }} 笔　亏损
                  {{ s.plans.filter((p) => p.account === a.id && Number(p.pnl) < 0).length }} 笔
                </p>
                <p>现金 {{ fmt(a.cash) }}　冻结 {{ fmt(a.frozen) }}　持仓权益 {{ fmt(a.market) }}</p>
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
              <h2>逐笔交易结果</h2>
              <div class="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>标的 / 策略</th>
                      <th>开仓时间</th>
                      <th>买入价</th>
                      <th>卖出价</th>
                      <th>退出原因</th>
                      <th>净盈亏 U</th>
                      <th>实际 R</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="p in s.plans.filter((x) => x.status === '已平').reverse()" :key="p.id">
                      <td>
                        {{ ticker(p.symbol) }} · {{ p.d === -1 ? '模拟空' : '多' }} ·
                        {{ p.strategyName || 'EMA 上穿' }} {{ p.interval }}
                      </td>
                      <td>{{ time(p.entryAt || 0) }}</td>
                      <td>{{ p.entry }}</td>
                      <td>{{ p.exitPrice }}</td>
                      <td>{{ p.reason }}</td>
                      <td>{{ fmt(p.pnl) }}</td>
                      <td>{{ fmt(p.actualR) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-if="!s.plans.some((p) => p.status === '已平')">暂无已平仓交易</p>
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
                      <td>{{ r.d === -1 ? (r.side === '卖' ? '卖出开空' : '买回平空') : r.side }}</td>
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
          </template></template
        ></template
      >
    </fieldset>
  </div>
</template>
<style scoped>
.monitor-grid td,
.monitor-grid th {
  white-space: normal;
  overflow-wrap: anywhere;
  vertical-align: top;
}
.monitor-grid td:nth-child(4) {
  min-width: 180px;
}
.monitor-grid td:last-child {
  min-width: 110px;
}

.terms {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 14px;
  background: #f4f8f6;
  border-radius: 10px;
  padding: 16px;
  color: var(--muted);
  font-size: 13px;
}
.terms b {
  display: block;
  color: var(--ink);
  font-size: 16px;
  margin-top: 6px;
}
.outcome {
  color: var(--green);
  font-size: 15px;
  font-weight: 600;
}
.warn {
  color: #9e441c;
}
summary {
  cursor: pointer;
  font-size: 14px;
  color: var(--green);
}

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
</style>
