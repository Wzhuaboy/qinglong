import os, sys, json, time, random, re, subprocess, traceback
from datetime import datetime
from pathlib import Path
import requests as _requests
USE_CFFI = False
try:
    from curl_cffi import requests as _curl_requests
    USE_CFFI = True
except ImportError:
    pass
PDD_MINI_APP_ID = 'wx32540bd863b27570'
PDD_XCX_VERSION = 'v8.6.21'
PDD_APP_ID = 33
MANOR_BASE = 'https://mobile.yangkeduo.com/proxy/api/api'
LOGIN_BASE = 'https://api.pinduoduo.com'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf254193e) XWEB/19841'
COOKIE_STR = os.environ.get('PDD_COOKIE', '').strip()

def log(msg):
    ts = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    print(f'[{ts}] {msg}', flush=True)

def mask(s, h=4, t=4):
    s = str(s)
    if len(s) <= h + t:
        return s[:h] + '***'
    return s[:h] + '***' + s[-t:]

def cookie_str_to_dict(cookie_str):
    cookies = {}
    for item in cookie_str.split(';'):
        item = item.strip()
        if '=' in item:
            k, v = item.split('=', 1)
            cookies[k.strip()] = v.strip()
    return cookies

def cookie_dict_to_str(cookies):
    return '; '.join((f'{k}={v}' for k, v in cookies.items()))

def extract_uid(cookie_str):
    m = re.search('pdd_user_id=(\\d+)', cookie_str)
    return m.group(1) if m else ''

def make_session():
    if USE_CFFI:
        s = _curl_requests.Session(impersonate='chrome')
    else:
        s = _requests.Session()
        s.headers.update({'Accept-Language': 'zh-CN,zh;q=0.9', 'Accept-Encoding': 'gzip, deflate, br'})
    s.headers.update({'User-Agent': UA})
    return s

def make_manor_headers(pdduid, cookie_str):
    headers = {'User-Agent': UA, 'Accept': 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8', 'Origin': 'https://mobile.yangkeduo.com', 'Referer': 'https://mobile.yangkeduo.com/garden_index_lz_0.html'}
    cookies = cookie_str_to_dict(cookie_str)
    return (headers, cookies)

def get_water(pdduid, cookie_str):
    url = f'{MANOR_BASE}/manor-gateway/manor/query/user/water'
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    try:
        r = s.post(f'{url}?pdduid={pdduid}&is_back=1', headers=headers, cookies=cookies, json={}, timeout=15)
        return r.json().get('water_amount', 0)
    except Exception:
        return 0

def water_tree(pdduid, cookie_str, tubetoken, max_times=50):
    water = get_water(pdduid, cookie_str)
    log(f'  [浇水] 当前水滴: {water}')
    if water < 10:
        log(f'  [浇水] 水滴不足10颗，跳过')
        return 0
    url = f'{MANOR_BASE}/manor/water/cost'
    count = min(max_times, water // 10)
    watered = 0
    for i in range(count):
        body = {'atw': True, 'location_auth': False, 'last_stay_time': 10 + i * 4, 'can_trigger_random_mission': False, 'product_scene': 0, 'minor': False, 'ext_params': {'can_trigger201824': True}, 'mission_type': 0, 'cost_water_amount': 10, 'merge_cost': False, 'fun_id': 'wechat_app_home', 'lower_end_device': False, 'cost_water_competition_in_scene_icon': False, 'is_small_screen': True, 'tubetoken': tubetoken, 'fun_pl': 2}
        headers, cookies = make_manor_headers(pdduid, cookie_str)
        s = make_session()
        r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
        result = r.json()
        left = result.get('now_water_amount')
        if left is not None and left < water:
            water = left
            watered += 1
            log(f'  [浇水] {watered}/{count}, 剩余: {left}')
            if left < 10:
                break
            time.sleep(0.3)
        else:
            log(f'  [浇水] 水滴未扣除，停止')
            break
    final = get_water(pdduid, cookie_str)
    log(f'  [浇水] 完成! 浇水{watered}次, 剩余水滴: {final}')
    return watered

def get_home_page(pdduid, cookie_str, tubetoken):
    url = f'{MANOR_BASE}/manor-query/proxy/home/page'
    body = {'mission_type': 0, 'fun_id': 'wechat_app_home', 'message_source': None, 'page_type': 'HOME_PAGE', 'push_source_mission_type': 0, 'fruit_config_version': '', 'unlock_scene_version': '', 'app_home_click_icon_type': None, 'tubetoken': tubetoken, 'push_act_source': None, 'need_show_home_popup': True, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    if result.get('error_code') == 40001:
        log(f'  [首页] 验证失败, Cookie可能已过期')
        return (None, None)
    new_tubetoken = result.get('tubetoken', tubetoken)
    water_amount = result.get('water_amount', 0)
    log(f'  [首页] 水滴: {water_amount}')
    return (new_tubetoken, water_amount)

def get_mission_list(pdduid, cookie_str, tubetoken):
    log(f'  [任务] 获取任务列表...')
    url = f'{MANOR_BASE}/manor/mission/list'
    body = {'activity_id_list': [201015, 201036], 'mission_types': [38160, 38242, 38090, 38451, 37859, 38428, 38500, 38501, 38502, 38503, 38504, 38505, 38600, 38601, 38700, 38701, 38800, 38900, 37900, 37950, 38000, 38050, 38100, 38150], 'request_params': {'act201015EntryInfo': {}, 'act201036EntryInfo': {}}, 'lower_end_device': False, 'tubetoken': tubetoken, 'fun_pl': 2}
    for i in range(1, 9):
        body['request_params']['act201015EntryInfo'][str(i)] = {'needRefresh': True}
        body['request_params']['act201036EntryInfo'][str(i)] = {'needRefresh': True}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    activity_map = result.get('activity_vo_map', {})
    tasks = []
    for act_id_str, act_data in activity_map.items():
        act_id = int(act_id_str)
        act_missions = act_data.get('mission_list', {})
        if not act_missions:
            continue
        for mission_id_str, m in act_missions.items():
            mission_id = int(mission_id_str)
            reward_info = m.get('reward_info') or []
            reward_amount = 0
            reward_type = ''
            for ri in reward_info:
                if ri.get('reward_type') == 1:
                    reward_amount = ri.get('min_reward_amount', 0)
                    reward_type = '水滴'
                    break
            if not reward_amount:
                for ri in reward_info:
                    reward_amount = ri.get('min_reward_amount', 0)
                    reward_type = f'T{ri.get("reward_type", "?")}'
                    break
            tasks.append({'activity_id': act_id, 'mission_id': mission_id, 'type': m.get('type'), 'unified_status': m.get('unified_status'), 'is_draw': m.get('is_draw', False), 'is_open': m.get('is_open', False), 'finished_count': m.get('finished_count', 0), 'max_count': m.get('max_count', 0), 'reward_amount': reward_amount, 'reward_type': reward_type})
    can_claim = [t for t in tasks if not t['is_draw'] and t['is_open'] and (t['finished_count'] >= 1)]
    need_accept = [t for t in tasks if not t['is_draw'] and (not t['is_open']) and (t['finished_count'] >= 1)]
    if not tasks:
        log(f'  [任务] 任务列表为空, 接口返回字段: {list(result.keys())} error_msg={result.get("error_msg", "")}')
    if tasks:
        log(f'  [任务] 共{len(tasks)}个, 可领取: {len(can_claim)}, 需接受: {len(need_accept)}')
        for t in tasks:
            flag = ''
            if not t['is_draw'] and t['is_open'] and (t['finished_count'] >= 1):
                flag = ' [可领]'
            elif not t['is_draw'] and (not t['is_open']) and (t['finished_count'] >= 1):
                flag = ' [需接]'
            log(f'    act={t["activity_id"]} id={t["mission_id"]} draw={t["is_draw"]} open={t["is_open"]} done={t["finished_count"]}/{t["max_count"]} +{t["reward_amount"]}{t["reward_type"]}{flag}')
    return (can_claim, need_accept)

def accept_mission(pdduid, cookie_str, tubetoken, activity_id, mission_id):
    url = f'{MANOR_BASE}/manor/mission/accept'
    body = {'mission_id': mission_id, 'activity_id': activity_id, 'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    if result.get('success'):
        log(f'  [任务] 接受成功 act={activity_id} id={mission_id}')
        return True
    log(f'  [任务] 接受失败 act={activity_id} id={mission_id}: {result.get("error_msg", "")}')
    return False

def claim_mission(pdduid, cookie_str, tubetoken, activity_id, mission_id):
    url = f'{MANOR_BASE}/manor/mission/draw'
    body = {'mission_id': mission_id, 'activity_id': activity_id, 'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    if result.get('success'):
        reward = result.get('water', result.get('reward_amount', 0))
        log(f'  [任务] 领取成功 act={activity_id} id={mission_id}: +{reward}水滴')
        return True
    log(f'  [任务] 领取失败 act={activity_id} id={mission_id}: {result.get("error_msg", "")}')
    return False

def daily_checkin(pdduid, cookie_str, tubetoken):
    log(f'  [签到] 签到中...')
    url = f'{MANOR_BASE}/manor/common/apply/activity'
    body = {'type': 201811, 'params': {'ui_id': 3, 'type': 2}, 'fun_id': 'wechat_app_home', 'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    if result.get('success'):
        log(f'  [签到] 成功!')
        return True
    log(f'  [签到] 今日已签到')
    return False

def get_friend_list(pdduid, cookie_str, tubetoken):
    log(f'  [偷水] 获取好友列表...')
    url = f'{MANOR_BASE}/manor-query/friend/list/page'
    body = {'page_num': 1, 'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    friend_list = result.get('friend_list', [])
    can_steal = []
    for f in friend_list:
        steal_status = f.get('steal_water_status', {})
        if steal_status.get('status') == 2:
            can_steal.append({'uid': f.get('uid'), 'nickname': f.get('nickname', '未知'), 'amount': f.get('amount', 0)})
    log(f'  [偷水] 可偷好友: {len(can_steal)} 人')
    for f in can_steal:
        log(f'    uid={f["uid"]} {f["nickname"]} 水量={f["amount"]}')
    return can_steal

def get_steal_chances(pdduid, cookie_str, tubetoken):
    url = f'{MANOR_BASE}/manor/steal/chance/lack'
    body = {'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    activity_map = result.get('activity_vo_map', {})
    steal_info = activity_map.get('201423', {})
    free_chance = steal_info.get('free_chance', 0)
    daily_free_chance = steal_info.get('daily_free_chance', 0)
    rest_chance = steal_info.get('rest_chance', 0)
    robots = steal_info.get('robots', [])
    log(f'  [偷水] 免费次数: {free_chance}, 每日总次数: {daily_free_chance}, 剩余: {rest_chance}')
    robot_uids = [(r.get('uid'), r.get('nickname', '机器人'), r.get('water', 0)) for r in robots]
    return (rest_chance, robot_uids)

def steal_water_from_friend(pdduid, cookie_str, tubetoken, friend_uid, dog_status):
    url = f'{MANOR_BASE}/manor/steal/water'
    body = {'friend_uid': friend_uid, 'steal_type': 10, 'dog_status': dog_status, 'tubetoken': tubetoken, 'fun_pl': 2}
    headers, cookies = make_manor_headers(pdduid, cookie_str)
    s = make_session()
    r = s.post(f'{url}?pdduid={pdduid}', headers=headers, cookies=cookies, json=body, timeout=15)
    result = r.json()
    steal_amount = result.get('steal_amount', 0) or 0
    bitten = result.get('bitten_water', 0) or 0
    return (steal_amount, bitten)

def steal_from_friends(pdduid, cookie_str, tubetoken):
    friends = get_friend_list(pdduid, cookie_str, tubetoken)
    rest_chance, robot_uids = get_steal_chances(pdduid, cookie_str, tubetoken)
    all_targets = [(f['uid'], f['nickname'], f['amount']) for f in friends]
    all_targets.extend(robot_uids)
    if not all_targets:
        log(f'  [偷水] 没有可偷的目标')
        return
    total_stolen = 0
    steal_count = 0
    if rest_chance <= 0:
        log(f'  [偷水] 今日偷水次数已用完, 跳过')
        return
    max_steals = min(rest_chance, len(all_targets))
    log(f'  [偷水] 开始偷水, 最多 {max_steals} 次...')
    for target_uid, nickname, water in all_targets[:max_steals]:
        if water <= 0:
            continue
        dog = random.randint(1, 3)
        stolen = 0
        for retry in range(3):
            amount, bitten = steal_water_from_friend(pdduid, cookie_str, tubetoken, target_uid, dog)
            if amount is not None and amount > 0:
                stolen = amount
                break
            if bitten is not None and bitten > 0:
                time.sleep(0.15)
                continue
            time.sleep(0.15)
        if stolen > 0:
            total_stolen += stolen
            steal_count += 1
            log(f'  [偷水] uid={target_uid} {nickname} dog={dog}: +{stolen}滴')
        else:
            log(f'  [偷水] uid={target_uid} {nickname} dog={dog}: 未偷到(重试{retry + 1}次)')
        time.sleep(0.3)
    log(f'  [偷水] 完成! 共偷 {steal_count} 次, 获得 {total_stolen} 水滴')
LOG_LINES=[]
_orig_log=log
def log(msg):
    LOG_LINES.append(str(msg))
    _orig_log(msg)
def process_one(cookie_str):
    pdduid=extract_uid(cookie_str)
    if not pdduid:
        log('[错误] PDD_COOKIE 缺少 pdd_user_id')
        return
    log(f'UID: {pdduid}')
    cookies=cookie_str_to_dict(cookie_str)
    tubetoken=cookies.get('tubetoken','')
    new_token,water=get_home_page(pdduid,cookie_str,tubetoken)
    if new_token is None:
        log('[失败] Cookie 无效')
        return
    if new_token:
        tubetoken=new_token
    log(f'当前水滴: {water}')
    daily_checkin(pdduid,cookie_str,tubetoken)
    time.sleep(1)
    water_tree(pdduid,cookie_str,tubetoken,max_times=50)
    time.sleep(1)
    can_claim,need_accept=get_mission_list(pdduid,cookie_str,tubetoken)
    if need_accept:
        log(f'  [任务] 正在接受 {len(need_accept)} 个任务...')
        for t in need_accept:
            accept_mission(pdduid,cookie_str,tubetoken,t['activity_id'],t['mission_id'])
            time.sleep(0.5)
    if can_claim:
        log(f'  [任务] 正在领取 {len(can_claim)} 个任务...')
        for t in can_claim:
            claim_mission(pdduid,cookie_str,tubetoken,t['activity_id'],t['mission_id'])
            time.sleep(0.5)
    steal_from_friends(pdduid,cookie_str,tubetoken)
    final=get_water(pdduid,cookie_str)
    log(f'最终水滴: {final}')
def main():
    log('拼多多果园 - 自动浇水领水滴')
    if not COOKIE_STR:
        log('[错误] 未配置 PDD_COOKIE')
        return
    accounts=[c.strip() for c in COOKIE_STR.split('&') if c.strip()]
    log(f'共 {len(accounts)} 个账号')
    for i,c in enumerate(accounts,1):
        log(f'--- 账号 [{i}/{len(accounts)}] ---')
        try:
            process_one(c)
        except Exception as e:
            log(f'[账号异常] {e}')
    log('全部账号处理完毕')
    try:
        from notify import send
        tail='\n'.join(LOG_LINES[-30:])[:1800]
        send('拼多多果园',tail)
    except Exception:
        pass
if __name__=='__main__':
    main()
