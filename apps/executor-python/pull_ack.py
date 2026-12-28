"""Pull claim acknowledgement (``POST /api/executors/pull/ack``) — executor-python parity.

Mirrors ``apps/executor-node/src/pull-ack.ts``:
  1. **Fire-and-forget, never affects execution**: network failures, 404/409,
     invalid payloads, or internal errors only warn and update counters — never
     raise to the caller and never block the pull loop.
  2. **At-most-once per (executionId, attemptSeq) per process**: bounded FIFO
     dedup set (``MAX_TRACKED_CLAIMS = 1024``). Incrementing ``attemptSeq`` on
     admin re-dispatch forms a new key and is acknowledged again.
  3. **Authoritative admin**: 404/409 responses are counted and logged without
     local compensation; admin-api owns ``task_executions`` state transitions.
"""
from __future__ import annotations

import asyncio
import logging
import time
from collections import OrderedDict
from typing import Any

from admin_api import build_admin_api_url
from auth import _unwrap_envelope, get_current_token, request_with_self_heal
from config import settings
from device_identity import get_device_fingerprint
from executor_instance_id import get_executor_instance_id

logger = logging.getLogger(__name__)

PULL_ACK_PATH = '/executors/pull/ack'
PULL_ACK_TIMEOUT_SECONDS = 10.0
MAX_TRACKED_CLAIMS = 1024

_stats: dict[str, int] = {
    'sent': 0,
    'changed': 0,
    'idempotent': 0,
    'conflict': 0,
    'notFound': 0,
    'failed': 0,
    'skipped': 0,
    'duplicate': 0,
}

_acked_claims: OrderedDict[str, None] = OrderedDict()
_warned_missing_attempt_seq: bool = False
_inflight: set[asyncio.Task] = set()


def get_pull_ack_stats() -> dict[str, int]:
    """Return a copy of the pull-ack observability counters."""
    return dict(_stats)


def reset_pull_ack_state_for_test() -> None:
    """Reset module-level dedup set, counters, and one-shot warning state."""
    global _warned_missing_attempt_seq
    for key in _stats:
        _stats[key] = 0
    _acked_claims.clear()
    _warned_missing_attempt_seq = False


def _claim_key(execution_id: str, attempt_seq: int) -> str:
    return f'{execution_id}#{attempt_seq}'


def _mark_claim(key: str) -> bool:
    """Record a claim key in the bounded FIFO set. Returns False if duplicate."""
    if key in _acked_claims:
        return False
    _acked_claims[key] = None
    while len(_acked_claims) > MAX_TRACKED_CLAIMS:
        _acked_claims.popitem(last=False)
    return True


def _normalize_inputs(
    execution_id: Any, attempt_seq: Any
) -> tuple[str | None, int | None]:
    eid = execution_id.strip() if isinstance(execution_id, str) else ''
    if not eid:
        return None, None
    if (
        isinstance(attempt_seq, int)
        and not isinstance(attempt_seq, bool)
        and attempt_seq >= 1
    ):
        return eid, attempt_seq
    return eid, None


def _record_missing_attempt_seq(execution_id: str) -> None:
    global _warned_missing_attempt_seq
    _stats['skipped'] += 1
    if not _warned_missing_attempt_seq:
        _warned_missing_attempt_seq = True
        logger.warning(
            '[pull-ack] Execution %s carries no attemptSeq — pull claim ack stays off '
            '(admin predates the attemptSeq field; stale sweep falls back to the '
            'single-tier judgement)',
            execution_id,
        )


async def send_pull_claim_ack(
    execution_id: Any,
    attempt_seq: Any,
    claimed_at: int | None = None,
) -> str:
    """Send ``POST /api/executors/pull/ack`` once per (executionId, attemptSeq).

    Returns one of ``'sent'``, ``'duplicate'``, ``'skipped'``, ``'failed'``.
    Never raises normal exceptions.
    """
    try:
        eid, seq = _normalize_inputs(execution_id, attempt_seq)
        if eid is None:
            _stats['skipped'] += 1
            return 'skipped'
        if seq is None:
            _record_missing_attempt_seq(eid)
            return 'skipped'

        key = _claim_key(eid, seq)
        if not _mark_claim(key):
            _stats['duplicate'] += 1
            return 'duplicate'

        address = (
            getattr(settings, 'executor_address_public', '')
            or getattr(settings, 'executor_address', '')
            or ''
        ).strip()
        fingerprint = get_device_fingerprint()
        reported_executor_id = get_executor_instance_id()
        ts = (
            claimed_at
            if (
                isinstance(claimed_at, int)
                and not isinstance(claimed_at, bool)
                and claimed_at >= 0
            )
            else int(time.time() * 1000)
        )

        body: dict[str, Any] = {
            'address': address,
            'executionId': eid,
            'attemptSeq': seq,
            'claimedAt': ts,
        }
        if fingerprint:
            body['deviceFingerprint'] = fingerprint
        if reported_executor_id:
            body['executorId'] = reported_executor_id

        from scheduler import get_http_client

        token = await get_current_token()
        resp = await request_with_self_heal(
            get_http_client(),
            'post',
            build_admin_api_url(PULL_ACK_PATH),
            token=token,
            json=body,
            timeout=PULL_ACK_TIMEOUT_SECONDS,
        )

        status_code = getattr(resp, 'status_code', None)
        if isinstance(status_code, int) and 200 <= status_code < 300:
            _stats['sent'] += 1
            try:
                raw_payload = resp.json()
            except Exception:  # noqa: BLE001
                raw_payload = None
            payload = _unwrap_envelope(raw_payload)
            if isinstance(payload, dict):
                if payload.get('changed') is True:
                    _stats['changed'] += 1
                elif payload.get('changed') is False:
                    _stats['idempotent'] += 1
            return 'sent'

        detail = getattr(resp, 'text', '') or ''
        if status_code == 409:
            _stats['conflict'] += 1
            logger.warning(
                '[pull-ack] Claim ack rejected (409) for execution %s attemptSeq=%s: %s',
                eid, seq, detail,
            )
        elif status_code == 404:
            _stats['notFound'] += 1
            logger.warning(
                '[pull-ack] Claim ack rejected (404, execution row missing) for %s: %s',
                eid, detail,
            )
        else:
            _stats['failed'] += 1
            logger.warning(
                '[pull-ack] Claim ack failed for execution %s attemptSeq=%s%s: %s',
                eid,
                seq,
                f' (HTTP {status_code})' if status_code is not None else '',
                detail,
            )
        return 'failed'
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - fire-and-forget contract
        _stats['failed'] += 1
        logger.warning(
            '[pull-ack] Claim ack failed for execution %s attemptSeq=%s: %s',
            execution_id, attempt_seq, exc,
        )
        return 'failed'


def schedule_pull_claim_ack(
    execution_id: Any,
    attempt_seq: Any,
    claimed_at: int | None = None,
) -> asyncio.Task | None:
    """Fire-and-forget entrypoint called right after ``accept_execution`` in pull mode.

    Fast-paths invalid/missing ``attemptSeq`` and already-acked claims without
    spawning a background task, and keeps strong references to in-flight tasks
    until completion.
    """
    eid, seq = _normalize_inputs(execution_id, attempt_seq)
    if eid is None:
        _stats['skipped'] += 1
        return None
    if seq is None:
        _record_missing_attempt_seq(eid)
        return None
    if _claim_key(eid, seq) in _acked_claims:
        _stats['duplicate'] += 1
        return None

    ts = (
        claimed_at
        if (
            isinstance(claimed_at, int)
            and not isinstance(claimed_at, bool)
            and claimed_at >= 0
        )
        else int(time.time() * 1000)
    )
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    task = loop.create_task(send_pull_claim_ack(eid, seq, ts))
    _inflight.add(task)
    task.add_done_callback(_inflight.discard)
    return task


async def wait_for_pull_acks() -> None:
    """Await all currently in-flight pull ack tasks (tests / diagnostics)."""
    if _inflight:
        await asyncio.gather(*list(_inflight), return_exceptions=True)


async def cancel_pending_pull_acks() -> None:
    """Cancel and drain any still-in-flight pull ack tasks on shutdown."""
    if not _inflight:
        return
    pending = list(_inflight)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
