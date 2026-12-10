#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
美团视频中心 · 青龙面板版 —— 只跑视频中心金币，循环到今日上限
================================================================

来源：从「美团视频中心.exe」（PyInstaller 打包）里静态解析出的 video_core.py，
按字节码 1:1 还原，改成青龙面板可跑的单文件脚本。GUI（video_gui.py）只是
tkinter 界面，核心逻辑全在这里。不含授权/卡密模块，不含自动更新。

流程：登录 → 查余额 → 循环 rollAdd 产币 → 每 12 次收一次账 →
  服务端说「今日上限」/ 连续 3 次被要求暂停 / 连续 30 次没产出 / 满 5000 次 /
  满 180 分钟 → 收尾入账 → 汇总推送。

环境变量（账号，二选一）
------------------------
  单账号：MT_TOKEN / MT_USER_ID / MT_UUID / MT_PROXY（代理可空）
  多账号：MT_ACCOUNTS，每行一个，格式 备注|token|uid|uuid|代理
    填了多账号就以多账号为准，单账号会被忽略。
  token 获取：抓包任意美团请求，请求头里的 token 字段；
    或把 https://passport.meituan.com/useraccount/ilogin 发到微信打开登录，
    登录后点右上角复制链接，链接里含 token / userid / uuid。

环境变量（推送，可选）
----------------------
  青龙自带通知优先（import notify）。备选：企业微信机器人
  WECOM_WEBHOOK 或 QYWX_KEY（webhook 完整地址或只填 key）。

青龙面板
--------
  依赖：requests（面板「依赖管理 → Python」里装，一般已有）。
  任务命令：task Wzhuaboy_qinglong_main/meituan/美团视频中心.py
  定时建议：每天 1 次即可（金币有日上限，跑满就停），如 30 8 * * *。
  账号/凭证只放青龙环境变量，绝不写进仓库。

依赖：requests
"""
from __future__ import annotations

import json
import os
import random
import string
import sys
import time
import uuid as uuidlib

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

try:
    import requests
except ImportError:
    import subprocess
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', '-q', 'requests'])
    import requests

VERSION = '1.0'
STOP_FLAG = False
APP_UA = 'AiMeiTuan /OnePlus-15-PGP110-2257-1080-480-12.70.402-1200700402-0b8bcc285b3249c48654c61e404fc066a179651021161753811-Oppo1'

NET_TIPS = {
    'proxy_auth': '代理认证失败，账号密码错误或已过期，请换代理或清空代理直连',
    'proxy': '代理连接失败，代理不可用，点『检测代理』确认',
    'ssl': 'SSL 握手失败，代理不支持域名解析，改用 socks5h:// 或清空代理',
    'timeout': '请求超时，网络慢或代理不通',
    'refused': '连接被拒绝，服务器或代理未响应',
    'connection': '无法连接服务器，检查网络或代理设置',
    'other': '网络请求失败',
}


def request_stop():
    global STOP_FLAG
    STOP_FLAG = True


def reset_stop():
    global STOP_FLAG
    STOP_FLAG = False


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def ok(msg):
    log('✅ ' + msg)


def warn(msg):
    log('⚠️ ' + msg)


def err(msg):
    log('❌ ' + msg)


def send_notify(content):
    """青龙自带通知优先，备选企业微信机器人。"""
    log('\n' + '=' * 46)
    log(content)
    log('=' * 46)
    try:
        import notify
        notify.send('美团视频中心', content)
        log('[通知] 已通过青龙 sendNotify 推送')
        return
    except Exception:
        pass
    try:
        url = os.environ.get('WECOM_WEBHOOK') or os.environ.get('QYWX_KEY') or ''
        if url:
            if not url.startswith('http'):
                url = f'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key={url}'
            requests.post(url, timeout=10,
                          json={'msgtype': 'text', 'text': {'content': content}})
            log('[通知] 已通过企业微信机器人推送')
            return
    except Exception as exc:
        log(f'[通知] 推送异常：{exc}')
    log('[通知] 未配置推送渠道，仅输出日志')


def net_kind(e):
    parts = []
    cur = e
    i = 0
    while cur is not None and i < 8:
        if str(cur):
            parts.append(str(cur))
        cur = getattr(cur, '__cause__', None) or getattr(cur, '__context__', None)
        i += 1
    full = ' '.join(parts).lower()
    if 'authentication failed' in full or ('auth' in full and 'fail' in full):
        return 'proxy_auth'
    if 'ssl' in full or 'eof' in full or 'certificate' in full:
        return 'ssl'
    if 'timed out' in full or 'timeout' in full:
        return 'timeout'
    if 'refused' in full:
        return 'refused'
    if 'proxy' in full:
        return 'proxy'
    if 'connection' in full or 'establish' in full or 'unreachable' in full:
        return 'connection'
    return 'other'


def explain(r, label='请求'):
    if not isinstance(r, dict):
        return f'失败：返回值异常（{r}）'
    if '_net' in r:
        return '失败：' + NET_TIPS.get(net_kind(r.get('_detail')), NET_TIPS['other'])
    http = r.get('_http')
    if http == 401:
        return f'{label}失败：登录态失效（HTTP 401），token 已过期，请重新抓包更换'
    if http == 403:
        return f'{label}失败：服务器拒绝访问（HTTP 403），接口风控拦截或活动已下线'
    if http == 404:
        return f'{label}失败：接口不存在（HTTP 404），接口已变更'
    if isinstance(http, int) and http >= 500:
        return f'失败：美团服务端异常（HTTP {http}），稍后重试'
    if r.get('_nonjson'):
        return f'失败：接口返回的不是数据而是网页（HTTP {http}）'
    if http is not None and http != 200:
        return f'失败：HTTP {http} 异常'
    code = r.get('code')
    if code is None:
        code = (r.get('error') or {}).get('code')
    msg = r.get('msg') or r.get('message') or ''
    if code in (0, 200) or r.get('status') == 'success':
        return f'{label}成功'
    if code in (401, 1001, -1001) or '请重新登录' in str(msg):
        return f'失败：登录态失效（code={code} {msg}），token 已过期，请重新抓包'
    if code == -1:
        return f'{label}失败：接口无有效数据（code=-1），可能活动下线或接口变更'
    if code is not None:
        return f'失败：接口业务错误（code={code} {msg}），多为 token 失效或触发风控'
    return f'失败：code={code} {msg}'


def request_json(sess, url, **kw):
    kw.setdefault('timeout', 20)
    try:
        r = sess.post(url, **kw)
    except Exception as e:
        return {'_net': net_kind(e), '_detail': str(e)[:200]}
    try:
        j = r.json()
    except ValueError:
        return {'_nonjson': True, '_http': r.status_code, '_body': r.text[:120]}
    if isinstance(j, dict):
        j['_http'] = r.status_code
    return j


def nonce(n=16):
    return ''.join(random.choice(string.ascii_lowercase + string.digits) for _ in range(n))


class Account:
    def __init__(self, name, token, uid, uuid='', proxy=''):
        self.name = name or uid or '账号'
        self.token = token.strip()
        self.uid = str(uid).strip()
        self.uuid = uuid.strip() or (uuidlib.uuid4().hex.upper() + uuidlib.uuid4().hex.upper()[:8])
        self.proxy = proxy.strip()

    def session(self):
        s = requests.Session()
        if self.proxy:
            s.proxies.update({'http': self.proxy, 'https': self.proxy})
        return s


def load_accounts():
    raw = os.getenv('MT_ACCOUNTS', '').strip()
    out = []
    if raw:
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith('#'):
                continue
            p = line.split('|')
            if len(p) < 3:
                warn('MT_ACCOUNTS 行格式不对（需要 备注|token|uid）：' + line[:20] + '…')
                continue
            out.append(Account(p[0], p[1], p[2],
                               p[3] if len(p) > 3 else '',
                               p[4] if len(p) > 4 else ''))
        return out
    token = os.getenv('MT_TOKEN', '').strip()
    uid = os.getenv('MT_USER_ID', '').strip()
    uuid = os.getenv('MT_UUID', '').strip()
    if token and uid:
        out.append(Account('主号', token, uid, uuid, os.getenv('MT_PROXY', '')))
    return out


class Video:
    HOST = 'https://content.meituan.com'

    def __init__(self, ac: Account):
        self.ac = ac
        self.sess = ac.session()
        self.access_token = ''
        self.mgc_id = None

    def _headers(self):
        return {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'User-Agent': APP_UA,
            'platform': '10',
            'csecuuid': self.ac.uuid,
            'canary': 'default',
            'token': self.ac.token,
        }

    def post(self, path, data=None):
        body = {
            'uuid': self.ac.uuid,
            'osType': 1,
            'cityId': 1,
            'clientVersion': '0.0.178',
        }
        if self.access_token:
            body.update(accessToken=self.access_token, mgcId=self.mgc_id)
        body.update(data or {})
        j = request_json(self.sess, self.HOST + path, headers=self._headers(),
                         data=json.dumps(body, separators=(',', ':')).encode())
        if path == '/video/login/mt' and isinstance(j.get('data'), dict):
            self.access_token = j['data'].get('accessToken') or ''
            self.mgc_id = j['data'].get('mgcId')
        return j

    def code(self, j):
        c = j.get('code')
        if c is not None:
            return c
        return (j.get('error') or {}).get('code')

    def coin_total(self):
        j = self.post('/video/coinTask/watchRecordV2', {'seconds': 0, 'feedsType': 0})
        try:
            return int((j.get('data') or {}).get('assetsInfo', {}).get('coinTotal') or 0)
        except (TypeError, ValueError):
            return 0

    def login(self):
        j = self.post('/video/login/mt', {
            'nonceStr': str(int(time.time() * 1000)),
            'innerSource': '',
            'channelType': 1,
            'feType': 2,
            'bundleVersion': '0.0.9237',
            'requestSourceType': 'direct_entrance',
            'serviceType': 'gameVideo',
            'isRewardMrnBundle': True,
        })
        return j


def _to_int(x, default=0):
    try:
        return int(x or 0)
    except (TypeError, ValueError):
        return default


def receive(v):
    """把累积金币入账，返回本次入账数。"""
    r = v.post('/video/resource/rollAdd/receiveReward', {})
    if v.code(r) in (0, 200):
        num = _to_int((r.get('data') or {}).get('rewardNum'))
        if num > 0:
            ok('入账 +%d 金币' % num)
        return (num, True)
    warn('入账：%s' % explain(r, '滚动入账'))
    return (0, False)


def video_loop(ac, every=12, max_rolls=5000, max_minutes=180):
    """只跑滚动产币：一直滚，直到服务端说今日上限 / 用户点停止 / 连续无产出。"""
    reset_stop()
    log('—— 视频中心 · 循环刷金币 ——')
    v = Video(ac)
    j = v.login()
    if not v.access_token:
        err('视频中心登录失败：%s' % explain(j, '视频中心登录'))
        return {'name': ac.name, 'ok': False, 'rolls': 0, 'total_in': 0,
                'before': None, 'after': None, 'note': '登录失败'}
    ok('视频中心登录成功')
    before = v.coin_total()
    log('起始金币：%s' % before)
    rolls = 0
    total_in = 0
    zero_streak = 0
    pause_streak = 0
    started = time.time()
    limit_seconds = max_minutes * 60
    while (not STOP_FLAG and rolls < max_rolls
           and time.time() - started < limit_seconds):
        rolls += 1
        try:
            j = v.post('/video/resource/rollAdd',
                       {'scene': 'feed', 'resourceType': 1, 'rollTimes': 1})
        except Exception as e:
            warn('第 %d 次滚动异常：%s' % (rolls, str(e)[:100]))
            break
        if v.code(j) not in (0, 200):
            warn('第 %d 次滚动：%s' % (rolls, explain(j, '滚动')))
            break
        d = j.get('data') or {}
        msg = str(j.get('msg') or j.get('message') or '')
        if d.get('exceedRollAddLimit') or '上限' in msg or '已达上限' in msg:
            ok('已到今日金币上限，停止（共滚动 %d 次）' % rolls)
            break
        add = _to_int(d.get('addNum'))
        zero_streak = zero_streak + 1 if add <= 0 else 0
        if d.get('pauseRollAdd'):
            pause_streak += 1
        else:
            pause_streak = 0
        acc = d.get('rollAddCoinAccumulate') or 0
        stage = (d.get('currentStageInfo') or {}).get('currentStage') or '?'
        max_stage = (d.get('currentStageInfo') or {}).get('maxStage') or '?'
        if rolls == 1 or rolls % 25 == 0:
            log('滚动 %d 次｜本次 +%d｜待入账 %s｜阶段 %s/%s'
                % (rolls, add, acc, stage, max_stage))
        if rolls % every == 0 or d.get('pauseRollAdd') or zero_streak >= 10:
            num, _ = receive(v)
            total_in += num
            zero_streak = 0
        if pause_streak >= 3:
            warn('连续 %d 次被要求暂停入账，停止以免空跑' % pause_streak)
            break
        if zero_streak >= 30:
            warn('连续 30 次无金币产出，停止')
            break
        time.sleep(random.uniform(0.3, 0.55))
    if not STOP_FLAG:
        try:
            num, _ = receive(v)
            total_in += num
        except Exception as e:
            warn('收尾入账异常：%s' % str(e)[:80])
    after = v.coin_total()
    log('结束：滚动 %d 次，本轮入账 %d 金币，余额 %s → %s'
        % (rolls, total_in, before, after))
    note = ''
    if STOP_FLAG:
        warn('已手动停止')
        note = '已手动停止'
    return {'name': ac.name, 'ok': True, 'rolls': rolls, 'total_in': total_in,
            'before': before, 'after': after, 'note': note}


def main():
    log('美团视频中心 v%s 启动（只跑金币）' % VERSION)
    accounts = load_accounts()
    if not accounts:
        msg = ('未配置账号。请填写 MT_TOKEN / MT_USER_ID / MT_UUID，'
               '或 MT_ACCOUNTS 多行 备注|token|uid|uuid|代理')
        err(msg)
        send_notify('美团视频中心\n' + msg)
        return 2
    results = []
    for ac in accounts:
        if not ac.token or not ac.uid:
            warn('账号 %s 缺 token/uid，跳过' % ac.name)
            results.append({'name': ac.name, 'ok': False, 'rolls': 0, 'total_in': 0,
                            'before': None, 'after': None, 'note': '缺 token/uid'})
            continue
        results.append(video_loop(ac))
        time.sleep(2)
    lines = ['美团视频中心 · 汇总']
    total = 0
    for r in results:
        total += r['total_in']
        if r['ok'] and r['before'] is not None:
            lines.append(f"{r['name']}：滚动 {r['rolls']} 次，本轮 +{r['total_in']} 金币，"
                         f"余额 {r['before']} → {r['after']}"
                         + (f"（{r['note']}）" if r['note'] else ''))
        else:
            lines.append(f"{r['name']}：{r['note'] or '失败'}")
    lines.append(f'合计入账 {total} 金币，共 {len(results)} 个账号')
    ok('全部账号跑完')
    send_notify('\n'.join(lines))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        warn('手动中断')
        sys.exit(130)
