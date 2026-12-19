<script setup lang="ts">
import { NTab } from 'naive-ui/es/tabs'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PageTabs from '@/components/PageTabs.vue'
import RanchStrategy from '@/views/RanchStrategy.vue'
import Settings from '@/views/Settings.vue'

// 统一「策略」页：子菜单「农场」「牧场」。
// 从牧场侧栏「策略」（/ranch/strategy）进入默认选「牧场」，其余默认「农场」；?tab=farm|ranch 可直接指定。
const route = useRoute()
const router = useRouter()
type StrategyTab = 'farm' | 'ranch'

const activeTab = computed<StrategyTab>(() => {
  const tab = String(route.query.tab || '')
  if (tab === 'farm' || tab === 'ranch')
    return tab
  return route.meta.gameSpace === 'ranch' ? 'ranch' : 'farm'
})

function setTab(value: string) {
  if (value !== 'farm' && value !== 'ranch')
    return
  if (String(route.query.tab || '') !== value)
    router.replace({ query: { ...route.query, tab: value } })
}
</script>

<template>
  <div class="strategy-hub page-stack">
    <PageTabs :value="activeTab" @update:value="setTab">
      <NTab name="farm">
        <span class="inline-flex items-center gap-2"><span class="i-carbon-sprout" />农场</span>
      </NTab>
      <NTab name="ranch">
        <span class="inline-flex items-center gap-2"><span class="i-fa-solid-paw" />牧场</span>
      </NTab>
    </PageTabs>
    <Settings v-if="activeTab === 'farm'" strategy-page />
    <RanchStrategy v-else />
  </div>
</template>
