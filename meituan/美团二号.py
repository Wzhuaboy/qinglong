from __future__ import annotations

import json
import os
import random
import string
import sys
import time
import urllib.parse
import uuid as uuidlib

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

try:
    import requests
except ImportError:
    os.system("pip install -q requests -i https://pypi.tuna.tsinghua.edu.cn/simple || pip install -q requests")
    import requests

VERSION = "1.0"
DRYRUN = os.getenv("MT_DRYRUN", "0") == "1"

APP_UA = ("AiMeiTuan /OnePlus-15-PGP110-2257-1080-480-12.70.402-1200700402-"
          "0b8bcc285b3249c48654c61e404fc066a179651021161753811-Oppo1")
WV_UA = ("Mozilla/5.0 (Linux; Android 15; PGP110 Build/AP3A.240617.008; wv) "
         "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/134.0.6998.135 "
         "Mobile Safari/537.36 TitansX/13.0.18 KNB/1.2.0 android/15 "
         "mt/com.sankuai.meituan/12.70.402 App/10120/12.70.402 MeituanGroup/12.70.402")


def log(msg):
    print("[%s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


def ok(msg):
    log("✅ " + msg)


def warn(msg):
    log("⚠️ " + msg)


def err(msg):
    log("❌ " + msg)


def nonce(n=16):
    return "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(n))


class Account:
    def __init__(self, name, token, uid, uuid="", proxy=""):
        self.name = name or uid or "账号"
        self.token = token.strip()
        self.uid = str(uid).strip()
        self.uuid = uuid.strip() or uuidlib.uuid4().hex.upper() + uuidlib.uuid4().hex.upper()[:8]
        self.proxy = proxy.strip()
        self.summary = {}

    def session(self):
        s = requests.Session()
        if self.proxy:
            s.proxies.update({"http": self.proxy, "https": self.proxy})
        return s


def load_accounts():
    raw = os.getenv("MT_ACCOUNTS", "").strip()
    out = []
    if raw:
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            p = line.split("|")
            if len(p) < 3:
                warn("MT_ACCOUNTS 行格式不对（需要 备注|token|uid）：" + line[:20] + "…")
                continue
            out.append(Account(p[0], p[1], p[2],
                               p[3] if len(p) > 3 else "",
                               p[4] if len(p) > 4 else ""))
        return out
    token = os.getenv("MT_TOKEN", "").strip()
    uid = os.getenv("MT_USER_ID", "").strip()
    uuid = os.getenv("MT_UUID", "").strip()
    if token and uid:
        out.append(Account("主号", token, uid, uuid, os.getenv("MT_PROXY", "")))
    return out


class CoinHome:
    HOST = "https://game.meituan.com"

    def __init__(self, ac: Account):
        self.ac = ac
        self.sess = ac.session()
        self.ac_token = ""

    def _headers(self):
        return {
            "User-Agent": APP_UA,
            "userid": self.ac.uid,
            "csecuuid": self.ac.uuid,
            "token": self.ac.token,
            "yodaReady": "native",
            "yodaVersion": "1.18.0.394",
            "pragma-os": "MApi 1.1 com.sankuai.meituan 12.70.402 Oppo1 PGP110; Android 15",
            "csecuserid": self.ac.uid,
            "Content-Type": "application/json",
        }

    def _url(self, path):
        q = urllib.parse.urlencode({
            "cn_pt": "RN", "uuid": self.ac.uuid, "token": self.ac.token,
            "userid": self.ac.uid, "p_appid": "10", "version_name": "12.70.402",
        })
        return self.HOST + "/coin-home/" + path + "?" + q

    def post(self, path, body):
        r = self.sess.post(self._url(path), headers=self._headers(),
                           data=json.dumps(body, separators=(",", ":")).encode(), timeout=20)
        try:
            return r.json()
        except ValueError:
            return {"code": -1, "msg": "non-json http=%s" % r.status_code}

    def login(self):
        j = self.post("login/loginMgc", {
            "gameType": 10273, "activityId": 10082, "mtDeviceId": self.ac.uuid,
            "innerSource": "-999", "mtUserId": int(self.ac.uid),
            "nonceStr": nonce(), "mtToken": self.ac.token})
        ac = j.get("accessToken")
        if ac:
            self.ac_token = ac
            return True
        return False

    def msg(self, path, data=None):
        body = {"activityId": 10082, "clientType": 4, "ci": 20, "gameVersion": 91,
                "versionName": "rush", "innerSource": "-999",
                "acToken": self.ac_token, "data": data or {}}
        return self.post("msg/" + path, body)

    def balance(self):
        j = self.msg("mtb/info")
        return ((j.get("data") or {}).get("mtbNum")) if j.get("code") == 0 else None

    def front_tasks(self):
        j = self.msg("task/front_config", {"scenes": [3]})
        if j.get("code") != 0:
            return []
        return ((j.get("data") or {}).get("taskFrontConfigList")) or []

    def do_task(self, task_id):
        return self.msg("task/complete_and_reward", {"taskId": task_id})

    def claim_task(self, task_id):
        return self.msg("task/reward", {"taskId": task_id})

    def tomorrow_info(self):
        return self.msg("tomorrow_reward/info")

    def tomorrow_receive(self):
        return self.msg("tomorrow_reward/receive")


def sect_coinhome(ac: Account):
    log("—— 币中心 ——")
    ch = CoinHome(ac)
    if not ch.login():
        warn("loginMgc 未返回 acToken（账号可能已在登录态），继续尝试")
    bal0 = ch.balance()
    if bal0 is not None:
        ac.summary["币中心(前)"] = bal0

    tasks = ch.front_tasks()
    done_cnt, got = 0, 0
    for t in tasks:
        tid = t.get("taskId")
        ttype = t.get("type")
        if not tid:
            continue
        if ttype != 103:
            continue
        status = t.get("taskStatus")
        if status == 4:
            continue
        if DRYRUN:
            log("  [只读] 任务 %s 可执行" % tid)
            continue
        if status == 3:
            j = ch.claim_task(tid)
        else:
            j = ch.do_task(tid)
        code = j.get("code")
        if code == 0:
            rewards = ((j.get("data") or {}).get("rewardList")) or []
            num = sum(int(r.get("num", 0)) for r in rewards if isinstance(r, dict)) or 0
            got += num
            done_cnt += 1
            ok("  任务 %s 完成 +%d 币" % (tid, num))
        elif code == 3024:
            log("  任务 %s 今日已达上限" % tid)
        else:
            warn("  任务 %s 返回 code=%s %s" % (tid, code, str(j.get("msg"))[:40]))
        time.sleep(random.uniform(1.0, 2.0))

    try:
        info = ch.tomorrow_info()
        data = (info.get("data") or {})
        rewards = (((data.get("tomorrowRewardInfo") or {}).get("todayRewards"))) or []
        if rewards and info.get("code") == 0 and not DRYRUN:
            j = ch.tomorrow_receive()
            if j.get("code") == 0:
                ok("  明日奖励已领取")
        elif rewards:
            log("  [只读] 有明日奖励可领")
    except Exception as e:
        warn("  明日奖励查询失败：%s" % e)

    bal1 = ch.balance()
    if bal1 is not None:
        ac.summary["币中心(后)"] = bal1
        if bal0 is not None:
            log("  币中心余额 %s → %s（本轮 %+d）" % (bal0, bal1, bal1 - bal0))
    if done_cnt == 0 and got == 0:
        log("  无可做的浏览任务（可能今日已做满）")


class Paybonus:
    HOST = "https://npay.meituan.com/conch/paybonus/"

    def __init__(self, ac: Account):
        self.ac = ac
        self.sess = ac.session()

    def _headers(self):
        ref = ("https://npay.meituan.com/fup/cashback/index.html?"
               "from=fup_app-fup-meituanbiqiandao_694967&f=android&token=%s&userid=%s"
               % (self.ac.token, self.ac.uid))
        return {
            "User-Agent": WV_UA,
            "Content-type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Accept": "*/*",
            "Origin": "https://npay.meituan.com",
            "X-Requested-With": "com.sankuai.meituan",
            "Referer": ref,
        }

    def _form(self, extra=None):
        f = {
            "nb_app": "group", "nb_appversion": "12.70.402", "nb_channel": "common",
            "nb_ci": "20", "nb_deviceid": self.ac.uuid, "nb_osversion": "15",
            "nb_platform": "android", "nb_uuid": self.ac.uuid,
            "nb_version": "1.0.0", "nb_location": "0_0",
            "userId": self.ac.uid,
        }
        f.update(extra or {})
        return f

    def post(self, ep, extra=None):
        r = self.sess.post(self.HOST + ep, headers=self._headers(),
                           data=self._form(extra), timeout=20)
        try:
            return r.json()
        except ValueError:
            return {"status": "fail", "http": r.status_code}

    def balance(self):
        j = self.post("balance")
        try:
            return int((j.get("data") or {}).get("bonusBalance") or 0)
        except (TypeError, ValueError):
            return -1

    def overview(self):
        return self.post("overviewV5")

    def collect(self, ids):
        return self.post("batchCollect", {
            "bonusIds": ",".join(ids), "taskIds": "", "needRisk": "true"})


def sect_paybonus(ac: Account):
    log("—— 笔笔返 ——")
    pb = Paybonus(ac)
    before = pb.balance()
    if before >= 0:
        log("  领前余额 %s" % before)
    try:
        ov = pb.overview()
    except Exception as e:
        err("  overviewV5 失败：%s" % e)
        return
    ids, seen = [], set()
    for item in (((ov.get("data") or {}).get("bonusList")) or []):
        if not isinstance(item, dict):
            continue
        v = item.get("bonusIds") or item.get("bonusIdStr")
        if isinstance(v, list):
            seq = [str(x) for x in v if x]
        elif isinstance(v, str) and v:
            seq = [x for x in v.split(",") if x]
        else:
            seq = []
        for x in seq:
            if x not in seen:
                seen.add(x)
                ids.append(x)
    if not ids:
        log("  没有可领气泡")
        return
    log("  发现 %d 个待领气泡" % len(ids))
    if DRYRUN:
        log("  [只读] 跳过领取")
        return
    r = pb.collect(ids)
    data = (r.get("data") or {})
    if r.get("status") == "success":
        ok("  领取结果：%s" % (data.get("message") or "已提交"))
    else:
        warn("  领取返回异常：%s" % str(r)[:80])
    time.sleep(1)
    after = pb.balance()
    if before >= 0 and after >= 0:
        ac.summary["笔笔返增量"] = after - before
        log("  余额 %s → %s（%+d）" % (before, after, after - before))


class Video:
    HOST = "https://content.meituan.com"

    def __init__(self, ac: Account):
        self.ac = ac
        self.sess = ac.session()
        self.access_token = ""
        self.mgc_id = None

    def _headers(self):
        return {"Content-Type": "application/json", "Accept": "application/json",
                "User-Agent": APP_UA, "platform": "10",
                "csecuuid": self.ac.uuid, "canary": "default",
                "token": self.ac.token}

    def post(self, path, data):
        body = {"uuid": self.ac.uuid, "osType": 1, "cityId": 1,
                "clientVersion": "0.0.178"}
        if self.access_token:
            body.update(accessToken=self.access_token, mgcId=self.mgc_id)
        body.update(data or {})
        r = self.sess.post(self.HOST + path, headers=self._headers(),
                           data=json.dumps(body, separators=(",", ":")).encode(), timeout=20)
        try:
            j = r.json()
        except ValueError:
            return {"code": -1, "_http": r.status_code}
        if path == "/video/login/mt" and isinstance(j.get("data"), dict):
            self.access_token = j["data"].get("accessToken") or ""
            self.mgc_id = j["data"].get("mgcId")
        return j

    def code(self, j):
        if j.get("code") is not None:
            return j.get("code")
        return (j.get("error") or {}).get("code")


def sect_video(ac: Account):
    log("—— 视频中心 ——")
    v = Video(ac)
    j = v.post("/video/login/mt", {
        "nonceStr": str(int(time.time() * 1000)), "innerSource": "",
        "channelType": 1, "feType": 2, "bundleVersion": "0.0.9237",
        "requestSourceType": "direct_entrance", "serviceType": "gameVideo",
        "isRewardMrnBundle": True})
    if not v.access_token:
        err("  登录失败：%s" % str(j.get("msg") or j)[:60])
        return

    try:
        q = v.post("/video/signTask/query", {"signEntranceType": 2, "version_name": "12.70.402"})
        data = q.get("data") or {}
        signable = data.get("signStatus") in (1, True) or data.get("todaySignStatus") in (0, 1)
        if signable and not DRYRUN:
            r = v.post("/video/signTask/reward", {"signEntranceType": 2, "version_name": "12.70.402"})
            if v.code(r) in (0, 200):
                ok("  签到成功")
            else:
                warn("  签到返回 code=%s" % v.code(r))
        elif signable:
            log("  [只读] 今日可签到")
        else:
            log("  今日已签到")
    except Exception as e:
        warn("  签到失败：%s" % e)

    try:
        d = v.post("/video/suspendTask/query", {"bundleVersion": "0.0.9237"})
        data = d.get("data") or {}
        for task in data.get("taskInfoList") or []:
            if task.get("taskType") != 1:
                continue
            ext = task.get("ext") or {}
            cur, total = ext.get("currentProgress"), ext.get("totalProgress")
            now, end = data.get("systemTimeStamp"), ext.get("nextFinishTimeStamp")
            cooling = end and now and end > now
            full = cur is not None and total is not None and cur >= total
            if task.get("taskStatus") == 10 and not cooling and not full:
                if DRYRUN:
                    log("  [只读] 有宝箱可开")
                else:
                    r = v.post("/video/suspendTask/receiveReward",
                               {"bundleVersion": "0.0.9237", "taskType": 1})
                    if v.code(r) in (0, 200):
                        rw = ((r.get("data") or {}).get("rewardList")) or []
                        num = sum(int(x.get("num", 0)) for x in rw if isinstance(x, dict))
                        ok("  开宝箱 +%d 金币" % num)
                    else:
                        warn("  开宝箱 code=%s" % v.code(r))
            elif cooling:
                log("  宝箱冷却中")
            break
    except Exception as e:
        warn("  宝箱失败：%s" % e)

    try:
        p = v.post("/video/turntable/queryPanel", {"action": 0, "clientVersion": "0.0.178"})
        data = p.get("data") or {}
        times = data.get("remainTimes") or data.get("leftTimes") or 0
        try:
            times = int(times)
        except (TypeError, ValueError):
            times = 0
        if times > 0 and not DRYRUN:
            r = v.post("/video/turntable/draw", {"action": 1, "clientVersion": "0.0.178"})
            if v.code(r) in (0, 200):
                ok("  转盘抽奖完成：%s" % str((r.get("data") or {}).get("rewardName")
                                             or (r.get("data") or {}).get("prizeName") or "已抽")[:30])
            else:
                warn("  转盘 code=%s" % v.code(r))
        elif times > 0:
            log("  [只读] 转盘剩余 %d 次" % times)
        else:
            log("  转盘无剩余次数")
    except Exception as e:
        warn("  转盘失败：%s" % e)

    try:
        rec = v.post("/video/coinTask/watchRecordV2", {"seconds": 0, "feedsType": 0})
        assets = ((rec.get("data") or {}).get("assetsInfo")) or {}
        if assets:
            ac.summary["金币"] = assets.get("coinTotal") or assets.get("coinNum")
            log("  金币总数 %s / 现金余额 %s" % (assets.get("coinTotal"),
                                               assets.get("balanceNum")))
    except Exception:
        pass


class Eggs:
    HOST = "https://grocery-game.meituan.com"

    def __init__(self, ac: Account):
        self.ac = ac
        self.sess = ac.session()

    def post(self, path, body):
        h = {"Content-Type": "application/json", "User-Agent": APP_UA,
             "token": self.ac.token, "csecuuid": self.ac.uuid,
             "userid": self.ac.uid, "csecuserid": self.ac.uid}
        q = urllib.parse.urlencode({"yodaReady": "h5", "csecplatform": "4",
                                    "csecversion": "4.3.0"})
        b = dict(body or {})
        b.setdefault("mtToken", self.ac.token)
        r = self.sess.post(self.HOST + path + "?" + q, headers=h,
                           data=json.dumps(b, separators=(",", ":")).encode(), timeout=20)
        try:
            return r.json()
        except ValueError:
            return {"code": -1}

    def code(self, j):
        return j.get("code")


def sect_eggs(ac: Account):
    log("—— 天天领鸡蛋 ——")
    eg = Eggs(ac)
    j = eg.post("/api/raise/query", {})
    if eg.code(j) not in (0, 200):
        warn("  状态查询失败 code=%s（账号可能未开通该活动）" % eg.code(j))
        return
    data = j.get("data") or {}
    eggs = data.get("eggNum") if isinstance(data, dict) else None
    food = data.get("foodNum") if isinstance(data, dict) else None
    log("  当前鸡蛋 %s / 饲料 %s" % (eggs, food))

    try:
        if food and int(food) >= 10 and not DRYRUN:
            r = eg.post("/api/raise/feed", {"mode": 1})
            if eg.code(r) in (0, 200):
                ok("  喂食完成")
            else:
                log("  喂食返回 code=%s" % eg.code(r))
    except Exception as e:
        warn("  喂食失败：%s" % e)

    try:
        info = eg.post("/api/raise/query", {})
        d2 = info.get("data") or {}
        can = d2.get("canCollectEgg") or d2.get("collectable")
        if can and not DRYRUN:
            r = eg.post("/api/raise/collect", {})
            if eg.code(r) in (0, 200):
                ok("  收蛋完成")
        elif can:
            log("  [只读] 有蛋可收")
    except Exception as e:
        warn("  收蛋失败：%s" % e)

    try:
        if not DRYRUN:
            r = eg.post("/api/clockIn/sign", {})
            c = eg.code(r)
            if c in (0, 200):
                ok("  三餐打卡成功")
            elif c == 90006:
                log("  三餐打卡活动已结束")
    except Exception:
        pass


def run_account(ac: Account):
    log("=" * 46)
    log("账号：%s（uid %s）%s" % (ac.name, ac.uid, "[只读模式]" if DRYRUN else ""))
    for sect, fn in [("币中心", sect_coinhome), ("笔笔返", sect_paybonus),
                     ("视频中心", sect_video), ("鸡蛋", sect_eggs)]:
        try:
            fn(ac)
        except Exception as e:
            err("%s板块异常：%s" % (sect, str(e)[:120]))
        time.sleep(random.uniform(1.5, 3.0))
    if ac.summary:
        log("汇总：" + " / ".join("%s=%s" % (k, v) for k, v in ac.summary.items()))


def main():
    log("美团二号 v%s 启动（写模式=%s）" % (VERSION, "关-只读" if DRYRUN else "开"))
    accounts = load_accounts()
    if not accounts:
        err("未配置账号。请设置 MT_TOKEN/MT_USER_ID/MT_UUID 或 MT_ACCOUNTS（多行 备注|token|uid|uuid|代理）")
        return 2
    random.shuffle(accounts)
    for ac in accounts:
        if not ac.token or not ac.uid:
            warn("账号 %s 缺 token/uid，跳过" % ac.name)
            continue
        run_account(ac)
        time.sleep(random.uniform(3.0, 5.0))
    ok("全部账号跑完")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        warn("手动中断")
        sys.exit(130)
