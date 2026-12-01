# 项目清单自动读取：定时从小站 projects.json 拉取，失败时用 config.py 的 PROJECTS 兜底。
# 小站 projects.json 只认有网址的项目；visible 为 false 的也认（婚礼、导航、拼恒哥都有网址）。
import asyncio

import httpx

from config import EXTRA_KEYS, EXTRA_PROJECTS
from config import PROJECTS as FALLBACK_PROJECTS
from config import PROJECTS_REFRESH_SECONDS, PROJECTS_URL

_current = list(FALLBACK_PROJECTS)


def get_projects():
    return list(_current)


def _from_projects_json(data):
    out = []
    for p in data.get("projects", []):
        url = (p.get("url") or "").strip()
        if not url:
            continue
        name = (p.get("name") or "").strip()
        if not name:
            continue
        pid = (p.get("id") or "").strip()
        keys = [name]
        if pid:
            keys.append(pid)
        keys.extend(EXTRA_KEYS.get(pid, []))
        out.append({"name": name, "keys": keys, "url": url})
    names = {x["name"] for x in out}
    for p in EXTRA_PROJECTS:
        if p["name"] not in names:
            out.append(dict(p))
    return out


async def _fetch_once():
    async with httpx.AsyncClient(timeout=15, trust_env=False) as client:
        r = await client.get(PROJECTS_URL)
        r.raise_for_status()
        return _from_projects_json(r.json())


async def refresh_once():
    global _current
    try:
        new = await _fetch_once()
    except Exception as e:
        print("projects refresh failed:", repr(e), flush=True)
        return False
    if not new:
        print("projects refresh: empty list, keep old", flush=True)
        return False
    _current = new
    print("projects refreshed: " + str(len(new)) + " projects", flush=True)
    return True


async def refresh_loop():
    while True:
        await asyncio.sleep(PROJECTS_REFRESH_SECONDS)
        await refresh_once()


async def init():
    ok = await refresh_once()
    if not ok:
        print("projects init: use fallback PROJECTS from config.py", flush=True)
