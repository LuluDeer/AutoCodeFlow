import json
import pathlib
from unittest.mock import AsyncMock

import pytest

from config import settings
from routers import health as health_module


def test_health_returns_200(client, monkeypatch):
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))

    response = client.get('/health')
    assert response.status_code == 200


def test_health_contains_status_field(client, monkeypatch):
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))

    response = client.get('/health')
    body = response.json()
    assert 'status' in body


def test_health_token_uses_shared_token_before_legacy_secret(monkeypatch):
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'shared-token')
    monkeypatch.setenv('EXECUTOR_SECRET', 'legacy-secret')

    assert health_module._get_health_token() == 'shared-token'


@pytest.mark.asyncio
async def test_check_admin_api_uses_public_health_endpoint(monkeypatch):
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')

    calls = []

    class FakeClient:
        def __init__(self, *args, **kwargs):
            self.timeout = kwargs.get('timeout')

        async def get(self, url, **kwargs):
            calls.append((url, kwargs))

            class Response:
                status_code = 200

            return Response()

    # 网络性能审计（2026-09-18）：_check_admin_api 改用 scheduler 共享连接池
    # （O-24），不再直接用 httpx.AsyncClient——mock 目标同步迁移。
    import scheduler

    monkeypatch.setattr(scheduler, 'get_http_client', lambda: FakeClient())

    assert await health_module._check_admin_api() is True
    assert calls == [('http://admin.local/api/health', {'timeout': 5})]


@pytest.mark.asyncio
async def test_readiness_failure_reports_normalized_admin_url(monkeypatch):
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin.local/api/')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=False))

    # A3: 不再抛 HTTPException——它会把载荷包进 {"detail": {...}}，与 executor-node
    # 的扁平载荷、以及契约「payload 外不得再包一层自定义键」冲突。改为直接返回
    # JSONResponse，状态码与形状三端一致。
    resp = await health_module.readiness()

    assert resp.status_code == 503
    assert json.loads(resp.body) == {
        'status': 'not_ready',
        'reason': 'admin-api 不可达',
        'adminApiUrl': 'http://admin.local/api',
    }


# ---------------------------------------------------------------------------
# E-20（DEEP_REVIEW 0ef3bbe）：就绪探针规范路径 /health/ready——与 admin-api
# /api/health/ready、executor-node /health/ready 全链路对齐；python 旧路径
# /health/readiness 保留为 deprecated alias。
# ---------------------------------------------------------------------------


def test_readiness_canonical_path_ready(client, monkeypatch):
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    # 资源维度与宿主负载解耦（高负载 CI 机上 psutil 可能 ≥90% 造成假 503）；
    # 资源判定本身的契约由下方 A3-C schema 用例独立覆盖。
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    resp = client.get('/health/ready')

    assert resp.status_code == 200
    body = resp.json()
    assert body['status'] == 'ready'
    assert body['adminApiReachable'] is True


def test_readiness_canonical_path_not_ready_when_admin_unreachable(client, monkeypatch):
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=False))

    resp = client.get('/health/ready')

    # A3: 载荷扁平（不再包在 'detail' 里），status 值域统一为 not_ready。
    assert resp.status_code == 503
    body = resp.json()
    assert body['status'] == 'not_ready'
    assert body['reason'] == 'admin-api 不可达'


# ---------------------------------------------------------------------------
# A3（executor-protocol）：三方共享契约的 python 侧断言在
# tests/test_executor_protocol_contract.py——三端加载同一份 protocol.json。
# ---------------------------------------------------------------------------


@pytest.mark.parametrize('path', ['/health/ready', '/health/readiness'])
def test_readiness_alias_paths_agree(client, monkeypatch, path):
    """两个路径必须给出同一结论（alias 只是兼容入口，语义不得漂移）。"""
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    # 资源维度与宿主负载解耦（高负载 CI 机假 503），资源契约见 A3-C schema 用例。
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    resp = client.get(path)

    assert resp.status_code == 200
    assert resp.json()['status'] == 'ready'


def test_readiness_alias_still_404_free(client, monkeypatch):
    """存量运维探针打 /health/readiness 时不得 404（一个版本内兼容）。"""
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    # 资源维度与宿主负载解耦（高负载 CI 机假 503），资源契约见 A3-C schema 用例。
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    assert client.get('/health/readiness').status_code == 200


# ---------------------------------------------------------------------------
# E-42（DEEP_REVIEW 0ef3bbe）③：/health 的 token 口径——静态 bootstrap token
# 与动态（/token 下发）token 必须分别可见，否则动态链路坏掉时探针仍报
# tokenValid=true，运维无从发现 token 轮换/自愈故障。
# ---------------------------------------------------------------------------


def test_health_exposes_static_and_dynamic_token_state(client, monkeypatch):
    import auth as auth_module

    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'static-secret')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(auth_module, '_dynamic_token', 'dynamic-secret')

    body = client.get('/health').json()

    assert body['tokenValid'] is True
    assert body['tokenConfigured'] is True
    assert body['dynamicTokenActive'] is True


def test_health_reports_dynamic_token_missing_when_only_static_exists(client, monkeypatch):
    import auth as auth_module

    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'static-secret')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    body = client.get('/health').json()

    # 静态配了、动态没下来 —— 旧探针只有 tokenValid=true，看不出这个区别
    assert body['tokenValid'] is True
    assert body['dynamicTokenActive'] is False


def test_health_reports_no_token_at_all(client, monkeypatch):
    import auth as auth_module

    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(auth_module, '_dynamic_token', None)

    body = client.get('/health').json()

    assert body['tokenValid'] is False
    assert body['dynamicTokenActive'] is False


# ---------------------------------------------------------------------------
# A3-C（DEEP_REVIEW 0ef3bbe §七 残差收口）：/health/ready 出参必经生成的
# HealthReadyResponse——status 值域/形状漂移（如退回旧值 'unready'）立即红。
# ---------------------------------------------------------------------------


def test_ready_body_conforms_to_generated_schema(client, monkeypatch):
    from generated.protocol_schemas import HealthReadyResponse as ProtocolReady
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    resp = client.get('/health/ready')
    assert resp.status_code == 200
    ProtocolReady.model_validate(resp.json())  # 不抛即契约一致


def test_not_ready_body_conforms_to_generated_schema(client, monkeypatch):
    from generated.protocol_schemas import HealthReadyResponse as ProtocolReady
    monkeypatch.setattr(settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=False))

    resp = client.get('/health/ready')
    assert resp.status_code == 503
    ProtocolReady.model_validate(resp.json())  # 不抛即契约一致


# ---------------------------------------------------------------------------
# R67-C4/C5（Wave31）：/health 与 /health/admin-status 进协议（出站自校验）
# + /health/live 补口（探针路径两端对称）
# ---------------------------------------------------------------------------


def test_health_reports_canonical_status_and_cpu_usage_keys(client, monkeypatch):
    """D-1/D-2 漂移收口：/health 的键名与状态枚举与 executor-node 对齐。

    此前 python 用 `cpu`/`mem` 且 `status` 恒为字面量 `'ok'`，node 用
    `cpuUsage`/`memUsage` 且 `status ∈ {healthy, degraded}`——同一个端点两套键，
    任何统一渲染都要为 python 写第二套分支（C2/C3 正是卡在这里）。
    """
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))

    body = client.get('/health').json()

    assert body['status'] == 'healthy'
    assert isinstance(body['cpuUsage'], (int, float))
    assert isinstance(body['memUsage'], (int, float))


def test_health_keeps_legacy_cpu_mem_aliases_for_one_release(client, monkeypatch):
    """D-1：旧键 `cpu`/`mem` 保留一版（同值），下一版删除——不许静默消失。"""
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))

    body = client.get('/health').json()

    assert body['cpu'] == body['cpuUsage']
    assert body['mem'] == body['memUsage']


def test_health_body_conforms_to_generated_schema(client, monkeypatch):
    """C4：出参必经**生成的** HealthStatus（形状/枚举漂移立刻红）。"""
    from generated.protocol_schemas import HealthStatus as ProtocolHealthStatus

    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))

    resp = client.get('/health')
    assert resp.status_code == 200
    ProtocolHealthStatus.model_validate(resp.json())  # 不抛即契约一致


def test_health_selfcheck_rejects_legacy_ok_status():
    """C4 反证有牙：旧值 'ok' 必须被生成 schema 拒（否则 D-2 永远修不完）。"""
    from pydantic import ValidationError

    from generated.protocol_schemas import HealthStatus as ProtocolHealthStatus

    with pytest.raises(ValidationError):
        ProtocolHealthStatus.model_validate({
            'status': 'ok',
            'appName': 'x',
            'address': 'y',
            'cpuUsage': 1.0,
            'memUsage': 2.0,
            'adminApiReachable': True,
            'tokenValid': True,
            'lastHeartbeat': None,
        })


def test_admin_status_body_conforms_to_generated_schema(client):
    """C4：admin-status 的手写 AdminStatusResponse 已换成生成物 `AdminStatus`。

    这是桌面在线/离线判定的唯一结构化判据，此前只有本模块手写的 pydantic 模型
    兜底——手写模型与 generated 各存一份，正是「注释里的 parity」。
    """
    from generated.protocol_schemas import AdminStatus as ProtocolAdminStatus

    resp = client.get('/health/admin-status')
    assert resp.status_code == 200
    ProtocolAdminStatus.model_validate(resp.json())  # 不抛即契约一致
    assert set(resp.json().keys()) == {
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
    }


def test_live_probe_returns_200_plain_ok(client):
    """C5：python 此前**没有** /health/live（node 有）——同一套探针宿主管两种
    执行器时，liveness 路径在 python 上 404，而多数探针把 404 读成「路径错」
    直接判死。语义与 node 逐字一致：恒 200 + 文本 'OK'。"""
    resp = client.get('/health/live')

    assert resp.status_code == 200
    assert resp.text == 'OK'


def test_readiness_alias_still_serves_for_deprecated_path(client, monkeypatch):
    """C5：/health/readiness 的 deprecated alias 仍在（存量容器探针不致 404）。"""
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    assert client.get('/health/readiness').status_code == 200


def test_probe_paths_mirror_executor_node():
    """C5 两端对称的**静态**对拍：node 侧必须也有 /health/live 与 /health/readiness。

    只断言 python 自己有 /health/live 不够——本条的缺陷形态正是「一端有一端没有」，
    故同一条用例里同时读 node 的 routes/health.ts。
    """
    node_health = (
        pathlib.Path(__file__).parents[2]
        / 'executor-node'
        / 'src'
        / 'routes'
        / 'health.ts'
    )
    source = node_health.read_text(encoding='utf-8')

    assert "healthRouter.get('/health/live'" in source
    # 本轮补的 alias（与 /health/ready 同一个 handler）
    assert "healthRouter.get('/health/readiness'" in source


def test_readiness_returns_503_when_shutting_down(client, monkeypatch):
    """停机排水期间 /health/ready 必须优先返回 503 not_ready，不再继续接流。"""
    check_mock = AsyncMock(return_value=True)
    monkeypatch.setattr(health_module, '_is_shutting_down', lambda: True)
    monkeypatch.setattr(health_module, '_check_admin_api', check_mock)
    monkeypatch.setattr(health_module, '_resources_ok', lambda: (True, None))

    resp = client.get('/health/ready')

    assert resp.status_code == 503
    assert resp.json() == {
        'status': 'not_ready',
        'reason': 'executor is shutting down',
    }
    check_mock.assert_not_awaited()


@pytest.mark.asyncio
async def test_readiness_failure_scrubs_admin_url_userinfo(monkeypatch):
    """adminApiUrl 含 user:pass@ 时，单地址校验 fail-closed 拒收，且 _scrub_url_userinfo 纵深剥离凭据段。"""
    monkeypatch.setattr(
        settings, 'admin_api_url', 'https://deploy-user:s3cr3t@admin.local:3105/api/',
    )
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')
    monkeypatch.setattr(health_module, '_is_shutting_down', lambda: False)
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=False))

    # (a) Fail-closed: is_safe_single_admin_url rejects embedded userinfo, so get_admin_api_base_url() returns ''
    resp_fail_closed = await health_module.readiness()
    assert resp_fail_closed.status_code == 503
    payload_fail_closed = json.loads(resp_fail_closed.body)
    assert payload_fail_closed['adminApiUrl'] == ''
    assert 's3cr3t' not in payload_fail_closed['adminApiUrl']
    assert 'deploy-user' not in payload_fail_closed['adminApiUrl']

    # (b) Defense-in-depth: even if get_admin_api_base_url surfaces userinfo, _scrub_url_userinfo strips it
    monkeypatch.setattr(
        health_module,
        'get_admin_api_base_url',
        lambda: 'https://deploy-user:s3cr3t@admin.local:3105/api',
    )
    resp_scrubbed = await health_module.readiness()
    assert resp_scrubbed.status_code == 503
    payload_scrubbed = json.loads(resp_scrubbed.body)
    assert payload_scrubbed['adminApiUrl'] == 'https://admin.local:3105/api'
    assert 's3cr3t' not in payload_scrubbed['adminApiUrl']
    assert 'deploy-user' not in payload_scrubbed['adminApiUrl']


def test_health_token_delegates_to_auth_static_token_including_dotenv(monkeypatch):
    """_get_health_token 委托 auth.get_static_token，.env 中的 settings 令牌也能被 /health 正确上报。"""
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', 'dotenv-shared-token')
    monkeypatch.setattr(settings, 'executor_secret', '')

    assert health_module._get_health_token() == 'dotenv-shared-token'
