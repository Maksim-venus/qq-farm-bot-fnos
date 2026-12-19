import crypto from 'node:crypto';

// Independent qimei cpt=1 (/ola/v2) registration client.
// Ported from YYB-Go-Enhanced v0.3.26 (qimei_mint.go).
//
// Protocol recovered from qimei.dll 5.1.4.3 + native capture (2026-12-19):
//   ky  = base64(RSA_PKCS1v15(l2key||l2iv))
//   pms = base64(AES_CBC(0300000001 || AES_CBC(profile, L1_KEY, L1_IV), l2key, l2iv))
//   sn  = 4c438510 || M[4] || C[5] || BE32(X) || final || 8 zero bytes
//   M   = MD5(cpt||ky||pms||tm||nn)
//   C   = M XOR ChaCha20(key=LE32(X)+28 zero bytes, nonce=LE64(0x65a4e57fef44a2a3), ctr=0)
//   tail8  = 28 C[5] 47 2b M[4] 2c 4c 4b
//   second = M[0:4] || X>>24 || 000000 || C[1:5] || 78563412
//   final  = MD5(PREFIX||tail8) XOR (tail8||tail8) XOR second

export const QIMEI_PUB_KEY_B64 =
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApLEpcsiHA/PE4MKl7WS7r11RijhytmEQH8jaY3nKhvq/KC29yEpJVAu+/' +
    'asRp9mpoxCAiaTxJynVZMw5amwe24ff0Eau/MLCcfG9jFq8fp0LJwXmKtJuwha2hVr6zhW1+Q1h8f3T9hu+QMZTRxqQnIY1mjqDY1/' +
    'ARAK2hMzS+uoB+COosppWgFxOcQhzkjcM7Oa0RO+rSaatWsgBrKspVEXFMYfHS+awD8qGXZyyOVaiDNvXgLfPecJerKCOFdujwR3isg' +
    'tEEe8yyRryUm1FZgdIi8e+t23Lp0XDDB6LCox7DWLKmRjQ5K/5R7+HmSwNLANkw6yTUuLtYcoMY2nOUwIDAQAB';

export const QIMEI_APP_KEY = '0WIN0GIA035UNMF7';
export const QIMEI_UA = 'Mozilla/5.0 (Windows NT 6.1; Win64; x64; rv:89.0) Gecko/20100101 Firefox/89.0';
export const QIMEI_URL = 'https://snowflake.qq.com/ola/v2';

export const QIMEI_L1_KEY = Buffer.from([
    0xFF, 0x80, 0x20, 0x03, 0xF6, 0x7F, 0x55, 0xBE,
    0x8B, 0x53, 0x5A, 0x97, 0xB0, 0x1B, 0x45, 0x9D,
]);
export const QIMEI_L1_IV = Buffer.from([
    0xB8, 0x22, 0x19, 0x69, 0xC2, 0x7A, 0x80, 0x19,
    0xD5, 0x33, 0xB1, 0x39, 0xAD, 0xE7, 0x1B, 0xCC,
]);
export const QIMEI_SN_SALT = Buffer.from([
    0xB4, 0x35, 0xB4, 0x06, 0x9B, 0x69, 0xAD, 0x11,
    0xED, 0x30, 0x96, 0x51, 0xF7, 0xDB, 0xFA, 0x2D,
]);
// LE64(0x65a4e57fef44a2a3)
export const QIMEI_NONCE = Buffer.from([0xa3, 0xa2, 0x44, 0xef, 0x7f, 0xe5, 0xa4, 0x65]);

const AES_BLOCK_SIZE = 16;
const CHACHA_CONST = Buffer.from('expand 32-byte k', 'ascii');

export interface QimeiCpt1Body {
    cpt: string;
    ext: string;
    ky: string;
    nn: string;
    pms: string;
    sn: string;
    tm: string;
}

export interface QimeiMintRequest {
    body: QimeiCpt1Body;
    l2Key: Buffer;
    l2IV: Buffer;
}

export interface QimeiResp {
    code: number;
    data: string;
}

export interface BuildQimeiCpt1Options {
    serverPubKeyB64?: string;
    nowMs?: number;
}

export interface DoQimeiCpt1Options {
    url?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
}

export function qimeiPKCS7(data: Buffer): Buffer {
    const pad = AES_BLOCK_SIZE - (data.length % AES_BLOCK_SIZE);
    return Buffer.concat([data, Buffer.alloc(pad, pad)]);
}

export function qimeiUnPKCS7(data: Buffer): Buffer {
    if (data.length === 0 || data.length % AES_BLOCK_SIZE !== 0) {
        return data;
    }
    const pad = data[data.length - 1];
    if (pad < 1 || pad > AES_BLOCK_SIZE || pad > data.length) {
        return data;
    }
    for (let i = data.length - pad; i < data.length; i++) {
        if (data[i] !== pad) {
            return data;
        }
    }
    return data.subarray(0, data.length - pad);
}

export function qimeiAESEnc(data: Buffer, key: Buffer, iv: Buffer): Buffer {
    const plain = qimeiPKCS7(data);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plain), cipher.final()]);
}

export function qimeiAESDec(data: Buffer, key: Buffer, iv: Buffer): Buffer {
    if (data.length === 0 || data.length % AES_BLOCK_SIZE !== 0) {
        throw new Error('ciphertext not aligned');
    }
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    decipher.setAutoPadding(false);
    const out = Buffer.concat([decipher.update(data), decipher.final()]);
    return qimeiUnPKCS7(out);
}

function rotl32(v: number, n: number): number {
    return (((v << n) | (v >>> (32 - n))) >>> 0);
}

/**
 * Original ChaCha20 block function with a 64-bit nonce and 64-bit counter
 * (state layout used by qimei.dll).
 */
export function qimeiChaChaBlock(key: Buffer, nonce: Buffer, counter: bigint | number = 0): Buffer {
    const st = new Uint32Array(16);
    for (let i = 0; i < 4; i++) {
        st[i] = CHACHA_CONST.readUInt32LE(4 * i);
    }
    for (let i = 0; i < 8; i++) {
        st[4 + i] = key.readUInt32LE(4 * i);
    }
    const ctr = BigInt(counter);
    st[12] = Number(ctr & 0xffffffffn) >>> 0;
    st[13] = Number((ctr >> 32n) & 0xffffffffn) >>> 0;
    st[14] = nonce.readUInt32LE(0);
    st[15] = nonce.readUInt32LE(4);

    const x = new Uint32Array(st);
    const qr = (a: number, b: number, c: number, d: number): void => {
        x[a] = (x[a] + x[b]) >>> 0;
        x[d] = rotl32((x[d] ^ x[a]) >>> 0, 16);
        x[c] = (x[c] + x[d]) >>> 0;
        x[b] = rotl32((x[b] ^ x[c]) >>> 0, 12);
        x[a] = (x[a] + x[b]) >>> 0;
        x[d] = rotl32((x[d] ^ x[a]) >>> 0, 8);
        x[c] = (x[c] + x[d]) >>> 0;
        x[b] = rotl32((x[b] ^ x[c]) >>> 0, 7);
    };

    for (let i = 0; i < 10; i++) {
        qr(0, 4, 8, 12);
        qr(1, 5, 9, 13);
        qr(2, 6, 10, 14);
        qr(3, 7, 11, 15);
        qr(0, 5, 10, 15);
        qr(1, 6, 11, 12);
        qr(2, 7, 8, 13);
        qr(3, 4, 9, 14);
    }

    const out = Buffer.alloc(64);
    for (let i = 0; i < 16; i++) {
        out.writeUInt32LE((x[i] + st[i]) >>> 0, 4 * i);
    }
    return out;
}

/**
 * Builds the 34-byte sn (68 hex chars). X is the microsecond value;
 * pass 0 to derive a random one consistent with tm.
 */
export function makeQimeiSN(
    cpt: string,
    ky: string,
    pms: string,
    tm: string,
    nn: string,
    X = 0,
): string {
    const M = crypto.createHash('md5').update(cpt + ky + pms + tm + nn, 'utf8').digest();
    let xVal = X >>> 0;
    if (xVal === 0) {
        const b = crypto.randomBytes(1)[0];
        // X // 1000 must equal tm % 1000 (server cross-checks the microsecond field)
        const parsed = Number.parseInt(tm, 10);
        const tmMs = Number.isFinite(parsed) ? parsed : Date.now();
        xVal = (((tmMs % 1000) * 1000) + (b % 1000)) >>> 0;
    }

    const key = Buffer.alloc(32);
    key.writeUInt32LE(xVal, 0);
    const ks = qimeiChaChaBlock(key, QIMEI_NONCE, 0);

    const C = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) {
        C[i] = M[i] ^ ks[i];
    }

    const tail8 = Buffer.from([0x28, C[5], 0x47, 0x2b, M[4], 0x2c, 0x4c, 0x4b]);
    const second = Buffer.concat([
        M.subarray(0, 4),
        Buffer.from([(xVal >>> 24) & 0xff, 0, 0, 0]),
        C.subarray(1, 5),
        Buffer.from([0x78, 0x56, 0x34, 0x12]),
    ]);
    const t = crypto.createHash('md5').update(Buffer.concat([QIMEI_SN_SALT, tail8])).digest();

    const finalBytes = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) {
        finalBytes[i] = t[i] ^ tail8[i % 8] ^ second[i];
    }

    const xb = Buffer.alloc(4);
    xb.writeUInt32BE(xVal, 0);

    const sn = Buffer.concat([
        Buffer.from([0x4c, 0x43, 0x85, 0x10, M[4], C[5]]),
        xb,
        finalBytes,
        Buffer.alloc(8),
    ]);
    return sn.toString('hex');
}

export function buildQimeiCpt1(
    profile: Buffer,
    options: BuildQimeiCpt1Options = {},
): QimeiMintRequest {
    const pubKeyB64 = options.serverPubKeyB64 || QIMEI_PUB_KEY_B64;
    const der = Buffer.from(pubKeyB64, 'base64');
    const pubKey = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (pubKey.asymmetricKeyType !== 'rsa') {
        throw new Error('not an RSA public key');
    }

    const l2Key = crypto.randomBytes(16);
    const l2IV = crypto.randomBytes(16);
    const secret = Buffer.concat([l2Key, l2IV]);
    const kyBytes = crypto.publicEncrypt(
        { key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        secret,
    );
    const ky = kyBytes.toString('base64');

    const l1 = qimeiAESEnc(profile, QIMEI_L1_KEY, QIMEI_L1_IV);
    const layer1 = Buffer.concat([Buffer.from([0x03, 0x00, 0x00, 0x00, 0x01]), l1]);
    const l2 = qimeiAESEnc(layer1, l2Key, l2IV);
    const pms = l2.toString('base64');

    const tm = String(options.nowMs ?? Date.now());
    const nn = crypto.randomBytes(8).toString('hex');
    const ext = JSON.stringify({ app_key: QIMEI_APP_KEY });
    const sn = makeQimeiSN('1', ky, pms, tm, nn, 0);

    return {
        body: { cpt: '1', ext, ky, nn, pms, sn, tm },
        l2Key,
        l2IV,
    };
}

export async function doQimeiCpt1(
    req: QimeiMintRequest,
    options: DoQimeiCpt1Options = {},
): Promise<{ resp: QimeiResp; plain: Buffer }> {
    const url = options.url || QIMEI_URL;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const fetchFn = options.fetchImpl ?? fetch;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    if (options.signal) {
        if (options.signal.aborted) {
            controller.abort();
        } else {
            options.signal.addEventListener('abort', onAbort, { once: true });
        }
    }

    try {
        const response = await fetchFn(url, {
            method: 'POST',
            body: JSON.stringify(req.body),
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': QIMEI_UA,
                Connection: 'Keep-Alive',
                'Cache-Control': 'no-cache',
            },
            signal: controller.signal,
        });
        const raw = Buffer.from(await response.arrayBuffer());
        let out: QimeiResp;
        try {
            out = JSON.parse(raw.toString('utf8')) as QimeiResp;
        } catch {
            throw new Error(`http ${response.status}: ${raw.toString('utf8').trim()}`);
        }
        if (!out || typeof out.code !== 'number') {
            throw new Error(`http ${response.status}: invalid snowflake response`);
        }
        if (!out.data) {
            return { resp: out, plain: Buffer.alloc(0) };
        }
        const ct = Buffer.from(out.data, 'base64');
        const plain = qimeiAESDec(ct, req.l2Key, req.l2IV);
        return { resp: out, plain };
    } finally {
        clearTimeout(timer);
        if (options.signal) {
            options.signal.removeEventListener('abort', onAbort);
        }
    }
}
