"""任务日志分页的**字节行索引**（与 executor-node `log-page-index.ts` 同语义）。

## 问题

`routers/logs.py` 旧实现为了拿到精确的 `totalLines`（admin LOG-01 回填按
2000 行/页翻页，用 `hasMore` 判断终止）每请求都把**整份日志**走一遍：流式迭代
只解决了「整文件驻留内存」，没解决「每次全文件扫描」。64MiB 上限的日志 × 每页
一次 = 每页 64MiB 读放大，长任务日志本来就会到几十 MiB。

## 做法（与 node 侧逐项对齐）

为每个日志文件维护 append-only 的行索引：

  · ``checkpoints``：每 ``LOG_PAGE_CHECKPOINT_LINES`` 行记一次
    ``(offset, line)``；翻页从「不超过 fromLine 的最近检查点」起读，最多多读
    一个检查点间隔；
  · ``scanned_bytes`` / ``terminated_lines``：已提交的扫描进度，文件追加时
    **只扫新增字节**；
  · 尾部未提交行（含末尾孤立 ``\\r``）不提交，每次只重扫这一行。

行切分语义必须与旧的文本模式（universal newlines）逐行一致：``\\n``、
``\\r\\n``、孤立 ``\\r`` 都是终止符；空行保留；末尾无换行的最后一行照常成行；
空文件零行。``_ByteLineSplitter`` 就是这个语义的流式实现。

## 失效与降级

  · inode/设备号变了，或文件比已扫描进度短（被截断/重建）⇒ 丢弃索引重扫；
  · ``os.stat`` 失败 ⇒ 回落 ``page_log_lines_streaming``（旧的整文件路径，语义
    完全一致，只是慢）——索引永远只是加速层。
"""
from __future__ import annotations

import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterator, Optional, Union

#: 每多少行落一个检查点（与 node `LOG_PAGE_CHECKPOINT_LINES` 同值）。
LOG_PAGE_CHECKPOINT_LINES = 500

_READ_CHUNK_BYTES = 64 * 1024

# 模块级内建名：测试可 monkeypatch 它来**实测**读到的字节数（读放大回归护栏）。
# 生产路径语义不变——它就是内建 ``open``。
_open = open


def _open_log_read(path: Union[str, Path], mode: str = 'rb', **kwargs):
    """以 ``O_NOFOLLOW`` 打开日志（可用时），返回与 ``_open`` 同形的文件对象。

    N4/Python 对应残余：路由先 ``resolve()`` 判包含性，再按**路径**打开；同 UID
    可以在两者之间把末级文件换成指向外部的软链。``os.open`` 的 ``O_NOFOLLOW``
    把「拒绝末级符号链接」与「拿到 fd」合成一个原子操作：要么拿到原文件的 fd，
    要么 ELOOP——不存在「校验的是 A、读的是 B」的窗口。

    仍然走模块级 ``_open``（内建 open）：它接受 fd 并接管其关闭，测试的读放大
    计量器（monkeypatch ``_open``）因此照常生效。平台没有 ``os.O_NOFOLLOW``
    （如 Windows）时按 0 降级为普通打开——这是已知的平台边界，不改变正常行为。
    """
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(path, flags)
    try:
        return _open(fd, mode, **kwargs)
    except BaseException:
        os.close(fd)
        raise


@dataclass
class _Checkpoint:
    offset: int
    line: int


@dataclass
class _FileIndex:
    ino: int
    dev: int
    scanned_bytes: int = 0
    terminated_lines: int = 0
    checkpoints: list[_Checkpoint] = field(default_factory=lambda: [_Checkpoint(0, 0)])


class _ByteLineSplitter:
    """流式行切分：语义与 `open(..., 'r')` 的 universal newlines 一致。

    ``keep_content=False`` 时只数字节与行数（建索引，避免把超长行留在内存）；
    ``keep_content=True`` 时保留行内容（翻页）。

    末尾孤立 ``\\r`` 可能是 CRLF 的前半，也可能是独立终止符，故跨段悬挂，等下一
    段首字节或 EOF 再定；未定之前不计入 ``consumed``。
    """

    __slots__ = ('keep_content', 'consumed', 'lines', '_pending_len', '_chunks', '_cr_pending')

    def __init__(self, keep_content: bool) -> None:
        self.keep_content = keep_content
        self.consumed = 0
        self.lines = 0
        self._pending_len = 0
        self._chunks: list[bytes] = []
        self._cr_pending = False

    def push(
        self,
        chunk: bytes,
        eof: bool = False,
        on_line: Optional[Callable[[str], None]] = None,
    ) -> None:
        i = 0
        if self._cr_pending:
            self._cr_pending = False
            if chunk[:1] == b'\n':
                self._finish_line(on_line, 2)
                i = 1
            else:
                self._finish_line(on_line, 1)
        seg_start = i
        while i < len(chunk):
            byte = chunk[i]
            if byte == 0x0A:
                self._append(chunk[seg_start:i])
                self._finish_line(on_line, 1)
                i += 1
                seg_start = i
            elif byte == 0x0D:
                if i + 1 < len(chunk):
                    self._append(chunk[seg_start:i])
                    if chunk[i + 1] == 0x0A:
                        self._finish_line(on_line, 2)
                        i += 2
                    else:
                        self._finish_line(on_line, 1)
                        i += 1
                    seg_start = i
                else:
                    # 段末 CR：悬挂，等下一段/EOF。
                    self._append(chunk[seg_start:i])
                    self._cr_pending = True
                    i = len(chunk)
                    seg_start = i
            else:
                i += 1
        if seg_start < len(chunk):
            self._append(chunk[seg_start:])
        if eof:
            if self._cr_pending:
                self._cr_pending = False
                self._finish_line(on_line, 1)
            elif self._pending_len > 0:
                # 末尾无换行符的最后一行照常成行。
                self._finish_line(on_line, 0)

    def _append(self, buf: bytes) -> None:
        if not buf:
            return
        self._pending_len += len(buf)
        if self.keep_content:
            self._chunks.append(buf)

    def _finish_line(self, on_line: Optional[Callable[[str], None]], terminator_bytes: int) -> None:
        # 先推进 consumed/lines 再回调：回调读到的就是「本行结束后的位置」。
        self.consumed += self._pending_len + terminator_bytes
        self.lines += 1
        if on_line is not None:
            raw = b''.join(self._chunks) if self._chunks else b''
            on_line(raw.decode('utf-8', errors='replace') if self.keep_content else '')
        self._pending_len = 0
        self._chunks = []


# ---------------------------------------------------------------------------
# 索引缓存
# ---------------------------------------------------------------------------

_indexes: dict[str, _FileIndex] = {}
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def reset_index_for_test() -> None:
    """仅供测试：清空进程内索引。"""
    with _locks_guard:
        _indexes.clear()
        _locks.clear()


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        lock = _locks.get(key)
        if lock is None:
            lock = threading.Lock()
            _locks[key] = lock
        return lock


def _iter_chunks(fh, start: int, end_exclusive: int) -> Iterator[bytes]:
    """从 ``start`` 读到 ``end_exclusive``（不含），按块产出。"""
    fh.seek(start)
    remaining = max(0, end_exclusive - start)
    while remaining > 0:
        chunk = fh.read(min(_READ_CHUNK_BYTES, remaining))
        if not chunk:
            break
        remaining -= len(chunk)
        yield chunk


def _extend_index(fh, idx: _FileIndex, size: int) -> None:
    """把索引推进到文件末尾（只扫新增字节）。"""
    if size <= idx.scanned_bytes:
        return
    start = idx.scanned_bytes
    splitter = _ByteLineSplitter(keep_content=False)
    state = {'committed': start, 'lines': idx.terminated_lines}
    next_checkpoint = idx.checkpoints[-1].line + LOG_PAGE_CHECKPOINT_LINES

    def on_line(_line: str) -> None:
        state['committed'] = start + splitter.consumed
        state['lines'] = idx.terminated_lines + splitter.lines
        nonlocal next_checkpoint
        while state['lines'] >= next_checkpoint:
            idx.checkpoints.append(_Checkpoint(state['committed'], state['lines']))
            next_checkpoint += LOG_PAGE_CHECKPOINT_LINES

    for chunk in _iter_chunks(fh, start, size):
        splitter.push(chunk, False, on_line)
    # 尾部未提交行（正在写的那一行）不进索引，下次从 committed 重扫。
    idx.scanned_bytes = state['committed']
    idx.terminated_lines = state['lines']


def _cached_index(key: str, st: os.stat_result) -> _FileIndex:
    existing = _indexes.get(key)
    if (
        existing is not None
        and existing.ino == st.st_ino
        and existing.dev == st.st_dev
        and st.st_size >= existing.scanned_bytes
    ):
        return existing
    fresh = _FileIndex(ino=st.st_ino, dev=st.st_dev)
    _indexes[key] = fresh
    return fresh


def _total_lines(idx: _FileIndex, size: int) -> int:
    # 尾部未提交字节 = 正在写的那一行（含末尾孤立 \r），算一行。
    return idx.terminated_lines + (1 if size > idx.scanned_bytes else 0)


def _checkpoint_for(idx: _FileIndex, from_line: int) -> _Checkpoint:
    chosen = idx.checkpoints[0]
    for cp in idx.checkpoints:
        if cp.line > from_line:
            break
        chosen = cp
    return chosen


# ---------------------------------------------------------------------------
# 对外
# ---------------------------------------------------------------------------


def page_log_lines(
    log_file: Union[str, Path],
    from_line: int,
    limit: int,
) -> tuple[list[str], int, bool]:
    """读一页日志，返回 ``(lines, total_lines, has_more)``。

    语义与旧的整文件流式实现逐行一致；首次调用建索引（一次顺序扫描），之后
    每页只读「检查点窗口 + 页内行」。
    """
    path = str(log_file)
    try:
        os.stat(path)
    except OSError:
        return page_log_lines_streaming(path, from_line, limit)

    try:
        # 只打开一次：fstat 与两段读取共用同一个 fd（不是「stat 一个路径，再按
        # 路径打开两次」）。O_NOFOLLOW 令「校验后换软链」在 open 处 ELOOP。
        with _open_log_read(path, 'rb') as fh:
            st = os.fstat(fh.fileno())
            lock = _lock_for(path)
            with lock:
                idx = _cached_index(path, st)
                _extend_index(fh, idx, st.st_size)

            total = _total_lines(idx, st.st_size)
            if from_line >= total:
                return [], total, False

            start = _checkpoint_for(idx, from_line)
            want_end = from_line + limit
            window: list[str] = []
            line_no = start.line

            def on_line(line: str) -> None:
                nonlocal line_no
                if from_line <= line_no < want_end:
                    window.append(line)
                line_no += 1

            splitter = _ByteLineSplitter(keep_content=True)
            for chunk in _iter_chunks(fh, start.offset, st.st_size):
                splitter.push(chunk, False, on_line)
                if len(window) >= limit:
                    break
            if len(window) < limit:
                # 收尾：尾部未提交行（含末尾孤立 \r 与无换行末行）在 EOF 语义下成行。
                splitter.push(b'', True, on_line)

            return window[:limit], total, from_line + min(len(window), limit) < total
    except OSError:
        # 与旧实现一致：stat/索引不可用时回落整文件流式（该路径同样用
        # O_NOFOLLOW 打开，所以 ELOOP 不会被这里吞成一次成功读取）。
        return page_log_lines_streaming(path, from_line, limit)


def page_log_lines_streaming(
    log_file: Union[str, Path],
    from_line: int,
    limit: int,
) -> tuple[list[str], int, bool]:
    """旧的整文件流式实现（**降级路径与对拍基准**）。

    只在 ``os.stat`` 失败时被 ``page_log_lines`` 调用；语义与索引路径相同。
    """
    total = 0
    window: list[str] = []
    with _open_log_read(log_file, 'r', encoding='utf-8', errors='replace') as f:
        for raw in f:
            line = raw.rstrip('\r\n')
            if from_line <= total < from_line + limit:
                window.append(line)
            total += 1
    return window, total, from_line + len(window) < total
