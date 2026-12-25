"""C13: executor-python `/health/admin-status` 与 executor-node 同形同义。

对照实现：apps/executor-node/src/routes/health.ts 的 GET /health/admin-status
（字段名、类型、枚举、缺省值）与 heartbeat-state.ts 的 getAdminStatus 语义。
"""

import json
import re
import time
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest

import auth as auth_module
import main as main_module
from config import EXECUTOR_VERSION, PROTOCOL_VERSION
from routers import health as health_module


# 与 executor-node routes/health.ts 的 res.json({...}) 逐键一致（含顺序）。
NODE_ADMIN_STATUS_KEYS = [
    'registered',
    'registration',
    'heartbeatStatus',
    'lastHeartbeatTime',
    'adminApiReachable',
    'registrationConflict',
    'executorVersion',
    'protocolVersion',
    'uptimeSec',
    'timestamp',
]

# node 的 new Date().toISOString() 形状：毫秒精度 + Z 后缀。
NODE_ISO_RE = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$')


@pytest.fixture(autouse=True)
def _reset_admin_status_state():
    """隔离模块级结构化状态（对齐 node 的 resetAdminStatusForTest）。"""
    health_module.reset_admin_status_for_test()
    auth_module.reset_conflict_state_for_test()
    yield
    health_module.reset_admin_status_for_test()
    auth_module.reset_conflict_state_for_test()


def _get_admin_status(client) -> dict:
    resp = client.get('/health/admin-status')
    assert resp.status_code == 200
    return resp.json()


def test_field_set_matches_executor_node_exactly(client):
    body = _get_admin_status(client)
    assert list(body) == NODE_ADMIN_STATUS_KEYS
    assert set(body) == set(NODE_ADMIN_STATUS_KEYS)


def test_unregistered_defaults_to_unknown_and_never_offline(client):
    """启动早期/从未注册：registration/heartbeatStatus 是 unknown，不是 offline。"""
    body = _get_admin_status(client)
    assert body['registered'] is False
    assert body['registration'] == 'unknown'
    assert body['heartbeatStatus'] == 'unknown'
    assert body['lastHeartbeatTime'] is None
    assert body['adminApiReachable'] is None
    assert body['registrationConflict'] is False
    # 契约（node 注释）：unknown 不得被当作 offline。
    assert 'offline' not in json.dumps(body)


def test_registered_and_heartbeat_ok(client):
    health_module.record_registration(True)
    health_module.record_heartbeat(True)

    body = _get_admin_status(client)
    assert body['registered'] is True
    assert body['registration'] == 'registered'
    assert body['heartbeatStatus'] == 'ok'
    assert body['adminApiReachable'] is True
    assert body['registrationConflict'] is False
    assert NODE_ISO_RE.match(body['lastHeartbeatTime'])
    parsed = datetime.fromisoformat(body['lastHeartbeatTime'].replace('Z', '+00:00'))
    assert parsed.tzinfo is not None
    assert abs((datetime.now(timezone.utc) - parsed).total_seconds()) < 5


def test_heartbeat_failure_keeps_last_success_time(client):
    health_module.record_heartbeat(True)
    last_ok = health_module._last_heartbeat_time

    health_module.record_heartbeat(False)
    body = _get_admin_status(client)
    assert body['heartbeatStatus'] == 'failed'
    assert body['adminApiReachable'] is False
    # 与 node 一致：失败不清掉上次成功时间（用于判断「曾经通过、现在断了」）。
    assert body['lastHeartbeatTime'] == last_ok
    # 注册判定独立于心跳结果，不被心跳失败改写。
    assert body['registration'] == 'unknown'
    assert body['registered'] is False


def test_registration_failure_is_visible(client):
    health_module.record_registration(False)
    body = _get_admin_status(client)
    assert body['registered'] is False
    assert body['registration'] == 'failed'
    assert body['heartbeatStatus'] == 'unknown'


def test_registration_conflict_is_exposed_from_token_409_state(client):
    """auth.py 的 /token 409 冲突态与 /health/admin-status 同源可见。"""
    assert _get_admin_status(client)['registrationConflict'] is False

    auth_module._record_token_conflict()
    assert auth_module.is_registration_conflict_active() is True
    assert _get_admin_status(client)['registrationConflict'] is True

    auth_module._clear_token_conflict()
    assert _get_admin_status(client)['registrationConflict'] is False


@pytest.mark.parametrize('reachable', [True, False])
def test_admin_api_reachable_is_passed_through_without_probing(client, monkeypatch, reachable):
    monkeypatch.setattr(health_module, '_admin_api_reachable', reachable)
    probe = AsyncMock(side_effect=AssertionError('/health/admin-status 不得外呼 admin-api'))
    monkeypatch.setattr(health_module, '_check_admin_api', probe)

    body = _get_admin_status(client)
    assert body['adminApiReachable'] is reachable
    probe.assert_not_awaited()


def test_version_uptime_and_timestamp_field_types(client, monkeypatch):
    monkeypatch.setattr(health_module, '_PROCESS_START_MONOTONIC', time.monotonic() - 12.6)
    body = _get_admin_status(client)

    assert body['executorVersion'] == EXECUTOR_VERSION
    assert isinstance(body['executorVersion'], str) and body['executorVersion']
    assert body['protocolVersion'] == PROTOCOL_VERSION
    assert type(body['protocolVersion']) is int
    assert type(body['uptimeSec']) is int
    assert body['uptimeSec'] >= 12  # Math.round(12.6+) 的口径
    assert NODE_ISO_RE.match(body['timestamp'])
    parsed = datetime.fromisoformat(body['timestamp'].replace('Z', '+00:00'))
    assert abs((datetime.now(timezone.utc) - parsed).total_seconds()) < 5
    assert type(body['registered']) is bool
    assert type(body['registrationConflict']) is bool


@pytest.mark.asyncio
async def test_register_executor_success_writes_registered_state(monkeypatch):
    class _Response:
        status_code = 201
        text = ''

        def json(self):
            return {}

    client = AsyncMock()
    client.post = AsyncMock(return_value=_Response())
    monkeypatch.setattr(main_module, 'get_http_client', lambda: client)
    monkeypatch.setattr(main_module, '_register_payload', lambda: {})
    monkeypatch.setattr(main_module, '_register_succeeded', False)

    assert await main_module.register_executor() is True
    assert health_module._registration_status == 'registered'


@pytest.mark.asyncio
async def test_register_executor_rejection_writes_failed_state(monkeypatch):
    class _Response:
        status_code = 409
        text = 'address taken'

        def json(self):
            return {}

    client = AsyncMock()
    client.post = AsyncMock(return_value=_Response())
    monkeypatch.setattr(main_module, 'get_http_client', lambda: client)
    monkeypatch.setattr(main_module, '_register_payload', lambda: {})
    monkeypatch.setattr(main_module, '_register_succeeded', False)

    assert await main_module.register_executor() is False
    assert health_module._registration_status == 'failed'


@pytest.mark.asyncio
async def test_register_executor_transport_error_writes_failed_state(monkeypatch):
    client = AsyncMock()
    client.post = AsyncMock(side_effect=ConnectionError('admin unreachable'))
    monkeypatch.setattr(main_module, 'get_http_client', lambda: client)
    monkeypatch.setattr(main_module, '_register_payload', lambda: {})
    monkeypatch.setattr(main_module, '_register_succeeded', False)

    assert await main_module.register_executor() is False
    assert health_module._registration_status == 'failed'
