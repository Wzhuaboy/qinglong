#!/usr/bin/env node
// cron: 5 * * * *
/**
 * 轻客 APP 大厅/红包页 浏览领红包（青龙 Node 脚本，函数式，无第三方依赖）
 *
 * 合并说明：
 *   - 保留旧脚本的手机号#密码多账号登录、代理、推送、401 自动重登
 *   - 接口链路按最新抓包（2026-11-10 20:44）重写：
 *       GET  /api/user/hall/projects                      大厅文章列表（带 snapshotToken 翻页）
 *       GET  /api/user/post-red-packets/feed              红包专区列表
 *       GET  /api/user/post-red-packets/{id}/detail       红包详情（权威状态）
 *       GET  /api/user/hall/projects/{contentId}          打开文章
 *       POST /api/user/hall/projects/{contentId}/detail-view
 *       POST /api/user/post-red-packets/{id}/view-sessions            → remainingSeconds(10)
 *       POST /api/user/post-red-packets/{id}/view-sessions/heartbeat  → eligibleDisplay
 *       POST /api/user/post-red-packets/{id}/claim
 *
 * 环境变量：
 *   QINGKE_ACCOUNTS        手机号#密码，多行或 & 分隔，例如：
 *                          13358981037#goodbye123&13900001111#pass456
 *   QINGKE_TOKEN           可选。抓包里的 Bearer token（仅单账号，token 模式免登录）
 *   QINGKE_DEVICE_ID       可选。设备 ID，默认按手机号生成固定值
 *   QINGKE_SESSION_SECONDS 可选。浏览停留秒数，默认 10（抓包实测服务端要求 10s）
 *   QINGKE_LIST_PAGES      可选。大厅翻页数，默认 3
 *   QINGKE_BASE_URL        可选。默认 https://qingke.junfengkeji.top
 *   QINGKE_APP_VERSION     可选。默认 3.0.0
 *   QINGKE_DRY_RUN         可选。1 = 只探测不领取
 *   QINGKE_MAX_CLAIM       已移除：页面有几个红包文章就领几个
 */

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const tls = require('tls');

const BASE_URL = (process.env.QINGKE_BASE_URL || 'https://qingke.junfengkeji.top').replace(/\/+$/, '');
const APP_VERSION = (process.env.QINGKE_APP_VERSION || '3.0.0').trim();
const APP_CODE = (process.env.QINGKE_APP_CODE || 'root').trim();
const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; M2007J17C Build/QKQ1.200628.002; wv) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/87.0.4280.101 ' +
  'Mobile Safari/537.36 uni-app (Immersed/33.090908) Html5Plus/1.0';

function log(msg) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  console.log(`[${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}] ${msg}`);
}

const nowMs = () => Date.now();

function randStr(n = 10) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

// 抓包里的格式：前缀-13位毫秒时间戳-随机串
const genKey = (prefix, n = 10) => `${prefix}-${nowMs()}-${randStr(n)}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randSleep = (min, max) => sleep(min + Math.floor(Math.random() * (max - min + 1)));
const maskPhone = (p) => (p && p.length >= 7 ? `${p.slice(0, 3)}****${p.slice(-4)}` : p || '-');

/* ---------------- 代理 / HTTPS 请求 ---------------- */

function getProxy() {
  const raw =
    process.env.HTTPS_PROXY || process.env.https_proxy ||
    process.env.ALL_PROXY || process.env.all_proxy || '';
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch (e) {
    return null;
  }
}

function bypassProxy(host) {
  const raw = process.env.NO_PROXY || process.env.no_proxy || '';
  if (!raw) return false;
  const h = host.toLowerCase();
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry === '*') return true;
      const e = entry.replace(/^\./, '');
      return h === e || h.endsWith(`.${e}`);
    });
}

function createProxyTunnel(proxy, host, port, timeout) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `${host}:${port}` };
    if (proxy.username) {
      const auth = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
    }
    const req = http.request(
      { host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: `${host}:${port}`, headers, timeout }
    );
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`proxy CONNECT ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: host }, () => resolve(tlsSocket));
      tlsSocket.once('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('proxy timeout')));
    req.on('error', reject);
    req.end();
  });
}

// 返回 {code, message, data, _status}，网络异常也返回对象而不是抛错
async function httpsRequest(method, url, { headers = {}, body = null, timeout = 25000 } = {}) {
  const u = new URL(url);
  const port = Number(u.port) || 443;
  const proxy = getProxy();
  let tunnelSocket = null;
  if (proxy && !bypassProxy(u.hostname)) {
    try {
      tunnelSocket = await createProxyTunnel(proxy, u.hostname, port, timeout);
    } catch (e) {
      return { code: 'proxy_error', message: `代理连接失败: ${e.message}`, _status: 0 };
    }
  }

  return new Promise((resolve) => {
    const opts = {
      method,
      hostname: u.hostname,
      port,
      path: u.pathname + u.search,
      headers,
      timeout,
    };
    if (tunnelSocket) {
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => tunnelSocket;
      opts.agent = agent;
    }
    const req = https.request(opts, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        raw += c;
      });
      res.on('end', () => {
        let data;
        try {
          data = JSON.parse(raw);
        } catch (e) {
          data = { code: 'invalid_response', message: raw.slice(0, 200) };
        }
        if (!data || typeof data !== 'object') data = { code: 'invalid_response', message: String(data) };
        data._status = res.statusCode;
        resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ code: 'network_error', message: e.message, _status: 0 }));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/* ---------------- 配置 / 账号 ---------------- */

function loadConfig() {
  const num = (v, def) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : def;
  };
  return {
    // 抓包实测：view-sessions 返回 remainingSeconds=10，服务端要求停留满 10s
    sessionSeconds: num(process.env.QINGKE_SESSION_SECONDS, 10),
    listPages: num(process.env.QINGKE_LIST_PAGES, 3),
    deviceId: (process.env.QINGKE_DEVICE_ID || '').trim(),
    dryRun: String(process.env.QINGKE_DRY_RUN || '') === '1',
  };
}

function parseAccounts() {
  const accounts = [];
  const raw = (process.env.QINGKE_ACCOUNTS || '').trim();
  if (!raw) return accounts;
  raw
    .replace(/&/g, '\n')
    .split(/\r?\n/)
    .forEach((line) => {
      const t = line.trim();
      if (!t) return;
      const idx = t.indexOf('#');
      if (idx <= 0) return;
      const phone = t.slice(0, idx).trim();
      const password = t.slice(idx + 1).trim();
      if (phone && password) accounts.push({ phone, password });
    });
  return accounts;
}

function defaultDeviceId(phone) {
  const md5 = crypto.createHash('md5').update(phone).digest('hex');
  const digits = (md5.replace(/\D/g, '') + '0000000000000').slice(0, 13);
  return `platform-${digits}-${md5.slice(0, 10)}`;
}

function createAccount(phone, password, deviceId, token) {
  return {
    phone: phone || '',
    password: password || '',
    deviceId: deviceId || (phone ? defaultDeviceId(phone) : `platform-${nowMs()}-${randStr(9)}`),
    token: token || null,
    isTokenMode: !!token && !password,
    name: phone ? maskPhone(phone) : 'token',
  };
}

// 解析 JWT payload，用于展示账号/有效期（抓包 token 只有 1 小时）
function decodeJwt(token) {
  try {
    const b64 = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

/* ---------------- 接口封装 ---------------- */

function buildHeaders(acc, auth = true) {
  const h = {
    'X-Qingke-Session-Version': '2',
    'X-Device-Id': acc.deviceId,
    'X-Qingke-App-Code': APP_CODE,
    'X-App-Version': APP_VERSION,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Accept-Encoding': 'identity',
    Origin: BASE_URL,
    Referer: `${BASE_URL}/`,
    'user-agent': USER_AGENT,
  };
  if (auth && acc.token) h.Authorization = `Bearer ${acc.token}`;
  return h;
}

async function request(acc, method, path, { body = null, params = null, auth = true } = {}) {
  let url = BASE_URL + path;
  if (params) {
    const qs = new URLSearchParams(params).toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const headers = buildHeaders(acc, auth);
  if (body) headers['Content-Length'] = Buffer.byteLength(JSON.stringify(body));
  return httpsRequest(method, url, { headers, body, timeout: 25000 });
}

// 401 时自动重登（token 模式无法重登，直接报错）
async function api(acc, method, path, options = {}) {
  let res = await request(acc, method, path, options);
  if (options.auth !== false && res._status === 401) {
    if (acc.isTokenMode || !acc.password) {
      throw new Error('登录态失效（401）：当前是 token 模式，请重新抓包更新 QINGKE_TOKEN');
    }
    log('登录态失效，重新登录');
    await login(acc);
    res = await request(acc, method, path, options);
  }
  return res;
}

async function login(acc) {
  const res = await request(acc, 'POST', '/api/user/login', {
    body: { phone: acc.phone, password: acc.password },
    auth: false,
  });
  if (res.code !== 'SUCCESS') {
    const extra =
      res.code === 'invalid_response' || res._status === 404 || res._status === 405
        ? '（登录接口可能已改版，可改用 QINGKE_TOKEN 模式，从抓包里取 Authorization）'
        : '';
    throw new Error(`登录失败: ${res.code} ${res.message || ''}${extra}`);
  }
  const data = res.data || {};
  acc.token = data.accessToken || data.token;
  if (!acc.token) throw new Error('登录成功但未返回 token');
  const user = data.userInfo || {};
  log(`登录成功，用户 ${user.userCode || '-'}（${maskPhone(acc.phone)}）`);
}

async function ensureLogin(acc) {
  if (acc.token) {
    log(`使用环境变量里的 token（${acc.name}）`);
    return;
  }
  await login(acc);
}

/* ---------------- 红包来源 ---------------- */

// 大厅卡片：红包领完后 hasRedPacket=false、redPacketStatus=completed，redPacketId 仍保留
// 所以这里只做宽松预过滤，最终以 detail 为准
function isHallRedPacket(item) {
  if (!item || !item.redPacketId) return false;
  if (item.hasRedPacket === false) return false;
  const st = String(item.redPacketStatus || '').toLowerCase();
  if (st && ['completed', 'expired', 'ended', 'cancelled', 'closed'].includes(st)) return false;
  return true;
}

function normalize(item, from) {
  const packetId = String(item.redPacketId || item.packetId || '');
  if (!packetId) return null;
  return {
    packetId,
    contentId: item.projectId ? String(item.projectId) : item.contentId ? String(item.contentId) : '',
    title: String(item.title || '').slice(0, 40),
    from,
  };
}

// 大厅列表，第 2 页起需要首页返回的 snapshotToken
async function hallPackets(acc, pages) {
  const out = [];
  const seen = new Set();
  let snapshotToken = '';
  for (let page = 1; page <= pages; page++) {
    const params = { page, pageSize: 20, sortMode: 'all' };
    if (page > 1 && snapshotToken) params.snapshotToken = snapshotToken;
    const res = await api(acc, 'GET', '/api/user/hall/projects', { params });
    if (res.code !== 'SUCCESS') {
      log(`大厅第 ${page} 页查询失败：${res.code} ${res.message || ''}`);
      break;
    }
    const d = res.data || {};
    snapshotToken = d.snapshotToken || snapshotToken;
    const items = d.items || [];
    for (const it of items) {
      if (!isHallRedPacket(it)) continue;
      const p = normalize(it, `大厅P${page}`);
      if (!p || seen.has(p.packetId)) continue;
      seen.add(p.packetId);
      out.push(p);
    }
    if (!d.hasMore) break;
    await randSleep(600, 1400);
  }
  return out;
}

// 红包专区：直接给 packetId + contentId，是最稳的来源
async function feedPackets(acc) {
  const out = [];
  const seen = new Set();
  let cursor = '';
  for (let round = 0; round < 3; round++) {
    const params = { pageSize: 20 };
    if (cursor) params.cursor = cursor;
    const res = await api(acc, 'GET', '/api/user/post-red-packets/feed', { params });
    if (res.code !== 'SUCCESS') {
      log(`红包专区查询失败：${res.code} ${res.message || ''}`);
      break;
    }
    const d = res.data || {};
    for (const it of d.items || []) {
      const p = normalize(it, '红包专区');
      if (!p || seen.has(p.packetId)) continue;
      seen.add(p.packetId);
      out.push(p);
    }
    if (!d.hasMore || !d.nextCursor) break;
    cursor = d.nextCursor;
    await randSleep(600, 1200);
  }
  return out;
}

// 两个来源合并去重，大厅打头（更贴近用户实际操作路径）
async function collectPackets(acc, cfg) {
  const merged = new Map();
  let hallCount = 0;
  for (const p of await hallPackets(acc, cfg.listPages)) {
    merged.set(p.packetId, p);
    hallCount++;
  }
  for (const p of await feedPackets(acc)) {
    if (!merged.has(p.packetId)) merged.set(p.packetId, p);
  }
  const list = [...merged.values()];
  log(`大厅红包 ${hallCount} 个，合并去重后共 ${list.length} 个红包文章`);
  return list;
}

/* ---------------- 单个红包 ---------------- */

async function openArticle(acc, contentId) {
  if (!contentId) return;
  await api(acc, 'GET', `/api/user/hall/projects/${contentId}`, { params: { sourceSortMode: 'all' } });
  await api(acc, 'POST', `/api/user/hall/projects/${contentId}/detail-view`, {
    body: { sourceSortMode: 'all', viewToken: genKey('hall-detail-view', 11) },
  });
}

// 累计浏览满 sessionSeconds 秒，等到 eligibleDisplay / remainingSeconds<=0
async function browseSession(acc, packetId, cfg) {
  const sessionNo = genKey('post-red-packet-view');
  const sess = await api(acc, 'POST', `/api/user/post-red-packets/${packetId}/view-sessions`, {
    body: { sessionNo },
  });
  if (sess.code !== 'SUCCESS') {
    log(`  浏览会话创建失败：${sess.code} ${sess.message || ''}`);
    return null;
  }

  let remaining = Number((sess.data || {}).remainingSeconds);
  if (!Number.isFinite(remaining) || remaining <= 0) remaining = cfg.sessionSeconds;
  log(`  浏览会话已创建，需停留 ${remaining}s`);

  // 一次停留满剩余时长（约 10 秒），再用心跳确认
  let guard = 0;
  while (remaining > 0 && guard < 8) {
    guard++;
    const waitMs = Math.min(remaining, cfg.sessionSeconds) * 1000 + 300 + Math.floor(Math.random() * 500);
    await sleep(waitMs);

    const hb = await api(acc, 'POST', `/api/user/post-red-packets/${packetId}/view-sessions/heartbeat`, {
      body: { sessionNo },
    });
    if (hb.code !== 'SUCCESS') {
      log(`  心跳失败：${hb.code} ${hb.message || ''}`);
      break;
    }
    const hd = hb.data || {};
    const left = Number(hd.remainingSeconds);
    remaining = Number.isFinite(left) ? left : Math.max(0, remaining - cfg.sessionSeconds);
    log(`  心跳：剩余 ${remaining}s，可领取=${hd.eligibleDisplay === true}`);
    if (hd.eligibleDisplay === true || remaining <= 0) break;
  }

  if (remaining > 0) log(`  浏览时长可能未达标（剩余 ${remaining}s），仍尝试领取`);
  return sessionNo;
}

async function claimPacket(acc, packet, cfg) {
  const { packetId, contentId, title, from } = packet;
  const tag = `[红包 ${packetId}]`;

  const detail = await api(acc, 'GET', `/api/user/post-red-packets/${packetId}/detail`);
  if (detail.code !== 'SUCCESS') {
    log(`${tag} 详情查询失败：${detail.code} ${detail.message || ''}（${title}）`);
    return null;
  }
  const d = detail.data || {};

  if (d.claim) {
    log(`${tag} 已领过 ${d.claim.amount} 元，跳过（${title}）`);
    return null;
  }
  if (d.isOwner) {
    log(`${tag} 自己发的红包，跳过（${title}）`);
    return null;
  }
  if (String(d.status).toLowerCase() !== 'active') {
    log(`${tag} 状态 ${d.status}，跳过（${title}）`);
    return null;
  }
  const remainCount = parseInt(d.remainingCount, 10) || 0;
  if (remainCount <= 0) {
    log(`${tag} 已领完（${d.claimedCount || '-'}/${d.recipientLimit || '-'}），跳过（${title}）`);
    return null;
  }

  log(
    `${tag} 待领：${title || d.contentTitle || contentId}（来源 ${from}）` +
      ` ｜ 剩 ${remainCount} 个 ｜ 池 ${d.remainingAmount}/${d.totalAmount}`
  );

  if (cfg.dryRun) {
    log(`${tag} DRY_RUN，不执行领取`);
    return null;
  }

  // 1) 打开文章 + 上报浏览
  const articleId = contentId || (d.contentId ? String(d.contentId) : '');
  if (articleId) {
    try {
      await openArticle(acc, articleId);
    } catch (e) {
      log(`${tag} 打开文章失败（不影响领取）：${e.message}`);
    }
  }
  await randSleep(500, 1200);

  // 2) 浏览满约 10 秒
  let sessionNo;
  try {
    sessionNo = await browseSession(acc, packetId, cfg);
  } catch (e) {
    log(`${tag} 浏览过程异常：${e.message}`);
    return null;
  }
  if (!sessionNo) return null;

  await randSleep(600, 1400);

  // 3) 领取
  const res = await api(acc, 'POST', `/api/user/post-red-packets/${packetId}/claim`, {
    body: { sessionNo, idempotencyKey: genKey('post-red-packet-claim', 11) },
  });
  if (res.code === 'user_real_name_verification_required') {
    log(`${tag} 领取被拒：账号未实名，请先在 APP 完成一次实名认证`);
    return null;
  }
  if (res.code !== 'SUCCESS') {
    log(`${tag} 领取失败：${res.code} ${res.message || ''}`);
    return null;
  }

  const amountStr = String((res.data || {}).amount || '0');
  const amount = parseFloat(amountStr) || 0;
  log(`${tag} ✅ 领取成功 ${amountStr} 元（${title}）`);
  return amount;
}

/* ---------------- 账号运行 ---------------- */

async function getBalance(acc) {
  try {
    const res = await api(acc, 'GET', '/api/user/my/assets', { params: { includeIncome: 'true' } });
    if (res.code !== 'SUCCESS') return null;
    const d = res.data || {};
    return { balance: d.balance, available: d.availableBalance };
  } catch (e) {
    return null;
  }
}

async function runAccount(acc, cfg, index, total) {
  log(`===== 账号 ${index}/${total}: ${acc.name} =====`);
  const stats = { name: acc.name, login: false, claimed: 0, amount: 0, total: 0 };

  try {
    await ensureLogin(acc);
  } catch (e) {
    log(`登录失败：${e.message}`);
    return stats;
  }
  stats.login = true;

  const before = await getBalance(acc);
  if (before) log(`领取前余额：${before.balance} 元（可提现 ${before.available} 元）`);

  let packets = [];
  try {
    packets = await collectPackets(acc, cfg);
  } catch (e) {
    log(`红包列表获取失败：${e.message}`);
    return stats;
  }
  stats.total = packets.length;

  if (!packets.length) {
    log('当前没有可领的红包文章，收工');
    return stats;
  }

  // 页面有几个红包文章就领几个，不设上限
  for (let i = 0; i < packets.length; i++) {
    const p = packets[i];
    log(`--- (${i + 1}/${packets.length}) 红包 ${p.packetId} ---`);
    let amount = null;
    try {
      amount = await claimPacket(acc, p, cfg);
    } catch (e) {
      if (/登录态失效/.test(e.message)) {
        log(`账号登录态问题：${e.message}`);
        break;
      }
      log(`处理红包 ${p.packetId} 异常：${e.message}`);
    }
    if (amount !== null) {
      stats.claimed += 1;
      stats.amount += amount;
    }
    if (i < packets.length - 1) await randSleep(1500, 3000);
  }

  const after = await getBalance(acc);
  if (after) {
    log(`领取后余额：${after.balance} 元（可提现 ${after.available} 元）`);
    if (before) {
      const diff = (parseFloat(after.balance) || 0) - (parseFloat(before.balance) || 0);
      log(`余额变化：${diff >= 0 ? '+' : ''}${diff.toFixed(2)} 元`);
    }
  }

  log(`账号结束：发现 ${stats.total} 个，领取 ${stats.claimed} 个，共 ${stats.amount.toFixed(2)} 元`);
  return stats;
}

/* ---------------- 入口 ---------------- */

async function main() {
  const cfg = loadConfig();
  const accounts = parseAccounts();
  const envToken = (process.env.QINGKE_TOKEN || '').trim().replace(/^bearer\s+/i, '');

  if (!accounts.length && !envToken) {
    log('未配置账号：请设置 QINGKE_ACCOUNTS（手机号#密码）或 QINGKE_TOKEN（抓包 token）');
    process.exit(1);
  }

  const list = accounts.length
    ? accounts.map((a) => createAccount(a.phone, a.password, cfg.deviceId))
    : [createAccount('', '', cfg.deviceId, envToken)];

  if (!accounts.length && envToken) {
    const info = decodeJwt(envToken);
    if (info) {
      const leftMin = info.exp ? Math.floor((info.exp * 1000 - Date.now()) / 60000) : null;
      if (leftMin !== null && leftMin <= 0) {
        log('❌ QINGKE_TOKEN 已过期（抓包 token 只有 1 小时有效），请重新抓包更新，或改用 QINGKE_ACCOUNTS 手机号#密码');
        process.exit(1);
      }
      list[0].name = `token(${info.userCode || info.userId || '-'})`;
      if (leftMin !== null) log(`token 剩余有效期约 ${leftMin} 分钟`);
    }
  }

  log(`共 ${list.length} 个账号，浏览时长 ${cfg.sessionSeconds}s，大厅翻页 ${cfg.listPages} 页${cfg.dryRun ? '（DRY_RUN）' : ''}`);

  const lines = [];
  let totalAmount = 0;
  let totalClaimed = 0;

  for (let i = 0; i < list.length; i++) {
    let st;
    try {
      st = await runAccount(list[i], cfg, i + 1, list.length);
    } catch (e) {
      log(`账号 ${i + 1} 运行异常：${e.message}`);
      st = { name: list[i].name, login: false, claimed: 0, amount: 0 };
    }
    totalAmount += st.amount;
    totalClaimed += st.claimed;
    lines.push(`${st.name}：${st.login ? '成功' : '失败'} 领 ${st.claimed} 个 / ${st.amount.toFixed(2)} 元`);
    if (i < list.length - 1) await randSleep(3000, 6000);
  }

  const summary = `轻客红包 | ${lines.join('；')}；合计 ${totalClaimed} 个，${totalAmount.toFixed(2)} 元`;
  log(summary);

  try {
    const notify = require('./sendNotify');
    const fn = typeof notify === 'function' ? notify : notify && notify.sendNotify;
    if (typeof fn === 'function') await fn('轻客红包领取结果', summary);
  } catch (e) {
    // 未配置推送时忽略
  }
}

if (require.main === module) {
  main().catch((e) => {
    log(`脚本异常：${e.stack || e.message}`);
    process.exit(1);
  });
}

module.exports = {
  parseAccounts,
  createAccount,
  loadConfig,
  hallPackets,
  feedPackets,
  collectPackets,
  claimPacket,
  httpsRequest,
};
