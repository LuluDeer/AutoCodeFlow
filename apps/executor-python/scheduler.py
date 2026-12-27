import asyncio
import logging
import random
import shutil
import time
import uuid
import weakref
import httpx
import threading
from typing import Any
from tenacity import (
    retry,
    stop_after_attempt,
    wait_exponential,
    wait_combine,
    wait_random,
    retry_if_exception_type,
    before_sleep_log,
)
from admin_api import build_admin_api_url, get_admin_api_base_url
from config import settings, EXECUTOR_VERSION, PROTOCOL_VERSION, MAX_RUNNING_EXECUTION_IDS
import psutil
from auth import (
    get_current_token,
    adopt_executor_token_hash,
    request_with_self_heal,
    _unwrap_envelope,
    is_registration_conflict_active,
)
from executor_instance_id import get_executor_instance_id
from capabilities import python_executor_capabilities
# ARCH-33（ADR-016）：pull 控制面命令的本地执行分派。commands.py 对 scheduler
# 只在函数内延迟导入 get_http_client，故此处模块级导入不成环。
from commands import run_control_commands
from config_pull import maybe_pull_config
from pull_ack import schedule_pull_claim_ack


# 历史入口别名（旧调用方/测试从 scheduler 导入 `_maybe_pull_config`）。
_maybe_pull_config = maybe_pull_config

logger = logging.getLogger(__name__)

# R9 (round-9): the process-life identity now lives in startup_identity.py
# (auth.py needs it for POST /token and cannot import scheduler.py — cycle).
# Re-exported here so existing importers (main.py, tests) keep working.
from startup_identity import executor_started_at, executor_startup_id  # noqa: F401

# ARCH-36（ADR-017 阶段 2）：稳定设备指纹（register / heartbeat 同源，memo 一次）。
from device_identity import get_device_fingerprint
# S4-C4（协议 v9）：心跳上报沙箱姿态。取 sandbox.py 的常量而不是就地写 'bwrap'
# ——执行路径（build_sandbox_command）与上报口径必须**同一个**字面量，否则
# 「报的是沙箱、跑的是直跑」这种最坏情况在两侧各写一份时无人能发现。sandbox.py
# 模块级只导标准库（settings 在函数内取），故此处模块级导入不成环。
from sandbox import SANDBOX_BWRAP
from traceparent import is_valid_traceparent

# EXE-VER-1: 版本漂移告警节流（node scheduler.ts warnVersionDriftThrottled 对齐）
# —— 同一次不合规期最多每 10 分钟 warning 一条，防 30s 心跳刷屏。
_VERSION_DRIFT_WARN_INTERVAL_SECONDS = 10 * 60
_last_version_drift_warn_at = 0.0


# R18/task-71：pull 单轮**总截止线**（秒）。
#
# R17/task-67 实测并登记的关键事实：`httpx timeout=35` 是 **per-operation**
# （connect/read/write/pool 各自 35s），不是整请求总时限。一次「connect
# 阶段慢 30s 再建立 + 服务端正常 hold 25s」的合法慢链路实测总耗时 ≈55s，
# 已超出 R17 定的 50s 上界；极端情况 connect 35s + read 35s 可到 70s。
# node 侧用 `PULL_STALL_TIMEOUT_MS = 45_000` 的外层看门狗兜住**整轮**
# （含 40s 请求超时与其重试），python 此前没有对应物。
#
# 取值 45s，与 node 的看门狗逐字对齐：
#   * R17 区间：下界 = 25s(hold) + 0.5s(服务端轮询粒度) + 2s(网络余量)
#     = 27.5s；上界 = min(2×25s, 55s 硬帽) = 50s。45s 在区间内且距上界 5s。
#   * 必须 > 单次 httpx read 35s（否则健康长轮询会在服务端返回前被自己
#     掐断），同时把「connect + read」两段相加的最坏情况从 70s 压到 45s。
#
# 超时语义**对齐 node**：node 的看门狗 abort 在飞请求后，`pullOnceWithOutcome`
# 的 catch 把本轮记成 `error`（warn + 指数退避），不是「本轮没任务」的 idle
# 节拍。这里同样返回 `_PULL_OUTCOME_ERROR`，交给 `pull_task` 既有的错误退避
# 路径；预留槽位由 `_pull_once` 的 finally 唯一释放。
# 测试 / 反证可用 `asyncio.timeout(None)` 的语义把该常量 patch 成 None 关闭。
PULL_REQUEST_DEADLINE_SECONDS: float | None = 45.0


def _warn_version_drift_if_noncompliant(payload: Any) -> None:
    """中心端 EXECUTOR_MIN_VERSION 门禁开启且本执行器版本低于下限时，心跳响应
    回显 ``versionCompliant: false`` —— 据此打漂移告警日志；升级执行器（重装
    artifact）后响应回到 true，日志自然静默。门禁关闭时回显恒 true，零开销。
    """
    global _last_version_drift_warn_at
    if not isinstance(payload, dict) or payload.get('versionCompliant') is not False:
        return
    now = time.monotonic()
    if now - _last_version_drift_warn_at < _VERSION_DRIFT_WARN_INTERVAL_SECONDS:
        return
    _last_version_drift_warn_at = now
    logger.warning(
        'Version drift: executor %s is below the admin-required minimum %s '
        '(EXECUTOR_MIN_VERSION). New task dispatch may be refused for this '
        'executor — upgrade by re-running the install command or downloading '
        'the latest executor artifact.',
        EXECUTOR_VERSION, payload.get('minVersion'),
    )


# Global count of currently-running tasks with thread-safe operations
running_count = 0
_running_count_lock = threading.Lock()


# O-24: process-wide httpx.AsyncClient singleton for the high-frequency admin
# paths (pull long-poll, heartbeat, and the executor-python callback report /
# replay). The previous code opened and closed a fresh pool per pull/heartbeat/
# callback (`async with httpx.AsyncClient()`), so every long-poll tick and every
# terminal result paid a new-connection-pool setup cost. One shared client keeps a
# warm connection pool.
#
# The client is keyed by the *running event loop*, not a single global: asyncio
# primitives bind to the loop that first awaits them, and the pytest suite runs
# one fresh loop per test (often monkeypatching httpx.AsyncClient). Keying by
# loop gives production a single long-lived client while each test loop builds
# (and the patch intercepts) its own, so there is no cross-loop reuse.
#
# The key is the loop OBJECT itself in a WeakKeyDictionary (not id(loop)):
# object ids are reused once a loop is garbage-collected, which would otherwise
# return a previous test's cached (patched/closed) client for a new loop.
# Weak-keying also drops the entry as soon as a loop is gone.
_http_client_by_loop: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient]" = (
    weakref.WeakKeyDictionary()
)


def get_http_client() -> "httpx.AsyncClient":
    """Return the shared AsyncClient for the current event loop (O-24).

    Constructed lazily on first use on the running loop. ``trust_env=False``
    and a 10s default timeout preserve the previous pull/heartbeat
    (trust_env=False) and callback/replay (timeout=10) behavior; per-request
    ``timeout=`` overrides (pull 35s, heartbeat 5s) still win inside
    request_with_self_heal."""
    loop = asyncio.get_running_loop()
    client = _http_client_by_loop.get(loop)
    if client is None or getattr(client, "is_closed", False):
        client = httpx.AsyncClient(trust_env=False, timeout=10.0)
        _http_client_by_loop[loop] = client
    return client


async def aclose_http_clients() -> None:
    """Close every per-loop client (called from the executor shutdown hook)."""
    global _http_client_by_loop
    for client in list(_http_client_by_loop.values()):
        try:
            await client.aclose()
        except Exception:  # noqa: BLE001 - best-effort shutdown
            pass
    _http_client_by_loop.clear()

def get_running_count() -> int:
    global running_count
    with _running_count_lock:
        return running_count

def increment_running() -> None:
    global running_count
    with _running_count_lock:
        running_count += 1

def decrement_running() -> None:
    global running_count
    with _running_count_lock:
        running_count = max(0, running_count - 1)
        active_jobs = max(0, running_count - _pull_reserved_slots)
    from main import mark_drained_if_zero
    mark_drained_if_zero(active_jobs)


def try_reserve_running_slot(*, track_pull: bool = False) -> bool:
    """E-01（P1）pull 容量竞态——预留槽位原语（node pull.ts 同款原子模式）。

    在发起 pull 长轮询【之前】原子预留一个执行槽位：与 push 派发占用槽位
    的入口（accept_execution → increment_running）使用同一 running 计数账
    本，check-then-act 在同一把锁内完成。预留成功返回 True，槽位由调用方
    持有——admin 无任务返回/领取被拒时经 release_running_slot() 归还；领取
    成功（accept_execution 的 slot_pre_reserved 模式）时预留即正式占用，
    完成路径 _run_and_callback 的 decrement_running 归还的正是这一个槽位。

    When ``track_pull=True``, increments ``_pull_reserved_slots`` atomically
    under ``_running_count_lock`` alongside ``running_count`` so concurrent
    ``decrement_running()`` calls always see a consistent active-job count.
    """
    global running_count, _pull_reserved_slots
    with _running_count_lock:
        if running_count >= settings.max_concurrent_tasks:
            return False
        running_count += 1
        if track_pull:
            _pull_reserved_slots += 1
        return True


def release_running_slot(*, untrack_pull: bool = False) -> None:
    """E-01: 归还 try_reserve_running_slot() 预留的槽位（同一账本；
    max(0, …) 钳制与既有 decrement_running 释放路径一致）。

    When ``untrack_pull=True``, decrements ``_pull_reserved_slots`` and
    ``running_count`` atomically under ``_running_count_lock`` BEFORE calling
    ``mark_drained_if_zero`` so a stale pull reservation is never subtracted
    from real running jobs (preventing premature ``drainedAt``).
    """
    global running_count, _pull_reserved_slots
    with _running_count_lock:
        if untrack_pull:
            _pull_reserved_slots = max(0, _pull_reserved_slots - 1)
        running_count = max(0, running_count - 1)
        active_jobs = max(0, running_count - _pull_reserved_slots)
    from main import mark_drained_if_zero
    mark_drained_if_zero(active_jobs)


def pull_free_slots(
    max_concurrent_tasks: int, running_count_value: int, slot_reserved: bool
) -> int:
    """E-01-STARVE（审计 P1-5）：pull 长轮询上报的 ``freeSlots``。

    语义是「**除本次预留之外**还能接多少任务」。预留成立时 ``running_count``
    已经含了这 1 个预留（``try_reserve_running_slot`` 在发起长轮询之前完成），
    所以必须把这一个加回去才是真实空闲数。

    缺陷现场（修复前为 ``max(0, max_concurrent_tasks - get_running_count())``）：
    ``max_concurrent_tasks == 1`` 且预留成功 → ``max(0, 1-1) = 0`` → admin 判定
    「无空槽」永不出队 → 执行器**永久饥饿**。desktop 默认就是 pull 模式，
    且 ``MAX_CONCURRENT_TASKS=1`` 是受支持的真实配置。

    **不能**只看账本数字推断预留（``running == max`` 既可能是「满载」也可能是
    「max-1 个真任务 + 1 个预留」），所以预留状态必须由调用方显式传入——这也
    正是修复前那条「max-1 ≥ 1」注释出错的根本原因：它假设了一个账本里并不
    存在的信息。

    node 侧 ``pull.ts`` 的 ``pullFreeSlotsFor`` 是同一口径的镜像实现，
    两侧必须同时改（pull.spec.ts / test_scheduler.py 各钉一份）。
    """
    capacity = max(1, int(max_concurrent_tasks))
    available = capacity - int(running_count_value) + (1 if slot_reserved else 0)
    return max(0, min(capacity, available))


def _get_admin_api_url() -> str:
    """Get the appropriate Admin API base URL for heartbeat."""
    return get_admin_api_base_url()


# NETOPT-C P2-1 对齐：心跳体 runningExecutionIds 的封顶值 MAX_RUNNING_EXECUTION_IDS
# 由 config.py 单点定义（executor-node scheduler.ts 同值 10000），随下方 config
# 导入一并取得。**此前这里硬编码 200**，且旁边那句 "capped at 200 ids (node
# parity, ...)" 是**错的**——node 侧从来不是 200，它自 NETOPT-C P2-1 起就是
# 10000。python 抄了一个不存在的"parity"。
#
# 为什么这个不一致是真缺陷（不是无害的保守取值）：
# admin 的 stale sweep（scheduler.service.ts recoverStaleExecutions）把
# 「该 executionId 出现在执行器上报的 runningExecutionIds 里」当作**唯一**的
# 活性证据——命中即跳过恢复（宽限到 max(6×timeout, 5min) 的绝对兜底），未命中
# 则按 stale 判死并恢复成 FAILED。并发 >200 时第 201+ 个在跑执行从上报里
# 消失，其活性宽限**静默失效**：一个正在健康长跑（prepare 期 git clone + venv
# 可达 ~600s）的任务会被提前恢复成 FAILED——正是 E1 引入该字段要消灭的误判，
# 只是触发条件从「0 个 id（旧版不上报）」变成了「>200 个 id」。
#
# 完整根因/取值论证（含心跳 1mb body 上限的体积核算）见 config.py 该常量处。
#
# E1 (CONSISTENCY round, parity with executor-node scheduler.ts STALE-01):
# admin's recoverStaleExecutions grants liveness protection ONLY to executors
# that report runningExecutionIds — a missing field means "legacy executor,
# never reported" and skips the protection (scheduler.service.ts:631), so a
# python executor in the prepare stage (git clone + venv, up to ~600s) gets
# its execution misjudged FAILED mid-run. The live-execution registry lives
# in routers/execute.py which imports this module — importing back would form
# a cycle, so the data owner registers its getter here (same posture as node).
# The field must ALWAYS be sent (an empty list = reported & idle); the only
# forbidden shape is omitting it.
def _default_running_execution_ids() -> list:
    return []


_running_execution_ids_provider = _default_running_execution_ids


def register_running_execution_ids_provider(fn) -> None:
    """Install the getter returning currently-live executionIds."""
    global _running_execution_ids_provider
    _running_execution_ids_provider = fn


def _capped_running_execution_ids() -> list:
    """心跳体 runningExecutionIds 的取值：截顶到 MAX_RUNNING_EXECUTION_IDS。

    与 node sendHeartbeat 逐语义对齐——**超限要 warn，不能静默截断**：被截掉
    的 id 会失去 stale sweep 的活性宽限（见常量处根因），静默截断会让运维在
    任务被误判 FAILED 时完全找不到线索。node 侧同样在此处 logger.warn
    （scheduler.ts「overflow ids lose stale-sweep grace」），python 此前连
    截断本身都没记日志。

    provider 由 routers/execute.py 在导入时注册；异常/非列表一律收敛为空列表
    ——心跳是活性上报的**唯一**通道，绝不能因为 provider 抖动而整条心跳失败
    （那会让中台判 OFFLINE，比少报 id 严重得多）。
    """
    try:
        ids = _running_execution_ids_provider()
    except Exception as exc:  # noqa: BLE001 — 心跳路径绝不向上抛
        logger.warning(
            'runningExecutionIds provider raised (%s); reporting an empty list '
            'this round to keep the heartbeat alive',
            exc,
        )
        return []
    if not isinstance(ids, list):
        logger.warning(
            'runningExecutionIds provider returned %s (expected a list); '
            'reporting an empty list this round',
            type(ids).__name__,
        )
        return []
    if len(ids) > MAX_RUNNING_EXECUTION_IDS:
        logger.warning(
            'runningExecutionIds exceeds heartbeat cap %d (%d running) — '
            'overflow ids lose stale-sweep grace',
            MAX_RUNNING_EXECUTION_IDS,
            len(ids),
        )
    return ids[:MAX_RUNNING_EXECUTION_IDS]


# E2 (node scheduler.ts deadLetterCountProvider parity): dead-letter backlog
# reported via heartbeat so long disconnections (callbacks parked on disk)
# stay visible to ops. Default provider returns 0 — an executor that has
# never imported routers/execute reports "no dead letters" rather than
# omitting the field.
def _default_dead_letter_count() -> int:
    return 0


_dead_letter_count_provider = _default_dead_letter_count


def register_dead_letter_count_provider(fn) -> None:
    """Install the getter returning the dead-letter file count."""
    global _dead_letter_count_provider
    _dead_letter_count_provider = fn


# E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：
# pull 长轮询「已预留但尚未认领」的槽位数（node pull.ts 同款上报）。
#
# 背景——为什么需要这个字段：E-01 让 pull 循环在发起 25s 长轮询**之前**先原子
# 预留一个容量槽位（try_reserve_running_slot），预留计入同一个 running 账本，
# 因此 `runningTaskCount` 在长轮询窗口内诚实包含这个预留（这正是关闭 admin
# 超卖竞态窗口的机制本身）。
#
# 但 `runningExecutionIds` 来自**另一个账本**（routers/execute.py 的
# _live_executions 字典，只有真正领取到的执行才有 id）。空闲执行器几乎始终
# 处在长轮询窗口内，于是稳态下就是「runningTaskCount=1 + runningExecutionIds=[]」
# ——两个数字都对，却度量了不同的东西：前者是**已占槽位**，后者是**在跑执行**。
#
# 后果（生产现象）：中台详情页把两者交叉核对，遂恒亮「活性上报 0 条，与运行
# 计数 1 不一致」，并显示「当前运行任务 1/10」——而该设备上确实没有任何任务
# 在跑。这不是计数泄漏，也不是卡住的任务，是 E-01 预留窗口的**上报口径缺失**。
#
# 修法：预留方（pull 循环）把「预留中」的槽位数单独上报，中台据此把
# 「已占槽位」换算成「实际运行 = runningTaskCount − reservedSlots」，派发闸门
# 仍读 runningTaskCount（E-01 的防超卖语义逐字节不变）。
_pull_reserved_slots = 0


def get_pull_reserved_slots() -> int:
    """E-01-RPT: 当前「已预留但尚未认领」的槽位数（恒为 0 或 1）。

    Protected by ``_running_count_lock`` alongside ``running_count`` so drain
    and metrics calculations never observe torn slot/reservation reads.
    """
    with _running_count_lock:
        return _pull_reserved_slots


def _track_pull_reservation() -> None:
    """E-01-RPT: 与 `reserved = True` 同点调用（预留成立）。"""
    global _pull_reserved_slots
    with _running_count_lock:
        _pull_reserved_slots += 1


def _untrack_pull_reservation() -> None:
    """E-01-RPT: 与 `reserved = False` 同点调用（所有权移交或归还）。
    max(0, …) 钳制与 release_running_slot/decrement_running 的钳制口径一致
    ——纯防御，真值恒 0/1。"""
    global _pull_reserved_slots
    with _running_count_lock:
        _pull_reserved_slots = max(0, _pull_reserved_slots - 1)


# FR-13/FR-14（python_task_multiversion, CONTRACT.md §2.3）：解释器缓存池清单
# 随心跳上报，完全复刻上面两个 provider 的模式（数据归 main.py 所有，本模块
# 只持有一个 getter——main 反向 import scheduler 会成环）。
#
# 字段缺省语义（§2.3 admin 采纳规则）：缺省 = 保留 DB 旧值；`[]` = 已上报且
# 池为空。默认 provider 返回 **[]（不是 None）**：本执行器版本必然会上报该
# 字段（main 在 lifespan 里接上真实 provider），未接线只可能是测试/独立导入，
# 此时"已上报且为空"比"未上报"更诚实，也不会让 admin 用 ["3.12"] 兜底把任务
# 派到池里没有该版本的执行器上。
#
# 刷新语义：provider 由 main 提供，内部复用 WS3 探测模块的缓存（池变化后由
# 模块侧 invalidate_cache 收敛），因此心跳路径**不会**每次 spawn 一个 uv 进程
# （NFR-10）。
def _default_interpreters() -> list:
    return []


_interpreters_provider = _default_interpreters


def register_interpreters_provider(fn) -> None:
    """Install the getter returning the interpreter pool inventory."""
    global _interpreters_provider
    _interpreters_provider = fn


def _collect_interpreters() -> list:
    """Provider 输出归一为契约形状的 list（CONTRACT.md §2.2）。

    上报的是"能力快照"，任何异常都不能让心跳失败——那会让 admin 判执行器
    OFFLINE，代价远大于少报一次清单。异常/非 list 一律收敛为空列表。"""
    try:
        value = _interpreters_provider()
    except Exception as exc:  # noqa: BLE001 - 心跳绝不因上报失败而中断
        logger.warning('interpreters provider failed; reporting an empty inventory: %s', exc)
        return []
    if not isinstance(value, list):
        logger.warning('interpreters provider returned %s, expected list', type(value).__name__)
        return []
    return value


def _disk_usage_percent() -> float | None:
    """A7（第四轮审计）：work_dir 所在文件系统已用百分比（0-100）。

    与 maintenance.disk_usage_percent 同口径（shutil.disk_usage 的 free——
    非特权用户真实可写空间，node 侧 fs.statfs.f_bavail 对齐）。计量失败返回
    **None**——心跳载荷据此**整个键缺席**（= 未上报，admin 保留 DB 旧值），
    不会把一次失败的计量伪装成「0% 无压力」（与 deviceFingerprint 缺席语义同形）。"""
    try:
        usage = shutil.disk_usage(settings.work_dir)
        if usage.total <= 0:
            return None
        return round((usage.total - usage.free) / usage.total * 100, 1)
    except OSError:
        return None


def _heartbeat_payload(cpu: float, mem: float) -> dict:
    """心跳载荷（提为具名函数只为让 ARCH-36 的指纹键可**条件**加入）。

    ARCH-36（ADR-017 阶段 2）：`deviceFingerprint` 在采集成功时才**加入该键**，
    采集失败时**整个键缺席**——与 node 侧 `getDeviceFingerprint() ?? undefined`
    （JSON 序列化时丢弃 undefined）逐字节同形。admin 对「键缺席」的语义是
    「保留已存值」，故缺席与送 null 在此处**不等价**：前者不动 DB，后者需要
    admin 额外把非字符串判为无效。两端都省略，语义单一。
    """
    from main import is_draining

    payload = {
        'address': settings.executor_address_public or settings.executor_address,
        'cpuUsage': cpu,
        'memUsage': mem,
        'runningTaskCount': get_running_count(),
        'draining': bool(is_draining()),
        # E-01: runningTaskCount 诚实包含 pull 循环「预留中」的槽位——
        # 预留即占位（try_reserve_running_slot 与 push 派发同一账本），
        # admin 容量核算在长轮询窗口内看到的就是满载，不会再把 push 派
        # 发塞进最后一个空槽（这正是关闭竞态窗口的机制本身）。
        # E1: liveness report — capped at MAX_RUNNING_EXECUTION_IDS (10000),
        # matching executor-node scheduler.ts sendHeartbeat. Always present,
        # never omitted. 见上方常量处的完整根因说明（旧值 200 会让并发 >200
        # 的在跑执行从活性判据里消失、被 stale sweep 提前恢复成 FAILED）。
        'runningExecutionIds': _capped_running_execution_ids(),
        # E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：
        # runningTaskCount 含 pull 长轮询「预留中」的槽位（E-01 防超卖机制），
        # 而 runningExecutionIds 只含真正领取到的执行——空闲执行器稳态下恒为
        # 「1 + []」，中台详情页因此恒亮「不一致」告警。此处把预留数单独上报，
        # 中台即可算出「实际运行 = runningTaskCount − reservedSlots」。
        #
        # 语义红线：**始终发送该字段**（含 0），与 runningExecutionIds 同款
        # 三态纪律——`0` = 已上报且无预留，字段缺席 = 旧版执行器未上报（中台
        # 回落到「按已占槽位显示」的旧口径，行为与引入前逐字节一致）。
        'reservedSlots': get_pull_reserved_slots(),
        # A7（第四轮审计）：磁盘水位透出。admin 侧 diskUsage 列既有白名单采纳
        # 环直接落库，无需新迁移。计量失败整个键缺席（未上报语义），与
        # deviceFingerprint 的条件加入模式一致。
        **({'diskUsage': disk} if (disk := _disk_usage_percent()) is not None else {}),
        # E2: dead-letter backlog (node scheduler.ts sendHeartbeat sends
        # deadLetterCountProvider()). Always present, never omitted; the
        # provider serves a cached count so this never rescans the disk.
        'deadLetterCount': max(0, int(_dead_letter_count_provider())),
        # FR-13/FR-14（python_task_multiversion, CONTRACT.md §2.3）：解释器
        # 缓存池清单——与 runningExecutionIds/deadLetterCount 同一 provider
        # 模式。池变化时由 WS3 模块的 invalidate_cache 收敛，provider 本身
        # 走缓存，心跳不会每次探测（NFR-10）。
        'interpreters': _collect_interpreters(),
        'restartedAt': executor_started_at,
        'startupId': executor_startup_id,
        # EXE-VER-1: 版本随心跳上报（node scheduler.ts 对齐，可选字段）；
        # 中心端 EXECUTOR_MIN_VERSION 门禁开启时在响应回显合规态（下方消费）。
        'version': EXECUTOR_VERSION,
        # PROTOCOL-VER（B-3/U-2）：协议版本随心跳回传（与 register 同源），
        # 中台可据此在心跳路径做兼容性分支（见 config.py PROTOCOL_VERSION）。
        'protocolVersion': PROTOCOL_VERSION,
        # 协议 v8（方案 b，接管自愈）：/token 409 慢性冲突自报。恒发送
        # （含 false）——与 node scheduler.sendHeartbeat 同口径，「无冲突」
        # 是真事实；键缺席才是「未上报」。
        'registrationConflict': is_registration_conflict_active(),
        # 共享能力声明：心跳随附与 register 一致的可执行能力集合，控制面
        # 可按同一份清单做派发/运维判定。
        'capabilities': python_executor_capabilities(),
        # 行 id（工单 11 / ADR-017 §3）：注册后持久化，供中台在同址多行
        # 且指纹歧义时按行定位；本地无记录时键省略（legacy 行为不变）。
        **({'executorId': instance_id} if (instance_id := get_executor_instance_id()) else {}),
        # P2-4（执行器服务审计，2026-10-26）：并发上限随心跳上报——对齐
        # executor-node scheduler.ts sendHeartbeat（E9：admin 容量核算不再依赖
        # 注册期快照，读 config 对象属性，/config/reload 热更 max_concurrent_tasks
        # 后下一个心跳即回传新值）。此前只有注册载荷带该键（main.py
        # _register_payload），热更后 admin 继续按旧值派发（过派 → 本地排队 /
        # 欠派 → 空转），容量核算永久失真。admin 心跳 DTO（executor-heartbeat.
        # dto.ts maxConcurrentTasks）既有采纳面，字段始终发送（int）。
        'maxConcurrentTasks': settings.max_concurrent_tasks,
        # R3-B/P10（协议 v7）：`deployedApps` / `installedPackages` 两键在本侧
        # **恒缺席**（不带进 payload = JSON 里无此键 =「未上报」，中台保留
        # 既有数据）。事实源裁定与完整理由见 config.py PROTOCOL_VERSION 注释
        # ——node 蓝本扫描的 `<workDir>/apps/` 与 `.pkg-updates/manifests/`
        # 分别由 /api/deploy、/api/update-package 落盘，两条路由均为 node-only
        # （protocol.json executorNodeOnly 段），python 从不创建这些事实，
        # 不硬造空数组（[] = 「明确没有」，与「不知道」不可混）。
        #
        # 方案 b（协议 v8）：`registrationConflict` 键**恒发送**（见上方载荷
        # 段）——auth._fetch_token 已识别 /token 409 并置位冲突标志，成功取回
        # token 即清除，与 node 侧同一状态机语义。
        #
        # S4-C4（协议 v9，沙箱姿态在控制面可见）：`taskSandbox` 键在本侧
        # **恒发送**（含空串）——与上面两键的「恒缺席」裁定**相反**，理由是
        # 沙箱姿态是**本机配置的直接回显**而非「观测结果」：本侧有
        # `settings.task_sandbox` 这个真值（pydantic 校验器只放行 '' 与
        # 'bwrap'，其它取值启动即失败），没有「不知道」这回事。
        #
        # 三态纪律（与 node 侧 scheduler.sendHeartbeat 逐字节同形）：
        #   · 'bwrap' = 已上报且在 fail-closed 沙箱里（bubblewrap 只读 rootfs +
        #     user ns + PrivateTmp；配置了 bwrap 但二进制缺失/平台不符时任务
        #     直接失败，绝不静默降级成直跑）；
        #   · ''      = 已上报且**直跑**（未沙箱）——空串是**一个真值**，不是
        #     「没上报」；
        #   · 键缺席 = 未上报，只可能来自旧执行器（升级期新旧并存）或非法上报。
        # **缺席 ≠ 直跑**：把缺席读成直跑就退回「看不出来」的原状（这正是
        # 本项要修的缺陷）。
        #
        # 归一口径：执行路径（sandbox.py build_sandbox_command）只认
        # SANDBOX_BWRAP = 'bwrap'，其余取值一律直跑，故这里报 '' 是**诚实**
        # 的（不是「猜」）。协议取值域只有 '' 与 'bwrap'，见 protocol.json
        # compatibilityMatrix v9。
        'taskSandbox': settings.task_sandbox if settings.task_sandbox == SANDBOX_BWRAP else '',
    }
    # ARCH-36（ADR-017 阶段 2）：设备指纹随心跳**幂等重传**（register 已落库）。
    # 价值：①「注册期数据目录恰好只读、之后恢复」可自愈；② admin 可比对注册期
    # 与心跳期是否一致（不一致 = 盐文件被换 / 工作目录改了）。memo 命中后是纯
    # 内存读取，心跳路径零额外开销。
    fingerprint = get_device_fingerprint()
    if fingerprint:
        payload['deviceFingerprint'] = fingerprint
    return payload


# ───────────────────────────────────────────────────────────────────────────
# 心跳的**两个真实等待点**（TEST-CLOCK，审计 optimization-2026-12-01
# test-suite.md P5：把真实等待改成可注入时钟）
#
# 心跳路径上有两处「不等待就没有意义」的阻塞，两处都收成**模块级单点**，
# 默认实现与改造前逐字等价，因此生产行为一字不变：
#
#   1. `_heartbeat_cpu_percent`：`psutil.cpu_percent(interval=1)` 的 1s 采样
#      窗口（R4-C P3 只是把它挪进线程，没有、也不该取消这个窗口——interval=0
#      读到的是「上次调用至今」的增量，跨心跳不可比）。测试把**这个函数**换成
#      立即返回的替身即可省掉每次尝试的 1s，而 `interval=1` 的生产契约由
#      `tests/test_scheduler.py::TestHeartbeatCpuSampling` 单独钉住。
#   2. `_heartbeat_retry_sleep`：tenacity 退避的**唯一** sleep 点（生产默认
#      `await asyncio.sleep(seconds)`，与 tenacity 自己的默认实现 `_portable_async_sleep`
#      等价）。它通过 `@retry(sleep=...)` 这个**公开构造参数**接进去，测试用
#      `_send_heartbeat.retry.sleep`（tenacity 解析并持有的同一个对象）换成
#      推进虚拟时间的假时钟。
#
# 两处都是**显式注入面**：不 patch `asyncio.sleep` 这种全局模块属性（那会把
# 同一个事件循环里测试自己的等待也变成空转，见 tests/test_scheduler.py 里
# 「不要 monkeypatch asyncio.sleep 本身」的注释），也不引入隐式全局依赖。
_HEARTBEAT_CPU_SAMPLE_INTERVAL_SECONDS = 1


def _heartbeat_cpu_percent(interval: float = _HEARTBEAT_CPU_SAMPLE_INTERVAL_SECONDS) -> float:
    """心跳 CPU 采样单点（在 `asyncio.to_thread` 里跑，不阻塞事件循环）。"""
    return psutil.cpu_percent(interval)


async def _heartbeat_retry_sleep(seconds: float) -> None:
    """tenacity 心跳退避的唯一等待点——单点可注入（测试用假时钟，不真等）。"""
    await asyncio.sleep(seconds)


@retry(
    stop=stop_after_attempt(3),
    # E-44: 心跳重试叠加随机抖动（0~2s），避免多 executor 在相同 admin 恢复
    # 窗口后同步重试（惊群）；与 node/execute 回调退避的 (0.5+random) 抖动同源。
    wait=wait_combine(
        wait_exponential(multiplier=1, min=1, max=8),
        wait_random(min=0, max=2),
    ),
    retry=retry_if_exception_type((httpx.HTTPError, httpx.TimeoutException, httpx.TransportError, OSError)),
    # TEST-CLOCK：退避的 sleep 收成单点（默认仍是 asyncio.sleep，行为逐字不变）。
    sleep=_heartbeat_retry_sleep,
    before_sleep=before_sleep_log(logger, logging.WARNING),
    # 不要 retry_error_callback：tenacity 耗尽重试时若不抛异常，调用方拿到的
    # 是**正常返回**。历史实现让它返回 None，于是 heartbeat_task 里
    # `await _send_heartbeat(...)` 之后无条件 `record_heartbeat(True)` ——
    # admin 不可达/DNS 断/心跳恒 401 时 /health 反而报 healthy 并刷新
    # lastHeartbeat，把「执行器与中台失联」这件事伪装成健康（运维盲区）。
    # 现在 RetryError 会向上抛，落到 except 分支 record_heartbeat(False)。
)
async def _send_heartbeat(client: httpx.AsyncClient, token: str, trace_id: str = None) -> None:
    """ERR-04: single heartbeat attempt — tenacity retries this on transient failures.

    R11 (round-11, port of executor-node R10 gap #3): the request goes through
    ``request_with_self_heal`` so a 401 (admin rotated our per-executor token
    out from under us, e.g. the admin-UI rotate-token button) triggers ONE
    immediate re-fetch + retry instead of waiting for the 30-minute scheduled
    refresh — during which the heartbeat would keep 401ing and the executor
    get marked OFFLINE after 3 missed intervals. The heal is bounded to one
    auth retry per attempt (a persistent 401 still falls through to
    ``raise_for_status`` below and the tenacity loop), and admin-api's
    issueToken is idempotent per (address, startupId), so concurrent 401s
    converge on the same token instead of rotating.
    """
    # OPS-03: propagate trace ID for cross-service tracing
    headers = {'X-Trace-Id': trace_id} if trace_id else {}
    cpu = await asyncio.to_thread(
        _heartbeat_cpu_percent, _HEARTBEAT_CPU_SAMPLE_INTERVAL_SECONDS)
    mem = psutil.virtual_memory().percent
    response = await request_with_self_heal(
        client,
        'post',
        build_admin_api_url('/executors/heartbeat'),
        token=token,
        headers=headers,
        json=_heartbeat_payload(cpu, mem),
        timeout=5,
    )
    response.raise_for_status()
    # R9 (round-9, W3 parity with executor-node scheduler.ts): admin
    # heartbeats echo the executor's current stored tokenHash
    # ({code,message,data:{tokenHash}} envelope) — adopt it so the
    # per-execution callback-token HMAC key follows admin-side rotations
    # instead of going stale (picked up within heartbeatIntervalSeconds).
    try:
        payload = response.json()
        adopt_executor_token_hash(payload)
        # EXE-VER-1: 版本漂移提醒（同一响应包络内消费 versionCompliant）。
        _warn_version_drift_if_noncompliant(payload)
    except Exception:  # pragma: no cover - non-JSON / empty admin bodies
        pass


# ───────────────────────────────────────────────────────────────────────────
# PULL-CADENCE（审计 2026-12-01 发现 4，P1）：pull 循环节拍
#
# ## 为什么不再有固定 sleep
#
# 旧实现在循环体**首行** `await asyncio.sleep(1)`，于是「刚领到任务」的那一
# 轮也要睡满 1s 才进入下一轮：派发速率上限 = 1/(1s + RTT) ≈ 0.9 exec/s，与
# `max_concurrent_tasks`（默认 10）彻底脱钩。短任务（<1s）场景下 10 并发实际
# 跑成 1 并发，槽位是空的、sleep 却照睡。这个固定 sleep 从来不是「限速」的
# 正确位置——真正的限速在**服务端**：`/executors/pull` 是 waitMs=25000 的长
# 轮询，队列空时请求本身就会在服务端阻塞 25s。客户端再叠 1s 只会让「有任务
# 的那一轮」也白等，不提供任何保护。
#
# ## 谁负责阻塞
#
#   * **空轮**（服务端长轮询超时、无任务返回）：服务端已阻塞 ~25s → 客户端
#     **不额外 sleep**，立即进下一轮。
#   * **满载轮**（freeSlots=0，只发命令）：语义不变，**仍然始终长轮询**——
#     满载执行器必须能收到 deploy/stop/config-reload（ARCH-33）；这轮同样是
#     服务端阻塞的，同样不额外 sleep。
#   * **领到任务**（accept 成功）：槽位在该轮已从「预留」转为「正式占用」，
#     循环必须**立刻**转下一轮，才能在还有空槽时连续领取（这里正是旧实现的
#     吞吐瓶颈）。
#
# ## 什么情况才退避
#
#   1. **异常路径**（请求抛错 / raise_for_status 非 2xx / 响应解析失败）：
#      指数退避，见 _pull_error_backoff_seconds。这类失败通常是 admin 不可达
#      或认证故障——此时长轮询**没有**在服务端阻塞（请求几毫秒就返回），若不
#      退避会形成每秒数百次的热循环（旧 sleep(1) 顺带承担的正是这个职责，
#      挪走后必须由这里接手）。
#   2. **立即返回的空轮**（本轮耗时 < 200ms 且无任务）：说明服务端**没有**
#      阻塞（限流档返回 200 空体、反代提前断流、旧中台不做长轮询等）——同样
#      会退化成本地热循环，故补一次 200ms–1s 的**小**退避。判据用「本轮往返
#      耗时」而不是「无条件 sleep」，因此真长轮询（阻塞 25s）永远不会触发它。
#
# ## 上限与复位
#
#   * 错误退避：0.5s 起、×2 增长、**上限 30s**（+0–20% 抖动防多执行器同步
#     重试形成惊群）。上限刻意压在长轮询窗口（25s）量级而不是更大：退避只在
#     **失败**轮生效，不会与 25s 正常阻塞叠加成「固定空转」；30s 也保证 admin
#     恢复后最迟半分钟内重新接上派发，而单执行器的失败重试速率上限是 2/min，
#     远低于任何限流档。
#   * 复位：**成功一次即复位**——领到任务、或任何一次正常 HTTP 往返（哪怕
#     task=null）都把连续失败计数清零；只有连续失败才让退避继续增长。
# ───────────────────────────────────────────────────────────────────────────

_PULL_OUTCOME_CLAIMED = 'claimed'
_PULL_OUTCOME_IDLE = 'idle'
_PULL_OUTCOME_ERROR = 'error'

# 错误退避：0.5s → 1s → 2s … 封顶 30s（+0–20% 抖动）。
_PULL_ERROR_BACKOFF_BASE_SECONDS = 0.5
_PULL_ERROR_BACKOFF_MAX_SECONDS = 30.0
_PULL_ERROR_BACKOFF_JITTER_RATIO = 0.2

# 空轮小退避：仅当整轮往返 < 阈值（= 服务端没阻塞）时生效，200ms–1s。
_PULL_EMPTY_ROUND_FAST_SECONDS = 0.2
_PULL_EMPTY_BACKOFF_MIN_SECONDS = 0.2
_PULL_EMPTY_BACKOFF_MAX_SECONDS = 1.0


def _pull_rand() -> float:
    """[0,1) 均匀随机——单点可注入，测试把抖动钉成确定值。"""
    return random.random()


def _pull_loop_now() -> float:
    """单调时钟——单点可注入（pytest 用假时钟，不真等）。"""
    return time.monotonic()


async def _pull_loop_sleep(seconds: float) -> None:
    """pull 循环唯一的 sleep 点——单点可注入（测试用替身记录退避序列）。

    只被退避路径调用；成功/空轮（真长轮询）/满载轮都不经过这里。"""
    await asyncio.sleep(seconds)


def _pull_error_backoff_seconds(consecutive_failures: int) -> float:
    """连续失败 n 次的退避时长：基线封顶于 ``max / (1 + ratio)``，再叠 0–20% 正抖动。

    先用 ``max / (1 + ratio)`` 封顶基线再乘 ``(1 + ratio * rand)``，与 executor-node
    ``pullErrorBackoffMs`` 同口径：触顶时落在 ``[max/(1+ratio), max]``（默认 25s–30s）
    保持随机抖动，既不突破 30s 硬顶，又避免先夹 30s 再加正抖动导致抖动被钳死为 0ms。
    """
    exponent = min(max(0, int(consecutive_failures) - 1), 16)
    capped_base = _PULL_ERROR_BACKOFF_MAX_SECONDS / (
        1.0 + _PULL_ERROR_BACKOFF_JITTER_RATIO
    )
    base = min(
        capped_base,
        _PULL_ERROR_BACKOFF_BASE_SECONDS * (2 ** exponent),
    )
    rand_val = min(1.0, max(0.0, float(_pull_rand())))
    jittered = base * (1.0 + _PULL_ERROR_BACKOFF_JITTER_RATIO * rand_val)
    return min(_PULL_ERROR_BACKOFF_MAX_SECONDS, jittered)


def _pull_empty_backoff_seconds() -> float:
    """立即返回的空轮用的小退避：200ms + rand × (1s − 200ms)。"""
    span = _PULL_EMPTY_BACKOFF_MAX_SECONDS - _PULL_EMPTY_BACKOFF_MIN_SECONDS
    return _PULL_EMPTY_BACKOFF_MIN_SECONDS + span * _pull_rand()


# 重复投递护栏（只记**一条**：上一条已终结的载荷；无集合、无增长）：
#
# pull 通道是「至少一次」语义——admin 的重试链、反代重放、队列被重复 RPOP 都
# 可能把**同一条**载荷再递一次。旧实现每轮固定睡 1s，把相邻重复的频率压得很
# 低；去掉 sleep 后，相邻重复立刻变成真问题：
#   * 已 accept 的（executionId, attemptSeq）再来一次 → accept 的重复领取守卫
#     抛 400 → 本循环会为一条**正在跑**的执行补发 failed 回调（把运行中转成
#     失败，正是 E-01 要消灭的那类固化）；
#   * 已在上一轮因校验失败被拒的载荷再来一次 → 同一执行收到第二条 failed 回调。
#
# 键含 attemptSeq：admin 的重派会**递增** attemptSeq（task.processor.ts 的
# `SET attemptSeq = attemptSeq + 1`），那是新的一次派发，必须照常领取——所以
# 护栏只挡「同 executionId + 同 attemptSeq」的相邻重投。
#
# 只在**载荷已被终结**（领取成功 / 已发 failed 回调）时记录：一轮在中途抛错
# （预留释放、什么都没做）不得把该载荷记成「已处理」，否则下一次真投递会被
# 白跳过。窗口 30s 只是保险，相邻轮本身已经保证了它只挡即时重投。
_PULL_DUPLICATE_WINDOW_SECONDS = 30.0
_last_handled_pull_payload: "tuple[tuple[str, Any], float] | None" = None


def reset_pull_dedup_state_for_test() -> None:
    """测试出口：清空重复投递护栏（模块级单条记录，跨用例需要复位）。"""
    global _last_handled_pull_payload
    _last_handled_pull_payload = None


def _is_repeated_pull_payload(execution_id: str, attempt_seq: Any) -> bool:
    """上一轮是否已终结过同一条载荷（同 executionId + 同 attemptSeq）。

    只读不写——记录由 _remember_handled_pull_payload 在终结点做。"""
    previous = _last_handled_pull_payload
    if previous is None:
        return False
    previous_key, previous_at = previous
    if previous_key != (str(execution_id), attempt_seq):
        return False
    return (_pull_loop_now() - previous_at) <= _PULL_DUPLICATE_WINDOW_SECONDS


def _remember_handled_pull_payload(execution_id: str, attempt_seq: Any) -> None:
    """登记一条**已终结**的载荷（领取成功或已发 failed 回调）。"""
    global _last_handled_pull_payload
    _last_handled_pull_payload = ((str(execution_id), attempt_seq), _pull_loop_now())


async def _pull_once() -> str:
    """pull 循环的**一轮**：发一次长轮询，按结果返回一个 outcome 标签。

    返回值只影响外层循环的**节拍**（是否退避），不影响领取/释放语义：
      * ``_PULL_OUTCOME_CLAIMED`` — accept 成功，槽位所有权已移交完成路径；
      * ``_PULL_OUTCOME_IDLE``    — 本轮没有认领任何执行（空轮/满载轮/
        载荷被拒/到达时无预留槽位）；
      * ``_PULL_OUTCOME_ERROR``   — 本轮抛错（请求失败、非 2xx、解析失败等）。

    预留槽位的所有权语义（E-01）逐字保留：``reserved`` 标记 + 唯一释放点
    ``finally``，本轮之内完成，跨轮次不带任何状态。"""
    from main import is_draining, is_shutting_down
    if is_shutting_down():
        return _PULL_OUTCOME_IDLE

    # 函数内延迟导入：routers.execute 模块级 import sched，模块级反向引入
    # 会成环（import 顺序敏感）；ExecuteRequest 一并在延迟段导入。
    from routers.execute import (
        accept_execution,
        reject_pulled_execution,
        ExecutionRejected,
        ExecuteRequest,
    )
    # A-3：载荷校验失败（ValidationError）必须与 ExecutionRejected 同语义
    # 收敛（补发 failed 回调），故与 ExecuteRequest 一起在延迟段导入。
    from pydantic import ValidationError

    # E-01: 预留标记——True 期间本协程持有且仅持有一个账本槽位；
    # finally 是唯一释放点，杜绝双释放。
    reserved = False
    claimed = False
    try:
        # ARCH-33（ADR-016）+ executor-node pull.ts parity:
        # 满载或手动排空（is_draining）时**继续**长轮询（不预留任务槽位、
        # 上报 freeSlots=0），使控制面命令（kill-execution / config-reload）
        # 在满载和排空期间仍可送达，同时绝不领取新任务。
        if not is_draining() and try_reserve_running_slot(track_pull=True):
            reserved = True
        client = get_http_client()  # O-24: shared per-loop pool
        # SEC-THROTTLE-BUCKET（pull 切片，与 node pull.ts 同修法）：admin 侧
        # ExecutorAwareThrottlerGuard.getTracker 对机器面路由用
        # `executor:{x-executor-address}` 作桶键。不带该头 ⇒ 全部落进**出口 IP
        # 桶**，per-executor 桶形同虚设：单出口多台执行器会共享同一份额度而
        # 互相挤掉（pull 长轮询首当其冲）。
        #
        # 取值口径与请求体 `address` **单一来源**（同一个 pull_address 变量）：
        # 桶键取自头、服务端按载荷定位执行器行，两处各自求值一旦漂移（例如
        # public 在两次读之间被热更新改掉），就会出现「按 A 计桶、按 B 定位行」
        # 的错配。与 register/heartbeat/callback 的取值表达式逐字一致。
        pull_address = settings.executor_address_public or settings.executor_address
        pull_headers = {'x-executor-address': pull_address} if pull_address else None
        try:
            # R18/task-71：外层总 deadline 包住**整次 pull 请求**（含取 token、
            # SDK 内的 connect/TLS/写请求/等响应/401 自愈重试）。内层 timeout=35
            # 只约束单次操作；没有这层时 30s 慢 connect + 25s hold 实测可到
            # ≈55s，超过 R17 的 50s 上界（node 侧由 PULL_STALL_TIMEOUT_MS=45s
            # 封顶，其计时器同样从 postLong 的 token 获取之前开始）。
            async with asyncio.timeout(PULL_REQUEST_DEADLINE_SECONDS):
                token = await get_current_token()
                response = await request_with_self_heal(
                    client,
                    'post',
                    build_admin_api_url('/executors/pull'),
                    token=token,
                    headers=pull_headers,
                    json={
                        'address': pull_address,
                        # ADR-017 阶段 3：指纹随长轮询上报——服务端据此唯一定位本行
                        # （pull 允许同地址多行并存，否则会拉到别人的队列）。
                        'deviceFingerprint': get_device_fingerprint() or None,
                        # 工单 11 / ADR-017 §3：本地持久化的行 id，与指纹共同构成
                        # 行定位线索；服务端仅在 per-executor 令牌校验通过时采信。
                        **({'executorId': instance_id} if (instance_id := get_executor_instance_id()) else {}),
                        'waitMs': 25000,
                        # ARCH-33: 服务端据此决定是否出队任务（>0 才出队）。
                        # E-01-STARVE（审计 P1-5）：预留已计入账本，故必须按
                        # 「除本次预留之外」的空槽数上报——见 pull_free_slots
                        # 头注（max=1 时旧公式恒 0，执行器永久饥饿）。
                        'freeSlots': (
                            0
                            if is_draining()
                            else pull_free_slots(
                                settings.max_concurrent_tasks,
                                get_running_count(),
                                reserved,
                            )
                        ),
                    },
                    timeout=35,
                )
        except TimeoutError:
            # 语义对齐 node 的 PULL_STALL_TIMEOUT_MS 看门狗：abort 在飞请求后
            # 本轮记为 error（warn + 指数退避），不是「本轮没任务」的 idle
            # 快节拍。注意不能用 `asyncio.TimeoutError` 区分——3.11+ 它就是
            # 内建 TimeoutError；httpx 的 ReadTimeout 是 TransportError 子类，
            # 不会误入本分支。
            logger.warning(
                'Pull deadline exceeded after %ss — aborting the in-flight '
                'long-poll and treating this round as error (node '
                'PULL_STALL_TIMEOUT_MS parity)',
                PULL_REQUEST_DEADLINE_SECONDS,
            )
            return _PULL_OUTCOME_ERROR
        response.raise_for_status()
        try:
            data = _unwrap_envelope(response.json()) or {}
        except Exception as e:  # pragma: no cover - non-JSON / empty admin bodies
            # 解析失败按**异常**处理（200 但体不对 = 通道病态，要退避），
            # 不再静默 continue 后立刻重发下一轮。
            logger.warning('Pull failed: %s', e)
            return _PULL_OUTCOME_ERROR
        # ARCH-33（ADR-016）：先执行控制面命令。**在任何 continue 之前**——
        # 命令与任务在同一次响应里下发，若先处理任务，下面的早退路径会把
        # 这批命令连同响应一起丢掉（而中台已经认为它们投递成功了）。
        await run_control_commands(data.get('commands'))
        # E-1: 配置指纹比对 + 主动拉取（非阻塞：后台任务 + 30s 节流，与 node 同值）。
        maybe_pull_config(data.get('configVersion'))
        task = data.get('task')
        if not isinstance(task, dict) or not task.get('executionId'):
            return _PULL_OUTCOME_IDLE  # 无任务：finally 释放预留

        # ARCH-33: 满载轮不该带回任务（服务端已按 freeSlots=0 跳过出队）。
        # 防御路径——若仍带回（旧中台不认识 freeSlots），**不领取**并释放
        # 预留：没有槽位就执行会把「暂时没容量」固化成执行失败（E-01 关闭
        # 的那类问题）。载荷留给 admin 侧 stale sweep 收敛，与既有「执行器
        # 长期不拉取」同一路径。
        if not reserved or is_draining():
            logger.warning(
                'Pull returned execution %s while %s — not claiming it '
                '(admin stale sweep converges the orphan RUNNING row)',
                task.get('executionId'),
                'draining' if is_draining() else 'at capacity',
            )
            return _PULL_OUTCOME_IDLE

        execution_id = str(task['executionId'])
        # RT-02: 非法 traceparent 视同缺省（不 400、不中断任务），也不进回调/头。
        traceparent = task.get('traceparent')
        if not is_valid_traceparent(traceparent):
            traceparent = None
        if _is_repeated_pull_payload(execution_id, task.get('attemptSeq')):
            # 相邻两轮里的同一载荷（至少一次通道的重投）：不重复领取、不重复
            # 回调，释放预留后立即下一轮。判据与窗口见 _is_repeated_pull_payload。
            logger.info(
                'Pulled execution %s repeats the previous round — skipping duplicate delivery',
                execution_id,
            )
            return _PULL_OUTCOME_IDLE
        logger.info('Pulled execution %s from admin pull queue', execution_id)
        body = {k: v for k, v in task.items() if k != 'traceparent'}
        # A-3（P2）：ExecuteRequest 构造必须纳入自身的 try——此前它悬在
        # 内层 try 之外，载荷漂移/畸形抛出的 ValidationError 被外层
        # except 吞成 'Pull failed' warn，failed 回调不发，admin 侧留
        # 僵尸 RUNNING 行。现与 node pull.ts 的 schema 400 → pushCallback
        # failed 同语义：补发 failed 回调收敛（预留由 finally 释放）。
        try:
            req = ExecuteRequest(**body)
        except ValidationError as e:
            logger.warning(
                'Pulled execution %s rejected: payload validation failed: %s',
                execution_id, e,
            )
            await reject_pulled_execution(
                execution_id, f'载荷校验失败：{e}',
                traceparent if isinstance(traceparent, str) else None,
                *( (task.get('attemptSeq'),) if task.get('attemptSeq') is not None else () ),
            )
            # 已终结（failed 回调已发）：登记，避免同一畸形载荷的即时重投再发一条。
            _remember_handled_pull_payload(execution_id, task.get('attemptSeq'))
            return _PULL_OUTCOME_IDLE
        try:
            # E-01: 预留即正式占用——slot_pre_reserved 模式下 accept 不
            # 再重复计数（详见 accept_execution 注释）。
            _pulled_attempt_seq = task.get('attemptSeq')
            if _pulled_attempt_seq is not None:
                accept_execution(req, traceparent if isinstance(traceparent, str) else None,
                                 slot_pre_reserved=True, attempt_seq=_pulled_attempt_seq)
            else:
                accept_execution(req, traceparent if isinstance(traceparent, str) else None,
                                 slot_pre_reserved=True)
            reserved = False  # 所有权移交：完成路径归还该槽位
            # E-01-RPT: 预留已转为正式占用（该 executionId 随之出现在
            # runningExecutionIds 里）——此刻起它不再是「预留」，故撤销预留
            # 上报，避免中台把它从「实际运行」里又减一次（重复扣减会让显示
            # 比真值少 1）。
            _untrack_pull_reservation()
            claimed = True
            # W39-4 parity: fire-and-forget pull claim ack right after accept_execution()
            # succeeds; never blocks pull cadence or impacts execution.
            schedule_pull_claim_ack(execution_id, _pulled_attempt_seq)
            # 已终结（领取成功）：登记，避免同一载荷的即时重投触发 accept 的
            # 重复领取守卫 → 400 → 给正在跑的执行补发 failed 回调。
            _remember_handled_pull_payload(execution_id, task.get('attemptSeq'))
        except ExecutionRejected as e:
            if e.status_code == 429:
                # 防御路径（正常流程不可达）：释放预留（finally）、warn、
                # 绝不回调 failed——让 admin 侧 stale sweep 兜底收敛。
                logger.warning(
                    'Pulled execution %s rejected with 429 despite pre-reserved slot '
                    '(capacity ledger drift) — releasing reservation, no failed callback '
                    '(admin stale sweep converges the orphan RUNNING row)',
                    execution_id,
                )
            elif e.status_code in (409, 503):
                # 409（重复领取：同一 executionId / task 键已在本机活跃）与
                # 503（停机 drain / 磁盘临界水位等瞬态不可接收）均非载荷校验失败，
                # 不得补发 failed 回调——否则 409 会将 admin 侧在跑任务行误杀为 failed，
                # 503 会将停机窗口内的任务固化为永久失败。释放预留（finally）、
                # 记 warn、不补发 failed 回调（对齐 node pull.ts）。
                logger.warning(
                    'Pulled execution %s not claimed (HTTP %s): %s '
                    '— releasing reservation, no failed callback',
                    execution_id, e.status_code, e.detail,
                )
            else:
                # 真失败（校验被拒）：维持既有语义，补发 failed 回调。
                await reject_pulled_execution(
                    execution_id, e.detail,
                    traceparent if isinstance(traceparent, str) else None,
                    *( (task.get('attemptSeq'),) if task.get('attemptSeq') is not None else () ),
                )
                # 已终结（failed 回调已发）：登记，避免即时重投再发一条。
                _remember_handled_pull_payload(execution_id, task.get('attemptSeq'))
    except Exception as e:
        logger.warning('Pull failed: %s', e)
        return _PULL_OUTCOME_ERROR
    finally:
        if reserved:
            # E-01-RPT + drain safety: atomically untrack pull reservation and
            # release the slot under _running_count_lock BEFORE checking
            # mark_drained_if_zero, preventing premature drainedAt while real
            # jobs are still executing.
            release_running_slot(untrack_pull=True)
            reserved = False
    return _PULL_OUTCOME_CLAIMED if claimed else _PULL_OUTCOME_IDLE


async def pull_task() -> None:
    """ARCH-32（ADR-015）: pull 派发循环——EXECUTOR_PULL_MODE=true 时由 main
    启动。E-01（P1）预留槽位方案：先经 try_reserve_running_slot() 原子预留
    一个执行槽位（与 push 派发同一账本），预留成功才向 admin 发长轮询（服
    务端阻塞至多 25s）——长轮询窗口内该槽位已被本执行器诚实占用（心跳
    runningTaskCount 同源可见），push 派发抢不走最后一个空槽，accept 阶段
    的容量竞态窗口随之关闭。取到载荷即走与 push 完全相同的 accept_execution
    领取路径与回调通道：

      * 无任务返回 → finally 立即释放预留，进入下一轮；
      * 领取成功（slot_pre_reserved=True）→ 预留即正式占用，完成路径
        _run_and_callback 的 decrement_running 归还该槽位；
      * 领取因非容量原因（400 校验失败等）被拒 → 释放预留 + 补发 failed
        回调（真失败，admin 侧不留僵尸 RUNNING 行，既有语义不变）；
      * 防御路径：领取仍返回 429（账本异常/竞态残余，正常流程不可达）→
        释放预留 + warning，但【不回调 failed】——429 是「暂时没容量」的
        瞬态，补发 failed 恰是把瞬态固化成 admin 侧永久失败的行为（评审
        E-01 要关闭的正是它）；admin 侧 stale sweep 对无人认领的 RUNNING
        行兜底收敛。

    本轮（PULL-CADENCE，审计发现 4）只把**节拍**从 `_pull_once()` 里拿出来：
    单轮的全部领取/释放语义逐字不动，外层只决定「下一轮立刻开始」还是「退
    避多久」。节拍理由、退避上限与复位口径见上方 PULL-CADENCE 段注释。"""
    consecutive_failures = 0
    while True:
        round_started_at = _pull_loop_now()
        outcome = await _pull_once()
        round_elapsed = _pull_loop_now() - round_started_at
        if outcome == _PULL_OUTCOME_ERROR:
            # 异常：指数退避（0.5s → 30s 封顶，+0–20% 抖动）；连续失败才涨，
            # 成功一次即复位（见下方两个分支）。
            consecutive_failures += 1
            await _pull_loop_sleep(_pull_error_backoff_seconds(consecutive_failures))
            continue
        consecutive_failures = 0  # 正常往返（领取成功或空轮）即复位退避
        if outcome == _PULL_OUTCOME_CLAIMED:
            # 领到任务：槽位已转为正式占用，立即进入下一轮——还有空槽时连续
            # 领取，这正是旧实现被固定 sleep(1) 钉死的那段吞吐。
            continue
        # 空轮/满载轮：服务端长轮询已阻塞（waitMs=25s），客户端不再补 sleep。
        # 只有「整轮往返快得不像长轮询」（<200ms）才说明服务端没阻塞（限流档
        # 返回 200 空体、反代提前断流、旧中台不认 waitMs），此时补 200ms–1s
        # 小退避，避免退化成本地热循环。
        if round_elapsed < _PULL_EMPTY_ROUND_FAST_SECONDS:
            await _pull_loop_sleep(_pull_empty_backoff_seconds())


async def _heartbeat_once() -> None:
    """一次心跳（含结果回灌健康模块）。

    独立成函数是为了**可测**：此前这段逻辑内联在 `while True` 里，测试只能把
    `_send_heartbeat` 换成一个「会抛错的假函数」——那条路径不经过 tenacity 的
    重试耗尽语义，于是 `retry_error_callback` 把失败吞成正常返回的缺陷，
    测试永远看不见（实测：真路径三次重试耗尽后 `record_heartbeat(True)`）。

    HEALTH-01：`record_heartbeat` 必须与**真实结果**绑定——成功才 True，
    任何异常（含 tenacity 的 RetryError）都是 False。
    """
    # HEALTH-01: 延迟导入——routers/__init__ 会 import execute.py，而 execute.py
    # 在模块级回调 scheduler.register_running_execution_ids_provider（E1 那段
    # 注释已说明过这条依赖），所以 scheduler 顶层 import routers.* 会形成循环导入
    # （已实测 AttributeError）。改为在函数内导入，运行时 routers 早已加载完毕。
    from routers.health import record_heartbeat

    try:
        # SEC-03: use dynamic token with auto-refresh
        token = await get_current_token()
        # OPS-03: generate trace ID for heartbeat
        trace_id = str(uuid.uuid4())
        logger.info(f'[{trace_id}] Sending heartbeat')
        await _send_heartbeat(get_http_client(), token, trace_id)  # O-24: shared pool
        # HEALTH-01（本轮审计）：此前**没有任何地方**调用
        # routers/health.record_heartbeat —— 它是死代码。后果是
        # /health 的 _admin_api_reachable 永远是 None，于是每次探针都退化成
        # 一次 5s 超时的实时外呼（docstring 声称「用缓存值」是假的），
        # lastHeartbeat 也永远是 null，运维无法据此判断心跳链路是否健康。
        # 现在把真实心跳结果回灌给健康模块。
        record_heartbeat(True)
    except Exception as e:
        # ERR-04: all retries exhausted — log as warning and keep the loop alive
        logger.warning(f'Heartbeat failed after all retries: {e}')
        record_heartbeat(False)


_HEARTBEAT_JITTER_RATIO = 0.1  # 单侧提前 0–10%（与 executor-node jitteredHeartbeatIntervalMs 对齐）


def _heartbeat_rand() -> float:
    """[0, 1) 均匀随机——单点可注入，测试可钉死心跳抖动。"""
    return random.random()


def _heartbeat_jittered_interval_seconds(
    base_seconds: float,
    jitter_ratio: float = _HEARTBEAT_JITTER_RATIO,
    rand_fn=None,
) -> float:
    """心跳单侧提前抖动：落在 ``[base*(1-ratio), base]``，绝不晚于基准周期。

    只提前不推迟（对齐 executor-node ``jitteredHeartbeatIntervalMs``）：防多台执行器
    同步心跳形成惊群，同时不缩小中台 stale 判定的安全余量。
    """
    if base_seconds <= 0:
        return 0.0
    ratio = min(max(float(jitter_ratio), 0.0), 0.5)
    raw = _heartbeat_rand() if rand_fn is None else rand_fn()
    r = min(max(float(raw), 0.0), 1.0)
    return max(0.0, base_seconds * (1.0 - r * ratio))


async def _heartbeat_interval_sleep(seconds: float) -> None:
    """心跳**节拍**的唯一等待点（`settings.heartbeat_interval_seconds`）。

    TEST-CLOCK：与 `_heartbeat_retry_sleep` 分开命名——两者语义不同（节拍 vs
    重试退避），合成一个会让「把间隔压到 0」的测试连退避也一起变成空转。默认
    实现叠加单侧提前抖动后 `await asyncio.sleep(...)`；测试把本模块属性
    换掉即可在**不真等**的前提下断言节拍（`assert_awaited_once_with(7)` 这类）。
    """
    await asyncio.sleep(_heartbeat_jittered_interval_seconds(seconds))


async def heartbeat_task() -> None:
    while True:
        await _heartbeat_interval_sleep(settings.heartbeat_interval_seconds)
        # 心跳失败不得让循环退出（执行中的任务还在跑）；异常已在
        # _heartbeat_once 内收敛（健康面记 False）。
        await _heartbeat_once()
