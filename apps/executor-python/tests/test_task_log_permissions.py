"""任务日志文件/目录权限与 executor-node 对齐（Round 4 task-21）。

node 侧早已是「日志目录 0700、日志文件 0600，且**升级前已存在的旧文件首次写时
收紧一次**」（`file-logger.ts` 的 `LOG_DIR_MODE`/`LOG_FILE_MODE` + `ensureLogFileMode`）。
python 侧的日志写入点有两处，此前都是 `open(..., 'a')`——按 `0o666 & ~umask`
（通常 0644）创建，既有旧文件也不会被改动：

  · `_emit_prepare_note`（prepare 阶段的事实，如缓存命中/未命中）；
  · `run_task` 的 `_stream_to_file`（任务 stdout/stderr 落盘）。

本文件用**真实执行**（真 spawn 一个 shell 任务、真写盘、真 stat）断言权限，
并单独覆盖 prepare-note 这一条独立写入点与「旧 0644 文件首次写后被收紧」。
"""
import asyncio
import os
import stat
import sys

import pytest


def _mode_of(target) -> int:
    return stat.S_IMODE(os.stat(target).st_mode)


@pytest.fixture
def umask_022():
    """固定 umask=022（常见默认）：旧实现下日志文件必然落成 0644，断言才有牙。"""
    if sys.platform == 'win32':  # pragma: no cover - Windows 无 POSIX mode
        pytest.skip('POSIX 权限语义仅在本平台成立')
    old = os.umask(0o022)
    try:
        yield
    finally:
        os.umask(old)


def test_real_task_log_file_is_0600_and_dir_0700(tmp_path, monkeypatch, umask_022):
    """真跑一条 shell 任务：work_dir 0700、<executionId>.log 0600。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    execution_id = 'exec-perm-real'
    work_dir = tmp_path / execution_id
    work_dir.mkdir(parents=True, exist_ok=True)
    script = work_dir / 'hello.sh'
    script.write_text('#!/bin/bash\necho perm-check\n')
    script.chmod(0o755)

    result = asyncio.run(run_task(ExecuteRequest(
        executionId=execution_id,
        task={'name': 'perm', 'runtime': 'shell', 'entrypoint': './hello.sh'},
    )))

    assert result['success'] is True, result
    log_file = work_dir / f'{execution_id}.log'
    assert log_file.exists()
    assert 'perm-check' in log_file.read_text(encoding='utf-8')
    assert _mode_of(work_dir) == 0o700, oct(_mode_of(work_dir))
    assert _mode_of(log_file) == 0o600, oct(_mode_of(log_file))


def test_prepare_note_log_is_0600(tmp_path, umask_022):
    """prepare 阶段的独立写入点（不经 _stream_to_file）同样是 0600。"""
    from routers.execute import _emit_prepare_note

    execution_id = 'exec-perm-prepare'
    work_dir = tmp_path / execution_id
    work_dir.mkdir(parents=True, exist_ok=True)

    _emit_prepare_note(work_dir, execution_id, 'Package served from local byte cache')

    log_file = work_dir / f'{execution_id}.log'
    assert _mode_of(log_file) == 0o600, oct(_mode_of(log_file))
    assert 'byte cache' in log_file.read_text(encoding='utf-8')


def test_legacy_0644_log_file_is_tightened_on_first_write(tmp_path, monkeypatch, umask_022):
    """升级前已存在的 0644 旧日志，在**首次写**时被收紧为 0600（与 node 同语义）。

    `open(..., 'a')` 的 mode 只在创建时生效，所以只改创建参数不会动旧文件；
    这条用例就是那个缺口的回归护栏。
    """
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    execution_id = 'exec-perm-legacy'
    work_dir = tmp_path / execution_id
    work_dir.mkdir(parents=True, exist_ok=True)
    log_file = work_dir / f'{execution_id}.log'
    # 模拟升级前留下的旧文件：0644（umask 022 下的默认结果）。
    log_file.write_text('legacy line\n', encoding='utf-8')
    os.chmod(log_file, 0o644)
    assert _mode_of(log_file) == 0o644

    script = work_dir / 'hello.sh'
    script.write_text('#!/bin/bash\necho after-upgrade\n')
    script.chmod(0o755)
    result = asyncio.run(run_task(ExecuteRequest(
        executionId=execution_id,
        task={'name': 'perm-legacy', 'runtime': 'shell', 'entrypoint': './hello.sh'},
    )))

    assert result['success'] is True, result
    assert _mode_of(log_file) == 0o600, oct(_mode_of(log_file))
    # 收紧不丢内容：旧行仍在，新输出追加在后面。
    content = log_file.read_text(encoding='utf-8')
    assert 'legacy line' in content
    assert 'after-upgrade' in content


def test_legacy_0755_work_dir_is_tightened(tmp_path, monkeypatch, umask_022):
    """升级前已存在的 0755 执行目录同样被收紧为 0700（mkdir mode 之外再 chmod）。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, run_task

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    execution_id = 'exec-perm-legacy-dir'
    work_dir = tmp_path / execution_id
    work_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(work_dir, 0o755)
    script = work_dir / 'hello.sh'
    script.write_text('#!/bin/bash\necho dir-mode\n')
    script.chmod(0o755)

    result = asyncio.run(run_task(ExecuteRequest(
        executionId=execution_id,
        task={'name': 'perm-dir', 'runtime': 'shell', 'entrypoint': './hello.sh'},
    )))

    assert result['success'] is True, result
    assert _mode_of(work_dir) == 0o700, oct(_mode_of(work_dir))
