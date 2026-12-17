"""测试苹果风格 iPhone 17 Dashboard 新增后端能力：PWA、收藏、歌单 CRUD、iTunes 导入、iPhone 文件导出。"""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from musicdock.api import create_app


def _add_dummy_track(library, tmp_path: Path, name: str, title: str, artist: str, ext: str = "mp3"):
    audio = tmp_path / f"{name}.{ext}"
    audio.write_bytes(b"ID3" + b"\x00" * 1021)
    lrc = tmp_path / f"{name}.lrc"
    lrc.write_text("[00:00.00]测试歌词第一句\n[00:05.00]测试歌词第二句\n", encoding="utf-8")
    cover = tmp_path / f"{name}.jpg"
    cover.write_bytes(b"\xff\xd8\xff\xe0" + b"\x00" * 64)
    return library.add(
        uid=f"test:{name}",
        source="netease",
        source_id=name,
        title=title,
        artists=[artist],
        album="测试专辑",
        quality="flac" if ext == "flac" else "320k",
        ext=ext,
        path=audio,
        size=1024,
        duration=210,
        cover_url="",
        provider="单元测试",
        lyrics=True,
    )


def test_pwa_and_dashboard_endpoints():
    app = create_app()
    with TestClient(app) as client:
        manifest = client.get("/manifest.webmanifest")
        assert manifest.status_code == 200
        data = manifest.json()
        assert data["display"] == "standalone"
        assert data["name"] == "CloudMusic"

        sw = client.get("/sw.js")
        assert sw.status_code == 200
        assert sw.headers.get("service-worker-allowed") == "/"

        icon = client.get("/apple-touch-icon.png")
        assert icon.status_code == 200
        assert icon.content.startswith(b"\x89PNG")

        qr = client.get("/static/icons/donate-qr.jpg")
        assert qr.status_code == 200
        assert qr.content.startswith(b"\xff\xd8\xff")

        dash = client.get("/api/dashboard")
        assert dash.status_code == 200
        payload = dash.json()
        assert "stats" in payload
        assert "playlists" in payload
        assert "itunes" in payload
        assert "network" in payload


def test_favorites_and_custom_playlists_crud(tmp_path: Path):
    app = create_app()
    with TestClient(app) as client:
        lib = app.state.library
        t1 = _add_dummy_track(lib, tmp_path, "song1", "晴天", "周杰伦")
        t2 = _add_dummy_track(lib, tmp_path, "song2", "温柔", "五月天")

        try:
            # 收藏切换
            fav = client.post(f"/api/library/{t1['id']}/favorite")
            assert fav.status_code == 200
            assert fav.json()["item"]["is_favorite"] is True

            fav_list = client.get("/api/library?favorites_only=true").json()["items"]
            assert any(i["id"] == t1["id"] for i in fav_list)

            # 创建自定义歌单
            created = client.post(
                "/api/playlists",
                json={"name": "深夜兜风", "description": "iPhone 17 精选", "cover_style": "ocean", "item_ids": [t1["id"]]},
            )
            assert created.status_code == 200
            pl = created.json()["playlist"]
            pl_id = pl["id"]
            assert pl["name"] == "深夜兜风"
            assert pl["track_count"] == 1

            # 添加曲目 + 排序 + 重命名
            added = client.post(f"/api/playlists/{pl_id}/items", json={"item_ids": [t2["id"]]})
            assert added.status_code == 200
            assert added.json()["playlist"]["track_count"] == 2

            reordered = client.put(f"/api/playlists/{pl_id}/reorder", json={"item_ids": [t2["id"], t1["id"]]})
            assert reordered.status_code == 200
            assert [i["id"] for i in reordered.json()["playlist"]["items"]] == [t2["id"], t1["id"]]

            renamed = client.put(f"/api/playlists/{pl_id}", json={"name": "深夜无损"})
            assert renamed.status_code == 200
            assert renamed.json()["playlist"]["name"] == "深夜无损"

            # 导出整张歌单为 ZIP（供 iPhone 文件 App 与 iTunes 使用）
            zip_res = client.get(f"/api/playlists/{pl_id}/export?compat=original&include_lrc=true")
            assert zip_res.status_code == 200
            assert zip_res.headers["content-type"] == "application/zip"
            with zipfile.ZipFile(io.BytesIO(zip_res.content)) as zf:
                names = zf.namelist()
                assert any(n.endswith(".mp3") for n in names)
                assert any(n.endswith(".lrc") for n in names)
                assert any(n.endswith(".m3u8") for n in names)

            # 移除单曲 & 删除歌单
            removed = client.delete(f"/api/playlists/{pl_id}/items/{t1['id']}")
            assert removed.status_code == 200
            assert removed.json()["playlist"]["track_count"] == 1

            deleted = client.delete(f"/api/playlists/{pl_id}")
            assert deleted.status_code == 200
        finally:
            lib.delete(t1["id"])
            lib.delete(t2["id"])


def test_iphone_download_and_itunes_import(tmp_path: Path):
    app = create_app()
    with TestClient(app) as client:
        lib = app.state.library
        orig_settings = client.get("/api/settings").json()
        itunes_watch = tmp_path / "Automatically Add to Music"
        t1 = _add_dummy_track(lib, tmp_path, "itunes1", "七里香", "周杰伦")

        try:
            # 1. iPhone 单曲导出（带 Content-Disposition attachment）
            dl = client.get(f"/api/library/{t1['id']}/download?compat=apple")
            assert dl.status_code == 200
            assert "attachment" in dl.headers.get("content-disposition", "").lower()
            assert dl.content.startswith(b"ID3")

            # 2. 内联封面图读取
            cov = client.get(f"/api/library/{t1['id']}/cover?inline=1")
            assert cov.status_code == 200
            assert cov.content.startswith(b"\xff\xd8\xff")

            # 3. 配置 iTunes 目录并执行一键导入
            upd = client.put("/api/settings", json={"itunes_dir": str(itunes_watch), "itunes_auto_import": True})
            assert upd.status_code == 200
            assert upd.json()["itunes_auto_import"] is True

            imp = client.post("/api/itunes/import", json={"item_ids": [t1["id"]]})
            assert imp.status_code == 200
            result = imp.json()
            assert result["mode"] == "auto_add"
            assert result["imported_count"] == 1
            copied = list(itunes_watch.glob("*.mp3"))
            assert len(copied) == 1

            # 4. 批量 ZIP 导出
            batch_zip = client.post(
                "/api/export/zip",
                json={"item_ids": [t1["id"]], "compat": "apple", "include_lrc": True, "name": "iPhoneExport"},
            )
            assert batch_zip.status_code == 200
            with zipfile.ZipFile(io.BytesIO(batch_zip.content)) as zf:
                assert any(n.endswith(".mp3") for n in zf.namelist())
        finally:
            lib.delete(t1["id"])
            client.put(
                "/api/settings",
                json={
                    "itunes_dir": orig_settings.get("itunes_dir", ""),
                    "itunes_auto_import": orig_settings.get("itunes_auto_import", False),
                },
            )


def test_iphone_ringtone_m4r_and_waveform_end_to_end(tmp_path: Path):
    """用真实生成的 15 秒 WAV 音频测试波形采样、截取转换 .m4r、Range 试听、下载与删除。"""
    import math
    import struct
    import wave

    wav_path = tmp_path / "melody.wav"
    sr = 22050
    total_sec = 12
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(sr * total_sec):
            val = int(12000 * math.sin(2 * math.pi * 440.0 * i / sr))
            frames.extend(struct.pack("<h", val))
        wf.writeframes(bytes(frames))

    app = create_app()
    with TestClient(app) as client:
        lib = app.state.library
        orig_settings = client.get("/api/settings").json()
        save_dir = tmp_path / "music_out"
        client.put("/api/settings", json={"save_dir": str(save_dir)})

        item = lib.add(
            uid="test:ringtone_wav",
            source="local",
            source_id="wav1",
            title="晴天高潮",
            artists=["周杰伦"],
            album="叶惠美",
            quality="flac",
            ext="wav",
            path=wav_path,
            size=wav_path.stat().st_size,
            duration=total_sec,
            cover_url="",
            provider="单元测试",
            lyrics=False,
        )

        try:
            # 1. 波形包络提取
            wf_res = client.get(f"/api/library/{item['id']}/waveform?bars=48")
            assert wf_res.status_code == 200
            wf_data = wf_res.json()
            assert wf_data["ffmpeg"] is True
            assert len(wf_data["peaks"]) == 48
            assert abs(wf_data["duration"] - total_sec) < 0.5

            # 2. 截取 [2.0s, 2.0+6.0s] 并编码为 iPhone .m4r 铃声
            rt_res = client.post(
                "/api/ringtones",
                json={
                    "item_id": item["id"],
                    "start": 2.0,
                    "duration": 6.0,
                    "fade_in": 1.0,
                    "fade_out": 1.0,
                    "name": "周杰伦 - 晴天高潮",
                },
            )
            assert rt_res.status_code == 200
            rt = rt_res.json()["ringtone"]
            assert rt["filename"].endswith(".m4r")
            assert Path(rt["path"]).is_file()
            assert 5.5 <= rt["duration"] <= 6.5
            assert rt["size"] > 10_000

            # 验证真实 MPEG-4 (ftyp) 容器头
            raw_head = Path(rt["path"]).read_bytes()[:12]
            assert b"ftyp" in raw_head

            # 3. 列表、Range 试听与 .m4r 下载提取
            ls = client.get("/api/ringtones").json()
            assert any(r["filename"] == rt["filename"] for r in ls["items"])

            stream_res = client.get(rt["stream_url"], headers={"Range": "bytes=0-127"})
            assert stream_res.status_code == 206
            assert len(stream_res.content) == 128

            dl_res = client.get(rt["download_url"])
            assert dl_res.status_code == 200
            assert "attachment" in dl_res.headers.get("content-disposition", "").lower()
            assert b"ftyp" in dl_res.content[:12]

            # 4. 删除铃声
            del_res = client.delete(f"/api/ringtones/{rt['filename']}")
            assert del_res.status_code == 200
            assert not Path(rt["path"]).exists()
        finally:
            lib.delete(item["id"])
            client.put("/api/settings", json={"save_dir": orig_settings["save_dir"]})
