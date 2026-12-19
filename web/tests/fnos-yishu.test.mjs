// 2026-12-09 以薯换福：飞牛增强里的「每日红薯种子自动领取」开关（默认开）与设置字段
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// This repository runs its tests with Node's built-in runner.
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

function loadModule(name) {
  const { outputText } = ts.transpileModule(read(`utils/${name}.ts`), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', outputText)(require, module, module.exports)
  return module.exports
}

test('yishuAutoClaimSeed 默认开，可关闭', () => {
  const m = loadModule('fnos-ranch')
  assert.equal(m.FNOS_RANCH_DEFAULT.yishuAutoClaimSeed, true)
  assert.equal(m.fnosNormalizeRanch({}).yishuAutoClaimSeed, true)
  assert.equal(m.fnosNormalizeRanch({ yishuAutoClaimSeed: false }).yishuAutoClaimSeed, false)
  assert.match(read('stores/setting.ts'), /yishuAutoClaimSeed: true/)
})

test('以薯换福、牧歌初启开关挪到「设置 → 活动设置」，牧场保存不再写回这两个开关', () => {
  const form = read('components/settings/AutomationSettingsForm.vue')
  const activity = read('components/settings/FnosForkSettings.vue')
  assert.doesNotMatch(form, /settings\.fnosRanch\.yishuAutoClaimSeed/)
  assert.doesNotMatch(form, /settings\.fnosRanch\.mugeAutoClaim/)
  assert.match(activity, /v-model="ranchActivity\.yishuAutoClaimSeed"/)
  assert.match(activity, /v-model="ranchActivity\.mugeAutoClaim"/)
  const saved = loadModule('fnos-ranch').fnosRanchForSave({})
  assert.equal('yishuAutoClaimSeed' in saved, false)
  assert.equal('mugeAutoClaim' in saved, false)
})
