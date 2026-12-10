export {};
/**
 * [fnos-fork] 2026-12-10 发现对照表里不认识的菜时，用已配置的 Bark 通知一次。
 *
 * 「不认识」：作物 id 在内置 + 云端植物表里没有名字，种子 id 在植物表和物品表里都没有名字
 * （物品表标成种子，或没有物品信息但编号是 2xxxx）。云端对照按 id 覆盖内置；同步认出之后就不再算未知。
 * 对照表没加载成功时不判断，避免把所有菜都当成未知。
 *
 * 同一个 id 只在首次发现时通知，记录在数据目录 unknown-crops.json，重启后也不重复。
 * 推送失败最多 6 小时后再试一次。没配 Bark、开关关闭、推送失败都不抛错，也不影响农场调度。
 */
const fs = require('node:fs');
const path = require('node:path');

const RETRY_MS = 6 * 60 * 60 * 1000;
const FORWARD_TTL_MS = 60 * 1000;
const DEFAULT_COALESCE_MS = 1500;
const MAX_LINES = 20;
const MAX_LANDS = 8;

interface UnknownPlace {
    source: 'own' | 'bag' | 'friend';
    landIds: number[];
    friendName: string;
}

interface UnknownSighting {
    id: number;
    kind: 'plant' | 'seed';
    source: 'own' | 'bag' | 'friend';
    landIds: number[];
    friendName: string;
}

interface NoticeRecordRow {
    ok: boolean;
    at: number;
    kind: 'plant' | 'seed';
}

interface NoticeRecord {
    version: 1;
    ids: Record<string, NoticeRecordRow>;
}

const gameConfig = require('../config/gameConfig');
const { toNum } = require('../utils/utils');
const { getDataFile } = require('../config/runtime-paths');

let coalesceMs = DEFAULT_COALESCE_MS;
let sink: ((sightings: UnknownSighting[]) => void) | null = null;
let loggedNoBark = false;
interface BucketRow {
    id: number;
    kind: 'plant' | 'seed';
    places: UnknownPlace[];
}

let timer: NodeJS.Timeout | null = null;
let flushWait: Promise<void> = Promise.resolve();
let chain: Promise<void> = Promise.resolve();
const bucket = new Map<string, BucketRow>();
const forwardedAt = new Map<string, number>();
let cacheStamp = -1;
let cacheRecord: NoticeRecord | null = null;

const runtime = {
    now: (): number => Date.now(),
    isEnabled: defaultIsEnabled,
    getBarkChannels: defaultBarkChannels,
    send: defaultSend,
    log: defaultLog,
};

function recordFile(): string {
    const override = String(process.env.QQ_FARM_UNKNOWN_CROP_FILE || '').trim();
    return override ? path.resolve(override) : getDataFile('unknown-crops.json');
}

function emptyRecord(): NoticeRecord {
    return { version: 1, ids: {} };
}

function normalizeRecord(data: any): NoticeRecord {
    const ids: Record<string, NoticeRecordRow> = {};
    const src = data && data.ids && typeof data.ids === 'object' ? data.ids : {};
    for (const [key, row] of Object.entries(src)) {
        const id = Number(key);
        if (!Number.isSafeInteger(id) || id <= 0 || !row || typeof row !== 'object') continue;
        const item = row as any;
        ids[String(id)] = {
            ok: item.ok === true,
            at: Number(item.at) || 0,
            kind: item.kind === 'seed' ? 'seed' : 'plant',
        };
    }
    return { version: 1, ids };
}

function readRecord(): NoticeRecord {
    const file = recordFile();
    let stamp = 0;
    try {
        stamp = fs.statSync(file).mtimeMs || 0;
    } catch {
        cacheStamp = 0;
        cacheRecord = emptyRecord();
        return cacheRecord;
    }
    if (stamp === cacheStamp && cacheRecord) return cacheRecord;
    try {
        cacheRecord = normalizeRecord(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
        cacheRecord = emptyRecord();
    }
    cacheStamp = stamp;
    return cacheRecord;
}

function writeRecord(record: NoticeRecord): void {
    const file = recordFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, file);
    cacheRecord = record;
    try {
        cacheStamp = fs.statSync(file).mtimeMs || 0;
    } catch {
        cacheStamp = -1;
    }
}

function ensureCatalog(): void {
    try {
        gameConfig.reloadConfigsIfCloudChanged();
    } catch {
        // 对照表重载失败时沿用已加载的表，不能因此打断巡田
    }
}

function catalogCounts(): { plants: number; items: number } {
    try {
        const info = gameConfig.getCloudGameDataInfo() || {};
        return { plants: Number(info.plants) || 0, items: Number(info.items) || 0 };
    } catch {
        return { plants: 0, items: 0 };
    }
}

function hasText(value: unknown): boolean {
    return String(value || '').trim().length > 0;
}

/** 植物表（内置 + 云端）和物品表都没有这个作物 id 的名字。 */
function isUnknownPlantId(plantId: unknown): boolean {
    const id = toNum(plantId as any);
    if (id <= 0) return false;
    const counts = catalogCounts();
    if (counts.plants <= 0) return false;
    const plant = gameConfig.getPlantById(id);
    if (plant && hasText(plant.name)) return false;
    if (counts.items > 0) {
        const item = gameConfig.getItemById(id);
        if (item && hasText(item.name)) return false;
    }
    return true;
}

/**
 * 种子在植物表、物品表里都没有名字。
 * 物品表没加载时不判断，避免配置读取失败时把背包种子全报未知。
 * 有物品但不是种子（type 5），或编号不是 2xxxx 的，不算「不认识的菜」。
 */
function isUnknownSeedId(seedId: unknown): boolean {
    const id = toNum(seedId as any);
    if (id <= 0) return false;
    const counts = catalogCounts();
    if (counts.plants <= 0 || counts.items <= 0) return false;
    const plant = gameConfig.getPlantBySeedId(id);
    if (plant && hasText(plant.name)) return false;
    const item = gameConfig.getItemById(id);
    if (item && hasText(item.name)) return false;
    if (item) return Number(item.type) === 5;
    return id >= 20000 && id < 30000;
}

function landList(lands: any): any[] {
    return Array.isArray(lands) ? lands : [];
}

function collectUnknownFromLands(lands: any, meta: { source?: 'own' | 'friend'; friendName?: string } = {}): UnknownSighting[] {
    ensureCatalog();
    const list = landList(lands);
    let occupied: (land: any, map: Map<number, any>) => boolean = () => false;
    let landsMap = new Map<number, any>();
    try {
        const analysis = require('./farm/land-analysis');
        landsMap = analysis.buildLandMap(list);
        occupied = analysis.isOccupiedSlaveLand;
    } catch {
        landsMap = new Map();
    }
    const source = meta.source === 'friend' ? 'friend' : 'own';
    const friendName = String(meta.friendName || '');
    const byId = new Map<number, UnknownSighting>();
    for (const land of list) {
        if (!land || land.unlocked === false) continue;
        try {
            if (occupied(land, landsMap)) continue;
        } catch {
            // 从地判断失败时仍按本块地报告，去重按作物 id
        }
        const plant = land.plant;
        if (!plant || !Array.isArray(plant.phases) || plant.phases.length === 0) continue;
        const id = toNum(plant.id);
        if (!isUnknownPlantId(id)) continue;
        const landId = toNum(land.id);
        const row = byId.get(id) || { id, kind: 'plant' as const, source, landIds: [], friendName };
        if (landId > 0 && !row.landIds.includes(landId)) row.landIds.push(landId);
        byId.set(id, row);
    }
    return [...byId.values()];
}

function collectUnknownFromSeeds(seeds: any): UnknownSighting[] {
    ensureCatalog();
    const byId = new Map<number, UnknownSighting>();
    for (const seed of Array.isArray(seeds) ? seeds : []) {
        const id = toNum(seed && (seed.seedId ?? seed.id));
        if (!isUnknownSeedId(id)) continue;
        if (!byId.has(id)) byId.set(id, { id, kind: 'seed', source: 'bag', landIds: [], friendName: '' });
    }
    return [...byId.values()];
}

function shouldNotifyId(record: NoticeRecord | null | undefined, id: unknown, now: number, retryMs: number = RETRY_MS): boolean {
    const row = record && record.ids ? record.ids[String(toNum(id as any))] : undefined;
    if (!row) return true;
    if (row.ok === true) return false;
    return (Number(now) || 0) - (Number(row.at) || 0) >= retryMs;
}

function friendLabel(name: unknown): string {
    const text = String(name || '').trim();
    if (!text || /^GID:\d+$/i.test(text)) return '好友农场';
    return `好友「${text.slice(0, 40)}」`;
}

function formatLandIds(ids: number[]): string {
    const list = [...new Set((ids || []).map(id => toNum(id as any)).filter(id => id > 0))].sort((a, b) => a - b);
    if (!list.length) return '';
    const shown = list.slice(0, MAX_LANDS).map(id => `#${id}`).join('、');
    return list.length > MAX_LANDS ? `${shown} 等 ${list.length} 块` : shown;
}

function formatPlace(place: UnknownPlace): string {
    const lands = formatLandIds(place.landIds);
    if (place.source === 'bag') return '背包';
    if (place.source === 'friend') {
        const who = friendLabel(place.friendName);
        return lands ? `${who}的土地 ${lands}` : who;
    }
    return lands ? `自己的土地 ${lands}` : '自己的土地';
}

function mergeSightings(list: UnknownSighting[]): Array<{ id: number; kind: 'plant' | 'seed'; places: UnknownPlace[] }> {
    const map = new Map<number, { id: number; kind: 'plant' | 'seed'; places: UnknownPlace[] }>();
    for (const raw of list || []) {
        const id = toNum(raw && raw.id as any);
        if (id <= 0) continue;
        const kind = raw.kind === 'seed' ? 'seed' : 'plant';
        const place: UnknownPlace = {
            source: raw.source === 'bag' || raw.source === 'friend' ? raw.source : 'own',
            landIds: Array.isArray(raw.landIds) ? raw.landIds.map(landId => toNum(landId as any)).filter(landId => landId > 0).slice(0, 30) : [],
            friendName: String(raw.friendName || ''),
        };
        const row = map.get(id);
        if (!row) {
            map.set(id, { id, kind, places: [place] });
            continue;
        }
        if (row.kind === 'seed' && kind === 'plant') row.kind = 'plant';
        const same = row.places.find(item => item.source === place.source && item.friendName === place.friendName);
        if (!same) {
            row.places.push(place);
            continue;
        }
        for (const landId of place.landIds) {
            if (!same.landIds.includes(landId)) same.landIds.push(landId);
        }
    }
    return [...map.values()];
}

function buildUnknownCropMessage(sightings: UnknownSighting[], accountName?: string): { title: string; content: string } {
    const merged = mergeSightings(sightings);
    const lines = merged.slice(0, MAX_LINES).map((row) => {
        const places = [...new Set(row.places.map(formatPlace).filter(Boolean))];
        const where = places.length ? `，${places.join('；')}` : '';
        return `· ${row.kind === 'seed' ? '种子' : '作物'} #${row.id}${where}`;
    });
    if (merged.length > MAX_LINES) lines.push(`· 另有 ${merged.length - MAX_LINES} 个`);
    const who = String(accountName || '').trim().slice(0, 40);
    const head = who
        ? `账号「${who}」发现了对照表里还不认识的菜（内置和云端都没有名字）：`
        : '发现了对照表里还不认识的菜（内置和云端都没有名字）：';
    return {
        title: '发现不认识的菜',
        content: lines.length ? `${head}\n${lines.join('\n')}` : head,
    };
}

function redact(text: unknown): string {
    return String(text || '').replace(/https?:\/\/\S+/gi, '[链接]').slice(0, 200);
}

function defaultIsEnabled(): boolean {
    try {
        const cfg = require('../models/store').getOfflineReminder();
        return !cfg || cfg.unknownCropBark !== false;
    } catch {
        return true;
    }
}

function defaultBarkChannels(): any[] {
    try {
        const { readPushChannels } = require('../config/push-channels');
        const cfg = require('../models/store').getOfflineReminder() || {};
        return readPushChannels(cfg).filter((entry: any) => entry.channel === 'bark' && entry.enabled && String(entry.token || '').trim());
    } catch {
        return [];
    }
}

async function defaultSend(channels: any[], message: { title: string; content: string }): Promise<any[]> {
    const { sendPushChannels } = require('./push');
    return sendPushChannels(channels, { title: message.title, content: message.content });
}

function defaultLog(level: 'info' | 'warn', msg: string): void {
    try {
        const utils = require('../utils/utils');
        const extra = { module: 'farm', event: '不认识的菜', result: level === 'warn' ? 'error' : 'ok' };
        if (level === 'warn') utils.logWarn('系统', msg, extra);
        else utils.log('系统', msg, extra);
    } catch {
        // 日志失败也不影响主流程
    }
}

function resolveHooks(options: any = {}) {
    return {
        now: typeof options.now === 'function' ? options.now : runtime.now,
        isEnabled: typeof options.isEnabled === 'function' ? options.isEnabled : runtime.isEnabled,
        getBarkChannels: typeof options.getBarkChannels === 'function' ? options.getBarkChannels : runtime.getBarkChannels,
        send: typeof options.send === 'function' ? options.send : runtime.send,
        log: typeof options.log === 'function' ? options.log : runtime.log,
    };
}

async function deliverNow(rawSightings: UnknownSighting[], options: any = {}): Promise<{ sent: boolean; reason: string }> {
    const hooks = resolveHooks(options);
    try {
        if (!hooks.isEnabled()) return { sent: false, reason: 'disabled' };
        ensureCatalog();
        const sightings = mergeSightings(rawSightings).filter(row => (
            row.kind === 'seed' ? isUnknownSeedId(row.id) : isUnknownPlantId(row.id)
        ));
        if (!sightings.length) return { sent: false, reason: 'known' };
        const now = Number(hooks.now()) || Date.now();
        const record = readRecord();
        const pending = sightings.filter(row => shouldNotifyId(record, row.id, now));
        if (!pending.length) return { sent: false, reason: 'deduped' };
        const channels = hooks.getBarkChannels() || [];
        if (!channels.length) {
            if (!loggedNoBark) {
                loggedNoBark = true;
                hooks.log('info', '未配置 Bark，跳过不认识的菜通知');
            }
            return { sent: false, reason: 'no-bark' };
        }
        const message = buildUnknownCropMessage(pending.flatMap(row => row.places.map(place => ({
            id: row.id,
            kind: row.kind,
            source: place.source,
            landIds: place.landIds,
            friendName: place.friendName,
        }))), options.accountName);
        let ok = false;
        let error = '';
        try {
            const results = await hooks.send(channels, message);
            ok = Array.isArray(results) && results.some((result: any) => result && result.ok);
            if (!ok) {
                error = redact((results || []).map((result: any) => result && result.msg).filter(Boolean).join('；')) || '推送失败';
            }
        } catch (e: any) {
            error = redact(e && e.message ? e.message : e);
        }
        const fresh = readRecord();
        for (const row of pending) {
            if (ok || shouldNotifyId(fresh, row.id, now)) {
                fresh.ids[String(row.id)] = { ok, at: now, kind: row.kind };
            }
        }
        try {
            writeRecord(fresh);
        } catch (e: any) {
            hooks.log('warn', `不认识的菜通知记录保存失败：${redact(e && e.message ? e.message : e)}`);
        }
        const summary = pending.map(row => `${row.kind === 'seed' ? '种子' : '作物'} #${row.id}`).join('、');
        if (ok) hooks.log('info', `已通过 Bark 通知不认识的菜：${summary}`);
        else hooks.log('warn', `不认识的菜 Bark 通知失败：${error || '推送失败'}`);
        return { sent: ok, reason: ok ? 'sent' : 'failed' };
    } catch (e: any) {
        try {
            hooks.log('warn', `不认识的菜通知异常：${redact(e && e.message ? e.message : e)}`);
        } catch {
            // ignore
        }
        return { sent: false, reason: 'error' };
    }
}

function deliverUnknownCropNotice(sightings: UnknownSighting[], options: any = {}): Promise<{ sent: boolean; reason: string }> {
    const run = chain.then(() => deliverNow(sightings, options));
    chain = run.then(() => undefined, () => undefined);
    return run;
}

function expandBucket(rows: BucketRow[]): UnknownSighting[] {
    const sightings: UnknownSighting[] = [];
    for (const row of rows) {
        for (const place of row.places) {
            sightings.push({
                id: row.id,
                kind: row.kind,
                source: place.source,
                landIds: place.landIds,
                friendName: place.friendName,
            });
        }
    }
    return sightings;
}

async function flush(): Promise<void> {
    timer = null;
    const rows = [...bucket.values()];
    bucket.clear();
    if (!rows.length) return;
    const now = runtime.now();
    for (const row of rows) forwardedAt.set(String(row.id), now);
    const batch = expandBucket(rows);
    if (sink) {
        try {
            sink(batch);
        } catch {
            // 主进程不在时下一次再试，不打断巡田
        }
        return;
    }
    await deliverUnknownCropNotice(batch);
}

function scheduleFlush(): void {
    if (coalesceMs <= 0) {
        const run = flush();
        flushWait = flushWait.then(() => run, () => run);
        return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        const run = flush();
        flushWait = flushWait.then(() => run, () => run);
    }, coalesceMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
}

function enqueue(sightings: UnknownSighting[]): void {
    if (!sightings.length) return;
    let record: NoticeRecord;
    try {
        record = readRecord();
    } catch {
        record = emptyRecord();
    }
    const now = runtime.now();
    let added = false;
    for (const row of sightings) {
        const id = String(row.id);
        if (!shouldNotifyId(record, row.id, now)) continue;
        const recent = forwardedAt.get(id) || 0;
        if (recent && now - recent < FORWARD_TTL_MS) continue;
        const place: UnknownPlace = {
            source: row.source,
            landIds: [...row.landIds],
            friendName: row.friendName,
        };
        const prev = bucket.get(id);
        if (!prev) {
            bucket.set(id, { id: row.id, kind: row.kind, places: [place] });
        } else {
            prev.places.push(place);
            if (prev.kind === 'seed' && row.kind === 'plant') prev.kind = 'plant';
        }
        added = true;
    }
    if (added) scheduleFlush();
}

function noteOwnLands(lands: any): void {
    try {
        enqueue(collectUnknownFromLands(lands, { source: 'own' }));
    } catch {
        // 发现未知菜失败不能影响巡田
    }
}

function noteFriendLands(lands: any, friendName?: string): void {
    try {
        enqueue(collectUnknownFromLands(lands, { source: 'friend', friendName }));
    } catch {
        // ignore
    }
}

function noteBagSeeds(seeds: any): void {
    try {
        enqueue(collectUnknownFromSeeds(seeds));
    } catch {
        // ignore
    }
}

function setUnknownCropSink(fn: ((sightings: UnknownSighting[]) => void) | null): void {
    sink = typeof fn === 'function' ? fn : null;
}

function setUnknownCropRuntime(partial: Partial<typeof runtime> | null): void {
    if (!partial) return;
    if (typeof partial.now === 'function') runtime.now = partial.now;
    if (typeof partial.isEnabled === 'function') runtime.isEnabled = partial.isEnabled;
    if (typeof partial.getBarkChannels === 'function') runtime.getBarkChannels = partial.getBarkChannels;
    if (typeof partial.send === 'function') runtime.send = partial.send;
    if (typeof partial.log === 'function') runtime.log = partial.log;
}

function setUnknownCropCoalesceMs(ms: number): void {
    coalesceMs = Number(ms) || 0;
}

function whenUnknownCropFlushed(): Promise<void> {
    return flushWait;
}

/** 立刻发出已收集、尚未发送的通知。巡田路径用延迟合并；测试用它避免等待。 */
async function flushUnknownCropNoticeNow(): Promise<void> {
    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
    const run = flush();
    flushWait = flushWait.then(() => run, () => run);
    await flushWait;
}

function resetUnknownCropNoticeForTests(): void {
    bucket.clear();
    forwardedAt.clear();
    if (timer) clearTimeout(timer);
    timer = null;
    cacheStamp = -1;
    cacheRecord = null;
    loggedNoBark = false;
    coalesceMs = DEFAULT_COALESCE_MS;
    sink = null;
    runtime.now = () => Date.now();
    runtime.isEnabled = defaultIsEnabled;
    runtime.getBarkChannels = defaultBarkChannels;
    runtime.send = defaultSend;
    runtime.log = defaultLog;
    flushWait = Promise.resolve();
    chain = Promise.resolve();
}

module.exports = {
    RETRY_MS,
    FORWARD_TTL_MS,
    isUnknownPlantId,
    isUnknownSeedId,
    collectUnknownFromLands,
    collectUnknownFromSeeds,
    shouldNotifyId,
    buildUnknownCropMessage,
    deliverUnknownCropNotice,
    noteOwnLands,
    noteFriendLands,
    noteBagSeeds,
    setUnknownCropSink,
    setUnknownCropRuntime,
    setUnknownCropCoalesceMs,
    whenUnknownCropFlushed,
    flushUnknownCropNoticeNow,
    resetUnknownCropNoticeForTests,
};
