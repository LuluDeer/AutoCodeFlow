"""Regression tests for audited P0/P1/P2 security, data-loss & parity fixes."""
from __future__ import annotations

import asyncio
import hashlib
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

import artifacts
import auth
import config_pull
import log_stream_pusher as lsp
import main as main_module
import sandbox
import scheduler as scheduler_module
import task_memory_watchdog as tmw
from routers import execute as execute_module
from routers import health as health_module


# ---------------------------------------------------------------------------
# 1. [P0] artifacts.py: fullmatch regex, symlink rejection, O_NOFOLLOW, 401 reopen
# ---------------------------------------------------------------------------


def test_artifacts_regex_rejects_trailing_newline():
    assert artifacts.is_safe_artifact_name('report.txt') is True
    assert artifacts.is_safe_artifact_name('report.txt\n') is False
    assert artifacts.is_safe_execution_id('exec-123') is True
    assert artifacts.is_safe_execution_id('exec-123\n') is False


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_collect_artifacts_rejects_symlinked_dir_and_leaf_symlink(tmp_path):
    outside = tmp_path / 'outside'
    outside.mkdir()
    secret = outside / 'secret.txt'
    secret.write_bytes(b'TOP-SECRET-HOST-FILE')

    # Case A: artifacts/ itself is a symlink to outside dir -> empty
    work_a = tmp_path / 'work-a'
    work_a.mkdir()
    (work_a / 'artifacts').symlink_to(outside, target_is_directory=True)
    assert artifacts.collect_artifacts(work_a) == []

    # Case B: leaf symlink inside real artifacts/ dir -> skipped, regular kept
    work_b = tmp_path / 'work-b'
    art_b = work_b / 'artifacts'
    art_b.mkdir(parents=True)
    (art_b / 'escape.txt').symlink_to(secret)
    (art_b / 'legit.txt').write_bytes(b'safe-data')
    items = artifacts.collect_artifacts(work_b)
    assert [i['name'] for i in items] == ['legit.txt']


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_collect_artifacts_aborts_if_art_dir_inode_swapped_mid_scan(tmp_path, monkeypatch):
    work = tmp_path / 'work'
    art = work / 'artifacts'
    art.mkdir(parents=True)
    (art / 'a.txt').write_bytes(b'hello')

    real_lstat = os.lstat
    art_calls = {'n': 0}

    def fake_lstat(p):
        st = real_lstat(p)
        if Path(p) == art:
            art_calls['n'] += 1
            if art_calls['n'] >= 2:
                # Simulate directory replacement with different (st_dev, st_ino)
                return SimpleNamespace(
                    st_mode=st.st_mode,
                    st_dev=st.st_dev,
                    st_ino=st.st_ino + 999999,
                    st_size=st.st_size,
                )
        return st

    monkeypatch.setattr(artifacts.os, 'lstat', fake_lstat)
    assert artifacts.collect_artifacts(work) == []


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX O_NOFOLLOW semantics')
@pytest.mark.asyncio
async def test_upload_one_rejects_leaf_symlink_and_parent_symlink(tmp_path):
    outside = tmp_path / 'outside.txt'
    outside.write_bytes(b'secret')
    art = tmp_path / 'work' / 'artifacts'
    art.mkdir(parents=True)
    link = art / 'leak.txt'
    link.symlink_to(outside)

    client = MagicMock()
    client.put = AsyncMock()
    ok = await artifacts._upload_one(
        client,
        'http://admin.test',
        'exec-1',
        {'name': 'leak.txt', 'path': str(link), 'sha256': '0' * 64},
        'tok',
    )
    assert ok is False
    client.put.assert_not_awaited()


@pytest.mark.asyncio
async def test_upload_one_401_self_heal_reopens_file_with_full_bytes(tmp_path, monkeypatch):
    """[P1 #7] On 401 token refresh, _upload_one MUST reopen the file handle so
    the retry streams full bytes matching sha256 instead of an EOF 0-byte body."""
    art = tmp_path / 'artifacts'
    art.mkdir()
    payload = b'full-artifact-payload-bytes-0123456789'
    f = art / 'report.bin'
    f.write_bytes(payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    received_bodies: list[bytes] = []
    received_auth: list[str] = []

    class _CheckingClient:
        async def put(self, url, *, files=None, headers=None, params=None, timeout=None):
            _, fh, _ = files['file']
            body = fh.read()  # consumes fh to EOF!
            received_bodies.append(body)
            received_auth.append((headers or {}).get('Authorization', ''))
            if len(received_bodies) == 1:
                return httpx.Response(401, request=httpx.Request('PUT', url))
            assert hashlib.sha256(body).hexdigest() == params['sha256']
            return httpx.Response(201, request=httpx.Request('PUT', url))

    monkeypatch.setattr(auth, 'force_token_refresh', AsyncMock(return_value='fresh-token'))

    ok = await artifacts._upload_one(
        _CheckingClient(),
        'http://admin.test',
        'exec-401',
        {'name': 'report.bin', 'path': str(f), 'sha256': expected_sha},
        'stale-token',
    )
    assert ok is True
    assert received_bodies == [payload, payload]
    assert received_auth == ['Bearer stale-token', 'Bearer fresh-token']


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_execute_guards_autoflow_artifacts_dir_against_symlink(tmp_path, monkeypatch):
    """Pre-existing symlinked <work_dir>/artifacts must NOT be exposed in AUTOFLOW_ARTIFACTS_DIR."""
    work_root = tmp_path / 'tasks'
    exec_dir = work_root / 'exec-sym-art'
    exec_dir.mkdir(parents=True)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (exec_dir / 'artifacts').symlink_to(outside, target_is_directory=True)

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(work_root))

    captured_env: dict[str, str] = {}

    class _EmptyStdout:
        def __aiter__(self):
            return self

        async def __anext__(self):
            raise StopAsyncIteration

    class _FakeProc:
        pid = None
        returncode = 0
        stdout = _EmptyStdout()

        async def wait(self):
            return 0

    async def fake_spawn(*_args, **kwargs):
        captured_env.update(kwargs.get('env') or {})
        return _FakeProc()

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)

    req = execute_module.ExecuteRequest(
        executionId='exec-sym-art',
        task={'runtime': 'python', 'entrypoint': 'main.py'},
    )
    res = asyncio.run(execute_module.run_task(req))
    assert res['success'] is True
    assert 'AUTOFLOW_ARTIFACTS_DIR' not in captured_env


# ---------------------------------------------------------------------------
# 2. [P0] sandbox.py: hardened bwrap mounts
# ---------------------------------------------------------------------------


@pytest.mark.skipif(sys.platform == 'win32', reason='bwrap is POSIX/Linux only')
def test_sandbox_bwrap_masks_work_dir_root_binds_venv_and_masks_dotenv(tmp_path, monkeypatch):
    work_root = tmp_path / 'data' / 'tasks'
    wd = work_root / 'exec-1'
    wd.mkdir(parents=True)

    # Task venv + interpreter living under work_root
    interp_bin = work_root / '.interpreters' / 'cpython-3.12' / 'bin'
    interp_bin.mkdir(parents=True)
    (interp_bin / 'python3').write_text('#!/bin/sh\n')
    venv_dir = work_root / '.venvs' / 'task-1'
    (venv_dir / 'bin').mkdir(parents=True)
    venv_py = venv_dir / 'bin' / 'python'
    venv_py.write_text('#!/bin/sh\n')
    (venv_dir / 'pyvenv.cfg').write_text(f'home = {interp_bin}\n')

    # Sibling venv and executor .env
    sibling_venv = work_root / '.venvs' / 'sibling-task'
    sibling_venv.mkdir(parents=True)
    exec_root = tmp_path / 'executor-app'
    exec_root.mkdir()
    dotenv = exec_root / '.env'
    dotenv.write_text('EXECUTOR_SHARED_TOKEN=supersecret\n')

    fake_settings = SimpleNamespace(task_sandbox='bwrap', work_dir=str(work_root))
    monkeypatch.setattr(sandbox, '_get_settings', lambda: fake_settings)
    monkeypatch.setattr(sandbox.shutil, 'which', lambda _n: '/usr/bin/bwrap')
    monkeypatch.setattr(sandbox, 'EXECUTOR_ROOT', exec_root)

    argv = sandbox.build_sandbox_cmd([str(venv_py), 'main.py'], wd)

    # Immediately after '--ro-bind', '/', '/', mount '--tmpfs', work_root
    ro_root_idx = argv.index('--ro-bind')
    assert argv[ro_root_idx:ro_root_idx + 3] == ['--ro-bind', '/', '/']
    tmpfs_root_idx = argv.index('--tmpfs', ro_root_idx + 3)
    # On macOS/Linux tmp_path may live under /tmp or /var; verify work_root tmpfs
    # is before --bind <wd> <wd>.
    bind_idx = argv.index('--bind')
    assert argv[bind_idx:bind_idx + 3] == ['--bind', str(wd), str(wd)]
    assert tmpfs_root_idx < bind_idx
    assert ['--tmpfs', str(work_root)] == argv[argv.index(str(work_root)) - 1:argv.index(str(work_root)) + 1]
    assert argv.index(str(work_root)) < bind_idx

    # Explicit --ro-bind for task's own venv & interpreter prefix, NOT sibling venv
    ro_pairs = [
        (argv[i + 1], argv[i + 2])
        for i in range(len(argv) - 2)
        if argv[i] == '--ro-bind'
    ]
    assert (str(venv_dir), str(venv_dir)) in ro_pairs
    assert (str(work_root / '.interpreters' / 'cpython-3.12'), str(work_root / '.interpreters' / 'cpython-3.12')) in ro_pairs
    assert (str(sibling_venv), str(sibling_venv)) not in ro_pairs

    # Mask <executorRoot>/.env with /dev/null
    assert ('/dev/null', str(dotenv)) in ro_pairs


# ---------------------------------------------------------------------------
# 3. [P0] routers/logs.py: reject intra-workDir symlink & trailing newline
# ---------------------------------------------------------------------------


def test_logs_rejects_trailing_newline_execution_id(auth_client):
    resp = auth_client.get('/api/logs/exec-1%0A')
    assert resp.status_code == 400


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX O_NOFOLLOW semantics')
def test_logs_rejects_leaf_symlink_targeting_sibling_inside_work_dir(
    auth_client, tmp_path, monkeypatch
):
    """Previously `.resolve()` dereferenced leaf symlinks BEFORE `page_log_lines`,
    completely bypassing `_open_log_read`'s O_NOFOLLOW when the target was inside base."""
    from config import settings

    work_dir = tmp_path / 'tasks'
    callbacks = work_dir / 'callbacks'
    callbacks.mkdir(parents=True)
    secret_cb = callbacks / 'cb.json'
    secret_cb.write_text('{"token":"INTERNAL_CALLBACK_SECRET"}\n', encoding='utf-8')

    exec_id = 'exec-intra-link'
    exec_dir = work_dir / exec_id
    exec_dir.mkdir()
    (exec_dir / f'{exec_id}.log').symlink_to(secret_cb)

    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    resp = auth_client.get(f'/api/logs/{exec_id}')
    assert resp.status_code == 404
    assert 'INTERNAL_CALLBACK_SECRET' not in resp.text


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX symlink semantics')
def test_logs_rejects_non_regular_log_file_directory(auth_client, tmp_path, monkeypatch):
    from config import settings

    work_dir = tmp_path / 'tasks'
    exec_id = 'exec-dir-leaf'
    (work_dir / exec_id / f'{exec_id}.log').mkdir(parents=True)
    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    resp = auth_client.get(f'/api/logs/{exec_id}')
    assert resp.status_code == 404


# ---------------------------------------------------------------------------
# 4. [P0/P1] Scrub env & harden git prepare subprocesses
# ---------------------------------------------------------------------------


def test_build_prepare_env_strips_secrets_and_preserves_git_proxy_ca(monkeypatch):
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'secret-shared')
    monkeypatch.setenv('EXECUTOR_SECRET', 'secret-legacy')
    monkeypatch.setenv('EXECUTION_CALLBACK_SECRET', 'secret-cb')
    monkeypatch.setenv('UNRELATED_HOST_SECRET', 'do-not-forward')
    monkeypatch.setenv('HTTPS_PROXY', 'http://proxy.internal:8080')
    monkeypatch.setenv('SSL_CERT_FILE', '/etc/ssl/custom-ca.pem')
    monkeypatch.setenv('SSH_AUTH_SOCK', '/tmp/ssh-agent.sock')
    monkeypatch.setenv('GIT_TERMINAL_PROMPT', '1')

    env = execute_module._build_prepare_env()
    assert 'EXECUTOR_SHARED_TOKEN' not in env
    assert 'EXECUTOR_SECRET' not in env
    assert 'EXECUTION_CALLBACK_SECRET' not in env
    assert 'UNRELATED_HOST_SECRET' not in env
    assert env['HTTPS_PROXY'] == 'http://proxy.internal:8080'
    assert env['SSL_CERT_FILE'] == '/etc/ssl/custom-ca.pem'
    assert env['SSH_AUTH_SOCK'] == '/tmp/ssh-agent.sock'
    assert env['GIT_TERMINAL_PROMPT'] == '0'


def test_git_prepare_passes_hardened_flags_scrubbed_env_and_devnull(tmp_path, monkeypatch):
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'must-not-leak')

    recorded: list[tuple[list[str], dict]] = []

    class _FakePopen:
        returncode = 0
        pid = 1234

        def __init__(self, argv, **kwargs):
            recorded.append((list(argv), kwargs))

        def communicate(self, timeout=None):
            return (None, None)

        def wait(self, timeout=None):
            return 0

    monkeypatch.setattr(execute_module.subprocess, 'Popen', _FakePopen)
    monkeypatch.setattr(execute_module, '_prepare_rlimit_limits', lambda _t: None)

    execute_module.git_checkout_to('https://example.com/org/repo.git', 'main', tmp_path / 'dest')

    assert len(recorded) == 2  # clone + checkout
    for argv, kwargs in recorded:
        assert '-c' in argv
        assert 'core.hooksPath=/dev/null' in argv
        assert 'protocol.file.allow=never' in argv
        assert kwargs['stdin'] is subprocess.DEVNULL
        assert 'EXECUTOR_SHARED_TOKEN' not in kwargs['env']
        assert kwargs['env']['GIT_TERMINAL_PROMPT'] == '0'


def test_git_checkout_blocks_file_transport_by_default(tmp_path, monkeypatch):
    """Real git with default _GIT_HARDEN_ARGS MUST block local/file:// clones."""
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module, '_prepare_rlimit_limits', lambda _t: None)

    src = tmp_path / 'local_repo'
    src.mkdir()
    subprocess.run(['git', 'init', '-q'], cwd=src, check=True)
    (src / 'a.txt').write_text('hello')
    subprocess.run(['git', '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'], cwd=src, check=True)
    subprocess.run(['git', '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], cwd=src, check=True)

    with pytest.raises(subprocess.CalledProcessError):
        execute_module.git_checkout_to(f'file://{src}', 'HEAD', tmp_path / 'dest')


def test_is_bare_git_repo_uses_scrubbed_env_and_devnull(tmp_path, monkeypatch):
    cache_dir = tmp_path / 'bare'
    cache_dir.mkdir()
    (cache_dir / 'HEAD').write_text('ref: refs/heads/main\n')
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'secret-tok')

    seen = {}

    def fake_run(cmd, **kwargs):
        seen['cmd'] = cmd
        seen['kwargs'] = kwargs
        return SimpleNamespace(returncode=0, stdout='true\n')

    monkeypatch.setattr(execute_module.subprocess, 'run', fake_run)
    assert execute_module._is_bare_git_repo(cache_dir) is True
    assert seen['kwargs']['stdin'] is subprocess.DEVNULL
    assert 'EXECUTOR_SHARED_TOKEN' not in seen['kwargs']['env']
    assert seen['kwargs']['env']['GIT_TERMINAL_PROMPT'] == '0'


# ---------------------------------------------------------------------------
# 5. [P1] Timeout/exception logs preserved, stdin=DEVNULL, single flush, BaseException cleanup
# ---------------------------------------------------------------------------


def test_run_task_timeout_preserves_logs_flushes_once_and_uses_stdin_devnull(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    flush_calls = {'count': 0}

    async def spy_flush(_pusher):
        flush_calls['count'] += 1

    monkeypatch.setattr(execute_module, '_flush_log_stream_bounded', spy_flush)

    spawn_kwargs = {}

    class _SlowStdout:
        def __init__(self):
            self.sent = False

        def __aiter__(self):
            return self

        async def __anext__(self):
            if not self.sent:
                self.sent = True
                return b'before-timeout-output\n'
            await asyncio.sleep(60)
            raise StopAsyncIteration

    class _SlowProc:
        pid = None
        returncode = None

        def __init__(self):
            self.stdout = _SlowStdout()

        async def wait(self):
            await asyncio.sleep(60)
            return -9

        def kill(self):
            self.returncode = -9

    async def fake_spawn(*_args, **kwargs):
        spawn_kwargs.update(kwargs)
        return _SlowProc()

    async def fake_kill(proc, **_kw):
        proc.returncode = -9

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)
    monkeypatch.setattr(execute_module, '_kill_process_tree', fake_kill)

    req = execute_module.ExecuteRequest(
        executionId='exec-timeout-logs',
        task={'runtime': 'python', 'entrypoint': 'main.py', 'timeout': 1},
    )
    # Use a tiny timeout so test finishes quickly
    monkeypatch.setattr(execute_module, '_resolve_task_timeout', lambda _t: 0.05)

    res = asyncio.run(run_task_direct(req))
    assert res['success'] is False
    assert 'before-timeout-output' in res['logs']
    assert flush_calls['count'] == 1
    assert spawn_kwargs['stdin'] is asyncio.subprocess.DEVNULL


async def run_task_direct(req):
    return await execute_module.run_task(req)


def test_run_task_stream_exception_preserves_partial_logs(tmp_path, monkeypatch):
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    class _BoomStdout:
        def __init__(self):
            self.step = 0

        def __aiter__(self):
            return self

        async def __anext__(self):
            if self.step == 0:
                self.step = 1
                return b'partial-before-crash\n'
            raise ValueError('Separator is not found, and chunk exceed the limit')

    class _CrashProc:
        pid = None
        returncode = None

        def __init__(self):
            self.stdout = _BoomStdout()

        async def wait(self):
            await asyncio.sleep(10)
            return -9

        def kill(self):
            self.returncode = -9

    async def fake_spawn(*_args, **_kwargs):
        return _CrashProc()

    async def fake_kill(proc, **_kw):
        proc.returncode = -9

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)
    monkeypatch.setattr(execute_module, '_kill_process_tree', fake_kill)

    req = execute_module.ExecuteRequest(
        executionId='exec-crash-logs',
        task={'runtime': 'python', 'entrypoint': 'main.py'},
    )
    res = asyncio.run(execute_module.run_task(req))
    assert res['success'] is False
    assert 'partial-before-crash' in res['logs']


@pytest.mark.asyncio
async def test_run_task_cancellation_cancels_stream_task_and_retrieves_gather(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))

    stream_started = asyncio.Event()

    class _BlockingStdout:
        def __aiter__(self):
            return self

        async def __anext__(self):
            stream_started.set()
            await asyncio.sleep(60)
            raise StopAsyncIteration

    class _BlockingProc:
        pid = None
        returncode = None

        def __init__(self):
            self.stdout = _BlockingStdout()

        async def wait(self):
            await asyncio.sleep(60)
            return -9

        def kill(self):
            self.returncode = -9

    async def fake_spawn(*_args, **_kwargs):
        return _BlockingProc()

    async def fake_kill(proc, **_kw):
        proc.returncode = -9

    monkeypatch.setattr(execute_module.asyncio, 'create_subprocess_exec', fake_spawn)
    monkeypatch.setattr(execute_module, '_kill_process_tree', fake_kill)

    req = execute_module.ExecuteRequest(
        executionId='exec-cancel-clean',
        task={'runtime': 'python', 'entrypoint': 'main.py'},
    )
    task = asyncio.create_task(execute_module.run_task(req))
    await asyncio.wait_for(stream_started.wait(), timeout=2.0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


# ---------------------------------------------------------------------------
# 6. [P1] log_stream_pusher.py & task_memory_watchdog.py
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_log_stream_pusher_sends_executor_address_and_url_quotes_id(monkeypatch):
    seen: list[dict] = []

    async def fake_heal(client, method, url, *, token=None, headers=None, json=None, **kw):
        seen.append({'url': url, 'headers': headers, 'json': json})
        return SimpleNamespace(status_code=200, text='ok')

    monkeypatch.setattr(lsp, 'get_current_token', AsyncMock(return_value='tok'))
    monkeypatch.setattr(lsp, 'request_with_self_heal', fake_heal)
    monkeypatch.setattr(lsp, 'build_admin_api_url', lambda p: f'http://admin.test/api{p}')
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: object())
    from config import settings
    monkeypatch.setattr(settings, 'executor_address', '10.0.0.1:8001')
    monkeypatch.setattr(settings, 'executor_address_public', 'public.exec:8001')

    pusher = lsp.LogStreamPusher('exec/1?a#b')
    await pusher.add_output('line-a\nline-b')
    await pusher.final_flush()

    assert len(seen) == 1
    assert seen[0]['url'] == 'http://admin.test/api/executions/exec%2F1%3Fa%23b/logs'
    assert seen[0]['headers'] == {'x-executor-address': 'public.exec:8001'}
    assert seen[0]['json'] == {'fromLine': 0, 'lines': ['line-a', 'line-b']}


def test_memory_watchdog_reads_children_from_all_worker_threads(tmp_path):
    root = tmp_path / 'proc'
    # Parent pid=100 has main thread tid=100 (child 200) and worker thread tid=105 (child 201, plus dup 200)
    (root / '100' / 'task' / '100').mkdir(parents=True)
    (root / '100' / 'task' / '105').mkdir(parents=True)
    (root / '100' / 'status').write_text('VmRSS:\t1024 kB\n')
    (root / '100' / 'task' / '100' / 'children').write_text('200\n')
    (root / '100' / 'task' / '105' / 'children').write_text('200 201\n')

    (root / '200' / 'task' / '200').mkdir(parents=True)
    (root / '200' / 'status').write_text('VmRSS:\t2048 kB\n')
    (root / '201' / 'task' / '201').mkdir(parents=True)
    (root / '201' / 'status').write_text('VmRSS:\t4096 kB\n')

    sampler = tmw.LinuxProcTreeSampler(proc_root=str(root))
    assert sampler._read_children(100) == [200, 201]
    assert sampler.sample_rss_bytes(100) == (1024 + 2048 + 4096) * 1024


# ---------------------------------------------------------------------------
# 7. [P1/P2] scheduler backoff/jitter, config_pull None token, main lifespan, /health
# ---------------------------------------------------------------------------


def test_pull_error_backoff_preserves_jitter_at_cap(monkeypatch):
    """At cap (30s, ratio=0.2), base is capped at 25s so jitter spans [25s, 30s]."""
    monkeypatch.setattr(scheduler_module, '_pull_rand', lambda: 0.0)
    low = scheduler_module._pull_error_backoff_seconds(20)
    monkeypatch.setattr(scheduler_module, '_pull_rand', lambda: 1.0)
    high = scheduler_module._pull_error_backoff_seconds(20)
    monkeypatch.setattr(scheduler_module, '_pull_rand', lambda: 0.5)
    mid = scheduler_module._pull_error_backoff_seconds(20)

    assert low == pytest.approx(25.0)
    assert mid == pytest.approx(27.5)
    assert high == pytest.approx(30.0)
    assert low < mid < high


@pytest.mark.asyncio
async def test_heartbeat_jitter_stays_within_early_window(monkeypatch):
    assert scheduler_module._heartbeat_jittered_interval_seconds(0, rand_fn=lambda: 0.5) == 0.0
    assert scheduler_module._heartbeat_jittered_interval_seconds(30.0, rand_fn=lambda: 0.0) == pytest.approx(30.0)
    assert scheduler_module._heartbeat_jittered_interval_seconds(30.0, rand_fn=lambda: 1.0) == pytest.approx(27.0)

    slept: list[float] = []

    async def fake_sleep(sec):
        slept.append(sec)

    monkeypatch.setattr(scheduler_module.asyncio, 'sleep', fake_sleep)
    monkeypatch.setattr(scheduler_module, '_heartbeat_rand', lambda: 0.5)
    await scheduler_module._heartbeat_interval_sleep(30.0)
    assert slept == [pytest.approx(28.5)]


@pytest.mark.asyncio
async def test_config_pull_omits_authorization_header_when_token_is_none(monkeypatch):
    config_pull.reset_for_test()
    resp = MagicMock()
    resp.json.return_value = {'code': 0, 'data': {'maxConcurrentTasks': 5}}
    resp.raise_for_status = MagicMock()
    local = MagicMock(status_code=200)
    local.json.return_value = {'updated_fields': ['maxConcurrentTasks']}
    client = MagicMock()
    client.post = AsyncMock(return_value=local)

    monkeypatch.setattr(config_pull, 'get_current_token', AsyncMock(return_value=None))
    monkeypatch.setattr(config_pull, 'request_with_self_heal', AsyncMock(return_value=resp))
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: client)

    await config_pull._fetch_and_apply('v-notoken')
    sent_headers = client.post.call_args.kwargs.get('headers') or {}
    assert 'Authorization' not in sent_headers
    config_pull.reset_for_test()


@pytest.mark.asyncio
async def test_main_lifespan_sets_shutting_down_and_awaits_cancelled_heartbeat(monkeypatch):
    saved_shutting = main_module._shutting_down
    main_module._shutting_down = False
    hb_cancelled = asyncio.Event()

    async def fake_hb():
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            hb_cancelled.set()
            raise

    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'install_signal_drain_gate', lambda: None)
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock(return_value=True))
    monkeypatch.setattr(main_module, 'heartbeat_task', fake_hb)
    monkeypatch.setattr(main_module.settings, 'executor_pull_mode', False)
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', lambda: None)
    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes', AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'fail_prepare_stage_executions_on_shutdown', AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'await_background_tasks_after_kill', AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', AsyncMock())
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module, 'notify_offline', AsyncMock())
    monkeypatch.setattr(main_module, 'aclose_http_clients', AsyncMock())
    monkeypatch.setattr(main_module, 'get_running_count', lambda: 0)

    try:
        async with main_module.lifespan(main_module.app):
            assert main_module.is_shutting_down() is False
            await asyncio.sleep(0)
        assert main_module.is_shutting_down() is True
        assert hb_cancelled.is_set()
        assert main_module._heartbeat_task is None
    finally:
        main_module._shutting_down = saved_shutting


def test_health_enrichment_and_degraded_status(client, monkeypatch):
    monkeypatch.setattr(health_module, '_check_admin_api', AsyncMock(return_value=True))
    monkeypatch.setattr(scheduler_module, 'get_running_count', lambda: 3)
    monkeypatch.setattr(health_module.settings, 'max_concurrent_tasks', 10)
    monkeypatch.setattr(health_module.psutil, 'cpu_percent', lambda: 15.0)
    monkeypatch.setattr(health_module.psutil, 'virtual_memory', lambda: SimpleNamespace(percent=40.0))

    healthy_body = client.get('/health').json()
    assert healthy_body['status'] == 'healthy'
    assert healthy_body['runningTasks'] == 3
    assert healthy_body['maxConcurrentTasks'] == 10
    assert isinstance(healthy_body['timestamp'], str) and healthy_body['timestamp'].endswith('Z')

    # Critical CPU -> degraded
    monkeypatch.setattr(health_module.psutil, 'cpu_percent', lambda: 95.0)
    assert client.get('/health').json()['status'] == 'degraded'

    # Critical RAM -> degraded
    monkeypatch.setattr(health_module.psutil, 'cpu_percent', lambda: 10.0)
    monkeypatch.setattr(health_module.psutil, 'virtual_memory', lambda: SimpleNamespace(percent=92.5))
    assert client.get('/health').json()['status'] == 'degraded'


# ---------------------------------------------------------------------------
# 8. Wave 57 Audit 3 [P1]: is_safe_single_admin_url + config reload async DNS & log redaction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'unsafe_url',
    [
        'http://user:pass@admin.internal:3105',
        'https://deploy@admin.internal:8443/api',
        'http://admin.internal:3105/api?token=secret',
        'https://admin.internal:8443/api#fragment',
    ],
)
def test_w57_p1_is_safe_single_admin_url_rejects_userinfo_query_fragment(unsafe_url):
    import admin_api as admin_api_module

    assert admin_api_module.is_safe_single_admin_url(unsafe_url) is False


def test_w57_p1_config_reload_rejects_userinfo_query_fragment_and_redacts_logs(
    auth_client, monkeypatch, caplog
):
    import threading
    import admin_api as admin_api_module
    from config import settings
    from routers import config as config_router_module

    monkeypatch.setattr(settings, 'admin_api_url', 'http://safe-admin.local:3105')
    monkeypatch.setattr(settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(settings, 'admin_api_url_external', '')

    # 1. Rejects userinfo / query / fragment on all three URL fields with 400
    for field in ('adminApiUrl', 'adminApiUrlInternal', 'adminApiUrlExternal'):
        for bad in (
            'https://admin-user:top-secret-pw@admin.local:8443/api',
            'https://admin.local:8443/api?api_key=leak-me',
            'https://admin.local:8443/api#secret-frag',
        ):
            r = auth_client.post('/api/config/reload', json={field: bad})
            assert r.status_code == 400

    # 2. Offloads is_safe_single_admin_url to a worker thread (asyncio.to_thread) and logs origin-only
    main_thread_ident = threading.get_ident()
    check_threads: list[int] = []
    real_check = admin_api_module.is_safe_single_admin_url

    def spy_check(raw):
        check_threads.append(threading.get_ident())
        return real_check(raw)

    monkeypatch.setattr(config_router_module, 'is_safe_single_admin_url', spy_check)

    with caplog.at_level('INFO', logger='routers.config'):
        resp = auth_client.post(
            '/api/config/reload',
            json={
                'adminApiUrl': 'https://reloaded-primary.local:8443/private/secret/path',
                'adminApiUrlExternal': 'https://reloaded-ext.local:9443/hidden/segment',
            },
        )
    assert resp.status_code == 200
    assert len(check_threads) == 2
    # Must NOT have blocked the event-loop thread
    assert all(tid != main_thread_ident for tid in check_threads)

    logged = '\n'.join(rec.getMessage() for rec in caplog.records)
    assert 'https://reloaded-primary.local:8443' in logged
    assert 'https://reloaded-ext.local:9443' in logged
    assert '/private/secret/path' not in logged
    assert '/hidden/segment' not in logged
