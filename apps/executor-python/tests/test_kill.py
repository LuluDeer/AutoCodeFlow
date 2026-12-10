"""Tests for E4 (execution kill endpoint) and E5 (shutdown process-tree kill).

CONSISTENCY round port of executor-node 改动1 + main.ts
killRunningTaskProcesses:

- POST /api/executions/{executionId}/kill — admin's killExecution previously
  only flipped the DB row; the task kept running on the executor. Contract
  (task.service.ts notifyExecutorKill): POST api/executions/:id/kill with the
  shared token, 3s timeout; node answers 200 {ok:true} / 404 {ok:false}.
- Shutdown must tree-kill task processes that outlive the grace period
  instead of orphaning them (Windows taskkill /T /F, POSIX killpg — the same
  platform branches as the timeout path).
"""
import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

import scheduler as sched


# ---------------------------------------------------------------------------
# E4: POST /api/executions/{executionId}/kill
# ---------------------------------------------------------------------------

def test_kill_unknown_execution_returns_404(auth_client):
    """Not in the live registry (never accepted / already terminal) →
    404 {ok:false}, node-for-node."""
    from routers import execute as execute_module  # noqa: F401 (import = wiring)

    response = auth_client.post('/api/executions/exec-never-accepted/kill')
    assert response.status_code == 404
    assert response.json() == {'ok': False}


def test_kill_404_body_conforms_to_generated_kill_response(auth_client):
    """A3 (kill/logs contract): the real 404 body must pass the generated
    KillResponse; extra=forbid must also reject an undeclared key (both sides
    emit exactly {ok:bool})."""
    from pydantic import ValidationError
    from generated.protocol_schemas import KillResponse as ProtocolKillResponse

    response = auth_client.post('/api/executions/exec-never-accepted/kill')
    ProtocolKillResponse.model_validate(response.json())  # raises if drift
    with pytest.raises(ValidationError):
        ProtocolKillResponse.model_validate({'ok': False, 'stray': 1})


def test_kill_body_helper_conforms_for_both_branches():
    """routers.execute._kill_body backs both 200/404 and must pass the schema."""
    from routers.execute import _kill_body
    from generated.protocol_schemas import KillResponse as ProtocolKillResponse

    assert ProtocolKillResponse.model_validate(_kill_body(True)).ok is True
    assert ProtocolKillResponse.model_validate(_kill_body(False)).ok is False


def test_kill_requires_auth(client):
    """Same verify_token middleware as the other python /api routes."""
    response = client.post('/api/executions/exec-x/kill')
    assert response.status_code == 401


def test_kill_queued_execution_cancels_pushes_killed_callback_and_unregisters(
        auth_client, monkeypatch):
    """E4: kill before spawn → 摘除 + 置 cancelled + exactly one terminal
    killed callback (failureReason=killed); response {ok:true}."""
    from routers import execute as execute_module

    posted = []

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            # the verify_token dependency may fire a /executors/token fetch
            # through the same patched client — record callbacks only
            if 'callback' in url:
                posted.append({'url': url, 'json': json, 'headers': headers})
            return SimpleNamespace(status_code=200)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    entry = execute_module.register_live_execution('exec-queued-kill')
    response = auth_client.post('/api/executions/exec-queued-kill/kill')
    assert response.status_code == 200
    assert response.json() == {'ok': True}
    assert entry.cancelled and entry.killed_by_request
    assert entry.killed_callback_pushed
    assert not execute_module.execution_exists('exec-queued-kill')
    # second kill for the same id: already gone from the registry → 404
    assert auth_client.post('/api/executions/exec-queued-kill/kill').status_code == 404

    # the killed callback is pushed from a background task — wait for it
    deadline = time.time() + 5
    while not posted and time.time() < deadline:
        time.sleep(0.05)
    assert posted, 'killed callback was never sent'
    assert posted[0]['url'] == 'http://admin.local/api/executions/callback'
    payload = posted[0]['json'][0]
    assert payload['executionId'] == 'exec-queued-kill'
    assert payload['status'] == 'failed'
    assert payload['failureReason'] == 'killed'
    assert '已按中台请求终止该执行' in payload['errorMessage']


def test_kill_running_execution_tree_kills_process(auth_client, monkeypatch):
    """E4: kill while a process is live → the platform tree-kill utility is
    invoked; the terminal callback stays owned by _run_and_callback (which
    marks failureReason=killed), so the endpoint does NOT push one itself and
    the registry entry survives until that path completes (node parity:
    close event → runTask failure path)."""
    from routers import execute as execute_module

    entry = execute_module.register_live_execution('exec-running-kill')
    fake_proc = SimpleNamespace(pid=4321)
    entry.proc = fake_proc

    kill_mock = AsyncMock()
    monkeypatch.setattr(execute_module, '_kill_process_tree', kill_mock)

    response = auth_client.post('/api/executions/exec-running-kill/kill')
    assert response.status_code == 200
    assert response.json() == {'ok': True}
    kill_mock.assert_awaited_once_with(
        fake_proc, reap_timeout=execute_module.KILL_ENDPOINT_REAP_TIMEOUT_SECONDS)
    assert entry.killed_by_request and entry.cancelled
    assert not entry.killed_callback_pushed
    assert execute_module.execution_exists('exec-running-kill')


def test_run_and_callback_marks_killed_by_request(monkeypatch):
    """E4 (node runTask parity): after a running-kill the failure callback is
    re-labelled failureReason=killed with the canonical message."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    posted = []

    async def fake_run_task(req, entry=None):
        return {'success': False, 'logs': '', 'exitCode': -9,
                'errorMessage': 'Process exited with code -9', 'durationMs': 3}

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted.append(json)
            return SimpleNamespace(status_code=200)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    entry = execute_module.register_live_execution('exec-killed-run')
    entry.killed_by_request = True
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(
            ExecuteRequest(executionId='exec-killed-run', task={'name': 'n'}), entry))
    finally:
        sched.running_count = original

    payload = posted[0][0]
    assert payload['status'] == 'failed'
    assert payload['failureReason'] == 'killed'
    assert payload['errorMessage'] == '任务进程树已按中台请求终止'
    assert not execute_module.execution_exists('exec-killed-run')


def test_run_and_callback_skips_callback_when_kill_already_pushed(monkeypatch):
    """E4 double-callback guard: the queued-kill path already pushed the
    terminal killed callback; the background flow must stay silent (and still
    release its registry entry)."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    posts = []

    async def fake_run_task(req, entry=None):
        return {'success': False, 'logs': '', 'exitCode': None,
                'errorMessage': 'Execution killed by admin request', 'durationMs': 1}

    class RecordingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posts.append(json)
            return SimpleNamespace(status_code=200)

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', RecordingClient)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    entry = execute_module.register_live_execution('exec-skip')
    entry.cancelled = True
    entry.killed_callback_pushed = True
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(
            ExecuteRequest(executionId='exec-skip', task={'name': 'n'}), entry))
    finally:
        sched.running_count = original

    assert posts == []
    assert not execute_module.execution_exists('exec-skip')


def test_run_task_cancelled_entry_skips_spawn(tmp_path, monkeypatch):
    """E4: a kill that lands before the background flow starts makes run_task
    bail at the entry checkpoint — no task process is ever started."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    async def fail_spawn(*args, **kwargs):
        raise AssertionError('no subprocess may be spawned for a cancelled execution')

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fail_spawn)

    entry = execute_module.register_live_execution('exec-cancelled-prepare')
    entry.cancelled = True
    req = ExecuteRequest(
        executionId='exec-cancelled-prepare',
        task={'name': 't', 'runtime': 'python', 'entrypoint': 'main.py'},
    )
    result = asyncio.run(run_task(req, entry))
    assert result['success'] is False
    assert '已按中台请求终止该执行' in result['errorMessage']


def test_run_task_killed_during_prepare_bails_before_spawn(tmp_path, monkeypatch):
    """E4 race guard: kill lands after run_task began but before the child
    was spawned — the pre-spawn checkpoint sees entry.cancelled and exits."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    entry = execute_module.register_live_execution('exec-prepare-kill')

    async def cancelling_spawn(*args, **kwargs):
        # simulate the kill endpoint firing exactly at spawn time
        entry.cancelled = True
        entry.killed_callback_pushed = True
        raise AssertionError('must not reach spawn after the checkpoint')

    # The checkpoint runs before create_subprocess_exec; make the checkpoint
    # observe the cancellation by having the manifest load yield to the loop.
    real_load = execute_module.load_manifest

    def slow_load(work_dir):
        entry.cancelled = True
        entry.killed_callback_pushed = True
        return real_load(work_dir)

    monkeypatch.setattr(execute_module, 'load_manifest', slow_load)
    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', cancelling_spawn)

    req = ExecuteRequest(
        executionId='exec-prepare-kill',
        task={'name': 't', 'runtime': 'python', 'entrypoint': 'main.py'},
    )
    result = asyncio.run(run_task(req, entry))
    assert result['success'] is False
    assert '已按中台请求终止该执行' in result['errorMessage']


# ---------------------------------------------------------------------------
# E4/E5: platform tree-kill utility
# ---------------------------------------------------------------------------

def test_kill_process_tree_posix_uses_killpg(monkeypatch):
    """POSIX branch: SIGKILL to the child's process group (children were
    spawned with setsid, so the group == the tree)."""
    from routers import execute as execute_module

    calls = []

    class FakeProc:
        pid = 4242

        def kill(self):
            calls.append('proc.kill')

        async def wait(self):
            return -9

    def fake_getpgid(pid):
        calls.append(('getpgid', pid))
        return pid

    def fake_killpg(pgid, sig):
        calls.append(('killpg', pgid, sig))

    # Fake the whole os/signal surface used by the branch: os.getpgid and
    # signal.SIGKILL do not exist on Windows, so patching the real module
    # attributes would fail there (the production code only reaches this
    # branch on POSIX, where both exist).
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))
    monkeypatch.setattr(execute_module, 'os',
                        SimpleNamespace(getpgid=fake_getpgid, killpg=fake_killpg))
    monkeypatch.setattr(execute_module, 'signal', SimpleNamespace(SIGKILL=9))

    asyncio.run(execute_module._kill_process_tree(FakeProc()))
    assert ('getpgid', 4242) in calls
    assert ('killpg', 4242, 9) in calls


def test_kill_process_tree_win32_uses_taskkill(monkeypatch):
    """Windows branch: taskkill /T /F /PID walks the tree (no process groups
    on win32), then a guarded direct kill for the transport."""
    from routers import execute as execute_module

    calls = []

    class FakeKiller:
        async def wait(self):
            return 0

    class FakeProc:
        pid = 4242

        def kill(self):
            calls.append('proc.kill')

    async def fake_exec(*args, **kwargs):
        calls.append(tuple(args))
        return FakeKiller()

    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='win32'))
    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_exec)

    asyncio.run(execute_module._kill_process_tree(FakeProc()))
    assert ('taskkill', '/T', '/F', '/PID', '4242') in calls
    assert 'proc.kill' in calls


def test_kill_process_tree_none_pid_is_noop(monkeypatch):
    """A half-spawned child (pid None) must not blow up the kill path."""
    from routers import execute as execute_module

    class DeadProc:
        pid = None

    asyncio.run(execute_module._kill_process_tree(DeadProc()))


# ---------------------------------------------------------------------------
# E5: shutdown tree-kill
# ---------------------------------------------------------------------------

def test_kill_running_task_processes_tree_kills_registered(monkeypatch):
    """Shutdown helper kills every registered live process tree and clears
    the handles; entries without a process (queued/prepare) are left alone."""
    from routers import execute as execute_module

    entry_run = execute_module.register_live_execution('exec-shutdown-1')
    proc1 = SimpleNamespace(pid=111)
    entry_run.proc = proc1
    entry_prepare = execute_module.register_live_execution('exec-shutdown-2')

    kill_mock = AsyncMock()
    monkeypatch.setattr(execute_module, '_kill_process_tree', kill_mock)

    killed = asyncio.run(execute_module.kill_running_task_processes())
    assert killed == 1
    kill_mock.assert_awaited_once_with(
        proc1, reap_timeout=execute_module.TREE_KILL_REAP_TIMEOUT_SECONDS)
    assert entry_run.proc is None
    assert entry_prepare.proc is None


def test_kill_running_task_processes_noop_when_idle():
    from routers import execute as execute_module
    assert asyncio.run(execute_module.kill_running_task_processes()) == 0


@pytest.mark.asyncio
async def test_lifespan_shutdown_tree_kills_running_task_processes(monkeypatch):
    """main.py lifespan: after the wait-for-tasks phase the shutdown chain
    must call the tree-kill helper before notify_offline (parity with node
    gracefulShutdown → killRunningTaskProcesses)."""
    import main as main_module

    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock())
    notify_offline = AsyncMock()
    monkeypatch.setattr(main_module, 'notify_offline', notify_offline)
    killed = AsyncMock(return_value=1)
    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes', killed)

    async with main_module.lifespan(main_module.app):
        pass

    killed.assert_awaited_once()
    notify_offline.assert_awaited_once()


# ---------------------------------------------------------------------------
# Round 255: 终态窗口（proc=None 但结果已定）不能按「尚未开始」处理
#
# `entry.proc` 在 run_task 的 finally 里清空，而终态回调/产物上传在其后才
# 发生——这段窗口里 `proc is None` 与真正的排队/prepare 完全同形。旧实现
# 据此把已完成执行当成 killed/prepare 收尾：
#   · kill 端点补推 failed/killed，随后 _run_and_callback 又发 success →
#     同一 executionId 两条互斥终态（先到的 killed 会覆盖真实成功）；
#   · fail_prepare_stage_executions_on_shutdown 对刚被停机树杀的运行中任务
#     补发「执行器正在停机，该执行尚未开始」→ 真实退出回调被吞、归因漂移。
# 下面 5 条用例分别钉住两个消费者 × 两类窗口，以及落盘载荷的归因。
# ---------------------------------------------------------------------------

def _record_terminal_callbacks(monkeypatch, execute_module):
    """只观察终态回调入口，不碰网络/落盘。

    `_run_and_callback` 走 `_send_callback_with_retry`（enqueue + flush），
    `_push_killed_callback` 直接 enqueue + flush；统一在这两个接缝记录即可
    覆盖 kill 与 worker 两条终态通道。
    """
    sent: list[dict] = []

    def fake_enqueue(payload):
        sent.append(dict(payload))

    async def fake_flush():
        return 1

    monkeypatch.setattr(execute_module, 'enqueue_callback', fake_enqueue)
    monkeypatch.setattr(execute_module, '_flush_live_callbacks', fake_flush)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))
    return sent


def test_kill_during_terminal_upload_does_not_duplicate_success_callback(monkeypatch):
    """kill 落在「run_task 已成功返回、产物上传在途」窗口：不得补推 killed。

    旧行为实测：`_push_killed_callback` 先发 failed/killed，随后
    `_run_and_callback` 又发 success —— 两条互斥终态。修复后 kill 只返回
    `{ok:true}`，终态所有权留在 worker，唯一回调必须是 success。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    artifacts_started = asyncio.Event()
    artifacts_release = asyncio.Event()

    async def blocked_artifacts(*args, **kwargs):
        artifacts_started.set()
        await artifacts_release.wait()
        return []

    async def ok_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', blocked_artifacts)
    monkeypatch.setattr(execute_module, 'run_task', ok_run_task)

    entry = execute_module.register_live_execution('exec-kill-terminal-upload')
    req = ExecuteRequest(
        executionId='exec-kill-terminal-upload',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        async def scenario():
            worker = asyncio.create_task(
                execute_module._run_and_callback(req, entry))
            await asyncio.wait_for(artifacts_started.wait(), timeout=2)
            # 前置事实：进程已退出/句柄已清，终态结果已定，回调尚未发。
            assert entry.proc is None
            assert entry.terminal_result_ready is True
            assert sent == []

            response = await execute_module.kill_execution('exec-kill-terminal-upload')
            assert response == {'ok': True}
            artifacts_release.set()
            await asyncio.wait_for(worker, timeout=2)

        asyncio.run(scenario())
    finally:
        sched.running_count = original

    assert [p['status'] for p in sent] == ['success'], (
        '已完成执行被 kill 窗口改写成多条终态：'
        f'{[(p["status"], p.get("failureReason")) for p in sent]}')


def test_fail_prepare_stage_shutdown_skips_terminal_upload_in_flight(monkeypatch):
    """停机 prepare 清扫不得把「已成功、回调在途」的执行补成 executor_restart。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    artifacts_started = asyncio.Event()
    artifacts_release = asyncio.Event()

    async def blocked_artifacts(*args, **kwargs):
        artifacts_started.set()
        await artifacts_release.wait()
        return []

    async def ok_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', blocked_artifacts)
    monkeypatch.setattr(execute_module, 'run_task', ok_run_task)

    entry = execute_module.register_live_execution('exec-shutdown-terminal-upload')
    req = ExecuteRequest(
        executionId='exec-shutdown-terminal-upload',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        async def scenario():
            worker = asyncio.create_task(
                execute_module._run_and_callback(req, entry))
            await asyncio.wait_for(artifacts_started.wait(), timeout=2)
            assert entry.terminal_result_ready is True

            pushed = await execute_module.fail_prepare_stage_executions_on_shutdown()
            assert pushed == 0, '已完成执行的终态所有权必须留在 _run_and_callback'
            assert entry.killed_callback_pushed is False
            artifacts_release.set()
            await asyncio.wait_for(worker, timeout=2)

        asyncio.run(scenario())
    finally:
        sched.running_count = original

    assert [p['status'] for p in sent] == ['success'], (
        '停机清扫抢发了 prepare 回调：'
        f'{[(p["status"], p.get("failureReason")) for p in sent]}')


def test_shutdown_tree_killed_running_task_is_not_prepare_stage(monkeypatch):
    """停机树杀先摘 proc，prepare 清扫不能因此把运行中任务当「尚未开始」。"""
    from routers import execute as execute_module

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    entry = execute_module.register_live_execution('exec-shutdown-running')
    entry.proc = SimpleNamespace(pid=4321)
    monkeypatch.setattr(execute_module, '_kill_process_tree', AsyncMock())

    async def scenario():
        killed = await execute_module.kill_running_task_processes()
        assert killed == 1
        pushed = await execute_module.fail_prepare_stage_executions_on_shutdown()
        assert pushed == 0

    asyncio.run(scenario())

    assert sent == [], (
        '运行中任务被停机树杀后又被 prepare 清扫补发终态（真实退出回调会被吞）：'
        f'{[(p["status"], p.get("failureReason")) for p in sent]}')
    assert entry.killed_callback_pushed is False
    assert entry.shutdown_swept is True
    assert entry.shutdown_tree_killed is True


def test_shutdown_tree_killed_running_task_reports_unknown_reason(monkeypatch):
    """停机树杀的运行期退出按 node 同义值 unknown，而不是交给 exitCode 兜底成 script_error。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    entry = execute_module.register_live_execution('exec-shutdown-signaled')
    entry.proc = SimpleNamespace(pid=4322)
    monkeypatch.setattr(execute_module, '_kill_process_tree', AsyncMock())

    async def scenario():
        await execute_module.kill_running_task_processes()

    asyncio.run(scenario())

    async def killed_run_task(req, entry=None):
        return {
            'success': False,
            'logs': '',
            'exitCode': -9,
            'errorMessage': '进程以退出码 -9 结束',
            'durationMs': 3,
        }

    monkeypatch.setattr(execute_module, 'run_task', killed_run_task)
    req = ExecuteRequest(
        executionId='exec-shutdown-signaled',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(req, entry))
    finally:
        sched.running_count = original

    assert len(sent) == 1
    assert sent[0]['status'] == 'failed'
    assert sent[0]['failureReason'] == 'unknown', (
        '停机树杀必须显式归因 unknown（node abortFailureReason signaled 同值）；'
        f'实际 {sent[0].get("failureReason")!r}，admin 会按 exitCode=-9 兜底成 script_error')


def test_build_cancel_terminal_payload_uses_unknown_for_shutdown_tree_kill():
    """停机树杀后 worker 被取消时，落盘的最小载荷同样归因 unknown（不是 executor_restart）。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, _LiveExecution

    entry = _LiveExecution('exec-shutdown-cancel-payload')
    entry.shutdown_tree_killed = True
    payload = execute_module._build_cancel_terminal_payload(
        ExecuteRequest(executionId='exec-shutdown-cancel-payload',
                       task={'name': 'noop', 'runtime': 'python'}),
        entry,
    )
    assert payload['status'] == 'failed'
    assert payload['failureReason'] == 'unknown'


def test_kill_after_shutdown_sweep_does_not_steal_natural_success(monkeypatch):
    """shutdown_swept 已置、terminal_result_ready 尚未置的窗口：kill 不得抢终态。

    这是 lead 复核指出的 P2 竞态：kill_running_task_processes 已摘走 proc，但
    worker 还没进入 _run_and_callback 的 terminal_result_ready 置位点；admin kill
    若仍走排队分支，会先推 failed/killed 并 unregister，覆盖随后自然成功。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    entry = execute_module.register_live_execution('exec-shutdown-sweep-success')
    # 已自然退出的进程被停机 sweep 接管：shutdown_swept=True，但没有 SIGKILL 归因。
    entry.proc = SimpleNamespace(pid=4323, returncode=0)
    monkeypatch.setattr(execute_module, '_kill_process_tree', AsyncMock())

    asyncio.run(execute_module.kill_running_task_processes())
    assert entry.shutdown_swept is True
    assert entry.shutdown_tree_killed is False
    # 关键窗口：sweep 已摘 proc，但 worker 还没产出终态结果。
    assert entry.proc is None
    assert entry.terminal_result_ready is False

    response = asyncio.run(
        execute_module.kill_execution('exec-shutdown-sweep-success'))
    assert response == {'ok': True}
    # kill 不得标记 killed_by_request / killed_callback_pushed / unregister
    assert entry.killed_by_request is False
    assert entry.killed_callback_pushed is False
    assert sent == []
    assert execute_module.execution_exists('exec-shutdown-sweep-success') is True

    async def ok_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'run_task', ok_run_task)
    req = ExecuteRequest(
        executionId='exec-shutdown-sweep-success',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(req, entry))
    finally:
        sched.running_count = original

    assert [p['status'] for p in sent] == ['success'], (
        'shutdown_swept 窗口内 kill 抢走了自然成功：'
        f'{[(p["status"], p.get("failureReason")) for p in sent]}')


def test_shutdown_tree_killed_does_not_override_specific_failure_reason(monkeypatch):
    """停机树杀标记不得把自然失败已有的具体 failureReason 覆盖成 unknown。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)

    async def failed_run_task(req, entry=None):
        return {
            'success': False,
            'logs': '',
            'exitCode': 1,
            'errorMessage': 'runtime "node" 不可用（该任务声明了 requirements，'
                            '本执行器不具备 node 依赖运行面）',
            'durationMs': 2,
        }

    monkeypatch.setattr(execute_module, 'run_task', failed_run_task)
    entry = execute_module.register_live_execution('exec-shutdown-specific-failure')
    entry.shutdown_tree_killed = True
    req = ExecuteRequest(
        executionId='exec-shutdown-specific-failure',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(req, entry))
    finally:
        sched.running_count = original

    assert len(sent) == 1
    assert sent[0]['status'] == 'failed'
    assert sent[0]['failureReason'] == 'runtime_missing', (
        '停机树杀兜底不得覆盖自然失败的具体分类：'
        f'{sent[0].get("failureReason")!r}')


def test_shutdown_tree_killed_flag_does_not_override_natural_nonzero_exit(
        monkeypatch):
    """第二道防线：worker 可能抢在 sweep 撤销 ``shutdown_tree_killed`` 之前
    构造回调；task 自己产出的非负 exitCode 已证明不是 SIGKILL，不得回 unknown。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)

    async def failed_run_task(req, entry=None):
        return {
            'success': False,
            'logs': '',
            'exitCode': 1,
            'errorMessage': '进程以退出码 1 结束',
            'durationMs': 1,
        }

    monkeypatch.setattr(execute_module, 'run_task', failed_run_task)
    entry = execute_module.register_live_execution('exec-shutdown-stale-flag-r257')
    entry.shutdown_tree_killed = True  # 模拟 sweep 的撤销尚未来得及执行
    req = ExecuteRequest(
        executionId='exec-shutdown-stale-flag-r257',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(req, entry))
    finally:
        sched.running_count = original

    assert len(sent) == 1
    assert 'failureReason' not in sent[0], (
        '非负 exitCode 的自然失败仍被停机树杀归因覆盖成 '
        f'{sent[0].get("failureReason")!r}')


def test_shutdown_tree_kill_flag_cleared_when_process_exits_naturally_during_kill(
        monkeypatch):
    """预检 returncode=None、实际发 kill 前进程自然退出：撤掉 signal 归因。"""
    from routers import execute as execute_module

    class RaceProc:
        pid = 4324

        def __init__(self):
            self.returncode = None

    entry = execute_module.register_live_execution('exec-shutdown-race-natural-exit')
    entry.proc = RaceProc()
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))

    async def natural_exit_during_kill(proc, *, reap_timeout=None):
        # 模拟 _kill_process_tree 调用落点前任务已自行成功退出
        proc.returncode = 0

    monkeypatch.setattr(execute_module, '_kill_process_tree',
                        natural_exit_during_kill)

    asyncio.run(execute_module.kill_running_task_processes())

    assert entry.shutdown_swept is True
    assert entry.shutdown_tree_killed is False, (
        '进程已被预检为 None，但实际 kill 前自然退出（returncode=0）——'
        '不能按 SIGKILL 归因 unknown')


# ---------------------------------------------------------------------------
# Round 257: kill/停机残余竞态
# ---------------------------------------------------------------------------

def test_shutdown_tree_kill_reaps_child_so_natural_exit_keeps_script_classification(
        monkeypatch):
    """树杀后必须 wait 回收直接子进程：否则 returncode 仍为 None，
    ``kill_running_task_processes`` 的「杀掉了吗」复查会把**预检后自然失败退出**
    误标成 shutdown_tree_killed，终态随后被 unknown 覆盖（admin 本应按 exitCode
    兜底成 script_error）。这是异步 `_kill_process_tree` 只 kill 不 reap 的
    可观测后果——同一缺口在 worker 被取消时也失去唯一的 proc.wait() 回收者。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    sent = _record_terminal_callbacks(monkeypatch, execute_module)

    class NaturalExitProc:
        pid = 4325
        returncode = None

        def __init__(self):
            self.wait_calls = 0

        async def wait(self):
            self.wait_calls += 1
            self.returncode = 1
            return 1

    proc = NaturalExitProc()
    entry = execute_module.register_live_execution('exec-shutdown-natural-exit-r257')
    entry.proc = proc
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))
    monkeypatch.setattr(execute_module, '_posix_kill_process_group', lambda _p: None)

    killed = asyncio.run(execute_module.kill_running_task_processes())
    assert killed == 1
    assert proc.wait_calls >= 1, '停机树杀后未 wait 回收直接子进程'
    assert entry.shutdown_tree_killed is False, (
        '自然失败退出（returncode=1）被误标为停机 SIGKILL——终态会被 unknown 覆盖')

    async def failed_run_task(req, entry=None):
        return {
            'success': False,
            'logs': '',
            'exitCode': 1,
            'errorMessage': '进程以退出码 1 结束',
            'durationMs': 1,
        }

    monkeypatch.setattr(execute_module, 'run_task', failed_run_task)
    req = ExecuteRequest(
        executionId='exec-shutdown-natural-exit-r257',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        asyncio.run(execute_module._run_and_callback(req, entry))
    finally:
        sched.running_count = original

    assert len(sent) == 1
    assert 'failureReason' not in sent[0], (
        '自然失败（exit 1）被停机树杀归因污染：'
        f'{sent[0].get("failureReason")!r}')


def test_kill_running_task_processes_reap_is_bounded_on_stuck_child(monkeypatch):
    """D 状态/不响应 SIGKILL 的子进程不能让停机无限等待：树杀后的 reap
    必须带超时并在超时后 best-effort 返回。"""
    from routers import execute as execute_module

    class StuckProc:
        pid = 4326
        returncode = None

        async def wait(self):
            await asyncio.sleep(1000)
            return -9

    entry = execute_module.register_live_execution('exec-shutdown-d-state-r257')
    entry.proc = StuckProc()
    monkeypatch.setattr(execute_module, 'TREE_KILL_REAP_TIMEOUT_SECONDS', 0.05)
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))
    monkeypatch.setattr(execute_module, '_posix_kill_process_group', lambda _p: None)

    started = time.monotonic()
    killed = asyncio.run(asyncio.wait_for(
        execute_module.kill_running_task_processes(), timeout=2))
    assert killed == 1
    assert time.monotonic() - started < 1.0, 'reap 超时未生效，停机被 D 状态进程拖住'


def test_kill_execution_reap_timeout_is_bounded_on_stuck_child(monkeypatch):
    """admin kill HTTP 路径不能吃满 5s reap：端点使用 1s（可 monkeypatch）
    的短预算，D 状态子进程最多拖 1s，保持低于 admin 3s 客户端超时。"""
    from routers import execute as execute_module

    class StuckProc:
        pid = 4401
        returncode = None

        async def wait(self):
            await asyncio.sleep(1000)
            return -9

    entry = execute_module.register_live_execution('exec-kill-endpoint-stuck-r258')
    entry.proc = StuckProc()
    monkeypatch.setattr(execute_module, 'KILL_ENDPOINT_REAP_TIMEOUT_SECONDS', 0.05)
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))
    monkeypatch.setattr(execute_module, '_posix_kill_process_group', lambda _p: None)

    started = time.monotonic()
    response = asyncio.run(asyncio.wait_for(
        execute_module.kill_execution('exec-kill-endpoint-stuck-r258'), timeout=2))
    assert response == {'ok': True}
    assert time.monotonic() - started < 0.8, (
        'kill 端点被 D 状态子进程的 reap 拖住（admin 3s 超时风险）')


def test_kill_running_task_processes_uses_total_reap_budget(monkeypatch):
    """N 个 D 状态进程不能串行拖 N×5s：整批共享总预算，耗尽后只发 kill。"""
    from routers import execute as execute_module

    class StuckProc:
        returncode = None

        def __init__(self, pid):
            self.pid = pid

        async def wait(self):
            await asyncio.sleep(1000)
            return -9

    for i in range(3):
        entry = execute_module.register_live_execution(f'exec-shutdown-budget-{i}')
        entry.proc = StuckProc(4500 + i)

    monkeypatch.setattr(execute_module, 'TREE_KILL_REAP_TIMEOUT_SECONDS', 1.0)
    monkeypatch.setattr(execute_module, 'SHUTDOWN_TREE_KILL_BUDGET_SECONDS', 0.1)
    monkeypatch.setattr(execute_module, 'sys', SimpleNamespace(platform='linux'))
    monkeypatch.setattr(execute_module, '_posix_kill_process_group', lambda _p: None)

    started = time.monotonic()
    killed = asyncio.run(asyncio.wait_for(
        execute_module.kill_running_task_processes(), timeout=2))
    assert killed == 3
    assert time.monotonic() - started < 0.8, (
        '整批 reap 未按总预算收敛（N×5s 拖长停机）')


def test_fail_prepare_stage_kill_after_snapshot_wins_classification(monkeypatch):
    """admin kill 落在 fail_prepare 取完快照（已置 killed_callback_pushed）之后、
    真正的回调发出之前：kill 路径因标志已置而不再补推，停机路径必须按
    **更晚到达的 admin 终止指令**把同一条回调归类为 killed，而不是
    executor_restart。"""
    from routers import execute as execute_module

    sent = _record_terminal_callbacks(monkeypatch, execute_module)
    entry = execute_module.register_live_execution('exec-prepare-kill-order-r257')
    entry.attempt_seq = 7  # kill 端点 unregister 后仍须保留派发世代（G3 门禁）

    token_started = asyncio.Event()
    token_release = asyncio.Event()

    async def blocked_token():
        token_started.set()
        await token_release.wait()
        return None

    monkeypatch.setattr(execute_module, 'get_current_token', blocked_token)

    async def scenario():
        worker = asyncio.create_task(
            execute_module.fail_prepare_stage_executions_on_shutdown())
        await asyncio.wait_for(token_started.wait(), timeout=2)
        # Round 258：快照阶段只下 cancelled 闸，不再提前占据终态回调所有权。
        assert entry.cancelled is True
        assert entry.killed_callback_pushed is False

        response = await execute_module.kill_execution(
            'exec-prepare-kill-order-r257')
        assert response == {'ok': True}
        assert entry.killed_by_request is True
        # kill 端点此时可自行补推 killed（不再被 fail_prepare 的预占标志挡住）。
        assert entry.killed_callback_pushed is True

        token_release.set()
        pushed = await asyncio.wait_for(worker, timeout=2)
        # fail_prepare 发现已被 kill 认领 → 跳过，绝不能双推。
        assert pushed == 0
        # 等 kill 的后台推送任务落定。
        for _ in range(20):
            if sent:
                break
            await asyncio.sleep(0.01)
        assert sent, 'kill 端点认领后没有推送 killed 回调'

    asyncio.run(scenario())

    assert [p['failureReason'] for p in sent] == ['killed'], (
        'admin kill 在停机 prepare 快照后到达，终态却被报成 executor_restart：'
        f'{[(p["status"], p.get("failureReason")) for p in sent]}')
    assert sent[0]['attemptSeq'] == 7, (
        'kill 端点 unregister 后停机回调丢了派发世代（G3 会把迟到/重放误判为当前回合）')
    assert '已按中台请求终止该执行' in sent[0]['errorMessage']

def test_fail_prepare_token_wait_cancel_leaves_entries_unclaimed_and_worker_persists(
        monkeypatch, tmp_path):
    """Round 258 P2：fail_prepare 在 `await get_current_token()` 期间被取消时，
    不能留下「killed_callback_pushed=True 但无人推送」的条目；未发送条目应保持
    未被认领，由 worker 的取消路径落盘终态。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    entry = execute_module.register_live_execution('exec-prepare-token-cancel-r258')
    token_started = asyncio.Event()
    token_never = asyncio.Event()

    async def blocked_token():
        token_started.set()
        await token_never.wait()
        return None

    monkeypatch.setattr(execute_module, 'get_current_token', blocked_token)

    async def scenario():
        task = asyncio.create_task(
            execute_module.fail_prepare_stage_executions_on_shutdown())
        await asyncio.wait_for(token_started.wait(), timeout=2)
        # 快照阶段只下 cancelled 闸，终态回调所有权尚未被占据。
        assert entry.cancelled is True
        assert entry.killed_callback_pushed is False
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())
    assert entry.killed_callback_pushed is False, (
        'fail_prepare 在 token 等待期间被取消后仍占着终态回调所有权——'
        'worker 取消路径会跳过 _persist_giving_up，形成无 owner 终态丢失窗口')

    # 反证“仍能落盘”：worker 在 run_task 段被取消时，因 flag 未被占而落盘。
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    async def hanging_run_task(req, entry=None):
        await asyncio.sleep(1000)

    monkeypatch.setattr(execute_module, 'run_task', hanging_run_task)
    req = ExecuteRequest(
        executionId='exec-prepare-token-cancel-r258',
        task={'name': 'noop', 'runtime': 'python'},
    )
    original = sched.running_count
    sched.running_count = 1
    try:
        async def cancel_worker():
            worker = asyncio.create_task(execute_module._run_and_callback(req, entry))
            await asyncio.sleep(0.02)
            worker.cancel()
            with pytest.raises(asyncio.CancelledError):
                await worker

        asyncio.run(cancel_worker())
    finally:
        sched.running_count = original

    callback_dir = tmp_path / 'callbacks'
    files = sorted(callback_dir.glob('callback-*.json')) if callback_dir.exists() else []
    assert files, '未发送条目既未标记也未落盘——终态丢失'
    payloads = [
        json.loads(f.read_text())['payloads'][0]
        for f in files
    ]
    assert payloads[0]['executionId'] == 'exec-prepare-token-cancel-r258'
    assert payloads[0]['failureReason'] == 'executor_restart'
