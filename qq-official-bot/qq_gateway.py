# QQ 官方 WebSocket 网关：鉴权、心跳、断线恢复、事件分发。
# intents = 1 << 25（群聊和单聊事件），按 eogee 教程实测写法。

import asyncio
import json

import websockets

import qq_api

INTENTS = 1 << 25


class Gateway:
    def __init__(self, on_event):
        self.on_event = on_event
        self.session_id = None
        self.last_seq = None

    async def _heartbeat(self, ws, interval):
        while True:
            await asyncio.sleep(interval)
            try:
                await ws.send(json.dumps({"op": 1, "d": self.last_seq}))
            except Exception:
                return

    async def _session(self):
        token = await qq_api.get_access_token()
        url = await qq_api.get_gateway_url()
        async with websockets.connect(url) as ws:
            hello = json.loads(await ws.recv())
            interval = hello["d"]["heartbeat_interval"] / 1000
            if self.session_id:
                await ws.send(
                    json.dumps(
                        {
                            "op": 6,
                            "d": {
                                "token": "QQBot " + token,
                                "session_id": self.session_id,
                                "seq": self.last_seq,
                            },
                        }
                    )
                )
            else:
                await ws.send(
                    json.dumps(
                        {
                            "op": 2,
                            "d": {
                                "token": "QQBot " + token,
                                "intents": INTENTS,
                                "shard": [0, 1],
                                "properties": {
                                    "os": "server",
                                    "browser": "qq-official-bot",
                                    "device": "qq-official-bot",
                                },
                            },
                        }
                    )
                )
            hb = asyncio.create_task(self._heartbeat(ws, interval))
            try:
                async for raw in ws:
                    try:
                        data = json.loads(raw)
                    except Exception:
                        continue
                    if data.get("s") is not None:
                        self.last_seq = data["s"]
                    if data.get("op") == 0 and data.get("t"):
                        if data["t"] == "READY":
                            self.session_id = (data.get("d") or {}).get(
                                "session_id"
                            ) or self.session_id
                        await self.on_event(data["t"], data.get("d") or {})
                    elif data.get("op") == 11:
                        pass
                    elif data.get("op") == 9:
                        self.session_id = None
                        self.last_seq = None
                        return
            finally:
                hb.cancel()

    async def run(self):
        delay = 3
        while True:
            try:
                await self._session()
            except Exception as e:
                print("gateway error:", repr(e), flush=True)
            print("gateway reconnect in", delay, "s", flush=True)
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)
