// [fnos-fork] 2026-12-09 节令日历开关（默认开）。2026-12-10 起在农场「设置 → 自动控制」，字段 fnosSolar。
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

test('solarAutoClaim / solarAutoAnswer 默认开，可分别关闭；旧值优先于默认', () => {
  const m = loadModule('fnos-ranch')
  assert.equal(m.FNOS_RANCH_DEFAULT.solarAutoClaim, true)
  assert.equal(m.FNOS_RANCH_DEFAULT.solarAutoAnswer, true)
  assert.equal(m.FNOS_SOLAR_DEFAULT.solarAutoClaim, true)
  assert.equal(m.FNOS_SOLAR_DEFAULT.solarAutoAnswer, true)
  assert.deepEqual([m.fnosNormalizeRanch({}).solarAutoClaim, m.fnosNormalizeRanch({}).solarAutoAnswer], [true, true])
  const off = m.fnosNormalizeRanch({ solarAutoClaim: false, solarAutoAnswer: false })
  assert.deepEqual([off.solarAutoClaim, off.solarAutoAnswer], [false, false])
  assert.deepEqual(m.fnosNormalizeSolar({ solarAutoClaim: false }), { solarAutoClaim: false, solarAutoAnswer: true })
  assert.deepEqual(m.fnosEffectiveSolar(undefined, { solarAutoClaim: false, solarAutoAnswer: true }), { solarAutoClaim: false, solarAutoAnswer: true })
  assert.deepEqual(
    m.fnosEffectiveSolar({ solarAutoClaim: true, solarAutoAnswer: false }, { solarAutoClaim: false, solarAutoAnswer: true }),
    { solarAutoClaim: true, solarAutoAnswer: false },
  )
  const saved = m.fnosRanchForSave({ solarAutoClaim: false, solarAutoAnswer: false, friendFeed: true })
  assert.equal('solarAutoClaim' in saved, false)
  assert.equal('solarAutoAnswer' in saved, false)
  assert.equal(saved.friendFeed, true)
  assert.equal(saved.altHold, true)
  assert.match(read('stores/setting.ts'), /solarAutoClaim: true/)
  assert.match(read('stores/setting.ts'), /solarAutoAnswer: true/)
  assert.match(read('stores/setting.ts'), /'fnosSolar'/)
})

test('节令开关在农场自动控制，不在牧场飞牛增强；保存走 fnosSolar', () => {
  const form = read('components/settings/AutomationSettingsForm.vue')
  assert.match(form, /data-testid="fnos-solar"/)
  assert.match(form, /v-model="settings\.fnosSolar\.solarAutoClaim"/)
  assert.match(form, /v-model="settings\.fnosSolar\.solarAutoAnswer"/)
  assert.doesNotMatch(form, /v-model="settings\.fnosRanch\.solarAutoClaim"/)
  assert.doesNotMatch(form, /v-model="settings\.fnosRanch\.solarAutoAnswer"/)
  assert.match(form, /节令日历：节令问题自动答题/)
  assert.match(form, /不随机猜/)
  const ranchStart = form.indexOf('data-testid="fnos-ranch"')
  const ranchEnd = form.indexOf('</section>', ranchStart)
  const ranchCard = form.slice(ranchStart, ranchEnd)
  assert.doesNotMatch(ranchCard, /节令日历/)
  assert.doesNotMatch(ranchCard, /solarAuto/)
  const page = read('views/Settings.vue')
  assert.match(page, /fnosRanch: fnosRanchForSave\(source\.fnosRanch\)/)
  assert.match(page, /delete payload\.fnosRanch/)
  assert.match(page, /payload\.fnosSolar = fnosNormalizeSolar\(source\.fnosSolar\)/)
  assert.match(read('views/RanchStrategy.vue'), /fnosRanch: fnosRanchForSave\(model\.value\.fnosRanch\)/)
})
