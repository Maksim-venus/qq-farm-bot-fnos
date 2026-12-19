// 琼酿换万金：自动领黑布林种子、按背包 uid 酿造、升级循环、分享 1.5 倍出售与分享不可用降级。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fnos-qiongniang-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
process.env.FARM_ACCOUNT_ID = '7';

const dist = rel => require.resolve(path.join('..', 'dist', rel));
const mock = (rel, exports) => { const id = dist(rel); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const logs = [];
const clock = { sec: 1797668000 }; // 2026-12-19，活动进行中
const realUtils = require('../dist/utils/utils');
mock('utils/utils', {
    ...realUtils,
    getServerTimeSec: () => clock.sec,
    log: (t, m) => logs.push(`${t}|${m}`),
    logWarn: (t, m) => logs.push(`WARN|${t}|${m}`),
});

const { loadProto, types } = require('../dist/utils/proto');

const EXTRA = Buffer.from(JSON.stringify({ uid: 'QingMeiActivity' }));
const BAG = [
    { id: 40017, count: 4, uid: 52284, mutant_types: [1] },
    { id: 40017, count: 7, uid: 52232, mutant_types: [2] },
    { id: 1005, count: 10, uid: 1 },
];

const state = {
    claimed: false,
    brew: emptyBrew(),
    bag: BAG.map(item => ({ ...item })),
    canShare: true,
    calls: [],
    shares: [],
};

function emptyBrew() {
    return {
        base_gold: 0,
        current_round: 0,
        max_rounds: 3,
        quote_prices: [],
        quote_totals: [],
        finished: false,
        base_price: 10000,
        ingredient_item_ids: [40017],
        guaranteed_price: 15000,
        reward_item_id: 1005,
    };
}

function dailyActivity() {
    return {
        activity: {
            activity_id: 2026121701,
            group_id: 2026121700,
            type: 4,
            name: '琼酿换万金',
            begin_time: 1797573600,
            end_time: 1798127999,
        },
        qingmei_daily_seed: {
            claimed: state.claimed,
            grant: { grant_id: 5, item: { item_id: 20017, count: 24 } },
        },
    };
}

function brewActivity() {
    return {
        activity: {
            activity_id: 2026121702,
            group_id: 2026121700,
            type: 12,
            name: '琼酿换万金',
            extra: EXTRA,
            begin_time: 1797573600,
            end_time: 1798214399,
        },
        qingmei_brew: { ...state.brew },
    };
}

function listReply() {
    return {
        activities: [{
            activity: {
                activity_id: 2026121700,
                type: 1,
                name: '琼酿换万金',
                begin_time: 1797573600,
                end_time: 1798214399,
            },
            children: [dailyActivity(), brewActivity()],
        }],
    };
}

function decodeOperate(body) {
    const buf = Buffer.from(body);
    const head = types.QueryActivityRequest.decode(buf);
    const operateType = Number(head.operate_type);
    if (operateType === 4) return { operateType, req: types.ClaimQingMeiDailySeedRequest.decode(buf) };
    if (operateType === 14) return { operateType, req: types.StartQingMeiBrewRequest.decode(buf) };
    if (operateType === 15) return { operateType, req: types.ContinueQingMeiBrewRequest.decode(buf) };
    if (operateType === 16) return { operateType, req: types.SettleQingMeiBrewRequest.decode(buf) };
    return { operateType, req: head };
}

mock('services/warehouse', {
    getBag: async () => ({ item_bag: { items: state.bag } }),
    getBagItems: reply => (reply && reply.item_bag && reply.item_bag.items) || [],
});

mock('services/share', {
    checkCanShare: async () => {
        state.calls.push({ service: 'gamepb.sharepb.ShareService', method: 'CheckCanShare' });
        return { can_share: state.canShare };
    },
    reportActivityShareAndWait: async (source, scene) => {
        state.calls.push({ service: 'gamepb.sharepb.ShareService', method: 'ReportShare', source, scene });
        state.shares.push({ source, scene });
        return {};
    },
});

mock('utils/network', {
    getUserState: () => ({ gid: 1 }),
    getWsErrorState: () => ({}),
    getWs: () => null,
    invalidateGameScene: () => {},
    GatewayError: class GatewayError extends Error {
        constructor(meta) {
            super(String(meta?.error_message || 'error'));
            this.code = Number(meta?.error_code) || 0;
        }
    },
    sendMsgAsync: async (service, method, body) => {
        state.calls.push({ service, method, body: Buffer.from(body) });
        if (method === 'List') {
            return { body: types.ActivityListReply.encode(listReply()).finish() };
        }
        if (method === 'Operate') {
            const { operateType, req } = decodeOperate(body);
            if (operateType === 7) {
                const activityId = String(req.activity_id);
                const data = activityId === '2026121701' ? dailyActivity() : brewActivity();
                return { body: types.ActivityOperateReply.encode({ activity_id: req.activity_id, operate_type: 7, data }).finish() };
            }
            if (operateType === 4) {
                assert.equal(String(req.activity_id), '2026121701');
                assert.equal(Number(req.params.grant_id), 5);
                state.claimed = true;
                return {
                    body: types.ActivityOperateReply.encode({
                        activity_id: 2026121701,
                        operate_type: 4,
                        data: dailyActivity(),
                        rewards: [{ id: 20017, count: 24, uid: 52354 }],
                    }).finish(),
                };
            }
            if (operateType === 14) {
                const ingredients = req.params.ingredients || [];
                assert.ok(ingredients.length >= 1);
                for (const item of ingredients) {
                    assert.notEqual(String(item.uid), '40017');
                    const bagItem = state.bag.find(entry => String(entry.uid) === String(item.uid));
                    assert.ok(bagItem, `missing uid ${item.uid}`);
                    assert.equal(Number(item.count), Number(bagItem.count));
                    bagItem.count = 0;
                }
                state.bag = state.bag.filter(item => Number(item.count) > 0);
                state.brew = { ...emptyBrew(), base_gold: 1385, current_round: 0 };
                return {
                    body: types.ActivityOperateReply.encode({
                        activity_id: 2026121702,
                        operate_type: 14,
                        data: brewActivity(),
                        qingmei_brew_started: { base_gold: 1385 },
                    }).finish(),
                };
            }
            if (operateType === 15) {
                const round = Number(state.brew.current_round) + 1;
                const totals = [1523, 1675, 2010];
                state.brew = {
                    ...state.brew,
                    current_round: round,
                    quote_prices: [...(state.brew.quote_prices || []), 11000],
                    quote_totals: totals.slice(0, round),
                    finished: round >= 3,
                };
                return {
                    body: types.ActivityOperateReply.encode({
                        activity_id: 2026121702,
                        operate_type: 15,
                        data: brewActivity(),
                        qingmei_quote: { round, unit_price: 11000, total_gold: totals[round - 1], doubled: false },
                    }).finish(),
                };
            }
            if (operateType === 16) {
                const mode = Number(req.params.settlement_mode);
                const amount = mode === 2 ? 3015 : 2010;
                state.brew = emptyBrew();
                return {
                    body: types.ActivityOperateReply.encode({
                        activity_id: 2026121702,
                        operate_type: 16,
                        data: brewActivity(),
                        qingmei_settlement: { settlement_mode: mode, total_gold: amount, reward: { id: 1005, count: amount } },
                    }).finish(),
                };
            }
        }
        throw new Error(`unexpected ${service}.${method}`);
    },
});

const store = require('../dist/models/store');
const qiongniang = require('../dist/services/fnos-qiongniang-activity');

test.before(() => loadProto());
test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

function reset() {
    logs.length = 0;
    clock.sec = 1797668000;
    state.claimed = false;
    state.brew = emptyBrew();
    state.bag = BAG.map(item => ({ ...item }));
    state.canShare = true;
    state.calls = [];
    state.shares = [];
    qiongniang.resetFnosQiongniangRuntime();
    store.applyConfigSnapshot({ fnosQiongniangAuto: { enabled: true } }, { accountId: '7' });
}

function operateCalls() {
    return state.calls.filter(call => call.method === 'Operate').map((call) => {
        const { operateType, req } = decodeOperate(call.body);
        return { operateType, req };
    });
}

test('默认开启；未领时按 grant_id 领取黑布林种子', async () => {
    assert.equal(qiongniang.normalizeFnosQiongniangAuto(undefined).enabled, true);
    reset();
    state.bag = [{ id: 1005, count: 1, uid: 1 }];
    assert.equal(await qiongniang.runQiongniangTick(1e12), true);
    const claims = operateCalls().filter(call => call.operateType === 4);
    assert.equal(claims.length, 1);
    assert.equal(String(claims[0].req.activity_id), '2026121701');
    assert.equal(Number(claims[0].req.params.grant_id), 5);
    assert.ok(logs.some(line => line.includes('今日黑布林种子已领取')), logs.join('\n'));
});

test('从背包收集黑布林果实 uid 与 count，多变异栈全部投入酿造', async () => {
    reset();
    state.claimed = true;
    const stacks = qiongniang.collectFruitStacks({ item_bag: { items: BAG } }, [40017]);
    assert.deepEqual(stacks, [{ uid: '52284', count: '4' }, { uid: '52232', count: '7' }]);
    assert.equal(await qiongniang.runQiongniangTick(2e12), true);
    const start = operateCalls().find(call => call.operateType === 14);
    assert.ok(start);
    assert.equal(String(start.req.activity_id), '2026121702');
    const ingredients = start.req.params.ingredients.map(item => ({ uid: String(item.uid), count: String(item.count) }));
    assert.deepEqual(ingredients, [{ uid: '52284', count: '4' }, { uid: '52232', count: '7' }]);
});

test('升级循环最多 3 轮直到 finished，然后分享并按 1.5 倍出售', async () => {
    reset();
    state.claimed = true;
    assert.equal(await qiongniang.runQiongniangTick(3e12), true);
    const continues = operateCalls().filter(call => call.operateType === 15);
    assert.equal(continues.length, 3);
    assert.deepEqual(state.shares, [{ source: 32, scene: 216 }]);
    const settle = operateCalls().find(call => call.operateType === 16);
    assert.equal(Number(settle.req.params.settlement_mode), 2);
    assert.ok(logs.some(line => line.includes('分享出售成功（1.5倍）')), logs.join('\n'));
});

test('酿造中途可续跑：已开始则继续升级并结算', async () => {
    reset();
    state.claimed = true;
    state.bag = [{ id: 1005, count: 1, uid: 1 }];
    state.brew = { ...emptyBrew(), base_gold: 1385, current_round: 1, quote_prices: [11000], quote_totals: [1523] };
    assert.equal(await qiongniang.runQiongniangTick(4e12), true);
    assert.equal(operateCalls().filter(call => call.operateType === 14).length, 0);
    assert.equal(operateCalls().filter(call => call.operateType === 15).length, 2);
    assert.equal(operateCalls().filter(call => call.operateType === 16).length, 1);
});

test('今日分享次数用完时降级为普通出售', async () => {
    reset();
    state.claimed = true;
    state.canShare = false;
    assert.equal(await qiongniang.runQiongniangTick(5e12), true);
    assert.equal(state.shares.length, 0);
    const settle = operateCalls().find(call => call.operateType === 16);
    assert.equal(Number(settle.req.params.settlement_mode), 1);
    assert.ok(logs.some(line => line.includes('今日分享次数已用完，改为普通出售')), logs.join('\n'));
    assert.ok(state.calls.some(call => call.method === 'CheckCanShare'));
});

test('开关关闭、活动未开始或已结束时不请求', async () => {
    reset();
    store.applyConfigSnapshot({ fnosQiongniangAuto: { enabled: false } }, { accountId: '7' });
    assert.equal(await qiongniang.runQiongniangTick(6e12), false);
    assert.deepEqual(state.calls, []);

    reset();
    clock.sec = 1797570000;
    assert.equal(await qiongniang.runQiongniangTick(7e12), false);
    assert.deepEqual(state.calls, []);

    reset();
    clock.sec = 1798214400;
    assert.equal(await qiongniang.runQiongniangTick(8e12), false);
    assert.deepEqual(state.calls, []);
});

test('自动领取 / 自动酿造可分别关闭：关掉的那一项不发请求', async () => {
    // 只关自动领取：不领种子，但仍酿造
    reset();
    store.applyConfigSnapshot({ fnosQiongniangAuto: { autoClaim: false, autoBrew: true } }, { accountId: '7' });
    assert.equal(await qiongniang.runQiongniangTick(9e12), true);
    assert.equal(operateCalls().filter(call => call.operateType === 4).length, 0);
    assert.equal(operateCalls().filter(call => call.operateType === 14).length, 1);

    // 只关自动酿造：领种子，但不开始酿造
    reset();
    store.applyConfigSnapshot({ fnosQiongniangAuto: { autoClaim: true, autoBrew: false } }, { accountId: '7' });
    assert.equal(await qiongniang.runQiongniangTick(10e12), true);
    assert.equal(operateCalls().filter(call => call.operateType === 4).length, 1);
    assert.equal(operateCalls().filter(call => [14, 15, 16].includes(call.operateType)).length, 0);

    // 两个都关：不请求
    reset();
    store.applyConfigSnapshot({ fnosQiongniangAuto: { autoClaim: false, autoBrew: false } }, { accountId: '7' });
    assert.equal(await qiongniang.runQiongniangTick(11e12), false);
    assert.deepEqual(state.calls, []);
});
