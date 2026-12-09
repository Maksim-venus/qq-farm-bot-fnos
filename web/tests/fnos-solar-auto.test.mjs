// [fnos-fork] 2026-12-09 节令日历：飞牛增强里的「节令奖励自动领取」「节令问题自动答题」开关（默认开）与设置字段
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

test('solarAutoClaim / solarAutoAnswer 默认开，可分别关闭', () => {
  const m = loadModule('fnos-ranch')
  assert.equal(m.FNOS_RANCH_DEFAULT.solarAutoClaim, true)
  assert.equal(m.FNOS_RANCH_DEFAULT.solarAutoAnswer, true)
  assert.deepEqual([m.fnosNormalizeRanch({}).solarAutoClaim, m.fnosNormalizeRanch({}).solarAutoAnswer], [true, true])
  const off = m.fnosNormalizeRanch({ solarAutoClaim: false, solarAutoAnswer: false })
  assert.deepEqual([off.solarAutoClaim, off.solarAutoAnswer], [false, false])
  assert.match(read('stores/setting.ts'), /solarAutoClaim: true/)
  assert.match(read('stores/setting.ts'), /solarAutoAnswer: true/)
})

test('飞牛增强里有两个开关，并写明不猜答案', () => {
  const form = read('components/settings/AutomationSettingsForm.vue')
  assert.match(form, /v-model="settings\.fnosRanch\.solarAutoClaim"/)
  assert.match(form, /v-model="settings\.fnosRanch\.solarAutoAnswer"/)
  assert.match(form, /节令日历：节令问题自动答题/)
  assert.match(form, /不随机猜/)
})
