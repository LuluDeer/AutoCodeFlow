"""F6 (R34): PostgreSQL session timezone pinned via libpq ``options``.

The Node admin-api util (``pg-session-timezone.util.ts``) pins the PG session
``TimeZone`` to the *process* IANA timezone (not hardcoded UTC). These tests
cover the Python mirror: deterministic default resolution, explicit override,
opt-out, injection-shape validation, composition with statement_timeout, and
non-PostgreSQL URLs staying empty.
"""
from __future__ import annotations

from dataclasses import fields
from unittest.mock import MagicMock, patch

import pytest

from autocodeflow_db import DatabaseConfig
from autocodeflow_db import connection as connection_module
from autocodeflow_db.connection import (
    DATABASE_URL_ENV,
    PG_SESSION_TIMEZONE_OPTION_PREFIX,
    SESSION_TIMEZONE_ENV,
    resolve_process_timezone,
)


class TestSessionTimezoneConnectArgs:
    def test_default_follows_process_timezone(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        connect_args = DatabaseConfig()._connect_args()
        assert connect_args == {
            "options": "-c statement_timeout=30000 -c TimeZone=Asia/Shanghai"
        }
        assert PG_SESSION_TIMEZONE_OPTION_PREFIX == "-c TimeZone="

    def test_explicit_timezone_overrides_process_timezone(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig(session_timezone="America/New_York")
        assert cfg._connect_args()["options"] == (
            "-c statement_timeout=30000 -c TimeZone=America/New_York"
        )

    def test_explicit_timezone_survives_zero_statement_timeout(self):
        cfg = DatabaseConfig(statement_timeout_ms=0, session_timezone="UTC")
        assert cfg._connect_args() == {"options": "-c TimeZone=UTC"}

    def test_empty_string_opts_out_and_keeps_other_options(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig(session_timezone="")
        connect_args = cfg._connect_args()
        assert connect_args == {"options": "-c statement_timeout=30000"}
        assert "TimeZone" not in connect_args["options"]

    def test_opt_out_with_zero_timeout_returns_empty(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig(statement_timeout_ms=0, session_timezone="")
        assert cfg._connect_args() == {}

    def test_other_libpq_args_still_flow_alongside_timezone(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig(
            session_timezone="Europe/Berlin",
            connect_timeout_sec=1.2,
            application_name="autocodeflow-task",
        )
        assert cfg._connect_args() == {
            "options": "-c statement_timeout=30000 -c TimeZone=Europe/Berlin",
            "connect_timeout": 2,
            "application_name": "autocodeflow-task",
        }

    def test_build_passes_combined_options_to_create_engine(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        with patch(
            "autocodeflow_db.connection.create_engine", return_value=MagicMock()
        ) as mock_create_engine, patch(
            "autocodeflow_db.connection.sessionmaker", return_value=MagicMock()
        ):
            DatabaseConfig(session_timezone="Asia/Tokyo").build()
        assert mock_create_engine.call_args.kwargs["connect_args"] == {
            "options": "-c statement_timeout=30000 -c TimeZone=Asia/Tokyo"
        }

    @pytest.mark.parametrize(
        "url",
        [
            "sqlite:///local.db",
            "sqlite:///:memory:",
            "mysql+pymysql://user@host/db",
        ],
    )
    def test_non_postgres_url_still_gets_no_libpq_args(self, url, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig(
            url=url,
            session_timezone="Asia/Shanghai",
            connect_timeout_sec=5,
            application_name="autocodeflow-task",
        )
        assert cfg._connect_args() == {}


class TestSessionTimezoneValidation:
    @pytest.mark.parametrize(
        "value",
        [
            "Asia/Shanghai -c statement_timeout=0",  # libpq option injection
            "Asia/Shanghai\n-c statement_timeout=0",
            "UTC;SELECT 1",
            "UTC'",
            'UTC"',
            "-c TimeZone=UTC",
            "../../etc/passwd",
            "Asia//Shanghai",
            "Asia/../Shanghai",
            "Asia/Shanghai/",
            "/Asia/Shanghai",
            "上海",
            " ",
            "UTC\x00",
            "UTC=Asia/Shanghai",
        ],
    )
    def test_invalid_explicit_timezone_rejected(self, value):
        with pytest.raises(ValueError, match="session_timezone"):
            DatabaseConfig(session_timezone=value)

    @pytest.mark.parametrize("value", [123, True, ["UTC"], b"UTC"])
    def test_non_string_session_timezone_rejected(self, value):
        with pytest.raises(ValueError, match="session_timezone"):
            DatabaseConfig(session_timezone=value)  # type: ignore[arg-type]

    def test_mutated_invalid_timezone_is_not_injected_and_timeout_survives(self):
        cfg = DatabaseConfig()
        # Bypass __post_init__ validation (dataclass is mutable): _connect_args
        # must still refuse to build an options string from the invalid value.
        cfg.session_timezone = "UTC -c statement_timeout=0"
        assert cfg._connect_args() == {"options": "-c statement_timeout=30000"}

    @pytest.mark.parametrize("value", ["Asia/Shangai", "UTC+8", "Etc/Nowhere"])
    def test_unknown_iana_explicit_timezone_rejected(self, value):
        # P-04: shape-valid but non-existent IANA names are rejected up front
        # instead of reaching libpq and causing a connection-time FATAL.
        with pytest.raises(ValueError, match="IANA timezone"):
            DatabaseConfig(session_timezone=value)

    def test_mutated_unknown_iana_timezone_is_not_injected(self, caplog):
        cfg = DatabaseConfig()
        cfg.session_timezone = "Asia/Shangai"
        with caplog.at_level("WARNING", logger="autocodeflow_db.connection"):
            assert cfg._connect_args() == {"options": "-c statement_timeout=30000"}
        assert "Asia/Shangai" in caplog.text

    def test_invalid_resolved_timezone_is_not_injected(self, monkeypatch):
        monkeypatch.setattr(
            connection_module,
            "resolve_process_timezone",
            lambda: "UTC -c statement_timeout=0",
        )
        assert DatabaseConfig()._connect_args() == {
            "options": "-c statement_timeout=30000"
        }

    def test_session_timezone_is_last_init_field_with_default(self):
        init_fields = [item for item in fields(DatabaseConfig) if item.init]
        assert init_fields[-1].name == "session_timezone"
        assert init_fields[-1].default is None

    def test_positional_constructor_remains_compatible(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        legacy = DatabaseConfig(
            "postgresql://u@h/db", 2, 0, False, 1800, 5000, None, "app"
        )
        assert legacy.session_timezone is None
        assert legacy._connect_args()["options"].endswith(
            "-c TimeZone=Asia/Shanghai"
        )
        explicit = DatabaseConfig(
            "postgresql://u@h/db", 2, 0, False, 1800, 5000, None, "app", "UTC"
        )
        assert explicit.session_timezone == "UTC"


class TestProcessTimezoneResolution:
    def test_tz_env_is_authoritative(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        assert resolve_process_timezone() == "Asia/Shanghai"

    def test_tz_env_accepts_leading_colon(self, monkeypatch):
        monkeypatch.setenv("TZ", ":Europe/Berlin")
        assert resolve_process_timezone() == "Europe/Berlin"

    def test_tz_env_accepts_zoneinfo_path(self, monkeypatch, tmp_path):
        zone_file = tmp_path / "zoneinfo" / "Asia" / "Shanghai"
        zone_file.parent.mkdir(parents=True)
        zone_file.write_text("", encoding="utf-8")
        monkeypatch.setenv("TZ", str(zone_file))
        assert resolve_process_timezone() == "Asia/Shanghai"

    def test_tz_env_accepts_zoneinfo_path_under_posix_subdir(
        self, monkeypatch, tmp_path
    ):
        zone_file = tmp_path / "zoneinfo" / "posix" / "Asia" / "Shanghai"
        zone_file.parent.mkdir(parents=True)
        zone_file.write_text("", encoding="utf-8")
        monkeypatch.setenv("TZ", str(zone_file))
        assert resolve_process_timezone() == "Asia/Shanghai"

    def test_empty_tz_env_means_utc(self, monkeypatch):
        monkeypatch.setenv("TZ", "")
        assert resolve_process_timezone() == "UTC"

    def test_invalid_tz_env_returns_none_and_keeps_timeout(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai -c statement_timeout=0")
        assert resolve_process_timezone() is None
        assert DatabaseConfig()._connect_args() == {
            "options": "-c statement_timeout=30000"
        }

    @pytest.mark.parametrize("tz", ["Asia/Shangai", "UTC+8"])
    def test_typo_tz_env_is_ignored_with_warning_and_not_injected(
        self, monkeypatch, caplog, tz
    ):
        # P-04: Node's Intl returns undefined for these TZ values and skips
        # injection; Python must do the same instead of injecting into libpq.
        monkeypatch.setenv("TZ", tz)
        with caplog.at_level("WARNING", logger="autocodeflow_db.connection"):
            assert resolve_process_timezone() is None
            assert DatabaseConfig()._connect_args() == {
                "options": "-c statement_timeout=30000"
            }
        assert tz in caplog.text

    def test_localtime_symlink_resolves_zoneinfo_name(
        self, monkeypatch, tmp_path
    ):
        zone_file = tmp_path / "zoneinfo" / "Asia" / "Shanghai"
        zone_file.parent.mkdir(parents=True)
        zone_file.write_text("", encoding="utf-8")
        localtime = tmp_path / "localtime"
        try:
            localtime.symlink_to(zone_file)
        except OSError:
            pytest.skip("symlinks unavailable on this platform")
        monkeypatch.delenv("TZ", raising=False)
        monkeypatch.setattr(connection_module, "_LOCALTIME_PATH", str(localtime))
        monkeypatch.setattr(
            connection_module, "_ETC_TIMEZONE_PATH", str(tmp_path / "missing")
        )
        assert resolve_process_timezone() == "Asia/Shanghai"
        assert DatabaseConfig()._connect_args()["options"].endswith(
            "-c TimeZone=Asia/Shanghai"
        )

    def test_etc_timezone_file_is_fallback(self, monkeypatch, tmp_path):
        etc_timezone = tmp_path / "timezone"
        etc_timezone.write_text("# comment\n\nEurope/Paris\n", encoding="utf-8")
        monkeypatch.delenv("TZ", raising=False)
        monkeypatch.setattr(
            connection_module, "_LOCALTIME_PATH", str(tmp_path / "missing-localtime")
        )
        monkeypatch.setattr(
            connection_module, "_ETC_TIMEZONE_PATH", str(etc_timezone)
        )
        assert resolve_process_timezone() == "Europe/Paris"

    def test_invalid_etc_timezone_file_is_ignored(self, monkeypatch, tmp_path):
        etc_timezone = tmp_path / "timezone"
        etc_timezone.write_text(
            "Europe/Paris -c statement_timeout=0\n", encoding="utf-8"
        )
        monkeypatch.delenv("TZ", raising=False)
        monkeypatch.setattr(
            connection_module, "_LOCALTIME_PATH", str(tmp_path / "missing-localtime")
        )
        monkeypatch.setattr(
            connection_module, "_ETC_TIMEZONE_PATH", str(etc_timezone)
        )
        assert resolve_process_timezone() is None

    def test_no_clue_returns_none_and_does_not_inject(self, monkeypatch, tmp_path):
        monkeypatch.delenv("TZ", raising=False)
        monkeypatch.setattr(
            connection_module, "_LOCALTIME_PATH", str(tmp_path / "missing-localtime")
        )
        monkeypatch.setattr(
            connection_module, "_ETC_TIMEZONE_PATH", str(tmp_path / "missing-timezone")
        )
        assert resolve_process_timezone() is None
        assert DatabaseConfig()._connect_args() == {
            "options": "-c statement_timeout=30000"
        }

    def test_localtime_not_in_zoneinfo_tree_is_ignored(self, monkeypatch, tmp_path):
        localtime = tmp_path / "localtime"
        localtime.write_text("", encoding="utf-8")
        monkeypatch.delenv("TZ", raising=False)
        monkeypatch.setattr(connection_module, "_LOCALTIME_PATH", str(localtime))
        monkeypatch.setattr(
            connection_module, "_ETC_TIMEZONE_PATH", str(tmp_path / "missing")
        )
        assert resolve_process_timezone() is None


class TestSessionTimezoneFromEnv:
    def test_from_env_unset_is_auto(self, monkeypatch):
        monkeypatch.delenv(SESSION_TIMEZONE_ENV, raising=False)
        monkeypatch.delenv(DATABASE_URL_ENV, raising=False)
        assert DatabaseConfig.from_env().session_timezone is None

    def test_from_env_reads_explicit_value(self, monkeypatch):
        monkeypatch.setenv(SESSION_TIMEZONE_ENV, " Europe/Berlin ")
        monkeypatch.setenv(DATABASE_URL_ENV, "postgresql://envuser@envhost/envdb")
        cfg = DatabaseConfig.from_env()
        assert cfg.session_timezone == "Europe/Berlin"
        assert cfg.url == "postgresql://envuser@envhost/envdb"

    def test_from_env_blank_is_opt_out(self, monkeypatch):
        monkeypatch.setenv(SESSION_TIMEZONE_ENV, "   ")
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        cfg = DatabaseConfig.from_env()
        assert cfg.session_timezone == ""
        assert cfg._connect_args() == {"options": "-c statement_timeout=30000"}

    def test_from_env_invalid_value_rejected(self, monkeypatch):
        monkeypatch.setenv(SESSION_TIMEZONE_ENV, "UTC -c statement_timeout=0")
        with pytest.raises(ValueError, match="session_timezone"):
            DatabaseConfig.from_env()

    def test_from_env_explicit_value_overrides_tz_env(self, monkeypatch):
        monkeypatch.setenv("TZ", "Asia/Shanghai")
        monkeypatch.setenv(SESSION_TIMEZONE_ENV, "UTC")
        cfg = DatabaseConfig.from_env()
        assert cfg._connect_args()["options"] == (
            "-c statement_timeout=30000 -c TimeZone=UTC"
        )

    def test_env_constant_is_stable(self):
        assert SESSION_TIMEZONE_ENV == "AUTOFLOW_DB_SESSION_TIMEZONE"
