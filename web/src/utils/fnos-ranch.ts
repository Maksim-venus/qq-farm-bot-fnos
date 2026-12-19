/**
 * 2026-11-16 牧场增强（fnosRanch）与农场「最后 X 块地只种牧草」（fnosGrassLands）：前端纯函数（读取回包补默认值、夹取范围）。
 * 后端对应 core/src/services/ranch/fnos-ranch.ts、core/src/services/farm/fnos-grass-lands.ts，随 /api/settings/save 保存。
 */

export interface FnosRanch {
  altHold: boolean
  altHoldFallbackMinutes: number
  illustratedAutoClaim: boolean
  illustratedAutoComplete: boolean
  mugeAutoClaim: boolean
  /** 2026-12-09 以薯换福每日红薯种子自动领取 */
  yishuAutoClaimSeed: boolean
  /**
   * 2026-12-09 旧位置。2026-12-10 起界面和保存改到 fnosSolar。
   * 牧场策略保存会省略这两个字段，读取时缺了就沿用已保存的值。
   */
  solarAutoClaim?: boolean
  /** 2026-12-09 旧位置，见 solarAutoClaim */
  solarAutoAnswer?: boolean
  friendFeed: boolean
  /** 2026-11-17 加草来源：warehouse = 农场仓库牧草（默认）；gold = 金币 */
  friendFeedSource: 'warehouse' | 'gold'
  friendFeedPerTime: number
  friendFeedGoldKeep: number
}

export const FNOS_RANCH_DEFAULT: FnosRanch = {
  altHold: true,
  altHoldFallbackMinutes: 60,
  illustratedAutoClaim: true, // 2026-11-17 牧场图鉴 / 巨大图鉴奖励自动领取默认开启
  illustratedAutoComplete: false,
  mugeAutoClaim: true, // 牧歌初启成长手册奖励自动领取默认开
  yishuAutoClaimSeed: true, // 2026-12-09 以薯换福每日红薯种子自动领取默认开
  solarAutoClaim: true, // 2026-12-09 节令日历奖励自动领取默认开
  solarAutoAnswer: true, // 2026-12-09 节令日历自动答题默认开
  friendFeed: false,
  friendFeedSource: 'warehouse',
  friendFeedPerTime: 10,
  friendFeedGoldKeep: 10000,
}

const RANGES: Partial<Record<keyof FnosRanch, [number, number]>> = {
  altHoldFallbackMinutes: [5, 720],
  friendFeedPerTime: [1, 500],
  friendFeedGoldKeep: [0, 999999999],
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(String(value), 10)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

export function fnosNormalizeRanch(input: unknown): FnosRanch {
  const src: Record<string, any> = input && typeof input === 'object' ? input as Record<string, any> : {}
  const out: any = {}
  for (const key of Object.keys(FNOS_RANCH_DEFAULT) as (keyof FnosRanch)[]) {
    const d = FNOS_RANCH_DEFAULT[key]
    const range = RANGES[key]
    if (range)
      out[key] = clamp(src[key] ?? d, range[0], range[1], d as number)
    else if (key === 'friendFeedSource') // 2026-11-17 旧配置缺字段 → 仓库牧草
      out[key] = src[key] === 'gold' ? 'gold' : 'warehouse'
    else out[key] = src[key] !== undefined ? !!src[key] : d
  }
  return out as FnosRanch
}

/**
 * 2026-12-10 节令日历开关从牧场 fnosRanch 挪到农场「设置 → 自动控制」。
 * 单独存在 accountConfigs.fnosSolar，随「保存自动控制」写入；牧场策略保存不再带这两个字段。
 * 旧配置只写在 fnosRanch 里时，读取回退到那里，默认仍为开。
 */
export interface FnosSolar {
  solarAutoClaim: boolean
  solarAutoAnswer: boolean
}

export const FNOS_SOLAR_DEFAULT: FnosSolar = {
  solarAutoClaim: true,
  solarAutoAnswer: true,
}

export function fnosNormalizeSolar(input: unknown): FnosSolar {
  const src: Record<string, any> = input && typeof input === 'object' ? input as Record<string, any> : {}
  return {
    solarAutoClaim: src.solarAutoClaim !== undefined ? !!src.solarAutoClaim : FNOS_SOLAR_DEFAULT.solarAutoClaim,
    solarAutoAnswer: src.solarAutoAnswer !== undefined ? !!src.solarAutoAnswer : FNOS_SOLAR_DEFAULT.solarAutoAnswer,
  }
}

/** 已经单独保存过 fnosSolar 就用它；否则沿用 fnosRanch 里的旧值。 */
export function fnosEffectiveSolar(solar: unknown, ranch: unknown): FnosSolar {
  if (solar && typeof solar === 'object')
    return fnosNormalizeSolar(solar)
  const legacy: Record<string, any> = ranch && typeof ranch === 'object' ? ranch as Record<string, any> : {}
  return fnosNormalizeSolar({
    solarAutoClaim: legacy.solarAutoClaim,
    solarAutoAnswer: legacy.solarAutoAnswer,
  })
}

/** 牧场策略保存时去掉节令字段，避免用页面上的旧副本盖掉农场里改过的值。 */
export function fnosRanchForSave(input: unknown): Omit<FnosRanch, 'solarAutoClaim' | 'solarAutoAnswer' | 'mugeAutoClaim' | 'yishuAutoClaimSeed'> {
  // 牧歌初启、以薯换福开关已挪到「设置 → 活动设置」，牧场保存不写回去，避免用旧副本盖掉。
  const { solarAutoClaim: _solarAutoClaim, solarAutoAnswer: _solarAutoAnswer, mugeAutoClaim: _mugeAutoClaim, yishuAutoClaimSeed: _yishuAutoClaimSeed, ...rest } = fnosNormalizeRanch(input)
  return rest
}

export interface FnosGrassLands { count: number, autoBuy: boolean }

export const FNOS_GRASS_LANDS_DEFAULT: FnosGrassLands = { count: 0, autoBuy: true }

export function fnosNormalizeGrassLands(input: unknown): FnosGrassLands {
  const src: Record<string, any> = input && typeof input === 'object' ? input as Record<string, any> : {}
  return {
    count: clamp(src.count ?? 0, 0, 24, 0),
    autoBuy: src.autoBuy !== undefined ? !!src.autoBuy : true,
  }
}
