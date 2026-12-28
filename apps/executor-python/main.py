from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
import contextlib
import asyncio
from datetime import datetime, timezone
import inspect
import logging
import os
import signal
import threading
import time

from routers import (
    execute,
    health,
    logs,
    config as config_router,
    diagnostics_metrics,
    maintenance_ops,
    egress_sandbox_probe,
    runtime_telemetry,
)
import maintenance
from admin_api import (
    build_admin_api_url,
    check_admin_api_connectivity,
    get_admin_api_base_url,
    record_admin_api_failure,
    record_admin_api_success,
    should_failover_exception,
    should_failover_status,
)
from config import settings, EXECUTOR_VERSION, PROTOCOL_VERSION
from scheduler import (
    heartbeat_task,
    get_pull_reserved_slots,
    get_running_count,
    executor_started_at,
    executor_startup_id,
    pull_task,
    register_interpreters_provider,
    get_http_client,
    aclose_http_clients,
)
from auth import (
    get_current_token,
    get_static_token,
    require_token_enabled,
    adopt_executor_token_hash,
    set_on_token_acquired,
)
# ARCH-36（ADR-017 阶段 2）：稳定设备指纹（与心跳路径同源，memo 一次）。
from device_identity import get_device_fingerprint
from executor_instance_id import persist_executor_instance_id, get_executor_instance_id
from capabilities import python_executor_capabilities

def _setup_logging() -> None:
    """8-3（audit-r4）：结构化日志。

    LOG_FORMAT=json 时输出单行 JSON（timestamp/level/logger/message，异常时附
    exc_info），ELK/Loki 等聚合平台可直接解析；默认保持既有文本格式逐字节不变。
    LOG_LEVEL 环境变量覆盖默认 INFO（白名单校验，非法值回落 INFO）。"""
    level = os.environ.get('LOG_LEVEL', '').strip().upper() or 'INFO'
    if level not in ('DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'):
        level = 'INFO'
    if os.environ.get('LOG_FORMAT', '').strip().lower() == 'json':
        import json as _json

        class JsonFormatter(logging.Formatter):  # noqa: N801 - 内联小类
            def format(self, record: logging.LogRecord) -> str:
                entry = {
                    'timestamp': self.formatTime(record, '%Y-%m-%dT%H:%M:%S%z'),
                    'level': record.levelname,
                    'logger': record.name,
                    'message': record.getMessage(),
                }
                if record.exc_info:
                    entry['exc_info'] = self.formatException(record.exc_info)
                return _json.dumps(entry, ensure_ascii=False)

        handler = logging.StreamHandler()
        handler.setFormatter(JsonFormatter())
        logging.basicConfig(level=level, handlers=[handler])
    else:
        logging.basicConfig(level=level, format='%(asctime)s %(name)s %(levelname)s %(message)s')


_setup_logging()
logger = logging.getLogger(__name__)

# Graceful shutdown & manual drain state
_shutting_down = False
_draining = False
_drain_started_at: str | None = None
_drained_at: str | None = None
_drain_lock = threading.Lock()
_heartbeat_task = None
_pull_task = None  # E-07: pull 取件循环句柄（优雅停机第一步取消）

# SEC-NEW-3: startup register outcome for the re-register chain (True after a
# successful register — maybe_re_register short-circuits; False keeps the
# token-acquired hook armed).
_register_succeeded = False


def _iso_utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def is_shutting_down() -> bool:
    """Return True ONLY when permanent process shutdown has started (NOT manual drain)."""
    return _shutting_down


def is_draining() -> bool:
    """Return True when manual drain mode OR permanent process shutdown is active."""
    return _shutting_down or _draining


def get_drain_started_at() -> str | None:
    return _drain_started_at if (_shutting_down or _draining) else None


def get_drained_at() -> str | None:
    return _drained_at if (_shutting_down or _draining) else None


def mark_drained_if_zero(active_jobs: int) -> str | None:
    """Stamp ``_drained_at`` once active jobs reach 0 while draining/shutting down."""
    global _drained_at
    with _drain_lock:
        if (_draining or _shutting_down) and active_jobs <= 0 and _drained_at is None:
            _drained_at = _iso_utc_now()
        return _drained_at if (_draining or _shutting_down) else None


def set_draining(
    draining: bool,
    active_jobs: int | None = None,
) -> tuple[bool, str | None]:
    """Toggle manual drain mode safely; returns ``(effective_draining, drained_at)``."""
    global _draining, _drain_started_at, _drained_at
    if active_jobs is None:
        from scheduler import get_pull_reserved_slots, get_running_count
        active_jobs = max(
            0,
            int(get_running_count()) - max(0, int(get_pull_reserved_slots())),
        )
    with _drain_lock:
        if draining:
            now = _iso_utc_now()
            if not _draining:
                _draining = True
                if _drain_started_at is None:
                    _drain_started_at = now
                logger.info(
                    'Executor entered manual drain mode (activeJobs=%d)',
                    active_jobs,
                )
            if active_jobs <= 0 and _drained_at is None:
                _drained_at = now
        else:
            if not _shutting_down:
                if _draining:
                    _draining = False
                    logger.info('Executor exited manual drain mode')
                _drain_started_at = None
                _drained_at = None
        effective = _shutting_down or _draining
        return effective, (_drained_at if effective else None)


def install_signal_drain_gate() -> None:
    """把 SIGTERM/SIGINT 接到「排水闸」上（**在 lifespan 启动时**注册）。

    ## 为什么不能只靠 `if __name__ == '__main__'` 里的 signal.signal

    生产镜像是 `CMD ["uvicorn", "main:app", ...]`（Dockerfile:58）——main.py 不是
    `__main__`，那段 `signal.signal(...)` 根本不执行，于是 `_shutting_down` 恒为
    False，`routers/execute.py` 里那道 503 排水闸**永远不生效**（审计轮 #15 G1）。
    就算用 `python main.py` 启动，uvicorn 的 `Server.capture_signals()` 也会在
    lifespan 之前把 SIGTERM/SIGINT 换成自己的 `handle_exit`，我们的处理器同样被
    覆盖。

    ## 为什么是「链式」而不是直接接管

    uvicorn 的处理器负责真正的优雅停机（停止收新连接、等 in-flight、跑 lifespan
    shutdown）。把它整个换掉就要自己实现这套。这里只做两件事：**先**把排水闸
    置位（让在途的 `/api/execute` 立刻 503，而不是被本机领走并在停机时被树杀），
    再**调用** uvicorn 原来的处理器，把停机交还给它。
    """
    global _shutting_down

    def _chain(previous):
        def _handler(signum, frame):
            global _shutting_down, _drain_started_at
            if not _shutting_down:
                _shutting_down = True
                if _drain_started_at is None:
                    _drain_started_at = _iso_utc_now()
                logger.info(
                    'Received signal %s, drain gate engaged (new executions will be rejected)',
                    signum,
                )
            if callable(previous):
                previous(signum, frame)

        return _handler

    try:
        for sig in (signal.SIGTERM, signal.SIGINT):
            previous = signal.getsignal(sig)
            # 已经是我们自己的链（重复调用/测试）→ 不再套一层，避免无限递归
            if getattr(previous, '__name__', '') == '_handler':
                continue
            signal.signal(sig, _chain(previous))
    except ValueError as exc:
        # `signal.signal` 只能在**主线程**调用。lifespan 在两种正当场景下会跑在
        # 别的线程里：
        #   · ASGI 测试客户端（`starlette.testclient.TestClient` 用 anyio portal
        #     在后台线程里跑 lifespan）；
        #   · 把 app 嵌进别的进程/线程宿主。
        # 这两种场景没有"进程收到 SIGTERM"的语义，信号链接本来就不适用；而
        # 之前未捕获会让**整个 lifespan 启动失败**（CI 实测：TestClient 的用例
        # 在 setup 阶段 `ERROR ... ValueError: signal only works in main thread`）。
        # 生产是 `uvicorn main:app`（主线程）且平台支持 SIGTERM，此分支不会走到。
        logger.debug('signal drain gate not installed (non-main thread): %s', exc)
    except (OSError, AttributeError) as exc:  # 平台不支持 SIGTERM 等
        logger.debug('signal drain gate not installed (platform): %s', exc)


def _get_admin_api_url() -> str:
    """Get the appropriate Admin API base URL."""
    return get_admin_api_base_url()


async def notify_offline():
    """Send offline notification to admin-api during graceful shutdown."""
    try:
        token = await get_current_token()
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        # 网络性能审计（2026-09-18）：复用 O-24 共享连接池（停机通知不再
        # 为单次请求新建连接池）。
        client = get_http_client()
        # ADR-017 阶段 3：带上指纹，服务端据此**只下线自己那一行**（pull 同
        # 地址多行并存时按地址无界下线会把别人也置离线）。采集失败 → 不发该键，
        # 服务端 legacy 路径，行为与引入前一致。
        _fp = get_device_fingerprint()
        await client.post(
            build_admin_api_url('/executors/offline'),
            json={
                'address': settings.executor_address_public or settings.executor_address,
                **({'deviceFingerprint': _fp} if _fp else {}),
            },
            headers=headers,
            timeout=5,
        )
        logger.info('Sent offline notification to admin-api')
    except Exception as e:
        logger.warning(f'Failed to send offline notification: {e}')


async def wait_for_tasks(timeout_seconds: int = 30):
    """Wait for running tasks to complete with timeout."""
    start_time = asyncio.get_event_loop().time()
    while get_running_count() > 0:
        if asyncio.get_event_loop().time() - start_time > timeout_seconds:
            logger.warning(f'Grace period expired, {get_running_count()} tasks still running, forcing shutdown')
            return
        logger.info(f'Waiting for {get_running_count()} task(s) to complete...')
        await asyncio.sleep(2)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _shutting_down, _draining, _drain_started_at, _drained_at, _heartbeat_task, _pull_task, _register_succeeded
    _shutting_down = False
    _draining = False
    _drain_started_at = None
    _drained_at = None
    # Check Admin API connectivity first so startup logs show clear diagnostics.
    await check_admin_api_connectivity()
    # R4-C P2 / S-3 (audit-r4): warn loudly when the executor runs without a
    # token. fail-closed is the DEFAULT posture now — /api/* is refused unless
    # EXECUTOR_ALLOW_NO_TOKEN=true explicitly opts into dev-mode allow-all;
    # REQUIRE_TOKEN=true additionally forces refusal.
    if not get_static_token():
        if require_token_enabled():
            logger.warning('REQUIRE_TOKEN=true but no executor token is configured — /api/* requests will be refused')
        else:
            logger.warning(
                'No executor token configured — /api/* requests will be REFUSED (fail-closed default, S-3). '
                'Set EXECUTOR_SHARED_TOKEN to authenticate, or set '
                'EXECUTOR_ALLOW_NO_TOKEN=true ONLY for local development to allow unauthenticated callers.'
            )
    # SEC-NEW-3 (N41 parity): the token-acquired hook is mounted BEFORE the
    # first register — when the startup register fails (admin unreachable),
    # a later successful _fetch_token auto re-registers with rich metadata
    # (maybe_re_register dedupes + backs off internally).
    set_on_token_acquired(lambda: asyncio.get_running_loop().create_task(maybe_re_register()))
    # B-4 (SEC-NEW): 解释器缓存池权限加固（0o755 + owner 校验）——启动期显式
    # 执行一次，早于任何心跳/注册上报；discover_installed 内部亦会调用（幂等）。
    if execute._interpreters is not None:  # pragma: no branch
        try:
            execute._interpreters.harden_pool_permissions()
        except Exception as exc:  # noqa: BLE001 - 加固失败不阻断启动（函数内已兜底）
            logger.warning('interpreter pool permission hardening failed: %s', exc)
    # FR-13/FR-14（python_task_multiversion）：解释器池清单的心跳 provider 在
    # 注册之前接好——这样首个 register 与首个 heartbeat 上报的是同一份快照，
    # 不会出现"注册说池为空、心跳说有 3.9"的自相矛盾窗口。
    # 探测本身有界（≤5s，NFR-10）且容错（AC-14b：失败退化为 []，绝不阻断启动）。
    register_interpreters_provider(get_interpreters_snapshot)
    # G1（审计轮 #15）：排水闸必须在**启动时**挂到信号上——生产是
    # `uvicorn main:app`，`__main__` 段里的 signal.signal 不会执行。
    install_signal_drain_gate()
    # Register to admin-api on startup
    _register_succeeded = await register_executor()
    # Start heartbeat background task
    _heartbeat_task = asyncio.create_task(heartbeat_task())
    # ARCH-32: pull 模式取件循环（与 push 互不冲突——两种来源共用
    # accept_execution 领取核心与回调通道）。
    if settings.executor_pull_mode:
        _pull_task = asyncio.create_task(pull_task())
        logger.info('Pull dispatch mode enabled (EXECUTOR_PULL_MODE=true) — no inbound reachability required')
    # E2: background replay of persisted callbacks (node startCallbackThread).
    # The retry task's sweep keeps the deadLetterCount heartbeat field fresh.
    execute.start_callback_retry_task()
    # E8: disk TTL reclamation (node startWorkDirCleanup). The live-execution
    # snapshot provider is registered first so sweeps can protect active dirs.
    maintenance.register_live_entries_provider(execute.list_live_execution_entries)
    # NETOPT-6②: 池回收的 liveness 否决权数据源——在跑执行已解析的池解释器
    # 路径（glue/无依赖 python 直接当 cmd[0] 跑，venv 依赖扫描覆盖不了）。
    maintenance.register_live_pool_paths_provider(execute.list_live_pool_interpreter_paths)
    maintenance.start_disk_cleanup_task()
    logger.info(f'Executor started: {settings.app_name} @ {settings.executor_address}')
    yield
    # Mark shutting down on lifespan teardown (even when shutdown was not
    # triggered by SIGTERM/SIGINT) so readiness probes and shutdown drain
    # paths immediately observe draining state.
    _shutting_down = True
    if _drain_started_at is None:
        _drain_started_at = _iso_utc_now()
    mark_drained_if_zero(max(0, int(get_running_count()) - max(0, int(get_pull_reserved_slots()))))
    # E-07: 优雅停机第一步取消 pull 取件循环（node main.ts clearInterval 对等）
    # ——否则 pull 循环在 drain/关机阶段仍领取新任务，与停机流程竞争。
    if _pull_task is not None:
        _pull_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await _pull_task
        _pull_task = None
    # Graceful shutdown: cancel AND await heartbeat task cleanly so no
    # dangling task / unawaited coroutine leaks into teardown.
    if _heartbeat_task is not None:
        _heartbeat_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await _heartbeat_task
        _heartbeat_task = None
    # Drain/cancel any fire-and-forget pull claim ack tasks before closing HTTP pool.
    try:
        from pull_ack import cancel_pending_pull_acks
        await cancel_pending_pull_acks()
    except Exception as e:
        logger.warning(f'Shutdown pull-ack cleanup failed: {e}')
    if get_running_count() > 0:
        logger.info(f'Graceful shutdown: waiting for {get_running_count()} task(s) to finish...')
        await wait_for_tasks()
    # E5 (parity with executor-node main.ts killRunningTaskProcesses): the
    # grace period expired (or nothing was running) — tree-kill every task
    # process still registered so detached children don't outlive the
    # executor as unmanaged orphans. No-op when the registry is empty.
    try:
        killed = await execute.kill_running_task_processes()
        if killed:
            logger.warning(
                f'Shutdown: killed {killed} task process tree(s) still running'
            )
    except Exception as e:
        logger.warning(f'Shutdown task tree-kill failed: {e}')
    # 1-2 (audit-r4 parity with node TaskWorker.stop): prepare/排队阶段（从未
    # spawn）的执行在停机时补发一次终态 failed 回调，而不是丢给 admin stale
    # sweep——与 Node 侧逐字段同构（status=failed，无 failureReason）。必须在
    # worker-flush 取消之前执行：取消后条目已被 unregister，这里就抓不到了。
    try:
        prepare_failed = await execute.fail_prepare_stage_executions_on_shutdown()
        if prepare_failed:
            logger.info(
                f'Shutdown: sent {prepare_failed} terminal callback(s) for '
                'prepare-stage executions'
            )
    except Exception as e:
        logger.warning(f'Shutdown prepare-stage callback sweep failed: {e}')
    # QA8: 树杀后、drain 前，给 worker 协程一个有限窗口把终态回调投出去或
    # 落盘——被杀任务的 _run_and_callback 要先观察到子进程退出才会产出回调，
    # 若不等它们，进程退出会把未送达的回调一起带走（执行只能等 stale sweep
    # 修复，真实 killed/timeout 分类丢失）。窗口耗尽未完成的 worker 被取消，
    # _run_and_callback 的 CancelledError 守卫保证载荷落盘。
    try:
        flushed = await execute.await_background_tasks_after_kill()
        if flushed:
            logger.info(
                f'Shutdown: {flushed} task worker(s) completed their terminal callback after tree-kill'
            )
    except Exception as e:
        logger.warning(f'Shutdown worker callback flush failed: {e}')
    # E2 (node stopCallbackThread parity): bounded drain of the callback
    # re-send loop — in-flight replay gets a limited wait, undelivered files
    # simply stay on disk for the next process's replay.
    try:
        await execute.stop_callback_retry_task()
    except Exception as e:
        logger.warning(f'Shutdown callback drain failed: {e}')
    # E8: stop the disk sweep before exiting.
    maintenance.stop_disk_cleanup_task()
    await notify_offline()
    # O-24 收口（executor-python 质量巡查 2026-10-25）：关停序列的最后一次
    # aclose_http_clients 之后不得再有任何 get_http_client() 调用——但
    # notify_offline() 本身依赖共享池发停机通知，而 execute.stop_callback_
    # retry_task() 里的那次 aclose 发生在它之前，等于 notify_offline 又重建
    # 了一个此后无人关闭的池。产品侧 lifespan 一直没有最终收口（测试侧
    # conftest._close_asyncio_loops 已在 2026-10-24 为顺序耦合 flake 单独兜
    # 过同一问题）。现在把最终 aclose 放在 notify_offline 之后：正常关机后
    # loop 里不再挂未关闭的 httpx transport（ResourceWarning 噪音消除），
    # lifespan 复用（reload/测试）也不会在 per-loop 表里留下死 client。
    # best-effort：关停路径上的收尾失败只记日志，绝不阻断后续步骤。
    try:
        await aclose_http_clients()
    except Exception as e:
        logger.warning(f'Shutdown HTTP client pool close failed: {e}')
    logger.info(f'Executor shutdown complete')
    # SEC-NEW-3: drop the hook with the lifespan so a re-run (tests) never
    # resurrect tasks on a dead loop.
    set_on_token_acquired(None)


# SEC-NEW-3 (BUG-08/313d203 parity): register 失败不再永久依赖进程重启恢复。
# token 链恢复（_fetch_token 成功，经 on_token_acquired 钩子）后触发一次带
# 富元数据的重注册——admin 侧对同 (address, startupId) 的 register 幂等
# （N4：不轮换 token、按白名单更新元数据），所以这次补注册只会修复 /token
# side effect 重建行时丢失的 type/capabilities/maxConcurrentTasks/version，
# 不会引发旋转风暴。
_re_register_in_flight = asyncio.Lock()

# 补注册退避（node TOKEN_FETCH_BACKOFF_MS 对等）：_fetch_token 失败后冷却
# 30s，期间 hook 触发的重注册直接跳过——admin 不可达时 verify_token 每请求
# 都会走 refresh 链，没有退避就是每个入站请求一发 10s 超时的注册炮灰。
_re_register_backoff_until = 0.0
_RE_REGISTER_BACKOFF_SECONDS = 30.0


def _discover_interpreters() -> list[dict]:
    """启动期一次性探测解释器缓存池（FR-14/AC-13b，NFR-10 ≤5s）。

    三条纪律（缺一条就会把"探测"变成"启动故障"）：
      1. **容错**：探测失败绝不阻断注册/启动（AC-14b）——本函数只返回列表，
         异常在内部收敛为 [] + warning。
      2. **有界**：uv 探测有独立超时预算；再叠一层墙钟兜底，冷启动预算
         （NFR-10）不被一个卡死的 uv 子进程吃光。
      3. **契约形状**：CONTRACT.md §2.2 的 `{version, path, available,
         discoveredAt}`，字段名与 admin 采纳逻辑逐字对应。

    字段缺省语义（§2.2 强制区分）：`[]` = **已上报且池为空**，字段缺席 =
    **未上报**（旧执行器）→ 调度按 ["3.12"] 兜底。本执行器是能上报的新版本，
    所以选择**始终发送该字段**（哪怕为空列表）——池为空是真实事实，不该让
    admin 用兜底值去猜，否则一个声明 3.12 的任务会被派到池里根本没有 3.12 的
    执行器上。探测模块整体缺席（并行开发期）时才退化为空列表，语义同上。
    """
    if execute._interpreters is None:  # pragma: no cover - 仅并行开发期可达
        logger.warning('interpreters module unavailable — reporting an empty interpreter pool')
        return []
    deadline_seconds = min(
        float(getattr(settings, 'interpreter_download_timeout_seconds', 300) or 300), 5.0
    )
    try:
        # CONTRACT.md §3.2 冻结签名是同步的；集成实测 WS3 的 `discover_installed`
        # 也是同步（带 60s TTL 缓存，NFR-10）。这里按调用返回值的形态兼容：
        # 万一实现改成 async，也不会让注册路径拿到一个未 await 的 coroutine。
        infos = execute._interpreters.discover_installed(timeout=deadline_seconds)
        if inspect.isawaitable(infos):  # pragma: no cover - 同步实现不会走到
            logger.warning('discover_installed returned an awaitable; skipping interpreter reporting')
            return []
    except Exception as exc:  # noqa: BLE001 - 探测失败绝不阻断启动（AC-14b）
        logger.warning('Interpreter discovery failed (registration continues): %s', exc)
        return []
    discovered: list[dict] = []
    for info in infos or []:
        version = getattr(info, 'version', None)
        if not version:
            continue
        discovered.append({
            'version': str(version),
            'path': str(getattr(info, 'path', '') or ''),
            'available': bool(getattr(info, 'available', False)),
            'discoveredAt': str(getattr(info, 'discovered_at', '') or ''),
        })
    return discovered


# 启动期探测结果缓存：注册与心跳共用同一份快照（心跳刷新见 scheduler 的
# interpreters provider）。None = 尚未探测；[] = 探测过且池为空（语义不同）。
_discovered_interpreters: list[dict] | None = None


def get_interpreters_snapshot() -> list[dict]:
    """当前解释器清单快照（scheduler 心跳 provider 的数据源）。

    首次调用即启动探测（懒加载，见 `_discover_interpreters` 的三条纪律）；
    之后复用 WS3 模块自带的探测缓存，绝不每次心跳都 spawn 一个 uv 进程
    （NFR-10：心跳路径零进程开销）。"""
    global _discovered_interpreters
    if _discovered_interpreters is None:
        _discovered_interpreters = _discover_interpreters()
    return _discovered_interpreters


def _register_payload() -> dict:
    """富元数据单一来源：首次注册与补注册共用，/token fallback 重建行丢的
    type/capabilities/maxConcurrentTasks/version 从这里原样恢复。"""
    payload = {
        'appName': settings.app_name,
        'address': settings.executor_address_public or settings.executor_address,
        'type': 'python',
        # EXE-VER-1: 版本上报单源 EXECUTOR_VERSION（心跳同源）；中心端
        # EXECUTOR_MIN_VERSION 门禁按此判定，低于下限 403。
        'version': EXECUTOR_VERSION,
        # PROTOCOL-VER（B-3/U-2）：协议版本上报——中台据此做兼容性分支，
        # 与实现版本门禁解耦（见 config.py PROTOCOL_VERSION 注释）。
        'protocolVersion': PROTOCOL_VERSION,
        # ARCH-32: 派发模式自报（pull = NAT 内零入站，经长轮询取件）
        'dispatchMode': 'pull' if settings.executor_pull_mode else 'push',
        # 共享能力声明（execute/pull/control:* /telemetry:*，沙箱按配置）——
        # 单一事实源在 capabilities.py，注册与心跳绝不漂移。
        'capabilities': python_executor_capabilities(),
        # 旧版 runtime 字段（python/shell），保留向后兼容；中台 register 侧
        # `capabilities ?? runtime`，这里以 capabilities 为准。
        'runtime': ['python', 'shell'],
        # 行 id（工单 11 / ADR-017 §3）：注册响应里的 id 由下方落盘，
        # 后续 register（补注册）带上它使中台可按行定位。
        **({'executorId': _eid} if (_eid := get_executor_instance_id()) else {}),
        # FR-13/AC-13a（python_task_multiversion）：解释器缓存池清单，随注册
        # 上报（CONTRACT.md §2.3）。启动期已探测一次（`get_interpreters_snapshot`
        # 的懒加载 + 有界超时，满足 NFR-10 的 ≤5s 冷启动预算）；探测失败退化为
        # [] 而非缺字段——见 `_discover_interpreters` 的字段缺省语义说明。
        'interpreters': get_interpreters_snapshot(),
        'maxConcurrentTasks': settings.max_concurrent_tasks,
        # 分组名（可选）：空串 = 未分组，整个键缺席——与 node 的
        # `config.groupName || undefined` 同形；契约见 protocol.json RegisterPayload。
        **({'groupName': settings.group_name} if settings.group_name else {}),
        'restartedAt': executor_started_at,
        'startupId': executor_startup_id,
        # R3-B/P10（协议 v7）：`deployedApps` / `installedPackages` 在注册载荷
        # 同样**恒省略**（=「未上报」，admin 不动既有行）——本执行器没有
        # /api/deploy、/api/update-package 路由（node-only，见 protocol.json
        # executorNodeOnly 段），两键的事实源（<workDir>/apps/ 与
        # .pkg-updates/manifests/）在本侧不存在，完整裁定见 config.py
        # PROTOCOL_VERSION 注释。心跳侧同款省略（scheduler._heartbeat_payload）。
    }
    # ARCH-36（ADR-017 阶段 2）：稳定设备指纹（sha256(deviceId:installSalt)）。
    # 采集失败/不可用 → **整个键缺席**（而非送 null）——与 node 侧
    # `getDeviceFingerprint() ?? undefined` 逐字节同形，admin 对「键缺席」的
    # 语义是「保留已存值」；绝不因采集失败阻断注册（fail-open）。
    fingerprint = get_device_fingerprint()
    if fingerprint:
        payload['deviceFingerprint'] = fingerprint
    return payload


async def register_executor() -> bool:
    """POST /executors/register with the static bootstrap token. Returns True
    on a 2xx with the stored tokenHash adopted; False on any failure."""
    global _register_succeeded
    # E-15: 默认置 False；成功分支下方置位，确保补注册收敛（SEC-NEW-3 钩子
    # 在首次补注册成功后不再重发 register，避免与 admin 幂等注册叠加成风暴）。
    _register_succeeded = False
    base_url = get_admin_api_base_url()
    try:
        # R9-fix (P1, VERIFY-round9-e2e §1.4): admin's POST /executors/register
        # authenticates with verifyExecutorToken, which only accepts the shared
        # bootstrap token. get_current_token() prefers the dynamic per-executor
        # token — once R9 fixed _fetch_token, that dynamic token started winning
        # the race to register and the call was rejected with 401, silently
        # dropping the rich metadata (capabilities/maxConcurrentTasks/
        # executorVersion) the scheduler filters on. Register therefore carries
        # the static bootstrap token (parity with executor-node's
        # postWithStaticToken); heartbeats keep using the dynamic token.
        token = get_static_token()
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        # 网络性能审计（2026-09-18）：复用 O-24 共享连接池（注册 + 补注册
        # 不再每次新建连接池）。
        client = get_http_client()
        response = await client.post(
            build_admin_api_url('/executors/register'),
            json=_register_payload(),
            headers=headers,
            timeout=10,
        )
        # R9-fix: the old code logged "Registered" even on 4xx — check the
        # status and surface rejections (with a body summary) as errors.
        # SEC-NEW-3: a rejection no longer strands the rich metadata until
        # process restart — maybe_re_register() re-fires this call once
        # the token chain heals (hook below).
        if not 200 <= response.status_code < 300:
            if should_failover_status(response.status_code):
                record_admin_api_failure(base_url, status_code=response.status_code)
            body_summary = (response.text or '')[:200]
            logger.error(
                'Register rejected by admin-api: HTTP %s %s '
                '(will re-register via the token-acquired hook once the token chain heals)',
                response.status_code,
                body_summary,
            )
            # F-2: 结构化注册判定（/health/admin-status 据此给 desktop 消费）。
            health.record_registration(False)
            return False
        record_admin_api_success(base_url)
        # R9 (round-9, W3 parity with executor-node main.ts): the
        # register response carries the stored tokenHash (N26) — adopt
        # it as the per-execution callback-token HMAC source secret.
        try:
            adopt_executor_token_hash(response.json())
            # 工单 11 / ADR-017 §3：持久化注册响应里的行 id，供后续 token /
            # pull / config / heartbeat 回传，使中台可在同址多行 + 指纹歧义
            # 的场景中按行定位本执行器。写失败 best-effort，不阻断注册。
            from auth import _unwrap_envelope
            persist_executor_instance_id(
                _unwrap_envelope(response.json()).get('id') if isinstance(_unwrap_envelope(response.json()), dict) else None
            )
        except Exception:  # pragma: no cover - non-JSON admin bodies
            pass
        logger.info('Registered to admin-api')
        _register_succeeded = True  # E-15: 成功置位 → 补注册收敛
        health.record_registration(True)
        return True
    except Exception as e:
        if should_failover_exception(e):
            record_admin_api_failure(base_url, exc=e)
        # SEC-NEW-3 (N41 parity): register failure is recoverable — the
        # on_token_acquired hook re-registers once _fetch_token succeeds.
        logger.warning(f'Register failed (will re-register with rich metadata on next token acquisition): {e}')
        health.record_registration(False)
        return False


async def maybe_re_register() -> None:
    """SEC-NEW-3 (port of executor-node main.ts ``maybeReRegister``, BUG-08):
    token 恢复后的补注册——已注册短路 + in-flight 去重 + 失败退避，防风暴。

    挂在 auth.on_token_acquired 上（_fetch_token 成功即触发，fire-and-
    forget）：启动期 register 失败（admin 未就绪/网络抖动）或注册成功后
    token 被服务端 rotate 的场景下，token 链一恢复就用与首次注册相同的富
    元数据补注册。返回是否真的补注册成功；三重风暴防护：
    - 短路：register_executor 已成功则 no-op（admin 幂等也兜底）；
    - 去重：in-flight 重注册不叠加（并发 verify_token 各自触发 hook）；
    - 退避：token 获取失败后 30s 冷却，admin 不可达时不逐请求空转。
    """
    global _re_register_backoff_until
    if _register_succeeded:
        return False
    if _re_register_backoff_until and time.monotonic() < _re_register_backoff_until:
        return False
    if _re_register_in_flight.locked():
        return False
    async with _re_register_in_flight:
        if _register_succeeded:
            return False
        ok = await register_executor()
        if ok:
            _re_register_backoff_until = 0.0
        else:
            _re_register_backoff_until = time.monotonic() + _RE_REGISTER_BACKOFF_SECONDS
        return ok


app = FastAPI(
    title='AutoFlow Python Executor',
    # E-37（DEEP_REVIEW 0ef3bbe）：FastAPI version 旧硬编码 '1.0.0' 与 config.py
    # EXECUTOR_VERSION 双事实源——register/心跳上报用 config 常量，OpenAPI title 用
    # 这里的字面量，升级时易漏改。现复用 config.EXECUTOR_VERSION（本侧唯一常量源），
    # 与 node 侧 readPackageVersion 同源语义对齐。
    version=EXECUTOR_VERSION,
    lifespan=lifespan,
)

# S10: restrict CORS to explicit origin whitelist
_cors_origins = [o.strip() for o in os.environ.get('CORS_ORIGINS', 'http://localhost:5176').split(',') if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=['*'],
    allow_headers=['*'],
)
# P2-10（执行器服务审计，2026-10-26）：请求体 2MB 上限——对齐 executor-node
# 的 express.json({ limit: '2mb' })（A-6 同一决策：2MB 覆盖 admin 现有合法
# 载荷，含超长 glueSource 派发）。uvicorn 默认不限长，持有令牌的调用方可发
# 任意大 JSON 打爆执行器内存。Content-Length 预检在读 body 前 413；chunked
# 请求逐 chunk 计数短路。
from request_size_limit import MAX_BODY_BYTES, RequestSizeLimitMiddleware  # noqa: E402

app.add_middleware(RequestSizeLimitMiddleware, max_bytes=MAX_BODY_BYTES)
app.include_router(health.router)
app.include_router(diagnostics_metrics.metrics_router)
app.include_router(execute.router, prefix='/api')
app.include_router(logs.router, prefix='/api')
app.include_router(config_router.router, prefix='/api')
app.include_router(diagnostics_metrics.api_router, prefix='/api')
app.include_router(maintenance_ops.router, prefix='/api')
app.include_router(egress_sandbox_probe.router, prefix='/api')
app.include_router(runtime_telemetry.router, prefix='/api')

if __name__ == '__main__':
    import uvicorn

    # 信号处理**不再**在这里注册：`install_signal_drain_gate()`（lifespan 启动时）
    # 已把 SIGTERM/SIGINT 链到 uvicorn 自己的处理器上，且对两种启动方式（
    # `python main.py` / `uvicorn main:app`）都生效。在这里再绑一次只会把
    # uvicorn 的优雅停机整个覆盖掉（当时那个 bug 的成因之一）。
    # E-25（DEEP_REVIEW 0ef3bbe）：默认绑定 127.0.0.1（BIND_ADDRESS 可覆盖
    # 为 0.0.0.0），避免裸机部署在 token 缺失时暴露公开 RCE 面。容器场景由
    # compose 显式设 BIND_ADDRESS=0.0.0.0。
    uvicorn.run('main:app', host=settings.bind_address, port=settings.port, reload=False)
