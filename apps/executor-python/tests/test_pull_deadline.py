"""R18/task-71：python pull 的外层**总 deadline**（单测级）。

## 为什么需要它

R17/task-67 已实测并登记：`httpx timeout=35` 是 **per-operation**
（connect/read/write/pool 各 35s），不是整请求总时限。合法慢链路
「connect 30s + 服务端 hold 25s」实测总耗时 **55.096s**，已超出 R17 的
50s 上界；极端情况 connect 35s + read 35s 可到 70s。node 侧由
`PULL_STALL_TIMEOUT_MS=45s` 的看门狗封顶，python 此前没有对应物。

`asyncio.timeout(...)` 包住**整次 pull 请求**后，超时以 `TimeoutError`
浮出，`_pull_once` 将其归为 `_PULL_OUTCOME_ERROR`（与 node 看门狗 abort →
`outcome='error'` → 指数退避同语义），不是 idle 快节拍；预留槽位由
`finally` 唯一释放。

## 时间压缩（不真等 45s）

生产比例：connect 30s + read 30s = 60s，deadline 45s。测试按 **150×**
等比压缩：connect 0.2s + read 0.2s = 0.4s，deadline 0.3s ⇒ 在 read 阶段
第 0.1s 被取消，总耗时 ≈0.3s。这不是「把常量改成 0.05 再随便睡一下」：
两个阶段都真实进入（phases 记录 connect/read），且只有外层 deadline 能
在第 0.3s 打断 0.4s 的组合耗时——逐操作 timeout=35 对这两个 0.2s 都不会
触发。生产真实值由 `test_cross_runtime_constant_parity.py` 与
`constant_budget_ledger.py` 两处钉住。
"""
from __future__ import annotations

import asyncio
import time
from unittest.mock import AsyncMock

import httpx
import pytest

import scheduler as scheduler_module


@pytest.mark.asyncio
async def test_pull_deadline_cancels_slow_connect_plus_read(monkeypatch):
    """connect 30s + read 30s（150× 压缩为 0.2s+0.2s）⇒ 45s deadline 必须触发。

    判据四件套：
      ① 两个阶段都真的进入过（不是 connect 就被取消的假覆盖）；
      ② 超时确实取消了在飞请求（CancelledError 被替身收到并向上抛）；
      ③ `_pull_once` 返回 `_PULL_OUTCOME_ERROR`（node error 退避语义）；
      ④ 总耗时 ≈0.3s（deadline 触发点），而不是 0.4s（两阶段自然完成）。
    """
    # 生产时钟按 150× 等比压缩（「假时钟」等价物）：30s→0.2s、30s→0.2s、
    # 45s→0.3s。三个数都从生产语义派生，避免测试里再抄一套魔法数。
    production_connect_s = 30.0
    production_read_s = 30.0
    production_deadline_s = 45.0
    scale = 150.0
    connect_delay = production_connect_s / scale  # 0.2
    read_delay = production_read_s / scale  # 0.2
    deadline = production_deadline_s / scale  # 0.3
    monkeypatch.setattr(scheduler_module, 'PULL_REQUEST_DEADLINE_SECONDS', deadline)
    monkeypatch.setattr(
        scheduler_module, 'get_current_token', AsyncMock(return_value='test-token')
    )

    class _SlowTransport(httpx.AsyncBaseTransport):
        def __init__(self):
            self.phases: list[str] = []
            self.cancelled = asyncio.Event()

        async def handle_async_request(self, request: httpx.Request):
            self.phases.append('connect')
            try:
                await asyncio.sleep(connect_delay)
                self.phases.append('read')
                await asyncio.sleep(read_delay)
            except asyncio.CancelledError:
                self.cancelled.set()
                raise
            # 若外层 deadline 失效，两阶段会自然完成——返回空轮响应，让测试
            # 的断言把「未触发 deadline」暴露成失败，而不是挂住。
            return httpx.Response(
                200,
                json={'code': 0, 'message': 'ok', 'data': {'task': None}},
                request=request,
            )

    transport = _SlowTransport()
    client = httpx.AsyncClient(transport=transport)
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: client)
    scheduler_module.running_count = 0

    started = time.monotonic()
    try:
        outcome = await asyncio.wait_for(scheduler_module._pull_once(), timeout=2.0)
    finally:
        await client.aclose()
        scheduler_module.running_count = 0
    elapsed = time.monotonic() - started

    assert transport.phases == ['connect', 'read'], transport.phases
    assert transport.cancelled.is_set(), 'deadline 没有取消在飞请求'
    assert outcome == scheduler_module._PULL_OUTCOME_ERROR
    assert elapsed < connect_delay + read_delay, (
        f'总耗时 {elapsed:.3f}s 已达到两阶段自然完成线 '
        f'{connect_delay + read_delay:.3f}s —— 外层 deadline 未生效'
    )
    assert elapsed < deadline * 2, f'总耗时 {elapsed:.3f}s 远超 {deadline:.3f}s deadline'
    # 预留必须在超时路径释放（否则每次慢连接都漏一个槽位）。
    assert scheduler_module.get_running_count() == 0
