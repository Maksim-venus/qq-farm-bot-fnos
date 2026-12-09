<script setup lang="ts" generic="T extends { id?: any }">
import { computed } from 'vue'
import { fnosLandGridSlots, fnosLockedLandPlaceholder } from '@/utils/fnos-land-grid'

/**
 * [fnos-fork] 土地详情的 6 列 × 4 行方块网格（自己农场、小号、好友农场共用）。
 * 列优先从右往左：最右列 1-4，最左列 21-24；窄屏整体缩小，不换列。
 * 默认插槽拿到 { land, placeholder }：placeholder 为 true 表示没有这块地的数据，按未解锁占位。
 */
const props = defineProps<{
  lands: readonly T[] | null | undefined
  selecting?: boolean
}>()

defineSlots<{
  default: (scope: { land: any, placeholder: boolean }) => any
}>()

const slots = computed(() => fnosLandGridSlots(props.lands).map(slot => ({
  id: slot.id,
  placeholder: !slot.land,
  land: slot.land ?? fnosLockedLandPlaceholder(slot.id),
})))
</script>

<template>
  <div class="fnos-land-grid-wrap">
    <div class="fnos-land-grid" :class="{ 'is-selecting': selecting }">
      <template v-for="slot in slots" :key="slot.id">
        <slot :land="slot.land" :placeholder="slot.placeholder" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.fnos-land-grid-wrap {
  container: fnos-land-grid / inline-size;
}
.fnos-land-grid {
  display: grid;
  --fnos-land-gap: 10px;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: var(--fnos-land-gap);
}
@container fnos-land-grid (max-width: 760px) {
  .fnos-land-grid {
    --fnos-land-gap: 6px;
  }
}
@container fnos-land-grid (max-width: 520px) {
  .fnos-land-grid {
    --fnos-land-gap: 3px;
  }
}
</style>
