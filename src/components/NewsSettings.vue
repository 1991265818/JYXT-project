<script setup lang="ts">
import type { LiveNews } from '../live-news'
const props=defineProps<{live:LiveNews}>()
const feed=props.live.feed
</script>
<template>
  <header class="page-heading"><div><h1>资讯配置</h1><p>管理交易所快讯通知</p></div></header>
  <section class="panel" style="padding:24px;display:grid;gap:16px">
    <h2>通知设置</h2>
    <button class="btn" :aria-pressed="feed.desktop" @click="live.toggleDesktop">桌面通知：{{feed.desktop?'已开':'已关'}}</button>
    <button class="btn" :disabled="feed.mail == null || feed.savingMail || feed.connection !== 'live'" :aria-pressed="!!feed.mail" @click="live.toggleMail">快讯邮件：{{feed.mail == null?'未配置':feed.mail?'已开':'已关'}}</button>
    <p>邮件发送账户请在系统管理 → 邮箱配置中设置。桌面通知需要浏览器授权。</p>
    <p v-if="feed.mailFailed" class="notice warning">最近一次快讯邮件发送失败。</p>
  </section>
</template>
