import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

test('设置读取时回显放兔子好友名单', () => {
  const store = read('stores/setting.ts')
  assert.match(store, /friendRabbitTargetGids: Array\.isArray\(data\.friendRabbitTargetGids\)/)
  assert.match(store, /'friendRabbitTargetGids',/)
})

test('放兔子好友列表把已勾选的排在最前', () => {
  const form = read('components/settings/AutomationSettingsForm.vue')
  const start = form.indexOf('const rabbitFriendOptions = computed(')
  const block = form.slice(start, form.indexOf('function rabbitHeaders', start))
  assert.match(block, /list\.filter\(item => selected\.has\(item\.gid\)\), \.\.\.list\.filter\(item => !selected\.has\(item\.gid\)\)/)
})
