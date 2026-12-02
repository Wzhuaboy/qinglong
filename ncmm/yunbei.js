#!/usr/bin/env node
// 当前脚本来自于 http://script.diyunzz.cn/ 脚本库下载！
// 官方青龙脚本群1：712734450
// 官方青龙脚本群2：176166044
// 项目通知群：1009084941
// 脚本库中的所有脚本文件均来自热心网友上传和互联网收集。
// 脚本库仅提供文件上传和下载服务，不提供脚本文件的审核。
// 您在使用脚本库下载的脚本时自行检查判断风险。
// 所涉及到的 账号安全、数据泄露、设备故障、软件违规封禁、财产损失等问题及法律风险，与脚本库无关！均由开发者、上传者、使用者自行承担。

// 当前脚本来自于 http://script.diyunzz.cn/ 脚本库下载！
// 官方青龙脚本群1：712734450
// 官方青龙脚本群2：176166044
// 项目通知群：1009084941
/**
 * yunbei.js —— 网易云音乐 · 云贝任务（单文件 / 零依赖）
 *
 * 三块功能：
 *   1. L1 看视频主轮   source=58    （stage 下发 worth）
 *   2. L2 追加         source=520   （从 L1 广告的 gainSuccessPopup 取入口）
 *   3. 探索小众歌曲     distribution/create，10 次 × 150 = 1500/天
 *
 * 依赖：只用 Node 内置模块（crypto / https / zlib / fs），无需 axios、无需 crypto-js。
 *
 * 用法：
 *   node yunbei.js                    # 全跑（看视频 1 轮 + 歌曲任务）
 *   node yunbei.js --rounds 3         # 看视频 3 轮
 *   node yunbei.js --only-video       # 只跑看视频
 *   node yunbei.js --only-song        # 只跑探索小众歌曲
 *   node yunbei.js --cookie "MUSIC_U=..."   # 直接传 cookie（否则读 cookie.txt / YB_COOKIE）
 *   node yunbei.js --dry              # 只读状态，不做任何领取
 *
 * 环境变量：YB_COOKIE、YB_L2_GAP（追加间隔，默认 12 秒）、YB_WATCH_GAP（轮间隔，默认 12 秒）
 */

'use strict'

const https = require('https')
const crypto = require('crypto')
const zlib = require('zlib')
const fs = require('fs')
const path = require('path')

// ════════════════════════════════════════════════════════════
// 常量
// ════════════════════════════════════════════════════════════

const HOST = 'interface3.music.163.com'
const EAPI_KEY = Buffer.from('e82ckenh8dichen8', 'utf8')
const AD_POSITION = '400002'
const SONG_TASK_NAME = '探索小众歌曲'
const SONG_TASK_MAX = 10
const SONG_TASK_POINT = 150

// ════════════════════════════════════════════════════════════
// 加密层（内置）
// ════════════════════════════════════════════════════════════

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex')

function aesEcbEncrypt(key, plain) {
  const c = crypto.createCipheriv(`aes-${key.length * 8}-ecb`, key, Buffer.alloc(0))
  return Buffer.concat([c.update(Buffer.from(plain)), c.final()])
}

function aesEcbDecrypt(key, buf) {
  const d = crypto.createDecipheriv(`aes-${key.length * 8}-ecb`, key, Buffer.alloc(0))
  d.setAutoPadding(false)
  let out = Buffer.concat([d.update(buf), d.final()])
  const pad = out[out.length - 1]
  if (pad > 0 && pad <= 16) out = out.subarray(0, out.length - pad)
  return out
}

/** eapi: params = hex(AES-ECB(key, "<uri>-36cd479b6b5-<json>-36cd479b6b5-<md5>")) */
function eapiParams(uri, data) {
  const text = JSON.stringify(data)
  const digest = md5(`nobody${uri}use${text}md5forencrypt`)
  return aesEcbEncrypt(EAPI_KEY, `${uri}-36cd479b6b5-${text}-36cd479b6b5-${digest}`).toString('hex')
}

/** 响应可能是明文 JSON / 裸 AES 密文 / base64(gzip(json)) */
function decodeResp(buf) {
  const txt = buf.toString('utf8').trim()
  if (txt.startsWith('{')) {
    try {
      return JSON.parse(txt)
    } catch (_) {}
  }
  const asJson = (plain) => {
    let p = plain
    if (p[0] === 0x1f && p[1] === 0x8b) {
      try {
        p = zlib.gunzipSync(p)
      } catch (_) {}
    }
    const s = p.toString('utf8')
    if (s.trim().startsWith('{')) {
      try {
        return JSON.parse(s)
      } catch (_) {}
    }
    try {
      const b = Buffer.from(s.trim(), 'base64')
      let g = b
      if (g[0] === 0x1f && g[1] === 0x8b) g = zlib.gunzipSync(g)
      const s2 = g.toString('utf8')
      if (s2.trim().startsWith('{')) return JSON.parse(s2)
    } catch (_) {}
    return null
  }
  if (buf.length && buf.length % 16 === 0) {
    try {
      const j = asJson(aesEcbDecrypt(EAPI_KEY, buf))
      if (j) return j
    } catch (_) {}
  }
  for (const enc of ['hex', 'base64']) {
    try {
      const raw = enc === 'hex' ? Buffer.from(txt, 'hex') : Buffer.from(txt, 'base64')
      if (!raw.length || raw.length % 16) continue
      const j = asJson(aesEcbDecrypt(EAPI_KEY, raw))
      if (j) return j
    } catch (_) {}
  }
  throw new Error('响应解密失败: ' + txt.slice(0, 100))
}

// ════════════════════════════════════════════════════════════
// 配置 / cookie
// ════════════════════════════════════════════════════════════

const argv = process.argv.slice(2)
const flag = (n) => argv.includes('--' + n)
const opt = (n, d) => {
  const i = argv.indexOf('--' + n)
  return i >= 0 ? argv[i + 1] : d
}

/**
 * 读取账号列表
 *   格式：备注#cookie&备注2#cookie2
 *   cookie 里用分号分隔字段；账号之间用 & 分隔；# 前是备注（可省略）
 */
function loadCookies() {
  const inline = opt('cookie')
  let raw = inline || process.env.YB_COOKIE || ''
  if (!raw) {
    for (const p of [path.join(__dirname, 'cookie.txt'), path.join(process.cwd(), 'cookie.txt')]) {
      if (fs.existsSync(p)) {
        raw = fs.readFileSync(p, 'utf8').trim()
        break
      }
    }
  }
  if (!raw) throw new Error('缺少 cookie：用 --cookie 传入，或放 cookie.txt，或设 YB_COOKIE')

  return String(raw)
    .split('&')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((item) => {
      const i = item.indexOf('#')
      if (i < 0) return { name: '', cookie: item }
      return { name: item.slice(0, i).trim(), cookie: item.slice(i + 1).trim() }
    })
}

/** 当前账号上下文（多账号时由 setAccount 切换） */
const CTX = { name: '', cookie: '', ck: {}, deviceId: '', oaid: '', musicU: '' }

function parseCookie(str) {
  const o = {}
  for (const kv of String(str).split(';')) {
    const i = kv.indexOf('=')
    if (i > 0) o[kv.slice(0, i).trim()] = kv.slice(i + 1).trim()
  }
  return o
}

function setAccount(cookie, name = '') {
  CTX.cookie = cookie
  CTX.ck = parseCookie(cookie)
  CTX.deviceId = CTX.ck.deviceId || CTX.ck.sDeviceId || ''
  CTX.oaid = CTX.ck.oaid || ''
  CTX.musicU = CTX.ck.MUSIC_U || ''
  CTX.name = name || (CTX.musicU ? CTX.musicU.slice(-6) : '未知')
}

/** 账号 uid：优先 YB_UID，其次从 NMCID 解析（形如 xxx.1796035650892.01.4） */
function uidOf() {
  const m = (CTX.ck.NMCID || '').match(/\.(\d{10,})\./)
  return Number(process.env.YB_UID || (m && m[1]) || 0)
}

// ════════════════════════════════════════════════════════════
// HTTP
// ════════════════════════════════════════════════════════════

function request(uri, data, extraHeaders = {}) {
  const body = 'params=' + encodeURIComponent(eapiParams(uri, data))
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    'user-agent':
      'NeteaseMusic/9.6.35.261123203144(9006035);Dalvik/2.1.0 (Linux; U; Android 13; KB2000 Build/RKQ1.211119.001)',
    'x-music-u': CTX.musicU,
    'x-deviceid': CTX.deviceId,
    'x-sdeviceid': CTX.deviceId,
    'x-os': 'android',
    'x-osver': '13',
    'x-appver': '9.6.35',
    'x-buildver': '261123203144',
    'x-aeapi': 'true',
    'x-music-loc-site': '300_rn-cloudshell-center@index',
    cmpageid: 'page_new_cloud_center_homepage',
    cookie: CTX.cookie,
    'accept-encoding': 'gzip',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  }
  return new Promise((resolve) => {
    const req = https.request(
      { host: HOST, path: '/eapi' + uri.replace(/^\/api/, ''), method: 'POST', headers, timeout: 15000 },
      (res) => {
        const ch = []
        res.on('data', (d) => ch.push(d))
        res.on('end', () => {
          let buf = Buffer.concat(ch)
          if (buf[0] === 0x1f && buf[1] === 0x8b) {
            try {
              buf = zlib.gunzipSync(buf)
            } catch (_) {}
          }
          try {
            resolve({ status: res.statusCode, json: decodeResp(buf) })
          } catch (e) {
            resolve({ status: res.statusCode, json: { code: -1, message: e.message } })
          }
        })
      },
    )
    req.on('error', (e) => resolve({ status: 0, json: { code: -1, message: e.message } }))
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.write(body)
    req.end()
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const J = (s) => {
  if (typeof s !== 'string') return s
  try {
    return JSON.parse(s)
  } catch (_) {
    return s
  }
}

// ════════════════════════════════════════════════════════════
// xeapi 通道（新版接口：H5 任务、预约、红包雨、浏览会员中心等）
// ════════════════════════════════════════════════════════════
//
// 与 eapi 的区别：请求体是 C / S / R 三段
//   C = base64url( AES-128-ECB(dynamicKey, midTransform(AES-128-ECB(staticKey, plaintext))) )
//   S = base64( ephemeralPub(32) | iv(12) | AES-128-GCM(sharedKey, "dynamicKey|os|sk") | tag(16) )
//   R = base64( AES-128-ECB(staticKey, "version|sessionId") )
// 公钥从 /api/bsr/sk/get 现拉（encryptedData 用 staticKey 解）
// 响应：AES-128-ECB(e82ckenh8dichen8) 解密，可能 gzip

const XEAPI_HOST = 'interface.music.163.com'
const XEAPI_STATIC_KEY = Buffer.from(
  'ab1d5a430f6bb04a3f01e81ddd72bd916d5ce591248ac128714806d7f8fb1b84',
  'hex',
)
const XEAPI_SIGN_KEY =
  'mUHCwVNWJbunMqAHf5MImuirT6plvs6VSFW62MGHstFQxhBGdEoIhLItH3djc4+FB/OKty3+lL2rGeoFBpVe5g=='
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

const XEAPI = { key: null, sessionId: '', sessionKey: '' }

/** 通用 POST（可指定 host），返回 { status, buf } */
function postRaw(host, pathname, body, headers) {
  return new Promise((resolve) => {
    const req = https.request(
      { host, path: pathname, method: 'POST', headers, timeout: 15000 },
      (res) => {
        const ch = []
        res.on('data', (d) => ch.push(d))
        res.on('end', () => {
          let buf = Buffer.concat(ch)
          if (buf[0] === 0x1f && buf[1] === 0x8b) {
            try {
              buf = zlib.gunzipSync(buf)
            } catch (_) {}
          }
          resolve({ status: res.statusCode, buf, headers: res.headers })
        })
      },
    )
    req.on('error', (e) => resolve({ status: 0, buf: Buffer.from(String(e.message)), headers: {} }))
    req.on('timeout', () => req.destroy(new Error('timeout')))
    if (body) req.write(body)
    req.end()
  })
}

function midTransform(ciphertext) {
  const rand = crypto.randomBytes(16)
  const xored = Buffer.alloc(ciphertext.length)
  for (let i = 0; i < ciphertext.length; i++) xored[i] = ciphertext[i] ^ rand[i & 0x0f]
  const rot = xored.length ? (rand[0] & 0x0f) % xored.length : 0
  return Buffer.concat([rand, xored.subarray(rot), xored.subarray(0, rot)])
}

function deriveXeapiKey(sharedSecret, ephemeralPublicKey) {
  const prk = crypto
    .createHmac('sha256', Buffer.alloc(32))
    .update(sharedSecret.length ? sharedSecret : Buffer.alloc(32))
    .digest()
  return crypto
    .createHmac('sha256', prk)
    .update(Buffer.concat([ephemeralPublicKey, Buffer.from([1])]))
    .digest()
    .subarray(0, 16)
}

/** 拉 xeapi 公钥（每次进程内缓存） */
async function xeapiKey() {
  if (XEAPI.key) return XEAPI.key
  const nonce = Array.from({ length: 16 }, () => Math.floor(Math.random() * 10)).join('')
  const timestamp = String(Date.now())
  const signature = crypto
    .createHmac('sha256', XEAPI_SIGN_KEY)
    .update(timestamp + nonce)
    .digest('base64')
  const form = new URLSearchParams({
    appVersion: '9.5.61',
    currentKeyVersion: '',
    deviceId: decodeURIComponent(CTX.deviceId || ''),
    nonce,
    os: 'android',
    requestType: 'active',
    signature,
    t1: '',
    t2: '',
    timestamp,
    uid: '',
  }).toString()

  const r = await postRaw(XEAPI_HOST, '/api/bsr/sk/get', form, {
    'content-type': 'application/x-www-form-urlencoded',
    'user-agent':
      'NeteaseMusic/9.6.35.261123203144(9006035);Dalvik/2.1.0 (Linux; U; Android 13; KB2000 Build/RKQ1.211119.001)',
    'content-length': Buffer.byteLength(form),
    cookie: `deviceId=${CTX.deviceId}`,
  })
  const json = JSON.parse(r.buf.toString('utf8'))
  if (json.code !== 200 || !json.data?.encryptedData) throw new Error('xeapi 公钥获取失败: ' + JSON.stringify(json).slice(0, 120))
  const pk = JSON.parse(aesEcbDecrypt(XEAPI_STATIC_KEY, Buffer.from(json.data.encryptedData, 'base64')).toString())
  // sk 是可选字段（部分账号/时段下发为空），只要求 publicKey 存在
  if (!pk.publicKey) throw new Error('xeapi 公钥缺 publicKey: ' + JSON.stringify(pk).slice(0, 120))
  XEAPI.key = pk
  return pk
}

/** 组装 C/S/R */
function xeapiSeal(uri, data) {
  const pk = XEAPI.key
  const bodyData = { ...data }
  delete bodyData.e_r
  const body = Buffer.from(new URLSearchParams(bodyData).toString())
  const fields = { queryString: 'e_r=true' }
  if (body.length) fields.content = body.toString('utf8')
  const plaintext = Buffer.from(JSON.stringify(fields))

  const dynamicKey = XEAPI.sessionKey ? Buffer.from(String(XEAPI.sessionKey)) : crypto.randomBytes(16)

  const inner = aesEcbEncrypt(XEAPI_STATIC_KEY, plaintext)
  const c = aesEcbEncrypt(dynamicKey, midTransform(inner)).toString('base64url')

  const peerKey = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(pk.publicKey, 'base64')]),
    format: 'der',
    type: 'spki',
  })
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519')
  const ephemeralRaw = Buffer.from(publicKey.export({ format: 'der', type: 'spki' })).subarray(-32)
  const shared = crypto.diffieHellman({ privateKey, publicKey: peerKey })
  const aesKey = deriveXeapiKey(shared, ephemeralRaw)
  const iv = crypto.randomBytes(12)
  const gcm = crypto.createCipheriv('aes-128-gcm', aesKey, iv)
  const sealed = Buffer.concat([
    gcm.update(Buffer.from(`${dynamicKey.toString('base64')}|android|${pk.sk || ''}`)),
    gcm.final(),
  ])
  const s = Buffer.concat([ephemeralRaw, iv, sealed, gcm.getAuthTag()]).toString('base64')

  const r = aesEcbEncrypt(XEAPI_STATIC_KEY, Buffer.from(`${pk.version}|${XEAPI.sessionId || ''}`)).toString('base64')
  return { C: c, S: s, R: r, dynamicKey }
}

/** xeapi 请求：POST /xeapi/<uri>，body=C&S&R */
async function requestXeapi(uri, data = {}) {
  await xeapiKey()
  const { C, S, R, dynamicKey } = xeapiSeal(uri, data)
  const body = new URLSearchParams({ C, S, R }).toString()
  const headers = {
    'content-type': 'application/x-www-form-urlencoded',
    'user-agent':
      'NeteaseMusic/9.6.35.261123203144(9006035);Dalvik/2.1.0 (Linux; U; Android 13; KB2000 Build/RKQ1.211119.001)',
    'x-music-u': CTX.musicU,
    'x-deviceid': CTX.deviceId,
    'x-sdeviceid': CTX.deviceId,
    'x-os': 'android',
    'x-osver': '13',
    'x-appver': '9.6.35',
    'x-buildver': '261123203144',
    'x-aeapi': 'true',
    'x-client-enc-state': 'ENCRYPTED',
    'x-music-loc-site': '300_rn-cloudshell-center@index',
    cmpageid: 'page_new_cloud_center_homepage',
    cookie: CTX.cookie,
    'content-length': Buffer.byteLength(body),
  }
  if (CTX.musicU) headers['x-music-u'] = CTX.musicU

  const r = await postRaw(HOST, '/xeapi' + uri.replace(/^\/api/, ''), body, headers)

  // 服务端可能下发会话密钥，后续请求复用
  if (r.headers['x-encr-ssid'] && r.headers['x-encr-sskey']) {
    XEAPI.sessionId = r.headers['x-encr-ssid']
    XEAPI.sessionKey = r.headers['x-encr-sskey']
  }

  let json
  try {
    let plain = aesEcbDecrypt(EAPI_KEY, r.buf)
    if (plain[0] === 0x1f && plain[1] === 0x8b) plain = zlib.gunzipSync(plain)
    json = JSON.parse(plain.toString('utf8'))
  } catch (_) {
    try {
      json = JSON.parse(r.buf.toString('utf8'))
    } catch (e2) {
      json = { code: -1, message: 'xeapi 响应解析失败: ' + r.buf.toString('utf8').slice(0, 100) }
    }
  }
  return { status: r.status, json }
}

// ════════════════════════════════════════════════════════════
// 业务：余额 / 阶段
// ════════════════════════════════════════════════════════════

async function coinAmount() {
  const r = await request('/api/ad/listening/coin/center/coin/info', { e_r: true, header: '{}' })
  const d = r.json?.data || {}
  return num(d.amount)
}

async function stageInfo() {
  const r = await request('/api/ad/listening/new/yunbei/homepage/stage/info', {
    e_r: true,
    entranceType: 'YUNBEI_CENTER',
    header: '{}',
  })
  const d = r.json?.data || {}
  if (!d.actionUrl) return null
  const u = new URL(d.actionUrl.replace('orpheus://', 'https://x/'))
  const pre = J(J(u.searchParams.get('ext'))?.preExtraInfo) || {}
  return {
    idx: d.currentIndex,
    total: d.totalStage,
    source: num(u.searchParams.get('source'), 58),
    pre,
    worth: num(pre?.preRights?.resource?.worth),
  }
}

// ════════════════════════════════════════════════════════════
// 业务：L1 / L2 看视频
// ════════════════════════════════════════════════════════════

function buildAdExt(pre, source) {
  const uid = uidOf()
  const t = Date.now()
  return {
    terminal: 'KB2000',
    network: 1,
    op: 1,
    dev_type: 1,
    resolution: { width: 1080, height: 2165 },
    adReqId: `${uid}_${t}_${Math.floor(Math.random() * 9000) + 1000}`,
    memory: '7893585920',
    disk: '113046827008',
    mobilename: 'KB2000',
    ipv4: process.env.YB_IPV4 || '',
    ipv6: '',
    android_id: decodeURIComponent(CTX.deviceId),
    manufacturer: 'OnePlus',
    lbs: '{"latitude":"4.9E-324","longitude":"4.9E-324"}',
    opensdkVer: 638067200,
    wxApiVer: '671108658',
    wxInstalled: true,
    supportWechatCanvas: true,
    supportQuickApp: true,
    oaid: CTX.oaid,
    newAgent:
      'Mozilla/5.0 (Linux; Android 13; KB2000 Build/RKQ1.211119.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 NeteaseMusic/9.6.35.261123203144',
    useragent:
      'Mozilla/5.0 (Linux; Android 13; KB2000 Build/RKQ1.211119.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 NeteaseMusic/9.6.35.261123203144',
    teenMode: false,
    homePageType: 1,
    sourceFrame: 'note',
    subOsName: '',
    subOsVersion: '',
    extDevJson: '{}',
    bootMark: '41e083fb-5ab7-4a8a-8812-0506e40323eb',
    updateMark: '1796035636.962590462',
    isNativeSampling: false,
    source,
    backupUrl: '',
    preExtraInfo: JSON.stringify(pre),
    bizReportInfo: '',
    rightsCommonExt: JSON.stringify({ entranceUrl: 'rn-cloudshell-center@index' }),
  }
}

function buildDevInfo(adReqId) {
  return {
    terminal: 'KB2000',
    network: 1,
    op: 1,
    dev_type: 1,
    resolution: { width: 1080, height: 2165 },
    adReqId,
    mobilename: 'KB2000',
    manufacturer: 'OnePlus',
    useragent:
      'Mozilla/5.0 (Linux; Android 13; KB2000) NeteaseMusic/9.6.35.261123203144',
    teenMode: false,
    homePageType: 1,
    sourceFrame: 'note',
    subOsName: '',
    subOsVersion: '',
    extDevJson: '{}',
    bootMark: '41e083fb-5ab7-4a8a-8812-0506e40323eb',
    updateMark: '1796035636.962590462',
    isNativeSampling: false,
    seq: 9,
    android_id: decodeURIComponent(CTX.deviceId),
    oaid: CTX.oaid,
  }
}

function buildAdData(ad, ci, adExt, source) {
  const t = Date.now()
  const impressid = `${adExt.adReqId}_${Math.floor(t / 1000)}_${Math.floor(Math.random() * 90) + 10}`
  const gri = J(ad.generalRightsInfo) || {}
  const bsj = J(gri.benefitStatsJson) || {}
  return {
    ad_data: {
      absolutePosition: 0,
      adPosition: num(AD_POSITION),
      adSource: String(ad.adSource || ''),
      ad_loc: num(AD_POSITION),
      adid: String(ad.ad_id),
      appState: 0,
      autoReportClick: false,
      clientTime: t,
      context_info: JSON.stringify(ci),
      dp_app_name: '',
      dspid: String(ci.dsp_id || ''),
      extMonitorInfo: {
        aliAdId: '',
        dspId: String(ci.dsp_id || ''),
        monitorType: '1',
        needClickPosInfo: false,
        reqId: String(ad.reqId || ''),
      },
      id: ad.id,
      imgs: [ad.picUrl || ''],
      impressid,
      incentiveClick: 0,
      invocationStyle: 0,
      isNativeSampling: false,
      is_install: 1,
      location: '10001',
      material: String(ci.material_id || ad.ad_id),
      material_bottom: 0,
      material_unit_id: 0,
      monitors: [{ monitorClick: ad.monitorClick || '', monitorImpress: ad.monitorImpress || '' }],
      mspm: crypto.randomBytes(12).toString('hex'),
      offlineTime: num(ad.offlineTime),
      onlineTime: num(ad.onlineTime),
      page: 'motivational_video_ad',
      pid: '',
      relativePosition: 0,
      requestid: adExt.adReqId,
      resourceType: -1,
      rights_info: JSON.stringify({
        interval: bsj.interval,
        method: bsj.method,
        rightsExtJson: bsj.rightsExtJson,
        stayTime: bsj.stayTime,
        strategy: bsj.strategy,
      }),
      schedule: '',
      serverreqid: String(ci.req_id || ''),
      showTime: 0,
      source,
      target: 'ad_video',
      text: String(ad.text || '').slice(0, 3),
      type: num(ad.type, 400002),
      url: String(ad.urlV2 || ad.url || ''),
    },
    bsj,
    ci,
    impressid,
  }
}

function buildReqParam(ad, ci, built, source, exposureTime, clickTime) {
  const gri = J(ad.generalRightsInfo) || {}
  const lri = J(ad.listeningRightsInfo) || {}
  const bsj = built.bsj || {}
  const rightsExtJson = String(bsj.rightsExtJson || '')
  const sponsor = ad.adSponsor || {}
  const sub = ad.subActionInfo || {}
  return {
    extraRightsGainMethod: num(lri.extraRightsGainMethod),
    rightsExtJson,
    installed: 0,
    extraRightsGainDuration: num(lri.extraRightsGainDuration),
    exposureTime,
    contextInfo: JSON.stringify(ci),
    playContinuously: false,
    appInfo: JSON.stringify({
      avatar: sponsor.avatar || '',
      productName: sponsor.nickname || sub.productName || '',
      pkgName: sub.pkgName || '',
    }),
    rightsGainDuration: num(lri.rightsGainDuration),
    rightsGainType: num(lri.rightsGainType),
    source,
    userId: uidOf(),
    extraRightsType: num(lri.extraRightsType),
    rightsGainMethod: num(bsj.method, num(lri.rightsGainMethod, 1)),
    creativeType: num(ad.creativeType, 1),
    nextRightsGainDuration: num(lri.nextRightsGainDuration),
    sniffTime: 0,
    generalRightsInfo:
      typeof ad.generalRightsInfo === 'string' ? ad.generalRightsInfo : JSON.stringify(ad.generalRightsInfo || {}),
    reqUid: String(ci.req_id || ''),
    preExtraInfo: rightsExtJson,
    bizReportInfo: '',
    adPosition: num(AD_POSITION),
    ext: JSON.stringify({ preExtraInfo: rightsExtJson, bizReportInfo: '' }),
  }
}

/** 一次完整领奖：ad/get → impress → 等 → video → rights/gain */
async function runAdRound(pre, source, label) {
  const adExt = buildAdExt(pre, source)
  const adr = await request('/api/ad/get', {
    adextjson: JSON.stringify(adExt),
    e_r: true,
    header: '{}',
    type_ids: `["${AD_POSITION}_0"]`,
  })
  const ads = adr.json?.ads || {}
  const k = Object.keys(ads)[0]
  if (!k) return { ok: false, code: adr.json?.code, reason: '无广告下发' }

  const ad = ads[k]
  const ex = J(ad.extJson) || {}
  const ci = J(ex.contextInfo) || {}
  const built = buildAdData(ad, ci, adExt, source)
  const devInfo = buildDevInfo(adExt.adReqId)
  const stay = Math.min(Math.max(num(built.bsj?.stayTime, 8), 3), 30)

  const before = await coinAmount()
  const exposureTime = Date.now()
  const imp = await request('/api/ad/monitor/impress', {
    ad_data: JSON.stringify(built.ad_data),
    dev_info: JSON.stringify(devInfo),
    e_r: true,
    header: '{}',
  })
  if (imp.json?.code !== 200) return { ok: false, code: imp.json?.code, phase: 'impress' }

  if (!flag('dry')) await sleep(stay * 1000 + 700)

  const clicked = { ...built.ad_data, clickid: `${built.impressid}_${Date.now()}_1` }
  const iv = await request('/api/ad/monitor/incentive/video', {
    ad_data: JSON.stringify(clicked),
    dev_info: JSON.stringify(devInfo),
    incentive_video: JSON.stringify({ stageType: 2, playDuration: stay * 1000, videoDuration: 29 }),
    e_r: true,
    header: '{}',
  })
  if (iv.json?.code !== 200) return { ok: false, code: iv.json?.code, phase: 'video' }

  const reqParam = buildReqParam(ad, ci, built, source, exposureTime, exposureTime + stay * 1000)
  const g = await request('/api/ad/listening/rights/gain', {
    reqParam: JSON.stringify(reqParam),
    e_r: true,
    header: '{}',
  })
  const after = await coinAmount()
  const gd = g.json?.data || {}
  if (gd.gainFlag === true) return { ok: true, delta: after - before, ad, adData: built.ad_data, devInfo, impressid: built.impressid }
  return { ok: false, code: g.json?.code, msg: gd.showContent, ad, adData: built.ad_data, devInfo, impressid: built.impressid }
}

/** 落地页停留：click + conversion（体验 10 秒） */
async function simulateLanding(round) {
  if (!round?.adData) return
  const adData = { ...round.adData, clickid: `${round.impressid}_${Date.now()}_1` }
  await request('/api/ad/monitor/click', {
    ad_data: JSON.stringify(adData),
    dev_info: JSON.stringify(round.devInfo),
    e_r: true,
    header: '{}',
  })
  for (const a of [10, 13, 11]) {
    await request('/api/ad/monitor/conversion', {
      action_id: String(a),
      ad_data: JSON.stringify(adData),
      channel: 'music',
      dev_info: JSON.stringify(round.devInfo),
      e_r: true,
      header: '{}',
    })
    await sleep(400)
  }
}

/** L2 入口：从 L1 广告的 showElement 取 */
function pickL2(ad) {
  const g = J(ad?.generalRightsInfo) || {}
  const se = g.showElement || {}
  for (const key of ['gainSuccessPopup', 'gainSuccessSkipPopup']) {
    const url = se[key]?.actionUrl
    if (!url) continue
    const u = new URL(url.replace('orpheus://', 'https://x/'))
    const pre = J(J(u.searchParams.get('ext'))?.preExtraInfo) || {}
    if (pre?.behaviorSeqNo) {
      return { source: num(u.searchParams.get('source'), 520), pre, worth: num(pre?.preRights?.resource?.worth) }
    }
  }
  return null
}

async function runVideo(rounds) {
  const l2Gap = num(process.env.YB_L2_GAP, 12) * 1000
  const watchGap = num(process.env.YB_WATCH_GAP, 12) * 1000
  let total = 0
  let lastIdx = -1

  for (let i = 0; i < rounds; i++) {
    const S = await stageInfo()
    if (!S) {
      console.log('  ✗ stage 不可用（今日已满）')
      break
    }
    // 上一轮领完 stage 应该推进；没推进说明服务端没给，继续刷只是空转
    if (i > 0 && S.idx === lastIdx) {
      console.log(`  · stage 未推进（仍 ${S.idx}/${S.total}），停止`)
      break
    }
    if (S.worth <= 0) {
      console.log(`  · worth=${S.worth}，今日额度已尽，停止`)
      break
    }
    lastIdx = S.idx
    console.log(`\n[看视频 ${i + 1}/${rounds}] stage ${S.idx}/${S.total}  worth=${S.worth}`)

    // L1
    const r1 = await runAdRound(S.pre, S.source, 'L1')
    if (!r1.ok) {
      console.log(`  ✗ L1 未到账 code=${r1.code}${r1.msg ? ' ' + r1.msg : ''}`)
      break
    }
    console.log(`  ✓ L1 +${r1.delta} 云贝`)
    total += r1.delta
    await simulateLanding(r1)

    // L2
    const L2 = pickL2(r1.ad)
    if (!L2) {
      console.log('  · L1 广告无 L2 入口，本轮结束')
    } else {
      console.log(`  … 等 ${l2Gap / 1000}s 打 L2（worth=${L2.worth}）`)
      await sleep(l2Gap)
      const r2 = await runAdRound(L2.pre, L2.source, 'L2')
      if (r2.ok) {
        console.log(`  ✓ L2 +${r2.delta} 云贝`)
        total += r2.delta
        await simulateLanding(r2)
      } else {
        console.log(`  ✗ L2 未到账 code=${r2.code}`)
      }
    }
    if (i < rounds - 1) await sleep(watchGap)
  }
  return total
}

// ════════════════════════════════════════════════════════════
// 业务：宝箱（开箱 + 宝箱视频 + 视频追加）
// ════════════════════════════════════════════════════════════
//
// HAR 实测流程（2026-11-30 22:46）：
//   detail/info → { reqUid, countdown, countdownEnded, worth, limit,
//                   adInfo:{ limit, baseSource:523, bonusSource:524, amount, actionUrl } }
//   receive { reqUid }                    → 开箱（只在冷却结束时可用）
//   ad/get source=523 → 视频 → gain(523)   → +adInfo.amount
//   ad/get source=524 → 视频 → gain(524)   → +adInfo.amount，seq 加 "_524"，bonusAmount = 宝箱 worth
//
// 开箱后进入冷却（实测 ~597 秒）。冷却期间开箱会被拒，但宝箱视频可以照刷。

async function chestDetail() {
  const r = await request('/api/new/yunbei/treasure/chest/detail/info', { e_r: true, header: '{}' })
  const d = r.json?.data || {}
  const ad = d.adInfo || {}
  let video = null
  if (ad.actionUrl) {
    const u = new URL(ad.actionUrl.replace('orpheus://', 'https://x/'))
    const pre = J(J(u.searchParams.get('ext'))?.preExtraInfo) || {}
    video = {
      source: num(u.searchParams.get('source'), num(ad.baseSource, 523)),
      pre,
      worth: num(pre?.preRights?.resource?.worth),
      limit: ad.limit === true,
      baseSource: num(ad.baseSource, 523),
      bonusSource: num(ad.bonusSource, 524),
      amount: num(ad.amount),
    }
  }
  return {
    limit: d.limit === true,
    reqUid: d.reqUid || '',
    countdownEnded: d.countdownEnded === true,
    countdown: num(d.countdown),
    worth: num(d.worth),
    video,
  }
}

async function chestSimple() {
  const r = await request('/api/new/yunbei/treasure/chest/simple/info', { e_r: true, header: '{}' })
  const d = r.json?.data || {}
  return { worth: num(d.worth), countdown: num(d.countdown), limit: d.limit === true }
}

async function chestReceive(reqUid) {
  return request('/api/new/yunbei/treasure/chest/receive', { reqUid, e_r: true, header: '{}' })
}

/** 追加通道参数：seq 加 _524 后缀，resource 带 bonusAmount（= 宝箱 worth） */
function buildBonusPre(video, boxWorth, bonusSource) {
  const pre = video.pre || {}
  const res = pre.preRights?.resource || {}
  return {
    ...pre,
    behaviorSeqNo: String(pre.behaviorSeqNo) + '_' + bonusSource,
    preRights: {
      ...pre.preRights,
      resource: {
        ...res,
        bonusAmount: boxWorth,
        extraBonus: 0,
        extraWorth: 0,
        hit: 1,
        newVersion: true,
        time: 0,
      },
      source: bonusSource,
    },
  }
}

/**
 * 宝箱：开箱 + 连续看宝箱视频（刷到服务端不给为止，脚本内不等冷却）
 *
 * 流程（按实际使用口径）：
 *   1. 查一次 detail/info
 *      - countdownEnded=true（没冷却）→ 先开宝箱
 *      - 冷却中 → 不开，直接进入视频
 *   2. 循环看视频，每轮重新 detail/info 拿新 seq（seq 一次性）
 *      直到「没有视频入口」或「视频达上限」为止
 *
 * 追加 524：代码保留，默认不调用（YB_CHEST_BONUS=true 才启用）
 */
async function runChest() {
  let total = 0
  let boxWorth = 0
  const gap = num(process.env.YB_WATCH_GAP, 12) * 1000
  const maxRounds = Math.max(1, num(process.env.YB_CHEST_MAX, 50))
  const allowBonus = String(process.env.YB_CHEST_BONUS || 'false').toLowerCase() === 'true'

  // ── 1) 首次检查 + 需要则开箱 ──
  let dt = await chestDetail()
  if (dt.limit) {
    console.log('  · 宝箱今日已达上限')
    return 0
  }
  boxWorth = dt.worth
  if (dt.countdownEnded && dt.reqUid) {
    console.log(`  宝箱: worth=${dt.worth} 未冷却 → 先开箱`)
    const r = await chestReceive(dt.reqUid)
    if (r.json?.data === true) {
      console.log(`  ✓ 开宝箱 +${dt.worth}`)
      total += dt.worth
    } else {
      console.log(`  ✗ 开箱失败 code=${r.json?.code} ${r.json?.message || ''}`)
    }
    await sleep(1500)
    dt = await chestDetail() // 开箱后重新拿 seq
  } else {
    console.log(`  宝箱: worth=${dt.worth} 冷却中（剩 ${Math.ceil(dt.countdown / 1000)}s）→ 直接看视频`)
  }

  // ── 2) 视频循环：刷到不给为止 ──
  let rounds = 0
  for (let i = 0; i < maxRounds; i++) {
    if (!dt?.video) {
      console.log('  · 服务端已不下发宝箱视频（今日视频额度用完），结束')
      break
    }
    if (dt.video.limit) {
      console.log('  · 宝箱视频已达上限，结束')
      break
    }

    rounds++
    console.log(`\n[宝箱视频 ${rounds}] worth=${dt.video.worth}`)
    const r1 = await runAdRound(dt.video.pre, dt.video.baseSource, '宝箱视频')
    if (!r1.ok) {
      console.log(`  ✗ 未到账 code=${r1.code}${r1.msg ? ' ' + r1.msg : ''}，结束`)
      break
    }
    console.log(`  ✓ +${r1.delta}`)
    total += r1.delta
    await simulateLanding(r1)

    // 追加 524（默认不调用，留底）
    if (allowBonus && dt.video.bonusSource) {
      await sleep(num(process.env.YB_L2_GAP, 12) * 1000)
      const pre2 = buildBonusPre(dt.video, boxWorth || dt.worth, dt.video.bonusSource)
      console.log(`  … 打追加 source=${dt.video.bonusSource} bonus=${boxWorth || dt.worth}`)
      const r2 = await runAdRound(pre2, dt.video.bonusSource, '追加')
      if (r2.ok) {
        console.log(`  ✓ 宝箱追加 +${r2.delta}`)
        total += r2.delta
        await simulateLanding(r2)
      } else {
        console.log(`  ✗ 宝箱追加未到账 code=${r2.code}（当日额度问题，属正常）`)
      }
    }

    // 下一轮的 seq：重新 detail，顺便判断还让不让看
    await sleep(gap)
    dt = await chestDetail()
    if (dt.limit) {
      console.log('  · 宝箱今日已达上限，结束')
      break
    }
  }

  console.log(`  · 宝箱共看 ${rounds} 个视频`)
  return total
}

/**
 * ── 留底：看视频第三层「翻倍奖励」source=400 ──
 *
 * 协议已完全对齐（seq 加 `_400`，resource 带 bonusAmount:128，ad/get 服务端接受并原样回填），
 * 但 rights/gain 始终 2012，实测原样重放 HAR 成功报文也一样，
 * 判断是「该通道当日额度」或「worth 门槛」问题，暂时不调用。
 *
 * 环境变量 YB_L3=true 且 worth>=YB_L3_WORTH 时才会启用（默认关）。
 */
async function runL3Bonus(stage) {
  if (!stage?.pre?.behaviorSeqNo) return 0
  const pre3 = {
    ...stage.pre,
    behaviorSeqNo: `${stage.pre.behaviorSeqNo}_400`,
    commonExt: '{"benefitTabUserType":"BENEFIT_CHANNEL","entranceType":"YUNBEI_CENTER"}',
    preRights: {
      genTime: Date.now(),
      popupNum: 0,
      resource: {
        algExt: stage.pre.preRights?.resource?.algExt || '{"preECPM":932}',
        bonusAmount: num(process.env.YB_L3_BONUS, 128),
        extraBonus: 0,
        extraWorth: 0,
        hit: 1,
        newVersion: true,
        time: 0,
        worth: stage.worth,
      },
      rightType: 6,
      source: 400,
      adUniQueId: Date.now(),
    },
  }
  const r = await runAdRound(pre3, 400, 'L3翻倍')
  if (r.ok) {
    console.log(`  ✓ L3 翻倍 +${r.delta}`)
    return r.delta
  }
  console.log(`  ✗ L3 翻倍未到账 code=${r.code}`)
  return 0
}

// ════════════════════════════════════════════════════════════
// 业务：刮刮乐（前期免费刮 → 后期看广告换次数）
// ════════════════════════════════════════════════════════════
//
// HAR 实测（2026-12-01 01:52）：
//   chance/get   { playId:"4274502" }                    → { totalChance:10, usedChance, remainChance }
//   do/lottery   { activityId:"4274502", checkToken, drawCount:"1",
//                  ext:'{"AD_COIN_CENTER_SOURCE":{"sourceCode":"AD_INCOME_SCRATCH"}}' }
//                → drawPrizeInfoList[].winCount（云贝数）
//   tms-list     { activityPlatformId:"1619002", bizCode:"music.advertisement",
//                  missionIdList:"16677251", ... }        → 阶梯进度
//
// 阶梯奖励（实测 worth）：3 次→88、5 次→188、8 次→388，其余档位是「空+0」
// 每天 10 次刮奖机会；用完后靠看广告换：rights/gain source=70 → "刮奖次数+1"
//
// 实测结论：do/lottery **不需要 checkToken**（不带 token 也能刮中）。
//   返回 455「活动太火爆，请稍后再试，错误码:609」= **次数不足**，不是 token 问题。
//   checkToken 仍可通过 --token 传入（有就带上，没有也能跑）。

const LOTTERY_PLAY_ID = '4274502'
const LOTTERY_STAGE_CODE = 'AD_INCOME_SCRATCH'
const LOTTERY_STAGE_TABLE = { 3: 88, 5: 188, 8: 388 } // 实测阶梯奖励
const LOTTERY_MISSION_ID = '16677251'
const LOTTERY_PLATFORM_ID = '1619002'

/**
 * 抽奖类活动统一配置（刮刮乐 / 好运翻卡 / 扭蛋都是同一套接口，只换 activityId 和 sourceCode）
 *   quota 是每天的次数配额，剩几次由 chance/get 返回
 */
const PLAY_ACTIVITIES = {
  scratch: {
    key: 'scratch',
    name: '刮刮乐',
    playId: '4274502',
    sourceCode: 'AD_INCOME_SCRATCH',
    platformId: '1619002',
    missionId: '16677251',
    quota: 10,
  },
  flip: {
    key: 'flip',
    name: '好运翻卡',
    playId: '4268502',
    sourceCode: 'AD_INCOME_RAFFLE_FLIP',
    platformId: '1617002',
    missionId: '17514252',
    quota: 30,
  },
  gashapon: {
    key: 'gashapon',
    name: '扭蛋抽奖',
    playId: '4236504',
    sourceCode: 'AD_INCOME_GASHAPON',
    platformId: '1607003',
    missionId: '16669252',
    quota: 10,
  },
}

/** 各 source 换到的权益类型（实测） */
const RIGHTS_KIND = {
  65: 'VIP畅听权益',
  70: '刮奖次数',
  81: '翻卡次数',
  83: '翻卡次数',
  85: '刮奖次数',
  88: '扭蛋次数',
}

async function lotteryChance(playId = LOTTERY_PLAY_ID) {
  const r = await request('/api/middle/play/lottery/day/chance/get', {
    e_r: true,
    header: '{}',
    playId,
  })
  const d = r.json?.data || {}
  return { total: num(d.totalChance), used: num(d.usedChance), remain: num(d.remainChance) }
}

async function lotteryDraw(playId, sourceCode, checkToken) {
  const body = {
    activityId: String(playId),
    drawCount: '1',
    e_r: true,
    ext: JSON.stringify({ AD_COIN_CENTER_SOURCE: { sourceCode } }),
    header: '{}',
  }
  if (checkToken) body.checkToken = checkToken
  return request('/api/middle/play/do/lottery', body)
}

/** 阶梯任务进度（3/5/8 次档位） */
async function lotteryMission(platformId = LOTTERY_PLATFORM_ID, missionId = LOTTERY_MISSION_ID) {
  const r = await request('/api/middle/vip/mission/user/progress/tms-list', {
    activityPlatformId: platformId,
    bizCode: 'music.advertisement',
    currentStageFinishedToNextStage: 'true',
    hasRewardDetailInfo: 'false',
    needSubActionCode: 'true',
    missionIdList: missionId,
    e_r: true,
    header: '{}',
  })
  const d = (r.json?.data || [])[0] || {}
  const stages = (d.stageProgressDTOS || []).map((s) => ({
    need: num(s.completeNum),
    status: num(s.stageStatus),
    current: s.isCurrentStage === true,
    worth: num(s.worth),
    name: s.rewardName,
  }))
  return { progress: num(d.progressRate), total: num(d.totalCompleteNum), status: num(d.missionStatus), stages }
}

/** 阶梯状态里挑出「可领却还没领」的档位（status=100 为已领，0 为未达成） */
function lotteryPending(stages) {
  return stages.filter((s) => s.worth > 1 && s.status !== 100)
}

/**
 * 刮刮乐主流程
 * @param {string} token 易盾 checkToken（必需，否则服务端 455）
 */
/**
 * 看广告换权益（刮奖次数等）
 *
 * 一次广告走完 impress → incentive/video，然后依次尝试多个 source 领权益。
 * 实测（HAR #184）：source=70 → showContent "刮奖次数+1"，且这类权益 source 的
 * rightsExtJson 要传空字符串（App 就是这么发的）。
 *
 * @returns {number} 换到的刮奖次数
 */
async function runAdRights(priority = []) {
  const st = await stageInfo()
  if (!st?.pre) {
    console.log('  · 拿不到广告入口，跳过')
    return 0
  }
  const source = st.source || 58
  const adExt = buildAdExt(st.pre, source)
  const adr = await request('/api/ad/get', {
    adextjson: JSON.stringify(adExt),
    e_r: true,
    header: '{}',
    type_ids: `["${AD_POSITION}_0"]`,
  })
  const ads = adr.json?.ads || {}
  const k = Object.keys(ads)[0]
  if (!k) {
    console.log('  · 无广告下发，跳过')
    return 0
  }
  const ad = ads[k]
  const ex = J(ad.extJson) || {}
  const ci = J(ex.contextInfo) || {}
  const built = buildAdData(ad, ci, adExt, source)
  const devInfo = buildDevInfo(adExt.adReqId)
  const stay = Math.min(Math.max(num(built.bsj?.stayTime, 8), 3), 30)

  const exposureTime = Date.now()
  const imp = await request('/api/ad/monitor/impress', {
    ad_data: JSON.stringify(built.ad_data),
    dev_info: JSON.stringify(devInfo),
    e_r: true,
    header: '{}',
  })
  if (imp.json?.code !== 200) {
    console.log(`  · 曝光失败 code=${imp.json?.code}`)
    return 0
  }
  console.log(`  … 看广告 ${stay}s`)
  await sleep(stay * 1000 + 700)

  const clicked = { ...built.ad_data, clickid: `${built.impressid}_${Date.now()}_1` }
  await request('/api/ad/monitor/incentive/video', {
    ad_data: JSON.stringify(clicked),
    dev_info: JSON.stringify(devInfo),
    incentive_video: JSON.stringify({ stageType: 2, playDuration: stay * 1000, videoDuration: 29 }),
    e_r: true,
    header: '{}',
  })

  // 传了 priority 就【只领这几个 source】，绝不顺带领其它模块的次数（避免串场）；
  // 没传才走全量（手动调试用）
  const RIGHTS_SOURCES = priority.length
    ? [...new Set(priority)]
    : [70, 85, 65, 81, 83, 88, 503, 523]
  const gained = { scratch: 0, flip: 0, gashapon: 0, vip: 0 }
  for (const src of RIGHTS_SOURCES) {
    const rp = buildReqParam(ad, ci, built, src, exposureTime, exposureTime + stay * 1000)
    rp.rightsExtJson = ''
    rp.preExtraInfo = ''
    rp.ext = JSON.stringify({ preExtraInfo: '', bizReportInfo: '' })
    const g = await request('/api/ad/listening/rights/gain', {
      reqParam: JSON.stringify(rp),
      e_r: true,
      header: '{}',
    })
    const gd = g.json?.data || {}
    if (g.json?.code === 200 && gd.gainFlag === true) {
      const msg = String(gd.showContent || '')
      const m = msg.match(/次数\s*\+\s*(\d+)/)
      if (m) {
        const n = num(m[1], 1)
        // 70/85 → 刮奖次数；81/83 → 翻卡次数；88 → 扭蛋次数
        if (src === 70 || src === 85) gained.scratch += n
        else if (src === 81 || src === 83) gained.flip += n
        else if (src === 88) gained.gashapon += n
        console.log(`  ✓ source=${src} → ${msg}`)
      } else if (msg) {
        if (src === 65) gained.vip += 1
        console.log(`  ✓ source=${src} → ${msg}`)
      }
    }
    await sleep(700)
  }
  return gained
}

/**
 * 刮刮乐主流程
 * @param {string} token 易盾 checkToken（可选，实测刮奖并不需要）
 */
/**
 * 抽奖类活动通用流程：刮刮乐 / 好运翻卡 共用
 *   免费次数刮完 → 看广告换对应次数 → 继续，直到当日配额刷满或换不到
 */
async function runPlay(actKey, token) {
  const act = PLAY_ACTIVITIES[actKey]
  if (!act) {
    console.log(`  ✗ 未知活动 ${actKey}`)
    return 0
  }

  let ch = await lotteryChance(act.playId)
  console.log(`  ${act.name}次数: 已用 ${ch.used}/${ch.total}，剩 ${ch.remain}`)

  const m = await lotteryMission(act.platformId, act.missionId)
  const hit = m.stages.filter((s) => s.worth > 1)
  if (hit.length) {
    console.log(
      `  阶梯进度 ${m.progress}/${m.total}｜` +
        hit.map((s) => `${s.need}次→${s.worth}(st=${s.status})`).join('  '),
    )
  }

  const quota = ch.total || act.quota
  const target = Math.max(0, quota - ch.used)
  console.log(`  今日还需 ${target} 次（配额 ${quota}，已用 ${ch.used}）`)

  let total = 0
  let drew = 0
  const maxAdRounds = Math.max(1, num(process.env.YB_LOTTERY_AD_ROUNDS, target + 3))
  const allowAd = String(process.env.YB_LOTTERY_AD || 'true').toLowerCase() !== 'false'

  for (let round = 0; round < maxAdRounds && drew < target; round++) {
    let cur = await lotteryChance(act.playId)
    if (cur.remain <= 0) {
      if (!allowAd) {
        console.log('  · 次数用尽（YB_LOTTERY_AD=false，不看广告）')
        break
      }
      console.log(`\n  ── 第 ${round + 1} 轮看广告换次数 ──`)
      // 把本活动需要的 source 优先请求
      const needSrc = act.key === 'scratch' ? [70, 85] : act.key === 'flip' ? [81, 83] : [88]
      const got = await runAdRights(needSrc)
      console.log(
        `  · 本次换到：刮奖 ${got.scratch}｜翻卡 ${got.flip}｜扭蛋 ${got.gashapon}｜VIP权益 ${got.vip}`,
      )
      const need =
        act.key === 'scratch' ? got.scratch : act.key === 'flip' ? got.flip : got.gashapon
      if (need <= 0) {
        console.log(`  · 没换到${act.name}次数，结束`)
        break
      }
      cur = await lotteryChance(act.playId)
      console.log(`  · 当前${act.name}次数 ${cur.remain}`)
      if (cur.remain <= 0) {
        console.log('  · 服务端次数没增加，结束')
        break
      }
    }

    while (cur.remain > 0 && drew < target) {
      const r = await lotteryDraw(act.playId, act.sourceCode, token)
      const d = r.json?.data || {}
      if (r.json?.code === 455) {
        console.log('  · 455：次数已用尽（或临时限流），停止')
        break
      }
      if (r.json?.code !== 200 || !d.drawPrizeInfoList) {
        console.log(`  ✗ 第 ${drew + 1} 次失败 code=${r.json?.code} ${r.json?.message || ''}`)
        break
      }
      const win = (d.drawPrizeInfoList || []).reduce((s, x) => s + num(x.winCount), 0)
      let label = `+${win}`
      if (win <= 0) {
        const map = d.prizeDetailInfoMap || {}
        const first = map[Object.keys(map)[0]] || {}
        label = String(first.prizeName || first.name || '奖品').slice(0, 20)
      }
      drew++
      total += win
      console.log(`  ✓ 第 ${drew} 次${act.name}: ${label}`)
      cur = await lotteryChance(act.playId)
      await sleep(num(process.env.YB_LOTTERY_GAP, 2) * 1000)
    }
  }

  if (drew > 0) {
    const m2 = await lotteryMission(act.platformId, act.missionId)
    console.log(`  · ${act.name}共 ${drew} 次，阶梯进度 ${m2.progress}/${m2.total}`)
    const pend = lotteryPending(m2.stages)
    if (pend.length) {
      console.log(`  · 达到档位未领取: ${pend.map((s) => `${s.need}次→${s.worth}`).join('、')}（App 自动发放）`)
    }
  }
  return total
}

/** 兼容旧调用：只看视频链路里的刮刮乐 */
async function runLottery(token) {
  return runPlay('scratch', token)
}

// ════════════════════════════════════════════════════════════
// 业务：日常任务六件套（全部走 xeapi）
// ════════════════════════════════════════════════════════════
//
// 接口来自 5 份 HAR 实测：
//   预约领云贝    GET info → reward/receive
//   打开应用领云贝 external/ad/info → 看外部广告（上限 20 次）
//   分享歌曲      music/song/share/trigger
//   红包雨        red/packet/info → play（拿 reqUid）→ ad/right/direct/gain/form（换奖）
//   浏览会员中心  yunbei/click/task + middle/page/exposure/report
//   签到          pointmall/user/sign {autoReceive:true}

/** 查任务清单：哪些已完成待领、哪些还没做 */
async function taskSnapshot() {
  const a = await requestXeapi('/api/new/yunbei/task/list/all', { e_r: true, header: '{}' })
  const list = a.json?.data?.data?.taskList || a.json?.data?.taskList || []
  const todo = await requestXeapi('/api/usertool/task/todo/query/v2', { e_r: true, header: '{}' })
  const todoList = (todo.json?.data || {}).yunBeiTaskSimpleVOList || []
  return { list, todo: todoList }
}

/** 领取任务奖励（userTaskId 来自 taskSnapshot） */
async function claimTask(userTaskId, depositCode = 0, period = 0) {
  return requestXeapi('/api/usertool/task/point/receive', {
    userTaskId,
    depositCode,
    period,
    e_r: true,
    header: '{}',
  })
}

/** 打印任务清单 */
async function showTasks() {
  const { list, todo } = await taskSnapshot()
  const claimable = list.filter((x) => Number(x.status) === 100 && x.userTaskId > 0)
  console.log(`  任务中心：可领 ${claimable.length} 个`)
  for (const t of claimable) {
    console.log(`    · ${t.taskCode || t.taskName} ${t.taskPoint}云贝 userTaskId=${t.userTaskId}`)
  }
  const todoList = todo.filter((x) => !x.completed)
  if (todoList.length) {
    console.log(`  待做 ${todoList.length} 个：${todoList.map((x) => x.taskName).join('、')}`)
  }
  return { claimable, todo: todoList }
}


async function runReserve() {
  const r = await requestXeapi('/api/new/yunbei/activity/reserve/info')
  const d = r.json?.data || {}
  console.log(`  预约: type=${d.type} 可领=${d.currentAmount} 冷却=${d.countdown || 0}s`)
  if (!d.reqId) {
    console.log('  · 没有 reqId，无法领取')
    return 0
  }
  if (String(d.type || '').includes('BOOKED') && Number(d.currentAmount) > 0) {
    const g = await requestXeapi('/api/new/yunbei/activity/reserve/reward/receive', { reqId: d.reqId })
    const gd = g.json?.data || {}
    if (g.json?.code === 200) {
      console.log(`  ✓ 预约奖励 +${gd.currentAmount || 0}（source=${gd.source || '-'}）`)
      return num(gd.currentAmount)
    }
    console.log(`  ✗ 领取失败 code=${g.json?.code} ${g.json?.message || ''}`)
    return 0
  }
  // 未预约 → 预约
  const b = await requestXeapi('/api/new/yunbei/activity/reserve/booked', { reqId: d.reqId })
  console.log(`  预约结果: code=${b.json?.code} ${b.json?.message || ''}`)
  return 0
}

/** 2) 打开应用领云贝（外部广告任务） */
async function runExternalAd() {
  const r = await requestXeapi('/api/ad/listening/new/yunbei/external/ad/info')
  const d = r.json?.data || {}
  const info = d.taskInfo || {}
  console.log(
    `  外部广告: 今日 ${info.adWatchCount || 0}/${info.adLimit || 20}，剩余 ${info.remaining ?? '-'}，单次 ${d.worth || 0}`,
  )
  if (!d.adList?.length) {
    console.log('  · 服务端没下发广告，跳过')
    return 0
  }
  console.log('  · 需要走 ad/get + 曝光/观看上报，参数待验证，暂不自动执行')
  return 0
}

/** 3) 分享歌曲到站外 */
async function runShare() {
  // 取一首歌（私人FM）
  const fm = await requestXeapi('/api/v1/radio/get')
  const list = fm.json?.data || []
  const song = Array.isArray(list) && list.length ? list[0] : null
  if (!song?.id) {
    console.log('  · 取不到可分享歌曲')
    return 0
  }
  const r = await requestXeapi('/api/music/song/share/trigger', { songId: song.id, type: 'song' })
  const ok = r.json?.code === 200 && r.json?.data === true
  console.log(`  分享《${song.name || song.id}》→ ${ok ? '✓ 已触发' : `✗ code=${r.json?.code}`}`)
  return 0
}

/** 4) 红包雨 */
async function runRedPacket() {
  const info = await requestXeapi('/api/ad/listening/coin/center/red/packet/info')
  const d = info.json?.data || {}
  const remain = num(d.remainingChance)
  console.log(`  红包雨: 本场 ${d.currentActivity}，剩余 ${remain} 次`)
  if (!d.hasChance || remain <= 0) {
    console.log('  · 本时段没机会')
    return 0
  }
  let total = 0
  let used = 0
  const cap = Math.min(remain, num(process.env.YB_RED_MAX, 6))
  for (let i = 0; i < cap; i++) {
    const p = await requestXeapi('/api/ad/listening/coin/center/red/packet/play', {
      activityId: String(d.currentActivity || 1),
      e_r: true,
      header: '{}',
      userId: '-1',
    })
    const reqUid = p.json?.data
    if (p.json?.code !== 200 || typeof reqUid !== 'string') {
      console.log(`  ✗ 第 ${i + 1} 次 play 失败 code=${p.json?.code}`)
      break
    }
    used++
    // HAR 实测 play → gain 间隔 8 秒，太快会 500
    await sleep(num(process.env.YB_RED_WAIT, 8000))
    const g = await requestXeapi('/api/ad/right/direct/gain/form', {
      bizParams: JSON.stringify({ rank: '4' }),
      e_r: true,
      header: '{}',
      reqUid,
      rightType: '6',
      source: '93',
      userId: '-1',
    })
    if (g.json?.code === 200) {
      const msg = g.json?.data?.showContent || '已领取'
      console.log(`  ✓ 第 ${i + 1} 次: ${msg}`)
    } else {
      console.log(`  ✗ 第 ${i + 1} 次领奖失败 code=${g.json?.code}，停止以免浪费机会`)
      break
    }
    await sleep(1200)
  }
  console.log(`  · 消耗 ${used} 次机会`)
  return total
}

/** 5) 浏览会员中心（H5 任务上报） */
async function runVipCenter() {
  const r1 = await requestXeapi('/api/yunbei/click/task', { e_r: true, header: '{}' })
  console.log(`  云贝点击上报: code=${r1.json?.code} data=${JSON.stringify(r1.json?.data)}`)
  const r2 = await requestXeapi('/api/middle/page/exposure/report', {
    data: JSON.stringify({
      actionType: 'openPage',
      pageCode: 'music_red_vip_center',
      resourceType: 'middleActivity',
    }),
    e_r: true,
    header: '{}',
  })
  console.log(`  会员中心曝光: code=${r2.json?.code} data=${JSON.stringify(r2.json?.data)}`)
  // 回查任务是否下发
  const todo = await requestXeapi('/api/usertool/task/todo/query/v2', { e_r: true, header: '{}' })
  const list = (todo.json?.data || {}).yunBeiTaskSimpleVOList || []
  const hit = list.find((x) => String(x.taskName || '').includes('会员中心'))
  if (hit && hit.userTaskId > 0) {
    console.log(`  ✓ 会员中心任务已下发 userTaskId=${hit.userTaskId}`)
  } else {
    console.log('  · 任务未下发（可能需要真在 App 内停留 15s）')
  }
  return 0
}

/** 6) 签到（从老脚本移植） */
async function runSign() {
  const r = await requestXeapi('/api/pointmall/user/sign', { autoReceive: true, e_r: true, header: '{}' })
  const d = r.json?.data || {}
  if (r.json?.code === 200 && d.sign) {
    console.log(`  ✓ 签到成功 +${d.yunbeiNum || 0} 云贝`)
    return num(d.yunbeiNum)
  }
  if (r.json?.code === 405) {
    console.log('  · 今日已签到（405 操作频繁）')
    return 0
  }
  console.log(`  签到: code=${r.json?.code} ${r.json?.message || ''}`)
  return 0
}

// ════════════════════════════════════════════════════════════
// 业务：探索小众歌曲
// ════════════════════════════════════════════════════════════

async function songTaskStatus() {
  const r = await request('/api/ad/power/yunbei/distribution/list', { e_r: true, header: '{}' })
  const d = r.json?.data || {}
  return {
    times: num(d.times),
    amount: num(d.amount),
    singleAmount: num(d.singleAmount, SONG_TASK_POINT),
  }
}

/** 创建一次完成任务（每次 +singleAmount，云贝延迟入账） */
async function songTaskCreate(point) {
  return request('/api/ad/power/yunbei/distribution/create', {
    yunbeiAmount: point,
    e_r: true,
    header: '{}',
  })
}

async function recommendSongs(limit = 10) {
  const r = await request('/api/ad/power/yunbei/distribution/recommend/song', {
    offset: 0,
    limit,
    e_r: true,
    header: '{}',
  })
  return Array.isArray(r.json?.data) ? r.json.data : []
}

async function runSongTask() {
  const st = await songTaskStatus()
  const remain = Math.max(0, SONG_TASK_MAX - st.times)
  console.log(`\n[探索小众歌曲] 今日 ${st.times}/${SONG_TASK_MAX} 次，已累计 ${st.amount} 云贝，单次 ${st.singleAmount}`)
  if (remain === 0) {
    console.log('  · 今日已达上限')
    return 0
  }

  const songs = await recommendSongs(10)
  if (songs.length) {
    console.log(`  推荐: ${songs.slice(0, 3).map((s) => s.songName).join(' / ')}…`)
  }
  if (flag('dry')) {
    console.log(`  · dry 模式，待做 ${remain} 次`)
    return 0
  }

  let done = 0
  for (let i = 0; i < remain; i++) {
    const r = await songTaskCreate(st.singleAmount)
    if (r.json?.code === 200 && r.json?.data === true) {
      done++
      console.log(`  ✓ 第 ${st.times + done} 次完成（+${st.singleAmount}，延迟入账）`)
    } else {
      console.log(`  ✗ 第 ${st.times + done + 1} 次失败 code=${r.json?.code} ${r.json?.message || ''}`)
      break
    }
    await sleep(2500)
  }
  return done * st.singleAmount
}

// ════════════════════════════════════════════════════════════
// 入口
// ════════════════════════════════════════════════════════════

const BRAND_HEAD = [
  '════════════════════════════════════════════════════════════',
  '  当前脚本来自于 http://script.diyunzz.cn/ 脚本库下载！',
  '  官方青龙脚本群1：712734450',
  '  官方青龙脚本群2：176166044',
  '  项目通知群：1009084941',
  '════════════════════════════════════════════════════════════',
]
const BRAND_TAIL = [
  '════════════════════════════════════════════════════════════',
  '  脚本结束 · 官方青龙脚本库',
  '  官方青龙脚本群1：712734450  |  官方青龙脚本群2：176166044',
  '  项目通知群：1009084941',
  '════════════════════════════════════════════════════════════',
]
function printBrand(lines = BRAND_HEAD) {
  for (const line of lines) console.log(line)
}

async function main() {
  printBrand()
  console.log('云贝任务 · L1/L2 看视频 + 探索小众歌曲')

  let accounts
  try {
    accounts = loadCookies()
  } catch (e) {
    console.error('异常:', e?.stack || e)
    printBrand(BRAND_TAIL)
    process.exit(1)
  }
  if (!accounts.length) {
    console.log('✗ 没有解析到任何账号')
    printBrand(BRAND_TAIL)
    return
  }
  console.log(`账号数: ${accounts.length}`)

  // 模块开关：不写 --only-* 就全跑
  const onlyAny =
    flag('only-video') ||
    flag('only-chest') ||
    flag('only-lottery') ||
    flag('only-flip') ||
    flag('only-gashapon') ||
    flag('only-song')
  const doVideo = onlyAny ? flag('only-video') : true
  const doChest = onlyAny ? flag('only-chest') : true
  const doLottery = onlyAny ? flag('only-lottery') : true
  const doFlip = onlyAny ? flag('only-flip') : true
  const doGashapon = onlyAny ? flag('only-gashapon') : true
  const doSong = onlyAny ? flag('only-song') : true
  const dry = flag('dry')

  // 未完善的模块默认关闭，加 --unfinished（或 --all）才尝试
  const unfinished = flag('unfinished') || flag('all')
  const doDaily = onlyAny ? flag('only-daily') : true
  const doRedPacketTask = unfinished && (!onlyAny || flag('only-daily'))
  const doShareTask = unfinished && (!onlyAny || flag('only-daily'))
  const doVipCenterTask = unfinished && (!onlyAny || flag('only-daily'))
  const doExternalAdTask = unfinished && (!onlyAny || flag('only-daily'))
  const accGap = num(process.env.YB_ACC_GAP, 3) * 1000
  const summary = []

  for (let ai = 0; ai < accounts.length; ai++) {
    const acc = accounts[ai]
    setAccount(acc.cookie, acc.name)
    console.log(`\n${'─'.repeat(52)}`)
    console.log(`──── ${ai + 1}/${accounts.length} · ${CTX.name} ────`)

    if (!CTX.musicU) {
      console.log('  ✗ cookie 里没有 MUSIC_U，跳过')
      summary.push({ name: CTX.name, gain: 0, note: '无 MUSIC_U' })
      continue
    }

    const c0 = await coinAmount()
    const S = await stageInfo()
    console.log(`余额: ${c0}`)
    if (S) console.log(`看视频: stage ${S.idx}/${S.total}，当前 worth ${S.worth}`)
    else console.log('看视频: 今日已满')

    if (dry) {
      console.log('  · dry 模式：只读，不领取')
      if (doVideo && S) {
        const remain = Math.max(0, S.total - S.idx)
        const planned = opt('rounds') ? Math.max(1, num(opt('rounds'))) : Math.max(1, remain)
        console.log(`  看视频：计划 ${planned} 轮（剩余阶段 ${remain}）`)
      }
      if (doChest) {
        const dt = await chestDetail()
        const cd = dt.countdownEnded ? '可开箱' : `冷却 ${Math.ceil(dt.countdown / 1000)}s`
        console.log(
          `  宝箱：worth=${dt.worth} ${cd}｜视频 worth=${dt.video?.worth ?? '-'} 上限=${dt.video?.limit ? '是' : '否'}`,
        )
      }
      if (doSong) {
        const st = await songTaskStatus()
        console.log(`  探索小众歌曲：${st.times}/${SONG_TASK_MAX} 次，累计 ${st.amount} 云贝，可做 ${Math.max(0, SONG_TASK_MAX - st.times)} 次`)
      }
      if (doLottery) {
        const lch = await lotteryChance(PLAY_ACTIVITIES.scratch.playId)
        const lm = await lotteryMission(PLAY_ACTIVITIES.scratch.platformId, PLAY_ACTIVITIES.scratch.missionId)
        console.log(
          `  刮刮乐：已刮 ${lch.used}/${lch.total}，剩 ${lch.remain}，今日还需 ${Math.max(0, lch.total - lch.used)} 次｜阶梯 ${lm.progress}/${lm.total}`,
        )
      }
      if (doFlip) {
        const fch = await lotteryChance(PLAY_ACTIVITIES.flip.playId)
        const fm = await lotteryMission(PLAY_ACTIVITIES.flip.platformId, PLAY_ACTIVITIES.flip.missionId)
        console.log(
          `  好运翻卡：已翻 ${fch.used}/${fch.total}，剩 ${fch.remain}，今日还需 ${Math.max(0, fch.total - fch.used)} 次｜阶梯 ${fm.progress}/${fm.total}`,
        )
      }
      if (doGashapon) {
        const gch = await lotteryChance(PLAY_ACTIVITIES.gashapon.playId)
        const gm = await lotteryMission(PLAY_ACTIVITIES.gashapon.platformId, PLAY_ACTIVITIES.gashapon.missionId)
        console.log(
          `  扭蛋抽奖：已抽 ${gch.used}/${gch.total}，剩 ${gch.remain}，今日还需 ${Math.max(0, gch.total - gch.used)} 次｜阶梯 ${gm.progress}/${gm.total}`,
        )
      }
      summary.push({ name: CTX.name, gain: 0, note: 'dry' })
      continue
    }

    // 各模块互相隔离：任何一个抛异常都不影响后面的模块
    const runModule = async (name, fn) => {
      try {
        return (await fn()) || 0
      } catch (e) {
        console.log(`  ✗ ${name} 异常：${e?.message || e}（跳过，继续下一个模块）`)
        return 0
      }
    }

    let gain = 0
    if (doVideo) {
      const remainStages = S ? Math.max(0, S.total - S.idx) : 0
      const planned = opt('rounds') ? Math.max(1, num(opt('rounds'))) : Math.max(1, remainStages)
      console.log(
        opt('rounds')
          ? `  · 按参数跑 ${planned} 轮`
          : `  · 按剩余阶段自动跑 ${planned} 轮（${S ? S.total + '-' + S.idx : '?'}）`,
      )
      gain += await runModule('看视频', () => runVideo(planned))
    }
    if (doChest) {
      console.log('\n[宝箱]')
      gain += await runModule('宝箱', () => runChest())
    }
    if (doLottery) {
      console.log('\n[刮刮乐]')
      gain += await runModule('刮刮乐', () =>
        runPlay('scratch', opt('token') || process.env.YB_LOTTERY_TOKEN || ''),
      )
    }
    if (doFlip) {
      console.log('\n[好运翻卡]')
      gain += await runModule('好运翻卡', () =>
        runPlay('flip', opt('token') || process.env.YB_LOTTERY_TOKEN || ''),
      )
    }
    if (doGashapon) {
      console.log('\n[扭蛋抽奖]')
      gain += await runModule('扭蛋抽奖', () =>
        runPlay('gashapon', opt('token') || process.env.YB_LOTTERY_TOKEN || ''),
      )
    }
    if (doSong) {
      console.log('\n[探索小众歌曲]')
      gain += await runModule('探索小众歌曲', () => runSongTask())
    }
    if (doDaily) {
      console.log('\n[签到]')
      gain += await runModule('签到', () => runSign())
      console.log('\n[预约领云贝]')
      gain += await runModule('预约领云贝', () => runReserve())
    }
    if (doRedPacketTask) {
      console.log('\n[红包雨 · 未完善]')
      await runModule('红包雨', () => runRedPacket())
    }
    if (doShareTask) {
      console.log('\n[分享歌曲 · 未完善]')
      await runModule('分享歌曲', () => runShare())
    }
    if (doVipCenterTask) {
      console.log('\n[浏览会员中心 · 未完善]')
      await runModule('浏览会员中心', () => runVipCenter())
    }
    if (doExternalAdTask) {
      console.log('\n[打开应用领云贝 · 未完善]')
      await runModule('打开应用', () => runExternalAd())
    }

    await sleep(1200)
    const c1 = await coinAmount()
    console.log(`  余额 ${c0} -> ${c1}（${c1 - c0 >= 0 ? '+' : ''}${c1 - c0}）`)
    summary.push({ name: CTX.name, gain: c1 - c0, note: `任务累计 ${gain}` })

    if (ai < accounts.length - 1 && accGap > 0) await sleep(accGap)
  }

  console.log('\n' + '═'.repeat(52))
  console.log('汇总')
  for (const s of summary) {
    console.log(`  ${s.name.padEnd(14)} ${s.gain >= 0 ? '+' : ''}${s.gain}  (${s.note})`)
  }
  console.log('═'.repeat(52))
  printBrand(BRAND_TAIL)
}

if (require.main === module) {
  main().catch((e) => {
    console.error('异常:', e?.stack || e)
    try {
      printBrand(BRAND_TAIL)
    } catch (_) {}
    process.exit(1)
  })
}

// 供外部引用（模块化）：测试脚本可 require 后单独调某个模块
module.exports = {
  eapiParams,
  decodeResp,
  request,
  requestXeapi,
  xeapiKey,
  coinAmount,
  stageInfo,
  runVideo,
  runChest,
  runL3Bonus,
  runPlay,
  PLAY_ACTIVITIES,
  runLottery,
  runAdRights,
  lotteryChance,
  lotteryDraw,
  lotteryMission,
  lotteryPending,
  runSongTask,
  runReserve,
  runExternalAd,
  runShare,
  runRedPacket,
  runVipCenter,
  runSign,
  showTasks,
  claimTask,
  taskSnapshot,
  chestDetail,
  chestSimple,
  chestReceive,
  buildBonusPre,
  buildAdExt,
  buildDevInfo,
  buildAdData,
  buildReqParam,
  runAdRound,
  simulateLanding,
  pickL2,
  loadCookies,
  setAccount,
  uidOf,
  CTX,
}

// 当前脚本来自于 http://script.diyunzz.cn/ 脚本库下载！
// 官方青龙脚本群1：712734450
// 官方青龙脚本群2：176166044
// 项目通知群：1009084941
// 脚本库中的所有脚本文件均来自热心网友上传和互联网收集。
// 脚本库仅提供文件上传和下载服务，不提供脚本文件的审核。
// 您在使用脚本库下载的脚本时自行检查判断风险。
// 所涉及到的 账号安全、数据泄露、设备故障、软件违规封禁、财产损失等问题及法律风险，与脚本库无关！均由开发者、上传者、使用者自行承担。