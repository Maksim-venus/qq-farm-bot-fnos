import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('农场自动控制提供川蜀纪行开关，默认开启，说明不含 fork', () => {
  const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
  const form = read('components/settings/AutomationSettingsForm.vue')
  const store = read('stores/setting.ts')
  const page = read('views/Settings.vue')
  assert.match(form, /data-testid="travel-auto"/)
  assert.match(form, /settings\.travelAuto/)
  assert.match(form, /自动领取初始道具和通行证奖励，并在宠物空闲时放置食物与玩具出发旅行。/)
  const start = form.indexOf('data-testid="travel-auto"')
  const section = form.slice(start, form.indexOf('</section>', start))
  assert.doesNotMatch(section, /fork/i)
  assert.match(store, /travelAuto: true/)
  assert.match(store, /'travelAuto'/)
  assert.match(page, /travelAuto: true/)
})
