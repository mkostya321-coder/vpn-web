"""NC VPN — Platega payment checkout. No credentials in source.
All crediting uses independently fetched provider status and an atomic DB transaction.
"""
import asyncio
import hmac
import os
import re
import time
import uuid
from decimal import Decimal, DecimalException
from urllib.parse import urlsplit

import aiohttp
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import text
from database import async_session, User, Transaction

payment_router = APIRouter()
MIN_CENTS, MAX_CENTS = 1000, 1000000
API = "https://app.platega.io"
METHODS = {2, 3, 5, 11, 12, 14}
FINAL_UNPAID = {"CANCELED", "CANCELLED", "EXPIRED", "FAILED"}
REVIEW = {"DISPUTED", "PARTIALLY_REFUNDED", "REFUNDED", "CHARGEBACKED", "CHARGEBACK", "REFUND"}
ORDER_SELECT = "SELECT * FROM nc_payment_orders"
payment_mutex = asyncio.Lock()

def cents_for(value, minimum=MIN_CENTS, maximum=MAX_CENTS):
    try:
        if isinstance(value, bool):
            raise ValueError()
        d = Decimal(str(value))
        if not d.is_finite() or not minimum <= d * 100 <= maximum or d * 100 != (d * 100).to_integral_value():
            raise ValueError()
        return int(d * 100)
    except (DecimalException, ValueError, TypeError):
        raise HTTPException(400, "Введите сумму от 10 до 10 000 ₽, не более двух знаков после запятой")

def https_url(value):
    if not isinstance(value, str) or len(value) > 4000 or any(ord(c)<33 for c in value):
        return False
    try:
        u=urlsplit(value)
        return u.scheme == "https" and bool(u.hostname) and not u.username and not u.password
    except ValueError:
        return False

def provider_id(value):
    try: return str(uuid.UUID(str(value)))
    except (ValueError, TypeError, AttributeError): raise HTTPException(400,"Некорректный ID платежа")

def credentials():
    mid, secret = os.getenv("PLATEGA_MERCHANT_ID", "").strip(), os.getenv("PLATEGA_SECRET", "").strip()
    if not mid or not secret: raise HTTPException(503,"Платежи ещё не подключены")
    return mid, secret

def checkout_config():
    if os.getenv("NC_PAYMENTS_ENABLED") != "1":
        raise HTTPException(503,"Пополнение пока недоступно. Средства не списаны.")
    mid, secret = credentials()
    try: method = int(os.getenv("PLATEGA_PAYMENT_METHOD", ""))
    except ValueError: method = 0
    url = os.getenv("NC_APP_URL", "").strip()
    if method not in METHODS or not https_url(url):
        raise HTTPException(503,"Платежи ещё не настроены")
    return method, url

async def provider_request(method, path, body=None):
    mid, secret = credentials()
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as session:
            async with session.request(method, API+path, json=body,
                    headers={"X-MerchantId":mid,"X-Secret":secret,"Accept":"application/json"},
                    allow_redirects=False) as response:
                if response.status != 200: raise HTTPException(502,"Платёжный сервис временно недоступен")
                result=await response.json(content_type=None)
                if not isinstance(result,dict): raise ValueError()
                return result
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        raise HTTPException(502,"Нет подтверждённого ответа платёжного сервиса")

async def init_payments():
    async with async_session() as db:
        await db.execute(text("""CREATE TABLE IF NOT EXISTS nc_payment_orders (
          id TEXT PRIMARY KEY, uid INTEGER NOT NULL, request_id TEXT NOT NULL,
          cents INTEGER NOT NULL CHECK(cents BETWEEN 1000 AND 1000000),
          provider_id TEXT UNIQUE, url TEXT, status TEXT NOT NULL,
          created INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0,
          credited INTEGER NOT NULL DEFAULT 0, review TEXT NOT NULL DEFAULT '',
          UNIQUE(uid,request_id))"""))
        await db.execute(text("CREATE INDEX IF NOT EXISTS nc_payment_poll ON nc_payment_orders(status,checked)"))
        await db.commit()

class CreatePayment(BaseModel):
    # Decimal avoids accidental fractional kopecks.
    amount: Decimal
    request_id: str

def user_id(request):
    return int(request.state.identity["id"])

def view_order(row, admin=False):
    status = row["status"]
    data={"id":row["id"], "amount":row["cents"]/100, "status":status,
          "credited":bool(row["credited"]), "created":row["created"],
          "url":row["url"] if status=="PENDING" and not row["credited"] and row["created"]>=int(time.time())-900 else None}
    if admin: data.update(uid=row["uid"], provider_id=row["provider_id"], review=row["review"])
    return data

@payment_router.post("/api/payments/create")
async def create_payment(payload: CreatePayment, request: Request):
    amount=cents_for(payload.amount)
    if not re.fullmatch(r"[a-f0-9]{32}",payload.request_id):
        raise HTTPException(400,"Некорректный номер запроса")
    method, return_url=checkout_config()
    uid=user_id(request)
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        user=await db.get(User,uid)
        if not user or user.is_blocked: raise HTTPException(403,"Аккаунт недоступен")
        old=(await db.execute(text(ORDER_SELECT+" WHERE uid=:u AND request_id=:r"),{"u":uid,"r":payload.request_id})).mappings().first()
        if old:
            if old["cents"]!=amount: raise HTTPException(409,"Сумма ранее созданного заказа не совпадает")
            return {"ok":True,"order":view_order(old)}
        recent=(await db.execute(text("SELECT COUNT(*) FROM nc_payment_orders WHERE uid=:u AND created>=:t"),{"u":uid,"t":int(time.time())-60})).scalar()
        if recent>=5: raise HTTPException(429,"Слишком много попыток. Подождите минуту.")
        oid=uuid.uuid4().hex
        await db.execute(text("INSERT INTO nc_payment_orders(id,uid,request_id,cents,status,created) VALUES (:i,:u,:r,:a,'CREATING',:t)"),
            {"i":oid,"u":uid,"r":payload.request_id,"a":amount,"t":int(time.time())})
        await db.commit()
    # Persist the order before the external call. On ambiguous failures never recreate the same request.
    identity=request.state.identity
    data={"paymentMethod":method,"paymentDetails":{"amount":amount/100,"currency":"RUB"},
          "description":"Пополнение баланса NC VPN","return":return_url,"failedUrl":return_url,
          "payload":oid,"metadata":{"userId":str(uid),"user_email":f"{uid}@telegram.org",
                   "userName":str(identity.get("username") or "")[:128]}}
    try:
        reply=await provider_request("POST","/transaction/process",data)
        pid=provider_id(reply.get("transactionId"))
        url=reply.get("redirect")
        if not https_url(url): raise HTTPException(502,"Не получена безопасная ссылка оплаты")
    except HTTPException:
        async with async_session() as db:
            await db.execute(text("UPDATE nc_payment_orders SET status='UNKNOWN', review='Нет подтверждённой ссылки; проверить в кабинете Platega' WHERE id=:i AND provider_id IS NULL"),{"i":oid})
            await db.commit()
        raise HTTPException(502,"Ссылка не получена. Проверьте последние платежи; средства автоматически не зачислены.")
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        row=(await db.execute(text(ORDER_SELECT+" WHERE id=:i"),{"i":oid})).mappings().one()
        if row["provider_id"] and row["provider_id"]!=pid:
            raise HTTPException(409,"Несовпадение ID оплаты")
        await db.execute(text("UPDATE nc_payment_orders SET provider_id=:p,url=:url,status=CASE WHEN status IN ('CREATING','UNKNOWN') THEN 'PENDING' ELSE status END WHERE id=:i"),
            {"p":pid,"url":url,"i":oid})
        row=(await db.execute(text(ORDER_SELECT+" WHERE id=:i"),{"i":oid})).mappings().one()
        await db.commit()
        return {"ok":True,"order":view_order(row)}

async def reconcile_payment(pid):
    """Confirm independently by authenticated GET; don't trust callback or browser amounts."""
    pid=provider_id(pid)
    remote=await provider_request("GET","/transaction/"+pid)
    if provider_id(remote.get("id"))!=pid:
        raise HTTPException(502,"Неверный ID в ответе платежного сервиса")
    oid=remote.get("payload")
    status=str(remote.get("status","")).upper()
    mid,_=credentials()
    remote_mid=remote.get("merchantId") or remote.get("mechantId")
    if remote_mid and str(remote_mid).lower()!=mid.lower():
        raise HTTPException(409,"Платёж другого магазина")
    async with async_session() as db:
        await db.execute(text("BEGIN IMMEDIATE"))
        row=(await db.execute(text(ORDER_SELECT+" WHERE provider_id=:p"),{"p":pid})).mappings().first()
        if not row and isinstance(oid,str) and re.fullmatch(r"[a-f0-9]{32}",oid):
            row=(await db.execute(text(ORDER_SELECT+" WHERE id=:i"),{"i":oid})).mappings().first()
        if not row: raise HTTPException(404,"Неизвестный платёж NC")
        if row["provider_id"] and row["provider_id"]!=pid: raise HTTPException(409,"Несовпадение ID")
        # A conflicting reference or amount is retained for review; never automatically credited.
        details=remote.get("paymentDetails") or {}
        try:
            valid=(isinstance(details,dict) and details.get("currency")=="RUB" and
                   cents_for(details.get("amount"))==row["cents"] and oid==row["id"])
        except HTTPException: valid=False
        now=int(time.time())
        review=""
        if not valid:
            status="REVIEW"; review="Сумма, валюта или привязка заказа не совпадают"
        elif status in REVIEW:
            review="Возврат/спор: проверить в кабинете Platega; автоматического списания нет"
        if status=="CONFIRMED" and not row["credited"]:
            manual=(await db.execute(text("SELECT 1 FROM nc_pay_manual WHERE reference IN (:p,:i)"),{"p":pid,"i":row["id"]})).first()
            user=await db.get(User,row["uid"])
            if manual or user is None:
                status="REVIEW";review="Ручное зачисление или отсутствующий аккаунт; требуется сверка"
            else:
                user.balance=round(user.balance + row["cents"]/100,2)
                db.add(Transaction(user_id=user.id,amount=row["cents"]/100,type="payment_confirmed"))
                await db.execute(text("UPDATE nc_payment_orders SET credited=:t WHERE id=:i"),{"t":now,"i":row["id"]})
        # A stale non-final response must not reverse a successful credit.
        if row["credited"] and status not in REVIEW and not review:
            status="CONFIRMED"
        if not status or len(status)>40: status="REVIEW";review="Неизвестный статус"
        await db.execute(text("UPDATE nc_payment_orders SET provider_id=:p,status=:s,checked=:t,review=:r WHERE id=:i"),
                         {"p":pid,"s":status,"t":now,"r":review,"i":row["id"]})
        row=(await db.execute(text(ORDER_SELECT+" WHERE id=:i"),{"i":row["id"]})).mappings().one()
        await db.commit()
        return view_order(row)

@payment_router.post("/payments/platega/callback")
async def callback(request: Request):
    mid, secret=credentials()
    if not hmac.compare_digest(request.headers.get("X-MerchantId","").encode(),mid.encode()) or not hmac.compare_digest(request.headers.get("X-Secret","").encode(),secret.encode()):
        raise HTTPException(401,"Unauthorized")
    try:
        body=await request.json()
        pid=provider_id(body["id"])
    except (ValueError, KeyError, TypeError):
        raise HTTPException(400,"Invalid callback")
    await reconcile_payment(pid)
    return {"ok":True}

@payment_router.get("/api/payments")
async def payment_history(request: Request):
    async with async_session() as db:
        rows=(await db.execute(text(ORDER_SELECT+" WHERE uid=:u ORDER BY created DESC LIMIT 10"),{"u":user_id(request)})).mappings().all()
        try: checkout_config(); enabled=True
        except HTTPException: enabled=False
        return {"ok":True,"enabled":enabled,"orders":[view_order(row) for row in rows]}

@payment_router.post("/api/payments/{oid}/check")
async def check_payment(oid: str, request: Request):
    async with async_session() as db:
        row=(await db.execute(text(ORDER_SELECT+" WHERE id=:i AND uid=:u"),{"i":oid,"u":user_id(request)})).mappings().first()
        if not row: raise HTTPException(404,"Платёж не найден")
        if not row["provider_id"] or row["checked"]>=int(time.time())-10: return {"ok":True,"order":view_order(row)}
        pid=row["provider_id"]
    return {"ok":True,"order":await reconcile_payment(pid)}

@payment_router.get("/api/admin/payments")
async def admin_payment_history(request: Request):
    # Middleware also requires owner for this exact route.
    try: owner=int(os.getenv("OWNER_ID","0"))
    except ValueError: owner=0
    if not owner or user_id(request)!=owner: raise HTTPException(403,"Только владелец")
    async with async_session() as db:
        rows=(await db.execute(text(ORDER_SELECT+" ORDER BY CASE WHEN review<>'' THEN 0 ELSE 1 END,created DESC LIMIT 50"))).mappings().all()
        return {"ok":True,"orders":[view_order(row,True) for row in rows]}

async def poll_payments():
    try: credentials()
    except HTTPException: return
    if payment_mutex.locked(): return
    async with payment_mutex:
        async with async_session() as db:
            rows=(await db.execute(text("SELECT id,provider_id FROM nc_payment_orders WHERE provider_id IS NOT NULL AND credited=0 AND status IN ('PENDING','CREATING','UNKNOWN') AND checked<:t ORDER BY checked,created LIMIT 20"),{"t":int(time.time())-60})).all()
        for oid,pid in rows:
            try: await reconcile_payment(pid)
            except Exception:
                # Avoid logging secrets / remote data, and don't starve other orders.
                async with async_session() as db:
                    await db.execute(text("UPDATE nc_payment_orders SET checked=:t WHERE id=:i"),{"t":int(time.time()),"i":oid})
                    await db.commit()
