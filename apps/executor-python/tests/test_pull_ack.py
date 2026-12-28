"""Tests for pull claim acknowledgement (POST /api/executors/pull/ack) parity."""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

import pull_ack
import routers.execute as execute_module
import scheduler as scheduler_module


@pytest.fixture(autouse=True)
def _reset_pull_ack():
    pull_ack.reset_pull_ack_state_for_test()
    yield
    pull_ack.reset_pull_ack_state_for_test()


def _resp(status: int, json_body=None, text: str = '') -> MagicMock:
    r = MagicMock()
    r.status_code = status
    r.text = text
    r.json = MagicMock(return_value=json_body if json_body is not None else {})
    return r


@pytest.mark.asyncio
async def test_send_pull_claim_ack_success_and_dedup(monkeypatch):
    calls: list[dict] = []

    async def fake_heal(client, method, url, *, token=None, json=None, timeout=None, **kw):
        calls.append({'method': method, 'url': url, 'token': token, 'json': json, 'timeout': timeout})
        if len(calls) == 1:
            return _resp(200, {'code': 0, 'data': {'changed': True}})
        return _resp(200, {'code': 0, 'data': {'changed': False}})

    monkeypatch.setattr(pull_ack, 'request_with_self_heal', fake_heal)
    monkeypatch.setattr(pull_ack, 'get_current_token', AsyncMock(return_value='dyn-tok'))
    monkeypatch.setattr(pull_ack, 'get_device_fingerprint', lambda: 'fp-123')
    monkeypatch.setattr(pull_ack, 'get_executor_instance_id', lambda: 'exec-inst-1')
    monkeypatch.setattr(pull_ack.settings, 'executor_address', '127.0.0.1:8001')
    monkeypatch.setattr(pull_ack.settings, 'executor_address_public', 'pub.exec:8001')
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())

    # 1) First claim for (exec-1, attemptSeq=1) -> sent + changed
    outcome1 = await pull_ack.send_pull_claim_ack('exec-1', 1, claimed_at=1700000000000)
    assert outcome1 == 'sent'
    assert len(calls) == 1
    assert calls[0]['url'].endswith('/api/executors/pull/ack')
    assert calls[0]['json'] == {
        'address': 'pub.exec:8001',
        'executionId': 'exec-1',
        'attemptSeq': 1,
        'claimedAt': 1700000000000,
        'deviceFingerprint': 'fp-123',
        'executorId': 'exec-inst-1',
    }

    # 2) Same (exec-1, attemptSeq=1) -> duplicate, no second HTTP request
    outcome2 = await pull_ack.send_pull_claim_ack('exec-1', 1)
    assert outcome2 == 'duplicate'
    assert len(calls) == 1

    # 3) Incremented attemptSeq=2 -> new generation, sent + idempotent
    outcome3 = await pull_ack.send_pull_claim_ack('exec-1', 2)
    assert outcome3 == 'sent'
    assert len(calls) == 2

    stats = pull_ack.get_pull_ack_stats()
    assert stats['sent'] == 2
    assert stats['changed'] == 1
    assert stats['idempotent'] == 1
    assert stats['duplicate'] == 1


@pytest.mark.asyncio
async def test_send_pull_claim_ack_bounded_fifo_eviction(monkeypatch):
    monkeypatch.setattr(pull_ack, 'MAX_TRACKED_CLAIMS', 2)
    monkeypatch.setattr(
        pull_ack, 'request_with_self_heal',
        AsyncMock(return_value=_resp(200, {'changed': True})),
    )
    monkeypatch.setattr(pull_ack, 'get_current_token', AsyncMock(return_value='tok'))
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())

    assert await pull_ack.send_pull_claim_ack('e1', 1) == 'sent'
    assert await pull_ack.send_pull_claim_ack('e2', 1) == 'sent'
    assert await pull_ack.send_pull_claim_ack('e3', 1) == 'sent'  # evicts e1#1
    assert await pull_ack.send_pull_claim_ack('e2', 1) == 'duplicate'
    assert await pull_ack.send_pull_claim_ack('e1', 1) == 'sent'  # re-accepted after FIFO eviction


@pytest.mark.asyncio
async def test_send_pull_claim_ack_handles_skipped_409_404_and_network_errors(
    monkeypatch, caplog
):
    monkeypatch.setattr(pull_ack, 'get_current_token', AsyncMock(return_value='tok'))
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())

    # Skipped: invalid executionId / missing attemptSeq (warned only once)
    assert await pull_ack.send_pull_claim_ack('', 1) == 'skipped'
    assert await pull_ack.send_pull_claim_ack('e-noseq-1', None) == 'skipped'
    assert await pull_ack.send_pull_claim_ack('e-noseq-2', True) == 'skipped'
    missing_warns = [r for r in caplog.records if 'carries no attemptSeq' in r.message]
    assert len(missing_warns) == 1

    # 409 conflict
    monkeypatch.setattr(
        pull_ack, 'request_with_self_heal',
        AsyncMock(return_value=_resp(409, text='stale generation')),
    )
    assert await pull_ack.send_pull_claim_ack('e-409', 1) == 'failed'

    # 404 notFound
    monkeypatch.setattr(
        pull_ack, 'request_with_self_heal',
        AsyncMock(return_value=_resp(404, text='missing row')),
    )
    assert await pull_ack.send_pull_claim_ack('e-404', 1) == 'failed'

    # 500 server error
    monkeypatch.setattr(
        pull_ack, 'request_with_self_heal',
        AsyncMock(return_value=_resp(500, text='boom')),
    )
    assert await pull_ack.send_pull_claim_ack('e-500', 1) == 'failed'

    # Transport exception -> never raises
    monkeypatch.setattr(
        pull_ack, 'request_with_self_heal',
        AsyncMock(side_effect=httpx.ConnectError('refused')),
    )
    assert await pull_ack.send_pull_claim_ack('e-net', 1) == 'failed'

    stats = pull_ack.get_pull_ack_stats()
    assert stats['skipped'] == 3
    assert stats['conflict'] == 1
    assert stats['notFound'] == 1
    assert stats['failed'] == 2


@pytest.mark.asyncio
async def test_scheduler_pull_once_schedules_pull_ack_after_accept(monkeypatch):
    saved_running = scheduler_module.running_count
    saved_reserved = scheduler_module._pull_reserved_slots
    scheduler_module.running_count = 0
    scheduler_module._pull_reserved_slots = 0
    scheduler_module.reset_pull_dedup_state_for_test()
    try:
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 2)
        monkeypatch.setattr(
            scheduler_module, 'get_current_token', AsyncMock(return_value='tok')
        )
        fake_resp = httpx.Response(
            200,
            json={
                'code': 0,
                'data': {
                    'task': {
                        'executionId': 'exec-ack-1',
                        'attemptSeq': 3,
                        'task': {'id': 't1', 'runtime': 'python', 'entrypoint': 'main.py'},
                    }
                },
            },
            request=httpx.Request('POST', 'http://admin.test/api/executors/pull'),
        )
        monkeypatch.setattr(
            scheduler_module, 'request_with_self_heal', AsyncMock(return_value=fake_resp)
        )
        monkeypatch.setattr(scheduler_module, 'run_control_commands', AsyncMock())
        monkeypatch.setattr(scheduler_module, 'maybe_pull_config', lambda _v: None)
        monkeypatch.setattr(
            execute_module, 'accept_execution', lambda *a, **kw: {'status': 'accepted'}
        )

        ack_calls: list[dict] = []

        async def fake_ack_heal(client, method, url, *, json=None, **kw):
            ack_calls.append({'url': url, 'json': json})
            return _resp(200, {'changed': True})

        monkeypatch.setattr(pull_ack, 'request_with_self_heal', fake_ack_heal)
        monkeypatch.setattr(pull_ack, 'get_current_token', AsyncMock(return_value='tok'))
        monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())

        outcome = await scheduler_module._pull_once()
        assert outcome == scheduler_module._PULL_OUTCOME_CLAIMED

        await pull_ack.wait_for_pull_acks()
        assert len(ack_calls) == 1
        assert ack_calls[0]['url'].endswith('/api/executors/pull/ack')
        assert ack_calls[0]['json']['executionId'] == 'exec-ack-1'
        assert ack_calls[0]['json']['attemptSeq'] == 3
    finally:
        scheduler_module.running_count = saved_running
        scheduler_module._pull_reserved_slots = saved_reserved
        scheduler_module.reset_pull_dedup_state_for_test()


@pytest.mark.asyncio
async def test_cancel_pending_pull_acks_cancels_inflight(monkeypatch):
    gate = asyncio.Event()

    async def slow_heal(*_a, **_kw):
        await gate.wait()
        return _resp(200)

    monkeypatch.setattr(pull_ack, 'request_with_self_heal', slow_heal)
    monkeypatch.setattr(pull_ack, 'get_current_token', AsyncMock(return_value='tok'))
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())

    task = pull_ack.schedule_pull_claim_ack('exec-cancel', 1)
    assert task is not None
    await asyncio.sleep(0)
    await pull_ack.cancel_pending_pull_acks()
    assert task.cancelled() or task.done()
    assert not pull_ack._inflight
