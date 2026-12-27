"""AUTH18 本地独立后端候选。

本模块是未接入应用的独立后端候选，只使用标准库与显式传入的 SQLite 文件，
不启动服务器、不访问网络、不触碰真实应用数据。接入 app/main.py / 前端前
需另行评审和授权。

角色：guest（匿名）、registered（注册用户）、judge（评委）、admin（管理员）。
注册接口强制生成 registered；评委/管理员只能由本地管理员管理接口创建。
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

ROLES = ("guest", "registered", "judge", "admin")
USER_ROLES = ("registered", "judge", "admin")
QUOTA_SCOPES = ("normal", "deep")
_VISIBILITY = ("private", "public")
_USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,32}$")
_SCRYPT_N = 2 ** 14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SALT_BYTES = 16


class Account18Error(Exception):
    """AUTH18 基础异常。"""


class ValidationError(Account18Error, ValueError):
    """输入不合法。"""


class DuplicateUsernameError(Account18Error):
    """用户名已存在。"""


class AuthenticationError(Account18Error):
    """用户名或密码错误。"""


class PermissionDenied(Account18Error):
    """当前身份无权执行该操作。"""


class RoleSelectionForbidden(PermissionDenied):
    """注册用户不能自选角色。"""


class BootstrapError(Account18Error):
    """本地管理员引导状态不合法。"""


class QuotaExceeded(Account18Error):
    """个人或全局额度不足。"""

    def __init__(self, message: str, *, scope: str, limit_type: str, limit: int, used: int):
        super().__init__(message)
        self.scope = scope
        self.limit_type = limit_type
        self.limit = limit
        self.used = used


class QuotaStateError(Account18Error):
    """额度预留在当前状态下不可执行该操作。"""


class DocumentNotFoundError(Account18Error):
    """文档不存在。"""


@dataclass(frozen=True)
class Principal:
    user_id: int | None
    username: str
    role: str
    expires_at: int | None = None
    session_hash: str | None = field(default=None, repr=False, compare=False)
    is_anonymous_session: bool = False

    @classmethod
    def guest(cls) -> Principal:
        return cls(user_id=None, username="", role="guest", expires_at=None, session_hash=None)

    @property
    def is_guest(self) -> bool:
        return self.role == "guest"

    def to_dict(self) -> dict[str, Any]:
        return {
            "user_id": self.user_id,
            "username": self.username,
            "role": self.role,
            "expires_at": self.expires_at,
            "is_anonymous_session": self.is_anonymous_session,
        }


@dataclass(frozen=True)
class User:
    user_id: int
    username: str
    role: str
    disabled: bool
    created_at: int
    updated_at: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class Session:
    token: str
    expires_at: int
    principal: Principal

    def to_dict(self) -> dict[str, Any]:
        return {"token": self.token, "expires_at": self.expires_at, "user": self.principal.to_dict()}


@dataclass(frozen=True)
class QuotaReservation:
    id: str
    subject: str
    user_id: int | None
    role: str
    day: str
    scope: str
    state: str
    personal_charged: bool
    request_id: str | None
    created_at: int
    updated_at: int
    refunded_at: int | None = None
    reason: str = ""
    duplicate: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class QuotaPolicy:
    """每日额度：匿名会话普通/深度 5/0，注册用户 20/3；全局普通/深度 20/3。

    评委默认豁免个人额度但不豁免全局预算；管理员默认按注册用户个人额度。
    """

    guest_normal_personal_daily: int = 5
    guest_deep_personal_daily: int = 0
    registered_normal_personal_daily: int = 20
    registered_deep_personal_daily: int = 3
    normal_global_daily: int = 20
    deep_global_daily: int = 3
    judge_personal_exempt: bool = True
    admin_personal_exempt: bool = False

    def __post_init__(self) -> None:
        for name in (
            "guest_normal_personal_daily",
            "guest_deep_personal_daily",
            "registered_normal_personal_daily",
            "registered_deep_personal_daily",
            "normal_global_daily",
            "deep_global_daily",
        ):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise ValueError(f"{name} 必须是非负整数")

    def personal_limit(self, scope: str, role: str = "registered") -> int:
        if scope == "normal":
            return self.guest_normal_personal_daily if role == "guest" else self.registered_normal_personal_daily
        if scope == "deep":
            return self.guest_deep_personal_daily if role == "guest" else self.registered_deep_personal_daily
        raise ValidationError(f"未知额度范围: {scope}")

    def global_limit(self, scope: str) -> int:
        if scope == "normal":
            return self.normal_global_daily
        if scope == "deep":
            return self.deep_global_daily
        raise ValidationError(f"未知额度范围: {scope}")

    def personal_exempt(self, role: str) -> bool:
        if role == "judge":
            return bool(self.judge_personal_exempt)
        if role == "admin":
            return bool(self.admin_personal_exempt)
        return False

    def to_dict(self) -> dict[str, Any]:
        return {
            "guest_normal_personal_daily": self.guest_normal_personal_daily,
            "guest_deep_personal_daily": self.guest_deep_personal_daily,
            "registered_normal_personal_daily": self.registered_normal_personal_daily,
            "registered_deep_personal_daily": self.registered_deep_personal_daily,
            "normal_global_daily": self.normal_global_daily,
            "deep_global_daily": self.deep_global_daily,
            "judge_personal_exempt": self.judge_personal_exempt,
            "admin_personal_exempt": self.admin_personal_exempt,
        }

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('registered', 'judge', 'admin')),
    disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    revoke_reason TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_active
    ON sessions(user_id, revoked_at, expires_at);
CREATE TABLE IF NOT EXISTS anonymous_sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    revoke_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS quota_usage (
    subject TEXT NOT NULL,
    day TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('normal', 'deep')),
    used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY (subject, day, scope)
);
CREATE TABLE IF NOT EXISTS global_quota_usage (
    day TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('normal', 'deep')),
    used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
    PRIMARY KEY (day, scope)
);
CREATE TABLE IF NOT EXISTS quota_reservations (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    user_id INTEGER,
    role TEXT NOT NULL CHECK (role IN ('guest', 'registered', 'judge', 'admin')),
    day TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('normal', 'deep')),
    amount INTEGER NOT NULL DEFAULT 1 CHECK (amount > 0),
    state TEXT NOT NULL CHECK (state IN ('reserved', 'committed', 'refunded')),
    personal_charged INTEGER NOT NULL CHECK (personal_charged IN (0, 1)),
    request_id TEXT,
    request_key TEXT UNIQUE,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    refunded_at INTEGER,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reservations_subject_day
    ON quota_reservations(subject, day, scope);
CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    owner_user_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    storage_key TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_documents_owner
    ON documents(owner_user_id, deleted_at);
"""


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _validate_username(username: Any) -> str:
    if not isinstance(username, str):
        raise ValidationError("用户名必须是字符串")
    value = username.strip()
    if not _USERNAME_RE.fullmatch(value):
        raise ValidationError("用户名需为 3–32 位字母、数字、点、下划线或连字符")
    return value


def _validate_password(password: Any) -> str:
    if not isinstance(password, str):
        raise ValidationError("密码必须是字符串")
    if len(password) < 8 or len(password) > 128:
        raise ValidationError("密码长度需为 8–128 位")
    return password


def hash_password(password: str) -> str:
    """生成带独立随机盐的 scrypt 密码哈希。"""
    value = _validate_password(password)
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = hashlib.scrypt(
        value.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, encoded: str | None) -> bool:
    """常数时间校验 scrypt 哈希；格式损坏或不匹配均返回 False。"""
    if not isinstance(password, str) or not isinstance(encoded, str):
        return False
    try:
        scheme, n_s, r_s, p_s, salt_s, digest_s = encoded.split("$")
        if scheme != "scrypt":
            return False
        n, r, p = int(n_s), int(r_s), int(p_s)
        salt = _unb64(salt_s)
        expected = _unb64(digest_s)
        if not (0 < n <= 2 ** 20 and 0 < r <= 32 and 0 < p <= 16 and 8 <= len(expected) <= 64):
            return False
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError, UnicodeError, MemoryError):
        return False


def _dummy_password_check(password: str) -> None:
    """未知用户名也执行一次 scrypt，减少用户名枚举的时序差异。"""
    try:
        hashlib.scrypt(
            str(password or "").encode("utf-8"),
            salt=b"auth18-dummy-slt",
            n=_SCRYPT_N,
            r=_SCRYPT_R,
            p=_SCRYPT_P,
            dklen=_SCRYPT_DKLEN,
        )
    except Exception:  # noqa: BLE001
        pass


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _reservation_from_row(row: sqlite3.Row, *, duplicate: bool = False) -> QuotaReservation:
    return QuotaReservation(
        id=str(row["id"]),
        subject=str(row["subject"]),
        user_id=int(row["user_id"]) if row["user_id"] is not None else None,
        role=str(row["role"]),
        day=str(row["day"]),
        scope=str(row["scope"]),
        state=str(row["state"]),
        personal_charged=bool(row["personal_charged"]),
        request_id=row["request_id"],
        created_at=int(row["created_at"]),
        updated_at=int(row["updated_at"]),
        refunded_at=int(row["refunded_at"]) if row["refunded_at"] is not None else None,
        reason=str(row["reason"] or ""),
        duplicate=duplicate,
    )

class AccountService:
    """独立本地账户服务；所有持久化都在调用方给定的 SQLite 文件里。"""

    def __init__(
        self,
        db_path: str | Path,
        *,
        quota_policy: QuotaPolicy | None = None,
        session_ttl_seconds: int = 8 * 60 * 60,
        runtime: str = "local",
        day_timezone_offset_hours: int = 8,
    ) -> None:
        if runtime != "local":
            raise ValueError("AUTH18 本阶段仅允许本地独立模式，不自行开放公网")
        if session_ttl_seconds <= 0:
            raise ValueError("session_ttl_seconds 必须大于 0")
        if not db_path or str(db_path).strip() == ":memory:":
            raise ValueError("必须传入显式 SQLite 文件路径；本模块不使用真实应用数据默认路径")
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.policy = quota_policy or QuotaPolicy()
        self.session_ttl_seconds = int(session_ttl_seconds)
        self.runtime = "local"
        self._day_tz = timezone(timedelta(hours=int(day_timezone_offset_hours)))
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=30000")
        return conn

    def _init_schema(self) -> None:
        conn = self._connect()
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(_SCHEMA_SQL)
        finally:
            conn.close()

    @contextmanager
    def _write_tx(self):
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

    @contextmanager
    def _read_conn(self):
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    @staticmethod
    def _timestamp(now: int | float | datetime | None) -> int:
        if now is None:
            return int(time.time())
        if isinstance(now, datetime):
            return int(now.timestamp())
        return int(now)

    def _day_key(self, timestamp: int) -> str:
        return datetime.fromtimestamp(timestamp, tz=self._day_tz).strftime("%Y-%m-%d")

    @staticmethod
    def _user_from_row(row: sqlite3.Row) -> User:
        return User(
            user_id=int(row["id"]),
            username=str(row["username"]),
            role=str(row["role"]),
            disabled=bool(row["disabled"]),
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )

    def capabilities(self) -> dict[str, Any]:
        return {
            "runtime": self.runtime,
            "public_access": False,
            "roles": list(ROLES),
            "user_roles": list(USER_ROLES),
            "anonymous_session_enabled": True,
            "quota": self.policy.to_dict(),
            "session_ttl_seconds": self.session_ttl_seconds,
        }

    def _insert_user(
        self,
        conn: sqlite3.Connection,
        username: str,
        password: str,
        role: str,
        now_ts: int,
    ) -> User:
        if role not in USER_ROLES:
            raise ValidationError(f"未知用户角色: {role}")
        encoded = hash_password(password)
        try:
            cursor = conn.execute(
                "INSERT INTO users (username, password_hash, role, disabled, created_at, updated_at) "
                "VALUES (?, ?, ?, 0, ?, ?)",
                (username, encoded, role, now_ts, now_ts),
            )
        except sqlite3.IntegrityError as exc:
            raise DuplicateUsernameError("用户名已存在") from exc
        row = conn.execute("SELECT * FROM users WHERE id=?", (cursor.lastrowid,)).fetchone()
        return self._user_from_row(row)

    def register(
        self,
        username: str,
        password: str,
        *,
        requested_role: str | None = None,
        now: int | float | datetime | None = None,
    ) -> User:
        """注册普通用户；任何非 registered 的角色申请都拒绝。"""
        if requested_role not in (None, "registered"):
            raise RoleSelectionForbidden("注册不能选择角色")
        name = _validate_username(username)
        _validate_password(password)
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            return self._insert_user(conn, name, password, "registered", now_ts)

    def bootstrap_local_admin(
        self,
        username: str,
        password: str,
        *,
        now: int | float | datetime | None = None,
    ) -> User:
        """仅本地空管理员状态可创建首个管理员，不提供 HTTP 暴露。"""
        name = _validate_username(username)
        _validate_password(password)
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            existing = conn.execute("SELECT COUNT(*) AS n FROM users WHERE role='admin'").fetchone()["n"]
            if int(existing) > 0:
                raise BootstrapError("本地管理员已存在")
            return self._insert_user(conn, name, password, "admin", now_ts)

    def login(
        self,
        username: str,
        password: str,
        *,
        now: int | float | datetime | None = None,
    ) -> Session:
        name = str(username or "").strip()
        now_ts = self._timestamp(now)
        conn = self._connect()
        try:
            row = conn.execute("SELECT * FROM users WHERE username=? COLLATE NOCASE", (name,)).fetchone()
            if row is None:
                _dummy_password_check(str(password or ""))
                raise AuthenticationError("用户名或密码错误")
            if not verify_password(str(password or ""), str(row["password_hash"])):
                raise AuthenticationError("用户名或密码错误")
            if row["disabled"]:
                raise AuthenticationError("用户名或密码错误")
            token = secrets.token_urlsafe(32)
            token_hash = _token_hash(token)
            expires_at = now_ts + self.session_ttl_seconds
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash, int(row["id"]), now_ts, expires_at),
            )
            conn.execute("COMMIT")
            principal = Principal(
                user_id=int(row["id"]),
                username=str(row["username"]),
                role=str(row["role"]),
                expires_at=expires_at,
                session_hash=token_hash,
            )
            return Session(token=token, expires_at=expires_at, principal=principal)
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    def issue_anonymous_session(
        self,
        *,
        now: int | float | datetime | None = None,
    ) -> Session:
        """由服务端签发匿名会话；无用户身份，但拥有独立访客额度。"""
        now_ts = self._timestamp(now)
        token = secrets.token_urlsafe(32)
        token_hash = _token_hash(token)
        expires_at = now_ts + self.session_ttl_seconds
        with self._write_tx() as conn:
            conn.execute(
                "INSERT INTO anonymous_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
                (token_hash, now_ts, expires_at),
            )
        principal = Principal(
            user_id=None,
            username="",
            role="guest",
            expires_at=expires_at,
            session_hash=token_hash,
            is_anonymous_session=True,
        )
        return Session(token=token, expires_at=expires_at, principal=principal)


    def principal_for_token(
        self,
        token: str | None,
        *,
        now: int | float | datetime | None = None,
    ) -> Principal:
        now_ts = self._timestamp(now)
        if not token or not isinstance(token, str):
            return Principal.guest()
        token_hash = _token_hash(token)
        with self._read_conn() as conn:
            row = conn.execute(
                "SELECT s.token_hash, s.expires_at, s.revoked_at, u.id AS user_id, "
                "u.username, u.role, u.disabled "
                "FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
                (token_hash,),
            ).fetchone()
            if row is None:
                anon = conn.execute(
                    "SELECT * FROM anonymous_sessions WHERE token_hash=?", (token_hash,)
                ).fetchone()
                if anon is None or anon["revoked_at"] is not None or int(anon["expires_at"]) <= now_ts:
                    return Principal.guest()
                return Principal(
                    user_id=None,
                    username="",
                    role="guest",
                    expires_at=int(anon["expires_at"]),
                    session_hash=token_hash,
                    is_anonymous_session=True,
                )
        if row["revoked_at"] is not None or int(row["expires_at"]) <= now_ts or row["disabled"]:
            return Principal.guest()
        return Principal(
            user_id=int(row["user_id"]),
            username=str(row["username"]),
            role=str(row["role"]),
            expires_at=int(row["expires_at"]),
            session_hash=token_hash,
        )

    authenticate = principal_for_token

    def logout(self, token: str | None, *, now: int | float | datetime | None = None) -> bool:
        if not token or not isinstance(token, str):
            return False
        now_ts = self._timestamp(now)
        token_hash = _token_hash(token)
        with self._write_tx() as conn:
            row = conn.execute("SELECT revoked_at FROM sessions WHERE token_hash=?", (token_hash,)).fetchone()
            if row is not None:
                if row["revoked_at"] is not None:
                    return False
                conn.execute(
                    "UPDATE sessions SET revoked_at=?, revoke_reason='logout' WHERE token_hash=?",
                    (now_ts, token_hash),
                )
                return True
            anon = conn.execute(
                "SELECT revoked_at FROM anonymous_sessions WHERE token_hash=?", (token_hash,)
            ).fetchone()
            if anon is None or anon["revoked_at"] is not None:
                return False
            conn.execute(
                "UPDATE anonymous_sessions SET revoked_at=?, revoke_reason='logout' WHERE token_hash=?",
                (now_ts, token_hash),
            )
            return True

    def _require_active_principal(self, conn: sqlite3.Connection, principal: Principal, now_ts: int) -> sqlite3.Row:
        if principal is None or principal.role == "guest" or principal.user_id is None:
            raise PermissionDenied("需要登录")
        user = conn.execute("SELECT * FROM users WHERE id=?", (principal.user_id,)).fetchone()
        if (
            user is None
            or user["disabled"]
            or str(user["role"]) != principal.role
            or str(user["username"]) != principal.username
        ):
            raise PermissionDenied("当前会话无效")
        if not principal.session_hash:
            raise PermissionDenied("缺少有效会话")
        session = conn.execute(
            "SELECT * FROM sessions WHERE token_hash=? AND user_id=?",
            (principal.session_hash, principal.user_id),
        ).fetchone()
        if session is None or session["revoked_at"] is not None or int(session["expires_at"]) <= now_ts:
            raise PermissionDenied("会话已过期或撤销")
        return user

    def _require_quota_identity(
        self, conn: sqlite3.Connection, principal: Principal, now_ts: int
    ) -> dict[str, Any]:
        if principal is None or not principal.session_hash:
            raise PermissionDenied("需要登录或服务器签发的匿名会话")
        if principal.role == "guest":
            if not principal.is_anonymous_session:
                raise PermissionDenied("需要服务器签发的匿名会话")
            row = conn.execute(
                "SELECT * FROM anonymous_sessions WHERE token_hash=?", (principal.session_hash,)
            ).fetchone()
            if row is None or row["revoked_at"] is not None or int(row["expires_at"]) <= now_ts:
                raise PermissionDenied("匿名会话已过期或撤销")
            return {"subject": f"anon:{principal.session_hash}", "user_id": None, "role": "guest"}
        user = self._require_active_principal(conn, principal, now_ts)
        return {"subject": f"user:{int(user['id'])}", "user_id": int(user["id"]), "role": str(user["role"])}


    def _require_admin(self, conn: sqlite3.Connection, actor: Principal, now_ts: int) -> sqlite3.Row:
        user = self._require_active_principal(conn, actor, now_ts)
        if actor.role != "admin" or str(user["role"]) != "admin":
            raise PermissionDenied("需要管理员权限")
        return user

    def logout_all(self, principal: Principal, *, now: int | float | datetime | None = None) -> int:
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            if principal.is_anonymous_session and principal.role == "guest":
                self._require_quota_identity(conn, principal, now_ts)
                cursor = conn.execute(
                    "UPDATE anonymous_sessions SET revoked_at=?, revoke_reason='logout_all' "
                    "WHERE token_hash=? AND revoked_at IS NULL",
                    (now_ts, principal.session_hash),
                )
                return int(cursor.rowcount or 0)
            user = self._require_active_principal(conn, principal, now_ts)
            cursor = conn.execute(
                "UPDATE sessions SET revoked_at=?, revoke_reason='logout_all' "
                "WHERE user_id=? AND revoked_at IS NULL",
                (now_ts, int(user["id"])),
            )
            return int(cursor.rowcount or 0)

    def admin_create_user(
        self,
        actor: Principal,
        username: str,
        password: str,
        role: str,
        *,
        now: int | float | datetime | None = None,
    ) -> User:
        if role not in USER_ROLES:
            raise ValidationError(f"未知用户角色: {role}")
        name = _validate_username(username)
        _validate_password(password)
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            self._require_admin(conn, actor, now_ts)
            return self._insert_user(conn, name, password, role, now_ts)

    def admin_list_users(
        self,
        actor: Principal,
        *,
        now: int | float | datetime | None = None,
    ) -> list[dict[str, Any]]:
        now_ts = self._timestamp(now)
        with self._read_conn() as conn:
            self._require_admin(conn, actor, now_ts)
            rows = conn.execute(
                "SELECT id, username, role, disabled, created_at, updated_at FROM users ORDER BY id"
            ).fetchall()
            return [self._user_from_row(row).to_dict() for row in rows]

    def admin_set_role(
        self,
        actor: Principal,
        username: str,
        role: str,
        *,
        now: int | float | datetime | None = None,
    ) -> User:
        if role not in USER_ROLES:
            raise ValidationError(f"未知用户角色: {role}")
        now_ts = self._timestamp(now)
        name = _validate_username(username)
        with self._write_tx() as conn:
            self._require_admin(conn, actor, now_ts)
            row = conn.execute("SELECT * FROM users WHERE username=? COLLATE NOCASE", (name,)).fetchone()
            if row is None:
                raise Account18Error("用户不存在")
            if row["role"] == "admin" and role != "admin":
                admin_count = conn.execute("SELECT COUNT(*) AS n FROM users WHERE role='admin'").fetchone()["n"]
                if int(admin_count) <= 1:
                    raise PermissionDenied("不能移除最后一个管理员")
            conn.execute("UPDATE users SET role=?, updated_at=? WHERE id=?", (role, now_ts, int(row["id"])))
            current = conn.execute("SELECT * FROM users WHERE id=?", (int(row["id"]),)).fetchone()
            return self._user_from_row(current)

    def admin_revoke_user_sessions(
        self,
        actor: Principal,
        user_id: int,
        *,
        now: int | float | datetime | None = None,
    ) -> int:
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            self._require_admin(conn, actor, now_ts)
            cursor = conn.execute(
                "UPDATE sessions SET revoked_at=?, revoke_reason='admin_revoke' "
                "WHERE user_id=? AND revoked_at IS NULL",
                (now_ts, int(user_id)),
            )
            return int(cursor.rowcount or 0)

    def _usage_row(self, conn: sqlite3.Connection, subject: str, day: str, scope: str) -> int:
        row = conn.execute(
            "SELECT used FROM quota_usage WHERE subject=? AND day=? AND scope=?",
            (subject, day, scope),
        ).fetchone()
        return int(row["used"]) if row else 0

    def _global_usage_row(self, conn: sqlite3.Connection, day: str, scope: str) -> int:
        row = conn.execute(
            "SELECT used FROM global_quota_usage WHERE day=? AND scope=?",
            (day, scope),
        ).fetchone()
        return int(row["used"]) if row else 0

    def quota_status(
        self,
        principal: Principal,
        *,
        now: int | float | datetime | None = None,
    ) -> dict[str, Any]:
        now_ts = self._timestamp(now)
        day = self._day_key(now_ts)
        with self._read_conn() as conn:
            identity = self._require_quota_identity(conn, principal, now_ts)
            role = identity["role"]
            subject = identity["subject"]
            out: dict[str, Any] = {
                "role": role,
                "day": day,
                "can_reserve": True,
                "normal": {},
                "deep": {},
            }
            for scope in QUOTA_SCOPES:
                global_used = self._global_usage_row(conn, day, scope)
                global_limit = self.policy.global_limit(scope)
                exempt = self.policy.personal_exempt(role)
                if exempt:
                    personal_limit = None
                    personal_used = 0
                    personal_remaining = None
                else:
                    personal_limit = self.policy.personal_limit(scope, role)
                    personal_used = self._usage_row(conn, subject, day, scope)
                    personal_remaining = max(0, personal_limit - personal_used)
                out[scope] = {
                    "personal_exempt": bool(exempt),
                    "personal_limit": personal_limit,
                    "personal_used": personal_used,
                    "personal_remaining": personal_remaining,
                    "global_limit": global_limit,
                    "global_used": global_used,
                    "global_remaining": max(0, global_limit - global_used),
                }
            return out

    def reserve(
        self,
        principal: Principal,
        scope: str = "normal",
        *,
        request_id: str | None = None,
        now: int | float | datetime | None = None,
    ) -> QuotaReservation:
        if scope not in QUOTA_SCOPES:
            raise ValidationError(f"未知额度范围: {scope}")
        if request_id is not None:
            if not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128:
                raise ValidationError("request_id 必须为 1–128 位非空字符串")
            request_id = request_id.strip()
        now_ts = self._timestamp(now)
        day = self._day_key(now_ts)
        with self._write_tx() as conn:
            identity = self._require_quota_identity(conn, principal, now_ts)
            subject = identity["subject"]
            role = identity["role"]
            user_id = identity["user_id"]
            request_key = f"{subject}\x1f{request_id}" if request_id else None
            if request_key:
                existing = conn.execute(
                    "SELECT * FROM quota_reservations WHERE request_key=?", (request_key,)
                ).fetchone()
                if existing is not None:
                    return _reservation_from_row(existing, duplicate=True)

            exempt = bool(self.policy.personal_exempt(role))
            personal_limit = self.policy.personal_limit(scope, role)
            global_limit = self.policy.global_limit(scope)
            global_used = self._global_usage_row(conn, day, scope)
            personal_used = self._usage_row(conn, subject, day, scope)
            if global_used + 1 > global_limit:
                raise QuotaExceeded(
                    f"{scope} 每日全局额度已用完（{global_used}/{global_limit}）",
                    scope=scope,
                    limit_type="global",
                    limit=global_limit,
                    used=global_used,
                )
            if not exempt and personal_used + 1 > personal_limit:
                raise QuotaExceeded(
                    f"{scope} 每日个人额度已用完（{personal_used}/{personal_limit}）",
                    scope=scope,
                    limit_type="personal",
                    limit=personal_limit,
                    used=personal_used,
                )

            conn.execute(
                "INSERT INTO global_quota_usage (day, scope, used) VALUES (?, ?, 1) "
                "ON CONFLICT(day, scope) DO UPDATE SET used=used+1",
                (day, scope),
            )
            if not exempt:
                conn.execute(
                    "INSERT INTO quota_usage (subject, day, scope, used) VALUES (?, ?, ?, 1) "
                    "ON CONFLICT(subject, day, scope) DO UPDATE SET used=used+1",
                    (subject, day, scope),
                )
            rid = f"qr_{secrets.token_urlsafe(18)}"
            conn.execute(
                "INSERT INTO quota_reservations "
                "(id, subject, user_id, role, day, scope, amount, state, personal_charged, request_id, request_key, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, 1, 'reserved', ?, ?, ?, ?, ?)",
                (
                    rid, subject, user_id, role, day, scope,
                    0 if exempt else 1, request_id, request_key, now_ts, now_ts,
                ),
            )
            row = conn.execute("SELECT * FROM quota_reservations WHERE id=?", (rid,)).fetchone()
            return _reservation_from_row(row)

    def commit_reservation(
        self,
        reservation_id: str,
        *,
        now: int | float | datetime | None = None,
    ) -> QuotaReservation:
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            row = conn.execute("SELECT * FROM quota_reservations WHERE id=?", (reservation_id,)).fetchone()
            if row is None:
                raise QuotaStateError("额度预留不存在")
            if row["state"] == "committed":
                return _reservation_from_row(row)
            if row["state"] == "refunded":
                raise QuotaStateError("已退还的额度不能提交")
            conn.execute(
                "UPDATE quota_reservations SET state='committed', updated_at=? WHERE id=?",
                (now_ts, reservation_id),
            )
            updated = conn.execute("SELECT * FROM quota_reservations WHERE id=?", (reservation_id,)).fetchone()
            return _reservation_from_row(updated)

    def refund_reservation(
        self,
        reservation_id: str,
        *,
        reason: str = "",
        now: int | float | datetime | None = None,
    ) -> bool:
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            row = conn.execute("SELECT * FROM quota_reservations WHERE id=?", (reservation_id,)).fetchone()
            if row is None:
                raise QuotaStateError("额度预留不存在")
            if row["state"] == "refunded":
                return False
            if row["state"] == "committed":
                raise QuotaStateError("已提交的额度不能退还")
            conn.execute(
                "UPDATE global_quota_usage SET used=CASE WHEN used > 0 THEN used - 1 ELSE 0 END "
                "WHERE day=? AND scope=?",
                (row["day"], row["scope"]),
            )
            if row["personal_charged"]:
                conn.execute(
                    "UPDATE quota_usage SET used=CASE WHEN used > 0 THEN used - 1 ELSE 0 END "
                    "WHERE subject=? AND day=? AND scope=?",
                    (row["subject"], row["day"], row["scope"]),
                )
            conn.execute(
                "UPDATE quota_reservations SET state='refunded', updated_at=?, refunded_at=?, reason=? WHERE id=?",
                (now_ts, now_ts, str(reason or "")[:300], reservation_id),
            )
            return True

    def _document_from_row(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "document_id": str(row["id"]),
            "owner_user_id": int(row["owner_user_id"]),
            "filename": str(row["filename"]),
            "visibility": str(row["visibility"]),
            "storage_key": str(row["storage_key"] or ""),
            "created_at": int(row["created_at"]),
            "updated_at": int(row["updated_at"]),
            "deleted_at": int(row["deleted_at"]) if row["deleted_at"] is not None else None,
        }

    def _require_document_access(
        self,
        conn: sqlite3.Connection,
        principal: Principal,
        document_id: str,
        action: str,
        now_ts: int,
    ) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM documents WHERE id=? AND deleted_at IS NULL",
            (str(document_id or ""),),
        ).fetchone()
        if row is None:
            raise DocumentNotFoundError("文档不存在")
        if action == "read" and row["visibility"] == "public":
            return row
        self._require_active_principal(conn, principal, now_ts)
        if principal.user_id != int(row["owner_user_id"]):
            raise PermissionDenied("无权访问该私有文档")
        return row

    def create_document(
        self,
        principal: Principal,
        document_id: str,
        filename: str,
        *,
        visibility: str = "private",
        storage_key: str = "",
        now: int | float | datetime | None = None,
    ) -> dict[str, Any]:
        if not isinstance(document_id, str) or not document_id.strip():
            raise ValidationError("document_id 不能为空")
        if not isinstance(filename, str) or not filename.strip():
            raise ValidationError("filename 不能为空")
        if visibility not in _VISIBILITY:
            raise ValidationError("visibility 只能是 private 或 public")
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            self._require_active_principal(conn, principal, now_ts)
            try:
                conn.execute(
                    "INSERT INTO documents (id, owner_user_id, filename, visibility, storage_key, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        document_id.strip(),
                        int(principal.user_id),
                        filename.strip(),
                        visibility,
                        str(storage_key or ""),
                        now_ts,
                        now_ts,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise Account18Error("文档 ID 已存在") from exc
            row = conn.execute("SELECT * FROM documents WHERE id=?", (document_id.strip(),)).fetchone()
            return self._document_from_row(row)

    def get_document(
        self,
        principal: Principal,
        document_id: str,
        *,
        now: int | float | datetime | None = None,
    ) -> dict[str, Any]:
        now_ts = self._timestamp(now)
        with self._read_conn() as conn:
            row = self._require_document_access(conn, principal, document_id, "read", now_ts)
            return self._document_from_row(row)

    def list_documents(
        self,
        principal: Principal,
        *,
        now: int | float | datetime | None = None,
    ) -> list[dict[str, Any]]:
        now_ts = self._timestamp(now)
        with self._read_conn() as conn:
            if principal.role == "guest":
                rows = conn.execute(
                    "SELECT * FROM documents WHERE deleted_at IS NULL AND visibility='public' ORDER BY created_at, id"
                ).fetchall()
            else:
                self._require_active_principal(conn, principal, now_ts)
                rows = conn.execute(
                    "SELECT * FROM documents WHERE deleted_at IS NULL AND "
                    "(visibility='public' OR owner_user_id=?) ORDER BY created_at, id",
                    (int(principal.user_id),),
                ).fetchall()
            return [self._document_from_row(row) for row in rows]

    def update_document(
        self,
        principal: Principal,
        document_id: str,
        *,
        filename: str | None = None,
        visibility: str | None = None,
        storage_key: str | None = None,
        now: int | float | datetime | None = None,
    ) -> dict[str, Any]:
        if visibility is not None and visibility not in _VISIBILITY:
            raise ValidationError("visibility 只能是 private 或 public")
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            row = self._require_document_access(conn, principal, document_id, "write", now_ts)
            new_filename = row["filename"] if filename is None else str(filename).strip()
            if not new_filename:
                raise ValidationError("filename 不能为空")
            new_visibility = row["visibility"] if visibility is None else visibility
            new_storage = row["storage_key"] if storage_key is None else str(storage_key or "")
            conn.execute(
                "UPDATE documents SET filename=?, visibility=?, storage_key=?, updated_at=? WHERE id=?",
                (new_filename, new_visibility, new_storage, now_ts, row["id"]),
            )
            updated = conn.execute("SELECT * FROM documents WHERE id=?", (row["id"],)).fetchone()
            return self._document_from_row(updated)

    def delete_document(
        self,
        principal: Principal,
        document_id: str,
        *,
        now: int | float | datetime | None = None,
    ) -> bool:
        now_ts = self._timestamp(now)
        with self._write_tx() as conn:
            row = self._require_document_access(conn, principal, document_id, "delete", now_ts)
            conn.execute("UPDATE documents SET deleted_at=?, updated_at=? WHERE id=?", (now_ts, now_ts, row["id"]))
            return True

    def has_role(self, principal: Principal, *roles: str) -> bool:
        return bool(principal and principal.role in roles)

    def user_by_username(self, username: str) -> User | None:
        name = str(username or "").strip()
        with self._read_conn() as conn:
            row = conn.execute("SELECT * FROM users WHERE username=? COLLATE NOCASE", (name,)).fetchone()
            return self._user_from_row(row) if row else None