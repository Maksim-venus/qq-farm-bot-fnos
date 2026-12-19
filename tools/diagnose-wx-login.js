'use strict';

/*
 * 微信扫码登录全流程诊断。
 *
 * 目的：定位「手机扫码正常但套件回调 403」的确切原因。
 * 它复刻 core/src/services/wx-login/service.ts 的每一步，并把**原始响应**全部打印出来，
 * 特别是独立 PC qimei36 签发、subscribe ack、轮询到 405 时的 wx_code 提取，以及 callback 的真实返回体。
 *
 * 用法：
 *   pnpm -C core build && node tools/diagnose-wx-login.js
 *
 * 流程：
 *   0. 为随机 guid 通过 snowflake /ola/v2 签发独立 PC qimei36 并完成 subscribe 登记
 *   1. 生成二维码，保存为 tools/out/wx-qr.jpg 并打印路径
 *   2. 你打开图片，用微信扫码并在手机上确认
 *   3. 脚本自动轮询，拿到 code 后立刻调 callback
 *   4. 打印每一步的完整响应
 *
 * 只做诊断，不写任何配置、不改任何文件（除了一张二维码图片）。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

let qimeiProfile;
try {
    qimeiProfile = require('../core/dist/services/wx-login/qimei-profile');
} catch (error) {
    console.error('无法加载 core/dist/services/wx-login/qimei-profile，请先运行 pnpm -C core build');
    throw error;
}
const { mintPCQimei36, isPCAppstoreQimei36, resolveEnvAppstoreQimei36 } = qimeiProfile;

const OAUTH_APP_ID = 'wxd44977328b36e647';
const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const CALLBACK_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth';
const CALLBACK_REFERER = 'https://open.weixin.qq.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.7600.6722 Safari/537.36';
const APPSTORE_SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
const OUT_DIR = path.join(__dirname, 'out');

const cookies = new Map();
let STATE = '';
let QIMEI36 = '';
let SUBSCRIBE_WS = null;

function maskQimei(qimei) {
    if (!qimei || qimei.length < 14) return qimei || '(空)';
    return `${qimei.slice(0, 6)}...${qimei.slice(24, 28)}...${qimei.slice(-6)}`;
}

function newAppstoreGuid() {
    const guid = crypto.randomBytes(16);
    guid[6] = (guid[6] & 0x0f) | 0x40;
    guid[8] = (guid[8] & 0x3f) | 0x80;
    return guid.toString('hex');
}

function appstoreAttributePayload(guid, qimei36) {
    const now = Math.floor(Date.now() / 1000);
    return JSON.stringify({
        attr: {
            env_info: {
                abox_version: '5.10.1399.1196',
                androws_version: '5.10.7600.6722',
                architecture: 'x64',
                architecture_machine: 'x64',
                client_type: 0,
                cpu_core_number: 8,
                cpu_model: 'Intel(R) Core(TM) i7 CPU',
                cpu_vendor: 'GenuineIntel',
                directx_version: '',
                graphics_model: '',
                graphics_vendor: '',
                guid,
                hyperv_env_state: 0,
                hyperv_fix_reboot_state: -2,
                hyperv_state: 0,
                image_version: '5.10.7600.2878',
                is_auto_pre_download: 1,
                is_open_market: 1,
                is_support_hyperv: 1,
                locale: 'zh-CN',
                login_openid: '',
                login_type: '',
                main_version: '5.10.76.60',
                max_disk_size: 0,
                media_channel: '2100100012',
                oem_type: 0,
                physical_cpu_core_number: 8,
                physical_memory: 16,
                qimei: qimei36,
                region: 'CN',
                system_version: '10.0.26300',
                vt_state: 1,
                yyb_install_time: now,
                yyb_open_time: now,
            },
            ext_info: { cmd_attr: '{"window_status":"1"}' },
            installed_game_list: [],
            running_game_list: [],
        },
        guid,
        type: 5,
    });
}

async function openSubscribe(guid, qimei36) {
    const ws = new WebSocket(APPSTORE_SUBSCRIBE_URL, { headers: { 'User-Agent': USER_AGENT } });
    const ack = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('subscribe handshake timed out')), 15000);
        ws.addEventListener('message', event => {
            const data = typeof event.data === 'string' ? event.data : String(event.data);
            if (data.includes('"Ret":0') || data.includes('"ret":0')) {
                clearTimeout(timer);
                resolve(data);
            }
        });
        ws.addEventListener('open', () => {
            // 官方 AndrowsSvr 登记帧：type=1 + qimei36，服务器回 {"Ret":0,"Msg":"ok"}。
            ws.send(JSON.stringify({ guid, type: 1, qimei36 }));
        });
        ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('subscribe handshake failed')); });
    });
    // 300s 心跳：WS Ping（payload type=2）+ type=5 设备属性上报。
    const pingTimer = setInterval(() => {
        try {
            ws.ping(JSON.stringify({ guid, type: 2 }));
            ws.send(appstoreAttributePayload(guid, qimei36));
        } catch { clearInterval(pingTimer); }
    }, 300000);
    ws._pingTimer = pingTimer;
    return { ws, ack };
}

async function prepareDeviceIdentity() {
    const guid = newAppstoreGuid();
    const envQimei = resolveEnvAppstoreQimei36();
    let qimei36 = envQimei;
    let source = 'YYB_APPSTORE_QIMEI36 环境变量';
    if (!qimei36) {
        const minted = await mintPCQimei36(guid);
        qimei36 = minted.qimei36;
        source = 'snowflake /ola/v2 (cpt=1) 实时签发';
    }
    const isPC = isPCAppstoreQimei36(qimei36);
    console.log(`  设备 guid     : ${guid}`);
    console.log(`  qimei36 来源  : ${source}`);
    console.log(`  qimei36 脱敏  : ${maskQimei(qimei36)} (PC 3000 校验: ${isPC ? '通过' : '失败'})`);
    if (!isPC) {
        throw new Error('qimei36 未通过 PC 3000 标记校验');
    }

    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const { ws, ack } = await openSubscribe(guid, qimei36);
            SUBSCRIBE_WS = ws;
            console.log(`  subscribe ack : ${ack}`);
            return { guid, qimei36 };
        } catch (error) {
            lastErr = error;
            if (attempt === 0) await new Promise(r => setTimeout(r, 300));
        }
    }
    throw lastErr;
}

function storeCookies(headers) {
    let values = [];
    try {
        if (typeof headers.getSetCookie === 'function') values = headers.getSetCookie();
    } catch { /* ignore */ }
    if (!values.length) {
        const single = headers.get('set-cookie');
        if (single) values = [single];
    }
    for (const value of values) {
        const pair = value.split(';', 1)[0].trim();
        const i = pair.indexOf('=');
        if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return values;
}

function cookieHeader() {
    return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function httpGet(url, timeoutMs = 35000, extraHeaders = {}) {
    const headers = { 'User-Agent': USER_AGENT, ...extraHeaders };
    const existing = headers.Cookie || '';
    const jar = cookieHeader();
    const combined = [existing, jar].filter(Boolean).join('; ');
    if (combined) headers.Cookie = combined;
    const res = await fetch(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(timeoutMs) });
    const setCookies = storeCookies(res.headers);
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, setCookies, location: res.headers.get('location') };
}

function dump(label, result, showBody = true) {
    console.log(`  status   : ${result.status}`);
    if (result.location) console.log(`  location : ${result.location}`);
    console.log(`  set-cookie: ${result.setCookies.length} 个${result.setCookies.length ? ' → ' + result.setCookies.join(' | ') : ''}`);
    console.log(`  body 长度: ${result.buf.length}`);
    if (showBody) {
        const text = result.buf.toString('utf8');
        const preview = text.length > 600 ? `${text.slice(0, 600)}…` : text;
        console.log(`  body     : ${preview.replace(/\s+/g, ' ')}`);
    }
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

async function main() {
    console.log('=== 微信扫码登录诊断 ===');
    console.log('');

    // 步骤 0：签发独立 PC qimei36 并登记设备 guid
    console.log('[0/4] 签发独立 PC qimei36 并登记设备 guid（subscribe 通道）');
    const identity = await prepareDeviceIdentity();
    STATE = identity.guid;
    QIMEI36 = identity.qimei36;
    console.log('');

    // 步骤 1：建立会话
    console.log('[1/4] 建立 OAuth 会话');
    const params = new URLSearchParams({
        appid: OAUTH_APP_ID,
        redirect_uri: `${CALLBACK_URL}?login_type=WX`,
        response_type: 'code',
        scope: 'snsapi_login,snsapi_runtime_pcsdk',
        state: STATE,
        fast_login: '1',
        self_redirect: 'true',
    });
    const page = await httpGet(`${QR_CONNECT_URL}?${params}`, 35000, {
        Cookie: `guid=${STATE}; qimei36=${QIMEI36}`,
    });
    dump('qrconnect', page, false);

    const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.buf.toString('utf8'))?.[1];
    if (!uuid) {
        console.log('');
        console.log('❌ 未能解析二维码 uuid，后续无法继续。');
        console.log('   qrconnect 返回的可能不是正常页面，请检查上方 body。');
        return;
    }
    console.log(`  uuid     : ${uuid}`);
    console.log('');

    // 步骤 2：下载二维码
    console.log('[2/4] 下载二维码图片');
    const qr = await httpGet(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`);
    dump('qrcode', qr, false);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const qrPath = path.join(OUT_DIR, 'wx-qr.jpg');
    fs.writeFileSync(qrPath, qr.buf);
    console.log(`  已保存   : ${qrPath}`);
    console.log('');

    // 步骤 3：轮询
    console.log('[3/4] 等待扫码（最多 120 秒）');
    console.log('  >>> 现在打开上面那张图片，用微信扫码并在手机上点「确认登录」 <<<');
    console.log('');

    let oauthCode = '';
    let lastErrcode = '';
    const deadline = Date.now() + 120_000;
    let attempt = 0;

    while (Date.now() < deadline) {
        attempt += 1;
        const poll = await httpGet(`${QR_POLL_URL}?uuid=${uuid}&_=${Date.now()}`, 35000);
        const body = poll.buf.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1] || '';
        const codeMatch = /wx_code\s*=\s*'([^']*)'/.exec(body);
        const code = codeMatch ? codeMatch[1] : '';

        if (errcode !== lastErrcode) {
            const meaning = {
                '408': '等待扫码',
                '404': '已扫码，等待确认',
                '403': '用户取消',
                '402': '二维码过期',
                '405': '已授权，拿到 code',
            }[errcode] || `未知(${errcode})`;
            console.log(`  [第${attempt}次] wx_errcode=${errcode || '(无)'} → ${meaning}`);
            console.log(`    原始响应: ${body.replace(/\s+/g, ' ').slice(0, 300)}`);
            lastErrcode = errcode;
        }

        if (errcode === '405') {
            oauthCode = code;
            console.log(`    wx_code  : ${code ? code.slice(0, 12) + '…（长度 ' + code.length + '）' : '❌ 空值！'}`);
            break;
        }
        if (errcode === '403' || errcode === '402') break;

        await sleep(1500);
    }

    console.log('');
    if (!oauthCode) {
        console.log('❌ 没有拿到 code，流程中止。');
        console.log('   如果一直停在 408，说明扫码没被识别；404 表示扫了但没确认。');
        return;
    }

    // 步骤 4：callback
    console.log('[4/4] 用 code 调 callback');
    console.log(`  cookie jar: ${cookieHeader() || '(空)'}`);
    const cbParams = new URLSearchParams({ login_type: 'WX', code: oauthCode, state: STATE });
    const callback = await httpGet(`${CALLBACK_URL}?${cbParams}`, 35000, {
        Referer: CALLBACK_REFERER,
        Cookie: `guid=${STATE}; qimei36=${QIMEI36}`,
    });
    dump('callback', callback);
    try { SUBSCRIBE_WS?.close(); } catch { /* ignore */ }

    console.log('');
    console.log('=== 结论 ===');
    const cbBody = callback.buf.toString('utf8');
    if (callback.status >= 200 && callback.status < 400) {
        console.log('✅ callback 成功！问题不在协议层，可能是套件环境的网络或 cookie 处理。');
        console.log(`   openid cookie: ${cookies.get('openid') || '(无)'}`);
        console.log(`   accesstoken  : ${cookies.get('accesstoken') ? '有' : '(无)'}`);
    } else {
        console.log(`❌ callback 返回 HTTP ${callback.status}`);
        console.log(`   腾讯原始响应: ${cbBody.replace(/\s+/g, ' ').slice(0, 300)}`);
        console.log('');
        console.log('   对照表：');
        console.log('     RC_NO_AUTH_ERR (-107)  → code 无效/已用过/过期或 qimei36/subscribe 未通过校验');
        console.log('     其他 code              → 需要进一步查腾讯文档');
    }
}

main().catch(error => {
    console.error(`[失败] ${error.message}`);
    process.exitCode = 1;
});
