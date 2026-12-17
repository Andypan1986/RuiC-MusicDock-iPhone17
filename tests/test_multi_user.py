"""测试多用户注册登录、访客试用无缝升级、主管理员 ipan 权限、歌单/曲库隔离、升级持久化与下载记录删除。"""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from musicdock.api import create_app
from musicdock.download import DownloadJob
from musicdock.library import Library
from musicdock.models import Track


def _add_owned_track(library: Library, tmp_path: Path, name: str, owner_id: str) -> dict:
    audio = tmp_path / f"{name}.mp3"
    audio.write_bytes(b"ID3" + b"\x00" * 1021)
    return library.add(
        uid=f"test:{name}",
        source="netease",
        source_id=name,
        title=f"曲目-{name}",
        artists=["测试歌手"],
        album="测试专辑",
        quality="320k",
        ext="mp3",
        path=audio,
        size=1024,
        duration=180,
        cover_url="",
        provider="单元测试",
        lyrics=False,
        owner_id=owner_id,
    )


def test_default_admin_ipan_and_user_management(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("MUSICDOCK_ACCESS_KEY", raising=False)
    app = create_app()
    with TestClient(app) as client_admin, TestClient(app) as client_alice, TestClient(app) as client_bob:
        lib: Library = app.state.library

        # 1. 未注册访客可直接访问工作台与歌单（试用模式）
        me_guest = client_alice.get("/api/auth/me").json()
        assert me_guest["authenticated"] is False
        assert me_guest["is_guest"] is True
        assert me_guest["owner_id"].startswith("guest:")

        # 访客在注册前新建歌单，随后注册账号 -> 歌单无缝保留并合并到新账号
        guest_pl = client_alice.post("/api/playlists", json={"name": "试用歌单"}).json()["playlist"]
        guest_owner = me_guest["owner_id"]
        guest_track = _add_owned_track(lib, tmp_path, "alice_guest", guest_owner)

        reg_alice = client_alice.post(
            "/api/auth/register", json={"username": "alice_test_u", "password": "pass1234"}
        )
        assert reg_alice.status_code == 200
        alice_data = reg_alice.json()
        alice_user = alice_data["user"]
        assert alice_user["username"] == "alice_test_u"
        assert alice_user["is_admin"] is False
        assert alice_data["migrated"]["playlists"] >= 1
        assert alice_data["migrated"]["tracks"] >= 1

        # Alice 能看到自己迁移过来的歌单和歌曲
        alice_pls = client_alice.get("/api/playlists").json()["playlists"]
        assert any(p["id"] == guest_pl["id"] for p in alice_pls)
        alice_lib = client_alice.get("/api/library").json()["items"]
        assert any(t["id"] == guest_track["id"] for t in alice_lib)

        # 2. 注册第二个用户 Bob，创建自己的歌单与歌曲 -> 与 Alice 严格隔离互不串
        reg_bob = client_bob.post(
            "/api/auth/register", json={"username": "bob_test_u", "password": "pass5678"}
        )
        assert reg_bob.status_code == 200
        bob_user = reg_bob.json()["user"]
        bob_pl = client_bob.post("/api/playlists", json={"name": "Bob专属歌单"}).json()["playlist"]
        bob_track = _add_owned_track(lib, tmp_path, "bob_song", bob_user["owner_id"])

        # Bob 看不到 Alice 的歌单和歌曲，也无权访问或删除 Alice 的歌单/歌曲
        assert all(p["id"] != guest_pl["id"] for p in client_bob.get("/api/playlists").json()["playlists"])
        assert all(t["id"] != guest_track["id"] for t in client_bob.get("/api/library").json()["items"])
        assert client_bob.get(f"/api/playlists/{guest_pl['id']}").status_code == 404
        assert client_bob.delete(f"/api/playlists/{guest_pl['id']}").status_code == 404
        assert client_bob.delete(f"/api/library/{guest_track['id']}").status_code == 404

        # Alice 也看不到 Bob 的歌单和歌曲
        assert all(p["id"] != bob_pl["id"] for p in client_alice.get("/api/playlists").json()["playlists"])
        assert all(t["id"] != bob_track["id"] for t in client_alice.get("/api/library").json()["items"])

        # 普通用户访问管理员接口被 403 拒绝
        assert client_alice.get("/api/admin/users").status_code == 403
        assert client_alice.delete(f"/api/admin/users/{bob_user['id']}").status_code == 403

        # 3. 主管理员 ipan（密码 159357）登录、查看并删除其他用户
        bad_login = client_admin.post("/api/auth/login", json={"username": "ipan", "password": "wrong"})
        assert bad_login.status_code == 401

        admin_login = client_admin.post("/api/auth/login", json={"username": "ipan", "password": "159357"})
        assert admin_login.status_code == 200
        admin_user = admin_login.json()["user"]
        assert admin_user["username"] == "ipan"
        assert admin_user["is_admin"] is True

        users = client_admin.get("/api/admin/users").json()["users"]
        usernames = {u["username"] for u in users}
        assert {"ipan", "alice_test_u", "bob_test_u"} <= usernames

        # 不能删除主管理员 ipan 自己
        assert client_admin.delete(f"/api/admin/users/{admin_user['id']}").status_code == 400

        # 管理员删除 bob_test_u -> 连带清理 Bob 的磁盘文件与 DB 数据
        bob_audio_path = Path(bob_track["path"])
        assert bob_audio_path.is_file()
        del_bob = client_admin.delete(f"/api/admin/users/{bob_user['id']}")
        assert del_bob.status_code == 200
        assert not bob_audio_path.exists()

        # 被删后 Bob 的登录态立即失效，无法再登录
        assert client_bob.get("/api/auth/me").json()["authenticated"] is False
        assert client_bob.post(
            "/api/auth/login", json={"username": "bob_test_u", "password": "pass5678"}
        ).status_code == 401

        # 清理测试用户 alice_test_u
        assert client_admin.delete(f"/api/admin/users/{alice_user['id']}").status_code == 200


def test_download_history_delete_per_user(monkeypatch):
    monkeypatch.delenv("MUSICDOCK_ACCESS_KEY", raising=False)
    app = create_app()
    with TestClient(app) as client_a, TestClient(app) as client_b:
        me_a = client_a.get("/api/auth/me").json()
        me_b = client_b.get("/api/auth/me").json()
        manager = app.state.manager

        t1 = Track(source="netease", source_id="101", title="记录一", artists=["歌手A"])
        t2 = Track(source="netease", source_id="102", title="记录二", artists=["歌手A"])
        t3 = Track(source="netease", source_id="103", title="别人记录", artists=["歌手B"])

        j1 = DownloadJob(track=t1, owner_id=me_a["owner_id"], status="done", finished_at=time.time())
        j2 = DownloadJob(track=t2, owner_id=me_a["owner_id"], status="failed", error="超时", finished_at=time.time())
        j3 = DownloadJob(track=t3, owner_id=me_b["owner_id"], status="done", finished_at=time.time())
        manager.jobs[j1.id] = j1
        manager.jobs[j2.id] = j2
        manager.jobs[j3.id] = j3

        # A 只看得到自己的 2 条记录
        snap_a = client_a.get("/api/downloads").json()
        assert {j["id"] for j in snap_a["recent"]} == {j1.id, j2.id}

        # A 不能删除 B 的下载记录
        assert client_a.delete(f"/api/downloads/history/{j3.id}").status_code == 404

        # A 删除单条下载记录
        assert client_a.delete(f"/api/downloads/history/{j1.id}").status_code == 200
        assert {j["id"] for j in client_a.get("/api/downloads").json()["recent"]} == {j2.id}

        # A 清空自己的剩余记录，不影响 B
        cleared = client_a.delete("/api/downloads/history")
        assert cleared.status_code == 200
        assert cleared.json()["cleared"] == 1
        assert client_a.get("/api/downloads").json()["recent"] == []
        assert {j["id"] for j in client_b.get("/api/downloads").json()["recent"]} == {j3.id}


def test_upgrade_migration_preserves_users_playlists_and_tracks(tmp_path: Path):
    """验证更新/重启 Dashboard（重新初始化同一 SQLite DB）时所有用户、歌单与曲目零丢失。"""
    db_file = tmp_path / "upgrade_test.db"
    lib1 = Library(db_file)
    u = lib1.register_user("keep_me", "secret99")
    track = _add_owned_track(lib1, tmp_path, "persist1", u["owner_id"])
    pl = lib1.create_playlist(name="永久收藏歌单", item_ids=[track["id"]], owner_id=u["owner_id"])

    # 模拟应用版本升级、容器重启，重新初始化 Library
    lib2 = Library(db_file)
    assert lib2.authenticate_user("ipan", "159357") is not None
    u2 = lib2.authenticate_user("keep_me", "secret99")
    assert u2 is not None and u2["id"] == u["id"]
    tracks = lib2.list(owner_id=u2["owner_id"])
    assert len(tracks) == 1 and tracks[0]["id"] == track["id"]
    playlists = lib2.list_playlists(owner_id=u2["owner_id"])
    assert len(playlists) == 1 and playlists[0]["id"] == pl["id"] and playlists[0]["track_count"] == 1
