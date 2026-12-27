"""Tests for GET /api/telemetry/runtime & pure pre-run artifact disk-budget guard."""
from __future__ import annotations

from collections import namedtuple
from datetime import datetime
import math
import os
import re
import sys
from types import SimpleNamespace

import artifacts as artifacts_module
import auth as auth_module
import main as main_module
import scheduler as scheduler_module
from config import settings
from routers import runtime_telemetry as rt_module

_DiskUsage = namedtuple('DiskUsage', ['total', 'used', 'free'])


# ---------------------------------------------------------------------------
# 1. Authentication, fail-closed, cache-control & zero-secret-leakage
# ---------------------------------------------------------------------------


def test_runtime_telemetry_requires_auth(client):
    assert client.get('/api/telemetry/runtime').status_code == 401


def test_runtime_telemetry_rejects_invalid_bearer_token(client):
    resp = client.get(
        '/api/telemetry/runtime',
        headers={'Authorization': 'Bearer invalid-token'},
    )
    assert resp.status_code == 401


def test_runtime_telemetry_fails_closed_when_no_token_configured(client, monkeypatch):
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.delenv('EXECUTOR_ALLOW_NO_TOKEN', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    resp = client.get('/api/telemetry/runtime')
    assert resp.status_code == 503


def test_runtime_telemetry_sets_no_store_and_never_leaks_secrets_argv_or_paths(
    auth_client, tmp_path, monkeypatch
):
    secret_work_dir = tmp_path / 'canary-secret-workdir-path-991'
    secret_work_dir.mkdir()
    monkeypatch.setattr(settings, 'work_dir', str(secret_work_dir))
    monkeypatch.setenv('SUPER_SECRET_API_KEY', 'sk-canary-telemetry-leak-882')
    monkeypatch.setenv('DATABASE_URL', 'postgres://dbuser:dbpass-canary@db.local/prod')
    monkeypatch.setattr(
        sys,
        'argv',
        ['executor-python', '--token=argv-canary-secret-773', '--dsn=secret://x'],
    )

    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    raw = resp.text
    for forbidden in (
        'testsecret',
        'sk-canary-telemetry-leak-882',
        'SUPER_SECRET_API_KEY',
        'dbpass-canary',
        'argv-canary-secret-773',
        'canary-secret-workdir-path-991',
    ):
        assert forbidden not in raw


# ---------------------------------------------------------------------------
# 2. Exact cross-runtime parity schema & main.app route mounting
# ---------------------------------------------------------------------------


def test_runtime_telemetry_exact_parity_contract_and_types(auth_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 4)
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 0)
    monkeypatch.setattr(scheduler_module, 'get_pull_reserved_slots', lambda: 0)

    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'
    data = resp.json()

    expected_top_keys = {
        'runtime',
        'platform',
        'pythonVersion',
        'pid',
        'uptimeSec',
        'processMemory',
        'eventLoop',
        'activeJobs',
        'workDirDisk',
        'artifactBudget',
        'timestamp',
    }
    assert set(data.keys()) == expected_top_keys

    assert data['runtime'] == 'python'
    assert data['platform'] == sys.platform
    assert re.fullmatch(r'\d+\.\d+\.\d+', data['pythonVersion'])
    assert data['pythonVersion'] == (
        f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}'
    )
    assert data['pid'] == os.getpid()
    assert isinstance(data['uptimeSec'], (int, float)) and data['uptimeSec'] >= 0.0

    # processMemory
    mem = data['processMemory']
    assert set(mem.keys()) == {'rssBytes', 'vmsBytes'}
    assert isinstance(mem['rssBytes'], int) and mem['rssBytes'] > 0
    assert isinstance(mem['vmsBytes'], int) and mem['vmsBytes'] >= 0

    # eventLoop
    loop = data['eventLoop']
    assert set(loop.keys()) == {'lagP50Ms', 'lagP95Ms', 'lagMaxMs'}
    for k in ('lagP50Ms', 'lagP95Ms', 'lagMaxMs'):
        assert isinstance(loop[k], (int, float))
        assert math.isfinite(loop[k]) and loop[k] >= 0.0
    assert loop['lagP50Ms'] <= loop['lagP95Ms'] <= loop['lagMaxMs']

    # activeJobs
    jobs = data['activeJobs']
    assert set(jobs.keys()) == {'count', 'maxConcurrency', 'utilizationPct', 'draining'}
    assert jobs == {
        'count': 0,
        'maxConcurrency': 4,
        'utilizationPct': 0.0,
        'draining': False,
    }

    # workDirDisk
    disk = data['workDirDisk']
    assert set(disk.keys()) == {
        'available',
        'totalBytes',
        'freeBytes',
        'usedPct',
        'lowDiskWarning',
    }
    assert disk['available'] is True
    assert isinstance(disk['totalBytes'], int) and disk['totalBytes'] > 0
    assert isinstance(disk['freeBytes'], int) and disk['freeBytes'] >= 0
    assert isinstance(disk['usedPct'], (int, float))
    assert 0.0 <= disk['usedPct'] <= 100.0
    assert isinstance(disk['lowDiskWarning'], bool)

    # artifactBudget (aligned with artifacts.py MAX_ARTIFACT_SIZE & Node parity)
    budget = data['artifactBudget']
    assert set(budget.keys()) == {'maxArtifactBytes', 'minFreeDiskBytes', 'healthy'}
    assert budget['maxArtifactBytes'] == artifacts_module.MAX_ARTIFACT_SIZE
    assert budget['minFreeDiskBytes'] == 268435456
    assert isinstance(budget['healthy'], bool)

    # timestamp: ISO-8601 UTC
    assert isinstance(data['timestamp'], str) and data['timestamp'].endswith('Z')
    parsed_ts = datetime.fromisoformat(data['timestamp'].replace('Z', '+00:00'))
    assert parsed_ts.tzinfo is not None


def test_main_app_mounts_runtime_telemetry_route():
    openapi_paths = main_module.app.openapi().get('paths', {})
    assert '/api/telemetry/runtime' in openapi_paths
    assert 'get' in openapi_paths['/api/telemetry/runtime']


# ---------------------------------------------------------------------------
# 3. Process memory measurement (macOS bytes vs Linux KiB & /proc/self/statm)
# ---------------------------------------------------------------------------


def test_rusage_rss_bytes_accounts_for_darwin_bytes_vs_linux_kib():
    # macOS reports ru_maxrss directly in bytes
    assert rt_module._rusage_rss_bytes(12_345_678, 'darwin') == 12_345_678
    # Linux and other POSIX report ru_maxrss in KiB
    assert rt_module._rusage_rss_bytes(10_000, 'linux') == 10_000 * 1024
    assert rt_module._rusage_rss_bytes(10_000, 'freebsd14') == 10_000 * 1024
    # Defensive guards
    assert rt_module._rusage_rss_bytes(0, 'darwin') == 0
    assert rt_module._rusage_rss_bytes(-10, 'linux') == 0
    assert rt_module._rusage_rss_bytes(True, 'linux') == 0  # type: ignore[arg-type]


def test_parse_proc_statm_valid_and_invalid_inputs():
    assert rt_module._parse_proc_statm('25000 10240 1200 100 0 500 0\n', 4096) == (
        10240 * 4096,
        25000 * 4096,
    )
    assert rt_module._parse_proc_statm('', 4096) is None
    assert rt_module._parse_proc_statm('only-one-token', 4096) is None
    assert rt_module._parse_proc_statm('abc def', 4096) is None
    assert rt_module._parse_proc_statm('-1 100', 4096) is None
    assert rt_module._parse_proc_statm('100 -5', 4096) is None
    assert rt_module._parse_proc_statm('100 50', 0) is None


def test_read_proc_statm_memory_from_file_and_missing_path(tmp_path, monkeypatch):
    statm_file = tmp_path / 'statm'
    statm_file.write_text('5000 1200 300 0 0 0 0\n', encoding='utf-8')
    monkeypatch.setattr(os, 'sysconf', lambda _name: 4096, raising=False)

    mem = rt_module._read_proc_statm_memory(str(statm_file))
    assert mem == {'rssBytes': 1200 * 4096, 'vmsBytes': 5000 * 4096}

    assert rt_module._read_proc_statm_memory(str(tmp_path / 'missing-statm')) is None


def test_read_process_memory_linux_prefers_statm_and_falls_back_to_rusage(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'linux')
    monkeypatch.setattr(
        rt_module,
        '_read_proc_statm_memory',
        lambda: {'rssBytes': 33_554_432, 'vmsBytes': 134_217_728},
    )
    assert rt_module._read_process_memory() == {
        'rssBytes': 33_554_432,
        'vmsBytes': 134_217_728,
    }

    # If /proc/self/statm is unavailable, degrade to resource.getrusage (KiB -> bytes)
    monkeypatch.setattr(rt_module, '_read_proc_statm_memory', lambda: None)
    fake_resource = SimpleNamespace(
        RUSAGE_SELF=0,
        getrusage=lambda _who: SimpleNamespace(ru_maxrss=2048),
    )
    monkeypatch.setattr(rt_module, '_resource_mod', fake_resource)
    assert rt_module._read_process_memory() == {
        'rssBytes': 2048 * 1024,
        'vmsBytes': 0,
    }


def test_read_process_memory_windows_fallback_when_resource_absent(monkeypatch):
    monkeypatch.setattr(sys, 'platform', 'win32')
    monkeypatch.setattr(rt_module, '_resource_mod', None)

    class _FakeProc:
        def memory_info(self):
            return SimpleNamespace(rss=22_000_000, vms=44_000_000)

    monkeypatch.setattr(rt_module.psutil, 'Process', lambda: _FakeProc())
    assert rt_module._read_process_memory() == {
        'rssBytes': 22_000_000,
        'vmsBytes': 44_000_000,
    }


# ---------------------------------------------------------------------------
# 4. Event-loop lag percentile calculations & bounded ring buffer
# ---------------------------------------------------------------------------


def test_compute_event_loop_lag_stats_percentiles_and_sanitization():
    assert rt_module.compute_event_loop_lag_stats([]) == {
        'lagP50Ms': 0.0,
        'lagP95Ms': 0.0,
        'lagMaxMs': 0.0,
    }

    assert rt_module.compute_event_loop_lag_stats([1.25]) == {
        'lagP50Ms': 1.25,
        'lagP95Ms': 1.25,
        'lagMaxMs': 1.25,
    }

    # 1..20 -> p50=10.0, p95=19.0, max=20.0
    stats = rt_module.compute_event_loop_lag_stats(list(range(1, 21)))
    assert stats == {'lagP50Ms': 10.0, 'lagP95Ms': 19.0, 'lagMaxMs': 20.0}

    # Non-finite, bool, and negative values are safely sanitized
    dirty = [float('nan'), float('inf'), -5.0, True, 2.0, 4.0]  # type: ignore[list-item]
    sanitized = rt_module.compute_event_loop_lag_stats(dirty)
    assert sanitized == {'lagP50Ms': 2.0, 'lagP95Ms': 4.0, 'lagMaxMs': 4.0}


def test_event_loop_lag_ring_buffer_is_strictly_bounded():
    for i in range(200):
        rt_module.record_event_loop_lag_ms(float(i))

    assert len(rt_module._event_loop_lag_samples) == rt_module.EVENT_LOOP_LAG_HISTORY_MAX
    stats = rt_module.get_event_loop_lag_stats()
    # Last 64 values are 136..199
    assert stats['lagMaxMs'] == 199.0
    assert stats['lagP50Ms'] >= 167.0


# ---------------------------------------------------------------------------
# 5. Active jobs utilization, pull reservations & draining state
# ---------------------------------------------------------------------------


def test_active_jobs_utilization_excludes_pull_reservations_and_tracks_drain(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 4)
    # 3 running slots - 1 pull reservation = 2 active jobs -> 50.0%
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 3)
    monkeypatch.setattr(scheduler_module, 'get_pull_reserved_slots', lambda: 1)
    main_module.set_draining(True, active_jobs=2)

    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    assert resp.json()['activeJobs'] == {
        'count': 2,
        'maxConcurrency': 4,
        'utilizationPct': 50.0,
        'draining': True,
    }

    # Over-capacity active count clamps utilizationPct to 100.0
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 7)
    monkeypatch.setattr(scheduler_module, 'get_pull_reserved_slots', lambda: 0)
    resp2 = auth_client.get('/api/telemetry/runtime')
    assert resp2.json()['activeJobs']['utilizationPct'] == 100.0

    # Zero maxConcurrency never divides by zero
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 0)
    resp3 = auth_client.get('/api/telemetry/runtime')
    assert resp3.json()['activeJobs']['utilizationPct'] == 0.0


# ---------------------------------------------------------------------------
# 6. WorkDir disk usage, low-disk warning & safe error degradation
# ---------------------------------------------------------------------------


def test_work_dir_disk_healthy_high_usage_and_low_free_bytes(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(settings, 'disk_warn_percent', 90)

    # Case A: healthy (40% used, 60 GiB free)
    gib = 1024 * 1024 * 1024
    rt_module.set_telemetry_hooks_for_test(
        disk_usage=lambda _path: _DiskUsage(total=100 * gib, used=40 * gib, free=60 * gib),
        memory_reader=lambda: {'rssBytes': 12_345_678, 'vmsBytes': 0},
        event_loop_lag=lambda: {'lagP50Ms': 0.2, 'lagP95Ms': 1.1, 'lagMaxMs': 2.4},
        uptime=lambda: 12.34,
    )
    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    body = resp.json()
    assert body['uptimeSec'] == 12.3
    assert body['processMemory'] == {'rssBytes': 12_345_678, 'vmsBytes': 0}
    assert body['eventLoop'] == {'lagP50Ms': 0.2, 'lagP95Ms': 1.1, 'lagMaxMs': 2.4}
    assert body['workDirDisk'] == {
        'available': True,
        'totalBytes': 100 * gib,
        'freeBytes': 60 * gib,
        'usedPct': 40.0,
        'lowDiskWarning': False,
    }
    assert body['artifactBudget'] == {
        'maxArtifactBytes': artifacts_module.MAX_ARTIFACT_SIZE,
        'minFreeDiskBytes': 268435456,
        'healthy': True,
    }

    # Case B: >= settings.disk_warn_percent triggers lowDiskWarning even if free >= 256 MiB
    rt_module.set_telemetry_hooks_for_test(
        disk_usage=lambda _path: _DiskUsage(total=100 * gib, used=92 * gib, free=8 * gib),
    )
    resp_high = auth_client.get('/api/telemetry/runtime')
    assert resp_high.status_code == 200
    assert resp_high.json()['workDirDisk']['usedPct'] == 92.0
    assert resp_high.json()['workDirDisk']['lowDiskWarning'] is True
    assert resp_high.json()['artifactBudget']['healthy'] is True

    # Case C: freeBytes < 256 MiB triggers BOTH lowDiskWarning and unhealthy artifactBudget
    mib = 1024 * 1024
    rt_module.set_telemetry_hooks_for_test(
        disk_usage=lambda _path: _DiskUsage(total=500 * mib, used=400 * mib, free=100 * mib),
    )
    resp_low = auth_client.get('/api/telemetry/runtime')
    assert resp_low.status_code == 200
    assert resp_low.json()['workDirDisk'] == {
        'available': True,
        'totalBytes': 500 * mib,
        'freeBytes': 100 * mib,
        'usedPct': 80.0,
        'lowDiskWarning': True,
    }
    assert resp_low.json()['artifactBudget']['healthy'] is False


def test_work_dir_disk_degrades_safely_on_error_and_missing_dir(
    auth_client, tmp_path, monkeypatch
):
    # Case A: disk_usage raises OSError (e.g., stale mount / permission denied)
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    def _boom(_path: str):
        raise OSError('EACCES: secret-mount-path-denied')

    rt_module.set_telemetry_hooks_for_test(disk_usage=_boom)
    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    assert 'secret-mount-path-denied' not in resp.text
    assert resp.json()['workDirDisk'] == {
        'available': False,
        'totalBytes': None,
        'freeBytes': None,
        'usedPct': None,
        'lowDiskWarning': False,
    }
    assert resp.json()['artifactBudget']['healthy'] is False

    # Case B: empty work_dir
    rt_module.reset_telemetry_hooks_for_test()
    monkeypatch.setattr(settings, 'work_dir', '')
    resp_empty = auth_client.get('/api/telemetry/runtime')
    assert resp_empty.status_code == 200
    assert resp_empty.json()['workDirDisk'] == {
        'available': False,
        'totalBytes': None,
        'freeBytes': None,
        'usedPct': None,
        'lowDiskWarning': False,
    }
    assert resp_empty.json()['artifactBudget']['healthy'] is False

    # Case C: zero total bytes (degrades cleanly without ZeroDivisionError)
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    rt_module.set_telemetry_hooks_for_test(
        disk_usage=lambda _path: _DiskUsage(total=0, used=0, free=0),
    )
    resp_zero = auth_client.get('/api/telemetry/runtime')
    assert resp_zero.status_code == 200
    assert resp_zero.json()['workDirDisk']['available'] is False
    assert resp_zero.json()['workDirDisk']['usedPct'] is None
    assert resp_zero.json()['artifactBudget']['healthy'] is False


# ---------------------------------------------------------------------------
# 7. Pure pre-run artifact disk-budget guard (100% Node parity) & env overrides
# ---------------------------------------------------------------------------


def test_evaluate_artifact_disk_budget_allows_within_limits_and_exact_boundary():
    max_art = rt_module.DEFAULT_MAX_ARTIFACT_BYTES     # 100 MiB
    min_free = rt_module.DEFAULT_MIN_FREE_DISK_BYTES   # 256 MiB

    # Baseline check (requested_artifact_bytes=0) with exact floor
    ok_base = rt_module.evaluate_artifact_disk_budget(min_free, 0)
    assert ok_base == {
        'allowed': True,
        'reason': 'ok',
        'headroomBytes': min_free,
    }

    # Exact boundary: requested == max_art and free - requested == min_free
    exact = rt_module.evaluate_artifact_disk_budget(min_free + max_art, max_art)
    assert exact == {
        'allowed': True,
        'reason': 'ok',
        'headroomBytes': min_free,
    }


def test_evaluate_artifact_disk_budget_matches_every_node_rejection_reason():
    max_art = rt_module.DEFAULT_MAX_ARTIFACT_BYTES
    min_free = rt_module.DEFAULT_MIN_FREE_DISK_BYTES
    gib = 1024 * 1024 * 1024

    # 1. Invalid budget limits
    for bad_limits in (
        {'min_free_bytes': -1, 'max_artifact_bytes': max_art},
        {'min_free_bytes': min_free, 'max_artifact_bytes': 0},
        {'min_free_bytes': float('nan'), 'max_artifact_bytes': max_art},
        {'min_free_bytes': min_free, 'max_artifact_bytes': True},
    ):
        res = rt_module.evaluate_artifact_disk_budget(10 * gib, 1024, **bad_limits)  # type: ignore[arg-type]
        assert res == {
            'allowed': False,
            'reason': 'invalid_budget_limits',
            'headroomBytes': None,
        }

    # 2. Invalid requested bytes
    for bad_req in (-10, True, float('nan'), float('inf')):
        res = rt_module.evaluate_artifact_disk_budget(10 * gib, bad_req)  # type: ignore[arg-type]
        assert res == {
            'allowed': False,
            'reason': 'invalid_requested_bytes',
            'headroomBytes': None,
        }

    # 3. Unavailable disk stats
    for bad_free in (None, -1, float('nan'), True):
        res = rt_module.evaluate_artifact_disk_budget(bad_free, 1024)  # type: ignore[arg-type]
        assert res == {
            'allowed': False,
            'reason': 'disk_stats_unavailable',
            'headroomBytes': None,
        }

    # 3b. Unavailable disk stats + oversized artifact fails fast with exceeds_max_artifact_bytes
    assert rt_module.evaluate_artifact_disk_budget(None, max_art + 1) == {
        'allowed': False,
        'reason': 'exceeds_max_artifact_bytes',
        'headroomBytes': None,
    }

    # 4. Requested artifact exceeds per-artifact limit (with headroom computed)
    too_big = rt_module.evaluate_artifact_disk_budget(10 * gib, max_art + 1)
    assert too_big == {
        'allowed': False,
        'reason': 'exceeds_max_artifact_bytes',
        'headroomBytes': 10 * gib - (max_art + 1),
    }

    # 5. Insufficient post-write disk headroom
    no_headroom = rt_module.evaluate_artifact_disk_budget(min_free + 10_000, 10_001)
    assert no_headroom == {
        'allowed': False,
        'reason': 'insufficient_disk_headroom',
        'headroomBytes': min_free - 1,
    }

    # 5b. Baseline free already below min_free_bytes
    below_floor = rt_module.evaluate_artifact_disk_budget(min_free - 1, 0)
    assert below_floor == {
        'allowed': False,
        'reason': 'insufficient_disk_headroom',
        'headroomBytes': min_free - 1,
    }


def test_artifact_budget_env_overrides_and_invalid_fallbacks(auth_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    mib = 1024 * 1024
    rt_module.set_telemetry_hooks_for_test(
        disk_usage=lambda _path: _DiskUsage(total=2000 * mib, used=1500 * mib, free=500 * mib),
    )

    # Valid env overrides (canonical Node-parity env var names)
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MAX_BYTES', str(10 * mib))
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES', str(600 * mib))
    resp = auth_client.get('/api/telemetry/runtime')
    assert resp.status_code == 200
    assert resp.json()['artifactBudget'] == {
        'maxArtifactBytes': 10 * mib,
        'minFreeDiskBytes': 600 * mib,
        'healthy': False,  # 500 MiB free < 600 MiB min
    }

    # Explicit 0 disables minFreeDiskBytes floor (parity with Node resolveMinFreeDiskBytes)
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES', '0')
    assert rt_module.resolve_min_free_disk_bytes() == 0

    # Invalid/non-positive env values safely fall back to defaults
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MAX_BYTES', 'not-a-number')
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES', '-100')
    assert rt_module.resolve_artifact_budget_limits() == (
        rt_module.DEFAULT_MAX_ARTIFACT_BYTES,
        rt_module.DEFAULT_MIN_FREE_DISK_BYTES,
    )
    monkeypatch.setenv('EXECUTOR_ARTIFACT_MAX_BYTES', '0')
    assert rt_module.resolve_max_artifact_bytes() == rt_module.DEFAULT_MAX_ARTIFACT_BYTES
