"""测试公网云端访问密码锁（MUSICDOCK_ACCESS_KEY）。"""

from __future__ import annotations

from fastapi.testclient import TestClient

from musicdock.api import create_app


def test_open_mode_without_access_key(monkeypatch):
    monkeypatch.delenv("MUSICDOCK_ACCESS_KEY", raising=False)
    app = create_app()
    with TestClient(app) as client:
        st = client.get("/api/auth/status")
        assert st.status_code == 200
        assert st.json() == {"enabled": False, "authenticated": True}
        assert client.get("/api/dashboard").status_code == 200


def test_protected_mode_login_and_logout(monkeypatch):
    monkeypatch.setenv("MUSICDOCK_ACCESS_KEY", "iPhone17-Secret!")
    app = create_app()
    with TestClient(app) as client:
        # 1. 未登录时：PWA 与健康检查放行，数据接口拦截为 401
        assert client.get("/api/health").status_code == 200
        assert client.get("/manifest.webmanifest").status_code == 200
        assert client.get("/apple-touch-icon.png").status_code == 200
        assert client.get("/api/auth/status").json() == {"enabled": True, "authenticated": False}

        blocked = client.get("/api/dashboard")
        assert blocked.status_code == 401
        assert blocked.json()["auth_required"] is True
        assert client.get("/api/library").status_code == 401
        assert client.get("/api/ringtones").status_code == 401

        # 2. 错误密码拒绝
        bad = client.post("/api/auth/login", json={"password": "wrong"})
        assert bad.status_code == 401

        # 3. 正确密码下发 HttpOnly Cookie 并放行所有接口
        ok = client.post("/api/auth/login", json={"password": "iPhone17-Secret!"})
        assert ok.status_code == 200
        assert client.get("/api/auth/status").json() == {"enabled": True, "authenticated": True}
        assert client.get("/api/dashboard").status_code == 200
        assert client.get("/api/ringtones").status_code == 200

        # 4. 退出登录后重新上锁
        out = client.post("/api/auth/logout")
        assert out.status_code == 200
        assert client.get("/api/dashboard").status_code == 401
