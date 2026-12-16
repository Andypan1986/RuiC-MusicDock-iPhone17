"""可选公网访问密码锁（设置环境变量 MUSICDOCK_ACCESS_KEY 后自动启用）。

- 本机使用时留空 MUSICDOCK_ACCESS_KEY：完全免密，行为与原版一致。
- 部署到云端供 iPhone 5G/流量远程使用时：设置 MUSICDOCK_ACCESS_KEY，所有 /api/* 请求均需携带
  HMAC-SHA256 签名的 HttpOnly Cookie（30 天有效），保证 <audio>、SSE、封面图和文件下载全部自动鉴权。
"""

from __future__ import annotations

import hashlib
import hmac
import os

AUTH_COOKIE_NAME = "musicdock_auth"
COOKIE_MAX_AGE = 60 * 60 * 24 * 30  # 30 天

# 未解锁时允许放行的公开路径（保证 PWA 图标、样式和登录页正常渲染）
PUBLIC_EXACT_PATHS = {
    "/",
    "/manifest.webmanifest",
    "/sw.js",
    "/apple-touch-icon.png",
    "/api/health",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/logout",
}

PUBLIC_PREFIXES = (
    "/static/",
)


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
