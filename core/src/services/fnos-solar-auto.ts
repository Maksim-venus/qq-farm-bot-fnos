export {};
/**
 * [fnos-fork] 2026-12-09 节令日历：自动领取 + 自动答题
 *
 * 游戏里「节令日历」（GotoJump 115 / uid Jieling）：每个节令开放约 7 天，期间可直接领一次基础奖励（例：大雪 山茶花种子 26084×20 + 点券 1002×200），
 * 从重阳（401）起每个节令带一道四选一题，答对再领一次奖励（例：26084×10 + 点券×100）；答错当天不能再答（quiz_wrong_today），
 * 错过的选项记在 wrong_options 里，次日可再答。季度奖励（ClaimSolarSeason）由服务器 reward_claimable 决定。
 *
 * 协议（gamepb.solartermspb.SolarTermsV2Service，proto/solartermspb.proto，上游 2026-10-16 按官方编码器写成）：
 * - GetSolarTermsV2{} → events[{id, window_status(1 未开放 / 2 开放中 / 3 已结束), open_start_time, open_end_time, rewards,
 *   question_rewards, direct_claimed, quiz_claimed, quiz_wrong_today, wrong_options}], server_time, seasons[...]
 * - ClaimSolarTermsV2{id} → {rewards, updated_event}
 * - AnswerSolarTerms{id, option_index（零起始）} → {correct, rewards, updated_event}
 * - ClaimSolarSeason{id} → {rewards, updated_season}
 * 2026-12-09 用户抓包（captures/1209-yishu #419-#430）实测：大雪 405 领取请求体 08 95 03，答题请求体 08 95 03 10 03（选 D，
 * 与官方配置 answer_index 3 一致），回包 correct=1、direct_claimed=1、quiz_claimed=1；读 / 领 / 答三个接口均已抓包确认。
 * ClaimSolarSeason 抓包里没有（当时各季度都没有季度奖励），只在服务器明确 reward_claimable 且带奖励时才发，未经抓包验证。
 *
 * 答案只取官方配置 SolarTerms.answer_index（activity-data/solar-calendar.json，2026-12-08 客户端包核对），
 * 配置里没有题 / 没有答案 / 答案已被服务器判错过（在 wrong_options 里）时跳过并写日志，绝不随机猜；
 * 自动答错一次后本次运行不再自动答该题（游戏当天也不让再答）。
 *
 * 写操作都走 solar-calendar.ts 的 operateSolarCalendar（与网页手动操作同一串行队列，提交前重新读状态核对窗口 / 已领 / 题目）。
 * 开关：fnosSolar.solarAutoClaim / fnosSolar.solarAutoAnswer（默认开，农场「设置 → 自动控制 → 节令日历」）。
 * 2026-12-10 从牧场 fnosRanch 挪过来。还没单独保存过 fnosSolar 的账号，继续读 fnosRanch 里的旧值。
 * 两个都关时不发任何请求。
 * 调度：启动约 25 秒后查一次；没有可做的事时睡到下一个节令开放（server open_start_time）或下一次北京时间 0 点（答错次日可再答），最长 6 小时；
 * 失败 10 分钟后重试。
 */

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 25 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const MAX_IDLE_MS = 6 * 3600 * 1000;
const OPEN_SLACK_SEC = 60;
const STEP_DELAY_MS = 1500;

const rt: { nextAt: number; lastLog: string; wrongAnswered: Set<number>; stepDelayMs: number } = {
    nextAt: 0, lastLog: '', wrongAnswered: new Set(), stepDelayMs: STEP_DELAY_MS,
};

function num(value: any): number {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;
    if (typeof value.toNumber === 'function') return value.toNumber();
    return Number(value) || 0;
}

export interface FnosSolarConfig {
    solarAutoClaim: boolean;
    solarAutoAnswer: boolean;
}

/** 缺字段默认开。只规范化传入对象，不会凭空造出一份设置。 */
function normalizeFnosSolar(input: unknown): FnosSolarConfig {
    const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input as Record<string, any> : {};
    return {
        solarAutoClaim: src.solarAutoClaim !== undefined ? !!src.solarAutoClaim : true,
        solarAutoAnswer: src.solarAutoAnswer !== undefined ? !!src.solarAutoAnswer : true,
    };
}

/**
 * 已保存 fnosSolar 时以它为准；否则沿用 fnosRanch.solarAutoClaim / solarAutoAnswer。
 * 这样升级前关掉的开关不会被默认值打开，牧场策略保存也不会把新值盖回去。
 */
function resolveSolarSwitches(snapshot: any): { claim: boolean; answer: boolean } {
    const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
    if (snap.fnosSolar && typeof snap.fnosSolar === 'object') {
        const solar = normalizeFnosSolar(snap.fnosSolar);
        return { claim: solar.solarAutoClaim, answer: solar.solarAutoAnswer };
    }
    const ranch = snap.fnosRanch && typeof snap.fnosRanch === 'object' ? snap.fnosRanch : {};
    return {
        claim: ranch.solarAutoClaim !== undefined ? !!ranch.solarAutoClaim : true,
        answer: ranch.solarAutoAnswer !== undefined ? !!ranch.solarAutoAnswer : true,
    };
}

function readSwitches(): { claim: boolean; answer: boolean } {
    try {
        const store = require('../models/store');
        return resolveSolarSwitches(store.getConfigSnapshot() || {});
    } catch { return { claim: false, answer: false }; }
}

function log(message: string, meta: Record<string, any>, warn = false): void {
    try {
        const u = require('../utils/utils');
        (warn ? u.logWarn : u.log)('活动', message, { module: 'farm', event: 'fnos节令日历', ...meta });
    } catch { /* ignore */ }
}

const onceKeys = new Set<string>();
/** 同一条提示（如「无答案跳过」）本次运行只写一次 */
function logOnce(key: string, message: string, meta: Record<string, any>, warn = false): void {
    if (onceKeys.has(key)) return;
    onceKeys.add(key);
    log(message, meta, warn);
}

function rewardText(items: any[]): string {
    return (Array.isArray(items) ? items : []).filter(v => num(v?.count) > 0).map(v => `${v.name || `物品 #${v.id}`} ×${num(v.count)}`).join('、');
}

function delay(ms: number): Promise<void> {
    return ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
}

/** 北京时间下一次 0 点（秒） */
function nextBeijingMidnight(sec: number): number {
    const day = 86400;
    return Math.floor((sec + 8 * 3600) / day) * day + day - 8 * 3600;
}

/** 根据日历决定能自动做什么；纯函数，便于测试。 */
function planSolarActions(calendar: any, switches: { claim: boolean; answer: boolean }, wrongAnswered: Set<number> = new Set()) {
    const actions: { action: 'claim' | 'answer' | 'season'; id: number; optionIndex?: number; question?: string; name: string }[] = [];
    const skipped: { id: number; name: string; reason: string }[] = [];
    for (const ev of calendar?.events || []) {
        if (switches.claim && ev.canClaim) actions.push({ action: 'claim', id: ev.id, name: ev.name });
        if (!switches.answer || !ev.canAnswer) continue;
        const idx = ev.answerIndex;
        if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= (ev.options || []).length) {
            skipped.push({ id: ev.id, name: ev.name, reason: '官方配置里没有这道题的答案' });
        } else if ((ev.wrongOptions || []).includes(idx)) {
            skipped.push({ id: ev.id, name: ev.name, reason: `配置答案 ${ev.options[idx]} 已被服务器判错过，可能题目已更新` });
        } else if (wrongAnswered.has(ev.id)) {
            skipped.push({ id: ev.id, name: ev.name, reason: '本次运行已自动答错过一次' });
        } else {
            actions.push({ action: 'answer', id: ev.id, optionIndex: idx, question: ev.question, name: ev.name });
        }
    }
    if (switches.claim) {
        for (const s of calendar?.seasons || []) {
            if (s.canClaim) actions.push({ action: 'season', id: s.id, name: s.name || `第 ${s.id} 季度` });
        }
    }
    return { actions, skipped };
}

/** 没事可做时下一次检查的时间（毫秒，本地时钟） */
function computeNextCheck(calendar: any, nowMs: number): number {
    const serverSec = num(calendar?.serverTime) || Math.floor(nowMs / 1000);
    const targets: number[] = [nextBeijingMidnight(serverSec) + OPEN_SLACK_SEC];
    for (const ev of calendar?.events || []) {
        const start = num(ev.startTime);
        if (start > serverSec) targets.push(start + OPEN_SLACK_SEC);
    }
    const waitMs = (Math.min(...targets) - serverSec) * 1000;
    return nowMs + Math.max(60 * 1000, Math.min(MAX_IDLE_MS, waitMs));
}

/** 一次检查：返回本次成功的写操作数。 */
async function runSolarTick(nowMs: number = Date.now(), options: { force?: boolean } = {}): Promise<number> {
    const switches = readSwitches();
    if (!switches.claim && !switches.answer) return 0;
    if (!options.force && nowMs < rt.nextAt) return 0;
    rt.nextAt = nowMs + CHECK_INTERVAL_MS;
    const svc = require('./solar-calendar');
    let done = 0;
    try {
        let calendar = await svc.getSolarCalendar();
        const { actions, skipped } = planSolarActions(calendar, switches, rt.wrongAnswered);
        for (const s of skipped) {
            logOnce(`skip:${s.id}:${s.reason}`, `节令日历：${s.name} 的题目不自动答：${s.reason}，请到游戏里手动作答`, { result: 'skip', termId: s.id }, true);
        }
        for (const a of actions) {
            if (a !== actions[0]) await delay(rt.stepDelayMs);
            if (a.action === 'answer') {
                const res = await svc.operateSolarCalendar('answer', { id: a.id, optionIndex: a.optionIndex, expectedQuestion: a.question });
                if (res.correct) {
                    done += 1;
                    log(`节令日历：${a.name} 答题正确，领到 ${rewardText(res.rewards) || '（回包未列出物品）'}`, { result: 'ok', termId: a.id });
                } else {
                    rt.wrongAnswered.add(a.id);
                    log(`节令日历：${a.name} 自动答题被判错（官方配置答案可能已更新），不再自动作答，请到游戏里手动答`, { result: 'wrong', termId: a.id }, true);
                }
            } else {
                const res = await svc.operateSolarCalendar(a.action, { id: a.id });
                done += 1;
                const what = a.action === 'season' ? `${a.name}季度奖励` : `${a.name}节令奖励`;
                log(`节令日历：${what}已领取：${rewardText(res.rewards) || '（回包未列出物品）'}`, { result: 'ok', termId: a.id, action: a.action });
            }
        }
        try { if (done > 0) calendar = await svc.getSolarCalendar(); } catch { /* 用旧状态估算下次检查 */ }
        const left = planSolarActions(calendar, switches, rt.wrongAnswered).actions.length;
        rt.nextAt = left > 0 ? nowMs + RETRY_MS : computeNextCheck(calendar, nowMs);
        rt.lastLog = '';
        return done;
    } catch (e: any) {
        rt.nextAt = nowMs + RETRY_MS;
        const message = `节令日历：自动${switches.answer ? '领取/答题' : '领取'}失败：${e?.message || e}，10 分钟后再试`;
        if (rt.lastLog !== message) { rt.lastLog = message; log(message, { result: 'error' }, true); }
        return done;
    }
}

let activeScheduler: any = null;
let activeTick: (() => Promise<any>) | null = null;

function startFnosSolarAuto(scheduler: any, runExclusive: (name: string, fn: () => Promise<any>) => Promise<any>): void {
    rt.lastLog = '';
    rt.nextAt = 0;
    const skip = () => {
        try { if (require('./fnos-quiet-priority').isFnosIdleActive()) return true; } catch { /* ignore */ }
        try { return !!require('./fnos-timetable').miscShouldWait(); } catch { return false; }
    };
    const tick = () => (skip() ? Promise.resolve(null) : runExclusive('fnos_solar', () => runSolarTick())).catch(() => null);
    activeScheduler = scheduler;
    activeTick = tick;
    scheduler.setTimeoutTask('fnos_solar_first', FIRST_TICK_DELAY_MS, tick);
    // 每 5 分钟醒一次，真正的请求由 rt.nextAt 节流（节令 0 点开放后约 1-6 分钟内领取）
    scheduler.setIntervalTask('fnos_solar', 5 * 60 * 1000, tick);
}

/** 开关变化后尽快检查一次 */
function onFnosSolarConfigChanged(): void {
    rt.nextAt = 0;
    rt.lastLog = '';
    rt.wrongAnswered.clear();
    onceKeys.clear();
    if (activeScheduler && activeTick) {
        try { activeScheduler.setTimeoutTask('fnos_solar_first', FIRST_TICK_DELAY_MS, activeTick); } catch { /* ignore */ }
    }
}

/** 测试用 */
function resetFnosSolarRuntime(options: { stepDelayMs?: number } = {}): void {
    rt.nextAt = 0; rt.lastLog = ''; rt.wrongAnswered.clear(); onceKeys.clear();
    rt.stepDelayMs = options.stepDelayMs ?? STEP_DELAY_MS;
}

module.exports = {
    normalizeFnosSolar,
    resolveSolarSwitches,
    planSolarActions,
    computeNextCheck,
    nextBeijingMidnight,
    runSolarTick,
    startFnosSolarAuto,
    onFnosSolarConfigChanged,
    resetFnosSolarRuntime,
    getNextCheckAt: () => rt.nextAt,
};
