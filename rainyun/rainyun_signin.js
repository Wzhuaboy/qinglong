#!/usr/bin/env node

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');

const API = 'https://api.v2.rainyun.com';
const ORIGIN = 'https://app.rainyun.com';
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
const PERSIST_CHROME = path.join(BROWSER_DIR, 'chrome-140', 'chrome-linux64', 'chrome');
const CHROME_ZIP = path.join(BROWSER_DIR, 'chrome-140-linux64.zip');
const CHROME_URLS = [
  'https://cdn.npmmirror.com/binaries/chrome-for-testing/140.0.7339.80/linux64/chrome-linux64.zip',
  'https://registry.npmmirror.com/-/binary/chrome-for-testing/140.0.7339.80/linux64/chrome-linux64.zip',
  'https://storage.googleapis.com/chrome-for-testing-public/140.0.7339.80/linux64/chrome-linux64.zip',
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
  try { fs.mkdirSync(path.join(BROWSER_DIR, 'chrome-140'), { recursive: true }); } catch (e) { }
  let r = which('unzip')
    ? spawnSync('unzip', ['-o', '-q', CHROME_ZIP, '-d', path.join(BROWSER_DIR, 'chrome-140')], { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 })
    : spawnSync('python3', ['-m', 'zipfile', '-e', CHROME_ZIP, path.join(BROWSER_DIR, 'chrome-140')], { encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) { warn('解压失败：' + String(r.stderr || '').slice(0, 300)); return null; }
  try { fs.chmodSync(PERSIST_CHROME, 0o755); } catch (e) { }
  const v = spawnSync(PERSIST_CHROME, ['--version'], { encoding: 'utf8', timeout: 30000, env: Object.assign({}, process.env, typeof runtimeEnv === 'function' ? runtimeEnv() : {}) });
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
function inPageCapState() {
  const w = document.querySelector('cap-widget');
  if (!w) return { state: 'no-widget' };
  if (!w.shadowRoot) return { state: 'no-shadow' };
  const c = w.shadowRoot.querySelector('.captcha');
  const t = w.shadowRoot.querySelector('.captcha-trigger');
  const inp = w.shadowRoot.querySelector('input[name="cap-token"]');
  let coord = null;
  if (t) { const r = t.getBoundingClientRect(); if (r.width > 5 && r.height > 5) coord = [r.left + r.width / 2, r.top + r.height / 2]; }
  return {
    state: c ? (c.getAttribute('data-state') || 'idle') : 'no-captcha',
    trigger: !t ? 'no-trigger' : (t.hasAttribute('disabled') ? 'disabled' : 'ready'),
    triggerText: t ? String(t.innerText || t.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '',
    coord: coord,
    tokenLen: inp && inp.value ? inp.value.length : 0,
    cores: navigator.hardwareConcurrency || 0,
  };
}
function inPageCapPrepare() {
  const w = document.querySelector('cap-widget');
  if (!w) return null;
  try { w.setAttribute('data-cap-worker-count', '2'); } catch (e) { }
  return { cores: navigator.hardwareConcurrency || 0, workerCount: w.getAttribute('data-cap-worker-count') };
}
function inPagePoints() {
  const t = document.body.innerText || '';
  const m = t.match(/积分[\s\S]{0,20}?([\d,]{2,})\s*分/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

let BROWSE = { browser: null, page: null, loggedAs: null, acc: null };

let XVFB = null;
const XVFB_ROOT = path.join(BROWSER_DIR, 'runtime-root');
function whichBin(b) { try { return spawnSync('which', [b]).status === 0; } catch (e) { return false; } }
function extractDeb(deb, dest) {
  if (whichBin('dpkg-deb')) {
    const r = spawnSync('dpkg-deb', ['-x', deb, dest], { encoding: 'utf8', timeout: 120000 });
    return r.status === 0;
  }
  const py = [
    'import sys, tarfile, io',
    'data = open(sys.argv[1], "rb").read()',
    'assert data[:8] == b"!<arch>\\n"',
    'off = 8',
    'while off + 60 <= len(data):',
    '    name = data[off:off+16].decode().strip()',
    '    size = int(data[off+48:off+58].decode().strip())',
    '    body = data[off+60:off+60+size]',
    '    if name.startswith("data.tar"):',
    '        tarfile.open(fileobj=io.BytesIO(body)).extractall(sys.argv[2])',
    '        break',
    '    off += 60 + size + (size % 2)',
  ].join('\n');
  const r = spawnSync('python3', ['-c', py, deb, dest], { encoding: 'utf8', timeout: 120000 });
  return r.status === 0;
}

const RUNTIME_ROOT = path.join(BROWSER_DIR, 'runtime-root');
const RUNTIME_MARKER = path.join(BROWSER_DIR, 'runtime-v5.ok');
const RUNTIME_PKGS = ('xvfb xserver-common x11-common x11-xkb-utils xkb-data libxfont2 libfontenc1 libpixman-1-0 libgl1 libglx0 libglvnd0 libunwind8 libxkbfile1 libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 at-spi2-common libcups2 libavahi-client3 libavahi-common3 libavahi-common-data libdrm2 libdrm-common libdrm-amdgpu1 libdrm-intel1 libdrm-nouveau2 libdrm-radeon1 libpciaccess0 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libwayland-server0 libgl1-mesa-dri libglapi-mesa libglx-mesa0 libllvm15 libz3-4 libelf1 libedit2 libsensors5 libsensors-config libasound2 libasound2-data alsa-topology-conf libpango-1.0-0 libcairo2 libglib2.0-0 libdbus-1-3 libx11-6 libx11-data libx11-xcb1 libxau6 libxdmcp6 libxcb1 libxcb-dri2-0 libxcb-dri3-0 libxcb-glx0 libxcb-present0 libxcb-randr0 libxcb-render0 libxcb-shm0 libxcb-sync1 libxcb-xfixes0 libxext6 libxi6 libxrender1 libxshmfence1 libxxf86vm1 libice6 libsm6 libxt6 libxmu6 libxaw7 libxpm4 libfontconfig1 fontconfig fontconfig-config fonts-dejavu-core fonts-wqy-microhei libfreetype6 libpng16-16 libharfbuzz0b libgraphite2-3 libfribidi0 libthai0 libthai-data libdatrie1 libicu72 libxml2 libbsd0 ca-certificates libegl1 libegl-mesa0 libgles2 libvulkan1 dbus').split(' ');
const DEB_MIRRORS = ['https://mirrors.aliyun.com', 'https://deb.debian.org', 'https://mirrors.tuna.tsinghua.edu.cn'];
function runtimeEnv() {
  const lib = [path.join(RUNTIME_ROOT, 'usr/lib/x86_64-linux-gnu'), path.join(RUNTIME_ROOT, 'lib/x86_64-linux-gnu'), path.join(RUNTIME_ROOT, 'usr/lib')].join(':');
  const e = { LD_LIBRARY_PATH: lib + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '') };
  const fc = path.join(BROWSER_DIR, 'fonts.conf');
  if (fs.existsSync(fc)) e.FONTCONFIG_FILE = fc;
  e.LIBGL_DRIVERS_PATH = path.join(RUNTIME_ROOT, 'usr/lib/x86_64-linux-gnu/dri');
  const eglJson = path.join(RUNTIME_ROOT, 'usr/share/glvnd/egl_vendor.d/50_mesa.json');
  if (fs.existsSync(eglJson)) e.__EGL_VENDOR_LIBRARY_FILENAMES = eglJson;
  const ca = path.join(RUNTIME_ROOT, 'etc/ssl/certs/ca-certificates.crt');
  if (!fs.existsSync('/etc/ssl/certs/ca-certificates.crt') && fs.existsSync(ca)) e.SSL_CERT_FILE = ca;
  return e;
}
function applyRuntimeEnv() {
  const e = runtimeEnv();
  for (const k of Object.keys(e)) process.env[k] = e[k];
  return e;
}
function writeFontsConf() {
  const fontDir = path.join(RUNTIME_ROOT, 'usr/share/fonts');
  const cacheDir = path.join(BROWSER_DIR, 'fontcache');
  try { fs.mkdirSync(cacheDir, { recursive: true }); } catch (e) { }
  const xml = '<?xml version="1.0"?>\n<fontconfig>\n<dir>' + fontDir + '</dir>\n<dir>/usr/share/fonts</dir>\n<cachedir>' + cacheDir + '</cachedir>\n<match target="pattern"><test qual="any" name="family"><string>sans-serif</string></test><edit name="family" mode="prepend" binding="strong"><string>WenQuanYi Micro Hei</string></edit></match>\n</fontconfig>\n';
  try { fs.writeFileSync(path.join(BROWSER_DIR, 'fonts.conf'), xml); } catch (e) { }
}
function fetchToFile(url, dest, maxSec) {
  if (whichBin('curl')) {
    const r = spawnSync('curl', ['-4', '-fL', '--connect-timeout', '15', '--max-time', String(maxSec || 180), '-o', dest, url], { encoding: 'utf8', timeout: (maxSec || 180) * 1000 + 20000 });
    return r.status === 0;
  }
  if (whichBin('wget')) {
    const r = spawnSync('wget', ['-4', '-T', '30', '-O', dest, url], { encoding: 'utf8', timeout: (maxSec || 180) * 1000 + 20000 });
    return r.status === 0;
  }
  return false;
}
function parsePackagesIndex(file, map, base, repo) {
  let text = '';
  try { text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'); } catch (e) { return 0; }
  let n = 0;
  for (const block of text.split('\n\n')) {
    const pm = block.match(/^Package: (.+)$/m);
    const fm = block.match(/^Filename: (.+)$/m);
    if (pm && fm) { map[pm[1].trim()] = base + '/' + repo + '/' + fm[1].trim(); n++; }
  }
  return n;
}
function ensureRuntime() {
  if (process.platform !== 'linux') return true;
  const xvfbBin = path.join(RUNTIME_ROOT, 'usr/bin/Xvfb');
  const nssLib = path.join(RUNTIME_ROOT, 'usr/lib/x86_64-linux-gnu/libnss3.so');
  if (fs.existsSync(RUNTIME_MARKER) && fs.existsSync(xvfbBin) && fs.existsSync(nssLib)) {
    writeFontsConf(); applyRuntimeEnv();
    info('运行库已就绪（持久目录，免安装）');
    return true;
  }
  info('首次运行：下载 Chrome/Xvfb 全部运行库到持久目录（只下这一次，以后免安装，不依赖容器 apt 历史）');
  try { fs.mkdirSync(RUNTIME_ROOT, { recursive: true }); } catch (e) { warn('建运行库目录失败：' + e.message); return false; }
  const tmpDir = path.join(BROWSER_DIR, 'runtime-debs');
  try { fs.mkdirSync(tmpDir, { recursive: true }); } catch (e) { }
  let index = null;
  for (const base of DEB_MIRRORS) {
    const map = {};
    const mainIdx = path.join(tmpDir, 'Packages-main.gz');
    const secIdx = path.join(tmpDir, 'Packages-sec.gz');
    const okMain = fetchToFile(base + '/debian/dists/bookworm/main/binary-amd64/Packages.gz', mainIdx, 120) && parsePackagesIndex(mainIdx, map, base, 'debian') > 1000;
    if (!okMain) { warn('Debian 索引下载失败，换镜像：' + base); continue; }
    if (fetchToFile(base + '/debian-security/dists/bookworm-security/main/binary-amd64/Packages.gz', secIdx, 120)) {
      parsePackagesIndex(secIdx, map, base, 'debian-security');
    }
    index = map;
    info('Debian 包索引就绪（' + base + '），按当前版本解析 ' + RUNTIME_PKGS.length + ' 个运行库包');
    break;
  }
  if (!index) { warn('所有 Debian 镜像索引都下载失败'); return false; }
  let done = 0;
  for (const pkg of RUNTIME_PKGS) {
    const url = index[pkg];
    if (!url) { warn('索引里找不到包：' + pkg); return false; }
    const dest = path.join(tmpDir, pkg + '.deb');
    let got = fetchToFile(url, dest, 180);
    let size = 0;
    try { size = fs.statSync(dest).size; } catch (e) { }
    if (!got || size < 1000) { warn('运行库包下载失败：' + pkg); return false; }
    if (!extractDeb(dest, RUNTIME_ROOT)) { warn('运行库包解包失败：' + pkg); return false; }
    try { fs.unlinkSync(dest); } catch (e) { }
    done++;
    if (done % 20 === 0) info('运行库下载进度 ' + done + '/' + RUNTIME_PKGS.length);
  }
  for (const b of ['Xvfb', 'xkbcomp']) {
    try { fs.chmodSync(path.join(RUNTIME_ROOT, 'usr/bin', b), 0o755); } catch (e) { }
  }
  writeFontsConf(); applyRuntimeEnv();
  const v = spawnSync(xvfbBin, ['-version'], { encoding: 'utf8', timeout: 30000, env: Object.assign({}, process.env, runtimeEnv()) });
  if (!fs.existsSync(nssLib)) { warn('运行库解包后缺 libnss3'); return false; }
  try { fs.writeFileSync(RUNTIME_MARKER, new Date().toISOString() + ' pkgs=' + done + '\n'); } catch (e) { }
  ok('持久运行库就绪：' + done + ' 个包（以后运行零安装，容器重建也不丢）');
  return true;
}

function ensurePersistentXvfb() {
  if (process.platform !== 'linux') return null;
  if (whichBin('Xvfb') && fs.existsSync('/usr/bin/xkbcomp')) return 'Xvfb';
  const bin = path.join(RUNTIME_ROOT, 'usr/bin/Xvfb');
  if (fs.existsSync(bin)) return bin;
  if (!ensureRuntime()) return null;
  return fs.existsSync(bin) ? bin : null;
}
function linkXkbcomp() {
  const src = path.join(XVFB_ROOT, 'usr', 'bin', 'xkbcomp');
  try {
    const cur = fs.readlinkSync('/usr/bin/xkbcomp');
    if (cur === src && fs.existsSync(src)) return true;
    fs.unlinkSync('/usr/bin/xkbcomp');
    info('已清理旧 xkbcomp 软链：' + cur);
  } catch (e) {
    if (fs.existsSync('/usr/bin/xkbcomp')) return true;
  }
  if (!fs.existsSync(src)) { warn('持久目录无 xkbcomp，Xvfb 键盘初始化会失败'); return false; }
  try { fs.chmodSync(src, 0o755); } catch (e) { }
  try {
    fs.symlinkSync(src, '/usr/bin/xkbcomp');
    info('已软链 /usr/bin/xkbcomp -> 持久目录 xkbcomp（Xvfb 硬编码此路径）');
    return true;
  } catch (e) {
    warn('软链 /usr/bin/xkbcomp 失败（' + e.message + '），Xvfb 可能起不来，将回退新无头');
    return false;
  }
}
async function ensureDisplay() {
  if (process.env.DISPLAY) return true;
  const bin = ensurePersistentXvfb();
  if (!bin) return false;
  linkXkbcomp();
  try { fs.mkdirSync('/var/lib/xkb', { recursive: true }); } catch (e) { }
  const libDir = path.join(XVFB_ROOT, 'usr', 'lib', 'x86_64-linux-gnu');
  const binDir = path.join(XVFB_ROOT, 'usr', 'bin');
  const xkbDir = path.join(XVFB_ROOT, 'usr', 'share', 'X11', 'xkb');
  const env2 = Object.assign({}, process.env, {
    LD_LIBRARY_PATH: libDir + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : ''),
    PATH: binDir + ':' + (process.env.PATH || ''),
  });
  for (const num of [99, 98, 97]) {
    const sock = '/tmp/.X11-unix/X' + num;
    if (fs.existsSync(sock) || fs.existsSync('/tmp/.X' + num + '-lock')) continue;
    const args = [':' + num, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'];
    if (fs.existsSync(xkbDir)) args.push('-xkbdir', xkbDir);
    let proc = null;
    let errText = '';
    let exited = null;
    try {
      proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: false, env: env2 });
    } catch (e) { warn('Xvfb 启动失败：' + e.message); return false; }
    proc.stderr.on('data', (d) => { errText = (errText + d).slice(-500); });
    proc.on('exit', (code) => { exited = code === null ? -1 : code; });
    proc.on('error', (e) => { exited = -1; errText += e.message; });
    for (let i = 0; i < 50 && exited === null && !fs.existsSync(sock); i++) await sleep(100);
    if (exited === null && fs.existsSync(sock)) {
      XVFB = proc;
      process.env.DISPLAY = ':' + num;
      process.env.LD_LIBRARY_PATH = env2.LD_LIBRARY_PATH;
      info('Xvfb 就绪 DISPLAY=:' + num + '（socket 已确认）');
      return true;
    }
    warn('Xvfb :' + num + ' 未就绪' + (exited !== null ? ' exit=' + exited : '（超时无 socket）') + ' ' + errText.replace(/\s+/g, ' ').slice(0, 200));
    try { proc.kill(); } catch (e) { }
    if (exited !== null) break;
  }
  delete process.env.DISPLAY;
  return false;
}
async function launch() {
  ensureRuntime();
  ensurePersistentChrome();
  const headful = await ensureDisplay();
  const bin = findChrome();
  if (!bin) throw new Error('未找到 chrome / chromium');
  let puppeteer;
  try { puppeteer = require('puppeteer-core'); }
  catch (e) { throw new Error('未找到 puppeteer-core（青龙请用 task 方式运行）'); }
  const isShell = /headless-shell/.test(bin);
  let useHeadful = headful && !isShell;
  if (!useHeadful && isShell) warn('只有 headless-shell，回退旧无头（Cap 可能 403）；持久 Chrome 下载成功后自动用新无头');
  if (!useHeadful && !isShell) warn('无 Xvfb 有头环境，回退完整 Chrome 新无头（Cap 可能判 automated_browser）');
  const launchArgs = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
    '--window-size=1280,900', '--window-position=0,0', '--lang=zh-CN',
    '--disable-blink-features=AutomationControlled', '--no-zygote',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'];
  if (env('rainyun_proxy', '')) launchArgs.push('--proxy-server=' + env('rainyun_proxy', ''));
  if (env('rainyun_ignore_cert', '') === '1') launchArgs.push('--ignore-certificate-errors');
  const launchEnv = Object.assign({}, process.env, runtimeEnv());
  if (useHeadful && process.env.DISPLAY) launchEnv.DISPLAY = process.env.DISPLAY;
  try { fs.mkdirSync(path.join(BROWSER_DIR, 'cache'), { recursive: true }); } catch (e) { }
  launchEnv.XDG_CACHE_HOME = path.join(BROWSER_DIR, 'cache');
  let browser = null;
  try {
    browser = await puppeteer.launch({
      executablePath: bin,
      headless: useHeadful ? false : (isShell ? 'shell' : true),
      args: launchArgs,
      ignoreDefaultArgs: ['--enable-automation'],
      env: launchEnv,
    });
  } catch (e) {
    if (!useHeadful) throw e;
    warn('有头浏览器启动失败（' + String(e.message || e).slice(0, 160) + '），回退完整 Chrome 新无头重试');
    useHeadful = false;
    delete process.env.DISPLAY;
    browser = await puppeteer.launch({ executablePath: bin, headless: true, args: launchArgs, ignoreDefaultArgs: ['--enable-automation'], env: launchEnv });
  }
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  info('浏览器就绪：' + path.basename(bin) + (useHeadful ? '（有头 Xvfb）' : (isShell ? '（旧无头 shell）' : '（新无头）')) + '，零安装');
  return { browser, page, loggedAs: null, acc: null };
}
async function closeBrowser() {
  try { if (BROWSE.browser) await BROWSE.browser.close(); } catch (e) { }
  try { if (XVFB) XVFB.kill(); } catch (e) { }
  XVFB = null;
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
  const capEvents = [];
  const onReq = (r) => {
    try {
      if (r.method() === 'POST' && /api\.v2\.rainyun\.com\/user\/reward\/tasks/.test(r.url())) {
        submitBodies.push(String(r.postData() || ''));
      }
      if (/cap\.rainyun\.cn/.test(r.url())) {
        const kind = /redeem/.test(r.url()) ? 'redeem' : (/challenge/.test(r.url()) ? 'challenge' : 'other');
        capEvents.push(kind + ' ' + r.method() + ' 请求发出 ' + ts());
        info('Cap ' + kind + ' 请求已发出');
      }
    } catch (e) { }
  };
  page.on('request', onReq);
  page.on('response', async (r) => {
    try {
      if (/cap\.rainyun\.cn/.test(r.url())) {
        const kind = /redeem/.test(r.url()) ? 'redeem' : (/challenge/.test(r.url()) ? 'challenge' : 'other');
        let t = '';
        try { t = (await r.text()).slice(0, 200); } catch (e) { }
        t = t.replace(/"token"\s*:\s*"[^"]*"/g, '"token":"<redacted>"');
        capEvents.push(kind + ' HTTP ' + r.status() + ' ' + ts());
        info('Cap ' + kind + ' 响应 HTTP ' + r.status() + ' ' + t.replace(/\s+/g, ' ').slice(0, 160));
      }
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
      try {
        await page.goto(ORIGIN + '/account/reward/earn', { waitUntil: 'domcontentloaded', timeout: 45000 });
      } catch (e) {
        warn('积分页导航未完全加载（' + String(e.message || e).slice(0, 80) + '），检查页面是否已可用');
      }
      await page.waitForSelector('button.daily-check-in-task', { timeout: 30000 }).catch(() => null);
      await sleep(3000 + i * 2000);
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

    await page.evaluate(function () {
      const b = document.querySelector('button.daily-check-in-task');
      if (b) b.scrollIntoView({ block: 'center' });
    });
    await sleep(600);
    const stClick = await page.evaluate(inPageCardState);
    const clickCoord = (stClick && stClick.badgeCoord) || st.badgeCoord;
    dbg('点击签到入口「' + clickCoord[2] + '」');
    await page.mouse.click(clickCoord[0], clickCoord[1]);
    await sleep(3000);

    const opt = await page.evaluate(inPageRewardOption, REWARD);
    if (!opt) {
      const modal = await page.evaluate(inPageModalText);
      return { done: false, reason: '未出现奖励选择弹窗：' + modal.slice(0, 60), points: await page.evaluate(inPagePoints) };
    }
    info('选择奖励：' + (REWARD === 'ticket' ? '抽奖券 ×1' : '500 积分'));
    await page.mouse.click(opt[0], opt[1]);
    await sleep(1500);

    const prep = await page.evaluate(inPageCapPrepare).catch(() => null);
    if (prep) info('Cap 求解器配置：CPU核心=' + prep.cores + ' worker数=' + prep.workerCount + '（留 CPU 给指纹探针）');
    for (let i = 0; i < 3; i++) {
      await page.mouse.move(320 + Math.random() * 560, 420 + Math.random() * 260, { steps: 12 });
      await sleep(300 + Math.random() * 400);
    }
    let capClicks = 0;
    let lastCapState = '';
    for (let i = 0; i < 50 && capClicks === 0; i++) {
      const cs = await page.evaluate(inPageCapState).catch(() => ({ state: 'eval-fail' }));
      const sig = cs.state + '/' + (cs.trigger || '');
      if (sig !== lastCapState) { info('Cap 组件状态：' + sig + (cs.triggerText ? '「' + cs.triggerText + '」' : '')); lastCapState = sig; }
      if (cs.state === 'no-widget' && i > 10) break;
      if (cs.trigger === 'ready' && cs.coord) {
        await page.mouse.move(cs.coord[0], cs.coord[1], { steps: 15 });
        await sleep(300);
        const clicked = await page.evaluate(function () {
          const w = document.querySelector('cap-widget');
          if (!w || !w.shadowRoot) return 'no-widget';
          const t = w.shadowRoot.querySelector('.captcha-trigger');
          if (!t) return 'no-trigger';
          if (t.hasAttribute('disabled')) return 'disabled';
          const c = w.shadowRoot.querySelector('.captcha');
          const st = c ? c.getAttribute('data-state') : '';
          if (st === 'verifying' || st === 'done') return st;
          t.click();
          return 'clicked';
        }).catch(() => 'eval-fail');
        if (clicked === 'clicked') { capClicks = 1; break; }
        if (clicked === 'verifying' || clicked === 'done') { capClicks = 1; break; }
      }
      await sleep(400);
    }
    if (capClicks) info('已点击 Cap 验证按钮（JS 单次点击，与上游一致），等待 PoW 求解');
    else warn('Cap 验证按钮未就绪或未出现（最后状态 ' + lastCapState + '）');

    const seenToasts = [];
    let redeemOkAt = 0;
    let redeem403At = 0;
    const deadline = Date.now() + 90000;
    let poll = 0;
    while (Date.now() < deadline) {
      await sleep(500);
      poll++;
      for (const ev of capEvents) {
        if (/redeem HTTP 2/.test(ev) && !redeemOkAt) redeemOkAt = Date.now();
        if (/redeem HTTP 403/.test(ev) && !redeem403At) redeem403At = Date.now();
      }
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
      const snap = await page.evaluate(function () {
        const out = { badge: '', title: '', status: '', toast: '' };
        const b = document.querySelector('button.daily-check-in-task .badge');
        if (b) out.badge = (b.innerText || '').trim();
        const t = document.querySelector('.daily-check-in__title');
        if (t) out.title = (t.innerText || '').trim();
        const st = document.querySelector('.daily-check-in__status');
        if (st) out.status = (st.innerText || '').trim();
        const ts = [];
        document.querySelectorAll('.toast-body,.toast,.alert,.b-toast,.notification,.el-message,[role="alert"],.swal2-html-container')
          .forEach(function (n) { const x = (n.innerText || '').trim(); if (x) ts.push(x); });
        out.toast = ts.join(' | ');
        return out;
      }).catch(() => null);
      if (snap) {
        for (const piece of String(snap.toast || '').split(' | ')) {
          const t = piece.trim();
          if (t && seenToasts.indexOf(t) < 0) { seenToasts.push(t); info('页面提示：' + t); }
        }
        const toastText = seenToasts.join(' ');
        if (/签到成功|领取成功/.test(toastText)) {
          return { done: true, modal: toastText.slice(0, 120), points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
        if (/今日已签到|今天已签到|已签到过|已经领取过了|已被领取/.test(toastText)) {
          return { done: true, already: true, modal: toastText.slice(0, 120), points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
        if (/绑定|实名/.test(snap.title)) {
          return { done: false, blocked: true, reason: '弹窗标题「' + snap.title + '」，需手动完成前置条件', points: await page.evaluate(inPagePoints) };
        }
        if (/已完成|已签到|已领取/.test(snap.badge)) {
          return { done: true, modal: 'badge 已变完成态 [' + snap.badge + ']', points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
        if (/已领取/.test(snap.status)) {
          return { done: true, modal: '弹窗状态 [' + snap.status + ']', points: await page.evaluate(inPagePoints), submitBodies: submitBodies };
        }
      }
      if (poll % 20 === 0) {
        const cs = await page.evaluate(inPageCapState).catch(() => null);
        if (cs) info('Cap 进度：data-state=' + cs.state + ' trigger=' + (cs.trigger || '-') + ' token长度=' + (cs.tokenLen || 0) + ' 已等 ' + Math.round(poll / 2) + 's');
        if (cs && cs.state === 'error') {
          return { done: false, retryable: true, reason: 'Cap 组件返回 error 状态', points: await page.evaluate(inPagePoints) };
        }
        if (cs && cs.state !== 'verifying' && cs.state !== 'done' && cs.state !== 'no-widget' && cs.trigger === 'ready' && capClicks < 2 && !redeemOkAt) {
          const clicked = await page.evaluate(function () {
            const w = document.querySelector('cap-widget');
            if (!w || !w.shadowRoot) return 'no-widget';
            const c = w.shadowRoot.querySelector('.captcha');
            const st = c ? c.getAttribute('data-state') : '';
            if (st === 'verifying' || st === 'done') return st;
            const t = w.shadowRoot.querySelector('.captcha-trigger');
            if (!t || t.hasAttribute('disabled')) return 'disabled';
            t.click();
            return 'clicked';
          }).catch(() => 'eval-fail');
          if (clicked === 'clicked') { capClicks++; info('检测到迟到/未求解的 Cap 组件，补点击（第 ' + capClicks + ' 次）'); }
        }
      }
      if (redeem403At && !submitResps.length && Date.now() - redeem403At > 15000) {
        info('Cap 网络事件：' + capEvents.join(' → '));
        return { done: false, retryable: true, reason: 'Cap redeem 被拒（HTTP 403）且签到接口未发出，整流程重试一次', points: await page.evaluate(inPagePoints) };
      }
      if (redeemOkAt && !submitResps.length && Date.now() - redeemOkAt > 25000) {
        info('Cap 网络事件：' + capEvents.join(' → '));
        return { done: false, retryable: true, reason: 'Cap redeem 已成功但签到接口 25 秒未发出（前端未接住 token），整流程重试一次', points: await page.evaluate(inPagePoints) };
      }
    }
    const stEnd = await page.evaluate(inPageCardState);
    const csEnd = await page.evaluate(inPageCapState).catch(() => null);
    if (csEnd) info('Cap 最终状态：data-state=' + csEnd.state + ' trigger=' + (csEnd.trigger || '-') + ' token长度=' + (csEnd.tokenLen || 0));
    info('Cap 网络事件：' + (capEvents.length ? capEvents.join(' → ') : '无（challenge 都没发出去）'));
    if (seenToasts.length) info('轮询期间页面提示：' + seenToasts.join(' | '));
    info('页面按钮一览：' + ((stEnd.pageBtns || []).join('、')));
    return { done: false, retryable: true, reason: '等待签到结果超时且无成功证据（badge=[' + (stEnd.badge || '') + ']），不判定成功', points: await page.evaluate(inPagePoints) };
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
  let res = await browserSignin();
  if (!res.done && res.retryable) {
    warn('首轮未确认成功（' + (res.reason || '') + '），5 秒后整流程重试一次');
    await sleep(5000);
    res = await browserSignin();
  }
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
  log(C.b + '   🌈  雨云 · 每日签到（Cap.js 版） v4.1' + C.x);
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
