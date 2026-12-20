import os
import hmac
import hashlib
import json
import time
import secrets
import re
import math
from urllib.parse import parse_qsl
import asyncio
import aiohttp
from fastapi import FastAPI, Depends, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import select, delete, update, func, text
from sqlalchemy.ext.asyncio import AsyncSession
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import List
from nc_health import TB, month_key, nonnegative_int, remna_nodes, select_remote, remote_summary, usage_delta, limit_issue

from database import (init_db, get_db, User, Tariff, WheelItem, 
                       PromoCode, UserPromo, Transaction, Admin, async_session)

# --- 1. НАСТРОЙКА И ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---

class NoCacheStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        r = await super().get_response(path, scope)
        if r.status_code == 200:
            r.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        return r

scheduler = AsyncIOScheduler(timezone="Europe/Moscow")

def is_owner(tg_id: int) -> bool:
    owner = os.getenv("OWNER_ID")
    if not owner: return False
    try: return int(owner) == int(tg_id)
    except: return False

async def send_tg_log(chat_env, text, topic_env=None):
    token = os.getenv("BOT_TOKEN")
    chat = os.getenv(chat_env)
    if not token or not chat: return
    payload = {"chat_id": chat, "text": text, "parse_mode": "HTML"}
    if topic_env:
        topic = os.getenv(topic_env)
        if topic and topic.strip():
            try: payload["message_thread_id"] = int(topic)
            except: pass
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    async with aiohttp.ClientSession() as s:
        async with s.post(url, json=payload) as r: pass

async def daily_charge():
    async with async_session() as session:
        await session.execute(text("BEGIN IMMEDIATE"))
        day = datetime.now(ZoneInfo("Europe/Moscow")).date().isoformat()
        inserted = await session.execute(text("INSERT OR IGNORE INTO nc_daily_runs(day) VALUES (:day)"), {"day": day})
        if inserted.rowcount == 0:
            return
        res = await session.execute(select(User).where(User.balance > 0, User.is_blocked == False))
        for u in res.scalars().all():
            if u.active_fixed_expires and u.active_fixed_expires.replace(tzinfo=timezone.utc) > datetime.now(timezone.utc): 
                continue
            charge = min(u.balance, u.daily_price)
            u.balance = max(0, u.balance - charge)
            session.add(Transaction(user_id=u.id, amount=-charge, type="daily_charge"))
        await session.execute(update(Tariff).values(sold_count=0))
        await session.commit()
    await sync_vpn_users()

@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    async with async_session() as db:
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_monitor_history (stamp INTEGER PRIMARY KEY, cpu REAL, ram REAL NOT NULL, rx REAL, tx REAL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_monitor (id INTEGER PRIMARY KEY CHECK(id=1), stamp INTEGER NOT NULL, payload TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_monitor_events (id INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, state TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_monitor_alert (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_nodes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, country TEXT NOT NULL, flag TEXT NOT NULL, ip TEXT NOT NULL, digest TEXT, mode TEXT NOT NULL DEFAULT 'active')"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_node_latest (node INTEGER PRIMARY KEY, stamp INTEGER NOT NULL, payload TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_node_history (node INTEGER, stamp INTEGER, cpu REAL, ram REAL, rx REAL, tx REAL, PRIMARY KEY(node,stamp))"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_node_events (id INTEGER PRIMARY KEY, node INTEGER, stamp INTEGER, state TEXT)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_node_alert (node INTEGER PRIMARY KEY, state TEXT)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_health_config (node INTEGER PRIMARY KEY, rw_ref TEXT NOT NULL DEFAULT '', quota_tb REAL NOT NULL DEFAULT 0, probe_required INTEGER NOT NULL DEFAULT 0)"))
        config_cols=(await db.execute(text("PRAGMA table_info(nc_health_config)"))).all()
        if not any(row[1]=="public_name" for row in config_cols):
            await db.execute(text("ALTER TABLE nc_health_config ADD COLUMN public_name TEXT NOT NULL DEFAULT ''"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_health_public (node INTEGER PRIMARY KEY, candidate TEXT, count INTEGER NOT NULL DEFAULT 0, maintenance INTEGER NOT NULL DEFAULT 0)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_health_usage (node INTEGER PRIMARY KEY, month TEXT NOT NULL, bytes INTEGER NOT NULL, incomplete INTEGER NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_health_probe (node INTEGER, kind TEXT, stamp INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(node,kind))"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_health_alert (node INTEGER PRIMARY KEY, candidate TEXT NOT NULL, count INTEGER NOT NULL, delivered TEXT, sent_at INTEGER NOT NULL DEFAULT 0)"))

        inserted = await db.execute(text("INSERT OR IGNORE INTO nc_nodes(id,name,country,flag,ip) VALUES (1,'NC-VPN-01','Германия','🇩🇪','')"))
        if inserted.rowcount:
            await db.execute(text("INSERT INTO nc_node_latest SELECT 1,stamp,payload FROM nc_monitor"))
            await db.execute(text("INSERT INTO nc_node_history SELECT 1,stamp,cpu,ram,rx,tx FROM nc_monitor_history"))
            await db.execute(text("INSERT INTO nc_node_events(node,stamp,state) SELECT 1,stamp,state FROM nc_monitor_events"))
            await db.execute(text("INSERT INTO nc_node_alert SELECT 1,state FROM nc_monitor_alert"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_analytics_reset (kind TEXT PRIMARY KEY, last_id INTEGER NOT NULL, reset_at TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_analytics_excluded (uid INTEGER PRIMARY KEY)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_expenses (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL, label TEXT NOT NULL, day TEXT NOT NULL)"))
        await db.commit()
    async with async_session() as db:
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_wheel_pending (user_id INTEGER PRIMARY KEY, spin_id TEXT NOT NULL, amount INTEGER NOT NULL, level INTEGER NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_subscription_content (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_daily_runs (day TEXT PRIMARY KEY)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_notification_state (user_id INTEGER PRIMARY KEY, state TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_admin_acl (admin_id INTEGER PRIMARY KEY, tg_id INTEGER UNIQUE NOT NULL, permissions TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_admin_audit (id INTEGER PRIMARY KEY, actor INTEGER NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_backup_delivery (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0, last_sent TEXT, error TEXT)"))
        await db.execute(text("INSERT OR IGNORE INTO nc_backup_delivery(id) VALUES (1)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_pay_manual (reference TEXT PRIMARY KEY, target INTEGER NOT NULL, cents INTEGER NOT NULL, actor INTEGER NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_messages (id TEXT PRIMARY KEY, target INTEGER, title TEXT NOT NULL, body TEXT NOT NULL, actor INTEGER NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, retry_at INTEGER NOT NULL DEFAULT 0)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_message_targets (job TEXT NOT NULL, uid INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'queued', error TEXT, PRIMARY KEY(job,uid))"))
        await db.execute(text("CREATE INDEX IF NOT EXISTS nc_message_state_idx ON nc_message_targets(job,state)"))
        # Standalone demo economy. Never writes to paid VPN balance.
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_game_config (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, content TEXT NOT NULL)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_game_wallet (uid INTEGER PRIMARY KEY, coins INTEGER NOT NULL DEFAULT 0, grant_day TEXT NOT NULL DEFAULT '')"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_game_tickets (id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, price INTEGER NOT NULL)"))
        await db.execute(text("CREATE INDEX IF NOT EXISTS nc_game_tickets_uid ON nc_game_tickets(uid,id)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_game_rounds (id TEXT PRIMARY KEY, uid INTEGER NOT NULL, kind TEXT NOT NULL, price INTEGER NOT NULL, status TEXT NOT NULL, stage INTEGER NOT NULL DEFAULT 0, prize INTEGER NOT NULL DEFAULT 0, level INTEGER NOT NULL DEFAULT 0, secret TEXT NOT NULL DEFAULT '{}', reveal TEXT NOT NULL DEFAULT '{}', deadline INTEGER NOT NULL DEFAULT 0, paid INTEGER, created INTEGER NOT NULL)"))
        await db.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS nc_game_active ON nc_game_rounds(uid) WHERE status<>'settled'"))
        await db.execute(text("CREATE INDEX IF NOT EXISTS nc_game_due ON nc_game_rounds(status,deadline)"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS nc_game_ops (uid INTEGER NOT NULL, request_id TEXT NOT NULL, signature TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(uid,request_id))"))
        await db.execute(text("INSERT OR IGNORE INTO nc_game_config VALUES (1,1,:c)"), {"c":json.dumps(NC_GAME_DEFAULT,ensure_ascii=False)})
        # A previous process may have sent a message just before exiting; do not resend it blindly.
        await db.execute(text("UPDATE nc_message_targets SET state='unknown',error='Прервано перезапуском' WHERE state='sending'"))

        await db.commit()
    async with async_session() as db:
        for devices, price in VPN_PRICES.items():
            await db.execute(update(User).where(User.selected_devices == devices).values(daily_price=price))
        for admin in (await db.execute(select(Admin))).scalars():
            if not admin.password.startswith("pbkdf2$"):
                admin.password = hash_admin_password(admin.password)
        await db.commit()
    scheduler.add_job(daily_charge, 'cron', hour=0, minute=0)
    scheduler.add_job(sync_vpn_users, 'interval', seconds=60, max_instances=1, coalesce=True)
    scheduler.add_job(nc_backup_scheduled, "cron", hour="0,6,12,18", minute=0, max_instances=1, coalesce=True)
    scheduler.add_job(nc_backup_startup, "date", run_date=datetime.now(timezone.utc)+timedelta(seconds=10))
    scheduler.add_job(nc_monitor_check, "interval", seconds=60, max_instances=1, coalesce=True, next_run_time=datetime.now(timezone.utc)+timedelta(seconds=5))
    scheduler.add_job(nc_message_worker, "interval", seconds=3, max_instances=1, coalesce=True)
    scheduler.add_job(nc_game_expire, "interval", seconds=5, max_instances=1, coalesce=True)
    scheduler.start()
    yield
    scheduler.shutdown()

app = FastAPI(lifespan=lifespan)
app.mount("/static", NoCacheStaticFiles(directory="static"), name="static")

@app.get("/")
async def root():
    return FileResponse("static/index.html", headers={"Cache-Control": "no-cache"})

# --- 2. ИНТЕГРАЦИЯ С REMNAWAVE (ИСПРАВЛЕННАЯ ЛОГИКА ДЛЯ 3.0+) ---

# Remnawave 3.x: numeric user ID, not UUID.
VPN_PRICES = {1: 5, 2: 6, 3: 7, 4: 7, 5: 8, 6: 9, 7: 10, 8: 11, 9: 12, 10: 13}
vpn_lock = asyncio.Lock()


def utc(value):
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def entitlement(user):
    now = datetime.now(timezone.utc)
    if user.is_blocked:
        return None, 1
    if user.active_fixed_expires and utc(user.active_fixed_expires) > now:
        return utc(user.active_fixed_expires), user.active_fixed_devices or 1
    if user.daily_price <= 0 or user.balance < user.daily_price:
        return None, user.selected_devices or 1
    local = now.astimezone(ZoneInfo("Europe/Moscow"))
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return (midnight + timedelta(days=int(user.balance // user.daily_price))).astimezone(timezone.utc), user.selected_devices or 1


async def rw_call(session, method, path, payload=None, missing=False):
    url = os.getenv("REMNAWAVE_URL", "").rstrip("/")
    token = os.getenv("REMNAWAVE_TOKEN")
    if not url or not token:
        raise RuntimeError("Remnawave configuration missing")
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", "x-forwarded-for": "127.0.0.1", "x-forwarded-proto": "https"}
    if os.getenv("REMNAWAVE_API_KEY"):
        headers["X-Api-Key"] = os.getenv("REMNAWAVE_API_KEY")
    async with session.request(method, url + path, headers=headers, json=payload) as response:
        if missing and response.status == 404:
            return None
        if response.status not in (200, 201, 204):
            raise RuntimeError(f"Remnawave {method} {response.status}")
        if response.status == 204:
            return {}
        data = await response.json()
        return data.get("response", data)


async def reconcile_vpn(user, create=False):
    expires, devices = entitlement(user)
    username = f"tg_{user.id}"
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as session:
        remote = await rw_call(session, "GET", f"/api/users/by-username/{username}", missing=True)
        if remote is None and (not create or expires is None):
            return None
        if expires is None:
            if remote.get("status") != "DISABLED":
                await rw_call(session, "POST", f"/api/users/{remote['id']}/actions/disable", {})
            return None
        payload = {"expireAt": expires.isoformat(), "hwidDeviceLimit": devices, "telegramId": user.id, "status": "ACTIVE"}
        if remote is None:
            payload.update(username=username, dataLimit=0, activeInternalSquads=["d8b8ec41-cb49-4338-82bf-67b3f8cccf95"])
            remote = await rw_call(session, "POST", "/api/users", payload)
        else:
            # Never reactivate an old credential before revocation succeeds.
            if remote.get("status") in ("DISABLED", "EXPIRED") or utc(datetime.fromisoformat(remote["expireAt"].replace("Z", "+00:00"))) <= datetime.now(timezone.utc):
                await rw_call(session, "POST", f"/api/users/{remote['id']}/actions/revoke", {})
            old_exp = utc(datetime.fromisoformat(remote["expireAt"].replace("Z", "+00:00")))
            if remote.get("status") != "ACTIVE" or abs((old_exp-expires).total_seconds()) > 1 or remote.get("hwidDeviceLimit") != devices or remote.get("telegramId") != user.id:
                payload["id"] = remote["id"]
                await rw_call(session, "PATCH", "/api/users", payload)
            remote = await rw_call(session, "GET", f"/api/users/by-username/{username}")
        short = remote.get("shortUuid")
        if not short:
            raise RuntimeError("Remnawave returned no subscription ID")
        domain = os.getenv("SUB_DOMAIN", "sub.ncvpn.xyz").rstrip("/")
        return (domain if domain.startswith("https://") else "https://" + domain) + "/" + short


# Notifications are sent by the API itself, without exposing user data to the bot.
def notification_state(user, link):
    if user.is_blocked:
        return "blocked", None
    expires, _ = entitlement(user)
    if expires is None:
        return "inactive", "🔴 NC VPN | Доступ приостановлен\n\nНедостаточно средств или закончился оплаченный период. Пополните баланс и откройте приложение."
    if not link:
        return None, None  # No provisioned VPN yet.
    fixed = user.active_fixed_expires and utc(user.active_fixed_expires) > datetime.now(timezone.utc)
    if fixed:
        days = max(1, math.ceil((expires - datetime.now(timezone.utc)).total_seconds() / 86400))
    else:
        days = int(user.balance // user.daily_price)
    if days <= 3:
        return "low", (f"⚠️ NC VPN | Подписка заканчивается\n\nОсталось примерно {days} дн.\nБаланс: {user.balance:.2f} ₽\n\nПродлите доступ в приложении.")
    return "active", None


async def notify_vpn_state(user, link):
    token = os.getenv("BOT_TOKEN")
    if not token:
        return
    state, message = notification_state(user, link)
    if state is None:
        return
    async with async_session() as db:
        previous = (await db.execute(text("SELECT state FROM nc_notification_state WHERE user_id=:uid"), {"uid": user.id})).scalar_one_or_none()
        await db.commit()
        if previous == state:
            return
        if state == "inactive" and previous is None:
            return  # Do not track accounts that have never had active VPN.
        if state == "inactive" and previous not in ("active", "low"):
            message = None
        if state in ("active", "low") and previous in ("inactive", "blocked"):
            message = "🟢 NC VPN | Доступ восстановлен\n\nVPN снова активен. Откройте приложение, чтобы получить актуальную подписку." + ("\n\n" + message if message else "")
        if message:
            payload = {"chat_id": user.id, "text": message}
            app_url = os.getenv("NC_NOTIFICATION_APP_URL", "").strip()
            if app_url.startswith("https://"):
                payload["reply_markup"] = {"inline_keyboard": [[{"text": "🚀 Открыть NC VPN", "web_app": {"url": app_url}}]]}
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
                async with session.post(f"https://api.telegram.org/bot{token}/sendMessage", json=payload) as response:
                    result = await response.json(content_type=None)
                    if not result.get("ok") and response.status not in (400, 403):
                        raise RuntimeError(f"Telegram notification HTTP {response.status}")
                    if not result.get("ok"):
                        print(f"NC notification unavailable for {user.id}: HTTP {response.status}", flush=True)
        await db.execute(text("INSERT INTO nc_notification_state (user_id,state) VALUES (:uid,:state) ON CONFLICT(user_id) DO UPDATE SET state=excluded.state"), {"uid": user.id, "state": state})
        await db.commit()


async def sync_vpn_users():
    async with vpn_lock:
        async with async_session() as db:
            users = (await db.execute(select(User))).scalars().all()
            await db.commit()
        for user in users:
            try:
                link = await reconcile_vpn(user)
            except Exception as exc:
                print(f"VPN sync {user.id}: {type(exc).__name__}: {exc}", flush=True)
                continue
            try:
                await notify_vpn_state(user, link)
            except Exception as exc:
                # Never log Telegram request URLs (they contain the bot token).
                print(f"NC notification {user.id}: {type(exc).__name__}", flush=True)


# --- 3. МОДЕЛИ ЗАПРОСОВ ---

class UserSync(BaseModel):
    tg_id: int; username: str; nickname: str
class BalanceUpdate(BaseModel):
    tg_id: int; amount: float; password: str = ""
class AdminUserUpdate(BaseModel):
    tg_id: int; new_balance: float; is_blocked: bool
class FixedTariffBuy(BaseModel):
    tg_id: int; tariff_id: int
class TariffCancel(BaseModel):
    tg_id: int
class SpinResult(BaseModel):
    tg_id: int
    class Config:
        extra = "forbid"
class SupportRequest(BaseModel):
    user_id: int; username: str; subject: str; message: str
class CreateUserRequest(BaseModel):
    telegram_id: int; devices: int = 1
class GambleRequest(BaseModel):
    tg_id: int; spin_id: str; level: int
    class Config:
        extra = "forbid"
class TariffCreate(BaseModel):
    price: int; desc: str; days: int; devices: int; limit_count: int
class WheelItemCreate(BaseModel):
    label: str; color: str; value: int; prize_type: str
class WheelOrderUpdate(BaseModel):
    items: List[int]
class AdminGrantTariff(BaseModel):
    tg_id: int; tariff_id: int
class AdminResetCooldown(BaseModel):
    tg_id: int
class PromoActivate(BaseModel):
    user_id: int; code: str
class PromoCreate(BaseModel):
    code: str; discount_percent: int = 0; balance_bonus: float = 0.0
    usage_limit: int = 0; valid_days: int = 0
class AdminLoginRequest(BaseModel):
    tg_username: str; login: str; password: str
class AdminCreateRequest(BaseModel):
    requester_id: int; name: str; tg_username: str; login: str; password: str

async def add_transaction(db, user_id, amount, type_):
    db.add(Transaction(user_id=user_id, amount=amount, type=type_))
    await db.commit()

# --- 4. ЭНДПОИНТЫ ---

def verified_telegram_user(x_telegram_init_data: str = Header(default="")):
    token = os.getenv("BOT_TOKEN")
    if not token:
        raise HTTPException(503, "BOT_TOKEN is not configured")
    try:
        pairs = parse_qsl(x_telegram_init_data, keep_blank_values=True, strict_parsing=True)
        fields = dict(pairs)
        if len(fields) != len(pairs):
            raise ValueError()
        received = fields.pop("hash")
        check = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
        key = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
        expected = hmac.new(key, check.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(received, expected):
            raise ValueError()
        age = time.time() - int(fields["auth_date"])
        if not -60 <= age <= 86400:
            raise ValueError()
        user = json.loads(fields["user"])
        if type(user["id"]) is not int or user["id"] <= 0:
            raise ValueError()
        return user
    except (ValueError, KeyError, TypeError):
        raise HTTPException(401, "Invalid Telegram session")


# Authorization for all API routes. Admin sessions are memory-only.
admin_sessions = {}
login_attempts = {}
PERMS = {"users", "add", "set", "block", "grant", "tariffs", "promos", "wheel", "cooldown", "subscription", "analytics", "monitoring"}

def required_permission(path, method):
    if path.startswith("/api/admin/monitoring"): return "monitoring"
    if path.startswith("/api/admin/analytics"): return "analytics"
    if path == "/api/users/all": return "users"
    if path.startswith("/api/tariffs"): return "tariffs"
    if path.startswith("/api/wheel_items"): return "wheel"
    if path.endswith("/add_balance"): return "add"
    if path.endswith("/set_balance"): return "set"
    if path.endswith("/block"): return "block"
    if path.endswith(("/grant_tariff", "/cancel_tariff")): return "grant"
    if "cooldown" in path: return "cooldown"
    if "promos" in path: return "promos" if method != "GET" or "/user_promos/" not in path else "users"
    if path.endswith("/subscription-content"): return "subscription"
    return None


@app.middleware("http")
async def protect_api(request: Request, call_next):
    path = request.url.path
    if not path.startswith("/api/"):
        return await call_next(request)
    try:
        identity = verified_telegram_user(request.headers.get("X-Telegram-Init-Data", ""))
        uid = identity["id"]
        owner = is_owner(uid)
        session_token = request.headers.get("X-NC-Admin-Session", "")
        session = admin_sessions.get(session_token)
        admin = owner
        permissions = set()
        if session and session[0] == uid and session[2] > time.time():
            async with async_session() as db:
                account = await db.get(Admin, session[1])
                acl = (await db.execute(text("SELECT tg_id, permissions FROM nc_admin_acl WHERE admin_id=:id"), {"id":session[1]})).first()
                if account and acl and acl[0] == uid:
                    admin = True
                    permissions = set(json.loads(acl[1]))
        request.state.identity = identity
        request.state.admin = admin
        request.state.permissions = permissions
        method = request.method
        owner_only = path.startswith(("/api/admin/backup", "/api/admin/messages", "/api/admin/demo_luck")) or path == "/api/admin/pay_topup" or path in ("/api/admin/list", "/api/admin/create", "/api/admin/acl", "/api/admin/audit") or bool(re.fullmatch(r"/api/admin/\d+", path))
        privileged = (path.startswith("/api/admin/") and path not in ("/api/admin/login", "/api/admin/logout", "/api/admin/me")) or path == "/api/users/all" or (method != "GET" and (path.startswith("/api/tariffs") or path.startswith("/api/wheel_items")))
        if (owner_only and not owner) or (privileged and not admin):
            raise HTTPException(403, "Access denied")
        if privileged and not owner:
            permission = required_permission(path, method)
            if permission not in permissions:
                raise HTTPException(403, "Недостаточно прав")
        if path == "/api/user/balance" and not owner:
            raise HTTPException(403, "Test topup is owner-only")
        match = re.fullmatch(r"/api/(?:user|owner/check)/(\d+)(?:/transactions)?", path)
        if match and int(match.group(1)) != uid and not owner:
            raise HTTPException(403, "Telegram ID mismatch")
        data = {}
        if method in ("POST", "PUT", "PATCH"):
            body = await request.body()
            if body:
                try:
                    data = json.loads(body)
                except ValueError:
                    raise HTTPException(400, "Invalid JSON")
                if not isinstance(data, dict):
                    raise HTTPException(400, "Invalid body")
                for key in ("tg_id", "telegram_id", "user_id", "requester_id"):
                    if key in data and (type(data[key]) is not int or (data[key] != uid and not (admin and (privileged or path == "/api/promo/activate")))):
                        raise HTTPException(403, "Telegram ID mismatch")
                for key in ("amount", "new_balance", "balance_bonus"):
                    if key in data and (type(data[key]) not in (int, float) or not math.isfinite(data[key]) or not 0 <= data[key] <= 1000000):
                        raise HTTPException(400, "Invalid amount")
        if path == "/api/promo/activate" and data.get("user_id") != uid and not owner and "promos" not in permissions:
            raise HTTPException(403, "Недостаточно прав")
        if path == "/api/admin/set_balance" and not owner:
            async with async_session() as db:
                target = await db.get(User, data.get("tg_id"))
                if target and target.is_blocked != data.get("is_blocked"):
                    raise HTTPException(403, "Используйте отдельную блокировку")
        audited = method != "GET" and (privileged or path == "/api/user/balance" or (path == "/api/promo/activate" and data.get("user_id") != uid))
        if audited:
            safe = {k:v for k,v in data.items() if k in {"tg_id","user_id","amount","new_balance","is_blocked","tariff_id","code","admin_id","permissions"}}
            async with async_session() as db:
                await db.execute(text("INSERT INTO nc_admin_audit(actor,action,details) VALUES (:a,:p,:d)"), {"a":uid,"p":method+" "+path,"d":json.dumps(safe,ensure_ascii=False)})
                await db.commit()
        return await call_next(request)
    except HTTPException as exc:
        return JSONResponse({"ok": False, "error": exc.detail}, status_code=exc.status_code)

@app.post("/api/user/sync")
async def sync_user(data: UserSync, db: AsyncSession = Depends(get_db), identity: dict = Depends(verified_telegram_user)):
    await db.execute(text("BEGIN IMMEDIATE"))
    if data.tg_id != identity["id"]:
        raise HTTPException(403, "Telegram ID mismatch")
    data.username = "@" + (identity.get("username") or "no_username")
    u = await db.get(User, data.tg_id)
    if not u:
        u = User(id=data.tg_id, username=data.username, nickname=data.nickname, selected_devices=1, daily_price=VPN_PRICES[1])
        db.add(u)
    else:
        u.username = data.username; u.nickname = data.nickname
    await db.execute(update(Admin).where(Admin.id.in_(text("SELECT admin_id FROM nc_admin_acl WHERE tg_id=:uid"))).values(tg_username=data.username.lstrip("@").lower()), {"uid": data.tg_id})
    await db.commit()
    return {"ok": True, "username": data.username}

@app.get("/api/user/{tg_id}")
async def get_user(tg_id: int, db: AsyncSession = Depends(get_db)):
    u = await db.get(User, tg_id)
    if not u: return {"ok": False}
    now = datetime.now(timezone.utc)
    ap = await db.execute(select(UserPromo).where(UserPromo.user_id == tg_id, UserPromo.expires_at > now))
    active_promo = ap.scalars().first()
    discount = 0
    discount_expires = None
    if active_promo:
        pc = await db.execute(select(PromoCode).where(PromoCode.code == active_promo.promo_code))
        p = pc.scalars().first()
        if p:
            discount = p.discount_percent
            discount_expires = active_promo.expires_at.isoformat() if active_promo.expires_at else None
    return {"ok": True, "user": {
        "id": u.id, "username": u.username, "nickname": u.nickname,
        "balance": u.balance, "is_blocked": u.is_blocked,
        "selected_devices": u.selected_devices, "daily_price": u.daily_price,
        "active_fixed_desc": u.active_fixed_desc,
        "active_fixed_expires": u.active_fixed_expires.isoformat() if u.active_fixed_expires else None,
        "active_fixed_devices": u.active_fixed_devices,
        "last_spin": utc(u.last_spin).isoformat() if u.last_spin else None,
        "active_discount": discount,
        "discount_expires": discount_expires
    }}

@app.get("/api/user/{tg_id}/transactions")
async def get_transactions(tg_id: int, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(Transaction).where(Transaction.user_id == tg_id, Transaction.type != "daily_charge").order_by(Transaction.created_at.desc()).limit(100))
    return {"ok": True, "transactions": [
        {"amount": t.amount, "type": t.type, "created_at": t.created_at.isoformat()} for t in res.scalars().all()
    ]}

@app.post("/api/user/balance")
async def update_balance(data: BalanceUpdate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    secret_password = os.getenv("TOPUP_PASSWORD")
    if not secret_password or not hmac.compare_digest(data.password.strip(), secret_password):
        return {"ok": False, "error": "Неверный пароль!"}

    u = await db.get(User, data.tg_id)
    if u:
        u.balance += data.amount
        await add_transaction(db, u.id, data.amount, "topup")
        await send_tg_log("LOG_TOPUP_CHAT_ID", f"💰 <b>Пополнение</b>\n\n👤 {u.username}\n💵 +{data.amount} ₽", "LOG_TOPUP_TOPIC_ID")
    return {"ok": True, "balance": u.balance if u else 0}

@app.post("/api/admin/add_balance")
async def admin_add_balance(data: BalanceUpdate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if u:
        u.balance += data.amount
        await add_transaction(db, u.id, data.amount, "admin_add")
    return {"ok": True, "balance": u.balance if u else 0}

@app.post("/api/admin/set_balance")
async def admin_set_balance(data: AdminUserUpdate, request: Request, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if u:
        diff = data.new_balance - u.balance
        u.balance = data.new_balance
        if is_owner(request.state.identity["id"]): u.is_blocked = data.is_blocked
        await add_transaction(db, u.id, diff, "admin_set")
        await db.commit()
    return {"ok": True, "balance": u.balance if u else 0}

@app.post("/api/tariff/buy")
async def buy_tariff(data: FixedTariffBuy, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id); t = await db.get(Tariff, data.tariff_id)
    if not u or not t: return {"ok": False, "error": "Ошибка"}
    if u.is_blocked: return {"ok": False, "error": "Заблокированы"}
    if u.active_fixed_expires and utc(u.active_fixed_expires) > datetime.now(timezone.utc):
        return {"ok": False, "error": "Сначала отмените действующий тариф"}
    if t.price < 0 or t.days <= 0 or t.devices not in VPN_PRICES:
        return {"ok": False, "error": "Некорректный тариф"}
    if t.limit_count > 0 and t.sold_count >= t.limit_count: return {"ok": False, "error": "Распродан"}
    now = datetime.now(timezone.utc)
    ap = await db.execute(select(UserPromo).where(UserPromo.user_id == u.id, UserPromo.expires_at > now))
    active = ap.scalars().first()
    price = t.price
    if active:
        pc = await db.execute(select(PromoCode).where(PromoCode.code == active.promo_code))
        p = pc.scalars().first()
        if p and p.discount_percent > 0:
            price = round(t.price * (1 - min(100, max(0, p.discount_percent)) / 100), 2)
    if u.balance < price: return {"ok": False, "error": "Недостаточно средств"}
    u.balance = round(u.balance - price, 2)
    u.fixed_paid = price
    u.fixed_days = t.days
    u.active_fixed_expires = datetime.now(timezone.utc) + timedelta(days=t.days)
    u.active_fixed_desc = t.desc
    u.active_fixed_devices = t.devices
    t.sold_count += 1
    await add_transaction(db, u.id, -price, "tariff_buy")
    return {"ok": True, "balance": u.balance}

def calculate_refund(paid, days, seconds_left):
    from decimal import Decimal, ROUND_DOWN
    paid = max(Decimal(0), Decimal(str(paid)))
    fraction = min(Decimal(1), max(Decimal(0), Decimal(str(seconds_left)) / (Decimal(days) * 86400)))
    return float((paid * fraction).quantize(Decimal("0.01"), rounding=ROUND_DOWN))

@app.post("/api/tariff/cancel")
async def cancel_tariff(data: TariffCancel, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if not u or not u.active_fixed_expires: return {"ok": False, "error": "Нет тарифа"}
    if u.is_blocked:
        return {"ok": False, "error": "Аккаунт заблокирован"}
    now = datetime.now(timezone.utc)
    exp = utc(u.active_fixed_expires)
    if exp > now and (u.fixed_paid is None or not u.fixed_days):
        return {"ok": False, "error": "Для возврата по старому тарифу обратитесь в поддержку"}
    left = max(0, (exp - now).total_seconds())
    refund = calculate_refund(u.fixed_paid or 0, u.fixed_days or 1, left)
    u.balance = round(u.balance + refund, 2)
    u.active_fixed_expires = None; u.active_fixed_desc = None; u.active_fixed_devices = None
    u.fixed_paid = None; u.fixed_days = None
    await add_transaction(db, u.id, refund, "tariff_cancel")
    return {"ok": True, "refund": refund, "balance": u.balance}

@app.post("/api/admin/grant_tariff")
async def admin_grant_tariff(data: AdminGrantTariff, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id); t = await db.get(Tariff, data.tariff_id)
    if u and t:
        if t.days <= 0 or t.devices not in VPN_PRICES:
            return {"ok": False, "error": "Некорректный тариф"}
        if u.active_fixed_expires and utc(u.active_fixed_expires) > datetime.now(timezone.utc):
            return {"ok": False, "error": "У пользователя уже есть активный тариф"}
        u.fixed_paid = 0
        u.fixed_days = t.days
        u.active_fixed_expires = datetime.now(timezone.utc) + timedelta(days=t.days)
        u.active_fixed_desc = t.desc; u.active_fixed_devices = t.devices
        await db.commit()
    return {"ok": True}

@app.post("/api/admin/cancel_tariff")
async def admin_cancel_tariff(data: AdminResetCooldown, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if u:
        u.active_fixed_expires = None; u.active_fixed_desc = None; u.active_fixed_devices = None
        u.fixed_paid = None; u.fixed_days = None
        await db.commit()
    return {"ok": True}

@app.post("/api/admin/reset_cooldown")
async def admin_reset_cooldown(data: AdminResetCooldown, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if u: u.last_spin = None; await db.commit()
    return {"ok": True}

@app.post("/api/admin/reset_all_cooldowns")
async def reset_all_cooldowns(db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    await db.execute(update(User).values(last_spin=None))
    await db.commit()
    return {"ok": True}

@app.get("/api/tariffs")
async def get_tariffs(db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(Tariff))
    return {"ok": True, "tariffs": res.scalars().all()}

@app.post("/api/tariffs")
async def add_tariff(data: TariffCreate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    if data.price < 0 or data.days <= 0 or data.devices not in VPN_PRICES or data.limit_count < 0:
        return {"ok": False, "error": "Некорректный тариф"}
    db.add(Tariff(price=data.price, desc=data.desc, days=data.days, devices=data.devices, limit_count=data.limit_count))
    await db.commit()
    return {"ok": True}

@app.delete("/api/tariffs/{id}")
async def delete_tariff(id: int, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    await db.execute(delete(Tariff).where(Tariff.id == id))
    await db.commit()
    return {"ok": True}

async def wheel_pending(db, uid):
    row = (await db.execute(text("SELECT spin_id, amount, level FROM nc_wheel_pending WHERE user_id=:uid"), {"uid": uid})).mappings().first()
    return dict(row) if row else None

async def wheel_paid_total(db, uid):
    # Provider payments and owner-confirmed external PAY payments are separate ledger types.
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=30)
    total = await db.scalar(select(func.sum(Transaction.amount)).where(
        Transaction.user_id == uid, Transaction.type.in_(("payment_confirmed", "payment_manual")),
        Transaction.amount > 0, Transaction.created_at >= cutoff))
    return round(float(total or 0), 2)

@app.get("/api/wheel/status")
async def wheel_status(request: Request, db: AsyncSession = Depends(get_db)):
    uid = request.state.identity["id"]
    u = await db.get(User, uid)
    if not u or u.is_blocked:
        return {"ok": False, "error": "Аккаунт недоступен"}
    return {"ok": True, "paid_30d": await wheel_paid_total(db, uid), "pending": await wheel_pending(db, uid), "last_spin": utc(u.last_spin).isoformat() if u.last_spin else None, "balance": u.balance}

@app.post("/api/wheel/spin")
async def record_spin(data: SpinResult, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if not u or u.is_blocked:
        return {"ok": False, "error": "Аккаунт недоступен"}
    if await wheel_paid_total(db, u.id) < 100:
        return {"ok": False, "error": "Для вращения пополните баланс на 100 ₽ за последние 30 дней"}
    if await wheel_pending(db, u.id):
        return {"ok": False, "error": "Сначала заберите предыдущий выигрыш"}
    now = datetime.now(timezone.utc)
    if u.last_spin and now < utc(u.last_spin) + timedelta(days=7):
        return {"ok": False, "error": "Кулдаун ещё не закончился"}
    items = (await db.execute(select(WheelItem).order_by(WheelItem.order, WheelItem.id))).scalars().all()
    if not items or any(i.prize_type not in ("topup", "other") or not 0 <= i.value <= 1000000 for i in items):
        return {"ok": False, "error": "Колесо недоступно"}
    index = secrets.randbelow(len(items))
    prize = items[index]
    snapshot = [{"id": i.id, "label": i.label, "color": i.color, "value": i.value, "prize_type": i.prize_type} for i in items]
    u.last_spin = now
    pending = None
    if prize.prize_type == "topup" and prize.value > 0:
        pending = {"spin_id": secrets.token_hex(16), "amount": prize.value, "level": 0}
        await db.execute(text("INSERT INTO nc_wheel_pending VALUES (:uid,:spin_id,:amount,:level)"), {"uid": u.id, **pending})
    else:
        db.add(Transaction(user_id=u.id, amount=0, type="wheel_other" if prize.prize_type == "other" else "wheel_lose"))
    await db.commit()
    if prize.prize_type == "other":
        try:
            import html
            await asyncio.wait_for(send_tg_log("LOG_OTHER_CHAT_ID", f"🎁 Приз: {html.escape(prize.label)}; ID: {u.id}", "LOG_OTHER_TOPIC_ID"), timeout=5)
        except Exception:
            print(f"Wheel other prize notification failed: {u.id}", flush=True)
    return {"ok": True, "items": snapshot, "index": index, "pending": pending, "last_spin": now.isoformat()}

@app.post("/api/wheel/claim")
@app.post("/api/wheel/gamble")
async def settle_wheel(data: GambleRequest, request: Request, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.tg_id)
    if not u or u.is_blocked:
        return {"ok": False, "error": "Аккаунт недоступен"}
    pending = await wheel_pending(db, u.id)
    if not pending or pending["spin_id"] != data.spin_id or pending["level"] != data.level:
        return {"ok": False, "error": "Выигрыш уже обработан. Обновите страницу"}
    amount = pending["amount"]
    if request.url.path.endswith("/gamble"):
        if pending["level"] >= 10:
            return {"ok": False, "error": "Лимит удвоений"}
        won = bool(secrets.randbelow(2))
        if won:
            pending["amount"] *= 2
            pending["level"] += 1
            await db.execute(text("UPDATE nc_wheel_pending SET amount=:amount, level=:level WHERE user_id=:uid"), {**pending, "uid": u.id})
        else:
            await db.execute(text("DELETE FROM nc_wheel_pending WHERE user_id=:uid"), {"uid": u.id})
            db.add(Transaction(user_id=u.id, amount=0, type=f"wheel_upgrade_lose_{2 ** (pending['level'] + 1)}"))
        await db.commit()
        return {"ok": True, "won": won, "pending": pending if won else None}
    await db.execute(text("DELETE FROM nc_wheel_pending WHERE user_id=:uid"), {"uid": u.id})
    await db.execute(update(User).where(User.id == u.id).values(balance=User.balance + amount))
    db.add(Transaction(user_id=u.id, amount=amount, type="wheel_win"))
    await db.commit()
    return {"ok": True, "amount": amount, "balance": u.balance}

@app.get("/api/wheel_items")
async def get_wheel_items(db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(WheelItem).order_by(WheelItem.order,WheelItem.id))
    return {"ok": True, "items": res.scalars().all()}

@app.post("/api/wheel_items")
async def add_wheel_item(data: WheelItemCreate, db: AsyncSession = Depends(get_db)):
    if not 1<=len(data.label.strip())<=80 or not re.fullmatch(r"#[0-9a-fA-F]{6}", data.color) or not 0<=data.value<=1000000 or data.prize_type not in ("topup","other"):
        raise HTTPException(400,"Некорректный сектор")
    await db.execute(text("BEGIN IMMEDIATE"))
    last=await db.scalar(select(func.max(WheelItem.order)))
    db.add(WheelItem(label=data.label.strip(),color=data.color,value=0 if data.prize_type=="other" else data.value,order=(last if last is not None else -1)+1,prize_type=data.prize_type))
    await db.commit()
    return {"ok": True}

@app.delete("/api/wheel_items/{id}")
async def delete_wheel_item(id: int, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    r=await db.execute(delete(WheelItem).where(WheelItem.id == id))
    if not r.rowcount: raise HTTPException(404,"Сектор уже удалён")
    await db.commit()
    return {"ok": True}

@app.post("/api/wheel_items/order")
async def update_wheel_order(data: WheelOrderUpdate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    current=set((await db.execute(select(WheelItem.id))).scalars().all())
    if len(data.items)!=len(current) or set(data.items)!=current:
        raise HTTPException(409,"Список секторов изменился. Обновите список.")
    for idx, item_id in enumerate(data.items):
        await db.execute(update(WheelItem).where(WheelItem.id == item_id).values(order=idx))
    await db.commit()
    return {"ok": True}

@app.post("/api/create-vpn")
async def create_vpn(req: CreateUserRequest, db: AsyncSession = Depends(get_db)):
    async with vpn_lock:
        await db.execute(text("BEGIN IMMEDIATE"))
        user = await db.get(User, req.telegram_id)
        if not user or user.is_blocked:
            return {"ok": False, "error": "Аккаунт недоступен"}
        if req.devices not in VPN_PRICES:
            return {"ok": False, "error": "Неверное количество устройств"}
        fixed = user.active_fixed_expires and utc(user.active_fixed_expires) > datetime.now(timezone.utc)
        if not fixed:
            if user.balance < VPN_PRICES[req.devices]:
                return {"ok": False, "error": "Недостаточно средств на балансе"}
            user.selected_devices = req.devices
            user.daily_price = VPN_PRICES[req.devices]
            await db.commit()
        await db.commit()
        try:
            link = await reconcile_vpn(user, create=True)
            return {"ok": bool(link), "subscription_url": link}
        except Exception as exc:
            print(f"VPN create {user.id}: {exc}", flush=True)
            return {"ok": False, "error": "Ошибка связи с Remnawave. Повторите позже."}

@app.post("/api/support")
async def send_support(req: SupportRequest):
    token = os.getenv("BOT_TOKEN"); chat = os.getenv("SUPPORT_CHAT_ID"); topic = os.getenv("SUPPORT_TOPIC_ID")
    if not token or not chat: return {"ok": False, "error": "Переменные не заданы"}
    text = f"🆘 Обращение\n\n👤 {req.username} (ID: {req.user_id})\n📌 {req.subject}\n\n💬 {req.message}"
    payload = {"chat_id": chat, "text": text}
    if topic and topic.strip():
        try: payload["message_thread_id"] = int(topic)
        except: pass
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    async with aiohttp.ClientSession() as s:
        async with s.post(url, json=payload) as r:
            return {"ok": r.status == 200, "error": await r.text() if r.status != 200 else None}

@app.post("/api/promo/activate")
async def activate_promo(data: PromoActivate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u = await db.get(User, data.user_id)
    if not u or u.is_blocked: return {"ok": False, "error": "Аккаунт недоступен"}
    code_upper = data.code.strip().upper()
    last = await db.execute(select(func.max(UserPromo.used_at)).where(UserPromo.user_id == u.id))
    last_used = last.scalar()
    if last_used:
        diff = (datetime.now(timezone.utc) - last_used.replace(tzinfo=timezone.utc)).total_seconds()
        if diff < 86400: return {"ok": False, "error": f"Следующий промокод через {int((86400 - diff) / 3600)}ч"}
    check = await db.execute(select(UserPromo).where(UserPromo.user_id == u.id, UserPromo.promo_code == code_upper))
    if check.scalars().first(): return {"ok": False, "error": "Вы уже использовали этот промокод"}
    pc = await db.execute(select(PromoCode).where(PromoCode.code == code_upper, PromoCode.is_active == True))
    p = pc.scalars().first()
    if not p: return {"ok": False, "error": "Промокод не найден"}
    if p.usage_limit > 0 and p.used_count >= p.usage_limit: return {"ok": False, "error": "Промокод недействителен"}
    expires = None
    if p.valid_days > 0: expires = datetime.now(timezone.utc) + timedelta(days=p.valid_days)
    db.add(UserPromo(user_id=u.id, promo_code=code_upper, expires_at=expires))
    if p.balance_bonus > 0:
        u.balance = round(u.balance + p.balance_bonus, 2)
        db.add(Transaction(user_id=u.id, amount=p.balance_bonus, type="promo_bonus"))
    if p.discount_percent > 0:
        db.add(Transaction(user_id=u.id, amount=0, type=f"promo_discount_{p.discount_percent}"))
    p.used_count += 1
    await db.commit()
    return {"ok": True, "message": "Промокод активирован!"}

@app.get("/api/admin/promos")
async def get_promos(db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(PromoCode))
    return {"ok": True, "promos": res.scalars().all()}

@app.post("/api/admin/promos")
async def create_promo(data: PromoCreate, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    if not 0 <= data.discount_percent <= 100 or not 0 <= data.balance_bonus <= 1000000 or data.usage_limit < 0 or data.valid_days < 0:
        return {"ok": False, "error": "Некорректный промокод"}
    code_up = data.code.strip().upper()
    check = await db.execute(select(PromoCode).where(PromoCode.code == code_up))
    if check.scalars().first(): return {"ok": False, "error": "Код уже существует"}
    db.add(PromoCode(code=code_up, discount_percent=data.discount_percent, balance_bonus=data.balance_bonus, usage_limit=data.usage_limit, valid_days=data.valid_days))
    await db.commit()
    return {"ok": True}

@app.delete("/api/admin/promos/{id}")
async def delete_promo(id: int, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    await db.execute(delete(PromoCode).where(PromoCode.id == id))
    await db.commit()
    return {"ok": True}

@app.get("/api/admin/user_promos/{tg_id}")
async def get_user_promos(tg_id: int, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(UserPromo).where(UserPromo.user_id == tg_id))
    return {"ok": True, "user_promos": [{"id": up.id, "promo_code": up.promo_code, "expires_at": up.expires_at.isoformat() if up.expires_at else None} for up in res.scalars().all()]}

@app.delete("/api/admin/user_promos/{id}")
async def remove_user_promo(id: int, db: AsyncSession = Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    await db.execute(update(UserPromo).where(UserPromo.id == id).values(expires_at=datetime.now(timezone.utc)))
    await db.commit()
    return {"ok": True}

@app.get("/api/owner/check/{tg_id}")
async def check_owner(tg_id: int):
    return {"ok": True, "is_owner": is_owner(tg_id)}

@app.post("/api/admin/login")
async def admin_login(data: AdminLoginRequest, request: Request, db: AsyncSession = Depends(get_db)):
    identity = request.state.identity
    uid = identity["id"]
    now = time.time()
    for key, value in list(login_attempts.items()):
        if value[1] <= now: login_attempts.pop(key, None)
    count, until = login_attempts.get(uid, (0, now+900))
    if count >= 5: raise HTTPException(429, "Повторите через 15 минут")
    login_attempts[uid] = (count+1, until)
    acl = (await db.execute(text("SELECT admin_id,permissions FROM nc_admin_acl WHERE tg_id=:id"), {"id":uid})).first()
    admin = await db.get(Admin, acl[0]) if acl else None
    if admin and admin.login != data.login.strip(): admin = None
    if not admin or not check_admin_password(data.password.strip(), admin.password):
        return {"ok": False, "error": "Неверные данные"}
    if not admin.password.startswith("pbkdf2$"):
        admin.password = hash_admin_password(data.password.strip())
        await db.commit()
    login_attempts.pop(uid, None)
    token = secrets.token_urlsafe(32)
    for key, value in list(admin_sessions.items()):
        if value[2] <= time.time() or value[0] == identity["id"]:
            admin_sessions.pop(key, None)
    admin_sessions[token] = (identity["id"], admin.id, time.time() + 3600)
    return {"ok": True, "name": admin.name, "session": token, "permissions": json.loads(acl[1])}

@app.post("/api/admin/logout")
async def admin_logout(request: Request):
    admin_sessions.pop(request.headers.get("X-NC-Admin-Session", ""), None)
    return {"ok": True}

def hash_admin_password(password):
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 600000).hex()
    return f"pbkdf2${salt}${digest}"

def check_admin_password(password, stored):
    if not stored.startswith("pbkdf2$"):
        return hmac.compare_digest(password.encode(), stored.encode())
    try:
        _, salt, digest = stored.split("$")
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 600000).hex()
        return hmac.compare_digest(actual, digest)
    except ValueError:
        return False

@app.get("/api/admin/list")
async def list_admins(requester_id: int, db: AsyncSession = Depends(get_db)):
    if not is_owner(requester_id): return {"ok": False, "error": "Доступ запрещен"}
    res = await db.execute(select(Admin))
    acl = {r[0]:r for r in (await db.execute(text("SELECT admin_id,tg_id,permissions FROM nc_admin_acl"))).all()}
    return {"ok": True, "admins": [{"id": a.id, "name": a.name, "tg_username": a.tg_username, "login": a.login, "tg_id":acl[a.id][1] if a.id in acl else None, "permissions":json.loads(acl[a.id][2]) if a.id in acl else ["users"]} for a in res.scalars().all()]}

@app.post("/api/admin/create")
async def create_admin(data: AdminCreateRequest, db: AsyncSession = Depends(get_db)):
    if not is_owner(data.requester_id): return {"ok": False, "error": "Доступ запрещен"}
    tg_clean = data.tg_username.strip().lstrip('@').lower()
    check = await db.execute(select(Admin).where(Admin.tg_username == tg_clean))
    if check.scalars().first(): return {"ok": False, "error": "Уже существует"}
    db.add(Admin(name=data.name.strip(), tg_username=tg_clean, login=data.login.strip(), password=hash_admin_password(data.password.strip())))
    await db.commit()
    return {"ok": True}

@app.delete("/api/admin/{admin_id}")
async def delete_admin(admin_id: int, requester_id: int, db: AsyncSession = Depends(get_db)):
    if not is_owner(requester_id): return {"ok": False, "error": "Доступ запрещен"}
    await db.execute(text("DELETE FROM nc_admin_acl WHERE admin_id=:id"),{"id":admin_id})
    await db.execute(delete(Admin).where(Admin.id == admin_id))
    for token, session in list(admin_sessions.items()):
        if session[1]==admin_id: admin_sessions.pop(token,None)
    await db.commit()
    return {"ok": True}

@app.get("/api/users/all")
async def all_users(db: AsyncSession = Depends(get_db)):
    users = (await db.execute(select(User))).scalars().all()
    return {"ok": True, "users": [{"id": u.id, "username": u.username, "nickname": u.nickname, "balance": u.balance, "is_blocked": u.is_blocked} for u in users]}


NC_SUBSCRIPTION_DEFAULT = {'title': 'Преимущества подписки', 'slogan': 'NC VPN / CONNECT WITHOUT ANY PROBLEMS', 'servers': [{'flag': '🇩🇪', 'country': 'Германия', 'name': 'VPN-сервер NC', 'description': '', 'status': 'active', 'visible': True}], 'benefits': [{'icon': '🔒', 'text': 'Шифрование трафика'}, {'icon': '📱', 'text': 'До 10 устройств по тарифу'}, {'icon': '🌐', 'text': 'Без лимита трафика со стороны NC'}, {'icon': '⚡', 'text': 'Автоматическое продление при достаточном балансе'}, {'icon': '💬', 'text': 'Поддержка NC'}, {'icon': '🎡', 'text': 'Колесо: от 100 ₽ пополнений за 30 дней'}], 'terms': 'Доступ зависит от оплаченного тарифа. Скорость зависит от сети и нагрузки.'}

class SubscriptionServer(BaseModel):
    flag: str
    country: str
    name: str
    description: str = ""
    status: str = "active"
    visible: bool = True

class SubscriptionBenefit(BaseModel):
    icon: str
    text: str

class SubscriptionContent(BaseModel):
    title: str
    slogan: str
    servers: List[SubscriptionServer]
    benefits: List[SubscriptionBenefit]
    terms: str

@app.get("/api/subscription-content")
async def subscription_content(request: Request, editor: bool = False, db: AsyncSession = Depends(get_db)):
    raw = (await db.execute(text("SELECT content FROM nc_subscription_content WHERE id=1"))).scalar_one_or_none()
    content=json.loads(raw) if raw else json.loads(json.dumps(NC_SUBSCRIPTION_DEFAULT))
    if editor and (is_owner(request.state.identity["id"]) or (request.state.admin and "subscription" in request.state.permissions)):
        return {"ok":True,"content":content}
    rows=(await db.execute(text("SELECT c.public_name,n.mode,COALESCE(p.maintenance,0) FROM nc_health_config c JOIN nc_nodes n ON n.id=c.node LEFT JOIN nc_health_public p ON p.node=c.node WHERE c.public_name<>''"))).all()
    for server in content.get("servers",[]):
        matches=[row for row in rows if row[0].strip().casefold()==str(server.get("name","")).strip().casefold()]
        if server.get("status")=="active" and len(matches)==1:
            _,mode,maintenance=matches[0]
            if mode=="maintenance" or (mode=="active" and maintenance):
                server["status"]="maintenance"
    return {"ok":True,"content":content}

@app.post("/api/admin/subscription-content")
async def save_subscription_content(data: SubscriptionContent, request: Request, db: AsyncSession = Depends(get_db)):
    if not request.state.admin:
        raise HTTPException(403, "Access denied")
    if not data.title.strip() or len(data.title)>120 or len(data.slogan)>200 or len(data.terms)>4000 or len(data.servers)>50 or len(data.benefits)>50:
        raise HTTPException(400, "Некорректные размеры полей")
    for s in data.servers:
        if not re.fullmatch(r"[\U0001F1E6-\U0001F1FF]{2}", s.flag) or not s.country.strip() or len(s.country)>100 or len(s.name)>150 or len(s.description)>1000 or s.status not in ("active","maintenance","soon","offline"):
            raise HTTPException(400, "Некорректная карточка сервера")
    for b in data.benefits:
        if len(b.icon)>24 or not b.text.strip() or len(b.text)>300:
            raise HTTPException(400, "Некорректное преимущество")
    raw = json.dumps(data.model_dump() if hasattr(data, "model_dump") else data.dict(), ensure_ascii=False)
    await db.execute(text("INSERT INTO nc_subscription_content(id,content) VALUES (1,:content) ON CONFLICT(id) DO UPDATE SET content=excluded.content"), {"content":raw})
    await db.commit()
    return {"ok": True}


class AdminACL(BaseModel):
    admin_id: int
    tg_id: int
    permissions: List[str]

@app.get("/api/admin/me")
async def admin_me(request: Request):
    return {"ok":True,"permissions":sorted(PERMS if is_owner(request.state.identity["id"]) else request.state.permissions)}

@app.post("/api/admin/acl")
async def save_acl(data: AdminACL, db: AsyncSession = Depends(get_db)):
    if data.tg_id <= 0 or not set(data.permissions) <= PERMS: raise HTTPException(400,"Некорректные права")
    await db.execute(text("BEGIN IMMEDIATE"))
    if not await db.get(Admin,data.admin_id): raise HTTPException(404,"Администратор не найден")
    other = (await db.execute(text("SELECT admin_id FROM nc_admin_acl WHERE tg_id=:id AND admin_id!=:a"),{"id":data.tg_id,"a":data.admin_id})).first()
    if other: raise HTTPException(409,"Telegram ID уже занят")
    await db.execute(text("INSERT INTO nc_admin_acl(admin_id,tg_id,permissions) VALUES (:a,:t,:p) ON CONFLICT(admin_id) DO UPDATE SET tg_id=excluded.tg_id,permissions=excluded.permissions"),{"a":data.admin_id,"t":data.tg_id,"p":json.dumps(data.permissions)})
    await db.commit()
    for token, session in list(admin_sessions.items()):
        if session[1]==data.admin_id: admin_sessions.pop(token,None)
    return {"ok":True}

@app.get("/api/admin/audit")
async def audit(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(text("SELECT actor,action,details,created FROM nc_admin_audit ORDER BY id DESC LIMIT 200"))).mappings().all()
    return {"ok":True,"items":[dict(r) for r in rows]}

class BlockRequest(BaseModel):
    tg_id:int
    is_blocked:bool

@app.post("/api/admin/block")
async def block_user(data:BlockRequest, db:AsyncSession=Depends(get_db)):
    await db.execute(text("BEGIN IMMEDIATE"))
    u=await db.get(User,data.tg_id)
    if not u: raise HTTPException(404,"Пользователь не найден")
    u.is_blocked=data.is_blocked
    await db.commit()
    return {"ok":True}


# NC encrypted SQLite backups
from pathlib import Path
import sqlite3
import tempfile
from cryptography.fernet import Fernet
from fastapi.responses import Response

NC_BACKUP_DIR = Path('/data/nc_backups')
nc_backup_lock = asyncio.Lock()
nc_backup_error = None

def nc_backup_cipher():
    return Fernet(os.environ['NC_BACKUP_KEY'].encode('ascii'))

def nc_backup_files():
    return sorted(NC_BACKUP_DIR.glob('nc-*.sqlite.fernet'), reverse=True)

def nc_backup_create():
    cipher = nc_backup_cipher()
    NC_BACKUP_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    name = 'nc-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.sqlite.fernet'
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp)/'snapshot.db'
        from contextlib import closing
        with closing(sqlite3.connect('file:/data/vpn_users.db?mode=ro', uri=True, timeout=15)) as src, closing(sqlite3.connect(snapshot)) as dst:
            src.backup(dst, pages=128, sleep=.1)
            if dst.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                raise RuntimeError('Integrity check failed')
        encrypted = cipher.encrypt(snapshot.read_bytes())
    target = NC_BACKUP_DIR/name
    fd, temp = tempfile.mkstemp(dir=NC_BACKUP_DIR, prefix='.pending-')
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(encrypted); f.flush(); os.fsync(f.fileno())
        os.replace(temp,target)
    finally:
        if os.path.exists(temp): os.unlink(temp)
    for old in nc_backup_files():
        if old != target and old.stat().st_mtime < time.time()-30*86400:
            old.unlink()
    return name

async def nc_backup_job():
    global nc_backup_error
    async with nc_backup_lock:
        try:
            name = await asyncio.to_thread(nc_backup_create)
            nc_backup_error = None
            return name
        except Exception as exc:
            nc_backup_error = type(exc).__name__
            print('NC backup failed:', nc_backup_error, flush=True)
            await nc_send_group("ALERT", "🔴 NC VPN | Ошибка резервного копирования. Проверьте ключ и логи.")
            return None

async def nc_backup_startup():
    files = nc_backup_files()
    if not files or time.time()-files[0].stat().st_mtime >= 21600:
        await nc_backup_scheduled()

def nc_backup_owner(request):
    if not is_owner(request.state.identity['id']): raise HTTPException(403,'Только владелец')

@app.get('/api/admin/backup')
async def nc_backup_status(request: Request):
    nc_backup_owner(request)
    try: nc_backup_cipher(); configured=True
    except Exception: configured=False
    job=scheduler.get_jobs()
    next_run=next((j.next_run_time.isoformat() for j in job if j.func == nc_backup_scheduled and j.next_run_time),None)
    delivery = await nc_backup_delivery_state()
    return {'delivery':delivery,'ok':True,'configured':configured,'error':nc_backup_error,'next_run':next_run,'files':[{'name':f.name,'size':f.stat().st_size,'created':datetime.fromtimestamp(f.stat().st_mtime,timezone.utc).isoformat()} for f in nc_backup_files()]}

@app.post('/api/admin/backup')
async def nc_backup_manual(request: Request):
    nc_backup_owner(request)
    if nc_backup_lock.locked(): raise HTTPException(409,'Копирование уже выполняется')
    name=await nc_backup_job()
    if not name: raise HTTPException(503,'Ошибка копирования. Проверьте ключ и логи.')
    return {'ok':True,'name':name}

@app.get('/api/admin/backup/download')
async def nc_backup_download(request: Request, name: str):
    nc_backup_owner(request)
    if not re.fullmatch(r'nc-\d{8}T\d{12}Z\.sqlite\.fernet',name): raise HTTPException(400,'Некорректное имя')
    async with nc_backup_lock:
        path=NC_BACKUP_DIR/name
        if not path.is_file(): raise HTTPException(404,'Копия не найдена')
        return Response(path.read_bytes(),media_type='application/octet-stream',headers={'Content-Disposition':f'attachment; filename="{name}"','Cache-Control':'no-store'})


nc_backup_send_lock = asyncio.Lock()

@app.post('/api/admin/backup/send')
async def nc_backup_send(request: Request, name: str):
    nc_backup_owner(request)
    return await nc_backup_send_to_group(name)

async def nc_backup_send_to_group(name):
    if not re.fullmatch(r'nc-\d{8}T\d{12}Z\.sqlite\.fernet', name):
        raise HTTPException(400, 'Некорректное имя')
    if nc_backup_send_lock.locked():
        raise HTTPException(409, 'Отправка уже выполняется')
    async with nc_backup_send_lock:
        async with nc_backup_lock:
            path = NC_BACKUP_DIR / name
            if not path.is_file():
                raise HTTPException(404, 'Копия не найдена')
            if path.stat().st_size > 50_000_000:
                raise HTTPException(413, 'Файл слишком большой для Telegram')
            payload = path.read_bytes()
        token = os.getenv('BOT_TOKEN')
        if not token:
            raise HTTPException(503, 'BOT_TOKEN не настроен')
        form = aiohttp.FormData()
        destination = nc_group_destination("BACKUP")
        if not destination:
            raise HTTPException(503, 'Укажите NC_BACKUP_CHAT_ID в переменных Amvera')
        for field, value in destination.items():
            form.add_field(field, str(value))
        form.add_field('caption', 'NC VPN — зашифрованная резервная копия. Храните ключ отдельно.')
        form.add_field('document', payload, filename=name, content_type='application/octet-stream')
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=120)) as client:
                async with client.post(f'https://api.telegram.org/bot{token}/sendDocument', data=form) as response:
                    result = await response.json(content_type=None)
                    if response.status != 200 or not result.get('ok'):
                        raise RuntimeError('Telegram rejected document')
        except Exception as exc:
            print('NC backup delivery failed:', type(exc).__name__, flush=True)
            raise HTTPException(502, 'Не удалось отправить файл. Проверьте группу NC Backup и права бота.') from None
        return {'ok': True}


async def nc_backup_delivery_state():
    async with async_session() as db:
        row = (await db.execute(text("SELECT enabled,last_sent,error FROM nc_backup_delivery WHERE id=1"))).mappings().one()
        return {**dict(row), "group_configured": bool(nc_group_destination("BACKUP"))}

class NcBackupDeliverySettings(BaseModel):
    enabled: bool

@app.post('/api/admin/backup/settings')
async def nc_backup_settings(request: Request, data: NcBackupDeliverySettings):
    nc_backup_owner(request)
    async with async_session() as db:
        await db.execute(text("UPDATE nc_backup_delivery SET enabled=:enabled WHERE id=1"), {'enabled': int(data.enabled)})
        await db.commit()
    return {'ok': True}

async def nc_backup_scheduled():
    name = await nc_backup_job()
    if not name or not (await nc_backup_delivery_state())['enabled']:
        return
    error = None
    try:
        await nc_backup_send_to_group(name)
    except Exception as exc:
        error = 'Не удалось отправить копию в Telegram'
        print('NC automatic backup delivery failed:', type(exc).__name__, flush=True)
        await nc_send_group("ALERT", "🔴 NC VPN | Копия создана, но автоотправка в группу не удалась.")
    async with async_session() as db:
        if error:
            await db.execute(text("UPDATE nc_backup_delivery SET error=:error WHERE id=1"), {'error':error})
        else:
            await db.execute(text("UPDATE nc_backup_delivery SET error=NULL,last_sent=:sent WHERE id=1"), {'sent':datetime.now(timezone.utc).isoformat()})
        await db.commit()


class AnalyticsExclusion(BaseModel):
    uid: int
    excluded: bool

class AnalyticsExpense(BaseModel):
    amount: float
    label: str
    day: str

@app.get("/api/admin/analytics")
async def analytics(period: str = "30", full: bool = False, db: AsyncSession = Depends(get_db)):
    if period not in ("1", "7", "30", "all"):
        raise HTTPException(400, "Invalid period")
    today = datetime.now(ZoneInfo("Europe/Moscow")).date()
    start = today - timedelta(days=int(period)-1) if period != "all" else None
    users = (await db.execute(select(User))).scalars().all()
    excluded = set((await db.execute(text("SELECT uid FROM nc_analytics_excluded"))).scalars())
    resets = {r[0]: {"last_id": r[1], "reset_at": r[2]} for r in (await db.execute(text("SELECT kind,last_id,reset_at FROM nc_analytics_reset"))).all()}
    rows = (await db.execute(select(Transaction.id, Transaction.type, Transaction.amount, Transaction.created_at))).all()
    totals, series = {}, {}
    for tx_id, kind, amount, created in rows:
        if not full and tx_id <= resets.get(kind, {}).get("last_id", 0): continue
        # Legacy naive timestamps have no recorded timezone; use stored calendar date.
        day = created.date()
        if day > today or (start and day < start): continue
        totals[kind] = totals.get(kind, 0) + amount
        point = series.setdefault(day.isoformat(), {"payments":0,"charges":0})
        if kind in ("payment_confirmed","payment_manual") and amount > 0: point["payments"] += amount
        if kind == "daily_charge": point["charges"] -= amount
    expenses = (await db.execute(text("SELECT id, amount, label, day FROM nc_expenses ORDER BY day DESC,id DESC"))).mappings().all()
    expenses = [dict(x) for x in expenses if x["day"] <= today.isoformat() and (not start or x["day"] >= start.isoformat())]
    active = sum(entitlement(u)[0] is not None for u in users)
    blocked = sum(bool(u.is_blocked) for u in users)
    return {"ok":True,"balance":round(sum(u.balance for u in users if u.id not in excluded),2),"staff_balance":round(sum(u.balance for u in users if u.id in excluded),2),"total":len(users),"active":active,"blocked":blocked,"inactive":len(users)-active-blocked,"totals":totals,"resets":resets,"full":full,"series":[{"day":k,**v} for k,v in sorted(series.items())],"expenses":expenses,"users":[{"id":u.id,"username":u.username,"excluded":u.id in excluded} for u in users]}

@app.post("/api/admin/analytics/exclusion")
async def analytics_exclusion(data: AnalyticsExclusion, request: Request, db: AsyncSession = Depends(get_db)):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    if not await db.get(User,data.uid): raise HTTPException(404,"Пользователь не найден")
    await db.execute(text("INSERT OR IGNORE INTO nc_analytics_excluded(uid) VALUES (:uid)" if data.excluded else "DELETE FROM nc_analytics_excluded WHERE uid=:uid"),{"uid":data.uid})
    await db.commit()
    return {"ok":True}

@app.post("/api/admin/analytics/expense")
async def analytics_expense(data: AnalyticsExpense, request: Request, db: AsyncSession = Depends(get_db)):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    try: day = datetime.strptime(data.day,"%Y-%m-%d").date()
    except ValueError: raise HTTPException(400,"Некорректная дата")
    if not math.isfinite(data.amount) or not 0.01 <= data.amount <= 1000000 or not 1 <= len(data.label.strip()) <= 200 or day > datetime.now(ZoneInfo("Europe/Moscow")).date(): raise HTTPException(400,"Некорректный расход")
    await db.execute(text("INSERT INTO nc_expenses(amount,label,day) VALUES (:a,:l,:d)"),{"a":round(data.amount*100),"l":data.label.strip(),"d":day.isoformat()})
    await db.commit()
    return {"ok":True}


NC_RESET_KINDS = {"tariff_buy", "promo_bonus", "admin_add", "admin_set", "topup", "tariff_cancel", "daily_charge", "wheel_win"}

class AnalyticsReset(BaseModel):
    kinds: List[str]

@app.post("/api/admin/analytics/reset")
async def analytics_reset(data: AnalyticsReset, request: Request, db: AsyncSession = Depends(get_db)):
    actor = request.state.identity["id"]
    if not is_owner(actor): raise HTTPException(403, "Только владелец")
    kinds = set(data.kinds)
    if not kinds or not kinds <= NC_RESET_KINDS: raise HTTPException(400, "Некорректные показатели")
    await db.execute(text("BEGIN IMMEDIATE"))
    last_id = (await db.execute(select(func.max(Transaction.id)))).scalar() or 0
    stamp = datetime.now(timezone.utc).isoformat()
    for kind in sorted(kinds):
        await db.execute(text("INSERT INTO nc_analytics_reset(kind,last_id,reset_at) VALUES (:k,:i,:t) ON CONFLICT(kind) DO UPDATE SET last_id=excluded.last_id,reset_at=excluded.reset_at"), {"k":kind,"i":last_id,"t":stamp})
    await db.execute(text("INSERT INTO nc_admin_audit(actor,action,details) VALUES (:a,:p,:d)"), {"a":actor,"p":"analytics_reset_completed","d":json.dumps({"kinds":sorted(kinds),"last_id":last_id,"reset_at":stamp})})
    await db.commit()
    return {"ok":True}


# Read-only host telemetry; separate credential, no Telegram session bypass.
class NCMonitorSample(BaseModel):
    cpu: float | None = None
    ram_used: int
    ram_total: int
    disk_used: int
    disk_total: int
    rx: int
    tx: int
    uptime: int
    cores: int
    services: dict[str, str]

def nc_monitor_rates(now, data, prev):
    if not prev:
        return None, None
    dt = now - prev[0]
    old = json.loads(prev[1])
    if not 5 <= dt <= 180 or data["uptime"] < old["uptime"] or abs(data["uptime"]-old["uptime"]-dt)>15:
        return None, None
    return tuple(round((data[k]-old[k])*8/dt/1_000_000, 3) if data[k]>=old[k] else None for k in ("rx","tx"))

async def nc_monitor_auth(request: Request):
    supplied = request.headers.get("X-NC-Monitor-Key", "")
    if not 32 <= len(supplied) <= 256 or not supplied.isascii(): raise HTTPException(403, "Forbidden")
    key = os.getenv("NC_MONITOR_KEY", "")
    digest = hashlib.sha256(supplied.encode()).hexdigest()
    async with async_session() as db:
        nodes = (await db.execute(text("SELECT id,digest,mode FROM nc_nodes"))).all()
    node = next((r[0] for r in nodes if r[2] != "disabled" and ((r[1] and hmac.compare_digest(r[1],digest)) or (r[0]==1 and not r[1] and len(key)>=32 and hmac.compare_digest(key,supplied)))), None)
    if node is None: raise HTTPException(403, "Forbidden")
    return node

@app.post("/monitor/ingest")
async def nc_monitor_ingest(sample: NCMonitorSample, request: Request):
    node = await nc_monitor_auth(request)
    data = sample.model_dump()
    if sample.cpu is not None and (not math.isfinite(sample.cpu) or not 0 <= sample.cpu <= 100):
        raise HTTPException(400, "Invalid CPU")
    if not (0 <= sample.ram_used <= sample.ram_total and 0 <= sample.disk_used <= sample.disk_total and min(sample.ram_total, sample.disk_total, sample.cores) > 0 and min(sample.rx, sample.tx, sample.uptime) >= 0):
        raise HTTPException(400, "Invalid metrics")
    if len(sample.services) > 20 or any(len(k)>80 or v not in ("running", "stopped", "unknown") for k,v in sample.services.items()):
        raise HTTPException(400, "Invalid services")
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        now = int(time.time())
        prev = (await db.execute(text("SELECT stamp,payload FROM nc_node_latest WHERE node=:n"), {"n":node})).first()
        rx, tx = nc_monitor_rates(now, data, prev)
        data.update(rx_mbps=rx, tx_mbps=tx)
        month = month_key()
        usage = (await db.execute(text("SELECT month,bytes,incomplete FROM nc_health_usage WHERE node=:n"), {"n":node})).first()
        delta = usage_delta(json.loads(prev[1]), data, now-prev[0]) if prev else None
        if usage and usage[0] == month:
            used = usage[1] + (delta or 0)
            incomplete = int(bool(usage[2] or delta is None))
        else:
            # At rollover the interval crosses the month boundary; do not pretend to know its split.
            used, incomplete = 0, 1
        await db.execute(text("INSERT INTO nc_health_usage VALUES (:n,:m,:b,:i) ON CONFLICT(node) DO UPDATE SET month=excluded.month,bytes=excluded.bytes,incomplete=excluded.incomplete"), {"n":node,"m":month,"b":used,"i":incomplete})

        await db.execute(text("INSERT OR REPLACE INTO nc_node_history VALUES (:n,:t,:cpu,:ram,:rx,:tx)"), {"n":node,"t":now,"cpu":sample.cpu,"ram":100*sample.ram_used/sample.ram_total,"rx":rx,"tx":tx})
        await db.execute(text("DELETE FROM nc_node_history WHERE stamp < :cut"), {"cut":now-7*86400})
        await db.execute(text("INSERT INTO nc_node_latest VALUES (:n,:t,:p) ON CONFLICT(node) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload"), {"n":node,"t":now,"p":json.dumps(data)})
        await db.commit()
    return {"ok":True}

async def nc_monitor_snapshot(db, node):
    row = (await db.execute(text("SELECT stamp,payload FROM nc_node_latest WHERE node=:n"), {"n":node})).first()
    config = (await db.execute(text("SELECT n.name,n.ip,n.mode,COALESCE(c.rw_ref,'') AS rw_ref,COALESCE(c.quota_tb,0) AS quota_tb,COALESCE(c.probe_required,0) AS probe_required,COALESCE(c.public_name,'') AS public_name FROM nc_nodes n LEFT JOIN nc_health_config c ON c.node=n.id WHERE n.id=:n"), {"n":node})).mappings().first()
    if not config:
        raise HTTPException(404,"Сервер не найден")
    data = json.loads(row[1]) if row else None
    age = max(0,int(time.time())-row[0]) if row else None
    issues = []
    failures = []
    if not row:
        pass
    elif age>180:
        failures.append("Нет телеметрии более 3 минут")
    else:
        if data["cpu"] is not None and data["cpu"]>=90: issues.append("CPU ≥ 90%")
        if data["ram_used"]/data["ram_total"]>=.9: issues.append("RAM ≥ 90%")
        if data["disk_used"]/data["disk_total"]>=.85: issues.append("Диск ≥ 85%")
        issues.extend(k+": остановлен" for k,v in sorted(data["services"].items()) if v=="stopped")
    remote = None
    if nc_panel_cache["nodes_ok"] and time.time()-nc_panel_cache["stamp"]<=150:
        remote = remote_summary(select_remote(nc_panel_cache["nodes"], config["rw_ref"], config["name"], config["ip"]))
        if remote and remote["disabled"] is not True and remote["connected"] is False:
            failures.append("Remnawave: нода не подключена")
        if remote and remote["disabled"] is True:
            failures.append("Remnawave: нода отключена")
    probe_rows=(await db.execute(text("SELECT kind,stamp,payload FROM nc_health_probe WHERE node=:n"),{"n":node})).all()
    probes={}
    for kind, stamp, payload in probe_rows:
        probe=json.loads(payload)
        probe.update(stamp=stamp, fresh=time.time()-stamp<=180)
        probes[kind]=probe
        if not probe["fresh"]:
            issues.append("Нет свежей проверки VPN" if kind=="vpn" else "Нет свежей проверки интернета VPS")
        elif probe["ok"] is False:
            failures.append("Тест через VPN не прошёл" if kind=="vpn" else "VPS не выходит в интернет")
        if kind=="egress" and probe["fresh"] and data and probe.get("load1") is not None and probe["load1"]>=2*data["cores"]:
            issues.append("Высокая очередь процессов (load ≥ 2 на ядро)")
    if config["probe_required"] and "vpn" not in probes:
        issues.append("Проверка VPN ещё не поступила")
    usage=(await db.execute(text("SELECT month,bytes,incomplete FROM nc_health_usage WHERE node=:n"),{"n":node})).first()
    quota={"limit_tb":config["quota_tb"],"used_bytes":usage[1] if usage and usage[0]==month_key() else None,"month":month_key(),"incomplete":bool(usage[2]) if usage and usage[0]==month_key() else True}
    issue=limit_issue(quota["used_bytes"], config["quota_tb"]*TB)
    if issue: issues.append(issue)
    issues=failures+issues
    state="stale" if age is not None and age>180 else "warning" if issues else "waiting" if not row else "online"
    return {"state":state,"sample":data,"stamp":row[0] if row else None,"issues":issues,"failures":failures,"remote":remote,"probes":probes,"quota":quota,"rw_ref":config["rw_ref"],"quota_tb":config["quota_tb"],"probe_required":bool(config["probe_required"]),"public_name":config["public_name"]}

@app.get("/api/admin/monitoring")
async def nc_monitor_view(node: int = 1):
    async with async_session() as db:
        result=await nc_monitor_snapshot(db,node)
        cutoff=int(time.time())-86400
        rows=(await db.execute(text("SELECT stamp/300*300 AS stamp, AVG(cpu) AS cpu, AVG(ram) AS ram, AVG(rx) AS rx, AVG(tx) AS tx FROM nc_node_history WHERE node=:n AND stamp>=:cut GROUP BY stamp/300 ORDER BY stamp/300"), {"cut":cutoff,"n":node})).all()
        result["panel"]=nc_panel_status()
        result["alerts_configured"]=bool(nc_group_destination("ALERT"))
        result["history"]=[dict(r._mapping) for r in rows]
        stats=(await db.execute(text("SELECT COUNT(*) AS count, AVG(cpu) AS cpu_avg, MAX(cpu) AS cpu_max, AVG(ram) AS ram_avg, MAX(ram) AS ram_max, AVG(rx) AS rx_avg, MAX(rx) AS rx_max, AVG(tx) AS tx_avg, MAX(tx) AS tx_max FROM nc_node_history WHERE node=:n AND stamp>=:cut"), {"cut":cutoff,"n":node})).first()
        result["stats"]=dict(stats._mapping)
        result["events"]=[dict(r._mapping) for r in (await db.execute(text("SELECT stamp,state FROM nc_node_events WHERE node=:n ORDER BY id DESC LIMIT 30"), {"n":node})).all()]
    return result

async def nc_monitor_check():
    await nc_refresh_panel()
    await nc_health_transition(0, "Remnawave / API", [] if nc_panel_cache["nodes_ok"] and nc_panel_cache["stats_ok"] else ["Нет данных от API Remnawave (панель, сеть или авторизация)"])
    async with async_session() as db:
        nodes=(await db.execute(text("SELECT id,name FROM nc_nodes WHERE mode='active'"))).all()
        await db.execute(text("DELETE FROM nc_node_history WHERE stamp<:cut"),{"cut":int(time.time())-7*86400})
        await db.commit()
    for node,name in nodes:
        try:
            async with async_session() as db:
                snap=await nc_monitor_snapshot(db,node)
            await nc_update_public_status(node, snap)
            if snap["state"]!="waiting" or snap["issues"]:
                await nc_health_transition(node,name,snap["issues"], allow_recovery=(snap["remote"] is not None and snap["remote"]["connected"] is True) or (not snap["rw_ref"] and nc_panel_cache["nodes_ok"]))
        except Exception as exc:
            print("NC monitoring node", node, type(exc).__name__, flush=True)

@app.get("/api/admin/monitoring/nodes")
async def nc_nodes_view():
    async with async_session() as db:
        rows=(await db.execute(text("SELECT id,name,country,flag,ip,mode FROM nc_nodes ORDER BY id"))).all()
        result=[]
        for row in rows:
            d=dict(row._mapping); snap=await nc_monitor_snapshot(db,d["id"])
            d.update(snap); result.append(d)
        return {"nodes":result,"panel":nc_panel_status(),"alerts_configured":bool(nc_group_destination("ALERT"))}

class NCNodeEdit(BaseModel):
    id: int = 0
    name: str
    country: str
    flag: str = "🌐"
    ip: str = ""
    mode: str = "active"
    rotate: bool = False
    rw_ref: str = ""
    public_name: str = ""
    quota_tb: float = 0
    quota_used_tb: float | None = None
    probe_required: bool = False

@app.post("/api/admin/monitoring/nodes")
async def nc_nodes_edit(data: NCNodeEdit, request: Request):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    if not (1<=len(data.name.strip())<=60 and 1<=len(data.country.strip())<=60 and len(data.flag)<=16 and len(data.ip)<=64 and data.mode in ("active","maintenance","disabled")):
        raise HTTPException(400,"Некорректные настройки")
    if len(data.rw_ref)>150 or len(data.public_name)>150 or not math.isfinite(data.quota_tb) or not 0<=data.quota_tb<=10000 or (data.quota_used_tb is not None and (not math.isfinite(data.quota_used_tb) or not 0<=data.quota_used_tb<=100000)):
        raise HTTPException(400,"Некорректный лимит трафика или имя ноды")
    if data.ip:
        import ipaddress
        try: ipaddress.ip_address(data.ip)
        except ValueError: raise HTTPException(400,"Некорректный IP")
    key=secrets.token_hex(32) if not data.id or data.rotate else None
    args={"n":data.id,"name":data.name.strip(),"country":data.country.strip(),"flag":data.flag,"ip":data.ip,"mode":data.mode,"digest":hashlib.sha256(key.encode()).hexdigest() if key else None}
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        if data.id:
            r=await db.execute(text("UPDATE nc_nodes SET name=:name,country=:country,flag=:flag,ip=:ip,mode=:mode,digest=COALESCE(:digest,digest) WHERE id=:n"),args)
            if not r.rowcount: raise HTTPException(404,"Сервер не найден")
        else:
            r=await db.execute(text("INSERT INTO nc_nodes(name,country,flag,ip,mode,digest) VALUES (:name,:country,:flag,:ip,:mode,:digest)"),args)
        node_id=data.id or r.lastrowid
        await db.execute(text("INSERT INTO nc_health_config(node,rw_ref,quota_tb,probe_required,public_name) VALUES (:n,:r,:q,:p,:pub) ON CONFLICT(node) DO UPDATE SET rw_ref=excluded.rw_ref,quota_tb=excluded.quota_tb,probe_required=excluded.probe_required,public_name=excluded.public_name"),{"n":node_id,"r":data.rw_ref.strip(),"q":data.quota_tb,"p":int(data.probe_required),"pub":data.public_name.strip()})
        if data.quota_used_tb is not None:
            await db.execute(text("INSERT INTO nc_health_usage VALUES (:n,:m,:b,0) ON CONFLICT(node) DO UPDATE SET month=excluded.month,bytes=excluded.bytes,incomplete=0"),{"n":node_id,"m":month_key(),"b":round(data.quota_used_tb*TB)})
        await db.commit()
    return {"ok":True,"key":key}

# Stage 18.5: group delivery, panel statistics and authenticated optional probes.
nc_panel_cache = {"stamp":0, "nodes_ok":False, "stats_ok":False, "nodes":[], "unique_online":None, "total_online":None}

def nc_group_destination(kind):
    raw = os.getenv(f"NC_{kind}_CHAT_ID", "").strip()
    if not re.fullmatch(r"-[1-9]\d{0,15}", raw):
        return None  # Deliberately never fall back to a personal chat.
    dest={"chat_id":int(raw)}
    topic=os.getenv(f"NC_{kind}_TOPIC_ID", "").strip()
    if topic:
        if not re.fullmatch(r"[1-9]\d{0,9}", topic): return None
        dest["message_thread_id"]=int(topic)
    return dest

async def nc_send_group(kind, message):
    token=os.getenv("BOT_TOKEN")
    destination=nc_group_destination(kind)
    if not token or not destination:
        print("NC group not configured:",kind,flush=True)
        return False
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
            async with session.post(f"https://api.telegram.org/bot{token}/sendMessage",json={**destination,"text":message[:4000]}) as response:
                result=await response.json(content_type=None)
                if response.status==200 and result.get("ok") is True: return True
                print("NC group delivery HTTP",kind,response.status,flush=True)
    except Exception as exc:
        print("NC group delivery:",kind,type(exc).__name__,flush=True)
    return False

@app.post("/api/admin/monitoring/test-groups")
async def nc_test_groups(request: Request):
    if not is_owner(request.state.identity["id"]):
        raise HTTPException(403,"Только владелец")
    alerts, backups=await asyncio.gather(nc_send_group("ALERT","✅ NC VPN | Тест группы аварийных уведомлений."),nc_send_group("BACKUP","✅ NC VPN | Тест группы резервных копий. Архивы будут зашифрованы."))
    return {"ok":alerts and backups,"alerts":alerts,"backups":backups}

async def nc_refresh_panel():
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as session:
        nodes,stats=await asyncio.gather(rw_call(session,"GET","/api/nodes"),rw_call(session,"GET","/api/system/stats"),return_exceptions=True)
    fresh={"stamp":int(time.time()),"nodes_ok":False,"stats_ok":False,"nodes":[],"unique_online":None,"total_online":None}
    try:
        rows=remna_nodes(nodes)
        fresh.update(nodes_ok=True,nodes=rows)
    except Exception:
        print("NC Remnawave nodes unavailable",flush=True)
    if isinstance(stats,dict):
        online=stats.get("onlineStats")
        totals=stats.get("nodes")
        unique=nonnegative_int(online.get("onlineNow")) if isinstance(online,dict) else None
        total=nonnegative_int(totals.get("totalOnline")) if isinstance(totals,dict) else None
        fresh.update(stats_ok=unique is not None,unique_online=unique,total_online=total)
    if not fresh["stats_ok"]: print("NC Remnawave stats unavailable",flush=True)
    nc_panel_cache.update(fresh)

def nc_panel_status():
    fresh=time.time()-nc_panel_cache["stamp"]<=150
    return {"stamp":nc_panel_cache["stamp"] or None,"nodes_ok":fresh and nc_panel_cache["nodes_ok"],"stats_ok":fresh and nc_panel_cache["stats_ok"],"unique_online":nc_panel_cache["unique_online"] if fresh else None,"total_online":nc_panel_cache["total_online"] if fresh else None}

async def nc_health_transition(node, name, issues, allow_recovery=True):
    # A two-check debounce, persisted across process restarts. Do not mark an
    # alert as delivered before Telegram acknowledges it. Re-alert every 6h.
    state="; ".join(sorted(set(issues))) or "OK"
    now=int(time.time())
    async with async_session() as db:
        row=(await db.execute(text("SELECT candidate,count,delivered,sent_at FROM nc_health_alert WHERE node=:n"),{"n":node})).first()
        if state=="OK" and not allow_recovery and row and row[2] not in (None,"OK"): return
        count=min(2,row[1]+1) if row and row[0]==state else 1
        delivered=row[2] if row else None
        sent_at=row[3] if row else 0
        await db.execute(text("INSERT INTO nc_health_alert VALUES (:n,:s,:c,:d,:t) ON CONFLICT(node) DO UPDATE SET candidate=excluded.candidate,count=excluded.count"),{"n":node,"s":state,"c":count,"d":delivered,"t":sent_at})
        await db.commit()
    if count<2: return
    if state==delivered and (state=="OK" or now-sent_at<21600): return
    initial_ok=delivered is None and state=="OK"
    if not initial_ok:
        heading="🟢 NC VPN | Восстановлено" if state=="OK" else "🔴 NC VPN | Требует внимания"
        note="Проверки снова в норме." if state=="OK" else "\n".join("• "+item for item in sorted(set(issues)))
        stamp=datetime.now(ZoneInfo("Europe/Moscow")).strftime("%d.%m.%Y %H:%M МСК")
        msg=f"{heading}\n\n{name}\n{note}\n\n{stamp}"
        if not await nc_send_group("ALERT",msg): return
    async with async_session() as db:
        await db.execute(text("UPDATE nc_health_alert SET delivered=:s,sent_at=:t WHERE node=:n"),{"n":node,"s":state,"t":now})
        if delivered!=state:
            await db.execute(text("INSERT INTO nc_node_events(node,stamp,state) VALUES (:n,:t,:s)"),{"n":node,"t":now,"s":state})
            await db.execute(text("DELETE FROM nc_node_events WHERE node=:n AND id NOT IN (SELECT id FROM nc_node_events WHERE node=:n ORDER BY id DESC LIMIT 1000)"),{"n":node})
        await db.commit()

class NCProbeSample(BaseModel):
    kind: str
    ok: bool
    load1: float | None = None

@app.post("/monitor/probe")
async def nc_probe_ingest(sample: NCProbeSample, request: Request):
    node=await nc_monitor_auth(request)
    if sample.kind not in ("egress","vpn") or (sample.load1 is not None and (not math.isfinite(sample.load1) or not 0<=sample.load1<=100000)):
        raise HTTPException(400,"Invalid probe")
    payload=sample.model_dump()
    async with async_session() as db:
        await db.execute(text("INSERT INTO nc_health_probe VALUES (:n,:k,:t,:p) ON CONFLICT(node,kind) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload"),{"n":node,"k":sample.kind,"t":int(time.time()),"p":json.dumps(payload)})
        await db.commit()
    return {"ok":True}

async def nc_update_public_status(node, snap):
    # Automatic label only for a confirmed outage (not CPU/traffic estimates,
    # missing telemetry, or an inaccessible management API).
    remote=snap.get("remote")
    probes=snap.get("probes",{})
    failed=bool(remote and (remote["disabled"] is True or remote["connected"] is False)) or any(p["fresh"] and not p["ok"] for p in probes.values())
    unknown=any(not p["fresh"] for p in probes.values()) or (snap["probe_required"] and "vpn" not in probes)
    healthy=not unknown and ((remote and remote["connected"] is True and remote["disabled"] is not True) or (probes.get("vpn",{}).get("fresh") and probes["vpn"]["ok"]))
    candidate="failed" if failed else "healthy" if healthy else "unknown"
    async with async_session() as db:
        row=(await db.execute(text("SELECT candidate,count,maintenance FROM nc_health_public WHERE node=:n"),{"n":node})).first()
        count=min(2,row[1]+1) if row and row[0]==candidate else 1
        maintenance=int(row[2]) if row else 0
        if count>=2 and candidate!="unknown":
            maintenance=int(candidate=="failed")
        await db.execute(text("INSERT INTO nc_health_public VALUES (:n,:c,:k,:m) ON CONFLICT(node) DO UPDATE SET candidate=excluded.candidate,count=excluded.count,maintenance=excluded.maintenance"),{"n":node,"c":candidate,"k":count,"m":maintenance})
        await db.commit()

# Owner-only accounting entry for a payment verified outside the app.
# Never created by the public payment endpoint. Unique receipt protects against retries.
class NcPayTopup(BaseModel):
    tg_id: int
    amount: float
    reference: str
    confirmed: bool

@app.post("/api/admin/pay_topup")
async def nc_pay_topup(data: NcPayTopup, request: Request, db: AsyncSession = Depends(get_db)):
    actor=request.state.identity["id"]
    if not is_owner(actor): raise HTTPException(403,"Только владелец")
    from decimal import Decimal
    if not data.confirmed or not math.isfinite(data.amount) or not 0<data.amount<=1000000:
        raise HTTPException(400,"Подтвердите получение оплаты и укажите сумму")
    value=Decimal(str(data.amount))
    if value*100!=(value*100).to_integral_value():
        raise HTTPException(400,"Не более двух знаков после запятой")
    cents=int(value*100)
    reference=data.reference.strip().casefold()
    if not 1<=len(reference)<=150 or any(ord(c)<32 for c in reference):
        raise HTTPException(400,"Введите уникальный номер платежа или чека")
    await db.execute(text("BEGIN IMMEDIATE"))
    u=await db.get(User,data.tg_id)
    if not u: raise HTTPException(404,"Пользователь не найден")
    old=(await db.execute(text("SELECT target,cents FROM nc_pay_manual WHERE reference=:r"),{"r":reference})).first()
    if old:
        if old[0]!=u.id or old[1]!=cents:
            raise HTTPException(409,"Этот номер платежа уже учтён с другими данными")
        await db.commit()
        return {"ok":True,"duplicate":True,"balance":u.balance}
    u.balance=round(u.balance+cents/100,2)
    db.add(Transaction(user_id=u.id,amount=cents/100,type="payment_manual"))
    await db.execute(text("INSERT INTO nc_pay_manual(reference,target,cents,actor) VALUES (:r,:u,:c,:a)"),{"r":reference,"u":u.id,"c":cents,"a":actor})
    await db.execute(text("INSERT INTO nc_admin_audit(actor,action,details) VALUES (:a,'manual_pay_completed',:d)"),{"a":actor,"d":json.dumps({"tg_id":u.id,"amount":cents/100,"reference":reference},ensure_ascii=False)})
    await db.commit()
    return {"ok":True,"duplicate":False,"balance":u.balance}


class NcMessageRequest(BaseModel):
    target_id: int | None = None
    title: str
    body: str
    request_id: str
    confirmed: bool

@app.get("/api/admin/messages")
async def nc_message_list(request: Request, db: AsyncSession = Depends(get_db)):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    rows=(await db.execute(text("SELECT m.id,m.title,m.target,m.created,COUNT(t.uid) AS total,SUM(CASE WHEN t.state='sent' THEN 1 ELSE 0 END) AS sent,SUM(CASE WHEN t.state IN ('queued','sending') THEN 1 ELSE 0 END) AS pending,SUM(CASE WHEN t.state='failed' THEN 1 ELSE 0 END) AS failed,SUM(CASE WHEN t.state='unknown' THEN 1 ELSE 0 END) AS unknown,SUM(CASE WHEN t.state='cancelled' THEN 1 ELSE 0 END) AS cancelled FROM nc_messages m LEFT JOIN nc_message_targets t ON m.id=t.job GROUP BY m.id ORDER BY m.created DESC,m.rowid DESC LIMIT 20"))).mappings().all()
    total=await db.scalar(select(func.count(User.id)).where(User.is_blocked==False))
    return {"ok":True,"eligible":total or 0,"jobs":[dict(r) for r in rows]}

@app.post("/api/admin/messages")
async def nc_message_create(data: NcMessageRequest, request: Request, db: AsyncSession = Depends(get_db)):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    title=data.title.strip(); body=data.body.strip()
    if not data.confirmed or not 1<=len(title)<=100 or not 1<=len(body)<=3000 or not re.fullmatch(r"[a-f0-9]{32}",data.request_id):
        raise HTTPException(400,"Введите заголовок, текст и подтвердите отправку")
    if not os.getenv("BOT_TOKEN"): raise HTTPException(503,"BOT_TOKEN не настроен")
    await db.execute(text("BEGIN IMMEDIATE"))
    old=(await db.execute(text("SELECT target,title,body FROM nc_messages WHERE id=:i"),{"i":data.request_id})).first()
    if old:
        if tuple(old)!=(data.target_id,title,body): raise HTTPException(409,"Запрос уже использован для другого сообщения")
        await db.commit()
        return {"ok":True,"job":data.request_id,"duplicate":True}
    active=(await db.execute(text("SELECT 1 FROM nc_message_targets WHERE state IN ('queued','sending') LIMIT 1"))).first()
    if active: raise HTTPException(409,"Дождитесь окончания предыдущей рассылки или отмените её")
    if data.target_id is None:
        ids=(await db.execute(select(User.id).where(User.is_blocked==False))).scalars().all()
    else:
        u=await db.get(User,data.target_id)
        if not u: raise HTTPException(404,"Пользователь не найден")
        ids=[u.id]
    if not ids: raise HTTPException(400,"Нет получателей")
    await db.execute(text("INSERT INTO nc_messages(id,target,title,body,actor) VALUES (:i,:t,:h,:b,:a)"),{"i":data.request_id,"t":data.target_id,"h":title,"b":body,"a":request.state.identity["id"]})
    await db.execute(text("INSERT INTO nc_message_targets(job,uid) VALUES (:i,:u)"),[{"i":data.request_id,"u":uid} for uid in ids])
    await db.execute(text("INSERT INTO nc_admin_audit(actor,action,details) VALUES (:a,'message_queued',:d)"),{"a":request.state.identity["id"],"d":json.dumps({"job":data.request_id,"target":data.target_id,"recipients":len(ids)})})
    await db.commit()
    return {"ok":True,"job":data.request_id,"total":len(ids)}

@app.post("/api/admin/messages/{job}/cancel")
async def nc_message_cancel(job: str, request: Request, db: AsyncSession = Depends(get_db)):
    if not is_owner(request.state.identity["id"]): raise HTTPException(403,"Только владелец")
    await db.execute(text("BEGIN IMMEDIATE"))
    result=await db.execute(text("UPDATE nc_message_targets SET state='cancelled' WHERE job=:i AND state='queued'"),{"i":job})
    await db.commit()
    return {"ok":True,"cancelled":result.rowcount}

async def nc_send_notice(client,token,uid,title,body):
    import html
    payload={"chat_id":uid,"text":"<b>NC VPN · "+html.escape(title)+"</b>\n\n"+html.escape(body),"parse_mode":"HTML","link_preview_options":{"is_disabled":True}}
    try:
        async with client.post(f"https://api.telegram.org/bot{token}/sendMessage",json=payload) as r:
            try: result=await r.json(content_type=None)
            except Exception: return ("unknown","Неизвестный ответ Telegram",0)
            if r.status==200 and result.get("ok") is True: return ("sent",None,0)
            if r.status==429:
                try: delay=max(1,int(result.get("parameters",{}).get("retry_after",10)))
                except (TypeError,ValueError): delay=10
                return ("queued","Telegram rate limit",delay)
            if 400<=r.status<500: return ("failed",f"Telegram HTTP {r.status}",0)
            return ("unknown",f"Telegram HTTP {r.status}",0)
    except Exception:
        # A timeout may happen after delivery; don't blindly repeat.
        return ("unknown","Нет подтверждения доставки",0)

async def nc_message_worker():
    token=os.getenv("BOT_TOKEN")
    if not token: return
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8)) as client:
        for _ in range(10):
            async with async_session() as db:
                await db.execute(text("BEGIN IMMEDIATE"))
                row=(await db.execute(text("SELECT m.id,t.uid,m.title,m.body FROM nc_messages m JOIN nc_message_targets t ON t.job=m.id WHERE t.state='queued' AND m.retry_at<=:now ORDER BY m.created,m.rowid,t.uid LIMIT 1"),{"now":int(time.time())})).first()
                if not row:
                    await db.commit()
                    break
                job,uid,title,body=row
                await db.execute(text("UPDATE nc_message_targets SET state='sending' WHERE job=:i AND uid=:u"),{"i":job,"u":uid})
                await db.commit()
            state,error,delay=await nc_send_notice(client,token,uid,title,body)
            async with async_session() as db:
                await db.execute(text("BEGIN IMMEDIATE"))
                await db.execute(text("UPDATE nc_message_targets SET state=:s,error=:e WHERE job=:i AND uid=:u AND state='sending'"),{"s":state,"e":error,"i":job,"u":uid})
                if delay:
                    await db.execute(text("UPDATE nc_messages SET retry_at=:t WHERE id=:i"),{"t":int(time.time())+delay,"i":job})
                await db.commit()
            if delay: break
            await asyncio.sleep(.2)

# NC Game: free, non-transferable DEMO COIN and simulated tickets, no cash or service value.
NC_GAME_KEYS=("Lose","2","3","7","NC Step","Fast Pig","Deadly Doors","NC Round")
NC_GAME_DEFAULT={"public":False,"price":15,"items":[
    {"key":k,"count":c,"multiplier":m,"color":co} for k,c,m,co in zip(NC_GAME_KEYS,
      (21,13,7,4,2,2,1,1),(0,2,3,7,0,0,0,0),
      ("#2c3548","#346fb5","#338b8f","#b88039","#8762ba","#b45d83","#46816a","#d6ae5d"))]}
NC_GAME_RNG=secrets.SystemRandom()
def nc_game_items(config):
    total=sum(i["count"] for i in config["items"])
    return [{**i,"chance":i["count"]/total*100} for i in config["items"]]
def nc_game_pick(config,randbelow=secrets.randbelow):
    point=randbelow(sum(i["count"] for i in config["items"]))
    for i in config["items"]:
        if point<i["count"]:return i,point
        point-=i["count"]
    raise RuntimeError("Invalid wheel")
class NcGameSector(BaseModel):
    key:str
    count:int
    multiplier:int
    color:str
class NcGameSettings(BaseModel):
    revision:int
    public:bool
    price:int
    items:list[NcGameSector]
class NcGameAction(BaseModel):
    action:str
    request_id:str
    revision:int=0
    round_id:str=""
    level:int=0
    stage:int=0
    choice:int=-1

def nc_game_validate(data):
    if not 1<=data.price<=100000 or len(data.items)!=8 or tuple(i.key for i in data.items)!=NC_GAME_KEYS:
        raise HTTPException(400,"Некорректная цена или категории")
    if any(not 1<=i.count<=80 or not re.fullmatch(r"#[a-fA-F0-9]{6}",i.color) or not 0<=i.multiplier<=100 or (i.multiplier>0)!=(i.key in ("2","3","7")) for i in data.items):
        raise HTTPException(400,"Проверьте количество, цвет и множитель")
    if sum(i.count for i in data.items)>100:raise HTTPException(400,"Не более 100 секторов")
    return {"public":data.public,"price":data.price,"items":[i.model_dump() for i in data.items]}

async def nc_game_config(db):
    row=(await db.execute(text("SELECT revision,content FROM nc_game_config WHERE id=1"))).first()
    if not row:raise HTTPException(503,"Демо не настроено")
    return row[0],json.loads(row[1])

async def nc_game_active(db,uid):
    row=(await db.execute(text("SELECT * FROM nc_game_rounds WHERE uid=:u AND status<>'settled'"),{"u":uid})).mappings().first()
    return dict(row) if row else None

def nc_game_public(row):
    if not row:return None
    return {"round_id":row["id"],"kind":row["kind"],"price":row["price"],"stage":row["stage"],"status":row["status"],"prize":row["prize"],"level":row["level"],"deadline":row["deadline"],"reveal":json.loads(row["reveal"]),"paid":row["paid"]}

async def nc_game_state(db,uid,rev,config,owner):
    a=(await db.execute(text("SELECT coins,grant_day FROM nc_game_wallet WHERE uid=:u"),{"u":uid})).first()
    tickets=(await db.execute(text("SELECT COUNT(*) FROM nc_game_tickets WHERE uid=:u"),{"u":uid})).scalar()
    first=(await db.execute(text("SELECT price FROM nc_game_tickets WHERE uid=:u ORDER BY id LIMIT 1"),{"u":uid})).first()
    active=await nc_game_active(db,uid)
    last=(await db.execute(text("SELECT * FROM nc_game_rounds WHERE uid=:u ORDER BY created DESC,rowid DESC LIMIT 1"),{"u":uid})).mappings().first()
    day=datetime.now(ZoneInfo("Europe/Moscow")).date().isoformat()
    return {"ok":True,"demo":True,"available":bool(config["public"] or owner),"revision":rev,"price":config["price"],"items":nc_game_items(config),
        "coins":a[0] if a else 0,"tickets":tickets,"ticket_price":first[0] if first else None,"can_grant":not a or a[1]!=day,
        "active":nc_game_public(active),"pending":nc_game_public(active) if active and active["status"]=="pending" else None,
        "last":nc_game_public(last),"server_time":int(time.time())}

def nc_game_dice_duel(price,randbelow=secrets.randbelow):
    player=[randbelow(6)+1 for _ in range(3)]
    chapa=[randbelow(6)+1 for _ in range(3)]
    a,b=sum(player),sum(chapa)
    if a>b: winner="player";mult=a+b/2
    elif a<b: winner="chapa";mult=(a+b)/2
    else: winner="tie";mult=a
    # Half coins are exactly representable and remain isolated demo points.
    prize=price*mult
    return {"player_dice":player,"chapa_dice":chapa,"player_sum":a,"chapa_sum":b,"winner":winner,"multiplier":mult},prize

def nc_game_secret(kind,stage=1):
    if kind=="NC Step":return {"values":[NC_GAME_RNG.choice((1,2,5,7,14)) for _ in range(3)]}
    if kind=="Fast Pig":return {"values":NC_GAME_RNG.sample([3,5,10,15,20],4),"order":NC_GAME_RNG.sample(list(range(4)),4)}
    if kind=="Deadly Doors":return {"values":NC_GAME_RNG.sample([2,3,4,5] if stage==1 else [0,10,15,20],3)}
    raise RuntimeError("Unknown bonus")

async def nc_game_choose(db,row,choice,now):
    if row["status"]!="choice":raise HTTPException(409,"Этап уже завершён")
    secret=json.loads(row["secret"]);previous=json.loads(row["reveal"]);values=secret["values"]
    auto=now>=row["deadline"]
    if auto:choice=secrets.randbelow(len(values))
    elif not 0<=choice<len(values):raise HTTPException(400,"Выберите доступный вариант")
    value=values[choice];kind=row["kind"];stage=row["stage"]
    reveal={"stage":stage,"values":values,"choice":choice,"auto":auto}
    if kind=="Fast Pig":
        order=secret["order"];reveal["order"]=order
        multiplier=value*(2 if order[0]==choice else 1)
    elif kind=="Deadly Doors" and stage==1:
        reveal["first"]=value
        new_secret=nc_game_secret(kind,2)
        await db.execute(text("UPDATE nc_game_rounds SET status='ready',stage=2,secret=:s,reveal=:r,deadline=0 WHERE id=:i"),
            {"s":json.dumps(new_secret),"r":json.dumps(reveal),"i":row["id"]})
        return reveal
    elif kind=="Deadly Doors":
        first=previous["first"];reveal["first"]=first
        multiplier=first+value  # zero (cross) preserves first multiplier
    else:multiplier=value
    reveal["multiplier"]=multiplier
    await db.execute(text("UPDATE nc_game_rounds SET status='pending',prize=:p,reveal=:r,secret='{}',deadline=0 WHERE id=:i"),
        {"p":multiplier*row["price"],"r":json.dumps(reveal),"i":row["id"]})
    return reveal

async def nc_game_expire():
    # Finish abandoned choices fairly, without charging anything or touching paid balances.
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        now=int(time.time())
        rows=(await db.execute(text("SELECT * FROM nc_game_rounds WHERE status='choice' AND deadline<=:t ORDER BY deadline LIMIT 100"),{"t":now})).mappings().all()
        for row in rows:await nc_game_choose(db,dict(row),-1,now)
        await db.commit()

@app.get("/api/demo_luck")
async def nc_game_status(request:Request,db:AsyncSession=Depends(get_db)):
    uid=request.state.identity["id"]
    await db.execute(text("BEGIN IMMEDIATE"))
    u=await db.get(User,uid)
    if not u or u.is_blocked:raise HTTPException(403,"Аккаунт недоступен")
    active=await nc_game_active(db,uid);now=int(time.time())
    if active and active["status"]=="choice" and active["deadline"]<=now:await nc_game_choose(db,active,-1,now)
    rev,config=await nc_game_config(db)
    out=await nc_game_state(db,uid,rev,config,is_owner(uid));await db.commit();return out

@app.get("/api/admin/demo_luck")
async def nc_game_admin_get(request:Request,db:AsyncSession=Depends(get_db)):
    if not is_owner(request.state.identity["id"]):raise HTTPException(403,"Только владелец")
    rev,config=await nc_game_config(db)
    return {"ok":True,"revision":rev,**config,"items":nc_game_items(config)}

@app.post("/api/admin/demo_luck")
async def nc_game_admin_save(data:NcGameSettings,request:Request,db:AsyncSession=Depends(get_db)):
    if not is_owner(request.state.identity["id"]):raise HTTPException(403,"Только владелец")
    config=nc_game_validate(data)
    await db.execute(text("BEGIN IMMEDIATE"))
    rev,_=await nc_game_config(db)
    if rev!=data.revision:raise HTTPException(409,"Обновите редактор: настройки изменились")
    await db.execute(text("UPDATE nc_game_config SET revision=revision+1,content=:c WHERE id=1"),{"c":json.dumps(config,ensure_ascii=False)})
    await db.commit()
    return {"ok":True,"revision":rev+1}

@app.get("/api/admin/demo_luck/stats")
async def nc_game_stats(request:Request,db:AsyncSession=Depends(get_db)):
    if not is_owner(request.state.identity["id"]):raise HTTPException(403,"Только владелец")
    row=(await db.execute(text("""SELECT COUNT(*) AS spins,COUNT(DISTINCT uid) AS players,
        COALESCE(SUM(CASE WHEN status='settled' THEN price ELSE 0 END),0) AS spent,
        COALESCE(SUM(CASE WHEN status='settled' THEN paid ELSE 0 END),0) AS won,
        COALESCE(SUM(CASE WHEN status='settled' AND paid=0 THEN price ELSE 0 END),0) AS lost_stakes,
        COALESCE(SUM(CASE WHEN status='settled' AND paid=0 THEN 1 ELSE 0 END),0) AS lost_rounds,
        COALESCE(SUM(CASE WHEN status<>'settled' THEN 1 ELSE 0 END),0) AS unfinished
        FROM nc_game_rounds"""))).mappings().first()
    by=(await db.execute(text("SELECT kind,COUNT(*) AS spins,COALESCE(SUM(CASE WHEN status='settled' THEN paid ELSE 0 END),0) AS paid FROM nc_game_rounds GROUP BY kind ORDER BY kind"))).mappings().all()
    d=dict(row);d["net"]=d["spent"]-d["won"]
    return {"ok":True,"demo":True,**d,"categories":[dict(x) for x in by]}

@app.post("/api/demo_luck/action")
async def nc_game_action(data:NcGameAction,request:Request,db:AsyncSession=Depends(get_db)):
    uid=request.state.identity["id"];action=data.action
    if action not in ("grant","buy","spin","start","choose","claim","upgrade") or not re.fullmatch(r"[a-f0-9]{32}",data.request_id):
        raise HTTPException(400,"Некорректная операция")
    sig=json.dumps([action,data.revision,data.round_id,data.level,data.stage,data.choice],separators=(",",":"))
    await db.execute(text("BEGIN IMMEDIATE"))
    u=await db.get(User,uid)
    if not u or u.is_blocked:raise HTTPException(403,"Аккаунт недоступен")
    owner=is_owner(uid);rev,config=await nc_game_config(db)
    old=(await db.execute(text("SELECT signature,result FROM nc_game_ops WHERE uid=:u AND request_id=:r"),{"u":uid,"r":data.request_id})).first()
    if old:
        if old[0]!=sig:raise HTTPException(409,"Номер операции уже использован")
        out=await nc_game_state(db,uid,rev,config,owner);await db.commit();return {**out,"result":json.loads(old[1]),"duplicate":True}
    if not (config["public"] or owner) and action in ("grant","buy","spin"):raise HTTPException(403,"Демо закрыто")
    if action in ("buy","spin") and data.revision!=rev:raise HTTPException(409,"Условия изменились. Обновите цену и шансы.")
    await db.execute(text("INSERT OR IGNORE INTO nc_game_wallet(uid) VALUES (:u)"),{"u":uid})
    coins,grant_day=(await db.execute(text("SELECT coins,grant_day FROM nc_game_wallet WHERE uid=:u"),{"u":uid})).first()
    active=await nc_game_active(db,uid);now=int(time.time());result={"action":action}
    if action=="grant":
        day=datetime.now(ZoneInfo("Europe/Moscow")).date().isoformat()
        if grant_day==day:raise HTTPException(409,"Бесплатные монеты сегодня уже получены")
        coins+=150;grant_day=day
    elif action=="buy":
        price=config["price"]
        if coins<price:raise HTTPException(400,"Не хватает тестовых NC COIN")
        if (await db.execute(text("SELECT COUNT(*) FROM nc_game_tickets WHERE uid=:u"),{"u":uid})).scalar()>=10000:raise HTTPException(400,"Лимит билетов")
        coins-=price
        await db.execute(text("INSERT INTO nc_game_tickets(uid,price) VALUES (:u,:p)"),{"u":uid,"p":price})
    elif action=="spin":
        if active:raise HTTPException(409,"Сначала завершите предыдущий раунд")
        ticket=(await db.execute(text("SELECT id,price FROM nc_game_tickets WHERE uid=:u ORDER BY id LIMIT 1"),{"u":uid})).first()
        if not ticket:raise HTTPException(400,"Нет тестовых билетов")
        ticket_id,price=ticket
        await db.execute(text("DELETE FROM nc_game_tickets WHERE id=:i AND uid=:u"),{"i":ticket_id,"u":uid})
        item,occurrence=nc_game_pick(config);kind=item["key"];rid=secrets.token_hex(16)
        status="settled" if kind=="Lose" else "pending";prize=price*item["multiplier"];stage=0;secret={};reveal={};deadline=0;paid=0 if status=="settled" else None
        if kind in ("NC Step","Fast Pig","Deadly Doors"):
            status="ready";stage=1;secret=nc_game_secret(kind);deadline=0
        elif kind=="NC Round":
            reveal,prize=nc_game_dice_duel(price)
        await db.execute(text("INSERT INTO nc_game_rounds(id,uid,kind,price,status,stage,prize,secret,reveal,deadline,paid,created) VALUES (:i,:u,:k,:p,:s,:g,:w,:x,:r,:d,:a,:t)"),
            {"i":rid,"u":uid,"k":kind,"p":price,"s":status,"g":stage,"w":prize,"x":json.dumps(secret),"r":json.dumps(reveal),"d":deadline,"a":paid,"t":now})
        result.update({"key":kind,"occurrence":occurrence,"items":nc_game_items(config),"round_id":rid,"prize":prize,"price":price,"reveal":reveal})
    else:
        if not active or active["id"]!=data.round_id:raise HTTPException(409,"Раунд уже изменился")
        if action=="start":
            if active["status"] not in ("ready","choice") or active["stage"]!=data.stage:raise HTTPException(409,"Этап изменился")
            if active["status"]=="ready":await db.execute(text("UPDATE nc_game_rounds SET status='choice',deadline=:d WHERE id=:i"),{"d":now+15,"i":active["id"]})
        elif action=="choose":
            if active["status"]!="choice" or active["stage"]!=data.stage:raise HTTPException(409,"Этап уже завершён. Обновите экран.")
            result["reveal"]=await nc_game_choose(db,active,data.choice,now)
            result["kind"]=active["kind"]
        else:
            if active["status"]!="pending" or active["level"]!=data.level:raise HTTPException(409,"Приз уже изменился")
            prize=active["prize"]
            if action=="claim":
                coins+=prize;result["prize"]=prize
                await db.execute(text("UPDATE nc_game_rounds SET status='settled',paid=:p WHERE id=:i"),{"p":prize,"i":active["id"]})
            else:
                if active["level"]>=10:raise HTTPException(400,"Лимит удвоений")
                won=bool(secrets.randbelow(2));result.update({"won":won,"prize":prize*2 if won else 0})
                if won:await db.execute(text("UPDATE nc_game_rounds SET prize=:p,level=level+1 WHERE id=:i"),{"p":prize*2,"i":active["id"]})
                else:await db.execute(text("UPDATE nc_game_rounds SET status='settled',paid=0,prize=0 WHERE id=:i"),{"i":active["id"]})
    await db.execute(text("UPDATE nc_game_wallet SET coins=:c,grant_day=:d WHERE uid=:u"),{"c":coins,"d":grant_day,"u":uid})
    await db.execute(text("INSERT INTO nc_game_ops VALUES (:u,:r,:s,:v)"),{"u":uid,"r":data.request_id,"s":sig,"v":json.dumps(result,ensure_ascii=False)})
    out=await nc_game_state(db,uid,rev,config,owner);await db.commit()
    return {**out,"result":result,"duplicate":False}
