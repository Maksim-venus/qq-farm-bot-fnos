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

test('琼酿换万金自动开关默认开，可关闭', () => {
  const m = loadModule('fnos-qiongniang-auto')
  assert.equal(m.FNOS_QIONGNIANG_AUTO_DEFAULT.enabled, true)
  assert.equal(m.fnosNormalizeQiongniangAuto({}).enabled, true)
  assert.equal(m.fnosNormalizeQiongniangAuto({ enabled: false }).enabled, false)
  assert.match(read('stores/setting.ts'), /enabled: src\.enabled !== undefined \? !!src\.enabled : true/)
})

test('农场自动化设置里有开关，说明不含 fork 字样', () => {
  const form = read('components/settings/AutomationSettingsForm.vue')
  assert.match(form, /v-model="settings\.fnosQiongniangAuto\.enabled"/)
  assert.match(form, /琼酿换万金：自动领种子、酿造、升级并分享出售/)
  const block = form.slice(form.indexOf('fnos-qiongniang-auto') - 80, form.indexOf('fnos-qiongniang-auto') + 280)
  assert.equal(block.toLowerCase().includes('fork'), false)
})
