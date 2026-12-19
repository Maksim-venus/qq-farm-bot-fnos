import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('川蜀纪行开关在「设置 → 活动设置」，默认开启；自动控制里不再有', () => {
  const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
  const activity = read('components/settings/FnosForkSettings.vue')
  const form = read('components/settings/AutomationSettingsForm.vue')
  const store = read('stores/setting.ts')
  const page = read('views/Settings.vue')
  assert.match(activity, /data-testid="travel-auto"/)
  assert.match(activity, /v-model="travelAuto" label="川蜀纪行自动控制"/)
  assert.doesNotMatch(form, /data-testid="travel-auto"/)
  assert.match(store, /travelAuto: true/)
  assert.match(page, /delete payload\.travelAuto/)
})

test('川蜀纪行在活动目录里已适配，可打开详情页', () => {
  const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
  const registry = read('components/activity/gameplays/index.ts')
  const store = read('stores/activity-center.ts')
  const center = read('views/ActivityCenter.vue')
  const detail = read('views/activity-center/ChuanshuActivityPage.vue')
  assert.match(registry, /chuanshu: \{ key: 'chuanshu'/)
  assert.match(registry, /'2026122500', '2026122501'/)
  assert.match(registry, /name\.includes\('川蜀纪行'\)/)
  assert.match(store, /gameplayKey === 'chuanshu'/)
  assert.match(center, /<ChuanshuActivityPage v-else-if="selectedActivity === 'chuanshu'"/)
  assert.doesNotMatch(detail, /等待适配/)
})
