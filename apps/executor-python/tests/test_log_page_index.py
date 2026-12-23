"""日志分页**读放大**（Round 4 task-21，与 executor-node `log-page-index.ts` 同语义）。

两类断言：

① 语义等价——索引路径与旧的整文件流式实现（`page_log_lines_streaming`）在随机
   语料上逐页逐行一致；行切分边界（``\\n`` / ``\\r\\n`` / 孤立 ``\\r`` / 空行 /
   末行无换行 / 空文件 / 超长行 / 多字节字符跨读块）全覆盖。

② 读放大有界——**实测从文件读到的字节数**：首建索引 ≈ 文件大小，之后每页只读
   「检查点窗口 + 页内行」，与文件大小无关。度量方式：包一层
   ``lib.log_page_index.open``（模块级内建名）累计读取字节与 seek 起点。
"""
import os
import random
import stat
import sys

import pytest

from lib import log_page_index as lpi


@pytest.fixture
def work(tmp_path):
    lpi.reset_index_for_test()
    yield tmp_path
    lpi.reset_index_for_test()


def _write(tmp_path, name: str, content: str | bytes) -> str:
    path = tmp_path / name
    if isinstance(content, str):
        path.write_text(content, encoding='utf-8')
    else:
        path.write_bytes(content)
    return str(path)


# ---------------------------------------------------------------------------
# ① 语义等价
# ---------------------------------------------------------------------------

VECTORS = [
    ('lf', 'a\nb\nc\n'),
    ('crlf', 'a\r\nb\r\nc\r\n'),
    ('crlf-empty-lines', 'a\r\n\r\nb\r\n'),
    ('lone-cr', 'a\rb\rc'),
    ('final-line-no-newline', 'a\nb'),
    ('empty-file', ''),
    ('single-newline', '\n'),
    ('unicode', '中文\r\nlog-αβγ\n'),
    ('trailing-cr', 'a\nb\r'),
    ('cr-crlf-adjacent', 'abc\r\r\n'),
    ('blank-tail', 'a\n\n'),
]


@pytest.mark.parametrize('name,content', VECTORS)
def test_indexed_matches_streaming_every_page(tmp_path, work, name, content):
    """每条向量、每个 fromLine/limit 组合，索引路径与旧实现逐行一致。"""
    path = _write(tmp_path, f'{name}.log', content)
    total = lpi.page_log_lines_streaming(path, 0, 2000)[1]
    for limit in (1, 2, 3, 2000):
        for from_line in range(0, total + 2):
            assert lpi.page_log_lines(path, from_line, limit) == lpi.page_log_lines_streaming(
                path, from_line, limit
            ), f'{name} from={from_line} limit={limit}'


def test_random_corpus_matches_streaming(tmp_path, work):
    """确定性随机语料 × 随机分页：索引路径与旧实现完全一致。"""
    rng = random.Random(0x5EED)
    alphabet = ['a', 'b', '\n', '\r', '\r\n', '中', ' ', '']
    for round_no in range(20):
        content = ''.join(rng.choice(alphabet) for _ in range(rng.randint(1, 400)))
        path = _write(tmp_path, f'random-{round_no}.log', content)
        total = lpi.page_log_lines_streaming(path, 0, 2000)[1]
        for from_line in range(0, total + 2):
            limit = rng.randint(1, 5)
            assert lpi.page_log_lines(path, from_line, limit) == lpi.page_log_lines_streaming(
                path, from_line, limit
            ), f'round={round_no} from={from_line} limit={limit}'


def test_multibyte_and_crlf_across_read_chunk_boundary(tmp_path, work):
    """读块边界落在「中」的三字节中间 / CRLF 的 CR 与 LF 之间时不被截断。"""
    chunk = lpi._READ_CHUNK_BYTES
    padding = 'x' * (chunk - 1)
    path = _write(tmp_path, 'boundary.log', f'{padding}中\r\nnext\n')
    lines, total, has_more = lpi.page_log_lines(path, 0, 10)
    assert lines == [f'{padding}中', 'next']
    assert total == 2
    assert has_more is False


def test_long_line_spanning_chunks(tmp_path, work):
    long_line = 'y' * (300 * 1024)
    path = _write(tmp_path, 'long.log', f'head\n{long_line}\ntail\n')
    lines, total, has_more = lpi.page_log_lines(path, 1, 1)
    assert lines == [long_line]
    assert total == 3
    assert has_more is True


def test_growing_file_total_and_partial_tail(tmp_path, work):
    """长任务边写边读：totalLines 随追加增长，未写完的末行也算一行。"""
    path = _write(tmp_path, 'growing.log', 'l0\nl1\nl2\n')
    assert lpi.page_log_lines(path, 0, 100)[1] == 3

    with open(path, 'a', encoding='utf-8') as fh:
        fh.write('l3\nl4\n')
    lines, total, _ = lpi.page_log_lines(path, 0, 100)
    assert total == 5
    assert lines == ['l0', 'l1', 'l2', 'l3', 'l4']

    with open(path, 'a', encoding='utf-8') as fh:
        fh.write('l5-partial')
    lines, total, _ = lpi.page_log_lines(path, 0, 100)
    assert total == 6
    assert lines[5] == 'l5-partial'


def test_truncated_file_invalidates_index(tmp_path, work):
    path = _write(tmp_path, 'truncated.log', 'a\nb\nc\nd\n')
    assert lpi.page_log_lines(path, 0, 100)[1] == 4
    _write(tmp_path, 'truncated.log', 'x\n')
    lines, total, has_more = lpi.page_log_lines(path, 0, 100)
    assert (lines, total, has_more) == (['x'], 1, False)


def test_stat_failure_falls_back_to_streaming(tmp_path, work, monkeypatch):
    path = _write(tmp_path, 'fallback.log', 'a\nb\nc\n')
    expected = lpi.page_log_lines_streaming(path, 1, 1)
    real_stat = os.stat

    def boom(target, *args, **kwargs):
        if str(target) == path:
            raise OSError('stat unavailable')
        return real_stat(target, *args, **kwargs)

    monkeypatch.setattr(lpi.os, 'stat', boom)
    assert lpi.page_log_lines(path, 1, 1) == expected


def test_byte_splitter_eof_terminates_pending_lone_cr():
    splitter = lpi._ByteLineSplitter(keep_content=True)
    lines: list[str] = []
    splitter.push(b'a\rb\r', False, lines.append)
    splitter.push(b'', True, lines.append)
    assert lines == ['a', 'b']
    assert splitter.lines == 2
    assert splitter.consumed == 4


# ---------------------------------------------------------------------------
# ② 读放大：实测读到的字节数
# ---------------------------------------------------------------------------


class _ReadMeter:
    """包一层 ``open``：累计真实读到的字节数与每次 seek 起点。"""

    def __init__(self, monkeypatch):
        self.bytes = 0
        self.starts: list[int] = []
        self._real_open = lpi._open
        meter = self

        class _Wrapper:
            def __init__(self, fh):
                self._fh = fh

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                self._fh.close()
                return False

            def seek(self, offset, whence=0):
                meter.starts.append(int(offset))
                return self._fh.seek(offset, whence)

            def read(self, n=-1):
                data = self._fh.read(n)
                meter.bytes += len(data)
                return data

            def __getattr__(self, name):
                return getattr(self._fh, name)

        class _TextWrapper(_Wrapper):
            """文本模式：按行迭代，累计每行的 UTF-8 字节数。"""

            def __iter__(self):
                for line in self._fh:
                    meter.bytes += len(line.encode('utf-8'))
                    yield line

        def fake_open(target, mode='r', *args, **kwargs):
            fh = meter._real_open(target, mode, *args, **kwargs)
            return _TextWrapper(fh) if 'b' not in mode else _Wrapper(fh)

        monkeypatch.setattr(lpi, '_open', fake_open)

    def reset(self):
        self.bytes = 0
        self.starts.clear()


def _write_big(tmp_path, name: str, line_count: int) -> tuple[str, int]:
    line = 'x' * 56 + ' padding line content\n'
    content = line * line_count
    path = _write(tmp_path, name, content)
    return path, len(content.encode('utf-8'))


def test_first_page_scans_once_then_each_page_is_bounded(tmp_path, work, monkeypatch):
    """~15MiB 日志：首建索引 ≈ 文件大小；之后每页 ≤ 检查点窗口（与文件大小无关）。"""
    path, size = _write_big(tmp_path, 'big.log', 240_000)
    assert size > 15 * 1024 * 1024

    meter = _ReadMeter(monkeypatch)

    lines, total, _ = lpi.page_log_lines(path, 0, 2000)
    assert len(lines) == 2000
    assert total == 240_000
    assert meter.bytes >= size
    assert meter.bytes < size * 1.2

    meter.reset()
    for from_line in (100_000, 200_000, 238_000):
        page, _, _ = lpi.page_log_lines(path, from_line, 2000)
        assert len(page) == 2000
    per_page = meter.bytes / 3
    # 一个检查点窗口 = 500 行 × 64B ≈ 32KB，外加页内 2000 行 ≈ 128KB。
    assert per_page < 256 * 1024
    assert per_page < size / 50
    assert any(start > 0 for start in meter.starts), '必须从检查点起读，而不是从头重扫'


def test_streaming_fallback_reads_the_whole_file_per_page(tmp_path, work, monkeypatch):
    """反证：旧实现（整文件流式）在同一场景下每页都读整个文件。"""
    path, size = _write_big(tmp_path, 'legacy.log', 60_000)
    meter = _ReadMeter(monkeypatch)
    for from_line in (10_000, 40_000, 58_000):
        lpi.page_log_lines_streaming(path, from_line, 2000)
    assert meter.bytes / 3 >= size * 0.99


def test_concurrent_pages_share_one_index(tmp_path, work, monkeypatch):
    """并发翻页同一文件：索引只建一次（不重复整文件扫描）。"""
    import threading

    path, size = _write_big(tmp_path, 'concurrent.log', 40_000)
    meter = _ReadMeter(monkeypatch)
    errors: list[BaseException] = []

    def worker(from_line: int) -> None:
        try:
            lpi.page_log_lines(path, from_line, 2000)
        except BaseException as exc:  # pragma: no cover - 失败即断言红
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(n,)) for n in (0, 1000, 5000)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    # 若三个请求各自扫全文件，读数会 ≥ 3×size。
    assert meter.bytes < size * 2


def test_checkpoint_granularity_bounds_single_page_read(tmp_path, work, monkeypatch):
    """单页最多多读一个检查点窗口（500 行 ≈ 32KB）+ 一个读块。"""
    path, size = _write_big(tmp_path, 'window.log', 5_000)
    meter = _ReadMeter(monkeypatch)
    lpi.page_log_lines(path, 0, 1)  # 建索引
    meter.reset()
    lpi.page_log_lines(path, 4_000, 1)
    assert meter.bytes <= lpi.LOG_PAGE_CHECKPOINT_LINES * 64 + lpi._READ_CHUNK_BYTES
    assert meter.bytes < size
    assert all(start > 0 for start in meter.starts)


@pytest.mark.skipif(sys.platform == 'win32', reason='POSIX inode 语义')
def test_index_invalidated_when_inode_changes(tmp_path, work):
    """文件被替换（新 inode）后索引失效，结果按新内容算。"""
    path = _write(tmp_path, 'swap.log', 'a\nb\nc\n')
    assert lpi.page_log_lines(path, 0, 100)[1] == 3
    before = os.stat(path)
    replacement = tmp_path / 'swap.new'
    replacement.write_text('z\n', encoding='utf-8')
    os.replace(replacement, path)
    after = os.stat(path)
    assert (before.st_ino, before.st_dev) != (after.st_ino, after.st_dev)
    lines, total, _ = lpi.page_log_lines(path, 0, 100)
    assert (lines, total) == (['z'], 1)


def test_real_route_does_not_rescan_whole_file(tmp_path, monkeypatch, auth_client):
    """走真实 HTTP 路由（auth_client）确认路由用的是索引路径。"""
    from config import settings

    monkeypatch.setattr(settings, 'work_dir', str(tmp_path))
    execution_id = 'exec-route-big'
    exec_dir = tmp_path / execution_id
    exec_dir.mkdir(parents=True)
    line = 'x' * 56 + ' padding line content\n'
    content = line * 60_000
    (exec_dir / f'{execution_id}.log').write_text(content, encoding='utf-8')
    size = len(content.encode('utf-8'))

    first = auth_client.get(f'/api/logs/{execution_id}?limit=2000')
    assert first.status_code == 200
    assert first.json()['totalLines'] == 60_000

    meter = _ReadMeter(monkeypatch)
    mid = auth_client.get(f'/api/logs/{execution_id}?fromLine=30000&limit=2000')
    assert mid.status_code == 200
    assert len(mid.json()['lines']) == 2000
    # 反证点：若路由回退成整文件扫描，这里会是 ≈size。
    assert meter.bytes < size / 20
    assert any(start > 0 for start in meter.starts)


# ---------------------------------------------------------------------------
# S4（R35）：打开时的 O_NOFOLLOW —— resolve 之后被换成末级软链仍被拒
# ---------------------------------------------------------------------------


def test_page_log_lines_refuses_symlink_target_with_o_nofollow(tmp_path, work):
    """直接对软链路径调用：O_NOFOLLOW 的 open 必须 ELOOP，绝不能读到目标内容。"""
    import errno

    outside = tmp_path / 'outside.log'
    outside.write_text('TOP SECRET OUTSIDE\n', encoding='utf-8')
    link = tmp_path / 'link.log'
    try:
        link.symlink_to(outside)
    except OSError as exc:  # Windows / 受限文件系统
        pytest.skip(f'symlink unavailable: {exc}')

    with pytest.raises(OSError) as excinfo:
        lpi.page_log_lines(link, 0, 10)

    assert excinfo.value.errno == errno.ELOOP


def test_page_log_lines_reads_from_the_opened_fd_after_path_is_swapped(
    tmp_path, work, monkeypatch
):
    """fd 级 pin：open 后把路径换成指向外部的软链，读到的仍是原 fd 的内容。

    若实现按路径重开（旧实现开两次），第二次 open 会被 O_NOFOLLOW 以 ELOOP
    拒绝，本用例即红；单次 open + 全程用同一 fd 才能通过。
    """
    path = _write(tmp_path, 'pinned.log', 'alpha\nbeta\n')
    outside = tmp_path / 'outside.log'
    outside.write_text('TOP SECRET OUTSIDE\n', encoding='utf-8')
    real_open = lpi._open
    swapped = {'done': False}

    def swap_after_open(target, mode='r', *args, **kwargs):
        fh = real_open(target, mode, *args, **kwargs)
        if not swapped['done']:
            swapped['done'] = True
            os.unlink(path)
            os.symlink(outside, path)
        return fh

    monkeypatch.setattr(lpi, '_open', swap_after_open)

    lines, total, has_more = lpi.page_log_lines(path, 0, 10)

    assert swapped['done'] is True
    assert (lines, total, has_more) == (['alpha', 'beta'], 2, False)
    assert os.path.islink(path)  # 路径确实已被换成了指向外部的软链


def test_page_log_lines_degrades_when_platform_has_no_o_nofollow(
    tmp_path, work, monkeypatch
):
    """无 os.O_NOFOLLOW（Windows）时按 0 降级：正常文件仍可读（不崩）。"""
    path = _write(tmp_path, 'no-nofollow.log', 'a\nb\n')
    monkeypatch.delattr(os, 'O_NOFOLLOW', raising=False)

    lines, total, has_more = lpi.page_log_lines(path, 0, 10)

    assert (lines, total, has_more) == (['a', 'b'], 2, False)
