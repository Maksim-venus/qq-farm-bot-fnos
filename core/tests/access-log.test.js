const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'access-log-'));
process.env.DATA_DIR = tmpRoot;
process.env.QQ_FARM_DATA_DIR = tmpRoot;
process.env.FARM_DATA_DIR = tmpRoot;

const { getClientIp } = require('../dist/controllers/admin/middleware');
const {
    createAccessLogger,
    redactUrl,
    shouldLogAccess,
    appendAccessLog,
    getAccessLogPath,
} = require('../dist/controllers/admin/access-log');

function fakeReq(headers = {}, extra = {}) {
    return { headers, ip: '10.0.0.9', socket: { remoteAddress: '::ffff:10.0.0.9' }, method: 'GET', path: '/api/ping', url: '/api/ping', originalUrl: '/api/ping', ...extra };
}

function request(port, urlPath, headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
        req.end();
    });
}

function readLines(file) {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

test('getClientIp：X-Forwarded-For 单跳 / 多跳取首跳', () => {
    assert.equal(getClientIp(fakeReq({ 'x-forwarded-for': '203.0.113.7' })), '203.0.113.7');
    assert.equal(getClientIp(fakeReq({ 'x-forwarded-for': '203.0.113.7, 198.51.100.2, 10.0.0.1' })), '203.0.113.7');
    assert.equal(getClientIp(fakeReq({ 'x-forwarded-for': ' , 203.0.113.8' })), '203.0.113.8');
});

test('getClientIp：CF-Connecting-IP / X-Real-IP 优先，缺失时回退 req.ip', () => {
    assert.equal(getClientIp(fakeReq({ 'cf-connecting-ip': '203.0.113.10', 'x-real-ip': '203.0.113.11', 'x-forwarded-for': '203.0.113.12' })), '203.0.113.10');
    assert.equal(getClientIp(fakeReq({ 'x-real-ip': '203.0.113.11', 'x-forwarded-for': '203.0.113.12' })), '203.0.113.11');
    assert.equal(getClientIp(fakeReq({})), '10.0.0.9');
});

test('敏感 query 参数脱敏', () => {
    const out = redactUrl('/api/wx/callback?code=secret123&state=abc&Token=xyz&password=p&auth=a&api_key=k');
    assert.ok(!out.includes('secret123'));
    assert.ok(!out.includes('xyz'));
    assert.equal(out, '/api/wx/callback?code=[REDACTED]&state=abc&Token=[REDACTED]&password=[REDACTED]&auth=[REDACTED]&api_key=[REDACTED]');
    assert.equal(redactUrl('/api/ping'), '/api/ping');
    assert.equal(redactUrl('/api/list?page=2'), '/api/list?page=2');
});

test('静态资源与 Socket.IO 不记录，/api 与页面入口记录', () => {
    const mk = (p, method = 'GET') => ({ method, path: p, url: p });
    assert.equal(shouldLogAccess(mk('/api/accounts')), true);
    assert.equal(shouldLogAccess(mk('/api/wx/callback?code=x')), true);
    assert.equal(shouldLogAccess(mk('/')), true);
    assert.equal(shouldLogAccess(mk('/login')), true);
    assert.equal(shouldLogAccess(mk('/assets/index-abc.js')), false);
    assert.equal(shouldLogAccess(mk('/game-config/seed.png')), false);
    assert.equal(shouldLogAccess(mk('/favicon.ico')), false);
    assert.equal(shouldLogAccess(mk('/socket.io/?EIO=4')), false);
    assert.equal(shouldLogAccess(mk('/api/accounts', 'OPTIONS')), false);
});

test('写入 data/logs/access.log：记录真实 IP、xff、remote、脱敏路径', async () => {
    const app = express();
    app.set('trust proxy', true);
    app.use(createAccessLogger());
    app.get('/api/ping', (_req, res) => res.json({ ok: true }));
    app.get('/api/wx/callback', (_req, res) => res.status(302).end());
    app.get('/assets/app.js', (_req, res) => res.end('x'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const port = server.address().port;
    try {
        assert.equal(await request(port, '/api/ping', { 'x-forwarded-for': '203.0.113.7, 198.51.100.2', 'user-agent': 'UA-Test' }), 200);
        assert.equal(await request(port, '/api/wx/callback?code=secret123&state=s', { 'cf-connecting-ip': '203.0.113.20' }), 302);
        assert.equal(await request(port, '/api/ping'), 200);
        await request(port, '/assets/app.js');
        await new Promise(r => setTimeout(r, 50));
    } finally {
        server.close();
    }
    const file = getAccessLogPath();
    assert.equal(file, path.join(tmpRoot, 'logs', 'access.log'));
    const lines = readLines(file);
    assert.equal(lines.length, 3);
    assert.equal(lines[0].ip, '203.0.113.7');
    assert.equal(lines[0].xff, '203.0.113.7, 198.51.100.2');
    assert.equal(lines[0].remote, '127.0.0.1');
    assert.equal(lines[0].user, '-');
    assert.equal(lines[0].method, 'GET');
    assert.equal(lines[0].path, '/api/ping');
    assert.equal(lines[0].status, 200);
    assert.equal(typeof lines[0].ms, 'number');
    assert.equal(lines[0].ua, 'UA-Test');
    assert.match(lines[0].ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
    assert.equal(lines[1].ip, '203.0.113.20');
    assert.equal(lines[1].status, 302);
    assert.ok(!lines[1].path.includes('secret123'));
    assert.equal(lines[1].path, '/api/wx/callback?code=[REDACTED]&state=s');
    assert.equal(lines[2].ip, '127.0.0.1');
    assert.equal(lines[2].xff, undefined);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('secret123'));
});

test('超过大小上限时轮转 access.log.1 ~ access.log.3', () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'rot-'));
    const file = path.join(dir, 'access.log');
    const opts = { file, maxBytes: 100, keep: 3 };
    for (let i = 0; i < 40; i++) appendAccessLog(JSON.stringify({ i, pad: 'x'.repeat(30) }), opts);
    assert.ok(fs.existsSync(file));
    assert.ok(fs.existsSync(`${file}.1`));
    assert.ok(fs.existsSync(`${file}.2`));
    assert.ok(fs.existsSync(`${file}.3`));
    assert.equal(fs.existsSync(`${file}.4`), false);
    for (const f of [file, `${file}.1`, `${file}.2`, `${file}.3`]) {
        assert.ok(fs.statSync(f).size <= 100 + 80, f);
    }
    // 最新一条在 access.log
    const cur = readLines(file);
    assert.equal(cur[cur.length - 1].i, 39);
});

test('写文件失败时静默忽略', () => {
    const blocker = path.join(tmpRoot, 'blocker');
    fs.writeFileSync(blocker, 'x');
    assert.doesNotThrow(() => appendAccessLog('{}', { file: path.join(blocker, 'logs', 'access.log') }));
});

test.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});
