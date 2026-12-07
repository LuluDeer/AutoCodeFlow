"""RT-LOG 反证：python 侧 LogStreamPusher 的出站凭据、行切分与 flush 竞态。

三条缺陷都是真实运行中复现过的（修复前用例转红）：

① 令牌未 await：``auth.get_current_token`` 是 ``async def``，首版
   ``_push_chunk`` 写的是 ``token = get_current_token()``——拿到的是 coroutine
   对象，``if not token`` 判空恒为假，于是 Authorization 头被拼成
   ``Bearer <coroutine object ...>``，admin-api 每个分片都 401，且 Python 只在
   事件循环回收时发一条 RuntimeWarning（生产日志里极易被淹没）。执行中完全
   看不到日志，静默失败。

② flush 自我取消：``flush()`` 开头 ``self.timer.cancel()``，而它**正是 timer
   任务自己调用的目标**（``delayed_flush`` → ``flush``）——cancel 掉当前任务
   后，下一个 await 抛 ``CancelledError``；它是 ``BaseException``，不被
   ``except Exception`` 捕获，于是 ``chunks`` 已经 ``clear()`` 却一条都没发出去
   = 静默丢日志（1s 定时器路径必然命中，即"执行中日志永远不出现"）。

③ 跨 chunk 半行被劈成两行 + 空行被过滤：``proc.stdout`` 按任意字节边界分片，
   首版对每个分片各 split 一次且 ``if sub_line`` 丢空行，行号与回调日志错位。
"""
import asyncio

import pytest

import log_stream_pusher as lsp
from log_stream_pusher import LogStreamPusher


class _FakeResponse:
    def __init__(self, status_code=200, text='ok'):
        self.status_code = status_code
        self.text = text


class _Recorder:
    """拦截出站请求，记录 (url, token, json)。"""

    def __init__(self, status_code=200):
        self.calls = []
        self.status_code = status_code

    async def __call__(self, client, method, url, *, token=None, headers=None, **kwargs):
        # 真实 HTTP 一定会挂起（socket I/O）；这里用 sleep(0) 造出同一个挂起点。
        # 这不是装饰：缺陷②（flush 自我取消）**只在有挂起点时才现形**——
        # CancelledError 是在下一个 await 处才抛出的，若假件一路不挂起，
        # 自我取消就"看起来没事"，反证用例会变成永真断言。
        await asyncio.sleep(0)
        self.calls.append({'url': url, 'token': token, 'json': kwargs.get('json')})
        return _FakeResponse(self.status_code)


class _ScriptedRecorder:
    """按预设序列返回响应或抛异常，用于验证失败回填、重试上限与 marker。"""

    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    async def __call__(self, client, method, url, *, token=None, headers=None, **kwargs):
        await asyncio.sleep(0)  # 保留挂起点，否则 CancelledError 分支不会现形
        self.calls.append({'url': url, 'token': token, 'json': kwargs.get('json')})
        outcome = self.outcomes.pop(0) if self.outcomes else _FakeResponse(200)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


@pytest.fixture
def pusher_env(monkeypatch):
    """把 pusher 的两个外部依赖（令牌 / 出站 HTTP）替换为可观测的假件。"""
    recorder = _Recorder()

    async def fake_get_current_token():
        return 'REAL-TOKEN'

    monkeypatch.setattr(lsp, 'get_current_token', fake_get_current_token)
    monkeypatch.setattr(lsp, 'request_with_self_heal', recorder)
    monkeypatch.setattr(
        lsp, 'build_admin_api_url', lambda path: f'http://admin.test/api{path}'
    )
    # get_http_client 在函数体内延迟导入（避免模块级环），故替换 scheduler 属性。
    import scheduler

    monkeypatch.setattr(scheduler, 'get_http_client', lambda: object())
    return recorder


def _run(coro):
    return asyncio.run(coro)


def test_token_is_awaited_not_a_coroutine(pusher_env):
    """① Authorization 必须是真实令牌，绝不能是 coroutine 对象。"""
    pusher = LogStreamPusher('exec-1')
    _run(pusher.add_line('hello'))
    _run(pusher.final_flush())

    assert len(pusher_env.calls) == 1
    call = pusher_env.calls[0]
    assert call['token'] == 'REAL-TOKEN'
    assert 'coroutine' not in str(call['token'])
    assert call['url'] == 'http://admin.test/api/executions/exec-1/logs'
    assert call['json'] == {'fromLine': 0, 'lines': ['hello']}


def test_timer_flush_actually_sends(pusher_env):
    """② 1s 定时器触发的 flush 必须真的把分片发出去（不得自我取消丢日志）。"""

    async def scenario():
        pusher = LogStreamPusher('exec-2')
        await pusher.add_line('auto-flushed')
        # 等定时器（flush_interval=1.0s）到点并完成。
        await asyncio.sleep(1.4)
        return pusher

    pusher = _run(scenario())

    assert len(pusher_env.calls) == 1, '定时器路径必须发出分片'
    assert pusher_env.calls[0]['json'] == {
        'fromLine': 0,
        'lines': ['auto-flushed'],
    }
    # 已发过的行不得在 final_flush 时重发。
    _run(pusher.final_flush())
    assert len(pusher_env.calls) == 1
    assert pusher.chunks == []


def test_timer_and_final_flush_do_not_double_send(pusher_env):
    """② final_flush 与定时器并发时，同一行不得发两次。"""

    async def scenario():
        pusher = LogStreamPusher('exec-3')
        await pusher.add_line('once')
        # 定时器与 final_flush 同时进场（此前两个 flush 会各自 splice 同一份
        # chunks，或前者被后者取消而整批丢失）。
        await asyncio.gather(pusher.final_flush(), pusher.final_flush())
        return pusher

    _run(scenario())

    sent_lines = [ln for c in pusher_env.calls for ln in c['json']['lines']]
    assert sent_lines == ['once']


def test_partial_line_across_chunks_is_one_line(pusher_env):
    """③ 一行被劈到两个分片里仍算一行。"""
    pusher = LogStreamPusher('exec-4')
    _run(pusher.add_output('partial-'))
    _run(pusher.add_output('line\n'))
    _run(pusher.final_flush())

    assert pusher_env.calls[0]['json'] == {
        'fromLine': 0,
        'lines': ['partial-line'],
    }
    assert pusher.get_current_line() == 1


def test_empty_lines_are_preserved(pusher_env):
    """③ 空行是真实日志行，不得被过滤（否则行号与回调日志错位）。"""
    pusher = LogStreamPusher('exec-5')
    _run(pusher.add_output('a\n\nb\n'))
    _run(pusher.final_flush())

    assert pusher_env.calls[0]['json'] == {'fromLine': 0, 'lines': ['a', '', 'b']}


def test_crlf_and_missing_trailing_newline(pusher_env):
    """③ \\r\\n 的 \\r 不得留在行尾；末行无换行符时由 final_flush 补发。"""
    pusher = LogStreamPusher('exec-6')
    _run(pusher.add_output('win\r\nline\r\n'))
    _run(pusher.add_output('tail-no-newline'))
    _run(pusher.final_flush())

    assert pusher_env.calls[0]['json'] == {
        'fromLine': 0,
        'lines': ['win', 'line', 'tail-no-newline'],
    }


def test_push_failure_does_not_raise(pusher_env):
    """推送失败只记 debug，绝不打断任务执行。"""

    async def failing(*args, **kwargs):
        raise RuntimeError('admin down')

    import log_stream_pusher

    original = log_stream_pusher.request_with_self_heal
    log_stream_pusher.request_with_self_heal = failing
    try:
        pusher = LogStreamPusher('exec-7')
        _run(pusher.add_line('x'))
        _run(pusher.final_flush())  # 不得抛出
    finally:
        log_stream_pusher.request_with_self_heal = original


def test_no_token_skips_without_raising(monkeypatch, pusher_env):
    """拿不到令牌时跳过发送（不抛），且不得发出空凭据请求。"""

    async def no_token():
        return None

    monkeypatch.setattr(lsp, 'get_current_token', no_token)
    pusher = LogStreamPusher('exec-8')
    _run(pusher.add_line('x'))
    _run(pusher.final_flush())

    assert pusher_env.calls == []


@pytest.mark.asyncio
async def test_no_token_requeues_and_resends_when_token_recovers(
        pusher_env, monkeypatch):
    """无令牌时原片回填；令牌恢复后补发原片，不产生丢行 marker。"""
    tokens = iter([None, 'RECOVERED'])

    async def token_seq():
        return next(tokens, 'RECOVERED')

    monkeypatch.setattr(lsp, 'get_current_token', token_seq)
    pusher = LogStreamPusher('exec-notoken-recover')
    await pusher.add_line('buffered')

    await pusher.flush()  # 无令牌：不得发空凭据请求，原片留在队列里
    assert pusher_env.calls == []
    assert pusher.chunks and pusher.chunks[0]['lines'] == ['buffered']

    await pusher.flush()  # 令牌恢复：补发原片
    assert len(pusher_env.calls) == 1
    assert pusher_env.calls[0]['token'] == 'RECOVERED'
    assert pusher_env.calls[0]['json'] == {
        'fromLine': 0,
        'lines': ['buffered'],
    }
    assert all('dropped' not in c['json']['lines'][0] for c in pusher_env.calls)
    assert pusher.chunks == []


@pytest.mark.asyncio
async def test_no_token_at_final_flush_leaves_visible_marker(
        pusher_env, monkeypatch, caplog):
    """final_flush 仍无令牌：不空发 HTTP，但在本地流留下可见 marker 且保留可补发片。"""
    import logging

    caplog.set_level(logging.WARNING, logger='log_stream_pusher')

    async def no_token():
        return None

    monkeypatch.setattr(lsp, 'get_current_token', no_token)
    pusher = LogStreamPusher('exec-notoken-final')
    await pusher.add_line('line-a')
    await pusher.add_line('line-b')

    await pusher.final_flush()

    assert pusher_env.calls == [], '无令牌不得发出空凭据请求'
    marker_text = pusher.chunks[0]['lines'][0]
    assert marker_text == lsp.NO_TOKEN_MARKER_TEMPLATE.format(n=2), marker_text
    logs = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any(marker_text in msg for msg in logs), logs


@pytest.mark.asyncio
async def test_no_token_stops_after_attempt_cap_without_marker_recursion(
        pusher_env, monkeypatch, caplog):
    """令牌全程缺失：最多尝试 MAX_PUSH_ATTEMPTS 次；marker 丢了不再生成 marker。"""
    import logging

    caplog.set_level(logging.WARNING, logger='log_stream_pusher')

    async def no_token():
        return None

    monkeypatch.setattr(lsp, 'get_current_token', no_token)
    pusher = LogStreamPusher('exec-notoken-cap')
    pusher._schedule_flush = lambda: None
    await pusher.add_line('only-line')

    for _ in range(lsp.MAX_PUSH_ATTEMPTS):
        await pusher.flush()
    assert pusher.chunks == [], '到上限后原片应被丢弃，不再回填'
    assert pusher_env.calls == []

    # 下一轮推 marker；marker 自身没有 token 时也不能无限生成新 marker。
    for _ in range(lsp.MAX_PUSH_ATTEMPTS):
        await pusher.flush()
    assert pusher.chunks == []
    assert pusher_env.calls == []
    warns = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert sum('log lines dropped because executor token was unavailable' in m
               for m in warns) == 1, warns


@pytest.mark.asyncio
async def test_no_token_does_not_consume_5xx_retry_budget(
        pusher_env, monkeypatch):
    """无令牌与 5xx 的重试预算互不占用：两次无令牌 + 两次 5xx 后仍能成功。"""
    tokens = iter([None, None, 'TOKEN', 'TOKEN', 'TOKEN'])

    async def token_seq():
        return next(tokens, 'TOKEN')

    scripted = _ScriptedRecorder([
        _FakeResponse(500, 'admin busy'),
        _FakeResponse(500, 'admin busy'),
        _FakeResponse(201),
    ])
    monkeypatch.setattr(lsp, 'get_current_token', token_seq)
    monkeypatch.setattr(lsp, 'request_with_self_heal', scripted)

    pusher = LogStreamPusher('exec-notoken-5xx')
    pusher._schedule_flush = lambda: None
    await pusher.add_line('x')

    for _ in range(2):
        await pusher.flush()  # 两次无令牌：不发 HTTP，不消耗 push failures
    assert scripted.calls == []

    for _ in range(3):
        await pusher.flush()  # 两次 5xx + 一次成功
    assert len(scripted.calls) == 3
    assert all(c['json'] == {'fromLine': 0, 'lines': ['x']}
               for c in scripted.calls)
    assert not any('dropped' in c['json']['lines'][0] for c in scripted.calls)


def test_backpressure_drops_oldest(pusher_env):
    """背压：超过 max_chunks_in_memory 时丢最旧分片（内存有界）。"""
    pusher = LogStreamPusher('exec-9')

    async def scenario():
        for i in range(1001):  # 1000 行 = 10 片；第 11 片挤掉第 1 片
            await pusher.add_line(f'l{i}')
        await pusher.final_flush()

    _run(scenario())

    bodies = [c['json'] for c in pusher_env.calls]
    # R125：首发是**一行 marker**（占用第一条被丢行的行号 0），其后才是真实切片。
    assert bodies[0]['fromLine'] == 0
    assert 'dropped by local backpressure' in bodies[0]['lines'][0]
    real = [b for b in bodies if 'dropped by local backpressure' not in b['lines'][0]]
    assert real[0]['fromLine'] == 100
    assert sum(len(b['lines']) for b in real) == 901


# ---------------------------------------------------------------------------
# R123：**字节**级背压（R94-A1 遗留：只有条数上限、无字节上限）
#
# 改前的算式：条数上限 10 片 × 100 行 = 1000 行；单行上限 1 MB（execute.py:753）
# ⇒ 内存上界 ≈ **1 GB/执行**，单次 POST body 上界 ≈ **100 MB**。
# 条数上限**不构成字节安全边界**，这两个用例钉住新加的两道字节闸。
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_buffer_bytes_are_bounded_by_byte_budget() -> None:
    """200 行 × 64 KB = 12.8 MB 全塞进缓冲 → 必须被字节预算截住（改前 12.8 MB 全驻留）。"""
    pusher = LogStreamPusher('exec-bytes')
    line = 'x' * (64 * 1024)
    for _ in range(200):
        await pusher.add_line(line)

    assert pusher._buffered_bytes <= lsp.MAX_BUFFERED_BYTES, (
        f'缓冲字节 {pusher._buffered_bytes} 超过预算 {lsp.MAX_BUFFERED_BYTES}',
    )
    # 预算生效的直接后果：切片被丢，行数不再等于全部输入
    buffered_lines = sum(len(c['lines']) for c in pusher.chunks)
    assert buffered_lines < 200, '字节预算未生效：200 行全部驻留'
    # 且**保留的是尾部**（失败原因几乎总在最后几行）
    last = pusher.chunks[-1]['lines'][-1]
    assert last == line


@pytest.mark.asyncio
async def test_single_chunk_is_bounded_by_bytes_not_just_line_count() -> None:
    """每行 300 KB × 5 行（条数远未到 100）→ 仍须按字节切成多片。"""
    pusher = LogStreamPusher('exec-chunk')
    line = 'y' * (300 * 1024)
    for _ in range(5):
        await pusher.add_line(line)

    assert len(pusher.chunks) > 1, '只在条数上切片：5×300KB 全挤进同一片（150 KB→1.5 MB 超 MAX_BYTES_PER_CHUNK）'
    for chunk in pusher.chunks:
        assert chunk['bytes'] <= lsp.MAX_BYTES_PER_CHUNK, (
            f'单片字节 {chunk["bytes"]} 超过 {lsp.MAX_BYTES_PER_CHUNK}',
        )


def test_byte_accounting_resets_on_flush(pusher_env) -> None:
    """flush 把切片取走后，字节记账必须归零（否则失败重试会重复计入、提前触发丢弃）。"""
    pusher = LogStreamPusher('exec-reset')

    _run(pusher.add_line('a' * 1024))
    assert pusher._buffered_bytes == 1024
    _run(pusher.flush())
    assert pusher._buffered_bytes == 0, 'flush 后字节记账未归零'


def test_utf8_len_counts_bytes_not_chars() -> None:
    """中文 1 字符 = 3 字节 —— 记账必须是**字节**，否则 3 倍低估（同 R115 的教训）。"""
    assert lsp._utf8_len('abc') == 3
    assert lsp._utf8_len('中') == 3
    assert lsp._utf8_len('中文') == 6


# ---------------------------------------------------------------------------
# R124：**片内行号必须连续**（admin 按 `fromLine + i` 落库）
#
# 来自 R116 分析里的一条洞察：admin 的 `appendLogChunk` 用 `fromLine + i` 决定每行落哪个
# 行号。所以**一个片里的 lines 必须是连续行号**——只要片内出现缺口，后面所有行都会被写到
# 错位的位置上，而且**没有任何报错**（admin 只会照它算出来的行号写）。
#
# 当前实现天然满足（片是 append-only 的连续块），但这条不变式**没有被任何用例钉住**：
# 将来若把缓冲改成「扁平 (lineNo, text) 列表 + 按需切片」，丢行就会在扁平列表里留下缺口，
# 朴素切片会立刻产出带缺口的片 —— 这类重写很容易做，而后果是静默的数据错位。
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_chunks_are_contiguous_so_admin_line_numbers_stay_correct() -> None:
    """丢行发生之后，**存活片的 fromLine 仍与内容严格连续**。"""
    pusher = LogStreamPusher('exec-contig')
    pusher._schedule_flush = lambda: None

    # 1100 行 ⇒ 跨过 1000 行上限 ⇒ 头部的片会被丢弃
    for i in range(1100):
        await pusher.add_line(f'line-{i}')

    assert len(pusher.chunks) == pusher.max_chunks_in_memory
    for prev, nxt in zip(pusher.chunks, pusher.chunks[1:]):
        assert nxt['fromLine'] == prev['fromLine'] + len(prev['lines']), (
            f'片间缺口：{prev["fromLine"]}+{len(prev["lines"])} != {nxt["fromLine"]}',
        )

    # 更强的一条：每片的 (fromLine + i) 必须等于该行**真实的行号**（内容里编码了行号）
    for chunk in pusher.chunks:
        for offset, text in enumerate(chunk['lines']):
            assert text == f'line-{chunk["fromLine"] + offset}', (
                f'行号错位：片 fromLine={chunk["fromLine"]} offset={offset} 期望 line-{chunk["fromLine"] + offset}，实际 {text}',
            )


@pytest.mark.asyncio
async def test_pushed_payload_preserves_true_line_numbers_after_drops(pusher_env) -> None:
    """从**出站请求体**验证：丢行之后推给 admin 的 (fromLine, lines) 仍然自洽。"""
    pusher = LogStreamPusher('exec-wire')

    for i in range(1100):
        await pusher.add_line(f'line-{i}')
    await pusher.flush()

    assert pusher_env.calls, '没有发出任何请求'
    for call in pusher_env.calls:
        body = call['json']
        from_line = body['fromLine']
        # R125：marker 行不是真实日志行，跳过（它有自己的断言，见下一条用例）
        if 'dropped by local backpressure' in body['lines'][0]:
            continue
        for offset, text in enumerate(body['lines']):
            # admin 会把它写到 fromLine + offset —— 必须与内容里的真实行号一致
            assert text == f'line-{from_line + offset}', (
                f'出站体行号错位：fromLine={from_line} offset={offset} 期望 line-{from_line + offset}，实际 {text}',
            )


@pytest.mark.asyncio
async def test_drops_emit_a_visible_marker_line_at_the_gap(pusher_env) -> None:
    """丢行必须在流里**留下一行可见说明**，且落在缺口所在的行号上。"""
    pusher = LogStreamPusher('exec-marker')

    for i in range(1001):  # 第 11 片挤掉第 1 片（行 0..99）
        await pusher.add_line(f'l{i}')
    await pusher.flush()

    bodies = [c['json'] for c in pusher_env.calls]
    markers = [b for b in bodies if 'dropped by local backpressure' in b['lines'][0]]
    assert len(markers) == 1, '丢行没有产生 marker 行 —— 实时视图里会是一个静默缺口'
    m = markers[0]
    # 一行成片；行号 = 第一条被丢行（0），这样它正好落在缺口位置
    assert len(m['lines']) == 1
    assert m['fromLine'] == 0
    assert '100 log lines dropped' in m['lines'][0], m['lines'][0]

    # marker 之后的真实切片行号**不受影响**（每片自带 fromLine）
    real = [b for b in bodies if b is not m]
    assert real[0]['fromLine'] == 100
    for body in real:
        for off, text in enumerate(body['lines']):
            assert text == f'l{body["fromLine"] + off}'


@pytest.mark.asyncio
async def test_marker_is_emitted_once_per_flush_episode(pusher_env) -> None:
    """同一轮里的多次丢行合并成**一条** marker（不是每次丢都加一行）。"""
    pusher = LogStreamPusher('exec-marker2')

    for i in range(1300):  # 丢 300 行，跨 3 个片
        await pusher.add_line(f'l{i}')
    await pusher.flush()

    bodies = [c['json'] for c in pusher_env.calls]
    markers = [b for b in bodies if 'dropped by local backpressure' in b['lines'][0]]
    assert len(markers) == 1
    assert '300 log lines dropped' in markers[0]['lines'][0], markers[0]['lines'][0]


# ---------------------------------------------------------------------------
# EN-03：推送失败语义与 executor-node 对齐——失败回填队首重发，重试耗尽才丢并
# 留 push-failure marker（不再 debug 后静默丢行）。
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_transient_push_failure_requeues_and_resends(pusher_env, monkeypatch):
    """瞬时失败（5xx）→ 失败片连同未尝试的片回填队首，下一次 flush 按原顺序重发，一行不少。"""
    scripted = _ScriptedRecorder([
        _FakeResponse(200),               # 片1（fromLine 0）成功
        _FakeResponse(503, 'admin busy'),  # 片2（fromLine 100）首次失败
        _FakeResponse(200),               # 重发片2 成功
        _FakeResponse(200),               # 片3（fromLine 200）成功
    ])
    monkeypatch.setattr(lsp, 'request_with_self_heal', scripted)

    pusher = LogStreamPusher('exec-en03-retry')
    for i in range(250):
        await pusher.add_line(f'l{i}')

    await pusher.flush()  # 片1 成功、片2 失败 → 片2/片3 回填
    assert [c['json']['fromLine'] for c in scripted.calls] == [0, 100]

    await pusher.flush()  # 重发片2、片3
    bodies = [c['json'] for c in scripted.calls]
    assert [b['fromLine'] for b in bodies] == [0, 100, 100, 200]
    assert bodies[1]['lines'] == bodies[2]['lines'], '重发的必须是同一片（内容与行号不变）'
    delivered = bodies[0]['lines'] + bodies[2]['lines'] + bodies[3]['lines']
    assert delivered == [f'l{i}' for i in range(250)], '250 行必须全部送达且按顺序'
    assert pusher.chunks == []
    # 未到重试上限、最终全部成功 → 不得产生任何 marker
    assert all('dropped' not in b['lines'][0] for b in bodies)


@pytest.mark.asyncio
async def test_persistent_failure_emits_push_failure_marker(
        pusher_env, monkeypatch, caplog):
    """同一片失败 MAX_PUSH_ATTEMPTS 次后丢弃，下一次 flush 推一行 push-failure marker。"""
    import logging

    caplog.set_level(logging.WARNING, logger='log_stream_pusher')
    scripted = _ScriptedRecorder([
        _FakeResponse(500, 'admin down'),
        _FakeResponse(500, 'admin down'),
        _FakeResponse(500, 'admin down'),
        _FakeResponse(200),  # marker
    ])
    monkeypatch.setattr(lsp, 'request_with_self_heal', scripted)

    pusher = LogStreamPusher('exec-en03-drop')
    await pusher.add_line('only-line')

    for _ in range(lsp.MAX_PUSH_ATTEMPTS):
        await pusher.flush()
    assert len(scripted.calls) == lsp.MAX_PUSH_ATTEMPTS
    assert pusher.chunks == [], '到上限后该片应被丢弃，不再回填'

    # 首次失败必须从 debug 升到 warn（每执行限 1 条），不得静默。
    warns = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any('Failed to push log chunk' in m for m in warns), warns

    # 缓冲已空但缺口有记账 → 下一次 flush 必须推 marker（旧实现直接 return）。
    await pusher.flush()
    bodies = [c['json'] for c in scripted.calls]
    marker = bodies[-1]
    assert marker['fromLine'] == 0, marker
    assert len(marker['lines']) == 1
    assert 'dropped after repeated push failures' in marker['lines'][0], marker['lines'][0]
    assert '1 log lines dropped' in marker['lines'][0], marker['lines'][0]


@pytest.mark.asyncio
async def test_4xx_is_retried_not_silently_dropped(pusher_env, monkeypatch):
    """4xx 不再只 debug 后静默丢弃——必须像网络异常一样回填重发。"""
    scripted = _ScriptedRecorder([
        _FakeResponse(400, 'bad request'),
        _FakeResponse(201),
    ])
    monkeypatch.setattr(lsp, 'request_with_self_heal', scripted)

    pusher = LogStreamPusher('exec-en03-4xx')
    await pusher.add_line('x')
    await pusher.flush()
    assert len(scripted.calls) == 1, '失败片应回填，不得静默推进到下一片或丢弃'

    await pusher.flush()
    assert len(scripted.calls) == 2
    assert all(c['json'] == {'fromLine': 0, 'lines': ['x']} for c in scripted.calls)


@pytest.mark.asyncio
async def test_success_path_emits_no_marker(pusher_env):
    """EN-03 回归：全量推送成功不得产生背压或失败 marker。"""
    pusher = LogStreamPusher('exec-en03-clean')
    for i in range(150):
        await pusher.add_line(f'l{i}')
    await pusher.flush()

    bodies = [c['json'] for c in pusher_env.calls]
    assert bodies, '没有发出请求'
    assert all('dropped' not in b['lines'][0] for b in bodies), bodies
    assert sum(len(b['lines']) for b in bodies) == 150



# ---------------------------------------------------------------------------
# R18/task-74：单行必须按**字符**（Unicode 码点）截到 admin 的 512k 上限。
#
# 改前实测：512001 / 900000 字符的单行原样进入 lines[]（长度 512001 / 900000），
# admin `AppendLogChunkDto.lines` 的 `@MaxLength(512_000)` 会让**整片** 400
# （同片最多 99 行正常日志一起丢）。截断 marker 也必须在 512k 预算内。
# ---------------------------------------------------------------------------


def test_admin_log_line_max_chars_constant_is_admin_cap() -> None:
    """哨兵：常量必须是 admin `LOG_LINE_MAX_LENGTH` 的 512000（跨端闸见 parity 文件）。"""
    assert lsp.ADMIN_LOG_LINE_MAX_CHARS == 512_000


@pytest.mark.asyncio
async def test_r18_exact_512000_passes_through(pusher_env) -> None:
    """512000 字符的单行原样通过（不截断、无 marker）。"""
    pusher = LogStreamPusher('exec-r18-exact')
    line = 'x' * lsp.ADMIN_LOG_LINE_MAX_CHARS
    await pusher.add_line(line)
    await pusher.final_flush()

    assert pusher_env.calls[0]['json'] == {'fromLine': 0, 'lines': [line]}


@pytest.mark.asyncio
async def test_r18_512001_is_clipped_with_marker_and_original_length(pusher_env) -> None:
    """512001 字符截到 ≤512000，且含 clipped marker 与被截断的原长度。"""
    pusher = LogStreamPusher('exec-r18-512001')
    await pusher.add_line('x' * 512_001)
    await pusher.final_flush()

    sent = pusher_env.calls[0]['json']['lines'][0]
    assert len(sent) == lsp.ADMIN_LOG_LINE_MAX_CHARS, 'marker 必须已从 512k 预算里预留'
    assert 'clipped' in sent
    assert 'original 512001' in sent


@pytest.mark.asyncio
async def test_r18_900000_is_clipped(pusher_env) -> None:
    """900000 字符同样截到 ≤512000 且保留原长度。"""
    pusher = LogStreamPusher('exec-r18-900000')
    await pusher.add_line('y' * 900_000)
    await pusher.final_flush()

    sent = pusher_env.calls[0]['json']['lines'][0]
    assert len(sent) <= lsp.ADMIN_LOG_LINE_MAX_CHARS
    assert 'clipped' in sent
    assert 'original 900000' in sent


@pytest.mark.asyncio
async def test_r18_long_partial_without_newline_is_bounded(pusher_env) -> None:
    """超长无换行单行不得把半行缓冲堆到 OOM：到上限即按一行发出并截断。

    改前：add_output 只按 \n 切分，巨型无换行输出会一直堆在 self._partial，
    直到 final_flush 才成行——内存峰值已经发生。本用例在 add_output 返回后
    立即断言缓冲清零，改前转红。
    """
    pusher = LogStreamPusher('exec-r18-huge-partial')
    await pusher.add_output('x' * (lsp.ADMIN_LOG_LINE_MAX_CHARS + 100))

    assert pusher._partial == '', '半行缓冲必须被上限截住，不能无限增长'
    await pusher.final_flush()
    sent = pusher_env.calls[0]['json']['lines']
    assert len(sent) == 1
    assert len(sent[0]) <= lsp.ADMIN_LOG_LINE_MAX_CHARS
    assert 'clipped' in sent[0]


@pytest.mark.asyncio
async def test_r18_mixed_lines_still_pack(pusher_env) -> None:
    """一行超长 + 多行正常仍能装片，所有出站行都不超限。"""
    pusher = LogStreamPusher('exec-r18-mixed')
    heads = [f'head-{i}' for i in range(5)]
    tails = [f'tail-{i}' for i in range(5)]
    for line in heads:
        await pusher.add_line(line)
    await pusher.add_line('z' * 900_000)
    for line in tails:
        await pusher.add_line(line)
    await pusher.final_flush()

    bodies = [c['json'] for c in pusher_env.calls]
    all_lines = [line for body in bodies for line in body['lines']]
    assert len(all_lines) == len(heads) + 1 + len(tails)
    assert all_lines[:5] == heads
    assert len(all_lines[5]) <= lsp.ADMIN_LOG_LINE_MAX_CHARS
    assert 'original 900000' in all_lines[5]
    assert all_lines[6:] == tails
    assert bodies[0]['fromLine'] == 0


@pytest.mark.asyncio
async def test_r18_byte_budget_uses_clipped_length(pusher_env) -> None:
    """字节预算按**截断后**长度算：900k→512k 后仍可与 200k 行同片。"""
    pusher = LogStreamPusher('exec-r18-budget')
    pusher._schedule_flush = lambda: None
    await pusher.add_line('z' * 900_000)
    await pusher.add_line('w' * 200_000)

    assert len(pusher.chunks) == 1, '旧逻辑按 900000 记账会把第二行挤到新片'
    assert pusher.chunks[0]['bytes'] == 712_000
    assert len(pusher.chunks[0]['lines'][0]) == lsp.ADMIN_LOG_LINE_MAX_CHARS


@pytest.mark.asyncio
async def test_r18_clip_counts_unicode_code_points(pusher_env) -> None:
    """按码点截断：512001 个 emoji 不切裂 surrogate（python len 即码点）。"""
    pusher = LogStreamPusher('exec-r18-codepoints')
    await pusher.add_line('😀' * 512_001)
    await pusher.final_flush()

    sent = pusher_env.calls[0]['json']['lines'][0]
    assert len(sent) == lsp.ADMIN_LOG_LINE_MAX_CHARS
    assert 'original 512001' in sent
    sent.encode('utf-8')  # 若切裂 surrogate 会抛 UnicodeEncodeError


@pytest.mark.asyncio
async def test_r18_marker_longer_than_tiny_cap_is_truncated(monkeypatch) -> None:
    """边界：max_chars 比 marker 还短时只返回 marker 前缀，绝不超长。"""
    monkeypatch.setattr(lsp, 'ADMIN_LOG_LINE_MAX_CHARS', 10)
    pusher = LogStreamPusher('exec-r18-tiny-cap')
    pusher._schedule_flush = lambda: None
    await pusher.add_line('x' * 100)

    line = pusher.chunks[0]['lines'][0]
    assert len(line) <= 10
    assert line.startswith('... [')
