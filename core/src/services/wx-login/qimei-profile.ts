import crypto from 'node:crypto';
import {
    QIMEI_APP_KEY,
    buildQimeiCpt1,
    doQimeiCpt1,
    type BuildQimeiCpt1Options,
    type DoQimeiCpt1Options,
} from './qimei-mint';

// 应用宝 PC 端设备画像构造与 qimei36 签发编排。
// Ported from YYB-Go-Enhanced v0.3.26 (qimei_profile.go + appstore_identity.go).

export const LEGACY_SHARED_QIMEI36 = '40c13e04ccc4ffd286e095a9300015718618';
export const ENV_APPSTORE_QIMEI36 = 'YYB_APPSTORE_QIMEI36';

export interface QimeiPBField {
    num: number;
    wire: number;
    varint: bigint;
    bytes: Buffer;
}

export interface AppstoreMintedQimei {
    qimei36: string;
    guid: string;
    token: string;
}

export interface ParsedQimeiMintResponse {
    qimei36: string;
    guidEcho: string;
    token: string;
}

export interface MintPCQimei36Options extends BuildQimeiCpt1Options, DoQimeiCpt1Options {
    maxAttempts?: number;
    retryBaseDelayMs?: number;
}

// ---------------------------------------------------------------------------
// 最小 protobuf wire 编解码
// ---------------------------------------------------------------------------

export function qimeiEncodeVarint(v: bigint | number): Buffer {
    let val = typeof v === 'bigint' ? v : BigInt(v);
    if (val < 0n) {
        val = BigInt.asUintN(64, val);
    }
    const bytes: number[] = [];
    while (val >= 0x80n) {
        bytes.push(Number(val & 0x7fn) | 0x80);
        val >>= 7n;
    }
    bytes.push(Number(val));
    return Buffer.from(bytes);
}

function readVarint(data: Buffer, offset: number): { value: bigint; nextOffset: number } {
    let value = 0n;
    let shift = 0n;
    let i = offset;
    while (i < data.length && shift < 64n) {
        const b = data[i];
        value |= BigInt(b & 0x7f) << shift;
        i += 1;
        if ((b & 0x80) === 0) {
            return { value, nextOffset: i };
        }
        shift += 7n;
    }
    throw new Error(`protobuf varint decode failed at offset ${offset}`);
}

export function qimeiAppendFieldBytes(chunks: Buffer[], num: number, val: Buffer): void {
    chunks.push(qimeiEncodeVarint((BigInt(num) << 3n) | 2n));
    chunks.push(qimeiEncodeVarint(val.length));
    chunks.push(val);
}

export function qimeiAppendFieldString(chunks: Buffer[], num: number, s: string): void {
    qimeiAppendFieldBytes(chunks, num, Buffer.from(s, 'utf8'));
}

export function qimeiAppendFieldVarint(chunks: Buffer[], num: number, v: bigint | number): void {
    chunks.push(qimeiEncodeVarint((BigInt(num) << 3n) | 0n));
    chunks.push(qimeiEncodeVarint(v));
}

export function qimeiAppendFieldMessage(chunks: Buffer[], num: number, msg: Buffer): void {
    qimeiAppendFieldBytes(chunks, num, msg);
}

export function qimeiParseFields(data: Buffer): QimeiPBField[] {
    const fields: QimeiPBField[] = [];
    let i = 0;
    while (i < data.length) {
        const tag = readVarint(data, i);
        i = tag.nextOffset;
        const num = Number(tag.value >> 3n);
        const wire = Number(tag.value & 0x7n);
        if (wire === 0) {
            const v = readVarint(data, i);
            i = v.nextOffset;
            fields.push({ num, wire: 0, varint: v.value, bytes: Buffer.alloc(0) });
        } else if (wire === 2) {
            const len = readVarint(data, i);
            i = len.nextOffset;
            const l = Number(len.value);
            if (!Number.isSafeInteger(l) || l < 0 || l > data.length - i) {
                throw new Error(`protobuf field ${num} length out of bounds`);
            }
            fields.push({ num, wire: 2, varint: 0n, bytes: data.subarray(i, i + l) });
            i += l;
        } else {
            throw new Error(`protobuf unsupported wire type ${wire} (field ${num})`);
        }
    }
    return fields;
}

export function qimeiFieldByNum(fields: QimeiPBField[], num: number): QimeiPBField | undefined {
    return fields.find(f => f.num === num);
}

// ---------------------------------------------------------------------------
// qimei36 校验与规范化
// ---------------------------------------------------------------------------

export function normalizeAppstoreQimei36(raw?: string): string {
    const s = (raw || '').trim().toLowerCase();
    if (!/^[0-9a-f]{36}$/.test(s)) {
        return '';
    }
    return s;
}

export function isLegacySharedAppstoreQimei36(q?: string): boolean {
    return (q || '').trim().toLowerCase() === LEGACY_SHARED_QIMEI36;
}

/**
 * 判断 qimei36 是否为 PC 端 cpt=1 渠道签发的 3000 型设备标识：
 * 36 位十六进制，第 25-28 位（offset 24..28）为 "3000"（PC），"1000" 为 Web/移动端。
 */
export function isPCAppstoreQimei36(q?: string): boolean {
    const s = normalizeAppstoreQimei36(q);
    if (s.length !== 36) {
        return false;
    }
    return s.slice(24, 28) === '3000';
}

export function resolveEnvAppstoreQimei36(env: NodeJS.ProcessEnv = process.env): string {
    const raw = (env[ENV_APPSTORE_QIMEI36] || '').trim();
    if (!raw) return '';
    const normalized = normalizeAppstoreQimei36(raw);
    if (!normalized || !isPCAppstoreQimei36(normalized)) {
        return '';
    }
    return normalized;
}

// ---------------------------------------------------------------------------
// 画像构造（按 guid 确定性生成：同账号重签画像稳定，服务端返回同一 qimei36）
// ---------------------------------------------------------------------------

class DeterministicRng {
    private state: bigint;

    constructor(seed: bigint) {
        this.state = BigInt.asUintN(64, seed);
    }

    nextU64(): bigint {
        this.state = BigInt.asUintN(64, this.state + 0x9e3779b97f4a7c15n);
        let z = this.state;
        z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
        z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
        return BigInt.asUintN(64, z ^ (z >> 31n));
    }

    intn(n: number): number {
        return Number(this.nextU64() % BigInt(n));
    }

    int63n(n: bigint): bigint {
        return (this.nextU64() & 0x7fffffffffffffffn) % n;
    }
}

function qimeiGuidSeed(guid: string): bigint {
    const sum = crypto
        .createHash('sha256')
        .update('yyb:qimei-profile:' + guid.toLowerCase(), 'utf8')
        .digest();
    return sum.readBigUInt64LE(0);
}

function qimeiRandHex(rng: DeterministicRng, nBytes: number): string {
    const buf = Buffer.alloc(nBytes);
    for (let i = 0; i < nBytes; i++) {
        buf[i] = rng.intn(256);
    }
    return buf.toString('hex');
}

function qimeiPick<T>(rng: DeterministicRng, pool: readonly T[]): T {
    return pool[rng.intn(pool.length)];
}

function qimeiUUID(rng: DeterministicRng, upper: boolean): string {
    const b = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) {
        b[i] = rng.intn(256);
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = b.toString('hex');
    const s = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    return upper ? s.toUpperCase() : s;
}

function formatChinaDateTime(unixSec: number): string {
    const d = new Date((unixSec + 8 * 3600) * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

interface QimeiCPUModel {
    brand: string;
    name: string;
    family: string;
    model: string;
    feature: string;
}

const QIMEI_CPU_POOL: readonly QimeiCPUModel[] = [
    { brand: 'Intel64 Family 6 Model 183 Stepping 1, GenuineIntel', name: '13th Gen Intel(R) Core(TM) i7-13700K', family: '6', model: 'b701', feature: 'BFEBFBFF000B0671' },
    { brand: 'Intel64 Family 6 Model 186 Stepping 3, GenuineIntel', name: '13th Gen Intel(R) Core(TM) i5-13400', family: '6', model: 'b903', feature: 'BFEBFBFF000B0671' },
    { brand: 'Intel64 Family 6 Model 158 Stepping 10, GenuineIntel', name: 'Intel(R) Core(TM) i7-9700 CPU @ 3.00GHz', family: '6', model: '9e0a', feature: 'BFEBFBFF000906EA' },
    { brand: 'Intel64 Family 6 Model 167 Stepping 1, GenuineIntel', name: '11th Gen Intel(R) Core(TM) i5-11400F', family: '6', model: 'a701', feature: 'BFEBFBFF000A0671' },
    { brand: 'AMD64 Family 25 Model 33 Stepping 2, AuthenticAMD', name: 'AMD Ryzen 5 5600X 6-Core Processor', family: '25', model: '2102', feature: '178BFBFF00A20F10' },
    { brand: 'AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD', name: 'AMD Ryzen 7 5700X 8-Core Processor', family: '25', model: '5000', feature: '178BFBFF00A20F10' },
];

const QIMEI_MANUFACTURER_POOL = [
    'ASUS', 'ASUSTeK COMPUTER INC.', 'Gigabyte Technology Co., Ltd.',
    'Micro-Star International Co., Ltd.', 'ASRock', 'Colorful',
] as const;

const QIMEI_BOARD_POOL = [
    { vendor: 'ASUS', product: 'System Product Name' },
    { vendor: 'ASUSTeK COMPUTER INC.', product: 'PRIME B760M-A D4' },
    { vendor: 'Gigabyte Technology Co., Ltd.', product: 'B650M DS3H' },
    { vendor: 'Micro-Star International Co., Ltd.', product: 'PRO B760M-P DDR4' },
    { vendor: 'ASRock', product: 'B550M Steel Legend' },
] as const;

const QIMEI_BIOS_POOL = [
    { vendor: 'American Megatrends Inc.', version: '1836', date: '04/16/2026' },
    { vendor: 'American Megatrends Inc.', version: '3602', date: '09/07/2025' },
    { vendor: 'American Megatrends Inc.', version: '2423', date: '02/11/2026' },
    { vendor: 'Insyde Corp.', version: '1.13.0', date: '07/22/2025' },
] as const;

const QIMEI_OS_POOL = [
    'Windows Windows 10 Pro,level 10.0.26300',
    'Windows Windows 10 Home,level 10.0.19045',
    'Windows Windows 11 Pro,level 10.0.22631',
    'Windows Windows 11 Home,level 10.0.22000',
] as const;

const QIMEI_DISK_POOL = [
    { name: 'Samsung SSD 980 PRO 1TB', firmware: '5B2QGXA7' },
    { name: 'WDC WD10EZEX-08WN4A0', firmware: '01.01A01' },
    { name: 'KIOXIA EXCERIA NVMe SSD 512GB', firmware: 'AGHA4101' },
    { name: 'Kingston SA400S37240G', firmware: 'SBFK25D1' },
    { name: 'HFM001GD3JX016N', firmware: 'H5018B10' },
    { name: 'SanDisk SDSSDA-1T00', firmware: '411100RL' },
] as const;

const QIMEI_GPU_POOL = [
    { name: 'Intel(R) UHD Graphics 770', pci: 'PCI\\VEN_8086&DEV_A780&SUBSYS_88821043&REV_04' },
    { name: 'NVIDIA GeForce RTX 4060', pci: 'PCI\\VEN_10DE&DEV_2882&SUBSYS_40601849&REV_A1' },
    { name: 'AMD Radeon(TM) Graphics', pci: 'PCI\\VEN_1002&DEV_1638&SUBSYS_16381002&REV_C6' },
    { name: 'NVIDIA GeForce GTX 1660 SUPER', pci: 'PCI\\VEN_10DE&DEV_21C4&SUBSYS_37071458&REV_A1' },
] as const;

const QIMEI_RESOLUTION_POOL = ['2560x1440', '1920x1080', '3840x2160', '2560x1080'] as const;
const QIMEI_CHROME_POOL = ['159.0.8154.59', '131.0.6778.86', '138.0.7204.97'] as const;
const QIMEI_EDGE_POOL = ['159.0.4402.55', '131.0.2903.112', '138.0.3351.83'] as const;

const QIMEI_ADAPTER_POOL = [
    { name: 'Intel(R) Ethernet Controller I226-V', type: 6 },
    { name: 'Realtek PCIe GbE Family Controller', type: 6 },
    { name: 'Intel(R) Wi-Fi 6E AX211 160MHz', type: 71 },
    { name: 'Bluetooth Device (Personal Area Network)', type: 6 },
    { name: 'Tailscale Tunnel', type: 53 },
    { name: 'VMware Virtual Ethernet Adapter for VMnet1', type: 6 },
    { name: 'Microsoft Wi-Fi Direct Virtual Adapter', type: 71 },
] as const;

const QIMEI_HOSTNAMES = ['32652', 'DESKTOP-8F2K1QA', 'DESKTOP-J41LM7C', 'LAPTOP-VN08T3R'] as const;
const QIMEI_SERIAL_PLACEHOLDERS = [
    'System Serial Number', 'To be filled by O.E.M.', 'Default string',
] as const;

/**
 * 生成 cpt=1 注册明文 protobuf。画像字段由 guid 确定性生成（header 1.2 时间戳除外），
 * 同一账号重签时画像字节稳定。
 */
export function buildAppstoreQimeiProfile(guid: string, nowMs: number = Date.now()): Buffer {
    const normalizedGuid = guid.toLowerCase();
    const rng = new DeterministicRng(qimeiGuidSeed(normalizedGuid));

    const cpu = qimeiPick(rng, QIMEI_CPU_POOL);
    const board = qimeiPick(rng, QIMEI_BOARD_POOL);
    const bios = qimeiPick(rng, QIMEI_BIOS_POOL);
    const disk = qimeiPick(rng, QIMEI_DISK_POOL);
    const gpu = qimeiPick(rng, QIMEI_GPU_POOL);
    const osDesc = qimeiPick(rng, QIMEI_OS_POOL);
    const manufacturer = qimeiPick(rng, QIMEI_MANUFACTURER_POOL);
    const serial = qimeiPick(rng, QIMEI_SERIAL_PLACEHOLDERS);
    const resolution = qimeiPick(rng, QIMEI_RESOLUTION_POOL);

    // 首网卡 MAC（12 位十六进制），同时作为字段 20。
    const firstMAC = qimeiRandHex(rng, 6);
    const adapters: string[] = [];
    const primaryAdapterName = QIMEI_ADAPTER_POOL[rng.intn(2)].name;
    adapters.push(`${primaryAdapterName},6,${firstMAC}`);
    const nExtra = 2 + rng.intn(3);
    const used = new Set<string>([QIMEI_ADAPTER_POOL[rng.intn(2)].name]);
    for (let i = 0; i < nExtra; i++) {
        const a = qimeiPick(rng, QIMEI_ADAPTER_POOL);
        if (used.has(a.name)) continue;
        used.add(a.name);
        adapters.push(`${a.name},${a.type},${qimeiRandHex(rng, 6)}`);
    }

    // 事件日志摘要：id,timestamp;…（确定性时间戳，epoch 基准 2024 年起）。
    const baseSec = 1711956367;
    const evIds = [43, 19, 7024, 7040, 6005, 6006, 1074];
    const evs: string[] = [];
    const evCount = 4 + rng.intn(3);
    for (let i = 0; i < evCount; i++) {
        const id = evIds[rng.intn(evIds.length)];
        const sec = baseSec + rng.intn(90 * 24 * 3600);
        evs.push(`${id},${formatChinaDateTime(sec)}`);
    }

    // k1-k6 时间戳（确定性）。
    const ks: string[] = [];
    for (let i = 1; i <= 6; i++) {
        ks.push(`k${i}:${baseSec + rng.intn(30 * 24 * 3600)}`);
    }

    // 字段 50：浏览器/GPU 遥测 JSON（按键名排序，与真实抓包一致）。
    const fifty = {
        edgeid: qimeiRandHex(rng, 16).toUpperCase(),
        gpudn: gpu.name,
        gpupci: gpu.pci,
        ov: '5.1.4.3',
        war: resolution,
        wcv: qimeiPick(rng, QIMEI_CHROME_POOL),
        wdl: [45056, 65536, 24576][rng.intn(3)],
        wev: qimeiPick(rng, QIMEI_EDGE_POOL),
        wlr: resolution,
        wlt: 1,
        wmc: 1,
        wnp: [8, 16, 24][rng.intn(3)],
        wot: 0,
        wpr: resolution,
        wul: 'zh-CN',
    };
    const fiftyJSON = JSON.stringify(fifty);

    const physMem = ['17179869184', '34359738368', '68719476736'][rng.intn(3)];
    const diskBytes = ['500107862016', '1000204886016', '2000398934016'][rng.intn(3)];

    const installTime = formatChinaDateTime(baseSec + rng.intn(365 * 24 * 3600));
    const biosTime = formatChinaDateTime(baseSec + rng.intn(365 * 24 * 3600));

    const headerChunks: Buffer[] = [];
    qimeiAppendFieldVarint(headerChunks, 1, 1);
    qimeiAppendFieldString(headerChunks, 2, `${nowMs}${qimeiRandHex(rng, 8)}`);
    qimeiAppendFieldVarint(headerChunks, 3, 3);
    qimeiAppendFieldString(headerChunks, 4, QIMEI_APP_KEY);
    qimeiAppendFieldString(headerChunks, 5, '5.1.4.3');
    qimeiAppendFieldString(headerChunks, 6, '5.10.8300.6980');
    qimeiAppendFieldString(headerChunks, 7, osDesc);
    qimeiAppendFieldString(headerChunks, 8, 'To be filled by O.E.M.');
    qimeiAppendFieldString(headerChunks, 9, '');
    qimeiAppendFieldString(headerChunks, 10, normalizedGuid);
    qimeiAppendFieldString(headerChunks, 11, 'AndrowsStore.exe');
    qimeiAppendFieldString(headerChunks, 12, 'net_6');
    qimeiAppendFieldVarint(headerChunks, 13, 1);
    const header = Buffer.concat(headerChunks);

    const pad3 = (n: number) => String(n).padStart(3, '0');
    const pad5 = (n: number) => String(n).padStart(5, '0');
    const productId = `00${pad3(rng.intn(1000))}-${pad5(rng.intn(100000))}-${pad5(rng.intn(100000))}-AA${pad3(rng.intn(1000))}`;

    const pbChunks: Buffer[] = [];
    qimeiAppendFieldString(pbChunks, 1, qimeiPick(rng, QIMEI_HOSTNAMES));
    qimeiAppendFieldString(pbChunks, 2, 'C:\\Program Files\\Tencent\\Androws\\Application\\5.10.8300.6980\\AndrowsStore.exe');
    qimeiAppendFieldString(pbChunks, 3, '0');
    qimeiAppendFieldString(pbChunks, 4, qimeiRandHex(rng, 2).toUpperCase());
    qimeiAppendFieldString(pbChunks, 5, manufacturer);
    qimeiAppendFieldString(pbChunks, 6, 'AMD64');
    qimeiAppendFieldString(pbChunks, 7, cpu.brand);
    qimeiAppendFieldString(pbChunks, 8, cpu.family);
    qimeiAppendFieldString(pbChunks, 9, cpu.model);
    qimeiAppendFieldString(pbChunks, 10, installTime);
    qimeiAppendFieldString(pbChunks, 11, board.vendor);
    qimeiAppendFieldString(pbChunks, 12, board.product);
    qimeiAppendFieldString(pbChunks, 13, bios.vendor);
    qimeiAppendFieldString(pbChunks, 14, bios.version);
    qimeiAppendFieldString(pbChunks, 15, bios.date);
    qimeiAppendFieldString(pbChunks, 16, 'Chinese (Simplified) - US Keyboard;');
    qimeiAppendFieldString(pbChunks, 17, '中国标准时间');
    qimeiAppendFieldString(pbChunks, 18, physMem);
    qimeiAppendFieldString(pbChunks, 19, '140737488224256');
    qimeiAppendFieldString(pbChunks, 20, firstMAC);
    qimeiAppendFieldString(pbChunks, 21, `${qimeiRandHex(rng, 2)}_${qimeiRandHex(rng, 2)}_${qimeiRandHex(rng, 2)}_${qimeiRandHex(rng, 2)}.`);
    qimeiAppendFieldString(pbChunks, 22, disk.name);
    qimeiAppendFieldString(pbChunks, 23, disk.firmware);
    qimeiAppendFieldString(pbChunks, 24, cpu.name);
    qimeiAppendFieldString(pbChunks, 25, cpu.feature);
    qimeiAppendFieldString(pbChunks, 26, productId);
    qimeiAppendFieldString(pbChunks, 27, qimeiUUID(rng, false));
    qimeiAppendFieldString(pbChunks, 28, qimeiUUID(rng, true));
    qimeiAppendFieldString(pbChunks, 29, serial);
    qimeiAppendFieldString(pbChunks, 30, qimeiUUID(rng, true));
    qimeiAppendFieldString(pbChunks, 32, qimeiRandHex(rng, 16).toUpperCase());
    qimeiAppendFieldString(pbChunks, 33, qimeiUUID(rng, true));
    qimeiAppendFieldString(pbChunks, 34, qimeiUUID(rng, true));
    qimeiAppendFieldString(pbChunks, 35, biosTime);
    qimeiAppendFieldString(pbChunks, 36, evs.join(';') + ';');
    qimeiAppendFieldString(pbChunks, 38, '0');
    qimeiAppendFieldString(pbChunks, 40, '0');
    qimeiAppendFieldString(pbChunks, 41, diskBytes);
    qimeiAppendFieldString(pbChunks, 42, adapters.join(';') + ';');
    qimeiAppendFieldString(pbChunks, 43, 'NVMe ' + disk.name);
    qimeiAppendFieldString(pbChunks, 44, String(100000000000000000n + rng.int63n(89999999999999999n)));
    qimeiAppendFieldString(pbChunks, 45, ks.join(';') + ';');
    qimeiAppendFieldString(pbChunks, 48, `192.168.${rng.intn(32)}.${2 + rng.intn(250)}`);
    qimeiAppendFieldVarint(pbChunks, 49, 2);
    qimeiAppendFieldString(pbChunks, 50, fiftyJSON);
    qimeiAppendFieldString(pbChunks, 54, '{}');
    qimeiAppendFieldString(pbChunks, 55, '{}');
    const pb = Buffer.concat(pbChunks);

    const outChunks: Buffer[] = [];
    qimeiAppendFieldMessage(outChunks, 1, header);
    qimeiAppendFieldMessage(outChunks, 2, pb);
    return Buffer.concat(outChunks);
}

// ---------------------------------------------------------------------------
// 响应解析与签发编排
// ---------------------------------------------------------------------------

export function parseQimeiMintResponse(plain: Buffer): ParsedQimeiMintResponse {
    const fields = qimeiParseFields(plain);
    const f1 = qimeiFieldByNum(fields, 1);
    const f2 = qimeiFieldByNum(fields, 2);
    const f3 = qimeiFieldByNum(fields, 3);
    const qimei36 = f1 && f1.wire === 2 ? f1.bytes.toString('utf8') : '';
    const guidEcho = f2 && f2.wire === 2 ? f2.bytes.toString('utf8') : '';
    const token = f3 && f3.wire === 2 ? f3.bytes.toString('utf8') : '';
    if (!qimei36) {
        throw new Error('snowflake 响应缺少 qimei36 字段');
    }
    return { qimei36, guidEcho, token };
}

async function mintPCQimei36Once(
    guid: string,
    options: MintPCQimei36Options,
): Promise<AppstoreMintedQimei> {
    const profile = buildAppstoreQimeiProfile(guid, options.nowMs);
    const req = buildQimeiCpt1(profile, options);
    const { resp, plain } = await doQimeiCpt1(req, options);
    if (resp.code !== 0) {
        throw new Error(`snowflake 返回 code=${resp.code}`);
    }
    const parsed = parseQimeiMintResponse(plain);
    const q36 = parsed.qimei36.toLowerCase();
    if (!isPCAppstoreQimei36(q36)) {
        throw new Error(`snowflake 返回非 PC 型 qimei36: ${q36}`);
    }
    return { qimei36: q36, guid, token: parsed.token };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new Error('Aborted'));
            return;
        }
        const timer = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason ?? new Error('Aborted'));
        };
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

/**
 * 通过 snowflake cpt=1 为 guid 签发独立的真实 PC 型 qimei36。
 * 带重试与退避；画像按 guid 确定性生成，重签稳定返回同一枚 qimei36。
 */
export async function mintPCQimei36(
    guid: string,
    options: MintPCQimei36Options = {},
): Promise<AppstoreMintedQimei> {
    const normalizedGuid = (guid || '').trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(normalizedGuid)) {
        throw new Error(`签发 qimei36 需要 32 位十六进制设备 guid，实为 ${normalizedGuid.length} 位`);
    }
    const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    const retryBaseDelayMs = options.retryBaseDelayMs ?? 300;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (options.signal?.aborted) {
            throw options.signal.reason ?? new Error('Aborted');
        }
        try {
            return await mintPCQimei36Once(normalizedGuid, options);
        } catch (err) {
            lastErr = err;
            if (attempt < maxAttempts) {
                await sleep(attempt * retryBaseDelayMs, options.signal);
            }
        }
    }
    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`签发应用宝设备 qimei36 失败: ${msg}`);
}
