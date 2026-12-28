"""Day-2 operations endpoints: effective config inspector & safe stale workdir GC.

Exposes (mounted under ``/api``):
  - ``GET /api/config/effective`` — explicit allowlisted, secret-redacted
    runtime configuration with ``env | settings | default`` source provenance.
  - ``POST /api/gc-workdir`` — safe stale task workdir (and optional orphaned
    ``.venvs``) garbage collector with strict symlink refusal, containment
    enforcement, and live/meta active-task protection.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import math
import os
from pathlib import Path
import re
import shutil
import stat
import threading
import time
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, ValidationError, field_validator

from admin_api import (
    _normalize_configured_url,
    get_admin_api_base_url,
    get_configured_admin_api_urls,
    parse_admin_api_urls,
    sanitize_admin_api_origin,
)
from auth import get_static_token, has_dynamic_token, verify_token
from config import (
    DEAD_LETTER_TTL_MAX_DAYS,
    EXECUTOR_VERSION,
    MAX_RUNNING_EXECUTION_IDS,
    PROTOCOL_VERSION,
    Settings,
    settings,
)
from log_stream_pusher import MAX_BUFFERED_BYTES, MAX_PUSH_ATTEMPTS
import maintenance
from routers import execute as execute_module
from routers.diagnostics_metrics import resolve_metrics_auth_mode
from routers.execute import normalize_key_for_win32

logger = logging.getLogger(__name__)

RUNTIME_LABEL = 'python'

ConfigSource = Literal['env', 'settings', 'default']

GC_DEFAULT_MAX_AGE_HOURS = 24
GC_MIN_AGE_HOURS = 1
GC_MAX_AGE_HOURS = 720
GC_DEFAULT_MAX_DELETE_COUNT = 100
GC_MIN_DELETE_COUNT = 1
GC_MAX_DELETE_COUNT = 500
_META_MAX_READ_BYTES = 64 * 1024

_ACTIVE_META_STATUSES = frozenset({
    'running',
    'pending',
    'queued',
    'starting',
    'preparing',
    'in_progress',
    'active',
})

_VERSIONED_VENV_SUFFIX_RE = re.compile(r'^(.+)-\d+\.\d+$')
_TRUTHY_ENV_VALUES = frozenset({'1', 'true', 'yes', 'on', 't', 'y'})
_FALSY_ENV_VALUES = frozenset({'0', 'false', 'no', 'off', 'f', 'n'})
_LOG_PAGE_MAX_LINES = 2_000
_LOG_FLUSH_TIME_BUDGET_MS = 2_000
_LOG_FLUSH_SHUTDOWN_TIMEOUT_MS = 2_000

_destructive_gc_lock = threading.Lock()

router = APIRouter()


def _iso_utc_from_ts(ts: float) -> str:
    return (
        datetime.fromtimestamp(ts, tz=timezone.utc)
        .isoformat(timespec='milliseconds')
        .replace('+00:00', 'Z')
    )


def _has_parent_traversal_segment(raw: str) -> bool:
    return any(part == '..' for part in re.split(r'[\\/]', raw))


class GcWorkDirRequest(BaseModel):
    """Validated request body for ``POST /api/gc-workdir``."""

    model_config = ConfigDict(extra='forbid')

    dryRun: StrictBool = True
    maxAgeHours: StrictInt | StrictFloat = Field(
        default=GC_DEFAULT_MAX_AGE_HOURS,
        ge=GC_MIN_AGE_HOURS,
        le=GC_MAX_AGE_HOURS,
        allow_inf_nan=False,
    )
    maxDeleteCount: StrictInt = Field(
        default=GC_DEFAULT_MAX_DELETE_COUNT,
        ge=GC_MIN_DELETE_COUNT,
        le=GC_MAX_DELETE_COUNT,
    )
    includeVenvs: StrictBool = False

    @field_validator('maxAgeHours')
    @classmethod
    def _validate_max_age_hours(cls, value: int | float) -> int | float:
        if isinstance(value, bool) or not math.isfinite(float(value)):
            raise ValueError('maxAgeHours 必须为有限数字')
        return value


@dataclass
class _GcCandidate:
    display_name: str
    kind: Literal['workdir', 'venv']
    path: Path
    parent_resolved: Path
    mtime: float
    size_bytes: int
    st_dev: int
    st_ino: int
    deleted: bool = False


# ---------------------------------------------------------------------------
# 1. GET /api/config/effective — secret-redacted config with provenance
# ---------------------------------------------------------------------------


def _field_default(field_name: str) -> Any:
    return Settings.model_fields[field_name].default


def _parse_env_bool(raw: str) -> bool | None:
    normalized = raw.strip().lower()
    if normalized in _TRUTHY_ENV_VALUES:
        return True
    if normalized in _FALSY_ENV_VALUES:
        return False
    return None


def _parse_env_int(raw: str) -> int | None:
    try:
        return int(raw.strip())
    except ValueError:
        return None


def _source_for_str(
    env_key: str,
    current_value: str,
    default_value: str,
    *,
    case_insensitive: bool = False,
) -> ConfigSource:
    raw_env = os.environ.get(env_key)
    if raw_env is not None:
        env_norm = raw_env.strip()
        cur_norm = current_value.strip()
        if case_insensitive:
            env_norm = env_norm.lower()
            cur_norm = cur_norm.lower()
        if env_norm and env_norm == cur_norm:
            return 'env'
    if current_value != default_value:
        return 'settings'
    return 'default'


def _source_for_int(
    env_key: str,
    current_value: int,
    default_value: int,
    *,
    clamp_min: int | None = None,
    clamp_max: int | None = None,
) -> ConfigSource:
    raw_env = os.environ.get(env_key)
    if raw_env is not None and raw_env.strip() != '':
        parsed = _parse_env_int(raw_env)
        if parsed is not None:
            if clamp_min is not None:
                parsed = max(clamp_min, parsed)
            if clamp_max is not None:
                parsed = min(clamp_max, parsed)
            if parsed == current_value:
                return 'env'
    if current_value != default_value:
        return 'settings'
    return 'default'


def _source_for_bool(
    env_key: str,
    current_value: bool,
    default_value: bool,
) -> ConfigSource:
    raw_env = os.environ.get(env_key)
    if raw_env is not None and raw_env.strip() != '':
        parsed = _parse_env_bool(raw_env)
        if parsed is not None and parsed is current_value:
            return 'env'
    if current_value is not default_value:
        return 'settings'
    return 'default'


def _resolve_admin_api_sources() -> tuple[ConfigSource, ConfigSource]:
    """Determine provenance for ``activeAdminApiOrigin`` and ``configuredAdminApiUrlsCount``."""
    raw_multi_env = os.environ.get('ADMIN_API_URLS', '').strip()
    if raw_multi_env and parse_admin_api_urls(raw_multi_env):
        return 'env', 'env'

    raw_multi_settings = (getattr(settings, 'admin_api_urls', '') or '').strip()
    if raw_multi_settings and parse_admin_api_urls(raw_multi_settings):
        return 'settings', 'settings'

    # Single-URL fallback order: external > internal > default
    candidates: tuple[tuple[str, str, bool], ...] = (
        ('ADMIN_API_URL_EXTERNAL', _normalize_configured_url(settings.admin_api_url_external), False),
        ('ADMIN_API_URL_INTERNAL', _normalize_configured_url(settings.admin_api_url_internal), False),
        ('ADMIN_API_URL', _normalize_configured_url(settings.admin_api_url), True),
    )
    default_admin_url = _normalize_configured_url(str(_field_default('admin_api_url')))
    for env_key, value, is_default_slot in candidates:
        if not value:
            continue
        env_raw = _normalize_configured_url(os.environ.get(env_key))
        if env_raw and env_raw == value:
            return 'env', 'env'
        if not is_default_slot or value != default_admin_url:
            return 'settings', 'settings'
        return 'default', 'default'

    return 'default', 'default'


def _resolve_executor_token_state() -> tuple[bool, ConfigSource]:
    env_present = bool(
        os.environ.get('EXECUTOR_SHARED_TOKEN', '').strip()
        or os.environ.get('EXECUTOR_SECRET', '').strip()
    )
    settings_present = bool(
        (settings.executor_shared_token or '').strip()
        or (settings.executor_secret or '').strip()
        or has_dynamic_token()
    )
    has_token = bool(get_static_token() or has_dynamic_token())
    if env_present:
        return has_token, 'env'
    if settings_present:
        return has_token, 'settings'
    return has_token, 'default'


def _resolve_admin_api_token_state() -> tuple[bool, ConfigSource]:
    env_present = bool(os.environ.get('ADMIN_API_TOKEN', '').strip())
    dynamic_present = bool(has_dynamic_token())
    has_token = bool(env_present or dynamic_present)
    if env_present:
        return has_token, 'env'
    if dynamic_present:
        return has_token, 'settings'
    return has_token, 'default'


def build_effective_config() -> dict[str, Any]:
    """Assemble an explicit allowlist of non-secret runtime configuration."""
    work_dir = str(settings.work_dir)
    max_concurrency = int(settings.max_concurrent_tasks)
    timeout_cap_sec = int(settings.task_timeout_seconds)
    timeout_cap_ms = timeout_cap_sec * 1000 if timeout_cap_sec > 0 else 0
    raw_sandbox = str(settings.task_sandbox or '').strip()
    sandbox_mode = raw_sandbox or 'none'
    pull_mode = bool(settings.executor_pull_mode)
    metrics_auth_mode = resolve_metrics_auth_mode()

    configured_urls = get_configured_admin_api_urls()
    active_admin_origin = sanitize_admin_api_origin(get_admin_api_base_url())
    admin_api_origin = active_admin_origin or None

    admin_origin_source, admin_urls_source = _resolve_admin_api_sources()
    has_executor_token, executor_token_source = _resolve_executor_token_state()
    has_admin_api_token, admin_api_token_source = _resolve_admin_api_token_state()

    work_dir_source = _source_for_str(
        'WORK_DIR',
        work_dir,
        str(_field_default('work_dir')),
    )
    max_concurrency_source = _source_for_int(
        'MAX_CONCURRENT_TASKS',
        max_concurrency,
        int(_field_default('max_concurrent_tasks')),
        clamp_min=1,
        clamp_max=MAX_RUNNING_EXECUTION_IDS,
    )
    timeout_cap_source = _source_for_int(
        'TASK_TIMEOUT_SECONDS',
        timeout_cap_sec,
        int(_field_default('task_timeout_seconds')),
    )
    sandbox_source = _source_for_str(
        'TASK_SANDBOX',
        raw_sandbox,
        str(_field_default('task_sandbox')),
        case_insensitive=True,
    )
    pull_mode_source = _source_for_bool(
        'EXECUTOR_PULL_MODE',
        pull_mode,
        bool(_field_default('executor_pull_mode')),
    )
    metrics_auth_source: ConfigSource = (
        'env' if os.environ.get('EXECUTOR_METRICS_AUTH', '').strip() else 'default'
    )
    retention_days = int(settings.disk_cleanup_ttl_days)
    retention_days_source = _source_for_int(
        'DISK_CLEANUP_TTL_DAYS',
        retention_days,
        int(_field_default('disk_cleanup_ttl_days')),
        clamp_min=1,
        clamp_max=DEAD_LETTER_TTL_MAX_DAYS,
    )

    return {
        'runtime': RUNTIME_LABEL,
        'executorVersion': EXECUTOR_VERSION,
        'protocolVersion': PROTOCOL_VERSION,
        'workDir': work_dir,
        'maxConcurrency': max_concurrency,
        'timeoutCapMs': timeout_cap_ms,
        'timeoutCapSec': timeout_cap_sec,
        'taskSandbox': sandbox_mode,
        'sandboxMode': sandbox_mode,
        'pullMode': pull_mode,
        'metricsAuthMode': metrics_auth_mode,
        'logLimits': {
            'retentionDays': retention_days,
            'flushMaxRounds': int(MAX_PUSH_ATTEMPTS),
            'flushTimeBudgetMs': _LOG_FLUSH_TIME_BUDGET_MS,
            'flushShutdownTimeoutMs': _LOG_FLUSH_SHUTDOWN_TIMEOUT_MS,
            'maxPageLines': _LOG_PAGE_MAX_LINES,
            'maxBufferedBytes': int(MAX_BUFFERED_BYTES),
        },
        'adminApiOrigin': admin_api_origin,
        'activeAdminApiOrigin': active_admin_origin,
        'configuredAdminApiUrlsCount': len(configured_urls),
        'hasExecutorToken': has_executor_token,
        'hasAdminApiToken': has_admin_api_token,
        'sources': {
            'workDir': work_dir_source,
            'maxConcurrency': max_concurrency_source,
            'timeoutCapMs': timeout_cap_source,
            'timeoutCapSec': timeout_cap_source,
            'taskSandbox': sandbox_source,
            'sandboxMode': sandbox_source,
            'pullMode': pull_mode_source,
            'metricsAuthMode': metrics_auth_source,
            'logLimits': {
                'retentionDays': retention_days_source,
                'flushMaxRounds': 'default',
                'flushTimeBudgetMs': 'default',
                'flushShutdownTimeoutMs': 'default',
            },
            'adminApiOrigin': admin_origin_source,
            'activeAdminApiOrigin': admin_origin_source,
            'configuredAdminApiUrlsCount': admin_urls_source,
            'hasExecutorToken': executor_token_source,
            'hasAdminApiToken': admin_api_token_source,
        },
        'timestamp': _iso_utc_from_ts(time.time()),
    }


@router.get('/config/effective', dependencies=[Depends(verify_token)])
async def get_effective_config(response: Response) -> dict[str, Any]:
    """Return explicit allowlisted, 100% secret-redacted effective runtime config."""
    response.headers['Cache-Control'] = 'no-store'
    return build_effective_config()


# ---------------------------------------------------------------------------
# 2. POST /api/gc-workdir — safe stale workdir & venv garbage collector
# ---------------------------------------------------------------------------


def _is_safe_child_name(name: str) -> bool:
    if not name or name in ('.', '..'):
        return False
    return '/' not in name and '\\' not in name and '\x00' not in name


def _is_strictly_contained_child(entry_path: Path, parent_resolved: Path) -> bool:
    """Confirm ``entry_path`` resolves strictly to a direct child of ``parent_resolved``."""
    try:
        resolved = entry_path.resolve()
    except (OSError, RuntimeError, ValueError):
        return False
    return (
        resolved != parent_resolved
        and resolved.parent == parent_resolved
        and resolved.is_relative_to(parent_resolved)
    )


def _read_json_file_nofollow(file_path: Path) -> dict[str, Any] | None:
    """Safely read a small regular JSON file without following symlinks."""
    try:
        st = os.lstat(file_path)
    except OSError:
        return None
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        return None
    if st.st_size <= 0 or st.st_size > _META_MAX_READ_BYTES:
        return None

    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    try:
        fd = os.open(file_path, flags)
    except OSError:
        return None
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode) or fst.st_size > _META_MAX_READ_BYTES:
            return None
        chunks: list[bytes] = []
        remaining = _META_MAX_READ_BYTES + 1
        while remaining > 0:
            chunk = os.read(fd, min(8192, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b''.join(chunks)
        if len(raw) > _META_MAX_READ_BYTES:
            return None
    except OSError:
        return None
    finally:
        os.close(fd)

    try:
        parsed = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _meta_indicates_active(meta: dict[str, Any] | None) -> bool:
    if not isinstance(meta, dict):
        return False
    status_val = meta.get('status')
    if not isinstance(status_val, str):
        return False
    return status_val.strip().lower() in _ACTIVE_META_STATUSES


def _extract_meta_task_ids(meta: dict[str, Any] | None) -> set[str]:
    out: set[str] = set()
    if not isinstance(meta, dict):
        return out
    for key in ('executionId', 'execution_id', 'taskId', 'task_id', 'taskKey', 'task_key'):
        val = meta.get(key)
        if isinstance(val, str) and val.strip():
            out.add(val.strip())
    return out


def _collect_live_active_names() -> tuple[set[str], set[str]] | None:
    """Return ``(exact_names, normalized_names)`` for all currently live tasks.

    Returns ``None`` (fail-closed signal) when the liveness provider raises.
    """
    exact: set[str] = set()
    try:
        live_entries = execute_module.list_live_execution_entries()
    except Exception:
        logger.exception('gc-workdir: failed to read live execution registry')
        return None
    for entry in live_entries:
        exec_id = getattr(entry, 'execution_id', None)
        if isinstance(exec_id, str) and exec_id:
            exact.add(exec_id)
        task_id = getattr(entry, 'task_id', None)
        if isinstance(task_id, str) and task_id:
            exact.add(task_id)

    provider_names = maintenance._live_workdir_names()
    if provider_names is None:
        return None
    for name in provider_names:
        if isinstance(name, str) and name:
            exact.add(name)

    normalized = {normalize_key_for_win32(n) for n in exact}
    return exact, normalized


def _collect_active_meta_ids(work_root: Path) -> set[str]:
    """Scan ``<work_dir>/meta/*.json`` (non-symlink) for executions with active status."""
    active_ids: set[str] = set()
    meta_dir = work_root / 'meta'
    try:
        st = os.lstat(meta_dir)
    except OSError:
        return active_ids
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        return active_ids
    if not _is_strictly_contained_child(meta_dir, work_root):
        return active_ids

    try:
        with os.scandir(meta_dir) as it:
            entries = list(it)
    except OSError:
        return active_ids

    for entry in entries:
        if not entry.name.endswith('.json'):
            continue
        meta_path = meta_dir / entry.name
        meta = _read_json_file_nofollow(meta_path)
        if _meta_indicates_active(meta):
            stem = entry.name[:-5]
            if stem:
                active_ids.add(stem)
            active_ids.update(_extract_meta_task_ids(meta))
    return active_ids


def _is_entry_meta_active(work_root: Path, entry_path: Path, entry_name: str) -> tuple[bool, set[str]]:
    """Check both ``<work_dir>/meta/<name>.json`` and ``<entry_path>/meta.json``."""
    extra_ids: set[str] = set()
    active = False

    meta_dir = work_root / 'meta'
    try:
        mst = os.lstat(meta_dir)
        meta_dir_ok = (
            not stat.S_ISLNK(mst.st_mode)
            and stat.S_ISDIR(mst.st_mode)
            and _is_strictly_contained_child(meta_dir, work_root)
        )
    except OSError:
        meta_dir_ok = False

    if meta_dir_ok:
        meta = _read_json_file_nofollow(meta_dir / f'{entry_name}.json')
        if _meta_indicates_active(meta):
            active = True
            extra_ids.update(_extract_meta_task_ids(meta))

    inline_meta = _read_json_file_nofollow(entry_path / 'meta.json')
    if _meta_indicates_active(inline_meta):
        active = True
        extra_ids.update(_extract_meta_task_ids(inline_meta))

    return active, extra_ids


def _is_name_active(name: str, active_exact: set[str], active_norm: set[str]) -> bool:
    return name in active_exact or normalize_key_for_win32(name) in active_norm


def _is_venv_active(venv_name: str, active_exact: set[str], active_norm: set[str]) -> bool:
    if _is_name_active(venv_name, active_exact, active_norm):
        return True
    match = _VERSIONED_VENV_SUFFIX_RE.fullmatch(venv_name)
    if match:
        base_task_id = match.group(1)
        if _is_name_active(base_task_id, active_exact, active_norm):
            return True
    return False


def _safe_dir_size_bytes(root_dir: Path) -> int:
    """Compute total regular-file bytes inside ``root_dir`` without following symlinks."""
    total = 0
    visited: set[tuple[int, int]] = set()
    try:
        root_st = os.lstat(root_dir)
    except OSError:
        return 0
    if stat.S_ISLNK(root_st.st_mode) or not stat.S_ISDIR(root_st.st_mode):
        return 0
    visited.add((root_st.st_dev, root_st.st_ino))

    stack: list[Path] = [root_dir]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            continue
                        st = entry.stat(follow_symlinks=False)
                        if stat.S_ISREG(st.st_mode):
                            total += max(0, int(st.st_size))
                        elif stat.S_ISDIR(st.st_mode):
                            ident = (st.st_dev, st.st_ino)
                            if ident not in visited:
                                visited.add(ident)
                                stack.append(Path(entry.path))
                    except OSError:
                        continue
        except OSError:
            continue
    return total


def _empty_gc_response(
    *,
    work_dir: str,
    dry_run: bool,
    max_age_hours: int | float,
    max_delete_count: int,
    now_ts: float,
    cutoff_ts: float,
) -> dict[str, Any]:
    return {
        'workDir': work_dir,
        'dryRun': dry_run,
        'maxAgeHours': max_age_hours,
        'maxDeleteCount': max_delete_count,
        'cutoffIso': _iso_utc_from_ts(cutoff_ts),
        'scannedCount': 0,
        'candidateCount': 0,
        'deletedCount': 0,
        'skippedActiveCount': 0,
        'skippedSymlinkCount': 0,
        'skippedProtectedCount': 0,
        'skippedTooNewCount': 0,
        'skippedPathEscapeCount': 0,
        'skippedErrorCount': 0,
        'reclaimableBytes': 0,
        'reclaimedBytes': 0,
        'truncated': False,
        'candidates': [],
        'timestamp': _iso_utc_from_ts(now_ts),
    }


def _run_gc_workdir(
    *,
    dry_run: bool,
    max_age_hours: int | float,
    max_delete_count: int,
    include_venvs: bool,
) -> dict[str, Any]:
    raw_work_dir = (settings.work_dir or '').strip()
    if (
        not raw_work_dir
        or '\x00' in raw_work_dir
        or _has_parent_traversal_segment(raw_work_dir)
    ):
        raise HTTPException(
            status_code=400,
            detail='workDir 路径不安全（为空、含 NUL 字节或包含 ".." 穿越片段）',
        )

    raw_root = Path(raw_work_dir).expanduser()
    lexical_abs = Path(os.path.abspath(str(raw_root)))
    if lexical_abs == lexical_abs.parent:
        raise HTTPException(
            status_code=400,
            detail='拒绝将文件系统根目录作为 workDir 执行清理',
        )

    now = time.time()
    cutoff_ts = now - (float(max_age_hours) * 3600.0)

    try:
        root_st = os.lstat(raw_root)
    except FileNotFoundError:
        return _empty_gc_response(
            work_dir=str(lexical_abs),
            dry_run=dry_run,
            max_age_hours=max_age_hours,
            max_delete_count=max_delete_count,
            now_ts=now,
            cutoff_ts=cutoff_ts,
        )
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f'无法访问 work_dir：{exc}')

    if stat.S_ISLNK(root_st.st_mode) or raw_root.is_symlink():
        raise HTTPException(status_code=400, detail='work_dir 不能是符号链接')
    if not stat.S_ISDIR(root_st.st_mode):
        raise HTTPException(status_code=400, detail='work_dir 不是有效目录')

    resolved_root = raw_root.resolve()
    if resolved_root == resolved_root.parent:
        raise HTTPException(
            status_code=400,
            detail='拒绝将文件系统根目录作为 workDir 执行清理',
        )
    root_dev_ino = (root_st.st_dev, root_st.st_ino)

    live_snapshot = _collect_live_active_names()
    if live_snapshot is None:
        raise HTTPException(
            status_code=503,
            detail='无法获取活跃执行列表，拒绝执行 work_dir 清理（fail-closed）',
        )
    active_exact, active_norm = live_snapshot

    # Merge any active IDs recorded in <work_dir>/meta/*.json
    meta_active_ids = _collect_active_meta_ids(resolved_root)
    if meta_active_ids:
        active_exact.update(meta_active_ids)
        active_norm.update(normalize_key_for_win32(n) for n in meta_active_ids)

    protected_names = set(maintenance._PROTECTED_WORKDIR_NAMES)
    protected_pool = maintenance._protected_interpreter_root()
    if protected_pool is not None:
        try:
            rel_pool = protected_pool.relative_to(resolved_root)
            if rel_pool.parts:
                protected_names.add(rel_pool.parts[0])
        except ValueError:
            pass

    scanned_count = 0
    skipped_active_count = 0
    skipped_symlink_count = 0
    skipped_protected_count = 0
    skipped_too_new_count = 0
    skipped_path_escape_count = 0
    skipped_error_count = 0
    candidates: list[_GcCandidate] = []

    try:
        with os.scandir(resolved_root) as it:
            top_entries = sorted(it, key=lambda e: e.name)
    except OSError:
        return _empty_gc_response(
            work_dir=str(resolved_root),
            dry_run=dry_run,
            max_age_hours=max_age_hours,
            max_delete_count=max_delete_count,
            now_ts=now,
            cutoff_ts=cutoff_ts,
        )

    # 1. Scan top-level task workdirs under work_dir
    for entry in top_entries:
        name = entry.name
        if name in protected_names:
            skipped_protected_count += 1
            continue
        if not _is_safe_child_name(name):
            skipped_path_escape_count += 1
            continue

        entry_path = resolved_root / name
        try:
            st = os.lstat(entry_path)
        except OSError:
            skipped_error_count += 1
            continue

        if stat.S_ISLNK(st.st_mode) or entry_path.is_symlink():
            scanned_count += 1
            skipped_symlink_count += 1
            continue

        if not stat.S_ISDIR(st.st_mode):
            continue

        scanned_count += 1

        if not _is_strictly_contained_child(entry_path, resolved_root):
            if entry_path.is_symlink():
                skipped_symlink_count += 1
            else:
                skipped_path_escape_count += 1
            continue

        meta_active, meta_extra_ids = _is_entry_meta_active(resolved_root, entry_path, name)
        if meta_extra_ids:
            active_exact.update(meta_extra_ids)
            active_norm.update(normalize_key_for_win32(n) for n in meta_extra_ids)

        if meta_active or _is_name_active(name, active_exact, active_norm):
            skipped_active_count += 1
            continue

        if st.st_mtime >= cutoff_ts:
            skipped_too_new_count += 1
            continue

        size_bytes = _safe_dir_size_bytes(entry_path)
        candidates.append(
            _GcCandidate(
                display_name=name,
                kind='workdir',
                path=entry_path,
                parent_resolved=resolved_root,
                mtime=st.st_mtime,
                size_bytes=size_bytes,
                st_dev=st.st_dev,
                st_ino=st.st_ino,
            )
        )

    # 2. Optionally scan orphaned stale .venvs/<task_id> directories
    if include_venvs:
        venvs_path = resolved_root / '.venvs'
        try:
            vst = os.lstat(venvs_path)
        except OSError:
            vst = None

        if vst is not None:
            if stat.S_ISLNK(vst.st_mode) or venvs_path.is_symlink():
                skipped_symlink_count += 1
            elif stat.S_ISDIR(vst.st_mode) and _is_strictly_contained_child(venvs_path, resolved_root):
                venvs_resolved = venvs_path.resolve()
                try:
                    with os.scandir(venvs_resolved) as it:
                        venv_entries = sorted(it, key=lambda e: e.name)
                except OSError:
                    venv_entries = []
                for ventry in venv_entries:
                    vname = ventry.name
                    if vname == '.uv-cache':
                        skipped_protected_count += 1
                        continue
                    if not _is_safe_child_name(vname):
                        skipped_path_escape_count += 1
                        continue
                    vpath = venvs_resolved / vname
                    try:
                        st = os.lstat(vpath)
                    except OSError:
                        skipped_error_count += 1
                        continue

                    if stat.S_ISLNK(st.st_mode) or vpath.is_symlink():
                        scanned_count += 1
                        skipped_symlink_count += 1
                        continue

                    if not stat.S_ISDIR(st.st_mode):
                        continue

                    scanned_count += 1

                    if not _is_strictly_contained_child(vpath, venvs_resolved):
                        if vpath.is_symlink():
                            skipped_symlink_count += 1
                        else:
                            skipped_path_escape_count += 1
                        continue

                    if _is_venv_active(vname, active_exact, active_norm):
                        skipped_active_count += 1
                        continue

                    if st.st_mtime >= cutoff_ts:
                        skipped_too_new_count += 1
                        continue

                    size_bytes = _safe_dir_size_bytes(vpath)
                    candidates.append(
                        _GcCandidate(
                            display_name=f'.venvs/{vname}',
                            kind='venv',
                            path=vpath,
                            parent_resolved=venvs_resolved,
                            mtime=st.st_mtime,
                            size_bytes=size_bytes,
                            st_dev=st.st_dev,
                            st_ino=st.st_ino,
                        )
                    )

    # Oldest candidates first for deterministic deletion under maxDeleteCount
    candidates.sort(key=lambda c: (c.mtime, c.display_name))

    candidate_count = len(candidates)
    truncated = candidate_count > max_delete_count
    reclaimable_bytes = sum(c.size_bytes for c in candidates)
    deleted_count = 0
    reclaimed_bytes = 0
    deleted_any_venv = False

    if not dry_run and candidates:
        # Confirm work_dir root inode has not been swapped mid-scan
        try:
            cur_root_st = os.lstat(raw_root)
            root_unchanged = (
                not stat.S_ISLNK(cur_root_st.st_mode)
                and stat.S_ISDIR(cur_root_st.st_mode)
                and (cur_root_st.st_dev, cur_root_st.st_ino) == root_dev_ino
            )
        except OSError:
            root_unchanged = False

        if not root_unchanged:
            skipped_error_count += 1
            logger.warning('gc-workdir aborted: work_dir root changed during scan')
        else:
            for cand in candidates[:max_delete_count]:
                # Re-verify live task state right before deletion (TOCTOU guard)
                fresh_live = _collect_live_active_names()
                if fresh_live is None:
                    skipped_error_count += 1
                    logger.warning('gc-workdir aborted deletion: liveness provider failed mid-run')
                    break
                fresh_exact, fresh_norm = fresh_live
                raw_name = cand.path.name
                if cand.kind == 'venv':
                    fresh_meta_ids = _collect_active_meta_ids(resolved_root)
                    if fresh_meta_ids:
                        fresh_exact.update(fresh_meta_ids)
                        fresh_norm.update(normalize_key_for_win32(n) for n in fresh_meta_ids)
                    now_active = _is_venv_active(raw_name, fresh_exact, fresh_norm)
                else:
                    meta_now_active, _ = _is_entry_meta_active(resolved_root, cand.path, raw_name)
                    now_active = meta_now_active or _is_name_active(raw_name, fresh_exact, fresh_norm)
                if now_active:
                    skipped_active_count += 1
                    continue

                # Re-verify lstat, inode identity, and strict containment
                try:
                    st_now = os.lstat(cand.path)
                except OSError:
                    skipped_error_count += 1
                    continue
                if stat.S_ISLNK(st_now.st_mode) or cand.path.is_symlink():
                    skipped_symlink_count += 1
                    continue
                if (
                    not stat.S_ISDIR(st_now.st_mode)
                    or (st_now.st_dev, st_now.st_ino) != (cand.st_dev, cand.st_ino)
                    or not _is_strictly_contained_child(cand.path, cand.parent_resolved)
                ):
                    skipped_path_escape_count += 1
                    continue

                try:
                    shutil.rmtree(cand.path, ignore_errors=False)
                except OSError as exc:
                    skipped_error_count += 1
                    logger.warning('gc-workdir failed to delete %s: %s', cand.display_name, exc)
                    continue

                cand.deleted = True
                deleted_count += 1
                reclaimed_bytes += cand.size_bytes
                if cand.kind == 'venv':
                    deleted_any_venv = True

            if deleted_any_venv:
                maintenance._invalidate_venv_deps_cache()

    return {
        'workDir': str(resolved_root),
        'dryRun': dry_run,
        'maxAgeHours': max_age_hours,
        'maxDeleteCount': max_delete_count,
        'cutoffIso': _iso_utc_from_ts(cutoff_ts),
        'scannedCount': scanned_count,
        'candidateCount': candidate_count,
        'deletedCount': deleted_count,
        'skippedActiveCount': skipped_active_count,
        'skippedSymlinkCount': skipped_symlink_count,
        'skippedProtectedCount': skipped_protected_count,
        'skippedTooNewCount': skipped_too_new_count,
        'skippedPathEscapeCount': skipped_path_escape_count,
        'skippedErrorCount': skipped_error_count,
        'reclaimableBytes': reclaimable_bytes,
        'reclaimedBytes': reclaimed_bytes,
        'truncated': truncated,
        'candidates': [
            {
                'name': c.display_name,
                'kind': c.kind,
                'bytes': c.size_bytes,
                'mtimeIso': _iso_utc_from_ts(c.mtime),
                'ageHours': round(max(0.0, (now - c.mtime) / 3600.0), 2),
                'sizeBytes': c.size_bytes,
                'deleted': c.deleted,
            }
            for c in candidates[:GC_MAX_DELETE_COUNT]
        ],
        'timestamp': _iso_utc_from_ts(now),
    }


def _reject_non_finite_json_constant(token: str) -> Any:
    raise ValueError(f'不允许非有限数字常量：{token}')


@router.post('/gc-workdir', dependencies=[Depends(verify_token)])
async def gc_workdir(
    request: Request,
    response: Response,
) -> dict[str, Any]:
    """Scan and optionally reclaim stale non-active task work directories."""
    raw_bytes = await request.body()
    if not raw_bytes or not raw_bytes.strip():
        req = GcWorkDirRequest()
    else:
        try:
            parsed_body = json.loads(
                raw_bytes.decode('utf-8'),
                parse_constant=_reject_non_finite_json_constant,
            )
        except (UnicodeDecodeError, ValueError) as exc:
            raise HTTPException(
                status_code=422,
                detail=f'无效的 JSON 请求体：{exc}',
            ) from exc
        if parsed_body is None:
            req = GcWorkDirRequest()
        elif not isinstance(parsed_body, dict):
            raise HTTPException(
                status_code=422,
                detail='请求体必须为 JSON 对象',
            )
        else:
            try:
                req = GcWorkDirRequest.model_validate(parsed_body)
            except ValidationError as exc:
                first_err = exc.errors()[0]
                raise HTTPException(
                    status_code=422,
                    detail=f'请求参数无效：{first_err.get("msg", "validation error")}',
                ) from exc

    dry_run = bool(req.dryRun)
    lock_acquired = False
    if not dry_run:
        lock_acquired = _destructive_gc_lock.acquire(blocking=False)
        if not lock_acquired:
            raise HTTPException(
                status_code=409,
                detail='已有破坏性 workDir GC 正在进行中，请稍后重试',
            )
    try:
        result = await asyncio.to_thread(
            _run_gc_workdir,
            dry_run=dry_run,
            max_age_hours=req.maxAgeHours,
            max_delete_count=int(req.maxDeleteCount),
            include_venvs=bool(req.includeVenvs),
        )
    finally:
        if lock_acquired:
            _destructive_gc_lock.release()
    response.headers['Cache-Control'] = 'no-store'
    return result
