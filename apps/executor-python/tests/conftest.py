import asyncio
import gc
import os
import tempfile
import warnings

import pytest
from fastapi.testclient import TestClient

# Override settings before importing main so the lifespan registration
# does not attempt a real HTTP call to admin-api during tests.
# 2026-10-24 修复：get_admin_api_base_url 的优先级是 external > internal >
# default——本机 .env 若带 ADMIN_API_URL_INTERNAL=http://localhost:3105（真
# admin-api），仅覆盖 default 档（ADMIN_API_URL）拦不住，测试外呼会真连
# 本机生产 admin-api（实测泄漏 socket raddr=127.0.0.1:3105）。三档全指向
# 不可达的 9999，从源头消灭「测试打真服务」。
# R24（2026-11-05）：**夹具默认干净** —— 让 pytest 一律不读开发者 `.env`。
# 必须在 `config` 被 import 之前生效（conftest 先于测试模块加载；`config.py` 的
# `SettingsConfigDict(env_file=env_file_for_settings())` 在**类定义时**求值一次）。
# 这是 R04/R23 在 admin/node 侧立的同一条语义：自检跑在干净环境里。
os.environ.setdefault('SELFTEST_SKIP_ENV_FILE', '1')
os.environ.setdefault('ADMIN_API_URL', 'http://localhost:9999')
os.environ.setdefault('ADMIN_API_URL_INTERNAL', 'http://localhost:9999')
os.environ.setdefault('ADMIN_API_URL_EXTERNAL', 'http://localhost:9999')
os.environ.setdefault('EXECUTOR_ADDRESS', 'localhost:8001')
os.environ.setdefault('EXECUTOR_TOKEN', 'testsecret')
os.environ.setdefault('EXECUTOR_SHARED_TOKEN', 'testsecret')
os.environ.setdefault('APP_NAME', 'test-executor')
# E2: tests that exercise give-up paths now persist callbacks under
# settings.work_dir — keep that off the developer's real workdir unless a
# test explicitly overrides it (most fs-touching tests monkeypatch work_dir
# to their own tmp_path anyway).
os.environ.setdefault('WORK_DIR', tempfile.mkdtemp(prefix='acf-executor-tests-'))


@pytest.fixture(autouse=True)
def _close_asyncio_loops():
    """QA-11: pytest-asyncio 0.23.8 leaves every test's event loop open and
    relies on GC to reclaim it. When a LATER test GCs those loop/socket
    objects (e.g. httpx transports created inside asyncio.run after an async
    test), pytest surfaces the ResourceWarning as a cross-test unraisable
    attributed to whichever test happens to be running — the same class of
    flake the 86bf0ef fix chased. Closing the thread's loop (if any) at test
    end makes socket/loop reclamation deterministic and owned by the test
    that created it, which is what lets pytest.ini keep `filterwarnings =
    error` for ResourceWarning.
    """
    yield
    with warnings.catch_warnings():
        # get_event_loop() emits "There is no current event loop" on 3.12
        # when the policy has none — irrelevant here, we only want the
        # pytest-asyncio loop if it is still bound to this thread.
        warnings.simplefilter('ignore', DeprecationWarning)
        try:
            loop = asyncio.get_event_loop_policy().get_event_loop()
        except (RuntimeError, DeprecationWarning):
            loop = None
    if loop is not None and not loop.is_closed():
        try:
            loop.close()
        except Exception:  # pragma: no cover - loop already torn down
            pass
        asyncio.set_event_loop(None)
    # O-24 共享池收尾（2026-10-24 顺序耦合 flaky 根因修复）：生产代码的回调
    # drain 走 sched.get_http_client() 的 per-loop 共享池，而 test_callback_
    # persistence 等 15 处 mock 拦的是旧入口 httpx.AsyncClient（O-24 切池后
    # mock 失效——真 transport 在测试 loop 上被创建且无人 aclose，loop 关闭后
    # 残留 socket 在后续任意 GC 时 __del__ 抛 ResourceWarning，被 pytest 归罪
    # 到下一个无关套件）。测试收尾统一清池：每个测试结束即弃共享池引用，
    # 让 transport 与 loop 同生命周期被确定性回收，而不是跨测试滞留。
    import scheduler as _sched
    _sched._http_client_by_loop.clear()
    # Flush pending __del__ ResourceWarnings NOW (inside the owning test)
    # instead of letting them land on whichever test runs next.
    gc.collect()


@pytest.fixture(scope='session')
def app():
    """Create the FastAPI application with the lifespan disabled for tests."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from routers import (
        config as config_router,
        diagnostics_metrics,
        egress_sandbox_probe,
        execute,
        health,
        logs,
        maintenance_ops,
        runtime_telemetry,
    )
    from fastapi.middleware.cors import CORSMiddleware

    _app = FastAPI(title='Test Executor')
    _app.add_middleware(
        CORSMiddleware,
        allow_origins=['*'],
        allow_methods=['*'],
        allow_headers=['*'],
    )
    _app.include_router(health.router)
    _app.include_router(diagnostics_metrics.metrics_router)
    _app.include_router(execute.router, prefix='/api')
    _app.include_router(logs.router, prefix='/api')
    _app.include_router(config_router.router, prefix='/api')
    _app.include_router(diagnostics_metrics.api_router, prefix='/api')
    _app.include_router(maintenance_ops.router, prefix='/api')
    _app.include_router(egress_sandbox_probe.router, prefix='/api')
    _app.include_router(runtime_telemetry.router, prefix='/api')
    return _app


@pytest.fixture()
def client(app):
    """Unauthenticated test client."""
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def auth_client(app):
    """Test client that always sends the correct Bearer token."""
    with TestClient(app, headers={'Authorization': 'Bearer testsecret'}) as c:
        yield c


@pytest.fixture(autouse=True)
def _clear_live_executions():
    """E1/E7: the live-execution registry is module state. Route-level tests
    fake the background task (so the terminal callback never runs to evict the
    entry); clear before and after every test to keep the duplicate-accept
    guard and the heartbeat liveness report from leaking across tests. E2:
    also reset the dead-letter count cache and the retry-sweep stop flag so
    their module state never leaks between tests either."""
    from routers import execute as execute_module
    execute_module._live_executions.clear()
    execute_module._dead_letter_count_cache[0] = -1
    execute_module._callback_retry_stop.clear()
    yield
    execute_module._live_executions.clear()
    execute_module._dead_letter_count_cache[0] = -1
    execute_module._callback_retry_stop.clear()


@pytest.fixture(autouse=True)
def _clear_token_fetch_backoff():
    """E-11: the token refresh failure-backoff timestamp is module state. A
    failed fetch in one test would otherwise make the next test's
    _refresh_token_if_needed return early (skipping the fetch), surfacing as a
    missing/unchanged token. Reset before and after every test, mirroring
    _clear_live_executions."""
    import auth as auth_module
    auth_module._token_fetch_failed_at = 0.0
    yield
    auth_module._token_fetch_failed_at = 0.0


@pytest.fixture(autouse=True)
def _clear_shutdown_flag():
    """lifespan teardown sets ``main._shutting_down = True``; reset between
    tests so lifespan tests do not leave later tests in permanent 503 drain."""
    import main as main_module
    main_module._shutting_down = False
    main_module._draining = False
    main_module._drain_started_at = None
    main_module._drained_at = None
    yield
    main_module._shutting_down = False
    main_module._draining = False
    main_module._drain_started_at = None
    main_module._drained_at = None


@pytest.fixture(autouse=True)
def _clear_failover_and_metrics_state():
    """Isolate process-wide Admin API failover ring, Prometheus counters, probe & telemetry hooks."""
    import admin_api as admin_api_module
    from routers import diagnostics_metrics as dm_module
    from routers import egress_sandbox_probe as probe_module
    from routers import runtime_telemetry as telemetry_module

    admin_api_module.reset_admin_failover_for_test()
    dm_module.reset_metrics_for_test()
    probe_module.reset_probe_hooks_for_test()
    telemetry_module.reset_telemetry_hooks_for_test()
    yield
    admin_api_module.reset_admin_failover_for_test()
    dm_module.reset_metrics_for_test()
    probe_module.reset_probe_hooks_for_test()
    telemetry_module.reset_telemetry_hooks_for_test()


@pytest.fixture()
def real_cmd():
    """EXEC-02：剥掉 ``task_launcher`` 包装，返回**真正被执行**的命令 argv。

    POSIX 上任务子进程与 prepare（git/uv）子进程现在被包成
    ``[python, '-I', task_launcher.py, '<limits-json>', '--', *真实命令]``
    ——RLIMIT 由新 exec 的单线程 launcher 在 exec 前施加（不再用 preexec_fn，
    多线程执行器里那条路径可能死锁）。断言「跑的是什么命令」的用例都应先过这
    一层，否则断言的是包装形状；未包装的 argv 原样返回。
    """

    def _real(args):
        args = list(args)
        if len(args) >= 3 and args[1] == '-I' and str(args[2]).endswith('task_launcher.py'):
            try:
                return args[args.index('--') + 1:]
            except ValueError:  # pragma: no cover - 包装形状必然带 `--`
                return args
        return args

    return _real
