const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

async function loadRoot() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/plantpb.proto'),
        path.join(__dirname, '../src/proto/itempb.proto'),
        path.join(__dirname, '../src/proto/userpb.proto'),
        path.join(__dirname, '../src/proto/weatherpb.proto'),
        path.join(__dirname, '../src/proto/visitpb.proto'),
        path.join(__dirname, '../src/proto/closefriendpb.proto'),
        path.join(__dirname, '../src/proto/notifypb.proto'),
    ], { keepCase: true });
    return root;
}

test('小兔子 ItemService.Use 请求带背包 uid，且 use_config_id 为 0', async () => {
    const root = await loadRoot();
    const Request = root.lookupType('gamepb.itempb.UseRequest');
    const body = Buffer.from(Request.encode(Request.create({
        item: { id: 6011, count: 1, uid: 39317 },
        target: { host_gid: 123456, use_config_id: 0 },
    })).finish());
    const decoded = Request.decode(body);

    assert.equal(Number(decoded.item.id), 6011);
    assert.equal(Number(decoded.item.count), 1);
    assert.equal(Number(decoded.item.uid), 39317);
    assert.equal(Number(decoded.target.host_gid), 123456);
    assert.equal(Number(decoded.target.use_config_id), 0);
    assert.deepEqual(Array.from(body.slice(-2)), [0x18, 0x00]);
});

test('CheckIntimacyWeeklyLimit 请求携带好友 GID 与道具 6011', async () => {
    const root = await loadRoot();
    const Request = root.lookupType('gamepb.closefriendpb.CheckIntimacyWeeklyLimitRequest');
    const Reply = root.lookupType('gamepb.closefriendpb.CheckIntimacyWeeklyLimitReply');
    const body = Buffer.from(Request.encode(Request.create({
        friend_gid: 123456,
        item_id: 6011,
    })).finish());
    const decoded = Request.decode(body);
    assert.equal(Number(decoded.friend_gid), 123456);
    assert.equal(Number(decoded.item_id), 6011);

    const reply = Reply.decode(Reply.encode(Reply.create({
        friend_gid: 123456,
        weekly_limit: 500,
        reset_time: 1797782400,
        can_add: true,
    })).finish());
    assert.equal(Number(reply.weekly_limit), 500);
    assert.equal(reply.can_add, true);
});

function mockDist(name, exports) {
    const id = require.resolve(`../dist/${name}`);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

async function harness(options = {}) {
    const root = await loadRoot();
    const types = {
        UseRequest: root.lookupType('gamepb.itempb.UseRequest'),
        UseReply: root.lookupType('gamepb.itempb.UseReply'),
        CheckIntimacyWeeklyLimitRequest: root.lookupType('gamepb.closefriendpb.CheckIntimacyWeeklyLimitRequest'),
        CheckIntimacyWeeklyLimitReply: root.lookupType('gamepb.closefriendpb.CheckIntimacyWeeklyLimitReply'),
        FarmSocialEvent: root.lookupType('gamepb.plantpb.FarmSocialEvent'),
        FarmSocialEventsNotify: root.lookupType('gamepb.plantpb.FarmSocialEventsNotify'),
        ItemUseDailyNotify: root.lookupType('gamepb.itempb.ItemUseDailyNotify'),
    };

    const calls = [];
    const bagItems = options.bagItems === undefined
        ? [{ id: 6011, count: 2, uid: 39317 }]
        : options.bagItems;
    let dailyNotifyUsed = 0;

    mockDist('utils/proto', { types });
    mockDist('utils/utils', {
        toNum: (value) => {
            if (value && typeof value === 'object' && typeof value.toNumber === 'function') return value.toNumber();
            return Number(value) || 0;
        },
        getServerTimeSec: () => 1797668073,
        getSystemDateKey: () => '2026-12-19',
        log: () => {},
        logWarn: () => {},
    });
    mockDist('utils/network', {
        getUserState: () => ({ gid: 1001, accountId: '5' }),
        networkEvents: { on: () => {} },
        sendMsgAsync: async (service, method, body) => {
            calls.push({ service, method, body });
            if (method === 'CheckIntimacyWeeklyLimit') {
                if (options.weeklyError) throw options.weeklyError;
                const reply = options.weeklyReply || {
                    friend_gid: 2002,
                    weekly_limit: 500,
                    reset_time: 1797782400,
                    can_add: true,
                };
                return { body: types.CheckIntimacyWeeklyLimitReply.encode(types.CheckIntimacyWeeklyLimitReply.create(reply)).finish() };
            }
            if (method === 'Use') {
                if (options.useError) throw options.useError;
                const req = types.UseRequest.decode(body);
                const reply = {
                    used_items: [{ id: 6011, count: 1, uid: req.item.uid }],
                    social_reward: { item_id: 6011, items: [{ id: 1101, count: 30 }] },
                };
                return { body: types.UseReply.encode(types.UseReply.create(reply)).finish() };
            }
            throw new Error(`unexpected ${service}.${method}`);
        },
    });
    mockDist('models/store', {
        isAutomationOn: (key) => (key === 'friend_rabbit' ? options.auto !== false : false),
        getFriendBlacklist: () => options.blacklist || [],
        getFriendRabbitTargetGids: () => options.targetGids || [],
    });
    mockDist('services/warehouse', {
        getBag: async () => ({ item_bag: { items: bagItems } }),
        getBagItems: (reply) => reply?.item_bag?.items || [],
    });
    mockDist('services/friend/api', {
        enterFriendFarm: async (gid, _priority, reason) => {
            calls.push({ service: 'visit', method: 'Enter', gid, reason });
            return { basic: { gid, name: '好友甲' }, lands: [], farmSocialEvents: options.enterEvents || [] };
        },
        leaveFriendFarm: async (gid) => {
            calls.push({ service: 'visit', method: 'Leave', gid });
        },
    });
    mockDist('services/friend/fnos-alt-coop', {
        getAltCoopSettings: () => options.altCoop || null,
    });

    const id = require.resolve('../dist/services/friend-rabbit');
    delete require.cache[id];
    const service = require(id);
    service.resetFriendRabbitRuntime();
    if (options.dailyUsed) {
        for (let i = 0; i < options.dailyUsed; i += 1) service.noteDailyUse(1);
    }
    if (options.notifyUsed != null) {
        service.applyItemUseDailyNotify({
            current: [{ type: 7, value: { current: options.notifyUsed, limit: 100, item_ids: [7, 23] } }],
        });
        dailyNotifyUsed = options.notifyUsed;
    }
    return { service, calls, types, dailyNotifyUsed };
}

test('无库存时跳过，不发 Use', async () => {
    const h = await harness({ bagItems: [] });
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [] },
    });
    assert.equal(result.placed, false);
    assert.equal(result.reason, 'no_inventory');
    assert.equal(h.calls.some(call => call.method === 'Use'), false);
});

test('周亲密度达上限时跳过，不浪费道具', async () => {
    const h = await harness({
        weeklyReply: { friend_gid: 2002, weekly_limit: 500, reset_time: 1797782400, can_add: false },
    });
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [] },
    });
    assert.equal(result.placed, false);
    assert.equal(result.reason, 'weekly_limit');
    assert.equal(h.calls.some(call => call.method === 'Use'), false);
    assert.equal(h.calls.some(call => call.method === 'CheckIntimacyWeeklyLimit'), true);
});

test('日上限 100 次后停止放置', async () => {
    const h = await harness({ notifyUsed: 100 });
    assert.equal(h.service.isDailyLimitReached(), true);
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [] },
    });
    assert.equal(result.placed, false);
    assert.equal(result.reason, 'daily_limit');
    assert.equal(h.calls.length, 0);
});

test('ItemService.Use 传参包含背包 uid 与 host_gid', async () => {
    const h = await harness();
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [] },
    });
    assert.equal(result.placed, true);
    const useCall = h.calls.find(call => call.method === 'Use');
    assert.ok(useCall);
    const decoded = h.types.UseRequest.decode(useCall.body);
    assert.equal(Number(decoded.item.id), 6011);
    assert.equal(Number(decoded.item.count), 1);
    assert.equal(Number(decoded.item.uid), 39317);
    assert.equal(Number(decoded.target.host_gid), 2002);
    assert.equal(Number(decoded.target.use_config_id), 0);
});

test('农场已有兔子时跳过', async () => {
    const h = await harness({
        enterEvents: [{ item_id: 6011, visitor_gid: 1001, timestamp: 1797668073, expire_time: 1797927273 }],
    });
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [{ item_id: 6011, timestamp: 1797668073, expire_time: 1797927273 }] },
    });
    assert.equal(result.placed, false);
    assert.equal(result.reason, 'already_present');
    assert.equal(h.calls.some(call => call.method === 'Use'), false);
});

test('Use 失败时自动流程记为跳过，手动流程抛出错误', async () => {
    const auto = await harness({ useError: Object.assign(new Error('server busy'), { errorMessage: 'server busy' }) });
    const skipped = await auto.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: { farmSocialEvents: [] },
        manual: false,
    });
    assert.equal(skipped.placed, false);
    assert.equal(skipped.reason, 'use_failed');

    const manual = await harness({ useError: Object.assign(new Error('server busy'), { errorMessage: 'server busy' }) });
    await assert.rejects(
        () => manual.service.placeRabbitOnEnteredFarm({
            friendGid: 2002,
            friendName: '好友甲',
            enterReply: { farmSocialEvents: [] },
            manual: true,
        }),
        /server busy/,
    );
});

test('黑名单与只给大号放捣乱时不自动放兔子', async () => {
    const blocked = await harness({ blacklist: [2002] });
    assert.equal(blocked.service.canAutoPlaceRabbitOnFriend(2002, { accountId: '5', myGid: 1001 }), false);

    const alt = await harness({ altCoop: { masterGid: 3003, badOnly: true } });
    assert.equal(alt.service.canAutoPlaceRabbitOnFriend(2002, { accountId: '5', myGid: 1001 }), false);
    assert.equal(alt.service.canAutoPlaceRabbitOnFriend(3003, { accountId: '5', myGid: 1001 }), true);
});

test('放兔子白名单：指定好友才放，不在名单跳过，空名单按全部放', async () => {
    const empty = await harness({ targetGids: [] });
    assert.equal(empty.service.canAutoPlaceRabbitOnFriend(2002, { accountId: '5', myGid: 1001 }), true);
    assert.equal(empty.service.canAutoPlaceRabbitOnFriend(2003, { accountId: '5', myGid: 1001 }), true);

    const listed = await harness({ targetGids: [2002] });
    assert.equal(listed.service.canAutoPlaceRabbitOnFriend(2002, { accountId: '5', myGid: 1001 }), true);
    assert.equal(listed.service.canAutoPlaceRabbitOnFriend(2003, { accountId: '5', myGid: 1001 }), false);

    const skipped = await listed.service.tryAutoPlaceRabbit(
        { gid: 2003, name: '好友乙' },
        { farmSocialEvents: [] },
        { accountId: '5', myGid: 1001 },
    );
    assert.equal(skipped.placed, false);
    assert.equal(skipped.reason, 'policy');
    assert.equal(listed.calls.some(call => call.method === 'Use'), false);

    const allowed = await listed.service.tryAutoPlaceRabbit(
        { gid: 2002, name: '好友甲' },
        { farmSocialEvents: [] },
        { accountId: '5', myGid: 1001 },
    );
    assert.equal(allowed.placed, true);
});

test('周上限回包 remaining 缺省为 0 且 can_add 为真时仍允许放置', async () => {
    const h = await harness({
        weeklyReply: { friend_gid: 2002, weekly_limit: 500, reset_time: 1797782400, can_add: true },
    });
    assert.equal(h.service.weeklyLimitReached({
        friend_gid: 2002,
        weekly_limit: 500,
        reset_time: 1797782400,
        remaining: 0,
        weekly_gained: 0,
        can_add: true,
    }), false);
});

test('Enter 回包 field 14 可解析已放置的小兔子', async () => {
    const h = await harness();
    const eventBody = h.types.FarmSocialEvent.encode(h.types.FarmSocialEvent.create({
        item_id: 6011,
        visitor_gid: 1001,
        timestamp: 1797668073,
        expire_time: 1797927273,
    })).finish();
    const writer = protobuf.Writer.create();
    writer.uint32((14 << 3) | 2).bytes(eventBody);
    const events = h.service.extractEnterFarmSocialEvents(writer.finish());
    assert.equal(events.length, 1);
    assert.equal(Number(events[0].item_id), 6011);
    assert.equal(Number(events[0].expire_time), 1797927273);
    assert.equal(h.service.hasActiveRabbit(events, 1797668073), true);
});

test('好友农场 Enter field 14 已有兔子时跳过放置', async () => {
    const h = await harness();
    const result = await h.service.placeRabbitOnEnteredFarm({
        friendGid: 2002,
        friendName: '好友甲',
        enterReply: {
            social_events: [{ item_id: 6011, visitor_gid: 1001, timestamp: 1797668073, expire_time: 1797927273 }],
        },
    });
    assert.equal(result.placed, false);
    assert.equal(result.reason, 'already_present');
    assert.equal(h.calls.some(call => call.method === 'Use'), false);
});
