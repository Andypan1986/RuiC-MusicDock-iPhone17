"""FastAPI 应用：多用户注册登录、搜索、歌词、下载队列、曲库、自定义歌单、iTunes 导入、iPhone 文件导出与 PWA 支持。"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .auth import (
    AUTH_COOKIE_NAME,
    COOKIE_MAX_AGE,
    GUEST_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    auth_enabled,
    clear_session_cookie,
    expected_token,
    is_https_request,
    is_public_path,
    is_valid_guest_id,
    make_guest_id,
    parse_user_session,
    set_guest_cookie,
    set_session_cookie,
    verify_cookie,
    verify_password,
)
from .config import APP_CN, APP_NAME, MUSIC_DIR, PORT, ensure_dirs
from .cover import cover_extension, cover_mime, fetch_image
from .download import DownloadManager, sanitize_owner_dir
from .http import make_client
from .itunes import (
    build_export_zip_bytes,
    export_filename,
    get_lan_addresses,
    import_items_to_itunes,
    itunes_status,
    prepare_apple_compatible_audio,
)
from .library import Library
from .lyrics import LyricsService
from .models import Track
from .platform_utils import open_folder, remove_file, reveal_path
from .playlist import fetch_playlist
from .ringtone import (
    create_iphone_ringtone,
    extract_waveform_peaks,
    ffmpeg_path,
    list_ringtones,
    migrate_guest_ringtones,
    resolve_ringtone_file,
    ringtones_dir,
)
from .search import SearchService
from .sources import BY_KEY, get_source, mirrors, source_infos
from .sources.base import SourceError
from .tagging import read_cover, read_duration, read_lyrics
from .textutils import sanitize_filename


def _resolve_web_dir() -> Path:
    """PyInstaller 打包后静态文件在 _MEIPASS/web，源码运行时在项目根目录。"""
    base = getattr(sys, "_MEIPASS", None)
    if base:
        bundled = Path(base) / "web"
        if bundled.is_dir():
            return bundled
    return Path(__file__).resolve().parent.parent / "web"


WEB_DIR = _resolve_web_dir()
_AUDIO_TYPES = {
    "mp3": "audio/mpeg",
    "flac": "audio/flac",
    "m4a": "audio/mp4",
    "m4r": "audio/mp4",
    "mp4": "audio/mp4",
    "ogg": "audio/ogg",
    "wav": "audio/wav",
    "aiff": "audio/aiff",
}


class DownloadRequest(BaseModel):
    items: list[dict[str, Any]] = Field(default_factory=list)
    quality: str = "lossless"
    playlist_id: int | None = None


class PlaylistRequest(BaseModel):
    url: str


class CreatePlaylistRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    cover_style: str = "rose"
    item_ids: list[int] = Field(default_factory=list)


class UpdatePlaylistRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=300)
    cover_style: str | None = None


class PlaylistItemsRequest(BaseModel):
    item_ids: list[int] = Field(default_factory=list)


class FavoriteRequest(BaseModel):
    favorite: bool | None = None


class ITunesImportRequest(BaseModel):
    item_ids: list[int] = Field(default_factory=list)
    playlist_id: int | None = None


class ExportZipRequest(BaseModel):
    item_ids: list[int] = Field(default_factory=list)
    playlist_id: int | None = None
    compat: str = "apple"
    include_lrc: bool = True
    name: str = "CloudMusic-Export"


class RingtoneCreateRequest(BaseModel):
    item_id: int
    start: float = Field(default=0.0, ge=0.0)
    duration: float = Field(default=30.0, ge=1.0, le=40.0)
    fade_in: float = Field(default=1.5, ge=0.0, le=10.0)
    fade_out: float = Field(default=2.0, ge=0.0, le=10.0)
    name: str = Field(default="", max_length=100)


class SettingsUpdate(BaseModel):
    save_dir: str | None = None
    concurrency: int | None = Field(default=None, ge=1, le=4)
    mirror_enabled: bool | None = None
    quality_pref: str | None = None
    itunes_auto_import: bool | None = None
    itunes_dir: str | None = None
    apple_export_compat: str | None = None


class AuthRegisterRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=4, max_length=128)


class AuthLoginRequest(BaseModel):
    username: str | None = Field(default=None, max_length=32)
    password: str = Field(..., min_length=1, max_length=256)


@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_dirs()
    library = Library()
    settings = library.settings()
    mirrors.set_enabled(settings.get("mirror_enabled", "1") == "1")
    search = SearchService()
    lyrics = LyricsService()
    manager = DownloadManager(
        library=library,
        search=search,
        lyrics=lyrics,
        concurrency=int(settings.get("concurrency", "2") or 2),
    )
    await manager.start()
    app.state.library = library
    app.state.search = search
    app.state.lyrics = lyrics
    app.state.manager = manager
    app.state.started_at = time.time()
    try:
        yield
    finally:
        await manager.stop()


def _actor(request: Request) -> dict[str, Any]:
    actor = getattr(request.state, "actor", None)
    if actor is not None:
        return actor
    return {"owner_id": "", "user": None, "is_guest": True, "guest_id": ""}


def _require_admin(request: Request) -> dict[str, Any]:
    actor = _actor(request)
    user = actor.get("user")
    if not user or not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="仅主管理员可执行此操作")
    return user


def create_app() -> FastAPI:
    app = FastAPI(
        title="CloudMusic API",
        description="Apple 风格多用户全平台音乐工作台 · 十二时辰五色液态玻璃、自定义歌单、iTunes 导入与铃声工坊",
        version=__version__,
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def actor_session_middleware(request: Request, call_next):
        """解析当前登录用户或未注册试用访客的身份，确保所有用户数据严格隔离。"""
        path = request.url.path
        if path.startswith("/static/") or not hasattr(request.app.state, "library"):
            return await call_next(request)

        library: Library = request.app.state.library
        db_secret = library.auth_secret()
        user: dict[str, Any] | None = None

        session_token = request.cookies.get(SESSION_COOKIE_NAME)
        parsed = parse_user_session(session_token, db_secret) if session_token else None
        if parsed is not None:
            uid, _uname = parsed
            user = library.get_user(uid)

        raw_guest = request.cookies.get(GUEST_COOKIE_NAME)
        guest_id = raw_guest if is_valid_guest_id(raw_guest) else ""
        new_guest_id = ""

        if user is not None:
            request.state.actor = {
                "owner_id": user["owner_id"],
                "user": user,
                "is_guest": False,
                "guest_id": guest_id,
            }
        else:
            if not guest_id:
                guest_id = make_guest_id()
                new_guest_id = guest_id
            request.state.actor = {
                "owner_id": f"guest:{guest_id}",
                "user": None,
                "is_guest": True,
                "guest_id": guest_id,
            }

        response = await call_next(request)
        if new_guest_id:
            set_guest_cookie(response, request, new_guest_id)
        if session_token and user is None:
            # 账号已被管理员删除或签名失效时清理旧 Cookie
            clear_session_cookie(response)
        return response

    @app.middleware("http")
    async def access_key_guard(request: Request, call_next):
        if auth_enabled() and not is_public_path(request.url.path):
            token = request.cookies.get(AUTH_COOKIE_NAME)
            if not verify_cookie(token):
                return JSONResponse(
                    status_code=401,
                    content={"detail": "需要验证访问密码", "auth_required": True},
                )
        return await call_next(request)

    if WEB_DIR.exists():
        app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")

    @app.get("/", include_in_schema=False)
    async def index():
        target = WEB_DIR / "index.html"
        if not target.exists():
            raise HTTPException(status_code=404, detail="前端文件缺失")
        return FileResponse(target, headers={"Cache-Control": "no-cache"})

    @app.get("/manifest.webmanifest", include_in_schema=False)
    async def manifest():
        target = WEB_DIR / "manifest.webmanifest"
        if not target.exists():
            raise HTTPException(status_code=404, detail="manifest 缺失")
        return FileResponse(
            target,
            media_type="application/manifest+json",
            headers={"Cache-Control": "no-cache"},
        )

    @app.get("/sw.js", include_in_schema=False)
    async def service_worker():
        target = WEB_DIR / "sw.js"
        if not target.exists():
            raise HTTPException(status_code=404, detail="Service Worker 缺失")
        return FileResponse(
            target,
            media_type="application/javascript",
            headers={
                "Cache-Control": "no-cache",
                "Service-Worker-Allowed": "/",
            },
        )

    @app.get("/apple-touch-icon.png", include_in_schema=False)
    async def apple_touch_icon():
        target = WEB_DIR / "icons" / "apple-touch-icon.png"
        if not target.exists():
            raise HTTPException(status_code=404, detail="图标缺失")
        return FileResponse(target, media_type="image/png")

    # ---------- 用户注册 / 登录 / 身份状态 / 主管理员 ----------

    @app.get("/api/auth/status")
    async def auth_status(request: Request):
        enabled = auth_enabled()
        authenticated = (not enabled) or verify_cookie(request.cookies.get(AUTH_COOKIE_NAME))
        return {"enabled": enabled, "authenticated": authenticated}

    @app.get("/api/auth/me")
    async def auth_me(request: Request):
        actor = _actor(request)
        user = actor.get("user")
        return {
            "authenticated": user is not None,
            "is_guest": user is None,
            "is_admin": bool(user and user.get("is_admin")),
            "owner_id": actor["owner_id"],
            "user": user,
        }

    @app.post("/api/auth/register")
    async def auth_register(request: Request, payload: AuthRegisterRequest):
        library: Library = request.app.state.library
        manager: DownloadManager = request.app.state.manager
        actor = _actor(request)
        try:
            user = library.register_user(payload.username, payload.password)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        migrated = {"tracks": 0, "playlists": 0, "favorites": 0, "ringtones": 0}
        guest_id = actor.get("guest_id") or ""
        if actor.get("is_guest") and guest_id:
            guest_owner = f"guest:{guest_id}"
            migrated.update(library.migrate_guest_data(guest_owner, user["owner_id"]))
            manager.migrate_owner(guest_owner, user["owner_id"])
            save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
            migrated["ringtones"] = migrate_guest_ringtones(save_dir, guest_owner, user["owner_id"])

        resp = JSONResponse({"ok": True, "user": user, "migrated": migrated})
        set_session_cookie(resp, request, user["id"], user["username"], library.auth_secret())
        return resp

    @app.post("/api/auth/login")
    async def auth_login(request: Request, payload: AuthLoginRequest):
        library: Library = request.app.state.library
        manager: DownloadManager = request.app.state.manager
        uname = (payload.username or "").strip()

        # 兼容旧版 MUSICDOCK_ACCESS_KEY 仅密码解锁模式
        if not uname:
            if not auth_enabled():
                raise HTTPException(status_code=400, detail="请输入用户名")
            if not verify_password(payload.password):
                raise HTTPException(status_code=401, detail="访问密码不正确")
            resp = JSONResponse({"ok": True, "enabled": True})
            resp.set_cookie(
                key=AUTH_COOKIE_NAME,
                value=expected_token(),
                max_age=COOKIE_MAX_AGE,
                httponly=True,
                samesite="lax",
                secure=is_https_request(request),
                path="/",
            )
            return resp

        user = library.authenticate_user(uname, payload.password)
        if not user:
            raise HTTPException(status_code=401, detail="用户名或密码不正确")

        actor = _actor(request)
        migrated = {"tracks": 0, "playlists": 0, "favorites": 0, "ringtones": 0}
        guest_id = actor.get("guest_id") or ""
        if actor.get("is_guest") and guest_id:
            guest_owner = f"guest:{guest_id}"
            migrated.update(library.migrate_guest_data(guest_owner, user["owner_id"]))
            manager.migrate_owner(guest_owner, user["owner_id"])
            save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
            migrated["ringtones"] = migrate_guest_ringtones(save_dir, guest_owner, user["owner_id"])

        resp = JSONResponse({"ok": True, "user": user, "migrated": migrated})
        set_session_cookie(resp, request, user["id"], user["username"], library.auth_secret())
        return resp

    @app.post("/api/auth/logout")
    async def auth_logout():
        resp = JSONResponse({"ok": True})
        clear_session_cookie(resp)
        resp.delete_cookie(key=AUTH_COOKIE_NAME, path="/")
        return resp

    @app.get("/api/admin/users")
    async def admin_list_users(request: Request):
        _require_admin(request)
        library: Library = request.app.state.library
        return {"users": library.list_users()}

    @app.delete("/api/admin/users/{user_id}")
    async def admin_delete_user(request: Request, user_id: int):
        _require_admin(request)
        library: Library = request.app.state.library
        manager: DownloadManager = request.app.state.manager
        try:
            deleted = library.delete_user(user_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail="用户不存在")

        owner_id = deleted["owner_id"]
        manager.purge_owner(owner_id)

        # 清理该用户的本地音频文件与独立目录
        for raw_path in deleted.get("file_paths") or []:
            path = Path(raw_path)
            if path.is_file():
                try:
                    remove_file(path)
                except OSError:
                    pass
                for extra in (".lrc", ".jpg", ".jpeg", ".png", ".webp", ".gif"):
                    try:
                        remove_file(path.with_suffix(extra))
                    except OSError:
                        pass

        save_dir = Path(library.settings().get("save_dir", str(MUSIC_DIR))).expanduser()
        safe_owner = sanitize_owner_dir(owner_id)
        if safe_owner:
            for folder in (save_dir / "users" / safe_owner, save_dir / "Ringtones" / safe_owner):
                if folder.is_dir():
                    shutil.rmtree(folder, ignore_errors=True)

        return {"deleted": user_id, "username": deleted["username"]}

    @app.get("/api/health")
    async def health(request: Request):
        manager: DownloadManager = request.app.state.manager
        library: Library = request.app.state.library
        settings = library.settings()
        return {
            "app": APP_NAME,
            "app_cn": APP_CN,
            "version": __version__,
            "uptime": int(time.time() - request.app.state.started_at),
            "sources": len(BY_KEY),
            "active_jobs": len(manager.snapshot()["active"]),
            "library": library.stats(),
            "music_dir": str(settings.get("save_dir", MUSIC_DIR)),
            "mirror_enabled": mirrors.mirror_available(),
            "itunes": itunes_status(settings.get("itunes_dir", "")),
        }

    @app.get("/api/network")
    async def network_info(request: Request):
        port = request.url.port or PORT
        return {
            "port": port,
            "origin": str(request.base_url).rstrip("/"),
            "lan": get_lan_addresses(port),
        }

    @app.get("/api/dashboard")
    async def dashboard(request: Request):
        manager: DownloadManager = request.app.state.manager
        library: Library = request.app.state.library
        actor = _actor(request)
        owner_id = actor["owner_id"]
        settings = library.settings()
        save_dir = settings.get("save_dir", str(MUSIC_DIR))
        port = request.url.port or PORT
        rt_items = list_ringtones(save_dir, owner_id=owner_id)
        user = actor.get("user")
        return {
            "user": user,
            "is_guest": user is None,
            "is_admin": bool(user and user.get("is_admin")),
            "owner_id": owner_id,
            "library_uids": library.list_uids(owner_id=owner_id),
            "stats": library.stats(owner_id=owner_id),
            "recent": library.list(limit=12, owner_id=owner_id),
            "favorites": library.list(limit=8, favorites_only=True, owner_id=owner_id),
            "playlists": library.list_playlists(owner_id=owner_id),
            "downloads": manager.snapshot(owner_id=owner_id),
            "itunes": itunes_status(settings.get("itunes_dir", "")),
            "ringtones": {
                "count": len(rt_items),
                "items": rt_items[:12],
                "dir": str(ringtones_dir(save_dir, owner_id=owner_id)),
                "ffmpeg": bool(ffmpeg_path()),
            },
            "network": {
                "port": port,
                "origin": str(request.base_url).rstrip("/"),
                "lan": get_lan_addresses(port),
            },
        }

    @app.get("/api/sources")
    async def sources():
        return {"sources": source_infos()}

    @app.get("/api/search")
    async def search(
        request: Request,
        q: str = Query(..., min_length=1, max_length=100),
        sources: str = "",
        limit: int = Query(12, ge=1, le=30),
    ):
        keys = [key.strip() for key in sources.split(",") if key.strip()] or None
        search_service: SearchService = request.app.state.search
        async with make_client() as client:
            return await search_service.search_all(client, q.strip(), keys, limit)

    @app.get("/api/search/stream")
    async def search_stream(
        request: Request,
        q: str = Query(..., min_length=1, max_length=100),
        sources: str = "",
        limit: int = Query(12, ge=1, le=30),
    ):
        keys = [key.strip() for key in sources.split(",") if key.strip()] or None
        search_service: SearchService = request.app.state.search

        async def event_generator():
            async with make_client() as client:
                try:
                    async for event in search_service.stream(client, q.strip(), keys, limit):
                        if await request.is_disconnected():
                            break
                        yield _sse(event)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    yield _sse({"type": "error", "message": f"搜索中断：{exc}"})

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/track/{uid:path}")
    async def track_detail(request: Request, uid: str):
        track = _require_track(request, uid)
        return {"track": track.to_dict()}

    @app.get("/api/lyrics/{uid:path}")
    async def lyrics(request: Request, uid: str):
        track = _require_track(request, uid)
        service: LyricsService = request.app.state.lyrics
        async with make_client() as client:
            payload = await service.get(client, track)
        return {"track": track.to_dict(), "lyrics": payload}

    @app.get("/api/preview/{uid:path}")
    async def preview(request: Request, uid: str):
        """试听代理：替浏览器补上 Referer/Range，避免第三方直链防盗链。"""
        track = _require_track(request, uid)
        source = get_source(track.source)
        client = make_client()
        upstream = None
        try:
            target = await asyncio.wait_for(
                source.resolve(client, track, prefer_lossless=False), timeout=20
            )
            headers = dict(target.headers or {})
            range_header = request.headers.get("range")
            if range_header:
                headers["Range"] = range_header
            upstream_request = client.build_request(
                "GET",
                target.url,
                headers=headers,
                timeout=httpx.Timeout(60.0, connect=15.0, read=60.0),
            )
            upstream = await client.send(upstream_request, stream=True)
            if upstream.status_code >= 400:
                raise HTTPException(
                    status_code=502,
                    detail=f"试听源返回 HTTP {upstream.status_code}",
                )
            passthrough = {}
            for key in ("content-type", "content-length", "content-range", "accept-ranges", "cache-control"):
                value = upstream.headers.get(key)
                if value:
                    passthrough[key] = value

            async def body():
                try:
                    async for chunk in upstream.aiter_raw():
                        yield chunk
                finally:
                    await upstream.aclose()
                    await client.aclose()

            return StreamingResponse(
                body(), status_code=upstream.status_code, headers=passthrough
            )
        except HTTPException:
            if upstream is not None:
                await upstream.aclose()
            await client.aclose()
            raise
        except Exception as exc:
            if upstream is not None:
                await upstream.aclose()
            await client.aclose()
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.post("/api/downloads")
    async def enqueue_downloads(request: Request, payload: DownloadRequest):
        if not payload.items:
            raise HTTPException(status_code=400, detail="没有选择歌曲")
        if len(payload.items) > 100:
            raise HTTPException(status_code=400, detail="一次最多 100 首")
        search_service: SearchService = request.app.state.search
        manager: DownloadManager = request.app.state.manager
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        if payload.playlist_id is not None:
            if not library.get_playlist(payload.playlist_id, owner_id=owner_id):
                raise HTTPException(status_code=404, detail="目标歌单不存在")
        tracks: list[Track] = []
        for item in payload.items:
            track = _resolve_item(search_service, item)
            if track and track.source in BY_KEY:
                tracks.append(track)
        if not tracks:
            raise HTTPException(status_code=404, detail="搜索结果已过期，请重新搜索")
        jobs = manager.enqueue(
            tracks,
            payload.quality,
            playlist_id=payload.playlist_id,
            owner_id=owner_id,
        )
        return {"jobs": jobs, "count": len(jobs)}

    @app.get("/api/downloads")
    async def download_snapshot(request: Request):
        manager: DownloadManager = request.app.state.manager
        owner_id = _actor(request)["owner_id"]
        return manager.snapshot(owner_id=owner_id)

    @app.delete("/api/downloads/history")
    async def clear_download_history(request: Request):
        manager: DownloadManager = request.app.state.manager
        owner_id = _actor(request)["owner_id"]
        cleared = manager.clear_recent(owner_id=owner_id)
        return {"cleared": cleared}

    @app.delete("/api/downloads/history/{job_id}")
    async def delete_download_history_item(request: Request, job_id: str):
        manager: DownloadManager = request.app.state.manager
        owner_id = _actor(request)["owner_id"]
        if not manager.delete_record(job_id, owner_id=owner_id):
            raise HTTPException(status_code=404, detail="下载记录不存在或任务仍在进行中")
        return {"deleted": job_id}

    @app.delete("/api/downloads/{job_id}")
    async def cancel_download(request: Request, job_id: str):
        manager: DownloadManager = request.app.state.manager
        owner_id = _actor(request)["owner_id"]
        if not manager.cancel(job_id, owner_id=owner_id):
            raise HTTPException(status_code=404, detail="任务不存在或已结束")
        return {"canceled": job_id}

    @app.get("/api/events")
    async def events(request: Request):
        manager: DownloadManager = request.app.state.manager
        owner_id = _actor(request)["owner_id"]

        async def generator():
            queue = manager.subscribe()
            try:
                yield _sse({"type": "snapshot", "data": manager.snapshot(owner_id=owner_id)})
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=15)
                    except asyncio.TimeoutError:
                        yield ": ping\n\n"
                        continue
                    ev_owner = event.get("owner_id")
                    if ev_owner is not None and ev_owner != owner_id:
                        continue
                    yield _sse(event)
            finally:
                manager.unsubscribe(queue)

        return StreamingResponse(
            generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/library")
    async def library_list(
        request: Request,
        q: str = "",
        favorites_only: bool = False,
        limit: int = Query(200, ge=1, le=1000),
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        return {
            "items": library.list(
                limit=limit,
                query=q.strip(),
                favorites_only=favorites_only,
                owner_id=owner_id,
            ),
            "stats": library.stats(owner_id=owner_id),
        }

    @app.post("/api/library/{item_id}/favorite")
    async def library_favorite(
        request: Request,
        item_id: int,
        payload: FavoriteRequest | None = None,
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        desired = payload.favorite if payload is not None else None
        updated = library.set_favorite(item_id, desired, owner_id=owner_id)
        if not updated:
            raise HTTPException(status_code=404, detail="记录不存在")
        return {"item": updated, "stats": library.stats(owner_id=owner_id)}

    @app.delete("/api/library/{item_id}")
    async def library_delete(request: Request, item_id: int, delete_file: bool = True):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        if delete_file:
            path = Path(item["path"])
            suffix = path.suffix.lower().lstrip(".")
            if path.is_file() and suffix in _AUDIO_TYPES:
                try:
                    remove_file(path)
                except OSError as exc:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "文件正被其它程序占用（可能还在播放），"
                            "请先停止播放再删除。"
                            f"（{exc.strerror or exc}）"
                        ),
                    ) from exc
                for extra in (".lrc", ".jpg", ".jpeg", ".png", ".webp", ".gif"):
                    try:
                        remove_file(path.with_suffix(extra))
                    except OSError:
                        pass
        library.delete(item_id, owner_id=owner_id)
        return {"deleted": item_id}

    @app.get("/api/library/{item_id}/stream")
    async def library_stream(request: Request, item_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        if not path.is_file():
            raise HTTPException(status_code=404, detail="音频文件已被移动或删除")
        return _stream_file(path, request)

    @app.get("/api/library/{item_id}/download")
    async def library_download(
        request: Request,
        item_id: int,
        compat: str = Query("original", pattern="^(original|apple)$"),
    ):
        """导出单首音频文件至 iPhone「文件」App 或浏览器下载目录。"""
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        if not path.is_file():
            raise HTTPException(status_code=404, detail="音频文件已被移动或删除")

        converted = False
        if compat == "apple":
            ready_path, converted, _ = await asyncio.to_thread(prepare_apple_compatible_audio, item)
        else:
            ready_path = path

        ext = ready_path.suffix.lower().lstrip(".")
        filename = export_filename(item, ext)
        quoted = quote(filename)
        media_type = _AUDIO_TYPES.get(ext, "application/octet-stream")
        ascii_fallback = f"track-{item_id}.{ext or 'mp3'}"
        headers = {
            "Content-Disposition": (
                f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{quoted}'
            ),
            "X-MusicDock-Converted": "alac" if converted else "original",
        }
        return FileResponse(ready_path, media_type=media_type, headers=headers)

    @app.get("/api/library/{item_id}/lyrics")
    async def library_lyrics(request: Request, item_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        lrc = ""
        source = ""
        if path.is_file():
            lrc_path = path.with_suffix(".lrc")
            if lrc_path.is_file():
                try:
                    lrc = lrc_path.read_text(encoding="utf-8")
                    source = "本地文件"
                except OSError:
                    lrc = ""
            if not lrc.strip():
                lrc = read_lyrics(path)
                source = "内嵌标签" if lrc else ""
        if not lrc.strip():
            track = Track(
                source=str(item["source"]),
                source_id=str(item["source_id"]),
                title=str(item["title"]),
                artists=list(item["artists"]),
                album=str(item.get("album") or ""),
                duration=int(item.get("duration") or 0),
                cover_url=str(item.get("cover_url") or ""),
            )
            try:
                service: LyricsService = request.app.state.lyrics
                async with make_client() as client:
                    payload = await asyncio.wait_for(
                        service.get(client, track), timeout=15
                    )
                lrc = str(payload.get("lrc") or "")
                source = str(payload.get("source") or "") if lrc else ""
            except Exception:
                lrc = ""
        return {"lrc": lrc, "source": source, "matched": False}

    @app.get("/api/library/{item_id}/cover")
    async def library_cover(request: Request, item_id: int, inline: bool = False):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        data = read_cover(path) if path.is_file() else b""
        if not data and path.is_file():
            for ext_sidecar in (".jpg", ".jpeg", ".png", ".webp"):
                sidecar = path.with_suffix(ext_sidecar)
                if sidecar.is_file():
                    try:
                        data = sidecar.read_bytes()
                        break
                    except OSError:
                        pass
        if not data and item.get("cover_url"):
            async with make_client() as client:
                data = await fetch_image(client, str(item["cover_url"]))
        if not data:
            raise HTTPException(status_code=404, detail="这首没有可用封面")
        ext = cover_extension(data) or "jpg"
        if inline:
            return Response(
                content=data,
                media_type=cover_mime(ext),
                headers={"Cache-Control": "public, max-age=86400"},
            )
        filename = sanitize_filename(f"{item['artist_text']} - {item['title']}") + f".{ext}"
        quoted = quote(filename)
        return Response(
            content=data,
            media_type=cover_mime(ext),
            headers={
                "Content-Disposition": (
                    f'attachment; filename="cover.{ext}"; filename*=UTF-8\'\'{quoted}'
                )
            },
        )

    @app.post("/api/library/{item_id}/reveal")
    async def reveal_in_folder(request: Request, item_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        if not path.exists():
            raise HTTPException(status_code=404, detail="文件不存在")
        try:
            reveal_path(path)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"无法打开文件夹：{exc}") from exc
        return {"ok": True}

    @app.post("/api/open-folder")
    async def open_music_folder(request: Request):
        library: Library = request.app.state.library
        folder = Path(library.settings().get("save_dir", MUSIC_DIR)).expanduser()
        folder.mkdir(parents=True, exist_ok=True)
        try:
            open_folder(folder)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"无法打开文件夹：{exc}") from exc
        return {"ok": True, "path": str(folder)}

    # ---------- 自定义歌单 CRUD（按用户隔离） ----------

    @app.get("/api/playlists")
    async def playlists_list(request: Request):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        return {"playlists": library.list_playlists(owner_id=owner_id)}

    @app.post("/api/playlists")
    async def playlists_create(request: Request, payload: CreatePlaylistRequest):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        try:
            playlist = library.create_playlist(
                name=payload.name,
                description=payload.description,
                cover_style=payload.cover_style,
                item_ids=payload.item_ids,
                owner_id=owner_id,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"playlist": playlist}

    @app.get("/api/playlists/{playlist_id}")
    async def playlists_detail(request: Request, playlist_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        playlist = library.get_playlist(playlist_id, owner_id=owner_id)
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"playlist": playlist}

    @app.put("/api/playlists/{playlist_id}")
    async def playlists_update(
        request: Request, playlist_id: int, payload: UpdatePlaylistRequest
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        try:
            playlist = library.update_playlist(
                playlist_id,
                name=payload.name,
                description=payload.description,
                cover_style=payload.cover_style,
                owner_id=owner_id,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"playlist": playlist}

    @app.delete("/api/playlists/{playlist_id}")
    async def playlists_delete(request: Request, playlist_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        if not library.delete_playlist(playlist_id, owner_id=owner_id):
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"deleted": playlist_id}

    @app.post("/api/playlists/{playlist_id}/items")
    async def playlists_add_items(
        request: Request, playlist_id: int, payload: PlaylistItemsRequest
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        if not payload.item_ids:
            raise HTTPException(status_code=400, detail="没有选择歌曲")
        playlist = library.add_playlist_items(playlist_id, payload.item_ids, owner_id=owner_id)
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"playlist": playlist}

    @app.delete("/api/playlists/{playlist_id}/items/{item_id}")
    async def playlists_remove_item(request: Request, playlist_id: int, item_id: int):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        playlist = library.remove_playlist_item(playlist_id, item_id, owner_id=owner_id)
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"playlist": playlist}

    @app.put("/api/playlists/{playlist_id}/reorder")
    async def playlists_reorder(
        request: Request, playlist_id: int, payload: PlaylistItemsRequest
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        playlist = library.reorder_playlist_items(playlist_id, payload.item_ids, owner_id=owner_id)
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        return {"playlist": playlist}

    @app.get("/api/playlists/{playlist_id}/export")
    async def playlists_export_zip(
        request: Request,
        playlist_id: int,
        compat: str = Query("apple", pattern="^(original|apple)$"),
        include_lrc: bool = True,
    ):
        """一键导出整张歌单为 ZIP（含音频、歌词和 M3U8），方便存到手机「文件」或拖入 iTunes。"""
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        playlist = library.get_playlist(playlist_id, owner_id=owner_id)
        if not playlist:
            raise HTTPException(status_code=404, detail="歌单不存在")
        items = playlist.get("items") or []
        if not items:
            raise HTTPException(status_code=400, detail="歌单里还没有歌曲")
        data = await asyncio.to_thread(
            build_export_zip_bytes,
            items,
            compat=compat,
            include_lrc=include_lrc,
            playlist_name=playlist["name"],
        )
        filename = f"{sanitize_filename(playlist['name']) or 'playlist'}.zip"
        quoted = quote(filename)
        return Response(
            content=data,
            media_type="application/zip",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="playlist-{playlist_id}.zip"; filename*=UTF-8\'\'{quoted}'
                )
            },
        )

    # ---------- iTunes / Apple Music 导入 & 批量导出 ----------

    @app.get("/api/itunes/status")
    async def get_itunes_status(request: Request):
        library: Library = request.app.state.library
        settings = library.settings()
        return itunes_status(settings.get("itunes_dir", ""))

    @app.post("/api/itunes/import")
    async def import_to_itunes(request: Request, payload: ITunesImportRequest):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        settings = library.settings()
        playlist_name = ""
        items: list[dict[str, Any]] = []
        if payload.playlist_id is not None:
            pl = library.get_playlist(payload.playlist_id, owner_id=owner_id)
            if not pl:
                raise HTTPException(status_code=404, detail="歌单不存在")
            items = pl.get("items") or []
            playlist_name = pl["name"]
        elif payload.item_ids:
            items = library.get_many(payload.item_ids, owner_id=owner_id)
        else:
            raise HTTPException(status_code=400, detail="请选择要导入 iTunes 的歌曲或歌单")

        if not items:
            raise HTTPException(status_code=404, detail="未找到可导入的曲目")

        save_dir = Path(settings.get("save_dir", str(MUSIC_DIR))).expanduser()
        result = await asyncio.to_thread(
            import_items_to_itunes,
            items,
            custom_dir=settings.get("itunes_dir", ""),
            fallback_dir=save_dir,
            playlist_name=playlist_name,
        )
        return result

    @app.post("/api/export/zip")
    async def export_zip(request: Request, payload: ExportZipRequest):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        if payload.compat not in {"apple", "original"}:
            raise HTTPException(status_code=400, detail="无效的导出格式")
        name = payload.name or "CloudMusic-Export"
        if payload.playlist_id is not None:
            pl = library.get_playlist(payload.playlist_id, owner_id=owner_id)
            if not pl:
                raise HTTPException(status_code=404, detail="歌单不存在")
            items = pl.get("items") or []
            name = pl["name"]
        else:
            items = library.get_many(payload.item_ids, owner_id=owner_id)
        if not items:
            raise HTTPException(status_code=400, detail="没有可导出的歌曲")

        data = await asyncio.to_thread(
            build_export_zip_bytes,
            items,
            compat=payload.compat,
            include_lrc=payload.include_lrc,
            playlist_name=name,
        )
        filename = f"{sanitize_filename(name) or 'CloudMusic-Export'}.zip"
        quoted = quote(filename)
        return Response(
            content=data,
            media_type="application/zip",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="cloudmusic-export.zip"; filename*=UTF-8\'\'{quoted}'
                )
            },
        )

    # ---------- iPhone 铃声工坊 (.m4r 截取与提取，按用户隔离) ----------

    @app.get("/api/library/{item_id}/waveform")
    async def library_waveform(
        request: Request,
        item_id: int,
        bars: int = Query(72, ge=16, le=160),
    ):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="记录不存在")
        path = Path(item["path"])
        if not path.is_file():
            raise HTTPException(status_code=404, detail="音频文件已被移动或删除")
        duration = await asyncio.to_thread(read_duration, path)
        if not duration:
            duration = float(item.get("duration") or 0)
        peaks = await asyncio.to_thread(extract_waveform_peaks, path, bars)
        return {
            "item_id": item_id,
            "duration": round(float(duration), 2),
            "peaks": peaks,
            "ffmpeg": bool(ffmpeg_path()),
        }

    @app.get("/api/ringtones")
    async def ringtones_list(request: Request):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        items = list_ringtones(save_dir, owner_id=owner_id)
        return {
            "items": items,
            "dir": str(ringtones_dir(save_dir, owner_id=owner_id)),
            "ffmpeg": bool(ffmpeg_path()),
        }

    @app.post("/api/ringtones")
    async def ringtones_create(request: Request, payload: RingtoneCreateRequest):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        item = library.get(payload.item_id, owner_id=owner_id)
        if not item:
            raise HTTPException(status_code=404, detail="歌曲记录不存在")
        path = Path(item["path"])
        if not path.is_file():
            raise HTTPException(status_code=404, detail="源音频文件不存在")
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        custom_title = payload.name.strip() or item["title"]
        artist = "" if payload.name.strip() else item.get("artist_text", "")
        try:
            ringtone = await asyncio.to_thread(
                create_iphone_ringtone,
                path,
                save_dir=save_dir,
                start=payload.start,
                duration=payload.duration,
                fade_in=payload.fade_in,
                fade_out=payload.fade_out,
                title=custom_title,
                artist=artist,
                owner_id=owner_id,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        encoded_name = quote(ringtone["filename"])
        ringtone["download_url"] = f"/api/ringtones/{encoded_name}/download"
        ringtone["stream_url"] = f"/api/ringtones/{encoded_name}/stream"
        return {
            "ringtone": ringtone,
            "dir": str(ringtones_dir(save_dir, owner_id=owner_id)),
        }

    @app.get("/api/ringtones/{filename}/stream")
    async def ringtones_stream(request: Request, filename: str):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        target = resolve_ringtone_file(save_dir, filename, owner_id=owner_id)
        if not target:
            raise HTTPException(status_code=404, detail="铃声文件不存在")
        return _stream_file(target, request)

    @app.get("/api/ringtones/{filename}/download")
    async def ringtones_download(request: Request, filename: str):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        target = resolve_ringtone_file(save_dir, filename, owner_id=owner_id)
        if not target:
            raise HTTPException(status_code=404, detail="铃声文件不存在")
        quoted = quote(target.name)
        return FileResponse(
            target,
            media_type="audio/x-m4r",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="ringtone.m4r"; filename*=UTF-8\'\'{quoted}'
                )
            },
        )

    @app.post("/api/ringtones/{filename}/reveal")
    async def ringtones_reveal(request: Request, filename: str):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        target = resolve_ringtone_file(save_dir, filename, owner_id=owner_id)
        if not target:
            raise HTTPException(status_code=404, detail="铃声文件不存在")
        try:
            reveal_path(target)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"无法定位文件：{exc}") from exc
        return {"ok": True, "path": str(target)}

    @app.post("/api/ringtones/open-folder")
    async def ringtones_open_folder(request: Request):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        folder = ringtones_dir(save_dir, owner_id=owner_id)
        try:
            open_folder(folder)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"无法打开铃声目录：{exc}") from exc
        return {"ok": True, "path": str(folder)}

    @app.delete("/api/ringtones/{filename}")
    async def ringtones_delete(request: Request, filename: str):
        library: Library = request.app.state.library
        owner_id = _actor(request)["owner_id"]
        save_dir = library.settings().get("save_dir", str(MUSIC_DIR))
        target = resolve_ringtone_file(save_dir, filename, owner_id=owner_id)
        if not target:
            raise HTTPException(status_code=404, detail="铃声文件不存在")
        try:
            remove_file(target)
        except OSError as exc:
            raise HTTPException(status_code=409, detail=f"删除失败：{exc}") from exc
        return {"deleted": filename}

    # ---------- 外部平台公开歌单解析 ----------

    @app.post("/api/playlist")
    async def playlist(request: Request, payload: PlaylistRequest):
        search_service: SearchService = request.app.state.search
        async with make_client() as client:
            try:
                result = await fetch_playlist(client, payload.url.strip())
            except SourceError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        tracks = result.pop("_tracks", [])
        search_service.remember(tracks)
        return result

    # ---------- 设置 ----------

    @app.get("/api/settings")
    async def get_settings(request: Request):
        library: Library = request.app.state.library
        values = library.settings()
        return {
            "save_dir": values.get("save_dir", str(MUSIC_DIR)),
            "concurrency": int(values.get("concurrency", "2") or 2),
            "mirror_enabled": mirrors.mirror_available(),
            "quality_pref": values.get("quality_pref", "lossless"),
            "itunes_auto_import": values.get("itunes_auto_import", "0") == "1",
            "itunes_dir": values.get("itunes_dir", ""),
            "apple_export_compat": values.get("apple_export_compat", "apple"),
            "itunes_status": itunes_status(values.get("itunes_dir", "")),
            "music_dir": str(MUSIC_DIR),
            "version": __version__,
        }

    @app.put("/api/settings")
    async def update_settings(request: Request, payload: SettingsUpdate):
        library: Library = request.app.state.library
        updates: dict[str, str] = {}
        if payload.save_dir is not None:
            folder = Path(payload.save_dir).expanduser()
            if not folder.is_absolute():
                raise HTTPException(status_code=400, detail="请填写绝对路径")
            try:
                folder.mkdir(parents=True, exist_ok=True)
                probe = folder / ".musicdock-write-test"
                probe.write_text("ok", encoding="utf-8")
                probe.unlink(missing_ok=True)
            except OSError as exc:
                raise HTTPException(status_code=400, detail=f"目录不可写：{exc}") from exc
            updates["save_dir"] = str(folder)
        if payload.concurrency is not None:
            updates["concurrency"] = str(payload.concurrency)
        if payload.mirror_enabled is not None:
            mirrors.set_enabled(payload.mirror_enabled)
            updates["mirror_enabled"] = "1" if payload.mirror_enabled else "0"
        if payload.quality_pref is not None:
            if payload.quality_pref not in {"lossless", "best", "standard"}:
                raise HTTPException(status_code=400, detail="未知的音质偏好")
            updates["quality_pref"] = payload.quality_pref
        if payload.itunes_auto_import is not None:
            updates["itunes_auto_import"] = "1" if payload.itunes_auto_import else "0"
        if payload.itunes_dir is not None:
            raw_dir = payload.itunes_dir.strip()
            if raw_dir:
                folder = Path(raw_dir).expanduser()
                if not folder.is_absolute():
                    raise HTTPException(status_code=400, detail="iTunes 目录请填写绝对路径")
                try:
                    folder.mkdir(parents=True, exist_ok=True)
                except OSError as exc:
                    raise HTTPException(status_code=400, detail=f"iTunes 目录不可写：{exc}") from exc
                updates["itunes_dir"] = str(folder)
            else:
                updates["itunes_dir"] = ""
        if payload.apple_export_compat is not None:
            if payload.apple_export_compat not in {"apple", "original"}:
                raise HTTPException(status_code=400, detail="未知的导出格式偏好")
            updates["apple_export_compat"] = payload.apple_export_compat
        library.save_settings(updates)
        values = library.settings()
        return {
            "save_dir": values.get("save_dir"),
            "concurrency": int(values.get("concurrency", "2") or 2),
            "mirror_enabled": mirrors.mirror_available(),
            "quality_pref": values.get("quality_pref", "lossless"),
            "itunes_auto_import": values.get("itunes_auto_import", "0") == "1",
            "itunes_dir": values.get("itunes_dir", ""),
            "apple_export_compat": values.get("apple_export_compat", "apple"),
            "itunes_status": itunes_status(values.get("itunes_dir", "")),
            "restart_required": payload.concurrency is not None,
        }

    return app


def _sse(event: dict[str, Any]) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


def _require_track(request: Request, uid: str) -> Track:
    search_service: SearchService = request.app.state.search
    track = search_service.get(uid)
    if not track:
        raise HTTPException(status_code=404, detail="结果已过期，请重新搜索")
    return track


def _resolve_item(search_service: SearchService, item: dict[str, Any]) -> Track | None:
    uid = str(item.get("uid") or "")
    if uid:
        cached = search_service.get(uid)
        if cached:
            return cached
    if item.get("source") and item.get("source_id"):
        return Track.from_dict(item)
    return None


def _stream_file(path: Path, request: Request) -> StreamingResponse | FileResponse:
    size = path.stat().st_size
    media_type = _AUDIO_TYPES.get(path.suffix.lower().lstrip("."), "application/octet-stream")
    range_header = request.headers.get("range")
    if not range_header:
        return FileResponse(
            path,
            media_type=media_type,
            headers={"Accept-Ranges": "bytes", "Content-Length": str(size)},
        )
    parsed = _parse_range(range_header, size)
    if not parsed:
        return StreamingResponse(
            iter(()),
            status_code=416,
            headers={"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"},
        )
    start, end = parsed
    length = end - start + 1
    return StreamingResponse(
        _iter_file(path, start, end),
        status_code=206,
        media_type=media_type,
        headers={
            "Content-Range": f"bytes {start}-{end}/{size}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(length),
        },
    )


def _parse_range(header: str, size: int) -> tuple[int, int] | None:
    match = re.match(r"bytes=(\d*)-(\d*)", header.strip())
    if not match:
        return None
    start_text, end_text = match.groups()
    if start_text == "" and end_text == "":
        return None
    if start_text == "":
        suffix = int(end_text)
        if suffix <= 0:
            return None
        start = max(0, size - suffix)
        end = size - 1
    else:
        start = int(start_text)
        end = int(end_text) if end_text else size - 1
    if start >= size or start > end:
        return None
    return start, min(end, size - 1)


def _iter_file(path: Path, start: int, end: int):
    remaining = end - start + 1
    with path.open("rb") as handle:
        handle.seek(start)
        while remaining > 0:
            chunk = handle.read(min(256 * 1024, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


app = create_app()
