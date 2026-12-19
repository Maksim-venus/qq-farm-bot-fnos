// [fnos-fork] 不认识的菜：对照表判断、Bark 文案、去重持久化，以及失败/未配置不影响主流程。
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unknown-crop-data-'));
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unknown-crop-cloud-'));
process.env.QQ_FARM_DATA_DIR = dataDir;
process.env.QQ_FARM_GAME_DATA_DIR = cacheDir;
process.env.QQ_FARM_UNKNOWN_CROP_FILE = path.join(dataDir, 'unknown-crops.json');
process.env.NODE_TEST_CONTEXT = '1';
delete process.env.QQ_FARM_GAME_DATA_CLOUD;

const gameConfig = require('../dist/config/gameConfig');
const notice = require('../dist/services/fnos-unknown-crop-notice');

assert.equal(notice.isUnknownPlantId(1777777), true);
fs.mkdirSync(path.join(cacheDir, 'data'), { recursive: true });
fs.writeFileSync(path.join(cacheDir, 'data', 'Plant.json'), JSON.stringify([
    { id: 1777777, name: '云端新菜', seed_id: 27777, fruit: { id: 47777, count: 1 }, grow_phases: '种子:1;成熟:0;', exp: 1, seasons: 1, land_level_need: 1 },
]));
fs.writeFileSync(path.join(cacheDir, 'data', 'ItemInfo.json'), JSON.stringify([
    { id: 27777, type: 5, name: '云端新菜种子' },
]));
fs.writeFileSync(path.join(cacheDir, 'manifest.json'), JSON.stringify({
    version: 'test',
    files: { 'Plant.json': { path: 'data/Plant.json' }, 'ItemInfo.json': { path: 'data/ItemInfo.json' } },
}));
assert.equal(gameConfig.reloadConfigsIfCloudChanged(), true);

const phases = [{ phase: 2, begin_time: 1 }];
const channels = [{ channel: 'bark', enabled: true, token: 'device-key', endpoint: '', secret: '' }];

function unknownLand(id, plantId, extra = {}) {
    return { id, unlocked: true, plant: { id: plantId, phases }, ...extra };
}

function hooks(send, extra = {}) {
    return {
        isEnabled: () => true,
        getBarkChannels: () => channels,
        send,
        log() {},
        ...extra,
    };
}

describe('unknown crop bark notice', { concurrency: 1 }, () => {
    test('bundled names stay known, cloud names become known, missing ids stay unknown', () => {
        assert.equal(gameConfig.getPlantName(1020533), '金魔方');
        assert.equal(gameConfig.getPlantName(1777777), '云端新菜');
        assert.equal(notice.isUnknownPlantId(1020533), false);
        assert.equal(notice.isUnknownPlantId(1777777), false);
        assert.equal(notice.isUnknownPlantId(1099999), true);
        assert.equal(notice.isUnknownPlantId(0), false);
        assert.equal(notice.isUnknownSeedId(20533), false);
        assert.equal(notice.isUnknownSeedId(27777), false);
        assert.equal(notice.isUnknownSeedId(29876), true);
        assert.equal(notice.isUnknownSeedId(80001), false);
    });

    test('land collection skips slaves, locked plots and known crops', () => {
        const found = notice.collectUnknownFromLands([
            unknownLand(16, 1099999, { slave_land_ids: [17] }),
            unknownLand(17, 1099999, { master_land_id: 16 }),
            unknownLand(3, 1020533),
            unknownLand(4, 1777777),
            { id: 8, unlocked: false, plant: { id: 1099998, phases } },
            { id: 9, unlocked: true },
        ], { source: 'own' });
        assert.deepEqual(found.map(row => row.id), [1099999]);
        assert.deepEqual(found[0].landIds, [16]);
        assert.equal(found[0].kind, 'plant');
        assert.equal(found[0].source, 'own');
    });

    test('bag seeds: only seeds missing from both tables are collected', () => {
        const found = notice.collectUnknownFromSeeds([
            { seedId: 20533, name: '金魔方', count: 1 },
            { seedId: 29876, unknown: true, count: 2 },
            { seedId: 27777, count: 1 },
            { id: 80001, count: 4 },
        ]);
        assert.deepEqual(found.map(row => row.id), [29876]);
        assert.equal(found[0].kind, 'seed');
        assert.equal(found[0].source, 'bag');
    });

    test('notice text lists ids, own plots, bag and friend plots in Chinese', () => {
        const message = notice.buildUnknownCropMessage([
            { id: 1099999, kind: 'plant', source: 'own', landIds: [16, 2], friendName: '' },
            { id: 1099999, kind: 'plant', source: 'friend', landIds: [3], friendName: 'GID:12345' },
            { id: 29876, kind: 'seed', source: 'bag', landIds: [], friendName: '' },
            { id: 1088888, kind: 'plant', source: 'friend', landIds: [9, 1, 4, 5, 6, 7, 8, 10, 11], friendName: '张三' },
        ], '一号');
        assert.equal(message.title, '发现不认识的菜');
        assert.match(message.content, /^账号「一号」发现了对照表里还不认识的菜（内置和云端都没有名字）：/);
        assert.match(message.content, /· 作物 #1099999，自己的土地 #2、#16；好友农场的土地 #3/);
        assert.match(message.content, /· 种子 #29876，背包/);
        assert.match(message.content, /· 作物 #1088888，好友「张三」的土地 #1、#4、#5、#6、#7、#8、#9、#10 等 9 块/);
        assert.equal(message.content.includes('12345'), false);
    });

    test('same id notifies once, survives a fresh read, and a failed push retries only after the quiet period', async () => {
        notice.resetUnknownCropNoticeForTests();
        const file = process.env.QQ_FARM_UNKNOWN_CROP_FILE;
        fs.rmSync(file, { force: true });
        const logs = [];
        let now = 1_700_000_000_000;
        let calls = 0;
        const send = async () => {
            calls += 1;
            if (calls === 1) return [{ ok: false, msg: 'post https://api.day.app/device-key failed' }];
            return [{ ok: true, channel: 'bark' }];
        };
        const options = hooks(send, { now: () => now, log: (_level, msg) => logs.push(msg) });
        const sighting = [{ id: 1099999, kind: 'plant', source: 'own', landIds: [16], friendName: '' }];

        const failed = await notice.deliverUnknownCropNotice(sighting, options);
        assert.equal(failed.reason, 'failed');
        assert.equal(calls, 1);
        assert.equal(logs.some(line => line.includes('device-key') || line.includes('api.day.app')), false);
        const again = await notice.deliverUnknownCropNotice(sighting, options);
        assert.equal(again.reason, 'deduped');
        assert.equal(calls, 1);

        notice.resetUnknownCropNoticeForTests();
        const afterRestart = await notice.deliverUnknownCropNotice(sighting, options);
        assert.equal(afterRestart.reason, 'deduped');
        assert.equal(calls, 1);

        now += notice.RETRY_MS;
        const retried = await notice.deliverUnknownCropNotice(sighting, options);
        assert.equal(retried.reason, 'sent');
        assert.equal(calls, 2);
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.equal(saved.ids['1099999'].ok, true);

        notice.resetUnknownCropNoticeForTests();
        const quiet = await notice.deliverUnknownCropNotice(sighting, options);
        assert.equal(quiet.reason, 'deduped');
        assert.equal(calls, 2);
    });

    test('concurrent discoveries of the same id only send once', async () => {
        notice.resetUnknownCropNoticeForTests();
        fs.rmSync(process.env.QQ_FARM_UNKNOWN_CROP_FILE, { force: true });
        let calls = 0;
        const send = async () => {
            calls += 1;
            await new Promise(resolve => setTimeout(resolve, 20));
            return [{ ok: true }];
        };
        const sighting = [{ id: 1088888, kind: 'plant', source: 'friend', landIds: [4], friendName: '好友甲' }];
        const [first, second] = await Promise.all([
            notice.deliverUnknownCropNotice(sighting, hooks(send)),
            notice.deliverUnknownCropNotice(sighting, hooks(send)),
        ]);
        assert.deepEqual([first.reason, second.reason].sort(), ['deduped', 'sent']);
        assert.equal(calls, 1);
    });

    test('disabled switch and missing Bark do not throw, send, or record the id', async () => {
        notice.resetUnknownCropNoticeForTests();
        const file = process.env.QQ_FARM_UNKNOWN_CROP_FILE;
        fs.rmSync(file, { force: true });
        let calls = 0;
        const send = async () => {
            calls += 1;
            throw new Error('should not send');
        };
        const sighting = [{ id: 1099991, kind: 'plant', source: 'own', landIds: [1], friendName: '' }];
        const disabled = await notice.deliverUnknownCropNotice(sighting, hooks(send, { isEnabled: () => false }));
        assert.equal(disabled.reason, 'disabled');
        const noBark = await notice.deliverUnknownCropNotice(sighting, hooks(send, { getBarkChannels: () => [] }));
        assert.equal(noBark.reason, 'no-bark');
        const known = await notice.deliverUnknownCropNotice([
            { id: 1020533, kind: 'plant', source: 'own', landIds: [1], friendName: '' },
        ], hooks(send));
        assert.equal(known.reason, 'known');
        assert.equal(calls, 0);
        assert.equal(fs.existsSync(file), false);
    });

    test('scanning own land and bag does not throw when Bark push throws, and the worker sink forwards once', async () => {
        notice.resetUnknownCropNoticeForTests();
        fs.rmSync(process.env.QQ_FARM_UNKNOWN_CROP_FILE, { force: true });
        notice.setUnknownCropCoalesceMs(60_000);
        let calls = 0;
        notice.setUnknownCropRuntime({
            isEnabled: () => true,
            getBarkChannels: () => channels,
            send: async () => {
                calls += 1;
                throw new Error('network down');
            },
            log() {},
        });
        assert.doesNotThrow(() => {
            notice.noteOwnLands([unknownLand(16, 1099997)]);
            notice.noteBagSeeds([{ seedId: 29876, count: 1 }]);
        });
        await notice.flushUnknownCropNoticeNow();
        assert.equal(calls, 1);
        const saved = JSON.parse(fs.readFileSync(process.env.QQ_FARM_UNKNOWN_CROP_FILE, 'utf8'));
        assert.equal(saved.ids['1099997'].ok, false);
        assert.equal(saved.ids['29876'].ok, false);

        notice.resetUnknownCropNoticeForTests();
        fs.rmSync(process.env.QQ_FARM_UNKNOWN_CROP_FILE, { force: true });
        notice.setUnknownCropCoalesceMs(60_000);
        const forwarded = [];
        notice.setUnknownCropSink((batch) => forwarded.push(batch));
        notice.noteFriendLands([unknownLand(3, 1099996)], 'GID:9');
        notice.noteFriendLands([unknownLand(3, 1099996)], 'GID:9');
        await notice.flushUnknownCropNoticeNow();
        assert.equal(forwarded.length, 1);
        assert.equal(forwarded[0][0].id, 1099996);
        assert.equal(fs.existsSync(process.env.QQ_FARM_UNKNOWN_CROP_FILE), false);
    });

    test('shouldNotifyId stays quiet after success and after a recent failure', () => {
        const now = 5_000;
        const record = { version: 1, ids: { 7: { ok: true, at: 1, kind: 'plant' }, 8: { ok: false, at: now - 1000, kind: 'seed' } } };
        assert.equal(notice.shouldNotifyId(record, 7, now), false);
        assert.equal(notice.shouldNotifyId(record, 8, now), false);
        assert.equal(notice.shouldNotifyId(record, 8, now + notice.RETRY_MS), true);
        assert.equal(notice.shouldNotifyId(record, 9, now), true);
    });
});

test('unknownCropBark defaults on, and an explicit false survives later saves', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unknown-crop-store-'));
    fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
        offlineReminder: { channel: 'bark', endpoint: '', token: 'k', secret: '', title: 't', msg: 'm', offlineDeleteSec: 0 },
    }));
    const env = { ...process.env, QQ_FARM_DATA_DIR: dir };
    delete env.QQ_FARM_UNKNOWN_CROP_FILE;
    const cwd = path.join(__dirname, '..');
    const read = 'const store = require(\'./dist/models/store\'); console.log(JSON.stringify(store.getOfflineReminder()));';
    const run = code => spawnSync(process.execPath, ['-e', code], { cwd, env, encoding: 'utf8' });
    const first = run(read);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(JSON.parse(first.stdout.trim().split('\n').pop()).unknownCropBark, true);
    const write = run('const store = require(\'./dist/models/store\'); store.setOfflineReminder({ unknownCropBark: false });');
    assert.equal(write.status, 0, write.stderr);
    const second = run(read);
    assert.equal(JSON.parse(second.stdout.trim().split('\n').pop()).unknownCropBark, false);
    const keep = run('const store = require(\'./dist/models/store\'); store.setOfflineReminder({ title: \'换标题\' });');
    assert.equal(keep.status, 0, keep.stderr);
    const third = JSON.parse(run(read).stdout.trim().split('\n').pop());
    assert.equal(third.unknownCropBark, false);
    assert.equal(third.title, '换标题');
});
