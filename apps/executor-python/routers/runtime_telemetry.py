"""Live subprocess & process resource telemetry and pre-run artifact disk-budget guard.

Exposes (mounted under ``/api``):
  - ``GET /api/telemetry/runtime`` — authenticated runtime resource telemetry
    (process RSS/VMS memory, asyncio event-loop lag percentiles, active job
    concurrency utilization & drain state, workDir disk usage, and artifact
    disk-budget health).

Also exports pure helper ``evaluate_artifact_disk_budget(...)`` for pre-run
artifact disk-budget enforcement with 100% cross-runtime parity with
``executor-node/src/routes/runtime-telemetry.ts``.

Security invariants:
  - Protected by ``Depends(verify_token)`` (fail-closed when token is missing).
  - Always sets ``Cache-Control: no-store``.
  - Never exposes secrets, tokens, environment variables, command-line args,
    or filesystem paths.
"""
from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from datetime import datetime, timezone
import math
import os
import re
import shutil
import sys
import threading
import time
from typing import Any, Literal

import psutil
from fastapi import APIRouter, Depends, Response

from auth import verify_token
from config import settings

try:
    import resource as _resource_mod
except ImportError:  # pragma: no cover - Windows
    _resource_mod = None

RUNTIME_LABEL = 'python'

# Artifact & disk-budget defaults (aligned with artifacts.py MAX_ARTIFACT_SIZE
# and executor-node src/routes/runtime-telemetry.ts).
DEFAULT_MAX_ARTIFACT_BYTES: int = 100 * 1024 * 1024      # 100 MiB (104857600)
DEFAULT_MIN_FREE_DISK_BYTES: int = 256 * 1024 * 1024     # 256 MiB (268435456)
LOW_DISK_WARNING_USED_PCT: float = 90.0

# Bounded asyncio event-loop lag ring buffer & lightweight probe cadence.
EVENT_LOOP_LAG_HISTORY_MAX: int = 64
EVENT_LOOP_LAG_PROBE_INTERVAL_SECONDS: float = 0.001
EVENT_LOOP_LAG_COLD_SAMPLES: int = 3

# Bounded read limit when inspecting Linux /proc/self/statm.
STATM_MAX_READ_BYTES: int = 1024

_NON_NEGATIVE_INT_RE = re.compile(r'^\d+$')
_ENV_ARTIFACT_MAX_BYTES_KEYS: tuple[str, ...] = (
    'EXECUTOR_ARTIFACT_MAX_BYTES',
    'EXECUTOR_MAX_ARTIFACT_BYTES',
)
_ENV_ARTIFACT_MIN_FREE_DISK_BYTES_KEYS: tuple[str, ...] = (
    'EXECUTOR_ARTIFACT_MIN_FREE_DISK_BYTES',
    'EXECUTOR_MIN_FREE_DISK_BYTES',
)

ArtifactDiskBudgetReason = Literal[
    'ok',
    'disk_stats_unavailable',
    'invalid_requested_bytes',
    'invalid_budget_limits',
    'exceeds_max_artifact_bytes',
    'insufficient_disk_headroom',
]

router = APIRouter()

_lag_lock = threading.Lock()
_event_loop_lag_samples: deque[float] = deque(maxlen=EVENT_LOOP_LAG_HISTORY_MAX)

# Injectable test hooks (always reset by tests/conftest.py between tests).
_memory_reader_fn: Callable[[], dict[str, int]] | None = None
_disk_usage_fn: Callable[[str], Any] | None = None
_event_loop_lag_fn: Callable[[], dict[str, float]] | None = None
_uptime_fn: Callable[[], float] | None = None


def set_telemetry_hooks_for_test(
    *,
    memory_reader: Callable[[], dict[str, int]] | None = None,
    disk_usage: Callable[[str], Any] | None = None,
    event_loop_lag: Callable[[], dict[str, float]] | None = None,
    uptime: Callable[[], float] | None = None,
) -> None:
    """Install deterministic test hooks for telemetry probes."""
    global _memory_reader_fn, _disk_usage_fn, _event_loop_lag_fn, _uptime_fn
    if memory_reader is not None:
        _memory_reader_fn = memory_reader
    if disk_usage is not None:
        _disk_usage_fn = disk_usage
    if event_loop_lag is not None:
        _event_loop_lag_fn = event_loop_lag
    if uptime is not None:
        _uptime_fn = uptime


def reset_telemetry_hooks_for_test() -> None:
    """Restore default telemetry probes and clear event-loop lag history."""
    global _memory_reader_fn, _disk_usage_fn, _event_loop_lag_fn, _uptime_fn
    _memory_reader_fn = None
    _disk_usage_fn = None
    _event_loop_lag_fn = None
    _uptime_fn = None
    with _lag_lock:
        _event_loop_lag_samples.clear()


def _iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')


def _python_version_string() -> str:
    vi = sys.version_info
    return f'{vi.major}.{vi.minor}.{vi.micro}'


def _process_uptime_sec() -> float:
    """Return non-negative process uptime in seconds rounded to 0.1s."""
    if _uptime_fn is not None:
        try:
            val = float(_uptime_fn())
            if math.isfinite(val) and val >= 0.0:
                return round(val, 1)
        except Exception:
            return 0.0
    from routers.health import _PROCESS_START_MONOTONIC

    elapsed = max(0.0, time.monotonic() - _PROCESS_START_MONOTONIC)
    return round(elapsed, 1)


# ---------------------------------------------------------------------------
# Process memory probe (/proc/self/statm on Linux -> resource.getrusage -> fallback)
# ---------------------------------------------------------------------------


def _parse_proc_statm(raw: str, page_size: int) -> tuple[int, int] | None:
    """Parse Linux ``/proc/self/statm`` into ``(rss_bytes, vms_bytes)``."""
    if not raw or page_size <= 0:
        return None
    parts = raw.strip().split()
    if len(parts) < 2:
        return None
    try:
        vms_pages = int(parts[0])
        rss_pages = int(parts[1])
    except ValueError:
        return None
    if vms_pages < 0 or rss_pages < 0:
        return None
    return rss_pages * page_size, vms_pages * page_size


def _rusage_rss_bytes(ru_maxrss: int, platform_name: str | None = None) -> int:
    """Convert ``resource.getrusage(...).ru_maxrss`` to bytes.

    macOS (``darwin``) reports ``ru_maxrss`` in bytes; Linux and other POSIX
    systems report it in KiB (1024 bytes).
    """
    if isinstance(ru_maxrss, bool) or ru_maxrss <= 0:
        return 0
    plat = (platform_name if platform_name is not None else sys.platform).lower()
    if plat == 'darwin':
        return int(ru_maxrss)
    return int(ru_maxrss) * 1024


def _read_proc_statm_memory(statm_path: str = '/proc/self/statm') -> dict[str, int] | None:
    """Read live RSS and VMS bytes from Linux ``/proc/self/statm`` if available."""
    try:
        with open(statm_path, 'r', encoding='utf-8') as fh:
            raw = fh.read(STATM_MAX_READ_BYTES)
    except OSError:
        return None
    try:
        page_size = int(os.sysconf('SC_PAGE_SIZE'))
    except (AttributeError, OSError, ValueError):
        page_size = 4096
    parsed = _parse_proc_statm(raw, page_size)
    if parsed is None:
        return None
    rss_bytes, vms_bytes = parsed
    return {'rssBytes': max(0, rss_bytes), 'vmsBytes': max(0, vms_bytes)}


def _read_rusage_memory() -> dict[str, int] | None:
    """Read process RSS bytes via POSIX ``resource.getrusage``."""
    if _resource_mod is None:
        return None
    try:
        usage = _resource_mod.getrusage(_resource_mod.RUSAGE_SELF)
        rss_bytes = _rusage_rss_bytes(int(usage.ru_maxrss), sys.platform)
        return {'rssBytes': max(0, rss_bytes), 'vmsBytes': 0}
    except Exception:
        return None


def _read_process_memory() -> dict[str, int]:
    """Return ``{'rssBytes': int, 'vmsBytes': int}`` with safe platform fallbacks."""
    if _memory_reader_fn is not None:
        try:
            custom = _memory_reader_fn()
            return {
                'rssBytes': max(0, int(custom.get('rssBytes', 0))),
                'vmsBytes': max(0, int(custom.get('vmsBytes', 0))),
            }
        except Exception:
            return {'rssBytes': 0, 'vmsBytes': 0}

    if sys.platform.startswith('linux'):
        statm = _read_proc_statm_memory()
        if statm is not None:
            return statm

    rusage = _read_rusage_memory()
    if rusage is not None:
        return rusage

    try:
        info = psutil.Process().memory_info()
        return {
            'rssBytes': max(0, int(info.rss)),
            'vmsBytes': max(0, int(info.vms)),
        }
    except Exception:  # pragma: no cover - restricted fallback
        return {'rssBytes': 0, 'vmsBytes': 0}


# ---------------------------------------------------------------------------
# Event-loop lag sampling & percentile aggregation
# ---------------------------------------------------------------------------


def record_event_loop_lag_ms(lag_ms: float) -> None:
    """Append a finite, non-negative lag observation (ms) into the bounded ring buffer."""
    if isinstance(lag_ms, bool):
        return
    try:
        val = float(lag_ms)
    except (TypeError, ValueError):
        return
    if not math.isfinite(val):
        return
    clamped = max(0.0, val)
    with _lag_lock:
        _event_loop_lag_samples.append(clamped)


def _nearest_rank_percentile(ordered: Sequence[float], pct: float) -> float:
    """Return nearest-rank percentile for a non-empty ascending sequence."""
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return float(ordered[idx])


def compute_event_loop_lag_stats(samples: Sequence[float]) -> dict[str, float]:
    """Compute ``lagP50Ms``, ``lagP95Ms``, and ``lagMaxMs`` from raw lag samples (ms)."""
    valid: list[float] = []
    for item in samples:
        if isinstance(item, bool):
            continue
        try:
            val = float(item)
        except (TypeError, ValueError):
            continue
        if math.isfinite(val):
            valid.append(max(0.0, val))

    if not valid:
        return {'lagP50Ms': 0.0, 'lagP95Ms': 0.0, 'lagMaxMs': 0.0}

    ordered = sorted(valid)
    p50 = round(_nearest_rank_percentile(ordered, 50.0), 2)
    p95 = round(_nearest_rank_percentile(ordered, 95.0), 2)
    lag_max = round(ordered[-1], 2)
    return {
        'lagP50Ms': p50,
        'lagP95Ms': max(p50, p95),
        'lagMaxMs': max(p95, lag_max),
    }


def get_event_loop_lag_stats() -> dict[str, float]:
    """Snapshot current event-loop lag percentiles from the ring buffer."""
    with _lag_lock:
        snapshot = list(_event_loop_lag_samples)
    return compute_event_loop_lag_stats(snapshot)


async def _sample_event_loop_lag() -> dict[str, float]:
    """Sample live asyncio scheduling delay without spawning background tasks."""
    if _event_loop_lag_fn is not None:
        try:
            raw = _event_loop_lag_fn()
            p50 = max(0.0, float(raw.get('lagP50Ms', 0.0)))
            p95 = max(p50, float(raw.get('lagP95Ms', p50)))
            lag_max = max(p95, float(raw.get('lagMaxMs', p95)))
            if not (math.isfinite(p50) and math.isfinite(p95) and math.isfinite(lag_max)):
                return {'lagP50Ms': 0.0, 'lagP95Ms': 0.0, 'lagMaxMs': 0.0}
            return {
                'lagP50Ms': round(p50, 2),
                'lagP95Ms': round(p95, 2),
                'lagMaxMs': round(lag_max, 2),
            }
        except Exception:
            return {'lagP50Ms': 0.0, 'lagP95Ms': 0.0, 'lagMaxMs': 0.0}

    with _lag_lock:
        cold = len(_event_loop_lag_samples) == 0

    probe_count = EVENT_LOOP_LAG_COLD_SAMPLES if cold else 1
    interval = EVENT_LOOP_LAG_PROBE_INTERVAL_SECONDS
    for _ in range(probe_count):
        started = time.perf_counter()
        await asyncio.sleep(interval)
        elapsed = time.perf_counter() - started
        lag_ms = max(0.0, (elapsed - interval) * 1000.0)
        record_event_loop_lag_ms(lag_ms)

    return get_event_loop_lag_stats()


# ---------------------------------------------------------------------------
# Active jobs & concurrency utilization
# ---------------------------------------------------------------------------


def _read_active_jobs() -> dict[str, Any]:
    """Read active job count (excluding pull reservations), capacity, and drain flag."""
    from main import is_draining
    from scheduler import get_pull_reserved_slots, get_running_count

    count = max(0, int(get_running_count()) - max(0, int(get_pull_reserved_slots())))
    raw_max = int(getattr(settings, 'max_concurrent_tasks', 1) or 0)
    max_concurrency = max(0, raw_max)
    if max_concurrency > 0:
        utilization_pct = round(min(100.0, max(0.0, (count / max_concurrency) * 100.0)), 2)
    else:
        utilization_pct = 0.0

    return {
        'count': count,
        'maxConcurrency': max_concurrency,
        'utilizationPct': utilization_pct,
        'draining': bool(is_draining()),
    }


# ---------------------------------------------------------------------------
# Artifact disk-budget configuration & pure pre-run guard
# ---------------------------------------------------------------------------


def resolve_max_artifact_bytes(env: Mapping[str, str] | None = None) -> int:
    """Resolve per-artifact byte ceiling from env (parity with Node ``resolveMaxArtifactBytes``)."""
    source = os.environ if env is None else env
    for key in _ENV_ARTIFACT_MAX_BYTES_KEYS:
        raw = str(source.get(key, '') or '').strip()
        if not raw:
            continue
        if not _NON_NEGATIVE_INT_RE.fullmatch(raw):
            return DEFAULT_MAX_ARTIFACT_BYTES
        parsed = int(raw, 10)
        return parsed if parsed > 0 else DEFAULT_MAX_ARTIFACT_BYTES
    return DEFAULT_MAX_ARTIFACT_BYTES


def resolve_min_free_disk_bytes(env: Mapping[str, str] | None = None) -> int:
    """Resolve minimum free disk headroom in bytes (parity with Node ``resolveMinFreeDiskBytes``).

    Explicit ``0`` is accepted to disable the free-space floor; missing or invalid
    values fall back to ``DEFAULT_MIN_FREE_DISK_BYTES``.
    """
    source = os.environ if env is None else env
    for key in _ENV_ARTIFACT_MIN_FREE_DISK_BYTES_KEYS:
        raw = str(source.get(key, '') or '').strip()
        if not raw:
            continue
        if not _NON_NEGATIVE_INT_RE.fullmatch(raw):
            return DEFAULT_MIN_FREE_DISK_BYTES
        parsed = int(raw, 10)
        return parsed if parsed >= 0 else DEFAULT_MIN_FREE_DISK_BYTES
    return DEFAULT_MIN_FREE_DISK_BYTES


def resolve_artifact_budget_limits(env: Mapping[str, str] | None = None) -> tuple[int, int]:
    """Return ``(max_artifact_bytes, min_free_disk_bytes)`` from env or defaults."""
    return resolve_max_artifact_bytes(env), resolve_min_free_disk_bytes(env)


def _is_finite_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
    )


def evaluate_artifact_disk_budget(
    free_bytes: int | float | None,
    requested_artifact_bytes: int | float = 0,
    *,
    min_free_bytes: int | float = DEFAULT_MIN_FREE_DISK_BYTES,
    max_artifact_bytes: int | float = DEFAULT_MAX_ARTIFACT_BYTES,
) -> dict[str, Any]:
    """Pure, deterministic pre-run / pre-upload artifact disk-budget guard.

    100% semantic parity with ``executor-node`` ``evaluateArtifactDiskBudget``:
      1. Invalid ``min_free_bytes`` (< 0 / non-finite) or ``max_artifact_bytes``
         (<= 0 / non-finite) -> ``invalid_budget_limits``.
      2. Invalid ``requested_artifact_bytes`` (< 0 / non-finite) ->
         ``invalid_requested_bytes``.
      3. Unavailable ``free_bytes`` (None / < 0 / non-finite):
         - if ``requested_artifact_bytes > max_artifact_bytes`` ->
           ``exceeds_max_artifact_bytes`` (``headroomBytes: None``);
         - else -> ``disk_stats_unavailable`` (``headroomBytes: None``).
      4. ``requested_artifact_bytes > max_artifact_bytes`` ->
         ``exceeds_max_artifact_bytes`` (with computed ``headroomBytes``).
      5. ``free_bytes - requested_artifact_bytes < min_free_bytes`` ->
         ``insufficient_disk_headroom`` (with computed ``headroomBytes``).
      6. Otherwise -> ``allowed: True, reason: 'ok', headroomBytes: free - requested``.
    """
    if (
        not _is_finite_number(min_free_bytes)
        or float(min_free_bytes) < 0
        or not _is_finite_number(max_artifact_bytes)
        or float(max_artifact_bytes) <= 0
    ):
        return {
            'allowed': False,
            'reason': 'invalid_budget_limits',
            'headroomBytes': None,
        }

    if (
        not _is_finite_number(requested_artifact_bytes)
        or float(requested_artifact_bytes) < 0
    ):
        return {
            'allowed': False,
            'reason': 'invalid_requested_bytes',
            'headroomBytes': None,
        }

    has_valid_free_bytes = (
        free_bytes is not None
        and _is_finite_number(free_bytes)
        and float(free_bytes) >= 0
    )

    if not has_valid_free_bytes:
        if float(requested_artifact_bytes) > float(max_artifact_bytes):
            return {
                'allowed': False,
                'reason': 'exceeds_max_artifact_bytes',
                'headroomBytes': None,
            }
        return {
            'allowed': False,
            'reason': 'disk_stats_unavailable',
            'headroomBytes': None,
        }

    headroom_bytes = free_bytes - requested_artifact_bytes  # type: ignore[operator]

    if float(requested_artifact_bytes) > float(max_artifact_bytes):
        return {
            'allowed': False,
            'reason': 'exceeds_max_artifact_bytes',
            'headroomBytes': headroom_bytes,
        }

    if float(headroom_bytes) < float(min_free_bytes):
        return {
            'allowed': False,
            'reason': 'insufficient_disk_headroom',
            'headroomBytes': headroom_bytes,
        }

    return {
        'allowed': True,
        'reason': 'ok',
        'headroomBytes': headroom_bytes,
    }


def _resolve_disk_warn_percent() -> float:
    raw = getattr(settings, 'disk_warn_percent', LOW_DISK_WARNING_USED_PCT)
    if _is_finite_number(raw) and float(raw) > 0:
        return min(100.0, float(raw))
    return LOW_DISK_WARNING_USED_PCT


def _read_work_dir_disk(
    work_dir: str,
    min_free_disk_bytes: int,
    disk_warn_percent: float | None = None,
) -> dict[str, Any]:
    """Measure ``work_dir`` filesystem space safely with clean error degradation."""
    degraded: dict[str, Any] = {
        'available': False,
        'totalBytes': None,
        'freeBytes': None,
        'usedPct': None,
        'lowDiskWarning': False,
    }
    if not work_dir:
        return degraded

    warn_pct = (
        min(100.0, float(disk_warn_percent))
        if disk_warn_percent is not None and _is_finite_number(disk_warn_percent) and float(disk_warn_percent) > 0
        else _resolve_disk_warn_percent()
    )

    disk_fn = _disk_usage_fn if _disk_usage_fn is not None else shutil.disk_usage
    try:
        usage = disk_fn(work_dir)
        total_raw = usage.total if hasattr(usage, 'total') else usage[0]
        free_raw = usage.free if hasattr(usage, 'free') else usage[2]
        total_bytes = int(total_raw)
        free_bytes = int(free_raw)
    except Exception:
        return degraded

    if total_bytes <= 0 or free_bytes < 0:
        return degraded

    clamped_free = min(free_bytes, total_bytes)
    used_pct = round(((total_bytes - clamped_free) / total_bytes) * 100.0, 2)
    low_disk_warning = bool(
        used_pct >= warn_pct or clamped_free < min_free_disk_bytes
    )

    return {
        'available': True,
        'totalBytes': total_bytes,
        'freeBytes': clamped_free,
        'usedPct': used_pct,
        'lowDiskWarning': low_disk_warning,
    }


# ---------------------------------------------------------------------------
# Endpoint
# ---------------------------------------------------------------------------


def _collect_sync_telemetry_parts() -> tuple[dict[str, int], dict[str, Any], dict[str, Any]]:
    """Collect blocking/OS-bound memory & disk telemetry in a worker thread."""
    max_artifact_bytes, min_free_disk_bytes = resolve_artifact_budget_limits()
    work_dir = str(getattr(settings, 'work_dir', '') or '').strip()

    process_memory = _read_process_memory()
    work_dir_disk = _read_work_dir_disk(work_dir, min_free_disk_bytes)
    baseline_budget = evaluate_artifact_disk_budget(
        work_dir_disk['freeBytes'] if work_dir_disk['available'] else None,
        0,
        min_free_bytes=min_free_disk_bytes,
        max_artifact_bytes=max_artifact_bytes,
    )
    artifact_budget = {
        'maxArtifactBytes': max_artifact_bytes,
        'minFreeDiskBytes': min_free_disk_bytes,
        'healthy': bool(work_dir_disk['available'] and baseline_budget['allowed']),
    }
    return process_memory, work_dir_disk, artifact_budget


@router.get('/telemetry/runtime', dependencies=[Depends(verify_token)])
async def get_runtime_telemetry(response: Response) -> dict[str, Any]:
    """Return live process, event-loop, job concurrency, disk, and artifact budget telemetry."""
    response.headers['Cache-Control'] = 'no-store'

    event_loop_stats = await _sample_event_loop_lag()
    process_memory, work_dir_disk, artifact_budget = await asyncio.to_thread(
        _collect_sync_telemetry_parts
    )
    active_jobs = _read_active_jobs()

    return {
        'runtime': RUNTIME_LABEL,
        'platform': sys.platform,
        'pythonVersion': _python_version_string(),
        'pid': os.getpid(),
        'uptimeSec': _process_uptime_sec(),
        'processMemory': process_memory,
        'eventLoop': event_loop_stats,
        'activeJobs': active_jobs,
        'workDirDisk': work_dir_disk,
        'artifactBudget': artifact_budget,
        'timestamp': _iso_utc_now(),
    }
