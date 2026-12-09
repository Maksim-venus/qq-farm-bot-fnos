/**
 * [fnos-fork] 云端作物/种子/物品对照数据的状态文案（2026-12-09）。
 * 数据由后端定期从云端缓存到本机；前端只显示状态，不直接访问外网。
 */
export interface FnosGameDataStatus {
  enabled?: boolean
  version?: string
  generatedAt?: string
  builtin?: boolean
  checkedAt?: number
  appliedAt?: number
  lastError?: string
  /** 云端返回 401/403：token 无效或已更换 */
  authFailed?: boolean
  /** 本构建没有注入 token，云端同步已关闭 */
  noToken?: boolean
  syncing?: boolean
  counts?: { plants?: number, seeds?: number, items?: number }
}

function pad(n: number) {
  return String(n).padStart(2, '0')
}

/** 毫秒时间戳 → 「12-09 16:40」（本机时区）；0/无效时为空串。 */
export function fnosFormatSyncTime(ms: unknown): string {
  const value = Number(ms) || 0
  if (value <= 0)
    return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime()))
    return ''
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 一行状态：「作物数据 2026.12.9-868f5c · 作物 346 · 物品 1305 · 最后检查 12-09 16:40」。 */
export function fnosGameDataStatusLine(status: FnosGameDataStatus | null | undefined): string {
  if (!status)
    return '作物数据：读取中…'
  if (status.enabled === false)
    return '作物数据：内置（已关闭云端同步）'
  if (status.noToken)
    return `作物数据 ${status.version ? status.version : '内置'} · 本版本没有云端 token，云端同步已关闭（使用内置/本机缓存）`
  const parts = [`作物数据 ${status.version ? status.version : '内置'}`]
  const counts = status.counts || {}
  if (Number(counts.plants) > 0)
    parts.push(`作物 ${counts.plants}`)
  if (Number(counts.items) > 0)
    parts.push(`物品 ${counts.items}`)
  const checked = fnosFormatSyncTime(status.checkedAt)
  parts.push(checked ? `最后检查 ${checked}` : '尚未检查')
  const applied = fnosFormatSyncTime(status.appliedAt)
  if (applied && applied !== checked)
    parts.push(`更新于 ${applied}`)
  if (status.authFailed)
    parts.push('云端鉴权失败（401）：token 无效或已更换，请更新应用版本')
  if (status.syncing)
    parts.push('检查中…')
  return parts.join(' · ')
}
