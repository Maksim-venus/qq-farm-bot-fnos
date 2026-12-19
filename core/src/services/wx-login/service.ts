import crypto from 'node:crypto';
import { getNativeWxLoginCode } from './native-protocol';
import {
    isPCAppstoreQimei36,
    mintPCQimei36,
    normalizeAppstoreQimei36,
    resolveEnvAppstoreQimei36,
} from './qimei-profile';

const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const CALLBACK_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth';
const CALLBACK_REFERER = 'https://open.weixin.qq.com/';
const LOGIN_BUFFER_URL = 'https://yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth';
const USER_INFO_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_get_user_info';
const OAUTH_APP_ID = 'wxd44977328b36e647';
// 腾讯 pcyyb_oauth 网关校验官方应用宝客户端特征（YYB-Go-Enhanced #198/#199 / v0.3.26）：
// 1) UA 需带 YYBAppClient 标识（2026-12-14 起为 CefView 变体）；
// 2) 每个 guid 需经 snowflake /ola/v2 (cpt=1) 实时签发独立 PC 型 qimei36（offset 24 = 3000）；
// 3) 回调 guid + qimei36 必须先经 subscribe 通道登记并保持在线，否则 403（RC_NO_AUTH_ERR -107）。
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.7600.6722 Safari/537.36';
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';
const APPSTORE_SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

export interface WxLoginSession {
    cookies: Map<string, string>;
    uuid: string;
    /** OAuth state：回调网关校验要求的 32 位十六进制随机串，同时作为 guid Cookie。 */
    state?: string;
    /** 回调网关校验要求的 36 位十六进制独立 PC 型设备标识（offset 24 = 3000）。 */
    qimei36?: string;
    /** 设备 guid 是否已完成 subscribe 登记。 */
    guidRegistered?: boolean;
    oauthCode?: string;
    openid?: string;
    nickname?: string;
    loginBuffer?: string;
}

export interface WxLoginServiceOptions {
    mintQimei36?: (guid: string) => Promise<string>;
    acquireSubscription?: (guid: string, qimei36: string) => Promise<void>;
    releaseSubscription?: (guid: string) => void;
}

interface HttpResult {
    status: number;
    body: Buffer;
    headers: Headers;
}

function cookieHeader(cookies: Map<string, string>): string {
    return Array.from(cookies, ([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(cookies: Map<string, string>, headers: Headers): void {
    const headerValue = headers.get('set-cookie');
    const values = typeof (headers as any).getSetCookie === 'function'
        ? (headers as any).getSetCookie()
        : headerValue ? [headerValue] : [];
    for (const value of values) {
        const pair = value.split(';', 1)[0].trim();
        const separator = pair.indexOf('=');
        if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
}

async function request(url: string, cookies: Map<string, string>, init: RequestInit = {}, timeout = 35_000): Promise<HttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        let currentUrl = url;
        let method = init.method || 'GET';
        let body = init.body;
        for (let redirects = 0; redirects <= 5; redirects++) {
            const headers = new Headers(init.headers);
            if (!headers.has('User-Agent')) headers.set('User-Agent', USER_AGENT);
            const existingCookie = headers.get('Cookie');
            if (cookies.size || existingCookie) {
                headers.set('Cookie', [existingCookie, cookieHeader(cookies)].filter(Boolean).join('; '));
            }
            const response = await fetch(currentUrl, { ...init, method, body, headers, redirect: 'manual', signal: controller.signal });
            storeCookies(cookies, response.headers);
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) {
                return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
            }
            currentUrl = new URL(location, currentUrl).toString();
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                method = 'GET';
                body = undefined;
            }
        }
        throw new Error('Too many redirects while contacting WeChat');
    } finally {
        clearTimeout(timer);
    }
}

function requiredCookie(cookies: Map<string, string>, name: string): string {
    const value = cookies.get(name);
    if (!value) throw new Error(`WeChat OAuth callback did not provide ${name}`);
    return value;
}

/**
 * Keep the OAuth callback parser as a fallback. The authoritative profile is
 * fetched from pcyyb_get_user_info after the login buffer is issued.
 */
function extractNickname(body: Buffer): string | undefined {
    let callbackData: unknown;
    try {
        callbackData = JSON.parse(body.toString('utf8'));
    } catch {
        return undefined;
    }

    if (!callbackData || typeof callbackData !== 'object') return undefined;
    let userInfo = (callbackData as Record<string, unknown>).user_info;
    if (typeof userInfo === 'string') {
        try {
            userInfo = JSON.parse(userInfo);
        } catch {
            return undefined;
        }
    }
    if (!userInfo || typeof userInfo !== 'object') return undefined;

    const info = userInfo as Record<string, unknown>;
    for (const key of ['nickname', 'nick_name', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
}

function extractUserInfoNickname(data: unknown): string | undefined {
    if (!data || typeof data !== 'object') return undefined;
    const info = data as Record<string, unknown>;
    for (const key of ['nick_name', 'nickname', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }

    // Some responses wrap the profile in user_info; the Go endpoint normally
    // returns nick_name at the top level, but accepting both keeps parsing
    // compatible with deployed response variants.
    let nested = info.user_info;
    if (typeof nested === 'string') {
        try {
            nested = JSON.parse(nested);
        } catch {
            nested = undefined;
        }
    }
    return extractUserInfoNickname(nested);
}

async function fetchUserInfo(
    cookies: Map<string, string>,
    openid: string,
    accessToken: string,
): Promise<unknown> {
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const requestId = String(crypto.randomInt(1000, 10000));
    const signature = crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex');
    const response = await request(USER_INFO_URL, cookies, {
        headers: {
            'Ual-Access-Access-Token': accessToken,
            'Ual-Access-Login-Type': '2',
            'Ual-Access-Openid': openid,
            'Ual-Access-Businessid': 'pc_yyb',
            'Ual-Access-Guid': 'web',
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Requestid': requestId,
            'Ual-Access-Signature': signature,
            'Ual-Access-Timestamp': timestamp,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`Unable to obtain WeChat user info (HTTP ${response.status})`);
    }
    return JSON.parse(response.body.toString('utf8'));
}

/**
 * 常驻应用宝订阅守护（对齐 YYB-Go-Enhanced v0.3.26）。
 *
 * 2026-12-15 起网关要求：以该 guid 注册的 wss subscribe 连接必须保持在线，
 * pcyyb_oauth 回调才放行（断开 50ms 内即 403 -107）。官方 AndrowsSvr 客户端协议：
 *  1. 连接后发送 type=1 登记帧 {"guid","type":1,"qimei36"}，等待 {"Ret":0,"Msg":"ok"}；
 *  2. 周期心跳（默认 300s）：WS Ping 帧（payload {"guid","type":2}）+
 *     type=5 设备属性上报帧，等待 Pong；
 *  3. 连接断开后自动指数退避重连（1s→30s）。
 */
const APPSTORE_ATTRIBUTE_GUID_VERSION = '5.10.7600.6722';

interface AppstoreSubscription {
    guid: string;
    qimei36: string;
    socket: WebSocket;
    connected: boolean;
    lastPingAt: number;
    reconnectTimer?: NodeJS.Timeout;
    pingTimer?: NodeJS.Timeout;
    closed: boolean;
    backoffMs: number;
}

const appstoreSubscriptions = new Map<string, AppstoreSubscription>();
const APPSTORE_PING_INTERVAL_MS = 300_000;
const APPSTORE_MAX_SUBSCRIPTIONS = 64;

function appstoreAttributePayload(guid: string, qimei36: string): string {
    const now = Math.floor(Date.now() / 1000);
    return JSON.stringify({
        attr: {
            env_info: {
                abox_version: '5.10.1399.1196',
                androws_version: APPSTORE_ATTRIBUTE_GUID_VERSION,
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

function stopSubscription(sub: AppstoreSubscription): void {
    sub.closed = true;
    if (sub.reconnectTimer) clearTimeout(sub.reconnectTimer);
    if (sub.pingTimer) clearInterval(sub.pingTimer);
    try { sub.socket.close(); } catch { /* ignore */ }
}

/** 建立一条订阅连接：握手 → type=1 登记 → 启动心跳。成功 resolve 已就绪的订阅。 */
async function connectSubscription(guid: string, qimei36: string): Promise<AppstoreSubscription> {
    const sub: AppstoreSubscription = { guid, qimei36, socket: undefined as unknown as WebSocket, connected: false, lastPingAt: 0, closed: false, backoffMs: 1000 };
    await openSubscriptionSession(sub);
    startPingLoop(sub);
    return sub;
}

async function openSubscriptionSession(sub: AppstoreSubscription): Promise<void> {
    const ws = new WebSocket(APPSTORE_SUBSCRIBE_URL, { headers: { 'user-agent': USER_AGENT } } as any);
    sub.socket = ws;
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('subscribe handshake timed out')), 15_000);
        ws.addEventListener('open', () => {
            // 官方 AndrowsSvr 登记帧：type=1 + qimei36，服务器回 {"Ret":0,"Msg":"ok"}。
            ws.send(JSON.stringify({ guid: sub.guid, type: 1, qimei36: sub.qimei36 }));
        });
        ws.addEventListener('message', event => {
            const data = typeof event.data === 'string' ? event.data : String(event.data);
            if (data.includes('"Ret":0') || data.includes('"ret":0')) {
                clearTimeout(timeout);
                sub.connected = true;
                sub.backoffMs = 1000;
                resolve();
            }
        });
        ws.addEventListener('error', () => {
            clearTimeout(timeout);
            reject(new Error('subscribe handshake failed'));
        });
        ws.addEventListener('close', () => {
            sub.connected = false;
            clearTimeout(timeout);
            scheduleReconnect(sub);
        });
    });
}

function scheduleReconnect(sub: AppstoreSubscription): void {
    if (sub.closed) return;
    if (sub.pingTimer) { clearInterval(sub.pingTimer); sub.pingTimer = undefined; }
    sub.reconnectTimer = setTimeout(() => {
        sub.reconnectTimer = undefined;
        if (sub.closed) return;
        openSubscriptionSession(sub)
            .then(() => startPingLoop(sub))
            .catch(() => {
                sub.backoffMs = Math.min(sub.backoffMs * 2, 30_000);
                scheduleReconnect(sub);
            });
    }, sub.backoffMs);
}

function startPingLoop(sub: AppstoreSubscription): void {
    if (sub.pingTimer) clearInterval(sub.pingTimer);
    sub.pingTimer = setInterval(() => {
        if (!sub.connected) return;
        try {
            // 心跳：WS Ping 帧（payload type=2）+ type=5 设备属性上报帧。
            (sub.socket as any).ping(JSON.stringify({ guid: sub.guid, type: 2 }));
            sub.socket.send(appstoreAttributePayload(sub.guid, sub.qimei36));
            sub.lastPingAt = Date.now();
        } catch {
            sub.connected = false;
        }
    }, APPSTORE_PING_INTERVAL_MS);
}

/**
 * 取一条已登记的订阅守护：同 guid 复用现有连接，否则新建。
 * 回调完成后调用 releaseAppstoreSubscription 释放引用（LRU 上限淘汰）。
 */
async function acquireAppstoreSubscription(guid: string, qimei36: string): Promise<void> {
    const key = `pcyyb:${guid}`;
    const existing = appstoreSubscriptions.get(key);
    if (existing && existing.connected) return;
    if (existing) stopSubscription(existing);
    appstoreSubscriptions.delete(key);
    while (appstoreSubscriptions.size >= APPSTORE_MAX_SUBSCRIPTIONS) {
        const oldest = appstoreSubscriptions.keys().next().value;
        if (oldest === undefined) break;
        const victim = appstoreSubscriptions.get(oldest);
        appstoreSubscriptions.delete(oldest);
        if (victim) stopSubscription(victim);
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const sub = await connectSubscription(guid, qimei36);
            appstoreSubscriptions.set(key, sub);
            return;
        } catch (error) {
            lastError = error;
            if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 300));
        }
    }
    throw lastError instanceof Error ? lastError : new Error('Unable to register the appstore device guid');
}

function releaseAppstoreSubscription(guid: string): void {
    const key = `pcyyb:${guid}`;
    const sub = appstoreSubscriptions.get(key);
    if (sub) {
        appstoreSubscriptions.delete(key);
        stopSubscription(sub);
    }
}

/** UUIDv4 布局的 32 位十六进制设备 guid（对齐上游 newAppstoreGUID）。 */
function newAppstoreGuid(): string {
    const bytes = crypto.randomBytes(16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return bytes.toString('hex');
}

/**
 * 为本次会话的 guid 获取独立的 PC 型 qimei36：
 * - 若配置了 YYB_APPSTORE_QIMEI36 且通过 isPCAppstoreQimei36 校验，优先使用环境变量值；
 * - 否则通过 snowflake /ola/v2 (cpt=1) 实时签发与该 guid 绑定的独立 PC qimei36。
 */
export async function resolveSessionQimei36(guid: string): Promise<string> {
    const envOverride = resolveEnvAppstoreQimei36();
    if (envOverride) {
        return envOverride;
    }
    const minted = await mintPCQimei36(guid);
    return minted.qimei36;
}

export class WxLoginService {
    private readonly mintQimei36Fn: (guid: string) => Promise<string>;
    private readonly acquireSubscriptionFn: (guid: string, qimei36: string) => Promise<void>;
    private readonly releaseSubscriptionFn: (guid: string) => void;

    constructor(options: WxLoginServiceOptions = {}) {
        this.mintQimei36Fn = options.mintQimei36 ?? resolveSessionQimei36;
        this.acquireSubscriptionFn = options.acquireSubscription ?? acquireAppstoreSubscription;
        this.releaseSubscriptionFn = options.releaseSubscription ?? releaseAppstoreSubscription;
    }

    async createQrSession(): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const cookies = new Map<string, string>();
        const state = newAppstoreGuid();
        const qimei36 = normalizeAppstoreQimei36(await this.mintQimei36Fn(state));
        if (!isPCAppstoreQimei36(qimei36)) {
            throw new Error(`Invalid PC qimei36 issued for session: ${qimei36 || '(empty)'}`);
        }
        await this.acquireSubscriptionFn(state, qimei36);
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: `${CALLBACK_URL}?login_type=WX`,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state,
            fast_login: '1',
            self_redirect: 'true',
        });
        const page = await request(`${QR_CONNECT_URL}?${params}`, cookies, {
            headers: {
                'User-Agent': USER_AGENT,
                Cookie: `guid=${state}; qimei36=${qimei36}`,
            },
        });
        if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies);
        if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        return { session: { cookies, uuid, state, guidRegistered: true, qimei36 }, qr: qr.body };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid, _: String(Date.now()) });
        const response = await request(`${QR_POLL_URL}?${params}`, session.cookies, {}, 35_000);
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');
        if (!session.state) throw new Error('WeChat login session is missing the OAuth state');
        let qimei36 = normalizeAppstoreQimei36(session.qimei36);
        if (!isPCAppstoreQimei36(qimei36)) {
            qimei36 = normalizeAppstoreQimei36(await this.mintQimei36Fn(session.state));
            if (!isPCAppstoreQimei36(qimei36)) {
                throw new Error(`Invalid PC qimei36 issued for session: ${qimei36 || '(empty)'}`);
            }
        }
        session.qimei36 = qimei36;
        // guid 未登记时补建订阅守护（诊断脚本直连 confirm 等场景）。
        if (session.guidRegistered !== true) {
            await this.acquireSubscriptionFn(session.state, qimei36);
            session.guidRegistered = true;
        }
        try {
            return await this.exchangeCallback(session, qimei36);
        } finally {
            // 回调完成后释放该 guid 的订阅守护。
            this.releaseSubscriptionFn(session.state);
        }
    }

    private async exchangeCallback(session: WxLoginSession, qimei36: string): Promise<{ openid: string; loginBuffer: string }> {
        const params = new URLSearchParams({ login_type: 'WX', code: session.oauthCode!, state: session.state! });
        const callback = await request(`${CALLBACK_URL}?${params}`, session.cookies, {
            headers: {
                'User-Agent': USER_AGENT,
                Referer: CALLBACK_REFERER,
                Cookie: `guid=${session.state}; qimei36=${qimei36}`,
            },
        });
        if (callback.status < 200 || callback.status >= 400) throw new Error(`WeChat authorization callback failed (HTTP ${callback.status})`);
        const nickname = extractNickname(callback.body);
        const openid = requiredCookie(session.cookies, 'openid');
        const accessToken = requiredCookie(session.cookies, 'accesstoken');
        const payload = JSON.stringify({ extInfo: { listS: { unionid: { value: [openid] }, user_id: { value: [openid] }, access_token: { value: [accessToken] } }, listI: { user_type: { value: [0] } } } });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const response = await request(LOGIN_BUFFER_URL, session.cookies, {
            method: 'POST', body: payload,
            headers: { 'Content-Type': 'application/json', 'Ual-Access-Businessid': 'pc_yyb_auth', 'Ual-Access-Timestamp': timestamp, 'Ual-Access-Nonce': nonce, 'Ual-Access-Signature': signature },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to obtain WeChat login buffer (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        const loginBuffer = data?.code === 0 ? data?.ext_info?.list_s?.login_buffer?.value?.[0] : '';
        if (typeof loginBuffer !== 'string' || !loginBuffer) throw new Error('WeChat login buffer response is invalid');
        let userInfoNickname: string | undefined;
        try {
            const userInfo = await fetchUserInfo(session.cookies, openid, accessToken);
            userInfoNickname = extractUserInfoNickname(userInfo);
        } catch {
            // The Go implementation treats profile lookup as best effort.
        }
        session.cookies.clear();
        session.openid = openid;
        session.nickname = userInfoNickname || nickname;
        session.loginBuffer = loginBuffer;
        return { openid, loginBuffer };
    }

    async issueCode(session: WxLoginSession, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    destroy(session: WxLoginSession): void {
        session.cookies.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
        if (session.state) this.releaseSubscriptionFn(session.state);
    }
}
