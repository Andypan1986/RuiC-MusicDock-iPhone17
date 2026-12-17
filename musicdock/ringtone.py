"""iPhone 铃声 (.m4r) 截取、淡入淡出、波形包络采样与本机提取归档（支持按用户隔离）。

Apple iPhone 铃声规范：
- 容器/编码：AAC (MPEG-4 Audio)，文件扩展名 `.m4r`
- 最长时长：40 秒（默认 30 秒，精确裁剪到 0.1 秒）
- 支持平滑淡入/淡出（afade），自动落盘到 `<save_dir>/Ringtones/<owner>/` 方便直接提取与同步至 iPhone。
"""

from __future__ import annotations

import re
import shutil
import struct
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Any

from .tagging import read_duration
from .textutils import sanitize_filename

MAX_RINGTONE_SECONDS = 40.0
MIN_RINGTONE_SECONDS = 1.0


def _safe_owner(owner_id: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9_-]+", "_", (owner_id or "").strip())
    return clean.strip("_")[:48]


def ringtones_dir(save_dir: str | Path, owner_id: str = "") -> Path:
    base = Path(save_dir).expanduser() / "Ringtones"
    safe = _safe_owner(owner_id)
    folder = (base / safe) if safe else base
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def migrate_guest_ringtones(save_dir: str | Path, guest_owner_id: str, user_owner_id: str) -> int:
    """将访客试用期间制作的铃声文件迁移到新注册/登录用户的铃声目录。"""
    g = _safe_owner(guest_owner_id)
    u = _safe_owner(user_owner_id)
    if not g or not u or g == u:
        return 0
    src_dir = Path(save_dir).expanduser() / "Ringtones" / g
    if not src_dir.is_dir():
        return 0
    dst_dir = ringtones_dir(save_dir, user_owner_id)
    moved = 0
    for item in list(src_dir.iterdir()):
        if item.is_file() and item.suffix.lower() == ".m4r":
            target = _unique_ringtone_path(dst_dir, item.stem)
            try:
                shutil.move(str(item), str(target))
                moved += 1
            except OSError:
                pass
    try:
        if not any(src_dir.iterdir()):
            src_dir.rmdir()
    except OSError:
        pass
    return moved


def ffmpeg_path() -> str | None:
    return shutil.which("ffmpeg")


def _unique_ringtone_path(folder: Path, base_name: str) -> Path:
    clean = sanitize_filename(base_name) or "iPhone铃声"
    candidate = folder / f"{clean}.m4r"
    if not candidate.exists():
        return candidate
    idx = 2
    while True:
        alt = folder / f"{clean} ({idx}).m4r"
        if not alt.exists():
            return alt
        idx += 1


def create_iphone_ringtone(
    source_path: Path,
    *,
    save_dir: str | Path,
    start: float = 0.0,
    duration: float = 30.0,
    fade_in: float = 1.5,
    fade_out: float = 2.0,
    title: str = "",
    artist: str = "",
    owner_id: str = "",
) -> dict[str, Any]:
    """将本地音频的 [start, start + duration] 截取并编码为 iPhone 原生 `.m4r` 铃声。"""
    src = Path(source_path)
    if not src.is_file():
        raise FileNotFoundError(f"源音频文件不存在：{src}")

    ff = ffmpeg_path()
    if not ff:
        raise RuntimeError(
            "本机未检测到 ffmpeg，无法编码 iPhone .m4r 铃声。"
            "请在电脑安装 ffmpeg（macOS: brew install ffmpeg / Windows: winget install Gyan.FFmpeg / Linux: sudo apt install ffmpeg）。"
        )

    total_len = read_duration(src)
    safe_start = max(0.0, float(start))
    if total_len > 0 and safe_start >= total_len:
        safe_start = max(0.0, total_len - 5.0)

    safe_dur = max(MIN_RINGTONE_SECONDS, min(MAX_RINGTONE_SECONDS, float(duration)))
    if total_len > 0 and safe_start + safe_dur > total_len:
        safe_dur = max(MIN_RINGTONE_SECONDS, total_len - safe_start)

    fi = max(0.0, min(float(fade_in), safe_dur / 3.0))
    fo = max(0.0, min(float(fade_out), safe_dur / 3.0))

    filters: list[str] = []
    if fi > 0.05:
        filters.append(f"afade=t=in:st=0:d={fi:.2f}")
    if fo > 0.05:
        fade_out_start = max(0.0, safe_dur - fo)
        filters.append(f"afade=t=out:st={fade_out_start:.2f}:d={fo:.2f}")

    out_dir = ringtones_dir(save_dir, owner_id=owner_id)
    if title and artist:
        base_name = f"{artist} - {title} (铃声)"
    elif title:
        base_name = f"{title} (铃声)"
    else:
        base_name = f"{src.stem} (铃声)"
    out_path = _unique_ringtone_path(out_dir, base_name)
    tmp_path = out_path.with_name(f".{out_path.stem}.tmp.m4r")

    cmd = [
        ff,
        "-y",
        "-v",
        "error",
        "-ss",
        f"{safe_start:.3f}",
        "-i",
        str(src),
        "-t",
        f"{safe_dur:.3f}",
        "-map",
        "0:a:0",
        "-vn",
    ]
    if filters:
        cmd.extend(["-af", ",".join(filters)])
    if title:
        cmd.extend(["-metadata", f"title={title}"])
    if artist:
        cmd.extend(["-metadata", f"artist={artist}"])
    cmd.extend(
        [
            "-c:a",
            "aac",
            "-b:a",
            "256k",
            "-ar",
            "44100",
            "-ac",
            "2",
            "-f",
            "ipod",
            "-movflags",
            "+faststart",
            str(tmp_path),
        ]
    )

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode != 0 or not tmp_path.is_file() or tmp_path.stat().st_size == 0:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(f"铃声转换失败：{proc.stderr.strip() or 'ffmpeg 执行异常'}")
        tmp_path.replace(out_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    actual_dur = read_duration(out_path) or safe_dur
    return _ringtone_info(out_path, duration=actual_dur)


def extract_waveform_peaks(source_path: Path, bars: int = 72) -> list[float]:
    """用 ffmpeg 快速提取整首歌的归一化波形包络（供 iPhone 铃声截取器可视化选段）。"""
    bars = max(16, min(160, int(bars)))
    ff = ffmpeg_path()
    if not ff or not Path(source_path).is_file():
        return []
    cmd = [
        ff,
        "-v",
        "error",
        "-i",
        str(source_path),
        "-ac",
        "1",
        "-ar",
        "800",
        "-f",
        "s16le",
        "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=20)
        if proc.returncode != 0 or len(proc.stdout) < 4:
            return []
        raw = proc.stdout
        total_samples = len(raw) // 2
        if total_samples < bars:
            return []
        samples = struct.unpack(f"<{total_samples}h", raw[: total_samples * 2])
        step = total_samples / bars
        peaks: list[float] = []
        for idx in range(bars):
            lo = int(idx * step)
            hi = max(lo + 1, int((idx + 1) * step))
            segment = samples[lo:hi]
            peak = max((abs(v) for v in segment), default=0)
            peaks.append(peak / 32768.0)
        top = max(peaks) or 1.0
        return [round(max(0.08, p / top), 3) for p in peaks]
    except Exception:
        return []


def list_ringtones(save_dir: str | Path, owner_id: str = "") -> list[dict[str, Any]]:
    """列出指定用户 Ringtones 目录的所有 `.m4r` 铃声。"""
    folder = ringtones_dir(save_dir, owner_id=owner_id)
    files = sorted(
        (p for p in folder.iterdir() if p.is_file() and p.suffix.lower() == ".m4r"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return [_ringtone_info(p) for p in files]


def resolve_ringtone_file(save_dir: str | Path, filename: str, owner_id: str = "") -> Path | None:
    """安全解析铃声文件路径，防止目录穿越。"""
    clean = Path(filename).name
    if not clean or clean != filename or not clean.lower().endswith(".m4r"):
        return None
    folder = ringtones_dir(save_dir, owner_id=owner_id).resolve()
    target = (folder / clean).resolve()
    if target.parent != folder or not target.is_file():
        return None
    return target


def _ringtone_info(path: Path, duration: float | None = None) -> dict[str, Any]:
    stat = path.stat()
    dur = duration if duration is not None else read_duration(path)
    return {
        "filename": path.name,
        "name": path.stem,
        "path": str(path),
        "size": int(stat.st_size),
        "duration": round(float(dur or 0.0), 1),
        "created_at": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
    }
