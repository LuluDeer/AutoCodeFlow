import asyncio
import re
import time
from pathlib import Path

import pytest
from tenacity import RetryError
import httpx
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch, MagicMock
from scheduler import _send_heartbeat, heartbeat_task, _http_client_by_loop
# ARCH-33（ADR-016）：控制面命令分派模块（命令执行/回报路径的桩目标）
import commands as commands_module
# LOOP-TICK-DEDUP：pull 循环等待面的**唯一**实现（本文件的 mixin 薄委托给它）
from ._pull_loop import PULL_LOOP_GUARD_SECONDS, FastPullLoopHarness


def test_get_http_client_pins_trust_env_false(monkeypatch):
    """NETOPT-E P3-4: 共享 pull/heartbeat client 必须 trust_env=False（内部
    通道不经系统代理）；被误删/改成 True 时本测试立即红。"""
    captured = {}

    def factory(*args, **kwargs):
        captured.update(kwargs)
        return object()

    monkeypatch.setattr("scheduler.httpx.AsyncClient", factory)
    _http_client_by_loop.clear()
    client = _get_http_client_for_test()
    assert captured.get("trust_env") is False
    assert captured.get("timeout") == 10.0
    _http_client_by_loop.clear()


def _get_http_client_for_test():
    # get_http_client 需要 running loop；pytest-asyncio 同步用例下没有。
    # 用 asyncio.run 包装，模拟生产调用上下文。
    import asyncio
    import scheduler
    return asyncio.run(_get_in_loop())


async def _get_in_loop():
    import scheduler
    return scheduler.get_http_client()


def create_mock_response(status_code: int = 200) -> httpx.Response:
    """Create a mock httpx.Response with a request object."""
    request = httpx.Request("POST", "http://test.com")
    return httpx.Response(status_code, request=request)


class _HeartbeatClock:
    """心跳等待面的假时钟：记账 + 推进虚拟时间，占用 0 实秒。

    ``advance=None`` ⇒ 每次 sleep 推进「被请求的秒数」（正常时钟）；
    ``advance=0.0`` ⇒ 时钟**永不推进**（反证用：证明重试/超时不靠墙钟）。
    """

    def __init__(self, advance=None):
        self.now = 0.0
        self.sleeps = []
        self.advance = advance

    def __call__(self):
        return self.now

    async def sleep(self, seconds):
        seconds = float(seconds)
        self.sleeps.append(seconds)
        self.now += seconds if self.advance is None else self.advance


def _stub_heartbeat_cpu_sample(monkeypatch, value=12.5):
    """心跳 CPU 采样窗口（``psutil.cpu_percent(1)`` 真等 1s）换成立即返回。

    ``interval=1`` 的生产契约由 ``TestHeartbeatCpuSampling`` 单独钉住；其余心跳
    用例只关心载荷/重试/健康语义，没必要为一次采样真等 1s（单文件曾有 10+ 个
    这样的 1s）。
    """
    import scheduler as scheduler_module

    monkeypatch.setattr(
        scheduler_module, '_heartbeat_cpu_percent', lambda interval=1: value)


def _install_heartbeat_clock(monkeypatch, *, advance=None):
    """把心跳路径的两处真实等待换成可注入替身——**不 patch ``asyncio.sleep``**。

    * ``_send_heartbeat.retry.sleep``：tenacity 解析并持有的 sleep 对象。生产默认
      就是 ``scheduler._heartbeat_retry_sleep``（逐字等价 ``await asyncio.sleep``），
      由 ``@retry(sleep=...)`` 这个公开构造参数接入 ⇒ 这里是**显式**替换点。
    * ``scheduler._heartbeat_cpu_percent``：``psutil.cpu_percent(interval=1)`` 的
      1s 采样窗口（每次尝试 1s）。``interval=1`` 的生产契约由
      ``TestHeartbeatCpuSampling`` 单独钉住，重试用例不必为此真等。

    换成假时钟后，退避秒数照常被生产 wait 策略算出并记录，只是不再真等。
    """
    import scheduler as scheduler_module

    clock = _HeartbeatClock(advance=advance)
    monkeypatch.setattr(scheduler_module._send_heartbeat.retry, 'sleep', clock.sleep)
    _stub_heartbeat_cpu_sample(monkeypatch)
    return clock


class TestHeartbeatRetry:
    """ERR-04: Test heartbeat retry mechanism with tenacity.

    TEST-CLOCK（审计 test-suite.md P5）：本组用例原来靠 tenacity 的
    ``wait_exponential`` 真等（1s→2s + 0~2s 抖动，单文件 13.4s），且每次尝试还要
    真跑 ``psutil.cpu_percent(1)`` 的 1s 采样。现在时钟从 ``_install_heartbeat_clock``
    注入：**秒数照算、断言照旧、墙钟归零**。
    """

    @pytest.mark.asyncio
    async def test_heartbeat_retries_on_connection_error(self, monkeypatch):
        """Test that heartbeat retries on connection errors."""
        clock = _install_heartbeat_clock(monkeypatch)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(side_effect=[
            httpx.ConnectError("Connection refused"),
            httpx.ConnectError("Connection refused"),
            create_mock_response(200),
        ])

        started = time.monotonic()
        await _send_heartbeat(mock_client, "test-token")
        elapsed = time.monotonic() - started

        # Should have retried 3 times (initial + 2 retries)
        assert mock_client.post.call_count == 3
        # 两次失败 ⇒ 两次退避，且落在生产 wait 策略的区间（1s / 2s 基值 + 0~2s 抖动）
        assert len(clock.sleeps) == 2, clock.sleeps
        assert 1.0 <= clock.sleeps[0] <= 3.0, clock.sleeps
        assert 2.0 <= clock.sleeps[1] <= 4.0, clock.sleeps
        # 虚拟时间确实被这些退避推进（不是「sleep 被调用几次」这种弱断言）
        assert clock.now == pytest.approx(sum(clock.sleeps))
        # 反证：这些秒数没有真等（改造前这条用例墙钟 6.71s）
        assert elapsed < 1.0, f'仍在真等：{elapsed:.2f}s'

    @pytest.mark.asyncio
    async def test_heartbeat_retries_on_timeout(self, monkeypatch):
        """Test that heartbeat retries on timeout."""
        clock = _install_heartbeat_clock(monkeypatch)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(side_effect=[
            httpx.TimeoutException("Timed out"),
            create_mock_response(200),
        ])

        started = time.monotonic()
        await _send_heartbeat(mock_client, "test-token")
        elapsed = time.monotonic() - started

        # Should have retried twice
        assert mock_client.post.call_count == 2
        assert len(clock.sleeps) == 1, clock.sleeps
        assert 1.0 <= clock.sleeps[0] <= 3.0, clock.sleeps
        assert clock.now == pytest.approx(clock.sleeps[0])
        assert elapsed < 1.0, f'仍在真等：{elapsed:.2f}s'

    @pytest.mark.asyncio
    async def test_heartbeat_stops_after_max_retries(self, monkeypatch):
        """Test that heartbeat stops retrying after max attempts."""
        clock = _install_heartbeat_clock(monkeypatch)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(side_effect=[
            httpx.ConnectError("Connection refused"),
            httpx.ConnectError("Connection refused"),
            httpx.ConnectError("Connection refused"),
        ])

        # 实施轮 #15：耗尽重试后**必须抛出**（RetryError），不能返回 None。
        # 返回 None 会让调用方以为心跳成功 → /health 把「与中台失联」报成
        # 健康。这条断言就是那个语义的守门人。
        started = time.monotonic()
        with pytest.raises(RetryError):
            await _send_heartbeat(mock_client, "test-token")
        elapsed = time.monotonic() - started

        # Should have tried exactly 3 times (stop_after_attempt(3))
        assert mock_client.post.call_count == 3
        # 3 次尝试 ⇒ 2 次退避（第 3 次失败后 stop，不再 sleep）
        assert len(clock.sleeps) == 2, clock.sleeps
        assert 1.0 <= clock.sleeps[0] <= 3.0, clock.sleeps
        assert 2.0 <= clock.sleeps[1] <= 4.0, clock.sleeps
        assert elapsed < 1.0, f'仍在真等：{elapsed:.2f}s'

    @pytest.mark.asyncio
    async def test_heartbeat_retry_budget_is_attempt_counted_not_clock_driven(self, monkeypatch):
        """**反证**：假时钟**不推进**时，重试次数与退避序列必须一字不变。

        生产 ``stop`` 是 ``stop_after_attempt(3)``（次数语义），所以时钟推进与否只
        影响「等了多久」，不影响「试几次」。若哪天有人把 stop 改成
        ``stop_after_delay``，这条立刻红——那才是真的依赖时钟推进。
        """
        clock = _install_heartbeat_clock(monkeypatch, advance=0.0)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(side_effect=[
            httpx.ConnectError("Connection refused"),
            httpx.ConnectError("Connection refused"),
            httpx.ConnectError("Connection refused"),
        ])

        with pytest.raises(RetryError):
            await _send_heartbeat(mock_client, "test-token")

        assert mock_client.post.call_count == 3
        assert len(clock.sleeps) == 2, clock.sleeps
        assert clock.now == 0.0, '时钟不推进时虚拟时间必须仍为 0'

    def test_heartbeat_backoff_schedule_is_production_wait(self):
        """退避时长必须由**生产 wait 策略**算出：1/2/4/8(cap) + 0~2s 抖动。"""
        import scheduler as scheduler_module
        from tenacity import RetryCallState

        retrying = scheduler_module._send_heartbeat.retry
        expected_base = [1.0, 2.0, 4.0, 8.0, 8.0, 8.0]
        for attempt, base in enumerate(expected_base, start=1):
            state = RetryCallState(retry_object=retrying, fn=None, args=(), kwargs={})
            state.attempt_number = attempt
            value = retrying.wait(state)
            assert base <= value <= base + 2.0, (attempt, value)

    @pytest.mark.asyncio
    async def test_heartbeat_sleep_seam_defaults_to_asyncio_sleep(self, monkeypatch):
        """默认注入面必须仍是 ``asyncio.sleep``（生产行为逐字不变）。"""
        import scheduler as scheduler_module

        assert scheduler_module._send_heartbeat.retry.sleep is scheduler_module._heartbeat_retry_sleep
        seen = []

        async def fake_asyncio_sleep(seconds):
            seen.append(seconds)

        monkeypatch.setattr(scheduler_module.asyncio, 'sleep', fake_asyncio_sleep)
        await scheduler_module._heartbeat_retry_sleep(0.25)
        assert seen == [0.25]

    @pytest.mark.asyncio
    async def test_heartbeat_success_on_first_attempt(self, monkeypatch):
        """Test that heartbeat succeeds immediately when connection works."""
        clock = _install_heartbeat_clock(monkeypatch)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))

        await _send_heartbeat(mock_client, "test-token")

        # Should have been called only once
        assert mock_client.post.call_count == 1
        # 首次成功 ⇒ 一次退避都没有（不是「至少没真等」而是「根本没等」）
        assert clock.sleeps == []

    @pytest.mark.asyncio
    async def test_heartbeat_without_token(self, monkeypatch):
        """Test that heartbeat works without authentication token."""
        _install_heartbeat_clock(monkeypatch)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))

        await _send_heartbeat(mock_client, "")

        # Verify headers don't include Authorization
        call_args = mock_client.post.call_args
        headers = call_args.kwargs.get('headers', {})
        assert 'Authorization' not in headers

    @pytest.mark.asyncio
    async def test_heartbeat_task_uses_configured_interval(self, monkeypatch):
        """心跳**节拍**：先等满 `settings.heartbeat_interval_seconds`，再打一次心跳。

        TEST-CLOCK（审计 test-suite.md P5「心跳间隔」）：等待点从模块级单点
        `scheduler._heartbeat_interval_sleep` 注入，不再 patch 全局
        `asyncio.sleep`（那会把同一事件循环里测试自己的等待一起变成空转）。
        断言的是**节拍顺序**（睡 → 打 → 再睡），不是「sleep 被调了几次」。
        """
        import scheduler as scheduler_module

        monkeypatch.setattr(scheduler_module.settings, 'heartbeat_interval_seconds', 7)

        events = []

        async def fake_interval_sleep(seconds):
            events.append(('sleep', seconds))
            if len(events) >= 3:  # 第二轮节拍时取消，避免真进第三轮
                raise asyncio.CancelledError

        async def fake_heartbeat_once():
            events.append(('heartbeat', None))

        monkeypatch.setattr(scheduler_module, '_heartbeat_interval_sleep', fake_interval_sleep)
        monkeypatch.setattr(scheduler_module, '_heartbeat_once', fake_heartbeat_once)

        with pytest.raises(asyncio.CancelledError):
            await heartbeat_task()

        assert events == [
            ('sleep', 7),          # 先等一个完整间隔
            ('heartbeat', None),   # 到点才打心跳
            ('sleep', 7),          # 再等下一轮
        ]


class TestHeartbeatCpuSampling:
    """R4-C P3: cpu_percent(interval=1) blocked the event loop for a full
    second on every heartbeat; sampling now runs in a worker thread."""

    @pytest.mark.asyncio
    async def test_cpu_sampling_executed_with_interval_via_thread(self):
        with patch('scheduler.psutil.cpu_percent', return_value=42.0) as cpu_mock, \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=10.0)
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))

            await _send_heartbeat(mock_client, "test-token")

        # positional interval=1 — dispatched through asyncio.to_thread
        assert cpu_mock.call_args.args == (1,)


class TestHeartbeatSelfHeal:
    """R11 (round-11, port of executor-node R10 gap #3): a 401 on the
    heartbeat (admin rotated our per-executor token out from under us) must
    trigger ONE force_token_refresh + retry within the same attempt instead of
    waiting for the 30-minute scheduled refresh."""

    @pytest.mark.asyncio
    async def test_heartbeat_401_heals_and_retries_once(self, monkeypatch):
        import auth as auth_module
        monkeypatch.setattr(
            auth_module, 'force_token_refresh', AsyncMock(return_value='fresh-token')
        )
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(side_effect=[
            create_mock_response(401),
            create_mock_response(200),
        ])
        with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            await _send_heartbeat(mock_client, 'stale-token')

        # exactly one auth retry: first attempt stale, second the healed token
        assert mock_client.post.call_count == 2
        first = mock_client.post.call_args_list[0].kwargs['headers']
        second = mock_client.post.call_args_list[1].kwargs['headers']
        assert first['Authorization'] == 'Bearer stale-token'
        assert second['Authorization'] == 'Bearer fresh-token'

    @pytest.mark.asyncio
    async def test_heartbeat_401_unchanged_token_adds_no_auth_retry(self, monkeypatch):
        # force_token_refresh yields the SAME token (admin unreachable /
        # idempotent reuse) — the helper adds no retry, so the only posts are
        # tenacity's own transient-failure attempts (3) on the persistent 401.
        import auth as auth_module
        monkeypatch.setattr(
            auth_module, 'force_token_refresh', AsyncMock(return_value='same-token')
        )
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(401))
        # TEST-CLOCK：不再 patch 全局 `asyncio.sleep`（那会把同一事件循环里测试
        # 自己的等待也变成空转），改成注入心跳退避的假时钟。
        clock = _install_heartbeat_clock(monkeypatch)
        with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            # 实施轮 #15：耗尽重试后抛 RetryError（不再被 retry_error_callback
            # 吞成正常返回——那会让 /health 在持续 401 时报「健康」）。
            with pytest.raises(RetryError):
                await _send_heartbeat(mock_client, 'same-token')

        assert mock_client.post.call_count == 3
        # 持续 401 走的是 tenacity 的 3 次尝试（不是 auth 重试）⇒ 2 次退避照算
        assert len(clock.sleeps) == 2, clock.sleeps


class TestHeartbeatTokenHashAdoption:
    """R9 (round-9, W3): heartbeat responses echo the stored tokenHash
    ({code,message,data:{tokenHash}}) — the executor must adopt it so the
    per-execution callback-token HMAC key follows admin-side rotations."""

    @pytest.mark.asyncio
    async def test_heartbeat_adopts_token_hash_from_envelope(self, monkeypatch):
        import auth as auth_module
        _stub_heartbeat_cpu_sample(monkeypatch)  # 采样窗口 1s 与本节无关
        monkeypatch.setattr(auth_module, '_executor_token_hash', None)
        response = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'tokenHash': 'hb-hash'}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=response)

        await _send_heartbeat(mock_client, 'test-token')

        assert auth_module.get_executor_token_hash() == 'hb-hash'

    @pytest.mark.asyncio
    async def test_heartbeat_without_tokenhash_leaves_state(self, monkeypatch):
        import auth as auth_module
        _stub_heartbeat_cpu_sample(monkeypatch)  # 采样窗口 1s 与本节无关
        monkeypatch.setattr(auth_module, '_executor_token_hash', 'keep-me')
        mock_client = AsyncMock()
        # Bare 200 response with no JSON body at all (as create_mock_response)
        mock_client.post = AsyncMock(return_value=create_mock_response(200))

        await _send_heartbeat(mock_client, 'test-token')

        assert auth_module.get_executor_token_hash() == 'keep-me'


class TestHeartbeatRunningExecutionIds:
    """E1 (CONSISTENCY round, port of executor-node STALE-01): admin's
    recoverStaleExecutions grants liveness protection ONLY to executors that
    report runningExecutionIds — a missing field means "legacy executor, never
    reported" and skips the protection (scheduler.service.ts:631), which got
    python executors' prepare stages (git clone + venv, up to ~600s) misjudged
    FAILED. The field must therefore ALWAYS be present (empty list = reported
    & idle), mirror the live-execution registry, and be capped at
    MAX_RUNNING_EXECUTION_IDS (10000, node parity — NETOPT-C P2-1)."""

    async def _capture_body(self, mock_client):
        with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            await _send_heartbeat(mock_client, 'test-token')
        return mock_client.post.call_args.kwargs['json']

    @pytest.mark.asyncio
    async def test_heartbeat_includes_live_execution_ids(self):
        import routers.execute as execute_module
        execute_module.register_live_execution('exec-hb-1')
        execute_module.register_live_execution('exec-hb-2')

        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        body = await self._capture_body(mock_client)

        assert sorted(body['runningExecutionIds']) == ['exec-hb-1', 'exec-hb-2']

    @pytest.mark.asyncio
    async def test_heartbeat_idle_reports_empty_list(self):
        # importing routers.execute installs the real provider (module wiring);
        # an empty registry must still send [] — never omit the field
        import routers.execute  # noqa: F401
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        body = await self._capture_body(mock_client)

        assert 'runningExecutionIds' in body
        assert body['runningExecutionIds'] == []

    @pytest.mark.asyncio
    async def test_heartbeat_caps_running_execution_ids_at_max(self):
        """NETOPT-C P2-1 对齐：封顶值 = MAX_RUNNING_EXECUTION_IDS（10000），
        **不是** 200。

        反证（本用例的原意）：旧实现截断到 200，故「注册 250 个 → 上报 200 个」
        曾是期望行为。若这里回退成 200，并发 >200 的第 201+ 个在跑执行会从
        心跳里消失，admin stale sweep 的活性判据（id 是否在数组里）随之失配，
        健康长跑的任务被提前恢复成 FAILED——正是 E1 引入该字段要消灭的误判。
        故此处断言「250 个 id 必须**全部**上报」，200 会被这条用例直接判红。
        """
        import routers.execute as execute_module
        for i in range(250):
            execute_module.register_live_execution(f'exec-{i:03d}')

        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        body = await self._capture_body(mock_client)

        assert len(body['runningExecutionIds']) == 250, (
            'NETOPT-C P2-1: 并发 >200 时 ids 必须全部上报（旧 200 封顶会让'
            '第 201+ 个在跑执行失去 stale sweep 的活性宽限）'
        )

    @pytest.mark.asyncio
    async def test_heartbeat_cap_matches_node_and_admin_bound(self):
        """三端同值守卫：python 封顶必须 === node/admin 的 10000。

        跨端漂移是本次缺陷的根因（python 抄了个不存在的 "node parity" 200），
        故这里把「执行器侧封顶」与「中台采纳上界」钉在一起：任一端改数而另一端
        不改，本用例立即红。node 侧对应常量见 apps/executor-node/src/scheduler.ts
        的 MAX_RUNNING_EXECUTION_IDS，admin 侧见 executor.service.ts 同名常量。
        """
        import scheduler as scheduler_module
        assert scheduler_module.MAX_RUNNING_EXECUTION_IDS == 10_000

        # 与 admin/node 源码里的常量逐字比对（读源码而非硬编码单一数字：两端都改才绿）
        repo_root = Path(__file__).resolve().parents[3]
        admin_service = (
            repo_root
            / 'apps' / 'admin-api' / 'src' / 'modules' / 'executor' / 'executor.service.ts'
        )
        node_scheduler = (
            repo_root / 'apps' / 'executor-node' / 'src' / 'scheduler.ts'
        )
        for path, label in ((admin_service, 'admin-api'), (node_scheduler, 'executor-node')):
            source = path.read_text(encoding='utf-8')
            assert re.search(r'MAX_RUNNING_EXECUTION_IDS\s*=\s*10_000', source), (
                f'{label} 的 MAX_RUNNING_EXECUTION_IDS 不再是 10_000——'
                f'与 python 侧封顶漂移（{path}）'
            )

    @pytest.mark.asyncio
    async def test_heartbeat_overflow_is_trimmed_to_cap(self):
        """超过封顶时截到 MAX_RUNNING_EXECUTION_IDS（而非无界上报）。

        反证有牙：封顶本身仍必须存在——无界上报会把心跳体推向 admin 的 1mb
        body 上限（413 → 中台判执行器 OFFLINE，比少报 id 更严重）。
        """
        import scheduler as scheduler_module
        import routers.execute as execute_module

        provider_calls = []

        def _huge_provider():
            provider_calls.append(1)
            return [f'exec-{i:05d}' for i in range(scheduler_module.MAX_RUNNING_EXECUTION_IDS + 37)]

        original = execute_module.list_active_execution_ids
        try:
            scheduler_module.register_running_execution_ids_provider(_huge_provider)
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)
            assert len(body['runningExecutionIds']) == scheduler_module.MAX_RUNNING_EXECUTION_IDS
        finally:
            # provider 是模块级粘性状态，必须还原，否则污染后续用例
            scheduler_module.register_running_execution_ids_provider(original)

    @pytest.mark.asyncio
    async def test_heartbeat_provider_failure_degrades_to_empty_list(self):
        """反证：provider 抛异常时上报 []，绝不整条心跳失败。

        心跳是活性上报的**唯一**通道——若 provider 抖动导致心跳请求本身失败，
        中台会在 30s×3 窗口后把执行器判 OFFLINE，派发静默停止，代价远大于
        少报一轮 id。
        """
        import scheduler as scheduler_module

        def _boom():
            raise RuntimeError('registry corrupted')

        original = scheduler_module._running_execution_ids_provider
        try:
            scheduler_module.register_running_execution_ids_provider(_boom)
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)
            assert body['runningExecutionIds'] == []
        finally:
            scheduler_module.register_running_execution_ids_provider(original)

    @pytest.mark.asyncio
    async def test_heartbeat_provider_non_list_degrades_to_empty_list(self):
        """反证：provider 返回非列表（如 dict/None）时同样收敛为 []。"""
        import scheduler as scheduler_module

        original = scheduler_module._running_execution_ids_provider
        try:
            scheduler_module.register_running_execution_ids_provider(lambda: {'not': 'a list'})
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)
            assert body['runningExecutionIds'] == []
        finally:
            scheduler_module.register_running_execution_ids_provider(original)


class TestHeartbeatReservedSlots:
    """E-01-RPT（生产实证：RPA5 执行器在中台恒显「当前运行任务 1/10」「活性上报
    0 条，与运行计数 1 不一致」，而该设备上并没有在执行的任务）。

    根因：E-01 让 pull 循环在发起 25s 长轮询【之前】先原子预留一个槽位
    （try_reserve_running_slot），预留计入同一个 running 账本——所以
    runningTaskCount 诚实包含它。但 runningExecutionIds 来自另一个账本
    （_live_executions），空闲执行器稳态就是「1 + []」。两个数字都对，却度量了
    不同的东西。修法：把「预留中」的槽位数单独上报（reservedSlots），中台据此
    把「已占槽位」换算成「实际运行 = runningTaskCount − reservedSlots」。

    字段必须**始终发送**（含 0）——缺席 = 旧版执行器未上报，中台回落旧口径。
    """

    async def _capture_body(self, mock_client):
        with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            await _send_heartbeat(mock_client, 'test-token')
        return mock_client.post.call_args.kwargs['json']

    @pytest.mark.asyncio
    async def test_heartbeat_reports_reserved_slots_always_present(self):
        import scheduler as scheduler_module
        scheduler_module._pull_reserved_slots = 0

        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        body = await self._capture_body(mock_client)

        # 始终发送（含 0）——缺席会让中台无法区分「旧执行器」与「无预留」。
        assert 'reservedSlots' in body
        assert body['reservedSlots'] == 0

    @pytest.mark.asyncio
    async def test_heartbeat_reports_active_pull_reservation(self):
        """反证生产现场：预留 1 + 活性 0 —— 两个字段必须同处一份心跳，中台才能
        靠 reservedSlots 把「1/10」还原成「实际运行 0」。"""
        import scheduler as scheduler_module
        import routers.execute  # noqa: F401 - 装上真实 provider（空注册表）
        # 忠实复刻 pull_task 的预留两连：账本 +1（runningTaskCount 的来源）
        # 与预留计数 +1（reservedSlots 的来源）——两者必须同点发生。
        assert scheduler_module.try_reserve_running_slot() is True
        scheduler_module._track_pull_reservation()

        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        body = await self._capture_body(mock_client)

        assert body['reservedSlots'] == 1
        assert body['runningTaskCount'] == 1
        assert body['runningExecutionIds'] == []
        scheduler_module._pull_reserved_slots = 0
        scheduler_module.running_count = 0

    @pytest.mark.asyncio
    async def test_heartbeat_reports_disk_usage_when_measurable(self):
        """A7（第四轮审计）：磁盘水位随心跳透出（admin 既有 diskUsage 列）。

        计量成功 → 字段在（0-100）；计量失败（OSError/total<=0）→ 整个键
        缺席 =「未上报」（admin 保留 DB 旧值），不得伪装成 0%。"""
        import shutil

        import scheduler as scheduler_module

        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=create_mock_response(200))
        with patch('scheduler.psutil.cpu_percent', return_value=1.0),              patch('scheduler.psutil.virtual_memory') as mem_mock,              patch.object(scheduler_module.shutil, 'disk_usage') as du_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            du_mock.return_value = SimpleNamespace(
                total=100.0, used=73.0, free=27.0)
            await _send_heartbeat(mock_client, 'test-token')
        body = mock_client.post.call_args.kwargs['json']
        assert body['diskUsage'] == 73.0  # (total-free)/total = (100-27)/100

        # 计量失败 → 键缺席（未上报语义，不是 0）
        mock_client2 = AsyncMock()
        mock_client2.post = AsyncMock(return_value=create_mock_response(200))
        with patch('scheduler.psutil.cpu_percent', return_value=1.0),              patch('scheduler.psutil.virtual_memory') as mem_mock,              patch.object(scheduler_module.shutil, 'disk_usage',
                          side_effect=OSError('statfs failed')):
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            await _send_heartbeat(mock_client2, 'test-token')
        body2 = mock_client2.post.call_args.kwargs['json']
        assert 'diskUsage' not in body2

    def test_reservation_tracking_is_clamped_at_zero(self):
        """反证：预留计数是纯防御性的 0/1 量——重复撤销不得变成负数（负数上报会
        让中台算出比真值大的「实际运行数」，比误报不一致更糟）。"""
        import scheduler as scheduler_module
        scheduler_module._pull_reserved_slots = 0

        scheduler_module._untrack_pull_reservation()
        assert scheduler_module.get_pull_reserved_slots() == 0

        scheduler_module._track_pull_reservation()
        assert scheduler_module.get_pull_reserved_slots() == 1
        scheduler_module._untrack_pull_reservation()
        scheduler_module._untrack_pull_reservation()
        assert scheduler_module.get_pull_reserved_slots() == 0


class TestHeartbeatTaskSandbox:
    """S4-C4（协议 v9，沙箱姿态在控制面可见）：心跳必须**恒发** ``taskSandbox``。

    缺陷：``TASK_SANDBOX`` 此前只在执行器本地读一次，**不上报**，于是「某台机器
    到底在不在 fail-closed 沙箱里」只能 SSH 上机看环境变量——「默认关」是运维的
    显式取舍还是疏忽，在控制面上不可区分，安全评审无法进行。

    本侧与 node 侧、与 v7/v8 两键的口径**刻意相反**：``deployedApps`` /
    ``installedPackages`` / ``registrationConflict`` 因「本侧没有该事实」而恒省略
    （fail-honest），而沙箱姿态是**本机配置的直接回显**——``settings.task_sandbox``
    就是真值，没有「不知道」这回事，故恒发送（含空串）。

    三态纪律：``''`` = 已上报且直跑（**一个真值**，不是「没上报」）；
    ``'bwrap'`` = 已上报且沙箱；**键缺席** = 未上报（只会来自旧执行器）。
    把空串省略掉，中台就会把「确认直跑」显示成「不知道」——那是本项的失败模式。
    """

    async def _capture_body(self, mock_client):
        with patch('scheduler.psutil.cpu_percent', return_value=1.0), \
             patch('scheduler.psutil.virtual_memory') as mem_mock:
            mem_mock.return_value = SimpleNamespace(percent=2.0)
            await _send_heartbeat(mock_client, 'test-token')
        return mock_client.post.call_args.kwargs['json']

    @pytest.mark.asyncio
    async def test_default_posture_is_reported_as_direct_run(self):
        """默认 ``''``：键必须在，且值为空串——不是缺席。"""
        import scheduler as scheduler_module

        with patch.object(scheduler_module.settings, 'task_sandbox', ''):
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)

        assert 'taskSandbox' in body
        assert body['taskSandbox'] == ''

    @pytest.mark.asyncio
    async def test_bwrap_posture_is_reported_verbatim(self):
        """配置了沙箱：原样上报 ``'bwrap'``（这是本项要让它可见的那一态）。"""
        import scheduler as scheduler_module

        with patch.object(scheduler_module.settings, 'task_sandbox', 'bwrap'):
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)

        assert body['taskSandbox'] == 'bwrap'

    @pytest.mark.asyncio
    async def test_protocol_out_of_domain_value_never_leaks_onto_the_wire(self):
        """反证：协议外的取值（'docker' 等）绝不发上线缆。

        真实运行下 config.py 的 pydantic 校验器会在**启动期**拒绝非法
        TASK_SANDBOX（进程起不来），此处用 patch 绕过校验器，模拟「有人改了
        校验器却忘了归一」的形态——上报面必须自己收敛到 ''，否则协议 enum 闸
        （protocol.json HeartbeatPayload.taskSandbox）会拒整条心跳。
        """
        import scheduler as scheduler_module

        with patch.object(scheduler_module.settings, 'task_sandbox', 'docker'):
            mock_client = AsyncMock()
            mock_client.post = AsyncMock(return_value=create_mock_response(200))
            body = await self._capture_body(mock_client)

        assert body['taskSandbox'] == ''


class TestVersionDriftWarning:
    """EXE-VER-1: 中心端 EXECUTOR_MIN_VERSION 门禁开启且本执行器版本低于下限时，
    心跳响应回显 versionCompliant=false —— 执行器据此打节流告警（10 分钟一条）；
    门禁关闭时回显恒 true，零开销零告警。"""

    @pytest.mark.asyncio
    async def test_heartbeat_body_carries_executor_version(self, monkeypatch):
        import scheduler as scheduler_module
        _stub_heartbeat_cpu_sample(monkeypatch)  # 采样窗口 1s 与载荷无关
        response = create_mock_response(200)
        mock_client = AsyncMock()
        mock_client.post = AsyncMock(return_value=response)

        await _send_heartbeat(mock_client, 'test-token')

        body = mock_client.post.call_args.kwargs['json']
        assert body['version'] == scheduler_module.EXECUTOR_VERSION

    @pytest.mark.asyncio
    async def test_warn_helper_throttles_to_one_per_window(self, monkeypatch):
        # 时钟注入：time.monotonic() 基点随进程/机器而异（CI runner 新启动
        # 时仅数秒——`now - 0.0 < 600s` 会让首次告警也被节流，本机开机久则
        # 侥幸通过，曾致本地绿 CI 红的假阴性）。固定 now 与 clock 注入后
        # 断言与运行环境解耦；不用 caplog（传播链配置差异同理）。
        import scheduler as scheduler_module
        monkeypatch.setattr(scheduler_module.time, 'monotonic', lambda: 1_000_000.0)
        monkeypatch.setattr(scheduler_module, '_last_version_drift_warn_at', 0.0)
        warns: list = []
        monkeypatch.setattr(
            scheduler_module.logger, 'warning',
            lambda msg, *a, **k: warns.append(msg % a if a else msg),
        )
        payload = {'versionCompliant': False, 'minVersion': '1.3.0'}

        scheduler_module._warn_version_drift_if_noncompliant(payload)
        scheduler_module._warn_version_drift_if_noncompliant(payload)
        # 超过节流窗（重置节流时间戳）→ 允许下一条
        monkeypatch.setattr(scheduler_module, '_last_version_drift_warn_at', 0.0)
        scheduler_module._warn_version_drift_if_noncompliant(payload)

        drift = [w for w in warns if 'Version drift' in w]
        assert len(drift) == 2
        assert '1.3.0' in drift[0]

    @pytest.mark.asyncio
    async def test_compliant_or_unshaped_payloads_never_warn(self, monkeypatch):
        import scheduler as scheduler_module
        monkeypatch.setattr(scheduler_module, '_last_version_drift_warn_at', 0.0)
        warns: list = []
        monkeypatch.setattr(
            scheduler_module.logger, 'warning',
            lambda msg, *a, **k: warns.append(msg % a if a else msg),
        )

        for payload in (None, {}, {'versionCompliant': True, 'minVersion': '1.3.0'}):
            scheduler_module._warn_version_drift_if_noncompliant(payload)

        assert not [w for w in warns if 'Version drift' in w]


# ---------------------------------------------------------------------------
# LOOP-TICK（2026-12-02）：pull 循环用例不再「真等 1.4s 墙钟」
#
# ## 1.4s 到底花在哪（实测，window=1.4s / 空轮响应）
#
#   pull 请求轮数 = 3；循环内 `_pull_loop_sleep` 3 次、累计 1.56s
#   （单次 0.655 / 0.315 / 0.591）；相邻轮间隔 0.656 / 0.316。
#
# 也就是说 1.4s **全部**是循环自己的节拍等待：PULL-CADENCE 把循环体首行的固定
# `sleep(1)` 拆成了「异常指数退避 / 立即返回空轮的小退避（200ms–1s + 抖动）」，
# 而测试替身 `request_with_self_heal` 是内存返回（往返 ~0s），于是每轮都命中
# `round_elapsed < 200ms` 那条分支 ⇒ 每轮都真等 0.2–1s。**没有**任何一轮在
# 做被测的事：轮次本身是微秒级。
#
# ## 替法（纯测试侧，生产零改动）
#
# 循环唯一的等待点已经是显式注入面 `scheduler._pull_loop_sleep`（模块属性，
# 调用点按模块全局查找），所以不需要在生产代码加 seam：
#   * `_pull_loop_sleep` → 记一笔 + `await asyncio.sleep(0)`：立即返回，但**必须
#     真的让出一次事件循环**——否则「本轮无需退避」的分支（满载/真长轮询空轮/
#     领到任务后 continue）配上内存替身会变成无 await 的空转，把等待协程饿死。
#   * 终止条件从「时长」换成「轮数」：pull 请求替身每被调一次记一轮，够数就
#     set 一个 `asyncio.Event`；`_run_loop_briefly(rounds)` 等这个事件（
#     `Event.wait`），等到就取消循环。**不猜测要跑多久**。
#   * 硬超时兜底：循环被短路 ⇒ 事件永不 set ⇒ 用例**红**（AssertionError），
#     不挂住套件、也不假绿。
#   * 断言保留「循环真的跑过」：`_run_loop_briefly` 自身断言
#     `_rounds_seen >= rounds`；`rounds=2` 意味着**第 1 轮已完整跑完**（accept /
#     回调 / 账本全部落地）且第 2 轮已在飞——不是「函数被调过」。
#
# LOOP-TICK-DEDUP（2026-12-02 第二轮）：上面这套语义与 `tests/_pull_loop.py`
# 的 `FastPullLoopHarness` 是同一份契约。此前两处各写了一遍（mixin 走类继承、
# harness 走实例组合）；现在**实现只有 harness 一份**，`_FastPullLoopMixin`
# 只做装配 + 旧字段名投影 + `_run_loop_briefly` → `run(wait_effect=False)`
# 的转译（见该类 docstring）。判据（轮数 / 事件 / guard / 注入面）与断言信息
# 均未变；19 处 `_run_loop_briefly()` 调用点零改动。
# ---------------------------------------------------------------------------

# 兜底硬超时：正常应 ~毫秒级（2 轮内存往返）。取 5s 只用于「循环没跑起来」
# 时把挂住变成一条明确的失败。**唯一实现在 `tests/_pull_loop.py`**，这里只是
# 旧名的别名（本文件的注释与故障文案按这个名字读）。
_PULL_LOOP_GUARD_SECONDS = PULL_LOOP_GUARD_SECONDS


def _fast_pull_loop_timeout_message(harness, rounds, wait_effect):
    """mixin 侧的兜底超时文案（LOOP-TICK-DEDUP：逐字沿用改造前的措辞）。

    交给 `FastPullLoopHarness(..., timeout_message=...)`，因此「去重」没有顺手
    改掉断言的报错信息；文案读的是 harness 账本（`rounds_seen`），与判定同源。
    """
    return (
        f'pull 循环在 {_PULL_LOOP_GUARD_SECONDS}s 内只发了 {harness.rounds_seen} '
        f'轮 pull（预期 ≥{rounds}）——循环没真的跑起来'
    )


class _FastPullLoopMixin:
    """把 pull_task 的等待面换成「轮次事件」的夹具（0 墙钟秒）。

    LOOP-TICK-DEDUP（2026-12-02 第二轮）：簿记 / 事件 / 兜底 / 注入面
    （patch `scheduler._pull_loop_sleep`）**只有一份实现** ——
    `tests/_pull_loop.py::FastPullLoopHarness`。本 mixin 只剩三层薄包装：

      ① `_install_fast_pull_loop`：类继承式的装配入口（构造 harness + 保留
         改造前「先清账」的入口 `_init_fast_pull_loop`）；
      ② 便利字段的只读投影（`loop_sleeps` / `_rounds_seen` / `_rounds_target`
         / `_rounds_event`）：名字与改造前逐字一致，实体在 harness；
      ③ `_run_loop_briefly(rounds=2)`：翻成 `harness.run(rounds=...,
         wait_effect=False)` —— 本组用例断言的是第 1 轮副作用，不等 effect
         事件（原实现也没有 effect 事件）。

    差异只剩**文案**：`reset_message` / `timeout_message` 由构造参数注入，
    两侧报错信息逐字不变。19 处 `_run_loop_briefly()` 调用点与既有字段 /
    方法签名全部未改（调用点改动数 = 0）。
    """

    # 账本实体（FastPullLoopHarness 实例），由 `_install_fast_pull_loop` 装配。
    _loop = None

    # -- 便利字段（只读投影：名字保持改造前的样子，实体在 harness）-------------

    @property
    def loop_sleeps(self):
        """退避序列（如需断言「哪些轮发生了退避」可直接看；本组用例不断言它）。"""
        return self._loop.sleeps

    @property
    def _rounds_seen(self):
        return self._loop.rounds_seen

    @property
    def _rounds_target(self):
        return self._loop.rounds_target

    @property
    def _rounds_event(self):
        return self._loop.rounds_event

    def _init_fast_pull_loop(self):
        """复位轮次账本（实现在 `FastPullLoopHarness.reset`）。"""
        if self._loop is not None:
            self._loop.reset()

    def _install_fast_pull_loop(self, monkeypatch):
        """把 `_pull_loop_sleep` 换成「记账 + 让出一次事件循环」。"""
        self._loop = FastPullLoopHarness(
            monkeypatch,
            guard_seconds=_PULL_LOOP_GUARD_SECONDS,
            reset_message='轮次账本未复位——先调 _setup_common/_install_fast_pull_loop',
            timeout_message=_fast_pull_loop_timeout_message,
        )
        # harness 构造时已 reset 一次；这里再走一次旧入口，保留改造前
        # 「install = 清账 + 装等待面」的语义（两步之间没有 await，幂等）。
        self._init_fast_pull_loop()

    def _count_pull_round(self):
        """pull 请求替身入口调用：记一轮，够数就唤醒等待方。"""
        self._loop.count_round()

    async def _run_loop_briefly(self, rounds=2):
        """跑到「第 rounds 轮已发出 pull」为止再取消循环（0 墙钟）。

        rounds=2 ⇒ 第 1 轮**完整跑完**（该轮的 accept/回调/账本已落地）且第 2
        轮已在途，因此各用例对第 1 轮副作用的断言（账本、预留上报、命令执行顺
        序）都成立；比旧写法 `asyncio.sleep(1.4)` 更强也更稳。
        """
        await self._loop.run(rounds=rounds, wait_effect=False)


class TestPullDispatch(_FastPullLoopMixin):
    """ARCH-32（ADR-015）+ E-01（P1）预留槽位: pull 派发循环——先原子预留
    一个执行槽位（与 push 派发同一 running 账本）再发长轮询，长轮询窗口内
    push 派发抢不走最后一个空槽；载荷走与 push 完全相同的 accept_execution
    （slot_pre_reserved=True，预留即正式占用）。400（真失败）仍补发 failed
    回调；429（防御路径，账本异常/竞态残余）释放预留但绝不回调 failed。"""

    def _reset_running_count(self):
        import scheduler as scheduler_module
        scheduler_module.running_count = 0

    async def _setup_common(self, monkeypatch, resp):
        """Patch token/pull 通道：token 走内存 mock（真实 _fetch_token 会向
        admin 发起网络请求——在 localhost 拒连缓慢的机器上会吃掉整个测试时
        间窗，曾致本地绿 CI 红的假阴性），pull 请求返回给定响应。

        LOOP-TICK：同时装上「轮次事件」夹具——`_pull_loop_sleep` 不再真等
        （见 `_FastPullLoopMixin`），本替身每被调一次记一轮并唤醒
        `_run_loop_briefly`。"""
        import scheduler as scheduler_module
        self._install_fast_pull_loop(monkeypatch)
        token_mock = AsyncMock(return_value='static-token')
        monkeypatch.setattr(scheduler_module, 'get_current_token', token_mock)

        async def fake_heal(client, method, url, **kwargs):
            self._count_pull_round()
            # PULL-CADENCE：循环不再固定 sleep(1)，同一测试窗口内会出现**多轮**
            # 长轮询。这些用例的断言对象是「长轮询进行中的那一刻」，故只记录
            # **第一轮**（后续轮次的账本已被上一轮领取的正式占用改变，不该
            # 覆盖首轮的观测值）。
            if not hasattr(self, 'pull_request_kwargs'):
                self.pull_request_kwargs = kwargs
                self.count_during_pull = scheduler_module.get_running_count()
                # E-01-RPT: 同时捕获长轮询【进行中】的预留上报值。
                self.reserved_during_pull = scheduler_module.get_pull_reserved_slots()
            # 真长轮询会 await 网络 IO；内存替身必须自己让出一次事件循环。
            await asyncio.sleep(0)
            return resp

        monkeypatch.setattr(scheduler_module, 'request_with_self_heal', fake_heal)

    @pytest.mark.asyncio
    async def test_pull_loop_reserves_slot_then_delivers_payload(self, monkeypatch):
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-77', 'task': {'id': 't1'},
                                    'params': {}, 'traceparent': '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        accept_calls = {}

        def fake_accept(req, tp=None, slot_pre_reserved=False):
            accept_calls['req'] = req
            accept_calls['tp'] = tp
            accept_calls['slot_pre_reserved'] = slot_pre_reserved
            return {'status': 'accepted'}

        monkeypatch.setattr(execute_module, 'accept_execution', fake_accept)

        await self._run_loop_briefly()

        # 预留后发起 pull：长轮询进行中账本已 +1（心跳 runningTaskCount 同源）
        assert self.count_during_pull == 1
        # E-01-RPT: 同一时刻必须上报 reservedSlots=1——否则中台只能看到
        # 「计数 1 + 活性 0 条」并恒亮不一致告警（RPA5 生产现象）。
        assert self.reserved_during_pull == 1
        assert self.pull_request_kwargs.get('json', {}).get('waitMs') == 25000
        assert accept_calls['req'].executionId == 'exec-77'
        assert accept_calls['tp'] == '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
        # 预留即正式占用：accept 必须收到预留模式标记，且 pull 循环不再释放
        # （账本保持 +1，由执行完成路径归还）
        assert accept_calls['slot_pre_reserved'] is True
        assert scheduler_module.get_running_count() == 1
        self._reset_running_count()

    @pytest.mark.asyncio
    async def test_pull_loop_reports_reservation_during_long_poll(self, monkeypatch):
        """E-01-RPT: 长轮询【进行中】必须上报 reservedSlots=1——这正是生产现场
        「runningTaskCount=1 + runningExecutionIds=[]」里那个 1 的来源，也是中台
        能把它从「实际运行数」里扣除的唯一依据。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        scheduler_module._pull_reserved_slots = 0
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'task': None}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        monkeypatch.setattr(execute_module, 'accept_execution', MagicMock())

        await self._run_loop_briefly()

        # 空窗口归还后归零（否则中台会把空闲执行器永久显示成占用）。
        assert scheduler_module.get_pull_reserved_slots() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_clears_reservation_after_claim(self, monkeypatch):
        """反证：领取成功后预留必须撤销——该执行此后由 runningExecutionIds 代表。
        若不撤销，中台会把它从实际运行数里再减一次（显示比真值少 1）。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        scheduler_module._pull_reserved_slots = 0
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-own', 'task': {}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        monkeypatch.setattr(execute_module, 'accept_execution',
                            lambda req, tp=None, slot_pre_reserved=False: {'status': 'accepted'})

        await self._run_loop_briefly()

        assert scheduler_module.get_pull_reserved_slots() == 0
        self._reset_running_count()

    @pytest.mark.asyncio
    async def test_pull_loop_no_task_releases_reservation(self, monkeypatch):
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'task': None}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        accept_mock = MagicMock()
        monkeypatch.setattr(execute_module, 'accept_execution', accept_mock)

        await self._run_loop_briefly()

        assert accept_mock.call_count == 0
        # 空窗口：预留立即归还，账本归零
        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_rejection_400_sends_failed_callback_and_releases(self, monkeypatch):
        """accept 因非容量原因（400 校验失败）被拒：释放预留 + 维持既有
        failed 回调语义（真失败，admin 侧不留僵尸 RUNNING 行）。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-78', 'task': {'id': 't1'}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        def fake_accept(req, tp=None, slot_pre_reserved=False):
            raise execute_module.ExecutionRejected(400, 'already active')

        monkeypatch.setattr(execute_module, 'accept_execution', fake_accept)
        rejections = []

        async def fake_reject(eid, reason, tp=None):
            rejections.append((eid, reason))

        monkeypatch.setattr(execute_module, 'reject_pulled_execution', fake_reject)

        await self._run_loop_briefly()

        assert rejections == [('exec-78', 'already active')]
        # 预留已释放，账本归零
        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_rejection_429_defense_releases_without_callback(self, monkeypatch):
        """防御路径（账本异常/竞态残余，正常流程不可达）：释放预留 + warning，
        绝不回调 failed——瞬态容量问题不得固化成 admin 侧永久失败，孤儿
        RUNNING 行由 admin 侧 stale sweep 兜底收敛。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-429', 'task': {'id': 't1'}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        def fake_accept(req, tp=None, slot_pre_reserved=False):
            raise execute_module.ExecutionRejected(429, 'Executor is at capacity')

        monkeypatch.setattr(execute_module, 'accept_execution', fake_accept)
        rejections = []

        async def fake_reject(eid, reason, tp=None):
            rejections.append((eid, reason))

        monkeypatch.setattr(execute_module, 'reject_pulled_execution', fake_reject)
        warns = []
        monkeypatch.setattr(
            scheduler_module.logger, 'warning',
            lambda msg, *a, **k: warns.append(msg % a if a else msg),
        )

        await self._run_loop_briefly()

        assert rejections == []  # 不补发 failed 回调
        assert any('429 despite pre-reserved slot' in w for w in warns)
        # 预留已释放，账本归零
        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_pull_error_releases_reservation(self, monkeypatch):
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-77', 'task': {'id': 't1'}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        token_mock = AsyncMock(return_value='static-token')
        monkeypatch.setattr(scheduler_module, 'get_current_token', token_mock)
        # LOOP-TICK：本用例不经 _setup_common（要造「请求抛错」），等待面单独装。
        self._install_fast_pull_loop(monkeypatch)

        async def failing_heal(client, method, url, **kwargs):
            self._count_pull_round()
            raise httpx.ConnectError('connection refused')

        monkeypatch.setattr(scheduler_module, 'request_with_self_heal', failing_heal)
        monkeypatch.setattr(execute_module, 'accept_execution', MagicMock())

        await self._run_loop_briefly()

        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_polls_at_capacity_with_free_slots_zero(self, monkeypatch):
        """ARCH-33（ADR-016）：满载语义**已改变**。

        旧实现满载时 `continue`，连长轮询都不发。若沿用，执行器满载时控制面
        命令（deploy/stop/config-reload）永远送不到——运维操作静默失效。
        现在满载仍长轮询，但上报 freeSlots=0，服务端据此只发命令、不派任务。
        """
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 1)
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'task': None}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        await self._run_loop_briefly()

        # 满载仍发起了 pull。E-01-STARVE：max=1 时预留成功 → 上报 1
        # （旧公式恒 0，执行器永久饥饿）；「满载」本身由账本决定，
        # 服务端只按 >0 判定能否出队。
        assert self.pull_request_kwargs.get('json', {}).get('freeSlots') == 1
        # 无任务返回 → finally 归还预留，账本回到 0（与既有释放语义一致）
        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_pull_loop_reports_free_slots_when_idle(self, monkeypatch):
        """有空槽时 freeSlots 如实上报「除本次预留之外」的空闲数。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 3)
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'task': None}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        await self._run_loop_briefly()

        # E-01-STARVE：预留已计入账本（1），按「除预留之外」口径
        # 3 - 1 + 1 = 3（修复前是 2；差别在 max=1 时才会致命）。
        assert self.pull_request_kwargs.get('json', {}).get('freeSlots') == 3

    @pytest.mark.asyncio
    async def test_pull_loop_max_one_is_not_starved(self, monkeypatch):
        """E-01-STARVE（审计 P1-5）：MAX_CONCURRENT_TASKS=1 不得永久饥饿。

        缺陷现场：预留成功 → running_count=1 → 旧公式 max(0, 1-1)=0 →
        admin 判定「无空槽」永不出队 → 执行器**永远拿不到任务**。
        desktop 默认 pull 模式 + MAX_CONCURRENT_TASKS=1 是受支持的真实配置。
        """
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 1)
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {'task': None}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        await self._run_loop_briefly()

        # 关键断言：>0（服务端据此才出队任务）。修复前此处恒为 0。
        assert self.pull_request_kwargs.get('json', {}).get('freeSlots') == 1

    def test_pull_free_slots_mirrors_node_pullFreeSlotsFor(self):
        """E-01-STARVE：python `pull_free_slots` 与 node `pullFreeSlotsFor` 同口径。"""
        import scheduler as scheduler_module

        # (max, running, reserved) -> 期望值（与 node pull.spec.ts 的用例逐条对齐）
        cases = [
            ((1, 1, True), 1),    # max=1 + 预留 → 1（修复前 0，永久饥饿）
            ((1, 1, False), 0),   # max=1 满载 → 0（只发命令）
            ((10, 1, True), 10),
            ((10, 4, True), 7),
            ((10, 4, False), 6),
            ((5, 5, False), 0),
            ((5, 99, False), 0),
            ((5, 99, True), 0),
            ((0, 1, True), 1),    # 容量非法 → 按 1
            ((-3, 1, True), 1),
        ]
        for (capacity, running, reserved), expected in cases:
            assert scheduler_module.pull_free_slots(
                capacity, running, reserved
            ) == expected, (capacity, running, reserved)

        # 值域恒在 [0, capacity]
        for capacity in (1, 2, 5, 10):
            for running in range(0, capacity + 4):
                for reserved in (True, False):
                    v = scheduler_module.pull_free_slots(
                        capacity, running, reserved)
                    assert 0 <= v <= capacity, (capacity, running, reserved, v)

    @pytest.mark.asyncio
    async def test_pull_loop_at_capacity_does_not_claim_task(self, monkeypatch):
        """ARCH-33: 满载轮若仍被带回任务（旧中台不认识 freeSlots），**不领取**。

        没有槽位就执行会把瞬态容量问题固化成执行失败（E-01 关闭的那类问题）。
        载荷留给 admin 侧 stale sweep 收敛。
        """
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 0)
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'exec-at-cap', 'task': {'id': 't1'}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        accept_mock = MagicMock()
        monkeypatch.setattr(execute_module, 'accept_execution', accept_mock)

        await self._run_loop_briefly()

        assert accept_mock.call_count == 0
        assert scheduler_module.get_running_count() == 0

    # ─── SEC-THROTTLE-BUCKET（pull 切片）：x-executor-address 出站头 ────────
    #
    # 缺陷现场：admin 侧 ExecutorAwareThrottlerGuard.getTracker 对机器面路由用
    # `executor:{x-executor-address}` 作桶键（claimMachineAddressSlot），而 pull
    # 出站此前只带 Authorization ⇒ 全部落进**出口 IP 桶**，per-executor 桶形同
    # 虚设：单出口多台执行器共享同一份额度互相挤掉（pull 长轮询首当其冲）。
    # 这几条用例把「头存在」「与载荷同源」「不扩散到其它出站」钉死。

    @pytest.mark.asyncio
    async def test_pull_request_carries_x_executor_address_header(self, monkeypatch):
        """长轮询带 x-executor-address，且与请求体 address 逐字同源。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        await self._run_loop_briefly()

        headers = self.pull_request_kwargs.get('headers') or {}
        body = self.pull_request_kwargs.get('json') or {}
        expected = (
            scheduler_module.settings.executor_address_public
            or scheduler_module.settings.executor_address
        )
        assert headers.get('x-executor-address') == expected
        # 单一来源是硬要求：桶键取自头、服务端按载荷定位执行器行。
        assert body.get('address') == headers.get('x-executor-address')

    @pytest.mark.asyncio
    async def test_pull_header_prefers_executor_address_public(self, monkeypatch):
        """public 非空时用 executor_address_public（与 register/heartbeat 同口径）。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(
            scheduler_module.settings, 'executor_address_public',
            'exec.example.com:9002',
        )
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok', 'data': {}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)

        await self._run_loop_briefly()

        headers = self.pull_request_kwargs.get('headers') or {}
        body = self.pull_request_kwargs.get('json') or {}
        assert headers.get('x-executor-address') == 'exec.example.com:9002'
        assert body.get('address') == 'exec.example.com:9002'

    @pytest.mark.asyncio
    async def test_x_executor_address_absent_from_non_pull_outbound(self, monkeypatch):
        """反证（缩小 blast radius）：同一条出站通道上的**心跳**不带该头。

        头只允许出现在 pull 的构造点。若有人把 headers 提到公共层（例如塞进
        get_http_client 的默认头或 request_with_self_heal），这条用例即红。
        """
        import scheduler as scheduler_module
        self._reset_running_count()
        calls: list = []

        async def fake_heal(client, method, url, **kwargs):
            calls.append((url, kwargs))
            return httpx.Response(
                200,
                json={'code': 0, 'message': 'ok', 'data': {}},
                request=httpx.Request(method.upper(), url),
            )

        monkeypatch.setattr(scheduler_module, 'request_with_self_heal', fake_heal)
        monkeypatch.setattr(
            scheduler_module, 'get_current_token',
            AsyncMock(return_value='static-token'),
        )
        # 心跳里 cpu_percent(1) 真的会 sleep 1s，测试里换成常量采样。
        monkeypatch.setattr(scheduler_module.psutil, 'cpu_percent', lambda *a, **k: 1.0)
        monkeypatch.setattr(
            scheduler_module.psutil, 'virtual_memory',
            lambda: SimpleNamespace(percent=2.0),
        )

        await scheduler_module._pull_once()
        await scheduler_module._send_heartbeat(AsyncMock(), 'static-token')

        pull_headers = [
            kwargs.get('headers') or {}
            for url, kwargs in calls if url.endswith('/executors/pull')
        ]
        other_headers = [
            kwargs.get('headers') or {}
            for url, kwargs in calls if not url.endswith('/executors/pull')
        ]
        assert pull_headers, calls
        assert all('x-executor-address' in h for h in pull_headers), pull_headers
        assert other_headers, calls
        assert all('x-executor-address' not in h for h in other_headers), other_headers

    def test_x_executor_address_constructed_on_two_machine_surfaces_only(self):
        """源码级：该头只有两个机器面出站构造点（回调 + pull）。

        新增第三个构造点（或把它提到公共层）会被这条用例点名——头一旦扩散到
        非机器面/非本仓 admin-api 的请求上，就是自报身份的分发面扩大。
        """
        import os

        root = Path(__file__).resolve().parent.parent
        skip_dirs = {'.venv', 'tests', '__pycache__', '.pytest_cache', 'fixtures'}
        hits = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in skip_dirs]
            for name in filenames:
                if not name.endswith('.py'):
                    continue
                abs_path = Path(dirpath) / name
                if 'x-executor-address' in abs_path.read_text(encoding='utf-8'):
                    hits.append(abs_path.relative_to(root).as_posix())

        # 2026-12-02：第三个构造点 = 产物上传（artifacts.py）。
        # 第四个构造点 = 日志实时推送（log_stream_pusher.py，匹配 admin 机器面
        # 限流桶 identity）。所有构造点只从 settings.executor_address_public ||
        # executor_address 取值，绝不写进被管应用的 env。
        assert sorted(hits) == [
            'artifacts.py',
            'log_stream_pusher.py',
            'routers/execute.py',
            'scheduler.py',
        ]


class TestPullControlCommands(_FastPullLoopMixin):
    """ARCH-33（ADR-016）：pull 控制面命令通道。

    固化四条关键不变量：
      ① 命令在**任何** continue 之前被执行（含「无任务」与「满载」两条早退路径）；
      ② 逐条串行执行（app-uninstall 依赖同批 app-stop 的时序）；
      ③ 结果逐条回报 /executors/command-result，上报失败不影响主循环；
      ④ 畸形条目丢弃且不执行。
    """

    def _reset_running_count(self):
        import scheduler as scheduler_module
        scheduler_module.running_count = 0

    async def _setup_common(self, monkeypatch, resp):
        """LOOP-TICK：等待面换成轮次事件（见 `_FastPullLoopMixin`），不真等。"""
        import scheduler as scheduler_module
        self._install_fast_pull_loop(monkeypatch)
        monkeypatch.setattr(
            scheduler_module, 'get_current_token',
            AsyncMock(return_value='static-token'),
        )

        async def fake_heal(client, method, url, **kwargs):
            self._count_pull_round()
            self.pull_request_kwargs = kwargs
            # 内存替身必须让出一次事件循环（真长轮询这里是网络 await）。
            await asyncio.sleep(0)
            return resp

        monkeypatch.setattr(scheduler_module, 'request_with_self_heal', fake_heal)

    def _resp(self, commands, task=None):
        return httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': task, 'commands': commands}},
            request=httpx.Request('POST', 'http://test.com'),
        )

    @pytest.mark.asyncio
    async def test_commands_executed_on_idle_round(self, monkeypatch):
        """无任务轮也执行命令（命令不得随早退路径丢弃）。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        await self._setup_common(monkeypatch, self._resp([
            {'commandId': 'c1', 'type': 'config-reload', 'payload': {}},
        ]))

        executed = []

        async def fake_run(raw_commands):
            for raw in raw_commands:
                executed.append(raw['commandId'])

        monkeypatch.setattr(scheduler_module, 'run_control_commands', fake_run)

        await self._run_loop_briefly()

        assert 'c1' in executed

    @pytest.mark.asyncio
    async def test_commands_executed_at_capacity(self, monkeypatch):
        """满载轮同样执行命令（freeSlots=0 只挡任务，不挡命令）。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 0)
        await self._setup_common(monkeypatch, self._resp([
            {'commandId': 'c2', 'type': 'config-reload', 'payload': {}},
        ]))
        accept_mock = MagicMock()
        monkeypatch.setattr(execute_module, 'accept_execution', accept_mock)

        executed = []

        async def fake_run(raw_commands):
            for raw in raw_commands:
                executed.append(raw['commandId'])

        monkeypatch.setattr(scheduler_module, 'run_control_commands', fake_run)

        await self._run_loop_briefly()

        assert 'c2' in executed
        assert accept_mock.call_count == 0

    @pytest.mark.asyncio
    async def test_commands_processed_before_task(self, monkeypatch):
        """命令与任务同批：命令先执行，任务照常领取。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        order = []
        await self._setup_common(monkeypatch, self._resp(
            [{'commandId': 'c3', 'type': 'config-reload', 'payload': {}}],
            task={'executionId': 'exec-with-cmd', 'task': {'id': 't1'}},
        ))

        async def fake_run(_raw):
            order.append('command')

        def fake_accept(req, tp=None, slot_pre_reserved=False):
            order.append('accept')
            return {'status': 'accepted'}

        monkeypatch.setattr(scheduler_module, 'run_control_commands', fake_run)
        monkeypatch.setattr(execute_module, 'accept_execution', fake_accept)

        await self._run_loop_briefly()

        assert order[:2] == ['command', 'accept']
        self._reset_running_count()

    @pytest.mark.asyncio
    async def test_malformed_commands_discarded(self, monkeypatch):
        """畸形条目丢弃且不执行（缺 commandId / 未知 type / 非 dict）。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        executed = []
        await self._setup_common(monkeypatch, self._resp([
            {'type': 'config-reload', 'payload': {}},   # 缺 commandId
            {'commandId': 'x', 'type': 'evil'},         # 未知 type
            'not-a-dict',
            {'commandId': 'ok1', 'type': 'config-reload', 'payload': {}},
        ]))

        async def fake_execute(command):
            executed.append(command['commandId'])
            return {'commandId': command['commandId'], 'type': command['type'],
                    'ok': True, 'durationMs': 1}

        reported = []

        async def fake_report(result):
            reported.append(result['commandId'])

        monkeypatch.setattr(commands_module, 'execute_control_command', fake_execute)
        monkeypatch.setattr(commands_module, 'report_command_result', fake_report)

        await self._run_loop_briefly()

        assert 'ok1' in executed
        assert all(cid == 'ok1' for cid in executed)
        assert 'ok1' in reported

    @pytest.mark.asyncio
    async def test_command_execution_error_does_not_break_loop(self, monkeypatch):
        """命令执行抛错：不冒泡到 pull 循环（下一轮继续取件）。"""
        import scheduler as scheduler_module
        self._reset_running_count()
        await self._setup_common(monkeypatch, self._resp([
            {'commandId': 'c9', 'type': 'config-reload', 'payload': {}},
        ]))

        async def boom(_raw):
            raise RuntimeError('command pipeline exploded')

        monkeypatch.setattr(scheduler_module, 'run_control_commands', boom)
        warns = []
        monkeypatch.setattr(
            scheduler_module.logger, 'warning',
            lambda msg, *a, **k: warns.append(msg % a if a else msg),
        )

        await self._run_loop_briefly()

        # 异常被 pull 循环的 except 吞掉并记 warn，循环存活
        assert any('Pull failed' in w for w in warns)
        assert scheduler_module.get_running_count() == 0

    @pytest.mark.asyncio
    async def test_old_admin_without_commands_field_is_unchanged(self, monkeypatch):
        """旧中台（无 commands 字段）：行为逐字节不变。"""
        import routers.execute as execute_module
        import scheduler as scheduler_module
        self._reset_running_count()
        resp = httpx.Response(
            200,
            json={'code': 0, 'message': 'ok',
                  'data': {'task': {'executionId': 'legacy', 'task': {'id': 't1'}}}},
            request=httpx.Request('POST', 'http://test.com'),
        )
        await self._setup_common(monkeypatch, resp)
        accept_mock = MagicMock(return_value={'status': 'accepted'})
        monkeypatch.setattr(execute_module, 'accept_execution', accept_mock)

        await self._run_loop_briefly()

        assert accept_mock.call_count >= 1
        self._reset_running_count()


# ---------------------------------------------------------------------------
# E-37（DEEP_REVIEW 0ef3bbe）：执行器版本号双事实源收敛。
# python 侧 config.EXECUTOR_VERSION 是唯一常量源；main.py 的 FastAPI version
# 与 register/心跳上报都必须复用它，不得再各写一个字面量。
# ---------------------------------------------------------------------------


def test_executor_version_is_the_single_source_for_the_fastapi_app():
    import main as main_module
    from config import EXECUTOR_VERSION

    assert main_module.app.version == EXECUTOR_VERSION


def test_executor_version_looks_like_a_release_version():
    from config import EXECUTOR_VERSION

    # 中心端 EXECUTOR_MIN_VERSION 门禁按点分数字比较（畸形值会被判为不合规），
    # 因此常量必须是 x.y.z 形态而不是占位符。
    assert isinstance(EXECUTOR_VERSION, str)
    assert EXECUTOR_VERSION.count('.') == 2
    assert all(part.isdigit() for part in EXECUTOR_VERSION.split('.')), EXECUTOR_VERSION


def test_register_and_heartbeat_report_the_same_version():
    """register 与心跳必须同源上报（EXE-VER-1 的单一上报源约定）。"""
    import inspect

    import main as main_module
    import scheduler as scheduler_module

    # E-37（DEEP_REVIEW 0ef3bbe）：注册载荷经 _register_payload() 组装（其内部
    # 与心跳均从 config.EXECUTOR_VERSION 取版本）。断言同源即可，不要求字面量
    # 出现在 register_executor 函数体内——注册与心跳都绑定同一 config 常量。
    register_payload_src = inspect.getsource(main_module._register_payload)
    register_src = inspect.getsource(main_module.register_executor)
    heartbeat_src = inspect.getsource(scheduler_module)

    assert 'EXECUTOR_VERSION' in register_payload_src  # 注册载荷单源
    assert '_register_payload' in register_src  # register 经该 helper 上报
    assert 'EXECUTOR_VERSION' in heartbeat_src  # 心跳同源


# --------------------------------------------------------------------------
# HEALTH-01（本轮审计）：routers/health.record_heartbeat 此前是**死代码**
# （全仓唯一命中就是它自己的定义），没有任何调用方。
# 后果：
#   - /health 的 _admin_api_reachable 恒为 None，于是每次探针都退化成一次
#     5s 超时的实时外呼（docstring 声称「Use cached reachability」是假的）；
#   - lastHeartbeat 恒为 null，运维无从据此判断心跳链路是否健康。
# --------------------------------------------------------------------------


def test_record_heartbeat_has_a_real_call_site():
    """record_heartbeat 必须真的被心跳任务调用，而不是只被定义。"""
    import inspect

    import scheduler as scheduler_module

    # 实施轮 #15：逻辑从 `while True` 里抽到 `_heartbeat_once()`——内联时
    # 测试只能整体替换 `_send_heartbeat`，永远走不到 tenacity 的重试耗尽分支。
    src = inspect.getsource(scheduler_module._heartbeat_once)
    assert 'record_heartbeat(' in src, '_heartbeat_once 必须回灌心跳结果'
    # 成功与失败两条路径都要上报（否则失败时健康面仍显示旧的成功态）
    assert 'record_heartbeat(True)' in src
    assert 'record_heartbeat(False)' in src
    # 循环本身只负责节拍，不再重复一份回灌逻辑（否则两处会漂）
    loop_src = inspect.getsource(scheduler_module.heartbeat_task)
    assert '_heartbeat_once(' in loop_src
    assert 'record_heartbeat(' not in loop_src


def test_record_heartbeat_updates_health_state():
    from routers import health as health_module

    health_module._last_heartbeat_time = None
    health_module._admin_api_reachable = None

    health_module.record_heartbeat(True)
    assert health_module._admin_api_reachable is True
    assert health_module._last_heartbeat_time is not None

    health_module.record_heartbeat(False)
    assert health_module._admin_api_reachable is False
    # 失败不清掉上次成功时间（用于判断「曾经通过、现在断了」）
    assert health_module._last_heartbeat_time is not None


@pytest.mark.asyncio
async def test_heartbeat_task_feeds_health_on_success(monkeypatch):
    """/health 的缓存态必须由真实心跳结果填充（而不是永远 None）。"""
    from routers import health as health_module
    import scheduler as scheduler_module

    health_module._admin_api_reachable = None
    health_module._last_heartbeat_time = None

    async def fake_send(client, token, trace_id=None):
        return None  # 不抛错即代表一次成功的心跳

    monkeypatch.setattr(scheduler_module, '_send_heartbeat', fake_send)
    monkeypatch.setattr(
        scheduler_module, 'get_current_token', AsyncMock(return_value='t')
    )
    # 只把心跳间隔压到 0 —— 不要 monkeypatch asyncio.sleep 本身：那是同一个
    # 全局模块对象，会把测试自己的等待也变成空转，从而饿死事件循环并挂住。
    monkeypatch.setattr(scheduler_module.settings, 'heartbeat_interval_seconds', 0)

    task = asyncio.create_task(scheduler_module.heartbeat_task())
    try:
        for _ in range(100):
            await asyncio.sleep(0.01)
            if health_module._admin_api_reachable is not None:
                break
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert health_module._admin_api_reachable is True, (
        '心跳成功跑过之后 /health 的缓存态应为 True，而不是仍为 None'
    )
    assert health_module._last_heartbeat_time is not None


@pytest.mark.asyncio
async def test_heartbeat_real_tenacity_path_reports_unreachable(monkeypatch):
    """**真路径**：tenacity 重试耗尽必须让健康面变 False，而不是被吞成成功。

    历史缺陷（实施轮 #15 修）：`@retry(retry_error_callback=_heartbeat_retry_exhausted)`
    里的回调 `return None` —— tenacity 耗尽后**不抛异常**，`_send_heartbeat`
    正常返回，于是 `record_heartbeat(True)` 执行：admin 不可达时 /health 反而
    报 healthy 并刷新 lastHeartbeat。上面的用例把 `_send_heartbeat` 整体替换成
    会抛错的假函数，因此从不经过这条路，给了假保证。

    反证：把 `retry_error_callback` 加回装饰器 → 本用例红（健康面为 True）。
    """
    import httpx
    from tenacity import wait_none

    from routers import health as health_module
    import scheduler as scheduler_module

    health_module._admin_api_reachable = None

    def boom(*_args, **_kwargs):
        raise httpx.ConnectError('admin unreachable')

    monkeypatch.setattr(scheduler_module, 'request_with_self_heal', boom)
    _stub_heartbeat_cpu_sample(monkeypatch)  # 采样窗口 1s 与重试语义无关
    # 重试间隔归零：只验证语义，不花 3×1s 等退避
    monkeypatch.setattr(scheduler_module._send_heartbeat.retry, 'wait', wait_none())
    monkeypatch.setattr(scheduler_module._send_heartbeat.retry, 'stop', _stop_after_1())

    await scheduler_module._heartbeat_once()

    assert health_module._admin_api_reachable is False, (
        '重试耗尽后必须记 False —— 否则 /health 把「与中台失联」报成健康'
    )


def _stop_after_1():
    from tenacity import stop_after_attempt

    return stop_after_attempt(1)


@pytest.mark.asyncio
async def test_heartbeat_task_feeds_health_on_failure(monkeypatch):
    """心跳失败必须把 /health 的缓存态置为 False（而不是停留在旧的成功态）。"""
    from routers import health as health_module
    import scheduler as scheduler_module

    health_module._admin_api_reachable = True  # 旧的成功态

    async def boom(client, token, trace_id=None):
        raise RuntimeError('admin down')

    monkeypatch.setattr(scheduler_module, '_send_heartbeat', boom)
    monkeypatch.setattr(
        scheduler_module, 'get_current_token', AsyncMock(return_value='t')
    )
    monkeypatch.setattr(scheduler_module.settings, 'heartbeat_interval_seconds', 0)

    task = asyncio.create_task(scheduler_module.heartbeat_task())
    try:
        for _ in range(100):
            await asyncio.sleep(0.01)
            if health_module._admin_api_reachable is False:
                break
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert health_module._admin_api_reachable is False


# ---------------------------------------------------------------------------
# PULL-CADENCE（审计 2026-12-01 executor-runtime.md 发现 4，P1）：pull 循环节拍
#
# 缺陷现场：`pull_task` 的 `while True:` 首行是 `await asyncio.sleep(1)`——连
# 「刚领到任务」的那一轮也要睡满 1s 才进下一轮 ⇒ 派发速率上限 ≈0.9 exec/s，
# 与 max_concurrent_tasks（默认 10）脱钩；短任务场景 10 并发跑成 1 并发。
#
# 修法：sleep 从循环顶部移除，改为「只有异常/立即返回的空轮才退避」：
#   * 领到任务        → 立即下一轮（本组用例要钉的吞吐）；
#   * 空轮（真长轮询） → 不额外 sleep（服务端已阻塞 25s）；
#   * 异常            → 指数退避 0.5s→30s 封顶 + 抖动，成功一次即复位；
#   * 立即返回的空轮   → 200ms–1s 小退避（防本地忙轮）；
#   * 满载（freeSlots=0，只发命令）→ 语义不变，仍始终长轮询。
#
# 所有用例都用**时钟/睡眠替身**（_pull_loop_now / _pull_loop_sleep），不真等，
# 退避值可逐字节断言；终止条件一律是「跑够 N 轮」（在 pull 请求替身里计数并
# 取消循环），不依赖是否发生过 sleep——满载/真长轮询路径本来就不 sleep。
# ---------------------------------------------------------------------------


def _pull_response(*, task=None, commands=None, status_code=200):
    """构造与生产同形的 admin 包络 pull 响应。"""
    data = {'task': task}
    if commands is not None:
        data['commands'] = commands
    return httpx.Response(
        status_code,
        json={'code': 0, 'message': 'ok', 'data': data},
        request=httpx.Request('POST', 'http://test.com'),
    )


def _pulled_payload(execution_id, attempt_seq=None):
    task = {'executionId': execution_id, 'task': {'id': 't-' + execution_id}}
    if attempt_seq is not None:
        task['attemptSeq'] = attempt_seq
    return task


class _FakeClock:
    """`_pull_loop_now` 替身：虚拟时间，由 sleep 替身/请求替身推进。"""

    def __init__(self, start=1000.0):
        self.now = start

    def __call__(self):
        return self.now


class _SleepRecorder:
    """`_pull_loop_sleep` 替身：记账 + 推进虚拟时钟，绝不真等。"""

    def __init__(self, clock):
        self.clock = clock
        self.calls = []

    async def __call__(self, seconds):
        self.calls.append(seconds)
        self.clock.now += seconds


class TestPullCadence:
    """pull 循环节拍：吞吐 / 空轮 / 异常退避 / 满载不变。"""

    def _reset(self):
        import scheduler as scheduler_module
        scheduler_module.running_count = 0
        scheduler_module._pull_reserved_slots = 0
        scheduler_module.reset_pull_dedup_state_for_test()

    def _install_clock(self, monkeypatch):
        import scheduler as scheduler_module
        clock = _FakeClock()
        recorder = _SleepRecorder(clock)
        monkeypatch.setattr(scheduler_module, '_pull_loop_now', clock)
        monkeypatch.setattr(scheduler_module, '_pull_loop_sleep', recorder)
        # 抖动钉成 0：退避值可精确断言（增长形状与上限不受随机影响）。
        monkeypatch.setattr(scheduler_module, '_pull_rand', lambda: 0.0)
        return clock, recorder

    def _install_token_and_accept(self, monkeypatch, claimed=None):
        import scheduler as scheduler_module
        import routers.execute as execute_module
        monkeypatch.setattr(
            scheduler_module, 'get_current_token',
            AsyncMock(return_value='static-token'),
        )
        bucketed = claimed if claimed is not None else []

        def fake_accept(req, tp=None, slot_pre_reserved=False, **kwargs):
            bucketed.append(req.executionId)
            return {'status': 'accepted'}

        monkeypatch.setattr(execute_module, 'accept_execution', fake_accept)
        return bucketed

    def _install_pull(self, monkeypatch, handler):
        """handler(round_index) -> httpx.Response | Exception（可 await）。"""
        import scheduler as scheduler_module
        state = {'rounds': 0}

        async def fake_heal(client, method, url, **kwargs):
            index = state['rounds']
            state['rounds'] += 1
            result = handler(index, kwargs)
            # 关键：必须真的让出一次事件循环。真实长轮询会 await 网络 IO；若这个
            # 替身纯同步返回，修复后的 pull_task 会在"本轮无需退避"的分支里
            # （满载 / 真长轮询空轮）**不 await 任何东西**地连续空转，把事件循环
            # 饿死 —— 测试自己的等待协程再也跑不起来（表现为整个用例挂住）。
            await asyncio.sleep(0)
            return result

        monkeypatch.setattr(scheduler_module, 'request_with_self_heal', fake_heal)
        return state

    async def _run_rounds(self, monkeypatch, state, rounds, timeout=15.0):
        """跑满 N 轮后取消循环——终止条件是**轮数**，不是 sleep 次数。"""
        await self._run_until(
            monkeypatch, lambda: state['rounds'] >= rounds, timeout=timeout
        )

    async def _run_until(self, monkeypatch, predicate, timeout=15.0):
        """跑到 predicate() 为真再取消循环（硬超时兜底，绝不挂住套件）。"""
        import scheduler as scheduler_module
        task = asyncio.create_task(scheduler_module.pull_task())

        async def wait_for_predicate():
            while not predicate():
                await asyncio.sleep(0.001)

        try:
            await asyncio.wait_for(wait_for_predicate(), timeout=timeout)
        finally:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    # ── a) 吞吐：连续 3 个任务必须被立即连续领取 ──────────────────────────

    @pytest.mark.asyncio
    async def test_pull_loop_claims_three_tasks_without_fixed_sleep(self, monkeypatch):
        """a) 假 client 连续返回 3 个不同 executionId 的任务。

        断言：3 个任务在 **< 3s 真实时间**内全部领取，且全程零 sleep。旧实现
        每轮顶部 sleep(1)，要跑完 3 个任务至少要 3s ⇒ 必红。

        这里刻意**不**替换 _pull_loop_sleep（真实现成功路径本来就不 sleep），
        让「旧实现会红」在真实时钟上成立；外层 `asyncio.wait_for` 加硬超时，
        卡住时用例失败而不是挂住套件。"""
        import scheduler as scheduler_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        claimed = self._install_token_and_accept(monkeypatch)

        responses = [
            _pull_response(task=_pulled_payload('exec-cad-1')),
            _pull_response(task=_pulled_payload('exec-cad-2')),
            _pull_response(task=_pulled_payload('exec-cad-3')),
            _pull_response(task=None),
        ]
        state = self._install_pull(
            monkeypatch, lambda index, kwargs: responses[min(index, len(responses) - 1)]
        )

        loop = asyncio.get_running_loop()
        started = loop.time()
        # 终止条件用「已领取 3 个」而不是「发了 3 轮」：第 3 轮请求返回后才
        # accept，按轮数计会在 accept 之前就把循环取消掉。
        await self._run_until(
            monkeypatch, lambda: len(claimed) >= 3, timeout=3.0
        )
        elapsed = loop.time() - started

        assert claimed[:3] == ['exec-cad-1', 'exec-cad-2', 'exec-cad-3'], claimed
        # 关键断言：旧实现 3 次顶部 sleep(1) 已经 3s，必红。
        assert elapsed < 3.0, f'3 个任务领取耗时 {elapsed:.3f}s，未达到 <3s 吞吐目标'
        # 三个任务各占一槽（假 accept 不释放）——预留→正式占用的所有权移交正确
        assert scheduler_module.get_running_count() == 3
        self._reset()

    # ── a′) 重复投递护栏：相邻两轮的同一载荷不得重复领取/重复回调 ─────────

    @pytest.mark.asyncio
    async def test_repeated_payload_in_next_round_is_skipped(self, monkeypatch):
        """同一 (executionId, attemptSeq) 在相邻两轮重现 → 只领取一次、零 failed 回调。

        为什么这是「去掉 sleep」的必需配套：pull 是至少一次通道，旧实现每轮固
        定睡 1s 把即时重投的频率压得很低；加速后同一条载荷会在**下一轮**立刻
        再来一次，若照常领取，accept 的重复领取守卫会抛 400，循环随即给一条
        **正在跑**的执行补发 failed 回调（把运行中固化成失败）。"""
        import scheduler as scheduler_module
        import routers.execute as execute_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        _, recorder = self._install_clock(monkeypatch)
        claimed = self._install_token_and_accept(monkeypatch)
        rejections = []

        async def fake_reject(eid, reason, tp=None, *a, **kw):
            rejections.append((eid, reason))

        monkeypatch.setattr(execute_module, 'reject_pulled_execution', fake_reject)
        state = self._install_pull(
            monkeypatch,
            lambda index, kwargs: _pull_response(
                task=_pulled_payload('exec-dup', attempt_seq=7)
            ),
        )

        # 先等首次领取真的发生，再保证之后还跑了多轮（重复载荷全被拦下）。
        await self._run_until(monkeypatch, lambda: len(claimed) >= 1, timeout=5.0)
        state['rounds'] = 0
        await self._run_rounds(monkeypatch, state, rounds=4)

        assert claimed == ['exec-dup'], claimed
        assert rejections == [], rejections
        self._reset()

    @pytest.mark.asyncio
    async def test_new_attempt_seq_of_same_execution_is_claimed(self, monkeypatch):
        """反证：同一 executionId 但 attemptSeq 递增（admin 重派）必须照常领取。

        admin 的 429 重派链会 `SET attemptSeq = attemptSeq + 1`——那是**新的一次
        派发**。护栏若只按 executionId 去重，会把合法重派整条吞掉（比缺陷更糟）。"""
        import scheduler as scheduler_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        self._install_clock(monkeypatch)
        claimed = self._install_token_and_accept(monkeypatch)
        payloads = [
            _pull_response(task=_pulled_payload('exec-aseq', attempt_seq=1)),
            _pull_response(task=_pulled_payload('exec-aseq', attempt_seq=2)),
        ]
        state = self._install_pull(
            monkeypatch, lambda index, kwargs: payloads[min(index, len(payloads) - 1)]
        )

        # 终止条件按**已领取数**而不是轮数：轮数在 accept 之前就已递增，按轮数
        # 取消会把「第 2 次领取」卡在 accept 之前（用例随机红）。
        await self._run_until(
            monkeypatch, lambda: len(claimed) >= 2, timeout=5.0
        )

        assert claimed == ['exec-aseq', 'exec-aseq'], claimed
        self._reset()

    # ── b) 空轮不忙轮 ────────────────────────────────────────────────────

    @pytest.mark.asyncio
    async def test_fast_empty_rounds_are_paced_not_busy_looped(self, monkeypatch):
        """b) 服务端立即返回空（限流 200 空体 / 反代提前断流）不得形成忙轮。

        每轮往返耗时 ~0（< 200ms）⇒ 每轮之后必须发生一次 200ms–1s 的小退避：
        100 轮下相邻轮次间隔恒 ≥ 200ms。没有这段 pacing 时空轮就是纯热循环
        （旧 sleep(1) 挡住的正是这个，挪走后必须由这里接手）。"""
        import scheduler as scheduler_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        clock, recorder = self._install_clock(monkeypatch)
        self._install_token_and_accept(monkeypatch)
        state = self._install_pull(
            monkeypatch, lambda index, kwargs: _pull_response(task=None)
        )

        # 终止条件按**已发生的退避次数**（= 已完整跑完的轮数）：按请求轮数终止会
        # 卡在第 100 轮「请求已发、退避还没记」的那一刻，差一条（off-by-one）。
        await self._run_until(
            monkeypatch, lambda: len(recorder.calls) >= 100, timeout=10.0
        )

        assert len(recorder.calls) >= 100, len(recorder.calls)
        first_hundred = recorder.calls[:100]
        assert all(
            scheduler_module._PULL_EMPTY_BACKOFF_MIN_SECONDS <= s
            <= scheduler_module._PULL_EMPTY_BACKOFF_MAX_SECONDS
            for s in first_hundred
        ), first_hundred[:5]
        # 100 轮虚拟耗时 ≥ 20s ⇒ 上限 300 轮/分钟量级，不是数千轮
        assert sum(first_hundred) >= 100 * 0.2
        assert clock.now >= 1000.0 + 20.0
        self._reset()

    @pytest.mark.asyncio
    async def test_long_poll_empty_round_adds_no_extra_sleep(self, monkeypatch):
        """b′) 真长轮询（服务端阻塞 25s）返回空轮时**不**再加任何 sleep。

        判据是「本轮往返耗时」而不是「空轮一律退避」——否则空闲执行器会变成
        25s + 退避，比修复前更差。"""
        import scheduler as scheduler_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        clock, recorder = self._install_clock(monkeypatch)
        self._install_token_and_accept(monkeypatch)

        def slow_pull(index, kwargs):
            clock.now += 25.0  # 服务端长轮询阻塞（推进虚拟时钟，不真等）
            return _pull_response(task=None)

        state = self._install_pull(monkeypatch, slow_pull)

        loop = asyncio.get_running_loop()
        started = loop.time()
        await self._run_rounds(monkeypatch, state, rounds=3, timeout=10.0)
        elapsed = loop.time() - started

        assert recorder.calls == [], recorder.calls
        # 关键断言（旧实现必红）：3 轮真长轮询之间**没有任何真实等待**。旧实现
        # 每轮顶部 sleep(1) ⇒ 这里至少 3s；修复后只有请求本身的开销（毫秒级）。
        assert elapsed < 1.0, f'3 轮真长轮询空轮耗时 {elapsed:.3f}s —— 仍在客户端叠固定 sleep'
        self._reset()

    # ── c) 异常退避：递增 + 成功复位 ──────────────────────────────────────

    @pytest.mark.asyncio
    async def test_error_backoff_grows_then_resets_on_success(self, monkeypatch):
        """c) client 连续抛错 3 次后成功：退避递增；成功后复位。

        期望序列（抖动已钉成 0）：0.5s → 1s → 2s →（成功，立即空轮 0.2s）
        → 再失败回到 0.5s（复位，而不是 4s）。"""
        import scheduler as scheduler_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 10)
        clock, recorder = self._install_clock(monkeypatch)
        self._install_token_and_accept(monkeypatch)
        boom = httpx.ConnectError('admin unreachable')
        outcomes = [
            boom, boom, boom,                     # 3 次连续失败
            _pull_response(task=None),            # 成功一次 → 复位
            boom,                                 # 再失败：必须回到 0.5s
        ]

        def handler(index, kwargs):
            return outcomes[min(index, len(outcomes) - 1)]

        state = self._install_pull(monkeypatch, handler)

        await self._run_rounds(monkeypatch, state, rounds=5)

        assert recorder.calls[0] == pytest.approx(0.5), recorder.calls
        assert recorder.calls[1] == pytest.approx(1.0), recorder.calls
        assert recorder.calls[2] == pytest.approx(2.0), recorder.calls
        assert recorder.calls[0] < recorder.calls[1] < recorder.calls[2]
        # 第 4 轮成功（立即返回的空轮 → 0.2s 小退避），第 5 轮再次失败 → 0.5s
        assert recorder.calls[3] == pytest.approx(0.2), recorder.calls
        assert recorder.calls[4] == pytest.approx(0.5), recorder.calls
        self._reset()

    def test_error_backoff_is_capped_at_thirty_seconds(self):
        """c′) 退避硬顶 30s——不与服务端 25s 长轮询叠加成更长的固定空转。

        抖动取最大值（_pull_rand → 1.0）时上限仍是 30s（硬顶，不是 36s）。"""
        import scheduler as scheduler_module
        original = scheduler_module._pull_rand
        scheduler_module._pull_rand = lambda: 1.0
        try:
            values = [scheduler_module._pull_error_backoff_seconds(n)
                      for n in range(1, 40)]
        finally:
            scheduler_module._pull_rand = original
        assert all(v <= 30.0 for v in values), max(values)
        assert values[-1] == pytest.approx(30.0)
        assert values[0] == pytest.approx(0.6)   # 0.5 × 1.2
        assert values[1] == pytest.approx(1.2)   # 1.0 × 1.2
        assert values[2] == pytest.approx(2.4)   # 2.0 × 1.2

    # ── d) 满载语义不变 ──────────────────────────────────────────────────

    @pytest.mark.asyncio
    async def test_capacity_round_still_long_polls_and_runs_commands(self, monkeypatch):
        """d) freeSlots=0（满载）：仍发 pull、命令仍处理、任务不领取、零 sleep。

        ARCH-33 的既有语义（满载仍长轮询以接收控制命令）不得被节拍改动破坏。"""
        import scheduler as scheduler_module
        import routers.execute as execute_module
        self._reset()
        monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 1)
        scheduler_module.running_count = 1  # 账本已满
        clock, recorder = self._install_clock(monkeypatch)
        monkeypatch.setattr(
            scheduler_module, 'get_current_token',
            AsyncMock(return_value='static-token'),
        )
        pulls = []

        def capacity_pull(index, kwargs):
            pulls.append(kwargs.get('json') or {})
            clock.now += 25.0  # 服务端长轮询阻塞
            return _pull_response(
                task=_pulled_payload('exec-at-cap'),
                commands=[{'commandId': 'cap-c1', 'type': 'config-reload',
                           'payload': {}}],
            )

        state = self._install_pull(monkeypatch, capacity_pull)
        executed = []

        async def fake_run_commands(raw_commands):
            for raw in raw_commands or []:
                executed.append(raw['commandId'])

        accepts = []
        monkeypatch.setattr(scheduler_module, 'run_control_commands', fake_run_commands)
        monkeypatch.setattr(
            execute_module, 'accept_execution',
            lambda *a, **kw: accepts.append((a, kw)) or {'status': 'accepted'},
        )
        warns = []
        monkeypatch.setattr(
            scheduler_module.logger, 'warning',
            lambda msg, *a, **k: warns.append(msg % a if a else msg),
        )

        loop = asyncio.get_running_loop()
        started = loop.time()
        await self._run_rounds(monkeypatch, state, rounds=3, timeout=10.0)
        elapsed = loop.time() - started

        assert pulls, '满载轮必须仍然发 pull（ARCH-33）'
        assert pulls[0].get('freeSlots') == 0
        assert pulls[0].get('waitMs') == 25000
        assert executed.count('cap-c1') >= 1, executed
        assert accepts == [], accepts
        assert any('while at capacity' in w for w in warns), warns
        assert recorder.calls == [], recorder.calls
        # 满载轮同样零固定等待（旧实现必红：3 轮 × sleep(1) ≥ 3s）
        assert elapsed < 1.0, f'3 轮满载长轮询耗时 {elapsed:.3f}s —— 仍在客户端叠固定 sleep'
        assert scheduler_module.get_running_count() == 1
        self._reset()


class TestPullNonTerminalRejections:
    """409（重复领取活跃任务）与 503（停机/磁盘水位等瞬态拒绝）不得发 failed 回调。"""

    @pytest.mark.asyncio
    @pytest.mark.parametrize('status_code,detail', [
        (409, '执行 exec-dup 已在本执行器上活跃'),
        (503, '执行器正在停机，不再接收新任务'),
    ])
    async def test_pull_once_treats_409_and_503_as_non_terminal(
        self, monkeypatch, status_code, detail,
    ):
        import scheduler as scheduler_module
        import routers.execute as execute_module

        saved_running = scheduler_module.running_count
        saved_reserved = scheduler_module._pull_reserved_slots
        scheduler_module.running_count = 0
        scheduler_module._pull_reserved_slots = 0
        scheduler_module.reset_pull_dedup_state_for_test()
        try:
            monkeypatch.setattr(scheduler_module.settings, 'max_concurrent_tasks', 2)
            monkeypatch.setattr(
                scheduler_module, 'get_current_token',
                AsyncMock(return_value='static-token'),
            )
            fake_resp = _pull_response(task=_pulled_payload('exec-nonterm'))
            monkeypatch.setattr(
                scheduler_module, 'request_with_self_heal',
                AsyncMock(return_value=fake_resp),
            )
            monkeypatch.setattr(scheduler_module, 'run_control_commands', AsyncMock())
            monkeypatch.setattr(scheduler_module, 'maybe_pull_config', lambda _v: None)

            def reject_accept(*_a, **_kw):
                raise execute_module.ExecutionRejected(status_code, detail)

            monkeypatch.setattr(execute_module, 'accept_execution', reject_accept)
            reject_cb = AsyncMock()
            monkeypatch.setattr(execute_module, 'reject_pulled_execution', reject_cb)
            warns = []
            monkeypatch.setattr(
                scheduler_module.logger, 'warning',
                lambda msg, *a, **k: warns.append(msg % a if a else msg),
            )

            outcome = await scheduler_module._pull_once()

            assert outcome == scheduler_module._PULL_OUTCOME_IDLE
            reject_cb.assert_not_awaited()
            assert scheduler_module.get_running_count() == 0
            assert scheduler_module.get_pull_reserved_slots() == 0
            assert any(f'HTTP {status_code}' in w for w in warns), warns
        finally:
            scheduler_module.running_count = saved_running
            scheduler_module._pull_reserved_slots = saved_reserved
            scheduler_module.reset_pull_dedup_state_for_test()
