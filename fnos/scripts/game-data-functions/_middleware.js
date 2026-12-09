// qq-farm-bot-fnos 云端数据站鉴权（2026-12-09）：所有路径都必须带凭据，防止被人刷流量。
//   - 飞牛程序：Authorization: Bearer <FPK_TOKEN> 或 X-Farm-Token: <FPK_TOKEN>
//   - 浏览器：HTTP Basic（用户名 BASIC_USER、密码 BASIC_PASS，两者都必须配置，否则 Basic 登录关闭）
// 密钥只放在 Cloudflare Pages 的环境变量（secret）里：FPK_TOKEN、BASIC_USER、BASIC_PASS，不进仓库。
// 中间件只做常数时间比较，不做任何耗时工作；授权通过的响应一律 private，禁止共享缓存。

const encoder = new TextEncoder();

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

// 先各自取 SHA-256 再逐字节异或比较：长度固定、耗时与内容无关。
async function safeEqual(a, b) {
  const [da, db] = await Promise.all([digest(String(a)), digest(String(b))]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

function parseBasic(header) {
  const m = /^Basic\s+([A-Za-z0-9+/=_-]+)$/i.exec(header || '');
  if (!m) return null;
  try {
    const bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
    const text = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const i = text.indexOf(':');
    return i < 0 ? null : { user: text.slice(0, i), pass: text.slice(i + 1) };
  } catch {
    return null;
  }
}

function unauthorized() {
  return new Response('Unauthorized', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="qq-farm-bot-fnos", charset="UTF-8"',
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

async function isAuthorized(request, env) {
  const token = String(env.FPK_TOKEN || '');
  const pass = String(env.BASIC_PASS || '');
  const user = String(env.BASIC_USER || '');
  const auth = request.headers.get('Authorization') || '';

  if (token) {
    const bearer = /^Bearer\s+(.+)$/i.exec(auth);
    const candidates = [bearer ? bearer[1].trim() : '', request.headers.get('X-Farm-Token') || ''];
    for (const c of candidates) {
      if (c && (await safeEqual(c, token))) return true;
    }
  }
  if (user && pass) {
    const basic = parseBasic(auth);
    if (basic) {
      // 两项都比较完再判断，避免因用户名错误提前返回。
      const okUser = await safeEqual(basic.user, user);
      const okPass = await safeEqual(basic.pass, pass);
      if (okUser && okPass) return true;
    }
  }
  return false;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return unauthorized();
  if (!(await isAuthorized(request, env))) return unauthorized();

  const response = await context.next();
  const out = new Response(response.body, response);
  const cc = out.headers.get('Cache-Control') || 'no-cache';
  if (!/\b(private|no-store)\b/i.test(cc)) {
    // 把 public 换成 private（保留 max-age 等），授权内容不进共享缓存。
    const rest = cc.split(',').map((x) => x.trim()).filter((x) => x && !/^public$/i.test(x));
    out.headers.set('Cache-Control', ['private', ...rest].join(', '));
  }
  out.headers.delete('Access-Control-Allow-Origin'); // Pages 对静态资源默认带 ACAO: *，授权内容不开放跨域
  out.headers.append('Vary', 'Authorization');
  out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return out;
}
