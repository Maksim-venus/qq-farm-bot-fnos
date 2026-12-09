<script setup lang="ts">
/**
 * [fnos-fork] 云端作物/种子/物品对照数据状态（2026-12-09）：显示数据版本和最后同步时间。
 * 后端每 6 小时检查一次云端，有新数据才缓存到本机；这里只读状态，点「立即检查」触发一次。
 */
import type { FnosGameDataStatus } from '@/utils/fnos-game-data'
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import { fnosGameDataStatusLine } from '@/utils/fnos-game-data'

const status = ref<FnosGameDataStatus | null>(null)
const busy = ref(false)
const line = computed(() => fnosGameDataStatusLine(status.value))
const error = computed(() => String(status.value?.lastError || ''))
const authFailed = computed(() => !!status.value?.authFailed)

async function load() {
  try {
    const res = await api.get('/api/fnos/game-data', { skipErrorToast: true } as any)
    if (res.data?.ok)
      status.value = res.data.data
  }
  catch {
    // 状态读不到不影响其它设置
  }
}

async function syncNow() {
  if (busy.value)
    return
  busy.value = true
  try {
    const res = await api.post('/api/fnos/game-data/sync', {}, { skipErrorToast: true, timeout: 120000 } as any)
    if (res.data?.data)
      status.value = res.data.data
  }
  catch {
    await load()
  }
  finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <p class="fnos-game-data text-xs" :class="authFailed ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'" data-testid="fnos-game-data-status">
    <span class="i-carbon-data-base mr-1 align-[-2px]" aria-hidden="true" />
    <span>{{ line }}</span>
    <button type="button" class="ml-2 text-sky-600 dark:text-sky-400 hover:underline disabled:opacity-50" :disabled="busy" @click="syncNow">
      {{ busy ? '检查中…' : '立即检查' }}
    </button>
    <span v-if="error && !status?.noToken && !authFailed" class="ml-2 text-amber-600 dark:text-amber-400" :title="error">（上次检查失败，使用本机缓存）</span>
  </p>
</template>
