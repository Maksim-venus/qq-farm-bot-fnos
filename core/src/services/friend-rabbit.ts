/**
 * 好友农场放小兔子（item_id=6011）。
 * 协议与青蛙使坏瓶相同：进入好友农场后 CheckIntimacyWeeklyLimit，再 ItemService.Use。
 */

export {};

const protobufModule = require('protobufjs');
const { sendMsgAsync, getUserState, networkEvents } = require('../utils/network');
const { types } = require('../utils/proto');
const { toNum, getServerTimeSec, getSystemDateKey, log, logWarn } = require('../utils/utils');
const { isAutomationOn, getFriendBlacklist, getFriendRabbitTargetGids } = require('../models/store');
const { getBag, getBagItems } = require('./warehouse');
const { enterFriendFarm, leaveFriendFarm } = require('./friend/api');

const RABBIT_ITEM_ID = 6011;
const RABBIT_DURATION_SEC = 259200;
const DAILY_USE_LIMIT = 100;
const WEEKLY_INTIMACY_LIMIT = 500;
const DAILY_NOTIFY_KEY = 7;
const ENTER_REASON_RABBIT = 5;

class FriendRabbitBusinessError extends Error {
    code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = 'FriendRabbitBusinessError';
        this.code = code;
    }
}

function businessError(code: string, message: string): FriendRabbitBusinessError {
    return new FriendRabbitBusinessError(code, message);
}

let dailyDateKey = '';
let dailyUsed = 0;
let dailyLimit = DAILY_USE_LIMIT;
let dailyLimitFromNotify = false;
const placedRabbits = new Map<number, number>();
const friendSocialEvents = new Map<number, any[]>();

function resetDailyIfNeeded(nowMs: number = getServerTimeSec() * 1000): void {
    const key = getSystemDateKey(nowMs);
    if (dailyDateKey === key) return;
    dailyDateKey = key;
    dailyUsed = 0;
    dailyLimit = DAILY_USE_LIMIT;
    dailyLimitFromNotify = false;
}

function currentDailyUsed(): number {
    resetDailyIfNeeded();
    return dailyUsed;
}

function currentDailyLimit(): number {
    resetDailyIfNeeded();
    return dailyLimit > 0 ? dailyLimit : DAILY_USE_LIMIT;
}

function isDailyLimitReached(): boolean {
    return currentDailyUsed() >= currentDailyLimit();
}

function noteDailyUse(count: number = 1): void {
    resetDailyIfNeeded();
    dailyUsed = Math.max(0, dailyUsed + Math.max(0, count));
}

function applyItemUseDailyNotify(notify: any): void {
    resetDailyIfNeeded();
    const entries = [
        ...(Array.isArray(notify?.current) ? notify.current : []),
        ...(Array.isArray(notify?.previous) ? notify.previous : []),
    ];
    for (const entry of entries) {
        const key = toNum(entry?.type ?? entry?.key);
        const value = entry?.value || entry || {};
        const itemIds = Array.isArray(value.item_ids) ? value.item_ids.map(toNum) : [];
        const subtypes = Array.isArray(entry?.subtypes) ? entry.subtypes.map(toNum) : [];
        const matchesKey = key === DAILY_NOTIFY_KEY || subtypes.includes(DAILY_NOTIFY_KEY) || subtypes.includes(23);
        const matchesItem = itemIds.includes(RABBIT_ITEM_ID) || itemIds.includes(23);
        if (!matchesKey && !matchesItem) continue;
        const used = toNum(value.current ?? value.used ?? entry?.used);
        const limit = toNum(value.limit ?? value.daily_limit ?? entry?.daily_limit);
        if (used >= 0) dailyUsed = Math.max(dailyUsed, used);
        if (limit > 0) {
            dailyLimit = limit;
            dailyLimitFromNotify = true;
        }
        return;
    }
}

function rememberFriendSocialEvents(hostGid: number, events: any[]): void {
    const gid = toNum(hostGid);
    if (gid <= 0) return;
    friendSocialEvents.set(gid, Array.isArray(events) ? events : []);
    if (hasActiveRabbit(events)) {
        const expire = rabbitExpireTime(events);
        if (expire > 0) placedRabbits.set(gid, expire);
    }
}

function rabbitExpireTime(events: any[], nowSec: number = getServerTimeSec()): number {
    let expire = 0;
    for (const event of Array.isArray(events) ? events : []) {
        if (toNum(event?.item_id) !== RABBIT_ITEM_ID) continue;
        const explicit = toNum(event?.expire_time);
        const started = toNum(event?.timestamp);
        const candidate = explicit > 0 ? explicit : (started > 0 ? started + RABBIT_DURATION_SEC : nowSec + RABBIT_DURATION_SEC);
        if (candidate > expire) expire = candidate;
    }
    return expire;
}

function hasActiveRabbit(events: any[], nowSec: number = getServerTimeSec()): boolean {
    for (const event of Array.isArray(events) ? events : []) {
        if (toNum(event?.item_id) !== RABBIT_ITEM_ID) continue;
        const expire = toNum(event?.expire_time) || (toNum(event?.timestamp) > 0 ? toNum(event.timestamp) + RABBIT_DURATION_SEC : 0);
        if (expire <= 0 || expire > nowSec) return true;
    }
    return false;
}

function cachedRabbitActive(friendGid: number, nowSec: number = getServerTimeSec()): boolean {
    const expire = placedRabbits.get(toNum(friendGid)) || 0;
    if (expire <= 0) return false;
    if (expire <= nowSec) {
        placedRabbits.delete(toNum(friendGid));
        return false;
    }
    return true;
}

function decodeSocialEventChunk(chunk: Uint8Array): any[] {
    const events: any[] = [];
    if (!chunk || !types.FarmSocialEvent) return events;
    try {
        const event = types.FarmSocialEvent.decode(chunk);
        if (toNum(event?.item_id) > 0) {
            events.push(event);
            return events;
        }
    } catch { /* 可能是 FarmSocialEventsNotify 包装 */ }
    try {
        const notify = types.FarmSocialEventsNotify.decode(chunk);
        if (Array.isArray(notify?.social_events) && notify.social_events.length > 0) {
            return notify.social_events;
        }
    } catch { /* ignore */ }
    return events;
}

function extractEnterFarmSocialEvents(replyBody: Uint8Array): any[] {
    const events: any[] = [];
    if (!replyBody) return events;
    try {
        const reader = protobufModule.Reader.create(replyBody);
        while (reader.pos < reader.len) {
            const tag = reader.uint32();
            const field = tag >>> 3;
            const wire = tag & 7;
            if ((field === 14 || field === 12) && wire === 2) {
                events.push(...decodeSocialEventChunk(reader.bytes()));
            } else {
                reader.skipType(wire);
            }
        }
    } catch { /* 解析失败时当作没有社交事件，后续仍可靠本地缓存与服务器错误跳过 */ }
    return events;
}

function collectEnterSocialEvents(enterReply: any): any[] {
    if (Array.isArray(enterReply?.social_events) && enterReply.social_events.length > 0) {
        return enterReply.social_events;
    }
    if (Array.isArray(enterReply?.farmSocialEvents) && enterReply.farmSocialEvents.length > 0) {
        return enterReply.farmSocialEvents;
    }
    const nested = enterReply?.farm_social_events?.social_events;
    if (Array.isArray(nested) && nested.length > 0) return nested;
    return [];
}

function findRabbitStack(bagItems: any[]): any | null {
    const stacks = (Array.isArray(bagItems) ? bagItems : [])
        .filter((stack: any) => (
            toNum(stack?.id ?? stack?.item_id) === RABBIT_ITEM_ID
            && toNum(stack?.uid) > 0
            && toNum(stack?.count) > 0
            && !stack?.locked
        ))
        .sort((left: any, right: any) => {
            const leftExpire = toNum(left?.expire_time) || Number.MAX_SAFE_INTEGER;
            const rightExpire = toNum(right?.expire_time) || Number.MAX_SAFE_INTEGER;
            return leftExpire - rightExpire;
        });
    return stacks[0] || null;
}

function rabbitInventoryCount(bagItems: any[]): number {
    return (Array.isArray(bagItems) ? bagItems : [])
        .filter((stack: any) => (
            toNum(stack?.id ?? stack?.item_id) === RABBIT_ITEM_ID
            && toNum(stack?.uid) > 0
            && toNum(stack?.count) > 0
            && !stack?.locked
        ))
        .reduce((sum: number, stack: any) => sum + Math.max(0, toNum(stack?.count)), 0);
}

function weeklyLimitReached(reply: any): boolean {
    if (!reply || typeof reply !== 'object') return true;
    const remaining = toNum(reply.remaining);
    const gained = toNum(reply.weekly_gained);
    const limit = toNum(reply.weekly_limit) || WEEKLY_INTIMACY_LIMIT;
    // protobuf 缺省数字是 0，不能把 remaining=0 直接当成额度用尽。
    if (remaining > 0 && remaining < 10) return true;
    if (gained > 0 && gained + 10 > limit) return true;
    if (reply.can_add === true || reply.can_add === 1) return false;
    if (remaining >= 10) return false;
    if (reply.can_add === false || reply.can_add === 0) {
        if (toNum(reply.weekly_limit) > 0 || toNum(reply.reset_time) > 0 || toNum(reply.friend_gid) > 0) return true;
    }
    if (toNum(reply.weekly_limit) > 0 || toNum(reply.reset_time) > 0) return false;
    return true;
}

function readAltCoop(): { masterGid: number; badOnly: boolean } | null {
    try {
        const { getAltCoopSettings } = require('./friend/fnos-alt-coop');
        const coop = typeof getAltCoopSettings === 'function' ? getAltCoopSettings() : null;
        if (!coop) return null;
        return { masterGid: toNum(coop.masterGid), badOnly: !!coop.badOnly };
    } catch {
        return null;
    }
}

function canAutoPlaceRabbitOnFriend(friendGid: number, options: { accountId?: string; myGid?: number } = {}): boolean {
    const gid = toNum(friendGid);
    const myGid = toNum(options.myGid ?? getUserState()?.gid);
    if (gid <= 0 || (myGid > 0 && gid === myGid)) return false;
    const accountId = String(options.accountId || process.env.FARM_ACCOUNT_ID || '');
    const blacklist = typeof getFriendBlacklist === 'function' ? getFriendBlacklist(accountId) : [];
    if (Array.isArray(blacklist) && blacklist.map(toNum).includes(gid)) return false;
    const targets = typeof getFriendRabbitTargetGids === 'function' ? getFriendRabbitTargetGids(accountId) : [];
    if (Array.isArray(targets) && targets.length > 0 && !targets.map(toNum).includes(gid)) return false;
    const coop = readAltCoop();
    if (coop?.badOnly && coop.masterGid > 0 && gid !== coop.masterGid) return false;
    return true;
}

function isRabbitAlreadyPresent(friendGid: number, enterReply: any): boolean {
    const gid = toNum(friendGid);
    if (cachedRabbitActive(gid)) return true;
    const events = [
        ...collectEnterSocialEvents(enterReply),
        ...(friendSocialEvents.get(gid) || []),
    ];
    return hasActiveRabbit(events);
}

async function checkWeeklyIntimacyLimit(friendGid: number): Promise<any> {
    if (!types.CheckIntimacyWeeklyLimitRequest || !types.CheckIntimacyWeeklyLimitReply) {
        throw businessError('FRIEND_RABBIT_PROTO_UNAVAILABLE', '亲密度周上限协议未加载');
    }
    const request = types.CheckIntimacyWeeklyLimitRequest.create({
        friend_gid: friendGid,
        item_id: RABBIT_ITEM_ID,
    });
    const body = Buffer.from(types.CheckIntimacyWeeklyLimitRequest.encode(request).finish());
    const { body: replyBody } = await sendMsgAsync(
        'gamepb.closefriendpb.CloseFriendService',
        'CheckIntimacyWeeklyLimit',
        body,
    );
    return types.CheckIntimacyWeeklyLimitReply.decode(replyBody);
}

async function sendRabbitUse(friendGid: number, stack: any): Promise<any> {
    const uid = stack?.uid ?? stack?.raw?.uid;
    if (toNum(uid) <= 0) {
        throw businessError('FRIEND_RABBIT_UID_MISSING', '背包小兔子缺少实例 uid，已跳过以免用错道具');
    }
    const request = types.UseRequest.create({
        item: { id: RABBIT_ITEM_ID, count: 1, uid },
        target: { host_gid: friendGid, use_config_id: 0 },
    });
    const body = Buffer.from(types.UseRequest.encode(request).finish());
    const { body: replyBody } = await sendMsgAsync('gamepb.itempb.ItemService', 'Use', body);
    return types.UseReply.decode(replyBody);
}

function skipResult(reason: string, message: string): any {
    return { placed: false, skipped: true, reason, message };
}

async function placeRabbitOnEnteredFarm(params: {
    friendGid: number;
    friendName?: string;
    enterReply?: any;
    manual?: boolean;
}): Promise<any> {
    const friendGid = toNum(params.friendGid);
    const friendName = String(params.friendName || `GID:${friendGid}`);
    const manual = !!params.manual;

    if (friendGid <= 0) {
        const error = businessError('INVALID_FRIEND_RABBIT_GID', '好友 GID 无效');
        if (manual) throw error;
        return skipResult('invalid_gid', error.message);
    }
    if (isDailyLimitReached()) {
        const message = `今日社交道具使用已达上限 ${currentDailyLimit()} 次`;
        if (manual) throw businessError('FRIEND_RABBIT_DAILY_LIMIT', message);
        return skipResult('daily_limit', message);
    }
    if (isRabbitAlreadyPresent(friendGid, params.enterReply)) {
        const message = `${friendName} 的农场已有小兔子`;
        if (manual) throw businessError('FRIEND_RABBIT_ALREADY_PRESENT', message);
        return skipResult('already_present', message);
    }

    const bagReply = await getBag();
    const stack = findRabbitStack(getBagItems(bagReply));
    if (!stack) {
        const message = '背包中没有可用的小兔子';
        if (manual) throw businessError('FRIEND_RABBIT_UNAVAILABLE', message);
        return skipResult('no_inventory', message);
    }

    let weeklyReply: any;
    try {
        weeklyReply = await checkWeeklyIntimacyLimit(friendGid);
    } catch (error: any) {
        const message = error?.errorMessage || error?.message || '亲密度周上限检查失败';
        if (manual) throw businessError('FRIEND_RABBIT_WEEKLY_CHECK_FAILED', message);
        logWarn('好友', `检查 ${friendName} 亲密度周上限失败: ${message}`, {
            module: 'friend', event: '放兔子', result: 'skip', reason: 'weekly_check_failed', friendGid,
        });
        return skipResult('weekly_check_failed', message);
    }
    if (weeklyLimitReached(weeklyReply)) {
        const message = `${friendName} 本周亲密度已达上限`;
        if (manual) throw businessError('FRIEND_RABBIT_WEEKLY_LIMIT', message);
        return skipResult('weekly_limit', message);
    }

    try {
        const reply = await sendRabbitUse(friendGid, stack);
        noteDailyUse(1);
        const expire = getServerTimeSec() + RABBIT_DURATION_SEC;
        placedRabbits.set(friendGid, expire);
        rememberFriendSocialEvents(friendGid, [{
            item_id: RABBIT_ITEM_ID,
            visitor_gid: toNum(getUserState()?.gid),
            timestamp: getServerTimeSec(),
            expire_time: expire,
        }]);
        log('好友', `已在 ${friendName} 的农场放出小兔子`, {
            module: 'friend', event: '放兔子', result: 'ok', friendGid, friendName,
        });
        return {
            placed: true,
            skipped: false,
            reason: '',
            message: `已在${friendName}的农场放出小兔子`,
            reply,
            hostGid: String(friendGid),
            ownerName: friendName,
            itemId: String(RABBIT_ITEM_ID),
            itemName: '小兔子',
            targetKind: 'farm',
            protocol: 'item-use',
            successCount: 1,
            failureCount: 0,
        };
    } catch (error: any) {
        const serverMessage = String(error?.errorMessage || error?.message || '');
        if (/兔子|已存在|上限/.test(serverMessage)) {
            placedRabbits.set(friendGid, getServerTimeSec() + RABBIT_DURATION_SEC);
            if (manual) throw businessError('FRIEND_RABBIT_ALREADY_PRESENT', serverMessage || `${friendName} 的农场已有小兔子`);
            return skipResult('already_present', serverMessage || `${friendName} 的农场已有小兔子`);
        }
        if (manual) throw error;
        logWarn('好友', `在 ${friendName} 农场放兔子失败: ${serverMessage || '未知错误'}`, {
            module: 'friend', event: '放兔子', result: 'error', friendGid,
        });
        return skipResult('use_failed', serverMessage || '放兔子失败');
    }
}

async function tryAutoPlaceRabbit(friend: any, enterReply: any, options: { accountId?: string; myGid?: number } = {}): Promise<any> {
    if (!isAutomationOn('friend_rabbit')) return skipResult('disabled', '未开启自动给好友放小兔子');
    const friendGid = toNum(friend?.gid ?? friend);
    const friendName = String(friend?.name || friend?.remark || `GID:${friendGid}`);
    if (!canAutoPlaceRabbitOnFriend(friendGid, options)) {
        return skipResult('policy', '按黑名单或大小号规则跳过放兔子');
    }
    if (isDailyLimitReached()) return skipResult('daily_limit', `今日社交道具使用已达上限 ${currentDailyLimit()} 次`);
    return placeRabbitOnEnteredFarm({ friendGid, friendName, enterReply, manual: false });
}

async function placeRabbitManually(friendGidInput: unknown): Promise<any> {
    const friendGid = toNum(friendGidInput);
    if (friendGid <= 0) throw businessError('INVALID_FRIEND_RABBIT_GID', '好友 GID 无效');
    if (friendGid === toNum(getUserState()?.gid)) {
        throw businessError('INVALID_FRIEND_RABBIT_GID', '小兔子只能在好友农场使用');
    }
    if (isDailyLimitReached()) {
        throw businessError('FRIEND_RABBIT_DAILY_LIMIT', `今日社交道具使用已达上限 ${currentDailyLimit()} 次`);
    }
    const bagReply = await getBag();
    if (!findRabbitStack(getBagItems(bagReply))) {
        throw businessError('FRIEND_RABBIT_UNAVAILABLE', '背包中没有可用的小兔子');
    }

    const enterReply = await enterFriendFarm(friendGid, 'normal', ENTER_REASON_RABBIT);
    try {
        const ownerName = String(enterReply?.basic?.remark || enterReply?.basic?.name || `GID:${friendGid}`);
        const result = await placeRabbitOnEnteredFarm({
            friendGid,
            friendName: ownerName,
            enterReply,
            manual: true,
        });
        return {
            ...result,
            hostGid: String(friendGid),
            ownerName,
            itemId: String(RABBIT_ITEM_ID),
            itemName: '小兔子',
            targetKind: 'farm',
            protocol: 'item-use',
            requestedLandIds: [],
            usedLandIds: [],
            failedLandIds: [],
            successCount: 1,
            failureCount: 0,
            results: [{ landId: '', ok: true, code: '', message: result.message }],
            message: result.message,
        };
    } finally {
        await leaveFriendFarm(friendGid);
    }
}

async function canStartRabbitRound(): Promise<boolean> {
    if (!isAutomationOn('friend_rabbit')) return false;
    if (isDailyLimitReached()) return false;
    try {
        const bagReply = await getBag();
        return rabbitInventoryCount(getBagItems(bagReply)) > 0;
    } catch {
        return false;
    }
}

function remainingRabbitBudget(bagCount: number): number {
    resetDailyIfNeeded();
    return Math.max(0, Math.min(bagCount, currentDailyLimit() - currentDailyUsed()));
}

function appendRabbitOnlyVisits(plan: any, friends: any[], options: {
    myGid: number;
    blacklist: Set<number>;
    accountId?: string;
    budget: number;
}): any {
    if (!plan || !Array.isArray(plan.visits) || options.budget <= 0) return plan;
    const seen = new Set(plan.visits.map((visit: any) => toNum(visit.gid)));
    const extra: any[] = [];
    for (const friend of Array.isArray(friends) ? friends : []) {
        if (extra.length >= options.budget) break;
        const gid = toNum(friend?.gid);
        if (gid <= 0 || seen.has(gid)) continue;
        if (options.blacklist?.has(gid)) continue;
        if (!canAutoPlaceRabbitOnFriend(gid, { accountId: options.accountId, myGid: options.myGid })) continue;
        if (cachedRabbitActive(gid)) continue;
        seen.add(gid);
        extra.push({
            gid,
            name: (friend && (friend.remark || friend.name)) || `GID:${gid}`,
            level: toNum(friend?.level),
            stealNum: 0,
            helpNum: 0,
            dryNum: 0,
            weedNum: 0,
            insectNum: 0,
            wantSteal: false,
            wantHelp: false,
            wantBad: false,
            wantRabbit: true,
        });
    }
    plan.visits = [...plan.visits, ...extra];
    plan.rabbitOnlyCount = extra.length;
    return plan;
}

function resetFriendRabbitRuntime(): void {
    dailyDateKey = '';
    dailyUsed = 0;
    dailyLimit = DAILY_USE_LIMIT;
    dailyLimitFromNotify = false;
    placedRabbits.clear();
    friendSocialEvents.clear();
}

networkEvents.on('disconnected', () => {
    friendSocialEvents.clear();
});

module.exports = {
    RABBIT_ITEM_ID,
    RABBIT_DURATION_SEC,
    DAILY_USE_LIMIT,
    WEEKLY_INTIMACY_LIMIT,
    ENTER_REASON_RABBIT,
    FriendRabbitBusinessError,
    findRabbitStack,
    rabbitInventoryCount,
    weeklyLimitReached,
    isDailyLimitReached,
    currentDailyUsed,
    currentDailyLimit,
    noteDailyUse,
    applyItemUseDailyNotify,
    extractEnterFarmSocialEvents,
    rememberFriendSocialEvents,
    hasActiveRabbit,
    isRabbitAlreadyPresent,
    canAutoPlaceRabbitOnFriend,
    placeRabbitOnEnteredFarm,
    tryAutoPlaceRabbit,
    placeRabbitManually,
    canStartRabbitRound,
    remainingRabbitBudget,
    appendRabbitOnlyVisits,
    resetFriendRabbitRuntime,
    sendRabbitUse,
    checkWeeklyIntimacyLimit,
    dailyLimitFromNotify: () => dailyLimitFromNotify,
};
