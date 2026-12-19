export {};
/**
 * 琼酿换万金：每日领黑布林种子，用背包黑布林果实酿造、升级，分享后按 1.5 倍出售。
 *
 * 复用 QingMeiActivity 模板：
 * - 活动组 2026121700
 * - 子活动 type=4 每日领种子（grant 黑布林种子 20017）
 * - 子活动 type=12 且 extra.uid == "QingMeiActivity" 酿造
 *
 * 协议：
 * - ActivityService.List 发现活动
 * - Operate operate_type=7 刷新酿造状态
 * - Operate operate_type=4 field_103={grant_id} 领种子
 * - Operate operate_type=14 field_112 背包实例 uid+count 开始酿造
 * - Operate operate_type=15 升级，最多 max_rounds（默认 3）直到 finished
 * - ShareService.CheckCanShare / ReportShare(32, 216)
 * - Operate operate_type=16 sell_mode=2 分享 1.5 倍；不可分享时 sell_mode=1
 *
 * 开关默认开启。约 30 分钟检查一次；启动后稍延迟跑一次；空闲静默时暂停；
 * 活动未开放或已结束时静默返回。
 */

const GROUP_ID = '2026121700';
const DAILY_ACTIVITY_ID = '2026121701';
const BREW_ACTIVITY_ID = '2026121702';
const DAILY_TYPE = 4;
const BREW_TYPE = 12;
const ACTIVITY_UID = 'QingMeiActivity';
const FRUIT_ITEM_ID = 40017;
const SEED_ITEM_ID = 20017;
const REWARD_ITEM_ID = 1005;
const QUERY_OPERATE_TYPE = 7;
const CLAIM_SEED_OPERATE_TYPE = 4;
const START_BREW_OPERATE_TYPE = 14;
const CONTINUE_BREW_OPERATE_TYPE = 15;
const SETTLE_BREW_OPERATE_TYPE = 16;
const SHARE_SOURCE = 32;
const SHARE_SCENE = 216;
const SHARED_SELL_MODE = 2;
const NORMAL_SELL_MODE = 1;
const DEFAULT_MAX_ROUNDS = 3;
const DAILY_ALREADY_CLAIMED_CODE = 1034014;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 22 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const STEP_DELAY_MS = 400;
const MAX_BREW_CYCLES = 5;
/** 种子领取窗口结束：2026-12-24 23:59:59（北京时间） */
const KNOWN_SEED_END_SEC = 1798127999;
/** 酿造窗口结束：2026-12-25 23:59:59（北京时间） */
const KNOWN_BREW_END_SEC = 1798214399;
const KNOWN_BEGIN_SEC = 1797573600;

export interface FnosQiongniangAutoConfig {
    /** 兼容旧的总开关：自动领取或自动酿造任一开启时为 true */
    enabled: boolean;
    /** 自动领取每日黑布林种子 */
    autoClaim: boolean;
    /** 自动酿造：投入黑布林果实、升级并分享出售 */
    autoBrew: boolean;
}

const DEFAULT_FNOS_QIONGNIANG_AUTO: FnosQiongniangAutoConfig = { enabled: true, autoClaim: true, autoBrew: true };

const rt = {
    seedEndSec: KNOWN_SEED_END_SEC,
    brewEndSec: KNOWN_BREW_END_SEC,
    beginSec: KNOWN_BEGIN_SEC,
    claimedDay: '',
    nextAt: 0,
    lastLog: '',
    stepDelayMs: STEP_DELAY_MS,
};

function normalizeFnosQiongniangAuto(input: unknown, fallback: FnosQiongniangAutoConfig = DEFAULT_FNOS_QIONGNIANG_AUTO): FnosQiongniangAutoConfig {
    const base = { ...DEFAULT_FNOS_QIONGNIANG_AUTO, ...(fallback || {}) };
    const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input as Record<string, any> : {};
    // 旧配置只有 enabled：两个子开关都跟随它；新配置按子开关，缺的一项沿用旧值。
    const legacy = src.enabled !== undefined ? !!src.enabled : !!base.enabled;
    // 部分保存（只带子开关之一）时，没带的那一项沿用已保存的值，而不是旧总开关。
    const pick = (key: 'autoClaim' | 'autoBrew') => src[key] !== undefined
        ? !!src[key]
        : (src.enabled === undefined && base[key] !== undefined ? !!base[key] : legacy);
    const autoClaim = pick('autoClaim');
    const autoBrew = pick('autoBrew');
    return { enabled: autoClaim || autoBrew, autoClaim, autoBrew };
}

function num(value: any): number {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;
    if (typeof value.toNumber === 'function') return value.toNumber();
    return Number(value) || 0;
}

function idString(value: any): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && typeof value.toString === 'function') return String(value.toString());
    return String(value);
}

function nowSec(): number {
    try { return num(require('../utils/utils').getServerTimeSec()) || Math.floor(Date.now() / 1000); } catch { return Math.floor(Date.now() / 1000); }
}

function beijingDay(sec: number): string {
    return new Date((sec + 8 * 3600) * 1000).toISOString().slice(0, 10);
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

function extraUid(activity: any): string {
    const extra = parseExtra(activity?.extra);
    if (extra && typeof extra === 'object' && extra.uid) return String(extra.uid);
    const text = bytesToText(activity?.extra);
    return text.includes(ACTIVITY_UID) ? ACTIVITY_UID : '';
}

function readSwitches(): { autoClaim: boolean; autoBrew: boolean } {
    try {
        const store = require('../models/store');
        const cfg = normalizeFnosQiongniangAuto((store.getConfigSnapshot() || {}).fnosQiongniangAuto);
        return { autoClaim: cfg.autoClaim, autoBrew: cfg.autoBrew };
    } catch { return { autoClaim: false, autoBrew: false }; }
}

function log(message: string, meta: Record<string, any>, warn = false): void {
    try {
        const u = require('../utils/utils');
        (warn ? u.logWarn : u.log)('活动', message, { module: 'farm', event: '琼酿换万金', ...meta });
    } catch { /* ignore */ }
}

function logOnce(message: string, meta: Record<string, any>, warn = false): void {
    if (rt.lastLog === message) return;
    rt.lastLog = message;
    log(message, meta, warn);
}

function delay(ms: number): Promise<void> {
    return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

function flattenActivities(reply: any): any[] {
    const rows: any[] = [];
    for (const entry of Array.isArray(reply?.activities) ? reply.activities : []) {
        rows.push(entry);
        for (const child of Array.isArray(entry?.children) ? entry.children : []) rows.push(child);
    }
    return rows;
}

function contentOf(entry: any): any {
    return entry?.activity || entry || {};
}

function windowActive(content: any, serverSec: number): boolean {
    const begin = num(content?.begin_time);
    const end = num(content?.end_time);
    return (begin <= 0 || serverSec >= begin) && (end <= 0 || serverSec <= end);
}

function isBrewActivity(entry: any): boolean {
    const content = contentOf(entry);
    const type = num(content.type);
    const id = idString(content.activity_id);
    if (type === BREW_TYPE && extraUid(content) === ACTIVITY_UID) return true;
    return id === BREW_ACTIVITY_ID;
}

function isDailyActivity(entry: any, groupId: string): boolean {
    const content = contentOf(entry);
    const type = num(content.type);
    const id = idString(content.activity_id);
    const group = idString(content.group_id);
    if (id === DAILY_ACTIVITY_ID) return true;
    return type === DAILY_TYPE && (!groupId || group === groupId || group === GROUP_ID);
}

async function sendOperate(requestType: any, payload: any, expectedErrorCodes: number[] = []): Promise<any> {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = Buffer.from(requestType.encode(requestType.create(payload)).finish());
    const { body: replyBody } = await sendMsgAsync(
        'gamepb.activitypb.ActivityService',
        'Operate',
        body,
        { expectedErrorCodes },
    );
    return types.ActivityOperateReply.decode(replyBody);
}

async function listActivities(): Promise<any> {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = types.ActivityListRequest.encode({ game_scene_id: 1 }).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.activitypb.ActivityService', 'List', body);
    return types.ActivityListReply.decode(replyBody);
}

function discoverActivities(reply: any, serverSec: number) {
    const rows = flattenActivities(reply);
    const brewEntry = rows.find(isBrewActivity) || null;
    const brewContent = brewEntry ? contentOf(brewEntry) : null;
    const groupId = brewContent ? idString(brewContent.group_id) || GROUP_ID : GROUP_ID;
    const dailyEntry = rows.find(entry => isDailyActivity(entry, groupId)) || null;
    const dailyContent = dailyEntry ? contentOf(dailyEntry) : null;
    return {
        brewEntry,
        dailyEntry,
        brewId: brewContent ? idString(brewContent.activity_id) || BREW_ACTIVITY_ID : '',
        dailyId: dailyContent ? idString(dailyContent.activity_id) || DAILY_ACTIVITY_ID : '',
        brewActive: !!(brewContent && windowActive(brewContent, serverSec)),
        dailyActive: !!(dailyContent && windowActive(dailyContent, serverSec)),
        brewBegin: brewContent ? num(brewContent.begin_time) : 0,
        brewEnd: brewContent ? num(brewContent.end_time) : 0,
        dailyEnd: dailyContent ? num(dailyContent.end_time) : 0,
        dailySeed: dailyEntry?.qingmei_daily_seed || null,
        brew: brewEntry?.qingmei_brew || null,
        ingredientIds: ingredientIdsOf(brewEntry?.qingmei_brew),
    };
}

function ingredientIdsOf(brew: any): number[] {
    const ids = (Array.isArray(brew?.ingredient_item_ids) ? brew.ingredient_item_ids : [])
        .map(num)
        .filter((id: number) => id > 0);
    return ids.length > 0 ? ids : [FRUIT_ITEM_ID];
}

function brewState(brew: any) {
    const currentRound = num(brew?.current_round);
    const maxRounds = Math.max(1, num(brew?.max_rounds) || DEFAULT_MAX_ROUNDS);
    const started = num(brew?.base_gold) > 0;
    const finished = !!brew?.finished || (started && currentRound >= maxRounds);
    return { currentRound, maxRounds, started, finished, baseGold: num(brew?.base_gold) };
}

function collectFruitStacks(bagReply: any, itemIds: number[]): Array<{ uid: string; count: string }> {
    const { getBagItems } = require('./warehouse');
    const wanted = new Set(itemIds);
    return getBagItems(bagReply)
        .filter((item: any) => wanted.has(num(item?.id ?? item?.item_id)) && BigInt(idString(item?.count) || '0') > 0n && idString(item?.uid) !== '' && idString(item?.uid) !== '0')
        .map((item: any) => ({ uid: idString(item.uid), count: idString(item.count) }));
}

async function queryBrew(brewId: string): Promise<any> {
    const { types } = require('../utils/proto');
    return sendOperate(types.QueryActivityRequest, {
        activity_id: brewId,
        operate_type: QUERY_OPERATE_TYPE,
    });
}

async function claimDailySeed(dailyId: string, grantId: number): Promise<{ claimed: boolean; already: boolean; count: number }> {
    const { types } = require('../utils/proto');
    const { GatewayError } = require('../utils/network');
    try {
        const reply = await sendOperate(types.ClaimQingMeiDailySeedRequest, {
            activity_id: dailyId,
            operate_type: CLAIM_SEED_OPERATE_TYPE,
            params: { grant_id: grantId },
        }, [DAILY_ALREADY_CLAIMED_CODE]);
        const rewards = Array.isArray(reply?.rewards) ? reply.rewards : [];
        const seed = rewards.find((item: any) => num(item?.id) === SEED_ITEM_ID) || rewards[0];
        return { claimed: true, already: false, count: num(seed?.count) || 24 };
    } catch (error: any) {
        if (error instanceof GatewayError && error.code === DAILY_ALREADY_CLAIMED_CODE) {
            return { claimed: false, already: true, count: 0 };
        }
        if (Number(error?.code) === DAILY_ALREADY_CLAIMED_CODE) {
            return { claimed: false, already: true, count: 0 };
        }
        throw error;
    }
}

async function startBrew(brewId: string, ingredients: Array<{ uid: string; count: string }>): Promise<any> {
    const { types } = require('../utils/proto');
    return sendOperate(types.StartQingMeiBrewRequest, {
        activity_id: brewId,
        operate_type: START_BREW_OPERATE_TYPE,
        params: { ingredients },
    });
}

async function continueBrew(brewId: string): Promise<any> {
    const { types } = require('../utils/proto');
    return sendOperate(types.ContinueQingMeiBrewRequest, {
        activity_id: brewId,
        operate_type: CONTINUE_BREW_OPERATE_TYPE,
        params: {},
    });
}

async function settleBrew(brewId: string, sellMode: number): Promise<any> {
    const { types } = require('../utils/proto');
    return sendOperate(types.SettleQingMeiBrewRequest, {
        activity_id: brewId,
        operate_type: SETTLE_BREW_OPERATE_TYPE,
        params: { settlement_mode: sellMode },
    });
}

async function shareThenSettle(brewId: string): Promise<{ reply: any; shared: boolean; sellMode: number }> {
    const share = require('./share');
    let canShare = false;
    try {
        const check = await share.checkCanShare();
        canShare = !!(check && check.can_share);
    } catch (error: any) {
        logOnce(`琼酿换万金：检查分享次数失败，改为普通出售：${error?.message || error}`, { result: 'share_check_failed' }, true);
        canShare = false;
    }
    if (canShare) {
        try {
            await share.reportActivityShareAndWait(SHARE_SOURCE, SHARE_SCENE);
            const reply = await settleBrew(brewId, SHARED_SELL_MODE);
            return { reply, shared: true, sellMode: SHARED_SELL_MODE };
        } catch (error: any) {
            log(`琼酿换万金：分享上报失败，改为普通出售：${error?.message || error}`, { result: 'share_report_failed' }, true);
        }
    } else {
        log('琼酿换万金：今日分享次数已用完，改为普通出售', { result: 'share_unavailable' });
    }
    const reply = await settleBrew(brewId, NORMAL_SELL_MODE);
    return { reply, shared: false, sellMode: NORMAL_SELL_MODE };
}

function settlementAmount(reply: any): number {
    const settlement = reply?.qingmei_settlement || {};
    return num(settlement.total_gold) || num(settlement.reward?.count);
}

async function finishBrewCycle(brewId: string, brew: any): Promise<boolean> {
    let state = brewState(brew);
    let guard = 0;
    while (!state.finished && state.currentRound < state.maxRounds && guard < state.maxRounds + 1) {
        const reply = await continueBrew(brewId);
        const nextBrew = reply?.data?.qingmei_brew || {};
        const quote = reply?.qingmei_quote || {};
        state = brewState({
            ...nextBrew,
            current_round: num(nextBrew.current_round) || num(quote.round) || state.currentRound + 1,
            max_rounds: num(nextBrew.max_rounds) || state.maxRounds,
            finished: !!nextBrew.finished,
            base_gold: num(nextBrew.base_gold) || state.baseGold || 1,
        });
        guard += 1;
        await delay(rt.stepDelayMs);
    }
    if (!state.finished && state.currentRound < state.maxRounds) {
        throw new Error('升级未完成');
    }
    const settled = await shareThenSettle(brewId);
    const amount = settlementAmount(settled.reply);
    const rewardId = num(settled.reply?.qingmei_settlement?.reward?.id) || REWARD_ITEM_ID;
    const rewardName = rewardId === REWARD_ITEM_ID ? '金豆豆' : `物品 #${rewardId}`;
    log(
        settled.shared
            ? `琼酿换万金：分享出售成功（1.5倍），获得 ${rewardName} ×${amount || '?'}`
            : `琼酿换万金：普通出售成功，获得 ${rewardName} ×${amount || '?'}`,
        { result: 'ok', sellMode: settled.sellMode, amount },
    );
    return true;
}

async function runBrewIfPossible(discovered: any): Promise<boolean> {
    if (!discovered.brewActive || !discovered.brewId) return false;
    const query = await queryBrew(discovered.brewId);
    let brew = query?.data?.qingmei_brew || discovered.brew || {};
    const itemIds = ingredientIdsOf(brew).length ? ingredientIdsOf(brew) : discovered.ingredientIds;
    let acted = false;
    for (let cycle = 0; cycle < MAX_BREW_CYCLES; cycle += 1) {
        const state = brewState(brew);
        if (state.started) {
            await finishBrewCycle(discovered.brewId, brew);
            acted = true;
            const refreshed = await queryBrew(discovered.brewId);
            brew = refreshed?.data?.qingmei_brew || {};
            continue;
        }
        const { getBag } = require('./warehouse');
        const stacks = collectFruitStacks(await getBag({ fresh: true }), itemIds);
        if (stacks.length === 0) break;
        const started = await startBrew(discovered.brewId, stacks);
        const total = stacks.reduce((sum, item) => sum + Number(item.count || 0), 0);
        log(`琼酿换万金：已投入黑布林果实 ×${total} 开始酿造`, { result: 'ok', stacks: stacks.length, total });
        brew = started?.data?.qingmei_brew || { base_gold: num(started?.qingmei_brew_started?.base_gold) || 1, current_round: 0, max_rounds: DEFAULT_MAX_ROUNDS };
        await delay(rt.stepDelayMs);
        await finishBrewCycle(discovered.brewId, brew);
        acted = true;
        const refreshed = await queryBrew(discovered.brewId);
        brew = refreshed?.data?.qingmei_brew || {};
    }
    return acted;
}

async function runClaimIfPossible(discovered: any, serverSec: number): Promise<boolean> {
    if (!discovered.dailyActive || !discovered.dailyId) return false;
    if (rt.claimedDay === beijingDay(serverSec)) return false;
    let dailySeed = discovered.dailySeed || {};
    if (!dailySeed.claimed && num(dailySeed?.grant?.grant_id) <= 0) {
        try {
            const { types } = require('../utils/proto');
            const dailyReply = await sendOperate(types.QueryActivityRequest, {
                activity_id: discovered.dailyId,
                operate_type: QUERY_OPERATE_TYPE,
            });
            dailySeed = dailyReply?.data?.qingmei_daily_seed || dailySeed;
        } catch { /* 列表未带领取状态时再查一次，失败则本轮跳过 */ }
    }
    if (dailySeed.claimed) {
        rt.claimedDay = beijingDay(serverSec);
        return false;
    }
    const grantId = num(dailySeed?.grant?.grant_id);
    if (grantId <= 0) return false;
    const result = await claimDailySeed(discovered.dailyId, grantId);
    rt.claimedDay = beijingDay(serverSec);
    if (result.already) return false;
    log(`琼酿换万金：今日黑布林种子已领取 ×${result.count}`, { result: 'ok', grantId });
    return true;
}

/** 一次检查：返回是否做了领取或酿造。活动未开放或已结束时静默。 */
async function runQiongniangTick(nowMs: number = Date.now(), options: { force?: boolean } = {}): Promise<boolean> {
    const switches = readSwitches();
    if (!switches.autoClaim && !switches.autoBrew) return false;
    const sec = nowSec();
    if (rt.brewEndSec > 0 && sec > rt.brewEndSec) return false;
    if (rt.beginSec > 0 && sec < rt.beginSec) return false;
    if (!options.force && nowMs < rt.nextAt) return false;
    rt.nextAt = nowMs + CHECK_INTERVAL_MS;
    try {
        const listed = await listActivities();
        const discovered = discoverActivities(listed, sec);
        if (discovered.brewEnd > 0) rt.brewEndSec = discovered.brewEnd;
        if (discovered.dailyEnd > 0) rt.seedEndSec = discovered.dailyEnd;
        if (discovered.brewBegin > 0) rt.beginSec = discovered.brewBegin;
        if (!discovered.brewEntry && !discovered.dailyEntry) return false;
        if (!discovered.brewActive && !discovered.dailyActive) return false;
        let acted = false;
        if (switches.autoClaim && discovered.dailyActive) acted = (await runClaimIfPossible(discovered, sec)) || acted;
        if (switches.autoBrew && discovered.brewActive) acted = (await runBrewIfPossible(discovered)) || acted;
        if (acted) rt.lastLog = '';
        return acted;
    } catch (error: any) {
        rt.nextAt = nowMs + RETRY_MS;
        logOnce(`琼酿换万金：自动处理失败：${error?.message || error}，10 分钟后再试`, { result: 'error' }, true);
        return false;
    }
}

let activeScheduler: any = null;
let activeTick: (() => Promise<any>) | null = null;

function startFnosQiongniang(scheduler: any, runExclusive: (name: string, fn: () => Promise<any>) => Promise<any>): void {
    rt.lastLog = '';
    rt.nextAt = 0;
    const skip = () => {
        try { if (require('./fnos-quiet-priority').isFnosIdleActive()) return true; } catch { /* ignore */ }
        try { return !!require('./fnos-timetable').miscShouldWait(); } catch { return false; }
    };
    const tick = () => (skip() ? Promise.resolve(null) : runExclusive('fnos_qiongniang', () => runQiongniangTick())).catch(() => null);
    activeScheduler = scheduler;
    activeTick = tick;
    scheduler.setTimeoutTask('fnos_qiongniang_first', FIRST_TICK_DELAY_MS, tick);
    scheduler.setIntervalTask('fnos_qiongniang', CHECK_INTERVAL_MS, tick);
}

function onFnosQiongniangConfigChanged(): void {
    rt.nextAt = 0;
    rt.lastLog = '';
    if (activeScheduler && activeTick) {
        try { activeScheduler.setTimeoutTask('fnos_qiongniang_first', FIRST_TICK_DELAY_MS, activeTick); } catch { /* ignore */ }
    }
}

function resetFnosQiongniangRuntime(): void {
    rt.seedEndSec = KNOWN_SEED_END_SEC;
    rt.brewEndSec = KNOWN_BREW_END_SEC;
    rt.beginSec = KNOWN_BEGIN_SEC;
    rt.claimedDay = '';
    rt.nextAt = 0;
    rt.lastLog = '';
    rt.stepDelayMs = 0;
}

module.exports = {
    GROUP_ID,
    DAILY_ACTIVITY_ID,
    BREW_ACTIVITY_ID,
    FRUIT_ITEM_ID,
    SEED_ITEM_ID,
    SHARE_SOURCE,
    SHARE_SCENE,
    DEFAULT_FNOS_QIONGNIANG_AUTO,
    normalizeFnosQiongniangAuto,
    collectFruitStacks,
    discoverActivities,
    runQiongniangTick,
    startFnosQiongniang,
    onFnosQiongniangConfigChanged,
    resetFnosQiongniangRuntime,
    beijingDay,
};
