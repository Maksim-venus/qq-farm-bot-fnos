/**
 * [fnos-fork] 土地详情 6 列 × 4 行方块布局，和手机游戏里一致：
 * 列优先、从右往左编号——最右一列从上到下是 1-4，往左一列 5-8……最左一列 21-24。
 * 与 core/src/gameConfig/Land.json 的坐标一致：grid_y 5→0 对应从右到左的列，grid_x 0→3 对应从上到下的行。
 */
export const FNOS_LAND_GRID_COLS = 6
export const FNOS_LAND_GRID_ROWS = 4
export const FNOS_LAND_GRID_SIZE = FNOS_LAND_GRID_COLS * FNOS_LAND_GRID_ROWS

/** 屏幕上第 row 行（0 起，从上往下）、第 col 列（0 起，从左往右）放的是几号地。 */
export function fnosLandIdAt(row: number, col: number) {
  return (FNOS_LAND_GRID_COLS - 1 - col) * FNOS_LAND_GRID_ROWS + row + 1
}

/** 几号地在屏幕上的位置（row/col 均 0 起）。 */
export function fnosLandPosition(id: number) {
  const index = Math.max(1, Math.floor(Number(id) || 0)) - 1
  return {
    row: index % FNOS_LAND_GRID_ROWS,
    col: FNOS_LAND_GRID_COLS - 1 - Math.floor(index / FNOS_LAND_GRID_ROWS),
  }
}

export interface FnosLandGridSlot<T> {
  id: number
  /** 没有这块地的数据（还没读到或服务端没返回）时为 null，按未解锁占位。 */
  land: T | null
}

/**
 * 按屏幕从左到右、从上到下的顺序给出 24 格，直接交给 6 列的 CSS grid 渲染。
 * 缺数据的地块保留位置；编号超出 24 的（理论上不会有）依次排在后面。
 */
export function fnosLandGridSlots<T extends { id?: any }>(lands: readonly T[] | null | undefined): FnosLandGridSlot<T>[] {
  const byId = new Map<number, T>()
  const extra: T[] = []
  for (const land of Array.isArray(lands) ? lands : []) {
    const id = Math.floor(Number(land?.id) || 0)
    if (id >= 1 && id <= FNOS_LAND_GRID_SIZE && !byId.has(id))
      byId.set(id, land)
    else
      extra.push(land)
  }
  const slots: FnosLandGridSlot<T>[] = []
  for (let row = 0; row < FNOS_LAND_GRID_ROWS; row++) {
    for (let col = 0; col < FNOS_LAND_GRID_COLS; col++) {
      const id = fnosLandIdAt(row, col)
      slots.push({ id, land: byId.get(id) ?? null })
    }
  }
  for (const land of extra)
    slots.push({ id: Math.floor(Number(land?.id) || 0), land })
  return slots
}

/** 缺数据时的占位地块：FarmLandCard 会显示“未解锁”。 */
export function fnosLockedLandPlaceholder(id: number) {
  return { id, status: 'locked', unlocked: false, level: 0, plantName: '' }
}

/**
 * [fnos-fork] 2026-12-09 地块作物显示名：后端给的名称为空、但有作物 id 且地上有作物时，
 * 显示「未知作物 #id」（配置里查不到的新作物），不把它当成空地。
 */
export function fnosLandPlantName(land: { status?: any, plantName?: any, plantId?: any, displayPlantId?: any } | null | undefined): string {
  const name = String(land?.plantName ?? '').trim()
  if (name)
    return name
  const status = String(land?.status ?? '')
  if (status === 'empty' || status === 'locked')
    return ''
  const id = Math.floor(Number(land?.displayPlantId) || Number(land?.plantId) || 0)
  return id > 0 ? `未知作物 #${id}` : ''
}

/** 是否为配置里查不到的作物（名称是「未知作物 #id」）。 */
export function fnosIsUnknownCrop(name: unknown): boolean {
  return /^未知作物 #\d+$/.test(String(name ?? ''))
}
