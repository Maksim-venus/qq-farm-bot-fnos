const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const protobuf = require('protobufjs');

async function loadRoot() {
    const root = new protobuf.Root();
    await root.load([
        path.join(__dirname, '../src/proto/corepb.proto'),
        path.join(__dirname, '../src/proto/plantpb.proto'),
    ], { keepCase: true });
    return root;
}

test('点击自家兔子的 Farming 请求不传 land_ids，field 5 为 6011', async () => {
    const root = await loadRoot();
    const Request = root.lookupType('gamepb.plantpb.FarmingRequest');
    const body = Buffer.from(Request.encode(Request.create({
        host_gid: 1009631504,
        field_3: 0,
        field_4: 0,
        social_event_item_ids: [6011],
    })).finish());
    const decoded = Request.decode(body);
    assert.deepEqual(Array.from(decoded.land_ids || []), []);
    assert.equal(Number(decoded.host_gid), 1009631504);
    assert.equal(Number(decoded.field_3), 0);
    assert.equal(Number(decoded.field_4), 0);
    assert.deepEqual(Array.from(decoded.social_event_item_ids, value => Number(value)), [6011]);
});

test('FarmSocialEvent 可解码 field 4 过期时间', async () => {
    const root = await loadRoot();
    const Event = root.lookupType('gamepb.plantpb.FarmSocialEvent');
    const decoded = Event.decode(Event.encode(Event.create({
        item_id: 6011,
        visitor_gid: 2002,
        timestamp: 1797669060,
        expire_time: 1797928260,
    })).finish());
    assert.equal(Number(decoded.item_id), 6011);
    assert.equal(Number(decoded.expire_time), 1797928260);
});

function mockDist(name, exports) {
    const id = require.resolve(`../dist/${name}`);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function harness(options = {}) {
    const calls = [];
    mockDist('models/store', {
        isAutomationOn: (key) => (key === 'farm_rabbit_click' ? options.enabled !== false : true),
    });
    mockDist('utils/network', {
        getUserState: () => ({ gid: 1001 }),
    });
    mockDist('utils/utils', {
        toNum: (value) => Number(value) || 0,
        log: (...args) => { calls.push({ type: 'log', args }); },
        logWarn: (...args) => { calls.push({ type: 'warn', args }); },
    });
    mockDist('services/automation-lock', {
        runExclusiveAutomationTask: async (_name, fn) => fn(),
    });
    mockDist('services/farm/api', {
        farming: async (landIds, socialEventItemIds) => {
            calls.push({ type: 'farming', landIds, socialEventItemIds });
            if (options.farmingError) throw options.farmingError;
            return options.reply || {
                social_event_rewards: [{ item_id: 6011, reward: { id: 1101, count: 30 } }],
            };
        },
    });
    const id = require.resolve('../dist/services/farm/rabbit-click');
    delete require.cache[id];
    return { service: require(id), calls };
}

test('自家 AllLands 含 6011 时自动点击并记录经验', async () => {
    const h = harness();
    const result = await h.service.clickOwnFarmRabbit({
        social_events: [{ item_id: 6011, visitor_gid: 2002, timestamp: 1797669060, expire_time: 1797928260 }],
    }, 'all_lands');
    assert.equal(result.clicked, true);
    assert.equal(result.message, '+30 种植经验');
    assert.deepEqual(h.calls.find(call => call.type === 'farming'), {
        type: 'farming',
        landIds: [],
        socialEventItemIds: [6011],
    });
});

test('没有兔子或点击失败时静默跳过', async () => {
    const absent = harness();
    const skipped = await absent.service.clickOwnFarmRabbit({ social_events: [{ item_id: 5005 }] });
    assert.equal(skipped.clicked, false);
    assert.equal(skipped.reason, 'absent');
    assert.equal(absent.calls.some(call => call.type === 'farming'), false);

    const failed = harness({ farmingError: new Error('already cleared') });
    const result = await failed.service.clickOwnFarmRabbit({ social_events: [{ item_id: 6011 }] });
    assert.equal(result.clicked, false);
    assert.equal(result.reason, 'error');
});

test('关闭自动点击开关时不发 Farming', async () => {
    const h = harness({ enabled: false });
    const result = await h.service.clickOwnFarmRabbit({ social_events: [{ item_id: 6011 }] });
    assert.equal(result.clicked, false);
    assert.equal(result.reason, 'disabled');
    assert.equal(h.calls.some(call => call.type === 'farming'), false);
});
