import pytest


def test_nonexistent_execution_id_returns_404(auth_client):
    """GET /api/logs/{execution_id} for an unknown id should return 404."""
    response = auth_client.get('/api/logs/nonexistent-id-12345')
    assert response.status_code == 404


def test_path_traversal_returns_400(auth_client):
    """GET /api/logs/{execution_id} with a '..' executionId should return 400."""
    # logs.py explicitly rejects any executionId containing '..' before doing
    # path resolution, so this is reliably caught even without a slash in the ID.
    response = auth_client.get('/api/logs/evil..id')
    assert response.status_code == 400


def test_logs_rejects_sibling_directory_sharing_work_dir_prefix(
    auth_client, tmp_path, monkeypatch
):
    """N5：`work_dir=/x/tasks` 时不得放行 `/x/tasks-evil/...` 的兄弟前缀目录。

    复现路径：`work_dir/<id>` 预置成指向兄弟目录的软链，日志真实落在
    `<work_dir>-evil/<id>.log`。旧判定 `str(log_file).startswith(str(base))`
    对 `/x/tasks-evil/...` 恒真（缺 os.sep），修复后 `Path.is_relative_to`
    必须以 400 拒绝，且绝不能读到兄弟目录里的内容。
    """
    from config import settings

    work_dir = tmp_path / 'tasks'
    sibling = tmp_path / 'tasks-evil'
    work_dir.mkdir()
    sibling.mkdir()

    execution_id = 'exec-sibling-prefix'
    (sibling / f'{execution_id}.log').write_text(
        'TOP SECRET OUTSIDE\n', encoding='utf-8'
    )
    try:
        (work_dir / execution_id).symlink_to(sibling, target_is_directory=True)
    except OSError as exc:  # Windows / 受限文件系统无法建软链
        pytest.skip(f'symlink unavailable: {exc}')

    monkeypatch.setattr(settings, 'work_dir', str(work_dir))

    response = auth_client.get(f'/api/logs/{execution_id}')

    # Symlinked execution directory is rejected via lstat (404) before opening.
    assert response.status_code == 404
    assert 'TOP SECRET OUTSIDE' not in response.text


def _write_log(tmp_path, monkeypatch, execution_id: str, lines: list[str]) -> None:
    from config import settings

    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    execution_dir = tmp_path / execution_id
    execution_dir.mkdir(parents=True)
    (execution_dir / f'{execution_id}.log').write_text('\n'.join(lines) + '\n', encoding='utf-8')


def test_logs_default_limit_and_has_more(auth_client, tmp_path, monkeypatch):
    """GET /api/logs/{execution_id} returns at most the default page size."""
    execution_id = 'exec-with-many-lines'
    _write_log(tmp_path, monkeypatch, execution_id, [f'line-{i}' for i in range(600)])

    response = auth_client.get(f'/api/logs/{execution_id}')

    assert response.status_code == 200
    body = response.json()
    assert len(body['lines']) == 500
    assert body['lines'][0] == 'line-0'
    assert body['lines'][-1] == 'line-499'
    assert body['totalLines'] == 600
    assert body['hasMore'] is True


def test_logs_limit_from_line_and_has_more_false(auth_client, tmp_path, monkeypatch):
    """GET /api/logs/{execution_id} respects fromLine and limit."""
    execution_id = 'exec-with-offset'
    _write_log(tmp_path, monkeypatch, execution_id, [f'line-{i}' for i in range(10)])

    response = auth_client.get(f'/api/logs/{execution_id}?fromLine=7&limit=5')

    assert response.status_code == 200
    body = response.json()
    assert body['lines'] == ['line-7', 'line-8', 'line-9']
    assert body['totalLines'] == 10
    assert body['hasMore'] is False


def test_logs_rejects_limit_above_cap(auth_client, tmp_path, monkeypatch):
    """GET /api/logs/{execution_id} rejects unbounded log page sizes."""
    execution_id = 'exec-with-limit-cap'
    _write_log(tmp_path, monkeypatch, execution_id, ['line-0'])

    response = auth_client.get(f'/api/logs/{execution_id}?limit=2001')

    assert response.status_code == 422


def test_logs_page_conforms_to_generated_logs_response(auth_client, tmp_path, monkeypatch):
    """A3 (kill/logs contract): the real page must pass the generated
    LogsResponse ({lines,totalLines,hasMore}); extra=forbid rejects stray keys."""
    from pydantic import ValidationError
    from generated.protocol_schemas import LogsResponse as ProtocolLogsResponse

    execution_id = 'exec-contract'
    _write_log(tmp_path, monkeypatch, execution_id, ['a', 'b', 'c', 'd'])

    resp = auth_client.get(f'/api/logs/{execution_id}?fromLine=1&limit=2')
    assert resp.status_code == 200
    body = resp.json()
    ProtocolLogsResponse.model_validate(body)  # raises if drift
    assert body['lines'] == ['b', 'c']
    with pytest.raises(ValidationError):
        ProtocolLogsResponse.model_validate({**body, 'stray': 1})


# ---------------------------------------------------------------------------
# E-21（DEEP_REVIEW 0ef3bbe）：旧实现 read_text().splitlines() 把整份日志
# （上限 64MB）每请求全量读入内存；admin 按 2000 行/页回填时每页都重读一遍。
# 现改为逐行流式迭代，只保留落在窗口内的行。
# ---------------------------------------------------------------------------


def test_logs_never_reads_the_whole_file_into_memory(auth_client, tmp_path, monkeypatch):
    """回归护栏：读路径不得再调用 Path.read_text（整文件入内存的旧实现）。

    直接让 read_text 抛错——若实现回退到整文件读取，本用例立刻失败。
    """
    from pathlib import Path

    execution_id = 'exec-streaming-guard'
    _write_log(tmp_path, monkeypatch, execution_id, [f'line-{i}' for i in range(50)])

    def _boom(*args, **kwargs):  # pragma: no cover - 触发即回归
        raise AssertionError('log route must stream, not read the whole file')

    monkeypatch.setattr(Path, 'read_text', _boom)

    response = auth_client.get(f'/api/logs/{execution_id}?fromLine=10&limit=5')

    assert response.status_code == 200
    body = response.json()
    assert body['lines'] == [f'line-{i}' for i in range(10, 15)]
    assert body['totalLines'] == 50


def test_logs_window_and_total_on_large_file(auth_client, tmp_path, monkeypatch):
    """大文件（超过单页上限）上窗口与 totalLines 仍正确。"""
    execution_id = 'exec-large-log'
    _write_log(tmp_path, monkeypatch, execution_id, [f'l{i}' for i in range(5000)])

    response = auth_client.get(f'/api/logs/{execution_id}?fromLine=4990&limit=100')

    assert response.status_code == 200
    body = response.json()
    assert body['lines'] == [f'l{i}' for i in range(4990, 5000)]
    assert body['totalLines'] == 5000
    assert body['hasMore'] is False


def test_logs_page_after_the_end_is_empty_with_full_total(auth_client, tmp_path, monkeypatch):
    """fromLine 超过总行数：空窗口 + totalLines 仍为真实行数（分页终止条件）。"""
    execution_id = 'exec-past-end'
    _write_log(tmp_path, monkeypatch, execution_id, [f'x{i}' for i in range(20)])

    response = auth_client.get(f'/api/logs/{execution_id}?fromLine=100&limit=10')

    assert response.status_code == 200
    body = response.json()
    assert body['lines'] == []
    assert body['totalLines'] == 20
    assert body['hasMore'] is False


def test_logs_strips_crlf_like_the_previous_splitlines(auth_client, tmp_path, monkeypatch):
    """CRLF 日志（Windows 任务）不得把 '\\r' 留在行内容里。"""
    from config import settings

    execution_id = 'exec-crlf'
    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    execution_dir = tmp_path / execution_id
    execution_dir.mkdir(parents=True)
    (execution_dir / f'{execution_id}.log').write_bytes(b'a\r\nb\r\nc\r\n')

    response = auth_client.get(f'/api/logs/{execution_id}')

    assert response.status_code == 200
    body = response.json()
    assert body['lines'] == ['a', 'b', 'c']
    assert body['totalLines'] == 3


# ---------------------------------------------------------------------------
# A-LOG（本轮协议补全）：行切分语义的共享契约向量（contract-fixtures）
# ---------------------------------------------------------------------------


def _find_contract() -> 'object':
    """向上找到仓库根的 packages/contract-fixtures/contract.json。"""
    import json
    import pathlib

    here = pathlib.Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / 'packages' / 'contract-fixtures' / 'contract.json'
        if candidate.exists():
            return json.loads(candidate.read_text(encoding='utf-8'))
    raise AssertionError('packages/contract-fixtures/contract.json not found')


def test_log_line_splitting_contract_vectors(auth_client, tmp_path, monkeypatch):
    """contract-fixtures 的 executorLogLineSplitting 向量逐条过**真实路由**：
    同一段原始字节必须产出与 node pageLogLines 逐行相同的 lines[]（CRLF 剥行尾、
    unicode 原样、空行保留、空文件零行、末行无换行符照常成行）。"""
    import json as _json

    contract = _find_contract()
    section = contract['executorLogLineSplitting']
    vectors = section['vectors']
    assert len(vectors) >= 5
    assert any(v['input'] == '' for v in vectors), '空输出样本缺失（反永真守卫）'

    for index, vec in enumerate(vectors):
        from config import settings

        monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
        # 用 enumerate 下标保证唯一：旧写法 abs(hash(name)) % 100000 会随进程
        # salt 变化且不同向量可能撞到同一个桶（实测两条向量都落到 6472），
        # 第二次 mkdir(parents=True) 即 FileExistsError —— 纯 clock/salt 依赖的
        # 假红，与被测的日志切行契约无关。
        execution_id = f"exec-log-{index}"
        execution_dir = tmp_path / execution_id
        execution_dir.mkdir(parents=True)
        (execution_dir / f'{execution_id}.log').write_bytes(
            vec['input'].encode('utf-8')
        )

        response = auth_client.get(f'/api/logs/{execution_id}')
        assert response.status_code == 200, vec['name']
        body = _json.loads(response.content)
        expected = vec['lines']
        assert body['lines'] == expected, (
            f"log-splitting 向量「{vec['name']}」漂移：python 切行 "
            f"{body['lines']!r} != 契约 {expected!r}（node 侧同文件断言见 "
            f"apps/executor-node/src/__tests__/executor-protocol-contract.spec.ts）"
        )
        assert body['totalLines'] == len(expected)
        assert body['hasMore'] is False


# ---------------------------------------------------------------------------
# S4（R35）：resolve 闸门之后的 TOCTOU —— 打开时 O_NOFOLLOW 拒绝末级软链
# ---------------------------------------------------------------------------


def test_logs_rejects_final_symlink_swapped_after_resolve(
    auth_client, tmp_path, monkeypatch
):
    """模拟「Path.resolve 校验通过后、打开前目标被换成软链」的真实竞态。

    Path.resolve 只对日志文件返回未解析的词法路径（=校验时看到的路径），
    实际文件已是通向 base 外部的软链。旧实现按路径 open 会读到外部内容；
    现在 os.open(O_NOFOLLOW) 得到 ELOOP → 路由 404，响应绝不带外部内容。
    """
    import os
    from pathlib import Path
    from config import settings

    work_dir = tmp_path / 'tasks'
    work_dir.mkdir()
    execution_id = 'exec-swap-after-resolve'
    exec_dir = work_dir / execution_id
    exec_dir.mkdir()
    outside = tmp_path / 'outside-secret.log'
    outside.write_text('TOP SECRET OUTSIDE\n', encoding='utf-8')
    link = exec_dir / f'{execution_id}.log'
    try:
        link.symlink_to(outside)
    except OSError as exc:  # Windows / 受限文件系统
        pytest.skip(f'symlink unavailable: {exc}')

    monkeypatch.setattr(settings, 'work_dir', str(work_dir))
    real_resolve = Path.resolve

    def fake_resolve(self, *args, **kwargs):
        if self.name == f'{execution_id}.log':
            return Path(os.path.abspath(str(self)))
        return real_resolve(self, *args, **kwargs)

    monkeypatch.setattr(Path, 'resolve', fake_resolve)

    response = auth_client.get(f'/api/logs/{execution_id}')

    assert response.status_code == 404
    assert 'TOP SECRET OUTSIDE' not in response.text
