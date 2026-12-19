export interface FnosQiongniangAuto {
  /** 兼容旧的总开关：自动领取或自动酿造任一开启时为 true */
  enabled: boolean
  /** 自动领取每日黑布林种子 */
  autoClaim: boolean
  /** 自动酿造：投入黑布林果实、升级并分享出售 */
  autoBrew: boolean
}

export const FNOS_QIONGNIANG_AUTO_DEFAULT: FnosQiongniangAuto = { enabled: true, autoClaim: true, autoBrew: true }

export function fnosNormalizeQiongniangAuto(input: unknown): FnosQiongniangAuto {
  const src = input && typeof input === 'object' ? input as Record<string, any> : {}
  // 旧配置只有 enabled：两个子开关都跟随它
  const legacy = src.enabled !== undefined ? !!src.enabled : FNOS_QIONGNIANG_AUTO_DEFAULT.enabled
  const pick = (key: 'autoClaim' | 'autoBrew') => src[key] !== undefined ? !!src[key] : legacy
  const autoClaim = pick('autoClaim')
  const autoBrew = pick('autoBrew')
  return { enabled: autoClaim || autoBrew, autoClaim, autoBrew }
}
