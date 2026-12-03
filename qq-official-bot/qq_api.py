# QQ 官方机器人 API：拿 access_token、发群消息、发私聊消息。
# 接口按 QQ 机器人开放平台文档 + eogee 教程的实测写法。
# 被动回复（带 msg_id）不受主动消息每日额度限制，但必须在 5 分钟内发出。

import time

import httpx

from config import APP_ID, APP_SECRET

API_BASE = "https://api.sgroup.qq.com"
TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken"

_token = ""
_token_expire_at = 0.0


async def get_access_token():
    """取 access_token，缓存到过期前 60 秒。"""
    global _token, _token_expire_at
    now = time.time()
    if _token and now < _token_expire_at - 60:
        return _token
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            TOKEN_URL, json={"appId": APP_ID, "clientSecret": APP_SECRET}
        )
        r.raise_for_status()
        data = r.json()
    _token = data["access_token"]
    _token_expire_at = now + int(data.get("expires_in", 7200))
    return _token


def invalidate_token():
    """清掉缓存的 token，下次取 token 时重新向平台申请。401 后调用（M2）。"""
    global _token, _token_expire_at
    _token = ""
    _token_expire_at = 0.0


async def get_gateway_url():
    """取 WebSocket 网关地址。401 时清 token 缓存、重取一次再试（M2）。"""
    token = await get_access_token()
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.get(
            API_BASE + "/gateway",
            headers={"Authorization": "QQBot " + token},
        )
        try:
            r.raise_for_status()
        except httpx.HTTPStatusError as e:
            if e.response.status_code != 401:
                raise
            print("qq gateway 401: token invalid, refresh and retry once", flush=True)
            invalidate_token()
            token = await get_access_token()
            r = await client.get(
                API_BASE + "/gateway",
                headers={"Authorization": "QQBot " + token},
            )
            r.raise_for_status()
        return r.json()["url"]


def _split(text, limit=450):
    return [text[i : i + limit] for i in range(0, len(text), limit)] or [""]


async def _post(url, body):
    """发一次 POST。401 说明缓存的 token 已失效：清缓存、重取一次、只重试一次（M2）。"""
    token = await get_access_token()
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            url,
            headers={"Authorization": "QQBot " + token},
            json=body,
        )
        try:
            r.raise_for_status()
        except httpx.HTTPStatusError as e:
            if e.response.status_code != 401:
                raise
            print("qq api 401: token invalid, refresh and retry once", flush=True)
            invalidate_token()
            token = await get_access_token()
            r = await client.post(
                url,
                headers={"Authorization": "QQBot " + token},
                json=body,
            )
            r.raise_for_status()
        return r.json()


async def send_group_message(group_openid, content, msg_id=None):
    """往群里发消息。带 msg_id 是被动回复（回某条消息），不带是主动推送。"""
    for seq, chunk in enumerate(_split(content.strip()), 1):
        body = {"msg_type": 0, "content": chunk, "msg_seq": seq}
        if msg_id:
            body["msg_id"] = msg_id
        await _post(API_BASE + "/v2/groups/" + group_openid + "/messages", body)


async def send_c2c_message(user_openid, content, msg_id=None):
    """给私聊发消息。带 msg_id 是被动回复。"""
    for seq, chunk in enumerate(_split(content.strip()), 1):
        body = {"msg_type": 0, "content": chunk, "msg_seq": seq}
        if msg_id:
            body["msg_id"] = msg_id
        await _post(API_BASE + "/v2/users/" + user_openid + "/messages", body)
