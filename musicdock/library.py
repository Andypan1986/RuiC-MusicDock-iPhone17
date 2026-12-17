"""本地曲库：多用户账号、下载记录、自定义歌单、收藏与设置，SQLite 持久化。

升级兼容性保证：
- 所有表采用 `CREATE TABLE IF NOT EXISTS` 与幂等 `ALTER TABLE ADD COLUMN` 增量迁移；
- 每次更新 Dashboard 不会清空或覆盖任何用户的歌单、收藏与已下载歌曲；
- 启动时自动确保主管理员 `ipan`（默认密码 `159357`）存在。
"""

from __future__ import annotations

import json
import secrets
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from .auth import DEFAULT_ADMIN_PASSWORD, DEFAULT_ADMIN_USERNAME, hash_password, verify_password_hash
from .config import DB_PATH, MUSIC_DIR

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uid TEXT NOT NULL,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artists TEXT NOT NULL,
    album TEXT,
    quality TEXT,
    ext TEXT,
    path TEXT NOT NULL UNIQUE,
    size INTEGER DEFAULT 0,
    duration INTEGER DEFAULT 0,
    cover_url TEXT,
    provider TEXT,
    lyrics INTEGER DEFAULT 0,
    owner_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_downloads_created ON downloads(created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
    item_id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    FOREIGN KEY (item_id) REFERENCES downloads(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_favorites (
    owner_id TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, item_id),
    FOREIGN KEY (item_id) REFERENCES downloads(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_favorites_owner ON user_favorites(owner_id);

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    cover_style TEXT DEFAULT 'rose',
    owner_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_updated ON playlists(updated_at DESC);

CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (playlist_id, item_id),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    FOREIGN KEY (item_id) REFERENCES downloads(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_order ON playlist_items(playlist_id, position ASC, added_at ASC);
"""

_DEFAULT_SETTINGS = {
    "save_dir": str(MUSIC_DIR),
    "concurrency": "2",
    "mirror_enabled": "1",
    "quality_pref": "lossless",
    "itunes_auto_import": "0",
    "itunes_dir": "",
    "apple_export_compat": "apple",
}


def _owner_filter(col: str, owner_id: str | None) -> tuple[str, list[Any]]:
    """构造归属过滤条件：
    - None：不限归属（供内部工具/单元测试直接查询）；
    - user:<id>：严格只看本人数据，彻底隔离；
    - guest:<id>：看本访客数据及未归属的直接入库测试数据，互不串访客和注册用户。
    """
    if owner_id is None:
        return "", []
    if owner_id.startswith("guest:"):
        return f"({col} = ? OR {col} = '')", [owner_id]
    return f"{col} = ?", [owner_id]


class Library:
    def __init__(self, db_path: Path | str = DB_PATH) -> None:
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.init()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        return conn

    def init(self) -> None:
        with self._connect() as conn:
            conn.executescript(_SCHEMA)

            # 幂等列迁移：兼容旧版本数据库（绝不丢弃已有歌单与歌曲）
            dl_cols = {row["name"] for row in conn.execute("PRAGMA table_info(downloads)").fetchall()}
            migrated_downloads = False
            if "owner_id" not in dl_cols:
                conn.execute("ALTER TABLE downloads ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''")
                migrated_downloads = True
            conn.execute("CREATE INDEX IF NOT EXISTS idx_downloads_owner ON downloads(owner_id, created_at DESC)")

            pl_cols = {row["name"] for row in conn.execute("PRAGMA table_info(playlists)").fetchall()}
            migrated_playlists = False
            if "owner_id" not in pl_cols:
                conn.execute("ALTER TABLE playlists ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''")
                migrated_playlists = True
            conn.execute("CREATE INDEX IF NOT EXISTS idx_playlists_owner ON playlists(owner_id, updated_at DESC)")

            for key, value in _DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)",
                    (key, value),
                )

            # 持久化随机签名密钥，确保容器重启或更新后用户登录态不失效
            conn.execute(
                "INSERT OR IGNORE INTO settings(key, value) VALUES('auth_secret', ?)",
                (secrets.token_hex(32),),
            )

            # 确保主管理员 ipan（密码 159357）存在；如已存在则保留原密码与数据
            admin_row = conn.execute(
                "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
                (DEFAULT_ADMIN_USERNAME,),
            ).fetchone()
            if admin_row is None:
                now = datetime.now().isoformat(timespec="seconds")
                cur = conn.execute(
                    """
                    INSERT INTO users(username, password_hash, is_admin, created_at)
                    VALUES (?, ?, 1, ?)
                    """,
                    (DEFAULT_ADMIN_USERNAME, hash_password(DEFAULT_ADMIN_PASSWORD), now),
                )
                admin_id = int(cur.lastrowid)
            else:
                admin_id = int(admin_row["id"])
                conn.execute("UPDATE users SET is_admin = 1 WHERE id = ?", (admin_id,))

            admin_owner = f"user:{admin_id}"
            # 仅在从旧版无 owner_id 库首次升级时，将历史曲库与歌单平滑归属到主管理员
            if migrated_downloads:
                conn.execute("UPDATE downloads SET owner_id = ? WHERE owner_id = ''", (admin_owner,))
            if migrated_playlists:
                conn.execute("UPDATE playlists SET owner_id = ? WHERE owner_id = ''", (admin_owner,))

            # 将旧 favorites 表记录迁移至 user_favorites
            conn.execute(
                """
                INSERT OR IGNORE INTO user_favorites(owner_id, item_id, created_at)
                SELECT COALESCE(NULLIF(d.owner_id, ''), ?), f.item_id, f.created_at
                FROM favorites f
                JOIN downloads d ON d.id = f.item_id
                """,
                (admin_owner,),
            )

            conn.commit()

    def auth_secret(self) -> str:
        with self._connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = 'auth_secret'").fetchone()
        return str(row["value"]) if row else ""

    # ---------- 用户账号与主管理员 ----------

    @staticmethod
    def _safe_user(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return {
            "id": int(row["id"]),
            "username": str(row["username"]),
            "is_admin": bool(row["is_admin"]),
            "created_at": str(row["created_at"]),
            "owner_id": f"user:{int(row['id'])}",
        }

    def register_user(self, username: str, password: str) -> dict[str, Any]:
        clean = username.strip()
        if len(clean) < 2 or len(clean) > 32:
            raise ValueError("用户名长度需在 2 到 32 个字符之间")
        if any(ch.isspace() for ch in clean):
            raise ValueError("用户名不能包含空格")
        if len(password) < 4 or len(password) > 128:
            raise ValueError("密码长度需在 4 到 128 位之间")

        now = datetime.now().isoformat(timespec="seconds")
        pw_hash = hash_password(password)
        with self._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM users WHERE username = ? COLLATE NOCASE", (clean,)
            ).fetchone()
            if exists:
                raise ValueError("该用户名已被注册，请换一个")
            cur = conn.execute(
                """
                INSERT INTO users(username, password_hash, is_admin, created_at)
                VALUES (?, ?, 0, ?)
                """,
                (clean, pw_hash, now),
            )
            user_id = int(cur.lastrowid)
            conn.commit()
        return self.get_user(user_id) or {}

    def authenticate_user(self, username: str, password: str) -> dict[str, Any] | None:
        clean = username.strip()
        if not clean or not password:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE username = ? COLLATE NOCASE", (clean,)
            ).fetchone()
        if row is None:
            return None
        if not verify_password_hash(password, str(row["password_hash"])):
            return None
        return self._safe_user(row)

    def get_user(self, user_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
        return self._safe_user(row)

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE username = ? COLLATE NOCASE", (username.strip(),)
            ).fetchone()
        return self._safe_user(row)

    def list_users(self) -> list[dict[str, Any]]:
        """供主管理员 ipan 查看全部注册用户及其曲库/歌单统计。"""
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, username, is_admin, created_at FROM users ORDER BY is_admin DESC, id ASC"
            ).fetchall()
            result: list[dict[str, Any]] = []
            for row in rows:
                uid = int(row["id"])
                oid = f"user:{uid}"
                dl = conn.execute(
                    "SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS s FROM downloads WHERE owner_id = ?",
                    (oid,),
                ).fetchone()
                pl = conn.execute(
                    "SELECT COUNT(*) AS c FROM playlists WHERE owner_id = ?", (oid,)
                ).fetchone()
                result.append(
                    {
                        "id": uid,
                        "username": str(row["username"]),
                        "is_admin": bool(row["is_admin"]),
                        "created_at": str(row["created_at"]),
                        "owner_id": oid,
                        "track_count": int(dl["c"] or 0),
                        "storage_size": int(dl["s"] or 0),
                        "playlist_count": int(pl["c"] or 0),
                    }
                )
        return result

    def delete_user(self, user_id: int) -> dict[str, Any] | None:
        """删除普通用户并级联清理其曲库、歌单与收藏记录，返回该用户关联的磁盘文件路径列表。"""
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
            if row is None:
                return None
            if bool(row["is_admin"]) or str(row["username"]).lower() == DEFAULT_ADMIN_USERNAME:
                raise ValueError("不能删除主管理员账号")
            oid = f"user:{int(user_id)}"
            file_rows = conn.execute(
                "SELECT path FROM downloads WHERE owner_id = ?", (oid,)
            ).fetchall()
            file_paths = [str(r["path"]) for r in file_rows if r["path"]]
            conn.execute("DELETE FROM user_favorites WHERE owner_id = ?", (oid,))
            conn.execute("DELETE FROM playlists WHERE owner_id = ?", (oid,))
            conn.execute("DELETE FROM downloads WHERE owner_id = ?", (oid,))
            conn.execute("DELETE FROM users WHERE id = ?", (int(user_id),))
            conn.commit()
        return {
            "id": int(row["id"]),
            "username": str(row["username"]),
            "owner_id": oid,
            "file_paths": file_paths,
        }

    def migrate_guest_data(self, guest_owner_id: str, user_owner_id: str) -> dict[str, int]:
        """将未注册试用期间的下载歌曲、自定义歌单和收藏无缝合并到新注册/登录的账号下。"""
        if not guest_owner_id.startswith("guest:") or not user_owner_id.startswith("user:"):
            return {"tracks": 0, "playlists": 0, "favorites": 0}
        with self._connect() as conn:
            cur_dl = conn.execute(
                "UPDATE downloads SET owner_id = ? WHERE owner_id = ?",
                (user_owner_id, guest_owner_id),
            )
            cur_pl = conn.execute(
                "UPDATE playlists SET owner_id = ? WHERE owner_id = ?",
                (user_owner_id, guest_owner_id),
            )
            cur_fav = conn.execute(
                """
                INSERT OR IGNORE INTO user_favorites(owner_id, item_id, created_at)
                SELECT ?, item_id, created_at FROM user_favorites WHERE owner_id = ?
                """,
                (user_owner_id, guest_owner_id),
            )
            conn.execute("DELETE FROM user_favorites WHERE owner_id = ?", (guest_owner_id,))
            conn.commit()
        return {
            "tracks": cur_dl.rowcount,
            "playlists": cur_pl.rowcount,
            "favorites": cur_fav.rowcount,
        }

    # ---------- 曲库（按 owner_id 隔离） ----------

    def add(
        self,
        *,
        uid: str,
        source: str,
        source_id: str,
        title: str,
        artists: list[str],
        album: str,
        quality: str,
        ext: str,
        path: Path,
        size: int,
        duration: int,
        cover_url: str,
        provider: str,
        lyrics: bool,
        owner_id: str = "",
    ) -> dict[str, Any]:
        created_at = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO downloads
                (uid, source, source_id, title, artists, album, quality, ext,
                 path, size, duration, cover_url, provider, lyrics, owner_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    uid,
                    source,
                    source_id,
                    title,
                    json.dumps(artists, ensure_ascii=False),
                    album,
                    quality,
                    ext,
                    str(path),
                    int(size),
                    int(duration),
                    cover_url,
                    provider,
                    1 if lyrics else 0,
                    owner_id or "",
                    created_at,
                ),
            )
            conn.commit()
            item_id = int(cursor.lastrowid)
        return self.get(item_id, owner_id=owner_id or None) or {}

    def get(self, item_id: int, owner_id: str | None = None) -> dict[str, Any] | None:
        where_parts = ["d.id = ?"]
        params: list[Any] = []
        if owner_id is not None:
            fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id AND f.owner_id = ?"
            params.append(owner_id)
        else:
            fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id"
        params.append(item_id)
        clause, oparams = _owner_filter("d.owner_id", owner_id)
        if clause:
            where_parts.append(clause)
            params.extend(oparams)
        with self._connect() as conn:
            row = conn.execute(
                f"""
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
                FROM downloads d
                {fav_join}
                WHERE {' AND '.join(where_parts)}
                LIMIT 1
                """,
                params,
            ).fetchone()
        return self._row(row)

    def get_many(self, item_ids: list[int], owner_id: str | None = None) -> list[dict[str, Any]]:
        clean = [int(i) for i in item_ids if isinstance(i, int) or str(i).isdigit()]
        if not clean:
            return []
        placeholders = ",".join("?" for _ in clean)
        params: list[Any] = []
        if owner_id is not None:
            fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id AND f.owner_id = ?"
            params.append(owner_id)
        else:
            fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id"
        where_parts = [f"d.id IN ({placeholders})"]
        params.extend(clean)
        clause, oparams = _owner_filter("d.owner_id", owner_id)
        if clause:
            where_parts.append(clause)
            params.extend(oparams)
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
                FROM downloads d
                {fav_join}
                WHERE {' AND '.join(where_parts)}
                """,
                params,
            ).fetchall()
        by_id = {int(r["id"]): self._row(r) for r in rows}
        return [by_id[i] for i in clean if i in by_id and by_id[i] is not None]

    def list(
        self,
        limit: int = 200,
        query: str = "",
        favorites_only: bool = False,
        owner_id: str | None = None,
    ) -> list[dict[str, Any]]:
        params: list[Any] = []
        if owner_id is not None:
            fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id AND f.owner_id = ?"
            params.append(owner_id)
        else:
            fav_join = "LEFT JOIN (SELECT DISTINCT item_id FROM user_favorites) f ON f.item_id = d.id"

        sql = f"""
            SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
            FROM downloads d
            {fav_join}
        """
        clauses: list[str] = []
        oclause, oparams = _owner_filter("d.owner_id", owner_id)
        if oclause:
            clauses.append(oclause)
            params.extend(oparams)
        if favorites_only:
            clauses.append("f.item_id IS NOT NULL")
        if query:
            clauses.append("(d.title LIKE ? OR d.artists LIKE ? OR d.album LIKE ?)")
            like = f"%{query}%"
            params.extend([like, like, like])
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY datetime(d.created_at) DESC, d.id DESC LIMIT ?"
        params.append(max(1, min(limit, 1000)))
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._row(row) for row in rows if row]

    def list_uids(self, owner_id: str | None = None) -> list[str]:
        clause, params = _owner_filter("owner_id", owner_id)
        sql = "SELECT DISTINCT uid FROM downloads"
        if clause:
            sql += f" WHERE {clause}"
        with self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [str(r["uid"]) for r in rows if r["uid"]]

    def delete(self, item_id: int, owner_id: str | None = None) -> dict[str, Any] | None:
        item = self.get(item_id, owner_id=owner_id)
        if not item:
            return None
        with self._connect() as conn:
            conn.execute("DELETE FROM downloads WHERE id = ?", (item_id,))
            conn.commit()
        return item

    def stats(self, owner_id: str | None = None) -> dict[str, Any]:
        dl_clause, dl_params = _owner_filter("owner_id", owner_id)
        dl_where = f"WHERE {dl_clause}" if dl_clause else ""
        pl_clause, pl_params = _owner_filter("owner_id", owner_id)
        pl_where = f"WHERE {pl_clause}" if pl_clause else ""
        with self._connect() as conn:
            row = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS count,
                    COALESCE(SUM(size), 0) AS size,
                    COALESCE(SUM(CASE WHEN LOWER(COALESCE(quality, '')) = 'flac'
                                        OR LOWER(COALESCE(ext, '')) IN ('flac', 'wav', 'aiff')
                                      THEN 1 ELSE 0 END), 0) AS lossless_count
                FROM downloads
                {dl_where}
                """,
                dl_params,
            ).fetchone()
            if owner_id is not None:
                fav_row = conn.execute(
                    "SELECT COUNT(*) AS count FROM user_favorites WHERE owner_id = ?",
                    (owner_id,),
                ).fetchone()
            else:
                fav_row = conn.execute("SELECT COUNT(*) AS count FROM user_favorites").fetchone()
            pl_row = conn.execute(
                f"SELECT COUNT(*) AS count FROM playlists {pl_where}",
                pl_params,
            ).fetchone()
        return {
            "count": int(row["count"]),
            "size": int(row["size"]),
            "lossless_count": int(row["lossless_count"]),
            "favorites_count": int(fav_row["count"]),
            "playlists_count": int(pl_row["count"]),
        }

    # ---------- 收藏（我喜欢的音乐） ----------

    def set_favorite(
        self,
        item_id: int,
        favorite: bool | None = None,
        owner_id: str | None = None,
    ) -> dict[str, Any] | None:
        item = self.get(item_id, owner_id=owner_id)
        if not item:
            return None
        fav_owner = owner_id if owner_id is not None else str(item.get("owner_id") or "")
        target = (not item["is_favorite"]) if favorite is None else bool(favorite)
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            if target:
                conn.execute(
                    "INSERT OR IGNORE INTO user_favorites(owner_id, item_id, created_at) VALUES(?, ?, ?)",
                    (fav_owner, item_id, now),
                )
            else:
                conn.execute(
                    "DELETE FROM user_favorites WHERE owner_id = ? AND item_id = ?",
                    (fav_owner, item_id),
                )
            conn.commit()
        return self.get(item_id, owner_id=owner_id)

    # ---------- 自定义歌单（按 owner_id 隔离） ----------

    def list_playlists(self, owner_id: str | None = None) -> list[dict[str, Any]]:
        clause, params = _owner_filter("p.owner_id", owner_id)
        where = f"WHERE {clause}" if clause else ""
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT p.*,
                       COUNT(pi.item_id) AS track_count,
                       COALESCE(SUM(d.duration), 0) AS total_duration
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                LEFT JOIN downloads d ON d.id = pi.item_id
                {where}
                GROUP BY p.id
                ORDER BY datetime(p.updated_at) DESC, p.id DESC
                """,
                params,
            ).fetchall()
            result: list[dict[str, Any]] = []
            for row in rows:
                pl = dict(row)
                cover_rows = conn.execute(
                    """
                    SELECT d.id, d.cover_url
                    FROM playlist_items pi
                    JOIN downloads d ON d.id = pi.item_id
                    WHERE pi.playlist_id = ?
                    ORDER BY pi.position ASC, pi.added_at ASC
                    LIMIT 4
                    """,
                    (pl["id"],),
                ).fetchall()
                pl["cover_ids"] = [int(r["id"]) for r in cover_rows]
                pl["covers"] = [f"/api/library/{int(r['id'])}/cover?inline=1" for r in cover_rows]
                pl["track_count"] = int(pl["track_count"] or 0)
                pl["total_duration"] = int(pl["total_duration"] or 0)
                result.append(pl)
        return result

    def get_playlist(self, playlist_id: int, owner_id: str | None = None) -> dict[str, Any] | None:
        where_parts = ["id = ?"]
        params: list[Any] = [playlist_id]
        clause, oparams = _owner_filter("owner_id", owner_id)
        if clause:
            where_parts.append(clause)
            params.extend(oparams)
        with self._connect() as conn:
            row = conn.execute(
                f"SELECT * FROM playlists WHERE {' AND '.join(where_parts)}", params
            ).fetchone()
            if row is None:
                return None
            pl = dict(row)
            tparams: list[Any] = []
            if owner_id is not None:
                fav_join = "LEFT JOIN user_favorites f ON f.item_id = d.id AND f.owner_id = ?"
                tparams.append(owner_id)
            else:
                fav_join = "LEFT JOIN (SELECT DISTINCT item_id FROM user_favorites) f ON f.item_id = d.id"
            tparams.append(playlist_id)
            track_rows = conn.execute(
                f"""
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite,
                       pi.position AS playlist_position, pi.added_at AS added_at
                FROM playlist_items pi
                JOIN downloads d ON d.id = pi.item_id
                {fav_join}
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC, pi.added_at ASC
                """,
                tparams,
            ).fetchall()
        items = [self._row(r) for r in track_rows if r]
        pl["items"] = items
        pl["track_count"] = len(items)
        pl["total_duration"] = sum(int(i.get("duration") or 0) for i in items)
        pl["covers"] = [f"/api/library/{i['id']}/cover?inline=1" for i in items[:4]]
        return pl

    def create_playlist(
        self,
        *,
        name: str,
        description: str = "",
        cover_style: str = "rose",
        item_ids: list[int] | None = None,
        owner_id: str = "",
    ) -> dict[str, Any]:
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("歌单名称不能为空")
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO playlists(name, description, cover_style, owner_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (clean_name[:80], description.strip()[:300], cover_style or "rose", owner_id or "", now, now),
            )
            playlist_id = int(cursor.lastrowid)
            conn.commit()
        if item_ids:
            self.add_playlist_items(playlist_id, item_ids, owner_id=owner_id or None)
        return self.get_playlist(playlist_id, owner_id=owner_id or None) or {}

    def update_playlist(
        self,
        playlist_id: int,
        *,
        name: str | None = None,
        description: str | None = None,
        cover_style: str | None = None,
        owner_id: str | None = None,
    ) -> dict[str, Any] | None:
        current = self.get_playlist(playlist_id, owner_id=owner_id)
        if not current:
            return None
        new_name = current["name"] if name is None else name.strip()
        if not new_name:
            raise ValueError("歌单名称不能为空")
        new_desc = current["description"] if description is None else description.strip()
        new_style = current["cover_style"] if cover_style is None else (cover_style or "rose")
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE playlists
                SET name = ?, description = ?, cover_style = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_name[:80], new_desc[:300], new_style, now, playlist_id),
            )
            conn.commit()
        return self.get_playlist(playlist_id, owner_id=owner_id)

    def delete_playlist(self, playlist_id: int, owner_id: str | None = None) -> bool:
        if not self.get_playlist(playlist_id, owner_id=owner_id):
            return False
        with self._connect() as conn:
            cursor = conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
            conn.commit()
            return cursor.rowcount > 0

    def add_playlist_items(
        self, playlist_id: int, item_ids: list[int], owner_id: str | None = None
    ) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id, owner_id=owner_id):
            return None
        now = datetime.now().isoformat(timespec="seconds")
        oclause, oparams = _owner_filter("owner_id", owner_id)
        with self._connect() as conn:
            pos_row = conn.execute(
                "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_items WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            pos = int(pos_row["max_pos"]) + 1
            added = 0
            for raw_id in item_ids:
                item_id = int(raw_id)
                if oclause:
                    exists = conn.execute(
                        f"SELECT 1 FROM downloads WHERE id = ? AND {oclause}",
                        [item_id, *oparams],
                    ).fetchone()
                else:
                    exists = conn.execute("SELECT 1 FROM downloads WHERE id = ?", (item_id,)).fetchone()
                if not exists:
                    continue
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO playlist_items(playlist_id, item_id, position, added_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (playlist_id, item_id, pos, now),
                )
                if cur.rowcount > 0:
                    pos += 1
                    added += 1
            if added:
                conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            conn.commit()
        return self.get_playlist(playlist_id, owner_id=owner_id)

    def remove_playlist_item(
        self, playlist_id: int, item_id: int, owner_id: str | None = None
    ) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id, owner_id=owner_id):
            return None
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM playlist_items WHERE playlist_id = ? AND item_id = ?",
                (playlist_id, item_id),
            )
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            conn.commit()
        return self.get_playlist(playlist_id, owner_id=owner_id)

    def reorder_playlist_items(
        self, playlist_id: int, item_ids: list[int], owner_id: str | None = None
    ) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id, owner_id=owner_id):
            return None
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            for index, raw_id in enumerate(item_ids):
                conn.execute(
                    "UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND item_id = ?",
                    (index, playlist_id, int(raw_id)),
                )
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            conn.commit()
        return self.get_playlist(playlist_id, owner_id=owner_id)

    # ---------- 设置 ----------

    def settings(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        values = dict(_DEFAULT_SETTINGS)
        for row in rows:
            if row["key"] in _DEFAULT_SETTINGS:
                values[row["key"]] = row["value"]
        return values

    def save_settings(self, updates: dict[str, str]) -> dict[str, str]:
        allowed = set(_DEFAULT_SETTINGS)
        with self._connect() as conn:
            for key, value in updates.items():
                if key not in allowed:
                    continue
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES(?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (key, str(value)),
                )
            conn.commit()
        return self.settings()

    @staticmethod
    def _row(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        item = dict(row)
        try:
            item["artists"] = json.loads(item.get("artists") or "[]")
        except json.JSONDecodeError:
            item["artists"] = [item.get("artists") or "未知艺术家"]
        item["artist_text"] = " / ".join(item["artists"])
        item["lyrics"] = bool(item.get("lyrics"))
        item["is_favorite"] = bool(item.get("is_favorite"))
        item["exists"] = Path(item["path"]).exists() if item.get("path") else False
        return item
