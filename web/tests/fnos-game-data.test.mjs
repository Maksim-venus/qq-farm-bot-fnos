// [fnos-fork] 2026-12-09 云端作物/种子/物品对照数据：状态行文案；前端只读状态、不直接访问外网
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// This repository runs its tests with Node's built-in runner.
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
const mod = (() => {
  const { outputText } = ts.transpileModule(read('utils/fnos-game-data.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', outputText)(module, module.exports, require)
  return module.exports
})()

test('status line shows data version, counts and last check time', () => {
  const checked = new Date(2026, 11, 9, 16, 40).getTime()
  const applied = new Date(2026, 11, 9, 10, 5).getTime()
  assert.equal(
    mod.fnosGameDataStatusLine({ version: '2026.12.9-868f5c', counts: { plants: 346, items: 1305 }, checkedAt: checked, appliedAt: applied }),
    '作物数据 2026.12.9-868f5c · 作物 346 · 物品 1305 · 最后检查 12-09 16:40 · 更新于 12-09 10:05',
  )
  assert.equal(mod.fnosGameDataStatusLine({ version: '', counts: { plants: 346 }, checkedAt: 0 }), '作物数据 内置 · 作物 346 · 尚未检查')
  assert.equal(mod.fnosGameDataStatusLine({ enabled: false }), '作物数据：内置（已关闭云端同步）')
  assert.equal(mod.fnosGameDataStatusLine(null), '作物数据：读取中…')
  assert.equal(mod.fnosFormatSyncTime(0), '')
})

test('status line shows auth failure (401) and missing token distinctly', () => {
  const checked = new Date(2026, 11, 9, 16, 40).getTime()
  const line = mod.fnosGameDataStatusLine({ version: '2026.12.9-868f5c', counts: { plants: 346 }, checkedAt: checked, authFailed: true })
  assert.match(line, /云端鉴权失败（401）/)
  assert.doesNotMatch(mod.fnosGameDataStatusLine({ version: 'v', checkedAt: checked }), /鉴权/)
  assert.equal(
    mod.fnosGameDataStatusLine({ version: '', noToken: true }),
    '作物数据 内置 · 本版本没有云端 token，云端同步已关闭（使用内置/本机缓存）',
  )
})

test('status component only talks to the local backend', () => {
  const vue = read('components/fnos/FnosGameDataStatus.vue')
  assert.match(vue, /api\.get\('\/api\/fnos\/game-data'/)
  assert.match(vue, /api\.post\('\/api\/fnos\/game-data\/sync'/)
  assert.doesNotMatch(vue, /https?:\/\//)
  assert.match(vue, /authFailed/)
  const form = read('components/settings/AutomationSettingsForm.vue')
  assert.match(form, /<FnosGameDataStatus class="mb-3" \/>/)
})
