"""LOOP-TICK 共享加速器：把 `pull_task` 循环用例从「等墙钟」改成「等事件」。

## 为什么需要它（实测口径，2026-12-02）

`_run_loop_briefly(1.4)` 那 1.4s **全部**是循环自己的节拍等待，不是被测行为：

  * `pull_task` 每轮只做一件微秒级的事（一次内存替身往返）；
  * 本轮 `round_elapsed < _PULL_EMPTY_ROUND_FAST_SECONDS(200ms)` 命中
    「服务端没真阻塞」的分支，于是每轮都真等 `_pull_empty_backoff_seconds()`
    （200ms + rand×800ms）；
  * 内存替身没有网络 IO，1.4s 窗口里只能跑出 2–3 轮，且**没有**任何一轮
    因为「等得久」而更真实。

## 替法（纯测试侧，生产零改动）

生产侧唯一的等待点已经是显式注入面 `scheduler._pull_loop_sleep`（模块属性，
调用点按模块全局查找），所以不需要在生产代码加 seam：

  * `_pull_loop_sleep` → 记一笔 + `await asyncio.sleep(0)`：立即返回，但**必须
    真的让出一次事件循环**——否则「本轮无需退避」的分支（满载/真长轮询空轮/
    领到任务后 continue）配上内存替身会变成无 await 的空转，把等待协程饿死。
  * 终止条件从「时长」换成「事件」：两个事件，任缺一都不放行
      - `count_round()`：pull 请求替身入口 —— 证明**循环真的发了一轮 pull**；
      - `signal_effect()`：本用例关心的副作用落地处（例如 failed 回调已发）——
        证明**这一轮真的跑完了被测逻辑**，不是「函数被调过」。
  * 硬超时兜底 `PULL_LOOP_GUARD_SECONDS`：循环被短路 ⇒ 事件永不 set ⇒ 用例
    **红**（AssertionError），不挂住套件、也不假绿。

## 与 `tests/test_scheduler.py::_FastPullLoopMixin` 的关系（LOOP-TICK-DEDUP）

改造前这套语义有**两份实现**：本模块的 harness，和 `test_scheduler.py` 里
更早的 `_FastPullLoopMixin`（绑在 `TestPullDispatch` / `TestPullControlCommands`
的类继承上）。2026-12-02 第二轮把它们收成一份：

  * **簿记 / 等待 / 兜底 / 注入面**只在这里实现（`reset`、`count_round`、
    `signal_effect`、`run`、`PULL_LOOP_GUARD_SECONDS`、patch
    `scheduler._pull_loop_sleep` 的那个函数）；
  * mixin 降级为薄适配：类继承式安装（`_install_fast_pull_loop`）、旧字段名
    的只读投影（`loop_sleeps` / `_rounds_seen` / `_rounds_target` /
    `_rounds_event`）、以及 `_run_loop_briefly(rounds=2)` →
    `run(rounds=..., wait_effect=False)` 的转译。

两边**唯一**的差异是可观测文案，由构造参数表达，不动契约：
`reset_message`（轮次账本未复位）与 `timeout_message`
（`callable(harness, rounds, wait_effect) -> str`，兜底超时故障文案）。
默认值即本模块改造前的文案；mixin 传自己改造前的逐字文案，于是两侧断言
信息都逐字不变。

将来若要改契约（轮次定义、事件数、guard、注入面），**只改这里**——mixin 会
跟着变（见 `test_scheduler.py` LOOP-TICK 段注释）。

用法：

    harness = FastPullLoopHarness(monkeypatch)

    async def fake_pull(*args, **kwargs):
        harness.count_round()
        result = build_response()
        return result

    # 副作用点（例如 reject 替身里）
    def record_rejection(...):
        rejections.append(...)
        harness.signal_effect()

    await harness.run(rounds=1, wait_effect=True)
"""
from __future__ import annotations

import asyncio

# 兜底硬超时：正常应 ~毫秒级（内存往返）。取 5s 只用于把「循环没跑起来」的
# 挂住变成一条明确的失败——它比改前的 1.4s 窗口长，但只在**故障**时生效。
PULL_LOOP_GUARD_SECONDS = 5.0


def _default_timeout_message(harness, rounds, wait_effect):
    """兜底超时故障文案（默认口径；`FastPullLoopHarness` 的既有措辞逐字保留）。

    文案是**唯一**允许两边不同的东西：`test_scheduler.py::_FastPullLoopMixin`
    通过构造参数换成它改造前的逐字文案，避免「去重」顺手改掉断言的报错信息。
    """
    return (
        f'pull 循环在 {harness.guard_seconds}s 内只发了 {harness.rounds_seen} 轮 '
        f'pull、落地 {harness.effect_seen} 次副作用'
        f'（预期 ≥{rounds} 轮且{"至少 1 次副作用" if wait_effect else "无需副作用"}）'
        '——循环没真的跑起来'
    )


class FastPullLoopHarness:
    """把 `pull_task` 的等待面换成「轮次 + 副作用」事件（0 墙钟秒）。

    一个用例一个 harness：`run()` 会断言轮次账本已复位，复用前先 `reset()`。
    """

    def __init__(
        self,
        monkeypatch,
        guard_seconds=PULL_LOOP_GUARD_SECONDS,
        *,
        reset_message=None,
        timeout_message=None,
    ):
        import scheduler as scheduler_module

        self._scheduler = scheduler_module
        self.guard_seconds = guard_seconds
        # 文案可注入（见 `_default_timeout_message`）；判据本身不可注入。
        self.reset_message = reset_message or (
            '轮次账本未复位——先 reset() 或换一个新的 harness'
        )
        self.timeout_message = timeout_message or _default_timeout_message
        self.reset()

        harness = self

        async def fast_pull_sleep(seconds):
            harness.sleeps.append(seconds)
            # 让出：生产实现真等，替身必须至少给事件循环一次调度机会。
            await asyncio.sleep(0)

        monkeypatch.setattr(scheduler_module, '_pull_loop_sleep', fast_pull_sleep)

    # -- 账本 ---------------------------------------------------------------

    def reset(self):
        """清空轮次/副作用账本（每个用例开头天然是干净的）。"""
        self.sleeps = []
        self.rounds_seen = 0
        self.effect_seen = 0
        self.rounds_target = 1
        self.rounds_event = asyncio.Event()
        self.effect_event = asyncio.Event()

    # -- 由测试侧替身调用的两个信号 -----------------------------------------

    def count_round(self):
        """pull 请求替身入口调用：记一轮，够数就唤醒等待方。"""
        self.rounds_seen += 1
        if self.rounds_seen >= self.rounds_target:
            self.rounds_event.set()

    def signal_effect(self):
        """被测副作用落地处调用（failed 回调已发、账本已改动……）。"""
        self.effect_seen += 1
        self.effect_event.set()

    # -- 驱动 ---------------------------------------------------------------

    async def run(self, rounds=1, wait_effect=True):
        """跑到「发出第 rounds 轮 pull」且（可选）副作用落地为止，再取消循环。

        rounds=1、wait_effect=True 的组合是最常用的：第 1 轮 pull 已发出、该轮
        的 accept/回调/账本全部落地，因此对**第 1 轮副作用**的断言成立；比旧
        写法 `asyncio.sleep(1.4)` 更强（它是「猜 1.4s 够不够」）也更稳。

        `wait_effect=False` 是不等副作用的口径（`_FastPullLoopMixin.
        _run_loop_briefly` 用它：只等第 `rounds` 轮 pull 已发出）。
        """
        assert self.rounds_seen == 0, self.reset_message
        self.rounds_target = rounds
        events = [self.rounds_event]
        if wait_effect:
            events.append(self.effect_event)

        task = asyncio.create_task(self._scheduler.pull_task())
        observed = False
        try:
            await asyncio.wait_for(
                asyncio.gather(*(event.wait() for event in events)),
                timeout=self.guard_seconds,
            )
            observed = True
        except TimeoutError:
            pass
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

        assert observed, self.timeout_message(self, rounds, wait_effect)
        # 有牙的判据：真的跑过预期轮数（不是「pull_task 被调用过」）。
        assert self.rounds_seen >= rounds, self.rounds_seen
        if wait_effect:
            assert self.effect_seen >= 1, '副作用没有落地'
        return self