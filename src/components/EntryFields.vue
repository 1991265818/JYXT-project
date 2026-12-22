<script setup lang="ts">
import { defaults, strategies } from './entryStrategies'
defineProps<{ spot?: boolean }>()
const entry = defineModel<typeof defaults>({ required: true })
</script>
<template>
  <h3>入场条件</h3>
  <div class="choices">
    <button
      v-for="[id, name, description] in strategies.filter((item) => !spot || item[0] !== 'ST-001')"
      :key="id"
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
    <h3>信号与退出 · 1 小时收盘确认</h3>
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
          >前高周期<input type="number" v-model.number="entry.lookback" min="3" max="60" /><small
            >用此前多少根小时线的最高价作为突破位。</small
          ></label
        >
        <label
          >回踩期限（根）<input type="number" v-model.number="entry.retest" min="1" max="12" /><small
            >突破后最多等待多少根小时线回踩。</small
          ></label
        >
      </template>
      <template v-if="entry.strategy !== 'ST-001'">
        <label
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
