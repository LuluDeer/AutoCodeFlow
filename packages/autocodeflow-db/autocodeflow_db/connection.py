"""Database connection helpers for AutoCodeFlow tasks.

Provides a simple SQLAlchemy session factory that task code can use
to interact with databases in a structured way.

PK-08 (DEEP_REVIEW 0ef3bbe): the long-documented ``DATABASE_URL``
environment injection is now actually implemented —
``DatabaseConfig.from_env()`` reads ``DATABASE_URL`` and
``get_session()`` falls back to it when no explicit config is passed
("from config (or environment defaults)" is no longer aspirational).
Engines are created with ``pool_pre_ping``/``pool_recycle`` so long
tasks do not grab server-closed idle connections, and ``dispose_engine()``
gives task code an explicit shutdown hook before process exit.

Note: this library is for tasks talking to *their own* business
database. Pointing ``DATABASE_URL`` at the platform database would
bypass all admin-api RBAC/audit — don't.
"""
from __future__ import annotations

import logging
import math
import os
import re
import sys
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Generator, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import create_engine, Engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

logger = logging.getLogger(__name__)

#: PK-08: connections idle longer than this are recycled proactively
#: (server-side idle timeouts would otherwise hand back dead connections).
DEFAULT_POOL_RECYCLE_SECONDS = 1800

#: PK-08: env var read by :meth:`DatabaseConfig.from_env`.
DATABASE_URL_ENV = "DATABASE_URL"

#: F6 (R34): PostgreSQL 会话时区 pin 的 libpq ``options`` 片段前缀。
#: 与 admin-api ``pg-session-timezone.util.ts`` 同口径：钉的是**进程当前
#: 生效的 IANA 时区**（不是硬编码 UTC），经 ``-c TimeZone=<tz>`` 传播。
PG_SESSION_TIMEZONE_OPTION_PREFIX = "-c TimeZone="

#: F6 (R34): env var read by :meth:`DatabaseConfig.from_env`.
#: 未设置 = 自动解析进程时区；空/纯空白 = opt-out；非空 = 显式 IANA 时区。
SESSION_TIMEZONE_ENV = "AUTOFLOW_DB_SESSION_TIMEZONE"

#: Node ``IANA_SHAPE`` 的 Python 镜像：字母开头，只含 ASCII 字母数字与
#: ``_ + - /``。这个字符集保证值只能是 libpq ``-c`` 的单个参数值，不能带
#: 空格、引号、换行或 ``=`` 注入额外的 PG 参数。
_IANA_SHAPE = re.compile(r"^[A-Za-z][A-Za-z0-9_+\-/]*$")

#: 常见进程时区线索（测试可 monkeypatch）。
_LOCALTIME_PATH = "/etc/localtime"
_ETC_TIMEZONE_PATH = "/etc/timezone"

#: R134-A1: 串行化 build() 的 check-then-set。此前两个线程首次并发调用
#: 会各建一个 engine，输的一方永不 dispose（连接池泄漏），并且会暴露
#: "engine 已赋值、session factory 仍是 None" 的半初始化窗口——旁路线程
#: 从 build() 拿到 (engine, None)，随后 DatabaseSession 里 self._factory()
#: 直接 TypeError。
_BUILD_LOCK = threading.Lock()

#: R134-A1 同型缺口：模块级默认 config 的 lazy check-then-set 也要串行化。
#: 否则两个线程首次调用 get_session() 会各建一个 DatabaseConfig（各自
#: DatabaseSession 又各建 engine），后赋值者覆盖前者，前者的连接池失去
#: 可释放引用——与 build() 修复前同一类泄漏。
_DEFAULT_CONFIG_LOCK = threading.Lock()


def _sqlalchemy_url(url: str) -> str:
    """Make the psycopg2 driver explicit for bare ``postgresql://`` URLs.

    SQLAlchemy 2.1 changed the default DBAPI for the bare ``postgresql://``
    scheme to psycopg (v3).  This package declares ``psycopg2-binary`` as its
    PostgreSQL driver, so a standard ``DATABASE_URL=postgresql://...`` would
    otherwise fail at ``create_engine`` with ``ModuleNotFoundError: No module
    named 'psycopg'``.  Explicit driver URLs (``postgresql+psycopg2://``,
    ``postgresql+psycopg://``) are left untouched so callers can still choose
    their own installed driver.
    """
    if url.startswith("postgresql://"):
        return "postgresql+psycopg2://" + url[len("postgresql://"):]
    return url


def _redact_dsn(url: str) -> str:
    """Render a DSN for ``repr``/logs without exposing the password.

    ``make_url(...).render_as_string(hide_password=True)`` is SQLAlchemy's
    native masking (it also handles IPv6/percent-encoded userinfo).  The
    fallback must never raise from ``repr`` and must never echo a malformed
    DSN that may itself contain credentials.
    """
    try:
        return make_url(url).render_as_string(hide_password=True)
    except Exception:  # noqa: BLE001 - repr must never raise
        return "<invalid DSN>"


def _is_valid_iana_timezone(value: object) -> bool:
    """Validate an IANA-shaped timezone name (same shape gate as Node)."""
    if not isinstance(value, str) or _IANA_SHAPE.fullmatch(value) is None:
        return False
    # Node's regex accepts ``Asia//Shanghai`` / ``Asia/../Shanghai``; no real
    # zone has empty, "." or ".." path components, so reject those too.
    return all(part not in ("", ".", "..") for part in value.split("/"))


def _is_existing_iana_timezone(value: object) -> bool:
    """Validate an IANA timezone **name** before handing it to PostgreSQL (P-04).

    Shape-only validation let typos such as ``Asia/Shangai`` or POSIX-style
    ``UTC+8`` reach ``-c TimeZone=...`` in libpq ``options``, turning a host
    ``TZ`` that Node's ``Intl`` silently ignored into a connection-time
    ``FATAL: invalid value for parameter "TimeZone"``. ``ZoneInfo`` checks the
    same system/tzdata zone database PostgreSQL uses; unknown names are
    skipped with a warning (matching Node's ``undefined`` → no injection).
    """
    if not _is_valid_iana_timezone(value):
        return False
    try:
        ZoneInfo(value)  # type: ignore[arg-type]
    except (ZoneInfoNotFoundError, ValueError, OSError, KeyError):
        logger.warning(
            "Ignoring unknown IANA timezone %r for PostgreSQL TimeZone pinning; "
            "check TZ / AUTOFLOW_DB_SESSION_TIMEZONE",
            value,
        )
        return False
    return True


def _timezone_from_zoneinfo_path(path: str) -> Optional[str]:
    """Extract ``Area/Location`` from a zoneinfo file path, if it is one."""
    marker = "/zoneinfo/"
    index = path.rfind(marker)
    if index < 0:
        return None
    candidate = path[index + len(marker):].strip()
    for distro_prefix in ("posix/", "right/"):
        if candidate.startswith(distro_prefix):
            candidate = candidate[len(distro_prefix):]
            break
    return candidate if _is_existing_iana_timezone(candidate) else None


def _timezone_from_tz_env(value: str) -> Optional[str]:
    """Resolve one ``TZ`` value to an IANA-shaped name (None if unusable)."""
    value = value.strip()
    if value == "":
        # POSIX: an empty TZ selects UTC (Python's time.tzname agrees).
        return "UTC"
    if value.startswith(":"):
        value = value[1:].strip()
        if value == "":
            return None
    if value.startswith("/") or "/zoneinfo/" in value:
        try:
            resolved = os.path.realpath(value)
        except OSError:
            return None
        return _timezone_from_zoneinfo_path(resolved)
    return value if _is_existing_iana_timezone(value) else None


def _timezone_from_localtime(path: str) -> Optional[str]:
    try:
        return _timezone_from_zoneinfo_path(os.path.realpath(path))
    except OSError:
        return None


def _timezone_from_etc_timezone(path: str) -> Optional[str]:
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                candidate = line.strip()
                if not candidate or candidate.startswith("#"):
                    continue
                return candidate if _is_existing_iana_timezone(candidate) else None
    except (OSError, UnicodeError):
        return None
    return None


def resolve_process_timezone() -> Optional[str]:
    """Best-effort IANA timezone currently in effect for this process.

    Resolution order:

    1. ``TZ`` environment variable when present (authoritative): accepts an
       existing IANA name (``Asia/Shanghai``), an optional leading ``:``, a
       zoneinfo path (``/usr/share/zoneinfo/Asia/Shanghai``), and treats
       ``TZ=""`` as UTC. An unknown/malformed ``TZ`` yields ``None`` — never
       an unvalidated string (P-04).
    2. ``/etc/localtime`` symlink target when it points into a zoneinfo tree.
    3. ``/etc/timezone`` (Debian/Ubuntu) first non-empty, non-comment line.
    4. ``None`` when no reliable clue exists.

    Returning ``None`` means the caller does not inject a ``TimeZone`` option
    (same as Node's ``resolveProcessTimeZone()`` returning ``undefined``);
    PostgreSQL's server/session default then applies. Set ``TZ`` or pass an
    explicit ``DatabaseConfig(session_timezone=...)`` for deterministic
    pinning in minimal images that lack these clues.
    """
    tz_env = os.environ.get("TZ")
    if tz_env is not None:
        return _timezone_from_tz_env(tz_env)
    return _timezone_from_localtime(_LOCALTIME_PATH) or _timezone_from_etc_timezone(
        _ETC_TIMEZONE_PATH
    )


@dataclass
class DatabaseConfig:
    """Database connection configuration."""
    url: str = "postgresql://localhost:5432/autocodeflow"  # no default credentials; supply via DATABASE_URL env or DatabaseConfig.from_env()
    # D1-P2-6: 任务是短生命周期进程，每进程 5+10=15 连接会在 N 并发进程下顶满
    # PG max_connections。默认收窄到 pool_size=2 / overflow=0（每进程最多 2 条）；
    # 需要更大并发的长驻服务可显式覆盖。
    pool_size: int = 2
    pool_overflow: int = 0
    echo: bool = False
    pool_recycle: int = DEFAULT_POOL_RECYCLE_SECONDS
    #: P3-9（2026-10-26）: 语句级超时（PostgreSQL ``statement_timeout``，毫秒）。
    #:
    #: 取舍说明：本进程是**短生命周期任务进程**且 pool_size=2（见上）——一条
    #: 挂死的查询（锁等待 / 函数死循环 / 误全表扫）就能占满全部 2 条连接，
    #: 把本进程的 DB 面整个堵死到任务超时被杀。连接级默认 30s 兜底（libpq
    #: ``options`` 传播，池化复用时不会被遗忘，比每条语句手动 SET 可靠）。
    #: 0 显式关闭；负值/非有限值在构造时拒绝（非法值不再被静默当成“关闭”）。
    #: 仅对 postgresql 方言生效（sqlite 等测试/本地方言不注）。
    #: 经 ``DATABASE_URL`` 自带 options 的极端场景会被本字段覆盖——这里是其
    #: 唯一真值源。长驻服务（admin-api 侧）不使用本包，不受影响。
    statement_timeout_ms: int = 30_000
    #: 连接建立超时（秒，可选）。psycopg2/libpq 只接受整数秒，注入前向上取整
    #: 且最小 1s；None 不设置（保持 psycopg2 默认行为）。仅 postgresql 方言。
    connect_timeout_sec: Optional[float] = None
    #: libpq ``application_name``（可选，≤64 个可打印 ASCII 字符）。用于 PG 侧
    #: ``pg_stat_activity`` 归因；None 不设置（保持 psycopg2 默认行为）。
    application_name: Optional[str] = None
    #: F6（R34）: PostgreSQL 会话时区。``None``（默认）= 自动解析进程当前
    #: IANA 时区（``TZ`` 环境变量优先，其次 ``/etc/localtime`` 链接、
    #: ``/etc/timezone``；解析不到则不注入）；非空字符串 = 显式钉住该 IANA
    #: 时区；空字符串 ``""`` = opt-out（不注入 TimeZone，其余参数照旧）。
    #: 经 libpq ``options`` 的 ``-c TimeZone=<tz>`` 传播，与 statement_timeout
    #: 拼在同一 ``options`` 串（空格分隔多个 ``-c``）。仅 postgresql 方言生效。
    session_timezone: Optional[str] = None

    _engine: Optional[Engine] = field(default=None, init=False, repr=False)
    _session_factory: Optional[sessionmaker] = field(default=None, init=False, repr=False)

    def __post_init__(self) -> None:
        """Reject invalid connection settings early, with readable errors.

        Boundary policy (2026-12-07 Python SDK audit):
        - ``statement_timeout_ms``: non-negative finite number; 0 keeps its
          historical "disabled" meaning, negatives are configuration errors.
        - ``connect_timeout_sec``: optional non-negative finite number;
          ``None`` preserves psycopg2's default. psycopg2 needs integer
          seconds, so the value is rounded up with a 1s floor when injected.
        - ``application_name``: optional string of at most 64 printable ASCII
          characters (what libpq/PG can carry safely and displayably).
        - ``session_timezone``: ``None`` = auto-resolve the process timezone;
          ``""`` = opt out; any other value must be an existing IANA timezone
          name (shape-checked and ``zoneinfo.ZoneInfo``-verified, so it can
          neither inject extra libpq options nor trigger PG's TimeZone FATAL).
        """
        statement_timeout = self.statement_timeout_ms
        if isinstance(statement_timeout, bool) or not isinstance(
            statement_timeout, (int, float)
        ):
            raise ValueError(
                "statement_timeout_ms must be a number of milliseconds, "
                f"got {statement_timeout!r}"
            )
        if (
            isinstance(statement_timeout, float)
            and not math.isfinite(statement_timeout)
        ):
            raise ValueError(
                f"statement_timeout_ms must be finite, got {statement_timeout!r}"
            )
        if statement_timeout < 0:
            raise ValueError(
                "statement_timeout_ms must be >= 0 "
                f"(0 disables it), got {statement_timeout!r}"
            )

        connect_timeout = self.connect_timeout_sec
        if connect_timeout is not None:
            if isinstance(connect_timeout, bool) or not isinstance(
                connect_timeout, (int, float)
            ):
                raise ValueError(
                    "connect_timeout_sec must be a number of seconds or None, "
                    f"got {connect_timeout!r}"
                )
            if (
                isinstance(connect_timeout, float)
                and not math.isfinite(connect_timeout)
            ):
                raise ValueError(
                    "connect_timeout_sec must be finite, "
                    f"got {connect_timeout!r}"
                )
            if connect_timeout < 0:
                raise ValueError(
                    "connect_timeout_sec must be >= 0, "
                    f"got {connect_timeout!r}"
                )

        application_name = self.application_name
        if application_name is not None:
            if not isinstance(application_name, str):
                raise ValueError(
                    "application_name must be a string or None, "
                    f"got {application_name!r}"
                )
            if len(application_name) > 64:
                raise ValueError(
                    "application_name must be at most 64 characters, "
                    f"got {len(application_name)}"
                )
            invalid = next(
                (
                    char
                    for char in application_name
                    if not 0x20 <= ord(char) <= 0x7E
                ),
                None,
            )
            if invalid is not None:
                raise ValueError(
                    "application_name must contain only printable ASCII "
                    f"characters (0x20-0x7E), got {invalid!r}"
                )

        session_timezone = self.session_timezone
        if session_timezone is not None:
            if not isinstance(session_timezone, str):
                raise ValueError(
                    "session_timezone must be a string or None, "
                    f"got {session_timezone!r}"
                )
            if session_timezone != "" and not _is_existing_iana_timezone(
                session_timezone
            ):
                raise ValueError(
                    "session_timezone must be an IANA timezone name "
                    "(e.g. 'Asia/Shanghai', 'UTC'), an empty string to disable "
                    f"pinning, or None for auto; got {session_timezone!r}"
                )

    def __repr__(self) -> str:
        """Config repr with the DSN password redacted.

        ``@dataclass`` would otherwise include the raw ``url`` (and therefore
        any embedded password) in logs/tracebacks.  Keep the useful shape and
        pool fields, but render ``url`` through SQLAlchemy's password-hidden
        form.
        """
        return (
            f"{type(self).__name__}(url={_redact_dsn(self.url)!r}, "
            f"pool_size={self.pool_size!r}, pool_overflow={self.pool_overflow!r}, "
            f"echo={self.echo!r}, pool_recycle={self.pool_recycle!r}, "
            f"statement_timeout_ms={self.statement_timeout_ms!r})"
        )

    @classmethod
    def from_env(cls) -> "DatabaseConfig":
        """Build a config from the ``DATABASE_URL`` environment variable.

        PK-08: this fulfils the "from environment" promise previously only
        made by docs. When the env var is unset/empty the local default URL
        is kept — deliberately without any built-in credentials, so a missing
        ``DATABASE_URL`` fails fast at connect time instead of silently
        authenticating against a guessed account.

        F6 (R34): ``AUTOFLOW_DB_SESSION_TIMEZONE`` is read when present —
        unset = auto-resolve the process timezone (``session_timezone=None``);
        empty/whitespace = opt out (``""``); otherwise the stripped value is
        an explicit IANA timezone (validated by ``__post_init__``).
        """
        url = (os.environ.get(DATABASE_URL_ENV) or "").strip()
        kwargs: dict[str, object] = {}
        if url:
            kwargs["url"] = url
        raw_session_timezone = os.environ.get(SESSION_TIMEZONE_ENV)
        if raw_session_timezone is not None:
            kwargs["session_timezone"] = raw_session_timezone.strip()
        return cls(**kwargs)

    def build(self) -> tuple[Engine, sessionmaker]:
        # R134-A1: 双重检查 + 模块级锁——并发首次调用只建一个 engine。
        if self._engine is None:
            with _BUILD_LOCK:
                if self._engine is None:
                    engine = create_engine(
                        _sqlalchemy_url(self.url),
                        pool_size=self.pool_size,
                        max_overflow=self.pool_overflow,
                        echo=self.echo,
                        # PK-08: keep long-lived task connections healthy.
                        pool_pre_ping=True,
                        pool_recycle=self.pool_recycle,
                        # P3-9: 语句级超时经 libpq options 传播（见字段注释）。
                        connect_args=self._connect_args(),
                    )
                    # 顺序有意义：先发布 factory 再发布 engine，旁路读者不会
                    # 看到 (engine, None) 这种半初始化组合。
                    self._session_factory = sessionmaker(bind=engine)
                    self._engine = engine
        return self._engine, self._session_factory  # type: ignore[return-value]

    def _connect_args(self) -> dict:
        """组装 connect_args——仅 postgresql 方言注入 libpq 专属参数。

        "postgresql" 前缀同时覆盖 ``postgresql://`` 与
        ``postgresql+psycopg2://`` 等方言变体；sqlite 等非 PG 形态返回空
        （options/connect_timeout/application_name 都是 libpq 专属，注入别的
        方言直接连接报错）。

        2026-12-07 Python SDK 审计：``connect_timeout_sec`` 注入前向上取整为
        整数秒（psycopg2 只接受整数）且最小 1；``application_name`` 原样透传
        （构造时已校验 ≤64 个可打印 ASCII）。两者为 None 时**不产生对应键**。

        F6 (R34): 默认把会话 ``TimeZone`` 钉到进程当前时区（与 admin-api 的
        ``pg-session-timezone.util.ts`` 同口径）。``session_timezone=None``
        自动解析；显式非空字符串覆盖；``""`` opt-out。与 statement_timeout
        共用同一个 libpq ``options`` 串，按「空格分隔多个 ``-c``」拼接：
        ``-c statement_timeout=<ms> -c TimeZone=<tz>``。解析不到或（绕过构造
        校验的）非法时区不注入 TimeZone，已有 statement_timeout 保持不变。
        """
        if not self.url.startswith("postgresql"):
            return {}

        connect_args: dict[str, object] = {}
        options: list[str] = []
        if self.statement_timeout_ms and self.statement_timeout_ms > 0:
            options.append(
                f"-c statement_timeout={int(self.statement_timeout_ms)}"
            )
        session_timezone = self.session_timezone
        if session_timezone is None:
            session_timezone = resolve_process_timezone()
        if session_timezone and _is_existing_iana_timezone(session_timezone):
            options.append(
                f"{PG_SESSION_TIMEZONE_OPTION_PREFIX}{session_timezone}"
            )
        if options:
            connect_args["options"] = " ".join(options)
        if self.connect_timeout_sec is not None:
            connect_args["connect_timeout"] = max(
                1, math.ceil(self.connect_timeout_sec)
            )
        if self.application_name is not None:
            connect_args["application_name"] = self.application_name
        return connect_args

    def dispose(self) -> None:
        """Close all pooled connections; a later :meth:`build` recreates them."""
        if self._engine is not None:
            self._engine.dispose()
            self._engine = None
            self._session_factory = None


class DatabaseSession:
    """Wrapper around SQLAlchemy session for task code."""

    def __init__(self, config: DatabaseConfig):
        _, self._factory = config.build()

    @contextmanager
    def session(self) -> Generator[Session, None, None]:
        sess = self._factory()
        try:
            try:
                yield sess
                sess.commit()
            except BaseException:
                # R134-A1: 原始错误必须原样逃出。rollback 本身也会失败
                # （连接已被服务端/池判死），那只是次生异常——记录后丢弃，
                # 绝不允许它把真正的 SQL/业务错误替换成 "rollback failed"。
                try:
                    sess.rollback()
                except Exception:
                    logger.exception(
                        "session.rollback() failed while handling another error; "
                        "the original error is preserved"
                    )
                raise
        finally:
            # R134-A1: 同理——已有异常在飞时 close 失败只记录（不得掩盖主
            # 异常）；成功路径上没有主异常，仍然抛给调用方，避免悄悄漏掉
            # 一次"连接没还回池"的失败。
            if sys.exc_info()[0] is not None:
                try:
                    sess.close()
                except Exception:
                    logger.exception(
                        "session.close() failed while handling another error; "
                        "the original error is preserved"
                    )
            else:
                sess.close()


#: PK-08: lazily-built default config backing ``get_session()`` without
#: arguments (kept alive so repeated calls reuse one engine/pool).
_DEFAULT_CONFIG: Optional[DatabaseConfig] = None


def _default_config() -> DatabaseConfig:
    global _DEFAULT_CONFIG
    cfg = _DEFAULT_CONFIG
    if cfg is None:
        with _DEFAULT_CONFIG_LOCK:
            if _DEFAULT_CONFIG is None:
                _DEFAULT_CONFIG = DatabaseConfig.from_env()
            cfg = _DEFAULT_CONFIG
    return cfg


def get_session(config: Optional[DatabaseConfig] = None) -> DatabaseSession:
    """Create a database session from config (or environment defaults).

    When ``config`` is omitted the ``DATABASE_URL`` environment variable is
    honoured via :meth:`DatabaseConfig.from_env`; with the env var unset the
    credential-less local default applies. The default config is cached at
    module level so repeated env-driven calls share one engine.
    """
    cfg = config if config is not None else _default_config()
    return DatabaseSession(cfg)


def dispose_engine(config: Optional[DatabaseConfig] = None) -> None:
    """Dispose an engine and release its pooled connections.

    Call before task process exit so connections are not left for the
    server to reap. With ``config=None`` the module-level default config
    (used by ``get_session()`` without arguments) is disposed and reset —
    the next env-driven ``get_session()`` builds a fresh engine from the
    then-current environment. Passing an explicit config disposes exactly
    that config's engine.
    """
    global _DEFAULT_CONFIG
    if config is not None:
        config.dispose()
        return
    with _DEFAULT_CONFIG_LOCK:
        if _DEFAULT_CONFIG is not None:
            _DEFAULT_CONFIG.dispose()
            _DEFAULT_CONFIG = None
