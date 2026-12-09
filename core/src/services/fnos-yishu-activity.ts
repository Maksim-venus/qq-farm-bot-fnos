export {};
/**
 * [fnos-fork] 2026-12-09 以薯换福（农场活动，组 2026111707 / 主活动 2026111708）
 *
 * 协议全部来自 2026-12-09 用户抓包（proto/yishu.proto），没有抓到的操作一律不发：
 * - ActivityService.GetGroup{group_id: 2026111707} → YishuGetGroupReply：活动时间（head.start_time / end_time / status）、
 *   今日状态 yishu.daily.seed_claimed、今日收购价 base_price / crit_bonus / price_rate_bp。
 * - ActivityService.Operate{id: 2026111708, cmd: 91, 191: {}} = 领取今日红薯种子（抓包领到 红薯种子 20307 ×28），
 *   回包 activity.yishu.daily.seed_claimed = true。
 * 抓包里还有、但这里不自动做的：cmd 92{192:{1:gid}} 查看某人的红薯铺（价格 / 每日接收额度）、cmd 95 含义未明（请求与回包都为空）、
 * cmd 97 兑换商店列表（只有 商品序号 / 价格 / 限购，没有物品）、cmd 98 分享暴击（要真的分享给好友，不代做）。
 * 卖蜜薯、兑换商品的请求抓包里没有，未实现；每日 24:00 服务器会按当日价自动卖出全部蜜薯。
 *
 * 开关：fnosRanch.yishuAutoClaimSeed（默认开，设置「飞牛增强」），约 30 分钟检查一次，当天领过后到次日 0 点（北京时间）前不再读；
 * 活动已结束（以服务器下发的 end_time 为准，未读到时用抓包里的 2026-12-09 23:59:59）后不再发任何请求。
 */

const GROUP_ID = '2026111707';
const MAIN_ID = '2026111708';
const CMD_CLAIM_SEED = 91;
/** 抓包（2026-12-09）里的活动结束时间：2026-12-09 23:59:59（北京时间） */
const KNOWN_END_SEC = 1796831999;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 20 * 1000;
const RETRY_MS = 10 * 60 * 1000;

const rt = { endSec: KNOWN_END_SEC, claimedDay: '', nextAt: 0, lastLog: '' };

function num(value: any): number {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;
    if (typeof value.toNumber === 'function') return value.toNumber();
    return Number(value) || 0;
}

function nowSec(): number {
    try { return num(require('../utils/utils').getServerTimeSec()) || Math.floor(Date.now() / 1000); } catch { return Math.floor(Date.now() / 1000); }
}

/** 北京时间日期键（活动每日 0 点重置） */
function beijingDay(sec: number): string {
    return new Date((sec + 8 * 3600) * 1000).toISOString().slice(0, 10);
}

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function itemText(items: any[]): string {
    const { getItemById, getItemName } = require('../config/gameConfig');
    const parts = (Array.isArray(items) ? items : []).filter(v => num(v?.count) > 0).map((v) => {
        const id = num(v.id);
        return `${getItemById(id)?.name || getItemName(id)} ×${num(v.count)}`;
    });
    return parts.join('、');
}

function stateDto(activity: any, serverSec: number) {
    const head = activity?.head || {};
    const yishu = activity?.yishu || {};
    const startSec = num(head.start_time);
    const endSec = num(head.end_time);
    return {
        id: String(head.id || ''),
        name: String(head.name || '以薯换福'),
        startSec,
        endSec,
        active: num(head.status) === 1 && (startSec <= 0 || serverSec >= startSec) && (endSec <= 0 || serverSec <= endSec),
        seedClaimed: !!yishu.daily?.seed_claimed,
        shared: !!yishu.daily?.shared,
        basePrice: num(yishu.base_price),
        critBonus: num(yishu.crit_bonus),
        priceRateBp: num(yishu.price_rate_bp),
    };
}

async function getYishuActivity() {
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = types.GetGroupRequest.encode({ group_id: Number(GROUP_ID) }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'GetGroup', body);
    const reply = types.YishuGetGroupReply.decode(response.body);
    const main = (reply.group?.children || []).find((c: any) => String(c.head?.id) === MAIN_ID);
    if (!main) fail('YISHU_UNAVAILABLE', '以薯换福活动数据暂不可用');
    return stateDto(main, nowSec());
}

async function claimYishuSeed() {
    const state = await getYishuActivity();
    if (!state.active) fail('YISHU_ENDED', '以薯换福尚未开始或已经结束');
    if (state.seedClaimed) fail('YISHU_NOT_CLAIMABLE', '今日红薯种子已领取');
    const { sendMsgAsync } = require('../utils/network');
    const { types } = require('../utils/proto');
    const body = types.YishuOperateRequest.encode({ id: Number(MAIN_ID), cmd: CMD_CLAIM_SEED, claim_seed: {} }).finish();
    const response = await sendMsgAsync('gamepb.activitypb.ActivityService', 'Operate', body);
    const reply = types.YishuOperateReply.decode(response.body);
    if (String(reply.id) !== MAIN_ID || num(reply.cmd) !== CMD_CLAIM_SEED || !reply.claim_seed || !reply.activity?.yishu?.daily?.seed_claimed) {
        fail('YISHU_RESULT_UNKNOWN', '领取回包未能确认，请到游戏里核对，勿重复领取');
    }
    return { items: (reply.claim_seed.items || []).map((v: any) => ({ id: num(v.id), count: num(v.count) })), activity: stateDto(reply.activity, nowSec()) };
}

function readEnabled(): boolean {
    try { return !!require('./fnos-fork-config').readFnosForkConfigs().ranch?.yishuAutoClaimSeed; } catch { return false; }
}

function log(message: string, meta: Record<string, any>, warn = false): void {
    try {
        const u = require('../utils/utils');
        (warn ? u.logWarn : u.log)('活动', message, { module: 'farm', event: 'fnos以薯换福', ...meta });
    } catch { /* ignore */ }
}

function logOnce(message: string, meta: Record<string, any>, warn = false): void {
    if (rt.lastLog === message) return;
    rt.lastLog = message;
    log(message, meta, warn);
}

/** 一次检查：返回是否领到了种子。nowMs 仅用于节流，活动时间与日期用服务器时间。 */
async function runYishuTick(nowMs: number = Date.now(), options: { force?: boolean } = {}): Promise<boolean> {
    if (!readEnabled()) return false;
    const sec = nowSec();
    if (rt.endSec > 0 && sec > rt.endSec) return false; // 活动已结束：不再发请求
    if (rt.claimedDay === beijingDay(sec)) return false; // 今天已领过
    if (!options.force && nowMs < rt.nextAt) return false;
    rt.nextAt = nowMs + CHECK_INTERVAL_MS;
    try {
        const state = await getYishuActivity();
        if (state.endSec > 0) rt.endSec = state.endSec;
        if (!state.active) return false;
        if (state.seedClaimed) { rt.claimedDay = beijingDay(sec); return false; }
        const done = await claimYishuSeed();
        rt.claimedDay = beijingDay(sec);
        rt.lastLog = '';
        log(`以薯换福：今日红薯种子已领取：${itemText(done.items) || '（回包未列出物品）'}`, { result: 'ok' });
        return true;
    } catch (e: any) {
        const code = e?.code;
        if (code === 'YISHU_NOT_CLAIMABLE') { rt.claimedDay = beijingDay(sec); return false; }
        if (code === 'YISHU_ENDED' || code === 'YISHU_UNAVAILABLE') return false;
        rt.nextAt = nowMs + RETRY_MS;
        logOnce(`以薯换福：领取红薯种子失败：${e?.message || e}，10 分钟后再试`, { result: 'error' }, true);
        return false;
    }
}

let activeScheduler: any = null;
let activeTick: (() => Promise<any>) | null = null;

function startFnosYishu(scheduler: any, runExclusive: (name: string, fn: () => Promise<any>) => Promise<any>): void {
    rt.lastLog = '';
    rt.nextAt = 0;
    const skip = () => {
        try { if (require('./fnos-quiet-priority').isFnosIdleActive()) return true; } catch { /* ignore */ }
        try { return !!require('./fnos-timetable').miscShouldWait(); } catch { return false; }
    };
    const tick = () => (skip() ? Promise.resolve(null) : runExclusive('fnos_yishu', () => runYishuTick())).catch(() => null);
    activeScheduler = scheduler;
    activeTick = tick;
    scheduler.setTimeoutTask('fnos_yishu_first', FIRST_TICK_DELAY_MS, tick);
    scheduler.setIntervalTask('fnos_yishu', CHECK_INTERVAL_MS, tick);
}

/** 开关变化后尽快检查一次 */
function onFnosYishuConfigChanged(): void {
    rt.nextAt = 0;
    rt.lastLog = '';
    if (activeScheduler && activeTick) {
        try { activeScheduler.setTimeoutTask('fnos_yishu_first', FIRST_TICK_DELAY_MS, activeTick); } catch { /* ignore */ }
    }
}

/** 测试用 */
function resetFnosYishuRuntime(): void {
    rt.endSec = KNOWN_END_SEC; rt.claimedDay = ''; rt.nextAt = 0; rt.lastLog = '';
}

module.exports = {
    GROUP_ID,
    MAIN_ID,
    CMD_CLAIM_SEED,
    KNOWN_END_SEC,
    getYishuActivity,
    claimYishuSeed,
    runYishuTick,
    startFnosYishu,
    onFnosYishuConfigChanged,
    resetFnosYishuRuntime,
    beijingDay,
};
