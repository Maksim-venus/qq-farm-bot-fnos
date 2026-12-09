export {};
/**
 * [fnos-fork] 云端作物/种子/物品对照数据的本地缓存（2026-12-09）。
 *
 * 缓存目录：<数据目录>/game-data/
 *   manifest.json   最后一次完整应用的云端清单（版本、各文件与图标 sha256）
 *   state.json      同步状态（最后检查/更新时间、来源、错误）
 *   data/*.json     云端数据文件（与内置 gameConfig 按 id 字段级合并，云端优先）
 *   icons/<id>.png  与内置图不同或内置没有的图标；/game-config/seed_images_named/seed_images/ 优先读这里
 *
 * 本模块只做同步读文件，任何进程（主进程、账号 worker）都可调用；联网同步见 services/fnos-game-data-sync。
 * QQ_FARM_GAME_DATA_CLOUD=0 时完全不读缓存（只用内置配置）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { getDataDir } = require('./runtime-paths');

/** 云端会下发、且会叠加到内置配置上的文件。 */
const CLOUD_DATA_FILES = ['Plant.json', 'ItemInfo.json', 'Illustrated.json', 'MutantEffect.json', 'BuffCfg.json'] as const;

function isCloudGameDataEnabled(): boolean {
    const raw = String(process.env.QQ_FARM_GAME_DATA_CLOUD ?? '').trim().toLowerCase();
    return !(raw === '0' || raw === 'false' || raw === 'off');
}

function getCloudGameDataDir(): string {
    const override = String(process.env.QQ_FARM_GAME_DATA_DIR || '').trim();
    return override ? path.resolve(override) : path.join(getDataDir(), 'game-data');
}

function getCloudIconDir(): string {
    return path.join(getCloudGameDataDir(), 'icons');
}

function readJsonFile(file: string): any {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/** 已应用的云端清单；没有或损坏时为 null。 */
function readAppliedManifest(): any | null {
    if (!isCloudGameDataEnabled()) return null;
    const manifest = readJsonFile(path.join(getCloudGameDataDir(), 'manifest.json'));
    return manifest && typeof manifest === 'object' && manifest.files && typeof manifest.files === 'object' ? manifest : null;
}

/** 清单文件的修改时间（用于各进程判断是否需要重载配置）；没有时为 0。 */
function getAppliedManifestStamp(): number {
    if (!isCloudGameDataEnabled()) return 0;
    try {
        return fs.statSync(path.join(getCloudGameDataDir(), 'manifest.json')).mtimeMs || 0;
    } catch {
        return 0;
    }
}

/** 读取某个云端数据文件（必须在已应用清单中登记）；不可用时返回 null。 */
function readCloudDataFile(name: string, manifest: any = readAppliedManifest()): any[] | null {
    if (!manifest || !manifest.files || !manifest.files[name]) return null;
    const rows = readJsonFile(path.join(getCloudGameDataDir(), 'data', name));
    return Array.isArray(rows) ? rows : null;
}

/**
 * 按 id 字段级合并：overlay 覆盖同名字段并追加新条目，base 独有的条目/字段保留。
 * 没有数字 id 的行忽略（避免损坏数据混进来）。
 */
function mergeRowsById<T extends { id?: any }>(base: T[] | null | undefined, overlay: any[] | null | undefined): T[] {
    if (!Array.isArray(overlay) || overlay.length === 0) return Array.isArray(base) ? base : [];
    const byId = new Map<number, any>();
    const order: number[] = [];
    const extras: T[] = [];
    for (const row of Array.isArray(base) ? base : []) {
        const id = Number(row && (row as any).id);
        if (!Number.isFinite(id)) { extras.push(row); continue; }
        if (!byId.has(id)) order.push(id);
        byId.set(id, row);
    }
    for (const row of overlay) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        const id = Number(row.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        const old = byId.get(id);
        if (!old) order.push(id);
        byId.set(id, old ? { ...old, ...row } : { ...row });
    }
    return [...order.map(id => byId.get(id)), ...extras];
}

function readSyncState(): any {
    return readJsonFile(path.join(getCloudGameDataDir(), 'state.json')) || {};
}

/** 云端缓存里实际存在的图标 id。 */
function listCloudIconIds(): Set<number> {
    const ids = new Set<number>();
    if (!isCloudGameDataEnabled()) return ids;
    try {
        for (const name of fs.readdirSync(getCloudIconDir())) {
            const m = /^([1-9]\d*)\.png$/.exec(name);
            if (m) ids.add(Number(m[1]));
        }
    } catch {
        // 目录不存在：没有缓存图标
    }
    return ids;
}

module.exports = {
    CLOUD_DATA_FILES,
    isCloudGameDataEnabled,
    getCloudGameDataDir,
    getCloudIconDir,
    readAppliedManifest,
    getAppliedManifestStamp,
    readCloudDataFile,
    mergeRowsById,
    readSyncState,
    listCloudIconIds,
};
