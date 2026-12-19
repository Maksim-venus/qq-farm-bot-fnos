export {};
/**
 * 川蜀纪行：自动领取初始道具、放置食物和玩具出发旅行、领取通行证奖励。
 *
 * 协议来自 2026-12-19 抓包（proto/travelpb.proto）：
 * - TravelService.GetTravelInfo / ClaimInitialItem / PlaceItem
 * - ActivityService.List 识别 type=23 且 extra.uid=TravelBattlePassUI
 * - ActivityService.Operate(activity_id, operate_type=76) 一键领取通行证
 *
 * 返程领奖 RPC 本次未抓到。检测到返程待领时只写日志，不猜测方法名。
 */

const TRAVEL_SERVICE = 'gamepb.travelpb.TravelService';
const ACTIVITY_SERVICE = 'gamepb.activitypb.ActivityService';
const BATTLE_PASS_TYPE = 23;
const BATTLE_PASS_UID = 'TravelBattlePassUI';
const BATTLE_PASS_FALLBACK_ID = '2026122501';
const BATTLE_PASS_CLAIM_OPERATE = 76;
const INITIAL_ITEM_ALREADY_CLAIMED = 1049017;
const UNLOCK_LEVEL = 30;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 22 * 1000;
const RETURN_SLACK_MS = 15 * 1000;
const PLACE_SETTLE_MS = 2500;
const RETRY_MS = 10 * 60 * 1000;

const TRAVEL_FOOD_IDS = new Set([
    8010011, 8010014, 8010021, 8010024, 8010031, 8010034, 8010041, 8010044, 8010051, 8010054,
]);
const TRAVEL_TOY_IDS = new Set([
    70110000, 70110001, 70110003, 70110004, 70110008,
]);

/** 返程领奖预留：抓到 RPC 后再填 method，当前禁止猜测。 */
const TRAVEL_RETURN_CLAIM = {
    ready: false,
    service: TRAVEL_SERVICE,
    method: '',
};

const rt: {
    nextAt: number;
    travelNextAt: number;
    lastLog: string;
    activityOpen: boolean | null;
} = { nextAt: 0, travelNextAt: 0, lastLog: '', activityOpen: null };

function num(value: any): number {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;
    if (typeof value.toNumber === 'function') return value.toNumber();
    return Number(value) || 0;
}

function nowSec(): number {
    try { return num(require('../utils/utils').getServerTimeSec()) || Math.floor(Date.now() / 1000); } catch { return Math.floor(Date.now() / 1000); }
}

function bytesToText(value: any): string {
    if (!value) return '';
    if (typeof value === 'string') return value;
    try { return Buffer.from(value).toString('utf8'); } catch { return ''; }
}

function parseExtra(value: any): any {
    const text = bytesToText(value).trim();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
}

function extraUid(entry: any): string {
    const extra = parseExtra(entry?.activity?.extra ?? entry?.extra);
    if (extra && typeof extra === 'object' && extra.uid) return String(extra.uid);
    const nested = extra && typeof extra === 'object' ? extra.tips || extra.extra : null;
    if (nested && typeof nested === 'object' && nested.uid) return String(nested.uid);
    return '';
}

function flattenActivities(reply: any): any[] {
    const out: any[] = [];
    for (const group of reply?.activities || []) {
        out.push(group);
        for (const child of group?.children || []) out.push(child);
    }
    return out;
}

function isTravelFood(itemId: number): boolean {
    return TRAVEL_FOOD_IDS.has(itemId) || (itemId >= 8010000 && itemId < 8020000);
}

function isTravelToy(itemId: number): boolean {
    return TRAVEL_TOY_IDS.has(itemId) || (itemId >= 70110000 && itemId < 70120000);
}

function pickBagItem(bag: any[], pred: (id: number) => boolean): { item_id: number; count: number } | null {
    for (const item of Array.isArray(bag) ? bag : []) {
        const itemId = num(item?.item_id);
        const count = num(item?.count);
        if (itemId > 0 && count > 0 && pred(itemId)) return { item_id: itemId, count: 1 };
    }
    return null;
}

function petStatuses(info: any): Array<{ pet_id: number; status: number }> {
    return (info?.pets?.statuses || []).map((row: any) => ({ pet_id: num(row?.pet_id), status: num(row?.status) }));
}

function idlePetId(info: any): number {
    const idle = petStatuses(info).find(row => row.pet_id > 0 && row.status === 0);
    return idle ? idle.pet_id : 0;
}

function anyPetStatus(info: any, status: number): boolean {
    return petStatuses(info).some(row => row.status === status);
}

function unknownPetStatus(info: any): boolean {
    return petStatuses(info).some(row => row.status !== 0 && row.status !== 1 && row.status !== 2);
}

function pendingSlotFilled(info: any): boolean {
    const pending = info?.pending;
    if (!pending || typeof pending !== 'object') return false;
    return Object.keys(pending).length > 0;
}

function isTraveling(info: any): boolean {
    return num(info?.busy) === 1 || anyPetStatus(info, 2) || anyPetStatus(info, 1);
}

function isAwaitingReturnClaim(info: any, serverSec: number): boolean {
    if (unknownPetStatus(info)) return true;
    const returnAt = num(info?.pets?.return_at);
    if (anyPetStatus(info, 2) && returnAt > 0 && serverSec >= returnAt) return true;
    if (pendingSlotFilled(info) && !isTraveling(info)) return true;
    return false;
}

function hasClaimableInitialItems(info: any): boolean {
    return num(info?.initial_items?.claimable) === 1;
}

function claimableBattlePassTiers(entry: any): number[] {
    const tiers = entry?.growth_fund?.tiers || [];
    return tiers.filter((tier: any) => num(tier?.state) === 2).map((tier: any) => num(tier?.tier_id)).filter((id: number) => id > 0);
}

function activityWindowOpen(entry: any, serverSec: number): boolean {
    const activity = entry?.activity || entry || {};
    const begin = num(activity.begin_time);
    const end = num(activity.end_time);
    if (begin > 0 && serverSec < begin) return false;
    if (end > 0 && serverSec > end) return false;
    return true;
}

function findBattlePass(reply: any): any | null {
    const entries = flattenActivities(reply);
    const matched = entries.find((entry) => {
        const type = num(entry?.activity?.type);
        const uid = extraUid(entry);
        const id = String(entry?.activity?.activity_id || '');
        return (type === BATTLE_PASS_TYPE && uid === BATTLE_PASS_UID) || id === BATTLE_PASS_FALLBACK_ID;
    });
    return matched || null;
}

function playerLevel(): number {
    try { return num(require('./status').statusData?.level); } catch { return 0; }
}

function readEnabled(): boolean {
    try {
        const accountId = process.env.FARM_ACCOUNT_ID || '';
        const snap = require('../models/store').getConfigSnapshot(accountId);
        return snap?.travelAuto !== false;
    } catch {
        return true;
    }
}

function log(message: string, meta: Record<string, any> = {}, warn = false): void {
    try {
        const u = require('../utils/utils');
        (warn ? u.logWarn : u.log)('活动', message, { module: 'farm', event: '川蜀纪行', ...meta });
    } catch { /* ignore */ }
}

function logOnce(message: string, meta: Record<string, any> = {}, warn = false): void {
    if (rt.lastLog === message) return;
    rt.lastLog = message;
    log(message, meta, warn);
}

function itemText(items: any[]): string {
    try {
        const { getItemById, getItemName } = require('../config/gameConfig');
        return (Array.isArray(items) ? items : []).filter(v => num(v?.count) > 0).map((v) => {
            const id = num(v.id ?? v.item_id);
            return `${getItemById(id)?.name || getItemName(id)} ×${num(v.count)}`;
        }).join('、');
    } catch {
        return '';
    }
}

async function sendTravel(method: string, requestType: any, payload: any, expectedErrorCodes: number[] = []): Promise<any> {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = Buffer.from(requestType.encode(requestType.create(payload || {})).finish());
    const { body: replyBody } = await sendMsgAsync(TRAVEL_SERVICE, method, body, { expectedErrorCodes });
    const replyName = `${method}Reply`;
    return types[replyName] ? types[replyName].decode(replyBody) : {};
}

async function getTravelInfo(): Promise<any> {
    const { types } = require('../utils/proto');
    const reply = await sendTravel('GetTravelInfo', types.GetTravelInfoRequest, {});
    return reply?.info || {};
}

async function claimInitialItem(): Promise<any> {
    const { types } = require('../utils/proto');
    return sendTravel('ClaimInitialItem', types.ClaimInitialItemRequest, {}, [INITIAL_ITEM_ALREADY_CLAIMED]);
}

async function placeTravelItem(foodId: number, gearId: number, petId: number): Promise<any> {
    const { types } = require('../utils/proto');
    return sendTravel('PlaceItem', types.PlaceItemRequest, {
        food: { item_id: foodId, count: 1 },
        gear: { item_id: gearId, count: 1 },
        pet_id: petId,
        field_4: 0,
        field_5: 0,
        field_6: '',
    });
}

async function listActivities(): Promise<any> {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = types.ActivityListRequest.encode({ game_scene_id: 1 }).finish();
    const response = await sendMsgAsync(ACTIVITY_SERVICE, 'List', body);
    return types.ActivityListReply.decode(response.body);
}

async function claimBattlePass(activityId: string): Promise<any> {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = types.QueryActivityRequest.encode({
        activity_id: Number(activityId),
        operate_type: BATTLE_PASS_CLAIM_OPERATE,
    }).finish();
    const response = await sendMsgAsync(ACTIVITY_SERVICE, 'Operate', body);
    return types.ActivityOperateReply.decode(response.body);
}

/**
 * 返程领奖预留入口。RPC 未抓到前直接返回，不发送任何猜测请求。
 */
async function claimTravelReturnReward(_info?: any): Promise<boolean> {
    if (!TRAVEL_RETURN_CLAIM.ready || !TRAVEL_RETURN_CLAIM.method) return false;
    return false;
}

function scheduleTravelFollowUp(delayMs: number): void {
    if (!activeScheduler || delayMs <= 0) return;
    try {
        activeScheduler.setTimeoutTask('travel_auto_follow', delayMs, () => (
            activeTick ? activeTick() : Promise.resolve(null)
        ));
    } catch { /* ignore */ }
}

async function runTravelTick(nowMs: number = Date.now(), options: { force?: boolean } = {}): Promise<{ claimedInitial: boolean; placed: boolean; claimedPass: boolean; skippedTravel: boolean; awaitingReturn: boolean }> {
    const result = { claimedInitial: false, placed: false, claimedPass: false, skippedTravel: false, awaitingReturn: false };
    if (!readEnabled()) return result;
    if (!options.force && nowMs < rt.nextAt) return result;

    const level = playerLevel();
    if (level > 0 && level < UNLOCK_LEVEL) {
        rt.nextAt = nowMs + CHECK_INTERVAL_MS;
        return result;
    }

    rt.nextAt = nowMs + CHECK_INTERVAL_MS;
    const serverSec = nowSec();

    let battlePass: any = null;
    try {
        const list = await listActivities();
        battlePass = findBattlePass(list);
        if (!battlePass || !activityWindowOpen(battlePass, serverSec)) {
            rt.activityOpen = false;
            return result;
        }
        rt.activityOpen = true;
        const activityId = String(battlePass.activity?.activity_id || BATTLE_PASS_FALLBACK_ID);
        if (claimableBattlePassTiers(battlePass).length > 0) {
            const reply = await claimBattlePass(activityId);
            result.claimedPass = true;
            const awards = reply?.growth_fund_claim?.awards || reply?.rewards || [];
            rt.lastLog = '';
            log(`川蜀纪行：通行证奖励已领取${itemText(awards) ? `：${itemText(awards)}` : ''}`, { result: 'ok' });
        }
    } catch (e: any) {
        rt.nextAt = nowMs + RETRY_MS;
        logOnce(`川蜀纪行：读取活动失败：${e?.message || e}，10 分钟后再试`, { result: 'error' }, true);
        return result;
    }

    if (!options.force && rt.travelNextAt > nowMs) {
        result.skippedTravel = true;
        return result;
    }

    try {
        let info = await getTravelInfo();
        if (hasClaimableInitialItems(info)) {
            try {
                const claimed = await claimInitialItem();
                info = claimed?.info || await getTravelInfo();
                result.claimedInitial = true;
                rt.lastLog = '';
                log('川蜀纪行：初始道具已领取', { result: 'ok' });
            } catch (e: any) {
                if (num(e?.code) === INITIAL_ITEM_ALREADY_CLAIMED) {
                    info = await getTravelInfo();
                } else {
                    throw e;
                }
            }
        }

        if (isAwaitingReturnClaim(info, serverSec)) {
            result.awaitingReturn = true;
            await claimTravelReturnReward(info);
            logOnce('川蜀纪行：宠物已返程，旅行奖励领取协议尚未抓到，已跳过自动领取', { result: 'pending' });
            rt.travelNextAt = nowMs + CHECK_INTERVAL_MS;
            return result;
        }

        if (anyPetStatus(info, 2) || (num(info?.busy) === 1 && !anyPetStatus(info, 0) && !anyPetStatus(info, 1))) {
            result.skippedTravel = true;
            const returnAt = num(info?.pets?.return_at);
            const remainMs = returnAt > serverSec ? (returnAt - serverSec) * 1000 + RETURN_SLACK_MS : CHECK_INTERVAL_MS;
            rt.travelNextAt = nowMs + remainMs;
            scheduleTravelFollowUp(remainMs);
            return result;
        }

        if (anyPetStatus(info, 1)) {
            result.skippedTravel = true;
            rt.travelNextAt = nowMs + PLACE_SETTLE_MS;
            scheduleTravelFollowUp(PLACE_SETTLE_MS);
            return result;
        }

        const food = pickBagItem(info?.bag, isTravelFood);
        const toy = pickBagItem(info?.bag, isTravelToy);
        const petId = idlePetId(info);
        if (!food) {
            logOnce('川蜀纪行：旅行背包没有可用食物，暂不出发', { result: 'skip' });
            return result;
        }
        if (!toy) {
            logOnce('川蜀纪行：旅行背包没有可用装备，已抓包请求需要同时放置玩具，暂不出发', { result: 'skip' });
            return result;
        }
        if (!petId) {
            logOnce('川蜀纪行：没有空闲宠物，暂不出发', { result: 'skip' });
            return result;
        }

        const placed = await placeTravelItem(food.item_id, toy.item_id, petId);
        result.placed = true;
        rt.lastLog = '';
        log(`川蜀纪行：已放置食物 ${food.item_id} 与玩具 ${toy.item_id}，宠物 ${petId} 出发旅行`, { result: 'ok' });
        info = placed?.info || info;
        const returnAt = num(info?.pets?.return_at);
        if (returnAt > serverSec) {
            const remainMs = (returnAt - serverSec) * 1000 + RETURN_SLACK_MS;
            rt.travelNextAt = nowMs + remainMs;
            scheduleTravelFollowUp(remainMs);
        } else {
            rt.travelNextAt = nowMs + PLACE_SETTLE_MS;
            scheduleTravelFollowUp(PLACE_SETTLE_MS);
        }
        return result;
    } catch (e: any) {
        rt.nextAt = nowMs + RETRY_MS;
        logOnce(`川蜀纪行：旅行检查失败：${e?.message || e}，10 分钟后再试`, { result: 'error' }, true);
        return result;
    }
}

let activeScheduler: any = null;
let activeTick: (() => Promise<any>) | null = null;

function startTravelAuto(scheduler: any, runExclusive: (name: string, fn: () => Promise<any>) => Promise<any>): void {
    rt.lastLog = '';
    rt.nextAt = 0;
    rt.travelNextAt = 0;
    rt.activityOpen = null;
    const skip = () => {
        try { if (require('./fnos-quiet-priority').isFnosIdleActive()) return true; } catch { /* ignore */ }
        try { return !!require('./fnos-timetable').miscShouldWait(); } catch { return false; }
    };
    const tick = () => (skip() ? Promise.resolve(null) : runExclusive('travel_auto', () => runTravelTick())).catch(() => null);
    activeScheduler = scheduler;
    activeTick = tick;
    scheduler.setTimeoutTask('travel_auto_first', FIRST_TICK_DELAY_MS, tick);
    scheduler.setIntervalTask('travel_auto', CHECK_INTERVAL_MS, tick);
}

function onTravelAutoConfigChanged(): void {
    rt.nextAt = 0;
    rt.travelNextAt = 0;
    rt.lastLog = '';
    if (activeScheduler && activeTick) {
        try { activeScheduler.setTimeoutTask('travel_auto_first', FIRST_TICK_DELAY_MS, activeTick); } catch { /* ignore */ }
    }
}

function resetTravelAutoRuntime(): void {
    rt.nextAt = 0;
    rt.travelNextAt = 0;
    rt.lastLog = '';
    rt.activityOpen = null;
}

function normalizeTravelAuto(input: unknown, fallback = true): boolean {
    if (input === undefined || input === null) return fallback !== false;
    return !!input;
}


function itemName(itemId: number): string {
    try {
        const { getItemById, getItemName } = require('../config/gameConfig');
        return String(getItemById(itemId)?.name || getItemName(itemId) || ('物品 #' + itemId));
    } catch {
        return '物品 #' + itemId;
    }
}

function stackDto(stack: any) {
    const itemId = num(stack?.item_id);
    if (itemId <= 0) return null;
    return { itemId, name: itemName(itemId), count: num(stack?.count) };
}

/**
 * 活动中心「川蜀纪行」详情页的只读状态：通行证进度与可领档位、宠物旅行状态、旅行背包。
 * 只查询，不做任何领取或放置。
 */
async function getTravelActivityStatus(): Promise<any> {
    const serverSec = nowSec();
    const accountId = process.env.FARM_ACCOUNT_ID || '';
    let autoEnabled = true;
    try { autoEnabled = require('../models/store').getConfigSnapshot(accountId)?.travelAuto !== false; } catch { /* ignore */ }
    const result: any = {
        title: '川蜀纪行',
        activityId: BATTLE_PASS_FALLBACK_ID,
        groupId: '2026122500',
        startTime: null,
        endTime: null,
        active: false,
        autoEnabled,
        unlockLevel: UNLOCK_LEVEL,
        playerLevel: playerLevel(),
        pass: null,
        travel: null,
        travelError: '',
        returnClaimSupported: !!TRAVEL_RETURN_CLAIM.ready,
        serverTime: serverSec,
    };
    let battlePass: any = null;
    try {
        battlePass = findBattlePass(await listActivities());
    } catch (e: any) {
        throw new Error('读取川蜀纪行活动失败：' + (e?.message || e));
    }
    if (battlePass) {
        const activity = battlePass.activity || {};
        result.activityId = String(activity.activity_id || BATTLE_PASS_FALLBACK_ID);
        result.startTime = num(activity.begin_time) > 0 ? num(activity.begin_time) * 1000 : null;
        result.endTime = num(activity.end_time) > 0 ? num(activity.end_time) * 1000 : null;
        result.active = activityWindowOpen(battlePass, serverSec);
        const tiers = Array.isArray(battlePass?.growth_fund?.tiers) ? battlePass.growth_fund.tiers : [];
        const count = (state: number) => tiers.filter((tier: any) => num(tier?.state) === state).length;
        result.pass = {
            tierCount: tiers.length,
            claimedCount: count(3),
            claimableCount: claimableBattlePassTiers(battlePass).length,
            unlockedCount: tiers.filter((tier: any) => num(tier?.state) === 2 || num(tier?.state) === 3).length,
        };
    }
    try {
        const info = await getTravelInfo();
        const statuses = petStatuses(info);
        let state = 'idle';
        if (isAwaitingReturnClaim(info, serverSec)) state = 'returned';
        else if (anyPetStatus(info, 2) || (num(info?.busy) === 1 && !anyPetStatus(info, 0) && !anyPetStatus(info, 1))) state = 'traveling';
        else if (anyPetStatus(info, 1)) state = 'preparing';
        const travelingPet = statuses.find(row => row.status === 2 || row.status === 1);
        result.travel = {
            state,
            unlocked: num(info?.unlock?.unlocked) !== 0,
            petCount: statuses.length,
            petId: travelingPet ? travelingPet.pet_id : idlePetId(info),
            departedAt: num(info?.pets?.departed_at) > 0 ? num(info?.pets?.departed_at) * 1000 : null,
            returnAt: num(info?.pets?.return_at) > 0 ? num(info?.pets?.return_at) * 1000 : null,
            initialItemsClaimable: hasClaimableInitialItems(info),
            placedFood: stackDto(info?.placed?.food),
            placedGear: stackDto(info?.placed?.gear),
            bag: (Array.isArray(info?.bag) ? info.bag : []).map(stackDto).filter(Boolean),
        };
    } catch (e: any) {
        result.travelError = '读取宠物旅行状态失败：' + (e?.message || e);
    }
    return result;
}

module.exports = {
    TRAVEL_SERVICE,
    BATTLE_PASS_FALLBACK_ID,
    BATTLE_PASS_CLAIM_OPERATE,
    INITIAL_ITEM_ALREADY_CLAIMED,
    TRAVEL_RETURN_CLAIM,
    TRAVEL_FOOD_IDS,
    TRAVEL_TOY_IDS,
    findBattlePass,
    pickBagItem,
    isTravelFood,
    isTravelToy,
    isAwaitingReturnClaim,
    hasClaimableInitialItems,
    claimableBattlePassTiers,
    getTravelInfo,
    claimInitialItem,
    placeTravelItem,
    claimBattlePass,
    claimTravelReturnReward,
    runTravelTick,
    startTravelAuto,
    onTravelAutoConfigChanged,
    resetTravelAutoRuntime,
    normalizeTravelAuto,
    readEnabled,
    getTravelActivityStatus,
};
