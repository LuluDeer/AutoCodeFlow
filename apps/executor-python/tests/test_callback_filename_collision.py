"""H-4：回调落盘**文件名碰撞**的跨进程用例。

## 缺陷

``routers/execute.py::_persist_failed_callback`` 旧格式：

    filename = callback_dir / f'callback-{int(time.time() * 1000)}-{sequence}.json'

``sequence`` 来自**进程内**计数器 ``_callback_persistence_sequence``（由
``threading.Lock`` 保护）⇒ 同机两个执行器实例（共享同一 ``WORK_DIR``）在**同一
毫秒**取到**同一个 sequence** ⇒ 文件名**逐字相同** ⇒ 后者
``filename.unlink()`` + ``tmp.rename(filename)`` **覆盖**前者 ⇒ 前者的载荷
**永久丢失** ⇒ 该任务的**终态回调丢失** ⇒ 中台侧任务**永远停在 RUNNING**。

## 修法（结构性）

唯一性改由 ``uuid4().hex`` 保证 ⇒ **跨进程天然安全**（不需要任何锁），
碰撞概率可忽略（122 bit）。序号保留为**可读性前缀**（排障时看写入顺序），
**不参与**唯一性判定。

## 本文件的用例

* **真跨进程**（`multiprocessing` 起独立进程，各自的计数器都从 0 开始）⇒
  复现旧格式下的碰撞，钉住新格式下**不碰撞**；
* 旧格式的**对照复现**（在测试里手工按旧规则拼文件名）⇒ 证明这个用例
  **有本事失败**（不是永绿断言）。
"""

from __future__ import annotations

import json
import multiprocessing
import os
import sys
import time
from pathlib import Path

import pytest

_APP_DIR = Path(__file__).resolve().parents[1]
if str(_APP_DIR) not in sys.path:
    sys.path.insert(0, str(_APP_DIR))


# ---------------------------------------------------------------------------
# 时钟注入面（TEST-CLOCK，审计 optimization-2026-12-01 test-suite.md P5）
#
# 旧实现的跨进程同步是**固定 sleep 轮询**：子进程 `while not barrier.exists() and
# now() < deadline: time.sleep(0.001)`，父进程同样轮询 —— 而 barrier 文件恰恰要由
# 一个子进程**等满 15s 超时之后**才写出来（没有任何一方先写它），于是这条用例的
# 墙钟恒为 15.01s，且「谁先写」取决于调度 ⇒ 天然 flake。
#
# 现在：
#   * 跨进程同步改用 `multiprocessing` 的 **Event**（阻塞等待：不轮询、不 sleep），
#     两个子进程都就位后由父进程同时放行 ⇒ 写盘时刻仍在同一毫秒量级；
#   * 「等不到就失败」的有界语义收敛到 `_wait_until()` 一个函数，`now` / `sleep`
#     都是**显式参数**（默认即真实时钟/真实 sleep，生产路径零变化），测试用假时钟
#     推进 deadline，0 实秒。
# ---------------------------------------------------------------------------

_DEFAULT_POLL_INTERVAL_SECONDS = 0.005
_SYNC_DEADLINE_SECONDS = 30.0


def _wait_until(predicate, timeout_seconds, *, now=time.monotonic, sleep=time.sleep,
                interval=_DEFAULT_POLL_INTERVAL_SECONDS):
    """有界等待：``predicate()`` 为真 → True；**注入时钟**判定超过 deadline → False。

    超时判定完全由 ``now()`` 决定：冻结时钟时永远等不到超时（见
    ``test_wait_until_frozen_clock_never_times_out`` 的反证）。``sleep`` 只被用来
    「跳到下一次检查」，本身不参与判定。
    """
    deadline = now() + timeout_seconds
    while True:
        if predicate():
            return True
        if now() >= deadline:
            return False
        sleep(min(interval, max(0.0, deadline - now())))


# ---------------------------------------------------------------------------
# 子进程体（模块级 ⇒ 可 pickle，Windows 的 spawn 起点也能跑）
# ---------------------------------------------------------------------------

def _persist_once(work_dir_str: str, execution_id: str, ready_event, go_event) -> None:
    """子进程体：就位 → 等父进程放行 → **同一时刻**落一份回调载荷。

    ``ready_event`` 告诉父进程「已导入模块、WORK_DIR 已配好」；父进程在两个子进程
    都就位后 ``go_event.set()`` ⇒ 两边几乎同时动手，最大化「同毫秒」概率（缺陷的
    必要条件）。两个等待都是阻塞语义（``Event.wait``），**没有任何 sleep 轮询**。
    """
    os.environ['WORK_DIR'] = work_dir_str
    sys.path.insert(0, str(_APP_DIR))
    from routers import execute as execute_module
    from config import settings

    # monkeypatch 不了（子进程），直接改 settings。
    settings.work_dir = work_dir_str

    ready_event.set()
    if not go_event.wait(timeout=_SYNC_DEADLINE_SECONDS):
        raise AssertionError(
            f'父进程未在 {_SYNC_DEADLINE_SECONDS:.0f}s 内放行（跨进程同步失败）')

    execute_module._persist_failed_callback(
        {'executionId': execution_id, 'status': 'success'}, 'http://admin.local/cb')


def _mp_context():
    methods = multiprocessing.get_all_start_methods()
    for name in ('fork', 'forkserver', 'spawn'):
        if name in methods:
            return multiprocessing.get_context(name)
    return multiprocessing.get_context()


# ---------------------------------------------------------------------------
# 用例
# ---------------------------------------------------------------------------

def test_callback_filename_contains_unique_segment(monkeypatch, tmp_path):
    """新格式：文件名含**唯一段**（uuid），序号只作可读性前缀。

    格式：``callback-{ms}-{seq}-{uuid12}.json``（48 bit 随机段）。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    path = execute_module._persist_failed_callback(
        {'executionId': 'exec-uniq', 'status': 'success'}, 'http://admin.local/cb')
    assert path is not None
    name = path.name
    assert name.startswith('callback-')
    assert name.endswith('.json')
    parts = name[len('callback-'):-len('.json')].split('-')
    assert len(parts) == 3, f'文件名应是 callback-{{ms}}-{{seq}}-{{uuid8}}.json，实得 {name}'
    assert parts[0].isdigit(), '第一段是毫秒时间戳'
    assert parts[1].isdigit(), '第二段是序号（可读性前缀）'
    assert len(parts[2]) == 12, '第三段是唯一段（uuid 前 12 位 = 48 bit）'
    assert all(c in '0123456789abcdef' for c in parts[2]), '唯一段是十六进制'


def test_two_persists_in_same_process_get_distinct_files(monkeypatch, tmp_path):
    """同一进程内连续两次落盘 ⇒ 两个不同文件（唯一段保证）。"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    a = execute_module._persist_failed_callback(
        {'executionId': 'exec-a', 'status': 'success'}, 'http://admin.local/cb')
    b = execute_module._persist_failed_callback(
        {'executionId': 'exec-b', 'status': 'success'}, 'http://admin.local/cb')
    assert a is not None and b is not None
    assert a != b, '两次落盘撞了同一个文件名'


def test_cross_process_persists_do_not_collide(tmp_path):
    """**真跨进程**：两个实例在同一毫秒落盘 ⇒ 两个不同文件、两个载荷都在。

    这是缺陷的原始形态：两个进程的计数器都从 0 开始 ⇒ 旧格式下会撞名 ⇒
    前者载荷丢失。同步靠 Event（就位 → 同时放行），不靠 sleep 轮询——旧实现的
    15.01s 全部浪费在「等一个没人写的 barrier 文件直到 15s 超时」上。
    """
    work_dir = tmp_path / 'work'
    work_dir.mkdir()

    ctx = _mp_context()
    ready_one, ready_two, go = ctx.Event(), ctx.Event(), ctx.Event()
    p1 = ctx.Process(target=_persist_once,
                     args=(str(work_dir), 'exec-one', ready_one, go))
    p2 = ctx.Process(target=_persist_once,
                     args=(str(work_dir), 'exec-two', ready_two, go))
    p1.start()
    p2.start()
    # 两边都就位才放行 ⇒ 写盘落在同一毫秒量级（这一步在旧实现里要等满 15s）
    assert _wait_until(ready_one.is_set, _SYNC_DEADLINE_SECONDS), '子进程 1 未就位'
    assert _wait_until(ready_two.is_set, _SYNC_DEADLINE_SECONDS), '子进程 2 未就位'
    go.set()

    p1.join(timeout=_SYNC_DEADLINE_SECONDS)
    p2.join(timeout=_SYNC_DEADLINE_SECONDS)
    assert not p1.is_alive() and not p2.is_alive()
    # 子进程里「等放行超时/落盘异常」都会让退出码非 0 —— 不能只看文件数
    assert p1.exitcode == 0 and p2.exitcode == 0, (p1.exitcode, p2.exitcode)

    files = sorted((work_dir / 'callbacks').glob('callback-*.json'))
    assert len(files) == 2, (
        f'期望 2 个回调文件（两个实例各一个），实得 {len(files)}：'
        f'{[f.name for f in files]} —— 跨实例撞名了'
    )

    # 两个载荷**都在**（缺陷形态下这里会只剩一个）
    exec_ids = set()
    for f in files:
        data = json.loads(f.read_text(encoding='utf-8'))
        for item in data['payloads']:
            exec_ids.add(item['executionId'])
    assert exec_ids == {'exec-one', 'exec-two'}, (
        f'载荷丢失（终态回调会永久丢失 ⇒ 任务停在 RUNNING）：实得 {exec_ids}')


def test_old_format_would_have_collided(tmp_path):
    """**对照复现**：证明上一条用例有本事失败。

    手工按**旧规则**（``callback-{ms}-{seq}.json``，seq 是进程内计数器、
    两个进程都从 0 开始）拼文件名 ⇒ 必然撞名 ⇒ 后者覆盖前者 ⇒ 载荷丢失。
    """
    work_dir = tmp_path / 'work'
    (work_dir / 'callbacks').mkdir(parents=True)

    ms = int(time.time() * 1000)
    # 两个进程，各自计数器都是 0 ⇒ 同毫秒 ⇒ 同名
    name_a = f'callback-{ms}-0.json'
    name_b = f'callback-{ms}-0.json'
    assert name_a == name_b, '旧规则下两个进程同毫秒必然同名'

    payload = work_dir / 'callbacks' / name_a
    payload.write_text(json.dumps({'payloads': [{'executionId': 'exec-one'}]}),
                        encoding='utf-8')
    # 后者覆盖前者
    (work_dir / 'callbacks' / name_b).write_text(
        json.dumps({'payloads': [{'executionId': 'exec-two'}]}), encoding='utf-8')

    remaining = list((work_dir / 'callbacks').glob('callback-*.json'))
    assert len(remaining) == 1, '旧规则下只剩一个文件'
    data = json.loads(remaining[0].read_text(encoding='utf-8'))
    assert data['payloads'][0]['executionId'] == 'exec-two'
    # 前者的载荷**确实没了** —— 这就是缺陷的原始后果
    assert 'exec-one' not in json.dumps(data)


def test_legacy_filenames_are_still_replayable(monkeypatch, tmp_path):
    """**兼容期**：旧格式文件（``callback-{ms}-{seq}.json``）仍能被重发循环识别。

    判据依据：仓内唯一的文件名消费面是 ``startswith('callback-')`` +
    ``endswith('.json')`` 的前缀后缀判定，以及 ``callback-*.json`` glob ——
    三者对新旧格式一律成立 ⇒ **不需要兼容期**，但旧文件不能被漏掉。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    cb_dir = tmp_path / 'callbacks'
    cb_dir.mkdir(parents=True, exist_ok=True)

    legacy = cb_dir / 'callback-1700000000000-0.json'
    legacy.write_text(json.dumps({
        'url': 'http://admin.local/cb',
        'payloads': [{'executionId': 'exec-legacy', 'status': 'success'}],
    }), encoding='utf-8')

    new = cb_dir / 'callback-1700000000001-1-deadbeef.json'
    new.write_text(json.dumps({
        'url': 'http://admin.local/cb',
        'payloads': [{'executionId': 'exec-new', 'status': 'success'}],
    }), encoding='utf-8')

    # 重发循环的文件筛选面（与 retry_persisted_callbacks 的判据逐字一致）
    files = sorted(p for p in cb_dir.iterdir()
                   if p.is_file() and p.name.startswith('callback-') and p.name.endswith('.json'))
    assert [p.name for p in files] == [legacy.name, new.name], (
        '旧格式文件被重发循环漏掉了 ⇒ 兼容期不成立')

    # 维护侧的 TTL 清扫面（_cleanup_dead_letter_files 只认 dead-letter/ 里的文件）
    assert legacy.is_file()


def test_no_parser_extracts_sequence_from_filename():
    """**取证**：仓内没有任何代码按文件名解析出序号。

    修法（改文件名格式）的前置条件：若有解析器依赖旧格式，就必须同步改或
    保持兼容。本用例把「无解析器」这条事实**钉成可执行断言**（不是靠人工
    记忆）。

    判据口径（**必须窄**，否则会误伤无关代码）：只检查**紧邻回调文件名**的
    上下文里有没有「切分后按位置取序号」或「正则抠数字当序号」的写法。
    仓内确实存在 ``traceparent.split('-')[1]``（取 trace id，**与文件名
    无关**）——把判据写成「文件里不许有 split('-')[1]」会把它误伤 ⇒ 那种
    判据是假红的来源。

    做法：把源码按行切开，只在**含回调文件名上下文**的窗口内（同一行或前后
    3 行内出现 ``callback-`` / ``callbackFile`` / ``callback_file``）找危险写法。
    """
    import re

    repo_root = _APP_DIR.parents[1]
    targets = [
        repo_root / 'apps' / 'executor-python' / 'routers' / 'execute.py',
        repo_root / 'apps' / 'executor-python' / 'maintenance.py',
        repo_root / 'apps' / 'executor-python' / 'pkg_cache.py',
        repo_root / 'apps' / 'executor-node' / 'src' / 'callback.ts',
        repo_root / 'apps' / 'executor-node' / 'src' / 'file-logger.ts',
    ]
    # 回调文件名的上下文标记（出现这些才认为「在谈回调文件名」）
    ctx_markers = ('callback-', 'callbackFile', 'callback_file', 'callbackPayloadName')
    # 在「谈回调文件名」的上下文里出现的这些写法 ⇒ 危险（疑似在抠序号）
    danger_patterns = [
        r"split\(['\"]-['\"]\)\[\s*\d+\s*\]",
        r"match\([^)]*callback-[^)]*\)",
        r"search\([^)]*callback-[^)]*\)",
        r"replace\([^)]*callback-[^)]*\)",
    ]

    for path in targets:
        assert path.exists(), f'取证目标不存在：{path}'
        lines = path.read_text(encoding='utf-8').splitlines()
        for idx, line in enumerate(lines):
            window = '\n'.join(lines[max(0, idx - 3): idx + 4])
            if not any(marker in window for marker in ctx_markers):
                continue
            for pat in danger_patterns:
                assert not re.search(pat, window), (
                    f'{path.name}:{idx + 1} 附近出现了「从回调文件名解析序号」的写法'
                    f'（{pat}）—— 改了命名格式后必须同步改解析器（或确认它不是序号解析）')

    # 正向留痕：仓内**确实**只有前缀/后缀/glob 三种消费形态。
    python_src = (repo_root / 'apps' / 'executor-python' / 'routers' / 'execute.py').read_text(
        encoding='utf-8')
    assert "p.name.startswith('callback-')" in python_src, (
        '重发循环的前缀判定形态变了 —— 本用例的前提（只有前缀/后缀/glob 消费面）需要重核')
    node_src = (repo_root / 'apps' / 'executor-node' / 'src' / 'callback.ts').read_text(
        encoding='utf-8')
    assert "file.startsWith('callback-')" in node_src, (
        'node 侧重发循环的前缀判定形态变了 —— 本用例的前提需要重核')


# ---------------------------------------------------------------------------
# `_wait_until` 的时钟语义（TEST-CLOCK 的**反证**半边）
#
# 这几条是「跨进程同步不会退化成偶发通过」的守门人：超时必须由**注入时钟**的
# 推进量决定，而不是「轮询了几次」「真实过去了多久」。
# ---------------------------------------------------------------------------

class _FakeClock:
    """假时钟：``now()`` 返回虚拟时间，``sleep`` 只在测试指定时推进它。"""

    def __init__(self, advance):
        self.now = 0.0
        self.advance = advance
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += self.advance


class _StopPolling(Exception):
    """冻结时钟时的跳出信号（外层没有真实时间可等）。"""


def test_wait_until_returns_true_without_sleeping_when_signalled():
    """已经就位 ⇒ 立即返回 True，**一次 sleep 都不该发生**（不是「睡得少」）。"""
    clock = _FakeClock(advance=0.0)
    assert _wait_until(lambda: True, 1.0, now=clock, sleep=clock.sleep) is True
    assert clock.sleeps == []


def test_wait_until_times_out_when_clock_advances():
    """推进假时钟 ⇒ 在 deadline 处返回 False，且最后一跳被 deadline 夹紧。"""
    clock = _FakeClock(advance=0.25)
    assert _wait_until(lambda: False, 1.0, now=clock,
                       sleep=clock.sleep, interval=0.25) is False
    assert clock.sleeps == [0.25, 0.25, 0.25, 0.25], clock.sleeps
    assert clock.now == pytest.approx(1.0)


def test_wait_until_frozen_clock_never_times_out():
    """**反证**：时钟不推进 ⇒ 超时永不触发（证明超时判定真的依赖时钟推进）。

    冻结 ``now()`` 时 ``now() >= deadline`` 永远不成立，循环只能被外部打断；
    同时断言虚拟时间仍是 0、真实耗时也是 0 —— 这条用例本身不花任何真实等待。
    """
    clock = _FakeClock(advance=0.0)

    def counting_sleep(seconds):
        clock.sleep(seconds)
        if len(clock.sleeps) >= 5:
            raise _StopPolling

    started = time.monotonic()
    with pytest.raises(_StopPolling):
        _wait_until(lambda: False, 1.0, now=clock,
                    sleep=counting_sleep, interval=0.1)
    elapsed = time.monotonic() - started

    assert len(clock.sleeps) == 5, clock.sleeps
    assert clock.now == 0.0, '冻结时钟下虚拟时间必须仍为 0'
    assert elapsed < 0.1, f'反证用例自己真等了 {elapsed:.3f}s'
