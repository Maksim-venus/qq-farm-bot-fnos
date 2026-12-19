import type { AccountConfig, AutomationConfig, BagSeedFallbackStrategy, FertilizerLandType, IntervalConfig, PlantingStrategy, QuietHoursConfig } from '../../types/config';
export {};

const sharedState = require('./shared-state');
const { assertEmailClaimHour } = require('../../utils/hour-of-day');
const { normalizeRanchSetting, migrateRanchMarketAutomation } = require('../../config/ranch-automation');
const { readKnownFriendGidsCache, writeKnownFriendGidsCache } = require('./gid-cache');
// 大号/小号
const { normalizeFnosAltAccount } = require('../../services/farm/fnos-alt-account');
// 图鉴奖励领取 / 自动完成图鉴（奶茶扩展功能已于 2026-11-15 下架）
const { normalizeFnosIllustratedAuto } = require('../../services/fnos-illustrated-auto');
const { normalizeFnosQiongniangAuto } = require('../../services/fnos-qiongniang-activity');

const {
    globalConfig,
    normalizeAccountConfig,
    cloneAccountConfig,
    normalizeFertilizerMode,
    normalizeFertilizerLandTypes,
    normalizeKnownFriendGids,
    normalizeKnownFriendGidSyncCooldownSec,
    normalizeFriendsListCacheTtlSec,
    normalizeEmailClaimHour,
    normalizeBagSeedPriority,
    normalizeBagSeedLandTypes,
    normalizeBagSeedFallbackStrategy,
    normalizeIntervals,
    normalizeTimeString,
    normalizeAutoAcceptFriendMinLevel,
    normalizeAutoAcceptHarvestStealHarvest,
    normalizeAutoAcceptHarvestStealSteal,
    ALLOWED_PLANTING_STRATEGIES,
} = sharedState;

function cloneBagSeedLandTypes(input: Record<string, FertilizerLandType[]> | undefined): Record<string, FertilizerLandType[]> {
    const cloned: Record<string, FertilizerLandType[]> = {};
    for (const [seedId, types] of Object.entries(input || {})) {
        cloned[seedId] = [...(types || [])];
    }
    return cloned;
}

function getAccountConfigSnapshot(accountId?: unknown): AccountConfig {
    const id = sharedState.resolveAccountId(accountId);
    if (!id) return cloneAccountConfig(sharedState.accountFallbackConfig);
    return normalizeAccountConfig(globalConfig.accountConfigs[id], sharedState.accountFallbackConfig);
}

function setAccountConfigSnapshot(accountId: unknown, nextConfig: Partial<AccountConfig>, persist: boolean = true): AccountConfig {
    if (Object.hasOwn(nextConfig, 'emailClaimHour')) assertEmailClaimHour(nextConfig.emailClaimHour);
    // Initialization must happen before changing memory; a first direct call can
    // otherwise reload old data over the configuration it is about to save.
    const persistence = persist ? require('./global-config') : null;
    const id = sharedState.resolveAccountId(accountId);
    const next = normalizeAccountConfig(nextConfig, sharedState.accountFallbackConfig);
    if (!id) {
        if (persist) persistence.saveGlobalConfig({ defaultAccountConfig: next });
        else {
            sharedState.accountFallbackConfig = next;
            globalConfig.defaultAccountConfig = cloneAccountConfig(next);
        }
        return cloneAccountConfig(sharedState.accountFallbackConfig);
    }
    if (persist) sharedState.configStorage.saveAccount(id, next);
    globalConfig.accountConfigs[id] = next;
    return cloneAccountConfig(globalConfig.accountConfigs[id]);
}

function removeAccountConfig(accountId: unknown): void {
    require('./global-config');
    const id = sharedState.resolveAccountId(accountId);
    if (!id) return;
    if (globalConfig.accountConfigs[id]) {
        sharedState.configStorage.removeAccount(id);
        delete globalConfig.accountConfigs[id];
    }
}

function ensureAccountConfig(accountId: unknown, options: { persist?: boolean } = {}): AccountConfig | null {
    if (options.persist !== false) require('./global-config');
    const id = sharedState.resolveAccountId(accountId);
    if (!id) return null;
    if (globalConfig.accountConfigs[id]) {
        return cloneAccountConfig(globalConfig.accountConfigs[id]);
    }
    const next = cloneAccountConfig(sharedState.DEFAULT_ACCOUNT_CONFIG);
    if (options.persist !== false) sharedState.configStorage.saveAccount(id, next);
    globalConfig.accountConfigs[id] = next;
    return cloneAccountConfig(globalConfig.accountConfigs[id]);
}

function getAutomation(accountId?: unknown): AutomationConfig {
    const automation = { ...getAccountConfigSnapshot(accountId).automation };
    automation.fertilizer_land_types = normalizeFertilizerLandTypes(automation.fertilizer_land_types);
    return automation;
}

function getConfigSnapshot(accountId?: unknown): AccountConfig & { ui: typeof globalConfig.ui } {
    const cfg = getAccountConfigSnapshot(accountId);
    return {
        automation: { ...cfg.automation },
        plantingStrategy: cfg.plantingStrategy,
        preferredSeedId: cfg.preferredSeedId,
        intervals: { ...cfg.intervals },
        friendQuietHours: { ...cfg.friendQuietHours },
        knownFriendGids: [...(cfg.knownFriendGids || [])],
        knownFriendGidSyncCooldownSec: cfg.knownFriendGidSyncCooldownSec,
        friendsListCacheTtlSec: cfg.friendsListCacheTtlSec,
        friendBlacklist: [...(cfg.friendBlacklist || [])],
        ranchFriendBlacklist: [...(cfg.ranchFriendBlacklist || [])],
        friendRabbitTargetGids: [...(cfg.friendRabbitTargetGids || [])],
        plantBlacklist: [...(cfg.plantBlacklist || [])],
        stealDelaySeconds: Math.max(0, Math.min(300, Number(cfg.stealDelaySeconds) || 0)),
        plantOrderRandom: !!cfg.plantOrderRandom,
        plantDelaySeconds: Math.max(0, Math.min(60, Number(cfg.plantDelaySeconds) || 0)),
        fertilizerBuyOrganicCount: Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyOrganicCount) || 0)),
        fertilizerBuyOrganicThresholdHours: Math.max(0, Math.min(990, Number(cfg.fertilizerBuyOrganicThresholdHours) || 0)),
        fertilizerBuyNormalCount: Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyNormalCount) || 0)),
        fertilizerBuyNormalThresholdHours: Math.max(0, Math.min(990, Number(cfg.fertilizerBuyNormalThresholdHours) || 0)),
        fertilizerBuyCheckIntervalMinutes: Math.max(1, Math.min(1440, Number(cfg.fertilizerBuyCheckIntervalMinutes) || 30)),
        emailClaimHour: normalizeEmailClaimHour(cfg.emailClaimHour, sharedState.DEFAULT_ACCOUNT_CONFIG.emailClaimHour),
        bagSeedPriority: [...(cfg.bagSeedPriority || [])],
        bagSeedMultiLandReservationEnabled: !!cfg.bagSeedMultiLandReservationEnabled,
        bagSeedLandTypes: cloneBagSeedLandTypes(cfg.bagSeedLandTypes),
        bagSeedFallbackStrategy: cfg.bagSeedFallbackStrategy,
        autoAcceptFriendMinLevel: cfg.autoAcceptFriendMinLevel,
        autoAcceptRequireOwnLevel: !!cfg.autoAcceptRequireOwnLevel,
        autoAcceptHarvestStealEnabled: !!cfg.autoAcceptHarvestStealEnabled,
        autoAcceptHarvestStealHarvest: cfg.autoAcceptHarvestStealHarvest,
        autoAcceptHarvestStealSteal: cfg.autoAcceptHarvestStealSteal,
        // 大号/小号
        fnosAltAccount: { ...cfg.fnosAltAccount },
        fnosIllustratedAuto: { ...cfg.fnosIllustratedAuto }, // 图鉴奖励领取 / 自动完成图鉴
        fnosQiongniangAuto: { ...cfg.fnosQiongniangAuto },
        fnosStealRatio: { ...cfg.fnosStealRatio }, // 偷收比
        fnosQuietPriority: { ...cfg.fnosQuietPriority }, // 自己收菜优先 / 空闲时只保留心跳
        fnosRanch: { ...cfg.fnosRanch }, // 2026-11-16 牧场增强
        fnosGrassLands: { ...cfg.fnosGrassLands }, // 2026-11-16 最后 X 块地只种牧草
        // 2026-12-10 节令日历。未单独保存过时不带这个字段，读取回退到 fnosRanch
        ...(cfg.fnosSolar ? { fnosSolar: { ...cfg.fnosSolar } } : {}),
        travelAuto: cfg.travelAuto !== false,
        ui: { ...globalConfig.ui },
    } as any;
}

interface ApplyConfigSnapshotOptions {
    persist?: boolean;
    accountId?: unknown;
}

function applyConfigSnapshot(snapshot: Record<string, any> | undefined, options: ApplyConfigSnapshotOptions = {}): ReturnType<typeof getConfigSnapshot> {
    const cfg: Record<string, any> = snapshot || {};
    if (Object.hasOwn(cfg, 'emailClaimHour')) assertEmailClaimHour(cfg.emailClaimHour);
    const persist = options.persist !== false;
    const accountId = options.accountId;
    if (persist) require('./global-config');

    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);

    if (cfg.automation && typeof cfg.automation === 'object') {
        for (const [k, v] of Object.entries(migrateRanchMarketAutomation(cfg.automation))) {
            if ((next.automation as any)[k] === undefined) continue;
            if (k === 'fertilizer') {
                next.automation.fertilizer = normalizeFertilizerMode(v, next.automation.fertilizer);
            } else if (k === 'fertilizer_land_types') {
                (next.automation as any)[k] = normalizeFertilizerLandTypes(v, next.automation.fertilizer_land_types);
            } else if (k.startsWith('ranch_')) {
                (next.automation as any)[k] = normalizeRanchSetting(k, v);
            } else if (k === 'fertilizer_smart_seconds') {
                (next.automation as any)[k] = Math.max(30, Math.min(3600, Number(v) || 300));
            } else {
                (next.automation as any)[k] = !!v;
            }
        }
    }

    if (cfg.plantingStrategy && ALLOWED_PLANTING_STRATEGIES.includes(cfg.plantingStrategy)) {
        next.plantingStrategy = cfg.plantingStrategy;
    }

    if (cfg.preferredSeedId !== undefined && cfg.preferredSeedId !== null) {
        next.preferredSeedId = Math.max(0, Number.parseInt(cfg.preferredSeedId, 10) || 0);
    }

    if (cfg.intervals && typeof cfg.intervals === 'object') {
        for (const [type, sec] of Object.entries(cfg.intervals)) {
            if ((next.intervals as any)[type] === undefined) continue;
            (next.intervals as any)[type] = Math.max(1, Number.parseInt(sec as string, 10) || (next.intervals as any)[type] || 1);
        }
        next.intervals = normalizeIntervals(next.intervals);
    }

    if (cfg.friendQuietHours && typeof cfg.friendQuietHours === 'object') {
        const old = next.friendQuietHours || {};
        next.friendQuietHours = {
            enabled: cfg.friendQuietHours.enabled !== undefined ? !!cfg.friendQuietHours.enabled : !!old.enabled,
            start: normalizeTimeString(cfg.friendQuietHours.start, old.start || '23:00'),
            end: normalizeTimeString(cfg.friendQuietHours.end, old.end || '07:00'),
            continueFarm: cfg.friendQuietHours.continueFarm !== undefined
                ? !!cfg.friendQuietHours.continueFarm
                : (old.continueFarm !== undefined ? !!old.continueFarm : true),
        };
    }

    if (Array.isArray(cfg.friendBlacklist)) {
        next.friendBlacklist = cfg.friendBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (Array.isArray(cfg.friendRabbitTargetGids)) {
        next.friendRabbitTargetGids = normalizeKnownFriendGids(cfg.friendRabbitTargetGids);
    }

    if (Array.isArray(cfg.ranchFriendBlacklist)) {
        next.ranchFriendBlacklist = cfg.ranchFriendBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (cfg.knownFriendGids !== undefined) {
        next.knownFriendGids = normalizeKnownFriendGids(cfg.knownFriendGids, next.knownFriendGids);
    }

    if (cfg.knownFriendGidSyncCooldownSec !== undefined) {
        next.knownFriendGidSyncCooldownSec = normalizeKnownFriendGidSyncCooldownSec(
            cfg.knownFriendGidSyncCooldownSec,
            next.knownFriendGidSyncCooldownSec,
        );
    }

    if (cfg.friendsListCacheTtlSec !== undefined) {
        next.friendsListCacheTtlSec = normalizeFriendsListCacheTtlSec(
            cfg.friendsListCacheTtlSec,
            next.friendsListCacheTtlSec,
        );
    }

    if (Array.isArray(cfg.plantBlacklist)) {
        next.plantBlacklist = cfg.plantBlacklist.map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    }

    if (cfg.stealDelaySeconds !== undefined && cfg.stealDelaySeconds !== null) {
        next.stealDelaySeconds = Math.max(0, Math.min(300, Number(cfg.stealDelaySeconds) || 0));
    }

    if (cfg.plantOrderRandom !== undefined && cfg.plantOrderRandom !== null) {
        next.plantOrderRandom = !!cfg.plantOrderRandom;
    }

    if (cfg.plantDelaySeconds !== undefined && cfg.plantDelaySeconds !== null) {
        next.plantDelaySeconds = Math.max(0, Math.min(60, Number(cfg.plantDelaySeconds) || 0));
    }

    if (cfg.fertilizerBuyOrganicCount !== undefined && cfg.fertilizerBuyOrganicCount !== null) {
        next.fertilizerBuyOrganicCount = Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyOrganicCount) || 0));
    }

    if (cfg.fertilizerBuyOrganicThresholdHours !== undefined && cfg.fertilizerBuyOrganicThresholdHours !== null) {
        next.fertilizerBuyOrganicThresholdHours = Math.max(0, Math.min(990, Number(cfg.fertilizerBuyOrganicThresholdHours) || 0));
    }

    if (cfg.fertilizerBuyNormalCount !== undefined && cfg.fertilizerBuyNormalCount !== null) {
        next.fertilizerBuyNormalCount = Math.max(0, Math.min(10000, Number(cfg.fertilizerBuyNormalCount) || 0));
    }

    if (cfg.fertilizerBuyNormalThresholdHours !== undefined && cfg.fertilizerBuyNormalThresholdHours !== null) {
        next.fertilizerBuyNormalThresholdHours = Math.max(0, Math.min(990, Number(cfg.fertilizerBuyNormalThresholdHours) || 0));
    }

    if (cfg.fertilizerBuyCheckIntervalMinutes !== undefined && cfg.fertilizerBuyCheckIntervalMinutes !== null) {
        next.fertilizerBuyCheckIntervalMinutes = Math.max(1, Math.min(1440, Number(cfg.fertilizerBuyCheckIntervalMinutes) || 30));
    }

    if (cfg.emailClaimHour !== undefined) {
        next.emailClaimHour = normalizeEmailClaimHour(cfg.emailClaimHour, next.emailClaimHour);
    }

    if (cfg.bagSeedPriority !== undefined && cfg.bagSeedPriority !== null) {
        next.bagSeedPriority = normalizeBagSeedPriority(cfg.bagSeedPriority);
    }

    if (cfg.bagSeedMultiLandReservationEnabled !== undefined && cfg.bagSeedMultiLandReservationEnabled !== null) {
        next.bagSeedMultiLandReservationEnabled = !!cfg.bagSeedMultiLandReservationEnabled;
    }

    if (cfg.bagSeedLandTypes !== undefined && cfg.bagSeedLandTypes !== null) {
        next.bagSeedLandTypes = normalizeBagSeedLandTypes(cfg.bagSeedLandTypes);
    }

    if (cfg.bagSeedFallbackStrategy !== undefined && cfg.bagSeedFallbackStrategy !== null) {
        next.bagSeedFallbackStrategy = normalizeBagSeedFallbackStrategy(cfg.bagSeedFallbackStrategy, next.bagSeedFallbackStrategy);
    }

    if (cfg.autoAcceptFriendMinLevel !== undefined && cfg.autoAcceptFriendMinLevel !== null) {
        next.autoAcceptFriendMinLevel = normalizeAutoAcceptFriendMinLevel(cfg.autoAcceptFriendMinLevel, next.autoAcceptFriendMinLevel);
    }

    if (cfg.autoAcceptRequireOwnLevel !== undefined && cfg.autoAcceptRequireOwnLevel !== null) {
        next.autoAcceptRequireOwnLevel = !!cfg.autoAcceptRequireOwnLevel;
    }

    if (cfg.autoAcceptHarvestStealEnabled !== undefined && cfg.autoAcceptHarvestStealEnabled !== null) {
        next.autoAcceptHarvestStealEnabled = !!cfg.autoAcceptHarvestStealEnabled;
    }

    if (cfg.autoAcceptHarvestStealHarvest !== undefined && cfg.autoAcceptHarvestStealHarvest !== null) {
        next.autoAcceptHarvestStealHarvest = normalizeAutoAcceptHarvestStealHarvest(
            cfg.autoAcceptHarvestStealHarvest,
            next.autoAcceptHarvestStealHarvest,
        );
    }

    if (cfg.autoAcceptHarvestStealSteal !== undefined && cfg.autoAcceptHarvestStealSteal !== null) {
        next.autoAcceptHarvestStealSteal = normalizeAutoAcceptHarvestStealSteal(
            cfg.autoAcceptHarvestStealSteal,
            next.autoAcceptHarvestStealSteal,
        );
    }

    // 大号/小号
    if (cfg.fnosAltAccount !== undefined && cfg.fnosAltAccount !== null) {
        next.fnosAltAccount = normalizeFnosAltAccount(cfg.fnosAltAccount, next.fnosAltAccount);
    }
    // 图鉴奖励自动领取 / 自动完成图鉴
    if (cfg.fnosIllustratedAuto !== undefined && cfg.fnosIllustratedAuto !== null) {
        const beforeIll = JSON.stringify(next.fnosIllustratedAuto || null);
        next.fnosIllustratedAuto = normalizeFnosIllustratedAuto(cfg.fnosIllustratedAuto, next.fnosIllustratedAuto);
        if (JSON.stringify(next.fnosIllustratedAuto) !== beforeIll) {
            try { require('../../services/fnos-illustrated-auto').onFnosIllustratedAutoConfigChanged(); } catch { /* ignore */ }
        }
    }
    if (cfg.fnosQiongniangAuto !== undefined && cfg.fnosQiongniangAuto !== null) {
        const beforeQiongniang = JSON.stringify(next.fnosQiongniangAuto || null);
        next.fnosQiongniangAuto = normalizeFnosQiongniangAuto(cfg.fnosQiongniangAuto, next.fnosQiongniangAuto);
        if (JSON.stringify(next.fnosQiongniangAuto) !== beforeQiongniang) {
            try { require('../../services/fnos-qiongniang-activity').onFnosQiongniangConfigChanged(); } catch { /* ignore */ }
        }
    }
    // 2026-11-16 牧场增强（等大号、图鉴、轮换值守、好友牧场）
    if (cfg.fnosRanch !== undefined && cfg.fnosRanch !== null) {
        const beforeYishu = !!(next.fnosRanch && next.fnosRanch.yishuAutoClaimSeed);
        const beforeLegacySolar = `${!!(next.fnosRanch && next.fnosRanch.solarAutoClaim)}|${!!(next.fnosRanch && next.fnosRanch.solarAutoAnswer)}`;
        const hadFnosSolar = !!(next.fnosSolar && typeof next.fnosSolar === 'object');
        next.fnosRanch = require('../../services/ranch/fnos-ranch').normalizeFnosRanch(cfg.fnosRanch, next.fnosRanch);
        // 2026-12-09 以薯换福开关变化后尽快检查一次
        if (!!next.fnosRanch.yishuAutoClaimSeed !== beforeYishu) {
            try { require('../../services/fnos-yishu-activity').onFnosYishuConfigChanged(); } catch { /* ignore */ }
        }
        // 2026-12-10 节令开关已迁到 fnosSolar。还没单独保存过时，旧字段变化仍要唤醒调度。
        if (!hadFnosSolar && cfg.fnosSolar == null && `${!!next.fnosRanch.solarAutoClaim}|${!!next.fnosRanch.solarAutoAnswer}` !== beforeLegacySolar) {
            try { require('../../services/fnos-solar-auto').onFnosSolarConfigChanged(); } catch { /* ignore */ }
        }
    }
    // 2026-12-10 节令日历（农场「设置 → 自动控制」）。牧场保存不带这个字段，因此不会盖掉。
    if (cfg.fnosSolar !== undefined && cfg.fnosSolar !== null) {
        const solar = require('../../services/fnos-solar-auto');
        const before = solar.resolveSolarSwitches(next);
        next.fnosSolar = solar.normalizeFnosSolar(cfg.fnosSolar);
        const after = solar.resolveSolarSwitches(next);
        if (`${before.claim}|${before.answer}` !== `${after.claim}|${after.answer}`) {
            try { solar.onFnosSolarConfigChanged(); } catch { /* ignore */ }
        }
    }
    // 2026-11-16 最后 X 块地只种牧草
    if (cfg.fnosGrassLands !== undefined && cfg.fnosGrassLands !== null) {
        next.fnosGrassLands = require('../../services/farm/fnos-grass-lands').normalizeFnosGrassLands(cfg.fnosGrassLands, next.fnosGrassLands);
    }
    // 偷收比
    if (cfg.fnosStealRatio !== undefined && cfg.fnosStealRatio !== null) {
        const beforeSteal = JSON.stringify(next.fnosStealRatio || null);
        next.fnosStealRatio = require('../../services/friend/fnos-steal-ratio').normalizeFnosStealRatio(cfg.fnosStealRatio, next.fnosStealRatio);
        if (JSON.stringify(next.fnosStealRatio) !== beforeSteal) {
            try { require('../../services/friend/fnos-steal-ratio').onFnosStealRatioConfigChanged(); } catch { /* ignore */ }
        }
    }

    // 2026-11-16 自己收菜优先 / 空闲时只保留心跳
    if (cfg.fnosQuietPriority !== undefined && cfg.fnosQuietPriority !== null) {
        next.fnosQuietPriority = require('../../services/fnos-quiet-priority').normalizeFnosQuietPriority(cfg.fnosQuietPriority, next.fnosQuietPriority);
    }

    if (cfg.travelAuto !== undefined && cfg.travelAuto !== null) {
        const beforeTravel = next.travelAuto !== false;
        next.travelAuto = !!cfg.travelAuto;
        if ((next.travelAuto !== false) !== beforeTravel) {
            try { require('../../services/travel-activity').onTravelAutoConfigChanged(); } catch { /* ignore */ }
        }
    }

    setAccountConfigSnapshot(accountId, next, persist);
    const theme = String(cfg.ui?.theme || '').toLowerCase();
    if ((theme === 'dark' || theme === 'light') && globalConfig.ui.theme !== theme) {
        if (persist) require('./global-config').setUITheme(theme);
        else globalConfig.ui.theme = theme;
    }
    if (cfg.knownFriendGids !== undefined && accountId) writeKnownFriendGidsCache(accountId, next.knownFriendGids);
    return getConfigSnapshot(accountId);
}

function setAutomation(key: string, value: unknown, accountId?: unknown): ReturnType<typeof applyConfigSnapshot> {
    return applyConfigSnapshot({ automation: { [key]: value } }, { accountId });
}

function isAutomationOn(key: string, accountId?: unknown): boolean {
    return !!(getAccountConfigSnapshot(accountId).automation as any)[key];
}

function getPreferredSeed(accountId?: unknown): number {
    return getAccountConfigSnapshot(accountId).preferredSeedId;
}

function getPlantingStrategy(accountId?: unknown): PlantingStrategy {
    return getAccountConfigSnapshot(accountId).plantingStrategy;
}

function getBagSeedPriority(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).bagSeedPriority || [])];
}

function getBagSeedMultiLandReservationEnabled(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).bagSeedMultiLandReservationEnabled;
}

function getBagSeedLandTypes(accountId?: unknown): Record<string, FertilizerLandType[]> {
    return cloneBagSeedLandTypes(getAccountConfigSnapshot(accountId).bagSeedLandTypes);
}

function getBagSeedFallbackStrategy(accountId?: unknown): BagSeedFallbackStrategy {
    return normalizeBagSeedFallbackStrategy(getAccountConfigSnapshot(accountId).bagSeedFallbackStrategy);
}

function getIntervals(accountId?: unknown): IntervalConfig {
    return { ...getAccountConfigSnapshot(accountId).intervals };
}

function getFriendQuietHours(accountId?: unknown): QuietHoursConfig {
    return { ...getAccountConfigSnapshot(accountId).friendQuietHours };
}

function getKnownFriendGids(accountId?: unknown): number[] {
    const config = getAccountConfigSnapshot(accountId);
    const configGids = config.knownFriendGids || [];

    if (configGids.length > 0) {
        return [...configGids];
    }

    const cachedGids = readKnownFriendGidsCache(accountId);
    if (cachedGids && cachedGids.length > 0) {
        return [...cachedGids];
    }

    return [];
}

function setKnownFriendGids(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    const normalizedGids = normalizeKnownFriendGids(list, next.knownFriendGids);
    next.knownFriendGids = normalizedGids;
    setAccountConfigSnapshot(accountId, next);

    writeKnownFriendGidsCache(accountId, normalizedGids);

    return [...normalizedGids];
}

function getKnownFriendGidSyncCooldownSec(accountId?: unknown): number {
    return normalizeKnownFriendGidSyncCooldownSec(getAccountConfigSnapshot(accountId).knownFriendGidSyncCooldownSec);
}

function setKnownFriendGidSyncCooldownSec(accountId: unknown, sec: unknown): number {
    const current = getAccountConfigSnapshot(accountId);
    const normalized = normalizeKnownFriendGidSyncCooldownSec(sec, current.knownFriendGidSyncCooldownSec);
    const next = normalizeAccountConfig({
        ...current,
        knownFriendGidSyncCooldownSec: normalized,
    }, sharedState.accountFallbackConfig);
    setAccountConfigSnapshot(accountId, next, true);
    return next.knownFriendGidSyncCooldownSec;
}

function getFriendsListCacheTtlSec(accountId?: unknown): number {
    return normalizeFriendsListCacheTtlSec(getAccountConfigSnapshot(accountId).friendsListCacheTtlSec);
}

function setFriendsListCacheTtlSec(accountId: unknown, sec: unknown): number {
    const current = getAccountConfigSnapshot(accountId);
    const normalized = normalizeFriendsListCacheTtlSec(sec, current.friendsListCacheTtlSec);
    const next = normalizeAccountConfig({
        ...current,
        friendsListCacheTtlSec: normalized,
    }, sharedState.accountFallbackConfig);
    setAccountConfigSnapshot(accountId, next, true);
    return next.friendsListCacheTtlSec;
}

function getFriendBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).friendBlacklist || [])];
}

function getFriendRabbitTargetGids(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).friendRabbitTargetGids || [])];
}

function setFriendRabbitTargetGids(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.friendRabbitTargetGids = normalizeKnownFriendGids(list);
    setAccountConfigSnapshot(accountId, next);
    return [...next.friendRabbitTargetGids];
}

function setFriendBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.friendBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.friendBlacklist];
}

function addFriendToBlacklist(accountId: unknown, gid: unknown): boolean {
    const gidNum = Number(gid);
    if (!gidNum || gidNum <= 0) return false;
    const current = getFriendBlacklist(accountId);
    if (current.includes(gidNum)) return false;
    const newList = [...current, gidNum];
    setFriendBlacklist(accountId, newList);
    return true;
}

function getRanchFriendBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).ranchFriendBlacklist || [])];
}

function setRanchFriendBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.ranchFriendBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.ranchFriendBlacklist];
}

function addRanchFriendToBlacklist(accountId: unknown, gid: unknown): boolean {
    const gidNum = Number(gid);
    if (!gidNum || gidNum <= 0) return false;
    const current = getRanchFriendBlacklist(accountId);
    if (current.includes(gidNum)) return false;
    setRanchFriendBlacklist(accountId, [...current, gidNum]);
    return true;
}

function getStealDelaySeconds(accountId?: unknown): number {
    return Math.max(0, Math.min(300, Number(getAccountConfigSnapshot(accountId).stealDelaySeconds) || 0));
}

function getPlantOrderRandom(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).plantOrderRandom;
}

function getPlantDelaySeconds(accountId?: unknown): number {
    return Math.max(0, Math.min(60, Number(getAccountConfigSnapshot(accountId).plantDelaySeconds) || 0));
}

function getFertilizerBuyOrganicCount(accountId?: unknown): number {
    return Math.max(0, Math.min(10000, Number(getAccountConfigSnapshot(accountId).fertilizerBuyOrganicCount) || 0));
}

function getFertilizerBuyOrganicThresholdHours(accountId?: unknown): number {
    return Math.max(0, Math.min(990, Number(getAccountConfigSnapshot(accountId).fertilizerBuyOrganicThresholdHours) || 0));
}

function getFertilizerBuyNormalCount(accountId?: unknown): number {
    return Math.max(0, Math.min(10000, Number(getAccountConfigSnapshot(accountId).fertilizerBuyNormalCount) || 0));
}

function getFertilizerBuyNormalThresholdHours(accountId?: unknown): number {
    return Math.max(0, Math.min(990, Number(getAccountConfigSnapshot(accountId).fertilizerBuyNormalThresholdHours) || 0));
}

function getFertilizerBuyCheckIntervalMinutes(accountId?: unknown): number {
    return Math.max(1, Math.min(1440, Number(getAccountConfigSnapshot(accountId).fertilizerBuyCheckIntervalMinutes) || 30));
}

function getAutoAcceptFriendMinLevel(accountId?: unknown): number {
    return normalizeAutoAcceptFriendMinLevel(getAccountConfigSnapshot(accountId).autoAcceptFriendMinLevel);
}

function getAutoAcceptRequireOwnLevel(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).autoAcceptRequireOwnLevel;
}

function getAutoAcceptHarvestStealEnabled(accountId?: unknown): boolean {
    return !!getAccountConfigSnapshot(accountId).autoAcceptHarvestStealEnabled;
}

function getAutoAcceptHarvestStealHarvest(accountId?: unknown): number {
    return normalizeAutoAcceptHarvestStealHarvest(getAccountConfigSnapshot(accountId).autoAcceptHarvestStealHarvest);
}

function getAutoAcceptHarvestStealSteal(accountId?: unknown): number {
    return normalizeAutoAcceptHarvestStealSteal(getAccountConfigSnapshot(accountId).autoAcceptHarvestStealSteal);
}

function getPlantBlacklist(accountId?: unknown): number[] {
    return [...(getAccountConfigSnapshot(accountId).plantBlacklist || [])];
}

function setPlantBlacklist(accountId: unknown, list: unknown[]): number[] {
    const current = getAccountConfigSnapshot(accountId);
    const next = normalizeAccountConfig(current, sharedState.accountFallbackConfig);
    next.plantBlacklist = Array.isArray(list) ? list.map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
    setAccountConfigSnapshot(accountId, next);
    return [...next.plantBlacklist];
}

function getDefaultAccountConfig(): AccountConfig {
    return cloneAccountConfig(sharedState.DEFAULT_ACCOUNT_CONFIG);
}

module.exports = {
    getAccountConfigSnapshot,
    setAccountConfigSnapshot,
    removeAccountConfig,
    ensureAccountConfig,
    getConfigSnapshot,
    applyConfigSnapshot,
    getAutomation,
    setAutomation,
    isAutomationOn,
    getPreferredSeed,
    getPlantingStrategy,
    getBagSeedPriority,
    getBagSeedMultiLandReservationEnabled,
    getBagSeedLandTypes,
    getBagSeedFallbackStrategy,
    getIntervals,
    getFriendQuietHours,
    getKnownFriendGids,
    setKnownFriendGids,
    getKnownFriendGidSyncCooldownSec,
    setKnownFriendGidSyncCooldownSec,
    getFriendsListCacheTtlSec,
    setFriendsListCacheTtlSec,
    getFriendBlacklist,
    setFriendBlacklist,
    getFriendRabbitTargetGids,
    setFriendRabbitTargetGids,
    addFriendToBlacklist,
    getRanchFriendBlacklist,
    setRanchFriendBlacklist,
    addRanchFriendToBlacklist,
    getStealDelaySeconds,
    getPlantOrderRandom,
    getPlantDelaySeconds,
    getFertilizerBuyOrganicCount,
    getFertilizerBuyOrganicThresholdHours,
    getFertilizerBuyNormalCount,
    getFertilizerBuyNormalThresholdHours,
    getFertilizerBuyCheckIntervalMinutes,
    getAutoAcceptFriendMinLevel,
    getAutoAcceptRequireOwnLevel,
    getAutoAcceptHarvestStealEnabled,
    getAutoAcceptHarvestStealHarvest,
    getAutoAcceptHarvestStealSteal,
    getPlantBlacklist,
    setPlantBlacklist,
    getDefaultAccountConfig,
};
