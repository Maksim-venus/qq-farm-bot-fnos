// [fnos-fork] 2026-12-09 节令日历：自动领取 + 自动答题（SolarTermsV2Service）。
// 回包按 2026-12-09 抓包（captures/1209-yishu #419-#430）的字段结构用 proto 现编，不含任何身份信息。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fnos-solar-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
process.env.FARM_ACCOUNT_ID = '7';
const dist = rel => require.resolve(path.join('..', 'dist', rel));
const mock = (rel, exports) => { const id = dist(rel); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const logs = [];
const realUtils = require('../dist/utils/utils');
mock('utils/utils', { ...realUtils, log: (t, m) => logs.push(`${t}|${m}`), logWarn: (t, m) => logs.push(`WARN|${t}|${m}`) });
const { loadProto, types } = require('../dist/utils/proto');

const SERVER_NOW = 1796795241; // 抓包 server_time：2026-12-09 13:47（北京时间）
const net = { calls: [], events: [], seasons: [], fail: null, judge: null };
function reset() {
    logs.length = 0;
    net.calls = []; net.fail = null; net.judge = null;
    net.events = [
        { id: 404, window_status: 3, open_start_time: 1795276800, open_end_time: 1795881599, rewards: [{ id: 26038, count: 20 }], question_rewards: [{ id: 26038, count: 10 }], direct_claimed: true, quiz_claimed: true },
        { id: 405, window_status: 2, open_start_time: 1796572800, open_end_time: 1797177599, rewards: [{ id: 26084, count: 20 }, { id: 1002, count: 200 }], question_rewards: [{ id: 26084, count: 10 }, { id: 1002, count: 100 }] },
        { id: 406, window_status: 1, open_start_time: 1797868800, open_end_time: 1798473599, rewards: [{ id: 26086, count: 20 }, { id: 1002, count: 200 }], question_rewards: [{ id: 26086, count: 10 }, { id: 1002, count: 100 }] },
    ];
    net.seasons = [{ id: 4, event_ids: [304, 401, 402, 403, 404, 405], lit_count: 4, total_count: 6, current: true }];
    solar.resetFnosSolarRuntime({ stepDelayMs: 0 });
}
mock('utils/network', {
    getUserState: () => ({ gid: 1 }), getWsErrorState: () => ({}), getWs: () => null, invalidateGameScene: () => {},
    sendMsgAsync: async (service, method, body) => {
        assert.equal(service, 'gamepb.solartermspb.SolarTermsV2Service');
        net.calls.push({ method, hex: Buffer.from(body).toString('hex') });
        if (net.fail) throw new Error(net.fail);
        const req = types[`${method}Request`].toObject(types[`${method}Request`].decode(body), { longs: Number });
        let reply;
        if (method === 'GetSolarTermsV2') reply = { events: net.events, server_time: SERVER_NOW, default_event_id: 405, seasons: net.seasons, entry_red_dot: true };
        else if (method === 'ClaimSolarTermsV2') {
            const ev = net.events.find(e => e.id === req.id); ev.direct_claimed = true;
            reply = { rewards: ev.rewards, updated_event: ev };
        } else if (method === 'AnswerSolarTerms') {
            const ev = net.events.find(e => e.id === req.id);
            const correct = net.judge ? net.judge(req) : true;
            if (correct) ev.quiz_claimed = true; else { ev.quiz_wrong_today = true; ev.wrong_options = [...(ev.wrong_options || []), req.option_index]; }
            reply = { correct, rewards: correct ? ev.question_rewards : [], updated_event: ev };
        } else if (method === 'ClaimSolarSeason') {
            const s = net.seasons.find(v => v.id === req.id); s.reward_claimed = true;
            reply = { rewards: s.rewards, updated_season: s };
        } else throw new Error(`unexpected ${method}`);
        return { body: types[`${method}Reply`].encode(types[`${method}Reply`].fromObject(reply)).finish() };
    },
});
const store = require('../dist/models/store');
const ranch = require('../dist/services/ranch/fnos-ranch');
const solar = require('../dist/services/fnos-solar-auto');
const config = require('../dist/activity-data/solar-calendar.json');
test.before(() => loadProto());
test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

test('默认开；开放中的大雪：先领基础奖励再按配置答 D，请求体与抓包逐字节一致；之后睡到下次 0 点', async () => {
    const d = ranch.normalizeFnosRanch(undefined);
    assert.equal(d.solarAutoClaim, true);
    assert.equal(d.solarAutoAnswer, true);
    store.applyConfigSnapshot({}, { accountId: '7' });
    reset();
    const nowMs = 1e12;
    assert.equal(await solar.runSolarTick(nowMs), 2);
    const writes = net.calls.filter(c => c.method !== 'GetSolarTermsV2');
    // 抓包 #421 / #427 解密后的请求体
    assert.deepEqual(writes, [{ method: 'ClaimSolarTermsV2', hex: '089503' }, { method: 'AnswerSolarTerms', hex: '0895031003' }]);
    assert.ok(logs.some(m => m.startsWith('活动|节令日历：大雪节令奖励已领取：') && m.includes('×200')), logs.join('\n'));
    assert.ok(logs.some(m => m.startsWith('活动|节令日历：大雪 答题正确，领到 ') && m.includes('×100')), logs.join('\n'));
    // 下次检查：下一个 0 点（2026-12-10 00:00 北京时间）还有 10 小时多 → 按上限 6 小时后再看
    assert.equal(solar.nextBeijingMidnight(SERVER_NOW), 1796832000);
    assert.equal(solar.getNextCheckAt(), nowMs + 6 * 3600 * 1000);
    net.calls = [];
    assert.equal(await solar.runSolarTick(nowMs + 60 * 60 * 1000), 0);
    assert.deepEqual(net.calls, [], '没到下次检查时间不请求');
    assert.equal(await solar.runSolarTick(nowMs, { force: true }), 0);
    assert.deepEqual(net.calls.map(c => c.method), ['GetSolarTermsV2'], '都做完：只读一次');
});

test('新节令（冬至 406 ~ 大寒 409）已补上官方配置的题目与答案', () => {
    const want = { 406: 0, 407: 0, 408: 0, 409: 1 };
    for (const [id, idx] of Object.entries(want)) {
        const e = config.events.find(v => v.id === Number(id));
        assert.ok(e && e.question, `缺少 ${id}`);
        assert.equal(e.answer_index, idx);
    }
    assert.equal(config.events.find(v => v.id === 406).answer.split(';')[0], 'A.汤圆');
});

test('只开领取：不答题；只开答题：不领取', async () => {
    reset();
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: true, solarAutoAnswer: false } }, { accountId: '7' });
    assert.equal(await solar.runSolarTick(2e12), 1);
    assert.deepEqual(net.calls.filter(c => c.method !== 'GetSolarTermsV2').map(c => c.method), ['ClaimSolarTermsV2']);
    reset();
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: false, solarAutoAnswer: true } }, { accountId: '7' });
    assert.equal(await solar.runSolarTick(2e12), 1);
    assert.deepEqual(net.calls.filter(c => c.method !== 'GetSolarTermsV2').map(c => c.method), ['AnswerSolarTerms']);
    reset();
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: false, solarAutoAnswer: false } }, { accountId: '7' });
    assert.equal(await solar.runSolarTick(2e12, { force: true }), 0);
    assert.deepEqual(net.calls, [], '两个开关都关：不发任何请求');
    assert.equal(store.getConfigSnapshot('7').fnosRanch.solarAutoAnswer, false);
    store.applyConfigSnapshot({ fnosRanch: { mugeAutoClaim: false } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosRanch.solarAutoClaim, false, '只改别的字段时沿用');
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: true, solarAutoAnswer: true } }, { accountId: '7' });
});

test('fnosSolar 优先于旧的 fnosRanch；之后牧场保存带上相反的旧值也不会改回去', async () => {
    reset();
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: false, solarAutoAnswer: false } }, { accountId: '7' });
    assert.equal(await solar.runSolarTick(7e12, { force: true }), 0, '还没单独保存 fnosSolar 时沿用旧值');
    assert.equal(store.getConfigSnapshot('7').fnosSolar, undefined);
    reset();
    store.applyConfigSnapshot({ fnosSolar: { solarAutoClaim: true, solarAutoAnswer: false } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosSolar.solarAutoClaim, true);
    assert.equal(store.getConfigSnapshot('7').fnosSolar.solarAutoAnswer, false);
    assert.equal(store.getConfigSnapshot('7').fnosRanch.solarAutoClaim, false, '旧字段留在原地');
    assert.equal(await solar.runSolarTick(7e12, { force: true }), 1);
    assert.deepEqual(net.calls.filter(c => c.method !== 'GetSolarTermsV2').map(c => c.method), ['ClaimSolarTermsV2']);
    reset();
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: false, solarAutoAnswer: true, friendFeed: true } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosSolar.solarAutoAnswer, false, '牧场保存不能把答题开关改回去');
    assert.equal(store.getConfigSnapshot('7').fnosRanch.friendFeed, true);
    assert.equal(store.getConfigSnapshot('7').fnosRanch.solarAutoAnswer, true, '旧字段可以被牧场保存改写，但调度不读它');
    assert.equal(await solar.runSolarTick(7e12, { force: true }), 1);
    assert.deepEqual(net.calls.filter(c => c.method !== 'GetSolarTermsV2').map(c => c.method), ['ClaimSolarTermsV2']);
    store.applyConfigSnapshot({ fnosRanch: { solarAutoClaim: false } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosRanch.solarAutoAnswer, true, '牧场保存省略的旧字段沿用');
    store.applyConfigSnapshot({ fnosSolar: { solarAutoClaim: true, solarAutoAnswer: true } }, { accountId: '7' });
});

test('配置里没有答案：跳过不猜，只写一次提示', async () => {
    const entry = config.events.find(v => v.id === 405);
    const original = entry.answer_index;
    try {
        entry.answer_index = null;
        reset();
        assert.equal(await solar.runSolarTick(3e12), 1);
        assert.deepEqual(net.calls.filter(c => c.method !== 'GetSolarTermsV2').map(c => c.method), ['ClaimSolarTermsV2']);
        assert.equal(logs.filter(m => m.includes('大雪 的题目不自动答：官方配置里没有这道题的答案')).length, 1);
        await solar.runSolarTick(3e12, { force: true });
        assert.equal(logs.filter(m => m.includes('不自动答')).length, 1, '同一提示只写一次');
        assert.ok(!net.calls.some(c => c.method === 'AnswerSolarTerms'));
    } finally { entry.answer_index = original; }
});

test('服务器判错：写警告，之后不再自动答；配置答案在 wrong_options 里也跳过', async () => {
    reset();
    net.judge = () => false;
    assert.equal(await solar.runSolarTick(4e12), 1);
    assert.ok(logs.some(m => m.startsWith('WARN|') && m.includes('大雪 自动答题被判错')), logs.join('\n'));
    // 次日：游戏允许再答（quiz_wrong_today 复位），但配置答案已在 wrong_options 里 → 不再自动答
    net.events[1].quiz_wrong_today = false;
    net.calls = [];
    solar.resetFnosSolarRuntime({ stepDelayMs: 0 });
    assert.equal(await solar.runSolarTick(4e12, { force: true }), 0);
    assert.deepEqual(net.calls.map(c => c.method), ['GetSolarTermsV2']);
    assert.ok(logs.some(m => m.includes('已被服务器判错过')), logs.join('\n'));
});

test('季度奖励：服务器标记可领且带奖励时才领', async () => {
    reset();
    net.events[1].direct_claimed = true; net.events[1].quiz_claimed = true;
    net.seasons[0].reward_claimable = true;
    assert.equal(await solar.runSolarTick(5e12), 0, '没有奖励内容：不领');
    net.seasons[0].rewards = [{ id: 1002, count: 500 }];
    assert.equal(await solar.runSolarTick(5e12, { force: true }), 1);
    const w = net.calls.filter(c => c.method === 'ClaimSolarSeason');
    assert.deepEqual(w, [{ method: 'ClaimSolarSeason', hex: '0804' }]);
    assert.ok(logs.some(m => m.includes('第四季度季度奖励已领取')), logs.join('\n'));
});

test('请求失败：写一次警告，10 分钟内不重试', async () => {
    reset();
    net.fail = 'offline';
    assert.equal(await solar.runSolarTick(6e12), 0);
    assert.equal(logs.filter(m => m.startsWith('WARN|') && m.includes('节令日历：自动领取/答题失败：offline')).length, 1);
    net.calls = [];
    assert.equal(await solar.runSolarTick(6e12 + 5 * 60 * 1000), 0);
    assert.deepEqual(net.calls, []);
    assert.equal(solar.getNextCheckAt(), 6e12 + 10 * 60 * 1000);
});

test('planSolarActions / computeNextCheck：未开放节令不做，下次检查不超过 6 小时、不早于 1 分钟', () => {
    const cal = { serverTime: 1000, events: [{ id: 1, name: 'x', canClaim: false, canAnswer: false, startTime: 1100 }], seasons: [] };
    assert.deepEqual(solar.planSolarActions(cal, { claim: true, answer: true }).actions, []);
    assert.equal(solar.computeNextCheck(cal, 0), 160 * 1000, '节令开放后 60 秒');
    cal.events[0].startTime = 10 ** 9;
    cal.serverTime = 1797000000; // 12-11 21:20（北京时间）：下一个 0 点约 2.7 小时后
    assert.equal(solar.computeNextCheck(cal, 0), (solar.nextBeijingMidnight(1797000000) + 60 - 1797000000) * 1000);
    cal.serverTime = 1796795241;
    assert.equal(solar.computeNextCheck(cal, 0), 6 * 3600 * 1000, '最长 6 小时');
});
