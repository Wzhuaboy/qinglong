//ksck=cookie#salt，备注#cookie#salt，cookie#salt#socks5://ip:port，备注#cookie#salt#socks5://user:pass@ip:port
//Task=box,look
//ROUNDS=执行轮数，默认35
//MAX_CONCURRENCY=并发线程数，默认888
//COIN_LIMIT=总金币数量，默认300000
//SINGLE_ACCOUNT_COIN_LIMIT=单账号累计金币上限，默认150000
//LOW_REWARD_LIMIT=连续低奖励次数停止，默认3
//KS_CONTINUE_ENABLE=是否开启追加广告，默认true
//KS_CONTINUE_MAX_COUNT=追加广告最大次数，默认3
//KS_EXTRA_TASK_ENABLE=是否开启额外任务翻倍，默认true
//SCRIPT_TITLE='小飞独享版'可替换
const ENABLE_COLOR_MANUALLY = true;
const ENABLE_COLOR = ENABLE_COLOR_MANUALLY;
const request = require("request");
const querystring = require("querystring");
const { SocksProxyAgent } = require("socks-proxy-agent");
process.noDeprecation = true;

// ============ 签名系统双端 ============
const SIGN_API = {
  NEBULA: "http://111.170.175.18:3000"
};
const Sign = {
  getEncSign: async (base64Data) => {
    try {
      const result = await sendRequest({
        method: "POST",
        url: `${SIGN_API.NEBULA}/encsign`,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: base64Data }),
        timeout: 12000,
      }, null, "获取enc签名");
      return result?.status ? result.data : null;
    } catch (e) { return null; }
  },
  getNsSign: async (reqInfo) => {
    try {
      const result = await sendRequest({
        method: "POST",
        url: `${SIGN_API.NEBULA}/nssig`,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          path: reqInfo.urlpath, 
          data: reqInfo.reqdata, 
          salt: reqInfo.salt 
        }),
        timeout: 12000,
      }, null, "获取ns签名");
      if (result?.data) {
        return { 
          sig: result.data.sig, 
          __NStokensig: result.data.nstokensig, 
          __NS_sig3: result.data.nssig3, 
          __NS_xfalcon: result.data.nssig4 || result.data.xfalcon || "" 
        };
      }
      return null;
    } catch (e) { return null; }
  }
};

// ============ 广告解析（直播翻倍+追加识别） ============
const AdParser = {
  parse: (adRawData) => {
    const result = {
      title: "", expectedCoin: 1, creativeId: "", llsid: "",
      hasRewardEnd: false, isMultiple: false, multiple: 1,
      baseCoin: 1, hasExtraTask: false
    };
    if (!adRawData?.ad) return result;
    result.creativeId = adRawData.ad.creativeId || "";
    result.llsid = (adRawData.exp_tag || "").split("/")[1]?.split("_")?.[0] || "";
    // 基础预计金币
    try {
      const extData = JSON.parse(adRawData.ad.extData || "{}");
      result.expectedCoin = Math.floor(Number(extData.awardCoin) || 0);
    } catch (e) {}
    if (result.expectedCoin === 0) {
      const inspire = adRawData.ad.adDataV2?.inspirePersonalize || adRawData.ad.adDataV2?.inspireAdInfo?.inspirePersonalize;
      result.expectedCoin = Math.floor(Number(inspire?.awardValue || inspire?.neoValue || 1));
    }
    // 直播翻倍奖励（意外翻倍）
    try {
      let inspireInfo = null;
      const ad = adRawData.ad || {};
      if (adRawData.liveInspireAwardInfo) inspireInfo = adRawData.liveInspireAwardInfo;
      else if (ad.liveInspireAwardInfo) inspireInfo = ad.liveInspireAwardInfo;
      else if (ad.adDataV2?.inspireAdInfo?.liveInspireAwardInfo) inspireInfo = ad.adDataV2.inspireAdInfo.liveInspireAwardInfo;
      
      if (inspireInfo?.enableLiveInspireAwardCoinMultiple === true) {
        const amount = inspireInfo.liveInspireAwardCoinAmount;
        if (amount && amount > 0) {
          result.isMultiple = true;
          result.multiple = inspireInfo.liveInspireAwardCoinMultiple;
          result.baseCoin = inspireInfo.liveInspireAwardCoinCount;
          result.expectedCoin = Math.floor(Number(amount));
        }
      }
    } catch (e) {}
    // 额外任务标记
    try {
      const templates = adRawData.ad.adDataV2?.templateDatas;
      if (templates && Array.isArray(templates)) {
        result.hasExtraTask = templates.some(t => t.resourceType === 1);
      }
    } catch (e) {}
    // 是否可追加
    result.hasRewardEnd = adRawData.ad.adDataV2?.onceAgainRewardInfo?.hasMore || false;
    return result;
  }
};

// ============ 功能配置 ============
const FUNCTION_CONFIG = {
  CONTINUE_AD_ENABLE: process.env.KS_CONTINUE_ENABLE !== "false",
  EXTRA_TASK_ENABLE: process.env.KS_EXTRA_TASK_ENABLE !== "false",
  AUTO_CHANGE_DID_ENABLE: process.env.ENABLE_DID_CHANGE === "1"
};
const CONTINUE_CONFIG = {
  MAX_COUNT: parseInt(process.env.KS_CONTINUE_MAX_COUNT || "3", 10) || 3,
  WATCH_MIN: parseInt(process.env.KS_CONTINUE_WATCH_MIN || "35", 10) || 35,
  WATCH_MAX: parseInt(process.env.KS_CONTINUE_WATCH_MAX || "48", 10) || 48,
  REST_MIN: 2000,
  REST_MAX: 4000
};

// ============ 辅助函数 ============
function formatAccountName(nickname, remark) {
  if (remark) return `【${remark}】`;
  if (!nickname || nickname.length <= 4) return `【${nickname || '未知'}】`;
  return `【${nickname.substring(0, 2)}**${nickname.substring(nickname.length - 2)}】`;
}

const MAX_DID_CHANGE_COUNT = 1;

function getTasksToExecute() {
  const taskEnv = process.env.Task;
  const validTasks = ["box", "look"];
  if (!taskEnv) return validTasks;
  const tasks = taskEnv.split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
  const filtered = tasks.filter(t => validTasks.includes(t));
  return filtered.length ? filtered : validTasks;
}

function parseAccountConfig(configString) {
  const parts = String(configString || "").trim().split("#");
  if (parts.length < 2) return null;
  let remark = null, cookie, salt, proxyUrl = null;
  
  if (parts.length === 4) [remark, cookie, salt, proxyUrl] = parts;
  else if (parts.length === 3) {
    if (parts[2].includes("socks5://") || parts[2].includes("|")) [cookie, salt, proxyUrl] = parts;
    else [remark, cookie, salt] = parts;
  } else if (parts.length === 2) [cookie, salt] = parts;
  else return null;
  if (proxyUrl) {
    if (proxyUrl.includes("|")) {
      const [ip, port, username, password] = proxyUrl.split("|");
      proxyUrl = `socks5://${username}:${password}@${ip}:${port}`;
    } else if (!/^socks5:\/\/.+/i.test(proxyUrl)) {
      proxyUrl = null;
    }
  }
  return { remark: remark || null, salt, cookie, proxyUrl };
}

function loadAccountsFromEnv() {
  const accounts = [];
  const seen = new Set();
  let count = 0;
  const maxIndex = parseInt(process.env.MAX_KSCK_INDEX || "666", 10) || 666;
  const ksck = process.env.ksck;
  if (ksck) {
    ksck.split("&").map(c => c.trim()).filter(Boolean).forEach(cfg => {
      if (!seen.has(cfg)) {
        const acc = parseAccountConfig(cfg);
        if (acc) { acc.index = ++count; acc.source = "ksck"; accounts.push(acc); seen.add(cfg); }
      }
    });
  }
  for (let i = 1; i <= maxIndex; i++) {
    const key = `ksck${i}`;
    const cfg = process.env[key]?.trim();
    if (cfg && !seen.has(cfg)) {
      const acc = parseAccountConfig(cfg);
      if (acc) { acc.index = ++count; acc.source = key; accounts.push(acc); seen.add(cfg); }
    }
  }
  return accounts;
}

const accountConfigs = loadAccountsFromEnv();
const accountCount = accountConfigs.length;
const tasksToExecute = getTasksToExecute();
const coinLimitDefault = parseInt(process.env.COIN_LIMIT || "300000", 10) || 300000;
const maxRoundsDefault = parseInt(process.env.ROUNDS || "35", 10) || 35;
const lowRewardLimitDefault = parseInt(process.env.LOW_REWARD_LIMIT || "3", 10) || 3;
const DEFAULT_CONCURRENCY = 888;
const MAX_CONCURRENCY_LIMIT = 888;
const userConcurrency = parseInt(process.env.MAX_CONCURRENCY, 10);
const maxConcurrency = isNaN(userConcurrency) ? DEFAULT_CONCURRENCY : Math.min(Math.max(userConcurrency, 1), MAX_CONCURRENCY_LIMIT);
const singleAccountCoinLimit = parseInt(process.env.SINGLE_ACCOUNT_COIN_LIMIT || "150000", 10) || 150000;

// ============ 启动界面 ============
const SCRIPT_TITLE = (process.env.SCRIPT_TITLE || "小飞独享版").trim();
console.log("\n═══════════════════════════════════════");
console.log(`           💮 ${SCRIPT_TITLE} 💮`);
console.log("═══════════════════════════════════════");
if (accountCount === 0) { console.log("❌ 没有找到有效账号"); process.exit(1); }
console.log(`\n🎯 执行任务 (${tasksToExecute.length}个)`);
const taskNames = { box: "宝箱广告", look: "观看广告" };
tasksToExecute.forEach(t => console.log(`├─ ✅ ${taskNames[t]}`));
console.log(`\n⚙️ 核心功能`);
console.log(`├─ ✅ 直播翻倍奖励（意外翻倍）`);
console.log(`├─ ${FUNCTION_CONFIG.CONTINUE_AD_ENABLE ? "✅" : "⚪"} 追加广告（${CONTINUE_CONFIG.MAX_COUNT}次）`);
console.log(`├─ ${FUNCTION_CONFIG.EXTRA_TASK_ENABLE ? "✅" : "⚪"} 额外任务翻倍`);
console.log(`├─ ✅ 低奖励检测(1/10金币)`);
console.log(`├─ ✅ 总金币上限: ${coinLimitDefault}`);
console.log(`└─ ✅ 单号上限: ${singleAccountCoinLimit}`);
console.log(`\n📈 运行参数`);
console.log(`├─ 执行轮数: ${maxRoundsDefault}`);
console.log(`├─ 并发数量: ${maxConcurrency}`);
console.log(`└─ 任务间隔: 随机`);
console.log("\n═══════════════════════════════════════");
if (accountCount > MAX_CONCURRENCY_LIMIT) {
  console.log(`❌ 账号数超出上限，最多${MAX_CONCURRENCY_LIMIT}个`);
  process.exit(1);
}

function generateKuaishouDid() {
  try {
    const hex = "0123456789abcdef";
    let id = "";
    for (let i = 0; i < 16; i++) id += hex.charAt(Math.floor(Math.random() * 16));
    return "ANDROID_" + id;
  } catch (e) {
    return "ANDROID_" + Date.now().toString(16).toUpperCase().substring(0, 16);
  }
}

async function sendRequest(opts, proxyUrl = null) {
  const finalOpts = { ...opts };
  if (proxyUrl) {
    try { finalOpts.agent = new SocksProxyAgent(proxyUrl); } catch (e) {}
  }
  return new Promise(resolve => {
    request(finalOpts, (err, res, body) => {
      if (err || !res || res.statusCode !== 200) return resolve(null);
      try { resolve(JSON.parse(body)); } catch { resolve(body); }
    });
  });
}

async function testProxyConnectivity(proxyUrl) {
  if (!proxyUrl) return { ok: true, ip: "直连" };
  const res = await sendRequest({
    method: "GET", url: "https://ip9.com.cn/get",
    headers: { "User-Agent": "Mozilla/5.0" }, timeout: 8000
  }, proxyUrl);
  if (!res) return { ok: false, ip: "" };
  return { ok: true, ip: res?.ip || res?.data?.ip || "未知" };
}

async function getAccountBasicInfo(cookie, proxyUrl) {
  const url = "https://nebula.kuaishou.com/rest/n/nebula/activity/earn/overview/basicInfo?source=bottom_guide_first";
  const res = await sendRequest({
    method: "GET", url,
    headers: {
      Host: "nebula.kuaishou.com",
      "User-Agent": "kwai-android aegon/3.56.0",
      Cookie: cookie
    }, timeout: 12000
  }, proxyUrl);
  if (res?.result === 1 && res.data) {
    return {
      nickname: res.data.userData?.nickname || null,
      totalCoin: res.data.totalCoin ?? null,
      allCash: res.data.allCash ?? null
    };
  }
  return null;
}

class KuaishouAdTask {
  constructor(opts) {
    const { index, salt, cookie, remark, nickname = "", proxyUrl = null } = opts;
    this.index = index;
    this.salt = salt;
    this.cookie = cookie;
    this.remark = remark || null;
    this.nickname = nickname || (remark ? remark : "账号" + index);
    this.proxyUrl = proxyUrl;
    this.coinLimit = coinLimitDefault;
    this.singleAccountCoinLimit = singleAccountCoinLimit;
    this.lowRewardLimit = lowRewardLimitDefault;
    this.coinExceeded = false;
    this.tasksToExecute = tasksToExecute;
    this.extractCookieInfo();
    this.headers = {
      Host: "nebula.kuaishou.com",
      "User-Agent": "kwai-android aegon/4.28.0",
      "X-REQUESTID": "176141384176960896",
      Cookie: this.cookie,
      "Content-Type": "application/json",
    };
    this.taskReportPath = "/rest/r/ad/task/report";
    this.startTime = Date.now();
    this.endTime = this.startTime - 30000;
    this.taskConfigs = {
      box: {
        name: "宝箱广告", businessId: 606, posId: 20346,
        subPageId: 100024064, pageId: 11101,
        requestSceneType: 1, taskType: 1,
      },
      look: {
        name: "观看广告", businessId: 672, posId: 24067,
        subPageId: 100026367, pageId: 11101,
        requestSceneType: 1, taskType: 2,
      },
    };
    this.taskStats = {};
    this.tasksToExecute.forEach(k => {
      if (this.taskConfigs[k]) this.taskStats[k] = { success: 0, failed: 0, totalReward: 0 };
    });
    this.lowRewardStreak = 0;
    this.stopAllTasks = false;
    this.stopReason = "";
    this.taskLimitReached = {};
    this.tasksToExecute.forEach(k => { if (this.taskConfigs[k]) this.taskLimitReached[k] = false; });
    this.accumulatedCoin = 0;
    this.singleAccountLimitReached = false;
    this.didChangeCount = 0;
  }

  get displayName() { return formatAccountName(this.nickname, this.remark); }
  get queryParams() { return `mod=Xiaomi(MI 11)&appver=${this.appver}&egid=${this.egid}&did=${this.did}`; }

  async checkCoinLimit() {
    try {
      const info = await getAccountBasicInfo(this.cookie, this.proxyUrl);
      if (info?.totalCoin && parseInt(info.totalCoin) >= this.coinLimit) {
        this.coinExceeded = true;
        this.stopAllTasks = true;
        this.stopReason = "总金币达上限";
        return true;
      }
      return false;
    } catch (e) { return false; }
  }

  checkSingleAccountCoinLimit() {
    if (this.accumulatedCoin >= this.singleAccountCoinLimit) {
      this.singleAccountLimitReached = true;
      this.stopAllTasks = true;
      this.stopReason = "单号金币达上限";
      console.log(`🥀 ${this.displayName} 单号金币达上限(${this.singleAccountCoinLimit})，停止任务`);
      return true;
    }
    return false;
  }

  extractCookieInfo() {
    try {
      this.egid = this.cookie.match(/egid=([^;]+)/)?.[1] || "";
      this.did = this.cookie.match(/did=([^;]+)/)?.[1] || "";
      this.userId = this.cookie.match(/userId=([^;]+)/)?.[1] || "";
      this.kuaishouApiSt = this.cookie.match(/kuaishou\.api_st=([^;]+)/)?.[1] || "";
      this.appver = this.cookie.match(/appver=([^;]+)/)?.[1] || "13.7.20.10468";
    } catch (e) {}
  }

  getTaskStats() { return this.taskStats; }

  printTaskStats() {
    console.log(`\n📊 ${this.displayName} 任务统计:`);
    const NAME_W = 12, SUC_W = 4, FAIL_W = 4, REW_W = 8;
    let totalSuc = 0, totalFail = 0, totalRew = 0;
    for (const [k, s] of Object.entries(this.taskStats)) {
      const name = this.taskConfigs[k].name;
      totalSuc += s.success; totalFail += s.failed; totalRew += s.totalReward;
      console.log(`   │ ${name.padEnd(NAME_W)}: 成功${s.success.toString().padStart(SUC_W)}次, 失败${s.failed.toString().padStart(FAIL_W)}次, 奖励${s.totalReward.toString().padStart(REW_W)}金币`);
    }
    console.log(`   ├──────────────────────────────────────────────────`);
    console.log(`   │ ${"总计".padEnd(NAME_W)}: 成功${totalSuc.toString().padStart(SUC_W)}次, 失败${totalFail.toString().padStart(FAIL_W)}次, 奖励${totalRew.toString().padStart(REW_W)}金币`);
    console.log();
  }

  async retryOperation(op, desc, max = 3, delay = 2000) {
    for (let i = 0; i < max; i++) {
      try {
        const res = await op();
        if (res) return res;
      } catch (e) {}
      if (i < max - 1) await new Promise(r => setTimeout(r, delay));
    }
    return null;
  }

  async getAdInfo(taskConfig) {
    try {
      const adPath = "/rest/e/reward/mixed/ad";
      const formData = {
        encData: "|encData|", sign: "|sign|", cs: "false",
        client_key: "2ac2a76d", videoModelCrowdTag: "1_23",
        os: "android", "kuaishou.api_st": this.kuaishouApiSt,
        uQaTag: "1##swLdgl:99#ecPp:-9#cmNt:-0#cmHs:-3#cmMnsl:-0",
      };
      const queryData = {
        earphoneMode: "1", mod: "Xiaomi(23116PN5BC)",
        appver: this.appver, isp: "CUCC", language: "zh-cn",
        ud: this.userId, did_tag: "0", net: "WIFI", kcv: "1599",
        app: "0", kpf: "ANDROID_PHONE", ver: "11.6", android_os: "0",
        boardPlatform: "pineapple", kpn: "NEBULA", androidApiLevel: "35",
        country_code: "cn", sys: "ANDROID_15", sw: "1080", sh: "2400",
        abi: "arm64", userRecoBit: "0",
      };
      const requestBody = {
        appInfo: { appId: "kuaishou_nebula", name: "快手极速版", packageName: "com.kuaishou.nebula", version: this.appver, versionCode: -1 },
        deviceInfo: { osType: 1, osVersion: "15", deviceId: this.did, screenSize: { width: 1080, height: 2249 }, ftt: "" },
        userInfo: { userId: this.userId, age: 0, gender: "" },
        impInfo: [{ pageId: taskConfig.pageId, subPageId: taskConfig.subPageId, action: 0, browseType: 3, impExtData: "{}", mediaExtData: "{}" }],
      };
      const encoded = Buffer.from(JSON.stringify(requestBody)).toString("base64");
      const encSign = await Sign.getEncSign(encoded);
      if (!encSign) return null;
      formData.encData = encSign.encdata;
      formData.sign = encSign.sign;
      const postData = querystring.stringify(formData) + "&" + querystring.stringify(queryData);
      const sigRes = await Sign.getNsSign({ urlpath: adPath, reqdata: postData, salt: this.salt });
      if (!sigRes) return null;
      const finalQuery = { ...queryData, sig: sigRes.sig, __NS_sig3: sigRes.__NS_sig3, __NS_xfalcon: sigRes.__NS_xfalcon, __NStokensig: sigRes.__NStokensig };
      const url = `https://api.e.kuaishou.com${adPath}?${querystring.stringify(finalQuery)}`;
      const res = await sendRequest({
        method: "POST", url,
        headers: { Host: "api.e.kuaishou.com", "User-Agent": "kwai-android aegon/3.56.0", Cookie: "kuaishou_api_st=" + this.kuaishouApiSt },
        form: formData, timeout: 12000
      }, this.proxyUrl);
      if (res?.errorMsg === "OK" && res.feeds?.[0]) {
        return AdParser.parse(res.feeds[0]);
      }
      return null;
    } catch (e) { return null; }
  }

  // 生成签名（含额外任务翻倍逻辑）
  async generateSignature(creativeId, llsid, taskConfig, adInfo) {
    try {
      const neoInfos = [{
        creativeId, extInfo: "", llsid,
        requestSceneType: taskConfig.requestSceneType,
        taskType: taskConfig.taskType, watchExpId: "", watchStage: 0
      }];
      // 额外任务翻倍
      if (FUNCTION_CONFIG.EXTRA_TASK_ENABLE && adInfo?.hasExtraTask) {
        neoInfos.push({
          clientExtInfo: '{"serialPaySuccess":false}',
          creativeId, extInfo: "", llsid, adExtInfo: "",
          materialTime: 0, watchAdTime: 0,
          requestSceneType: taskConfig.requestSceneType,
          taskType: 3, watchExpId: "", watchStage: 0
        });
      }
      const bizStr = JSON.stringify({
        businessId: taskConfig.businessId,
        endTime: this.endTime, extParams: "", mediaScene: "video",
        neoInfos, pageId: taskConfig.pageId, posId: taskConfig.posId,
        reportType: 0, sessionId: "", startTime: this.startTime, subPageId: taskConfig.subPageId,
      });
      const postData = `bizStr=${encodeURIComponent(bizStr)}&cs=false&client_key=2ac2a76d`;
      const urlData = this.queryParams + "&" + postData;
      const sign = await Sign.getNsSign({ urlpath: this.taskReportPath, reqdata: urlData, salt: this.salt });
      return sign ? { sig: sign.sig, sig3: sign.__NS_sig3, sigtoken: sign.__NStokensig, post: postData } : null;
    } catch (e) { return null; }
  }

  async submitReport(sig, sig3, sigtoken, postData, taskKey, taskConfig, adInfo, isContinue = false) {
    try {
      const url = `https://api.e.kuaishou.com${this.taskReportPath}?${this.queryParams}&sig=${sig}&__NS_sig3=${sig3}&__NS_xfalcon=&__NStokensig=${sigtoken}`;
      const res = await sendRequest({
        method: "POST", url,
        headers: { Host: "api.e.kuaishou.cn", "User-Agent": "kwai-android aegon/3.56.0", Cookie: this.cookie, "Content-Type": "application/x-www-form-urlencoded" },
        body: postData, timeout: 12000
      }, this.proxyUrl);
      if (!res) return { success: false, reward: 0, error: "接口无响应" };
      if (res.result === 1) {
        const reward = res.data?.neoAmount || 0;
        this.accumulatedCoin += reward;
        if (this.checkSingleAccountCoinLimit()) return { success: false, reward: 0, limitReached: true, error: "单号金币达上限" };
        // 日志样式
        let icon = "💮", shortName = "", colorStart = "", colorEnd = "";
        if (taskConfig.businessId === 606) {
          icon = "📦"; shortName = "宝箱";
          colorStart = ENABLE_COLOR ? "\x1b[33m" : "";
          colorEnd = ENABLE_COLOR ? "\x1b[0m" : "";
        } else if (taskConfig.businessId === 672) {
          icon = "🎬"; shortName = isContinue ? "追加" : "广告";
          colorStart = ENABLE_COLOR ? "\x1b[36m" : "";
          colorEnd = ENABLE_COLOR ? "\x1b[0m" : "";
        }
        // 翻倍标记
        const multiTag = adInfo?.isMultiple ? ` x${adInfo.multiple}倍` : "";
        const pad = " ".repeat(Math.max(0, 10 - this.displayName.length));
        const rew = String(reward).padStart(3, ' ');
        const acc = String(this.accumulatedCoin).padStart(5, ' ');
        console.log(`${colorStart}${icon} ${this.displayName}${pad} ${shortName}${multiTag}: +${rew} → 累计: ${acc}${colorEnd}`);
        // 仅主广告触发低奖励检测和换DID
        if (!isContinue) {
          if (reward === 1 || reward === 10) {
            this.lowRewardStreak++;
            if (FUNCTION_CONFIG.AUTO_CHANGE_DID_ENABLE && this.didChangeCount < MAX_DID_CHANGE_COUNT) {
              this.did = generateKuaishouDid();
              this.didChangeCount++;
            }
            if (this.lowRewardStreak >= this.lowRewardLimit) {
              console.log(`\n🥀 ${this.displayName} 连续${this.lowRewardLimit}次低奖励，停止任务\n`);
              this.stopAllTasks = true;
              this.stopReason = "连续低奖励";
            }
          } else this.lowRewardStreak = 0;
        }
        if (this.taskStats[taskKey]) {
          this.taskStats[taskKey].success++;
          this.taskStats[taskKey].totalReward += reward;
        }
        return { success: true, reward, hasRewardEnd: adInfo?.hasRewardEnd };
      }
      if ([20107, 20108, 1003, 415].includes(res.result)) {
        console.log(`⭕ ${this.displayName} ${taskConfig.name} 已达今日上限`);
        this.taskLimitReached[taskKey] = true;
        return { success: false, reward: 0, limit: true, error: "今日已达上限" };
      }
      return { success: false, reward: 0, error: `提交失败 code:${res.result}` };
    } catch (e) {
      return { success: false, reward: 0, error: `提交异常: ${e.message}` };
    }
  }

  async executeTask(taskKey) {
    const taskConfig = this.taskConfigs[taskKey];
    if (!taskConfig || this.taskLimitReached[taskKey] || this.stopAllTasks) {
      return { success: false, error: "任务已达上限或停止" };
    }
    try {
      // 主广告
      const adInfo = await this.retryOperation(() => this.getAdInfo(taskConfig), `获取${taskConfig.name}`, 3);
      if (!adInfo) {
        if (this.taskStats[taskKey]) this.taskStats[taskKey].failed++;
        return { success: false, error: "获取广告失败" };
      }
      const watchTime = Math.floor(Math.random() * 10000) + 30000;
      await new Promise(r => setTimeout(r, watchTime));
      const sig = await this.retryOperation(() => this.generateSignature(adInfo.creativeId, adInfo.llsid, taskConfig, adInfo), `生成签名`, 3);
      if (!sig) {
        if (this.taskStats[taskKey]) this.taskStats[taskKey].failed++;
        return { success: false, error: "生成签名失败" };
      }
      const mainRes = await this.retryOperation(
        () => this.submitReport(sig.sig, sig.sig3, sig.sigtoken, sig.post, taskKey, taskConfig, adInfo),
        `提交报告`, 3
      );
      if (!mainRes?.success) {
        if (this.taskStats[taskKey]) this.taskStats[taskKey].failed++;
        return { success: false, error: mainRes?.error || "提交奖励失败" };
      }
      // 追加广告
      let continueCount = 0;
      if (FUNCTION_CONFIG.CONTINUE_AD_ENABLE && adInfo.hasRewardEnd && CONTINUE_CONFIG.MAX_COUNT > 0) {
        while (continueCount < CONTINUE_CONFIG.MAX_COUNT && !this.stopAllTasks) {
          continueCount++;
          const cAd = await this.getAdInfo(taskConfig);
          if (!cAd) break;
          const cWatch = Math.floor(Math.random() * (CONTINUE_CONFIG.WATCH_MAX - CONTINUE_CONFIG.WATCH_MIN) * 1000) + CONTINUE_CONFIG.WATCH_MIN * 1000;
          await new Promise(r => setTimeout(r, cWatch));
          const cSig = await this.generateSignature(cAd.creativeId, cAd.llsid, taskConfig, cAd);
          if (!cSig) break;
          const cRes = await this.submitReport(cSig.sig, cSig.sig3, cSig.sigtoken, cSig.post, taskKey, taskConfig, cAd, true);
          if (!cRes.success) break;
          await new Promise(r => setTimeout(r, Math.floor(Math.random() * (CONTINUE_CONFIG.REST_MAX - CONTINUE_CONFIG.REST_MIN)) + CONTINUE_CONFIG.REST_MIN));
        }
      }
      return { success: true, continueCount };
    } catch (e) {
      console.log(`❌ ${this.displayName} 任务异常(${taskConfig.name}): ${e.message}`);
      if (this.taskStats[taskKey]) this.taskStats[taskKey].failed++;
      return { success: false, error: `任务异常: ${e.message}` };
    }
  }

  async executeAllTasksByPriority(roundNum) {
    const results = {};
    const successTasks = [];
    const failTasks = [];
    let hasExecuted = false;

    // 已停止直接返回提示
    if (this.stopAllTasks) {
      console.log(`💤 ${this.displayName} 第${roundNum}轮：任务已停止(${this.stopReason})，跳过执行`);
      return results;
    }

    for (const taskKey of this.tasksToExecute) {
      if (this.stopAllTasks) break;
      if (!this.taskConfigs[taskKey]) continue;
      
      const res = await this.executeTask(taskKey);
      results[taskKey] = res;
      hasExecuted = true;
      
      if (res.success) {
        successTasks.push(this.taskConfigs[taskKey].name);
      } else {
        failTasks.push(`${this.taskConfigs[taskKey].name}(${res.error})`);
      }
      if (this.stopAllTasks) break;
      if (taskKey !== this.tasksToExecute.at(-1)) {
        await new Promise(r => setTimeout(r, Math.floor(Math.random() * 8000) + 7000));
      }
    }

    // 兜底：无任何任务执行时打印提示，解决空白问题
    if (!hasExecuted) {
      const allLimit = Object.values(this.taskLimitReached).every(v => v);
      if (allLimit) {
        console.log(`📭 ${this.displayName} 第${roundNum}轮：所有任务已达今日上限`);
      } else {
        console.log(`💤 ${this.displayName} 第${roundNum}轮：无可用任务`);
      }
      return results;
    }

    // 轮次错误汇总提示
    if (failTasks.length > 0) {
      console.log(`❌ 第${roundNum}轮 失败: ${failTasks.join("、")}`);
    }
    if (successTasks.length > 0 && failTasks.length === 0) {
      console.log(`✅ 第${roundNum}轮 全部完成: ${successTasks.join("、")}`);
    }
    return results;
  }
}

// ============ 并发执行 ============
async function concurrentExecute(items, concurrency, processor) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      try { results[i] = await processor(items[i], i); }
      catch (e) { results[i] = null; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

async function processAccount(accountConfig, maxRounds = maxRoundsDefault) {
  const initInfo = await getAccountBasicInfo(accountConfig.cookie, accountConfig.proxyUrl);
  const nickname = initInfo?.nickname || `账号${accountConfig.index}`;
  const displayName = formatAccountName(nickname, accountConfig.remark);
  const adTask = new KuaishouAdTask({ ...accountConfig, nickname });
  await adTask.checkCoinLimit();
  if (adTask.coinExceeded) {
    console.log(`⭕ ${displayName} 初始金币超限，跳过`);
    const finalInfo = await getAccountBasicInfo(accountConfig.cookie, accountConfig.proxyUrl);
    return {
      index: accountConfig.index, nickname: displayName,
      initialCoin: initInfo?.totalCoin || 0, finalCoin: finalInfo?.totalCoin || 0,
      coinChange: (finalInfo?.totalCoin || 0) - (initInfo?.totalCoin || 0),
      initialCash: initInfo?.allCash || 0, finalCash: finalInfo?.allCash || 0,
      cashChange: (finalInfo?.allCash || 0) - (initInfo?.allCash || 0),
      stats: adTask.getTaskStats(), coinLimitExceeded: true, singleAccountLimitReached: false,
    };
  }

  // 修复：独立轮次循环，移除全局变量依赖
  for (let round = 0; round < maxRounds; round++) {
    const roundNum = round + 1;
    console.log(`\n🌸 第${roundNum}轮`);

    // 异常捕获，单轮报错不中断整体
    try {
      await adTask.executeAllTasksByPriority(roundNum);
    } catch (e) {
      console.log(`⚠️ ${displayName} 第${roundNum}轮执行异常：${e.message}`);
    }

    // 任务停止则终止循环，不再打印空轮次
    if (adTask.stopAllTasks) {
      console.log(`🛑 ${displayName} 触发停止条件：${adTask.stopReason}，终止后续轮次`);
      break;
    }

    if (round < maxRounds - 1) {
      await new Promise(r => setTimeout(r, Math.floor(Math.random() * 10000) + 10000));
    }
  }

  const finalInfo = await getAccountBasicInfo(accountConfig.cookie, accountConfig.proxyUrl);
  adTask.printTaskStats();
  return {
    index: accountConfig.index, nickname: displayName,
    initialCoin: initInfo?.totalCoin || 0, finalCoin: finalInfo?.totalCoin || 0,
    coinChange: (finalInfo?.totalCoin || 0) - (initInfo?.totalCoin || 0),
    initialCash: initInfo?.allCash || 0, finalCash: finalInfo?.allCash || 0,
    cashChange: (finalInfo?.allCash || 0) - (initInfo?.allCash || 0),
    stats: adTask.getTaskStats(),
    coinLimitExceeded: adTask.coinExceeded,
    singleAccountLimitReached: adTask.singleAccountLimitReached,
  };
}

function printSummary(results) {
  if (!results.length) return;
  let totalInit = 0, totalFinal = 0, totalInitCash = 0, totalFinalCash = 0;
  let totalTasks = 0, totalSuc = 0, totalRew = 0;
  let overTotal = 0, overSingle = 0;
  results.forEach(r => {
    totalInit += parseInt(r.initialCoin) || 0;
    totalFinal += parseInt(r.finalCoin) || 0;
    totalInitCash += parseFloat(r.initialCash) || 0;
    totalFinalCash += parseFloat(r.finalCash) || 0;
    if (r.stats) {
      Object.values(r.stats).forEach(s => {
        totalTasks += s.success + s.failed;
        totalSuc += s.success;
        totalRew += s.totalReward;
      });
    }
    if (r.coinLimitExceeded) overTotal++;
    if (r.singleAccountLimitReached) overSingle++;
  });
  const rate = totalTasks > 0 ? ((totalSuc / totalTasks) * 100).toFixed(1) : "0.0";
  console.log("\n🥀 任务完成");
  console.log("═══════════════════════════════════════");
  console.log(`\n📊 账号统计`);
  results.forEach(r => {
    let status = "";
    if (r.coinLimitExceeded) status = " ⚠️(超总上限)";
    else if (r.singleAccountLimitReached) status = " ⚠️(超单号上限)";
    console.log(`${r.nickname} 金币: ${r.finalCoin || 0}${status}`);
  });
  console.log(`\n🎯 汇总信息`);
  console.log(`我的金币: ${totalFinal}`);
  console.log(`金币变化: ${totalFinal - totalInit >= 0 ? '+' : ''}${totalFinal - totalInit}`);
  console.log(`我的现金: ¥${totalFinalCash.toFixed(2)}`);
  console.log(`现金变化: ¥${totalFinalCash - totalInitCash >= 0 ? '+' : ''}${(totalFinalCash - totalInitCash).toFixed(2)}`);
  console.log(`获得奖励: ${totalRew}`);
  console.log(`达标账号: ${results.length - overTotal - overSingle}/${results.length}`);
  console.log(`任务成功率: ${rate}%`);
  console.log("\n═══════════════════════════════════════");
}

// ============ 主入口 ============
(async () => {
  const accounts = loadAccountsFromEnv();
  if (!accounts.length) process.exit(1);
  // 账号信息
  console.log(`\n📱 账号登录信息 (${accounts.length}个)`);
  const accInfos = await Promise.all(accounts.map(async (acc, i) => {
    const NAME_W = 8, COIN_W = 8, CASH_W = 8;
    try {
      const info = await getAccountBasicInfo(acc.cookie, acc.proxyUrl);
      const name = formatAccountName(info?.nickname, acc.remark);
      const formatted = name.padEnd(NAME_W, ' ');
      if (info?.totalCoin != null && info?.allCash != null) {
        const coin = info.totalCoin.toString().padStart(COIN_W, ' ');
        const cash = parseFloat(info.allCash).toFixed(2).padStart(CASH_W, ' ');
        return `├─ ${formatted} 💰${coin} | 💵${cash}`;
      }
      return `├─ ${formatted} ❌获取失败`;
    } catch (e) {
      return `├─ ${formatAccountName("", acc.remark).padEnd(NAME_W, ' ')} ❌连接失败`;
    }
  }));
  accInfos.forEach(l => console.log(l));
  // 代理检测
  console.log(`\n🌐 代理检测`);
  const proxyRes = await Promise.all(accounts.map(async (acc, i) => {
    const LABEL_W = 6, IP_W = 18, STATUS_W = 6;
    const label = `账号${i + 1}`.padEnd(LABEL_W, ' ');
    if (acc.proxyUrl) {
      const test = await testProxyConnectivity(acc.proxyUrl);
      if (test.ok) {
        const ip = (test.ip || "未知").padEnd(IP_W, ' ');
        const status = "(代理正常)".padStart(STATUS_W, ' ');
        return `├─ ${label}: ✅ ${ip} ${status}`;
      }
      return `├─ ${label}: ❌ ${" ".repeat(IP_W)} 代理失败`;
    }
    return `├─ ${label}: ⚪ ${" ".repeat(IP_W)} 直连模式`;
  }));
  proxyRes.forEach(l => console.log(l));
  console.log("\n═══════════════════════════════════════");
  console.log("          ....开始执行任务....");
  console.log("═══════════════════════════════════════\n");
  const maxRounds = parseInt(process.env.ROUNDS || "35", 10) || 35;
  const results = [];
  await concurrentExecute(accounts, maxConcurrency, async (acc) => {
    try {
      const res = await processAccount(acc, maxRounds);
      results.push({ index: acc.index, ...res });
    } catch (e) {
      console.log(`❌ 账号[${acc.index}] 执行异常: ${e.message}`);
      results.push({ index: acc.index, nickname: "未知", error: e.message });
    }
  });
  results.sort((a, b) => a.index - b.index);
  printSummary(results);
})();
