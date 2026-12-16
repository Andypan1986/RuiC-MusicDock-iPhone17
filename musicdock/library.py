"""本地曲库：下载记录、自定义歌单、收藏与设置，SQLite 持久化。"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from .config import DB_PATH, MUSIC_DIR

_SCHEMA = """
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

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    cover_style TEXT DEFAULT 'rose',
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
            for key, value in _DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)",
                    (key, value),
                )
            conn.commit()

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
    ) -> dict[str, Any]:
        created_at = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO downloads
                (uid, source, source_id, title, artists, album, quality, ext,
                 path, size, duration, cover_url, provider, lyrics, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    created_at,
                ),
            )
            conn.commit()
            item_id = int(cursor.lastrowid)
        return self.get(item_id) or {}

    def get(self, item_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
                FROM downloads d
                LEFT JOIN favorites f ON f.item_id = d.id
                WHERE d.id = ?
                """,
                (item_id,),
            ).fetchone()
        return self._row(row)

    def get_many(self, item_ids: list[int]) -> list[dict[str, Any]]:
        clean = [int(i) for i in item_ids if isinstance(i, int) or str(i).isdigit()]
        if not clean:
            return []
        placeholders = ",".join("?" for _ in clean)
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
                FROM downloads d
                LEFT JOIN favorites f ON f.item_id = d.id
                WHERE d.id IN ({placeholders})
                """,
                clean,
            ).fetchall()
        by_id = {int(r["id"]): self._row(r) for r in rows}
        return [by_id[i] for i in clean if i in by_id and by_id[i] is not None]

    def list(
        self,
        limit: int = 200,
        query: str = "",
        favorites_only: bool = False,
    ) -> list[dict[str, Any]]:
        sql = """
            SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite
            FROM downloads d
            LEFT JOIN favorites f ON f.item_id = d.id
        """
        clauses: list[str] = []
        params: list[Any] = []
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

    def delete(self, item_id: int) -> dict[str, Any] | None:
        item = self.get(item_id)
        if not item:
            return None
        with self._connect() as conn:
            conn.execute("DELETE FROM downloads WHERE id = ?", (item_id,))
            conn.commit()
        return item

    def stats(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS count,
                    COALESCE(SUM(size), 0) AS size,
                    COALESCE(SUM(CASE WHEN LOWER(COALESCE(quality, '')) = 'flac'
                                        OR LOWER(COALESCE(ext, '')) IN ('flac', 'wav', 'aiff')
                                      THEN 1 ELSE 0 END), 0) AS lossless_count
                FROM downloads
                """
            ).fetchone()
            fav_row = conn.execute("SELECT COUNT(*) AS count FROM favorites").fetchone()
            pl_row = conn.execute("SELECT COUNT(*) AS count FROM playlists").fetchone()
        return {
            "count": int(row["count"]),
            "size": int(row["size"]),
            "lossless_count": int(row["lossless_count"]),
            "favorites_count": int(fav_row["count"]),
            "playlists_count": int(pl_row["count"]),
        }

    # ---------- 收藏（我喜欢的音乐） ----------

    def set_favorite(self, item_id: int, favorite: bool | None = None) -> dict[str, Any] | None:
        item = self.get(item_id)
        if not item:
            return None
        target = (not item["is_favorite"]) if favorite is None else bool(favorite)
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            if target:
                conn.execute(
                    "INSERT OR IGNORE INTO favorites(item_id, created_at) VALUES(?, ?)",
                    (item_id, now),
                )
            else:
                conn.execute("DELETE FROM favorites WHERE item_id = ?", (item_id,))
            conn.commit()
        return self.get(item_id)

    # ---------- 自定义歌单 ----------

    def list_playlists(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT p.*,
                       COUNT(pi.item_id) AS track_count,
                       COALESCE(SUM(d.duration), 0) AS total_duration
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                LEFT JOIN downloads d ON d.id = pi.item_id
                GROUP BY p.id
                ORDER BY datetime(p.updated_at) DESC, p.id DESC
                """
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

    def get_playlist(self, playlist_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
            if row is None:
                return None
            pl = dict(row)
            track_rows = conn.execute(
                """
                SELECT d.*, CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_favorite,
                       pi.position AS playlist_position, pi.added_at AS added_at
                FROM playlist_items pi
                JOIN downloads d ON d.id = pi.item_id
                LEFT JOIN favorites f ON f.item_id = d.id
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC, pi.added_at ASC
                """,
                (playlist_id,),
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
    ) -> dict[str, Any]:
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("歌单名称不能为空")
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT INTO playlists(name, description, cover_style, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (clean_name[:80], description.strip()[:300], cover_style or "rose", now, now),
            )
            playlist_id = int(cursor.lastrowid)
            conn.commit()
        if item_ids:
            self.add_playlist_items(playlist_id, item_ids)
        return self.get_playlist(playlist_id) or {}

    def update_playlist(
        self,
        playlist_id: int,
        *,
        name: str | None = None,
        description: str | None = None,
        cover_style: str | None = None,
    ) -> dict[str, Any] | None:
        current = self.get_playlist(playlist_id)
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
        return self.get_playlist(playlist_id)

    def delete_playlist(self, playlist_id: int) -> bool:
        with self._connect() as conn:
            cursor = conn.execute("DELETE FROM playlists WHERE id = ?", (playlist_id,))
            conn.commit()
            return cursor.rowcount > 0

    def add_playlist_items(self, playlist_id: int, item_ids: list[int]) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id):
            return None
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            pos_row = conn.execute(
                "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_items WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            pos = int(pos_row["max_pos"]) + 1
            added = 0
            for raw_id in item_ids:
                item_id = int(raw_id)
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
        return self.get_playlist(playlist_id)

    def remove_playlist_item(self, playlist_id: int, item_id: int) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id):
            return None
        now = datetime.now().isoformat(timespec="seconds")
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM playlist_items WHERE playlist_id = ? AND item_id = ?",
                (playlist_id, item_id),
            )
            conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            conn.commit()
        return self.get_playlist(playlist_id)

    def reorder_playlist_items(self, playlist_id: int, item_ids: list[int]) -> dict[str, Any] | None:
        if not self.get_playlist(playlist_id):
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
        return self.get_playlist(playlist_id)

    # ---------- 设置 ----------

    def settings(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        values = dict(_DEFAULT_SETTINGS)
        values.update({row["key"]: row["value"] for row in rows})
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
