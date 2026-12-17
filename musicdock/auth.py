"""多用户注册登录与访客隔离鉴权模块。

- 未注册访客：自动分配持久化 Cookie `cloudmusic_guest`（owner_id = `guest:<uuid>`），可直接完整试用工作台。
- 注册/登录用户：使用 HMAC-SHA256 签名 Cookie `cloudmusic_session`（owner_id = `user:<id>`），30 天有效。
- 密码哈希：使用 Python 标准库 `hashlib.scrypt` + 16 字节随机盐，绝不明文落盘。
- 主管理员 `ipan`（初始密码 `159357`）：启动时自动确保存在，可管理并删除其他用户。
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import uuid

from fastapi import Request, Response

SESSION_COOKIE_NAME = "cloudmusic_session"
GUEST_COOKIE_NAME = "cloudmusic_guest"
AUTH_COOKIE_NAME = "musicdock_auth"  # 保留兼容旧环境变量锁屏
COOKIE_MAX_AGE = 60 * 60 * 24 * 30  # 30 天

DEFAULT_ADMIN_USERNAME = "ipan"
DEFAULT_ADMIN_PASSWORD = "159357"

PUBLIC_EXACT_PATHS = {
    "/",
    "/manifest.webmanifest",
    "/sw.js",
    "/apple-touch-icon.png",
    "/api/health",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/register",
    "/api/auth/me",
}

PUBLIC_PREFIXES = ("/static/",)


def _signing_secret(db_secret: str = "") -> bytes:
    env_secret = (os.getenv("CLOUDMUSIC_SECRET") or os.getenv("MUSICDOCK_ACCESS_KEY") or "").strip()
    raw = env_secret or db_secret or "cloudmusic-default-local-signing-key-v2"
    return raw.encode("utf-8")


# ---------- 密码哈希 (scrypt) ----------


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password_hash(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
        return hmac.compare_digest(dk, expected)
    except Exception:
        return False


# ---------- 会话 Cookie 签名 ----------


def sign_user_session(user_id: int, username: str, db_secret: str = "") -> str:
    payload = f"{user_id}:{username}"
    sig = hmac.new(_signing_secret(db_secret), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def parse_user_session(token: str | None, db_secret: str = "") -> tuple[int, str] | None:
    if not token:
        return None
    parts = token.split(":")
    if len(parts) != 3:
        return None
    uid_str, username, sig = parts
    if not uid_str.isdigit() or not username:
        return None
    expected = hmac.new(
        _signing_secret(db_secret),
        f"{uid_str}:{username}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    return int(uid_str), username


def make_guest_id() -> str:
    return uuid.uuid4().hex[:20]


def is_valid_guest_id(raw: str | None) -> bool:
    if not raw or len(raw) < 8 or len(raw) > 40:
        return False
    return all(ch.isalnum() or ch in {"_", "-"} for ch in raw)


def is_https_request(request: Request) -> bool:
    return (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )


def set_session_cookie(response: Response, request: Request, user_id: int, username: str, db_secret: str = "") -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=sign_user_session(user_id, username, db_secret),
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")


def set_guest_cookie(response: Response, request: Request, guest_id: str) -> None:
    response.set_cookie(
        key=GUEST_COOKIE_NAME,
        value=guest_id,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        path="/",
    )


# ---------- 兼容旧 MUSICDOCK_ACCESS_KEY 环境变量（可选） ----------


def access_key() -> str:
    return (os.getenv("MUSICDOCK_ACCESS_KEY") or "").strip()


def auth_enabled() -> bool:
    return bool(access_key())


def expected_token(secret: str | None = None) -> str:
    key = (secret if secret is not None else access_key()).encode("utf-8")
    return hmac.new(key, b"musicdock-iphone-dashboard-v1", hashlib.sha256).hexdigest()


def verify_password(candidate: str) -> bool:
    key = access_key()
    if not key:
        return True
    return hmac.compare_digest(candidate.strip().encode("utf-8"), key.encode("utf-8"))


def verify_cookie(token: str | None) -> bool:
    key = access_key()
    if not key:
        return True
    if not token:
        return False
    return hmac.compare_digest(token.encode("utf-8"), expected_token(key).encode("utf-8"))


def is_public_path(path: str) -> bool:
    if path in PUBLIC_EXACT_PATHS:
        return True
    return any(path.startswith(prefix) for prefix in PUBLIC_PREFIXES)
