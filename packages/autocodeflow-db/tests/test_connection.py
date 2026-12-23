"""Unit tests for autocodeflow-db connection helpers."""
from __future__ import annotations

import pytest
from unittest.mock import MagicMock, patch, call

from autocodeflow_db import (
    DatabaseConfig,
    DatabaseSession,
    dispose_engine,
    get_session,
)
from autocodeflow_db.connection import (
    DATABASE_URL_ENV,
    DEFAULT_POOL_RECYCLE_SECONDS,
    _default_config,
)


@pytest.fixture(autouse=True)
def _pin_process_timezone_for_tests(monkeypatch):
    """Make the default session TimeZone deterministic across hosts.

    F6: ``session_timezone=None`` resolves the process timezone. Tests that are
    not about timezone must not depend on the CI host's /etc/localtime; pin
    TZ=UTC here. Timezone-specific tests override it via monkeypatch.
    """
    monkeypatch.setenv("TZ", "UTC")


class TestDatabaseConfig:
    def test_defaults(self):
        cfg = DatabaseConfig()
        assert "postgresql" in cfg.url
        assert cfg.pool_size == 2
        assert cfg.pool_overflow == 0
        assert cfg.echo is False
        assert cfg.session_timezone is None

    def test_custom_url(self):
        cfg = DatabaseConfig(url="postgresql://user:pass@host:5432/mydb")
        assert cfg.url == "postgresql://user:pass@host:5432/mydb"

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_bare_postgres_url_uses_declared_psycopg2_driver(
        self, mock_sessionmaker, mock_create_engine
    ):
        """SQLAlchemy 2.1 defaults bare postgresql:// to psycopg (v3), but the
        package only declares psycopg2-binary.  The engine URL must therefore
        pin +psycopg2 before create_engine resolves the dialect."""
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(url="postgresql://user:pass@db.example.com:5432/app").build()

        assert (
            mock_create_engine.call_args.args[0]
            == "postgresql+psycopg2://user:pass@db.example.com:5432/app"
        )

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_explicit_driver_url_is_not_rewritten(
        self, mock_sessionmaker, mock_create_engine
    ):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(url="postgresql+psycopg://user:pass@db.example.com/app").build()

        assert (
            mock_create_engine.call_args.args[0]
            == "postgresql+psycopg://user:pass@db.example.com/app"
        )

    def test_real_engine_resolves_to_psycopg2_dialect(self):
        """No network: create_engine only resolves the installed DBAPI here."""
        cfg = DatabaseConfig(url="postgresql://user:pass@localhost:5432/db")
        engine, _ = cfg.build()
        try:
            assert engine.dialect.driver == "psycopg2"
        finally:
            cfg.dispose()

    def test_repr_redacts_dsn_password(self):
        cfg = DatabaseConfig(
            url="postgresql://user:supersecret@db.example.com:5432/app"
        )
        rendered = repr(cfg)
        assert "supersecret" not in rendered
        assert "supersecret" not in str(cfg)
        assert "user:***@db.example.com:5432/app" in rendered
        # Other useful fields remain visible for debugging.
        assert "pool_size=2" in rendered

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_build_creates_engine_once(self, mock_sessionmaker, mock_create_engine):
        mock_engine = MagicMock()
        mock_create_engine.return_value = mock_engine
        mock_factory = MagicMock()
        mock_sessionmaker.return_value = mock_factory

        cfg = DatabaseConfig()
        engine1, factory1 = cfg.build()
        engine2, factory2 = cfg.build()  # should reuse

        assert mock_create_engine.call_count == 1
        assert engine1 is engine2
        assert factory1 is factory2

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_build_passes_correct_args(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        cfg = DatabaseConfig(pool_size=10, pool_overflow=20, echo=True)
        cfg.build()

        mock_create_engine.assert_called_once_with(
            "postgresql+psycopg2://localhost:5432/autocodeflow",
            pool_size=10,
            max_overflow=20,
            echo=True,
            # PK-08: connection-hygiene kwargs must ride every engine.
            pool_pre_ping=True,
            pool_recycle=DEFAULT_POOL_RECYCLE_SECONDS,
            # P3-9: statement_timeout 经 libpq options 传播（默认 30s）。
            # F6: 默认还会把会话时区钉到进程时区（本套件固定 TZ=UTC）。
            connect_args={
                "options": "-c statement_timeout=30000 -c TimeZone=UTC"
            },
        )


class TestStatementTimeout:
    """P3-9: 语句级超时——配置传播断言（mock create_engine，不真连库）。

    背景：任务进程 pool_size=2 + 短生命周期——一条挂死查询占满 2 条连接
    就把本进程 DB 面堵死。连接级 statement_timeout 是兜底闸。
    """

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_default_timeout_propagated_to_libpq_options(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig().build()
        kwargs = mock_create_engine.call_args.kwargs
        assert kwargs["connect_args"] == {
            "options": "-c statement_timeout=30000 -c TimeZone=UTC"
        }

    def test_default_value(self):
        assert DatabaseConfig().statement_timeout_ms == 30_000

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_custom_timeout_propagated(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(statement_timeout_ms=5000).build()
        kwargs = mock_create_engine.call_args.kwargs
        assert kwargs["connect_args"] == {
            "options": "-c statement_timeout=5000 -c TimeZone=UTC"
        }

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_zero_disables_statement_timeout(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(statement_timeout_ms=0).build()
        kwargs = mock_create_engine.call_args.kwargs
        # F6: statement_timeout=0 still disables only the timeout; the default
        # session-timezone pin remains (this suite pins TZ=UTC).
        assert kwargs["connect_args"] == {"options": "-c TimeZone=UTC"}

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_non_postgres_url_gets_no_libpq_options(self, mock_sessionmaker, mock_create_engine):
        """options 是 libpq 专属——sqlite 等方言注入即连接报错，必须跳过。"""
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(url="sqlite:///local.db").build()
        kwargs = mock_create_engine.call_args.kwargs
        assert kwargs["connect_args"] == {}

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_dialect_variant_still_gets_options(self, mock_sessionmaker, mock_create_engine):
        """postgresql+psycopg2:// 等方言变体同样命中（startswith 前缀判定）。"""
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(url="postgresql+psycopg2://user@host/db").build()
        kwargs = mock_create_engine.call_args.kwargs
        assert kwargs["connect_args"] == {
            "options": "-c statement_timeout=30000 -c TimeZone=UTC"
        }


class TestOptionalConnectArgs:
    """2026-12-07 Python SDK 审计：connect_timeout_sec / application_name。

    默认 None 必须保持历史 connect_args 逐字节不变（硬要求）；显式设置后
    才注入 libpq 参数；所有非法边界在构造时给出可读 ValueError。
    """

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_default_none_does_not_add_either_key(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig().build()
        connect_args = mock_create_engine.call_args.kwargs["connect_args"]
        assert connect_args == {
            "options": "-c statement_timeout=30000 -c TimeZone=UTC"
        }
        assert "connect_timeout" not in connect_args
        assert "application_name" not in connect_args

    @pytest.mark.parametrize(
        ("configured", "expected"),
        [
            (0, 1),  # 最小 1 秒——0 不会被原样传给 libpq（0 = 无限等待）
            (0.1, 1),
            (1.0, 1),
            (1.2, 2),
            (2.0, 2),
            (2.01, 3),
        ],
    )
    def test_connect_timeout_rounds_up_to_integer_seconds(self, configured, expected):
        cfg = DatabaseConfig(connect_timeout_sec=configured)
        assert cfg._connect_args()["connect_timeout"] == expected

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_explicit_values_reach_create_engine_connect_args(
        self, mock_sessionmaker, mock_create_engine
    ):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        DatabaseConfig(
            connect_timeout_sec=1.2, application_name="autocodeflow-task"
        ).build()
        connect_args = mock_create_engine.call_args.kwargs["connect_args"]
        assert connect_args == {
            "options": "-c statement_timeout=30000 -c TimeZone=UTC",
            "connect_timeout": 2,
            "application_name": "autocodeflow-task",
        }

    def test_non_postgres_url_omits_libpq_only_args(self):
        cfg = DatabaseConfig(
            url="sqlite:///local.db",
            connect_timeout_sec=5,
            application_name="autocodeflow-task",
        )
        assert cfg._connect_args() == {}

    @pytest.mark.parametrize("value", [-1, -0.1, float("inf"), float("-inf"), float("nan")])
    def test_invalid_statement_timeout_rejected(self, value):
        with pytest.raises(ValueError, match="statement_timeout_ms"):
            DatabaseConfig(statement_timeout_ms=value)

    @pytest.mark.parametrize("value", [-1, -0.1, float("inf"), float("-inf"), float("nan")])
    def test_invalid_connect_timeout_rejected(self, value):
        with pytest.raises(ValueError, match="connect_timeout_sec"):
            DatabaseConfig(connect_timeout_sec=value)

    @pytest.mark.parametrize(
        "name",
        [
            "x" * 65,
            "任务",  # 非 ASCII
            "a\nb",  # 控制字符
            "a\tb",
            "a\x00b",
            "a\x7fb",  # DEL 不是可打印 ASCII
        ],
    )
    def test_invalid_application_name_rejected(self, name):
        with pytest.raises(ValueError, match="application_name"):
            DatabaseConfig(application_name=name)

    def test_application_name_boundary_64_printable_ascii_allowed(self):
        name = "a" * 64
        cfg = DatabaseConfig(application_name=name)
        assert cfg.application_name == name

    def test_repr_redacts_password_with_new_fields(self):
        cfg = DatabaseConfig(
            url="postgresql://user:supersecret@db.example.com:5432/app",
            connect_timeout_sec=1.5,
            application_name="autocodeflow-task",
        )
        rendered = repr(cfg)
        assert "supersecret" not in rendered
        assert "user:***@db.example.com:5432/app" in rendered


class TestDatabaseSession:
    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_session_commits_on_success(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sess = MagicMock()
        mock_factory = MagicMock(return_value=mock_sess)
        mock_sessionmaker.return_value = mock_factory

        cfg = DatabaseConfig()
        db = DatabaseSession(cfg)
        with db.session() as sess:
            assert sess is mock_sess

        mock_sess.commit.assert_called_once()
        mock_sess.close.assert_called_once()
        mock_sess.rollback.assert_not_called()

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_session_rolls_back_on_exception(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sess = MagicMock()
        mock_factory = MagicMock(return_value=mock_sess)
        mock_sessionmaker.return_value = mock_factory

        cfg = DatabaseConfig()
        db = DatabaseSession(cfg)
        with pytest.raises(ValueError):
            with db.session():
                raise ValueError("query failed")

        mock_sess.rollback.assert_called_once()
        mock_sess.close.assert_called_once()
        mock_sess.commit.assert_not_called()


class TestGetSession:
    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_get_session_returns_database_session(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        session_obj = get_session()
        assert isinstance(session_obj, DatabaseSession)

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_get_session_accepts_custom_config(self, mock_sessionmaker, mock_create_engine):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        cfg = DatabaseConfig(url="postgresql://custom:pw@db/test")
        session_obj = get_session(cfg)
        assert isinstance(session_obj, DatabaseSession)
        mock_create_engine.assert_called_once_with(
            "postgresql+psycopg2://custom:pw@db/test",
            pool_size=2,
            max_overflow=0,
            echo=False,
            pool_pre_ping=True,
            pool_recycle=DEFAULT_POOL_RECYCLE_SECONDS,
            # P3-9: 默认 30s 语句级超时随每个 engine 传播。
            connect_args={
                "options": "-c statement_timeout=30000 -c TimeZone=UTC"
            },
        )


class TestFromEnv:
    """PK-08: DATABASE_URL 注入必须真实兑现（此前仅文档虚构）。"""

    def test_from_env_reads_database_url(self, monkeypatch):
        monkeypatch.setenv(
            DATABASE_URL_ENV, "postgresql://envuser:envpw@envhost:6543/envdb"
        )
        cfg = DatabaseConfig.from_env()
        assert cfg.url == "postgresql://envuser:envpw@envhost:6543/envdb"

    def test_from_env_falls_back_to_default_when_unset(self, monkeypatch):
        monkeypatch.delenv(DATABASE_URL_ENV, raising=False)
        cfg = DatabaseConfig.from_env()
        assert cfg.url == DatabaseConfig().url
        # 无默认凭据约定不因 env 回落而破坏
        assert "envuser" not in cfg.url

    def test_from_env_ignores_blank_value(self, monkeypatch):
        monkeypatch.setenv(DATABASE_URL_ENV, "   ")
        cfg = DatabaseConfig.from_env()
        assert cfg.url == DatabaseConfig().url

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_get_session_without_config_honours_env(
        self, mock_sessionmaker, mock_create_engine, monkeypatch
    ):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()
        monkeypatch.setenv(
            DATABASE_URL_ENV, "postgresql://envuser:envpw@envhost:6543/envdb"
        )
        # 重置模块级默认配置，隔离其它用例残留
        dispose_engine()

        session_obj = get_session()
        assert isinstance(session_obj, DatabaseSession)
        mock_create_engine.assert_called_once_with(
            "postgresql+psycopg2://envuser:envpw@envhost:6543/envdb",
            pool_size=2,
            max_overflow=0,
            echo=False,
            pool_pre_ping=True,
            pool_recycle=DEFAULT_POOL_RECYCLE_SECONDS,
            connect_args={
                "options": "-c statement_timeout=30000 -c TimeZone=UTC"
            },
        )
        # 清理模块级单例，避免影响后续用例
        dispose_engine()

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_get_session_explicit_config_beats_env(
        self, mock_sessionmaker, mock_create_engine, monkeypatch
    ):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()
        monkeypatch.setenv(
            DATABASE_URL_ENV, "postgresql://envuser:envpw@envhost:6543/envdb"
        )
        dispose_engine()

        cfg = DatabaseConfig(url="postgresql://explicit@db/one")
        get_session(cfg)
        called_url = mock_create_engine.call_args[0][0]
        assert called_url == "postgresql+psycopg2://explicit@db/one"
        dispose_engine()


class TestDisposeEngine:
    """PK-08: engine 必须有显式关闭出口（进程退出前释放连接池）。"""

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_dispose_default_engine_and_reset(self, mock_sessionmaker, mock_create_engine):
        mock_engine = MagicMock()
        mock_create_engine.return_value = mock_engine
        mock_sessionmaker.return_value = MagicMock()
        dispose_engine()  # ensure clean slate

        get_session()  # builds the module-default engine
        assert mock_create_engine.call_count == 1

        dispose_engine()
        mock_engine.dispose.assert_called_once()

        # reset 后再次 get_session 会重建 engine（读当前环境）
        get_session()
        assert mock_create_engine.call_count == 2
        dispose_engine()

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_dispose_specific_config_only(self, mock_sessionmaker, mock_create_engine):
        engine_a, engine_b = MagicMock(), MagicMock()
        mock_create_engine.side_effect = [engine_a, engine_b]
        mock_sessionmaker.return_value = MagicMock()
        dispose_engine()

        cfg_a = DatabaseConfig(url="postgresql://a@db/one")
        cfg_b = DatabaseConfig(url="postgresql://b@db/two")
        get_session(cfg_a)
        get_session(cfg_b)

        dispose_engine(cfg_a)
        engine_a.dispose.assert_called_once()
        engine_b.dispose.assert_not_called()
        # 显式 config 的 dispose 不触碰模块级默认单例
        assert _default_config() is not None
        dispose_engine()

    @patch("autocodeflow_db.connection.create_engine")
    @patch("autocodeflow_db.connection.sessionmaker")
    def test_config_rebuilds_engine_after_dispose(
        self, mock_sessionmaker, mock_create_engine
    ):
        mock_create_engine.return_value = MagicMock()
        mock_sessionmaker.return_value = MagicMock()

        cfg = DatabaseConfig()
        cfg.build()
        cfg.dispose()
        cfg.build()

        assert mock_create_engine.call_count == 2
        dispose_engine(cfg)


class TestRealSqliteSessionLifecycle:
    """PK-29（DEEP_REVIEW 0ef3bbe）：此前 session 生命周期全部 mock create_engine，
    DatabaseSession 的 commit/rollback/close 分支只断言 mock 调用、无真实行为。
    这里用 sqlite 文件引擎跑真实会话，验证：正常退出真 commit、异常真 rollback、
    最终真 close（连接归还池）。"""

    def _make_file_config(self, tmp_path) -> DatabaseConfig:
        # sqlite 文件库走 QueuePool，接受 pool_size/max_overflow（与 PG 一致），
        # 避免内存库 SingletonThreadPool 拒收池参数。
        db_file = tmp_path / "lc.db"
        return DatabaseConfig(url=f"sqlite:///{db_file}")

    def test_real_session_commits_and_persists(self, tmp_path):
        from sqlalchemy import text

        cfg = self._make_file_config(tmp_path)
        db = DatabaseSession(cfg)
        # 建表 + 插入并正常退出 → 应 commit
        with db.session() as sess:
            sess.execute(text("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)"))
            sess.execute(text("INSERT INTO t (id, v) VALUES (1, 'one')"))
        # 新会话应能读到已提交的行
        with db.session() as sess:
            row = sess.execute(text("SELECT v FROM t WHERE id = 1")).one()
            assert row[0] == "one"
        cfg.dispose()

    def test_real_session_rolls_back_on_exception(self, tmp_path):
        from sqlalchemy import text

        cfg = self._make_file_config(tmp_path)
        db = DatabaseSession(cfg)
        with db.session() as sess:
            sess.execute(text("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)"))
            sess.execute(text("INSERT INTO t (id, v) VALUES (1, 'one')"))
        # 第二次会话：插入后抛异常 → 应整体回滚，表里仍只有 1 行
        with pytest.raises(RuntimeError):
            with db.session() as sess:
                sess.execute(text("INSERT INTO t (id, v) VALUES (2, 'two')"))
                raise RuntimeError("boom — rollback please")
        with db.session() as sess:
            count = sess.execute(text("SELECT COUNT(*) FROM t")).scalar()
            assert count == 1  # 第二条未落库
        cfg.dispose()

    def test_real_session_closes_after_use(self, tmp_path):
        from sqlalchemy import text

        cfg = self._make_file_config(tmp_path)
        db = DatabaseSession(cfg)
        # 连续多次 session() 进出不应泄漏连接（文件库 QueuePool）
        with db.session() as sess:
            sess.execute(text("CREATE TABLE t (id INTEGER PRIMARY KEY)"))
        for _ in range(3):
            with db.session() as sess:
                sess.execute(text("SELECT 1")).scalar()
        cfg.dispose()
