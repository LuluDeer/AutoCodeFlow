"""Tests for Wave 56 Day-2 maintenance ops endpoints.

Covers:
  1. ``GET /api/config/effective`` — auth enforcement, allowlisted schema,
     ``env | settings | default`` source provenance, sanitized Admin API origin,
     and mandatory canary secret-leak verification.
  2. ``POST /api/gc-workdir`` — auth enforcement, strict request validation,
     safe ``dryRun=True`` default, oldest-first ``maxDeleteCount`` cap,
     protected infrastructure directories, live execution & meta status
     protection, POSIX symlink refusal + containment + TOCTOU defense,
     optional ``includeVenvs`` cleanup, and fail-closed liveness handling.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import threading
import time

import pytest

import admin_api as admin_api_module
import auth as auth_module
from config import EXECUTOR_VERSION, PROTOCOL_VERSION, settings
import main as main_module
import maintenance
from routers import execute as execute_module
from routers import maintenance_ops as ops_module


def _age_path(path: Path, hours: float) -> None:
    stamp = time.time() - hours * 3600.0
    os.utime(path, (stamp, stamp))


# ---------------------------------------------------------------------------
# 1. GET /api/config/effective
# ---------------------------------------------------------------------------


def test_effective_config_requires_auth(client):
    assert client.get('/api/config/effective').status_code == 401


def test_effective_config_fails_closed_without_token(client, monkeypatch):
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.delenv('EXECUTOR_ALLOW_NO_TOKEN', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    assert client.get('/api/config/effective').status_code == 503


def test_effective_config_returns_allowlisted_fields_and_no_store_header(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.delenv('ADMIN_API_URLS', raising=False)
    monkeypatch.delenv('ADMIN_API_TOKEN', raising=False)
    monkeypatch.setattr(auth_module, '_dynamic_token', None)
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 12)
    monkeypatch.setattr(settings, 'task_timeout_seconds', 600)
    monkeypatch.setattr(settings, 'task_sandbox', 'bwrap')
    monkeypatch.setattr(settings, 'executor_pull_mode', True)
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin-primary.local:3105/api/')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')

    resp = auth_client.get('/api/config/effective')
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'

    data = resp.json()
    assert data['runtime'] == 'python'
    assert data['executorVersion'] == EXECUTOR_VERSION
    assert data['protocolVersion'] == PROTOCOL_VERSION
    assert data['workDir'] == str(tmp_path)
    assert data['maxConcurrency'] == 12
    assert data['timeoutCapMs'] == 600_000
    assert data['timeoutCapSec'] == 600
    assert data['taskSandbox'] == 'bwrap'
    assert data['sandboxMode'] == 'bwrap'
    assert data['pullMode'] is True
    assert data['metricsAuthMode'] == 'required'
    assert isinstance(data['logLimits'], dict)
    for lk in (
        'retentionDays',
        'flushMaxRounds',
        'flushTimeBudgetMs',
        'flushShutdownTimeoutMs',
        'maxPageLines',
        'maxBufferedBytes',
    ):
        assert isinstance(data['logLimits'][lk], int) and data['logLimits'][lk] > 0
    assert data['adminApiOrigin'] == 'http://admin-primary.local:3105'
    assert data['activeAdminApiOrigin'] == 'http://admin-primary.local:3105'
    assert data['configuredAdminApiUrlsCount'] == 1
    assert data['hasExecutorToken'] is True
    assert data['hasAdminApiToken'] is False
    assert isinstance(data['timestamp'], str) and data['timestamp'].endswith('Z')

    sources = data['sources']
    assert isinstance(sources, dict)
    for key, provenance in sources.items():
        if isinstance(provenance, dict):
            for sub_key, sub_prov in provenance.items():
                assert sub_prov in ('env', 'settings', 'default'), (
                    f'invalid provenance for {key}.{sub_key}: {sub_prov}'
                )
        else:
            assert provenance in ('env', 'settings', 'default'), (
                f'invalid provenance for {key}: {provenance}'
            )


def test_effective_config_source_provenance_env_settings_and_default(
    auth_client, tmp_path, monkeypatch
):
    # Clear env overrides first so defaults are observable
    for var in (
        'WORK_DIR',
        'MAX_CONCURRENT_TASKS',
        'TASK_TIMEOUT_SECONDS',
        'TASK_SANDBOX',
        'EXECUTOR_PULL_MODE',
        'ADMIN_API_URLS',
        'ADMIN_API_URL',
        'ADMIN_API_URL_INTERNAL',
        'ADMIN_API_URL_EXTERNAL',
        'ADMIN_API_TOKEN',
    ):
        monkeypatch.delenv(var, raising=False)

    monkeypatch.setattr(auth_module, '_dynamic_token', None)
    monkeypatch.setattr(settings, 'work_dir', '/tmp/autocodeflow/tasks')
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 10)
    monkeypatch.setattr(settings, 'task_timeout_seconds', 300)
    monkeypatch.setattr(settings, 'task_sandbox', '')
    monkeypatch.setattr(settings, 'executor_pull_mode', False)
    monkeypatch.setattr(settings, 'admin_api_urls', '')
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin-api:3105')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')

    resp_default = auth_client.get('/api/config/effective')
    assert resp_default.status_code == 200
    d_default = resp_default.json()
    assert d_default['sandboxMode'] == 'none'
    assert d_default['sources']['workDir'] == 'default'
    assert d_default['sources']['maxConcurrency'] == 'default'
    assert d_default['sources']['timeoutCapSec'] == 'default'
    assert d_default['sources']['sandboxMode'] == 'default'
    assert d_default['sources']['pullMode'] == 'default'
    assert d_default['sources']['activeAdminApiOrigin'] == 'default'
    assert d_default['sources']['configuredAdminApiUrlsCount'] == 'default'
    assert d_default['sources']['hasExecutorToken'] == 'env'  # conftest sets EXECUTOR_SHARED_TOKEN
    assert d_default['sources']['hasAdminApiToken'] == 'default'

    # Now mutate settings without matching env vars -> provenance becomes 'settings'
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(settings, 'max_concurrent_tasks', 25)
    monkeypatch.setattr(settings, 'task_timeout_seconds', 900)
    monkeypatch.setattr(settings, 'task_sandbox', 'bwrap')
    monkeypatch.setattr(settings, 'executor_pull_mode', True)
    monkeypatch.setattr(settings, 'admin_api_url', 'http://reloaded-admin.internal:3105')
    monkeypatch.setattr(auth_module, '_dynamic_token', 'dynamic-admin-token-value')

    resp_settings = auth_client.get('/api/config/effective')
    assert resp_settings.status_code == 200
    d_settings = resp_settings.json()
    assert d_settings['hasAdminApiToken'] is True
    assert d_settings['sources']['workDir'] == 'settings'
    assert d_settings['sources']['maxConcurrency'] == 'settings'
    assert d_settings['sources']['timeoutCapSec'] == 'settings'
    assert d_settings['sources']['sandboxMode'] == 'settings'
    assert d_settings['sources']['pullMode'] == 'settings'
    assert d_settings['sources']['activeAdminApiOrigin'] == 'settings'
    assert d_settings['sources']['configuredAdminApiUrlsCount'] == 'settings'
    assert d_settings['sources']['hasAdminApiToken'] == 'settings'

    # Now set matching env vars -> provenance becomes 'env'
    monkeypatch.setenv('WORK_DIR', str(tmp_path))
    monkeypatch.setenv('MAX_CONCURRENT_TASKS', '25')
    monkeypatch.setenv('TASK_TIMEOUT_SECONDS', '900')
    monkeypatch.setenv('TASK_SANDBOX', 'bwrap')
    monkeypatch.setenv('EXECUTOR_PULL_MODE', 'true')
    monkeypatch.setenv(
        'ADMIN_API_URLS',
        'https://admin-1.internal:8443/api, https://admin-2.internal:8443/api',
    )
    monkeypatch.setenv('ADMIN_API_TOKEN', 'env-admin-token-secret')

    resp_env = auth_client.get('/api/config/effective')
    assert resp_env.status_code == 200
    d_env = resp_env.json()
    assert d_env['configuredAdminApiUrlsCount'] == 2
    assert d_env['activeAdminApiOrigin'] == 'https://admin-1.internal:8443'
    assert d_env['hasAdminApiToken'] is True
    for k in (
        'workDir',
        'maxConcurrency',
        'timeoutCapSec',
        'sandboxMode',
        'pullMode',
        'activeAdminApiOrigin',
        'configuredAdminApiUrlsCount',
        'hasExecutorToken',
        'hasAdminApiToken',
    ):
        assert d_env['sources'][k] == 'env', f'expected env provenance for {k}'


def test_effective_config_canary_secret_leak_zero_exposure(
    client, tmp_path, monkeypatch
):
    """Mandatory canary test: zero secret substrings may ever appear in response."""
    canary_shared = 'CANARY_EXECUTOR_SHARED_TOKEN_9f8e7d6c'
    canary_secret = 'CANARY_EXECUTOR_SECRET_5b4a3c2d'
    canary_admin_token = 'CANARY_ADMIN_API_TOKEN_1a2b3c4d'
    canary_dynamic = 'CANARY_DYNAMIC_TOKEN_7e6f5a4b'
    canary_url_user = 'CANARY_URL_USER_4421'
    canary_url_pass = 'CANARY_URL_PASS_8832'
    canary_url_qs = 'CANARY_QS_TOKEN_7743'
    canary_url_frag = 'CANARY_FRAG_6654'
    canary_pypi_user = 'CANARY_PYPI_USER_5565'
    canary_pypi_pass = 'CANARY_PYPI_PASS_4476'
    canary_callback = 'CANARY_CALLBACK_SECRET_3387'
    canary_metrics_tok = 'CANARY_METRICS_TOKEN_2298'

    monkeypatch.delenv('ADMIN_API_URLS', raising=False)
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', canary_shared)
    monkeypatch.setenv('EXECUTOR_SECRET', canary_secret)
    monkeypatch.setenv('ADMIN_API_TOKEN', canary_admin_token)
    monkeypatch.setenv('EXECUTION_CALLBACK_SECRET', canary_callback)
    monkeypatch.setenv('EXECUTOR_METRICS_TOKEN', canary_metrics_tok)
    monkeypatch.setattr(settings, 'executor_shared_token', canary_shared)
    monkeypatch.setattr(settings, 'executor_secret', canary_secret)
    monkeypatch.setattr(auth_module, '_dynamic_token', canary_dynamic)
    unsafe_url = (
        f'https://{canary_url_user}:{canary_url_pass}@admin.vault.local:8443/internal/api'
        f'?token={canary_url_qs}#{canary_url_frag}'
    )
    monkeypatch.setattr(settings, 'admin_api_url', unsafe_url)
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(settings, 'pypi_registry_url', 'https://pypi.private.local/simple')
    monkeypatch.setattr(settings, 'pypi_registry_username', canary_pypi_user)
    monkeypatch.setattr(settings, 'pypi_registry_password', canary_pypi_pass)
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    # 1. Unsafe credential/query/fragment URL is rejected fail-closed with zero secret exposure
    assert admin_api_module.sanitize_admin_api_origin(unsafe_url) == 'https://admin.vault.local:8443'
    resp_unsafe = client.get(
        '/api/config/effective',
        headers={'Authorization': f'Bearer {canary_shared}'},
    )
    assert resp_unsafe.status_code == 200
    data_unsafe = resp_unsafe.json()
    assert data_unsafe['adminApiOrigin'] is None
    assert data_unsafe['activeAdminApiOrigin'] == ''
    assert data_unsafe['hasExecutorToken'] is True
    assert data_unsafe['hasAdminApiToken'] is True
    for canary in (
        canary_shared,
        canary_secret,
        canary_admin_token,
        canary_dynamic,
        canary_url_user,
        canary_url_pass,
        canary_url_qs,
        canary_url_frag,
        canary_pypi_user,
        canary_pypi_pass,
        canary_callback,
        canary_metrics_tok,
        'pypi.private.local',
        '/internal/api',
    ):
        assert canary not in resp_unsafe.text, f'Canary secret leaked into /api/config/effective: {canary}'

    # 2. Valid path-bearing URL exposes origin ONLY (strips /internal/api) with zero secret leaks
    monkeypatch.setattr(settings, 'admin_api_url', 'https://admin.vault.local:8443/internal/api')
    resp = client.get(
        '/api/config/effective',
        headers={'Authorization': f'Bearer {canary_shared}'},
    )
    assert resp.status_code == 200
    raw = resp.text
    data = resp.json()

    assert data['adminApiOrigin'] == 'https://admin.vault.local:8443'
    assert data['activeAdminApiOrigin'] == 'https://admin.vault.local:8443'
    assert data['hasExecutorToken'] is True
    assert data['hasAdminApiToken'] is True

    for canary in (
        canary_shared,
        canary_secret,
        canary_admin_token,
        canary_dynamic,
        canary_pypi_user,
        canary_pypi_pass,
        canary_callback,
        canary_metrics_tok,
        'pypi.private.local',
        '/internal/api',
    ):
        assert canary not in raw, f'Canary secret leaked into /api/config/effective: {canary}'


# ---------------------------------------------------------------------------
# 2. POST /api/gc-workdir
# ---------------------------------------------------------------------------


def test_gc_workdir_requires_auth(client):
    assert client.post('/api/gc-workdir', json={}).status_code == 401


@pytest.mark.parametrize(
    'payload',
    [
        {'maxAgeHours': 0},
        {'maxAgeHours': 0.5},
        {'maxAgeHours': -1},
        {'maxAgeHours': 721},
        {'maxAgeHours': 8761},
        {'maxAgeHours': '24'},
        {'maxAgeHours': True},
        {'maxAgeHours': False},
        {'maxDeleteCount': 0},
        {'maxDeleteCount': -5},
        {'maxDeleteCount': 501},
        {'maxDeleteCount': False},
        {'dryRun': 'false'},
        {'includeVenvs': 'true'},
        {'dry_run': False},  # extra='forbid' prevents silent dry-run typos
        {'workDir': '/etc'},
        {'root': '/'},
    ],
)
def test_gc_workdir_rejects_invalid_payloads(auth_client, payload):
    resp = auth_client.post('/api/gc-workdir', json=payload)
    assert resp.status_code == 422


def test_gc_workdir_default_dry_run_previews_and_protects_infra_dirs(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    # Protected infrastructure dirs aged 60 days — must never be scanned/deleted
    for infra in ('logs', 'meta', 'callbacks', '.git_cache', '.venvs', '.pkg-cache', '.cache-locks'):
        d = tmp_path / infra
        d.mkdir()
        (d / 'keep.dat').write_bytes(b'x' * 64)
        _age_path(d, hours=60 * 24)

    # Stale task workdir (48h old)
    stale = tmp_path / 'exec-stale-1'
    stale.mkdir()
    (stale / 'output.log').write_bytes(b'A' * 512)
    _age_path(stale, hours=48)

    # Fresh task workdir (2h old)
    fresh = tmp_path / 'exec-fresh-1'
    fresh.mkdir()
    (fresh / 'output.log').write_bytes(b'B' * 256)
    _age_path(fresh, hours=2)

    # Empty body -> defaults dryRun=True, maxAgeHours=24, maxDeleteCount=100, includeVenvs=False
    resp = auth_client.post('/api/gc-workdir')
    assert resp.status_code == 200
    data = resp.json()

    assert data['dryRun'] is True
    assert data['maxAgeHours'] == 24
    assert data['scannedCount'] == 2
    assert data['candidateCount'] == 1
    assert data['deletedCount'] == 0
    assert data['skippedActiveCount'] == 0
    assert data['skippedSymlinkCount'] == 0
    assert data['reclaimableBytes'] == 512
    assert data['reclaimedBytes'] == 0
    assert len(data['candidates']) == 1
    assert data['candidates'][0]['name'] == 'exec-stale-1'
    assert data['candidates'][0]['kind'] == 'workdir'
    assert data['candidates'][0]['sizeBytes'] == 512
    assert data['candidates'][0]['deleted'] is False
    assert data['candidates'][0]['ageHours'] >= 47.0

    # Nothing deleted in dryRun mode
    assert stale.exists()
    assert fresh.exists()
    for infra in ('logs', 'meta', 'callbacks', '.git_cache', '.venvs', '.pkg-cache', '.cache-locks'):
        assert (tmp_path / infra / 'keep.dat').exists()


def test_gc_workdir_deletes_oldest_first_up_to_max_delete_count(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    specs = [
        ('exec-age-100h', 100, 100),
        ('exec-age-80h', 80, 200),
        ('exec-age-60h', 60, 300),
        ('exec-age-40h', 40, 400),
    ]
    for name, age_h, size in specs:
        d = tmp_path / name
        d.mkdir()
        (d / 'payload.bin').write_bytes(b'z' * size)
        _age_path(d, hours=age_h)

    fresh = tmp_path / 'exec-fresh'
    fresh.mkdir()
    (fresh / 'payload.bin').write_bytes(b'f' * 50)
    _age_path(fresh, hours=1)

    resp = auth_client.post(
        '/api/gc-workdir',
        json={'dryRun': False, 'maxAgeHours': 24, 'maxDeleteCount': 2},
    )
    assert resp.status_code == 200
    data = resp.json()

    assert data['dryRun'] is False
    assert data['scannedCount'] == 5
    assert data['candidateCount'] == 4
    assert data['deletedCount'] == 2
    assert data['reclaimableBytes'] == 1000
    assert data['reclaimedBytes'] == 300

    assert not (tmp_path / 'exec-age-100h').exists()
    assert not (tmp_path / 'exec-age-80h').exists()
    assert (tmp_path / 'exec-age-60h').exists()
    assert (tmp_path / 'exec-age-40h').exists()
    assert fresh.exists()

    assert [c['name'] for c in data['candidates']] == [
        'exec-age-100h',
        'exec-age-80h',
        'exec-age-60h',
        'exec-age-40h',
    ]
    assert [c['deleted'] for c in data['candidates']] == [True, True, False, False]


def test_gc_workdir_never_deletes_live_executions_or_active_meta(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    # 1. Active in-memory execution (aged 200h!)
    live_dir = tmp_path / 'exec-live-1'
    live_dir.mkdir()
    (live_dir / 'run.log').write_bytes(b'live')
    _age_path(live_dir, hours=200)
    entry = execute_module.register_live_execution('exec-live-1', task_key='task-live-1')
    assert entry is not None

    # 2. Active via top-level <work_dir>/meta/<id>.json (status=running)
    meta_dir = tmp_path / 'meta'
    meta_dir.mkdir()
    meta_running_dir = tmp_path / 'exec-meta-running'
    meta_running_dir.mkdir()
    (meta_running_dir / 'run.log').write_bytes(b'meta-running')
    _age_path(meta_running_dir, hours=200)
    (meta_dir / 'exec-meta-running.json').write_text(
        json.dumps({'executionId': 'exec-meta-running', 'taskId': 'task-meta-running', 'status': 'running'}),
        encoding='utf-8',
    )

    # 3. Active via inline <exec_dir>/meta.json (status=queued)
    inline_dir = tmp_path / 'exec-inline-active'
    inline_dir.mkdir()
    (inline_dir / 'meta.json').write_text(
        json.dumps({'status': 'queued', 'taskId': 'task-inline-active'}),
        encoding='utf-8',
    )
    _age_path(inline_dir, hours=200)

    # 4. Terminal via <work_dir>/meta/<id>.json (status=success) -> eligible for deletion!
    done_dir = tmp_path / 'exec-meta-done'
    done_dir.mkdir()
    (done_dir / 'run.log').write_bytes(b'completed-data')
    _age_path(done_dir, hours=200)
    (meta_dir / 'exec-meta-done.json').write_text(
        json.dumps({'executionId': 'exec-meta-done', 'status': 'success'}),
        encoding='utf-8',
    )

    resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
    assert resp.status_code == 200
    data = resp.json()

    assert data['scannedCount'] == 4
    assert data['skippedActiveCount'] == 3
    assert data['candidateCount'] == 1
    assert data['deletedCount'] == 1
    assert [c['name'] for c in data['candidates']] == ['exec-meta-done']

    assert live_dir.exists()
    assert meta_running_dir.exists()
    assert inline_dir.exists()
    assert not done_dir.exists()


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_gc_workdir_skips_symlinks_and_preserves_outside_targets(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'workdir'
    work_dir.mkdir()
    outside_dir = tmp_path / 'outside-secret'
    outside_dir.mkdir()
    outside_file = outside_dir / 'do-not-delete.txt'
    outside_file.write_bytes(b'SECRET_HOST_BYTES' * 100)
    _age_path(outside_dir, hours=500)

    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    # Top-level symlink to outside directory
    dir_link = work_dir / 'exec-escape-dir'
    dir_link.symlink_to(outside_dir, target_is_directory=True)

    # Top-level symlink to outside file
    file_link = work_dir / 'exec-escape-file'
    file_link.symlink_to(outside_file)

    # Legitimate stale workdir containing an inner symlink pointing outside
    stale = work_dir / 'exec-stale-with-inner-link'
    stale.mkdir()
    (stale / 'real.txt').write_bytes(b'12345')
    (stale / 'inner-escape').symlink_to(outside_file)
    _age_path(stale, hours=100)

    resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
    assert resp.status_code == 200
    data = resp.json()

    assert data['skippedSymlinkCount'] == 2
    assert data['candidateCount'] == 1
    assert data['deletedCount'] == 1
    # Size only counted real.txt (5 bytes), never followed inner-escape to outside_file
    assert data['reclaimableBytes'] == 5
    assert data['reclaimedBytes'] == 5

    # Symlinks were skipped, and outside target is completely untouched
    assert dir_link.is_symlink()
    assert file_link.is_symlink()
    assert outside_file.exists()
    assert outside_file.read_bytes() == b'SECRET_HOST_BYTES' * 100
    assert not stale.exists()


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_gc_workdir_refuses_symlinked_work_dir_root(auth_client, tmp_path, monkeypatch):
    real_dir = tmp_path / 'real-work'
    real_dir.mkdir()
    stale = real_dir / 'exec-old'
    stale.mkdir()
    _age_path(stale, hours=200)

    link_root = tmp_path / 'symlink-work'
    link_root.symlink_to(real_dir, target_is_directory=True)
    monkeypatch.setattr(settings, 'work_dir', str(link_root))

    resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 1})
    assert resp.status_code == 400
    assert stale.exists()


def test_gc_workdir_include_venvs_cleans_stale_orphans_and_protects_active_and_uv_cache(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    venvs = tmp_path / '.venvs'
    venvs.mkdir()

    # Stale orphaned venv -> should be deleted only when includeVenvs=True
    stale_venv = venvs / 'task-orphan'
    stale_venv.mkdir()
    (stale_venv / 'pyvenv.cfg').write_bytes(b'home = /usr/bin\n')
    _age_path(stale_venv, hours=100)

    # Fresh venv -> never deleted
    fresh_venv = venvs / 'task-fresh'
    fresh_venv.mkdir()
    (fresh_venv / 'pyvenv.cfg').write_bytes(b'home = /usr/bin\n')
    _age_path(fresh_venv, hours=1)

    # Active live execution protects versioned venv <task>-3.11
    live_venv = venvs / 'task-live-3.11'
    live_venv.mkdir()
    (live_venv / 'pyvenv.cfg').write_bytes(b'home = /usr/bin\n')
    _age_path(live_venv, hours=100)
    assert execute_module.register_live_execution('exec-v1', task_key='task-live') is not None

    # Active meta protects its taskId venv
    meta_dir = tmp_path / 'meta'
    meta_dir.mkdir()
    (meta_dir / 'exec-meta-v.json').write_text(
        json.dumps({'executionId': 'exec-meta-v', 'taskId': 'task-meta-busy', 'status': 'running'}),
        encoding='utf-8',
    )
    meta_venv = venvs / 'task-meta-busy'
    meta_venv.mkdir()
    (meta_venv / 'pyvenv.cfg').write_bytes(b'home = /usr/bin\n')
    _age_path(meta_venv, hours=100)

    # Shared .uv-cache -> ALWAYS protected
    uv_cache = venvs / '.uv-cache'
    uv_cache.mkdir()
    (uv_cache / 'wheel.whl').write_bytes(b'wheel')
    _age_path(uv_cache, hours=500)

    # Optional POSIX symlink inside .venvs
    outside = tmp_path / 'outside-venv'
    outside.mkdir()
    (outside / 'keep.txt').write_text('keep', encoding='utf-8')
    venv_link = venvs / 'task-symlink'
    if sys.platform != 'win32':
        venv_link.symlink_to(outside, target_is_directory=True)

    # First: includeVenvs=False -> .venvs untouched
    r_without = auth_client.post(
        '/api/gc-workdir',
        json={'dryRun': False, 'maxAgeHours': 24, 'includeVenvs': False},
    )
    assert r_without.status_code == 200
    assert r_without.json()['deletedCount'] == 0
    assert stale_venv.exists()

    # Second: includeVenvs=True -> cleans ONLY stale_venv
    r_with = auth_client.post(
        '/api/gc-workdir',
        json={'dryRun': False, 'maxAgeHours': 24, 'includeVenvs': True},
    )
    assert r_with.status_code == 200
    data = r_with.json()

    assert data['candidateCount'] == 1
    assert data['deletedCount'] == 1
    assert data['skippedActiveCount'] == 2
    if sys.platform != 'win32':
        assert data['skippedSymlinkCount'] == 1
    assert len(data['candidates']) == 1
    cand = data['candidates'][0]
    assert cand['name'] == '.venvs/task-orphan'
    assert cand['kind'] == 'venv'
    assert cand['bytes'] == len(b'home = /usr/bin\n')
    assert cand['sizeBytes'] == len(b'home = /usr/bin\n')
    assert cand['deleted'] is True
    assert isinstance(cand['mtimeIso'], str) and cand['mtimeIso'].endswith('Z')

    assert not stale_venv.exists()
    assert fresh_venv.exists()
    assert live_venv.exists()
    assert meta_venv.exists()
    assert (uv_cache / 'wheel.whl').exists()
    assert (outside / 'keep.txt').exists()


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_gc_workdir_skips_symlinked_venvs_root(auth_client, tmp_path, monkeypatch):
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    outside_venvs = tmp_path / 'outside-venvs'
    outside_venvs.mkdir()
    victim = outside_venvs / 'victim-venv'
    victim.mkdir()
    _age_path(victim, hours=300)

    (work_dir / '.venvs').symlink_to(outside_venvs, target_is_directory=True)
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    resp = auth_client.post(
        '/api/gc-workdir',
        json={'dryRun': False, 'maxAgeHours': 24, 'includeVenvs': True},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data['skippedSymlinkCount'] == 1
    assert data['deletedCount'] == 0
    assert victim.exists()


def test_gc_workdir_fail_closed_when_liveness_provider_fails(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    stale = tmp_path / 'exec-stale'
    stale.mkdir()
    _age_path(stale, hours=100)

    def broken_provider():
        raise RuntimeError('liveness unavailable')

    previous = maintenance._live_entries_provider
    maintenance.register_live_entries_provider(broken_provider)
    try:
        resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
    finally:
        maintenance.register_live_entries_provider(previous)

    assert resp.status_code == 503
    assert stale.exists()


def test_gc_workdir_handles_missing_work_dir_gracefully(auth_client, tmp_path, monkeypatch):
    missing_dir = tmp_path / 'nonexistent-workdir'
    monkeypatch.setattr(settings, 'work_dir', str(missing_dir))

    resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
    assert resp.status_code == 200
    assert resp.headers.get('cache-control') == 'no-store'
    data = resp.json()
    assert data['workDir'] == os.path.abspath(str(missing_dir))
    assert data['dryRun'] is False
    assert data['maxAgeHours'] == 24
    assert data['maxDeleteCount'] == 100
    assert data['scannedCount'] == 0
    assert data['candidateCount'] == 0
    assert data['deletedCount'] == 0
    assert data['skippedActiveCount'] == 0
    assert data['skippedSymlinkCount'] == 0
    assert data['skippedProtectedCount'] == 0
    assert data['skippedTooNewCount'] == 0
    assert data['skippedPathEscapeCount'] == 0
    assert data['skippedErrorCount'] == 0
    assert data['reclaimableBytes'] == 0
    assert data['reclaimedBytes'] == 0
    assert data['truncated'] is False
    assert data['candidates'] == []
    assert isinstance(data['cutoffIso'], str) and data['cutoffIso'].endswith('Z')
    assert isinstance(data['timestamp'], str) and data['timestamp'].endswith('Z')


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink TOCTOU semantics')
def test_gc_workdir_aborts_deletion_if_candidate_swapped_to_symlink_mid_run(
    auth_client, tmp_path, monkeypatch
):
    work_dir = tmp_path / 'work'
    work_dir.mkdir()
    outside = tmp_path / 'outside'
    outside.mkdir()
    sentinel = outside / 'important.txt'
    sentinel.write_text('do-not-touch', encoding='utf-8')

    target = work_dir / 'exec-race'
    target.mkdir()
    (target / 'a.txt').write_text('old', encoding='utf-8')
    _age_path(target, hours=100)
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    real_lstat = os.lstat
    target_lstat_calls = {'count': 0}

    def racing_lstat(p, *args, **kwargs):
        if Path(p) == target:
            target_lstat_calls['count'] += 1
            if target_lstat_calls['count'] == 2:
                # Simulate an attacker swapping the directory to a symlink before delete
                import shutil as _shutil

                _shutil.rmtree(target)
                target.symlink_to(outside, target_is_directory=True)
        return real_lstat(p, *args, **kwargs)

    monkeypatch.setattr(ops_module.os, 'lstat', racing_lstat)

    resp = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
    assert resp.status_code == 200
    data = resp.json()
    assert data['deletedCount'] == 0
    assert data['skippedSymlinkCount'] == 1
    assert sentinel.exists()
    assert sentinel.read_text(encoding='utf-8') == 'do-not-touch'


def test_production_main_app_mounts_maintenance_ops_routes():
    paths = main_module.app.openapi()['paths']
    assert '/api/config/effective' in paths
    assert 'get' in paths['/api/config/effective']
    assert '/api/gc-workdir' in paths
    assert 'post' in paths['/api/gc-workdir']


# ---------------------------------------------------------------------------
# 3. Wave 57 Audit 3 P1 Fixes: workDir safety, 409 lock, float maxAgeHours, protocol parity
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'bad_work_dir',
    [
        '',
        '   ',
        '/tmp/bad\x00path',
        '/tmp/foo/../bar',
        '..',
        '/',
        '///',
    ],
)
def test_w57_p1_gc_workdir_rejects_empty_nul_traversal_and_filesystem_root(
    auth_client, monkeypatch, bad_work_dir
):
    monkeypatch.setattr(settings, 'work_dir', bad_work_dir)
    resp = auth_client.post('/api/gc-workdir', json={'dryRun': True, 'maxAgeHours': 24})
    assert resp.status_code == 400


def test_w57_p1_gc_workdir_accepts_float_max_age_and_rejects_nan_inf(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    stale = tmp_path / 'exec-2h-old'
    stale.mkdir()
    (stale / 'f.bin').write_bytes(b'1234')
    _age_path(stale, hours=2.0)

    # Numeric JSON float 1.5h matches protocol.json ("type": "number") and finds 2h-old dir
    resp = auth_client.post('/api/gc-workdir', json={'dryRun': True, 'maxAgeHours': 1.5})
    assert resp.status_code == 200
    data = resp.json()
    assert data['maxAgeHours'] == 1.5
    assert data['candidateCount'] == 1
    assert data['candidates'][0]['name'] == 'exec-2h-old'

    # Non-finite JSON float literals (NaN / Infinity / -Infinity) must be rejected
    for raw_json in (b'{"maxAgeHours": NaN}', b'{"maxAgeHours": Infinity}', b'{"maxAgeHours": -Infinity}'):
        r_bad = auth_client.post(
            '/api/gc-workdir',
            content=raw_json,
            headers={'Content-Type': 'application/json'},
        )
        assert r_bad.status_code == 422


def test_w57_p1_gc_workdir_destructive_lock_returns_409_and_releases_on_error(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    # Simulate an in-progress destructive GC holding the module-level lock
    assert ops_module._destructive_gc_lock.acquire(blocking=False) is True
    try:
        # Second destructive GC fails fast with HTTP 409
        r_conflict = auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24})
        assert r_conflict.status_code == 409

        # Non-destructive dryRun preview is NOT blocked by destructive lock
        r_dry = auth_client.post('/api/gc-workdir', json={'dryRun': True, 'maxAgeHours': 24})
        assert r_dry.status_code == 200
    finally:
        ops_module._destructive_gc_lock.release()

    # After an error inside destructive GC (e.g. unsafe workDir -> 400), lock MUST be released
    monkeypatch.setattr(settings, 'work_dir', '/')
    assert auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24}).status_code == 400
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    assert auth_client.post('/api/gc-workdir', json={'dryRun': False, 'maxAgeHours': 24}).status_code == 200


def test_w57_p1_maintenance_ops_responses_match_protocol_json_required_keys(
    auth_client, tmp_path, monkeypatch
):
    protocol_path = (
        Path(__file__).resolve().parents[3]
        / 'packages'
        / 'executor-protocol'
        / 'protocol.json'
    )
    protocol = json.loads(protocol_path.read_text(encoding='utf-8'))
    endpoints = protocol['executorNodeOnly']['endpoints']

    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    stale = tmp_path / 'exec-old-proto'
    stale.mkdir()
    (stale / 'x.dat').write_bytes(b'abc')
    _age_path(stale, hours=48)
    fresh = tmp_path / 'exec-new-proto'
    fresh.mkdir()
    _age_path(fresh, hours=1)
    (tmp_path / 'logs').mkdir()

    # 1. GET /api/config/effective required keys
    eff_required = endpoints['GET /api/config/effective']['response']['required']
    eff_resp = auth_client.get('/api/config/effective')
    assert eff_resp.status_code == 200
    eff_data = eff_resp.json()
    for key in eff_required:
        assert key in eff_data, f'missing protocol.json required key {key} in /api/config/effective'

    # 2. POST /api/gc-workdir required keys
    gc_required = endpoints['POST /api/gc-workdir']['response']['required']
    gc_resp = auth_client.post('/api/gc-workdir', json={'dryRun': True, 'maxAgeHours': 24})
    assert gc_resp.status_code == 200
    gc_data = gc_resp.json()
    for key in gc_required:
        assert key in gc_data, f'missing protocol.json required key {key} in /api/gc-workdir'
    assert gc_data['skippedProtectedCount'] == 1
    assert gc_data['skippedTooNewCount'] == 1
    assert gc_data['truncated'] is False
