// 放兔子好友名单：保存后持久化，GET /api/settings 要返回该字段，刷新后才能回显勾选。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-rabbit-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
const store = require('../dist/models/store');

test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

test('放兔子好友名单保存后可读回（字符串 GID 归一成数字、去重）', () => {
    store.applyConfigSnapshot({ friendRabbitTargetGids: ['4300123456', 4300000002, 4300123456] }, { accountId: '5' });
    assert.deepEqual(store.getConfigSnapshot('5').friendRabbitTargetGids, [4300123456, 4300000002]);
    // 保存其他设置不会清掉名单
    store.applyConfigSnapshot({ travelAuto: false }, { accountId: '5' });
    assert.deepEqual(store.getConfigSnapshot('5').friendRabbitTargetGids, [4300123456, 4300000002]);
    store.applyConfigSnapshot({ friendRabbitTargetGids: [] }, { accountId: '5' });
    assert.deepEqual(store.getConfigSnapshot('5').friendRabbitTargetGids, []);
});

test('GET /api/settings 返回 friendRabbitTargetGids', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'admin', 'account-routes.ts'), 'utf8');
    const get = src.slice(src.indexOf("app.get('/api/settings'"));
    const body = get.slice(0, get.indexOf('res.json(') + get.slice(get.indexOf('res.json(')).indexOf('});'));
    assert.match(body, /friendRabbitTargetGids,/);
});
