const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { WxLoginService } = require('../dist/services/wx-login/service');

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
        const session = {
            cookies: new Map([
                ['openid', 'openid-value'],
                ['accesstoken', 'access-token-value'],
                ['refreshtoken', 'refresh-token-value'],
            ]),
            uuid: 'uuid',
            state: 'a'.repeat(32),
            qimei36: 'b'.repeat(36),
            oauthCode: 'oauth-code',
        };

        await new WxLoginService().confirm(session);

        assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
            '/pc_yyb/pcyyb_oauth',
            '/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth',
            '/pc_yyb/pcyyb_get_user_info',
        ]);
        // 腾讯 2026-12-11 起 pcyyb_oauth 校验官方客户端特征与 guid/qimei36 Cookie。
        const callbackUrl = new URL(calls[0].url);
        assert.equal(callbackUrl.searchParams.get('state'), session.state);
        assert.match(callbackUrl.searchParams.get('state') || '', /^[0-9a-f]{32}$/);
        const callbackHeaders = calls[0].init.headers;
        assert.match(callbackHeaders.get('User-Agent') || '', /YYBAppClient\//);
        assert.equal(callbackHeaders.get('Referer'), 'https://open.weixin.qq.com/');
        const callbackCookie = callbackHeaders.get('Cookie') || '';
        assert.match(callbackCookie, /(^|; )guid=[0-9a-f]{32}(;|$)/);
        assert.match(callbackCookie, /(^|; )qimei36=[0-9a-f]{36}(;|$)/);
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
    }
    finally {
        global.fetch = originalFetch;
    }
});
