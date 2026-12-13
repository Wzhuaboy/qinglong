import hashlib
import hmac
import json
import os
import random
import time
import urllib.request
import urllib.error
import uuid
from datetime import datetime, timezone

BASE = "https://api.v2.meiletao.com.cn/api/v1"
SECRET = "uZ9nGuDx_SCmj_ATOe1pgB8ZH7FDuoRZVo2c6i6MdXulzkHr6W2ilmbhFSfWAa7a"
SLOT_INTER = "9495461467689782"
NETWORK_SLOT = "104877611"
APP_VERSION = "2.0.11"
VER_CODE = "3000065"
CHANNEL = "official"

LOG_LINES = []


def log(msg):
    line = f"[{datetime.now().strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    LOG_LINES.append(line)


def iso_of(ms):
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


def fingerprint():
    return {
        "brand": os.environ.get("MLT_BRAND", "Xiaomi"),
        "model": os.environ.get("MLT_MODEL", "23127PN0CC"),
        "os": "Android",
        "os_version": os.environ.get("MLT_OS_VERSION", "14"),
        "install_source": "",
        "risk_signals": {
            "emulator": 0,
            "rooted": 0,
            "usb_debug": 0,
            "detected_at": iso_of(int(time.time() * 1000)),
            "detector_version": "1",
        },
    }


class MltApi:
    def __init__(self, device_id, token=""):
        self.device_id = device_id
        self.token = token

    def call(self, path, method="GET", body=None, token=None):
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode() if body is not None else b""
        ts = str(int(time.time()))
        nonce = uuid.uuid4().hex
        sign_str = f"{method.upper()}\n/api/v1{path.split('?')[0]}\n{ts}\n{nonce}\n{hashlib.sha256(raw).hexdigest()}\n"
        sign = hmac.new(SECRET.encode(), sign_str.encode(), hashlib.sha256).hexdigest()
        headers = {
            "X-Device-Id": self.device_id,
            "X-App-Platform": "android",
            "X-Timestamp": ts,
            "X-Nonce": nonce,
            "X-Sign": sign,
            "X-App-Version-Code": VER_CODE,
            "X-App-Channel": CHANNEL,
            "User-Agent": "okhttp/4.12.0",
            "Accept": "application/json",
        }
        tk = self.token if token is None else token
        if tk:
            headers["Authorization"] = f"Bearer {tk}"
        req = urllib.request.Request(BASE + path, data=raw if body is not None else None, headers=headers, method=method.upper())
        if body is not None:
            req.add_header("Content-Type", "application/json; charset=utf-8")
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                text = resp.read().decode("utf-8", "replace")
                code = resp.status
        except urllib.error.HTTPError as e:
            text = e.read().decode("utf-8", "replace")
            code = e.code
        try:
            return json.loads(text)
        except Exception:
            return {"code": code, "message": text[:140]}

    def guest_login(self):
        body = fingerprint()
        body["platform"] = "android"
        body["channel"] = CHANNEL
        body["existing_only"] = 0
        return self.call("/app/auth/guest", "POST", body, token="")

    def sms_send(self, phone):
        return self.call("/app/auth/sms/send", "POST", {"phone": phone, "scene": "LOGIN"}, token="")

    def phone_login(self, phone, sms_code):
        return self.call("/app/auth/phone-login", "POST", {
            "phone": phone,
            "sms_code": sms_code,
            "platform": "android",
            "channel": CHANNEL,
        }, token="")

    def me(self):
        return self.call("/app/me", "GET")

    def wallet(self):
        data = self.call("/app/wallet", "GET").get("data")
        return data if isinstance(data, dict) else {}


def build_event(uid, kind, decision_id, slot, ad_type, scene, page_code, ecpm, load_id, started_ms, with_network):
    now_ms = int(time.time() * 1000)
    raw = {
        "host_ad_type": ad_type,
        "timing_source": "host_request",
        "page_code": page_code,
        "sdk_user_id": uid,
        "network_ad_type": 4,
        "network_id": 22,
        "placement_id": slot,
        "eCPM_original": str(ecpm),
        "bid_type": 1,
        "is_header_bidding": 1,
        "platform_code": "tobid",
    }
    ev = {
        "event_id": str(uuid.uuid4()),
        "request_id": decision_id,
        "slot_code": slot,
        "platform_code": "tobid",
        "platform_name": "ToBid",
        "ad_type": ad_type,
        "scene": scene,
        "app_version": APP_VERSION,
        "started_at": iso_of(started_ms),
        "occurred_at": iso_of(now_ms),
        "elapsed_ms": max(0, now_ms - started_ms),
        "kind": kind,
        "content": {"source": "tobid_sdk", "captured_at": iso_of(now_ms)},
        "risk_coverage": "unavailable",
        "raw": raw,
    }
    if with_network:
        ev["network"] = "gromore"
        ev["network_slot"] = NETWORK_SLOT
        ev["load_id"] = load_id
        ev["currency"] = "CNY"
        ev["ecpm"] = str(ecpm)
        ev["price_unit"] = "fen_per_mille"
        ev["price_source"] = "tobid_sdk"
    return ev


SCENE_PAGE = {
    "welfare": "welfare",
    "gift": "gift",
    "page_enter": "home",
    "signin_makeup": "sign_in",
    "timed_interstitial": "home",
    "article_exit": "article",
}


def combo_for_scene(scene):
    base = scene.rsplit("_", 1)[0] if scene.rsplit("_", 1)[-1].isdigit() else scene
    page = SCENE_PAGE.get(base, SCENE_PAGE.get(scene, "home"))
    if base in ("welfare", "gift"):
        biz = scene.rsplit("_", 1)[-1]
    elif scene == "signin_makeup":
        biz = "date"
    elif scene == "article_exit":
        biz = "article"
    else:
        biz = "ts"
    return (scene, page, biz)


_env_scenes = [x.strip() for x in os.environ.get("MLT_AD_SCENES", "").split(",") if x.strip()]
if _env_scenes:
    AD_CANDIDATES = [combo_for_scene(x) for x in _env_scenes]
else:
    AD_CANDIDATES = [
        ("welfare_1", "welfare", "1"),
        ("gift_1", "gift", "1"),
        ("timed_interstitial", "home", "ts"),
        ("timed_interstitial", "index", "ts"),
        ("timed_interstitial", "main", ""),
        ("timed_interstitial", "article", "article"),
        ("timed_interstitial", "sign_in", "date"),
        ("timed_interstitial", "welfare", "1"),
        ("timed_interstitial", "gift", "1"),
        ("page_enter", "home", "ts"),
        ("page_enter", "index", "ts"),
        ("page_enter", "article", "article"),
        ("page_enter", "sign_in", "date"),
        ("page_enter", "welfare", "1"),
        ("page_enter", "gift", "1"),
        ("welfare_1", "home", "1"),
        ("gift_1", "home", "1"),
        ("timed_interstitial", "home", "ts", {"slot_code": SLOT_INTER, "ad_type": "interstitial", "page_code": "home"}),
        ("page_enter", "home", "ts", {"slot_code": SLOT_INTER, "ad_type": "interstitial", "page_code": "home"}),
        ("timed_interstitial", "home", "ts", {"slot_id": SLOT_INTER, "position": "home"}),
        ("page_enter", "home", "ts", {"slot_id": SLOT_INTER, "position": "home"}),
    ]


def human_sleep(lo, hi):
    time.sleep(random.uniform(lo, hi))


def pick_ecpm():
    return max(3000, min(42000, int(random.lognormvariate(9.55, 0.45))))


def extract_wait_hint(data):
    if not isinstance(data, dict):
        return 0
    for key in ("retry_after", "retry_after_seconds", "wait_seconds", "cooldown_seconds", "next_in_seconds"):
        val = data.get(key)
        if isinstance(val, (int, float)) and val > 0:
            return min(int(val), 3600)
    for key in ("next_allowed_at", "next_at", "retry_at"):
        val = data.get(key)
        if isinstance(val, (int, float)) and val > 0:
            ts = val / 1000 if val > 10_000_000_000 else val
            wait = int(ts - time.time())
            if 0 < wait <= 3600:
                return wait
    return 0


SAFE_KEYS = ("id", "record_id", "claim_id", "participation_id", "checkin_id", "task_id", "welfare_id", "gift_id",
             "status", "state", "type", "amount", "coin", "coins", "reward", "reward_amount",
             "can_claim", "claimable", "available", "claimed", "participated", "checked_in", "is_claimed",
             "title", "name", "date", "day", "progress", "target", "count", "total", "sort", "level",
             "enabled", "business_date", "next_refresh_at", "server_time", "amount_max",
             "slot_id", "slot", "kind", "category", "label", "time", "period", "window",
             "start", "end", "start_time", "end_time", "start_at", "end_at", "begin_time", "finish_time",
             "opens_at", "closes_at", "open_time", "close_time", "reserve_start", "reserve_end",
             "reserved", "can_reserve", "reservable", "full", "is_full", "quota", "remaining", "capacity")
ID_KEYS = ("record_id", "claim_id", "participation_id", "checkin_id", "welfare_id", "gift_id", "task_id", "id")
CLAIMABLE_WORDS = ("available", "claimable", "pending", "unclaimed", "not_claimed", "open", "active", "ready", "can_claim", "todo", "unfinished")


def safe_item(item):
    out = {}
    if isinstance(item, dict):
        for key in SAFE_KEYS:
            val = item.get(key)
            if isinstance(val, (int, float, bool)) or (isinstance(val, str) and len(val) <= 30):
                out[key] = val
    return out


def describe_data(data, depth=0):
    if depth > 3:
        return type(data).__name__
    if isinstance(data, dict):
        parts = [f"keys={sorted(data.keys())}"]
        for key, val in data.items():
            if isinstance(val, list):
                parts.append(f"{key}: list len={len(val)}")
                for item in val[:3]:
                    if isinstance(item, dict):
                        parts.append(f"  item keys={sorted(item.keys())} safe={safe_item(item)}")
                    else:
                        parts.append(f"  item type={type(item).__name__}")
            elif isinstance(val, dict):
                parts.append(f"{key}: dict keys={sorted(val.keys())} safe={safe_item(val)}")
            elif key in SAFE_KEYS and (isinstance(val, (int, float, bool)) or (isinstance(val, str) and len(val) <= 30)):
                parts.append(f"{key}={val}")
        return " | ".join(parts)[:1200]
    if isinstance(data, list):
        parts = [f"list len={len(data)}"]
        for item in data[:3]:
            if isinstance(item, dict):
                parts.append(f"item keys={sorted(item.keys())} safe={safe_item(item)}")
            else:
                parts.append(f"item type={type(item).__name__}")
        return " | ".join(parts)[:1200]
    return f"type={type(data).__name__}"


def claimable_hint(item):
    if not isinstance(item, dict):
        return False
    for key in ("can_claim", "claimable", "available"):
        if item.get(key) is True:
            return True
    for key in ("status", "state"):
        val = item.get(key)
        if isinstance(val, str) and val.lower() in CLAIMABLE_WORDS:
            return True
    if item.get("claimed") is False or item.get("is_claimed") is False or item.get("participated") is False or item.get("checked_in") is False:
        return True
    return False


def collect_candidates(data, depth=0, out=None):
    if out is None:
        out = []
    if depth > 4:
        return out
    if isinstance(data, dict):
        rid = ""
        for key in ID_KEYS:
            val = data.get(key)
            if isinstance(val, (int, float)) and val > 0:
                rid = str(int(val))
                break
            if isinstance(val, str) and val.isdigit() and int(val) > 0:
                rid = val
                break
        if rid and all(c[0] != rid for c in out):
            out.append((rid, claimable_hint(data), safe_item(data)))
        for val in data.values():
            if isinstance(val, (dict, list)):
                collect_candidates(val, depth + 1, out)
    elif isinstance(data, list):
        for item in data[:20]:
            collect_candidates(item, depth + 1, out)
    return out


SLOT_START_KEYS = ("start_time", "start_at", "start", "begin_time", "opens_at", "open_time", "reserve_start", "time")
SLOT_END_KEYS = ("end_time", "end_at", "end", "finish_time", "closes_at", "close_time", "reserve_end")
SLOT_OPEN_WORDS = ("open", "available", "reservable", "active", "ready", "can_reserve", "可预约", "进行中", "开放")
SLOT_CLOSED_WORDS = ("closed", "full", "ended", "expired", "finished", "not_started", "upcoming", "已满", "已结束", "未开始", "未到")


def parse_clock_minutes(val):
    if isinstance(val, (int, float)) and val > 0:
        ts = val / 1000 if val > 10_000_000_000 else val
        if ts > 1_000_000_000:
            dt = datetime.fromtimestamp(ts)
            return dt.hour * 60 + dt.minute
        if 0 <= val < 24 * 60:
            return int(val)
        return None
    if isinstance(val, str):
        text = val.strip()
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"):
            try:
                dt = datetime.strptime(text[:19], fmt)
                return dt.hour * 60 + dt.minute
            except Exception:
                pass
        parts = text.replace("：", ":").split(":")
        if len(parts) >= 2 and parts[0].strip().isdigit() and parts[1].strip()[:2].isdigit():
            hour = int(parts[0].strip())
            minute = int(parts[1].strip()[:2])
            if 0 <= hour < 24 and 0 <= minute < 60:
                return hour * 60 + minute
    return None


def fmt_minutes(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def slot_field(slot, keys):
    for key in keys:
        if isinstance(slot, dict) and slot.get(key) not in (None, ""):
            return slot.get(key)
    return None


def analyze_welfare(data):
    info = {"reservable": None, "next_slot": "", "slots": []}
    if not isinstance(data, dict):
        return info
    now_min = parse_clock_minutes(data.get("server_time"))
    if now_min is None:
        now = datetime.now()
        now_min = now.hour * 60 + now.minute
    any_enabled = False
    any_slot = False
    saw_closed = False
    next_candidates = []
    for kind in ("meal", "water"):
        section = data.get(kind)
        if not isinstance(section, dict):
            continue
        if section.get("enabled"):
            any_enabled = True
        slots = section.get("slots")
        if not isinstance(slots, list):
            continue
        for slot in slots[:12]:
            if not isinstance(slot, dict):
                continue
            any_slot = True
            start_raw = slot_field(slot, SLOT_START_KEYS)
            end_raw = slot_field(slot, SLOT_END_KEYS)
            start_min = parse_clock_minutes(start_raw)
            end_min = parse_clock_minutes(end_raw)
            status = str(slot.get("status") or slot.get("state") or "").lower()
            entry = {"kind": kind, "slot": slot, "start_min": start_min, "end_min": end_min,
                     "start_raw": start_raw, "end_raw": end_raw, "status": status}
            info["slots"].append(entry)
            flagged_open = slot.get("can_reserve") is True or slot.get("reservable") is True or any(w in status for w in SLOT_OPEN_WORDS)
            flagged_closed = slot.get("full") is True or slot.get("is_full") is True or slot.get("remaining") == 0 or any(w in status for w in SLOT_CLOSED_WORDS)
            in_window = start_min is not None and end_min is not None and start_min <= now_min <= end_min
            if section.get("enabled") is not False and (flagged_open or (in_window and not flagged_closed)):
                info["reservable"] = True
            if flagged_closed or (start_min is not None and now_min < start_min) or (end_min is not None and now_min > end_min):
                saw_closed = True
            if start_min is not None and start_min > now_min:
                next_candidates.append((start_min, kind, start_raw, end_raw))
    if info["reservable"] is True:
        return info
    if data.get("enabled") is False or (any_slot and saw_closed) or (any_slot and not any_enabled):
        info["reservable"] = False
    if next_candidates:
        next_candidates.sort()
        start_min, kind, start_raw, end_raw = next_candidates[0]
        info["next_slot"] = f"{kind} {fmt_minutes(start_min)}" + (f"-{fmt_minutes(parse_clock_minutes(end_raw))}" if parse_clock_minutes(end_raw) is not None else "")
    return info


def describe_welfare(data):
    if not isinstance(data, dict):
        log(f"[记录] welfare data 非 dict type={type(data).__name__}")
        return
    reservation = data.get("reservation") if isinstance(data.get("reservation"), dict) else {}
    log(f"[记录] welfare enabled={data.get('enabled')} business_date={data.get('business_date')} server_time={data.get('server_time')} next_refresh_at={data.get('next_refresh_at')}")
    log(f"[记录] welfare reservation amount={reservation.get('amount')} amount_max={reservation.get('amount_max')} enabled={reservation.get('enabled')}")
    for kind in ("meal", "water"):
        section = data.get(kind) if isinstance(data.get(kind), dict) else {}
        slots = section.get("slots") if isinstance(section.get("slots"), list) else []
        shown = [safe_item(s) for s in slots[:8] if isinstance(s, dict)]
        log(f"[记录] welfare {kind} enabled={section.get('enabled')} slots共{len(slots)}个 {json.dumps(shown, ensure_ascii=False)[:900]}")
    for key in ("reservations", "pending_claims"):
        items = data.get(key) if isinstance(data.get(key), list) else []
        shown = [safe_item(s) for s in items[:5] if isinstance(s, dict)]
        log(f"[记录] welfare {key} 共{len(items)}条 {json.dumps(shown, ensure_ascii=False)[:600]}")


class Runner:
    def __init__(self, api, uid, target, max_rounds, cooldown, max_fail=3):
        self.api = api
        self.uid = uid
        self.target = target
        self.max_rounds = max_rounds
        self.cooldown = cooldown
        self.max_fail = max_fail
        self.today_earned = 0
        self.session_total = 0
        self.rounds = 0
        self.cand_idx = 0
        self.working_combo = None
        self.risk_retries = 0
        self.start_balance = None
        self.today_baseline = 0
        self.record_cache = {}
        self.deny_reasons = {}
        self.candidates = list(AD_CANDIDATES)
        self.welfare_wait = ""
        self.welfare_reserved = False
        self.skip_ads = False

    def send_events(self, events):
        try:
            resp = self.api.call("/app/ads/execution-events", "POST", {"owner_user_id": self.uid, "events": events})
            if resp.get("code") != 0:
                kinds = ",".join(e.get("kind", "") for e in events)
                log(f"[事件] {kinds} 上报返回 code={resp.get('code')} {resp.get('message', '')}")
            return resp
        except Exception as e:
            log(f"[事件] 上报异常 {e}")
            return {}

    def ad_round(self, slot, ad_type, scene, page_code, ecpm, business_id, extra=None):
        body = {
            "scene": scene,
            "business_id": business_id,
            "decision_id": "display-" + uuid.uuid4().hex,
        }
        if extra:
            for key, val in extra.items():
                if key not in body:
                    body[key] = val
            log(f"[广告调试] scene={scene} 附带额外参数 {sorted(extra.keys())}（候选，未实测）")
        try:
            resp = self.api.call("/app/ads/display-decisions", "POST", body)
        except Exception as e:
            return {"status": f"exc {e}", "reason": ""}
        data = resp.get("data") if isinstance(resp, dict) else None
        if not isinstance(data, dict) or not data.get("allowed"):
            reason = data.get("reason", "") if isinstance(data, dict) else resp.get("message", "")
            if reason not in self.deny_reasons:
                log(f"[广告调试] scene={scene} page_code={page_code} business_id={business_id} 被拒 code={resp.get('code')} data={json.dumps(data, ensure_ascii=False)[:400]}")
            return {"status": "deny", "reason": reason, "scene": scene, "code": resp.get("code"),
                    "wait_hint": extract_wait_hint(data), "data": data if isinstance(data, dict) else {}}
        decision_id = data.get("decision_id", "")
        load_id = uuid.uuid4().hex
        started = int(time.time() * 1000)
        result = None
        try:
            self.send_events([build_event(self.uid, "requested", decision_id, slot, ad_type, scene, page_code, ecpm, load_id, started, False)])
            human_sleep(1.2, 3.5)
            self.send_events([
                build_event(self.uid, "loaded", decision_id, slot, ad_type, scene, page_code, ecpm, load_id, started, True),
            ])
            human_sleep(0.4, 1.6)
            self.send_events([
                build_event(self.uid, "shown", decision_id, slot, ad_type, scene, page_code, ecpm, load_id, started, True),
            ])
            human_sleep(4.5, 11.0)
            self.send_events([build_event(self.uid, "closed", decision_id, slot, ad_type, scene, page_code, ecpm, load_id, started, False)])
            human_sleep(0.8, 2.4)
            resp = self.api.call("/app/ads/impression", "POST", {
                "owner_user_id": self.uid,
                "event_id": decision_id,
                "platform_code": "tobid",
                "slot_code": slot,
                "scene": scene,
            })
            result = resp.get("data") if isinstance(resp, dict) else None
            if not isinstance(result, dict):
                result = {}
            if not result.get("status"):
                result["status"] = f"code:{resp.get('code')} {resp.get('message', '')}"
            result["_decision_id"] = decision_id
            return result
        finally:
            try:
                self.api.call(f"/app/ads/display-decisions/{decision_id}/release", "POST", {})
            except Exception:
                pass

    def try_claim_posts(self, kind, rid):
        attempts = [
            (f"/app/{kind}/{rid}/claim", {}),
            (f"/app/{kind}/claim/{rid}", {}),
            (f"/app/{kind}/{rid}/join", {}),
            (f"/app/{kind}/{rid}/participate", {}),
            (f"/app/{kind}/claim", {"id": int(rid)}),
            (f"/app/{kind}/claim", {f"{kind}_id": int(rid)}),
        ]
        if kind == "gift":
            attempts = [
                (f"/app/gift/{rid}/checkin", {}),
                (f"/app/gift/checkin/{rid}", {}),
                (f"/app/gift/{rid}/claim", {}),
                ("/app/gift/checkin", {"id": int(rid)}),
                ("/app/gift/claim", {"id": int(rid)}),
                (f"/app/gift/{rid}/join", {}),
            ]
        for path, body in attempts:
            try:
                resp = self.api.call(path, "POST", body)
            except Exception as e:
                log(f"[记录] POST {path} 异常 {e}（候选端点，未实测）")
                continue
            code = resp.get("code")
            log(f"[记录] POST {path} body_keys={sorted(body.keys())} code={code} {str(resp.get('message', ''))[:60]}（候选端点，未实测）")
            if code == 0:
                log(f"[记录] {kind} POST 成功 {path} data结构 {describe_data(resp.get('data'))}")
                ids = [c[0] for c in collect_candidates(resp.get("data"))]
                return ids
            human_sleep(0.5, 1.5)
        return []

    def welfare_record_ids(self, data):
        ids = []
        if isinstance(data, dict):
            for key in ("reservations", "pending_claims"):
                items = data.get(key)
                if isinstance(items, list):
                    for rid, _hint, _safe in collect_candidates(items):
                        if rid not in ids:
                            ids.append(rid)
        return ids

    def fetch_welfare(self):
        try:
            resp = self.api.call("/app/welfare", "GET")
        except Exception as e:
            log(f"[记录] GET /app/welfare 异常 {e}")
            return None
        log(f"[记录] GET /app/welfare code={resp.get('code')} {str(resp.get('message', ''))[:60]}")
        if resp.get("code") == 0 and isinstance(resp.get("data"), dict):
            describe_welfare(resp.get("data"))
            return resp.get("data")
        return None

    def prepare_welfare(self):
        if "welfare" in self.record_cache:
            return self.record_cache["welfare"]
        data = self.fetch_welfare()
        if data is None:
            self.record_cache["welfare"] = []
            return []
        ids = self.welfare_record_ids(data)
        if ids:
            log(f"[记录] welfare 已有预约/待领取记录 id={ids}，优先用 welfare_<id> 试广告")
            self.record_cache["welfare"] = ids[:6]
            return self.record_cache["welfare"]
        info = analyze_welfare(data)
        if info["reservable"] is False:
            next_text = info["next_slot"] or "未知"
            self.welfare_wait = f"下个时段 {next_text}，next_refresh_at={data.get('next_refresh_at')}"
            log(f"[记录] welfare 当前时段不可预约（未到点/已满/未开启），{self.welfare_wait}；建议在时段开始时再跑，本次不傻试广告")
            self.record_cache["welfare"] = []
            return []
        if info["reservable"] is True:
            log("[记录] welfare 当前有时段可预约，试创建预约记录")
        else:
            log("[记录] welfare 时段结构看不出是否可预约，试创建预约记录（候选端点，未实测）")
        slot_bodies = []
        for entry in info["slots"]:
            slot = entry["slot"]
            sid = slot.get("slot_id") or slot.get("id")
            label = slot.get("label") or slot.get("time") or entry["start_raw"]
            if sid not in (None, ""):
                slot_bodies.append({"type": entry["kind"], "slot_id": sid})
                slot_bodies.append({"slot_id": sid})
            elif label not in (None, ""):
                slot_bodies.append({"type": entry["kind"], "slot": label})
            if len(slot_bodies) >= 4:
                break
        bodies = [{}, {"type": "meal"}, {"type": "water"}] + slot_bodies
        endpoints = ["/app/welfare/reservation", "/app/welfare/reservations", "/app/welfare/reserve",
                     "/app/welfare/meal/reserve", "/app/welfare/water/reserve"]
        attempts = 0
        for path in endpoints:
            for body in bodies:
                if attempts >= 20:
                    break
                attempts += 1
                try:
                    resp = self.api.call(path, "POST", body)
                except Exception as e:
                    log(f"[记录] POST {path} body={json.dumps(body, ensure_ascii=False)} 异常 {e}（候选端点，未实测）")
                    continue
                code = resp.get("code")
                message = str(resp.get("message", ""))[:60]
                log(f"[记录] POST {path} body={json.dumps(body, ensure_ascii=False)} code={code} {message} data结构 {describe_data(resp.get('data'))[:300]}（候选端点，未实测）")
                if code == 0:
                    self.welfare_reserved = True
                    log(f"[记录] welfare 预约创建成功 {path}，重新拉取记录提取 id")
                    fresh = self.fetch_welfare()
                    ids = self.welfare_record_ids(fresh)
                    for rid, _hint, _safe in collect_candidates(resp.get("data")):
                        if rid not in ids:
                            ids.append(rid)
                    if ids:
                        log(f"[记录] welfare 预约记录 id={ids}，优先用 welfare_<id> 试广告")
                    else:
                        log("[记录] welfare 预约已创建但没提取到 id，优先用 welfare_1 试广告")
                    self.record_cache["welfare"] = ids[:6]
                    return self.record_cache["welfare"]
                if "not found" in message.lower() or code == 404:
                    break
                human_sleep(0.5, 1.5)
            if attempts >= 20:
                break
        log("[记录] welfare 预约候选端点全试完未成功，仍用默认 welfare_1 候选试")
        self.record_cache["welfare"] = []
        return []

    def prepare_record(self, kind):
        if kind in self.record_cache:
            return self.record_cache[kind]
        if kind == "gift":
            log("[记录] gift 无可用端点（实测全 Not Found），降级只保留 gift_1 静态候选，不再探端点")
            self.record_cache[kind] = []
            return []
        if kind == "welfare":
            return self.prepare_welfare()
        gets = [f"/app/{kind}", f"/app/{kind}/list"]
        if kind == "gift":
            gets.append("/app/checkin")
        candidates = []
        for path in gets:
            try:
                resp = self.api.call(path, "GET")
            except Exception as e:
                log(f"[记录] GET {path} 异常 {e}（候选端点，未实测）")
                continue
            code = resp.get("code")
            log(f"[记录] GET {path} code={code} {str(resp.get('message', ''))[:60]}")
            if code == 0:
                log(f"[记录] {kind} data结构 {describe_data(resp.get('data'))}")
                candidates = collect_candidates(resp.get("data"))
                log(f"[记录] {kind} 提取候选 id={[c[0] for c in candidates]} 可领取标记={[c[0] for c in candidates if c[1]]}")
                break
            human_sleep(0.5, 1.5)
        ids = []
        for rid, hint, _safe in candidates:
            if rid not in ids:
                ids.append(rid)
        claim_tried = 0
        for rid, hint, _safe in candidates:
            if not hint or claim_tried >= 2:
                continue
            claim_tried += 1
            log(f"[记录] {kind} id={rid} 状态像可领取/可参与，试 POST 建记录")
            for new_id in self.try_claim_posts(kind, rid):
                if new_id not in ids:
                    ids.insert(0, new_id)
        if not candidates:
            posts = [f"/app/{kind}/join", f"/app/{kind}/participate", f"/app/{kind}/claim"]
            if kind == "gift":
                posts = ["/app/gift/checkin", "/app/gift/join", "/app/gift/claim"]
            for path in posts:
                try:
                    resp = self.api.call(path, "POST", {})
                except Exception as e:
                    log(f"[记录] POST {path} 异常 {e}（候选端点，未实测）")
                    continue
                code = resp.get("code")
                log(f"[记录] POST {path} code={code} {str(resp.get('message', ''))[:60]}（候选端点，未实测）")
                if code == 0:
                    log(f"[记录] {kind} POST 成功 {path} data结构 {describe_data(resp.get('data'))}")
                    for new_id in [c[0] for c in collect_candidates(resp.get("data"))]:
                        if new_id not in ids:
                            ids.append(new_id)
                    break
                human_sleep(0.5, 1.5)
        ids = ids[:6]
        if ids:
            log(f"[记录] {kind} 真实候选 id={ids}，优先用 {kind}_<id> 试广告")
        else:
            log(f"[记录] {kind} 没提取到真实 id，仍用默认 business_id 试")
        self.record_cache[kind] = ids
        return ids

    def build_dynamic_candidates(self):
        if _env_scenes:
            log("[应变] MLT_AD_SCENES 已设置，按环境变量候选试，不插入动态记录组合")
            return
        dyn = []
        record_ids = {}
        for kind in ("welfare", "gift"):
            ids = self.prepare_record(kind)
            record_ids[kind] = ids
            for rid in ids[:5]:
                dyn.append((f"{kind}_{rid}", kind, rid))
        for kind in ("welfare", "gift"):
            ids = record_ids.get(kind) or []
            if ids:
                dyn.append(("timed_interstitial", kind, ids[0]))
                dyn.append(("page_enter", kind, ids[0]))
        if self.welfare_reserved and not record_ids.get("welfare"):
            dyn.insert(0, ("welfare_1", "welfare", "1"))
        if self.welfare_wait:
            self.skip_ads = True
            log(f"[任务] welfare 未到可预约时段（{self.welfare_wait}），签到阅读已完成，本次收工不傻试广告；建议把任务定时改到时段开始时跑")
            return
        if dyn:
            welfare_ids = record_ids.get("welfare") or []
            rest = [c for c in AD_CANDIDATES if not (c[0] == "welfare_1" and welfare_ids)]
            merged = []
            for combo in dyn + rest:
                if combo not in merged:
                    merged.append(combo)
            self.candidates = merged
            log(f"[应变] 动态候选优先：{[(c[0], c[1], c[2]) for c in dyn]}，共 {len(self.candidates)} 个组合")

    def do_sign_in(self):
        try:
            data = self.api.call("/app/sign-in", "GET").get("data")
        except Exception as e:
            log(f"[签到] 异常 {e}")
            return
        signed = bool(data and data.get("signed_today"))
        can_sign = True
        if data:
            for day in data.get("days") or []:
                if day.get("status") == "today":
                    can_sign = bool(day.get("can_sign", True))
        if not signed and can_sign:
            resp = self.api.call("/app/sign-in", "POST", {})
            d = resp.get("data")
            if resp.get("code") != 0 or not isinstance(d, dict):
                log(f"[签到] 失败 {resp.get('code')} {resp.get('message', '')}")
            else:
                log(f"[签到] 成功 +{d.get('credited_coin', 0)} 连续 {d.get('continuous_days')} 天")
        else:
            log(f"[签到] 今日已签 连续 {data.get('continuous_days', '?') if data else '?'} 天")

    def do_reg_reward(self):
        try:
            data = self.api.call("/app/registration-reward", "GET").get("data")
        except Exception as e:
            log(f"[注册奖励] 异常 {e}")
            return
        if not isinstance(data, dict):
            return
        amount = data.get("amount", 0) or 0
        if data.get("status") != "available" or amount <= 0:
            log(f"[注册奖励] 不可领 {data.get('status')}")
            return
        resp = self.api.call("/app/registration-reward/claim", "POST", {"expected_amount": amount})
        log(f"[注册奖励] +{amount} code={resp.get('code')}")

    def do_makeup(self):
        try:
            data = self.api.call("/app/sign-in", "GET").get("data")
        except Exception as e:
            log(f"[补签] 异常 {e}")
            return
        if not isinstance(data, dict):
            return
        for day in data.get("days") or []:
            if not day.get("can_makeup"):
                continue
            date = day.get("date", "")
            log(f"[补签] 尝试 {date}")
            ad = self.ad_round(SLOT_INTER, "interstitial", "signin_makeup", "sign_in", pick_ecpm(), date)
            resp = self.api.call("/app/sign-in/makeup", "POST", {
                "sign_date": date,
                "ad_request_id": ad.get("_decision_id", ""),
            })
            d = resp.get("data")
            amount = d.get("credited_coin", "-") if isinstance(d, dict) else "-"
            log(f"[补签] {date} code={resp.get('code')} 金额={amount}")
            time.sleep(2.5)

    def do_reading(self):
        try:
            data = self.api.call("/app/reading?page=1&page_size=20", "GET").get("data")
        except Exception as e:
            log(f"[阅读] 异常 {e}")
            return
        items = data.get("items") if isinstance(data, dict) else None
        if not items:
            log("[阅读] 列表为空")
            return
        done = 0
        for item in items[:6]:
            aid = item.get("id", "")
            detail = self.api.call(f"/app/reading/{aid}", "GET").get("data")
            if not isinstance(detail, dict):
                continue
            title = (detail.get("title") or aid)[:16]
            reward = detail.get("read_reward")
            if not isinstance(reward, dict) or not reward.get("enabled"):
                log(f"[阅读] 《{title}》无阅读奖励")
            else:
                read_token = reward.get("read_token", "")
                if read_token:
                    claim = self.api.call(f"/app/reading/{aid}/read-claim", "POST", {"read_token": read_token}).get("data")
                    if isinstance(claim, dict) and claim.get("granted"):
                        log(f"[阅读] 领奖 +{claim.get('amount')} 《{title}》")
                        done += 1
            time.sleep(1.2)
        settle = self.api.call("/app/reading/rewards/settle-return", "POST", {}).get("data")
        if isinstance(settle, dict) and settle.get("settled_beans", 0) > 0:
            log(f"[阅读] 待结算 beans +{settle.get('settled_beans')}")
        log(f"[阅读] 完成 {done} 篇")

    def pick_article_id(self):
        for attempt in range(1, 4):
            try:
                data = self.api.call("/app/reading?page=1&page_size=20", "GET").get("data")
            except Exception as e:
                log(f"[网络] 取文章 id 失败（第 {attempt}/3 次）：{type(e).__name__}，8s 后重试")
                time.sleep(8)
                continue
            items = data.get("items") if isinstance(data, dict) else None
            if items:
                item = random.choice(items[:15])
                aid = item.get("id", "")
                if aid:
                    return aid
            log(f"[阅读] 第 {attempt} 次取列表为空")
            time.sleep(3)
        return None

    def check_health(self):
        try:
            data = self.api.call("/app/me/health", "GET").get("data")
        except Exception:
            return
        if isinstance(data, dict):
            restrictions = data.get("restrictions") or []
            if restrictions:
                log(f"[风控] 限制 {len(restrictions)} 项 score={data.get('score')}")

    def run(self):
        me_resp = self.api.me()
        me = me_resp.get("data")
        if not isinstance(me, dict) or not me.get("id"):
            log(f"[账号] 取用户信息失败：{me_resp.get('code')} {me_resp.get('message', '')}")
            return False
        self.uid = str(me.get("id"))
        label = f"游客号 {self.uid}" if me.get("is_guest") else f"{me.get('phone', '')} · {self.uid}"
        log(f"[账号] {label} 昵称={me.get('nickname', '?')}" + ("  ⚠ 游客号收益不进手机号账号" if me.get("is_guest") else ""))
        self.check_health()
        wallet = self.api.wallet()
        self.today_earned = wallet.get("today_earned", 0) or 0
        self.today_baseline = self.today_earned
        self.start_balance = wallet.get("balance", 0) or 0
        log(f"[钱包] 今日 {self.today_earned} 余额 {self.start_balance} 目标 {self.target}")
        if self.today_earned < 0 and os.environ.get("MLT_FORCE_AD", "") == "1":
            log("[风控] 今日收益为负但 MLT_FORCE_AD=1，强制试刷（风险自担，盯日志）")
            self.today_earned = 0
        elif self.today_earned < 0:
            log("[风控] 今日收益为负，疑似平台资金更正追扣，本次只做签到阅读，不刷广告，避免再被扣；想强制试刷设 MLT_FORCE_AD=1")
        tasks = [self.do_sign_in, self.do_reg_reward, self.do_reading]
        random.shuffle(tasks)
        for fn in tasks:
            fn()
            human_sleep(2, 6)
        if self.today_earned >= 0:
            self.do_makeup()
            self.build_dynamic_candidates()
        consec_deny = 0
        no_article_streak = 0
        session_deadline = time.time() + int(os.environ.get("MLT_MAX_MINUTES", "150")) * 60
        while not self.skip_ads and self.today_earned >= 0 and self.today_earned + self.session_total < self.target:
            if self.max_rounds and self.rounds >= self.max_rounds:
                log(f"[任务] 已达本轮上限 {self.max_rounds} 轮，收工")
                break
            if time.time() > session_deadline:
                log("[任务] 已达单次运行时长上限，收工（拟真：真人不会连刷几小时）")
                break
            if self.working_combo and self.rounds and self.rounds % random.randint(4, 7) == 0:
                w = self.api.wallet()
                bal = w.get("balance", 0) or 0
                today = w.get("today_earned", 0) or 0
                if today < self.today_baseline - 500 or bal < self.start_balance + self.session_total - 500:
                    log(f"[风控] 运行中出现新负变动（余额 {bal} 今日 {today}，基线 今日 {self.today_baseline} 余额 {self.start_balance}），疑似新一轮资金更正，立即停刷广告")
                    break
                self.check_health()
            combo = self.working_combo or self.candidates[self.cand_idx]
            scene, page_code, biz_kind = combo[0], combo[1], combo[2]
            extra = combo[3] if len(combo) > 3 else None
            searching = not self.working_combo
            article_id = None
            if biz_kind == "article" or page_code == "article":
                article_id = self.pick_article_id()
                if not article_id:
                    no_article_streak += 1
                    if not self.working_combo and self.cand_idx + 1 < len(self.candidates):
                        self.cand_idx += 1
                        nxt = self.candidates[self.cand_idx]
                        log(f"[应变] 拿不到文章 id，跳过组合 scene={scene} page_code={page_code}，换下一个候选：scene={nxt[0]} page_code={nxt[1]}")
                        continue
                    if no_article_streak >= 3:
                        log("[任务] 连续 3 次拿不到文章 id，暂停任务（网络可能不通）")
                        break
                    human_sleep(40, 90)
                    continue
                no_article_streak = 0
                try:
                    self.api.call(f"/app/reading/{article_id}", "GET")
                except Exception:
                    pass
                dwell = random.uniform(3, 8) if searching else random.uniform(28, 85)
                log(f"[阅读] 停留 {int(dwell)}s 后退出")
                time.sleep(dwell)
                business_id = article_id if biz_kind == "article" else biz_kind
            else:
                dwell = random.uniform(3, 8) if searching else random.uniform(6, 22)
                log(f"[浏览] {page_code} 页停留 {int(dwell)}s")
                time.sleep(dwell)
                if biz_kind == "date":
                    business_id = datetime.now().strftime("%Y-%m-%d")
                elif biz_kind == "ts":
                    business_id = str(int(time.time()))
                else:
                    business_id = biz_kind
            ad = self.ad_round(SLOT_INTER, "interstitial", scene, page_code, pick_ecpm(), business_id, extra)
            self.rounds += 1
            if ad.get("status") == "settled":
                reward = ad.get("reward_amount", 0) or 0
                self.session_total += reward
                consec_deny = 0
                self.risk_retries = 0
                if not self.working_combo:
                    self.working_combo = combo
                    log(f"[广告] 组合 scene={scene} page_code={page_code} 可用，后续固定用它")
                log(f"[广告] #{self.rounds} 到账 +{reward} ｜本次 {self.session_total} ｜今日≈{self.today_earned + self.session_total}")
            else:
                reason = ad.get("reason", "") or ""
                self.deny_reasons[reason] = self.deny_reasons.get(reason, 0) + 1
                log(f"[广告] #{self.rounds} scene={scene} page_code={page_code} {ad.get('status', 'deny')} {reason}")
                risk_deny = any(k in reason for k in ("频繁", "稍后", "上限", "风控", "异常"))
                if ad.get("wait_hint") and self.risk_retries < 2:
                    self.risk_retries += 1
                    log(f"[应变] 服务端提示等待 {ad['wait_hint']}s，照做")
                    time.sleep(ad["wait_hint"] + random.uniform(5, 30))
                    continue
                if risk_deny and self.risk_retries < 2:
                    self.risk_retries += 1
                    log("[应变] 命中风控类拒绝，降速长歇后重试同一组合")
                    human_sleep(600, 1200)
                    continue
                if not self.working_combo:
                    self.cand_idx += 1
                    self.risk_retries = 0
                    if self.cand_idx >= len(self.candidates):
                        log(f"[任务] {len(self.candidates)} 个候选组合全部试完均未结算，熔断停刷（签到阅读已完成）")
                        break
                    nxt = self.candidates[self.cand_idx]
                    log(f"[应变] 组合 scene={scene} page_code={page_code} 不可用，换下一个候选：scene={nxt[0]} page_code={nxt[1]}")
                    human_sleep(3, 8)
                    continue
                consec_deny += 1
                if consec_deny >= self.max_fail:
                    log(f"[任务] 已验证组合连续被拒 {consec_deny} 轮，快速熔断停刷，不傻等冷却")
                    break
                human_sleep(90, 240)
                continue
            if self.today_earned + self.session_total < self.target:
                if not self.max_rounds or self.rounds < self.max_rounds:
                    gap = random.uniform(self.cooldown, self.cooldown * 1.9)
                    if random.random() < 0.12:
                        gap += random.uniform(300, 900)
                        log("[拟真] 随机长歇一会儿")
                    log(f"[间隔] {int(gap)}s")
                    time.sleep(gap)
        wallet = self.api.wallet()
        log(f"[收工] 本次 +{self.session_total} 今日 {wallet.get('today_earned', 0)} 余额 {wallet.get('balance', 0)} 共 {self.rounds} 轮")
        return True


def notify(title, content):
    try:
        import notify as ql_notify
        ql_notify.send(title, content)
        return
    except Exception:
        pass
    try:
        from sendNotify import send
        send(title, content)
    except Exception:
        pass


def parse_accounts(raw=None):
    if raw is None:
        raw = os.environ.get("MLT_TOKEN", "")
    raw = raw.strip()
    accounts = []
    if raw:
        for seg in raw.replace("\n", "&").split("&"):
            seg = seg.strip()
            if not seg:
                continue
            if "#" in seg:
                token, device_id = seg.split("#", 1)
                accounts.append((token.strip(), device_id.strip()))
            else:
                accounts.append((seg, ""))
    return accounts


def token_file_path():
    path = os.environ.get("MLT_TOKEN_FILE", "").strip()
    if path:
        return path
    if os.path.isdir("/ql/data"):
        return "/ql/data/meiletao_token.txt"
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "meiletao_token.txt")


def load_saved_accounts():
    try:
        with open(token_file_path(), "r", encoding="utf-8") as f:
            return parse_accounts(f.read())
    except Exception:
        return []


def save_accounts(accounts):
    try:
        with open(token_file_path(), "w", encoding="utf-8") as f:
            for token, device_id in accounts:
                f.write(f"{token}#{device_id}\n")
        return True
    except Exception as e:
        log(f"[登录] token 保存到文件失败 {e}")
        return False


def main():
    target = int(os.environ.get("MLT_TARGET", "30000"))
    max_rounds = int(os.environ.get("MLT_MAX_ROUNDS", "40"))
    cooldown = int(os.environ.get("MLT_COOLDOWN", "240"))
    max_fail = int(os.environ.get("MLT_MAX_FAIL", "3"))
    default_device = os.environ.get("MLT_DEVICE_ID", "").strip()
    accounts = parse_accounts() or load_saved_accounts()
    phone = os.environ.get("MLT_PHONE", "").strip()
    sms_code = os.environ.get("MLT_SMS_CODE", "").strip()
    if accounts:
        log("[登录] 使用已保存的 token，无需验证码")
    if not accounts and phone:
        device_id = default_device or str(uuid.uuid5(uuid.NAMESPACE_URL, "mlt:" + phone))
        api = MltApi(device_id, "")
        if not sms_code:
            resp = api.sms_send(phone)
            if resp.get("code") == 0:
                log(f"[登录] 验证码已发送到 {phone}，把验证码填进环境变量 MLT_SMS_CODE 后再跑一次")
            else:
                log(f"[登录] 发送验证码失败 {resp.get('code')} {resp.get('message', '')}")
            return
        resp = api.phone_login(phone, sms_code)
        data = resp.get("data")
        if resp.get("code") != 0 or not isinstance(data, dict) or not data.get("access_token"):
            log(f"[登录] 手机号登录失败 {resp.get('code')} {resp.get('message', '')}（验证码可能已过期，清空 MLT_SMS_CODE 再跑一次重新发码）")
            return
        token = data["access_token"]
        device_id = data.get("device_id") or device_id
        log(f"[登录] 手机号登录成功 uid={(data.get('user') or {}).get('id', '')}")
        accounts = [(token, device_id)]
        if save_accounts(accounts):
            log(f"[登录] token 已自动保存到 {token_file_path()}，之后运行不用再填手机号和验证码")
        else:
            log("[登录] 把下面这行存进环境变量 MLT_TOKEN，之后就不用再填手机号和验证码了：")
            log(f"{token}#{device_id}")
    if not accounts and os.environ.get("MLT_GUEST", "") == "1":
        accounts = [("", default_device)]
    if not accounts:
        log("未配置 MLT_TOKEN（token 或 token#device_id，多账号用 & 或换行分隔），或设置 MLT_PHONE 走短信登录，或 MLT_GUEST=1 走游客登录")
        return
    for idx, (token, device_id) in enumerate(accounts, 1):
        if not device_id:
            device_id = default_device or str(uuid.uuid5(uuid.NAMESPACE_URL, "mlt:" + (token or "guest")))
        api = MltApi(device_id, token)
        if not token:
            resp = api.guest_login()
            data = resp.get("data")
            if resp.get("code") != 0 or not isinstance(data, dict) or not data.get("access_token"):
                log(f"[登录] 游客登录失败 {resp.get('code')} {resp.get('message', '')}")
                continue
            api.token = data["access_token"]
            log(f"[登录] 游客登录成功 uid={(data.get('user') or {}).get('id', '')}（device_id={device_id}，固定此值才能续用同一游客号）")
        log(f"===== 账号 {idx}/{len(accounts)} =====")
        ok = False
        try:
            ok = Runner(api, "", target, max_rounds, cooldown, max_fail).run()
        except Exception as e:
            log(f"[任务] 异常结束 {e}")
        if not ok and token and phone and idx == 1:
            log("[登录] 已保存的 token 已失效，尝试用手机号重新登录")
            login_api = MltApi(device_id, "")
            if not sms_code:
                resp = login_api.sms_send(phone)
                if resp.get("code") == 0:
                    log(f"[登录] 验证码已发送到 {phone}，把验证码填进环境变量 MLT_SMS_CODE 后再跑一次")
                else:
                    log(f"[登录] 发送验证码失败 {resp.get('code')} {resp.get('message', '')}")
            else:
                resp = login_api.phone_login(phone, sms_code)
                data = resp.get("data")
                if resp.get("code") == 0 and isinstance(data, dict) and data.get("access_token"):
                    new_token = data["access_token"]
                    new_device = data.get("device_id") or device_id
                    save_accounts([(new_token, new_device)])
                    log("[登录] 重新登录成功，token 已更新保存")
                    try:
                        Runner(MltApi(new_device, new_token), "", target, max_rounds, cooldown, max_fail).run()
                    except Exception as e:
                        log(f"[任务] 异常结束 {e}")
                else:
                    log(f"[登录] 手机号登录失败 {resp.get('code')} {resp.get('message', '')}（验证码可能已过期，清空 MLT_SMS_CODE 再跑一次重新发码）")
    tail = "\n".join(LOG_LINES[-30:])
    notify("美乐淘助手", tail[-1800:])


if __name__ == "__main__":
    main()
