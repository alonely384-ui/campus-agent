"""D22 personal reading workspace: folders, stars, bookmarks, annotations, export.

Registered users are persisted in an explicit SQLite file, scoped by
``owner_key``.  Every query includes the owner key, so one user can never read,
update, delete or export another user's records.  Guests intentionally use the
browser-local helper instead; ``owner_from_session`` refuses guest writes to
the server store rather than putting guest data in shared or anonymous SQLite.
"""
from __future__ import annotations

import json
import math
import sqlite3
import threading
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

DEFAULT_FOLDER_NAME = "默认收藏"
MAX_FOLDER_NAME = 80
MAX_FILENAME = 240
MAX_TITLE = 320
MAX_QUOTE = 12000
MAX_TRANSLATION = 12000
MAX_NOTE = 8000
MAX_RECTS = 200
_ALLOWED_SCOPES = {"paper", "folder", "selection"}


class WorkspaceError(ValueError):
    """Base error with stable code for API integration."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class WorkspaceNotFound(WorkspaceError):
    pass


class WorkspaceGuestLocalOnly(WorkspaceError):
    pass


def owner_from_session(user_id: Any, role: Any) -> str:
    """Derive trusted owner namespace; guests stay in browser localStorage."""
    role_value = str(role or "").strip().lower()
    if role_value in {"", "guest", "anonymous", "匿名"} or user_id is None:
        raise WorkspaceGuestLocalOnly(
            "guest_local_only", "游客收藏、批注与书签仅保存在浏览器本地，不写入服务器"
        )
    raw = str(user_id).strip()
    if not raw:
        raise WorkspaceGuestLocalOnly("guest_local_only", "缺少登录用户身份，仅可使用浏览器本地收藏")
    return f"user:{raw}"


def _now(clock: Any | None = None) -> str:
    if callable(clock):
        value = clock()
        if isinstance(value, str):
            return value
        if isinstance(value, (int, float)):
            return datetime.fromtimestamp(float(value), UTC).isoformat()
    return datetime.now(UTC).isoformat()


def _clean_owner(owner_key: Any) -> str:
    value = str(owner_key if owner_key is not None else "").strip()
    if not value or len(value) > 200 or any(ord(ch) < 32 for ch in value):
        raise WorkspaceError("invalid_owner", "必须提供有效的用户隔离标识")
    if value.startswith("guest:") or value in {"guest", "anonymous"}:
        raise WorkspaceGuestLocalOnly("guest_local_only", "游客数据必须保存在浏览器本地")
    return value


def _clean_filename(filename: Any) -> str:
    value = str(filename or "").strip()
    if not value or len(value) > MAX_FILENAME:
        raise WorkspaceError("invalid_filename", "文件名不能为空且不能超过长度限制")
    if value in {".", ".."} or "/" in value or "\\" in value or ":" in value or "\x00" in value:
        raise WorkspaceError("invalid_filename", "文件名必须是单个安全文件名")
    if any(ord(ch) < 32 for ch in value):
        raise WorkspaceError("invalid_filename", "文件名包含控制字符")
    return value


def _clean_text(value: Any, *, limit: int, field: str, required: bool = False) -> str:
    text = "" if value is None else str(value).strip()
    if required and not text:
        raise WorkspaceError(f"invalid_{field}", f"{field} 不能为空")
    if len(text) > limit:
        raise WorkspaceError(f"invalid_{field}", f"{field} 超过长度限制")
    if any(ord(ch) < 32 and ch not in "\n\r\t" for ch in text):
        raise WorkspaceError(f"invalid_{field}", f"{field} 包含控制字符")
    return text


def _clean_folder_name(value: Any) -> str:
    name = _clean_text(value, limit=MAX_FOLDER_NAME, field="folder_name", required=True)
    if any(ch in name for ch in "\r\n\t"):
        raise WorkspaceError("invalid_folder_name", "文件夹名称不能包含换行或制表符")
    return name


def _clean_page(value: Any) -> int:
    if isinstance(value, bool):
        raise WorkspaceError("invalid_page", "页码必须是正整数")
    try:
        page = int(value)
    except (TypeError, ValueError) as exc:
        raise WorkspaceError("invalid_page", "页码必须是正整数") from exc
    if page < 1 or page > 100000:
        raise WorkspaceError("invalid_page", "页码必须是 1 到 100000 的整数")
    return page


def _clean_offset(value: Any) -> float:
    if isinstance(value, bool):
        raise WorkspaceError("invalid_offset", "页内位置必须是 0 到 1 之间的小数")
    try:
        offset = float(value)
    except (TypeError, ValueError) as exc:
        raise WorkspaceError("invalid_offset", "页内位置必须是 0 到 1 之间的小数") from exc
    if not math.isfinite(offset) or offset < 0 or offset > 1:
        raise WorkspaceError("invalid_offset", "页内位置必须是 0 到 1 之间的小数")
    return round(offset, 6)


def _clean_int(value: Any, *, field: str, minimum: int = 0) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise WorkspaceError(f"invalid_{field}", f"{field} 必须是非负整数")
    try:
        number = int(value)
    except (TypeError, ValueError) as exc:
        raise WorkspaceError(f"invalid_{field}", f"{field} 必须是非负整数") from exc
    if number < minimum:
        raise WorkspaceError(f"invalid_{field}", f"{field} 必须是不小于 {minimum} 的整数")
    return number


def _clean_rects(value: Any) -> list[list[float]]:
    if value is None:
        return []
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        raise WorkspaceError("invalid_rects", "rects 必须是矩形坐标数组")
    if len(value) > MAX_RECTS:
        raise WorkspaceError("invalid_rects", "矩形数量超过限制")
    out: list[list[float]] = []
    for row in value:
        if not isinstance(row, Sequence) or isinstance(row, (str, bytes)) or len(row) != 4:
            raise WorkspaceError("invalid_rects", "每个矩形必须包含 4 个坐标")
        nums: list[float] = []
        for item in row:
            if isinstance(item, bool):
                raise WorkspaceError("invalid_rects", "矩形坐标必须是数字")
            try:
                number = float(item)
            except (TypeError, ValueError) as exc:
                raise WorkspaceError("invalid_rects", "矩形坐标必须是数字") from exc
            if not math.isfinite(number):
                raise WorkspaceError("invalid_rects", "矩形坐标必须是有限数字")
            nums.append(round(number, 4))
        out.append(nums)
    return out


def _clean_id_list(values: Any, *, field: str = "ids") -> list[str]:
    if values is None:
        return []
    if isinstance(values, (str, bytes)):
        values = [values]
    try:
        seq = list(values)
    except TypeError as exc:
        raise WorkspaceError(f"invalid_{field}", f"{field} 必须是字符串数组") from exc
    out: list[str] = []
    seen: set[str] = set()
    for item in seq:
        text = str(item or "").strip()
        if not text or text in seen:
            continue
        if len(text) > 128 or any(ord(ch) < 32 for ch in text):
            raise WorkspaceError(f"invalid_{field}", f"{field} 含无效标识")
        seen.add(text)
        out.append(text)
    return out


def _row_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


def _decode_rects(raw: Any) -> list[list[float]]:
    try:
        value = json.loads(str(raw or "[]"))
    except (TypeError, ValueError):
        return []
    if not isinstance(value, list):
        return []
    return value

class ReaderWorkspaceStore:
    """SQLite-backed, owner-scoped collection/bookmark/annotation store."""

    def __init__(self, db_path: str | Path, *, clock: Any | None = None) -> None:
        raw = str(db_path or "").strip()
        if not raw:
            raise ValueError("必须显式提供阅读工作台数据库路径")
        self._memory = raw == ":memory:"
        if self._memory:
            self.db_path = Path(":memory:")
            self._shared_conn: sqlite3.Connection | None = None
        else:
            self.db_path = Path(raw).resolve()
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            self._shared_conn = None
        self.clock = clock
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        if self._memory:
            if self._shared_conn is None:
                self._shared_conn = sqlite3.connect(":memory:", timeout=10, check_same_thread=False)
                self._shared_conn.row_factory = sqlite3.Row
                self._shared_conn.execute("PRAGMA foreign_keys = ON")
            return self._shared_conn
        conn = sqlite3.connect(self.db_path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def close(self) -> None:
        if self._memory and self._shared_conn is not None:
            self._shared_conn.close()
            self._shared_conn = None

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS folders (
                    id TEXT PRIMARY KEY,
                    owner_key TEXT NOT NULL,
                    name TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(owner_key, name)
                );
                CREATE TABLE IF NOT EXISTS collection_items (
                    id TEXT PRIMARY KEY,
                    owner_key TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    starred INTEGER NOT NULL DEFAULT 1 CHECK(starred IN (0, 1)),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(owner_key, filename)
                );
                CREATE TABLE IF NOT EXISTS folder_items (
                    owner_key TEXT NOT NULL,
                    folder_id TEXT NOT NULL,
                    item_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (folder_id, item_id)
                );
                CREATE TABLE IF NOT EXISTS bookmarks (
                    id TEXT PRIMARY KEY,
                    owner_key TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    page INTEGER NOT NULL CHECK(page >= 1),
                    offset REAL NOT NULL CHECK(offset >= 0 AND offset <= 1),
                    title TEXT NOT NULL DEFAULT '',
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS annotations (
                    id TEXT PRIMARY KEY,
                    owner_key TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    page INTEGER NOT NULL CHECK(page >= 1),
                    quote TEXT NOT NULL,
                    translation TEXT NOT NULL DEFAULT '',
                    note TEXT NOT NULL DEFAULT '',
                    start_offset INTEGER,
                    end_offset INTEGER,
                    rects_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_folders_owner ON folders(owner_key);
                CREATE INDEX IF NOT EXISTS idx_items_owner_file ON collection_items(owner_key, filename);
                CREATE INDEX IF NOT EXISTS idx_folder_items_owner ON folder_items(owner_key, folder_id);
                CREATE INDEX IF NOT EXISTS idx_bookmarks_owner_file ON bookmarks(owner_key, filename, page);
                CREATE INDEX IF NOT EXISTS idx_annotations_owner_file ON annotations(owner_key, filename, page);
                """
            )

    def _ensure_default_folder(self, conn: sqlite3.Connection, owner: str, now: str) -> str:
        row = conn.execute(
            "SELECT id FROM folders WHERE owner_key = ? AND name = ?",
            (owner, DEFAULT_FOLDER_NAME),
        ).fetchone()
        if row:
            return str(row["id"])
        fid = "fld_" + uuid.uuid4().hex
        conn.execute(
            "INSERT INTO folders (id, owner_key, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (fid, owner, DEFAULT_FOLDER_NAME, now, now),
        )
        return fid

    def _folder_rows(self, conn: sqlite3.Connection, owner: str, folder_ids: Sequence[str]) -> list[sqlite3.Row]:
        if not folder_ids:
            return []
        marks = ",".join("?" for _ in folder_ids)
        rows = conn.execute(
            f"SELECT * FROM folders WHERE owner_key = ? AND id IN ({marks})",
            (owner, *folder_ids),
        ).fetchall()
        found = {str(row["id"]) for row in rows}
        if len(found) != len(set(folder_ids)):
            raise WorkspaceNotFound("folder_not_found", "文件夹不存在或不属于当前用户")
        by_id = {str(row["id"]): row for row in rows}
        return [by_id[fid] for fid in folder_ids]

    def _folder_items(self, conn: sqlite3.Connection, owner: str, item_id: str) -> list[str]:
        rows = conn.execute(
            "SELECT fi.folder_id FROM folder_items fi JOIN folders f "
            "ON f.id = fi.folder_id AND f.owner_key = fi.owner_key "
            "WHERE fi.owner_key = ? AND fi.item_id = ? ORDER BY f.created_at, f.id",
            (owner, item_id),
        ).fetchall()
        return [str(row["folder_id"]) for row in rows]

    def create_folder(self, owner_key: Any, name: str) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        clean_name = _clean_folder_name(name)
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT * FROM folders WHERE owner_key = ? AND name = ?", (owner, clean_name)
            ).fetchone()
            if existing:
                return dict(existing)
            fid = "fld_" + uuid.uuid4().hex
            conn.execute(
                "INSERT INTO folders (id, owner_key, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (fid, owner, clean_name, now, now),
            )
            row = conn.execute("SELECT * FROM folders WHERE id = ? AND owner_key = ?", (fid, owner)).fetchone()
            return dict(row)

    def list_folders(self, owner_key: Any) -> list[dict[str, Any]]:
        owner = _clean_owner(owner_key)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT f.id, f.name, f.created_at, f.updated_at, "
                "(SELECT COUNT(*) FROM folder_items fi WHERE fi.owner_key = f.owner_key AND fi.folder_id = f.id) AS item_count "
                "FROM folders f WHERE f.owner_key = ? ORDER BY f.created_at, f.id",
                (owner,),
            ).fetchall()
            return [dict(row) for row in rows]

    def delete_folder(self, owner_key: Any, folder_id: str) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        fid = str(folder_id or "").strip()
        if not fid:
            raise WorkspaceError("invalid_folder_id", "folder_id 不能为空")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM folders WHERE id = ? AND owner_key = ?", (fid, owner)
            ).fetchone()
            if not row:
                raise WorkspaceNotFound("folder_not_found", "文件夹不存在或不属于当前用户")
            conn.execute("DELETE FROM folder_items WHERE owner_key = ? AND folder_id = ?", (owner, fid))
            conn.execute("DELETE FROM folders WHERE id = ? AND owner_key = ?", (fid, owner))
            return {"id": fid, "deleted": True}

    def _item_payload(self, conn: sqlite3.Connection, owner: str, row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["starred"] = bool(item.get("starred"))
        item["folder_ids"] = self._folder_items(conn, owner, str(item["id"]))
        return item

    def add_to_collection(
        self,
        owner_key: Any,
        filename: str,
        *,
        title: str = "",
        folder_ids: Sequence[str] | None = None,
        starred: bool | None = None,
    ) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        clean_title = _clean_text(title, limit=MAX_TITLE, field="title")
        wanted_folders = _clean_id_list(folder_ids, field="folder_ids")
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            if wanted_folders:
                self._folder_rows(conn, owner, wanted_folders)
            else:
                wanted_folders = [self._ensure_default_folder(conn, owner, now)]
            row = conn.execute(
                "SELECT * FROM collection_items WHERE owner_key = ? AND filename = ?", (owner, safe_filename)
            ).fetchone()
            if row is None:
                item_id = "item_" + uuid.uuid4().hex
                star_value = 1 if (starred is None or bool(starred)) else 0
                conn.execute(
                    "INSERT INTO collection_items (id, owner_key, filename, title, starred, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (item_id, owner, safe_filename, clean_title or safe_filename, star_value, now, now),
                )
            else:
                item_id = str(row["id"])
                star_value = int(row["starred"]) if starred is None else (1 if bool(starred) else 0)
                new_title = clean_title or str(row["title"] or "")
                conn.execute(
                    "UPDATE collection_items SET title = ?, starred = ?, updated_at = ? "
                    "WHERE id = ? AND owner_key = ?",
                    (new_title, star_value, now, item_id, owner),
                )
            for fid in wanted_folders:
                conn.execute(
                    "INSERT OR IGNORE INTO folder_items (owner_key, folder_id, item_id, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (owner, fid, item_id, now),
                )
            updated = conn.execute(
                "SELECT * FROM collection_items WHERE id = ? AND owner_key = ?", (item_id, owner)
            ).fetchone()
            return self._item_payload(conn, owner, updated)

    def set_item_folders(self, owner_key: Any, filename: str, folder_ids: Sequence[str]) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        wanted = _clean_id_list(folder_ids, field="folder_ids")
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM collection_items WHERE owner_key = ? AND filename = ?", (owner, safe_filename)
            ).fetchone()
            if not row:
                raise WorkspaceNotFound("item_not_found", "收藏条目不存在或不属于当前用户")
            self._folder_rows(conn, owner, wanted)
            conn.execute(
                "DELETE FROM folder_items WHERE owner_key = ? AND item_id = ?", (owner, row["id"])
            )
            for fid in wanted:
                conn.execute(
                    "INSERT INTO folder_items (owner_key, folder_id, item_id, created_at) VALUES (?, ?, ?, ?)",
                    (owner, fid, row["id"], now),
                )
            conn.execute(
                "UPDATE collection_items SET updated_at = ? WHERE id = ? AND owner_key = ?",
                (now, row["id"], owner),
            )
            updated = conn.execute(
                "SELECT * FROM collection_items WHERE id = ? AND owner_key = ?", (row["id"], owner)
            ).fetchone()
            return self._item_payload(conn, owner, updated)

    def set_star(self, owner_key: Any, filename: str, starred: bool | None = None) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM collection_items WHERE owner_key = ? AND filename = ?", (owner, safe_filename)
            ).fetchone()
            if not row:
                raise WorkspaceNotFound("item_not_found", "收藏条目不存在或不属于当前用户")
            if starred is None:
                value = 0 if bool(row["starred"]) else 1
            else:
                value = 1 if bool(starred) else 0
            conn.execute(
                "UPDATE collection_items SET starred = ?, updated_at = ? WHERE id = ? AND owner_key = ?",
                (value, now, row["id"], owner),
            )
            updated = conn.execute(
                "SELECT * FROM collection_items WHERE id = ? AND owner_key = ?", (row["id"], owner)
            ).fetchone()
            return self._item_payload(conn, owner, updated)

    def remove_from_collection(self, owner_key: Any, filename: str, *, folder_id: str | None = None) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM collection_items WHERE owner_key = ? AND filename = ?", (owner, safe_filename)
            ).fetchone()
            if not row:
                raise WorkspaceNotFound("item_not_found", "收藏条目不存在或不属于当前用户")
            if folder_id:
                fid = str(folder_id).strip()
                self._folder_rows(conn, owner, [fid])
                conn.execute(
                    "DELETE FROM folder_items WHERE owner_key = ? AND item_id = ? AND folder_id = ?",
                    (owner, row["id"], fid),
                )
                return {"filename": safe_filename, "folder_id": fid, "removed": True}
            conn.execute("DELETE FROM folder_items WHERE owner_key = ? AND item_id = ?", (owner, row["id"]))
            conn.execute("DELETE FROM collection_items WHERE id = ? AND owner_key = ?", (row["id"], owner))
            return {"filename": safe_filename, "removed": True}

    def list_collection(
        self,
        owner_key: Any,
        *,
        folder_id: str | None = None,
        starred_only: bool = False,
        filename: str | None = None,
    ) -> list[dict[str, Any]]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename) if filename is not None else None
        fid = str(folder_id).strip() if folder_id else None
        with self._lock, self._connect() as conn:
            if fid:
                self._folder_rows(conn, owner, [fid])
            sql = "SELECT i.* FROM collection_items i"
            params: list[Any] = [owner]
            if fid:
                sql += " JOIN folder_items fi ON fi.item_id = i.id AND fi.owner_key = i.owner_key"
            sql += " WHERE i.owner_key = ?"
            if fid:
                sql += " AND fi.folder_id = ?"
                params.append(fid)
            if safe_filename:
                sql += " AND i.filename = ?"
                params.append(safe_filename)
            if starred_only:
                sql += " AND i.starred = 1"
            sql += " ORDER BY i.starred DESC, i.updated_at DESC, i.filename ASC"
            rows = conn.execute(sql, params).fetchall()
            return [self._item_payload(conn, owner, row) for row in rows]

    @staticmethod
    def _bookmark_payload(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["offset"] = float(item.get("offset") or 0.0)
        return item

    @staticmethod
    def _annotation_payload(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["rects"] = _decode_rects(item.pop("rects_json", "[]"))
        return item

    def add_bookmark(
        self,
        owner_key: Any,
        filename: str,
        page: Any,
        offset: Any = 0.0,
        *,
        title: str = "",
        note: str = "",
    ) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        safe_page = _clean_page(page)
        safe_offset = _clean_offset(offset)
        clean_title = _clean_text(title, limit=MAX_TITLE, field="title")
        clean_note = _clean_text(note, limit=MAX_NOTE, field="note")
        bid = "bmk_" + uuid.uuid4().hex
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO bookmarks (id, owner_key, filename, page, offset, title, note, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (bid, owner, safe_filename, safe_page, safe_offset, clean_title, clean_note, now, now),
            )
            row = conn.execute("SELECT * FROM bookmarks WHERE id = ? AND owner_key = ?", (bid, owner)).fetchone()
            return self._bookmark_payload(row)

    def update_bookmark(
        self,
        owner_key: Any,
        bookmark_id: str,
        *,
        page: Any | None = None,
        offset: Any | None = None,
        title: str | None = None,
        note: str | None = None,
    ) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        bid = str(bookmark_id or "").strip()
        if not bid:
            raise WorkspaceError("invalid_bookmark_id", "bookmark_id 不能为空")
        changes: list[str] = []
        params: list[Any] = []
        if page is not None:
            changes.append("page = ?")
            params.append(_clean_page(page))
        if offset is not None:
            changes.append("offset = ?")
            params.append(_clean_offset(offset))
        if title is not None:
            changes.append("title = ?")
            params.append(_clean_text(title, limit=MAX_TITLE, field="title"))
        if note is not None:
            changes.append("note = ?")
            params.append(_clean_text(note, limit=MAX_NOTE, field="note"))
        if not changes:
            raise WorkspaceError("empty_update", "没有需要更新的书签字段")
        changes.append("updated_at = ?")
        params.append(_now(self.clock))
        with self._lock, self._connect() as conn:
            exists = conn.execute(
                "SELECT id FROM bookmarks WHERE id = ? AND owner_key = ?", (bid, owner)
            ).fetchone()
            if not exists:
                raise WorkspaceNotFound("bookmark_not_found", "书签不存在或不属于当前用户")
            conn.execute(
                f"UPDATE bookmarks SET {', '.join(changes)} WHERE id = ? AND owner_key = ?",
                (*params, bid, owner),
            )
            row = conn.execute("SELECT * FROM bookmarks WHERE id = ? AND owner_key = ?", (bid, owner)).fetchone()
            return self._bookmark_payload(row)

    def delete_bookmark(self, owner_key: Any, bookmark_id: str) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        bid = str(bookmark_id or "").strip()
        if not bid:
            raise WorkspaceError("invalid_bookmark_id", "bookmark_id 不能为空")
        with self._lock, self._connect() as conn:
            cursor = conn.execute("DELETE FROM bookmarks WHERE id = ? AND owner_key = ?", (bid, owner))
            if cursor.rowcount == 0:
                raise WorkspaceNotFound("bookmark_not_found", "书签不存在或不属于当前用户")
            return {"id": bid, "deleted": True}

    def list_bookmarks(self, owner_key: Any, *, filename: str | None = None) -> list[dict[str, Any]]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename) if filename is not None else None
        sql = "SELECT * FROM bookmarks WHERE owner_key = ?"
        params: list[Any] = [owner]
        if safe_filename:
            sql += " AND filename = ?"
            params.append(safe_filename)
        sql += " ORDER BY filename ASC, page ASC, offset ASC, created_at ASC"
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._bookmark_payload(row) for row in rows]

    def add_annotation(
        self,
        owner_key: Any,
        filename: str,
        page: Any,
        quote: str,
        *,
        translation: str = "",
        note: str = "",
        start_offset: Any = None,
        end_offset: Any = None,
        rects: Any = None,
    ) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename)
        safe_page = _clean_page(page)
        clean_quote = _clean_text(quote, limit=MAX_QUOTE, field="quote", required=True)
        clean_translation = _clean_text(translation, limit=MAX_TRANSLATION, field="translation")
        clean_note = _clean_text(note, limit=MAX_NOTE, field="note")
        start = _clean_int(start_offset, field="start_offset")
        end = _clean_int(end_offset, field="end_offset")
        if start is not None and end is not None and end < start:
            raise WorkspaceError("invalid_offsets", "end_offset 不能小于 start_offset")
        clean_rects = _clean_rects(rects)
        aid = "ann_" + uuid.uuid4().hex
        now = _now(self.clock)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO annotations "
                "(id, owner_key, filename, page, quote, translation, note, start_offset, end_offset, rects_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    aid,
                    owner,
                    safe_filename,
                    safe_page,
                    clean_quote,
                    clean_translation,
                    clean_note,
                    start,
                    end,
                    json.dumps(clean_rects, ensure_ascii=False),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM annotations WHERE id = ? AND owner_key = ?", (aid, owner)).fetchone()
            return self._annotation_payload(row)

    def update_annotation(
        self,
        owner_key: Any,
        annotation_id: str,
        *,
        page: Any | None = None,
        quote: str | None = None,
        translation: str | None = None,
        note: str | None = None,
        start_offset: Any | None = None,
        end_offset: Any | None = None,
        rects: Any | None = None,
    ) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        aid = str(annotation_id or "").strip()
        if not aid:
            raise WorkspaceError("invalid_annotation_id", "annotation_id 不能为空")
        with self._lock, self._connect() as conn:
            current = conn.execute(
                "SELECT * FROM annotations WHERE id = ? AND owner_key = ?", (aid, owner)
            ).fetchone()
            if not current:
                raise WorkspaceNotFound("annotation_not_found", "批注不存在或不属于当前用户")
            changes: list[str] = []
            params: list[Any] = []
            if page is not None:
                changes.append("page = ?")
                params.append(_clean_page(page))
            if quote is not None:
                changes.append("quote = ?")
                params.append(_clean_text(quote, limit=MAX_QUOTE, field="quote", required=True))
            if translation is not None:
                changes.append("translation = ?")
                params.append(_clean_text(translation, limit=MAX_TRANSLATION, field="translation"))
            if note is not None:
                changes.append("note = ?")
                params.append(_clean_text(note, limit=MAX_NOTE, field="note"))
            new_start = current["start_offset"] if start_offset is None else _clean_int(start_offset, field="start_offset")
            new_end = current["end_offset"] if end_offset is None else _clean_int(end_offset, field="end_offset")
            if new_start is not None and new_end is not None and new_end < new_start:
                raise WorkspaceError("invalid_offsets", "end_offset 不能小于 start_offset")
            if start_offset is not None:
                changes.append("start_offset = ?")
                params.append(new_start)
            if end_offset is not None:
                changes.append("end_offset = ?")
                params.append(new_end)
            if rects is not None:
                changes.append("rects_json = ?")
                params.append(json.dumps(_clean_rects(rects), ensure_ascii=False))
            if not changes:
                raise WorkspaceError("empty_update", "没有需要更新的批注字段")
            changes.append("updated_at = ?")
            params.append(_now(self.clock))
            conn.execute(
                f"UPDATE annotations SET {', '.join(changes)} WHERE id = ? AND owner_key = ?",
                (*params, aid, owner),
            )
            row = conn.execute("SELECT * FROM annotations WHERE id = ? AND owner_key = ?", (aid, owner)).fetchone()
            return self._annotation_payload(row)

    def delete_annotation(self, owner_key: Any, annotation_id: str) -> dict[str, Any]:
        owner = _clean_owner(owner_key)
        aid = str(annotation_id or "").strip()
        if not aid:
            raise WorkspaceError("invalid_annotation_id", "annotation_id 不能为空")
        with self._lock, self._connect() as conn:
            cursor = conn.execute("DELETE FROM annotations WHERE id = ? AND owner_key = ?", (aid, owner))
            if cursor.rowcount == 0:
                raise WorkspaceNotFound("annotation_not_found", "批注不存在或不属于当前用户")
            return {"id": aid, "deleted": True}

    def list_annotations(self, owner_key: Any, *, filename: str | None = None) -> list[dict[str, Any]]:
        owner = _clean_owner(owner_key)
        safe_filename = _clean_filename(filename) if filename is not None else None
        sql = "SELECT * FROM annotations WHERE owner_key = ?"
        params: list[Any] = [owner]
        if safe_filename:
            sql += " AND filename = ?"
            params.append(safe_filename)
        sql += " ORDER BY filename ASC, page ASC, COALESCE(start_offset, 0) ASC, created_at ASC"
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [self._annotation_payload(row) for row in rows]

    def export_markdown(
        self,
        owner_key: Any,
        scope: str,
        *,
        filename: str | None = None,
        folder_id: str | None = None,
        ids: Sequence[str] | None = None,
        include_translation: bool = True,
        include_notes: bool = True,
        include_ai: bool = False,
        ai_comments: Mapping[str, str] | None = None,
        base_url: str = "reader.html",
    ) -> str:
        """Export one paper, one folder, or selected record ids as Markdown."""
        owner = _clean_owner(owner_key)
        scope_key = str(scope or "").strip().lower()
        if scope_key in {"file", "论文"}:
            scope_key = "paper"
        if scope_key not in _ALLOWED_SCOPES:
            raise WorkspaceError("invalid_scope", "scope 只能是 paper/folder/selection")
        comments = {
            str(key): str(value).strip()
            for key, value in (ai_comments or {}).items()
            if value is not None and str(value).strip()
        }
        safe_filename = _clean_filename(filename) if filename is not None else None
        if scope_key == "paper" and not safe_filename:
            raise WorkspaceError("filename_required", "按论文导出必须提供 filename")
        if scope_key == "folder" and not str(folder_id or "").strip():
            raise WorkspaceError("folder_id_required", "按文件夹导出必须提供 folder_id")
        selected_ids = _clean_id_list(ids, field="ids") if ids is not None else []
        if scope_key == "selection" and not selected_ids:
            raise WorkspaceError("ids_required", "按选区导出必须提供 ids")

        with self._lock, self._connect() as conn:
            folder_row: sqlite3.Row | None = None
            if scope_key == "folder":
                rows = self._folder_rows(conn, owner, [str(folder_id).strip()])
                folder_row = rows[0]
            all_items = conn.execute(
                "SELECT * FROM collection_items WHERE owner_key = ?", (owner,)
            ).fetchall()
            item_by_filename = {str(row["filename"]): self._item_payload(conn, owner, row) for row in all_items}
            folder_map = {
                str(row["id"]): str(row["name"])
                for row in conn.execute("SELECT id, name FROM folders WHERE owner_key = ?", (owner,)).fetchall()
            }
            annotations = [
                self._annotation_payload(row)
                for row in conn.execute("SELECT * FROM annotations WHERE owner_key = ?", (owner,)).fetchall()
            ]
            bookmarks = [
                self._bookmark_payload(row)
                for row in conn.execute("SELECT * FROM bookmarks WHERE owner_key = ?", (owner,)).fetchall()
            ]

            annotations_by_id = {str(row["id"]): row for row in annotations}
            bookmarks_by_id = {str(row["id"]): row for row in bookmarks}
            items_by_id = {str(row["id"]): row for row in item_by_filename.values()}
            records: list[dict[str, Any]] = []

            def paper_title(file: str) -> str:
                item = item_by_filename.get(file)
                return str(item.get("title") or file) if item else file

            def item_record(item: Mapping[str, Any]) -> dict[str, Any]:
                folder_names = [folder_map.get(fid, fid) for fid in item.get("folder_ids") or []]
                return {
                    "kind": "item",
                    "id": str(item["id"]),
                    "filename": str(item["filename"]),
                    "title": str(item.get("title") or item["filename"]),
                    "paper_title": str(item.get("title") or item["filename"]),
                    "starred": bool(item.get("starred")),
                    "folder_ids": list(item.get("folder_ids") or []),
                    "folder_names": folder_names,
                    "created_at": str(item.get("created_at") or ""),
                }

            def annotation_record(row: Mapping[str, Any]) -> dict[str, Any]:
                return {
                    "kind": "annotation",
                    "id": str(row["id"]),
                    "filename": str(row["filename"]),
                    "paper_title": paper_title(str(row["filename"])),
                    "page": int(row["page"]),
                    "quote": str(row.get("quote") or ""),
                    "translation": str(row.get("translation") or ""),
                    "note": str(row.get("note") or ""),
                    "start_offset": row.get("start_offset"),
                    "end_offset": row.get("end_offset"),
                    "rects": list(row.get("rects") or []),
                    "created_at": str(row.get("created_at") or ""),
                    "updated_at": str(row.get("updated_at") or ""),
                }

            def bookmark_record(row: Mapping[str, Any]) -> dict[str, Any]:
                return {
                    "kind": "bookmark",
                    "id": str(row["id"]),
                    "filename": str(row["filename"]),
                    "paper_title": paper_title(str(row["filename"])),
                    "page": int(row["page"]),
                    "offset": float(row.get("offset") or 0.0),
                    "title": str(row.get("title") or ""),
                    "note": str(row.get("note") or ""),
                    "created_at": str(row.get("created_at") or ""),
                    "updated_at": str(row.get("updated_at") or ""),
                }

            if scope_key == "selection":
                for record_id in selected_ids:
                    if record_id in annotations_by_id:
                        records.append(annotation_record(annotations_by_id[record_id]))
                    elif record_id in bookmarks_by_id:
                        records.append(bookmark_record(bookmarks_by_id[record_id]))
                    elif record_id in items_by_id:
                        records.append(item_record(items_by_id[record_id]))
                    else:
                        raise WorkspaceNotFound("selection_not_found", "选区记录不存在或不属于当前用户")
            elif scope_key == "paper":
                files = {safe_filename}
                item = item_by_filename.get(safe_filename)
                if item:
                    folder_names = [folder_map.get(fid, fid) for fid in item.get("folder_ids") or []]
                    records.append(
                        {
                            "kind": "item",
                            "id": str(item["id"]),
                            "filename": safe_filename,
                            "title": str(item.get("title") or safe_filename),
                            "paper_title": str(item.get("title") or safe_filename),
                            "starred": bool(item.get("starred")),
                            "folder_ids": list(item.get("folder_ids") or []),
                            "folder_names": folder_names,
                            "created_at": str(item.get("created_at") or ""),
                        }
                    )
                for row in bookmarks:
                    if str(row["filename"]) in files:
                        records.append(bookmark_record(row))
                for row in annotations:
                    if str(row["filename"]) in files:
                        records.append(annotation_record(row))
            else:
                assert folder_row is not None
                fid = str(folder_row["id"])
                folder_items = [
                    row for row in item_by_filename.values() if fid in (row.get("folder_ids") or [])
                ]
                folder_items.sort(key=lambda row: (str(row.get("title") or ""), str(row["filename"])))
                files = {str(row["filename"]) for row in folder_items}
                for row in folder_items:
                    records.append(item_record(row))
                for row in bookmarks:
                    if str(row["filename"]) in files:
                        records.append(bookmark_record(row))
                for row in annotations:
                    if str(row["filename"]) in files:
                        records.append(annotation_record(row))

        if scope_key != "selection":
            order = {"item": 0, "bookmark": 1, "annotation": 2}
            records.sort(
                key=lambda rec: (
                    str(rec.get("filename") or ""),
                    order.get(str(rec.get("kind")), 9),
                    int(rec.get("page") or 0),
                    str(rec.get("created_at") or ""),
                    str(rec.get("id") or ""),
                )
            )
        label = (
            f"论文 `{safe_filename}`"
            if scope_key == "paper"
            else f"文件夹「{folder_row['name']}」"  # type: ignore[index]
            if scope_key == "folder"
            else f"选区 {len(selected_ids)} 项"
        )
        return render_export_markdown(
            records,
            scope=scope_key,
            label=label,
            include_translation=include_translation,
            include_notes=include_notes,
            include_ai=include_ai,
            ai_comments=comments,
            base_url=base_url,
        )


def reader_backlink(filename: str, page: int = 1, quote: str = "", *, base_url: str = "reader.html") -> str:
    params: list[tuple[str, str]] = [("paper", str(filename)), ("page", str(max(1, int(page))))]
    clean_quote = str(quote or "").strip()
    if clean_quote:
        params.extend([("hl", "1"), ("q", clean_quote[:400])])
    separator = "&" if "?" in base_url else "?"
    return f"{base_url}{separator}{urlencode(params)}"


def _md_line(text: Any) -> str:
    return " ".join(str(text or "").split())


def _md_blockquote(text: Any) -> str:
    lines = str(text or "").splitlines() or [""]
    return "\n".join("> " + line.rstrip() for line in lines)


def render_export_markdown(
    records: Sequence[Mapping[str, Any]],
    *,
    scope: str = "paper",
    label: str = "",
    include_translation: bool = True,
    include_notes: bool = True,
    include_ai: bool = False,
    ai_comments: Mapping[str, str] | None = None,
    base_url: str = "reader.html",
) -> str:
    """Pure Markdown export helper shared by tests and future callers."""
    comments = ai_comments or {}
    lines: list[str] = ["# 阅读收集导出", ""]
    if label:
        lines.append(f"- 范围：{label}")
    lines.append(f"- 导出时间：{_now()}")
    lines.append("- 说明：原文为逐字摘录；译文、备注与可选 AI 解读单独标注；出处链接可回到原文页。")
    lines.append("")
    if not records:
        lines.append("_当前范围没有可导出的收藏、书签或批注。_")
        return "\n".join(lines).rstrip() + "\n"

    current_file: str | None = None
    for rec in records:
        filename = str(rec.get("filename") or "")
        title = str(rec.get("paper_title") or rec.get("title") or filename)
        if filename != current_file:
            current_file = filename
            lines.extend([f"## {_md_line(title)}", f"- 文件：`{filename}`", ""])
        kind = str(rec.get("kind") or "")
        if kind == "item":
            starred = "是" if rec.get("starred") else "否"
            folders = "、".join(str(x) for x in (rec.get("folder_names") or [])) or "未归入文件夹"
            lines.append(f"### 收藏信息\n\n- 星标：{starred}\n- 文件夹：{folders}\n")
            continue
        page = int(rec.get("page") or 1)
        if kind == "bookmark":
            pct = round(float(rec.get("offset") or 0.0) * 100)
            heading = f"### 第 {page} 页 · 书签（页内位置 {pct}%）"
            lines.append(heading)
            lines.append("")
            if rec.get("title"):
                lines.append(f"- 标题：{_md_line(rec.get('title'))}")
            link = reader_backlink(filename, page, base_url=base_url)
            lines.append(f"- 出处：[打开 PDF 第 {page} 页]({link})")
            if include_notes and rec.get("note"):
                lines.extend(["", "**备注**", "", str(rec.get("note")).strip()])
            lines.append("")
            continue
        # Annotation / selected text
        lines.append(f"### 第 {page} 页 · 批注")
        lines.append("")
        lines.append("**原文**")
        lines.append("")
        lines.append(_md_blockquote(rec.get("quote")))
        lines.append("")
        link = reader_backlink(filename, page, str(rec.get("quote") or ""), base_url=base_url)
        lines.append(f"- 出处：[打开 PDF 第 {page} 页并定位原文]({link})")
        if include_translation and str(rec.get("translation") or "").strip():
            lines.extend(["", "**译文**", "", str(rec.get("translation")).strip()])
        if include_notes and str(rec.get("note") or "").strip():
            lines.extend(["", "**备注**", "", str(rec.get("note")).strip()])
        if include_ai:
            comment = comments.get(str(rec.get("id") or ""), "")
            if comment:
                lines.extend(["", "**AI 解读（可选，非原文，需结合原文核对）**", "", comment])
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


__all__ = [
    "DEFAULT_FOLDER_NAME",
    "ReaderWorkspaceStore",
    "WorkspaceError",
    "WorkspaceGuestLocalOnly",
    "WorkspaceNotFound",
    "owner_from_session",
    "reader_backlink",
    "render_export_markdown",
]