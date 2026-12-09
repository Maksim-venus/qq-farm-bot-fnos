// [fnos-fork] 2026-12-09 以薯换福：每日红薯种子自动领取（GetGroup + Operate cmd 91）、开关、活动结束不请求；红薯作物 / 种子配置。
// 回包按 2026-12-09 抓包的字段结构用 proto 现编（不含任何抓包里的身份信息）。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fnos-yishu-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
process.env.FARM_ACCOUNT_ID = '7';
const dist = rel => require.resolve(path.join('..', 'dist', rel));
const mock = (rel, exports) => { const id = dist(rel); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const logs = [];
const clock = { sec: 1796795000 }; // 2026-12-09 13:43（北京时间），活动进行中
const realUtils = require('../dist/utils/utils');
mock('utils/utils', { ...realUtils, getServerTimeSec: () => clock.sec, log: (t, m) => logs.push(`${t}|${m}`), logWarn: (t, m) => logs.push(`WARN|${t}|${m}`) });
const { loadProto, types } = require('../dist/utils/proto');
const net = { calls: [], claimed: false, endSec: 1796831999, status: 1, failOperate: null };
function activity() {
    return {
        head: { id: 2026111708, group_id: 2026111707, type: 26, name: '以薯换福', start_time: 1795572000, end_time: net.endSec, status: net.status },
        yishu: { daily: { seed_claimed: net.claimed }, flags: { field_3: true }, base_price: 148, price_rate_bp: 10000 },
    };
}
mock('utils/network', {
    getUserState: () => ({ gid: 1 }), getWsErrorState: () => ({}), getWs: () => null, invalidateGameScene: () => {},
    sendMsgAsync: async (service, method, body) => {
        net.calls.push({ service, method, body: Buffer.from(body) });
        if (method === 'GetGroup') {
            const reply = { group: { head: { id: 2026111707, type: 1, name: '以薯换福', status: 1 }, children: [activity(), { head: { id: 2026111709, group_id: 2026111707, type: 6 } }] } };
            return { body: types.YishuGetGroupReply.encode(reply).finish() };
        }
        if (method === 'Operate') {
            if (net.failOperate) throw new Error(net.failOperate);
            net.claimed = true;
            return { body: types.YishuOperateReply.encode({ id: 2026111708, cmd: 91, activity: activity(), claim_seed: { items: [{ id: 20307, count: 28 }] } }).finish() };
        }
        throw new Error(`unexpected ${method}`);
    },
});
const store = require('../dist/models/store');
const yishu = require('../dist/services/fnos-yishu-activity');
const ranch = require('../dist/services/ranch/fnos-ranch');
const gameConfig = require('../dist/config/gameConfig');
test.before(() => loadProto());
test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));
function reset() { logs.length = 0; net.calls = []; net.claimed = false; net.endSec = 1796831999; net.status = 1; net.failOperate = null; clock.sec = 1796795000; yishu.resetFnosYishuRuntime(); }

test('默认开；未领时领取今日红薯种子（cmd 91），同一天不再请求', async () => {
    assert.equal(ranch.normalizeFnosRanch(undefined).yishuAutoClaimSeed, true);
    store.applyConfigSnapshot({}, { accountId: '7' });
    reset();
    assert.equal(await yishu.runYishuTick(1e12), true);
    assert.deepEqual(net.calls.map(c => c.method), ['GetGroup', 'GetGroup', 'Operate']);
    assert.equal(net.calls[0].service, 'gamepb.activitypb.ActivityService');
    assert.equal(types.GetGroupRequest.decode(net.calls[0].body).group_id.toString(), '2026111707');
    // 抓包里的请求体：08 dc8590c607 10 5b fa0b 00 → {1: 2026111708, 2: 91, 191: {}}
    assert.equal(net.calls[2].body.toString('hex'), '08dc8590c607105bfa0b00');
    assert.ok(logs.some(m => m.includes('以薯换福：今日红薯种子已领取：红薯种子 ×28')), logs.join('\n'));
    net.calls = [];
    assert.equal(await yishu.runYishuTick(1e12 + 60 * 60 * 1000, { force: true }), false);
    assert.deepEqual(net.calls, [], '当天领过后不再请求');
    clock.sec += 24 * 3600; net.claimed = false; // 次日
    assert.equal(await yishu.runYishuTick(2e12), false, '次日：活动已过 2026-12-09 23:59:59，不请求');
    assert.deepEqual(net.calls, []);
});

test('已领过：只读一次，不发 Operate；30 分钟内不重复读', async () => {
    reset();
    net.claimed = true;
    assert.equal(await yishu.runYishuTick(3e12), false);
    assert.deepEqual(net.calls.map(c => c.method), ['GetGroup']);
    net.calls = [];
    yishu.resetFnosYishuRuntime();
    net.claimed = false;
    assert.equal(await yishu.runYishuTick(3e12, {}), true);
    net.calls = [];
    assert.equal(await yishu.runYishuTick(3e12 + 1000), false);
    assert.deepEqual(net.calls, []);
});

test('活动结束（服务器时间超过结束时间）不发任何请求；服务器下发的状态不是进行中也不领', async () => {
    reset();
    clock.sec = 1796832000; // 2026-12-10 00:00:00
    assert.equal(await yishu.runYishuTick(4e12), false);
    assert.deepEqual(net.calls, []);
    reset();
    net.status = 2;
    assert.equal(await yishu.runYishuTick(4e12), false);
    assert.deepEqual(net.calls.map(c => c.method), ['GetGroup']);
});

test('领取失败写一次警告，10 分钟后再试', async () => {
    reset();
    net.failOperate = 'BOOM';
    assert.equal(await yishu.runYishuTick(5e12), false);
    assert.equal(logs.filter(m => m.startsWith('WARN|') && m.includes('领取红薯种子失败')).length, 1);
    net.calls = [];
    assert.equal(await yishu.runYishuTick(5e12 + 5 * 60 * 1000), false);
    assert.deepEqual(net.calls, [], '10 分钟内不重试');
});

test('开关关闭不请求，设置保存读回', async () => {
    reset();
    store.applyConfigSnapshot({ fnosRanch: { yishuAutoClaimSeed: false } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosRanch.yishuAutoClaimSeed, false);
    assert.equal(await yishu.runYishuTick(6e12), false);
    assert.deepEqual(net.calls, []);
    store.applyConfigSnapshot({ fnosRanch: { mugeAutoClaim: false } }, { accountId: '7' });
    assert.equal(store.getConfigSnapshot('7').fnosRanch.yishuAutoClaimSeed, false, '只改别的字段时沿用');
    store.applyConfigSnapshot({ fnosRanch: { yishuAutoClaimSeed: true } }, { accountId: '7' });
});

test('红薯：种子 20307 / 果实 40307 / 黄金·红薯 1040307 / 植物 1020307 可识别', () => {
    assert.equal(gameConfig.getItemById(20307).name, '红薯种子');
    assert.equal(gameConfig.getItemById(40307).name, '红薯');
    assert.equal(gameConfig.getItemById(1040307).name, '黄金·红薯');
    const plant = gameConfig.getPlantBySeedId(20307);
    assert.equal(plant.id, 1020307);
    assert.equal(gameConfig.getPlantName(1020307), '红薯');
    assert.equal(gameConfig.getFruitName(40307), '红薯');
    assert.equal(gameConfig.getPlantGrowTime(1020307), 43200);
    assert.equal(gameConfig.getFruitPrice(40307), 240);
    assert.deepEqual(gameConfig.parseSells(gameConfig.getItemById(1040307).sells), [{ currencyId: 1005, price: 3 }]);
    assert.equal(gameConfig.getItemById(20307).sell_cond, '活动区间外:2026111708');
    assert.ok(gameConfig.getAllSeeds().some(s => s.seedId === 20307 && s.name === '红薯' && s.growTime === 43200));
    // 2026-12-08 客户端配置（wxapkg 92）：经验/果实数以官方配置为准，图标从 CDN plant/extraRes bundle 补齐
    assert.equal(gameConfig.getPlantById(1020307).exp, 1440);
    assert.equal(gameConfig.getPlantById(1020307).fruit.count, 48);
    for (const id of [20307, 40307, 1040307, 1032, 1033])
        assert.match(gameConfig.getItemImageById(id), new RegExp(`/seed_images/${id}\\.png$`), `图标 ${id}`);
    assert.match(gameConfig.getSeedImageBySeedId(20307), /\/seed_images\/20307\.png$/);
    assert.equal(gameConfig.getItemById(1032).name, '蜜薯');
    assert.equal(gameConfig.getItemById(1033).name, '福气币');
});
