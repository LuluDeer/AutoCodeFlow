"""task.id 路径穿越 P0 加固（第十一轮审计 R6）——python 侧回归锁。

威胁形状：`_derive_task_key` 旧实现直接 `str(task.get('id') or executionId)`，
随后 `.venvs/<task_id>` 与锁键都用它；`ensure_venv` 失败时还会
`shutil.rmtree(venv_dir)`。`../../sentinel` 这类 id 可写到 / 删掉
`settings.work_dir` 之外的目录。

本文件用 **pytest `tmp_path` 真实文件系统**：
  * 恶意 id 被 `_derive_task_key` 拒绝（UnsafeTaskKeyError），哨兵目录/文件不变；
  * `_run_and_callback` 对恶意 id 走既有失败通道（failed 回调，不调 run_task）；
  * 合法 UUID/slug/空 id 回落逐字节不变；版本后缀规则不变；
  * 非法版本 `../x` 不加后缀且在 run_task 里被显式拒绝（不建 .venvs）；
  * `ensure_venv` 的 `venvs_root` 防御纵深在任何 fs 操作前拒绝外部 venv_dir。

反证（实测执行）：把 `_derive_task_key` 的校验临时短路成 `key = str(raw_id or
req.executionId)`（原实现），本文件多条用例必须转红；恢复后全绿。
"""
import asyncio
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from routers import execute as execute_module
from routers.execute import ExecuteRequest, UnsafeTaskKeyError


def _req(task, execution_id='exec-42'):
    return ExecuteRequest(executionId=execution_id, task=task)


def _fixture(tmp_path, monkeypatch):
    """真实 fs 哨兵：<tmp>/work（settings.work_dir）与 <tmp>/sentinel。"""
    work = tmp_path / 'work'
    sentinel = tmp_path / 'sentinel'
    sentinel.mkdir(parents=True)
    keep = sentinel / 'keep.txt'
    keep.write_text('keep-me', encoding='utf-8')
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(work))
    return work, sentinel, keep


def _assert_sentinel(keep: Path):
    assert keep.exists(), '哨兵文件被删除'
    assert keep.read_text(encoding='utf-8') == 'keep-me', '哨兵文件内容被修改'


# ---------------------------------------------------------------------------
# 1. 合法形态逐字节兼容（兼容红线）
# ---------------------------------------------------------------------------

def test_derive_task_key_valid_ids_are_byte_identical():
    uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
    assert execute_module._derive_task_key(_req({'id': uuid})) == uuid
    for slug in ('task-a', 't1', 'task-timeout', 't-', 'x', 'probe-task', 'Task_1'):
        assert execute_module._derive_task_key(_req({'id': slug})) == slug
    # 空/None/缺失 id 回落 executionId（既有语义）
    assert execute_module._derive_task_key(_req({'id': ''})) == 'exec-42'
    assert execute_module._derive_task_key(_req({'id': None})) == 'exec-42'
    assert execute_module._derive_task_key(_req({})) == 'exec-42'
    # 非字符串仍按旧实现 str()（7 → '7'）
    assert execute_module._derive_task_key(_req({'id': 7})) == '7'
    # executionId 回退值保留历史点号形态（协议闸字符集，不是 task.id 白名单）
    assert execute_module._derive_task_key(
        _req({'id': ''}, execution_id='exec.77')) == 'exec.77'


def test_derive_task_key_version_suffix_rule_unchanged():
    assert execute_module._derive_task_key(
        _req({'id': 'task-a', 'runtimeVersion': '3.7'})) == 'task-a-3.7'
    assert execute_module._derive_task_key(
        _req({'id': 'task-a', 'runtime_version': '3.11'})) == 'task-a-3.11'
    # 非法版本不加后缀（run_task 会显式拒绝，见下方用例）
    assert execute_module._derive_task_key(
        _req({'id': 'task-a', 'runtimeVersion': '../x'})) == 'task-a'
    assert execute_module._derive_task_key(
        _req({'id': '', 'runtimeVersion': '3.9'})) == 'exec-42-3.9'


# ---------------------------------------------------------------------------
# 2. 恶意 id：拒绝且真实 fs 外部零副作用
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('malicious', [
    '../../tmp/x',
    '/tmp/x',
    'a/b',
    '..',
    '.',
    'C:\\tmp\\x',
    'a\0b',
    'a b',
    'a\\b',
    'a:b',
    'a' * 129,
])
def test_derive_task_key_rejects_unsafe_ids_without_touching_outside(
        monkeypatch, tmp_path, malicious):
    work, sentinel, keep = _fixture(tmp_path, monkeypatch)
    with pytest.raises(UnsafeTaskKeyError):
        execute_module._derive_task_key(_req({'id': malicious}))
    _assert_sentinel(keep)
    assert not (work / '.venvs').exists()
    # 恶意 id 的目录形态没有被创建（如 a/b 的嵌套目录）
    assert not (work / '.node_modules').exists()


def test_derive_task_key_rejects_empty_fallback_execution_id(monkeypatch, tmp_path):
    _work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    with pytest.raises(UnsafeTaskKeyError):
        execute_module._derive_task_key(_req({'id': ''}, execution_id='../../tmp/x'))
    _assert_sentinel(keep)


# ---------------------------------------------------------------------------
# 3. execution 级失败路径：_run_and_callback 不进入 run_task、不建目录
# ---------------------------------------------------------------------------

def test_unsafe_task_id_fails_execution_with_failed_callback(monkeypatch, tmp_path):
    work, sentinel, keep = _fixture(tmp_path, monkeypatch)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')

    sent_payloads = []

    async def fake_send(url, payload, token):
        sent_payloads.append(payload)

    async def fake_gather(*_args, **_kwargs):
        return None

    monkeypatch.setattr(execute_module, '_send_callback_with_retry', fake_send)
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', fake_gather)
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    run_task_called = {'value': False}

    async def fake_run_task(*_args, **_kwargs):
        run_task_called['value'] = True
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)

    req = _req(
        {'id': '../../sentinel', 'runtime': 'python', 'requirements': ['requests']},
        execution_id='exec-traversal',
    )
    asyncio.run(execute_module._run_and_callback(req))

    assert run_task_called['value'] is False, '非法 task.id 绝不能进入 run_task'
    assert len(sent_payloads) == 1, f'应恰好一条 failed 回调，实际 {sent_payloads!r}'
    payload = sent_payloads[0]
    assert payload['executionId'] == 'exec-traversal'
    assert payload['status'] == 'failed'
    assert '无效的 task.id' in payload['errorMessage']
    _assert_sentinel(keep)
    assert not (work / '.venvs').exists()
    assert not (work / '.node_modules').exists()


def test_run_task_rejects_unsafe_task_id_before_venv(monkeypatch, tmp_path):
    """run_task 内部也会重新派生 task_id；非法值在 venv 之前抛出。"""
    work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    req = _req(
        {'id': '../../sentinel', 'runtime': 'python', 'requirements': ['requests']},
        execution_id='exec-direct',
    )
    with pytest.raises(UnsafeTaskKeyError):
        asyncio.run(execute_module.run_task(req))
    _assert_sentinel(keep)
    assert not (work / '.venvs').exists()


def test_run_task_venv_dir_assertion_blocks_short_circuited_key(monkeypatch, tmp_path):
    """防御纵深：即使 `_derive_task_key` 被未来重构绕过，run_task 的
    `venv_dir.resolve()` 直接子目录断言仍必须拦住并保持外部零副作用。"""
    work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    monkeypatch.setattr(execute_module, '_derive_task_key', lambda _req: '../../sentinel')
    req = _req(
        {'id': 'task-a', 'runtime': 'python', 'requirements': ['requests']},
        execution_id='exec-short-circuit',
    )
    with pytest.raises(UnsafeTaskKeyError, match='不安全的 venv 目录'):
        asyncio.run(execute_module.run_task(req))
    _assert_sentinel(keep)
    assert not (work / '.venvs').exists()


# ---------------------------------------------------------------------------
# 4. 非法版本：不加后缀、被显式拒绝、不建 venv
# ---------------------------------------------------------------------------

def test_malformed_runtime_version_rejected_before_any_venv(monkeypatch, tmp_path):
    work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    req = _req({'id': 'task-a', 'runtime': 'python', 'runtimeVersion': '../x'})
    result = asyncio.run(execute_module.run_task(req))
    assert result['success'] is False
    assert '无效的 runtimeVersion' in result['errorMessage']
    _assert_sentinel(keep)
    assert not (work / '.venvs').exists()


# ---------------------------------------------------------------------------
# 5. ensure_venv 的 rmtree 防御纵深：venvs_root 断言先于任何 fs 操作
# ---------------------------------------------------------------------------

def test_ensure_venv_refuses_venv_dir_outside_venvs_root(monkeypatch, tmp_path):
    work, sentinel, keep = _fixture(tmp_path, monkeypatch)

    async def scenario():
        with pytest.raises(UnsafeTaskKeyError):
            await execute_module.ensure_venv(
                sentinel, [], venvs_root=work / '.venvs',
            )

    asyncio.run(scenario())
    _assert_sentinel(keep)


# ---------------------------------------------------------------------------
# 6. 软链穿透（F2，Round 2 task-12）——node 侧对齐本文件的强度
# ---------------------------------------------------------------------------

def test_venv_dir_symlink_escape_is_rejected_before_any_fs_write(monkeypatch, tmp_path):
    """`.venvs/<key>` 被预置为指向 workDir 之外的软链 ⇒ 必须拒绝且目标零写入。

    `run_task` 的 `venv_dir.resolve()`（routers/execute.py:5558-5563）跟随软链，
    解析后父目录不是 `.venvs` 的真实路径 ⇒ 抛 UnsafeTaskKeyError。这条用例把
    python 侧的强度钉死（node 侧 `assertDirectChildPath` 此前只做词法判定，
    F2 漏洞；本轮已对齐）。
    """
    work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    outside = tmp_path / 'outside'
    outside.mkdir()
    venvs_root = work / '.venvs'
    venvs_root.mkdir(parents=True)
    (venvs_root / 'task-evil').symlink_to(outside, target_is_directory=True)

    req = _req(
        {'id': 'task-evil', 'runtime': 'python', 'requirements': ['requests']},
        execution_id='exec-symlink',
    )
    with pytest.raises(UnsafeTaskKeyError, match='不安全的 venv 目录'):
        asyncio.run(execute_module.run_task(req))

    # 拒绝发生在 uv / mkdir / rmtree 之前：软链目标仍为空，哨兵未动。
    assert list(outside.iterdir()) == []
    _assert_sentinel(keep)


def test_ensure_venv_refuses_symlinked_venv_dir(monkeypatch, tmp_path):
    """ensure_venv 的根断言同样跟随软链（rmtree 前的最后一道）。"""
    work, _sentinel, keep = _fixture(tmp_path, monkeypatch)
    outside = tmp_path / 'outside-venv'
    outside.mkdir()
    venvs_root = work / '.venvs'
    venvs_root.mkdir(parents=True)
    link = venvs_root / 'task-link'
    link.symlink_to(outside, target_is_directory=True)

    async def scenario():
        with pytest.raises(UnsafeTaskKeyError):
            await execute_module.ensure_venv(link, [], venvs_root=venvs_root)

    asyncio.run(scenario())
    assert list(outside.iterdir()) == []
    _assert_sentinel(keep)
