"""Enterprise observability, pre-flight diagnostics, and drain control endpoints.

Exposes:
  - ``GET /metrics`` — Prometheus text exposition format (0.0.4, zero extra deps)
  - ``GET /api/diagnostics`` — authenticated pre-flight runtime & sandbox diagnostics
  - ``POST /api/drain`` — authenticated graceful drain / resume toggle
"""
from __future__ import annotations

import asyncio
import hmac
import json
import math
import os
import platform
import shutil
import sys
import tempfile
import threading
import time
from typing import Any, Literal

import psutil
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from admin_api import (
    get_active_admin_api_origin,
    get_admin_failovers_total,
    get_configured_admin_api_urls,
)
from auth import (
    _allow_no_token_dev_mode,
    get_static_token,
    has_dynamic_token,
    require_token_enabled,
    verify_token,
)
from config import EXECUTOR_VERSION, PROTOCOL_VERSION, settings
from network_policy import private_network_allowed

PROMETHEUS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8'
RUNTIME_LABEL = 'python'

MAX_DRAIN_WAIT_MS: int = 300_000
DRAIN_POLL_INTERVAL_SECONDS: float = 0.025

# Canonical terminal job status labels pre-seeded at 0 so Prometheus scrape
# series exist immediately from process boot and stay bounded in cardinality.
# Uses `succeeded` to match executor-node PromQL label parity.
CANONICAL_JOB_STATUSES: tuple[str, ...] = (
    'succeeded',
    'failed',
    'timeout',
    'cancelled',
)

_job_counts_lock = threading.Lock()
_job_counts: dict[str, int] = {status: 0 for status in CANONICAL_JOB_STATUSES}

metrics_router = APIRouter()
api_router = APIRouter()


class DrainRequest(BaseModel):
    """Optional request body for ``POST /api/drain``."""

    model_config = ConfigDict(populate_by_name=True)

    cancel: bool | None = None
    cancelDrain: bool | None = None
    cancel_drain: bool | None = None
    timeoutMs: int | float | None = None
    timeout_ms: int | float | None = None


def record_job_outcome(status: str) -> None:
    """Increment ``acf_executor_jobs_total`` for a terminal job status.

    Normalizes status strings (including mapping legacy ``success`` -> ``succeeded``
    and ``killed`` -> ``cancelled``) to match executor-node PromQL parity while
    keeping cardinality strictly bounded.
    """
    normalized = (status or '').strip().lower()
    if normalized == 'success':
        normalized = 'succeeded'
    elif normalized == 'killed':
        normalized = 'cancelled'
    if normalized not in CANONICAL_JOB_STATUSES:
        normalized = 'failed'
    with _job_counts_lock:
        _job_counts[normalized] = _job_counts.get(normalized, 0) + 1


def get_job_counts_snapshot() -> dict[str, int]:
    """Return a consistent snapshot of terminal job counts by status."""
    with _job_counts_lock:
        return dict(_job_counts)


def reset_metrics_for_test() -> None:
    """Reset process-wide job counters between tests."""
    with _job_counts_lock:
        _job_counts.clear()
        for status in CANONICAL_JOB_STATUSES:
            _job_counts[status] = 0


def escape_prometheus_label_value(value: str) -> str:
    """Escape a Prometheus 0.0.4 label value (``\\``, ``\"``, ``\\n``, ``\\r``)."""
    text = str(value)
    text = text.replace('\\', '\\\\')
    text = text.replace('"', '\\"')
    text = text.replace('\n', '\\n')
    text = text.replace('\r', '\\r')
    return text


def escape_prometheus_help(text: str) -> str:
    """Escape a Prometheus ``# HELP`` comment line."""
    return str(text).replace('\\', '\\\\').replace('\n', '\\n').replace('\r', '\\r')


def format_prometheus_sample(
    metric_name: str,
    value: int | float,
    labels: dict[str, str] | None = None,
) -> str:
    """Format a single Prometheus exposition sample line."""
    if isinstance(value, bool):
        formatted_value = '1' if value else '0'
    elif isinstance(value, int):
        formatted_value = str(value)
    else:
        num = float(value)
        if not math.isfinite(num):
            num = 0.0
        formatted_value = f'{num:.3f}'

    if not labels:
        return f'{metric_name} {formatted_value}'

    encoded = ','.join(
        f'{k}="{escape_prometheus_label_value(v)}"' for k, v in labels.items()
    )
    return f'{metric_name}{{{encoded}}} {formatted_value}'


def _process_uptime_seconds() -> float:
    """Return non-negative process uptime in seconds (shared anchor with health)."""
    from routers.health import _PROCESS_START_MONOTONIC

    return max(0.0, time.monotonic() - _PROCESS_START_MONOTONIC)


def _process_uptime_int_sec() -> int:
    """Integer uptime seconds rounded consistently with ``/health/admin-status``."""
    return max(0, math.floor(_process_uptime_seconds() + 0.5))


def _process_rss_bytes() -> int:
    """Return current process resident set size (RSS) in bytes."""
    try:
        rss = psutil.Process().memory_info().rss
        return max(0, int(rss))
    except Exception:  # pragma: no cover - restricted /proc fallback
        return 0


def _active_jobs_count() -> int:
    """Read current active job count excluding idle pull long-poll reservations."""
    from scheduler import get_pull_reserved_slots, get_running_count

    return max(0, int(get_running_count()) - max(0, int(get_pull_reserved_slots())))


def _is_draining() -> bool:
    """Read unified draining / shutting-down state from ``main.py``."""
    from main import is_draining

    return bool(is_draining())


def _is_shutting_down() -> bool:
    """Read permanent shutdown state from ``main.py``."""
    from main import is_shutting_down

    return bool(is_shutting_down())


def _get_drain_started_at() -> str | None:
    """Read ISO-8601 timestamp of when draining started (or None)."""
    from main import get_drain_started_at

    return get_drain_started_at()


def _get_drained_at() -> str | None:
    """Read ISO-8601 timestamp of when active jobs reached 0 during drain (or None)."""
    from main import get_drained_at

    return get_drained_at()


def _is_bwrap_available() -> bool:
    """Check whether bubblewrap (``bwrap``) is available on PATH (POSIX only)."""
    if sys.platform == 'win32':
        return False
    return bool(shutil.which('bwrap'))


def _is_work_dir_writable(work_dir: str) -> bool:
    """Verify ``work_dir`` exists as a directory and permits creating files."""
    if not work_dir or not os.path.isdir(work_dir):
        return False
    try:
        with tempfile.TemporaryFile(dir=work_dir):
            return True
    except OSError:
        return False


def _work_dir_free_bytes(work_dir: str) -> int | None:
    """Return free bytes available to non-privileged callers in ``work_dir``."""
    if not work_dir:
        return None
    try:
        usage = shutil.disk_usage(work_dir)
        return max(0, int(usage.free))
    except OSError:
        return None


def render_prometheus_metrics() -> str:
    """Render all executor Prometheus metrics in text exposition format 0.0.4."""
    draining = 1 if _is_draining() else 0
    active_jobs = _active_jobs_count()
    job_counts = get_job_counts_snapshot()
    uptime_seconds = _process_uptime_seconds()
    rss_bytes = _process_rss_bytes()
    failovers_total = max(0, int(get_admin_failovers_total()))
    runtime_labels = {'runtime': RUNTIME_LABEL}

    lines: list[str] = [
        f'# HELP acf_executor_up {escape_prometheus_help("Whether the executor process is up (1 = up).")}',
        '# TYPE acf_executor_up gauge',
        format_prometheus_sample('acf_executor_up', 1, runtime_labels),
        f'# HELP acf_executor_draining {escape_prometheus_help("Whether the executor is currently draining (1 = draining, 0 = active).")}',
        '# TYPE acf_executor_draining gauge',
        format_prometheus_sample('acf_executor_draining', draining, runtime_labels),
        f'# HELP acf_executor_active_jobs {escape_prometheus_help("Number of currently active jobs on the executor.")}',
        '# TYPE acf_executor_active_jobs gauge',
        format_prometheus_sample('acf_executor_active_jobs', active_jobs, runtime_labels),
        f'# HELP acf_executor_jobs_total {escape_prometheus_help("Total number of jobs processed by the executor by status.")}',
        '# TYPE acf_executor_jobs_total counter',
    ]
    for status in CANONICAL_JOB_STATUSES:
        lines.append(
            format_prometheus_sample(
                'acf_executor_jobs_total',
                job_counts.get(status, 0),
                {'runtime': RUNTIME_LABEL, 'status': status},
            )
        )
    lines.extend([
        f'# HELP acf_executor_process_uptime_seconds {escape_prometheus_help("Executor process uptime in seconds.")}',
        '# TYPE acf_executor_process_uptime_seconds gauge',
        format_prometheus_sample(
            'acf_executor_process_uptime_seconds', uptime_seconds, runtime_labels
        ),
        f'# HELP acf_executor_memory_rss_bytes {escape_prometheus_help("Resident set size memory usage of the executor process in bytes.")}',
        '# TYPE acf_executor_memory_rss_bytes gauge',
        format_prometheus_sample('acf_executor_memory_rss_bytes', rss_bytes, runtime_labels),
        f'# HELP acf_executor_admin_failovers_total {escape_prometheus_help("Total number of Admin API active-standby failovers performed.")}',
        '# TYPE acf_executor_admin_failovers_total counter',
        format_prometheus_sample(
            'acf_executor_admin_failovers_total', failovers_total, runtime_labels
        ),
    ])
    return '\n'.join(lines) + '\n'


MetricsAuthMode = Literal['required', 'none']

_METRICS_AUTH_NONE_VALUES = frozenset({'none', 'off', 'false', '0', 'disabled'})


def resolve_metrics_auth_mode() -> MetricsAuthMode:
    """Resolve canonical ``metricsAuthMode`` (``'required' | 'none'``) matching executor-node."""
    raw = os.environ.get('EXECUTOR_METRICS_AUTH', '').strip().lower()
    if raw in _METRICS_AUTH_NONE_VALUES:
        return 'none'
    return 'required'


def _extract_bearer_token(authorization: str) -> str | None:
    if not authorization:
        return None
    parts = authorization.split(' ')
    if len(parts) != 2 or parts[0].lower() != 'bearer' or not parts[1]:
        return None
    return parts[1]


def _matches_dedicated_metrics_token(candidate: str | None) -> bool:
    configured = os.environ.get('EXECUTOR_METRICS_TOKEN', '').strip()
    if not configured or not candidate:
        return False
    return hmac.compare_digest(candidate.encode('utf-8'), configured.encode('utf-8'))


async def verify_metrics_auth(authorization: str = Header(default='')) -> None:
    """Auth dependency for ``GET /metrics`` with executor-node parity.

    Honors ``EXECUTOR_METRICS_AUTH``:
      - ``none`` (and ``off``/``false``/``0``/``disabled``): allow unauthenticated scrapes.
      - ``token``: require Bearer token matching ``EXECUTOR_METRICS_TOKEN``
        (fail-closed 503 if unset, 401 if missing/mismatch).
      - ``executor_token``: require standard executor token via ``verify_token`` only.
      - unset / ``required`` / other (default, fail-closed): accept dedicated
        ``EXECUTOR_METRICS_TOKEN`` when configured, otherwise delegate to ``verify_token``.
    """
    raw_mode = os.environ.get('EXECUTOR_METRICS_AUTH', '').strip().lower()
    if raw_mode in _METRICS_AUTH_NONE_VALUES:
        return

    candidate = _extract_bearer_token(authorization)
    if raw_mode == 'token':
        configured = os.environ.get('EXECUTOR_METRICS_TOKEN', '').strip()
        if not configured:
            raise HTTPException(
                status_code=503,
                detail='EXECUTOR_METRICS_AUTH=token 需要配置 EXECUTOR_METRICS_TOKEN',
            )
        if not _matches_dedicated_metrics_token(candidate):
            raise HTTPException(
                status_code=401,
                detail='指标访问令牌无效或缺失',
                headers={'WWW-Authenticate': 'Bearer'},
            )
        return

    if raw_mode == 'executor_token':
        await verify_token(authorization=authorization)
        return

    if _matches_dedicated_metrics_token(candidate):
        return
    await verify_token(authorization=authorization)


@metrics_router.get('/metrics', dependencies=[Depends(verify_metrics_auth)])
async def prometheus_metrics() -> Response:
    """Prometheus text exposition endpoint (0.0.4)."""
    body = render_prometheus_metrics()
    return Response(
        content=body,
        status_code=200,
        media_type=PROMETHEUS_CONTENT_TYPE,
        headers={'Cache-Control': 'no-store'},
    )


@api_router.get('/diagnostics', dependencies=[Depends(verify_token)])
async def diagnostics(response: Response) -> dict[str, Any]:
    """Pre-flight runtime, admin-topology, sandbox, and memory diagnostics."""
    response.headers['Cache-Control'] = 'no-store'
    configured_urls = get_configured_admin_api_urls()
    work_dir = settings.work_dir
    return {
        'runtime': RUNTIME_LABEL,
        'executorVersion': EXECUTOR_VERSION,
        'protocolVersion': PROTOCOL_VERSION,
        'pythonVersion': platform.python_version(),
        'platform': sys.platform,
        'pid': os.getpid(),
        'uptimeSec': _process_uptime_int_sec(),
        'draining': _is_draining(),
        'shuttingDown': _is_shutting_down(),
        'drainStartedAt': _get_drain_started_at(),
        'drainedAt': _get_drained_at(),
        'activeJobs': _active_jobs_count(),
        'activeAdminApiUrl': get_active_admin_api_origin(),
        'configuredAdminApiUrlsCount': len(configured_urls),
        'sandbox': {
            'mode': settings.task_sandbox,
            'bwrapAvailable': _is_bwrap_available(),
            'workDirWritable': _is_work_dir_writable(work_dir),
            'workDirFreeBytes': _work_dir_free_bytes(work_dir),
        },
        'memory': {
            'rssBytes': _process_rss_bytes(),
        },
        'flags': {
            'pullMode': bool(settings.executor_pull_mode),
            'requireToken': bool(require_token_enabled()),
            'allowNoToken': bool(_allow_no_token_dev_mode()),
            'allowPrivateNetwork': bool(
                settings.allow_private_network or private_network_allowed()
            ),
            'taskSandbox': str(settings.task_sandbox),
            'maxConcurrentTasks': int(settings.max_concurrent_tasks),
            'taskTimeoutSeconds': int(settings.task_timeout_seconds),
            'heartbeatIntervalSeconds': int(settings.heartbeat_interval_seconds),
            'pypiRegistryConfigured': bool(
                settings.pypi_registry_url or settings.pypi_extra_index_url
            ),
            'tokenConfigured': bool(get_static_token()),
            'dynamicTokenActive': bool(has_dynamic_token()),
            'metricsAuthMode': resolve_metrics_auth_mode(),
        },
    }


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f'不允许非有限数字常量：{token}')


def _parse_drain_body(raw_bytes: bytes) -> tuple[bool, int | float | None]:
    """Strictly parse and validate raw JSON body for ``POST /api/drain`` (HTTP 400)."""
    if not raw_bytes or not raw_bytes.strip():
        return False, None

    try:
        parsed_body = json.loads(
            raw_bytes.decode('utf-8'),
            parse_constant=_reject_non_finite_json_constant,
        )
    except (UnicodeDecodeError, ValueError):
        raise HTTPException(
            status_code=400,
            detail='无效的 JSON 请求体',
        ) from None

    if not isinstance(parsed_body, dict):
        raise HTTPException(
            status_code=400,
            detail='请求体必须为 JSON 对象',
        )

    allowed_keys = {'cancel', 'cancelDrain', 'cancel_drain', 'timeoutMs', 'timeout_ms'}
    unknown_keys = sorted(str(k) for k in parsed_body if k not in allowed_keys)
    if unknown_keys:
        raise HTTPException(
            status_code=400,
            detail=f'包含未知字段：{", ".join(unknown_keys)}',
        )

    for key in ('cancel', 'cancelDrain', 'cancel_drain'):
        if key in parsed_body and not isinstance(parsed_body[key], bool):
            raise HTTPException(
                status_code=400,
                detail=f'{key} 必须为布尔值',
            )

    for key in ('timeoutMs', 'timeout_ms'):
        if key in parsed_body:
            val = parsed_body[key]
            if (
                isinstance(val, bool)
                or not isinstance(val, (int, float))
                or not math.isfinite(float(val))
                or float(val) < 0
            ):
                raise HTTPException(
                    status_code=400,
                    detail='timeoutMs 必须为非负有限数字（毫秒）',
                )

    cancel = False
    for key in ('cancel', 'cancelDrain', 'cancel_drain'):
        if key in parsed_body:
            cancel = parsed_body[key]
            break

    raw_timeout: int | float | None = (
        parsed_body['timeoutMs']
        if 'timeoutMs' in parsed_body
        else parsed_body.get('timeout_ms')
    )
    return cancel, raw_timeout


@api_router.post('/drain', dependencies=[Depends(verify_token)])
async def drain(request: Request):
    """Engage or cancel graceful drain mode on this executor."""
    from main import is_shutting_down, mark_drained_if_zero, set_draining

    cancel, raw_timeout = _parse_drain_body(await request.body())

    if cancel:
        active_jobs = _active_jobs_count()
        if is_shutting_down():
            return JSONResponse(
                status_code=409,
                content={
                    'detail': '执行器正在停机，无法取消排空',
                    'draining': True,
                    'activeJobs': active_jobs,
                },
            )
        draining_state, drained_at = set_draining(False, active_jobs=active_jobs)
        return {
            'draining': draining_state,
            'activeJobs': active_jobs,
            'drainedAt': drained_at,
        }

    initial_active = _active_jobs_count()
    set_draining(True, active_jobs=initial_active)

    waited = False
    if raw_timeout is not None and float(raw_timeout) > 0 and initial_active > 0:
        waited = True
        bounded_ms = min(float(raw_timeout), float(MAX_DRAIN_WAIT_MS))
        deadline = time.monotonic() + bounded_ms / 1000.0
        while _active_jobs_count() > 0 and _is_draining():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            await asyncio.sleep(min(DRAIN_POLL_INTERVAL_SECONDS, remaining))

    final_active = _active_jobs_count()
    if final_active <= 0:
        mark_drained_if_zero(0)
    final_draining = _is_draining()
    final_drained_at = _get_drained_at()

    result: dict[str, Any] = {
        'draining': final_draining,
        'activeJobs': final_active,
        'drainedAt': final_drained_at,
    }
    if waited and final_draining and final_active > 0:
        result['timedOut'] = True
    return result
