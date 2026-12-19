export interface FnosQiongniangAuto { enabled: boolean }

export const FNOS_QIONGNIANG_AUTO_DEFAULT: FnosQiongniangAuto = { enabled: true }

export function fnosNormalizeQiongniangAuto(input: unknown): FnosQiongniangAuto {
  const src = input && typeof input === 'object' ? input as Record<string, any> : {}
  return {
    enabled: src.enabled !== undefined ? !!src.enabled : FNOS_QIONGNIANG_AUTO_DEFAULT.enabled,
  }
}
