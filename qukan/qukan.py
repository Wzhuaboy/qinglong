#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""趣头条 (com.jifen.qukan 3.50.04) 一键收金币 —— 青龙面板单文件版。

青龙新建定时任务，命令写：
    python3 /ql/scripts/qukan_qinglong.py
默认跑 all（不需要参数、不需要任何附属文件，只依赖 requests）。
调试用：`... qukan_qinglong.py check`（只读体检，零写请求）/ `probe`（只探测哪些 key 吃
coin_num）/ `tree` / `keys` / `xinban` / `repeat` / `hourly 24`。

调用的都是「任务/奖励类」明文口：签到 / 限时打卡 / 整点积分 / 聚宝盆 / 通知权限 /
宝箱 / 摇钱树 / 任务 key 双口 / coin_num 上报 / 可连刷 key 农场。
coin_num 上报节会自动探测（每 key 发 coin_num=1，恰好 +1 即命中）并把结果存
qukan_coinnum_keys.txt，已核证吃该参数的族见 BUILTIN_COIN_KEYS。
不含提现、兑换、下单、送会员等支出型接口。

多账号：把本文件复制成 qukan_2.py 只改下面的账号块，日志与账本互不干扰。
"""
import os
import sys

# ╔══════════════════════════════════════════════════════════════════════════╗
# ║  ★★★ 账号参数 —— 换号只改这一段 ★★★                                   ║
# ║  全部来自抓包；缺一字段就会 -147 验签错误。                           ║
# ║  token/tk 是登录态（会过期），其余是设备态（一般不用动）。             ║
# ╚══════════════════════════════════════════════════════════════════════════╝
# 青龙「配置文件」config.sh 里加一行即可（抓包脚本会生成整行，复制粘贴）：
# export QK_ACCOUNT='token|tk|tuid|uuid|distinct_id|oaid'
_acct = (os.environ.get("QK_ACCOUNT", "").strip().split("|") + [""] * 6)[:6]
TOKEN = _acct[0] or os.environ.get("QK_TOKEN", "")
TK = _acct[1] or os.environ.get("QK_TK", "")
TUID = _acct[2] or os.environ.get("QK_TUID", "")
UUID = _acct[3] or os.environ.get("QK_UUID", "")
DISTINCT_ID = _acct[4] or os.environ.get("QK_DISTINCT_ID", "")
OAID = _acct[5] or os.environ.get("QK_OAID", "")
if not TOKEN:
    print("未配置 QK_ACCOUNT：青龙面板「配置文件」config.sh 加一行 export QK_ACCOUNT='token|tk|tuid|uuid|distinct_id|oaid'（用 qtt_capture.js 抓包生成）")
    sys.exit(1)
DTU = "027"
ROM = "vivo"
OS_VERSION = "17"
NETWORK = "wifi"
ACCT_NAME = "acct3"      # 只用于日志/账本标识，随便写
# 实验位 / 插件版本头（抓包重取时才动）
EXP_IDS = "1,115663,172840"
EXP_TIMESTAMP = "1797949605"

# ── 设备指纹轮换 ───────────────────────────────────────────────────────────
# 实测（2026-12-23 acct3）：服务端**不校验 token 与设备指纹的绑定**。
# 把 uuid/distinct_id/oaid/rom/OSVersion/network/dtu/deviceCode 全换成随机值，
# 甚至连 tk / tuid / old_tuid / innoseed / guest_token 一起换（这些还进 x-tk、
# x-innoseed 头），只读 5 个口全 code=0，/taskcomm/task/taskCompleteAndRewarded
# 领奖口照常发钱 —— 三号一个早上净 +100,608 金币。
#   "off"  = 用上面的抓包原值
#   "ad"   = 只换广告标识三元组 uuid / distinct_id / oaid
#   "full" = 再加 rom/OSVersion/network/dtu/deviceCode + tk/tuid/innoseed/guest_token
DEVICE_ROTATE = "ad"
MODELS = [("vivo", "PD2338", "13"), ("Xiaomi", "M2011K2C", "14"), ("OPPO", "PGT110", "13"),
          ("HUAWEI", "ANA-AN00", "12"), ("realme", "RMX3478", "13"), ("honor", "ANY-AN00", "14")]

if DEVICE_ROTATE in ("ad", "full"):
    import random as _rnd
    def _hexs(n):
        return "%0*x" % (n, _rnd.getrandbits(4 * n))
    _rnd.seed()
    UUID, DISTINCT_ID, OAID = _hexs(32), _hexs(16), _hexs(64)
    print("[acct] %s 设备指纹已轮换 ad：uuid=%s.. oaid=%s.." % (ACCT_NAME, UUID[:8], OAID[:8]))
    if DEVICE_ROTATE == "full":
        ROM, MODEL, OS_VERSION = _rnd.choice(MODELS)
        NETWORK, DTU = _rnd.choice(["wifi", "4g", "5g"]), "%03d" % _rnd.randint(1, 99)
        TK, TUID = "ACG" + _hexs(41), _hexs(22)
        print("[acct] %s 设备指纹已轮换 full：%s %s / tk=%s.." % (ACCT_NAME, ROM, MODEL, TK[:10]))
    del _rnd

# ── 协议常量（逆向结果，正常不用改）────────────────────────────────────────
HOST = "https://api.1sapp.com"
SIGN_KEY = "6GRFEFfMy2ETEqjm"          # libNativeExample.so .text@0x1f9c/0x1fa0
VERSION = "35004000"
VERSION_NAME = "3.50.04.000.1214.0955"
ENV = "qukan_prod"
PLUGINS = ('[{"n":"shortvideo","v":"0.5.16.95"},{"n":"personal","v":"0.0.23.95"},'
           '{"n":"lab","v":"0.0.1"},{"n":"memoryclean","v":"0.0.1"},{"n":"push","v":"0.1.0"},'
           '{"n":"content","v":"0.5.5.95"},{"n":"taskcenter","v":"0.2.14.95"},'
           '{"n":"qklogin","v":"0.1.0"},{"n":"messagecenter","v":"0.0.8.90"},'
           '{"n":"timerbiz","v":"0.0.19.95"},{"n":"qttbridge","v":"0.0.5"},'
           '{"n":"growth","v":"0.0.25.95"},{"n":"publish_content","v":"0.0.1"},'
           '{"n":"QKApp","v":"0.1.0"}')

# ── 运行参数（可调）───────────────────────────────────────────────────────
GAP = 0.05           # 写请求间隔（秒）——并发会 -10010 请求太频繁，别改多线程
FAST_GAP = 0.02      # 可连刷农场间隔（实测 400 连发不触发频控）
MAX_ONE = 6000        # coin_num 单发上限（8000 起 -10008）
TARGET = 20000        # 每个行为激励 key 当日目标（日额度 ≈20,000）
KEY_ROUNDS = 2# 普通 key 双口收割轮数
REPEAT_ROUNDS = 3000   # 可连刷 key 最大轮数（撞 -10008 自动停）
BOX_ROUNDS = 6
MODE = (sys.argv[1] if len(sys.argv) > 1 else "all").lower()

# ── 内置 key（列表口抓不到时的兜底；跑起来后会自动现抓并回写 qukan_keys.txt）──
BUILTIN_KEYS = set("""
adlahuo_qiandao_1|68|4746|1632
adlaxin_qiandao_1|68|4747|1633
adVideo_qiandao_1|68|4709|1631
adVideo_qiandao_2|68|4710|1634
adVideo_qiandao_3|68|4711|1635
adVideo_qiandao_4|68|4712|1636
baiduh5_qtt_baidu11|9|4914|1739
baiduh5_qtt_baidu9|9|4909|1736
caishen|25|655|224
cplgame|25|1838|654
downapp-test_1780916263307-kqk|55|4455|1560
fish|25|650|229
free_fruit|25|653|227
freegrow|25|659|257
gamecenter|25|663|274
h5_multiply_modou|33|1972|723
HL_bdtt_RTA|58|4508|1269
HL_cainiao_1783330698643_kqk|56|4317|1541
jijixingqiu_10368|53|3762|616
jijixingqiu|30|1474|244
jijixingqiu|9|1572|244
jili_ad_01|52|3680|545
jili_ad_01_kuaiqukan|54|4381|1520
jili_ad_0221_1781247865809|52|3681|1413
jili_ad_0221_1781247865809_kuaiqukan|57|4310|1
jili_ad_0221_1781247865809_kuaiqukan|57|4310|1521
jili_ad_0221_1781247865809_kuaiqukan|58|4288|1
jili_ad_0221_1781247865809_kuaiqukan|58|4288|1521
jili_ad|25|1593|240
jili_ad|30|1511|240
jishih5_diansi_tb1|52|4869|1621
jishih5_hdd_jd1|23|4902|1664
jishih5_zfb20_jj|24|5090|1823
jishiInServer_modou|33|1983|736
jump12|37|4938|1746
luckydoor|25|640|232
mini_sign|36|2892|767
mini_sign|41|2806|767
multiply_action_baidu13_zhongyi|9|3109|1368
multiply_action_baidu_15|9|4879|1021
multiply_action_baidu1_qtt|9|4567|1609
multiply_action_baidu_25|9|3188|1190
multiply_action_baidu9_zhongyi|9|3105|1305
news|25|582|268
openpush_test|25|3115|1378
ordercoin|25|656|225
phone|25|643|260
playcoin|25|644|266
quchuang_zfb_xuyuanxing2|54|4487|1265
quchuang_zfb_xuyuanxing2|58|4509|1265
ruichuan_zfb1|52|3674|1384
ruichuan_zfb4|152|4973|1397
ruichuan_zfb4|153|4979|1397
ruichuan_zfb7|52|5048|1793
shoutu|25|641|247
sleep|25|652|228
songli_zfb2_jishi|25|4525|1586
task_ad_zfb_mini_1|36|2281|855
task_ad_zfb_mini_2|36|2282|856
task_ad_zfb_mini_3|36|2283|857
task_ad_zfb_mini|37|2223|819
task_ad_zfb_mini_4|36|2284|858
task_ad_zfb_mini_5|36|2285|859
task_ad_zfb_mini_ball_1|41|2792|1241
task_ad_zfb_mini_ball_2|41|2793|1242
task_ad_zfb_mini_ball_3|41|2794|1243
task_ad_zfb_mini_ball_4|41|2795|1244
task_ad_zfb_mini_ball_5|41|2796|1245
task_ad_zfb_mini_ball_6|41|2798|1247
task_ad_zfb_mini_ball_7|41|2799|1248
task_ad_zfb_mini_ball_8|41|2800|1249
task_ad_zfb_mini_bzrw|40|2791|1240
test-20260402-third-cb|42|2801|1250
test-20260403-baidu|42|2805|1254
test-20260403-click|42|2804|1253
test-20260403-leijidp|42|2802|1251
test-20260403-leijih5|42|2803|1252
tree_old|25|654|226
video_ad_zfb_mini_1|36|2237|825
video_ad_zfb_mini_2|36|2238|826
video_ad_zfb_mini_3|36|2239|827
video_ad_zfb_mini_4|36|2240|828
walkcoin|25|660|261
wallpaper01|25|4796|1669
xinbanxingweijili_ad|24|2628|1169
xinbanxingweijili_ad|24|4561|1169
xrw_output_baidu_jm|155|5062|1803
xrw_output_bddt_tw1_1|60|4555|1606
xrw_output_bddt_tw1_2|60|4527|1583
xrw_output_bdjs2_tw1_2|69|4750|1651
xrw_output_bdjs_tw1_2|69|4751|1630
xrw_output_cn_tw2_1|61|4563|1607
xrw_output_cn_tw2_1|61|4571|1607
xrw_output_cn_tw2_2|61|4562|1608
xrw_output_dbwp2_tw2_1|42|4735|1648
xrw_output_dbwp3_tw2_1|42|4736|1649
xrw_output_dbwp4_tw2_1|42|4737|1650
xrw_output_diansi_tb1|42|4716|1638
xrw_output_diansi_tb4|69|4789|1666
xrw_output_jishih5_20260910|69|4835|1687
xrw_output_jishih5_diansi_tb3|74|4832|1663
xrw_output_kuaiying_tw2_2|74|4831|1683
xrw_output_ky_tb1|74|4848|1693
xrw_output_quchuang_zfb6|74|4838|1689
xrw_output_rc_zfb5|155|5068|1806
xrw_output_ruichuan_zfb1|156|5082|1656
xrw_output_ruichuan_zfb1|66|4794|1656
xrw_output_ruichuan_zfb4|67|4793|1657
xrw_output_ruichuan_zfb6|155|5069|1807
xrw_output_ruichuan_zfb7|155|5070|1808
xrw_output_tb1_ajy|155|5060|1800
xrw_output_tb_ajy|154|5084|1817
xrw_output_tb_yc|69|5074|1755
xrw_output_xianyu1_rc|154|5059|1744
xrw_output_xuyuanxing1|74|4889|1722
xrw_output_yyt_one|155|5076|253
xrw_output_yyt_one|30|1493|253
xrw_output_yyt_one|9|2642|253
xrw_output_zfb1_xsy|154|5058|1799
zfb_miniprogram_qtt1_test0410|42|2813|1260
zfb_miniprogram_qtt36_52|42|4228|1513
zfb_miniprogram_qtt37_53|42|4229|1514
zfb_miniprogram_qtt53|42|4528|1581
zfb_miniprogram_qtt8|42|4427|1361
zhongbao_18356_1794560402905|25|4950|1753
zhongbao_18437|25|4944|1750
zhongbao_18527|25|5026|1776
zhongbao_18673|25|5086|1819
zhongbao_6_test1|25|1123|422
zhongbao_6_test2|25|1124|422
zhongbao_6_test3|25|1125|423
zhongbao_6_test4|25|1126|423
宝箱下载体验apps-kqk|55|4513|1559
chuanshanjia_ad|25|2883|1292
down_ad|25|1846|249
jijixingqiu_10368|25|1802|616
jijixingqiu|25|598|244
jishih5_anjinyun_tb1|2|4941|1705
jishih5_diansi_tb1|25|4672|1621
jishih5_hdd_jd1|25|4783|1664
jishih5_zfb_xiaochengxu_feizhu|25|2337|907
jishih5_zhongyi_jd3|25|5088|1821
lahuoguanggao_ad|25|2073|766
meituan_video_box|2|4113|615
multiply_action_sougou1_jumeng|25|5075|1811
ruichuan_niudan12|25|2686|1200
ruichuan_niudan7|25|3653|1418
ruichuan_zfb6|24|5047|1763
ruichuan_zfb7|25|5042|1793
songli_zfb1_jishi|25|4394|1557
xingweijili_ad|25|2319|898
xrw_output_yyt_one|25|843|253
youhuiquan_ad|25|3981|1451
zfb_songli2|25|3834|1409
zfb_songli3|25|4548|1604
zfb_songli4|25|4947|1751
""".split())
BUILTIN_REPEAT_KEYS = ["jili_ad_0221_1781247865809|52|3681|1413"]

# ── 已核证「吃 coin_num」的 key（按客户端上报金额发钱，可放大）──────────────
# App 金币明细逐笔核证过：xingweijili_ad|25 = 「优量汇新版行为激励」，
# chuanshanjia_ad|25 = 「穿山甲行为激励」，xinbanxingweijili_ad|24 由 index 现抓。
BUILTIN_COIN_KEYS = [
    "xingweijili_ad|25|2319|898",
    "chuanshanjia_ad|25|2883|1292",
    "xinbanxingweijili_ad|24|2628|1169",
    "xinbanxingweijili_ad|24|4561|1169",
]

import hashlib
import json
import os
import re
import sys
import time
import uuid as _uuid

import requests

CAR = "/taskcomm/task/taskCompleteAndRewarded"       # 明文领奖口 A
DONE = "/taskcomm/sign_task_queue/taskComplete"      # 明文领奖口 B（与 A 额度独立）
DEAD = (-10008, -10013, -10004, -10006, -10002)      # 当日/次数见底，不用再试
PAT = re.compile(r"^[A-Za-z0-9_.\-]+\|\d+\|\d+\|\d+$")
LISTS = [("/v2/taskcenter/taskList", {"flush": 1}), ("/v2/taskcenter/hotList", {}),
         ("/v2/taskcenter/newList", {}), ("/v2/taskcenter/index", {}),
         ("/taskcomm/sign_task_queue/info", {}), ("/taskCenter/treasureBoxInfo", {})]
SCENES = [9, 24, 25, 30, 33, 36, 37, 40, 41, 42, 52, 53, 54, 55, 56, 57, 58, 60, 61,
          66, 67, 68, 69, 74, 152, 153, 154, 155, 156]
H5_COMMON = {"version": VERSION, "versionName": VERSION_NAME, "lat": "", "lon": "",
             "network": NETWORK, "device": "", "deviceCode": "", "androidid": "", "imei": "",
             "uuid": "", "request_id": "", "brand": ROM, "osVersion": OS_VERSION, "dtu": DTU,
             "category_id": 0, "xhi": 200, "os": "android", "env": ENV}
HERE = os.path.dirname(os.path.abspath(__file__))
stats = {"write": 0, "dead": 0, "frequent": 0}
collected = []


def qsign(params):
    """Util.sign()：参数名 ASCII 升序拼 k=v&k=v，再 md5(串 + '&key=' + SIGN_KEY)。"""
    s = "&".join("%s=%s" % (k, params[k]) for k in sorted(params))
    return hashlib.md5((s + "&key=" + SIGN_KEY).encode()).hexdigest()


class QTK(object):
    def __init__(self):
        self.p = {
            "token": TOKEN, "tk": TK, "tuid": TUID, "old_tuid": TUID, "uuid": UUID,
            "distinct_id": DISTINCT_ID, "oaid": OAID, "dtu": DTU, "rom": ROM,
            "OSVersion": OS_VERSION, "network": NETWORK,
            "deviceCode": "", "device_code": "", "guest_token": "", "guid": "", "innoseed": "",
        }
        self.s = requests.Session()
        self.s.headers.update({
            "user-agent": "qukan_android", "x-tk": TK, "x-innoseed": "",
            "plugins": PLUGINS, "x-qtt-hitexpids": EXP_IDS,
            "x-qtt-exptimestamp": EXP_TIMESTAMP, "accept-encoding": "gzip, deflate",
        })

    def _q(self, extra):
        q = dict(self.p)
        q.update({"env": ENV, "version": VERSION, "versionName": VERSION_NAME,
                  "traceId": _uuid.uuid4().hex, "time": str(int(time.time() * 1000))})
        q.update(extra or {})
        q["sign"] = qsign(q)
        return q

    def get(self, path, extra=None):
        r = self.s.get(HOST + path, params=self._q(extra), timeout=20)
        return r.text

    def post(self, path, extra=None):
        """H5 类接口只认 form body（query 一律 -126）。"""
        q = dict(H5_COMMON)
        q.update({"token": TOKEN, "tk": TK, "tuid": TUID, "oaid": OAID,
                  "request_id": str(int(time.time() * 1000))})
        q.update(extra or {})
        q["sign"] = qsign(q)
        r = self.s.post(HOST + path, data=q, timeout=20,
                        headers={"content-type": "application/x-www-form-urlencoded"})
        return r.text


cli = QTK()


def req(path, extra=None, method="G", retry=4):
    """带 -10010 退避的请求 -> (code, message, data)。"""
    code = msg = None
    data = {}
    for _ in range(retry):
        try:
            bd = cli.get(path, extra) if method == "G" else cli.post(path, extra)
            j = json.loads(bd)
            code, msg, data = j.get("code"), str(j.get("message")), (j.get("data") or {})
        except Exception:
            code, msg, data = "?", "bad response", {}
        if code != -10010:
            break
        stats["frequent"] += 1
        time.sleep(2.5)
    if code in DEAD:
        stats["dead"] += 1
    return code, msg, data


def bal():
    """服务端余额（金币）。主口径 /app/playlet/getUserCoinInfo -> data.newCoinsSystem.coins。
    实测该口对部分账号会突然 -126 请先登录（同 token 的 /sign/info 仍正常），
    此时退到 /sign/info -> data.show_balance_info.coins —— 同一后端计数，口径一致
    （131,861 金币 == 13.19 元，10000:1）。两个都读不到才返回 -1。
    """
    for path, ptr in (("/app/playlet/getUserCoinInfo", ("newCoinsSystem", "coins")),
                      ("/sign/info", ("show_balance_info", "coins"))):
        try:
            d = json.loads(cli.get(path))["data"]
            for k in ptr:
                d = d[k]
            return int(str(d).replace(",", ""))
        except Exception:
            continue
    return -1


def today():
    """历史累计获得（newCoinsSystem.allCoins）—— 单调递增，统计「涨了多少」用它最稳。
    比 coins 可靠：coins 是「剩余」，满 10 万会被服务端自动转换扣走一块
    （acct3 实测 allCoins=139,995 / coins=39,995，差额正好 100,000 被自动转换；acct2 allCoins=448,539 / coins=56,884）—— 用 allCoins 才不受扣块影响。
    且发奖是异步落账，请求后立刻读会低估。"""
    for path, ptr in (("/app/playlet/getUserCoinInfo", ("newCoinsSystem", "allCoins")),
                      ("/sign/info", ("show_balance_info", "coins"))):
        try:
            d = json.loads(cli.get(path))["data"]
            for k in ptr:
                d = d[k]
            return int(str(d).replace(",", ""))
        except Exception:
            continue
    return -1


def report():
    """服务端余额双口径：元（/sign/info）+ 金币。"""
    try:
        d = json.loads(cli.get("/sign/info"))["data"]
        b = d["show_balance_info"]
        return b["balance"], b["coins"]
    except Exception:
        return "?", "?"


def say(s):
    print(s, flush=True)


def step(tag, path, extra=None, method="G"):
    b0 = bal()
    stats["write"] += 1
    code, msg, data = req(path, extra, method)
    time.sleep(GAP)
    now = bal()
    say("  %-22s %s %+6d -> %d" % (tag, code, now - b0, now))
    return code, msg, data


# ---------- [1] 固定日课 ----------
def daily():
    say("\n[1] 固定日课")
    for tag, p in (("签到", "/sign/sign"), ("限时打卡", "/app/limitSign/signIn"),
                   ("整点积分", "/mission/intPointReward"),
                   ("聚宝盆", "/app/fruit/subTreasure/reward"),
                   ("通知权限", "/app/mv/push_permission_reward")):
        step(tag, p, {"token": TOKEN})


# ---------- [2] 宝箱 ----------
def boxes():
    say("\n[2] 宝箱（最多 %d 轮）" % BOX_ROUNDS)
    for i in range(BOX_ROUNDS):
        code, _, d = req("/taskCenter/treasureBoxInfo", {"token": TOKEN})
        tk = [t.get("key") for t in (d.get("resTaskList") or []) if t.get("key")]
        if code != 0 or not tk:
            say("  第 %d 轮无任务 (code=%s)" % (i + 1, code))
            break
        step("宝箱%d" % (i + 1), "/taskCenter/treasureBoxComplete",
             {"token": TOKEN, "taskKey": tk[0]})


# ---------- [3] 摇钱树（H5 口，必须 form body）----------
def tree_farm():
    say("\n[3] 摇钱树 /content/activities/tree/*")
    b0 = bal()

    def call(name, **kw):
        stats["write"] += 1
        try:
            j = json.loads(cli.post("/content/activities/tree/" + name, kw or None))
        except Exception:
            j = {}
        time.sleep(GAP)
        return j.get("code"), (j.get("data") or {}), str(j.get("message"))

    def cfg():
        try:
            return json.loads(cli.get("/content/activities/tree/get_tree_config"))["data"]
        except Exception:
            return {}

    code, _, msg = call("sign_in")
    say("  sign_in %s %s" % (code, msg[:20]))
    if code == 0:
        call("sign_ad_call")
    c = cfg()
    alive = int(c.get("tree_alive_num") or 0)
    say("  tree_alive_num=%s tree_alive_coin=%s" % (alive, c.get("tree_alive_coin")))
    for i in range(min(40, alive + 2)):
        code, d, msg = call("call_alive")
        if code != 0:
            break
        code2, d2, msg2 = call("get_coin_by_alive", reward_id=d.get("reward_id"))
        say("  alive#%-2d coin=%s -> %s %s" % (i + 1, d.get("coin"), code2, msg2[:14]))
        if code2 != 0:
            break
    si = cfg().get("sign_info") or {}
    avail = int(si.get("draw_lottery_num", 0)) - int(si.get("use_draw_lottery_num", 0))
    say("  draw_lottery avail=%s" % avail)
    for i in range(max(avail, 0)):
        code, d, msg = call("draw_lottery")
        if code != 0:
            break
        name, rid = d.get("name"), d.get("reward_id")
        if name in ("ad", "see_video") and rid:
            call("get_coin_by_ad" if name == "ad" else "get_coin_by_video", reward_id=rid)
        say("  draw#%-2d name=%-9s coin=%s" % (i + 1, name, d.get("coin")))
    say("  摇钱树小计 %+d" % (bal() - b0))


# ---------- [4] key 收集 ----------
def collect_keys():
    ks = set(BUILTIN_KEYS)

    def walk(o):
        if isinstance(o, dict):
            for f in ("task_name", "key", "task_key"):
                v = o.get(f)
                if isinstance(v, str) and PAT.match(v):
                    ks.add(v)
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    for p, ex in LISTS:
        walk(req(p, dict({"token": TOKEN}, **ex))[2])
        time.sleep(0.02)
    for sc in SCENES:
        for slot in (1, 2, 3):
            code, _, d = req("/taskcenter/taskListBySceneId",
                             {"token": TOKEN, "scene_id": sc, "slot": slot})
            if code != 0:
                break
            walk(d)
        time.sleep(0.02)
    for k in load_file(KEYS_FILE):
        ks.add(k)
    save_file(KEYS_FILE, sorted(ks))
    return sorted(ks)


# ---------- [5] 普通 key 双口收割 ----------
def farm_keys(keys, rounds=None):
    global collected
    collected = keys
    rounds = rounds or KEY_ROUNDS
    say("\n[4] 任务 key 双口收割：%d 个 key × %d 轮" % (len(keys), rounds))
    repeat = set(load_file(REPEAT_FILE))
    for r in range(rounds):
        p0, alive = bal(), 0
        for k in keys:
            b0 = bal()
            stats["write"] += 2
            ca, _, _ = req(CAR, {"token": TOKEN, "task_name": k,
                                 "platform": 1, "shouldComplete": 1})
            time.sleep(GAP)
            cb, _, _ = req(DONE, {"token": TOKEN, "task_name": k})
            time.sleep(GAP)
            d = bal() - b0
            if d:
                alive += 1
                say("  %-46s %+6d (CAR=%s DONE=%s)" % (k[:46], d, ca, cb))
                if ca == 0 and cb == 0 and d >= 30:
                    repeat.add(k)
        d = bal() - p0
        say("  round %d: 有增量 %d 个 key，合计 %+d，coins=%d" % (r + 1, alive, d, bal()))
        if d == 0:
            break
    if repeat:
        save_file(REPEAT_FILE, sorted(repeat))
        say("  记入 repeat_keys：%d 个可连刷 key" % len(repeat))


# ---------- [5b] 自动发现吃 coin_num 的 key ----------
def discover_coin_keys(keys):
    """逐个发 coin_num=1：真入账 ==1 的 key 就是「按客户端上报发钱」的放大口。
    已核证吃 coin_num 的族：chuanshanjia_ad|25（穿山甲行为激励）、
    xingweijili_ad|25（优量汇新版行为激励）、xinbanxingweijili_ad|24（优量汇新版行为激励）。
    固定值口（如 jili_ad|25 -> +50）不会命中。
    """
    known = set(load_file(COINKEY_FILE)) | set(BUILTIN_COIN_KEYS)
    out = [k for k in known if k in keys]
    for k in keys:
        if k in known:
            continue
        b0 = bal()
        stats["write"] += 1
        req(CAR, {"token": TOKEN, "task_name": k, "platform": 1,
                  "shouldComplete": 1, "coin_num": 1})
        time.sleep(GAP)
        if bal() - b0 == 1:
            out.append(k)
            say("  ★ 吃 coin_num: %s" % k)
    if out:
        save_file(COINKEY_FILE, sorted(set(known) | set(out)))
    return out


# ---------- [6] 行为激励族 coin_num 上报 ----------
def xinban_keys():
    _, _, d = req("/v2/taskcenter/index", {"token": TOKEN})
    si = (((d.get("sign_info") or {}).get("data") or {}).get("signIn")) or {}
    return [ic["task_conf"]["key"] for ic in ((si.get("ext_ad") or {}).get("icon") or [])
            if (ic.get("task_conf") or {}).get("key")]


def farm_xinban():
    say("\n[5] 行为激励族 coin_num 上报（单发≤%d，每 key 目标 %d）" % (MAX_ONE, TARGET))
    ks = sorted(set(xinban_keys()) | set(discover_coin_keys(collected)))
    say("  可放大 key: %s" % (ks or "无"))
    grand = 0
    for k in ks:
        per = 0
        for path, ex, tag in ((CAR, {"platform": 1, "shouldComplete": 1}, "CAR"),
                              (DONE, {}, "DONE")):
            total = 0
            while total < TARGET:
                n = min(MAX_ONE, TARGET - total)
                hit = False
                while n >= 1:
                    stats["write"] += 1
                    code, msg, data = req(path, dict({"token": TOKEN, "task_name": k,
                                                      "coin_num": n}, **ex))
                    time.sleep(GAP)
                    if code == 0:
                        got = int(data.get("coin") or 0)
                        total += got
                        hit = got > 0
                        say("  %-4s %-34s coin_num=%-5d 上账 %+6d 累计 %+d" % (tag, k[:34], n, got, total))
                        break
                    if code in DEAD:
                        say("  %-4s %-34s coin_num=%-5d %s %s（见底）" % (tag, k[:34], n, code, msg[:12]))
                        break
                    n = max(1, n // 2) if n > 1 else 0
                if not hit or n == 0:
                    break
                if total >= TARGET:
                    break
            per += total
            grand += total
        say("  %s 两口合计 %+d" % (k, per))
    say("  coin_num 节合计 %+d" % grand)


# ---------- [7] 可连刷 key 农场 ----------
def farm_repeat(rounds=None):
    rounds = rounds or REPEAT_ROUNDS
    ks = load_file(REPEAT_FILE) or list(BUILTIN_REPEAT_KEYS)
    say("\n[6] 可连刷 key 农场：%s" % (ks or "无"))
    if not ks:
        return 0
    b0 = bal()
    for r in range(rounds):
        alive = 0
        for k in ks:
            got = 0
            for path, ex in ((CAR, {"token": TOKEN, "task_name": k,
                                    "platform": 1, "shouldComplete": 1}),
                             (DONE, {"token": TOKEN, "task_name": k})):
                stats["write"] += 1
                code, _, data = req(path, ex)
                if code == 0:
                    got += int(data.get("coin") or 0)
                time.sleep(FAST_GAP)
            if got:
                alive += 1
        if r % 10 == 0 or not alive:
            say("  round %-3d 有效 %d/%d  %+d  coins=%d" % (r + 1, alive, len(ks), bal() - b0, bal()))
        if not alive:
            say("  全部见底 -> 停")
            break
    say("  连刷小计 %+d" % (bal() - b0))


# ---------- 文件持久化（青龙目录不可写就退回内存）----------
KEYS_FILE = ""
REPEAT_FILE = ""
COINKEY_FILE = ""


def _mk(name):
    for d in (HERE, os.path.expanduser("~"), "/tmp"):
        try:
            p = os.path.join(d, name)
            with open(p, "a"):
                return p
        except Exception:
            continue
    return ""


def load_file(path):
    if not path or not os.path.exists(path):
        return []
    out = []
    for line in open(path):
        line = line.strip()
        if PAT.match(line):
            out.append(line)
    return out


def save_file(path, keys):
    if not path:
        return
    try:
        with open(path, "w") as f:
            f.write("\n".join(keys) + "\n")
    except Exception:
        pass


def write_ledger(b0, b1, y):
    try:
        import csv
        p = _mk("qukan_ledger.csv")
        new = not os.path.exists(p) or os.path.getsize(p) == 0
        with open(p, "a", newline="") as f:
            w = csv.writer(f)
            if new:
                w.writerow(["ts", "before", "after", "delta", "balance_yuan",
                            "write_reqs", "dead_hits", "freq_10010"])
            w.writerow([time.strftime("%Y-%m-%d %H:%M:%S"), b0, b1, b1 - b0, y,
                        stats["write"], stats["dead"], stats["frequent"]])
        say("账本 -> %s" % p)
    except Exception as e:
        say("账本写入失败：%r" % (e,))


def main():
    global KEYS_FILE, REPEAT_FILE, COINKEY_FILE
    KEYS_FILE = _mk("qukan_keys.txt")
    REPEAT_FILE = _mk("qukan_repeat_keys.txt")
    COINKEY_FILE = _mk("qukan_coinnum_keys.txt")
    if REPEAT_FILE and not load_file(REPEAT_FILE):
        save_file(REPEAT_FILE, BUILTIN_REPEAT_KEYS)
    b0 = bal()
    y0, c0 = report()
    say("趣头条 3.50.04 一键收金币 [%s/指纹%s]  start coins=%d 余额=%s元"
        % (ACCT_NAME, DEVICE_ROTATE, b0, y0))
    if MODE == "check":
        say("check 模式：本次零写请求。")
        for k in BUILTIN_COIN_KEYS:
            say("  内置可放大 key: %s" % k)
        for k in load_file(COINKEY_FILE):
            say("  已核证吃 coin_num: %s" % k)
        for k in load_file(REPEAT_FILE):
            say("  已核证可连刷:     %s" % k)
        for k in xinban_keys():
            say("  index 行为激励 key: %s" % k)
        return
    if MODE == "probe":
        discover_coin_keys(collect_keys())
        return
    if MODE == "hourly":
        n = int(sys.argv[2]) if len(sys.argv) > 2 else 24
        g = int(sys.argv[3]) if len(sys.argv) > 3 else 3600
        for i in range(n):
            say("  整点 %d/%d %s" % (i + 1, n, req("/mission/intPointReward", {"token": TOKEN})[:2]))
            time.sleep(g)
        return
    if MODE in ("all", "daily"):
        daily()
        boxes()
    if MODE in ("all", "tree"):
        tree_farm()
    if MODE in ("all", "keys", "repeat", "xinban"):
        farm_keys(collect_keys())
    if MODE in ("all", "xinban"):
        farm_xinban()
    if MODE in ("all", "repeat"):
        farm_repeat()
    b1 = bal()
    y1, _ = report()
    say("\nEND %d -> %d  净 %+d  余额 %s元" % (b0, b1, b1 - b0, y1))
    # 发奖异步落账：等 8 秒按「今日累计」再复点一次，这个数才是真收到的
    time.sleep(8)
    t1 = today()
    say("复点(延时8s)  剩余=%d  今日累计=%d  %s" % (b1, t1,
        "（注：剩余满 10 万会被自动转换扣走一块，看今日累计更准）" if t1 > b1 else ""))
    say("写请求 %d 次 / 见底 %d 次 / 触发频控 %d 次" % (
        stats["write"], stats["dead"], stats["frequent"]))
    write_ledger(b0, b1, y1)


if __name__ == "__main__":
    main()