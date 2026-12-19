// 川蜀纪行：初始道具领取、放置食物+玩具出发、旅行中跳过、通行证 operate_type=76、返程领奖预留。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'travel-auto-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
process.env.FARM_ACCOUNT_ID = '7';

const dist = rel => require.resolve(path.join('..', 'dist', rel));
const mock = (rel, exports) => { const id = dist(rel); require.cache[id] = { id, filename: id, loaded: true, exports }; };

const logs = [];
const clock = { sec: 1797668000 };
const realUtils = require('../dist/utils/utils');
mock('utils/utils', {
    ...realUtils,
    getServerTimeSec: () => clock.sec,
    log: (t, m) => logs.push(`${t}|${m}`),
    logWarn: (t, m) => logs.push(`WARN|${t}|${m}`),
});
mock('services/status', { statusData: { level: 35 } });

const { loadProto, types } = require('../dist/utils/proto');

const BEGIN = 1796918400; // 2026-12-11 00:00 UTC+8
const END = 1799510399; // 2027-01-09 23:59:59 UTC+8

function battlePass(state = 2) {
    return {
        activity: {
            activity_id: 2026122501,
            group_id: 2026122500,
            type: 23,
            name: '川蜀纪行',
            extra: Buffer.from(JSON.stringify({ uid: 'TravelBattlePassUI' })),
            begin_time: BEGIN,
            end_time: END,
        },
        growth_fund: {
            unlocked: true,
            tiers: [{
                tier_id: 1,
                state,
                reward: [{ id: 1002, count: 10 }],
                free_reward: { id: 206012, count: 1 },
                free_claimed: state === 3,
            }],
        },
    };
}

function travelInfo(overrides = {}) {
    return {
        unlock: { unlocked: 1 },
        pets: {
            moods: [{ pet_id: 90003, value: 1 }],
            statuses: [{ pet_id: 90003, status: 0 }],
        },
        bag: [
            { item_id: 8010011, count: 3 },
            { item_id: 70110003, count: 3 },
        ],
        ...overrides,
    };
}

const net = {
    calls: [],
    passState: 2,
    info: travelInfo({ initial_items: { claimable: 1, items: [{ item_id: 8010011, count: 3 }, { item_id: 70110003, count: 3 }] } }),
    claimInitialError: 0,
    listOpen: true,
};

mock('utils/network', {
    getUserState: () => ({ gid: 1 }),
    getWsErrorState: () => ({}),
    getWs: () => null,
    invalidateGameScene: () => {},
    sendMsgAsync: async (service, method, body, options = {}) => {
        net.calls.push({ service, method, body: Buffer.from(body), options });
        if (service === 'gamepb.activitypb.ActivityService' && method === 'List') {
            const child = battlePass(net.passState);
            if (!net.listOpen) child.activity.end_time = clock.sec - 10;
            const reply = {
                activities: [{
                    activity: { activity_id: 2026122500, type: 1, name: '川蜀纪行' },
                    children: [child],
                }],
            };
            return { body: types.ActivityListReply.encode(reply).finish() };
        }
        if (service === 'gamepb.activitypb.ActivityService' && method === 'Operate') {
            const req = types.QueryActivityRequest.decode(body);
            assert.equal(String(req.activity_id), '2026122501');
            assert.equal(Number(req.operate_type), 76);
            net.passState = 3;
            return {
                body: types.ActivityOperateReply.encode({
                    activity_id: 2026122501,
                    operate_type: 76,
                    data: battlePass(3),
                    growth_fund_claim: { claimed_tier_ids: [1], awards: [{ id: 206012, count: 1 }] },
                }).finish(),
            };
        }
        if (service === 'gamepb.travelpb.TravelService' && method === 'GetTravelInfo') {
            return { body: types.GetTravelInfoReply.encode({ info: net.info }).finish() };
        }
        if (service === 'gamepb.travelpb.TravelService' && method === 'ClaimInitialItem') {
            if (net.claimInitialError) {
                const err = new Error('初始道具已领取');
                err.code = net.claimInitialError;
                throw err;
            }
            net.info = travelInfo();
            return { body: types.ClaimInitialItemReply.encode({ info: net.info }).finish() };
        }
        if (service === 'gamepb.travelpb.TravelService' && method === 'PlaceItem') {
            const req = types.PlaceItemRequest.decode(body);
            net.info = travelInfo({
                busy: 1,
                pets: {
                    statuses: [{ pet_id: Number(req.pet_id), status: 1 }],
                    placed_at: clock.sec,
                    expected_depart_at: clock.sec + 2,
                },
                placed: {
                    food: { item_id: Number(req.food.item_id), count: 1 },
                    gear: { item_id: Number(req.gear.item_id), count: 1 },
                },
                bag: [
                    { item_id: 8010011, count: 2 },
                    { item_id: 70110003, count: 2 },
                ],
            });
            return { body: types.PlaceItemReply.encode({ info: net.info }).finish() };
        }
        throw new Error(`unexpected ${service}.${method}`);
    },
});

const store = require('../dist/models/store');
const travel = require('../dist/services/travel-activity');
const status = require('../dist/services/status');

test.before(() => loadProto());
test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

function reset() {
    logs.length = 0;
    net.calls = [];
    net.passState = 2;
    net.claimInitialError = 0;
    net.listOpen = true;
    net.info = travelInfo({ initial_items: { claimable: 1, items: [{ item_id: 8010011, count: 3 }, { item_id: 70110003, count: 3 }] } });
    clock.sec = 1797668000;
    status.statusData.level = 35;
    travel.resetTravelAutoRuntime();
    store.applyConfigSnapshot({ travelAuto: true }, { accountId: '7' });
}

test('旅行协议消息类型都已注册', async () => {
    await loadProto();
    for (const name of [
        'GetTravelInfoRequest', 'GetTravelInfoReply',
        'GetTravelRedDotRequest', 'GetTravelRedDotReply',
        'ClaimInitialItemRequest', 'ClaimInitialItemReply',
        'PlaceItemRequest', 'PlaceItemReply',
        'GetMapRequest', 'GetMapReply',
        'ListSentInvitesRequest', 'ListSentInvitesReply',
        'ListReceivedInvitesRequest', 'ListReceivedInvitesReply',
        'SendInviteRequest', 'SendInviteReply',
    ]) {
        assert.ok(types[name], `types.${name} 未注册`);
    }
});

test('默认开启；有初始道具时领取，再选食物和玩具 PlaceItem 出发', async () => {
    reset();
    assert.equal(store.getConfigSnapshot('7').travelAuto, true);
    const result = await travel.runTravelTick(1e12, { force: true });
    assert.equal(result.claimedPass, true);
    assert.equal(result.claimedInitial, true);
    assert.equal(result.placed, true);
    assert.deepEqual(net.calls.map(c => `${c.service}.${c.method}`), [
        'gamepb.activitypb.ActivityService.List',
        'gamepb.activitypb.ActivityService.Operate',
        'gamepb.travelpb.TravelService.GetTravelInfo',
        'gamepb.travelpb.TravelService.ClaimInitialItem',
        'gamepb.travelpb.TravelService.PlaceItem',
    ]);
    const operate = types.QueryActivityRequest.decode(net.calls[1].body);
    assert.equal(Number(operate.operate_type), 76);
    const place = types.PlaceItemRequest.decode(net.calls[4].body);
    assert.equal(Number(place.food.item_id), 8010011);
    assert.equal(Number(place.food.count), 1);
    assert.equal(Number(place.gear.item_id), 70110003);
    assert.equal(Number(place.gear.count), 1);
    assert.equal(Number(place.pet_id), 90003);
    assert.equal(Number(place.field_4), 0);
    assert.equal(Number(place.field_5), 0);
    assert.equal(String(place.field_6), '');
    assert.ok(logs.some(m => m.includes('初始道具已领取')), logs.join('\n'));
    assert.ok(logs.some(m => m.includes('出发旅行')), logs.join('\n'));
    assert.ok(logs.some(m => m.includes('通行证奖励已领取')), logs.join('\n'));
});

test('初始道具已领取错误码 1049017 时静默跳过并继续出发', async () => {
    reset();
    net.passState = 3;
    net.claimInitialError = 1049017;
    const result = await travel.runTravelTick(2e12, { force: true });
    assert.equal(result.claimedInitial, false);
    assert.equal(result.placed, true);
    assert.ok(net.calls.some(c => c.method === 'ClaimInitialItem'));
    assert.equal(net.calls.find(c => c.method === 'ClaimInitialItem').options.expectedErrorCodes.includes(1049017), true);
    assert.ok(!logs.some(m => m.includes('旅行检查失败')), logs.join('\n'));
});

test('旅行中跳过 PlaceItem，等到返程时间后再查', async () => {
    reset();
    net.passState = 3;
    net.info = travelInfo({
        busy: 1,
        pets: {
            statuses: [{ pet_id: 90003, status: 2 }],
            departed_at: clock.sec,
            return_at: clock.sec + 3600,
        },
        bag: [{ item_id: 8010011, count: 2 }, { item_id: 70110003, count: 2 }],
    });
    const firstAt = clock.sec * 1000;
    const first = await travel.runTravelTick(firstAt, { force: true });
    assert.equal(first.skippedTravel, true);
    assert.equal(first.placed, false);
    assert.ok(!net.calls.some(c => c.method === 'PlaceItem'));
    net.calls = [];
    const second = await travel.runTravelTick(firstAt + 31 * 60 * 1000);
    assert.equal(second.skippedTravel, true);
    assert.ok(net.calls.some(c => c.method === 'List'));
    assert.ok(!net.calls.some(c => c.method === 'GetTravelInfo'), '未到返程时间不再查旅行状态');
});

test('通行证有可领档位时 Operate operate_type=76 一键领取', async () => {
    reset();
    net.info = travelInfo({
        busy: 1,
        pets: { statuses: [{ pet_id: 90003, status: 2 }], return_at: clock.sec + 1000 },
    });
    const result = await travel.runTravelTick(4e12, { force: true });
    assert.equal(result.claimedPass, true);
    const operateCall = net.calls.find(c => c.method === 'Operate');
    assert.ok(operateCall);
    assert.equal(operateCall.service, 'gamepb.activitypb.ActivityService');
    const req = types.QueryActivityRequest.decode(operateCall.body);
    assert.equal(String(req.activity_id), '2026122501');
    assert.equal(Number(req.operate_type), 76);
});

test('返程待领时只写日志，不猜测未抓到的领奖 RPC', async () => {
    reset();
    net.passState = 3;
    net.info = travelInfo({
        pets: {
            statuses: [{ pet_id: 90003, status: 2 }],
            return_at: clock.sec - 5,
        },
    });
    const result = await travel.runTravelTick(5e12, { force: true });
    assert.equal(result.awaitingReturn, true);
    assert.equal(travel.TRAVEL_RETURN_CLAIM.ready, false);
    assert.equal(travel.TRAVEL_RETURN_CLAIM.method, '');
    assert.ok(!net.calls.some(c => /Claim|Collect|Reward/.test(c.method) && c.method !== 'ClaimInitialItem'));
    assert.ok(logs.some(m => m.includes('旅行奖励领取协议尚未抓到')), logs.join('\n'));
    assert.equal(await travel.claimTravelReturnReward(net.info), false);
});

test('未到 30 级或活动未开时静默，不发旅行请求', async () => {
    reset();
    status.statusData.level = 20;
    await travel.runTravelTick(6e12, { force: true });
    assert.deepEqual(net.calls, []);

    reset();
    net.listOpen = false;
    await travel.runTravelTick(7e12, { force: true });
    assert.deepEqual(net.calls.map(c => c.method), ['List']);
});

test('开关关闭时不发请求', async () => {
    reset();
    store.applyConfigSnapshot({ travelAuto: false }, { accountId: '7' });
    const result = await travel.runTravelTick(8e12, { force: true });
    assert.equal(result.placed, false);
    assert.deepEqual(net.calls, []);
});

test('川蜀纪行详情页只读状态：通行证档位与旅行状态，不发领取或放置请求', async () => {
    reset();
    store.applyConfigSnapshot({ travelAuto: false }, { accountId: '7' });
    const status = await travel.getTravelActivityStatus();
    assert.equal(status.activityId, '2026122501');
    assert.equal(status.active, true);
    assert.equal(status.autoEnabled, false);
    assert.equal(status.startTime, BEGIN * 1000);
    assert.equal(status.pass.tierCount, 1);
    assert.equal(status.pass.claimableCount, 1);
    assert.equal(status.travel.state, 'idle');
    assert.equal(status.travel.initialItemsClaimable, true);
    assert.deepEqual(net.calls.map(c => c.method).sort(), ['GetTravelInfo', 'List']);
});
