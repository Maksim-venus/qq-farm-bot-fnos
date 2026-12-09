// [fnos-fork] 2026-12-09 土地详情 6 列 × 4 行方块：列优先从右往左（最右列 1-4，最左列 21-24），无图作物只显示文字
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
// This repository runs its tests with Node's built-in runner.
// eslint-disable-next-line test/no-import-node-test
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const read = rel => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
const grid = (() => {
  const { outputText } = ts.transpileModule(read('utils/fnos-land-grid.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', outputText)(module, module.exports, require)
  return module.exports
})()

test('slots are row-major for a 6-column grid, numbered column-first from the right', () => {
  const lands = Array.from({ length: 24 }, (_, i) => ({ id: i + 1 }))
  const ids = grid.fnosLandGridSlots(lands).map(slot => slot.id)
  assert.deepEqual(ids.slice(0, 6), [21, 17, 13, 9, 5, 1])
  assert.deepEqual(ids.slice(6, 12), [22, 18, 14, 10, 6, 2])
  assert.deepEqual(ids.slice(18, 24), [24, 20, 16, 12, 8, 4])
  assert.equal(new Set(ids).size, 24)
})

test('layout matches Land.json grid coordinates (grid_y = column from the left, grid_x = row)', () => {
  const config = JSON.parse(readFileSync(new URL('../../core/src/gameConfig/Land.json', import.meta.url), 'utf8'))
  assert.equal(config.length, 24)
  for (const land of config) {
    assert.deepEqual(grid.fnosLandPosition(land.id), { row: land.grid_x, col: land.grid_y }, `land ${land.id}`)
    assert.equal(grid.fnosLandIdAt(land.grid_x, land.grid_y), land.id)
  }
})

test('missing lands keep their place as locked placeholders', () => {
  const slots = grid.fnosLandGridSlots([{ id: 1, plantName: '红薯' }, { id: 7 }])
  assert.equal(slots.length, 24)
  assert.equal(slots.find(slot => slot.id === 1).land.plantName, '红薯')
  assert.equal(slots.filter(slot => slot.land).length, 2)
  assert.deepEqual(grid.fnosLockedLandPlaceholder(3), { id: 3, status: 'locked', unlocked: false, level: 0, plantName: '' })
})

test('grid is a fixed 6-column container that never wraps; cards are square', () => {
  const comp = read('components/fnos/FnosLandGrid.vue')
  assert.match(comp, /grid-template-columns: repeat\(6, minmax\(0, 1fr\)\)/)
  assert.match(comp, /container: fnos-land-grid \/ inline-size/)
  const card = read('components/FarmLandCard.vue')
  assert.match(card, /min-height: calc\(\(100cqi - 5 \* var\(--fnos-land-gap, 10px\)\) \/ 6\)/)
  assert.doesNotMatch(card, /aspect-ratio:/)
  assert.match(card, /@container fnos-land-grid \(max-width: 520px\)/)
  const panel = read('components/FarmPanel.vue')
  assert.match(panel, /<FnosLandGrid v-slot="\{ land, placeholder \}"/)
  assert.doesNotMatch(panel, /gridColumns|useResizeObserver/)
  const friends = read('views/Friends.vue')
  assert.match(friends, /import LandCard from '@\/components\/FarmLandCard\.vue'/)
  assert.match(friends, /<FnosLandGrid v-else v-slot="\{ land, placeholder \}"/)
})

test('crops without an image (incl. unknown crops) show a neutral placeholder; failed images fall back to it', () => {
  const card = read('components/FarmLandCard.vue')
  assert.match(card, /<div v-if="showCrop" class="plot__crop">/)
  assert.match(card, /@error="failedSeedImage = seedImageUrl"/)
  assert.match(card, /<img v-else-if="seedImageUrl" :src="seedImageUrl"/)
  assert.match(card, /data-testid="plot-crop-placeholder"/)
  assert.match(card, /isUnknownCrop \? 'i-carbon-help'/)
  // 名称走 fnosLandPlantName：未知作物不当成空地
  assert.match(card, /const isEmpty = computed\(\(\) => !isLocked\.value && \(status\.value === 'empty' \|\| !plantName\.value\)\)/)
})

test('unknown crops are named 「未知作物 #id」 and keep their countdown', () => {
  assert.equal(grid.fnosLandPlantName({ status: 'growing', plantName: '金魔方', plantId: 1020533 }), '金魔方')
  assert.equal(grid.fnosLandPlantName({ status: 'growing', plantName: '', plantId: 1020533 }), '未知作物 #1020533')
  assert.equal(grid.fnosLandPlantName({ status: 'growing', plantName: ' ', plantId: 1, displayPlantId: 1120533 }), '未知作物 #1120533')
  assert.equal(grid.fnosLandPlantName({ status: 'empty', plantName: '', plantId: 0 }), '')
  assert.equal(grid.fnosLandPlantName({ status: 'locked', plantId: 5 }), '')
  assert.equal(grid.fnosLandPlantName(null), '')
  assert.equal(grid.fnosIsUnknownCrop('未知作物 #1020533'), true)
  assert.equal(grid.fnosIsUnknownCrop('金魔方'), false)
  const card = read('components/FarmLandCard.vue')
  assert.match(card, /formatTime\(land\.matureInSec\)/)
})
