#!/usr/bin/env node

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawn, spawnSync } = require('child_process');

const API = 'https://api.v2.rainyun.com';
const ORIGIN = 'https://app.rainyun.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TASK_NAME = '每日签到';
const TMP = path.join(os.homedir() || '/tmp', '.ry_signin');

const C = { r: '\x1b[31m', g: '\x1b[32m', y: '\x1b[33m', b: '\x1b[36m', d: '\x1b[90m', x: '\x1b[0m' };
const ts = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
const log = (...a) => console.log('[' + ts() + '] ' + a.join(' '));
const ok = (...a) => log(C.g + '✅ ' + a.join(' ') + C.x);
const warn = (...a) => log(C.y + '⚠️  ' + a.join(' ') + C.x);
const err = (...a) => log(C.r + '❌ ' + a.join(' ') + C.x);
const info = (...a) => log(C.b + 'ℹ️  ' + a.join(' ') + C.x);
const dbg = (...a) => { if (env('rainyun_debug') === '1' || env('RY_DEBUG') === '1') log(C.d + '[dbg] ' + a.join(' ') + C.x); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function env(k, d) { const v = process.env[k]; return v === undefined || v === '' ? d : v; }
const mask = (s) => String(s).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');

function parseAccounts() {
  const raw = env('rainyun_account', '') || env('RAINYUN_ACCOUNT', '');
  if (!raw) return [];
  return raw.split(/[\n&;]+/).map((s) => s.trim()).filter(Boolean).map((line) => {
    const i = line.indexOf('#');
    if (i < 0) return { user: line, pass: '' };
    return { user: line.slice(0, i).trim(), pass: line.slice(i + 1).trim() };
  }).filter((a) => a.user && a.pass);
}
const PUSH = !!(env('rainyun_push', '') || env('RAINYUN_PUSH', ''));
const REWARD = String(env('rainyun_reward', '500')).toLowerCase() === 'ticket' ? 'ticket' : '500';

const BROWSER_DIR = env('rainyun_browser_dir', '') || (fs.existsSync('/ql/data') ? '/ql/data/rainyun-browser' : path.join(__dirname, '.rainyun-browser'));
const PERSIST_CHROME = path.join(BROWSER_DIR, 'chrome-linux64', 'chrome');
const CHROME_ZIP = path.join(BROWSER_DIR, 'chrome-linux64.zip');
const CHROME_URLS = [
  'https://cdn.npmmirror.com/binaries/chrome-for-testing/131.0.6778.204/linux64/chrome-linux64.zip',
  'https://registry.npmmirror.com/-/binary/chrome-for-testing/131.0.6778.204/linux64/chrome-linux64.zip',
  'https://storage.googleapis.com/chrome-for-testing-public/131.0.6778.204/linux64/chrome-linux64.zip',
];
function findChrome() {
  const cands = [
    process.env.YZ_CHROME, process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH,
    PERSIST_CHROME,
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/ql/scripts/chrome/chrome-headless-shell-linux64/chrome-headless-shell',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch (e) { } }
  return null;
}
function ensurePersistentChrome() {
  if (process.platform !== 'linux') return null;
  if (fs.existsSync(PERSIST_CHROME)) { info('浏览器已就绪（持久目录，免安装）：' + PERSIST_CHROME); return PERSIST_CHROME; }
  info('首次运行：下载完整 Chrome 到持久目录 ' + BROWSER_DIR + '（只下这一次，以后免安装）');
  try { fs.mkdirSync(BROWSER_DIR, { recursive: true }); } catch (e) { warn('建持久目录失败：' + e.message); return null; }
  const which = (b) => { try { return spawnSync('which', [b]).status === 0; } catch (e) { return false; } };
  let downloaded = false;
  for (const url of CHROME_URLS) {
    const t0 = Date.now();
    let r;
    if (which('curl')) r = spawnSync('curl', ['-4', '-L', '-C', '-', '--connect-timeout', '15', '--max-time', '600', '-o', CHROME_ZIP, url], { encoding: 'utf8', timeout: 620000, maxBuffer: 16 * 1024 * 1024 });
    else if (which('wget')) r = spawnSync('wget', ['-4', '-c', '-T', '30', '-O', CHROME_ZIP, url], { encoding: 'utf8', timeout: 620000, maxBuffer: 16 * 1024 * 1024 });
    else { warn('容器无 curl/wget，无法下载浏览器'); return null; }
    let size = 0;
    try { size = fs.statSync(CHROME_ZIP).size; } catch (e) { }
    info('下载 ' + url.split('/')[2] + ' 退出码 ' + r.status + ' 大小 ' + Math.round(size / 1048576) + 'MB 耗时 ' + Math.round((Date.now() - t0) / 1000) + 's');
    if (r.status === 0 && size > 100 * 1048576) { downloaded = true; break; }
    warn('该源下载未完成，已下载部分保留在 ' + CHROME_ZIP + '，下次运行断点续传');
  }
  if (!downloaded) return null;
  let r = which('unzip')
    ? spawnSync('unzip', ['-o', '-q', CHROME_ZIP, '-d', BROWSER_DIR], { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
    : spawnSync('python3', ['-m', 'zipfile', '-e', CHROME_ZIP, BROWSER_DIR], { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) { warn('解压失败：' + String(r.stderr || '').slice(0, 300)); return null; }
  try { fs.chmodSync(PERSIST_CHROME, 0o755); } catch (e) { }
  const v = spawnSync(PERSIST_CHROME, ['--version'], { encoding: 'utf8', timeout: 30000 });
  if (v.status !== 0) { warn('持久 Chrome 无法运行（缺共享库？）：' + String(v.stderr || '').slice(0, 300)); return null; }
  ok('持久 Chrome 就绪：' + String(v.stdout || '').trim() + '（以后运行零安装）');
  try { fs.unlinkSync(CHROME_ZIP); } catch (e) { }
  return PERSIST_CHROME;
}
function resolveFile(names) {
  const dirs = [__dirname, path.join(__dirname, '..', '主脚本'), path.join(__dirname, '..', '附带脚本'),
    '/ql/data/scripts', '/ql/scripts', process.cwd()];
  for (const n of names) {
    if (path.isAbsolute(n) && fs.existsSync(n)) return n;
    for (const d of dirs) { try { const p = path.join(d, n); if (fs.existsSync(p)) return p; } catch (e) { } }
  }
  return null;
}

function inPageModalText() {
  const m = document.querySelector('.daily-check-in') || document.querySelector('.modal.show');
  return m ? (m.innerText || '').replace(/\s+/g, ' ').trim() : '';
}
function inPageCardState() {
  const clean = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  const pageBtns = Array.prototype.slice.call(document.querySelectorAll('a,button'))
    .map(function (e) { return clean(e.textContent); }).filter(function (t) { return t && t.length <= 16; })
    .filter(function (t, i, a) { return a.indexOf(t) === i; }).slice(0, 30);
  const btn = document.querySelector('button.daily-check-in-task');
  if (!btn) return { found: false, pageBtns: pageBtns, body: clean(document.body.innerText).slice(0, 300) };
  const badgeEl = btn.querySelector('.badge');
  const badge = clean(badgeEl ? badgeEl.innerText : '');
  const btnText = clean(btn.innerText);
  const probe = badge || btnText;
  let kind = 'unknown';
  if (/已完成|已签到|已领取|今日已领取/.test(probe)) kind = 'done';
  else if (/需绑定|去绑定|请绑定|未绑定|需实名|去实名|未实名/.test(probe)) kind = 'blocked';
  else if (/去签到|立即签到|领取奖励|去领取|立即领取/.test(probe)) kind = 'claim';
  else if (badge === '签到' || btnText === '每日签到 签到') kind = 'claim';
  const r = btn.getBoundingClientRect();
  const coord = (r.width > 5 && r.height > 5) ? [r.left + r.width / 2, r.top + r.height / 2, badge || btnText] : null;
  return { found: true, text: btnText.slice(0, 120), badge: badge, kind: kind, badgeCoord: coord, pageBtns: pageBtns };
}
function inPageRewardOption(kind) {
  const btns = Array.prototype.slice.call(document.querySelectorAll('.daily-check-in__reward'));
  const want = kind === 'ticket' ? /抽奖券/ : /积分/;
  const el = btns.filter(function (b) { return want.test(b.textContent || ''); })[0] || btns[0];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
}
function inPageCapWidgetBox() {
  const w = document.querySelector('cap-widget');
  if (!w) return null;
  const r = w.getBoundingClientRect();
  if (r.width < 5 || r.height < 5) return null;
  return [r.left + r.width / 2, r.top + r.height / 2];
}
function inPagePoints() {
  const t = document.body.innerText || '';
  const m = t.match(/积分[\s\S]{0,20}?([\d,]{2,})\s*分/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

let BROWSE = { browser: null, page: null, loggedAs: null, acc: null };

let XVFB = null;
function ensureDisplay() {
  if (process.env.DISPLAY) return true;
  const which = (b) => { try { return spawnSync('which', [b]).status === 0; } catch (e) { return false; } };
  if (!which('Xvfb')) return false;
  try {
    XVFB = spawn('Xvfb', [':99', '-screen', '0', '1366x900x24'], { stdio: 'ignore', detached: false });
    process.env.DISPLAY = ':99';
    return true;
  } catch (e) { return false; }
}
async function launch() {
  ensurePersistentChrome();
  const headful = ensureDisplay();
  const bin = findChrome();
  if (!bin) throw new Error('未找到 chrome / chromium');
  let puppeteer;
  try { puppeteer = require('puppeteer-core'); }
  catch (e) { throw new Error('未找到 puppeteer-core（青龙请用 task 方式运行）'); }
  const isShell = /headless-shell/.test(bin);
  const useHeadful = headful && !isShell;
  if (!useHeadful && isShell) warn('只有 headless-shell，回退旧无头（Cap 可能 403）；持久 Chrome 下载成功后自动用新无头');
  if (!useHeadful && !isShell) info('完整 Chrome 新无头模式（--headless=new，非 headless-shell）');
  const browser = await puppeteer.launch({
    executablePath: bin,
    headless: useHeadful ? false : (isShell ? 'shell' : true),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--window-size=1366,900', '--lang=zh-CN'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 900 });
  info('浏览器就绪：' + path.basename(bin) + (useHeadful ? '（有头 Xvfb）' : (isShell ? '（旧无头 shell）' : '（新无头）')) + '，零安装');
  return { browser, page, loggedAs: null, acc: null };
}
async function closeBrowser() {
  try { if (BROWSE.browser) await BROWSE.browser.close(); } catch (e) { }
  BROWSE = { browser: null, page: null, loggedAs: null, acc: null };
}

async function browserLogin(acc) {
  const page = BROWSE.page;
  for (let i = 1; i <= 3; i++) {
    try {
      await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await sleep(1200);
      const r = await page.evaluate(async function (a) {
        const resp = await fetch('https://api.v2.rainyun.com/user/login', {
          method: 'POST', credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ field: a.user, password: a.pass }),
        });
        let body = {};
        try { body = await resp.json(); } catch (e) { }
        let meStatus = 0;
        try {
          const m = await fetch('https://api.v2.rainyun.com/user/', { credentials: 'include' });
          meStatus = m.status;
        } catch (e) { }
        return { status: resp.status, code: body && body.code, message: body && body.message, me: meStatus };
      }, acc);
      dbg('页面内登录：' + JSON.stringify(r));
      if (Number(r.code) === 200 && Number(r.me) === 200) {
        ok('登录成功 ' + mask(acc.user));
        return true;
      }
      if (Number(r.code) === 10004) warn('登录触发人机验证（IP 风控），稍后重试');
      await sleep(8000 + i * 4000);
    } catch (e) { dbg('登录异常：' + e.message); await sleep(5000); }
  }
  return false;
}

async function browserSignin() {
  const page = BROWSE.page;
  const submitBodies = [];
  const submitResps = [];
  const onReq = (r) => {
    try {
      if (r.method() === 'POST' && /api\.v2\.rainyun\.com\/user\/reward\/tasks/.test(r.url())) {
        submitBodies.push(String(r.postData() || ''));
      }
      if (r.method() === 'POST' && /cap\.rainyun\.cn/.test(r.url()) && /redeem/.test(r.url())) {
        dbg('cap redeem 已发出');
      }
    } catch (e) { }
  };
  page.on('request', onReq);
  page.on('response', async (r) => {
    try {
      if (r.request().method() === 'POST' && /api\.v2\.rainyun\.com\/user\/reward\/tasks/.test(r.url())) {
        let t = '';
        try { t = (await r.text()).slice(0, 300); } catch (e) { }
        submitResps.push({ status: r.status(), body: t });
        info('签到接口响应 HTTP ' + r.status() + ' ' + t);
      }
    } catch (e) { }
  });
  try {
    let onReward = false;
    for (let i = 0; i < 3 && !onReward; i++) {
      await page.goto(ORIGIN + '/account/reward/earn', { waitUntil: 'networkidle2', timeout: 60000 });
      await sleep(5000 + i * 2000);
      const pth = await page.evaluate(function () { return location.pathname + location.hash; });
      dbg('积分页路径：' + pth);
      if (/auth\/login/.test(pth)) {
        warn('打开积分页被踢回登录页，重新登录');
        const re = await browserLogin(BROWSE.acc || { user: '', pass: '' });
        if (!re) return { done: false, reason: '会话失效且重登失败' };
        continue;
      }
      onReward = /reward/.test(pth) || /每日签到/.test(await page.evaluate(function () { return document.body.innerText || ''; }));
    }
    if (!onReward) return { done: false, reason: '积分页打不开' };
    await page.evaluate(function () {
      document.querySelectorAll('.modal-backdrop').forEach(function (e) { e.remove(); });
      document.body.classList.remove('modal-open');
    });
    await sleep(600);

    let st = await page.evaluate(inPageCardState);
    for (let i = 0; i < 4 && st.found && st.kind === 'unknown'; i++) {
      await sleep(2500);
      st = await page.evaluate(inPageCardState);
    }
    info('签到入口 badge：[' + (st.badge || '') + '] 判定：' + (st.kind || '未找到') + ' 按钮文本：' + String(st.text || st.body || '').slice(0, 120));
    if (!st.found) {
      info('页面按钮一览：' + (st.pageBtns || []).join('、'));
      return { done: false, reason: '页面上找不到签到入口 button.daily-check-in-task', points: await page.evaluate(inPagePoints) };
    }
    if (st.kind === 'done') return { done: true, already: true, modal: st.badge, points: await page.evaluate(inPagePoints) };
    if (st.kind === 'blocked') {
      let bindWhat = '';
      if (st.badgeCoord) {
        await page.mouse.click(st.badgeCoord[0], st.badgeCoord[1]);
        await sleep(3000);
        const modal = await page.evaluate(inPageModalText);
        const body = await page.evaluate(function () { return (document.body.innerText || '').replace(/\s+/g, ' '); });
        info('需绑定弹窗文本：' + String(modal || '').slice(0, 200));
        const m = String(modal || body).match(/绑定(邮箱|QQ|微信|手机|实名)|完成(邮箱|QQ|微信|手机|实名)(绑定|认证)?|(邮箱|QQ|微信|手机|实名)(绑定|认证)/);
        if (m) bindWhat = m[1] || m[2] || m[4] || '';
      }
      return { done: false, blocked: true, reason: '签到入口显示「' + st.badge + '」，需手动绑定' + (bindWhat || '（弹窗未写明绑哪项，看上方弹窗文本）') + '后才能签到，脚本无法代绑', points: await page.evaluate(inPagePoints) };
    }
    if (st.kind !== 'claim' || !st.badgeCoord) {
      info('页面按钮一览：' + (st.pageBtns || []).join('、'));
      return { done: false, reason: '签到入口文案无法识别（badge=[' + (st.badge || '') + ']），不判定为已签到', points: await page.evaluate(inPagePoints) };
    }

    dbg('点击签到入口「' + st.badgeCoord[2] + '」');
    await page.mouse.click(st.badgeCoord[0], st.badgeCoord[1]);
    await sleep(3500);

    const opt = await page.evaluate(inPageRewardOption, REWARD);
    if (!opt) {
      const modal = await page.evaluate(inPageModalText);
      return { done: false, reason: '未出现奖励选择弹窗：' + modal.slice(0, 60), points: await page.evaluate(inPagePoints) };
    }
    info('选择奖励：' + (REWARD === 'ticket' ? '抽奖券 ×1' : '500 积分'));
    await page.mouse.click(opt[0], opt[1]);
    await sleep(2500);

    let clicked = false;
    for (let i = 0; i < 14; i++) {
      const box = await page.evaluate(inPageCapWidgetBox);
      if (box) {
        dbg('点击 cap-widget ' + JSON.stringify(box.map(Math.round)));
        await page.mouse.click(box[0], box[1]);
        clicked = true;
        break;
      }
      await sleep(700);
    }
    if (clicked) info('已触发人机验证（Cap.js：4×hashwx + 指纹采集）');
    else dbg('未出现 cap-widget（可能免交互直接提交）');

    let last = '';
    for (let i = 0; i < 70; i++) {
      await sleep(2000);
      const resp = submitResps[submitResps.length - 1];
      if (resp) {
        if (resp.status === 200 && /"code"\s*:\s*200/.test(resp.body)) {
          return { done: true, modal: '接口 code 200', points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
        if (/30107/.test(resp.body)) {
          return { done: true, already: true, modal: '接口 30107 今日奖励已被领取', points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
        if (resp.status >= 400) {
          return { done: false, reason: '签到接口 HTTP ' + resp.status + '：' + resp.body.slice(0, 160), points: await page.evaluate(inPagePoints) };
        }
      }
      const modal = await page.evaluate(inPageModalText);
      if (modal && modal !== last) { dbg('弹窗：' + modal.slice(0, 90)); last = modal; }
      const st2 = await page.evaluate(inPageCardState);
      if (st2.found && st2.kind === 'done') {
        return { done: true, modal: 'badge 已变完成态 [' + st2.badge + ']', points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
      }
      if (/签到成功|领取成功/.test(modal)) {
        return { done: true, modal: modal, points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
      }
      if (/今日已签到|今天已签到|已签到过/.test(modal)) {
        return { done: true, already: true, modal: modal, points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
      }
      if (/失败|出错|错误|异常|请重试|过于频繁|需绑定|实名/.test(modal)) {
        return { done: false, reason: 'UI 提示：' + modal.slice(0, 120), points: await page.evaluate(inPagePoints) };
      }
    }
    const stEnd = await page.evaluate(inPageCardState);
    info('页面按钮一览：' + ((stEnd.pageBtns || []).join('、')));
    return { done: false, reason: '等待签到结果超时且无成功证据（badge=[' + (stEnd.badge || '') + ']），不判定成功', points: await page.evaluate(inPagePoints) };
  } finally {
    try { page.off('request', onReq); } catch (e) { }
  }
}

async function apiTasks() {
  return BROWSE.page.evaluate(async function (api) {
    const csrf = (document.cookie.split('; ').filter(function (c) { return c.indexOf('X-CSRF-Token=') === 0; })[0] || '').split('=')[1] || '';
    const r = await fetch(api + '/user/reward/tasks', {
      credentials: 'include',
      headers: { accept: 'application/json, text/plain, */*', 'RYS': String(0 + Date.now() / 1000), 'X-CSRF-Token': csrf },
    });
    try { return await r.json(); } catch (e) { return null; }
  }, API);
}
async function apiMe() {
  return BROWSE.page.evaluate(async function (api) {
    const r = await fetch(api + '/user/', { credentials: 'include' });
    try { return await r.json(); } catch (e) { return null; }
  }, API);
}

async function runAccount(acc, idx) {
  const label = '账号' + idx + ' ' + mask(acc.user);
  log(C.b + '━━━ ' + label + ' ━━━' + C.x);

  if (!BROWSE.browser) BROWSE = await launch();
  BROWSE.acc = acc;
  if (BROWSE.loggedAs !== acc.user) {
    const okLogin = await browserLogin(acc);
    if (!okLogin) return { label, status: 'fail', reason: '登录失败' };
    BROWSE.loggedAs = acc.user;
  }

  const meR = await apiMe();
  const me = meR && Number(meR.code) === 200 ? meR.data : null;
  if (!me) return { label, status: 'fail', reason: '取用户信息失败' };
  const before = Number(me.Points || 0);
  info('用户 ' + (me.Name || '') + ' · ID ' + (me.ID || '') + ' · 积分 ' + before);

  const tR = await apiTasks();
  const tasks = tR && Number(tR.code) === 200 ? (tR.data || []) : null;
  if (!tasks) return { label, status: 'fail', reason: '任务列表获取失败' };
  const task = tasks.filter((t) => (t.Name || t.TaskName || '') === TASK_NAME)[0]
    || tasks.filter((t) => String(t.Name || t.TaskName || '').indexOf('签到') >= 0)[0];
  if (!task) return { label, status: 'fail', reason: '未找到每日签到任务' };

  info('每日签到任务 Status=' + task.Status + '（1可领 0未完成 2已完成）');
  const unbound = tasks.filter((t) => /绑定/.test(t.Name || '') && Number(t.Status) !== 2).map((t) => t.Name);
  if (unbound.length) info('未完成的绑定任务：' + unbound.join('、'));
  const force = String(env('rainyun_debug', '')) === 'force';
  if (Number(task.Status) === 2 && !force) {
    ok('今日已签到（Status=2），跳过');
    return { label, status: 'done', points: before };
  }

  info('进入签到流程（Cap.js 人机验证自动完成）');
  const res = await browserSignin();
  dbg('UI 结果：' + JSON.stringify({ done: res.done, already: !!res.already, points: res.points, reason: res.reason }));
  if (res.submitBodies && res.submitBodies.length) dbg('提交体：' + res.submitBodies[0].slice(0, 240));

  if (!res.done) return { label, status: 'fail', reason: res.reason || '签到未完成', before };

  const me2R = await apiMe();
  const after = me2R && Number(me2R.code) === 200 ? Number(me2R.data.Points || 0) : before;
  const t2R = await apiTasks();
  const t2 = t2R && Number(t2R.code) === 200 ? t2R.data || [] : [];
  const st2 = Number((t2.filter((t) => (t.Name || '') === TASK_NAME)[0] || {}).Status);
  const gained = after - before;

  if (st2 === 2 || gained > 0) {
    if (res.already && gained === 0) {
      ok('今日已签到（接口 Status=2 确认）· 当前 ' + after + ' 分');
      return { label, status: 'done', points: after };
    }
    ok('签到成功' + (gained > 0 ? ' +' + gained + ' 分' : '（Status=2）') + ' · 当前 ' + after);
    return { label, status: 'ok', before, points: after, gained };
  }
  return { label, status: 'fail', before, points: after, reason: '页面称已签但接口 Status=' + st2 + ' 且积分未涨（' + before + '→' + after + '），判定误判拦截，未签上' };
}

async function main() {
  log(C.b + '════════════════════════════════════════' + C.x);
  log(C.b + '   🌈  雨云 · 每日签到（Cap.js 版） v3.1' + C.x);
  log(C.b + '════════════════════════════════════════' + C.x);
  const accounts = parseAccounts();
  if (!accounts.length) { err('未配置 rainyun_account，格式：手机号#密码'); process.exit(1); }
  info('账号 ' + accounts.length + ' 个 · 推送 ' + (PUSH ? '开' : '关') + ' · 奖励 ' + (REWARD === 'ticket' ? '抽奖券' : '500积分'));

  const results = [];
  for (let i = 0; i < accounts.length; i++) {
    try { results.push(await runAccount(accounts[i], i + 1)); }
    catch (e) {
      err('账号异常：' + (e && e.message));
      if (env('rainyun_debug') === '1') console.log(e && e.stack);
      results.push({ label: '账号' + (i + 1), status: 'fail', reason: e && e.message });
    }
    if (i < accounts.length - 1) await sleep(5000 + Math.random() * 8000);
  }
  await closeBrowser();

  const okN = results.filter((r) => r.status === 'ok').length;
  const doneN = results.filter((r) => r.status === 'done').length;
  const failN = results.filter((r) => r.status === 'fail').length;
  log(C.b + '────────────────────────────────────────' + C.x);
  log('📊 成功 ' + okN + ' · 已签 ' + doneN + ' · 失败 ' + failN);
  for (const r of results) {
    const icon = r.status === 'ok' ? '✅' : (r.status === 'done' ? '💤' : '❌');
    log('   ' + icon + ' ' + r.label + (r.gained ? ' +' + r.gained + '分' : '') +
      (r.points !== undefined ? ' → ' + r.points : '') + (r.reason ? ' (' + r.reason + ')' : ''));
  }

  if (PUSH) {
    const title = '雨云签到 ' + (failN ? '部分失败' : '全部完成') + ' · ' + new Date().toLocaleDateString('zh-CN');
    const lines = results.map((r) => {
      const icon = r.status === 'ok' ? '✅' : (r.status === 'done' ? '💤' : '❌');
      return icon + ' ' + r.label + (r.gained ? ' +' + r.gained + '分' : '') +
        (r.points !== undefined ? '（余额 ' + r.points + '）' : '') + (r.reason ? ' — ' + r.reason : '');
    });
    const content = lines.join('\n') + '\n\n📊 成功 ' + okN + ' · 已签 ' + doneN + ' · 失败 ' + failN;
    try {
      const notify = require(resolveFile(['sendNotify.js']));
      await notify.sendNotify(title, content);
      log('📮 推送完成');
    } catch (e) { warn('推送失败：' + (e && e.message)); }
  }
  process.exit(failN > 0 && okN === 0 && doneN === 0 ? 1 : 0);
}

main().catch(function (e) { err('脚本异常：' + ((e && e.stack) || e)); process.exit(1); });
