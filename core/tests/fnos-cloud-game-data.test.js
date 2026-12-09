// [fnos-fork] 2026-12-09 云端作物/种子/物品对照数据：内置补全、未知 id 兜底、同步与缓存。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-game-data-'));
process.env.QQ_FARM_GAME_DATA_DIR = cacheDir;
delete process.env.QQ_FARM_GAME_DATA_CLOUD;
const TEST_TOKEN = 'test-token-abcdefghijklmnop';
process.env.QQ_FARM_GAME_DATA_TOKEN = TEST_TOKEN; // 云端站全站鉴权：同步必须带 token（真实构建由打包注入）

const gameConfig = require('../dist/config/gameConfig');
const cloud = require('../dist/config/fnos-game-data');
const sync = require('../dist/services/fnos-game-data-sync');
const { buildLandDetail } = require('../dist/services/farm/land-analysis');

const BUNDLED_ICONS = path.join(__dirname, '..', 'src', 'gameConfig', 'seed_images_named', 'seed_images');
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('fake-png-body')]);

test('bundled config includes official 2026-12-08 crops and items (金魔方, 节令奖励种子)', () => {
    assert.equal(gameConfig.getPlantName(1020533), '金魔方');
    assert.equal(gameConfig.getPlantBySeedId(20533).fruit.id, 40533);
    assert.equal(gameConfig.getPlantExp(1020533), 1680);
    assert.equal(gameConfig.getItemName(20533), '金魔方种子');
    for (const [id, name] of [[26086, '鹤望兰种子'], [21394, '绿萼梅种子'], [20441, '红豆种子'], [21467, '腊梅花种子']]) {
        assert.equal(gameConfig.getItemName(id), name);
        assert.ok(gameConfig.getItemImageById(id).endsWith(`/seed_images/${id}.png`), `icon ${id}`);
    }
    assert.ok(gameConfig.getSeedImageBySeedId(20533));
});

test('unknown ids fall back to 未知作物/种子/果实/物品 #id instead of raw numbers', () => {
    assert.equal(gameConfig.getPlantName(1099999), '未知作物 #1099999');
    assert.equal(gameConfig.getPlantNameBySeedId(29876), '未知种子 #29876');
    assert.equal(gameConfig.getFruitName(49876), '未知果实 #49876');
    assert.equal(gameConfig.getItemName(29876), '未知种子 #29876');
    assert.equal(gameConfig.getItemName(49876), '未知果实 #49876');
    assert.equal(gameConfig.getItemName(98765432), '未知物品 #98765432');
    assert.equal(gameConfig.getItemImageById(98765432), '');
    assert.equal(gameConfig.getPlantGrowTime(1099999), 0);
});

test('unknown crop on a land still shows name, countdown and progress estimated from phases', () => {
    const now = 1800000000;
    const detail = buildLandDetail({
        id: 16, unlocked: true, level: 3,
        plant: { id: 1099999, phases: [{ phase: 2, begin_time: now - 3600 }, { phase: 6, begin_time: now + 7200 }] },
    }, { nowSec: now });
    assert.equal(detail.status, 'growing');
    assert.equal(detail.plantName, '未知作物 #1099999');
    assert.equal(detail.matureInSec, 7200);
    assert.equal(detail.totalGrowTime, 10800);
    assert.equal(detail.seedImage, '');
});

test('mergeRowsById: overlay wins field by field, keeps bundled-only rows and fields', () => {
    const merged = cloud.mergeRowsById(
        [{ id: 1, name: 'a', note: 'keep' }, { id: 2, name: 'b' }],
        [{ id: 2, name: 'B', extra: 1 }, { id: 3, name: 'c' }, { name: 'no-id' }, null],
    );
    assert.deepEqual(merged, [{ id: 1, name: 'a', note: 'keep' }, { id: 2, name: 'B', extra: 1 }, { id: 3, name: 'c' }]);
    assert.deepEqual(cloud.mergeRowsById([{ id: 1 }], null), [{ id: 1 }]);
});

function makeSite({ plantName = '测试云端作物', version = '2026.12.9-test01', generatedAt = '2026-12-09T08:00:00.000Z' } = {}) {
    const plants = [{ id: 1777777, name: plantName, seed_id: 27777, fruit: { id: 47777, count: 8 }, grow_phases: '种子:600;成熟:0;', exp: 99, seasons: 1, land_level_need: 1 }];
    const items = [
        { id: 27777, type: 5, name: `${plantName}种子`, level: 3, sells: '1001:10' },
        { id: 47777, type: 6, name: plantName, sells: '1001:5' },
    ];
    const bundledIcon = fs.readFileSync(path.join(BUNDLED_ICONS, '20002.png'));
    const files = {
        'data/Plant.json': Buffer.from(JSON.stringify(plants)),
        'data/ItemInfo.json': Buffer.from(JSON.stringify(items)),
        'icons/27777.png': PNG,
        'icons/20002.png': bundledIcon,
    };
    const manifest = {
        schema: 1, version, contentHash: sha(Buffer.concat(Object.values(files))).slice(0, 12), generatedAt,
        files: {
            'Plant.json': { path: 'data/Plant.json', sha256: sha(files['data/Plant.json']), count: 1 },
            'ItemInfo.json': { path: 'data/ItemInfo.json', sha256: sha(files['data/ItemInfo.json']), count: 2 },
        },
        iconPath: 'icons/',
        icons: { 27777: sha(PNG), 20002: sha(bundledIcon) },
    };
    files['game-data.json'] = Buffer.from(JSON.stringify(manifest));
    return files;
}

function fakeFetch(sites, log, headerLog) {
    return async (url, init) => {
        log.push(url);
        if (headerLog) headerLog.push(init && init.headers ? { ...init.headers } : {});
        const m = /^https:\/\/([^/]+)\/(.+)$/.exec(url);
        let site = m && sites[m[1]];
        // 模拟云端站鉴权：{ requireToken, files }，缺 token 或不符返回 401（与 Pages 中间件一致）
        if (site && site.requireToken) {
            const auth = init && init.headers ? init.headers.authorization : '';
            if (auth !== `Bearer ${site.requireToken}`) return { ok: false, status: 401, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
            site = site.files;
        }
        if (site === 'down') return { ok: false, status: 503, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
        const body = site && site[m[2]];
        if (!body) return { ok: false, status: 404, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
        return { ok: true, status: 200, headers: new Map(), arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length) };
    };
}

test('sync: falls back to the next source, caches only changed icons, then reloads config', async () => {
    const site = makeSite();
    const log = [];
    const result = await sync.syncGameData({
        sources: ['https://primary.test', 'https://fallback.test'],
        fetchImpl: fakeFetch({ 'primary.test': 'down', 'fallback.test': site }, log),
        now: () => 1765267200000,
        onApplied: () => gameConfig.reloadConfigsIfCloudChanged(),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.equal(result.downloadedIcons, 1);
    assert.ok(!log.some(url => url.endsWith('/icons/20002.png')), 'icon identical to bundled is not downloaded');
    assert.ok(fs.existsSync(path.join(cacheDir, 'icons', '27777.png')));
    assert.ok(!fs.existsSync(path.join(cacheDir, 'icons', '20002.png')));
    // 云端新作物叠加到内置配置上，内置作物照旧
    assert.equal(gameConfig.getPlantName(1777777), '测试云端作物');
    assert.equal(gameConfig.getPlantNameBySeedId(27777), '测试云端作物');
    assert.equal(gameConfig.getPlantName(1020533), '金魔方');
    assert.ok(gameConfig.getItemImageById(27777).endsWith('/seed_images/27777.png'));
    const status = sync.getGameDataStatus();
    assert.equal(status.version, '2026.12.9-test01');
    assert.equal(status.checkedAt, 1765267200000);
    assert.equal(status.source, 'https://fallback.test');
    assert.equal(status.lastError, '');
});

test('sync: unchanged manifest downloads nothing; stale mirror does not roll back', async () => {
    const log = [];
    const same = await sync.syncGameData({ sources: ['https://fallback.test'], fetchImpl: fakeFetch({ 'fallback.test': makeSite() }, log) });
    assert.equal(same.changed, false);
    assert.deepEqual(log, ['https://fallback.test/game-data.json']);

    const older = makeSite({ plantName: '旧数据', version: '2026.12.1-old', generatedAt: '2026-12-01T00:00:00.000Z' });
    const stale = await sync.syncGameData({ sources: ['https://mirror.test'], fetchImpl: fakeFetch({ 'mirror.test': older }, []) });
    assert.equal(stale.changed, false);
    assert.equal(stale.staleSource, true);
    assert.equal(gameConfig.getPlantName(1777777), '测试云端作物');
});

test('sync: hash mismatch or offline keeps the existing cache and records the error', async () => {
    const bad = makeSite({ plantName: '坏数据', version: '2026.12.10-bad', generatedAt: '2026-12-10T00:00:00.000Z' });
    bad['data/Plant.json'] = Buffer.from('[{"id":1777777,"name":"被篡改"}]');
    const r1 = await sync.syncGameData({ sources: ['https://bad.test'], fetchImpl: fakeFetch({ 'bad.test': bad }, []) });
    assert.equal(r1.ok, false);
    assert.match(r1.error, /sha256/);
    const r2 = await sync.syncGameData({ sources: ['https://a.test', 'https://b.test'], fetchImpl: fakeFetch({ 'a.test': 'down', 'b.test': 'down' }, []) });
    assert.equal(r2.ok, false);
    assert.match(r2.error, /所有数据源都不可用/);
    gameConfig.reloadConfigsIfCloudChanged();
    assert.equal(gameConfig.getPlantName(1777777), '测试云端作物');
    assert.equal(sync.getGameDataStatus().version, '2026.12.9-test01');
});

test('validateManifest rejects malformed manifests', () => {
    assert.throws(() => sync.validateManifest({ schema: 2 }), /不支持/);
    assert.throws(() => sync.validateManifest({ schema: 1, version: 'v', contentHash: 'abcdef', files: {} }), /Plant/);
    const ok = JSON.parse(makeSite()['game-data.json']);
    assert.throws(() => sync.validateManifest({ ...ok, files: { ...ok.files, 'Plant.json': { ...ok.files['Plant.json'], path: '../x' } } }), /文件项无效/);
    assert.throws(() => sync.validateManifest({ ...ok, icons: { '../a': 'x' } }), /图标项无效/);
    assert.equal(sync.validateManifest(ok).version, '2026.12.9-test01');
});

test('default sources are only our own site (no GitHub raw / jsDelivr bypass)', () => {
    assert.deepEqual(sync.DEFAULT_SOURCES, ['https://qq-farm-bot-fnos.xinghuo.ltd', 'https://qq-farm-bot-fnos.pages.dev']);
    assert.equal(sync.getDataToken(), TEST_TOKEN);
});

function makeAuthSite() {
    const site = makeSite({ plantName: '带鉴权作物', version: '2026.12.20-auth01', generatedAt: '2026-12-20T00:00:00.000Z' });
    // 换一张新图标，确保图标请求也发生
    const newIcon = Buffer.concat([PNG, Buffer.from('-v2')]);
    site['icons/27777.png'] = newIcon;
    const manifest = JSON.parse(site['game-data.json']);
    manifest.icons['27777'] = sha(newIcon);
    manifest.contentHash = sha(newIcon).slice(0, 12);
    site['game-data.json'] = Buffer.from(JSON.stringify(manifest));
    return site;
}

test('sync: sends Authorization: Bearer on manifest, data and icon requests; token never in the URL', async () => {
    const site = makeAuthSite();
    const log = [];
    const headers = [];
    const result = await sync.syncGameData({
        sources: ['https://secure.test'],
        fetchImpl: fakeFetch({ 'secure.test': { requireToken: TEST_TOKEN, files: site } }, log, headers),
        now: () => 1766000000000,
        onApplied: () => gameConfig.reloadConfigsIfCloudChanged(),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.changed, true);
    assert.ok(log.some(u => u.endsWith('/game-data.json')) && log.some(u => u.includes('/data/')) && log.some(u => u.includes('/icons/')));
    assert.equal(headers.length, log.length);
    for (const h of headers) assert.equal(h.authorization, `Bearer ${TEST_TOKEN}`);
    for (const url of log) assert.ok(!url.includes(TEST_TOKEN));
    const status = sync.getGameDataStatus();
    assert.equal(status.authFailed, false);
    assert.equal(status.noToken, false);
    assert.equal(status.version, '2026.12.20-auth01');
    assert.equal(gameConfig.getPlantName(1777777), '带鉴权作物');
});

test('sync: 401 is flagged as authFailed, keeps cache/bundled data, and later success clears it', async () => {
    const before = sync.getGameDataStatus().version;
    const site = makeSite({ plantName: '不应被应用', version: '2026.12.21-denied', generatedAt: '2026-12-21T00:00:00.000Z' });
    process.env.QQ_FARM_GAME_DATA_TOKEN = 'wrong-token-abcdefghijklmnop';
    try {
        const log = [];
        const r = await sync.syncGameData({ sources: ['https://secure.test', 'https://secure2.test'], fetchImpl: fakeFetch({ 'secure.test': { requireToken: TEST_TOKEN, files: site }, 'secure2.test': { requireToken: TEST_TOKEN, files: site } }, log) });
        assert.equal(r.ok, false);
        assert.equal(r.authFailed, true);
        assert.match(r.error, /鉴权失败（401）/);
        assert.ok(!r.error.includes('wrong-token'));
        assert.deepEqual(log, ['https://secure.test/game-data.json', 'https://secure2.test/game-data.json']);
        const status = sync.getGameDataStatus();
        assert.equal(status.authFailed, true);
        assert.equal(status.version, before, 'cache version untouched');
        gameConfig.reloadConfigsIfCloudChanged();
        assert.equal(gameConfig.getPlantName(1777777), '带鉴权作物');
        assert.equal(gameConfig.getPlantName(1020533), '金魔方');
    } finally {
        process.env.QQ_FARM_GAME_DATA_TOKEN = TEST_TOKEN;
    }
    const ok = await sync.syncGameData({ sources: ['https://secure.test'], fetchImpl: fakeFetch({ 'secure.test': { requireToken: TEST_TOKEN, files: makeAuthSite() } }, []) });
    assert.equal(ok.ok, true, ok.error);
    assert.equal(sync.getGameDataStatus().authFailed, false);
});

test('sync: 401 on a data file after a good manifest is also reported as authFailed', async () => {
    const site = makeSite({ plantName: '半途拒绝', version: '2026.12.22-half', generatedAt: '2026-12-22T00:00:00.000Z' });
    const inner = fakeFetch({ 'half.test': site }, []);
    const fetchImpl = async (url, init) => (url.includes('/data/') ? { ok: false, status: 401, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) } : inner(url, init));
    const r = await sync.syncGameData({ sources: ['https://half.test'], fetchImpl });
    assert.equal(r.ok, false);
    assert.equal(r.authFailed, true);
    assert.equal(sync.getGameDataStatus().authFailed, true);
    assert.equal(sync.getGameDataStatus().version, '2026.12.20-auth01');
});

test('sync: without a token it does not touch the network, logs once, and falls back to cache/bundled data', async () => {
    delete process.env.QQ_FARM_GAME_DATA_TOKEN;
    try {
        assert.equal(sync.getDataToken(), '');
        let calls = 0;
        const fetchImpl = async () => { calls++; throw new Error('should not be called'); };
        const r1 = await sync.syncGameData({ sources: ['https://secure.test'], fetchImpl });
        const r2 = await sync.syncGameData({ sources: ['https://secure.test'], fetchImpl });
        assert.equal(calls, 0);
        assert.equal(r1.ok, false);
        assert.equal(r1.noToken, true);
        assert.equal(r2.noToken, true);
        const status = sync.getGameDataStatus();
        assert.equal(status.noToken, true);
        assert.equal(status.authFailed, false);
        assert.equal(status.version, '2026.12.20-auth01', 'cached version still applied');
        assert.equal(gameConfig.getPlantName(1020533), '金魔方');
    } finally {
        process.env.QQ_FARM_GAME_DATA_TOKEN = TEST_TOKEN;
    }
});

test('token is injected at build time only: no token literal in tracked sources', () => {
    const root = path.join(__dirname, '..', '..');
    const src = fs.readFileSync(path.join(root, 'core', 'src', 'services', 'fnos-game-data-sync.ts'), 'utf8');
    assert.match(src, /declare const __FARM_DATA_TOKEN__/);
    assert.ok(!/Bearer [A-Za-z0-9_-]{20,}/.test(src));
    const buildSh = fs.readFileSync(path.join(root, 'fnos', 'build.sh'), 'utf8');
    const buildSea = fs.readFileSync(path.join(root, 'fnos', 'sea', 'build-sea.sh'), 'utf8');
    assert.match(buildSh, /FARM_DATA_TOKEN/);
    assert.match(buildSea, /--define:__FARM_DATA_TOKEN__/);
    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.match(gitignore, /^secrets\/$/m);
});

test('site middleware template: Bearer / X-Farm-Token / Basic pass, everything else 401 with login prompt, private cache', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'fnos', 'scripts', 'game-data-functions', '_middleware.js'), 'utf8');
    const mw = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
    const env = { FPK_TOKEN: 'tok-abcdefghijklmnop', BASIC_PASS: 'pw-12345', BASIC_USER: 'maksim' };
    const next = async () => new Response('ok', { headers: { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
    const call = async headers => mw.onRequest({ request: new Request('https://x.test/game-data.json', { headers }), env, next });
    const basic = (u, p) => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`;
    for (const headers of [{ Authorization: `Bearer ${env.FPK_TOKEN}` }, { 'X-Farm-Token': env.FPK_TOKEN }, { Authorization: basic('maksim', env.BASIC_PASS) }]) {
        const res = await call(headers);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'private, max-age=3600');
        assert.equal(res.headers.get('access-control-allow-origin'), null);
    }
    for (const headers of [{}, { Authorization: 'Bearer nope' }, { 'X-Farm-Token': 'nope' }, { Authorization: basic('maksim', 'bad') }, { Authorization: basic('other', env.BASIC_PASS) }, { Authorization: 'Basic !!!' }]) {
        const res = await call(headers);
        assert.equal(res.status, 401);
        assert.equal(res.headers.get('www-authenticate'), 'Basic realm="qq-farm-bot-fnos", charset="UTF-8"');
        assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    // 未配置密钥时一律拒绝（不会因为空值而放行）
    const res = await mw.onRequest({ request: new Request('https://x.test/', { headers: { Authorization: 'Bearer ' } }), env: {}, next });
    assert.equal(res.status, 401);
});

test('QQ_FARM_GAME_DATA_CLOUD=0 ignores the cache', () => {
    process.env.QQ_FARM_GAME_DATA_CLOUD = '0';
    try {
        assert.equal(cloud.readAppliedManifest(), null);
        gameConfig.loadConfigs();
        assert.equal(gameConfig.getPlantName(1777777), '未知作物 #1777777');
    } finally {
        delete process.env.QQ_FARM_GAME_DATA_CLOUD;
        gameConfig.loadConfigs();
    }
    assert.equal(gameConfig.getPlantName(1777777), '带鉴权作物');
});

test.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
