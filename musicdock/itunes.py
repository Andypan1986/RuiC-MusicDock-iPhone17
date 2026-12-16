"""iTunes / Apple Music 曲库导入、FLAC→ALAC 无损转换、iPhone 文件打包导出与局域网发现。"""

from __future__ import annotations

import hashlib
import io
import shutil
import socket
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

from .config import CACHE_DIR
from .models import Track
from .tagging import embed_metadata, read_cover, read_lyrics
from .textutils import sanitize_filename

APPLE_NATIVE_EXTS = {".mp3", ".m4a", ".mp4", ".wav", ".aiff", ".aif"}
TRANSCODE_EXTS = {".flac", ".ogg", ".oga"}


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def detect_itunes_auto_add_dir(custom_dir: str = "", platform: str | None = None) -> Path | None:
    """查找本机 Apple Music / iTunes 的「自动添加到音乐」监听目录。"""
    if custom_dir:
        candidate = Path(custom_dir).expanduser()
        if candidate.is_absolute():
            return candidate

    plat = platform or sys.platform
    home = Path.home()

    if plat == "darwin":
        candidates = [
            home / "Music" / "Music" / "Media.localized" / "Automatically Add to Music.localized",
            home / "Music" / "Music" / "Media" / "Automatically Add to Music",
            home / "Music" / "iTunes" / "iTunes Media" / "Automatically Add to iTunes.localized",
            home / "Music" / "iTunes" / "iTunes Media" / "Automatically Add to iTunes",
        ]
        for path in candidates:
            if path.is_dir():
                return path
        # macOS 新建系统可能尚未自动创建 Media 目录，只要 Music 目录存在即可
        music_media = home / "Music" / "Music" / "Media.localized"
        if music_media.is_dir():
            return music_media / "Automatically Add to Music.localized"
        return None

    if plat.startswith("win"):
        candidates = [
            home / "Music" / "Apple Music" / "Media" / "Automatically Add to Music",
            home / "Music" / "Apple Music" / "Media" / "自动添加到音乐",
            home / "Music" / "iTunes" / "iTunes Media" / "Automatically Add to iTunes",
            home / "Music" / "iTunes" / "iTunes Media" / "自动添加到 iTunes",
        ]
        for path in candidates:
            if path.is_dir():
                return path
        return None

    return None


def itunes_status(custom_dir: str = "") -> dict[str, Any]:
    """返回当前主机的 iTunes / Apple Music 导入环境能力。"""
    detected = detect_itunes_auto_add_dir(custom_dir=custom_dir)
    is_apple_host = sys.platform == "darwin" or sys.platform.startswith("win")
    return {
        "platform": sys.platform,
        "ffmpeg": ffmpeg_available(),
        "auto_add_dir": str(detected) if detected else "",
        "native_available": bool(detected) or sys.platform == "darwin",
        "is_apple_host": is_apple_host,
        "supports_alac": ffmpeg_available(),
    }


def _export_cache_dir() -> Path:
    target = CACHE_DIR / "apple_export"
    target.mkdir(parents=True, exist_ok=True)
    return target


def prepare_apple_compatible_audio(item: dict[str, Any]) -> tuple[Path, bool, str]:
    """把曲库文件准备为 iTunes / iPhone 原生兼容格式。

    - mp3 / m4a / wav / aiff：直接返回原文件（零损）
    - flac / ogg：若本机有 ffmpeg，则无损转为 Apple Lossless (ALAC .m4a) 并完整回写封面与歌词标签
    返回：(最终文件路径, 是否经过格式转换, 提示说明)
    """
    src = Path(item["path"])
    if not src.is_file():
        raise FileNotFoundError(f"音频文件不存在：{src}")

    suffix = src.suffix.lower()
    if suffix in APPLE_NATIVE_EXTS:
        return src, False, "原生 Apple / iTunes 兼容格式"

    if suffix in TRANSCODE_EXTS and ffmpeg_available():
        stat = src.stat()
        key = hashlib.sha256(f"{src}:{stat.st_size}:{stat.st_mtime_ns}".encode("utf-8")).hexdigest()[:16]
        out_path = _export_cache_dir() / f"{key}.m4a"
        if not out_path.is_file() or out_path.stat().st_size == 0:
            tmp_path = out_path.with_suffix(".tmp.m4a")
            cmd = [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(src),
                "-map",
                "0:a:0",
                "-c:a",
                "alac",
                "-movflags",
                "+faststart",
                str(tmp_path),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            if proc.returncode != 0 or not tmp_path.is_file():
                tmp_path.unlink(missing_ok=True)
                return src, False, f"ALAC 转换失败，保留原文件（{proc.stderr.strip()[:120]}）"

            # 用 mutagen 把标题/歌手/专辑/封面/歌词完整写入 .m4a
            cover = read_cover(src)
            if not cover:
                for ext in (".jpg", ".jpeg", ".png", ".webp"):
                    sidecar = src.with_suffix(ext)
                    if sidecar.is_file():
                        try:
                            cover = sidecar.read_bytes()
                            break
                        except OSError:
                            pass
            lrc = ""
            lrc_path = src.with_suffix(".lrc")
            if lrc_path.is_file():
                try:
                    lrc = lrc_path.read_text(encoding="utf-8")
                except OSError:
                    lrc = ""
            if not lrc:
                lrc = read_lyrics(src)

            track = Track(
                source=str(item.get("source") or "local"),
                source_id=str(item.get("source_id") or item.get("id") or "0"),
                title=str(item.get("title") or src.stem),
                artists=list(item.get("artists") or ["未知艺术家"]),
                album=str(item.get("album") or ""),
                duration=int(item.get("duration") or 0),
                cover_url=str(item.get("cover_url") or ""),
            )
            embed_metadata(tmp_path, track, lrc, cover)
            tmp_path.replace(out_path)
        return out_path, True, "已无损转换为 Apple Lossless (ALAC .m4a)"

    if suffix in TRANSCODE_EXTS:
        return src, False, "未检测到 ffmpeg，已保留原始 FLAC/OGG（安装 ffmpeg 可无损转为 ALAC .m4a）"

    return src, False, "保留原始音频格式"


def export_filename(item: dict[str, Any], ext: str) -> str:
    artist = item.get("artist_text") or "未知艺术家"
    title = item.get("title") or "未命名歌曲"
    clean_ext = ext.lstrip(".").lower() or "mp3"
    return f"{sanitize_filename(f'{artist} - {title}')}.{clean_ext}"


def _import_macos_music_app(file_path: Path, playlist_name: str = "") -> tuple[bool, str]:
    """在 macOS 上通过 AppleScript 直接导入「音乐」App 曲库。"""
    if sys.platform != "darwin":
        return False, ""
    escaped_file = str(file_path).replace("\\", "\\\\").replace('"', '\\"')
    if playlist_name:
        escaped_pl = playlist_name.replace("\\", "\\\\").replace('"', '\\"')
        script = (
            'tell application "Music"\n'
            f'  set addedTrack to add POSIX file "{escaped_file}"\n'
            f'  if not (exists user playlist "{escaped_pl}") then\n'
            f'    make new user playlist with properties {{name:"{escaped_pl}"}}\n'
            "  end if\n"
            f'  duplicate addedTrack to user playlist "{escaped_pl}"\n'
            "end tell"
        )
    else:
        script = f'tell application "Music" to add POSIX file "{escaped_file}"'
    try:
        proc = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=20)
        if proc.returncode == 0:
            return True, "已直接导入 macOS「音乐」App"
        return False, proc.stderr.strip()
    except Exception as exc:
        return False, str(exc)


def import_items_to_itunes(
    items: list[dict[str, Any]],
    *,
    custom_dir: str = "",
    fallback_dir: Path | None = None,
    playlist_name: str = "",
) -> dict[str, Any]:
    """将指定曲目批量导入本机 iTunes / Apple Music（或打包至 iTunes-Ready 导出目录）。"""
    auto_dir = detect_itunes_auto_add_dir(custom_dir=custom_dir)
    mode = "auto_add" if auto_dir else ("applescript" if sys.platform == "darwin" else "staged")
    target_dir = auto_dir
    if target_dir is None and fallback_dir is not None:
        target_dir = fallback_dir / "iTunes-Ready"
    if target_dir is not None:
        target_dir.mkdir(parents=True, exist_ok=True)

    imported: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []

    for item in items:
        try:
            ready_path, converted, note = prepare_apple_compatible_audio(item)
            dest_name = export_filename(item, ready_path.suffix)
            dest_path: Path | None = None

            if mode == "auto_add" and target_dir is not None:
                dest_path = target_dir / dest_name
                shutil.copy2(ready_path, dest_path)
                # macOS 上若指定了歌单名，也尝试用 AppleScript 同步加入
                method_note = f"已放入 iTunes 自动导入目录（{note}）"
            elif mode == "applescript":
                ok, msg = _import_macos_music_app(ready_path, playlist_name=playlist_name)
                if ok:
                    dest_path = ready_path
                    method_note = f"{msg}（{note}）"
                elif target_dir is not None:
                    dest_path = target_dir / dest_name
                    shutil.copy2(ready_path, dest_path)
                    method_note = f"AppleScript 不可用，已导出到 {target_dir}（{note}）"
                else:
                    raise RuntimeError(msg or "无法调用 macOS 音乐 App")
            else:
                if target_dir is None:
                    raise RuntimeError("未找到 iTunes 自动导入目录，请设置目录或下载 iTunes 导出包")
                dest_path = target_dir / dest_name
                shutil.copy2(ready_path, dest_path)
                method_note = f"已生成 iTunes 兼容文件至 {target_dir.name}，可直接下载并拖入 iTunes / Apple Music（{note}）"

            imported.append(
                {
                    "id": item["id"],
                    "title": item["title"],
                    "artist_text": item.get("artist_text", ""),
                    "filename": dest_name,
                    "path": str(dest_path) if dest_path else "",
                    "converted_alac": converted,
                    "note": method_note,
                }
            )
        except Exception as exc:
            failed.append(
                {
                    "id": item.get("id"),
                    "title": item.get("title", ""),
                    "error": str(exc),
                }
            )

    return {
        "mode": mode,
        "target_dir": str(target_dir) if target_dir else "",
        "imported": imported,
        "failed": failed,
        "imported_count": len(imported),
        "failed_count": len(failed),
    }


def build_export_zip_bytes(
    items: list[dict[str, Any]],
    *,
    compat: str = "apple",
    include_lrc: bool = True,
    playlist_name: str = "MusicDock",
) -> bytes:
    """将多首歌曲打包为 ZIP（可选 Apple ALAC 兼容格式、同步歌词与 M3U8 播放列表）。"""
    buf = io.BytesIO()
    m3u_lines = ["#EXTM3U", f"#PLAYLIST:{playlist_name}"]
    used_names: set[str] = set()

    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_STORED) as zf:
        for item in items:
            src = Path(item["path"])
            if not src.is_file():
                continue
            if compat == "apple":
                ready_path, _, _ = prepare_apple_compatible_audio(item)
            else:
                ready_path = src

            name = export_filename(item, ready_path.suffix)
            base_stem = Path(name).stem
            ext = Path(name).suffix
            idx = 2
            while name in used_names:
                name = f"{base_stem} ({idx}){ext}"
                idx += 1
            used_names.add(name)

            zf.write(ready_path, arcname=name)
            duration = int(item.get("duration") or -1)
            artist = item.get("artist_text") or "未知艺术家"
            title = item.get("title") or base_stem
            m3u_lines.append(f"#EXTINF:{duration},{artist} - {title}")
            m3u_lines.append(name)

            if include_lrc:
                lrc_path = src.with_suffix(".lrc")
                if lrc_path.is_file():
                    lrc_name = f"{Path(name).stem}.lrc"
                    zf.write(lrc_path, arcname=lrc_name)

        if len(m3u_lines) > 2:
            m3u_filename = f"{sanitize_filename(playlist_name) or 'MusicDock'}.m3u8"
            zf.writestr(m3u_filename, "\n".join(m3u_lines) + "\n")

    return buf.getvalue()


def get_lan_addresses(port: int) -> list[dict[str, str]]:
    """探测本机局域网 IPv4 地址，便于 iPhone 17 扫码或 Safari 直连。"""
    ips: list[str] = []
    # 1. 通过 UDP connect 拿默认出网网卡的局域网 IP（不发实际数据包）
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            primary = sock.getsockname()[0]
            if primary and not primary.startswith("127."):
                ips.append(primary)
    except OSError:
        pass

    # 2. 补充 hostname 解析结果
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass

    results = [{"ip": ip, "url": f"http://{ip}:{port}"} for ip in ips]
    if not results:
        results.append({"ip": "127.0.0.1", "url": f"http://127.0.0.1:{port}"})
    return results
