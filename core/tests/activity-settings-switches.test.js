// 活动设置开关：琼酿换万金拆成「自动领取」「自动酿造」，川蜀纪行开关，以及川蜀纪行详情只读状态与活动目录适配。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-settings-'));
process.env.QQ_FARM_DATA_DIR = DATA_DIR;
process.env.FARM_ACCOUNT_ID = '9';

const qiongniang = require('../dist/services/fnos-qiongniang-activity');
const store = require('../dist/models/store');

test.after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

test('琼酿换万金：默认两个子开关都开；旧总开关兼容；子开关可分别保存', () => {
    const n = qiongniang.normalizeFnosQiongniangAuto;
    assert.deepEqual(n(undefined), { enabled: true, autoClaim: true, autoBrew: true });
    assert.deepEqual(n({ enabled: false }), { enabled: false, autoClaim: false, autoBrew: false });
    assert.deepEqual(n({ autoClaim: true, autoBrew: false }), { enabled: true, autoClaim: true, autoBrew: false });

    store.applyConfigSnapshot({ fnosQiongniangAuto: { autoClaim: false, autoBrew: true } }, { accountId: '9' });
    assert.deepEqual(store.getConfigSnapshot('9').fnosQiongniangAuto, { enabled: true, autoClaim: false, autoBrew: true });
    // 只改一项时另一项保持
    store.applyConfigSnapshot({ fnosQiongniangAuto: { autoBrew: false } }, { accountId: '9' });
    assert.deepEqual(store.getConfigSnapshot('9').fnosQiongniangAuto, { enabled: false, autoClaim: false, autoBrew: false });
    store.applyConfigSnapshot({ fnosQiongniangAuto: { enabled: true } }, { accountId: '9' });
    assert.deepEqual(store.getConfigSnapshot('9').fnosQiongniangAuto, { enabled: true, autoClaim: true, autoBrew: true });
});

test('川蜀纪行开关默认开，可关闭并读回', () => {
    assert.equal(store.getConfigSnapshot('9').travelAuto, true);
    store.applyConfigSnapshot({ travelAuto: false }, { accountId: '9' });
    assert.equal(store.getConfigSnapshot('9').travelAuto, false);
    store.applyConfigSnapshot({ travelAuto: true }, { accountId: '9' });
    assert.equal(store.getConfigSnapshot('9').travelAuto, true);
});

test('活动目录把川蜀纪行（2026122500 / 2026122501）识别为已适配', () => {
    const { buildActivityGameplayBindings, resolveActivityGameplays } = require('../dist/services/activity-gameplay-registry');
    const bindings = buildActivityGameplayBindings({});
    for (const id of ['2026122500', '2026122501']) {
        const resolved = resolveActivityGameplays([id], bindings);
        assert.equal(resolved.gameplayKey, 'chuanshu', id);
        assert.equal(resolved.detailTarget, 'chuanshu', id);
    }
    assert.equal(resolveActivityGameplays(['2026072701'], bindings).gameplayKey, 'stellar');
});

test('活动设置保存牧歌初启 / 以薯换福时不影响其他牧场设置', () => {
    store.applyConfigSnapshot({ fnosRanch: { friendFeed: true, illustratedAutoClaim: false } }, { accountId: '9' });
    store.applyConfigSnapshot({ fnosRanch: { mugeAutoClaim: false, yishuAutoClaimSeed: false } }, { accountId: '9' });
    const ranch = store.getConfigSnapshot('9').fnosRanch;
    assert.equal(ranch.mugeAutoClaim, false);
    assert.equal(ranch.yishuAutoClaimSeed, false);
    assert.equal(ranch.friendFeed, true);
    assert.equal(ranch.illustratedAutoClaim, false);
});
