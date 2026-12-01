# QQ 官方机器人入口：关键词 -> 网址自动回复。
# 群里：只有 @ 机器人发来的消息平台才会推送（GROUP_AT_MESSAGE_CREATE），
# 命中关键词就回，没命中保持沉默；私聊：任何关键词都回，没命中回全部项目列表。
# 项目清单自动读小站 projects.json（每 10 分钟刷新一次），改清单不用重启。

import asyncio
import re
import sys

import projects
import qq_api
from config import APP_ID, APP_SECRET
from qq_gateway import Gateway


def list_all():
    return "\n".join(
        str(i + 1) + ". " + p["name"] for i, p in enumerate(projects.get_projects())
    )


def help_text():
    return "发关键词查网页地址，比如：数字合并\n\n全部项目：\n" + list_all()


def find_hits(q):
    q = q.lower()
    hits = []
    for p in projects.get_projects():
        if q in p["name"].lower():
            hits.append(p)
            continue
        for k in p["keys"]:
            kl = k.lower()
            if kl in q or q in kl:
                hits.append(p)
                break
    return hits


def build_reply(text, is_group):
    q = text.strip().lower()
    if not q:
        return None
    if q in ("/start", "帮助", "help"):
        return help_text()
    hits = find_hits(q)
    if len(hits) == 1:
        return hits[0]["name"] + "\n" + hits[0]["url"]
    if len(hits) > 1:
        return "找到 " + str(len(hits)) + " 个：\n" + "\n\n".join(
            p["name"] + "\n" + p["url"] for p in hits
        )
    if is_group:
        return None  # 群里没命中就不回，避免刷屏
    return "没找到 [" + text.strip() + "]，试试这些关键词：\n" + list_all()


def strip_at(raw):
    return re.sub(r"@\S+", "", raw or "").strip()


async def on_event(event_type, data):
    try:
        if event_type == "GROUP_AT_MESSAGE_CREATE":
            group_openid = data.get("group_openid", "")
            content = strip_at(data.get("content"))
            msg_id = data.get("id")
            if not group_openid or not content:
                return
            print("[group]", group_openid, repr(content), flush=True)
            reply = build_reply(content, True)
            if reply:
                await qq_api.send_group_message(group_openid, reply, msg_id=msg_id)
                print("[reply group]", group_openid, repr(reply[:80]), flush=True)
        elif event_type == "C2C_MESSAGE_CREATE":
            author = data.get("author") or {}
            user_openid = author.get("user_openid", "")
            content = (data.get("content") or "").strip()
            msg_id = data.get("id")
            if not user_openid or not content:
                return
            print("[c2c]", user_openid, repr(content), flush=True)
            reply = build_reply(content, False)
            if reply:
                await qq_api.send_c2c_message(user_openid, reply, msg_id=msg_id)
                print("[reply c2c]", user_openid, repr(reply[:80]), flush=True)
    except Exception as e:
        print("event error:", repr(e), flush=True)


async def main():
    if not APP_ID or not APP_SECRET:
        print("先把 AppID 和 AppSecret 填进 config.py（去 https://q.qq.com 注册机器人后拿）")
        sys.exit(1)
    await projects.init()
    asyncio.create_task(projects.refresh_loop())
    print("QQ 官方机器人启动，关键词自动回复已就绪", flush=True)
    await Gateway(on_event).run()


if __name__ == "__main__":
    asyncio.run(main())
