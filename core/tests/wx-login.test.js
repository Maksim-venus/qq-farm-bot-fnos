const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { WxLoginService } = require('../dist/services/wx-login/service');
const { isPCAppstoreQimei36 } = require('../dist/services/wx-login/qimei-profile');

function stubPcQimei36(guid) {
    const hash = crypto.createHash('sha1').update(`stub-qimei:${guid}`).digest('hex');
    return `${hash.slice(0, 24)}3000${hash.slice(24, 32)}`;
}

test('WeChat createQrSession mints independent PC qimei36 and keeps it consistent across subscribe, OAuth, and callback', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    const events = [];
    const responses = [
        '<html><img src="/connect/qrcode/test-uuid-123" /></html>',
        'fake-jpeg-bytes',
        '{}',
        JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: ['login-buffer'] } } } }),
        JSON.stringify({ code: 0, nick_name: 'wechat-nickname' }),
    ];

    global.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const body = responses.shift();
        assert.notEqual(body, undefined);
        const headers = new Headers();
        if (String(url).includes('/pc_yyb/pcyyb_oauth')) {
            headers.append('set-cookie', 'openid=openid-value; Path=/');
            headers.append('set-cookie', 'accesstoken=access-token-value; Path=/');
        }
        return {
            status: 200,
            headers,
            arrayBuffer: async () => Buffer.from(body),
        };
    };

    let subscribedGuid = '';
    let subscribedQimei = '';
    let releasedGuid = '';

    const service = new WxLoginService({
        mintQimei36: async guid => {
            const q = stubPcQimei36(guid);
            events.push(`mint:${guid}:${q}`);
            return q;
        },
        acquireSubscription: async (guid, qimei36) => {
            events.push(`subscribe:${guid}:${qimei36}`);
            subscribedGuid = guid;
            subscribedQimei = qimei36;
        },
        releaseSubscription: guid => {
            events.push(`release:${guid}`);
            releasedGuid = guid;
        },
    });

    try {
        const { session, qr } = await service.createQrSession();
        assert.equal(qr.toString('utf8'), 'fake-jpeg-bytes');
        assert.match(session.state || '', /^[0-9a-f]{32}$/);
        assert.equal(isPCAppstoreQimei36(session.qimei36), true);
        assert.equal(session.guidRegistered, true);
        assert.equal(subscribedGuid, session.state);
        assert.equal(subscribedQimei, session.qimei36);
        assert.ok(events[0].startsWith('mint:'), 'qimei36 must be minted before subscribe');
        assert.ok(events[1].startsWith('subscribe:'), 'subscribe must follow mint');

        // OAuth qrconnect Cookie carries the exact same guid and qimei36
        const qrConnectCookie = calls[0].init.headers.get('Cookie') || '';
        assert.ok(qrConnectCookie.includes(`guid=${session.state}`));
        assert.ok(qrConnectCookie.includes(`qimei36=${session.qimei36}`));

        // Confirm uses the exact same guid and qimei36 in pcyyb_oauth callback Cookie
        session.oauthCode = 'oauth-code';
        const result = await service.confirm(session);
        assert.equal(result.openid, 'openid-value');
        assert.equal(result.loginBuffer, 'login-buffer');
        assert.equal(session.nickname, 'wechat-nickname');
        assert.equal(releasedGuid, session.state);

        const callbackCall = calls[2];
        assert.equal(new URL(callbackCall.url).pathname, '/pc_yyb/pcyyb_oauth');
        const callbackCookie = callbackCall.init.headers.get('Cookie') || '';
        assert.ok(callbackCookie.includes(`guid=${session.state}`));
        assert.ok(callbackCookie.includes(`qimei36=${session.qimei36}`));
    } finally {
        global.fetch = originalFetch;
    }
});

test('WeChat confirm fetches user info and uses nick_name for the session nickname', async () => {
    const originalFetch = global.fetch;
    const calls = [];
    const responses = [
        '{}',
        JSON.stringify({ code: 0, ext_info: { list_s: { login_buffer: { value: ['login-buffer'] } } } }),
        JSON.stringify({ code: 0, nick_name: 'wechat-nickname', head_img_url: 'https://example.test/avatar.jpg' }),
    ];

    global.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), init });
        const body = responses.shift();
        assert.notEqual(body, undefined);
        return {
            status: 200,
            headers: new Headers(),
            arrayBuffer: async () => Buffer.from(body),
        };
    };

    try {
        const state = 'a'.repeat(32);
        const qimei36 = stubPcQimei36(state);
        const session = {
            cookies: new Map([
                ['openid', 'openid-value'],
                ['accesstoken', 'access-token-value'],
                ['refreshtoken', 'refresh-token-value'],
            ]),
            uuid: 'uuid',
            state,
            qimei36,
            guidRegistered: true,
            oauthCode: 'oauth-code',
        };

        const service = new WxLoginService({
            mintQimei36: async guid => stubPcQimei36(guid),
            acquireSubscription: async () => {},
            releaseSubscription: () => {},
        });
        await service.confirm(session);

        assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
            '/pc_yyb/pcyyb_oauth',
            '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth',
            '/pc_yyb/pcyyb_get_user_info',
        ]);
        const callbackUrl = new URL(calls[0].url);
        assert.equal(callbackUrl.searchParams.get('state'), session.state);
        assert.match(callbackUrl.searchParams.get('state') || '', /^[0-9a-f]{32}$/);
        const callbackHeaders = calls[0].init.headers;
        assert.match(callbackHeaders.get('User-Agent') || '', /YYBAppClient\//);
        assert.equal(callbackHeaders.get('Referer'), 'https://open.weixin.qq.com/');
        const callbackCookie = callbackHeaders.get('Cookie') || '';
        assert.match(callbackCookie, /(^|; )guid=[0-9a-f]{32}(;|$)/);
        assert.match(callbackCookie, /(^|; )qimei36=[0-9a-f]{36}(;|$)/);
        assert.ok(callbackCookie.includes(`qimei36=${qimei36}`));
        assert.equal(session.nickname, 'wechat-nickname');
        const infoHeaders = calls[2].init.headers;
        const timestamp = infoHeaders.get('Ual-Access-Timestamp');
        const nonce = infoHeaders.get('Ual-Access-Nonce');
        assert.equal(infoHeaders.get('Ual-Access-Access-Token'), 'access-token-value');
        assert.equal(infoHeaders.get('Ual-Access-Openid'), 'openid-value');
        assert.equal(
            infoHeaders.get('Ual-Access-Signature'),
            crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex'),
        );
    } finally {
        global.fetch = originalFetch;
    }
});
