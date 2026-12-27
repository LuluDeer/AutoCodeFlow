"""Tests for Prometheus /metrics, /api/diagnostics, /api/drain & ADMIN_API_URLS failover."""
from __future__ import annotations

import asyncio
import os
import platform
import sys
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

import admin_api as admin_api_module
import auth as auth_module
import main as main_module
import scheduler as scheduler_module
from config import settings
from routers import diagnostics_metrics as dm_module
from routers import health as health_module


def _http_response(status_code: int, url: str = 'http://admin-1:3105/api/x') -> httpx.Response:
    return httpx.Response(status_code, request=httpx.Request('POST', url))


# ---------------------------------------------------------------------------
# 1. GET /metrics — Prometheus text format (0.0.4) & auth guard
# ---------------------------------------------------------------------------


def test_metrics_requires_auth_when_token_configured(client):
    resp = client.get('/metrics')
    assert resp.status_code == 401


def test_metrics_rejects_invalid_bearer_token(client):
    resp = client.get('/metrics', headers={'Authorization': 'Bearer wrong-token'})
    assert resp.status_code == 401


def test_metrics_fails_closed_when_no_token_configured(client, monkeypatch):
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.delenv('EXECUTOR_ALLOW_NO_TOKEN', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    resp = client.get('/metrics')
    assert resp.status_code == 503


def test_metrics_returns_prometheus_0_0_4_with_all_required_series(auth_client, monkeypatch):
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 3)
    dm_module.record_job_outcome('success')
    dm_module.record_job_outcome('success')
    dm_module.record_job_outcome('failed')
    dm_module.record_job_outcome('timeout')
    dm_module.record_job_outcome('killed')  # mapped cleanly to cancelled

    resp = auth_client.get('/metrics')
    assert resp.status_code == 200
    assert resp.headers['content-type'] == 'text/plain; version=0.0.4; charset=utf-8'

    body = resp.text
    assert body.endswith('\n')

    # Verify HELP/TYPE headers and exact sample lines
    assert '# TYPE acf_executor_up gauge' in body
    assert 'acf_executor_up{runtime="python"} 1' in body

    assert '# TYPE acf_executor_draining gauge' in body
    assert 'acf_executor_draining{runtime="python"} 0' in body

    assert '# TYPE acf_executor_active_jobs gauge' in body
    assert 'acf_executor_active_jobs{runtime="python"} 3' in body

    assert '# TYPE acf_executor_jobs_total counter' in body
    assert 'acf_executor_jobs_total{runtime="python",status="succeeded"} 2' in body
    assert 'acf_executor_jobs_total{runtime="python",status="failed"} 1' in body
    assert 'acf_executor_jobs_total{runtime="python",status="timeout"} 1' in body
    assert 'acf_executor_jobs_total{runtime="python",status="cancelled"} 1' in body

    assert '# TYPE acf_executor_process_uptime_seconds gauge' in body
    assert 'acf_executor_process_uptime_seconds{runtime="python"} ' in body

    assert '# TYPE acf_executor_memory_rss_bytes gauge' in body
    rss_line = next(
        line for line in body.splitlines()
        if line.startswith('acf_executor_memory_rss_bytes{runtime="python"} ')
    )
    rss_val = int(rss_line.rsplit(' ', 1)[1])
    assert rss_val > 0

    assert '# TYPE acf_executor_admin_failovers_total counter' in body
    assert 'acf_executor_admin_failovers_total{runtime="python"} 0' in body


def test_prometheus_label_escaping_prevents_injection():
    raw = 'evil\\val"} 999\nfake_metric{a="1\r'
    escaped = dm_module.escape_prometheus_label_value(raw)
    assert escaped == 'evil\\\\val\\"} 999\\nfake_metric{a=\\"1\\r'
    assert '\n' not in escaped
    assert '\r' not in escaped

    line = dm_module.format_prometheus_sample(
        'acf_test_metric', 42, {'runtime': 'python', 'raw': raw}
    )
    assert '\n' not in line
    assert '\r' not in line
    assert line.startswith('acf_test_metric{runtime="python",raw="evil\\\\val\\"}')
    assert line.endswith(' 42')


def test_format_prometheus_sample_handles_non_finite_and_bool():
    assert dm_module.format_prometheus_sample('m', float('nan')) == 'm 0.000'
    assert dm_module.format_prometheus_sample('m', float('inf')) == 'm 0.000'
    assert dm_module.format_prometheus_sample('m', True, {'runtime': 'python'}) == 'm{runtime="python"} 1'
    assert dm_module.format_prometheus_sample('m', False) == 'm 0'


def test_record_job_outcome_normalizes_unknown_status_to_failed():
    dm_module.record_job_outcome('weird_unbounded_status_12345')
    counts = dm_module.get_job_counts_snapshot()
    assert counts['failed'] == 1
    assert 'weird_unbounded_status_12345' not in counts


# ---------------------------------------------------------------------------
# 2. GET /api/diagnostics — pre-flight JSON & secret sanitization
# ---------------------------------------------------------------------------


def test_diagnostics_requires_auth(client):
    assert client.get('/api/diagnostics').status_code == 401


def test_diagnostics_returns_expected_fields_and_real_sandbox_checks(
    auth_client, tmp_path, monkeypatch
):
    monkeypatch.delenv('ADMIN_API_URLS', raising=False)
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin-primary.local:3105/api/')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 2)
    monkeypatch.setattr(dm_module.shutil, 'which', lambda cmd: '/usr/bin/bwrap' if cmd == 'bwrap' else None)

    resp = auth_client.get('/api/diagnostics')
    assert resp.status_code == 200
    data = resp.json()

    assert data['runtime'] == 'python'
    assert data['pythonVersion'] == platform.python_version()
    assert data['platform'] == sys.platform
    assert data['pid'] == os.getpid()
    assert isinstance(data['uptimeSec'], int) and data['uptimeSec'] >= 0
    assert data['draining'] is False
    assert data['drainedAt'] is None
    assert data['activeJobs'] == 2
    assert data['activeAdminApiUrl'] == 'http://admin-primary.local:3105'
    assert data['configuredAdminApiUrlsCount'] == 1

    sandbox = data['sandbox']
    assert sandbox['bwrapAvailable'] is (sys.platform != 'win32')
    assert sandbox['workDirWritable'] is True
    assert isinstance(sandbox['workDirFreeBytes'], int) and sandbox['workDirFreeBytes'] > 0

    assert isinstance(data['memory']['rssBytes'], int) and data['memory']['rssBytes'] > 0
    assert isinstance(data['flags'], dict)
    assert data['flags']['tokenConfigured'] is True
    assert data['flags']['maxConcurrentTasks'] == settings.max_concurrent_tasks


def test_diagnostics_never_leaks_credentials_or_tokens(auth_client, tmp_path, monkeypatch):
    monkeypatch.delenv('ADMIN_API_URLS', raising=False)
    monkeypatch.setattr(
        settings,
        'admin_api_url',
        'https://deploy-user:super-secret-pass@admin.secure.local:8443/api/v1?token=qs-secret#frag',
    )
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(settings, 'pypi_registry_url', 'https://pypi.private.local/simple')
    monkeypatch.setattr(settings, 'pypi_registry_username', 'pypi-secret-user')
    monkeypatch.setattr(settings, 'pypi_registry_password', 'pypi-secret-pw-999')
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))

    resp = auth_client.get('/api/diagnostics')
    assert resp.status_code == 200
    raw = resp.text
    data = resp.json()

    # Sanitized origin ONLY — no userinfo, no path, no query, no fragment
    assert data['activeAdminApiUrl'] == 'https://admin.secure.local:8443'
    assert data['flags']['pypiRegistryConfigured'] is True

    for forbidden in (
        'deploy-user',
        'super-secret-pass',
        'qs-secret',
        'testsecret',
        'pypi-secret-user',
        'pypi-secret-pw-999',
        'pypi.private.local',
    ):
        assert forbidden not in raw


def test_diagnostics_handles_missing_workdir_and_missing_bwrap(auth_client, tmp_path, monkeypatch):
    missing_dir = tmp_path / 'does-not-exist'
    monkeypatch.setattr(settings, 'work_dir', str(missing_dir))
    monkeypatch.setattr(dm_module.shutil, 'which', lambda _cmd: None)

    resp = auth_client.get('/api/diagnostics')
    assert resp.status_code == 200
    sandbox = resp.json()['sandbox']
    assert sandbox['bwrapAvailable'] is False
    assert sandbox['workDirWritable'] is False
    assert sandbox['workDirFreeBytes'] is None


# ---------------------------------------------------------------------------
# 3. POST /api/drain — drain, resume, idempotency, health/readiness parity
# ---------------------------------------------------------------------------


def test_drain_requires_auth(client):
    assert client.post('/api/drain').status_code == 401


def test_drain_and_resume_lifecycle_keeps_health_green_and_flips_readiness(
    auth_client, client, monkeypatch
):
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 4)

    # Start draining (empty body supported) while 4 jobs are active:
    # drainedAt MUST remain None until activeJobs drops to 0.
    r1 = auth_client.post('/api/drain')
    assert r1.status_code == 200
    b1 = r1.json()
    assert b1['draining'] is True
    assert b1['activeJobs'] == 4
    assert b1['drainedAt'] is None

    # Idempotent re-drain while jobs remain active keeps drainedAt=None
    r2 = auth_client.post('/api/drain', json={'cancel': False})
    assert r2.status_code == 200
    assert r2.json()['drainedAt'] is None

    # /metrics & /api/diagnostics reflect draining = 1 / True
    assert 'acf_executor_draining{runtime="python"} 1' in auth_client.get('/metrics').text
    assert auth_client.get('/api/diagnostics').json()['draining'] is True

    # /health and /health/live stay 200 (existing liveness probes stay green)
    assert client.get('/health').status_code == 200
    assert client.get('/health/live').status_code == 200

    # /health/ready returns 503 not_ready while draining
    ready_during_drain = client.get('/health/ready')
    assert ready_during_drain.status_code == 503
    assert ready_during_drain.json()['status'] == 'not_ready'

    # New push execution rejected with 503 while draining
    exec_resp = auth_client.post(
        '/api/execute',
        json={'executionId': 'exec-drain-1', 'task': {'type': 'shell', 'command': 'echo hi'}},
    )
    assert exec_resp.status_code == 503

    # Cancel drain -> resumes active state
    r3 = auth_client.post('/api/drain', json={'cancel': True})
    assert r3.status_code == 200
    assert r3.json() == {'draining': False, 'activeJobs': 4, 'drainedAt': None}

    assert 'acf_executor_draining{runtime="python"} 0' in auth_client.get('/metrics').text
    assert auth_client.get('/api/diagnostics').json()['draining'] is False
    assert client.get('/health/ready').status_code == 200


def test_drain_cancel_cannot_override_os_shutdown(auth_client, monkeypatch):
    monkeypatch.setattr(main_module, '_shutting_down', True)
    resp = auth_client.post('/api/drain', json={'cancel': True})
    assert resp.status_code == 409
    assert resp.json()['draining'] is True
    assert main_module.is_draining() is True


# ---------------------------------------------------------------------------
# 4. Multi-Admin ADMIN_API_URLS validation & active-standby failover ring
# ---------------------------------------------------------------------------


def test_parse_admin_api_urls_ssrf_safe_validation_and_dedup():
    raw = ', '.join([
        'http://admin-1.internal:3105/',
        'https://ADMIN-2.INTERNAL:8443/api/',
        'http://admin-1.internal:3105',  # duplicate
        '',
        '   ',
        'ftp://evil.example.com:21',
        'file:///etc/passwd',
        'gopher://127.0.0.1:6379/_INFO',
        'javascript:alert(1)',
        'http://user:pass@admin-cred.local:3105',
        'http://admin-query.local:3105/api?token=abc',
        'http://admin-frag.local:3105/api#section',
        'http://admin-badport.local:99999',
        'http://169.254.169.254/latest/meta-data',
        'http://[::ffff:169.254.169.254]/latest/meta-data',
        'http://0.0.0.0:3105',
        'http://metadata.google.internal/computeMetadata/v1',
        'http://bad\nheader.local:3105',
        'not-a-url',
    ])
    parsed = admin_api_module.parse_admin_api_urls(raw)
    assert parsed == [
        'http://admin-1.internal:3105',
        'https://admin-2.internal:8443/api',
    ]


def test_admin_api_urls_falls_back_to_single_url_when_empty_or_all_invalid(monkeypatch):
    monkeypatch.setattr(settings, 'admin_api_url', 'http://fallback.local:3105')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')

    monkeypatch.setenv('ADMIN_API_URLS', 'ftp://bad, file:///etc/passwd, , http://169.254.169.254')
    assert admin_api_module.get_admin_api_base_url() == 'http://fallback.local:3105'
    assert admin_api_module.get_configured_admin_api_urls() == ['http://fallback.local:3105']


def test_failover_selector_rotates_on_5xx_and_network_errors_with_cooldown():
    now = [100.0]
    selector = admin_api_module.AdminApiFailoverSelector(
        ['http://a:3105', 'http://b:3105', 'http://c:3105'],
        cooldown_seconds=30.0,
        clock=lambda: now[0],
    )

    assert selector.get_active_url() == 'http://a:3105'
    assert selector.get_failover_count() == 0

    # 503 rotates a -> b and places a into 30s cooldown
    rotated, active = selector.record_failure('http://a:3105', status_code=503)
    assert rotated is True
    assert active == 'http://b:3105'
    assert selector.is_in_cooldown('http://a:3105') is True
    assert selector.get_failover_count() == 1

    # Stale concurrent failure reported for already-demoted `a` does NOT rotate again
    rotated_dup, active_dup = selector.record_failure('http://a:3105', status_code=502)
    assert rotated_dup is False
    assert active_dup == 'http://b:3105'
    assert selector.get_failover_count() == 1

    # Network ConnectError on b rotates b -> c (skipping cooled-down a)
    now[0] = 110.0
    rotated2, active2 = selector.record_failure(
        'http://b:3105/api/executors/heartbeat',
        exc=httpx.ConnectError('refused'),
    )
    assert rotated2 is True
    assert active2 == 'http://c:3105'
    assert selector.get_failover_count() == 2

    # Failure on c while a (until 130) and b (until 140) are in cooldown -> picks earliest (a)
    now[0] = 115.0
    rotated3, active3 = selector.record_failure('http://c:3105', status_code=500)
    assert rotated3 is True
    assert active3 == 'http://a:3105'
    assert selector.get_failover_count() == 3

    # Cooldown expiry + success clears cooldown
    now[0] = 131.0
    assert selector.is_in_cooldown('http://a:3105') is False
    selector.record_success('http://a:3105')
    assert selector.get_active_url() == 'http://a:3105'


@pytest.mark.parametrize('status_code', [400, 401, 403, 404, 409, 422, 429])
def test_failover_selector_never_fails_over_on_4xx(status_code):
    selector = admin_api_module.AdminApiFailoverSelector(
        ['http://a:3105', 'http://b:3105'],
        cooldown_seconds=30.0,
    )
    rotated, active = selector.record_failure('http://a:3105', status_code=status_code)
    assert rotated is False
    assert active == 'http://a:3105'
    assert selector.is_in_cooldown('http://a:3105') is False
    assert selector.get_failover_count() == 0

    # HTTPStatusError carrying 4xx also never triggers failover
    req = httpx.Request('POST', 'http://a:3105/api/x')
    exc = httpx.HTTPStatusError('client err', request=req, response=httpx.Response(status_code, request=req))
    rotated_exc, active_exc = selector.record_failure('http://a:3105', exc=exc)
    assert rotated_exc is False
    assert active_exc == 'http://a:3105'
    assert selector.get_failover_count() == 0


def test_failover_selector_never_fails_over_on_cancelled_error():
    selector = admin_api_module.AdminApiFailoverSelector(['http://a:3105', 'http://b:3105'])
    rotated, active = selector.record_failure('http://a:3105', exc=asyncio.CancelledError())
    assert rotated is False
    assert active == 'http://a:3105'
    assert selector.get_failover_count() == 0


def test_failover_selector_thread_safe_dedup():
    selector = admin_api_module.AdminApiFailoverSelector(
        ['http://a:3105', 'http://b:3105', 'http://c:3105'],
        cooldown_seconds=30.0,
    )
    barrier = threading.Barrier(12)
    results: list[tuple[bool, str]] = []
    lock = threading.Lock()

    def worker():
        barrier.wait()
        res = selector.record_failure('http://a:3105', status_code=503)
        with lock:
            results.append(res)

    threads = [threading.Thread(target=worker) for _ in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    # Exactly ONE thread rotated a -> b; no cascading double failover to c!
    assert sum(1 for rotated, _ in results if rotated) == 1
    assert selector.get_active_url() == 'http://b:3105'
    assert selector.get_failover_count() == 1


@pytest.mark.asyncio
async def test_request_with_self_heal_fails_over_on_5xx_and_increments_metric(
    auth_client, monkeypatch
):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105/api')
    # Prevent verify_token on GET /metrics from firing an unmocked real network
    # POST /executors/token against synthetic admin-*.local hosts (now that
    # _fetch_token participates in active-standby failover).
    monkeypatch.setattr(auth_module, '_refresh_token_if_needed', AsyncMock(return_value=None))
    admin_api_module.reset_admin_failover_for_test()

    seen_urls: list[str] = []

    async def fake_post(url, **kwargs):
        seen_urls.append(url)
        if 'admin-1.local' in url:
            return _http_response(503, url)
        return _http_response(200, url)

    fake_client = SimpleNamespace(post=fake_post)
    resp = await auth_module.request_with_self_heal(
        fake_client,
        'post',
        admin_api_module.build_admin_api_url('/executors/heartbeat'),
        token='tok',
        json={'ok': True},
    )

    assert resp.status_code == 200
    assert seen_urls == [
        'http://admin-1.local:3105/api/executors/heartbeat',
        'http://admin-2.local:3105/api/executors/heartbeat',
    ]
    assert admin_api_module.get_admin_api_base_url() == 'http://admin-2.local:3105/api'
    assert admin_api_module.get_admin_failovers_total() == 1

    # Metrics & diagnostics immediately reflect the failover
    metrics_text = auth_client.get('/metrics').text
    assert 'acf_executor_admin_failovers_total{runtime="python"} 1' in metrics_text

    diag = auth_client.get('/api/diagnostics').json()
    assert diag['activeAdminApiUrl'] == 'http://admin-2.local:3105'
    assert diag['configuredAdminApiUrlsCount'] == 2


@pytest.mark.asyncio
async def test_request_with_self_heal_fails_over_on_network_error(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105')
    admin_api_module.reset_admin_failover_for_test()

    seen_urls: list[str] = []

    async def fake_post(url, **kwargs):
        seen_urls.append(url)
        if 'admin-1.local' in url:
            raise httpx.ConnectError('connection refused')
        return _http_response(200, url)

    fake_client = SimpleNamespace(post=fake_post)
    resp = await auth_module.request_with_self_heal(
        fake_client,
        'post',
        admin_api_module.build_admin_api_url('/executors/pull'),
        token='tok',
    )

    assert resp.status_code == 200
    assert seen_urls == [
        'http://admin-1.local:3105/api/executors/pull',
        'http://admin-2.local:3105/api/executors/pull',
    ]
    assert admin_api_module.get_admin_failovers_total() == 1


@pytest.mark.asyncio
async def test_request_with_self_heal_never_fails_over_on_401_or_403(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105')
    admin_api_module.reset_admin_failover_for_test()
    monkeypatch.setattr(auth_module, 'force_token_refresh', AsyncMock(return_value='fresh-tok'))

    seen_urls: list[str] = []

    async def fake_post_401(url, **kwargs):
        seen_urls.append(url)
        if len(seen_urls) == 1:
            return _http_response(401, url)
        return _http_response(200, url)

    resp_401 = await auth_module.request_with_self_heal(
        SimpleNamespace(post=fake_post_401),
        'post',
        admin_api_module.build_admin_api_url('/executors/heartbeat'),
        token='stale-tok',
    )
    assert resp_401.status_code == 200
    # Retried on the SAME primary (admin-1), NEVER rotated to admin-2
    assert seen_urls == [
        'http://admin-1.local:3105/api/executors/heartbeat',
        'http://admin-1.local:3105/api/executors/heartbeat',
    ]
    assert admin_api_module.get_admin_failovers_total() == 0

    # 403 returns immediately without failover
    seen_403: list[str] = []

    async def fake_post_403(url, **kwargs):
        seen_403.append(url)
        return _http_response(403, url)

    resp_403 = await auth_module.request_with_self_heal(
        SimpleNamespace(post=fake_post_403),
        'post',
        admin_api_module.build_admin_api_url('/executors/heartbeat'),
        token='tok',
    )
    assert resp_403.status_code == 403
    assert seen_403 == ['http://admin-1.local:3105/api/executors/heartbeat']
    assert admin_api_module.get_admin_failovers_total() == 0


@pytest.mark.asyncio
async def test_check_admin_api_connectivity_fails_over_to_standby(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105')
    admin_api_module.reset_admin_failover_for_test()

    probed: list[str] = []

    class FakeClient:
        async def get(self, url, timeout):
            probed.append(url)
            if 'admin-1.local' in url:
                raise httpx.ConnectError('primary unreachable')
            return _http_response(200, url)

    monkeypatch.setattr('scheduler.get_http_client', lambda: FakeClient())
    ok = await admin_api_module.check_admin_api_connectivity(attempts=1, timeout_seconds=2.0)

    assert ok is True
    assert probed == [
        'http://admin-1.local:3105/api/health',
        'http://admin-2.local:3105/api/health',
    ]
    assert admin_api_module.get_admin_api_base_url() == 'http://admin-2.local:3105'
    assert admin_api_module.get_admin_failovers_total() == 1


@pytest.mark.asyncio
async def test_check_admin_api_connectivity_does_not_fail_over_on_4xx(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105')
    admin_api_module.reset_admin_failover_for_test()

    probed: list[str] = []

    class FakeClient:
        async def get(self, url, timeout):
            probed.append(url)
            return _http_response(403, url)

    monkeypatch.setattr('scheduler.get_http_client', lambda: FakeClient())
    ok = await admin_api_module.check_admin_api_connectivity(attempts=1, timeout_seconds=2.0)

    assert ok is False
    assert probed == ['http://admin-1.local:3105/api/health']
    assert admin_api_module.get_admin_failovers_total() == 0


# ---------------------------------------------------------------------------
# 5. Production main.app wiring smoke check
# ---------------------------------------------------------------------------


def test_main_app_mounts_metrics_diagnostics_and_drain_routes():
    paths = set(main_module.app.openapi()['paths'].keys())
    assert '/metrics' in paths
    assert '/api/diagnostics' in paths
    assert '/api/drain' in paths


@pytest.mark.asyncio
async def test_run_and_callback_updates_prometheus_job_counters(auth_client, monkeypatch):
    from routers import execute as execute_module

    monkeypatch.setattr(
        execute_module,
        'run_task',
        AsyncMock(side_effect=[
            {'success': True, 'exitCode': 0, 'logs': 'ok', 'durationMs': 10},
            {'success': False, 'exitCode': 1, 'logs': 'err', 'errorMessage': 'boom', 'durationMs': 12},
        ]),
    )
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', AsyncMock())
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', AsyncMock(return_value=[]))

    req_ok = execute_module.ExecuteRequest(
        executionId='exec-metric-ok',
        task={'id': 'task-m1', 'type': 'shell', 'command': 'echo ok'},
    )
    req_fail = execute_module.ExecuteRequest(
        executionId='exec-metric-fail',
        task={'id': 'task-m2', 'type': 'shell', 'command': 'exit 1'},
    )

    scheduler_module.increment_running()
    await execute_module._run_and_callback(req_ok)
    scheduler_module.increment_running()
    await execute_module._run_and_callback(req_fail)

    metrics_text = auth_client.get('/metrics').text
    assert 'acf_executor_jobs_total{runtime="python",status="succeeded"} 1' in metrics_text
    assert 'acf_executor_jobs_total{runtime="python",status="failed"} 1' in metrics_text


@pytest.mark.asyncio
async def test_register_executor_fails_over_on_5xx_not_on_401(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.local:3105, http://admin-2.local:3105')
    admin_api_module.reset_admin_failover_for_test()
    monkeypatch.setattr(main_module, 'get_interpreters_snapshot', lambda: [])
    monkeypatch.setattr(main_module, 'get_device_fingerprint', lambda: None)
    monkeypatch.setattr(main_module, 'get_executor_instance_id', lambda: None)

    class FakeClient401:
        async def post(self, url, **kwargs):
            return _http_response(401, url)

    monkeypatch.setattr(main_module, 'get_http_client', lambda: FakeClient401())
    assert await main_module.register_executor() is False
    assert admin_api_module.get_admin_api_base_url() == 'http://admin-1.local:3105'
    assert admin_api_module.get_admin_failovers_total() == 0

    class FakeClient503:
        async def post(self, url, **kwargs):
            return _http_response(503, url)

    monkeypatch.setattr(main_module, 'get_http_client', lambda: FakeClient503())
    assert await main_module.register_executor() is False
    assert admin_api_module.get_admin_api_base_url() == 'http://admin-2.local:3105'
    assert admin_api_module.get_admin_failovers_total() == 1


# ---------------------------------------------------------------------------
# 6. Wave 56 Audit Fixes: P0-1 SSRF, P1-5 Drain Separation & Parity, P2-3 Token Failover
# ---------------------------------------------------------------------------


@pytest.mark.parametrize('unsafe_url', [
    'http://2852039166/latest/meta-data',
    'http://0xa9fea9fe/latest/meta-data',
    'http://0251.0376.0251.0376/latest/meta-data',
    'http://[fd00:ec2::254]/latest/meta-data',
    'http://[64:ff9b::169.254.169.254]/latest/meta-data',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'http://169.254.169.254/latest/meta-data',
])
def test_p0_1_ssrf_blocks_obfuscated_imds_ipv6_and_nat64_in_multi_and_single_fallback(
    unsafe_url, monkeypatch
):
    assert admin_api_module.validate_admin_api_url(unsafe_url) is None
    assert admin_api_module.parse_admin_api_urls(unsafe_url) == []

    monkeypatch.delenv('ADMIN_API_URLS', raising=False)
    monkeypatch.setattr(settings, 'admin_api_url', unsafe_url)
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    admin_api_module.reset_admin_failover_for_test()

    assert admin_api_module._single_fallback_admin_url() == ''
    assert admin_api_module.get_admin_api_base_url() == ''


def test_p0_1_ssrf_blocks_dns_resolved_metadata_and_allows_offline_gaierror(monkeypatch):
    import socket

    def fake_getaddrinfo(host, port, *args, **kwargs):
        if host == 'rebind-imds.example':
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('169.254.169.254', 0))]
        if host == 'rebind-ipv6-imds.example':
            return [(socket.AF_INET6, socket.SOCK_STREAM, 6, '', ('fd00:ec2::254', 0, 0, 0))]
        if host == 'rebind-nat64.example':
            return [(socket.AF_INET6, socket.SOCK_STREAM, 6, '', ('64:ff9b::169.254.169.254', 0, 0, 0))]
        if host == 'safe-rfc1918.example':
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('10.0.1.50', 0))]
        raise socket.gaierror('offline')

    monkeypatch.setattr(admin_api_module.socket, 'getaddrinfo', fake_getaddrinfo)

    assert admin_api_module.validate_admin_api_url('http://rebind-imds.example:3105') is None
    assert admin_api_module.validate_admin_api_url('http://rebind-ipv6-imds.example:3105') is None
    assert admin_api_module.validate_admin_api_url('http://rebind-nat64.example:3105') is None
    assert admin_api_module.validate_admin_api_url('http://safe-rfc1918.example:3105') == 'http://safe-rfc1918.example:3105'
    # Offline synthetic hostnames stay fail-open when literal-safe
    assert admin_api_module.validate_admin_api_url('http://admin-offline.internal:3105') == 'http://admin-offline.internal:3105'


@pytest.mark.asyncio
async def test_p1_5_manual_drain_preserves_inflight_artifact_upload_unlike_shutdown(monkeypatch):
    from routers import execute as execute_module

    # Manual drain: is_draining() is True, is_shutting_down() MUST remain False
    main_module.set_draining(True, active_jobs=1)
    assert main_module.is_draining() is True
    assert main_module.is_shutting_down() is False

    gather_mock = AsyncMock(return_value=[{'name': 'report.txt', 'size': 5, 'sha256': 'a' * 64}])
    captured_payloads: list[dict] = []

    async def fake_send(_url, payload, _token):
        captured_payloads.append(dict(payload))

    monkeypatch.setattr(
        execute_module,
        'run_task',
        AsyncMock(return_value={'success': True, 'exitCode': 0, 'logs': 'ok', 'durationMs': 5}),
    )
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', gather_mock)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', fake_send)

    req = execute_module.ExecuteRequest(
        executionId='exec-drain-artifact-1',
        task={'id': 'task-art-1', 'type': 'shell', 'command': 'echo ok'},
    )
    scheduler_module.increment_running()
    await execute_module._run_and_callback(req)

    gather_mock.assert_awaited_once()
    assert len(captured_payloads) == 1
    assert captured_payloads[0].get('artifacts') == [
        {'name': 'report.txt', 'size': 5, 'sha256': 'a' * 64}
    ]
    # Real job completion (decrement_running -> 0) stamped drainedAt immediately!
    assert main_module.get_drained_at() is not None

    # Contrast: during actual OS shutdown (_shutting_down=True), artifact gathering IS skipped
    gather_mock.reset_mock()
    captured_payloads.clear()
    monkeypatch.setattr(main_module, '_shutting_down', True)
    req2 = execute_module.ExecuteRequest(
        executionId='exec-shutdown-artifact-2',
        task={'id': 'task-art-2', 'type': 'shell', 'command': 'echo ok'},
    )
    scheduler_module.increment_running()
    await execute_module._run_and_callback(req2)
    gather_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_p1_5_pull_once_skips_polling_during_drain_and_heartbeat_reports_draining(monkeypatch):
    # Heartbeat payload carries draining=False normally, draining=True while draining
    assert scheduler_module._heartbeat_payload(1.0, 2.0)['draining'] is False

    main_module.set_draining(True, active_jobs=0)
    assert scheduler_module._heartbeat_payload(1.0, 2.0)['draining'] is True

    # _pull_once must NOT reserve a slot or make any HTTP call while draining
    post_mock = AsyncMock()
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: SimpleNamespace(post=post_mock))
    before_running = scheduler_module.get_running_count()

    outcome = await scheduler_module._pull_once()
    assert outcome == scheduler_module._PULL_OUTCOME_IDLE
    post_mock.assert_not_awaited()
    assert scheduler_module.get_running_count() == before_running
    assert scheduler_module.get_pull_reserved_slots() == 0


def test_p1_5_drain_accepts_cancel_drain_aliases_timeout_ms_and_409_on_shutdown(
    auth_client, monkeypatch
):
    # Case 1: timeoutMs waits for active job to drop to 0 via background thread
    active = [1]
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: active[0])

    def _finish_soon():
        import time as _t
        _t.sleep(0.04)
        active[0] = 0

    t = threading.Thread(target=_finish_soon, daemon=True)
    t.start()
    r_wait = auth_client.post('/api/drain', json={'timeoutMs': 500})
    t.join(timeout=1.0)

    assert r_wait.status_code == 200
    body = r_wait.json()
    assert body['draining'] is True
    assert body['activeJobs'] == 0
    assert isinstance(body['drainedAt'], str) and body['drainedAt'].endswith('Z')
    assert 'timedOut' not in body

    # Cancel via camelCase cancelDrain=true
    r_cancel = auth_client.post('/api/drain', json={'cancelDrain': True})
    assert r_cancel.status_code == 200
    assert r_cancel.json() == {'draining': False, 'activeJobs': 0, 'drainedAt': None}

    # Case 2: timeout_ms expires while job stays active -> timedOut=True and drainedAt=None
    active[0] = 1
    r_timeout = auth_client.post('/api/drain', json={'timeout_ms': 40})
    assert r_timeout.status_code == 200
    tbody = r_timeout.json()
    assert tbody['draining'] is True
    assert tbody['activeJobs'] == 1
    assert tbody['drainedAt'] is None
    assert tbody['timedOut'] is True

    # Cancel via snake_case cancel_drain=true
    r_cancel2 = auth_client.post('/api/drain', json={'cancel_drain': True})
    assert r_cancel2.status_code == 200
    assert r_cancel2.json()['draining'] is False

    # Case 3: negative timeoutMs -> 400
    r_bad = auth_client.post('/api/drain', json={'timeoutMs': -5})
    assert r_bad.status_code == 400

    # Case 4: cancelDrain during shutdown -> 409
    monkeypatch.setattr(main_module, '_shutting_down', True)
    r_409 = auth_client.post('/api/drain', json={'cancelDrain': True})
    assert r_409.status_code == 409
    assert r_409.json()['draining'] is True


@pytest.mark.asyncio
async def test_p2_3_fetch_token_fails_over_on_5xx_and_network_error_never_on_4xx(monkeypatch):
    monkeypatch.setenv('ADMIN_API_URLS', 'http://admin-1.internal:3105, http://admin-2.internal:3105')
    admin_api_module.reset_admin_failover_for_test()
    monkeypatch.setattr(auth_module, '_executor_token_hash', None)

    # Case A: 503 on primary -> fails over to standby and succeeds
    seen_5xx: list[str] = []

    async def fake_post_5xx(url, **kwargs):
        seen_5xx.append(url)
        if 'admin-1.internal' in url:
            return _http_response(503, url)
        return httpx.Response(
            201,
            json={'code': 0, 'data': {'token': 'standby-tok', 'tokenHash': 'hash-sb'}},
            request=httpx.Request('POST', url),
        )

    monkeypatch.setattr('scheduler.get_http_client', lambda: SimpleNamespace(post=fake_post_5xx))
    tok = await auth_module._fetch_token()
    assert tok == 'standby-tok'
    assert seen_5xx == [
        'http://admin-1.internal:3105/api/executors/token',
        'http://admin-2.internal:3105/api/executors/token',
    ]
    assert admin_api_module.get_admin_api_base_url() == 'http://admin-2.internal:3105'
    assert admin_api_module.get_admin_failovers_total() == 1

    # Case B: ConnectError on current active (admin-2) -> fails over to admin-1
    seen_net: list[str] = []

    async def fake_post_net(url, **kwargs):
        seen_net.append(url)
        if 'admin-2.internal' in url:
            raise httpx.ConnectError('refused')
        return httpx.Response(
            201,
            json={'code': 0, 'data': {'token': 'primary-recovered'}},
            request=httpx.Request('POST', url),
        )

    monkeypatch.setattr('scheduler.get_http_client', lambda: SimpleNamespace(post=fake_post_net))
    tok2 = await auth_module._fetch_token()
    assert tok2 == 'primary-recovered'
    assert seen_net == [
        'http://admin-2.internal:3105/api/executors/token',
        'http://admin-1.internal:3105/api/executors/token',
    ]
    assert admin_api_module.get_admin_failovers_total() == 2

    # Case C: 401/409 MUST NEVER fail over to standby
    failovers_before = admin_api_module.get_admin_failovers_total()
    seen_4xx: list[str] = []

    async def fake_post_401(url, **kwargs):
        seen_4xx.append(url)
        return _http_response(401, url)

    monkeypatch.setattr('scheduler.get_http_client', lambda: SimpleNamespace(post=fake_post_401))
    assert await auth_module._fetch_token() is None
    assert len(seen_4xx) == 1
    assert admin_api_module.get_admin_failovers_total() == failovers_before

