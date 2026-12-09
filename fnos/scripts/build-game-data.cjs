#!/usr/bin/env node
'use strict';
/**
 * [fnos-fork] 云端作物/种子/物品对照数据生成器。
 *
 * 用法（在仓库根目录）：
 *   node fnos/scripts/build-game-data.cjs \
 *     --config ../captures/wxapkg/config-92 --wxapkg 92 \
 *     --source ../captures/wxapkg/unpacked/92 --download-dir ../captures/wxapkg/icons-92 \
 *     --out ../qq-farm-bot-fnos-data/public --update-bundled
 *
 * 流程：解包新的 wxapkg → tools/download-game-config.js 下载官方配置到 config-NN/ →
 *       运行本脚本 → 到数据仓库 git commit && git push（Cloudflare Pages 自动发布）。
 *
 * - 数据 = 内置 core/src/gameConfig 与官方配置按 id 字段级合并（官方覆盖，内置独有条目/字段保留）。
 * - 图标 = 内置 seed_images + --icon-dir（可多个，后者优先）+ --download-dir（--source 时自动下载缺图）。
 * - --update-bundled：把合并结果写回 core/src/gameConfig，并把内置缺少的图标补进 seed_images（不替换已有图）。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const BUNDLED = path.join(REPO, 'core', 'src', 'gameConfig');
const BUNDLED_ICONS = path.join(BUNDLED, 'seed_images_named', 'seed_images');
/** 云端下发、App 会叠加到内置配置上的文件（都是按 id 的数组）。 */
const DATA_FILES = ['Plant.json', 'ItemInfo.json', 'Illustrated.json', 'MutantEffect.json', 'BuffCfg.json'];
/** 只写回内置、不经云端下发的文件（Goods 由代码静态 import）。 */
const BUNDLED_ONLY_FILES = ['Goods.json'];
const SCHEMA = 1;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function parseArgs(argv) {
    const o = { iconDirs: [], updateBundled: false, wxapkg: '', version: '' };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} 缺少参数`); return v; };
        if (a === '--config') o.config = path.resolve(next());
        else if (a === '--out') o.out = path.resolve(next());
        else if (a === '--icon-dir') o.iconDirs.push(path.resolve(next()));
        else if (a === '--source') o.source = path.resolve(next());
        else if (a === '--download-dir') o.downloadDir = path.resolve(next());
        else if (a === '--wxapkg') o.wxapkg = String(next());
        else if (a === '--version') o.version = String(next());
        else if (a === '--update-bundled') o.updateBundled = true;
        else if (a === '--help' || a === '-h') { o.help = true; }
        else throw new Error(`未知参数 ${a}`);
    }
    return o;
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const writeJsonPretty = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const isPng = buf => buf.length > PNG.length && buf.subarray(0, PNG.length).equals(PNG);

/** 按 id 字段级合并：官方覆盖同名字段，内置独有字段（如 fnos_note）与独有条目保留，顺序为内置顺序 + 官方新增。 */
function mergeById(bundled, official) {
    const byId = new Map();
    const order = [];
    for (const row of Array.isArray(bundled) ? bundled : []) {
        const id = Number(row && row.id);
        if (!Number.isFinite(id) || byId.has(id)) continue;
        byId.set(id, { ...row });
        order.push(id);
    }
    let added = 0;
    let changed = 0;
    for (const row of Array.isArray(official) ? official : []) {
        const id = Number(row && row.id);
        if (!Number.isFinite(id)) continue;
        const old = byId.get(id);
        if (!old) { byId.set(id, { ...row }); order.push(id); added++; continue; }
        const merged = { ...old, ...row };
        if (JSON.stringify(Object.entries(merged).sort()) !== JSON.stringify(Object.entries(old).sort())) changed++;
        byId.set(id, merged);
    }
    return { rows: order.map(id => byId.get(id)), added, changed };
}

function listPngIds(dir) {
    const out = new Map();
    if (!dir || !fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir)) {
        const m = /^([1-9]\d*)\.png$/.exec(name);
        if (m) out.set(Number(m[1]), path.join(dir, name));
    }
    return out;
}

function collectIcons(dirs) {
    const icons = new Map();
    for (const dir of dirs) for (const [id, file] of listPngIds(dir)) icons.set(id, file);
    return icons;
}

/** 需要图标的 id：全部物品 + 全部植物（土地/图鉴用植物 id 取图）。 */
function iconWantedIds(data) {
    const ids = new Set();
    for (const it of data['ItemInfo.json']) if (Number(it.id) > 0) ids.add(Number(it.id));
    for (const p of data['Plant.json']) if (Number(p.id) > 0) ids.add(Number(p.id));
    return ids;
}

function downloadMissing(opts, data, icons) {
    const missingItems = data['ItemInfo.json'].filter(it => !icons.has(Number(it.id)));
    const missingPlants = data['Plant.json'].filter(p => !icons.has(Number(p.id)));
    if (!missingItems.length && !missingPlants.length) return;
    const input = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'game-data-missing-'));
    writeJsonPretty(path.join(input, 'ItemInfo.json'), missingItems);
    writeJsonPretty(path.join(input, 'Plant.json'), missingPlants);
    fs.mkdirSync(opts.downloadDir, { recursive: true });
    console.log(`[图标] 缺图 物品 ${missingItems.length} / 植物 ${missingPlants.length}，从 CDN 下载到 ${opts.downloadDir}`);
    const r = spawnSync(process.execPath, [path.join(REPO, 'tools', 'download-game-images.js'),
        '--input', input, '--output', opts.downloadDir, '--source', opts.source], { stdio: 'inherit' });
    fs.rmSync(input, { recursive: true, force: true });
    if (r.status !== 0) console.warn(`[图标] 下载工具退出码 ${r.status}（部分资源可能不存在，继续）`);
}

function parsePhases(text) {
    return String(text || '').split(';').filter(Boolean).map(part => {
        const i = part.lastIndexOf(':');
        return { name: i >= 0 ? part.slice(0, i) : part, seconds: i >= 0 ? Number(part.slice(i + 1)) || 0 : 0 };
    });
}

function firstSellPrice(item) {
    for (const field of ['sells', 'cond_sells']) {
        const first = String(item && item[field] || '').split(';').filter(Boolean)[0];
        if (first) { const [cid, price] = first.split(':'); return { currencyId: Number(cid) || 0, price: Number(price) || 0 }; }
    }
    return null;
}

/** 网页用的精简表。 */
function buildBrowseData(data, iconIds) {
    const items = new Map(data['ItemInfo.json'].map(it => [Number(it.id), it]));
    const crops = data['Plant.json'].map(p => {
        const seed = items.get(Number(p.seed_id)) || null;
        const fruit = items.get(Number(p.fruit && p.fruit.id)) || null;
        const phases = parsePhases(p.grow_phases);
        const icon = [Number(p.id), Number(p.seed_id), Number(p.fruit && p.fruit.id)].find(id => id > 0 && iconIds.has(id)) || 0;
        return {
            id: p.id, name: p.name, seedId: p.seed_id || 0, seedName: seed ? seed.name : '',
            fruitId: (p.fruit && p.fruit.id) || 0, fruitName: fruit ? fruit.name : '', fruitCount: (p.fruit && p.fruit.count) || 0,
            exp: p.exp || 0, seasons: p.seasons || 1, size: p.size || 1, landLevel: p.land_level_need || 0,
            level: seed ? Number(seed.level) || 0 : 0, rarity: seed ? Number(seed.rarity) || 0 : 0,
            growSeconds: phases.reduce((s, x) => s + x.seconds, 0), phases: phases.map(x => x.name),
            seedPrice: firstSellPrice(seed), fruitPrice: firstSellPrice(fruit), icon,
        };
    });
    const itemList = data['ItemInfo.json'].map(it => ({
        id: it.id, name: it.name, type: it.type, level: Number(it.level) || 0, rarity: Number(it.rarity) || 0,
        price: firstSellPrice(it), icon: iconIds.has(Number(it.id)) ? Number(it.id) : 0, desc: String(it.desc || '').slice(0, 120),
    }));
    return { crops, items: itemList };
}

function beijingDateVersion(date) {
    const bj = new Date(date.getTime() + 8 * 3600 * 1000);
    return `${bj.getUTCFullYear()}.${bj.getUTCMonth() + 1}.${bj.getUTCDate()}`;
}

function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || !opts.config || !opts.out) {
        console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 18).join('\n'));
        process.exit(opts.help ? 0 : 1);
    }
    const data = {};
    const stats = {};
    for (const file of [...DATA_FILES, ...BUNDLED_ONLY_FILES]) {
        const bundledFile = path.join(BUNDLED, file);
        const officialFile = path.join(opts.config, file);
        const bundled = fs.existsSync(bundledFile) ? readJson(bundledFile) : [];
        const official = fs.existsSync(officialFile) ? readJson(officialFile) : [];
        const merged = mergeById(bundled, official);
        data[file] = merged.rows;
        stats[file] = { bundled: bundled.length, official: official.length, merged: merged.rows.length, added: merged.added, changed: merged.changed };
    }

    let icons = collectIcons([BUNDLED_ICONS, ...opts.iconDirs, opts.downloadDir].filter(Boolean));
    if (opts.source && opts.downloadDir) {
        downloadMissing(opts, data, icons);
        icons = collectIcons([BUNDLED_ICONS, ...opts.iconDirs, opts.downloadDir]);
    }
    const wanted = iconWantedIds(data);
    const iconBuffers = new Map();
    for (const [id, file] of icons) {
        if (!wanted.has(id)) continue;
        const buf = fs.readFileSync(file);
        if (!isPng(buf)) { console.warn(`[图标] 跳过非 PNG: ${file}`); continue; }
        iconBuffers.set(id, buf);
    }

    // ---- 输出站点 ----
    fs.mkdirSync(path.join(opts.out, 'data'), { recursive: true });
    fs.mkdirSync(path.join(opts.out, 'icons'), { recursive: true });
    const files = {};
    for (const file of DATA_FILES) {
        const buf = Buffer.from(JSON.stringify(data[file]));
        fs.writeFileSync(path.join(opts.out, 'data', file), buf);
        files[file] = { path: `data/${file}`, sha256: sha256(buf), bytes: buf.length, count: data[file].length };
    }
    const iconOut = path.join(opts.out, 'icons');
    for (const name of fs.readdirSync(iconOut)) {
        const m = /^(\d+)\.png$/.exec(name);
        if (!m || !iconBuffers.has(Number(m[1]))) fs.rmSync(path.join(iconOut, name));
    }
    const iconHashes = {};
    for (const id of [...iconBuffers.keys()].sort((a, b) => a - b)) {
        const buf = iconBuffers.get(id);
        const target = path.join(iconOut, `${id}.png`);
        if (!fs.existsSync(target) || !fs.readFileSync(target).equals(buf)) fs.writeFileSync(target, buf);
        iconHashes[String(id)] = sha256(buf);
    }
    const contentHash = sha256(JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.sha256])), icons: iconHashes })).slice(0, 12);
    const previous = (() => { try { return readJson(path.join(opts.out, 'game-data.json')); } catch { return null; } })();
    const now = new Date();
    const unchanged = previous && previous.contentHash === contentHash;
    const version = opts.version || (unchanged ? previous.version : `${beijingDateVersion(now)}-${contentHash.slice(0, 6)}`);
    const generatedAt = unchanged ? previous.generatedAt : now.toISOString();
    const plants = data['Plant.json'];
    const counts = {
        plants: plants.length,
        plantable: plants.filter(p => Number(p.seed_id) > 0).length,
        seeds: data['ItemInfo.json'].filter(it => Number(it.type) === 5).length,
        fruits: data['ItemInfo.json'].filter(it => Number(it.type) === 6).length,
        items: data['ItemInfo.json'].length,
        icons: iconBuffers.size,
    };
    const manifest = {
        schema: SCHEMA, name: 'qq-farm-bot-fnos game data', version, contentHash, generatedAt,
        source: { wxapkg: opts.wxapkg || (previous && previous.source && previous.source.wxapkg) || '' },
        counts, files, iconPath: 'icons/', icons: iconHashes,
    };
    writeJsonPretty(path.join(opts.out, 'game-data.json'), manifest);
    const browse = buildBrowseData(data, new Set(iconBuffers.keys()));
    fs.writeFileSync(path.join(opts.out, 'browse.json'), JSON.stringify({ version, generatedAt, counts, source: manifest.source, ...browse }));
    const pageSrc = path.join(__dirname, 'game-data-site');
    for (const name of fs.readdirSync(pageSrc)) fs.copyFileSync(path.join(pageSrc, name), path.join(opts.out, name));
    // 全站鉴权中间件（Cloudflare Pages Functions）：必须在数据仓库根目录的 functions/（即发布目录 public/ 的上一级），
    // 重新生成时一并写回，避免站点失去鉴权。密钥 FPK_TOKEN / BASIC_PASS 在 Pages 环境变量里，不在仓库。
    const fnSrc = path.join(__dirname, 'game-data-functions');
    const fnOut = path.join(path.dirname(path.resolve(opts.out)), 'functions');
    fs.mkdirSync(fnOut, { recursive: true });
    for (const name of fs.readdirSync(fnSrc)) fs.copyFileSync(path.join(fnSrc, name), path.join(fnOut, name));

    // ---- 回写内置配置 ----
    let copiedIcons = 0;
    if (opts.updateBundled) {
        for (const file of [...DATA_FILES, ...BUNDLED_ONLY_FILES]) {
            if (stats[file].added || stats[file].changed) writeJsonPretty(path.join(BUNDLED, file), data[file]);
        }
        const bundledIcons = listPngIds(BUNDLED_ICONS);
        for (const [id, buf] of iconBuffers) {
            if (bundledIcons.has(id)) continue;
            fs.writeFileSync(path.join(BUNDLED_ICONS, `${id}.png`), buf);
            copiedIcons++;
        }
    }

    // ---- 报告 ----
    const missingPlants = plants.filter(p => ![p.id, p.seed_id, p.fruit && p.fruit.id].some(id => iconBuffers.has(Number(id))));
    const missingItems = data['ItemInfo.json'].filter(it => !iconBuffers.has(Number(it.id)));
    const report = { version, contentHash, counts, stats, copiedIcons,
        plantsWithoutAnyIcon: missingPlants.map(p => `${p.id}:${p.name}`),
        plantsWithoutOwnIcon: plants.filter(p => !iconBuffers.has(Number(p.id))).map(p => `${p.id}:${p.name}`),
        itemsWithoutIcon: missingItems.map(it => `${it.id}:${it.name}`) };
    fs.writeFileSync(path.join(opts.out, '..', 'build-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ version, contentHash, counts, stats, copiedIcons,
        plantsWithoutAnyIcon: report.plantsWithoutAnyIcon, plantsWithoutOwnIcon: report.plantsWithoutOwnIcon.length,
        itemsWithoutIcon: missingItems.length }, null, 2));
}

if (require.main === module) main();
module.exports = { mergeById, parsePhases, buildBrowseData };
