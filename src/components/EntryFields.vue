<script setup lang="ts">
import { defaults, strategies } from './entryStrategies'
defineProps<{ spot?: boolean; locked?: boolean }>()
const entry = defineModel<typeof defaults>({ required: true })
</script>
<template>
  <h3>入场条件</h3>
  <div class="choices">
    <button
      v-for="[id, name, description] in strategies.filter((item) => !spot || item[0] !== 'ST-001')"
      :key="id"
      :disabled="locked && id !== entry.strategy"
      class="btn"
      :class="{ primary: entry.strategy === id }"
      :aria-pressed="entry.strategy === id"
      @click="entry.strategy = id"
    >
      <b>{{ name }}</b><small>{{ description }}</small>
    </button>
  </div>

  <p v-if="entry.strategy === 'ST-001'">
    触区时锁定结构止损和波动幅度，以最近有效的 15 分钟结构高点或低点为目标。
  </p>
  <template v-else>
    <h3>信号与退出 · {{ entry.strategy === 'breakout' ? entry.interval : '1h' }} 收盘确认</h3>
    <p v-if="entry.strategy === 'trend' && entry.multi">
      日线收于上行的 20 日均线上方，4 小时最近两组确认高低点抬高，1 小时回调后重回快线上方入场。按最近确认的 4
      小时低点止损，按风险预算定仓，浮盈后只上移止损。
    </p>
    <p v-else-if="entry.strategy === 'trend'">旧版小时线策略。停用后重新添加可切换至多周期判断。</p>
    <p v-if="entry.strategy === 'breakout'">
      收盘突破前高后，等待后续阳线触及并收回突破位。记录回踩量与前 20 根均量的比值，按突破位止损。
    </p>
    <div class="fields">
      <template v-if="['trend', 'macd', 'EMA-ENTRY-01'].includes(entry.strategy)">
        <label
          >快线周期<input type="number" v-model.number="entry.fastPeriod" min="2" max="30" /><small
            >短期 EMA 使用的小时线根数，越小越灵敏。</small
          ></label
        >
        <label
          >慢线周期<input type="number" v-model.number="entry.slowPeriod" min="3" max="60" /><small
            >长期 EMA 使用的小时线根数，须大于快线周期。</small
          ></label
        >
        <label v-if="entry.strategy === 'macd'"
          >信号周期<input type="number" v-model.number="entry.signalPeriod" min="2" max="20" /><small
            >对快慢线之差做 EMA 平滑的根数，用于计算 DEA。</small
          ></label
        >
      </template>
      <template v-if="entry.strategy === 'breakout'">
        <label
          >K 线周期<select v-model="entry.interval" :disabled="locked">
            <option value="15m">15 分钟</option>
            <option value="1h">1 小时</option>
            <option value="4h">4 小时</option>
            <option value="1d">日线</option></select
          ><small>前高、突破与回踩均按所选周期计算。</small></label
        ><label
          >前高周期（根）<input type="number" v-model.number="entry.lookback" min="3" max="60" /><small
            >用此前多少根 K 线的最高价作为突破位。</small
          ></label
        >
        <label
          >回踩期限（根）<input type="number" v-model.number="entry.retest" min="1" max="12" /><small
            >突破后最多等待多少根 K 线回踩。</small
          ></label
        >
      </template>
      <template v-if="entry.strategy !== 'ST-001'">
        <label v-if="entry.strategy !== 'breakout' && !(entry.strategy === 'trend' && entry.multi)"
          >止损 %<input type="number" v-model.number="entry.stopPct" min=".2" max="10" step=".1" /><small
            >相对信号收盘价的跌幅，填 2 表示下跌 2%。</small
          ></label
        >
        <label
          >目标 R<input type="number" v-model.number="entry.reward" min="1" max="5" step=".1" /><small
            >止盈距离是止损距离的几倍。2R 表示两倍，未扣成本。</small
          ></label
        >
      </template>
    </div></template
  >
</template>
