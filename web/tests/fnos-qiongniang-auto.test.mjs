import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

function loadModule(name) {
  const { outputText } = ts.transpileModule(read(`utils/${name}.ts`), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(require, module, module.exports)
  return module.exports
}

test('琼酿换万金自动领取 / 自动酿造默认都开，可分别关闭', () => {
  const m = loadModule('fnos-qiongniang-auto')
  assert.deepEqual(m.fnosNormalizeQiongniangAuto({}), { enabled: true, autoClaim: true, autoBrew: true })
  // 旧配置只有总开关
  assert.deepEqual(m.fnosNormalizeQiongniangAuto({ enabled: false }), { enabled: false, autoClaim: false, autoBrew: false })
  assert.deepEqual(m.fnosNormalizeQiongniangAuto({ autoClaim: false, autoBrew: true }), { enabled: true, autoClaim: false, autoBrew: true })
  assert.deepEqual(m.fnosNormalizeQiongniangAuto({ autoClaim: false, autoBrew: false }), { enabled: false, autoClaim: false, autoBrew: false })
})

test('琼酿换万金开关在「设置 → 活动设置」，自动控制里不再有', () => {
  const activity = read('components/settings/FnosForkSettings.vue')
  const form = read('components/settings/AutomationSettingsForm.vue')
  assert.match(activity, /data-testid="fnos-qiongniang-auto"/)
  assert.match(activity, /v-model="qiongniang\.autoClaim" label="自动领取"/)
  assert.match(activity, /v-model="qiongniang\.autoBrew" label="自动酿造"/)
  assert.doesNotMatch(form, /v-model="settings\.fnosQiongniangAuto/)
  const page = read('views/Settings.vue')
  assert.match(page, /delete payload\.fnosQiongniangAuto/)
})
