export {};
/**
 * [fnos-fork] 云端作物/种子/物品对照数据同步（2026-12-09，只在主进程运行）。
 *
 * - 启动后约 20 秒检查一次，之后每 6 小时检查一次；也可手动触发（POST /api/fnos/game-data/sync）。
 * - 只拉 game-data.json 清单（几十 KB）；版本/哈希没变就什么都不下载。
 * - 有变化时只下载哈希变了的数据文件和图标：与内置图相同的图标不下载，缓存里已有的也不重下。
 * - 全部校验 sha256 后再落盘，清单最后写入；任何失败都静默保留现有缓存，界面照常用缓存/内置数据。
 * - 前端永远只从本机后端（/game-config/...）取图，不直接访问外网。
 *
 * 数据源依次尝试：自定义域名 → pages.dev（QQ_FARM_GAME_DATA_URLS 可覆盖，逗号分隔）。
 *
 * 鉴权（2026-12-09）：云端站全站要求凭据，每个请求（清单/数据/图标）都带 `Authorization: Bearer <token>`。
 * token 在打包时注入（见 fnos/build.sh，源码与仓库里没有）；开发/测试可用环境变量 QQ_FARM_GAME_DATA_TOKEN 覆盖。
 * 没有 token 时不联网，完全用本机缓存/内置数据，并只记一次日志；401/403 在状态里单独标记（authFailed）。
 * 只发送 Authorization（跨域重定向时会被去掉），不使用自定义头。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cloud = require('../config/fnos-game-data');
const { createModuleLogger } = require('./logger');
const { getResourcePath } = require('../config/runtime-paths');

const logger = createModuleLogger('game-data-sync');

/** 打包时由 esbuild --define 注入（fnos/sea/build-sea.sh）；未注入（开发/测试）时不存在。 */
declare const __FARM_DATA_TOKEN__: string | undefined;

const DEFAULT_SOURCES = [
    'https://qq-farm-bot-fnos.xinghuo.ltd',
    'https://qq-farm-bot-fnos.pages.dev',
];
const MANIFEST_NAME = 'game-data.json';
const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_SYNC_DELAY_MS = 20 * 1000;
const REQUEST_TIMEOUT_MS = 20 * 1000;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_DATA_BYTES = 16 * 1024 * 1024;
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_ICONS = 20000;
const ICON_CONCURRENCY = 4;
const HEX64 = /^[0-9a-f]{64}$/;
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

type FetchLike = (url: string, init?: any) => Promise<any>;

function getSources(): string[] {
    const raw = String(process.env.QQ_FARM_GAME_DATA_URLS || '').trim();
    const list = raw ? raw.split(',') : DEFAULT_SOURCES;
    return list.map(s => s.trim().replace(/\/+$/, '')).filter(s => /^https:\/\//i.test(s));
}

/** 云端站 token：环境变量优先，其次打包时注入的常量；都没有时为空串。 */
function getDataToken(): string {
    const fromEnv = String(process.env.QQ_FARM_GAME_DATA_TOKEN || '').trim();
    if (fromEnv) return fromEnv;
    const injected = typeof __FARM_DATA_TOKEN__ === 'string' ? __FARM_DATA_TOKEN__ : '';
    return String(injected || '').trim();
}

let loggedNoToken = false;
let loggedAuthFailed = false;

/** HTTP 401/403：token 缺失、过期或已被轮换。 */
function isAuthStatus(status: unknown): boolean {
    return status === 401 || status === 403;
}

const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

async function fetchBuffer(fetchImpl: FetchLike, url: string, maxBytes: number, token = ''): Promise<Buffer> {
    const headers: Record<string, string> = { 'cache-control': 'no-cache', 'user-agent': 'qq-farm-bot-fnos' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers });
    if (!res || !res.ok) {
        const err: any = new Error(`HTTP ${res ? res.status : '?'}`);
        err.status = res ? res.status : 0;
        throw err;
    }
    const length = Number(res.headers?.get?.('content-length')) || 0;
    if (length > maxBytes) throw new Error(`文件过大 ${length}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`文件过大 ${buf.length}`);
    return buf;
}

/** 校验清单结构；不合格抛错。 */
function validateManifest(raw: any): any {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('清单不是对象');
    if (raw.schema !== 1) throw new Error(`不支持的清单版本 ${raw.schema}`);
    const version = String(raw.version || '');
    if (!version || version.length > 64) throw new Error('清单缺少 version');
    const contentHash = String(raw.contentHash || '');
    if (!/^[0-9a-f]{6,64}$/.test(contentHash)) throw new Error('清单 contentHash 无效');
    if (!raw.files || typeof raw.files !== 'object') throw new Error('清单缺少 files');
    const files: Record<string, any> = {};
    for (const name of cloud.CLOUD_DATA_FILES) {
        const entry = raw.files[name];
        if (!entry) continue;
        if (entry.path !== `data/${name}` || !HEX64.test(String(entry.sha256 || ''))) throw new Error(`清单文件项无效 ${name}`);
        files[name] = { path: entry.path, sha256: entry.sha256, bytes: Number(entry.bytes) || 0, count: Number(entry.count) || 0 };
    }
    if (!files['Plant.json'] || !files['ItemInfo.json']) throw new Error('清单缺少 Plant/ItemInfo');
    const icons: Record<string, string> = {};
    const rawIcons = raw.icons && typeof raw.icons === 'object' ? raw.icons : {};
    const keys = Object.keys(rawIcons);
    if (keys.length > MAX_ICONS) throw new Error('图标数量过多');
    for (const key of keys) {
        if (!/^[1-9]\d{0,11}$/.test(key) || !HEX64.test(String(rawIcons[key]))) throw new Error(`清单图标项无效 ${key}`);
        icons[key] = rawIcons[key];
    }
    if (raw.iconPath !== undefined && raw.iconPath !== 'icons/') throw new Error('清单 iconPath 无效');
    return {
        schema: 1, version, contentHash, generatedAt: String(raw.generatedAt || ''),
        source: raw.source && typeof raw.source === 'object' ? { wxapkg: String(raw.source.wxapkg || '') } : {},
        counts: raw.counts && typeof raw.counts === 'object' ? raw.counts : {}, files, iconPath: 'icons/', icons,
    };
}

function validateDataFile(name: string, buf: Buffer): void {
    const rows = JSON.parse(buf.toString('utf8'));
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${name} 不是非空数组`);
    for (const row of rows) {
        if (!row || typeof row !== 'object' || !Number.isFinite(Number(row.id))) throw new Error(`${name} 含无效条目`);
    }
}

function writeAtomic(file: string, buf: Buffer | string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
}

function fileSha(file: string): string {
    try {
        return sha256(fs.readFileSync(file));
    } catch {
        return '';
    }
}

function readState(): any {
    return cloud.readSyncState();
}

function writeState(patch: any): any {
    const next = { ...readState(), ...patch };
    try {
        writeAtomic(path.join(cloud.getCloudGameDataDir(), 'state.json'), `${JSON.stringify(next, null, 2)}\n`);
    } catch {
        // 数据目录不可写时不影响运行
    }
    return next;
}

async function fetchManifest(fetchImpl: FetchLike, sources: string[], token: string): Promise<{ manifest: any; base: string; errors: string[] }> {
    const errors: string[] = [];
    let authFailed = false;
    for (const base of sources) {
        try {
            const buf = await fetchBuffer(fetchImpl, `${base}/${MANIFEST_NAME}`, MAX_MANIFEST_BYTES, token);
            return { manifest: validateManifest(JSON.parse(buf.toString('utf8'))), base, errors };
        } catch (e: any) {
            if (isAuthStatus(e?.status)) authFailed = true;
            errors.push(`${base}: ${e?.message || e}`);
        }
    }
    const err: any = new Error(authFailed
        ? `云端数据鉴权失败（401）：token 无效或已更换，请更新到新版本；${errors.join('；')}`
        : `所有数据源都不可用：${errors.join('；')}`);
    if (authFailed) err.authFailed = true;
    throw err;
}

/** 先从清单来源下载，失败或哈希不符再换其它来源。 */
async function fetchVerified(fetchImpl: FetchLike, bases: string[], rel: string, expected: string, maxBytes: number, token = ''): Promise<Buffer> {
    let lastError = '';
    let authFailed = false;
    for (const base of bases) {
        try {
            const buf = await fetchBuffer(fetchImpl, `${base}/${rel}`, maxBytes, token);
            if (sha256(buf) !== expected) throw new Error('sha256 不符');
            return buf;
        } catch (e: any) {
            if (isAuthStatus(e?.status)) authFailed = true;
            lastError = `${base}/${rel}: ${e?.message || e}`;
        }
    }
    const err: any = new Error(lastError || `${rel} 下载失败`);
    if (authFailed) err.authFailed = true;
    throw err;
}

let bundledIconHashCache: Map<number, string> | null = null;
function bundledIconSha(id: number): string {
    if (!bundledIconHashCache) bundledIconHashCache = new Map();
    if (!bundledIconHashCache.has(id)) {
        bundledIconHashCache.set(id, fileSha(getResourcePath('gameConfig', 'seed_images_named', 'seed_images', `${id}.png`)));
    }
    return bundledIconHashCache.get(id) || '';
}

interface SyncOptions {
    force?: boolean;
    fetchImpl?: FetchLike;
    sources?: string[];
    now?: () => number;
    onApplied?: (manifest: any) => void;
}

/**
 * 执行一次同步。返回 { ok, changed, version, ... }；不抛错（错误写进 state.lastError）。
 */
async function syncGameData(options: SyncOptions = {}): Promise<any> {
    const now = options.now || Date.now;
    const fetchImpl: FetchLike = options.fetchImpl || (globalThis as any).fetch;
    if (!cloud.isCloudGameDataEnabled()) return { ok: false, changed: false, disabled: true };
    const token = getDataToken();
    if (!token) {
        // 没有 token（开发构建 / 构建时未提供）：不联网，继续用本机缓存和内置数据。
        if (!loggedNoToken) {
            loggedNoToken = true;
            logger.warn('云端作物数据同步已关闭：本构建没有 token，继续使用本机缓存/内置数据');
        }
        const next = writeState({ checkedAt: now(), lastError: '', lastErrorAt: 0, authFailed: false, noToken: true });
        return { ok: false, changed: false, noToken: true, error: '本构建没有云端数据 token，云端同步已关闭（使用本机缓存/内置数据）', state: next };
    }
    const dir = cloud.getCloudGameDataDir();
    const startedAt = now();
    try {
        if (typeof fetchImpl !== 'function') throw new Error('当前运行环境没有 fetch');
        const sources = options.sources || getSources();
        const { manifest, base } = await fetchManifest(fetchImpl, sources, token);
        const local = cloud.readAppliedManifest();
        const state = readState();
        if (!options.force && local && local.contentHash === manifest.contentHash && state.complete !== false) {
            const next = writeState({ checkedAt: startedAt, source: base, lastError: '', lastErrorAt: 0, authFailed: false, noToken: false });
            return { ok: true, changed: false, version: local.version, state: next };
        }
        // 镜像（如 jsDelivr）可能比主站旧：远端比本地旧时不回退。
        if (!options.force && local && local.generatedAt && manifest.generatedAt
            && Date.parse(manifest.generatedAt) < Date.parse(local.generatedAt)) {
            const next = writeState({ checkedAt: startedAt, source: base, lastError: '', lastErrorAt: 0, authFailed: false, noToken: false });
            return { ok: true, changed: false, version: local.version, staleSource: true, state: next };
        }
        const bases = [base, ...sources.filter(s => s !== base)];

        // 1) 数据文件：哈希不同才下载，先全部下载校验到内存。
        const dataDir = path.join(dir, 'data');
        const pending: Array<{ file: string; buf: Buffer }> = [];
        for (const [name, entry] of Object.entries(manifest.files) as Array<[string, any]>) {
            const target = path.join(dataDir, name);
            if (fileSha(target) === entry.sha256) continue;
            const buf = await fetchVerified(fetchImpl, bases, entry.path, entry.sha256, MAX_DATA_BYTES, token);
            validateDataFile(name, buf);
            pending.push({ file: target, buf });
        }

        // 2) 图标：与内置相同的不缓存；缓存里哈希一致的不重下。
        const iconDir = cloud.getCloudIconDir();
        fs.mkdirSync(iconDir, { recursive: true });
        const wanted = new Map<number, string>();
        for (const [key, hash] of Object.entries(manifest.icons) as Array<[string, string]>) {
            const id = Number(key);
            if (bundledIconSha(id) === hash) continue;
            wanted.set(id, hash);
        }
        const toDownload = [...wanted].filter(([id, hash]) => fileSha(path.join(iconDir, `${id}.png`)) !== hash);
        let failedIcons = 0;
        let downloadedIcons = 0;
        let cursor = 0;
        const worker = async () => {
            while (cursor < toDownload.length) {
                const [id, hash] = toDownload[cursor++];
                try {
                    const buf = await fetchVerified(fetchImpl, bases, `icons/${id}.png`, hash, MAX_ICON_BYTES, token);
                    if (!buf.subarray(0, PNG.length).equals(PNG)) throw new Error('不是 PNG');
                    writeAtomic(path.join(iconDir, `${id}.png`), buf);
                    downloadedIcons++;
                } catch {
                    failedIcons++;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(ICON_CONCURRENCY, toDownload.length) }, worker));
        // 清理：清单里没有的、或已与内置一致的缓存图标。
        for (const name of fs.readdirSync(iconDir)) {
            const m = /^([1-9]\d*)\.png$/.exec(name);
            if (!m || !wanted.has(Number(m[1]))) fs.rmSync(path.join(iconDir, name), { force: true });
        }

        // 3) 落盘：数据文件 → 清理多余数据文件 → 最后写清单（各进程据清单变化重载）。
        for (const { file, buf } of pending) writeAtomic(file, buf);
        if (fs.existsSync(dataDir)) {
            for (const name of fs.readdirSync(dataDir)) {
                if (!manifest.files[name]) fs.rmSync(path.join(dataDir, name), { force: true });
            }
        }
        writeAtomic(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        const next = writeState({
            version: manifest.version, contentHash: manifest.contentHash, generatedAt: manifest.generatedAt,
            appliedAt: startedAt, checkedAt: startedAt, source: base, lastError: failedIcons ? `${failedIcons} 个图标下载失败，下次重试` : '',
            lastErrorAt: failedIcons ? startedAt : 0, authFailed: false, noToken: false, complete: failedIcons === 0, cachedIcons: wanted.size - failedIcons,
        });
        try {
            if (typeof options.onApplied === 'function') options.onApplied(manifest);
        } catch {
            // 重载失败不影响同步结果
        }
        return { ok: true, changed: true, version: manifest.version, dataFiles: pending.length, downloadedIcons, failedIcons, state: next };
    } catch (e: any) {
        const authFailed = !!e?.authFailed;
        if (authFailed && !loggedAuthFailed) {
            loggedAuthFailed = true;
            logger.warn('云端作物数据鉴权失败（401）：token 无效或已更换，继续使用本机缓存/内置数据；请更新到新版本');
        }
        const next = writeState({ checkedAt: startedAt, lastError: String(e?.message || e).slice(0, 500), lastErrorAt: startedAt, authFailed, noToken: false });
        return { ok: false, changed: false, error: next.lastError, authFailed, state: next };
    }
}

let running: Promise<any> | null = null;
let timer: any = null;

/** 同一时间只跑一次同步。 */
function runGameDataSync(options: SyncOptions = {}): Promise<any> {
    if (!running) {
        running = syncGameData(options).finally(() => { running = null; });
    }
    return running;
}

function defaultOnApplied(): void {
    require('../config/gameConfig').reloadConfigsIfCloudChanged();
}

/** 主进程启动定时同步（重复调用无副作用）。 */
function startGameDataSync(options: SyncOptions = {}): void {
    if (timer || !cloud.isCloudGameDataEnabled()) return;
    const onApplied = options.onApplied || defaultOnApplied;
    const run = () => { runGameDataSync({ ...options, onApplied }).catch(() => {}); };
    const first = setTimeout(run, FIRST_SYNC_DELAY_MS);
    if (typeof first.unref === 'function') first.unref();
    timer = setInterval(run, SYNC_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
}

function stopGameDataSync(): void {
    if (timer) clearInterval(timer);
    timer = null;
}

/** 给前端的状态：当前叠加的数据版本、最后检查/更新时间、错误。 */
function getGameDataStatus(): any {
    const state = readState();
    const info = require('../config/gameConfig').getCloudGameDataInfo();
    return {
        enabled: cloud.isCloudGameDataEnabled(),
        version: info.version || '',
        generatedAt: info.generatedAt || '',
        builtin: !info.version,
        checkedAt: Number(state.checkedAt) || 0,
        appliedAt: Number(state.appliedAt) || 0,
        source: String(state.source || ''),
        lastError: String(state.lastError || ''),
        authFailed: !!state.authFailed,
        noToken: !getDataToken(),
        lastErrorAt: Number(state.lastErrorAt) || 0,
        cachedIcons: Number(state.cachedIcons) || 0,
        syncing: !!running,
        counts: { plants: info.plants, seeds: info.seeds, items: info.items },
        intervalHours: SYNC_INTERVAL_MS / 3600000,
    };
}

module.exports = {
    DEFAULT_SOURCES,
    getDataToken,
    validateManifest,
    syncGameData,
    runGameDataSync,
    startGameDataSync,
    stopGameDataSync,
    getGameDataStatus,
};
