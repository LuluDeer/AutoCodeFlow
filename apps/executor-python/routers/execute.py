import asyncio
import hashlib
import inspect
import ipaddress
import json
import logging
import os
import signal
import socket
import stat
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import random
from pathlib import Path
from urllib.parse import urljoin, urlsplit, urlunsplit, urlparse, SplitResult
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
# R2-1（T3-P0 / D1）：`/execute` 的畸形载荷 422 → 400 需要 `APIRoute` 子类 +
# `RequestValidationError`（见 `ExecuteRequestRoute`）。
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from typing import Any, Callable, Dict, List, Optional
import scheduler as sched
from maintenance import DISK_CRITICAL_PERCENT, disk_usage_percent
from auth import verify_token, get_current_token, request_with_self_heal
from admin_api import (
    build_admin_api_url,
    get_admin_api_base_url,
    rewrite_package_url_to_admin_base,
)
from config import settings
# ADR-017 阶段 3（协议 v6）：回调面的**行身份**。模块级 import 在这里是安全的
# ——device_identity 的模块级依赖只有标准库（winreg/psutil/config 全是延迟
# import），且本文件第 25 行已模块级 import scheduler，而 scheduler 第 36 行同样
# 模块级 import 了它：本模块顶层执行到这里时 device_identity 必然已在
# sys.modules 里，不构成环（main.py / scheduler.py / commands.py 同款模块级风格）。
from device_identity import get_device_fingerprint
from execution_callback_token import CALLBACK_TOKEN_GRACE_SECONDS, create_execution_callback_token
from manifest import load_manifest, merge_task_with_manifest
from artifacts import (
    gather_artifacts_for_callback,
    artifacts_dir_for,
    SAFE_EXECUTION_ID_RE,
)
# R5b（部署模型评审 2026-10-23 §九 9.4-5b）：zip 包字节缓存——同 URL 的包
# 第二次执行零下载（审查/解压照常每次执行，缓存只省下载）。_download_package
# 经参数传入 pkg_cache.download_with_cache（未命中时逐字节沿用既有下载链）。
import pkg_cache
# H-4b：跨进程文件锁（flock）——同机多实例共享同一 WORK_DIR 时，进程内锁
# 互不相干，保护不了「同机同一目录」的共享资源。分层纪律：lib/ 不反向依赖上层
# 路由（见 lib/file_lock.py 的模块头注）。
from lib import file_lock
# A-11R：与 node `JSON.stringify` 逐字节一致的序列化器（浮点指数排版 + JS
# 整数键排序），供 params→env 的非字符串值与类型化通道使用。
from js_json import js_json_dumps
# R2-1/P5：出站地址网络策略（stdlib-only，供 P5 真三向守卫独立进程执行）。
import network_policy
# SEC-02 续：secrets 按原名注入（含保留名闸门），与 node secret-env.ts 对等。
from secret_env import inject_secret_env
from secret_stream_redactor import SecretStreamRedactor
from sandbox import (
    SANDBOX_BWRAP,
    SandboxUnavailable,
    build_launcher_cmd,
    build_rlimit_limits,
    build_sandbox_cmd,
    with_task_tmpdir,
)
# S4-C2：任务**进程树**内存看门狗（node memory-watchdog.ts 的对等物）——
# RLIMIT_AS 是 per-process 的，树内聚合无界，见模块注释。
from task_memory_watchdog import format_memory_limit_message, start_memory_watchdog
from pydantic import BaseModel, ConfigDict, ValidationError
# A3-C：协议闸门（由 packages/executor-protocol/protocol.json 生成，勿手改产物）。
# 与下面的 ExecuteRequest（本文件唯一一份）分工不同：那个是
# FastAPI 的**反序列化**模型（task 保持 dict，全代码库按字典访问），这个是
# **协议校验**模型——两者并存是因为改前者要动 2000+ 行的访问方式，风险远大于收益。
from generated.protocol_schemas import (
    ExecuteRequest as ProtocolExecuteRequest,
    KillResponse as ProtocolKillResponse,
    CallbackPayload as ProtocolCallbackPayload,
)
# FR-CLS（失败归因单轨化）：执行器侧分类器只保留**一处事实源**——契约生成物。
# `classify(parts, 'executor')` 返回码或 None；None = 让位给 admin inferFailureReason，
# 回调必须省略 failureReason 字段（不能压成 unknown）。
from generated.failure_classifier import classify as _classify_failure_reason
# RT-02: W3C traceparent 格式闸（accept / 回调头共用同一判据，与 node 同语义）。
from traceparent import is_valid_traceparent
# RT-LOG: Import log stream pusher for real-time log streaming
try:
    from log_stream_pusher import LogStreamPusher
except ImportError:
    LogStreamPusher = None  # type: ignore[assignment]


def _kill_body(ok: bool) -> dict:
    """A3（kill/logs 契约化）：kill 出参必经生成的 KillResponse——两侧逐字段
    同形 `{ok:bool}` 且 forbid 额外键。校验失败 = 本端把响应形状改漂移了，
    直接抛错走 500，而不是发一个 admin 无法解析的载荷。"""
    return ProtocolKillResponse.model_validate({'ok': ok}).model_dump()
# EXEC-01（审计 P2）：`/execute` 的**唯一**一份反序列化模型。
#
# 此前这里是 `try: from autocodeflow_sdk.models import ExecuteRequest / except
# ImportError: <本地 fallback>` 的双份实现，行为取决于**运行环境里装没装 SDK**
# ——这不是配置项，而是"谁的镜像里恰好 pip install 了 packages/autoflow-sdk"
# 这种偶然事实。两份模型字段语义不同，一旦装上 SDK 就切换成一份**跑不起来**的模型：
#   * SDK 那份 `task: TaskConfig`（嵌套模型），而本文件 13 处按字典消费
#     （`req.task.get('requirements')`、`req.task.get('gitRepo')`、
#     `merge_task_with_manifest(req.task, ...)`…）→ 每个任务的 `_run_and_callback`
#     都在 AttributeError 里 500；
#   * SDK 那份**没有 `secrets` 字段**（且 pydantic 默认 extra='ignore'），
#     SEC-02 的按原名凭据注入被静默丢弃——脚本报"缺凭据"，平台上看配置明明有。
# 字段面本就该由**本文件的消费面**决定，故删掉 SDK 分支：本地这份是运行时真值。
# 守卫见 tests/test_execute_request_model.py（AST 断言不再 import autocodeflow_sdk
# + 字段面断言），防它被"重新加回兼容分支"。
class ExecuteRequest(BaseModel):
    """POST /execute（以及 pull 循环 `ExecuteRequest(**body)`）的请求载荷。

    字段面 = 本文件**真实消费**的入参，一个不多（见下方逐字段注释）。嵌套形状
    不在这里校验：`task` 的值原样透传，交给 `accept_execution` 里的协议闸门
    （`ProtocolExecuteRequest.model_validate(..., strict=True)`）判定。
    """

    # 未知顶层键按 pydantic 默认丢弃（extra='ignore'，显式写出来是为了钉住这个
    # 决定：**不**开 `extra='allow'`）。理由：本文件对 req 的属性访问只有
    # executionId / task / params / secrets 四个，没有任何"透传未知字段"的消费方
    # （`req.model_dump()` 只喂给上面那个协议闸门，而闸门自己就是 extra='allow'，
    # 不会因为少了几个未知键改判）；被删掉的 SDK 分支与旧 fallback 也都是 pydantic
    # 默认 ignore，保持 ignore = 与改动前逐字节同行为，同时避免未知键进入
    # `req.model_dump()` 让闸门看到用户没声明的形状。
    model_config = ConfigDict(extra='ignore')

    executionId: str
    # 必须是 dict（不是模型）：全代码库按字典访问，换成模型会让上面列出的
    # `.get(...)` 消费点全部 AttributeError——这正是 EXEC-01 要消灭的失败形态。
    task: Dict[str, Any]
    params: Optional[Dict[str, Any]] = None
    # SEC-02 续：任务级凭据，与 params 分开传递并按原名注入（见下方注入段）。
    # 形状与 generated/protocol_schemas.py 的 ExecuteRequest.secrets、node 侧 zod
    # `record(string, unknown) | null | undefined` 一致，也与
    # `secret_env.inject_secret_env(env, secrets: Optional[Dict[str, Any]])` 的入参
    # 注解一致（它内部对非 dict 兜底成"无凭据"，但上游就该拦在 dict：让 list 进来
    # 只会把畸形载荷静默变成"没配凭据"，比 422 更难查）。
    secrets: Optional[Dict[str, Any]] = None


# ---------------------------------------------------------------------------
# python_task_multiversion (WS4) — 解释器池 / zip 安全两个模块（CONTRACT.md §3.2，
# 由 WS3 提供）。二者是执行器侧的**唯一事实源**，本文件只消费其接口、绝不自己
# 拼 `uv python install` 之类的命令。
#
# 这里包一层 import 守卫的原因：WS3 与本文件并行开发，模块在集成前可能尚不存在。
# 缺失时退化为"空池 + 明确失败"，而不是 ImportError 让**整个执行器**（含存量
# 三渠道）起不来——探测/上报失败不得阻断启动（FR-14/AC-14b 的同一条纪律）。
# 集成时两个模块必然存在，走的是上面的真实分支。
# ---------------------------------------------------------------------------
try:
    import interpreters as _interpreters
except ImportError:  # pragma: no cover - 仅并行开发期可达
    _interpreters = None  # type: ignore[assignment]

try:
    import zip_safety as _zip_safety
except ImportError:  # pragma: no cover - 仅并行开发期可达
    _zip_safety = None  # type: ignore[assignment]


def _interpreter_unavailable_exc() -> type:
    """解释器不可获取的异常类型（WS3 `InterpreterUnavailable`）。

    模块缺席时返回本文件内的等价类，保证 except 子句在任何时候都合法。"""
    if _interpreters is not None:
        return getattr(_interpreters, 'InterpreterUnavailable', RuntimeError)
    return RuntimeError


def _pool_summary() -> dict:
    """解释器池快照（CONTRACT.md §3.2 `pool_summary`），失败返回空快照。

    `result.interpreter.pool` 与失败消息的候选清单都用它；探测失败绝不能让
    任务失败路径再抛一次异常（留痕是 best-effort）。"""
    if _interpreters is None:
        return {'install_dir': '', 'versions': []}
    try:
        summary = _interpreters.pool_summary()
    except Exception as exc:  # noqa: BLE001 - 留痕失败不升级为任务失败
        logger.warning('interpreter pool_summary failed: %s', exc)
        return {'install_dir': '', 'versions': []}
    if not isinstance(summary, dict):
        return {'install_dir': '', 'versions': []}
    versions = summary.get('versions')
    return {
        'install_dir': str(summary.get('install_dir') or ''),
        'versions': [str(v) for v in versions] if isinstance(versions, (list, tuple)) else [],
    }


def _build_uv_env(cache_dir: Path) -> dict[str, str]:
    """uv 子进程环境（venv / pip install 两个阶段共用）。

    D8 硬化（lead 实测确认，uv 0.8.17）：`UV_PYTHON_DOWNLOADS=manual` 让
    `uv venv --python <x>` 在池内缺版本时**硬拒绝**（exit 2，
    "No interpreter found … Python downloads are set to 'manual'"），
    `uv python install` 仍可正常下载。于是"venv 阶段绝不触发下载"这条契约
    由 uv 自己兜底：即便本文件的路径解析出了 bug，也不会绕过 D13 的全局单
    下载队列偷偷下载。

    优先复用 WS3 `interpreters.py` 的公开 builder（两处环境不可能漂移）；
    尚未提供时退化为本文件的 `_build_install_env` + 显式同名开关。
    """
    builder = getattr(_interpreters, 'build_uv_env', None) if _interpreters is not None else None
    if callable(builder):
        try:
            # 集成实测：WS3 的签名是 `build_uv_env(*, cache_dir=None)`——**仅关键字**。
            # 位置传参会 TypeError，进而静默退化成下面的本地兜底（两个 builder
            # 从此漂移）。这里显式按关键字调用。
            env = builder(cache_dir=cache_dir)
            if isinstance(env, dict):
                return {str(k): str(v) for k, v in env.items()}
        except Exception as exc:  # noqa: BLE001 - builder 不可用时退回本地白名单
            logger.warning('interpreters.build_uv_env failed (%s); falling back to local whitelist', exc)
    env = _build_install_env(cache_dir)
    env['UV_PYTHON_DOWNLOADS'] = 'manual'
    # P1 凭据通道（本地兜底分支）：builder 缺席时同样注入 netrc，防两分支漂移。
    inject = getattr(_interpreters, 'maybe_inject_pypi_netrc', None) if _interpreters is not None else None
    if callable(inject):
        try:
            inject(env, cache_dir)
        except Exception as exc:  # noqa: BLE001 - 凭据文件失败不阻断安装路径
            logger.warning('maybe_inject_pypi_netrc failed (%s); install 将无凭据', exc)
    return env


async def _call_ws3(fn, *args, **kwargs):
    """调用 WS3 的解释器接口，同步/异步两种形态都支持。

    CONTRACT.md §3.2 冻结的是**同步**签名，但同一条并行开发纪律下模块可能以
    coroutine 形式落地。这里按返回值判定并 await——同步实现走
    `asyncio.to_thread`，绝不阻塞事件循环（uv 子进程可能跑满 300s 下载预算）。
    """
    if inspect.iscoroutinefunction(fn):
        return await fn(*args, **kwargs)
    result = await asyncio.to_thread(fn, *args, **kwargs)
    if inspect.isawaitable(result):
        return await result
    return result


async def _ensure_interpreter(version: str, timeout: float):
    """获取（必要时下载）指定版本解释器，返回池内绝对路径。

    薄封装：模块缺席 / 接口缺失时抛 RuntimeError，由调用方归类为
    interpreter_unavailable —— 绝不让 AttributeError 之类的实现细节漏给用户。

    集成实测：WS3 同时提供了同步 `ensure_version()` 与 async
    `ensure_version_async()`。**必须优先走 async 入口**——D13/NFR-16 的"全局
    单下载队列"（`asyncio.Semaphore(1)`）只在 `ensure_version_async` 里获取；
    直接 to_thread 调同步版会绕过该队列，并发多版本下载同时开跑，带宽与
    "同一时刻全局至多一个 in-flight 下载"的契约同时失守。
    """
    if _interpreters is None:
        raise RuntimeError(
            f'解释器 {version} 无法获取（解释器池模块不可用：interpreters 缺失）'
        )
    async_fn = getattr(_interpreters, 'ensure_version_async', None)
    if callable(async_fn):
        return await async_fn(version, timeout=timeout)
    fn = getattr(_interpreters, 'ensure_version', None)
    if not callable(fn):
        raise RuntimeError(
            f'解释器 {version} 无法获取（解释器池模块不可用：interpreters.ensure_version 缺失）'
        )
    return await _call_ws3(fn, version, timeout=timeout)


def _repo_dir_name(repo_url: str) -> str:
    """Convert git URL to a safe cache directory name (last segment, strip .git suffix).

    R4-C P2: the name is salted with a URL hash. Sanitization alone maps distinct
    repos (e.g. https://host/a/b.git and https://host/a_b.git) onto the same cache
    directory, silently checking out the wrong repo (cross-repo contamination).
    Mirrors executor-node repoDirName(): `<cleaned>-<sha256(repo_url)[:12]>`.
    """
    name = repo_url.rstrip('/').split('/')[-1]
    name = re.sub(r'\.git$', '', name)
    name = re.sub(r'[^a-zA-Z0-9_.-]', '_', name)
    salt = hashlib.sha256(repo_url.encode('utf-8')).hexdigest()[:12]
    return f'{name}-{salt}'


# Git prepare hardening flags: disable repository-controlled hooks and block
# local/file:// transports on clone/fetch/checkout.
_GIT_HARDEN_ARGS: tuple[str, ...] = (
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'protocol.file.allow=never',
)


def _is_bare_git_repo(cache_dir: Path) -> bool:
    """W-23 (windows-findings): validity probe for the clone cache. A process
    kill (taskkill /F, OOM) mid-clone leaves a partial directory behind; the
    old `cache_dir.exists()` check then took the FETCH branch forever and every
    later checkout of that task failed permanently. `HEAD` first (cheap, and
    keeps `rev-parse` from walking up into an unrelated outer repo), then ask
    git itself."""
    if not (cache_dir / 'HEAD').exists():
        return False
    try:
        r = subprocess.run(
            ['git', '-C', str(cache_dir), 'rev-parse', '--is-bare-repository'],
            capture_output=True,
            text=True,
            timeout=10,
            env=_build_prepare_env(),
            stdin=subprocess.DEVNULL,
        )
        return r.returncode == 0 and r.stdout.strip() == 'true'
    except Exception:
        return False


def _quarantine_broken_cache(cache_dir: Path) -> None:
    """Move a corrupt cache aside instead of deleting it: keeps the forensic
    state, and dodges Windows EBUSY on a directory a just-killed process may
    still hold open (a failed rmtree would leave the permanent-failure state
    we are trying to heal). The E8 disk TTL sweep can reclaim *.git_cache
    entries past the retention window (*-broken ones included) later; until
    then a stale partial clone costs only disk."""
    broken = cache_dir.with_name(cache_dir.name + f'-broken-{int(time.time())}')
    try:
        cache_dir.rename(broken)
    except OSError:
        shutil.rmtree(cache_dir, ignore_errors=True)


def _is_shallow_bare_repo(cache_dir: Path) -> bool:
    """A `git clone --bare --depth 1` leaves a `shallow` sentinel in the bare
    git-dir (O-13 shallow-clone compatibility probe)."""
    try:
        return (cache_dir / 'shallow').is_file()
    except OSError:
        return False


def _unshallow_bare_repo(cache_dir: Path) -> None:
    """Fetch full history into a shallow bare cache (O-13 best-effort).

    A `--depth 1` clone is fast but only contains the tip of the default
    branch; the checkout step exports an *arbitrary* ref (branch/tag/commit)
    that may sit deeper than the shallow boundary. Plain `fetch --all` keeps
    the cache shallow, so the first refresh (and a checkout miss) deepens it
    once back to the original full-clone behavior — arbitrary refs then resolve
    exactly as before, with no regression for existing tasks. Best-effort: an
    already-complete cache (single-commit repo) or an uncooperative remote logs
    a warning and falls through to the normal fetch/checkout."""
    if not _is_shallow_bare_repo(cache_dir):
        return
    try:
        # Round6-P2-A 邻接收口：本 fetch 也是 git prepare 的子进程，且**同样
        # 直接写共享 .git_cache**。此前裸 subprocess.run 不带独立进程组，超时
        # 只能杀直接子进程（git-remote-https/index-pack 成孤儿继续写缓存）——
        # 与 _run_prepare_cmd 修的是同一失效模式。改走 _run_prepare_cmd 后它
        # 自动获得 start_new_session + 超时整树杀；limits 传 None 表示不施加
        # RLIMIT（本路径本就无资源限制预算，不改既有语义）。
        _run_prepare_cmd(
            ['git', *_GIT_HARDEN_ARGS, '-C', str(cache_dir), 'fetch', '--unshallow'],
            None, timeout=_git_clone_timeout(),
        )
        logger.info('Unshallowed git cache %s (restored full history)', cache_dir.name)
    except subprocess.CalledProcessError as exc:
        # Already complete / concurrent unshallow / remote does not support it —
        # fall through; the checkout-miss retry handles the remaining case.
        logger.warning('git fetch --unshallow on %s failed (best-effort): %s',
                       cache_dir.name, exc)
    except Exception as exc:  # pragma: no cover - network/timeout guard
        logger.warning('git unshallow on %s raised (best-effort): %s', cache_dir.name, exc)


# ---------------------------------------------------------------------------
# E6 (node routes/execute.ts gitCacheQueues parity): per-repo locks around the
# shared .git_cache/<repo> directory. Concurrent executions of the same repo
# would race `git clone --bare` / `git fetch --all` into the same cache and
# the losing side fails the whole execution. threading.Lock (not asyncio.Lock)
# for the same reason as _live_lock below: the checkout runs in an executor
# thread via run_in_executor, and a threading.Lock is loop-agnostic, while an
# asyncio.Lock binds to whichever loop first awaited it (breaking the
# per-test asyncio.run loops used across this suite).
#
# H-4b：**进程内锁不够**。同机两个执行器实例共享同一 `WORK_DIR`
# （`scripts/install.sh:35` 的 `WORK_DIR="/var/lib/autoflow/tasks"` 无实例维度）
# ⇒ 两个进程各自的 `threading.Lock` 互不相干 ⇒ 它们同时 `git clone --bare`
# 写同一个缓存目录 ⇒ 缓存损坏；更糟的是 B 实例会把 A **正在使用的完好缓存**
# 误判为损坏并 `_quarantine_broken_cache` 隔离掉（**补救变破坏源**）。
#
# 修法：**进程内锁 + 跨进程文件锁（flock）** 双层。
#   · 进程内锁（保留）：同一进程内多线程的 checkout 排队（既有语义不变，
#     `test_git_checkout_to_serializes_same_repo` 仍钉住它）；
#   · 跨进程锁（新增）：`<work_dir>/.cache-locks/.acf-git-<repo>.lock`，
#     flock 是内核级 ⇒ 进程被 SIGKILL 时内核自动释放（无死锁残留）。
#     **顺序固定为「先进程内、后跨进程」**，避免两把锁的获取顺序不一致造成
#     跨线程的 ABBA 死锁。
# ---------------------------------------------------------------------------
_git_cache_locks: dict[str, threading.Lock] = {}
_git_cache_locks_guard = threading.Lock()


def _get_git_cache_lock(cache_key: str) -> threading.Lock:
    """Atomically fetch-or-create the per-repo cache lock（**进程内**那一层）。"""
    with _git_cache_locks_guard:
        lock = _git_cache_locks.get(cache_key)
        if lock is None:
            lock = threading.Lock()
            _git_cache_locks[cache_key] = lock
        return lock


def _git_cache_lock_path(cache_dir: Path) -> Path:
    """git 缓存的跨进程锁文件路径。

    锁放在 ``<work_dir>/.cache-locks/`` 而不是 ``.git_cache/<repo>/`` 内：
    * ``.git_cache`` 的**分片**会被 TTL 清扫按目录整棵删掉（`maintenance`
      的 `_remove_path` 用 rmtree，只删目录）⇒ 锁文件放在分片**旁边**（作为
      `.cache-locks/` 下的一个**文件**）不受分片 TTL 影响；
    * ``.cache-locks`` 本身登记进两端的工作目录保护名单 ⇒ 顶层清扫也够不着它
      （否则锁文件会被删掉 ⇒ 新进程会新建一个**新 inode** ⇒ 互斥失效）。
    """
    return (file_lock.cache_lock_dir(Path(settings.work_dir))
            / file_lock.lock_file_name(file_lock.git_lock_key(cache_dir.name)))


def git_checkout_to(repo_url: str, ref: str, dest: Path) -> None:
    """Clone (with cache) and checkout the specified ref to the dest directory.

    E6: the clone/fetch phase is serialized per cache directory so concurrent
    executions sharing a repo queue instead of corrupting the cache; the
    final checkout (`--work-tree` export) only reads the cache and is left
    outside the critical section (node queues the whole body; keeping the
    export outside shortens the hold time without adding a race the
    bare-repo probe cannot already heal).

    H-4b: 进程内锁之外**再加一层跨进程文件锁**（flock）——同机多实例共享
    ``WORK_DIR`` 时，进程内锁互不相干，会让两个实例同时 clone/fetch 写同一
    缓存目录（并让 `_quarantine_broken_cache` 把对方正在用的完好缓存隔离掉）。"""
    _validate_git_ref(ref)
    cache_dir = Path(settings.work_dir) / '.git_cache' / _repo_dir_name(repo_url)
    with _get_git_cache_lock(str(cache_dir)):
        with file_lock.file_lock(_git_cache_lock_path(cache_dir)):
            _git_checkout_to_locked(repo_url, cache_dir, ref, dest)


def _posix_kill_process_group(proc) -> None:
    """POSIX 侧组杀：``killpg(SIGKILL)`` 打整棵树，失败再退化为 ``proc.kill()``。

    异步的 ``_kill_process_tree``（任务侧，跑在事件循环里）与同步的
    ``_kill_process_tree_sync``（prepare 阶段，跑在 executor 线程里）共用这一份
    实现——「killpg 前先比对**执行器自己**的 pgid」这条安全底线（EXEC-02：
    子进程万一没拿到独立进程组，killpg 等于把执行器连同其它并发任务一起
    SIGKILL）只能有一处，两处复制必然漂移。
    """
    if proc.pid is None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        if pgid == os.getpgid(0):
            # 不是独立进程组：killpg 会打到执行器自己 → 只杀该 pid。
            logger.warning(
                'task child pid %s shares the executor process group (pgid %s); '
                'falling back to a single-process kill', proc.pid, pgid,
            )
            proc.kill()
            return
        os.killpg(pgid, signal.SIGKILL)
    except (ProcessLookupError, OSError):
        try:
            proc.kill()
        except (ProcessLookupError, OSError):
            pass


def _kill_process_tree_sync(proc) -> None:
    """``_kill_process_tree`` 的**同步孪生**：prepare 阶段（git）的超时收尸。

    为什么必须另有一份：prepare 的 subprocess 由 ``_run_prepare_cmd`` 在
    ``run_in_executor`` 的**工作线程**里起（``git_checkout_to`` 全程同步），
    那里没有事件循环可 ``await``——异步版 ``_kill_process_tree`` 调不动。

    平台分支与异步版逐条同形（Round6-P2-A：与 node ``run-command.ts`` 的
    ``killProcessTree`` 对齐）：POSIX 走组杀（子进程由 spawn 的
    ``start_new_session=True`` 自带进程组，所以 ``killpg`` 覆盖孙进程），
    win32 无进程组语义 → ``taskkill /T /F`` 按 pid 树走，再 ``proc.kill()``
    兜底。
    """
    if proc.pid is None:
        return
    if sys.platform == 'win32':
        try:
            subprocess.run(
                ['taskkill', '/T', '/F', '/PID', str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
            )
        except Exception:  # noqa: BLE001 - 尽力而为（进程可能已退出）
            pass
        try:
            proc.kill()
        except (ProcessLookupError, OSError):
            pass
        return
    _posix_kill_process_group(proc)


# 树杀之后等直接子进程被内核回收的上限（孙进程已由 killpg/taskkill 杀掉，
# 这里只负责「不留僵尸、不在超时收尾里无限等待」）。
_PREPARE_REAP_TIMEOUT_SECONDS = 5.0


class _StructuredPrepareTimeout(subprocess.TimeoutExpired):
    """prepare 阶段超时的结构化载体（git phase / rlimit launcher 显式 catch）。

    两路出口同时保留归因，避免切到契约生成物后丢失这类**执行器已知**的信息：

    * ``failure_reason``：回调构造点直接采用的结构化码（不经文本二次猜测）；
    * ``__str__`` 前缀：生成物**本来就能识别**的 `git <verb> timed out` 骨架，
      使 ``_refine_failure_reason(str(exc))`` 仍给出同一码。生成物规则零放宽。

    异常仍是 ``subprocess.TimeoutExpired`` 的子类，既有测试断言（cmd / timeout /
    "timed out after N seconds" 文案）逐条保持不变。
    """

    def __init__(self, cmd: list[str], timeout: float,
                 failure_reason: str, classify_hint: str):
        super().__init__(cmd, timeout)
        self.failure_reason = failure_reason
        self._classify_hint = classify_hint

    def __str__(self) -> str:
        base = super().__str__()
        return f'{self._classify_hint}: {base}' if self._classify_hint else base


def _run_prepare_cmd(cmd: list[str], limits, *, timeout: float):
    """P2-6 + EXEC-02: 在资源上限下运行一个 prepare 阶段的子进程（git）。

    * RLIMIT_* 由 ``task_launcher.py`` 施加——**新 exec 的单线程解释器**，child
      里没有继承来的 Python 锁面。旧实现用 ``preexec_fn``（fork 后、exec 前跑
      Python），而本函数所在的 prepare 阶段本身就跑在 ``asyncio.to_thread``
      线程里，CPython 明确标注这条路径在多线程下可能死锁（EXEC-02）。
    * POSIX 再给一个 ``start_new_session=True``：子进程自带进程组，prepare 超时
      时 ``_kill_process_tree_sync`` 的 killpg 才有意义（win32 无此语义，
      ``taskkill /T /F`` 走 pid 树）。
    * **失败文案**：``CalledProcessError`` 里带着 launcher 的 argv（解释器路径 +
      limits JSON），直接上报会让用户看到一串内部实现细节。这里把 cmd 还原成
      未包装的真实命令再抛（异常文本与改动前逐字对齐，分类规则不受影响）。

    Round6-P2-A（跨端一致性 P2）：**超时收尾从 ``subprocess.run`` 换成
    ``Popen`` + ``communicate(timeout=)``。``subprocess.run`` 的超时只 kill
    **直接子进程**——launcher 是 ``execvpe`` 换镜像（同 pid），但它 exec 出来的
    git 会再 spawn ``git-remote-https`` / ``index-pack`` / 钩子脚本，这些孙进程
    在直接子进程被 kill 后成了孤儿，继续写**共享的** ``.git_cache``：下一次
    prepare 的 ``rev-parse --is-bare-repository`` 探测就可能读到半写状态
    （``_quarantine_broken_cache`` 只能事后补救，且丢掉整份缓存）。node 侧
    （``lib/run-command.ts`` 的 ``killProcessTree``，git prepare 走
    ``routes/execute.ts`` 的 ``runCommand``）一直是整树杀，此处逐条对齐。

    超时**文案**保留 ``subprocess.run`` 的既有形状
    （``Command '...' timed out after N seconds``，cmd 是未包装的真实命令）；
    另在显式 catch 处加生成物本就认得的 ``git <verb> timed out`` 前缀并挂上
    ``failure_reason`` 属性——git phase 超时是执行器已知的结构化归因，
    切到契约生成物后仍须稳定归 ``git_fetch_failed``（不放宽生成物规则）。
    """
    wrapped = build_launcher_cmd(cmd, limits)
    spawn_kwargs = {} if sys.platform == 'win32' else {'start_new_session': True}
    # stdout/stderr 不设 PIPE：与改动前的 subprocess.run 完全一致（继承执行器
    # 的 fd，异常对象里的 output/stderr 仍是 None）——不借这次改动改用户可见
    # 文案的输入面。显式传入脱敏后的 prepare env 与 stdin=DEVNULL。
    proc = subprocess.Popen(
        wrapped,
        env=_build_prepare_env(),
        stdin=subprocess.DEVNULL,
        **spawn_kwargs,
    )
    try:
        proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_process_tree_sync(proc)
        # 收尸：直接子进程被 SIGKILL 后必须 wait() 回收，否则留僵尸；孙进程
        # 已由 killpg/taskkill 一并带走，无需（也无法）逐个 wait。
        try:
            proc.wait(timeout=_PREPARE_REAP_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:  # pragma: no cover - 内核未回收则告警
            logger.warning(
                'prepare child pid %s still unreaped %.0fs after tree kill',
                proc.pid, _PREPARE_REAP_TIMEOUT_SECONDS,
            )
        # 与 CalledProcessError 分支同款：异常里的 cmd 还原成未包装的真实命令
        # （launcher 的 argv 是内部实现细节）。显式 catch 同时挂结构化码与
        # 生成物可识别的 git <verb> timed out 骨架（契约既有 git phase 超时向量
        # 同形），两路出口给出同一归因。
        _verb = next((a for a in cmd if a in ('clone', 'fetch', 'checkout')), None)
        _hint = f'git {_verb} timed out' if _verb else ''
        raise _StructuredPrepareTimeout(
            cmd, timeout, 'git_fetch_failed', _hint) from None
    if proc.returncode != 0:
        # 与改动前逐字同形：cmd 是未包装的真实命令，output/stderr 均为 None
        # （没有 capture，与 subprocess.run 未设 PIPE 时一致）。
        raise subprocess.CalledProcessError(proc.returncode, cmd)
    return subprocess.CompletedProcess(wrapped, proc.returncode)


def _git_checkout_to_locked(repo_url: str, cache_dir: Path, ref: str, dest: Path) -> None:
    """Clone/fetch phase — caller holds the per-repo cache lock.

    H-4b：调用方持有**两把**锁——进程内 `threading.Lock` + 跨进程 flock。
    这正是 `_quarantine_broken_cache` 从「补救」变「破坏源」被根治的地方：
    隔离动作（把「看起来损坏」的缓存改名让路）现在**只在持有跨进程锁时**发生
    ⇒ B 实例不可能在 A 实例正在 clone/fetch 写同一缓存目录时把它隔离掉
    （此前 B 实例看到 A 的半写缓存就隔离，A 的 clone 白做且缓存被换掉）。"""
    if cache_dir.exists() and not _is_bare_git_repo(cache_dir):
        logger.warning('git cache %s is not a valid bare repo (killed clone?) — quarantining and re-cloning', cache_dir)
        _quarantine_broken_cache(cache_dir)
    # P2-6：prepare 阶段的 git 子进程此前完全在资源上限之外——给 clone/fetch/
    # checkout 统一套与任务同款的 RLIMIT（POSIX；win32 返回 None 原样 spawn）。
    # 预算按最长的单阶段超时取（clone 120s > fetch 60s > checkout 30/60s）。
    # CPU 兜底 = 预算 × 4 + 60s（发现 6 口径，见 sandbox.derive_cpu_limit_seconds）：
    # RLIMIT_CPU 计的是**本进程含其全部线程**累计的 CPU 秒、不含已 wait 的子进程
    # CPU，故按可并行度放宽，绝不早于墙钟触发。clone 120s → 540s（旧口径 180s）——
    # 真正的天花板仍是各阶段自己的墙钟 timeout=，rlimit 只是第二道保险。
    _prep_limits = _prepare_rlimit_limits(_git_clone_timeout())
    if not cache_dir.exists():
        cache_dir.mkdir(parents=True, exist_ok=True)
        try:
            # O-13: shallow first population (--depth 1) — much faster for the
            # common "check out the tip" case. The cache is deepened on the
            # first refresh (and on a checkout miss) so arbitrary refs keep
            # resolving like the old full clone.
            _run_prepare_cmd(
                ['git', *_GIT_HARDEN_ARGS, 'clone', '--bare', '--depth', '1', repo_url, str(cache_dir)],
                _prep_limits, timeout=_git_clone_timeout(),
            )
        except Exception:
            # A failed clone leaves a partial bare repo behind; the existence
            # check above would then skip re-cloning forever.
            shutil.rmtree(cache_dir, ignore_errors=True)
            raise
    else:
        # O-13: a depth-1 cache stays shallow under plain `fetch --all`; deepen
        # it once so arbitrary-ref checkouts don't regress.
        _unshallow_bare_repo(cache_dir)
        _run_prepare_cmd(
            ['git', *_GIT_HARDEN_ARGS, '-C', str(cache_dir), 'fetch', '--all'],
            _prep_limits, timeout=60,
        )
    dest.mkdir(parents=True, exist_ok=True)
    # --work-tree + checkout exports files at the given ref to dest.
    try:
        _run_prepare_cmd(
            ['git', *_GIT_HARDEN_ARGS, f'--git-dir={cache_dir}', f'--work-tree={dest}',
             'checkout', ref, '--', '.'],
            _prep_limits, timeout=30,
        )
    except subprocess.CalledProcessError:
        # O-13: the shallow clone may not contain the requested ref (a tag or
        # non-default branch). Deepen once and retry so behavior matches the old
        # full clone for arbitrary refs.
        if not _is_shallow_bare_repo(cache_dir):
            raise
        _unshallow_bare_repo(cache_dir)
        _run_prepare_cmd(
            ['git', *_GIT_HARDEN_ARGS, f'--git-dir={cache_dir}', f'--work-tree={dest}',
             'checkout', ref, '--', '.'],
            _prep_limits, timeout=60,
        )

router = APIRouter()
logger = logging.getLogger(__name__)


def _refine_failure_reason(message: str) -> Optional[str]:
    """把 prepare/运行期异常文本交给**契约生成物**归类细粒度 failureReason。

    入参形态不变：仍是调用方拼好的单个错误串（错误串 / 日志拼接串）。
    判据本体已收敛到 ``generated/failure_classifier.py`` 的
    ``classify(parts, 'executor')``——本函数只是一层保持旧调用点的薄适配器，
    不再持有任何手写正则，避免执行器 / 中台 / node 三份判据各自漂移。

    None 语义（跨切片契约）：executor 阶段"我不知道"，回调**省略**
    failureReason 字段，由 admin 的 inferFailureReason 兜底；绝不能压成
    ``unknown`` 上报（那会把 admin 的兜底通道变成假签名）。

    边界：归一是生成物的事（ASCII 小写、astral 折叠、sentinel 补齐）；
    bwrap 启动失败的日志扫描仍走独立入口 ``_sandbox_startup_failure_reason``，
    其文案由 run_task 在构造 errorMessage 时优先采用，本函数不重复扫描日志。
    """
    if not message:
        return None
    return _classify_failure_reason([message], 'executor')


# SEC-NEW (F-1) 独立日志入口：bwrap 二进制在、但**启动即失败**（宿主禁非特权
# userns / Docker 默认 seccomp+apparmor 拦 mount）时，子进程 stderr 是唯一证据。
# 这是**日志扫描专用**字面集，不并入生成物的文本分类规则：只有日志证据能证明
# 沙箱启动失败；在 TASK_SANDBOX=bwrap 显式启用时才兜底，避免正常任务打印
# "bwrap" 被误判（真机证据见
# docs/archive/verifies/verify-2026-10-23-sec07-sandbox-failclosed.md）。
_SANDBOX_STARTUP_FAILURE_RE = re.compile(
    r"bwrap:\s"
    r"|failed to make / slave"
    r"|setting up uid map"
    r"|no permissions to create a new namespace"
    r"|creating new namespace failed"
    r"|bwrap: execvp",
    re.IGNORECASE,
)


def _sandbox_startup_failure_reason(logs: str) -> Optional[str]:
    """沙箱启用 + bwrap 启动失败 → 可诊断的用户文案；否则 None（不改判）。

    文案保留 ``bwrap`` 字样，`_refine_failure_reason` 据此归 ``sandbox_unavailable``；
    同时明确「已 fail-closed，未降级为无沙箱运行」，避免读者以为任务被静默放行。
    """
    if settings.task_sandbox != SANDBOX_BWRAP:
        return None
    if not _SANDBOX_STARTUP_FAILURE_RE.search(logs or ""):
        return None
    return (
        "沙箱不可用：bwrap 无法创建命名空间（宿主需允许非特权用户命名空间，"
        "Docker 默认 seccomp / apparmor 也会拦 mount；见 docs/deployment.md SEC-07）。"
        "已 fail-closed，未降级为无沙箱运行。"
    )


# EXEC-02（审计 P2）运行期补口：资源限制启动器（task_launcher.py）在**启动任务
# 之前**就失败时（limits 畸形 / setsid 失败 / 真实命令 exec 失败），子进程 stderr
# 里只有那一行标记，而通用文案「进程以退出码 126/127 结束」既无法定位、也会被
# admin 归成 script_error（用户去查自己的脚本，而问题在执行器环境）。launcher 用
# `AUTOCF_LAUNCHER_ERROR:` 前缀把**可读原因**写到 stderr；这里翻成用户文案。
#
# 与 `_sandbox_startup_failure_reason` 的差异：沙箱只在 TASK_SANDBOX=bwrap 时兜底
# （避免把用户打印的 "bwrap" 当证据），而 rlimit launcher 的标记串
# `AUTOCF_LAUNCHER_ERROR` 是执行器自己的私有协议，任务代码不可能"无意"打印出
# 一行同形文本后以 126/127 退出——故不需要额外的配置门，但只在非零退出路径调用。
_LAUNCHER_FAILURE_MARKER = 'AUTOCF_LAUNCHER_ERROR:'
_LAUNCHER_FAILURE_RE = re.compile(
    r'^' + re.escape(_LAUNCHER_FAILURE_MARKER) + r'\s*(?P<detail>.+)$',
    re.MULTILINE,
)


def _launcher_startup_failure_reason(logs: str) -> Optional[str]:
    """launcher 失败标记 → 可读用户文案；无标记返回 None（不改判）。"""
    match = _LAUNCHER_FAILURE_RE.search(logs or '')
    if not match:
        return None
    detail = match.group('detail').strip()
    if len(detail) > 300:
        detail = detail[:300] + '…'
    return (
        f'任务启动失败：资源限制启动器（task_launcher）未能启动任务进程——{detail}。'
        '已 fail-closed，未降级为无资源限制运行。'
    )


def _executor_callback_address() -> str:
    return settings.executor_address_public or settings.executor_address or f'127.0.0.1:{settings.port}'


def _executor_callback_identity() -> dict:
    """终态回调载荷的**行身份**字段集：可选 ``deviceFingerprint``（ADR-017
    阶段 3 / 协议 v6）。

    为什么抽这一个 helper，而不是在五处构造点各写一遍表达式：

      * 五处手拼 dict（_run_and_callback 主路径/异常路径、_push_killed_callback、
        fail_prepare_stage_executions_on_shutdown、reject_pulled_execution）分属
        主线/被杀/停机/拒绝四条路径，**逐处 copy 必然漏改一处**——漏掉的那条在
        「共享令牌 + 同址碰撞」下会被 admin 归错执行器行（见 protocol.json
        CallbackPayload.deviceFingerprint 的大段注释）。收敛成一个口子后，未来
        再改行身份字段（或改采集口径）只动这里。
      * 语义（失败即**整个键缺席**，绝不发 null）只写一次。`fingerprint ? {...}
        : {}` 与 node 侧 withExecutorAddress 逐字节同形：采集失败时
        get_device_fingerprint() 返回 None，显式 null 会被 admin 读成「v6 执行器
        上报了一个空指纹」，而键缺席才是「未上报」——两者在 admin 的 DTO 校验与
        逐级回落（凭据归属行 → 地址相等）上语义不同。
      * 与既有 `_executor_callback_address()` 同址同风格：两者都是「回调面盖章」，
        一个给 outbound **头**（x-executor-address / 限流维度），一个进请求**体**。
        地址侧仍是标量返回（6 处调用点里 4 处只做头/注册地址/出参，改签名会连带
        改动它们），故本 helper 只承载新增的**体**字段，用 `**` 展开就地合并。

    为什么不在 enqueue_callback 里盖（node pushCallback 的等价位置）：Python 这
    五处是逐点显式合并（已在此显式化），enqueue 再盖一次是**第二遍**写入——
    同一表达式盖两遍不增加覆盖，反而让「载荷里到底谁写的这个键」变模糊（node
    能收敛在 pushCallback 是因为 13 个构造点**都不**自己写这两字段）。相对的，
    逐点显式合并让每一处构造点的形状在源码里可读（与 traceparent/artifacts/
    failureReason 的就地条件合并同款纪律）。代价：新增构造点必须自己调用本
    helper —— 该纪律由 tests/test_execute.py 的固定点测试守住。

    反证有牙：tests/test_execute.py「callback payload carries the device
    fingerprint」在删掉本 helper 的注入后即红；采集失败分支由同文件「omits the
    key entirely when collection fails」断言键缺席（不是 null）。
    """
    fingerprint = get_device_fingerprint()
    return {'deviceFingerprint': fingerprint} if fingerprint else {}


def _get_admin_api_url() -> str:
    """Get the appropriate Admin API base URL for execution callbacks."""
    return get_admin_api_base_url()


def _is_shutting_down() -> bool:
    """Read the process-wide shutdown flag owned by ``main.py``.

    ``main`` imports this module at top level (``main -> routers.execute``), so
    the reverse import must stay inside the function — same lazy-import pattern
    the ``accept_execution`` drain guard has always used. This deliberately
    reads ``main.is_shutting_down()`` (backed ONLY by ``main._shutting_down``):
    manual ``POST /api/drain`` must NOT alias permanent shutdown, so in-flight
    tasks completing during manual drain still gather and upload artifacts.
    """
    from main import is_shutting_down
    return is_shutting_down()


def _is_draining() -> bool:
    """Read unified draining / shutting-down admission gate owned by ``main.py``."""
    from main import is_draining
    return is_draining()


def _get_callback_token() -> str:
    """Return the shared token used to authenticate execution callbacks."""
    return settings.executor_shared_token or settings.executor_secret


# uv is installed by requirements.txt into /usr/local/bin in the image. Keep a
# PATH lookup only: falling back to root's home would be unusable as appuser and
# could accidentally select an unpinned host installation.
UV_BIN = shutil.which('uv') or 'uv'


def _validate_registry_url(value: str) -> str:
    """Validate the explicit package index URL before passing it to uv.

    Registry URLs are configuration, not task input. Userinfo, query strings,
    and fragments can carry credentials or alter resolution while appearing in
    argv and subprocess diagnostics. Credentials must be supplied by a future
    controlled mechanism (for example a mounted uv keyring/config), never in
    ``PYPI_REGISTRY_URL``.
    """
    if not isinstance(value, str):
        raise RuntimeError('PYPI_REGISTRY_URL 不合法')
    url = value.strip()
    if not url:
        return ''
    try:
        parsed = urlsplit(url)
    except ValueError as exc:
        raise RuntimeError('PYPI_REGISTRY_URL 不合法') from exc
    if parsed.scheme not in {'http', 'https'} or not parsed.netloc:
        raise RuntimeError('PYPI_REGISTRY_URL 必须是合法的 http(s) URL')
    if parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment:
        raise RuntimeError(
            'PYPI_REGISTRY_URL 不得包含 userinfo、query 或 fragment；'
            '注册表凭据请通过受控的凭据机制提供'
        )
    return url


def _pypi_index_hint(registry_url: str, extra_registry_url: str = '') -> str:
    """DEEP-AUDIT B·2.2：依赖安装失败时把实际生效的索引配置带进报错。

    PYPI_REGISTRY_URL 是**替换**默认索引（--index-url）而非附加；自建私有源
    （registry-pypi）又没有上游代理——"私有源中不存在该包"是这条失败最常见的
    根因，此前报错只有 "uv pip install failed: ..."，用户无从得知。此提示把
    实际 --index-url（以及可选 --extra-index-url）与处置动作一并给出。
    """
    if not registry_url and not extra_registry_url:
        # 未配置任何索引 → uv 走默认 PyPI，无私有源语义可提示。
        return ''
    if extra_registry_url:
        return (
            f' (index-url={registry_url or "https://pypi.org/simple"}, '
            f'extra-index-url={extra_registry_url}; 若包确已发布到 PyPI 官方源仍失败, '
            f'请检查索引可达性与包名/版本拼写)'
        )
    return (
        f' (index-url={registry_url}; 该地址会替换默认 PyPI 索引且当前私有源无上游代理——'
        f'若包来自 PyPI 官方源, 请先上传到私有源, 或配置 PYPI_EXTRA_INDEX_URL 追加官方索引)'
    )


# Dependency installers must not inherit the executor process environment. In
# particular, pip/uv honor PIP_* / UV_* variables and user config files, which
# can contain host credentials or redirect package downloads. Keep only the
# runtime paths and temp/cache locations required by uv. Registry selection is
# passed explicitly with --index-url below.
_INSTALL_ENV_KEYS = {
    'PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'TMPDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR',
    'COMSPEC', 'PATHEXT',
}
_INSTALL_ENV_DENYLIST = {
    'EXECUTOR_SHARED_TOKEN', 'EXECUTOR_SECRET', 'EXECUTION_CALLBACK_SECRET',
    'NPM_REGISTRY_TOKEN', 'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL',
    'PIP_TRUSTED_HOST', 'UV_INDEX', 'UV_EXTRA_INDEX_URL', 'UV_DEFAULT_INDEX',
    'UV_INSECURE_HOST', 'UV_CONFIG_FILE', 'PYTHONPATH',
}


def _build_install_env(cache_dir: Path) -> dict[str, str]:
    """Return the minimal environment for uv venv/pip subprocesses.

    The task runtime has a separate, richer whitelist; dependency resolution is
    more sensitive because uv/pip consume ambient config variables. Explicitly
    retain only platform path/home/temp values plus an isolated cache and tell
    uv not to consult any user/project configuration.
    """
    env: dict[str, str] = {}
    if sys.platform == 'win32':
        allowed = {key.upper() for key in _INSTALL_ENV_KEYS}
        for key, value in os.environ.items():
            if key.upper() in allowed and key.upper() not in _INSTALL_ENV_DENYLIST:
                env[key.upper()] = value
    else:
        for key, value in os.environ.items():
            if key in _INSTALL_ENV_KEYS and key not in _INSTALL_ENV_DENYLIST:
                env[key] = value
    cache_dir.mkdir(parents=True, exist_ok=True)
    env['UV_CACHE_DIR'] = str(cache_dir)
    env['UV_NO_CONFIG'] = '1'
    env['PIP_CONFIG_FILE'] = os.devnull
    return env


# Timeouts for the two uv phases (module-level so tests can shrink them)
# UV_VENV_TIMEOUT_SECONDS 与 executor-node 的 UV_VENV_TIMEOUT_MS（120s，
# execute.ts:711）对齐——复杂环境（大 requirements / 慢磁盘 / 首次建 venv
# 触发 uv 引导自身）下 60s 更易超时，两侧必须对等。
UV_VENV_TIMEOUT_SECONDS = 120
UV_PIP_TIMEOUT_SECONDS = 300


def _interpreter_download_timeout() -> float:
    """解释器**下载**的独立时间预算（D11/NFR-13）。

    为什么不能复用 `UV_VENV_TIMEOUT_SECONDS`：那个 120s 是"在**本地**建一个
    venv"的预算，而解释器下载要走网络（默认从 GitHub 拉 ~30MB 的
    python-build-standalone，内网镜像还可能更慢）。用 60s 卡下载，等于让
    "首次声明某个版本"的任务在网络稍慢时**必然**超时成
    `interpreter_unavailable`——而这恰恰是 D14 要求"明确失败、绝不回退"的那条
    路径，用户看到的是一个看起来像"这个版本不存在"的失败。

    executor-node 侧读的是 `config.interpreterDownloadTimeoutMs`（默认 300s，
    见 interpreters.ts:645），两侧必须对等，故这里也读 settings 的同名配置
    （默认 300s，config.py:148）。缺省/非法一律回落 300，绝不回落 0
    （0 会让每次下载立即超时）。
    """
    raw = getattr(settings, 'interpreter_download_timeout_seconds', 300)
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return 300.0
    if not value > 0:
        return 300.0
    return value


def _git_clone_timeout() -> float:
    """执行器侧 `git clone --bare` 超时预算（P3 配置化）。

    默认 120s = 原硬编码值（`_git_checkout_to_locked` 里的 `timeout=120`），
    仅部署方需要调大仓库首克隆预算时经 `GIT_CLONE_TIMEOUT_SECONDS` 覆盖。
    缺省/非法一律回落 120，绝不回落 0（0 会让每次克隆立即超时）。"""
    raw = getattr(settings, 'git_clone_timeout_seconds', 120)
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return 120.0
    return value if value > 0 else 120.0


def _callback_logs_max_chars() -> int:
    """回调载荷日志截断长度（P3 配置化）。

    默认 10000 = 原硬编码值（`_truncate_logs` 里的 `max_length = 10000`），
    仅在需要放大回调日志窗口时经 `CALLBACK_LOGS_MAX_CHARS` 覆盖。
    缺省/非法一律回落 10000，绝不回落 0（0 会把每条日志截成空串）。

    P3-12（执行器服务审计，2026-10-26）：此前只校验 `> 0`，运维配一个
    超过 admin CallbackItemDto `@MaxLength(512_000)` 的值（如 600_000）
    时，超长 logs 让 admin 把**整批**（≤100 条）回调整体拒收——同批其它
    执行的真实终态陪葬，随后落盘重发 150 轮全败 → 死信（毒丸化）。
    现在配置值一律钳到 `CALLBACK_LOGS_ADMIN_MAX_CHARS`（512_000）：钳制
    只可能发生在显式配大的部署上（默认 10000 远低于上限，行为零变化），
    超限 warn 一次说明钳到了哪、为什么。
    """
    raw = getattr(settings, 'callback_logs_max_chars', 10000)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return 10000
    if value <= 0:
        return 10000
    if value > CALLBACK_LOGS_ADMIN_MAX_CHARS:
        logger.warning(
            'CALLBACK_LOGS_MAX_CHARS=%s exceeds the admin callback DTO cap '
            '(%s chars) — clamping to %s; a larger value would make admin '
            'reject the WHOLE callback batch (≤100 items) as one invalid '
            'payload, dead-lettering unrelated terminal results in the same '
            'batch',
            value, CALLBACK_LOGS_ADMIN_MAX_CHARS, CALLBACK_LOGS_ADMIN_MAX_CHARS,
        )
        return CALLBACK_LOGS_ADMIN_MAX_CHARS
    return value

# R4-C P1: bounds for task output handling.
# - In-memory accumulation of stdout/stderr is capped: a `while true; echo` task
#   previously grew `log_chunks` without limit and could OOM the whole executor.
# - The on-disk log file (LOG-01 backfill source) is capped separately and
#   receives data in buffered batches instead of one flush per line.
MAX_LOG_MEMORY_CHARS = 10_000_000            # ~10 MB of accumulated task output
MAX_LOG_FILE_BYTES = 64 * 1024 * 1024        # disk log ceiling
_LOG_FLUSH_EVERY_LINES = 64                  # batch file writes; don't flush per line

# P1（executor 一致性审计）：任务子进程 stdout 流的单行上限。asyncio 缺省
# limit=64KB——单行超限时 StreamReader.readline 抛 ValueError，该异常旧实现
# 会以"意外错误"漏出且**不杀进程**，子进程带着活槽位继续跑（僵尸 RUNNING）。
# 上限对齐 executor-node BoundedLogBuffer 的内存保留语义（LOG_HEAD_LIMIT +
# LOG_TAIL_LIMIT = 500_000 + 500_000）：单行到这个量级仍能被回调日志路径完整
# 保留；更长的单行按"流不可信"处理——失败载荷 + 树杀收尸（见 except 分支）。
MAX_STREAM_LINE_BYTES = 1_000_000

# R4-C P2: callback payload guards (admin DTO: errorMessage MaxLength 4096,
# logs MaxLength 512_000 — the 10k log truncation below covers logs).
MAX_ERROR_MESSAGE_CHARS = 4000
# P3-12（执行器服务审计，2026-10-26）：回调 logs 的**硬上限** = admin
# CallbackItemDto 的 @MaxLength(512_000)。超限载荷让 admin 把**整批**
# （≤100 条）回调整体拒收（BatchTaskDto 数组语义：一条非法整批 400），
# 同批其它执行的真实终态陪葬，随后落盘重发 150 轮全败 → 死信。
CALLBACK_LOGS_ADMIN_MAX_CHARS = 512_000
CALLBACK_RETRY_ATTEMPTS = 3
CALLBACK_RETRY_BASE_DELAY_SECONDS = 1.0

# R4-C P3: task-declared timeouts are clamped (negative/0 would insta-kill the
# task; astronomic values pin the execution slot for effectively forever).
MAX_TASK_TIMEOUT_SECONDS = 86400

# R2-1/P1b·A5：timeout 多键并存的优先级（契约 `timeoutPrecedence.order`）。
# **顺序即规格**：正名优先；第一个存在的键被选中，其余**忽略且不校验**。
# 与 node 的 `resolveTaskTimeoutRaw`（`??` 链）语义等价，但这里把顺序**声明化**
# ——契约 `timeoutPrecedence` 段是唯一事实源。
_TIMEOUT_PRECEDENCE = ('timeoutSeconds', 'timeout_seconds', 'timeout')

# SEC-01: module-level whitelist so tests can import and verify it
#
# EXEC-05（P3，2026-10-29 执行器域审计）：本集合**不是**自由面——它与
# executor-node 的 `ENV_WHITELIST`（apps/executor-node/src/env-whitelist.ts）
# 一起被 packages/executor-protocol/protocol.json 的 `envForward` 段登记为
# 协议级清单：`common` = 两端必须完全一致，`runtimeOnly['executor-python']`
# = 本端专属且必须带 reason。此前两端的**转发集合**从不比对（既有对等守卫
# 只比对保留名 = 两端交集），差异侧无声漂移——本端多出的
# PYTHONPATH/PYTHONHASHSEED/VIRTUAL_ENV 与本端缺的 npm_config_* 就是实测差异，
# 现在由 tests/test_env_forward_parity.py 钉住。改动本集合必须同批改
# protocol.json 的 envForward。**只登记现状、不得凭清单新增转发面**：多转发
# 一个宿主变量就多一份泄漏面。
_ENV_WHITELIST = {
    'PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'PYTHONPATH', 'PYTHONHASHSEED', 'VIRTUAL_ENV',
    'NODE_PATH', 'TMPDIR', 'TEMP', 'TMP',
    'USER', 'LOGNAME', 'SHELL',
    # R-04 (windows-findings): parity with executor-node's ENV_WHITELIST —
    # Windows system vars (node side already had them) plus home/identity
    # vars. Without USERPROFILE/HOMEDRIVE/HOMEPATH the child's
    # os.path.expanduser('~') returns the literal '~' (breaks pip/npm/git
    # caches); without USERNAME getpass.getuser() raises KeyError. Paths, not
    # secrets — same class as USER/LOGNAME/HOME on POSIX.
    'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME',
    'APPDATA', 'LOCALAPPDATA', 'ProgramData',
}


def _build_child_env() -> dict:
    """SEC-01: whitelist-filtered copy of os.environ for the task child.
    W-20 (windows CI): Windows environment blocks are case-insensitive and
    OS/launchers spell keys their own way (`Path`, `TEMP`, `PROGRAMDATA`…).
    An exact-key match silently dropped such vars on real Windows hosts —
    e.g. no PATH reaching the child breaks every PATH-dependent task. On
    win32 we therefore match case-insensitively and forward under a stable
    upper-case key (child processes read them case-insensitively anyway).
    POSIX envs are case-sensitive: exact matching preserved.
    """
    if sys.platform == 'win32':
        wl_upper = {w.upper() for w in _ENV_WHITELIST}
        return {k.upper(): v for k, v in os.environ.items() if k.upper() in wl_upper}
    return {k: v for k, v in os.environ.items() if k in _ENV_WHITELIST}


_PREPARE_ENV_PASSTHROUGH: tuple[str, ...] = (
    # Controlled git/SSH transport vars (matches executor-node run-command.ts)
    'SSH_AUTH_SOCK', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE',
    'GIT_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_PROXY_COMMAND',
    'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
    'GIT_TERMINAL_PROMPT',
    # Controlled HTTP(S) proxy vars
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
    # Controlled custom CA / TLS vars
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE',
    'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_SSL_NO_VERIFY',
)

_PREPARE_ENV_DENYLIST: frozenset[str] = frozenset({
    'EXECUTOR_SHARED_TOKEN',
    'EXECUTOR_SECRET',
    'EXECUTION_CALLBACK_SECRET',
})


def _build_prepare_env() -> dict[str, str]:
    """Scrubbed environment for prepare-phase git subprocesses.

    Starts from SEC-01 ``_build_child_env()``, preserves only controlled
    git/SSH/proxy/CA variables, strips executor credentials, and forces
    ``GIT_TERMINAL_PROMPT='0'`` so git never hangs on interactive prompts.
    """
    env = _build_child_env()
    if sys.platform == 'win32':
        pt_upper = {k.upper() for k in _PREPARE_ENV_PASSTHROUGH}
        for k, v in os.environ.items():
            if k.upper() in pt_upper and k.upper() not in _PREPARE_ENV_DENYLIST:
                env[k] = v
    else:
        for key in _PREPARE_ENV_PASSTHROUGH:
            val = os.environ.get(key)
            if val is not None:
                env[key] = val
    for existing in list(env.keys()):
        if existing.upper() in _PREPARE_ENV_DENYLIST:
            env.pop(existing, None)
    env['GIT_TERMINAL_PROMPT'] = '0'
    return env


def _ensure_safe_artifacts_dir(work_dir: Path) -> Optional[Path]:
    """Ensure ``<work_dir>/artifacts`` is a real directory inside ``work_dir`` (not a symlink).

    Returns the safe path if valid, or ``None`` if ``artifacts`` is a symlink,
    non-directory, or resolves outside ``work_dir``.
    """
    art_dir = artifacts_dir_for(work_dir)
    try:
        st = os.lstat(art_dir)
    except FileNotFoundError:
        try:
            art_dir.mkdir(parents=True, exist_ok=True)
            st = os.lstat(art_dir)
        except OSError as err:
            logger.warning("create artifacts dir failed (non-critical): %s", err)
            return None
    except OSError as err:
        logger.warning("stat artifacts dir failed (non-critical): %s", err)
        return None
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        logger.warning(
            "artifacts dir %s is a symlink or non-directory — refusing to expose AUTOFLOW_ARTIFACTS_DIR",
            art_dir,
        )
        return None
    try:
        if art_dir.resolve().parent != work_dir.resolve():
            logger.warning(
                "artifacts dir %s resolves outside work_dir %s — refusing to expose AUTOFLOW_ARTIFACTS_DIR",
                art_dir, work_dir,
            )
            return None
    except OSError as err:
        logger.warning("resolve artifacts dir failed (non-critical): %s", err)
        return None
    return art_dir

# R4-C P0 (parity with executor-node 6062bee deploy.ts SAFE charset): shell
# runtime entrypoints come straight from task parameters. Any shell
# metacharacter here is a command-injection vector, so restrict to a safe set
# (no ; & | ` $ ( ) < > " ' # newlines, ...).
_SHELL_ENTRYPOINT_SAFE_RE = re.compile(r'[A-Za-z0-9._/ :\\-]+')


def _validate_shell_entrypoint(entrypoint: str) -> str:
    if not isinstance(entrypoint, str) or not _SHELL_ENTRYPOINT_SAFE_RE.fullmatch(entrypoint):
        raise HTTPException(
            status_code=400,
            detail='拒绝执行含不安全字符的 shell entrypoint；允许的字符集为 [A-Za-z0-9._/ :\\-]',
        )
    return entrypoint


def _spawn_kwargs_for_platform() -> dict:
    """EXEC-02（审计 P2）：spawn kwargs —— **child 里不再跑任何 Python 代码**。

    历史（W-02）：POSIX 曾用 ``preexec_fn=os.setsid`` 把任务进程放进独立进程组，
    超时/停机/被杀三条路径都靠 ``killpg(getpgid(pid))`` 整树收尸。

    问题（EXEC-02）：执行器是**多线程**进程（``asyncio.to_thread`` 的 prepare
    线程、anyio selector、pydantic-settings 启动线程），而 CPython 明确标注
    ``preexec_fn``（fork 之后、exec 之前跑 Python 代码）在多线程下**可能死锁**
    ——子进程只继承调用线程，任何跨线程锁（import lock / malloc arena …）都会
    让任务进程在 exec 前永久挂住。node 侧用 ``/bin/sh -c 'ulimit …; exec …'``
    让子进程里零 Python 代码，正是同一个规避。

    现在：
      * 独立**会话/进程组**由 ``start_new_session=True`` 建立——CPython 走
        posix_spawn 的 ``POSIX_SPAWN_SETSID``（或 fork 后的 **C 代码**里
        ``setsid()``），child 内零 Python 代码，且从**任务进程的第一条指令**起
        就成立（不存在「先跑一会儿再 setsid」的窗口）；
      * RLIMIT_* 交给 ``sandbox.build_launcher_cmd`` → ``task_launcher.py``
        （新 exec 的单线程解释器，见该模块 docstring），仍是「任务第一条指令前
        生效」；
      * win32 分支逐字节不变（``CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS``，
        taskkill /T /F 按 pid 树走，不依赖进程组）。
    """
    if sys.platform == 'win32':
        return {
            'creationflags': (
                subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
            ),
        }
    return {'start_new_session': True}


def _build_shell_cmd(work_dir: Path, entrypoint: str) -> list[str]:
    """Build the shell-runtime command.

    R4-C P0: the old form
        ['bash', '-c', f'cd "{work_dir}" && exec "{entrypoint}"']
    interpolated task-controlled strings into a `bash -c` script — a single
    `"` in the entrypoint broke out of the quoting and gave arbitrary command
    execution. Two independent guards now:
      1. the character whitelist above (fail fast, mirrors executor-node);
      2. positional parameters — `bash -c 'cd "$1" && exec "$2"' _ <workdir> <entrypoint>`
         passes work_dir/entrypoint as $1/$2 so nothing is ever parsed as
         shell syntax, even if a safe-looking value behaves unexpectedly.
    """
    _validate_shell_entrypoint(entrypoint)
    if sys.platform == 'win32':
        # W-09: cmd.exe treats a leading `./` as a command named `.` and reads
        # `/` as an option delimiter — the POSIX-style `./script.sh` that
        # admins commonly submit fails outright (`'.' 不是内部或外部命令`).
        # Normalize to a backslash relative path; the spawn's cwd=work_dir
        # resolves it.
        ep = entrypoint[2:] if entrypoint.startswith('./') else entrypoint
        return ['cmd.exe', '/c', ep.replace('/', '\\')]
    return ['bash', '-c', 'cd "$1" && exec "$2"', 'bash', str(work_dir), entrypoint]


def _validate_git_ref(ref: str) -> str:
    """R4-C P3: option-injection guard for `git checkout <ref>`.

    Arguments are already array-passed (no shell), but a ref like `-b` or
    `--orphan` would still be parsed as a git option. Mirrors deploy.ts:
    reject leading '-' and restrict to a ref-safe charset.
    """
    if not ref or ref.startswith('-') or not re.fullmatch(r'[A-Za-z0-9._/\-]+', ref):
        raise HTTPException(status_code=400, detail=f'无效的 git ref：{ref}')
    return ref


def _validate_requirements(requirements: list[str]) -> None:
    """R4-C P3: uv receives requirement strings as argv (no shell involved),
    so the only injection vector is a leading '-' being parsed as a uv option
    (`--index-url http://evil` hijacks the package index). Reject anything
    option-shaped before it reaches `uv pip install`.
    """
    for spec in requirements:
        if not isinstance(spec, str) or not spec.strip() or spec.strip().startswith('-'):
            raise HTTPException(
                status_code=400,
                detail=f'无效的 requirement（不允许选项形式）：{spec!r}',
            )


# ---------------------------------------------------------------------------
# P2-6（执行器服务审计，2026-10-26）：prepare 阶段子进程的资源上限。
#
# 沙箱（build_sandbox_cmd）只包任务进程（run_task 的 spawn），而 prepare 阶段
# 的 git / uv 子进程完全在沙箱与资源上限之外——此前唯一的护栏是各自的阶段
# 超时。恶意 requirements（含 zip 包内 requirements.txt，包作者可与任务作者
# 不同）触发的 wheel build / 安装脚本可以在无内存约束下挖矿 / 写满盘。
# 沙箱范围决策（prepare 是否也进 bwrap）另行登记，不在本修复内实施。
#
# 这里给 prepare 子进程套与任务同款的 RLIMIT：RLIMIT_AS/CPU/FSIZE/NOFILE 沿
# settings 全量复用；RLIMIT_CPU 未配置时按「墙钟 × 4 + 60s」兜底（与任务进程的
# fallback 同源，见 sandbox.derive_cpu_limit_seconds 与审计 2026-12-01
# executor-runtime 发现 6）。口径澄清：RLIMIT_CPU 计的是**本进程含其全部线程**
# 累计的 CPU 秒、**不含**已 wait 的子进程 CPU；因此 git clone（120s）→ 540s 是
# 「不早于墙钟」的必然结果，各阶段仍由自己的墙钟 timeout= 收尾。
# RLIMIT_NPROC 刻意不套（include_nproc=False，逐字节沿用本修之前的形状：uv 自身
# 会 spawn 辅助进程）。
# 仅 POSIX 生效（win32 无 resource 原语，与任务侧 build_rlimit_limits 的平台
# 守卫同源）；limits 为空（全部 0）时返回 None → 不包 launcher，spawn 参数
# 保持既有形状。
#
# EXEC-02（审计 P2）：施加方式从 ``preexec_fn`` 换成 ``task_launcher.py``。
# 旧实现在 fork 后、exec 前跑 Python 代码，而执行器是多线程进程（prepare 本身
# 就跑在 ``asyncio.to_thread`` 线程里），CPython 明确标注这条路径可能死锁。
# 现在由 spawn 出的**新 exec 单线程解释器**施加限制再 execvpe——child 里零
# Python 继承锁面；进程组仍由 spawn 的 ``start_new_session=True`` 建立。
# ---------------------------------------------------------------------------
def _prepare_rlimit_limits(timeout_seconds: float) -> Optional[dict[str, tuple[int, int]]]:
    """Build the prepare-subprocess rlimit spec from settings (POSIX)."""
    return build_rlimit_limits(settings, timeout_seconds, include_nproc=False)


def _clamp_timeout_seconds(value: Any, default: int) -> int:
    """Clamp the task-declared timeout into [1, 86400] seconds."""
    try:
        seconds = int(value)
    except (TypeError, ValueError):
        return default
    return max(1, min(seconds, MAX_TASK_TIMEOUT_SECONDS))


# E-02（P1）timeout=0 三种语义收敛（node routes/execute.ts 改动4 对齐）：
# 0 = 显式不限时——执行等待不设超时（asyncio.wait_for 的 timeout=None 即无限
# 等待，不会触发 TimeoutError 杀树分支），回调 token TTL 取 10 年上限（admin
# 侧僵尸回收对该类任务本就有 1h 兜底窗口，node 同名常量 315_360_000s 对齐：
# 86400s/天 × 3650）。admin 侧 task 实体默认创建的 timeout 就是 0 且派发载荷
# 原样携带——旧 or-链把 0 当 falsy 与「缺省」混为一谈回落 300s 后杀，admin
# 默认创建路径即在 python 执行器上被错误超时杀掉（node 侧无此问题）。
TOKEN_TTL_UNBOUNDED_SECONDS = 315_360_000


def _resolve_task_timeout(task: dict) -> int:
    """E-02: 显式解析任务 timeout——``timeoutSeconds ?? timeout_seconds ??
    timeout``（逐键 is None 判空而非 or-链，0 能穿过）。

    返回值语义（node execute.ts 同构）：
      * 0             → 不限时（执行等待不设 timeout；回调 token TTL 取
                        TOKEN_TTL_UNBOUNDED_SECONDS 上限，见调用点）；
      * 其他可解析值  → 维持既有 clamp 行为（[1, 86400]；负值对齐属另一项，
                        不在本修复范围）；
      * 缺省/不可解析 → settings.task_timeout_seconds 默认。
    """
    raw = task.get('timeoutSeconds')
    if raw is None:
        raw = task.get('timeout_seconds')
    if raw is None:
        raw = task.get('timeout')
    if raw is None:
        return _clamp_timeout_seconds(
            settings.task_timeout_seconds, settings.task_timeout_seconds
        )
    try:
        seconds = int(raw)
    except (TypeError, ValueError):
        # 非法值维持既有 clamp 行为（回落默认值）
        return _clamp_timeout_seconds(raw, settings.task_timeout_seconds)
    if seconds == 0:
        return 0  # 显式不限时
    return _clamp_timeout_seconds(seconds, settings.task_timeout_seconds)


def _ensure_entrypoint_in_workdir(entrypoint: str, work_dir: Path) -> None:
    """R4-C P3: reject entrypoints that escape the execution work directory
    (`../evil.sh`, or absolute paths pointing elsewhere). Glue scripts run via
    absolute paths *inside* work_dir, so those remain allowed.

    R4-C P4（本轮审计）：判定改为**与宿主平台无关**。此前用 Path(entrypoint) 的
    is_absolute()/parts，含义随 OS 变化，于是同一份输入在两平台结论不同：
      - Windows: `C:evil.bat` 是驱动器相对路径（drive='C:'、parts 无 '..'），
        两道分支都不命中 → 放行，实测解析到 C:\\evil.bat（work_dir 之外）；
      - Linux: `..\\evil.bat` 的 parts 是 ('..\\\\evil.bat',) —— 整串一个 part，
        `'..' in parts` 不命中 → 放行。
    安全判定不该取决于执行器恰好跑在哪个系统上，故改为：
      1. 先按 '/' 与 '\\\\' **两种分隔符**切分，任一分段为 '..' 即拒；
      2. 带盘符（`X:` 前缀）或首字符为分隔符 → 按绝对路径处理，交给
         relative_to(work_dir) 裁决；
      3. 绝对路径不在 work_dir 内即拒。
    """
    normalized = entrypoint.replace('\\', '/')
    # 1) 任一 '..' 分段即拒（跨平台，两种分隔符都覆盖）
    if '..' in normalized.split('/'):
        raise HTTPException(
            status_code=400,
            detail=f'entrypoint 逃出了执行工作目录：{entrypoint}',
        )

    # 2) 带盘符（C:...）或根相对（/... 或 \\...）→ 一律按绝对路径判定
    has_drive = len(entrypoint) >= 2 and entrypoint[1] == ':' and entrypoint[0].isalpha()
    if has_drive or entrypoint.startswith(('/', '\\')):
        # 绝对路径只有在**确实位于 work_dir 之内**时才允许（胶水脚本正是以
        # work_dir 内的绝对路径调用的）。驱动器相对路径（`C:` 后直接跟名字，
        # 无分隔符）无法用 relative_to 可靠判定——它在 Windows 上相对该盘的
        # 当前目录解析，可能落在 work_dir 之外，故一律拒绝。
        drive_relative = has_drive and not entrypoint[2:3] in ('/', '\\')
        if drive_relative:
            raise HTTPException(
                status_code=400,
                detail=f'entrypoint 逃出了执行工作目录：{entrypoint}',
            )
        try:
            Path(normalized).relative_to(work_dir)
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail=f'entrypoint 逃出了执行工作目录：{entrypoint}',
            )


def _truncate_error_message(message: Any, limit: int = MAX_ERROR_MESSAGE_CHARS) -> Any:
    """R4-C P2: admin's CallbackItemDto caps errorMessage at 4096 chars; a
    longer value makes ParseArrayPipe reject the whole batch (result lost).
    Truncate before sending."""
    if isinstance(message, str) and len(message) > limit:
        return message[:limit] + f' ...[error truncated, total {len(message)} chars]'
    return message


def _truncate_logs(text: str) -> str:
    """Truncate logs to the callback payload size, keeping head and tail.

    R18/task-74：marker 也必须占长度——旧实现 ``half = max_length // 2`` 把
    marker 的 ~39 字符加在 max_length 之外，配到 512k 时实测输出 512039 字符，
    admin 的 ``CallbackItemDto.logs`` ``@MaxLength(512_000)`` 会让整批 400。
    现在先从预算里扣掉 marker 长度再对半，保证返回值 ``len() ≤ max_length``。
    边界：max_length 很小（marker 比 max 还长）时返回 marker 的前缀（仍能提示
    发生了截断，且绝不超长）；max_length ≤ 0 时返回空串（配置读取处实际不会
    产生 ≤0，这里只是防御）。
    """
    max_length = _callback_logs_max_chars()
    if max_length <= 0:
        return ''
    if len(text) <= max_length:
        return text
    marker = f'\n...[truncated, total {len(text)} chars]...\n'
    half = (max_length - len(marker)) // 2
    if half <= 0:
        return marker[:max_length]
    return f'{text[:half]}{marker}{text[-half:]}'


# R2-1/P1b·A6：回调日志的**内存保留策略**——头 + 尾各 500KB（契约
# `callbackLogRetention.inMemory`）。
#
# ## 改前（本批之前）的漂移本体
#
# 旧策略是「**只留前 10MB**」（`MAX_LOG_MEMORY_CHARS`）：一旦累计超过 10MB，
# 之后所有输出**只写盘、不进内存** ⇒ **尾部（也就是错误栈、失败输出）永远
# 进不了回调载荷**。而 node 侧的 `BoundedLogBuffer` 保留**头尾各 500KB**。
#
# 尾部的诊断价值最高（异常栈几乎总在末尾）⇒ 旧策略恰好把最有用的部分丢掉，
# 用户在回调里看到的是一段没有错误的日志。本批按契约统一为头尾各 500KB。
#
# ## 与 `MAX_LOG_MEMORY_CHARS` 的关系（两个不同的上限，勿混）
#
#   · `MAX_LOG_MEMORY_CHARS`（10MB）= **硬上限**：内存里永远不超过这么多，
#     防止 `while true; echo` 类任务把执行器 OOM（R4-C P1 的原始目的）。
#   · 本类 = **保留策略**：在硬上限内，优先留**头部 + 尾部**而不是「只有头部」。
# ⇒ 两者不冲突：本类的总占用恒 ≤ head + tail（= 1MB），远低于硬上限。
CALLBACK_LOG_HEAD_CHARS = 500_000
CALLBACK_LOG_TAIL_CHARS = 500_000


class _BoundedLogBuffer:
    """回调日志的「头 + 尾」有界缓冲（镜像 node `BoundedLogBuffer`）。

    · 头部：前 `HEAD` 字符**原样保留**（任务开头的环境/版本信息）；
    · 尾部：前 `HEAD` 之后的输出进滚动尾窗，只留**最后** `TAIL` 字符
      （错误栈在末尾 ⇒ 诊断价值最高）；
    · `truncated`：只要发生过丢弃就置位（决定是否附加截断 marker）。

    **与 node 的语义对齐点**：node 的 `LOG_HEAD_LIMIT`/`LOG_TAIL_LIMIT` 都是
    500_000，且 `toString()` 产 head + marker + tail；本类同款。
    """

    __slots__ = ('_head', '_tail', '_truncated', '_total', '_head_limit', '_tail_limit')

    def __init__(self,
                 head_limit: int | None = None,
                 tail_limit: int | None = None) -> None:
        # 缺省**在调用时**读模块级常量（而不是 def 时绑定为默认值）——否则
        # 测试的 `monkeypatch.setattr(module, 'CALLBACK_LOG_HEAD_CHARS', N)`
        # 不会生效（默认值早已固化），这类「看着能改其实改不动」的常量是
        # 测试假绿的常见来源。
        self._head = ''
        self._tail = ''
        self._truncated = False
        self._total = 0
        self._head_limit = CALLBACK_LOG_HEAD_CHARS if head_limit is None else head_limit
        self._tail_limit = CALLBACK_LOG_TAIL_CHARS if tail_limit is None else tail_limit

    def append(self, chunk: str) -> None:
        self._total += len(chunk)
        if len(self._head) < self._head_limit:
            space = self._head_limit - len(self._head)
            self._head += chunk[:space]
            rest = chunk[space:]
            if rest:
                self._push_tail(rest)
        else:
            self._push_tail(chunk)

    def _push_tail(self, chunk: str) -> None:
        self._tail += chunk
        if len(self._tail) > self._tail_limit:
            # 只留最后 tail_limit 个字符
            self._tail = self._tail[-self._tail_limit:]
            self._truncated = True

    @property
    def truncated(self) -> bool:
        return self._truncated

    @property
    def total_chars(self) -> int:
        return self._total

    def render(self, marker: str) -> str:
        """拼成最终文本：head [+ marker] + tail。"""
        if not self._tail:
            return self._head
        if not self._truncated:
            return self._head + self._tail
        return f'{self._head}{marker}{self._tail}'


def _build_callback_logs(
    buffer,
    log_file: Path,
) -> str:
    r"""把「头+尾」缓冲渲染成回调载荷文本（R2-1/P1b·A6）。

    marker 文案与 node 侧**同形**（`[logs truncated in memory, N chars total,
    full output on disk]`），且必须命中 admin 的 `LOG_TRUNCATION_MARKER`
    （`/[\s*(?:logs\s+)?truncated\b/i`）⇒ 触发回填（从落盘文件补全）。
    契约 `callbackLogRetention.marker` 只要求命中该正则，不要求两侧逐字节相同。
    """
    marker = (
        f'\n... [logs truncated in memory, {buffer.total_chars} chars total, '
        f'full output on disk: {log_file.name}] ...\n'
    )
    return _truncate_logs(buffer.render(marker))


# R4-C P2: the event loop only holds weak references to asyncio tasks — keep
# strong references here so a queued execution cannot be GC'd mid-run.
_background_tasks: set['asyncio.Task'] = set()


# ---------------------------------------------------------------------------
# E1/E7/E4/E5 (CONSISTENCY round, parity with executor-node liveExecutions):
# module-level registry of accepted-but-not-yet-terminal executions, keyed by
# executionId. Registered at /execute accept time (so prepare-stage executions
# — git clone + venv, up to ~600s — are covered by admin's heartbeat liveness
# protection), removed when the terminal callback path completes or the kill
# endpoint finalizes a not-yet-spawned execution. A threading.Lock guards the
# dict: every mutation is synchronous with no awaits inside the critical
# section, which makes check-and-register atomic for asyncio callers *and*
# safe if a helper is ever invoked from a worker thread / second loop
# (asyncio.Lock would bind to the first loop and break the per-test
# asyncio.run loops used across this suite).
# ---------------------------------------------------------------------------

class _LiveExecution:
    """One accepted, not-yet-terminal execution (node ExecutionEntry parity)."""

    __slots__ = ('execution_id', 'task_id', 'cancelled', 'killed_by_request',
                 'killed_callback_pushed', 'slot_released', 'proc', 'traceparent',
                 'attempt_seq', 'terminal_result_ready', 'shutdown_swept',
                 'shutdown_tree_killed')

    def __init__(self, execution_id: str):
        self.execution_id = execution_id
        # E6/E8: request-level task id (node ExecutionEntry.taskId parity) —
        # the per-task serialization key, and the .venvs/<task_id> name the
        # E8 disk sweep must not reclaim while an execution is live.
        self.task_id: Optional[str] = None
        # kill 已下达（排队/prepare 路径）：run_task 检查点据此静默退出
        self.cancelled = False
        # kill 端点已下达终止指令（运行中路径）：失败回调据此标记
        # failureReason=killed
        self.killed_by_request = False
        # 终态回调已被 kill 端点或停机 prepare 清扫认领（多路径共用防双推；
        # Round 257 起也用于取消路径判断是否还需落盘）。
        self.killed_callback_pushed = False
        # 容量槽位是否已归还（kill 排队路径立即释放，_run_and_callback 的
        # finally 据此跳过重复 decrement_running——counter 虽钳到 0，但
        # 并发 kill + 后续任务领取时多扣一次会吃掉别的任务的槽位）。
        self.slot_released = False
        # 已 spawn 的任务子进程（asyncio subprocess），供 kill/停机树杀使用
        self.proc = None
        # OBS-01: dispatch 请求的 W3C traceparent 头（admin OTEL_ENABLED=false
        # 时缺省）——注入任务 env AUTOFLOW_TRACE_ID 并随回调回传。
        self.traceparent: Optional[str] = None
        # 派发时载荷顶层的 attemptSeq（admin claim 世代）。缺省 None = 旧中台
        # 未派该键 ⇒ 终态回调不新增 attemptSeq，行为与引入前逐字节一致。
        self.attempt_seq: Optional[int] = None
        # 终态结果已产出（run_task 已返回/抛错，或取消路径已落盘最小载荷）：
        # proc 此时也已清空，但执行不再处于「排队/prepare」阶段。kill 端点与
        # 停机 prepare 清扫据此区分「尚未开始的执行」与「回调/产物上传在途的
        # 已完成执行」——node ExecutionEntry.workerFinished 同义。缺了它，
        # kill/停机会把一个已经跑完、只是回调还没发出去的成功执行改写成
        # failed（甚至再推一条 killed/executor_restart，造成双终态）。
        self.terminal_result_ready = False
        # 停机宽限到期时进程树由 kill_running_task_processes 接管（proc 已被
        # 摘走）。fail_prepare_stage_executions_on_shutdown 必须跳过这类条目——
        # 否则「已 spawn、刚被树杀」会被当成「从未开始」补发 executor_restart
        # 的「尚未开始」回调，并吃掉 worker 即将产出的真实退出回调。
        self.shutdown_swept = False
        # 其中**确实**由停机树杀（而非已自行退出后才被 sweep 看见）的执行：
        # 终态归因用既有中性值 unknown（node abortFailureReason 对 signaled
        # 运行期退出的同款取值），避免 admin 按非零 exitCode 兜底成 script_error。
        self.shutdown_tree_killed = False


_live_executions: dict[str, _LiveExecution] = {}
_live_lock = threading.Lock()


def register_live_execution(
    execution_id: str, task_key: Optional[str] = None
) -> Optional['_LiveExecution']:
    """Atomically add executionId to the live registry.

    Returns the entry, or ``None`` when the id is already active — the
    duplicate-accept guard (E7, node execute.ts ``liveExecutions.has``).

    RT-03: 比较键是归一化后的 executionId（小写 + 裁尾随点/空格）——Windows
    与 macOS 默认卷上 ``abc`` / ``ABC`` / ``abc.`` 指向同一个 workDir，两个
    「不同 id」不能同时领取。可选 ``task_key``（``_derive_task_key`` 的派生值）
    同理：不同原值、归一化后同名的 task 键会共享 ``.venvs/<task_id>`` 却各持
    不同的 per-task 锁，必须拒绝；原值相同的 task 键仍放行（同一把锁串行）。
    """
    normalized_id = normalize_key_for_win32(execution_id)
    normalized_task = (
        normalize_key_for_win32(task_key) if task_key is not None else None
    )
    with _live_lock:
        for active_id, active in _live_executions.items():
            if normalize_key_for_win32(active_id) == normalized_id:
                return None
            if (
                normalized_task is not None
                and active.task_id is not None
                and active.task_id != task_key
                and normalize_key_for_win32(active.task_id) == normalized_task
            ):
                return None
        entry = _LiveExecution(execution_id)
        if task_key is not None:
            entry.task_id = task_key
        _live_executions[execution_id] = entry
        return entry


def unregister_live_execution(execution_id: str) -> None:
    with _live_lock:
        _live_executions.pop(execution_id, None)


def get_live_execution(execution_id: str) -> Optional['_LiveExecution']:
    with _live_lock:
        return _live_executions.get(execution_id)


def _safe_attempt_seq(value: Any) -> Optional[int]:
    """派发世代入参闸：只认有限整数（bool 是 int 子类，显式排除）。

    与 protocol.json ExecuteRequest.attemptSeq 的 `type: integer` 同口径；畸形
    形态（字符串/浮点/NaN/bool）一律按「未派该键」处理，不静默洗白成假世代。
    """
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None


def _stamp_attempt_seq_from_live(payload: dict) -> dict:
    """回调盖章：从 live 执行上下文取派发世代，原样补进载荷。

    收口在入队/落盘两处（而非每个回调构造点），让主路径、kill、停机、取消
    与拒绝等出口都不必各自接线；载荷已显式带 attemptSeq 时不覆盖（死信重放
    的落盘载荷就靠这一点保住世代）。
    """
    if not isinstance(payload, dict) or 'attemptSeq' in payload:
        return payload
    execution_id = payload.get('executionId')
    if not isinstance(execution_id, str):
        return payload
    entry = get_live_execution(execution_id)
    if entry is not None:
        attempt_seq = _safe_attempt_seq(entry.attempt_seq)
        if attempt_seq is not None:
            return {**payload, 'attemptSeq': attempt_seq}
    return payload


def execution_exists(execution_id: str) -> bool:
    """execution 是否在本执行器的运行表中（重复领取检查用，测试导出）。"""
    with _live_lock:
        return execution_id in _live_executions


def list_active_execution_ids() -> list[str]:
    """当前运行表中所有 executionId（心跳活性上报用，E1）。"""
    with _live_lock:
        return list(_live_executions.keys())


def list_live_execution_entries() -> list['_LiveExecution']:
    """当前运行表条目快照（E8：磁盘清理的活跃目录保护 provider 数据源）。

    entry 上的 execution_id / task_id 由调用方 duck-typing 读取，避免
    maintenance 反向 import 本模块。"""
    with _live_lock:
        return list(_live_executions.values())


# NETOPT-6②: 在跑执行已解析的池解释器路径登记表（maintenance 池回收的
# liveness 否决权数据源；与上方 _live_executions 同一 threading.Lock 纪律）。
# 背景：glue（AC-11a）与无依赖 python（AC-04c）两条路径把池解释器直接当
# cmd[0] 跑、不建 venv——`_venv_dependency_homes` 的 pyvenv.cfg home 扫描
# 覆盖不了它们；而池目录 mtime 只在安装时写入，活跃版本反而最优先被 LRU
# 回收。不登记的话，6h 清扫/紧急清扫会在任务运行中途 rmtree 掉解释器目录，
# 在跑任务当场断火。登记点：`_ensure_interpreter` 解析成功后（ensure_venv 的
# uv venv 窗口、glue、无依赖 python 三处）；注销点：ensure_venv 的 finally、
# run_task spawn 前 killed 检查点早退、run_task 的 finally（幂等 discard）。
# main.py lifespan 通过 maintenance.register_live_pool_paths_provider 接线。
_live_pool_interpreters: dict[str, int] = {}
_live_pool_interpreters_lock = threading.Lock()


def _register_live_pool_interpreter(path: 'str | Path') -> None:
    """登记一个正在被使用的池解释器路径（引用计数 +1，防并发任务间误解除）。"""
    key = str(path)
    with _live_pool_interpreters_lock:
        _live_pool_interpreters[key] = _live_pool_interpreters.get(key, 0) + 1


def _unregister_live_pool_interpreter(path: 'str | Path | None') -> None:
    """解除一次池解释器登记（引用计数 -1，归零删除；None 或未登记路径为无害 no-op）。"""
    if path is None:
        return
    key = str(path)
    with _live_pool_interpreters_lock:
        count = _live_pool_interpreters.get(key, 0)
        if count <= 1:
            _live_pool_interpreters.pop(key, None)
        else:
            _live_pool_interpreters[key] = count - 1


def list_live_pool_interpreter_paths() -> list[str]:
    """maintenance.register_live_pool_paths_provider 的数据源（快照副本）。"""
    with _live_pool_interpreters_lock:
        return sorted(
            path for path, count in _live_pool_interpreters.items() if count > 0
        )


def _get_task_lock(task_id: str) -> asyncio.Lock:
    """E6 (node task-worker.ts maxConcurrentPerTask=1 parity): the per-task
    execution lock — same-task executions queue here instead of racing
    (prepare + venv + run are not safe to run concurrently for one task).

    asyncio.Lock 绑定"第一次 await 它"的事件循环；本套件每个测试都用
    asyncio.run 起独立循环，模块级单例锁会在第二个循环上抛 RuntimeError
    （这正是 _live_executions 注册表用 threading.Lock 的原因）。因此锁字典
    按当前运行循环分桶，循环切换时整体失效重建：生产环境只有一个循环，
    行为不变；测试环境每个循环拿到干净的一组锁。dict 读写全程无 await，
    threading.Lock 保证跨线程安全——与注册表同一加锁模式。

    A-7（P3）：字典此前按 taskId 只增不减——每来一个新任务（executionId 派生
    键）就永久留一把锁，长周期执行器内存无界爬升。现在用 _RecyclableTaskLock：
    释放后空闲 TASK_LOCK_IDLE_RECYCLE_SECONDS 即从字典摘除（node
    task-worker.ts 的 IDLE_RECYCLE_MS=5min 同款常量与「命中即取消回收」语义）；
    二次校验保证绝不摘除在用/已换新的锁。"""
    global _task_locks, _task_locks_loop
    loop = asyncio.get_running_loop()
    with _task_locks_guard:
        if _task_locks_loop is not loop:
            _task_locks = {}
            _task_locks_loop = loop
        lock = _task_locks.get(task_id)
        if lock is None:
            lock = _RecyclableTaskLock(task_id)
            _task_locks[task_id] = lock
        return lock


# A-7：锁空闲回收窗口——与 node task-worker.ts IDLE_RECYCLE_MS (5 * 60_000ms)
# 同值同语义。
TASK_LOCK_IDLE_RECYCLE_SECONDS = 5 * 60


class _RecyclableTaskLock(asyncio.Lock):
    """E6 任务锁 + A-7 空闲回收：release 后空闲满 TASK_LOCK_IDLE_RECYCLE_SECONDS
    即把自己从 _task_locks 摘除；再次 acquire 取消待执行的回收（node
    TaskWorkerManager.getWorker「任何命中都视为活动」的同款语义）。"""

    __slots__ = ('_task_id', '_recycle_handle')

    def __init__(self, task_id: str):
        super().__init__()
        self._task_id = task_id
        self._recycle_handle: asyncio.TimerHandle | None = None

    async def acquire(self) -> None:  # type: ignore[override]
        self._cancel_recycle()
        return await super().acquire()

    def release(self) -> None:
        super().release()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # pragma: no cover - 持锁者必在循环上，纯防御
            return
        self._cancel_recycle()
        self._recycle_handle = loop.call_later(
            TASK_LOCK_IDLE_RECYCLE_SECONDS, self._recycle_if_idle
        )

    def _cancel_recycle(self) -> None:
        if self._recycle_handle is not None:
            self._recycle_handle.cancel()
            self._recycle_handle = None

    def _recycle_if_idle(self) -> None:
        self._recycle_handle = None
        # 双保险：只摘「仍然是这一把、且未被持有」的锁——绝不触碰在用锁，
        # 也绝不误删同 taskId 重建的新锁。
        if self.locked():
            return
        with _task_locks_guard:
            if _task_locks.get(self._task_id) is self:
                _task_locks.pop(self._task_id, None)


_task_locks: dict[str, asyncio.Lock] = {}
_task_locks_loop = None
_task_locks_guard = threading.Lock()


# ---------------------------------------------------------------------------
# python_task_multiversion（WS4）：版本 / zip 渠道的模块级常量与纯函数。
#
# 全部放在模块级（而非 run_task 内联）有两个理由：一是可被 pytest 直接断言，
# 二是 `runtimeVersion` 是**任务提供的字符串**，它要进 uv argv 与目录名，必须
# 有且只有一处过白（NFR-03 防注入）。
# ---------------------------------------------------------------------------

# CONTRACT.md §1.1：主.次版本，无补丁号（D1）。补丁号（"3.7.9"）在本平台不是
# 合法声明值——匹配语义是前缀匹配，声明粒度就是主.次。
RUNTIME_VERSION_PATTERN = re.compile(r'^\d+\.\d+$')

# 第十一轮审计 R6（P0/P1）：task.id（以及空 id 时的 executionId 回退值）会拼进
# `.venvs/<key>` 与 per-task 锁键。task.id 只允许安全 slug——生产 uuid 全通过，
# 既有直连/测试 slug（task-a / t1 / task-timeout / t- / x / probe-task）全通过；
# 点号、路径分隔符、盘符、NUL、空白、`.`/`..` 一律拒绝。executionId 回退值沿用
# 请求协议闸的字符集（允许点号，保持既有语义）——复用 artifacts.py 的
# `SAFE_EXECUTION_ID_RE`（与 generated/protocol_schemas.py 的 pattern 同字面），
# 不再各写一份正则。
TASK_KEY_PATTERN = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$')


def normalize_key_for_win32(key: str) -> str:
    """RT-03：路径键在 Windows（及 macOS 默认大小写不敏感卷）上的比较键。

    Windows 对路径分量裁掉尾随点/空格且大小写不敏感；macOS 默认 APFS 同样
    大小写不敏感 ⇒ ``abc`` / ``ABC`` / ``abc.`` 会指向同一个
    ``<work_dir>/<id>`` 或 ``.venvs/<id>``。**只用于并发领取判重**：不改写
    真正的目录名，也不收紧白名单正则（``SAFE_EXECUTION_ID_RE`` 仍与
    protocol.json 的 executionId pattern 逐字符一致）。与 node
    ``normalizePathKeyForWin32`` 同判据（单段键，无需分隔符归一）。
    """
    return key.rstrip('. ').lower()


class UnsafeTaskKeyError(ValueError):
    """task.id / executionId 不能安全用作 `.venvs/<key>` 目录名。"""

# AC-03a / NFR-04：zip 下载体积上限（与 admin 上传侧 200MB 限制同值，CON-03）
# 已收口为 Settings.package_download_max_bytes（env PACKAGE_DOWNLOAD_MAX_BYTES
# 与 node executor 同名同源；默认 200MB 不变，无效值回落默认并 warn——解析
# 与钳制规则见 config.py 该字段注释）。_download_package 按次读取 settings，
# 测试注入面从模块常量 monkeypatch 迁移为 settings 属性 monkeypatch
# （与 test_pkg_cache.py 对 pkg_cache_max_bytes 的注入同款）。
# NFR-09：下载/解压属任务准备阶段。整体超时预算独立于任务超时（任务超时在
# 运行阶段才生效，准备阶段不能不受控挂起）。
# NETOPT-6③：这个数字的**真实语义是整个下载流的总预算**（asyncio.timeout 包住
# 建连 + 响应头 + 全部 chunk）。它同时以同值透传给 httpx 作单次操作超时
# （连接/相邻 chunk 间隔）——httpx 的 read 超时只管"两滴之间的间隔"，慢滴
# 服务器可以每滴都踩线送达而整体拖到任意久，总预算兜底的就是这种流。
ZIP_DOWNLOAD_TIMEOUT_SECONDS = 120.0

# D4/AC-04c：包内 requirements.txt 的解析上限。超限即拒（而不是截断）——
# 一个 8MB 的 requirements.txt 只可能是恶意/损坏输入，截断会静默改变依赖集。
ZIP_REQUIREMENTS_MAX_BYTES = 1024 * 1024

# requirements.txt 里"不是包名"的行前缀：pip 选项（-r/-e/--index-url/--hash…）。
# 与 `_validate_requirements` 同一条纪律——`-` 开头的行会被 uv 当**选项**解析，
# 是索引劫持向量，因此绝不透传给 uv。
_REQUIREMENTS_OPTION_PREFIXES = ('-', '--')


def _is_interpreter_unavailable(exc: BaseException) -> bool:
    """异常是否表示"解释器取不到"。

    WS3 的 `InterpreterUnavailable` 是唯一权威判据；同时按消息兜底匹配 uv 的
    原文——模块形态在集成期可能有出入，但"拿不到解释器"这件事必须归类正确，
    不能因为异常类型漂移就退化成 unknown。"""
    if _interpreters is not None:
        exc_type = getattr(_interpreters, 'InterpreterUnavailable', None)
        if isinstance(exc_type, type) and isinstance(exc, exc_type):
            return True
    return _refine_failure_reason(str(exc)) == 'interpreter_unavailable'


def _package_requirements_path(work_dir: Path) -> Path | None:
    """定位解压后的包内 requirements.txt（大小写不敏感，取首个匹配）。

    Windows 上 `Requirements.txt` 是合法文件名而 Linux 上不是；两侧都接受可以
    让同一个 zip 在任何执行器宿主上行为一致。"""
    try:
        for entry in work_dir.iterdir():
            if entry.is_file() and entry.name.lower() == 'requirements.txt':
                return entry
    except OSError as exc:
        logger.warning('Cannot scan %s for requirements.txt: %s', work_dir, exc)
    return None


def _parse_requirements_file(text: str) -> list[str]:
    """把 requirements.txt 文本解析为需求规格列表（去噪，不做语义解析）。

    只做三件事：去注释（`#`，含行内）、去空白、丢弃 pip **选项行**与其它
    不可解析的结构（`[extras]` 段头、裸 URL/路径）。刻意**不**实现
    `-r other.txt` 的递归展开：那会让包内文本决定执行器去读哪个文件，是
    不必要的攻击面；跳过并记日志即可（与 `_validate_requirements` 拒绝选项
    行同一条纪律，只是包内文件是数据而非任务参数，静默跳过更合适）。

    NETOPT-6⑤：切行方式与 executor-node `parsePackageRequirements` 逐字同形——
    统一按 `\\r?\\n` 切 + 剥 UTF-8 BOM。此前 `str.splitlines()` 还会切
    U+2028/U+2029/\\x0b/\\x0c 等，node 侧不会，同一个包在两个执行器上会
    解析出不同的依赖集；读取侧用 utf-8（非 utf-8-sig），带 BOM 的文件首行
    会变成 '\\ufeffrequests' 而静默丢失该依赖。
    """
    specs: list[str] = []
    if text.startswith('\ufeff'):
        text = text[1:]
    for raw_line in re.split(r'\r?\n', text):
        line = raw_line.split('#', 1)[0].strip()
        if not line:
            continue
        if line.startswith(_REQUIREMENTS_OPTION_PREFIXES):
            logger.info('Skipping option line in package requirements.txt: %r', line)
            continue
        if line.startswith('[') and line.endswith(']'):
            continue  # pip 的 [global]/[install] 配置段头
        if line.startswith(('http://', 'https://', 'file://', '/', '.', '~')):
            logger.info('Skipping non-spec line in package requirements.txt: %r', line)
            continue
        specs.append(line)
    return specs


def _read_package_requirements(work_dir: Path) -> list[str]:
    """读取包内 requirements.txt（不存在/超限/不可读 → 空列表 + 日志）。

    超限**不**解析：宁可按"无包内依赖"处理并留下明确日志，也不截断后安装一个
    被悄悄改过的依赖集。"""
    path = _package_requirements_path(work_dir)
    if path is None:
        return []
    try:
        if path.stat().st_size > ZIP_REQUIREMENTS_MAX_BYTES:
            logger.warning(
                'Package requirements.txt %s exceeds %d bytes — ignored '
                '(install the dependencies via the task-level requirements instead)',
                path, ZIP_REQUIREMENTS_MAX_BYTES,
            )
            return []
        return _parse_requirements_file(path.read_text(encoding='utf-8', errors='replace'))
    except OSError as exc:
        logger.warning('Failed to read package requirements.txt %s: %s', path, exc)
        return []


def _requirement_key(spec: str) -> str:
    """同一包名的归一化键（D4 的"同名覆盖"判定用）。

    取包名（去掉 extras/环境标记/版本约束）并按 **PEP 503** 归一：小写 + 把
    `-`/`_`/`.` 的连续串折叠成单个 `-`。于是 `Requests>=2`、
    `requests[socks]==2.31`、`requests ; python_version<'3.8'`、`zope.interface`
    与 `zope-interface` 都被视为同一个包——任务级条目据此覆盖包内条目。
    解析不出来时返回整串，保证不同条目永远不会因为解析失败而被误判成同名。"""
    head = re.split(r'[<>=!~;\[\s@]', spec.strip(), maxsplit=1)[0].strip()
    if not head:
        return spec.strip()
    return re.sub(r'[-_.]+', '-', head).lower()


def merge_requirements(package_reqs: list[str], task_reqs: list[str]) -> list[str]:
    """D4：包内 requirements.txt ∪ 任务级 requirements，**任务级同名覆盖**。

    规则（AC-04a/b/c）：
      * 同名条目任务级胜出——uv 不会同时看到两个版本的约束；
      * 其余条目取并集，顺序稳定：先包内（保持文件顺序），再任务级的新增项；
      * 输入顺序即输出顺序，同一输入永远产出同一结果（可重复执行）。

    与 `manifest.merge_task_with_manifest` 的 `dict.fromkeys` 先例同源：字典
    保序去重，只是这里多了一层"按包名覆盖"的语义。
    """
    merged: dict[str, str] = {}
    for spec in package_reqs or []:
        if isinstance(spec, str) and spec.strip():
            merged[_requirement_key(spec)] = spec.strip()
    # 任务级后写入 = 同名覆盖（dict 保序：覆盖不改动首次插入的位置，
    # 于是"包内顺序优先、任务级新增项追加"的稳定性自然成立）。
    for spec in task_reqs or []:
        if isinstance(spec, str) and spec.strip():
            merged[_requirement_key(spec)] = spec.strip()
    return list(merged.values())


# P3-13（执行器服务审计，2026-10-26）：回调 `result` 字段的 4KB 预钳——
# 镜像 executor-node routes/execute.ts 的 clampCallbackResult / CALLBACK_RESULT_MAX_BYTES。
#
# admin 侧 CallbackItemDto 用 IsBoundedJsonObjectConstraint 校验 result——
# `len(json.dumps(value).encode('utf-8')) > 4096` 即**整条**回调被拒
# （BatchTaskDto 的数组语义：一条非法整批 400），同批 ≤100 条其它执行的
# 真实终态陪葬，随后落盘重发 150 轮全败 → 死信。触发场景：解释器池版本
# 积累很多时，`pool.versions` 列表撑爆 4KB。
#
# 裁剪策略与 node 逐语义同形：保**最新**的版本（调度最可能派发的是新池；
# _pool_summary 按探测顺序返回，这里从尾部保留），从头部丢弃，直到字节
# 预算满足；留下 `truncated_from`=原始条数标记让 admin/运维知道清单不完整。
# detail 文案超预算时同样截断。序列化按 UTF-8 字节计（与 admin jsonBytes
# 同口径）。
CALLBACK_RESULT_MAX_BYTES = 4096


def _clamp_interpreter_result(result: dict) -> dict:
    """把解释器失败快照钳进 admin 的 4KB result 预算（超出时原地裁剪）。"""
    try:
        serialized = json.dumps(result, ensure_ascii=False)
    except (TypeError, ValueError):
        # 不可序列化（理论不可达）：退化为空对象，绝不因观测面炸掉任务收尾。
        return {}
    if len(serialized.encode('utf-8')) <= CALLBACK_RESULT_MAX_BYTES:
        return result
    try:
        cloned = json.loads(serialized)
    except ValueError:  # pragma: no cover - dumps/loads 往返不可达
        return {}
    interpreter = cloned.get('interpreter')
    if isinstance(interpreter, dict) and isinstance(interpreter.get('pool'), dict):
        pool = interpreter['pool']
        versions = pool.get('versions')
        if isinstance(versions, list):
            kept = list(versions)
            while len(kept) > 1:
                pool['versions'] = kept
                pool['versions_truncated_from'] = len(versions)
                probe = json.dumps(cloned, ensure_ascii=False)
                if len(probe.encode('utf-8')) <= CALLBACK_RESULT_MAX_BYTES:
                    break
                kept = kept[1:]  # 从头部丢，保尾部（最新）
            pool['versions'] = kept
    if len(json.dumps(cloned, ensure_ascii=False).encode('utf-8')) > CALLBACK_RESULT_MAX_BYTES \
            and isinstance(cloned.get('interpreter'), dict):
        detail = cloned['interpreter'].get('detail')
        if isinstance(detail, str) and len(detail) > 200:
            cloned['interpreter']['detail'] = (
                f'{detail[:200]}…[detail truncated for 4KB callback result budget]'
            )
    return cloned


def _interpreter_failure_result(
    runtime_version: str,
    exc: BaseException,
    pool: dict,
    started_at: float,
    execution_id: str,
) -> dict:
    """解释器获取失败的统一失败结果（AC-12a 的消息模板 + 结构化留痕）。

    消息模板包含三件事，缺一件运维就得来回猜：请求的版本、失败原因、
    以及**候选执行器/已缓存版本**（"该派到哪台机器上"是调度侧的直接输入）。

    `result.interpreter` **不**放在回调载荷顶层：admin 的 CallbackItemDto 有
    白名单，未知顶层键会被静默剥离（不是 400，是"结果悄悄丢了"）；`result`
    是载荷里唯一被 admin 接受的结构化通道（task.service 把它并入执行记录）。
    """
    logger.error('Interpreter %s unavailable for %s: %s', runtime_version, execution_id, exc)
    return {
        'success': False,
        'logs': '',
        'exitCode': None,
        'errorMessage': _truncate_error_message(
            f'解释器 {runtime_version} 无法获取（缓存缺失 + 下载失败：'
            f'{_decode_interpreter_failure(exc)}）；候选执行器: '
            f'{settings.app_name}[已缓存: {", ".join(pool["versions"]) or "无"}]'
        ),
        'durationMs': int((time.monotonic() - started_at) * 1000),
        # P3-13：result 是 admin 唯一接受的结构化通道，但 IsBoundedJsonObject
        # 4KB 上限会让超限的整条回调被拒（整批陪葬）——发送前预钳。
        'result': _clamp_interpreter_result({
            'interpreter': {
                'requested': runtime_version,
                'resolved': None,
                'reason': str(getattr(exc, 'reason', '') or 'unavailable'),
                'detail': str(getattr(exc, 'detail', '') or str(exc)),
                'pool': pool,
            }
        }),
    }


def _host_is_restricted(host: str) -> bool:
    """主机名是否指向 loopback / 私网 / link-local / 未指定地址。

    **R2-1/P5（纯搬家）**：判定实现已抽到 `network_policy.py`（**stdlib-only**），
    本函数改为转发。理由：P5 的「真三向检查」守卫要**真跑** python 侧，
    而本模块顶层 import httpx / fastapi / pydantic ⇒ 独立进程 import 不了
    （pip install 会把零依赖守卫变成重任务）。抽出后守卫用**裸 `python3`** 即可。

    ⚠️ 行为**逐字节不变**（已用 26 个 host 与原实现对拍，0 差异）——
    搬迁**不是**修 bug；`network_policy.py` 里有两处**有意**的细节：
      · `classify_restricted_address` 与运行时判定对 IPv4-mapped 形态的结论
        **故意不同**（node 侧拒 / python 现状放行）—— 那是**契约的洞**，
        已登记在 P5 报告，不在本模块悄悄修掉；
      · `_restricted_ip_bool` 保持原实现的 `ipaddress` 属性判定（含
        `not is_global` 兜底与 CGNAT 覆盖）。

    语义细节（不变）：真实 DNS 解析（node 侧只做字符串判定；admin 侧
    `assertSafeGitRepoUrl` 走 `lookup(host,{all:true})`）。解析失败 ⇒
    **fail-closed**（无法证明安全就不 clone）。
    """
    return network_policy.host_is_restricted(host)


def _serialize_param_value(v: Any) -> str:
    """A-11R：params→env 逐键序列化——字符串**裸值**，非字符串 JSON。

    A-11（2026-10-02）统一改成 json.dumps(v)，修掉了 str(v) 与 node String(v)
    对布尔/空值/容器的字节漂移（真缺口，保留），但把**字符串也加了引号**。
    中台 ParamsEditor 的契约是字符串键值对（Record<string, string>），于是所有
    经中台配的参数都多一对首尾双引号，按官方文档裸读的存量脚本
    （`int(os.environ["AUTOFLOW_LIMIT"])`）直接 ValueError。生产实证：
    tk-ship-notify 静默停摆 12 天。

    现在：字符串原样返回；其余类型走 js_json_dumps——它与 node 的
    JSON.stringify **逐字节一致**（含浮点指数排版与 JS 整数键排序，A-11 自称的
    "两端字节一致" 此前并未做到：1e-7 这端给 "1e-07"、node 给 "1e-7"）。

    契约向量：packages/contract-fixtures/contract.json 的
    executorEnvSerializationV2 段；node 侧对等实现 apps/executor-node/src/param-env.ts。"""
    if isinstance(v, str):
        return v
    return js_json_dumps(v)


# P2-2（2026-10-26 执行器域审计）：params 逐键通道的**键名闸**。
#
# params 注入形态是 `AUTOFLOW_<KEY 大写>`，键名**直接成为子进程环境变量名**：
# 含 `=` 的键（`A=B` → `AUTOFLOW_A=B`）会坏掉 env 块（node 侧 spawn 构造 env
# 直接抛错——secrets 向量 illegal-equals 自证同形；python dict 虽不校验 env 名，
# 子进程拿到的名字已无法被 shell/脚本按常规方式引用）；短横线在 shell 引用
# （`$AUTOFLOW_MY-KEY`）里必然错位；unicode 键在 Windows env 块不保证可移植。
# 单一事实源：packages/executor-protocol/protocol.json 顶层 `params` 段
# （keyPattern `^[A-Za-z0-9_]{1,64}$`、onInvalidKey skip-and-warn）——与
# secrets 键名规则（`^[A-Za-z_][A-Za-z0-9_]*$`，secret_env.py）的两点刻意差异：
# ① 无首字符限制（AUTOFLOW_ 前缀保证 env 名首字符合法，数字开头的原始键
# 1ST_RETRY 不构成风险）；② 长度 ≤64（含前缀后仍有界）。**不挂保留名/前缀
# 拒绝**：params 走 AUTOFLOW_ 命名空间，用户参数触碰不到平台变量（同名参数
# 被平台键按注入顺序覆盖是既有语义，非漏洞）。
#
# 三端同款规则（常量注释互指）：admin 源头主闸
# apps/admin-api/src/modules/executor/dispatch-params-keys.util.ts
# （派发时已 skip 坏键并 warn 带 taskId/executionId）；node 防御纵深
# apps/executor-node/src/param-env.ts isInjectableParamEnvKey（注入循环同款
# skip+warn）；本函数是 python 侧对等兜底——admin/node 校验过也照拦，
# 执行器不能假设上游一定校验过（与 secret_env.py 头注同一立场）。
#
# 向量断言：tests/test_executor_protocol_contract.py 的 params 段（对真实
# 实现逐条断言 protocol.json params.vectors）。
_PARAM_KEY_RE = re.compile(r'^[A-Za-z0-9_]{1,64}$')


def _is_injectable_param_key(key: str) -> bool:
    """该 params 键能否经 `AUTOFLOW_<KEY 大写>` 通道注入子进程 env。

    用 `fullmatch` 而不是 `match`：Python 的 `$` 会在**末尾换行之前**匹配，
    `"LIMIT\n"` 因此能通过 `^[A-Za-z0-9_]{1,64}$`；而 node 的 JS `$` 不会
    （无 `m` 标志时只匹配真末尾）。同一载荷两端判定相反是比"都拒绝"更坏的
    分叉（EXEC-07 残差 3）——统一按更严格的 fullmatch 判。
    """
    return bool(isinstance(key, str) and _PARAM_KEY_RE.fullmatch(key))


# EXEC-07（P3，2026-10-29 执行器域审计）：params 键名**折叠冲突**的判定与文案。
#
# ## 缺陷形态（与 node 侧 param-env.ts 头注同一份描述，两端必须同判）
#
# 键名闸 `_PARAM_KEY_RE` 是**大小写敏感**的，而注入口径
# `env[f'AUTOFLOW_{k.upper()}']` 把它们**折叠**成同一个 env 名。于是
#
#     params {"limit":1, "LIMIT":2}  →  两个键都通过校验
#                                    →  都注入 AUTOFLOW_LIMIT
#                                    →  后者**静默覆盖**前者，零 warn
#
# 任务读到非预期参数，症状是「控制台参数明明配着、脚本里值不对」——比 400
# 难查得多（与 A-11 的引号回归同属「跑得下去但跑错」族）。故在**参数校验
# 阶段**（accept_execution）fail-closed 拒绝：两个键都合法时「保留哪个」纯属
# 猜测，猜错即静默错参；拒绝则一次说清。
#
# ## 与「坏键名 skip-and-warn」的分工（别把两者混成一条规则）
#
# 非法键名（`A=B` / `MY-KEY` / 空 / 超长 / unicode）语义是 **skip-and-warn**：
# 一个手滑键不该让整份合法配置跑不起来。折叠冲突不同：两个键都**合法**，
# 没有「跳过坏键、保留好键」可用，且被覆盖的那个用户以为生效了 → 400。
#
# ## 判定口径（协议向量：packages/executor-protocol/protocol.json 的
#    `params.keyUniqueness`，两端对同一份向量断言，含逐字节文案）
#
# ① 按**最终 env 名**（含统一前缀）判定；② 只分析**可注入键**（否则
# `{"A=B":1,"a=b":2}` 这两个根本不会注入的键会被误判成冲突）；③ 折叠后
# **不冲突**的大小写不同键照旧允许；④ 输出顺序确定（组按 env 名升序、组内
# 按码位序）——node 侧对等实现 `findParamEnvKeyCollisions` /
# `describeParamEnvKeyCollisions`，文案逐字节相等（可注入键已由键名闸限定为
# ASCII，故 python 的码位序与 JS 的 UTF-16 码元序同结果）。
_PARAM_KEY_COLLISION_REASON = 'param_key_case_collision'


def _param_env_key_collisions(
    params: Optional[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """找出 params 里「转大写后同名」的键组（空列表 = 无冲突，可安全注入）。"""
    if not isinstance(params, dict):
        return []
    grouped: Dict[str, List[str]] = {}
    for key in params.keys():
        # 非法键本就 skip-and-warn、绝不写进 env —— 不参与冲突分析（口径②）。
        if not _is_injectable_param_key(key):
            continue
        grouped.setdefault(f'AUTOFLOW_{key.upper()}', []).append(key)
    collisions: List[Dict[str, Any]] = []
    for env_key in sorted(grouped):
        keys = sorted(grouped[env_key])
        if len(keys) > 1:
            collisions.append({'envKey': env_key, 'keys': keys})
    return collisions


def _describe_param_env_key_collisions(collisions: List[Dict[str, Any]]) -> str:
    """折叠冲突的**可读错误文案**（400 的 detail）——与 node 侧逐字节一致。

    必须点名：原因码（日志/告警可检索）、注入后的 env 名、冲突的原始键
    （只说「有冲突」运维不知道该删哪个）。"""
    detail = '；'.join(
        f"{c['envKey']} ← {', '.join(c['keys'])}" for c in collisions
    )
    return (
        f'params 键名折叠冲突（reason={_PARAM_KEY_COLLISION_REASON}）：{detail}。'
        '这些键转大写后注入同一个环境变量，后写入的会静默覆盖先写入的'
        '（任务将读到非预期参数）——请只保留一个键；'
        '折叠后不冲突的大小写不同键不受影响。'
    )


def _serialize_params_json(params: Optional[Dict[str, Any]]) -> Optional[str]:
    """A-11R ②：类型化通道——整个 params 一份紧凑 JSON（与 node 同形）。

    逐键通道的值恒为字符串，原理上**无法区分**「用户填了字符串 "true"」与
    「用户传了布尔 true」。需要精确类型的消费方（SDK 的 from_env/fromEnv）
    读这条通道做类型还原。

    空 dict / 空值返回 None（不注入）：注入 `{}` 只会让消费方多一个要特判的
    形态，缺席比空值更清楚——与 node 侧 serializeParamsJson 同判据。
    """
    if not params:
        return None
    return js_json_dumps(params)



# A-5（P2）：prepare 阶段（git clone / zip 下载 / 解压 / uv venv / pip）此前对
# kill 完全不感知——kill 端点只置 entry.cancelled，各阶段跑完才收敛（最长
# ~10min）。_PrepareCancelled 是各检查点发现取消后的内部中断信号。
class _PrepareCancelled(Exception):
    """kill 已在 prepare 阶段下达（entry.cancelled）——检查点抛出以中断收敛。"""


def _prepare_cancelled(entry: Optional['_LiveExecution']) -> bool:
    """A-5 检查点判据：kill 已下达且尚未 spawn（proc 为 None）。"""
    return entry is not None and entry.cancelled and entry.proc is None


def _killed_prepare_result(started_at: float) -> dict:
    """A-5：prepare 检查点命中取消后的返回值——与 run_task 既有 spawn 前
    killed 早退同形。kill 端点（proc is None 分支）已推送 killed 回调并摘除
    注册表，_run_and_callback 据 killed_callback_pushed 跳过二次回调；这里
    只负责静默收敛、释放槽位。"""
    return {
        'success': False,
        'logs': '',
        'exitCode': None,
        'errorMessage': '已按中台请求终止该执行',
        'durationMs': int((time.monotonic() - started_at) * 1000),
    }


def _package_url_host_denied(host: str) -> bool:
    """packageUrl **地址闸**的单一判据（首跳闸与逐跳重定向复检共用）。

    Round6-P2-B（跨端一致性 P2）：重定向复检此前只调 ``_host_is_restricted``，
    完全不看 ``EXECUTOR_ALLOW_PRIVATE_NETWORK``——而 node 侧每一跳重入
    ``downloadFile`` 时 ``assertSafeHttpUrl`` 都读同一个全局开关
    （``lib/ssrf-guard.ts`` 的 ``const allow = options.allowPrivateNetwork ===
    true || config.allowPrivateNetwork === true; if (allow) return;``）。后果是
    「同主机 302 到另一个内网地址」这一内网拓扑在 node 上成功、在 python 上
    必然失败——正是本轮审计要消掉的分叉。

    判据与 ``_assert_safe_package_url`` 的既有裁定**同源**（SEC-NEW-2 ADR，
    与同文件 gitRepo 守卫逐条对齐）。⚠️ 放行表已在 R62 按 ADR-032 改为契约口径：

      * 开关关闭（默认）→ loopback / RFC1918 / link-local / 未指定地址全拒；
      * 开关开启 → **只**放行 ``privateIPv4``（契约 ``networkPolicy.switch.semantics``）；
        ``linkLocal``（含云元数据 ``169.254.169.254`` / ``fd00:ec2::254``）/
        ``cgnat`` / ``unspecified`` / ``multicast`` / ``reserved`` 一律仍拒
        —— 与 admin ``assertSafeExecutorUrl``、node ``categoryAllowed`` 同构；
      * loopback **不随开关放行**（git-face 同款裁定：执行器打自己的回环没有
        合法拓扑，只保留绕过成本）——``category_allowed`` 天然覆盖这一条；
      * 恒拒表（契约 ``metadataAddresses``）**先于开关**：任何姿态任何开关都 DENY。

    ✅ R67（ADR-032 Step 4/5）收口核对：三端逐类**已一致** —— node 下载面
    ``lib/ssrf-guard.ts`` 在 R63 把 ``if (allow) return;`` 换成
    ``categoryAllowed(category, allow)``（字面量与 DNS 两处），admin 的 webhook 与
    执行器两个入口在 R66 收成 ``public || (开关 && private-lan)``。⇒ 「python 更严」
    这一分歧**已消解**，不再是待登记项。

    R59-W4（2026-11-05，ADR-029 落地补口）：元数据地址**恒拒**，判定**先于开关**。
    此前本函数的开关档是「非 loopback 的受限地址一律放行」⇒ 契约
    ``networkPolicy.metadataAddresses`` 的两个成员（阿里云 ``100.100.100.200`` /
    Oracle ``192.0.0.192``）在 ``EXECUTOR_ALLOW_PRIVATE_NETWORK=true`` 时被判**放行**，
    与契约 $comment ①「任何 posture × 任何开关状态都 DENY」直接冲突（R07 的同一
    缺陷形态：闸门按「是否受限」分组，而元数据需要按「是否命中恒拒表」分组）。
    判据来源是契约生成物 ``generated/protocol_metadata_addresses.py``（三端同读）；
    主机名形态按契约 ``resolution.mode`` 解析后逐地址查表（见
    ``network_policy.host_denied_under_policy``）。
    """
    # R67（ADR-032 Step 5）：灰度阀已回收 —— 只剩这一档（契约口径）。
    # 回滚手段是 `git revert` / 回退镜像，不再提供「运行期第二姿态」：
    # 一个没人测的灰分支只会把「三端两种承诺」重新装回去（见
    # `tests/test_switch_posture_flag_retired.py` 的处置记录）。
    allow_private = bool(getattr(settings, 'allow_private_network', False))
    return network_policy.host_denied_under_policy(host, allow_private)


def _url_origin_for_log(url: str) -> str:
    """日志用：只保留 scheme://host[:port]，丢掉路径与查询串（可能含签名）。"""
    try:
        p = urlparse(url)
        return f'{p.scheme}://{p.netloc}'
    except Exception:  # noqa: BLE001
        return '<unparsable>'


def _assert_safe_package_url(url: str) -> str:
    """packageUrl 的 SSRF 闸（fail-closed），返回规范化后的 URL。

    `allow_private_network` 语义与同文件 gitRepo 守卫**逐条对齐**（SEC-NEW-2
    ADR）：
      * 默认 False —— 私网/loopback/link-local 一律拒绝；
      * True —— 放行 RFC1918 私网（内网自建文件服务是文档化拓扑）；
      * loopback **不随开关放行**（git-face 同款裁定：执行器打自己的回环没有
        合法拓扑，只保留绕过成本）。
    """
    if not isinstance(url, str) or not url.strip():
        raise HTTPException(status_code=400, detail='application_zip 任务必须提供 packageUrl')
    candidate = url.strip()
    try:
        parsed = urlsplit(candidate)
        hostname = parsed.hostname
        # 访问 .port 顺带拒绝畸形端口（与 config.validate_pypi_registry_url 同法）。
        parsed.port
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f'无效的 packageUrl：{url}') from exc
    if parsed.scheme not in ('http', 'https') or not parsed.netloc or not hostname:
        raise HTTPException(
            status_code=400,
            detail=f'不允许的 packageUrl 协议（仅允许 http/https）：{url}',
        )
    if parsed.username is not None or parsed.password is not None:
        # 凭据不进 argv/日志/URL 记录，且 admin 侧生成的 packageUrl 从不带凭据。
        raise HTTPException(
            status_code=400,
            detail='packageUrl 不得内嵌用户凭据（userinfo）',
        )

    if _package_url_host_denied(hostname):
        raise HTTPException(
            status_code=400,
            detail=f'packageUrl 指向受限网络地址：{hostname}',
        )
    return candidate


# R67（ADR-032 Step 5）删除点：`_host_is_loopback` 曾是「开关开启时唯一的例外」
# （loopback 不放行）。灰度阀回收后，该例外由契约本身表达 ——
# `network_policy.category_allowed` 只放行 privateIPv4，loopback 天然恒拒 ——
# 留着它就是**第二份 loopback 判据**（安全模块里最不该有的东西：一份没人调用的
# 判定，会被下一个读者误认为仍在生效）。契约依据：`networkPolicy` 的
# `loopback.allowedUnderPrivateNetwork = false` 与 `switch.$comment` 的
# 「loopback 在任何开关状态下都拒」。


# Round6-P3-1（八域审计第 6 轮，执行器域 P3）：gitRepo 的**主机名形状解析**。
#
# 这里只做形状解析（把三种合法 git 形态里的主机名取出来），**判定**一律交给
# 上面那份共享闸 `_package_url_host_denied`。此前 gitRepo 自己维护了一份裸正则
# （`private_ip_pattern` / `loopback_pattern`），于是 169.254.169.254（云元数据）、
# [::1]、0.0.0.0、100.64.0.0/10 全部放行——而同一个风险在 packageUrl 通道上早已
# 被拦。两套判定对同一类地址给相反结论，正是本轮要消掉的分叉：一个 SSRF 目标
# 不该因为「从哪个字段进来」而得到不同裁定。
#
# 三种形态与 admin-api `assertSafeGitRepoUrl`（common/utils/safe-http.util.ts）的
# git 形态解析逐条对齐：`https?://host/...`、`ssh://[user@]host[:port]/...`，
# 以及 scp-like `git@host:path`。scp-like 必须独立正则：它没有 `//` 段，
# urlsplit 给不出 hostname（hostname 为 None），交给闸门只会得到「空主机名」。
_GIT_REPO_SCP_RE = re.compile(r'^[A-Za-z0-9._-]+@([A-Za-z0-9.\-]+):')


def _git_repo_host(raw: str, parsed: SplitResult | None = None) -> str:
    """从 gitRepo 的三种合法形态里取出主机名（空串 = 取不到，调用方按无效拒绝）。"""
    if parsed is not None and parsed.hostname:
        return parsed.hostname
    match = _GIT_REPO_SCP_RE.match(raw or '')
    return match.group(1) if match else ''


# R2-1（T3-P0 / D3）：gitRepo 的**六道闸**抽成独立可复用函数，供 accept 路径与
# prepare 路径共用同一份实现（抽取前：prepare 内联六道闸，accept 路径零校验）。
#
# 为什么抽出来（而不是在 accept 里复制粘贴一份）：
#   * 抽取后 **accept 与 prepare 跑同一份代码** ⇒ 两侧判据不可能分叉；
#   * 六道闸的顺序与文案就是契约本身（node 侧 execute.ts:607-673 逐条对位），
#     一旦复制成两份，改一处忘另一处就是新的漂移。
#
# 六道闸（与 node `routes/execute.ts` 的 `acceptExecution` gitRepo 段逐条对位）：
#   ① 协议闸：只允许 http(s) / git@ / ssh://（`file://` 等一律拒）；
#   ② URL 解析闸：畸形端口/形态 → 无效 URL；
#   ③ userinfo 闸：http(s) 拒绝内嵌凭据（`https://u:p@host`）；
#   ④ ssh password 闸：ssh:// 拒绝密码（裸用户名 `ssh://git@host` 放行）；
#   ⑤ SSRF 地址闸：复用 `_package_url_host_denied`（真实 DNS 解析，fail-closed）；
#   ⑥ ref 闸：拒绝 `-` 开头的选项形态（`git checkout -b` 会被 git 当旗标解析）。
#
# **失败语义**：抛 `HTTPException(400)`。accept 路径会把它转成同步 400 响应
# （node 同款）；pull 路径的调用方会转成 failed 回调（node pull.ts:474-500 同款）。
def _task_has_git_repo(task: Any) -> bool:
    """该任务是否走 **git 渠道**（文档优先级 git > glue > application_zip）。

    用途：accept 期 `packageUrl` 的 host 闸只判「会真的被用来下载」的形态 ——
    带 `gitRepo` 的任务其 `packageUrl` **被忽略**（`run_task` 的渠道判定同源：
    `if is_zip_channel and (git_repo or glue_source): is_zip_channel = False`），
    故不该因为一个用不到的字段把它 400。node 侧 `7985d945` 同口径。

    别名与 `_validate_git_repo_task` 逐字一致（`gitRepo` / `git_repo`）——
    两处若漂移，会出现「这个函数说不走 git、闸门却按 git 判」的分叉。
    """
    if not isinstance(task, dict):
        return False
    return bool(task.get('gitRepo') or task.get('git_repo'))


def _zip_channel_enabled(task: Any) -> bool:
    """该任务是否**真的**走 zip 整包渠道（`packageUrl` 会被用来下载）。

    **优先级 git > glue > application_zip**（DESIGN.md §2.6 的存量推导优先级）——
    本函数是这条优先级的**唯一事实源**（R74）：accept 期的 packageUrl 闸与
    prepare 期的下载前闸都必须按它判断，否则两期结论会分叉。

    判定逐条（**ADR-035 裁决后与 admin / 契约逐字对齐**）：

    1. `codeSource == 'application_zip'` ⇒ zip（写面校验过的**显式信号**）；
    2. 无 `codeSource` 但 `applicationId` 非空 ⇒ zip
       （契约 `docs/design/python-task-upload-and-multiversion/CONTRACT.md:355`
       与 `:430` 两处都写这个口径；存量回填优先级 `:245` 也是
       「`applicationId NOT NULL → application_zip`」）；
    3. 命中更高优先级的代码来源（`gitRepo` / `glueSource`）⇒ **不是** zip
       （写面互斥本应保证不可达；真出现则按文档优先级让位，并留 ERROR 日志）。

    ## R76 / ADR-035：为什么去掉旧的 `packageUrl` 条件

    改前第 2 条是「无 `codeSource` **且** `applicationId` **且** `packageUrl`」，
    比契约 / admin 多一个 `packageUrl` 条件 ⇒ 对「无 `codeSource` + 有
    `applicationId` + **无** `packageUrl`」的**歧义行**两端结论相反：

      · admin（`apps/admin-api/src/modules/executor/executor.service.ts:5465`）
        判 **zip** ⇒ 去 `applications` 解析 `packageUrl` ⇒ 解析不到 ⇒ **派发失败**；
      · 本侧判**非 zip** ⇒ 按普通任务**照常跑**。

    **决定性理由**（ADR-035 §1.3）：admin 的判定发生在派发时刻，而 `packageUrl`
    **不在任务行上**（它在 `applications` 表上，是判定之后才解析出来的）
    ⇒ admin 侧「多一个 `packageUrl` 条件」物理上不成立（先有鸡还是先有蛋）。
    ⇒ admin 口径正确，本侧去掉该条件。

    **`packageUrl` 是 zip 渠道的下游产物，不是它的判据**：走 zip 渠道 ⇒ 载荷
    必须带 `packageUrl` ⇒ 不带 ⇒ accept 期 400（见
    `_guard_user_supplied_package_url`）。⇒ 歧义行两端**同结论（都显式拒绝）**，
    只是拒绝理由各指本层可验证的事实（admin 指向 application / 本侧指向载荷）。
    """
    if not isinstance(task, dict):
        return False
    code_source = task.get('codeSource') or task.get('code_source')
    application_id = task.get('applicationId') or task.get('application_id')
    glue_source = task.get('glueSource') or task.get('glue_source')
    git_repo = task.get('gitRepo') or task.get('git_repo')

    if code_source == 'application_zip':
        enabled = True
    elif not code_source and application_id:
        enabled = True
    else:
        enabled = False
    if enabled and (git_repo or glue_source):
        # 写面互斥（CONTRACT.md §2.1）保证不可达；真出现了就按文档优先级让位
        # （与 `run_task` 的既有处理同款：ERROR 级日志 + 忽略 zip 渠道）。
        logger.error(
            'Task %s declares codeSource=%r/applicationId=%r together with %s — '
            'applying the documented precedence git > glue > application_zip and '
            'ignoring the zip channel',
            task.get('name'), code_source, application_id,
            'gitRepo' if git_repo else 'glueSource',
        )
        enabled = False
    return enabled


def _guard_user_supplied_package_url(task: Any) -> Optional[str]:
    """packageUrl 的**唯一**闸门入口（accept 期与 prepare 期共用，R74）。

    「该不该判 / 判哪个值 / 调哪道闸」三项决策**全部**收在这里，
    两处调用点不再各自写一份：

    * **该不该判**：只有**真的**走 zip 渠道（`_zip_channel_enabled`）才判。
      优先级 git > glue > application_zip ⇒ 带 `gitRepo` 或 `glueSource` 的任务，
      其 `packageUrl` **被忽略**（那个 URL 根本不会被用来下载 ⇒ 不该因它 400）。
    * **走 zip 渠道但载荷缺 `packageUrl`** ⇒ **400**（ADR-035 §2.2）：`packageUrl`
      是 zip 渠道的**下游产物**，不是它的判据 ⇒ 缺了就是非法载荷，而不是
      「按普通任务照常跑」。判据复用 `_assert_safe_package_url` 的空值分支
      （同一个文案，不写第二份）。
    * **判哪个值**：**改写后**的 URL（`rewrite_package_url_to_admin_base`）——
      因为那才是**实际会被下载**的目标（prepare 期下载的正是它；不改写就会
      「闸判的是 A、下载的是 B」⇒ 闸形同虚设）。
    * **调哪道闸**：`_assert_safe_package_url`（协议 / 凭据 / host 三道，
      host 走 `_package_url_host_denied` ⇒ 真实 DNS + fail-closed + 契约类别表）。

    **为什么改写后的值是唯一正确的选择**：admin 下发的 `packageUrl` 常是**公网
    域名**（中台的 `API_BASE_URL`），而执行器实际下载的是**自己配置的 admin
    基址**（局域网执行器直连中台，见 `admin_api.rewrite_package_url_to_admin_base`）。
    判原文 ⇒ 闸放过公网域名、改写后却指向内网（甚至 169.254.169.254）⇒ **闸失效**；
    判改写后 ⇒ 与实际下载目标一致。

    失败抛 `HTTPException(400)`；调用方按各自语义转成 `ExecutionRejected`（accept 期）
    或让 `run_task` 的既有错误处理接住（prepare 期）。
    """
    if not isinstance(task, dict):
        return None
    # 谁该判：**先判渠道**（ADR-035 后该判定已与 admin / 契约逐字对齐）。
    if not _zip_channel_enabled(task):
        return None
    package_url = task.get('packageUrl') or task.get('package_url')
    if not isinstance(package_url, str) or not package_url.strip():
        # zip 渠道但载荷缺 packageUrl ⇒ 非法载荷（ADR-035 §2.2）。
        # 复用闸门的空值分支（同一文案），不写第二份判定。
        _assert_safe_package_url('')
        return None  # pragma: no cover —— 上一行必抛
    effective = rewrite_package_url_to_admin_base(package_url.strip())
    _assert_safe_package_url(effective)
    return effective


def _validate_git_repo_task(task: Dict[str, Any]) -> None:
    """校验 task 的 gitRepo 通道（六道闸）。不合法则抛 HTTPException(400)。

    与 node `routes/execute.ts` 的 accept 段逐条同形、同顺序、同文案。
    **无 gitRepo 时直接返回**（该通道不适用）。
    """
    # 畸形载荷防御：`task` 在协议闸之前可能是非 dict（`ExecuteRequest.task` 是
    # `Dict[str, Any]`，但 `model_construct` / 直接构造的调用方可以塞任意值，
    # 既有用例 `test_invalid_vector_is_rejected_with_400[task-not-object]` 就是
    # 这种形态）。非 dict ⇒ 本通道"不适用"，交给后面的协议闸以 400 拒绝——
    # 本函数**不得**因载荷畸形而抛 AttributeError（那会变成 500）。
    if not isinstance(task, dict):
        return
    git_repo = task.get('gitRepo') or task.get('git_repo')
    if not git_repo:
        return
    git_commit = task.get('gitCommit') or task.get('git_commit')
    git_branch = task.get('gitBranch') or task.get('git_branch') or 'main'

    # ① 协议闸 —— S7: SSRF guard，只允许 http(s) 与 ssh git URL。
    if not re.match(r'^(https?://|git@|ssh://)', git_repo, re.IGNORECASE):
        raise HTTPException(status_code=400, detail=f'不允许的 gitRepo URL 协议：{git_repo}')

    # ② URL 解析闸 —— B-2（SEC-NEW）：拒绝 URL 内嵌凭据（userinfo）。泄漏面：
    # git clone 失败时 stderr 回显完整 URL → errMsg → 日志/回调/审计。
    #   * http(s):// 一律拒绝 userinfo（https://user:pass@host）——http(s)
    #     克隆的凭据只能走 GIT_ASKPASS / credential helper；
    #   * ssh:// 拒绝 password（ssh://user:pass@host）；裸用户名
    #     （ssh://git@host/...）是文档化 SSH 形态，放行；
    #   * scp-like（git@host:path）结构上不可能携带密码，放行。
    try:
        parsed = urlsplit(git_repo)
        parsed.port  # 畸形端口一并拒绝（与 packageUrl 守卫同法）
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f'无效的 gitRepo URL：{git_repo}') from exc
    if parsed.scheme in ('http', 'https') and (
        parsed.username is not None or parsed.password is not None
    ):
        raise HTTPException(
            status_code=400,
            detail='gitRepo 不得内嵌凭据（userinfo）；'
                   '请改用 GIT_ASKPASS / 凭据助手',
        )
    if parsed.scheme == 'ssh' and parsed.password is not None:
        raise HTTPException(
            status_code=400,
            detail='gitRepo 不得内嵌密码；'
                   '请改用 SSH 密钥 / GIT_ASKPASS',
        )

    # ⑤ SSRF 地址闸 —— S7 (SEC-NEW-2) / Round6-P3-1：**复用 packageUrl 的共享
    # 判据**，不再为 gitRepo 维护第二套裸正则。
    #
    # 缺陷形态（八域审计第 6 轮，执行器域 P3）：旧实现是两条字符串正则
    # （`private_ip_pattern` / `loopback_pattern`），只认 RFC1918 点分十进制与
    # `localhost`/`127.x`。于是下面四个地址**直接放行**并进入 `git clone`：
    #   · 169.254.169.254 —— 云元数据（link-local，SSRF 的头号目标）；
    #   · [::1]           —— IPv6 回环；
    #   · 0.0.0.0         —— 未指定地址（Linux 上连本机语义）；
    #   · 100.64.0.1      —— CGNAT 100.64.0.0/10。
    # 同一个风险在 packageUrl 通道上早已被 `_host_is_restricted` 拦下：两个字段
    # 对同一类目标给出相反结论，说明判定必须**同源**，而不是各写一份。
    #
    # 判据 = `_package_url_host_denied`（packageUrl 首跳闸与逐跳重定向复检共用的
    # 那一个）。语义逐条：
    #   * 开关关闭（默认）→ loopback / RFC1918 / link-local（含 169.254.169.254
    #     ）/ 未指定 / 组播 / CGNAT / 保留段全拒（`_host_is_restricted`）；
    #   * 开关开启（EXECUTOR_ALLOW_PRIVATE_NETWORK=true / 1）→ 放行私网地址
    #     ——内网自建 GitLab/Gitea 是文档化拓扑，与 admin-api
    #     `assertSafeExecutorUrl` 的 private-lan 语义、以及 node `/execute`
    #     gitRepo 守卫的开关语义逐条一致（开关开启 = 非 loopback 的受限地址
    #     放行）；
    #   * loopback **不随开关放行**——判据的最后一条，ADR 见
    #     `_package_url_host_denied` docstring；对照 node `lib/ssrf-guard.ts`
    #     的 `if (allow) return;`（node 开关开启时连回环也放行，本仓这份是
    #     既有的、有 ADR 的收紧，git-face 与 packageUrl 共用同一裁定）。
    #
    # DNS：判定走 `_host_is_restricted`，即**真实解析**（node 侧只做字符串
    # 判定；admin 侧 `assertSafeGitRepoUrl` 走 `lookup(host,{all:true})`）。
    # 这补掉了旧注释自认的「已知差距」：`internal.corp` 这类解析到 10.x 的名字
    # 不再能靠字符串判定溜过去。解析失败一律 fail-closed（无法证明安全就不
    # clone），与 admin 侧 GIT_REPO_HOST_DNS_LOOKUP_FAILED 同姿态。
    git_host = _git_repo_host(git_repo, parsed)
    if not git_host:
        # https:///x.git 这类没有主机名的形态：先于闸门给出可判定的原因
        # （闸门对空主机名是 fail-closed 的「受限」，但那个文案会误导排查）。
        raise HTTPException(status_code=400, detail=f'无效的 gitRepo URL：{git_repo}')
    if _package_url_host_denied(git_host):
        raise HTTPException(
            status_code=400,
            detail=f'gitRepo URL 指向受限网络地址：{git_repo}',
        )

    # ⑥ ref 闸 —— 选项注入守卫：`git checkout -b` / `--orphan` 会被 git 当旗标。
    _validate_git_ref(git_commit if git_commit else git_branch)



def _package_download_headers(url: str) -> dict[str, str]:
    """下载 packageUrl 的请求头：**仅**在目标为 admin-api 时带 Bearer。

    镜像 executor-node `lib/download.ts`：首跳带执行器共享令牌（packageUrl 由
    admin 下发，指向 admin 本机的 /uploads/packages/），跨主机/第三方 CDN 一律
    不带——令牌绝不泄漏给非 admin 目标。
    """
    from admin_api import get_admin_api_base_url

    admin_base = (get_admin_api_base_url() or '').strip()
    token = _get_callback_token()
    if not admin_base or not token:
        return {}
    try:
        if urlsplit(url).netloc != urlsplit(admin_base).netloc:
            return {}
    except ValueError:
        return {}
    return {'Authorization': f'Bearer {token}'}


# A-9（P3）：下载跟随重定向的上限——与 node lib/download.ts 的 maxRedirects=5
# 同值同语义（初始请求 + 至多 5 跳，第 6 个重定向响应即报 too many redirects）。
_DOWNLOAD_MAX_REDIRECTS = 5

#: scheme → 默认端口（origin 归一用）。
_DEFAULT_PORTS = {'http': 80, 'https': 443}


def _url_origin(url: str) -> Optional[tuple[str, str, int]]:
    """URL 的 origin = (scheme, host, port)，端口按 scheme 补默认值。

    task-18（Round 3，安全收口）：重定向是否保留 ``Authorization: Bearer`` 的
    判据从 **hostname** 升级为 **origin**，与 node ``lib/download.ts::urlOrigin``
    逐字节同语义（跨端契约，两处必须同批改）。旧判据的两个真实缺口：

      1. **同主机换端口**：``https://a:443`` → ``http://a:8080`` 的 hostname
         相同，旧判据保留 token —— 而 8080 上可能是同机另一个租户/进程；
      2. **https → http 降级**：hostname 相同即保留 token，凭据以**明文**回传。

    新语义只有一条规则：**同 origin 才保留，跨 origin 一律剥离**。http→https
    的「升级」同样剥离（不设特例）：升级本身不证明目标可信，而多剥一个 token
    的代价只是目标回 401。

    返回 None 表示无法解析（缺 scheme/host 或非法端口）——调用方按**跨 origin**
    处理（fail-closed，剥 token）。
    """
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    scheme = (parsed.scheme or '').lower()
    if scheme not in _DEFAULT_PORTS:
        return None
    host = parsed.hostname
    if not host:
        return None
    try:
        port = parsed.port
    except ValueError:  # 非法端口（如 :abc）——不猜，按不可解析处理
        return None
    return scheme, host.lower(), port if port is not None else _DEFAULT_PORTS[scheme]


def _same_origin(a: str, b: str) -> bool:
    """两个 URL 是否同 origin（scheme + host + port）；任一不可解析 ⇒ False。"""
    origin_a = _url_origin(a)
    origin_b = _url_origin(b)
    return origin_a is not None and origin_a == origin_b


class _DownloadTargetDenied(Exception):
    """R85：下载目标被拒（承载 host，供调用方拼各自语境的文案）。"""

    def __init__(self, host: str):
        super().__init__(host)
        self.host = host


def _pinned_download_target(url: str, allow_private: bool) -> tuple:
    """把 URL 的 host 换成**已校验的 IP**，返回 `(pinned_url, headers, extensions)`。

    ## 为什么（R85 / DNS rebinding）

    旧实现：先做 host 闸（**解析一次** → 判定），再让 httpx 用**主机名**建连
    （httpx **再解析一次**）。两次解析之间是攻击者的窗口：判定时解析到公网
    （放行）、建连时解析到 `169.254.169.254`（连到云元数据）。TTL=0 的域名
    即可稳定复现。

    ## 做法（与 node `createPinnedLookup` 同义）

    `network_policy.validated_addresses()` **只解析一次**并逐个校验（判据与闸门
    完全一致）⇒ 把 URL 的 host 换成其中一个**已校验**的 IP ⇒ httpx 面对 IP
    字面量**不会再次解析** ⇒ 建连目标必然等于判定时的答案。

    为保住「按主机名」的语义，同时补：

    * `Host` 头 = 原主机名（含非默认端口）—— 虚拟主机路由不变；
    * `extensions["sni_hostname"]` = 原主机名（https）—— SNI 与**证书校验**仍按
      原主机名进行（httpcore 用它作 `server_hostname`），否则 https 会因证书名
      不符而失败。

    **IP 字面量形态原样返回**（本来就不经过 DNS，无需改写）。

    @throws _DownloadTargetDenied 目标被拒（含回环/受限/解析失败/任一答案不容）。
    """
    parsed = urlsplit(url)
    host = (parsed.hostname or '').strip()
    if not host:
        raise _DownloadTargetDenied(host)
    addresses = network_policy.validated_addresses(host, allow_private)
    if not addresses:
        raise _DownloadTargetDenied(host)

    # IP 字面量：不改写（无 DNS，也就没有 rebinding 窗口）
    try:
        ipaddress.ip_address(host)
        return url, {}, {}
    except ValueError:
        pass

    pinned = addresses[0]
    port = parsed.port
    default_port = (parsed.scheme == 'http' and port in (None, 80)) or (
        parsed.scheme == 'https' and port in (None, 443))
    netloc = pinned if default_port or port is None else f'{pinned}:{port}'
    pinned_url = urlunsplit(
        (parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment)
    )
    host_header = host if default_port or port is None else f'{host}:{port}'
    headers = {'Host': host_header}
    extensions = {}
    if parsed.scheme == 'https':
        # 证书校验与 SNI 仍按原主机名（httpcore: extensions["sni_hostname"]）。
        extensions['sni_hostname'] = host
    return pinned_url, headers, extensions


async def _download_package(url: str, dest: Path, *,
                            should_cancel: Optional[Callable[[], bool]] = None) -> int:
    """流式下载 packageUrl 到 `dest`（工作目录内的临时文件）。

    NFR-04/NFR-09：SSRF 闸已在调用前过；这里负责 200MB 硬上限（边下边计数，
    超限立即中止并删除半成品）、双层超时预算（NETOPT-6③）——内层 httpx
    `timeout=` 只约束单次操作（连接、相邻 chunk 间隔），外层 `asyncio.timeout`
    才是真正的**总预算**，包住建连 + 响应头 + 全部 chunk；以及错误消息里
    **只出现状态码**、绝不回显 URL 上的任何凭据。

    A-9（P3）：此前 follow_redirects=False 钉死，3xx 一律 RuntimeError——admin
    侧包 URL 落到带重定向的存储/CDN 时下载必败，而 node 执行器至多跟 5 跳。
    现改为**手动受控跟随**（不用 httpx 内建 follow_redirects：它会把
    Authorization 原样带给任意跳转目标）：至多 _DOWNLOAD_MAX_REDIRECTS 跳，
    同 host 保留 Authorization、跨 host 剥离——与 node lib/download.ts 的
    sendAuth 策略（nextUrl.hostname 比对）同语义。

    A-5（P2）：`should_cancel` 非空时逐 chunk 检查，命中抛 _PrepareCancelled
    （kill 不再把整个下载预算跑完才收敛）；半成品照常清理。"""
    headers = _package_download_headers(url)
    # 体积上限按次读取（env 可配，见 Settings.package_download_max_bytes）；
    # 错误消息同值回显，运维看到的上限与实际生效值一致。
    max_bytes = settings.package_download_max_bytes
    received = 0
    try:
        # 总预算（执行器镜像为 python:3.12-slim，asyncio.timeout 3.11+ 可用）。
        # 超时以 TimeoutError 冒出（下方 except 归一为 RuntimeError 带类型名），
        # 半成品由 except 分支统一清理。
        async with asyncio.timeout(ZIP_DOWNLOAD_TIMEOUT_SECONDS):
            async with httpx.AsyncClient(
                timeout=ZIP_DOWNLOAD_TIMEOUT_SECONDS,
                # 手动循环处理重定向（见 A-9 注释）：内建跟随会跨站透传 Bearer。
                follow_redirects=False,
                trust_env=False,
            ) as client:
                current_url = url
                current_headers = headers
                # R85：**钉扎**已校验 IP（node `createPinnedLookup` 同义）——
                # 每个跳都在请求前算一次（重定向分支算好后复用，不重复解析）。
                _allow_private = bool(getattr(settings, 'allow_private_network', False))
                try:
                    _pinned = _pinned_download_target(current_url, _allow_private)
                except _DownloadTargetDenied as _denied:
                    raise RuntimeError(
                        f'包下载失败：packageUrl 指向受限网络地址（{_denied.host}）'
                    ) from None
                # for/else：初始请求 + 至多 5 跳；第 6 个重定向响应走 else 报错。
                for _hop in range(_DOWNLOAD_MAX_REDIRECTS + 1):
                    _pinned_url, _pin_headers, _pin_extensions = _pinned
                    _request_headers = {**(current_headers or {}), **_pin_headers}
                    async with client.stream(
                        'GET', _pinned_url,
                        headers=_request_headers or None,
                        extensions=_pin_extensions or None,
                    ) as response:
                        # 重定向判定与 httpx `is_redirect` 逐字同义（status ∈
                        # {301,302,303,307,308} 且带 location）——按属性判定的
                        # 形式对测试桩（_FakeStreamResponse）不友好，这里内联。
                        if (response.status_code in (301, 302, 303, 307, 308)
                                and 'location' in response.headers):
                            location = response.headers.get('location', '')
                            try:
                                next_url = urljoin(current_url, location)
                                _hostname = urlsplit(next_url).hostname
                            except ValueError:
                                raise RuntimeError(
                                    '包下载失败：重定向地址不合法'
                                )
                            # P2-7（执行器服务审计，2026-10-26）：**每一跳**
                            # 对重定向目标重跑与首跳同款的 SSRF 判定——
                            # node lib/download.ts 的 redirect 递归同样过
                            # assertSafeHttpUrl（每跳复检）。首跳合法不代表
                            # 目标可信：目标服务器的一句 302 就能把执行器
                            # 变成内网/云元数据的探测 oracle（响应差/时序/
                            # 错误文案），此前这里只做跨 host 剥 Bearer、
                            # 不复检地址。拒则中止（半成品由外层 except
                            # 清理），不跟随。
                            #
                            # Round6-P2-B：复检走 `_package_url_host_denied`
                            # （与首跳闸**同一判据**），不再只看
                            # `_host_is_restricted`——开关开启时放行内网，
                            # 与 node 每跳重入 downloadFile → assertSafeHttpUrl
                            # 读同一个全局 allowPrivateNetwork 逐条同语义。
                            # 开关关闭（默认）时行为与修复前逐字不变。
                            if _package_url_host_denied(_hostname or ''):
                                raise RuntimeError(
                                    f'包下载失败：重定向地址指向受限网络（{_hostname}）'
                                )
                            # R85：下一跳同样**钉扎**（复检通过后立刻把已校验 IP 固定，
                            # 不留第二次解析的窗口）。解析只做一次，结果给下一轮用。
                            try:
                                _pinned = _pinned_download_target(
                                    next_url, _allow_private)
                            except _DownloadTargetDenied as _denied:
                                raise RuntimeError(
                                    '包下载失败：重定向地址指向受限网络'
                                    f'（{_denied.host}）'
                                ) from None
                            # task-18：node lib/download.ts 同语义——**同 origin
                            # 才保留**（scheme+host+port），跨 origin 一律剥离。
                            # 旧判据只比 hostname：同主机换端口、https→http 降级
                            # 都会把共享令牌带过去（后者明文回传凭据）。
                            if current_headers.get('Authorization') and not _same_origin(
                                next_url, current_url
                            ):
                                current_headers = {
                                    k: v for k, v in current_headers.items()
                                    if k.lower() != 'authorization'
                                }
                            current_url = next_url
                            continue
                        if response.status_code != 200:
                            raise RuntimeError(
                                f'包下载失败，HTTP 状态码 {response.status_code}'
                            )
                        with open(dest, 'wb') as handle:
                            async for chunk in response.aiter_bytes():
                                if should_cancel is not None and should_cancel():
                                    raise _PrepareCancelled()
                                received += len(chunk)
                                if received > max_bytes:
                                    raise RuntimeError(
                                        f'包体积超过 {max_bytes} 字节上限'
                                    )
                                handle.write(chunk)
                        break
                else:
                    raise RuntimeError('包下载失败：重定向次数过多')
    except (httpx.HTTPError, OSError, asyncio.TimeoutError) as exc:
        _remove_quietly(dest)
        raise RuntimeError(f'包下载失败：{type(exc).__name__}') from exc
    except Exception:
        _remove_quietly(dest)
        raise
    return received


def _remove_quietly(path: Path) -> None:
    try:
        path.unlink()
    except OSError:
        pass


# 任务日志**文件**的创建/收敛权限，与 executor-node `file-logger.ts` 的
# `LOG_FILE_MODE = 0o600` 同值同语义（node 侧见 LOG_DIR_MODE/LOG_FILE_MODE 注释）。
# python 侧日志直接落在 `<work_dir>/<executionId>/<executionId>.log`，目录由
# `run_task` 的 `os.chmod(work_dir, 0o700)` 收紧；文件此前一直是 `open(..., 'a')`
# ——按 `0o666 & ~umask`（通常 0644）创建，同机其它用户/被复制出去的备份可读。
LOG_FILE_MODE = 0o600


def _open_task_log_append(log_file: Path):
    """以 0600 打开任务日志（追加写），**既有旧文件也在首次写时收紧**。

    为什么不能只给 `open(..., 'a')` 传 mode：POSIX `open(2)` 的 mode 只在**创建**
    时生效，升级前已落盘的 0644 旧文件不会被改动；`os.open` 的 mode 还受 umask
    削减（umask 077 之外都还好，但 0777 这种极端值会把它抹成 000）。因此：
      1. `os.open(..., O_CREAT|O_APPEND, 0o600)` 负责新建；
      2. `os.fchmod(fd, 0o600)` 在**每个 fd** 上收敛一次——对旧文件生效、不受
         umask 影响，且作用在已打开的 inode 上（没有「chmod 路径 → 被换掉」的
         TOCTOU 窗口）。
    与 node `ensureLogFileMode`（首次写 chmod 0600）同语义；这里每次 open 做一次
    而非进程内记忆，是因为每个执行只 open 一两次（prepare note + 流式落盘），
    一次 fchmod 的开销可忽略，却顺带覆盖「文件被外部替换/重建」的边角。

    Windows：`os.fchmod` 不存在（POSIX-only），跳过收紧但照常打开——与 node
    `process.platform === 'win32'` 跳过 chmod 的守卫一致（NTFS 的 ACL 才是权限
    事实源，POSIX mode 无意义）。
    """
    fd = os.open(log_file, os.O_WRONLY | os.O_CREAT | os.O_APPEND, LOG_FILE_MODE)
    try:
        os.fchmod(fd, LOG_FILE_MODE)
    except AttributeError:  # pragma: no cover - win32 无 fchmod：跳过收紧，不刷日志
        pass
    except OSError as chmod_err:  # pragma: no cover - 受限 FS（FAT/exFAT 等）
        logger.warning('chmod task log failed (non-critical): %s', chmod_err)
    return os.fdopen(fd, 'a', encoding='utf-8')


def _emit_prepare_note(work_dir: Path, execution_id: str, message: str) -> None:
    """把 prepare 阶段的一句话同时写进**执行日志文件**与模块 logger。

    2026-10-31（用户反馈"每次定时任务都在重新下载 zip 包"的根因之一）：此前
    本文件的 prepare 阶段只走 `logger.info`，而中台的执行日志来自
    `<work_dir>/<executionId>/<executionId>.log`（routers/logs.py 读的就是它），
    该文件只由 `_stream_to_file` 在任务进程 spawn **之后**写入。于是
    "缓存命中/未命中"这类准备期事实在中台完全不可见——用户只能看到任务输出，
    自然以为每次都在重新下载。

    与 node 侧 `logPrepare`（execute.ts，`logger.info` + `appendLog` 双写）
    同语义、同风格。**best-effort**：写日志失败绝不能影响任务本身，故整体
    吞掉 OSError（磁盘满/权限异常时静默降级为只进 logger）。
    """
    logger.info('%s', message)
    try:
        with _open_task_log_append(work_dir / f'{execution_id}.log') as handle:
            handle.write(f'[prepare] {message}\n')
    except OSError:
        pass  # best-effort：日志落盘失败不改变任务语义


def _extract_package(zip_path: Path, work_dir: Path, *,
                      package_url: Optional[str] = None) -> None:
    """`vet_zip` + `safe_extract`（AC-03a）。WS3 模块缺席时**明确失败**。

    绝不退化成 `zipfile.extractall` 之类的兜底——那正是 zip-slip 的入口。
    """
    if _zip_safety is None:  # pragma: no cover - 仅并行开发期可达
        raise RuntimeError(
            'zip 包渠道不可用：本执行器未安装 zip_safety 模块'
        )
    # R94-A1：上限必须**每次调用**按部署配置求值（`ZIP_MAX_*`，与 node
    # `assertZipFileSafe` 默认取 `getZipGuardLimitsFromEnv()` 逐字同义）。
    # 此前两处调用都不传 limits → 永远用模块常量：部署方按 node 的同一组变量
    # 收紧上限后，node 执行器拒绝的包在 python 执行器照样通过（静默不生效）。
    # 显式传参而不是改 `vet_zip` 的默认值，是为了让"内存审查用常量、磁盘解压
    # 读 env"的分工与 node 保持同一形状。
    limits = _zip_safety.get_zip_limits_from_env()
    try:
        _zip_safety.vet_zip(zip_path, limits=limits)
        _zip_safety.safe_extract(zip_path, work_dir, limits=limits)
    except Exception as exc:
        violation = getattr(exc, 'violation', None)
        if violation:
            # R5b（评审 §六 4）：审查拒绝时顺带清除缓存条目（首次下载的恶意
            # 包与缓存条目被事后替换两种来源一并覆盖），否则坏字节会被反复
            # 命中、反复在这里失败。best-effort：purge 失败不掩盖原始异常。
            if package_url:
                pkg_cache.purge_pkg_cache_entry(package_url)
            raise RuntimeError(
                f'zip 包未通过安全检查（{violation}）：{exc}'
            ) from exc
        raise


def _decode_interpreter_failure(exc: BaseException) -> str:
    """把解释器获取失败翻译成 AC-12a 模板的中文消息。

    `InterpreterUnavailable` 携带 .reason/.detail；其它异常退回异常文本。"""
    reason = getattr(exc, 'reason', None)
    detail = getattr(exc, 'detail', None)
    if reason or detail:
        return '：'.join(str(p) for p in (reason, detail) if p)
    return str(exc)


def _derive_task_key(req: ExecuteRequest) -> str:
    """QA4: the ONE derivation of the per-task key. Every consumer — the E6
    per-task lock, the E8 live-protection snapshot (``entry.task_id``, i.e.
    the ``.venvs/<id>`` name the disk sweep must not reclaim) and the
    ``.venvs/<id>`` directory itself — must use this exact value.

    Derives from the REQUEST task payload before any manifest merge
    (dispatch-time semantics; no security meaning, serialization only). A
    missing / None / empty-string id falls back to executionId; a non-string
    id (e.g. int) is stringified. Previously the lock fell back on empty
    ids while the venv path used the merged ``task.get('id', executionId)``
    verbatim: an empty task.id collapsed the venv onto the ``.venvs`` root
    itself while the lock and the E8 protection set keyed off a different
    name (and a manifest-only id desynchronised the two entirely).

    FR-16/D6（python_task_multiversion）：键追加版本签名，`<id>` → `<id>-3.7`。
    **只有这一处**做版本派生——目录名、锁键、TTL live 快照三方同源，否则
    版本切换会退化成"锁住 A、写 B、清扫 C"的漂移（DESIGN §1.2.2 的纪律）。

    兼容红线 §4.1/AC-10a：无声明版本（缺省/None/空串）时**逐字节返回旧值**；
    非法格式（非 `^\\d+\\.\\d+$`，如 "3"、"3.7.9"、"../x"）也一律不加后缀——
    校验在 run_task 里显式拒绝，绝不让任务提供的字符串以任何形式进入路径。
    """
    task = req.task if isinstance(req.task, dict) else {}
    raw_id = task.get('id')
    used_fallback = not raw_id
    key = str(raw_id or req.executionId)
    # 第十一轮审计 R6（P0/P1）：key 是 `.venvs/<key>` 目录名与锁键，必须在这里
    # **唯一一处**校验。task.id 走安全 slug 白名单；空 id 回落 executionId 是既有
    # 语义，沿用协议闸允许的字符集（含点号）。非法 id 抛 UnsafeTaskKeyError，由
    # _run_and_callback 的既有失败通道转 failed 回调——绝不进入 run_task/建目录。
    if used_fallback:
        if not SAFE_EXECUTION_ID_RE.fullmatch(key):
            raise UnsafeTaskKeyError(
                f'无效的 executionId（不能安全用作 .venvs 目录名）：{key!r}'
            )
    elif not TASK_KEY_PATTERN.fullmatch(key):
        raise UnsafeTaskKeyError(
            f'无效的 task.id（期望 1-128 位字母/数字/下划线/连字符，'
            f'且必须字母或数字开头；不允许路径分隔符、点号、盘符、NUL、'
            f'空白或 ..）：{key!r}'
        )
    # VENY-KEY-ALIAS（本轮审计）：snake_case 别名必须与 run_task 的
    # `runtimeVersion ?? runtime_version` 同读（executor-node 的
    # `venvDirName(taskId, declaredVersion)` 同样吃两个别名）。
    #
    # 失败模式（改动前）：只读驼峰。同一条 `{"runtime_version":"3.11"}` 在
    # node 上把 venv 写到 `.venvs/<id>-3.11`、在这里写到 `.venvs/<id>`——
    # 而 run_task 仍会按 3.11 解析解释器并建 venv。于是「声明了 3.11 的 venv」
    # 落在**无版本后缀**的目录里，后续一个**不声明版本**的同任务会命中并复用
    # 它（`_venv_reuse_problem` 只在声明版本时才校验版本），静默跑在 3.11 上
    # ——AC-15b/D14 明令禁止的那类静默降级，且两侧目录名对同一载荷不同。
    version = task.get('runtimeVersion')
    if version is None:
        version = task.get('runtime_version')
    if isinstance(version, str) and RUNTIME_VERSION_PATTERN.fullmatch(version.strip()):
        return f'{key}-{version.strip()}'
    return key


# E1: heartbeat enrichment — scheduler cannot import this module (cycle), so
# the data owner registers the getter (node STALE-01 parity).
sched.register_running_execution_ids_provider(list_active_execution_ids)


#: 异步树杀后等待直接子进程被内核回收的上限（秒）。与 prepare 同步收尸的
#: ``_PREPARE_REAP_TIMEOUT_SECONDS`` 同值同语义：孙进程已由 killpg/taskkill
#: 一并杀掉，这里只负责「不留僵尸、不在停机路径无限等待 D 状态进程」。
TREE_KILL_REAP_TIMEOUT_SECONDS = 5.0
#: admin kill HTTP 路径的 reap 上限（秒）。admin 的 notifyExecutorKill 客户端
#: 超时是 3s——这里必须显著小于它，否则 D 状态子进程会让 kill 请求超时。
KILL_ENDPOINT_REAP_TIMEOUT_SECONDS = 1.0
#: `kill_running_task_processes` 整批树杀的总 reap 预算（秒）：逐个 5s 串行会
#: 变成 N×5s，D 状态进程多时拖长停机。每个进程取剩余预算切片，预算耗尽后
#: 只发 kill 不再等待（best-effort）。
SHUTDOWN_TREE_KILL_BUDGET_SECONDS = 10.0


async def _kill_process_tree(
        proc, *, reap_timeout: float | None = TREE_KILL_REAP_TIMEOUT_SECONDS) -> None:
    """B-06/W-02: kill a task child and its whole process tree.

    POSIX: the child is spawned with ``start_new_session=True`` (EXEC-02: kernel/
    posix_spawn-level setsid, child 内零 Python 代码), so it is its own session
    and process group — ``killpg`` takes down grandchildren too. Windows has
    no process groups — ``taskkill /T /F`` walks the pid tree (mirrors
    executor-node killProcessTree). Extracted from the timeout handler so the
    kill endpoint (E4) and shutdown (E5) reuse the exact same platform
    branches.

    EXEC-02 安全底线：``killpg`` 前先比对**执行器自己**的进程组。若子进程因任何
    原因没拿到独立进程组（未来改坏 spawn kwargs / 半初始化的句柄），
    ``getpgid(proc.pid)`` 会返回执行器自己的 pgid —— 此时 killpg 等于自杀
    （执行器连同其它并发任务一起 SIGKILL）。这种情况退化为只杀那个 pid。

    Round6-P2-A：POSIX 分支抽到 ``_posix_kill_process_group``，与 prepare 阶段
    的同步孪生 ``_kill_process_tree_sync`` 共用（上面那条安全底线因此只有一份
    实现）。

    Round 257：树杀后**有界 reap 直接子进程**。旧实现只发信号、不 wait：
    ``kill_running_task_processes`` 摘走 ``entry.proc`` 后，唯一的
    ``proc.wait()`` 在 worker 协程里；worker 在停机窗口被取消时没有任何人
    确定性地回收子进程（POSIX 虽通常由 asyncio child watcher 兜底，但那是
    实现细节，且 ``proc.returncode`` 的更新会滞后）。更直接的可观测后果是
    ``kill_running_task_processes`` 的「真的由 SIGKILL 终止吗」复查在
    ``returncode`` 仍为 None 时把**预检后自然失败退出**误标成停机树杀，
    终态被 unknown 覆盖。这里与同步孪生 ``_run_prepare_cmd`` 的收尸同法：
    ``wait_for`` 有界等待，D 状态进程超时后 best-effort 返回；调用方再次
    ``await proc.wait()`` 是幂等的（asyncio Process 返回同一 returncode）。

    ``reap_timeout`` 由调用方按自己的时限预算传入：默认 5s 用于停机/超时
    收尸；admin kill HTTP 路径传 ``KILL_ENDPOINT_REAP_TIMEOUT_SECONDS``
    （1s，低于 admin 3s 客户端超时）；``None`` 或 <=0 表示只 kill 不等待。
    """
    if proc.pid is None:
        return
    if sys.platform == 'win32':
        # killer.wait() 也受调用方 reap 预算约束（win32 taskkill 自身最多
        # 5s），否则 kill 端点仍可能突破 admin 3s 超时。
        taskkill_timeout = 5.0
        if reap_timeout is not None:
            taskkill_timeout = max(0.1, min(taskkill_timeout, reap_timeout))
        try:
            killer = await asyncio.create_subprocess_exec(
                'taskkill', '/T', '/F', '/PID', str(proc.pid),
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            await asyncio.wait_for(killer.wait(), timeout=taskkill_timeout)
        except Exception:
            pass
        # The tree kill above usually reaps the child first; killing an
        # already-closed transport raises ProcessLookupError on win32.
        try:
            proc.kill()
        except (ProcessLookupError, OSError):
            pass
    else:
        _posix_kill_process_group(proc)
    await _reap_process_bounded(proc, reap_timeout)


async def _reap_process_bounded(proc, timeout: float | None) -> None:
    """树杀后等待直接子进程被内核回收，最多 ``timeout`` 秒。

    只在能拿到 ``wait()`` 时执行（测试替身可以没有）；``None``/<=0 = 调用方
    预算已耗尽，只发 kill 不等待；超时/已回收失败都只 warn/debug，绝不让
    收尸异常覆盖树杀本身或卡死停机。"""
    wait = getattr(proc, 'wait', None)
    if not callable(wait) or timeout is None or timeout <= 0:
        return
    try:
        await asyncio.wait_for(wait(), timeout=timeout)
    except asyncio.TimeoutError:
        logger.warning(
            'task child pid %s still unreaped after %.1fs following tree kill',
            getattr(proc, 'pid', None), timeout,
        )
    except Exception:  # pragma: no cover - 已退出/替身句柄
        pass


async def kill_running_task_processes() -> int:
    """E5 (parity with executor-node main.ts killRunningTaskProcesses):
    tree-kill every task process still registered at shutdown so detached
    children don't outlive the executor as unmanaged orphans. Returns the
    number of process trees killed.

    Round 255：摘走 proc 的同时在 entry 上落 ``shutdown_swept``（所有被本函数
    接管的条目）与 ``shutdown_tree_killed``（真的由 SIGKILL 终止的条目）。
    前者让 ``fail_prepare_stage_executions_on_shutdown`` 不再把「已 spawn、
    刚被树杀」误判成「proc is None = 尚未开始」的 prepare 条目；后者让终态
    回调归因到既有中性值 unknown，而不是被 admin 的 exitCode 兜底成
    script_error（signal 退出没有可分类的文本）。

    Round 257：树杀后对每个直接子进程做有界 reap（单进程上限
    ``TREE_KILL_REAP_TIMEOUT_SECONDS``），整批共享
    ``SHUTDOWN_TREE_KILL_BUDGET_SECONDS`` 总预算——避免 N 个 D 状态进程串行
    各等 5s 拖长停机；预算耗尽后只发 kill，不再等待。
    """
    with _live_lock:
        entries = [e for e in _live_executions.values() if e.proc is not None]
    killed = 0
    # Round 257：整批树杀共享一个总 reap 预算——每个进程最多 5s，但 D 状态
    # 进程多时 N×5s 会拖长停机；预算耗尽后只发 kill，不再进入 wait。
    deadline = time.monotonic() + SHUTDOWN_TREE_KILL_BUDGET_SECONDS
    for entry in entries:
        proc, entry.proc = entry.proc, None
        if proc is None:
            continue
        entry.shutdown_swept = True
        if getattr(proc, 'returncode', None) is None:
            # 只对「调用时仍活着」的进程标记 signal 归因；已自行退出（returncode
            # 已定）的执行保留其真实结果/文本分类，绝不把它改写成 unknown。
            entry.shutdown_tree_killed = True
        remaining = deadline - time.monotonic()
        reap_timeout = (min(TREE_KILL_REAP_TIMEOUT_SECONDS, remaining)
                        if remaining > 0 else None)
        try:
            await _kill_process_tree(proc, reap_timeout=reap_timeout)
            killed += 1
        except Exception:  # pragma: no cover - already-dead children
            pass
        # 再校验一次（POSIX）：预检与真正发 SIGKILL 之间进程可能已自然退出
        # （returncode 变成非负的正常退出码）。这种竞态下执行器并未杀掉进程，
        # 必须撤掉 signal 归因，保留任务自身的成功/具体失败分类；SIGKILL 的负
        # returncode 仍归 unknown（node signaled 同义）。win32 的 taskkill
        # returncode 语义不是 POSIX signal，不做该推断。
        rc_after = getattr(proc, 'returncode', None)
        if (sys.platform != 'win32' and entry.shutdown_tree_killed
                and isinstance(rc_after, int) and rc_after >= 0):
            entry.shutdown_tree_killed = False
    return killed


async def fail_prepare_stage_executions_on_shutdown() -> int:
    """1-2（audit-r4 parity, executor-node task-worker.ts TaskWorker.stop）：
    停机时对「已领取但从未 spawn 进程」的 prepare/排队阶段执行补发终态 failed
    回调，而不是丢给 admin 的 stale sweep 收敛（stale 修复会丢失真实的
    killed/分类语义，且让 admin 侧多挂一段 RUNNING 行）。

    与 Node 侧逐字段对齐：status=failed、errorMessage='Executor is shutting
    down before this execution started'、failureReason='executor_restart'
    （**本轮审计补口**——见下）。语义要点：

      * 只处理 proc is None 且未 push 过 killed 回调的条目——已 spawn 的由
        kill_running_task_processes + worker 正常收尾负责；
      * 标记 killed_callback_pushed=True：_run_and_callback 的 E4 守卫
        （2413 行附近）看到后直接 return，绝不双发回调；
      * 标记 cancelled=True：run_task 的 cancelled 检查点让后台流程静默退出，
        不会在停机期间继续 spawn；
      * 不触碰 running 计数：槽位归还仍归 _run_and_callback 的 finally
        （decrement_running 幂等语义不变）。

    **failureReason='executor_restart'（本轮审计）**：此前本路径**刻意不设**
    failureReason，理由是"admin 按 errorMessage 推断，与 node 行为一致"。
    实测结论是这条推理不成立——admin 的 inferFailureReason 对
    `执行器正在停机，该执行尚未开始` 没有任何规则命中（它的 executor_offline
    规则只认"离线/不可用/可达"，没有停机文案），最终落 UNKNOWN，用户看到
    「未知原因：去查看执行日志定位根因」。而这是一个 100% 已知、处置动作明确
    （runbook: 瞬时中断，调度 sweep 已自动重新入队）的场景。

    取值依据：`executor_restart` 在 protocol.json 里是 **executorReportable**
    （adminInternalOnly 仅 stale_recovered / application_missing /
    never_dispatched），admin 标签「执行器重启」+ 其 hint「执行器重启导致运行中
    任务中断」精确匹配。故**复用既有正确取值，绝不新增枚举**。

    与 node task-worker.ts `TaskWorker.stop()` 逐字段同形（该侧同批补上），
    两端的停机回调从此携带同一分类。

    返回成功推送的回调数。best-effort：网络失败只记日志（停机窗口有界）。

    Round 255：`proc is None` **不等于**「从未 spawn」——run_task 结束（成功/
    失败/被树杀）后、终态产物上传与回调投递在途时 proc 也是 None；停机宽限
    到期刚被 `kill_running_task_processes` 摘走 proc 的条目同样如此。这两类
    都必须跳过：前者已有 `terminal_result_ready`，终态由 `_run_and_callback`
    负责；后者已有 `shutdown_swept`，由 worker 按真实进程退出结果收尾。

    Round 257（无 owner 窗口 + admin kill 优先级）：快照阶段只置
    ``cancelled=True`` 阻止 run_task 继续 spawn，**不置** ``killed_callback_pushed``
    ——该标志必须代表「终态回调已经被本函数真正入队/落盘」。旧实现把整批
    标记放在快照循环里、随后才 ``await get_current_token()``；若此刻被
    ``CancelledError`` 取消，整批条目会留下 flag=True 却无人推送的窗口，
    而 worker 取消路径又会因该 flag 跳过 ``_persist_giving_up`` ⇒ 终态丢失。
    现在每条在构造 payload 前、同一同步段内原子认领：proc 已被 worker
    spawn（快照后变化）⇒ 跳过交给 worker；``killed_callback_pushed`` /
    ``terminal_result_ready`` / ``shutdown_swept`` 已有 owner ⇒ 跳过；否则
    置 ``killed_callback_pushed=True`` 后立刻 enqueue（中间无 await）。这样
    token 等待期间被取消时没有任何条目被误标，未发送条目仍由 worker 的
    取消/正常路径落盘或投递。

    admin kill 优先级：快照后到达的 kill 若先认领，会自行补推 killed 回调；
    若本函数已先认领，payload 构造前再读一次 ``killed_by_request``，命中则
    按 ``failureReason='killed'`` + killed 文案上报。读标志与
    ``enqueue_callback`` 之间没有 await ⇒ 「kill 先于回调入队」与「回调先于
    kill 入队」有确定的先后，不会出现两边都以为对方会推的空白。
    """
    with _live_lock:
        entries = [
            e for e in list(_live_executions.values())
            if e.proc is None and not e.killed_callback_pushed
            and not e.killed_by_request
            and not e.terminal_result_ready
            and not e.shutdown_swept
        ]
        # 只下「停止 spawn」闸；终态回调所有权留到真正入队前再认领。
        for e in entries:
            e.cancelled = True
    if not entries:
        return 0
    try:
        token = await get_current_token() or _get_callback_token()
    except Exception as exc:  # pragma: no cover - token 链异常不阻断停机
        logger.warning('Shutdown prepare-stage callback: token resolution failed: %s', exc)
        token = None
    pushed = 0
    for entry in entries:
        # Round 257：真正入队前才认领（见 docstring）。claim 到
        # `_send_callback_with_retry` 内的 `enqueue_callback` 之间无 await，是
        # 本执行终态回调的线性化点。
        with _live_lock:
            if (entry.proc is not None or entry.killed_callback_pushed
                    or entry.terminal_result_ready or entry.shutdown_swept):
                continue
            entry.killed_callback_pushed = True
            entry.cancelled = True
        # Round 257：快照后到达的 admin kill 优先。读标志后到下面
        # `enqueue_callback` 之间无 await：kill 在入队前到达 ⇒ 本载荷归
        # killed；kill 在入队后到达 ⇒ 本回调已是先到的终态。
        killed_by_request = bool(entry.killed_by_request)
        payload = {
            'executionId': entry.execution_id,
            'status': 'failed',
            'errorMessage': (
                '已按中台请求终止该执行' if killed_by_request
                else '执行器正在停机，该执行尚未开始'
            ),
            # 本轮审计补口：显式分类（理由见本函数 docstring）。复用既有
            # executorReportable 取值，不新增枚举——与 node TaskWorker.stop()
            # 同批同形，两端停机回调携带同一 failureReason。
            'failureReason': 'killed' if killed_by_request else 'executor_restart',
            'executorAddress': _executor_callback_address(),
            # ADR-017 阶段 3 / 协议 v6：行身份随回调上报（停机路径同样盖章——
            # failed 终态不因路径不同而丢掉行身份，否则 admin 对这批执行只能
            # 落到「地址相等」判据）。
            **_executor_callback_identity(),
        }
        # Round 257：kill 路径会在置 killed_callback_pushed 后 unregister，随后
        # `_stamp_attempt_seq_from_live` 就取不到 live 世代；本函数此刻手里还有
        # 条目快照，显式盖章才能让这条终态仍按派发世代门禁（G3）落地。
        if entry.attempt_seq is not None:
            payload['attemptSeq'] = entry.attempt_seq
        if entry.traceparent:
            payload['traceparent'] = entry.traceparent
        try:
            ok = await _send_callback_with_retry(
                build_admin_api_url('/executions/callback'),
                payload,
                token,
            )
            if ok:
                pushed += 1
        except asyncio.CancelledError:
            # 停机窗口被取消：至少落盘，交给下个进程重放（与 QA8 同款守卫）。
            _persist_giving_up(payload, build_admin_api_url('/executions/callback'))
            raise
        except Exception as exc:  # noqa: BLE001 - best-effort
            logger.warning(
                'Shutdown prepare-stage callback failed for %s: %s',
                entry.execution_id, exc,
            )
    return pushed


async def await_background_tasks_after_kill(timeout_seconds: float | None = None) -> int:
    """QA8 (shutdown ordering): after the tree-kill, give the surviving
    ``_run_and_callback`` workers a bounded window to deliver (or persist)
    their terminal callbacks BEFORE the process exits.

    ``kill_running_task_processes`` only kills OS processes — the worker
    coroutine observes the child's exit afterwards and only then produces
    the terminal callback. The shutdown sequence used to go straight from
    the kill to ``stop_callback_retry_task`` (which drains only the
    persisted-file REPLAY loop) and exit, so these live callbacks were
    neither delivered nor persisted: the execution stayed RUNNING on admin
    until the stale sweep repaired it, and the real killed/timeout
    classification was lost.

    Workers still pending when the window expires are cancelled — with the
    CancelledError persistence guard in ``_run_and_callback`` their payloads
    still reach disk for the next process's replay. Returns the number of
    workers that finished within the window. (``timeout_seconds`` defaults
    at call time to CALLBACK_DRAIN_TIMEOUT_SECONDS — the constant is defined
    further down in this module.)"""
    window = timeout_seconds if timeout_seconds is not None else CALLBACK_DRAIN_TIMEOUT_SECONDS
    # isinstance guard: only real asyncio Tasks are awaitable/cancellable —
    # tests may leave stub handles in the set, and a stray non-Task entry must
    # not crash shutdown.
    pending = [t for t in list(_background_tasks)
               if isinstance(t, asyncio.Task) and not t.done()]
    if not pending:
        return 0
    done, still_pending = await asyncio.wait(pending, timeout=window)
    if still_pending:
        for t in still_pending:
            t.cancel()
        await asyncio.gather(*still_pending, return_exceptions=True)
    return len(done)


class ExecutionRejected(Exception):
    """ARCH-32: 领取被拒（容量/重复领取）。HTTP 路由映射为 HTTPException；
    pull 循环映射为 failed 回调——两条入口共用同一领取核心（node
    acceptExecution 对齐），语义不漂移。"""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def accept_execution(
    req: ExecuteRequest,
    traceparent: Optional[str] = None,
    slot_pre_reserved: bool = False,
    attempt_seq: Optional[int] = None,
) -> dict:
    """领取核心：容量预检 + 重复领取守卫 + 登记 + 后台执行（原 POST /execute
    主体；ARCH-32 抽取供 pull 循环复用）。被拒抛 ExecutionRejected。

    E-01（P1）pull 容量竞态：slot_pre_reserved=True 表示调用方（pull 循环）
    已在发起长轮询之前经 scheduler.try_reserve_running_slot() 于同一 running
    计数账本原子预留了一个槽位——预留即正式占用：本函数在该模式下不再
    increment_running（重复计数会凭空吞掉一个槽位），完成路径
    _run_and_callback 的 decrement_running 归还的正是那一个预留槽位；同步拒
    绝路径（全部发生在计数之前）由调用方统一释放预留，这里同样不触碰计数。
    仅保留防御性复查：账本被异常推高到超过上限（竞态残余/外部计数污染）时
    仍以 429 拒绝，让 pull 循环走「释放预留 + 不回调 failed」的防御分支；
    正常路径预留后 running_count ≤ max，该检查必然通过。"""
    # P2（executor 一致性审计）：停机排水守卫——对齐 node acceptExecution 首行
    # 的 isExecutorShuttingDown 检查（routes/execute.ts，NETOPT-9-1）：关机中
    # 以 503 'Executor is shutting down' 拒绝新领取。必须先于一切容量账本
    # 操作：排水窗口内 keep-alive 连接上在途的领取否则会以 200 领到任务，
    # 宽限到期即被 SIGKILL——终态回调丢失、admin 留僵尸 RUNNING 行。
    # main 不能在本模块顶层导入（main → routers.execute 顶层依赖会成环），
    # 与 sandbox._get_settings 同款延迟导入；同源读取见 `_is_shutting_down`。
    if _is_shutting_down():
        raise ExecutionRejected(503, '执行器正在停机')
    if _is_draining():
        raise ExecutionRejected(503, '执行器正在排空')
    if slot_pre_reserved:
        # E-01 预留模式的防御性复查（不再是 add-then-check 的常规预检）。
        if sched.get_running_count() > settings.max_concurrent_tasks:
            raise ExecutionRejected(429, '执行器已达并发上限')
    elif sched.get_running_count() >= settings.max_concurrent_tasks:
        raise ExecutionRejected(429, '执行器已达并发上限')

    # P2：磁盘临界水位（对齐 node acceptExecution 的 diskUsagePercent 检查）。
    # 磁盘满时任何任务都会在写 workdir/log 阶段失败，提前拒绝新任务比让任务
    # 在准备阶段失败更诚实。计量失败返回 0（无压力），不误拒任务。
    if disk_usage_percent() >= DISK_CRITICAL_PERCENT:
        raise ExecutionRejected(
            503, '执行器磁盘已达临界水位，拒绝接收新任务'
        )

    # P2-9（执行器服务审计，2026-10-26）：timeout 三键别名（timeoutSeconds ??
    # timeout_seconds ?? timeout）的 1..86400 边界手检——与 executor-node
    # acceptExecution 的同款闸（execute.ts:649-653）逐语义对齐，且与下面
    # requirements 守卫一样**必须在登记之前**（登记后的 raise 会把该
    # executionId 永久留在 live 表里，重复领取守卫从此永远拒绝它）。
    #
    # 位置在协议闸门**之前**（node 的手检同样先于协议 schema 闸，见
    # execute.ts 547-653 的顺序）：手检给出比 schema 文案更具体的 400 文案
    # （「无效的任务超时：…（期望 0（不限时）或 1..86400 秒）」，与 node
    # 逐字同形）。协议闸的生成物（P2-9 已给 timeout_seconds 补边界）仍在
    # 手检之后兜底拦截同类畸形。
    #
    # 此前的分叉：协议 schema 对 timeoutSeconds/timeout 有 0..86400 边界，
    # 但 `timeout_seconds` 别名无边界（protocol.json 该键缺 minimum/maximum，
    # 本批已同步补上）；且 node accept 对三键解析后的值统一手检 1..86400
    # （400），python 却一路漏到 run_task 的 `_resolve_task_timeout` 静默
    # `_clamp_timeout_seconds`——同一载荷 `timeout_seconds: -5` 在 node 上
    # 400、在 python 上被钳成 1 秒（任务立即被超时杀）。admin 的 bug 因此
    # 表现为「python 执行器上所有任务秒死」。0（显式不限时）放行，交给
    # 下游解析语义处理（与 node accept 的 0 分支一致）。
    # req.task 由外层反序列化模型透传，畸形载荷（协议向量）下可能不是
    # dict——手检对非 dict 形态跳过，交给后面的协议闸门以 400 拒收。
    #
    # R2-1/P1b·A5 + runtime-parity：**只校验被选中的那个键**（契约
    # `timeoutPrecedence` 的 `rule: canonical-first` +
    # `ignoredAliasesAreNotValidated: true`）。第一存在的键获胜，旁键忽略
    # （不改运行时 task、不校验、不报错、不 warn），两侧同规则。
    _task_for_timeout = req.task if isinstance(req.task, dict) else {}
    _selected_timeout_key = next(
        (k for k in _TIMEOUT_PRECEDENCE
         if _task_for_timeout.get(k) is not None),
        None,
    )
    _selected_timeout = (
        _task_for_timeout.get(_selected_timeout_key)
        if _selected_timeout_key is not None else None
    )
    # 0 = 显式不限时（放行）；None/缺省 = 回落执行器默认（放行）。
    if _selected_timeout is not None and _selected_timeout != 0:
        if not isinstance(_selected_timeout, int) or isinstance(_selected_timeout, bool) \
                or not (1 <= _selected_timeout <= 86400):
            raise ExecutionRejected(
                400,
                f'无效的任务超时：{_selected_timeout!r}（期望 0（不限时）或 1..86400 秒）',
            )

    # EXEC-07（P3，2026-10-29 执行器域审计）：params 键名**折叠冲突** → 400。
    #
    # 键名闸大小写敏感、注入口径 `k.upper()` 折叠：`{"limit":1,"LIMIT":2}` 两个
    # 键都合法、都注入 AUTOFLOW_LIMIT，后者**静默覆盖**前者（任务读到非预期
    # 参数）。fail-closed：两个键都合法时没有「跳过坏键、保留好键」可用。
    #
    # 位置与 node acceptExecution 的同款手检**逐项对齐**：① 在**登记之前**
    # （登记后 raise 会把 executionId 永久留在 live 表，重复领取守卫从此永远
    # 拒绝它）；② 先于协议 schema 闸（手检给的是「删哪个键」这种可执行的文案，
    # schema 只能给形状错误）；③ 文案/reasonCode 与 node 逐字节相同（协议向量
    # packages/executor-protocol/protocol.json 的 params.keyUniqueness 两端对账）。
    _param_collisions = _param_env_key_collisions(
        req.params if isinstance(req.params, dict) else None
    )
    if _param_collisions:
        raise ExecutionRejected(
            400, _describe_param_env_key_collisions(_param_collisions)
        )

    # R2-1（T3-P0 / D3）：gitRepo 六道闸**前移到 accept 路径**——同步 400。
    #
    # 改前（本批的漂移本体）：python 的 `accept_execution` **零 gitRepo 校验**，
    # 六道闸全在后台 `run_task` 内 ⇒ SSRF / 凭据泄漏类载荷在本执行器上**先拿到
    # 200 accepted**，闸门在后台任务里才触发，错误经 `_run_and_callback` 的
    # `except Exception` 转成 **failed 回调**。而 node 侧（`execute.ts:607-673`）
    # 是 accept 期**同步 400**：调用方直接拿到 4xx，admin 侧根本不会把它当成
    # 「已接单」（不占坑、不计容量、不进审计的「已领」语义）。
    #
    # 位置纪律（三条，逐条与 node 对位）：
    #   ① **在登记之前**——登记后 raise 会把该 executionId 永久钉在 live 表里，
    #      重复领取守卫从此永远拒绝它（E-19 踩过的坑，本处不重犯）。
    #   ② **先于协议 schema 闸**——手检给的是可执行的文案（「改用
    #      GIT_ASKPASS」），schema 只能给形状错误。node 侧同样是手检先于
    #      `ExecuteRequestSchema.safeParse`（`execute.ts:607` vs `:740`）。
    #   ③ **在容量计数之前**——容量账本由 `increment_running`（登记后）占用，
    #      本闸在它之前拒绝 ⇒ 同步拒绝路径**不触碰计数**，与 node 的
    #      `reject()` 幂等释放语义一致。
    #
    # 实现说明：闸门实现抽成 `_validate_git_repo_task`（prepare 路径复用同一份
    # ⇒ 两侧不可能分叉）。该函数抛 `HTTPException(400)`（python 的既有形态），
    # 这里转成 `ExecutionRejected(400)` 以与同函数内其它闸门同形。
    try:
        _validate_git_repo_task(req.task)
    except HTTPException as exc:
        raise ExecutionRejected(400, str(exc.detail)) from exc

    # ── R71（2026-11-06）：zip 渠道 `packageUrl` 的 accept 期同步闸 ──────────
    #
    # 契约 `networkPolicy.enforcement`：`stage = "accept"` / `httpStatus = 400` /
    # `mustNotLeaveLiveEntry` / `mustNotCreateWorkDir`。改前这里**没有任何 host 闸**：
    # packageUrl 只在 prepare 阶段经 `_assert_safe_package_url` 才被拒——fail-closed
    # 但**太晚**：执行器已接单（占容量槽、admin 记 RUNNING），拒绝语义从「同步拒」
    # 退化成「异步败」，且闸门前 `work_dir` 已创建。
    #
    # **复用同一套判定**（不写第二份逻辑）：直接调 `_assert_safe_package_url`——
    # 它就是下载面用的那道闸（协议 / 凭据 / host 三道，host 走
    # `_package_url_host_denied` ⇒ 真实 DNS + fail-closed + 契约类别表）。
    #
    # 只判「会真的被用来下载」的形态：优先级 git > glue > application_zip ⇒ 带
    # `gitRepo` 的任务其 packageUrl **被忽略**，不该因它 400（node 侧 `7985d945`
    # 同口径）。
    #
    # 畸形载荷防御（与 `_validate_git_repo_task` 同款纪律）：`req.task` 可能是
    # None / 字符串（`model_construct` 或直连派发），本闸**不得**因此抛
    # AttributeError（那会变成 500）——非 dict 就跳过，交给后面的协议闸以 400 拒绝。
    #
    # 「该不该判 / 判哪个值 / 调哪道闸」三项决策**全在单一入口**里（R74）——
    # 与 prepare 期同源，两期结论必然一致。
    try:
        _guard_user_supplied_package_url(req.task)
    except HTTPException as exc:
        raise ExecutionRejected(400, f'出站目标被拒：{exc.detail}') from exc

    # A3-C：协议闸门——形状约束由 `packages/executor-protocol/protocol.json`
    # 生成（pydantic 侧），与 executor-node 同源。
    #
    # **位置是语义的一部分，必须在登记之前**：登记后任何 raise 都会让该
    # executionId 永久留在 live 表里——重复领取守卫从此永远拒绝它（admin 重试
    # 全部 400），心跳还会上报一个并不存在的执行。E-19 的手检此前正好落在这个
    # 位置上，一次畸形 requirements 就能毒死一个 executionId。
    try:
        # strict=True：pydantic 默认 lax 会把字符串 "300" 强转成 int，而 zod 与
        # JSON Schema 的 type:integer 都不强转。与 `routers/config.py` 的同名闸门
        # 同款理由（那里早已是 strict，本处此前漏了）——不加 strict 的话，同一份
        # 畸形载荷在 python 侧被静默洗白、在 node 侧 400，两端对**同一份契约**给出
        # 相反结论，而契约闸门的存在意义正是消除这种分歧。
        #
        # 注意 `task` 在外层 FastAPI 模型里是 `Dict[str, Any]`，值原样透传，故
        # 这里的 strict 是唯一能拦住 `task.timeoutSeconds: "300"` 的一层。
        # 协议闸喂**规范化副本**：非选中 timeout 键已剥掉，schema 不会替
        # 被忽略的旁键报错（与 node 侧 taskForTimeoutProtocolValidation 同规则）。
        # 原始 req.task 不变，运行时仍按选中键取值。
        _validation_payload = req.model_dump()
        if isinstance(req.task, dict):
            _validation_payload['task'] = {
                k: v for k, v in req.task.items()
                if k not in _TIMEOUT_PRECEDENCE or k == _selected_timeout_key
            }
        # 派发世代 attemptSeq 是顶层可选键，但本文件的 ExecuteRequest 是
        # 「消费面模型」（字段面刻意只有 executionId/task/params/secrets），
        # 入口 execute() 从 raw body 读出后作为独立参数传到此处。node 侧
        # 对整个 body 做 zod 校验（execute.ts:894），非法世代在 accept 期 400；
        # 若这里只验 req.model_dump()，字符串/bool 等畸形世代会绕过 strict
        # schema，被 _safe_attempt_seq 静默洗成「未派」，两端结论分叉。
        # 缺席（None）时不塞键——与引入该键前的载荷逐字节一致。
        if attempt_seq is not None:
            _validation_payload['attemptSeq'] = attempt_seq
        ProtocolExecuteRequest.model_validate(_validation_payload, strict=True)
    except ValidationError as exc:
        first = exc.errors()[0]
        where = '.'.join(str(p) for p in first['loc']) or '(root)'
        raise ExecutionRejected(
            400, f'无效的 execute 请求（违反 executor-protocol 协议）：{where}：{first["msg"]}'
        )

    # E-19 (parity with executor-node execute.ts): requirements 类型守卫。上游
    # DTO 演进误传字符串会让 `_validate_requirements` 的 `for spec in requirements`
    # 逐字符当包名迭代（静默错装 7 个"包"）。同步 400 直接返回 admin，绝不把
    # "lodash" 拆成字符；缺省（None/absent）仍当空数组。
    # 协议闸门已覆盖「非 list」这一类，这里保留是为了给出比 schema 文案更具体
    # 的错误——真正重要的是它现在位于登记之前（见上方注释）。
    req_requirements = req.task.get('requirements', [])
    if req_requirements is not None and not isinstance(req_requirements, list):
        raise ExecutionRejected(400, 'requirements 必须是包名数组')

    # E7: duplicate-accept guard (node execute.ts:339-342 parity) — a still
    # live (queued/prepare/running) executionId must never be accepted twice:
    # the second background task would double-count capacity and double-callback
    # the same execution (the 429→BullMQ retry chain can otherwise re-dispatch
    # an execution whose first attempt is merely slow, not lost).
    # RT-03：executionId 与 task.id 两套键都按「Windows 归一化键」（小写 +
    # 裁尾随点/空格）在登记前判重，与 node acceptExecution 同口径。task.id 走
    # 唯一派生点 _derive_task_key；非法 task.id 保持既有失败通道（accept 后在
    # _run_and_callback 里转 failed 回调），故这里吞掉 UnsafeTaskKeyError。
    try:
        task_key: Optional[str] = _derive_task_key(req)
    except UnsafeTaskKeyError:
        task_key = None
    entry = register_live_execution(req.executionId, task_key=task_key)
    if entry is None:
        active_ids = list_active_execution_ids()
        if any(
            normalize_key_for_win32(active_id)
            == normalize_key_for_win32(req.executionId)
            for active_id in active_ids
        ) or task_key is None:
            detail = f'执行 {req.executionId} 已在本执行器上活跃'
        else:
            detail = (
                f'任务 {task_key} 与活跃执行的任务键归一化后同名'
                f'（大小写不敏感文件系统会共享 .venvs 目录）'
            )
        raise ExecutionRejected(
            409,
            detail,
        )
    # 派发世代：只在传入有限整数时记入上下文；旧中台不派该键 ⇒ 终态回调
    # 不新增 attemptSeq，行为与引入前逐字节一致。
    entry.attempt_seq = _safe_attempt_seq(attempt_seq)

    # OBS-01: 记录派发载荷的 W3C traceparent（HTTP 路由取请求头、pull 路径取
    # 载荷字段；缺省=无追踪），注入任务 env AUTOFLOW_TRACE_ID 并随回调回传关联。
    if is_valid_traceparent(traceparent):
        entry.traceparent = traceparent
        logger.info('Execution %s trace: %s', req.executionId,
                    traceparent.split('-')[1])

    if not slot_pre_reserved:
        # E-01: 预留模式下跳过——调用方已占位（预留即正式占用），再计数即
        # 双计；完成路径的 decrement_running 归还的就是那一个预留槽位。
        sched.increment_running()
    bg_task = asyncio.create_task(_run_and_callback(req, entry))
    _background_tasks.add(bg_task)
    bg_task.add_done_callback(_background_tasks.discard)
    return {
        'status': 'accepted',
        'executionId': req.executionId,
        'executorAddress': _executor_callback_address(),
    }


async def execute(req: ExecuteRequest, request: Request = None):
    tp = request.headers.get('traceparent') if request is not None else None
    # 派发世代是顶层可选键；本文件的 ExecuteRequest 是「消费面模型」（字段面
    # 由真实消费点决定，见类注释），不改它的字段集。Starlette 已经缓存了请求
    # body，这里再读一次不会二次消费；拿不到（直连调用/测试替身）就当未派。
    raw_attempt_seq = None
    if request is not None and hasattr(request, 'json'):
        try:
            raw_body = await request.json()
            if isinstance(raw_body, dict):
                raw_attempt_seq = raw_body.get('attemptSeq')
        except Exception:
            raw_attempt_seq = None
    try:
        if raw_attempt_seq is not None:
            return accept_execution(req, tp, attempt_seq=raw_attempt_seq)
        return accept_execution(req, tp)
    except ExecutionRejected as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


# R2-1（T3-P0 / D1）：`/execute` 的**畸形载荷**改回 400（对齐 node）。
#
# 改前：FastAPI 的 `ExecuteRequest` 反序列化失败 ⇒ **422 Unprocessable Entity**。
# 改后：**400 Bad Request**，文案与 node 侧同形。
#
# ## 为什么这是漂移（不是风格差异）
#
# `packages/executor-protocol/protocol.json` 的 `schemas.ExecuteRequest` 明写
# `required: ["executionId","task"]` 且 `executionId` 的 `type` 是 `string`
# ⇒ **畸形载荷本就违反契约**。而 node 侧对同一载荷返回 **400**
# （`routes/execute.ts:560`「executionId 与 task 为必填项」、`:569`
# 「executionId 必须是字符串」）。于是同一个非法载荷：
#   * node 执行器 → 400（协议语义：请求非法）
#   * python 执行器 → 422（FastAPI 反序列化语义：请求**结构**不符合模型）
# admin 侧 `executor.service.ts:5786` 对非 2xx 一律抛错 ⇒ **派发整体失败**，
# 两端却给出不同的失败原因文本 ⇒ 与 protocol README 记录的 `timeout: "0"`
# 事故同型（同一条契约，两台执行器一个跑一个拒）。
#
# ## 为什么 422 在本仓是「错的」而不只是「另一种」
#
# FastAPI 的 422 是**框架默认**，不是本仓的契约决定；node 侧的 400 是**手写
# 闸门**（`acceptExecution` 里逐条 `reject(400, ...)`）。协议闸（`schemas` 段）
# 两端都是 400 语义 ⇒ **422 是唯一一处「python 侧的行为由框架而非契约决定」**
# 的载荷面。
#
# ## 作用域纪律：**只改这一个路由**，不改全局
#
# 本仓其它端点（`/config/reload` 的 `ConfigReloadRequest`、`/logs` 等）**维持
# 422**——它们没有跨端对等面（python 独有端点），改它们纯属扩大影响面。
# 实现用 `route_class_override`（FastAPI ≥0.100 提供）：只给 `/execute` 这一个
# route 换 handler 类，**不装全局 exception_handler** ⇒ 全局 422 行为不变。
#
# ## 顺序纪律：这道闸**先于** `accept_execution`
#
# `ExecuteRequest` 的反序列化发生在 FastAPI 调用 endpoint **之前**，所以畸形
# 载荷根本进不了 `accept_execution` ⇒ 本闸是畸形载荷的**唯一**入口，必须
# 在这里给出 400。（`accept_execution` 内的其它 400 闸门管的是**类型合法**
# 但**取值非法**的载荷——例如 timeout 越界、gitRepo 协议不对——那些仍走
# `ExecutionRejected` 路径，两者共同构成 node 侧的完整 400 面。）
class ExecuteRequestRoute(APIRoute):
    """`/execute` 专用路由类：把 FastAPI 的 422 映射回协议语义的 400。

    **只作用于 `/execute`**（经 `route_class_override` 精确挂载）。
    其它端点不受影响，仍是 FastAPI 默认 422。
    """

    def get_route_handler(self):  # type: ignore[override]
        original_handler = super().get_route_handler()

        async def custom_route_handler(request: Request):
            try:
                return await original_handler(request)
            except RequestValidationError as exc:
                # 文案与 node 侧同形（node：`无效的 execute 请求（违反
                # executor-protocol 协议）：<字段>：<原因>`，见
                # `routes/execute.ts:744`）。本侧用 FastAPI 的第一条错误，
                # 字段路径取 `loc`（去掉最外层的 'body'，与 node 的 `where`
                # 同为「字段路径」语义）。
                first = exc.errors()[0] if exc.errors() else {}
                loc = first.get('loc') or ()
                # loc 形如 ('body', 'executionId') → 去掉 'body' 段。
                where = '.'.join(str(p) for p in loc[1:] if p != 'body') or '(root)'
                raise HTTPException(
                    status_code=400,
                    detail=(
                        '无效的 execute 请求（违反 executor-protocol 协议）：'
                        f'{where}：{first.get("msg", "请求体不符合协议")}'
                    ),
                ) from exc

        return custom_route_handler


# 用 `add_api_route`（而非装饰器）挂载：装饰器 `router.post()` 在本仓 FastAPI
# 版本（0.141.1）上不接受 `route_class_override` 参数，而 `add_api_route` 接受。
# 语义与 `@router.post('/execute', dependencies=[Depends(verify_token)])` 等价。
router.add_api_route(
    '/execute',
    execute,
    methods=['POST'],
    dependencies=[Depends(verify_token)],
    route_class_override=ExecuteRequestRoute,
)



async def reject_pulled_execution(execution_id: str, reason: str,
                                  traceparent: Optional[str] = None,
                                  attempt_seq: Optional[int] = None) -> None:
    """ARCH-32: pull 载荷领取被拒时补发 failed 回调——admin 侧不留僵尸
    RUNNING 行（既有 stale sweep 之前先收敛；fail-open 不抛出）。本路径
    未登记 live entry，派发世代由调用方从原始 pull 载荷显式传入。"""
    try:
        token = await get_current_token()
        _attempt_seq = _safe_attempt_seq(attempt_seq)
        await _send_callback_with_retry(
            build_admin_api_url('/executions/callback'),
            {
                'executionId': execution_id,
                'status': 'failed',
                # E-42（DEEP_REVIEW 0ef3bbe）：pull 领取被拒（容量竞态/429）的 failed
                # 回调旧版不发 failureReason，admin 侧靠 inferFailureReason 兜底。
                # 该场景既非 killed 也非某类 prepare 失败，枚举里最诚实的中性值是
                # 'unknown'（ExecutionFailureReason.UNKNOWN）；显式上报让 admin 端
                # 无需再猜，观测口径与 node 侧对齐。
                'failureReason': 'unknown',
                'errorMessage': f'执行器拒绝了拉取到的派发任务：{reason}',
                # ADR-017 阶段 3 / 协议 v6：行身份。本路径此前连 executorAddress
                # 都不带（per-execution 令牌路径，admin 从令牌即知行）；指纹是
                # **载荷侧**的行身份通道，与令牌路径无关，故在此补上——被拒派发
                # 的收敛回调也要能被归到正确执行器行。
                **_executor_callback_identity(),
                **({'traceparent': traceparent} if is_valid_traceparent(traceparent) else {}),
                **({'attemptSeq': _attempt_seq} if _attempt_seq is not None else {}),
            },
            token,
        )
        logger.warning('Pulled execution %s rejected: %s', execution_id, reason)
    except Exception as exc:  # pragma: no cover - best-effort 收敛
        logger.warning('Failed to send rejection callback for %s: %s',
                       execution_id, exc)


def _callback_retry_sleep_seconds(attempt: int, rng: Callable[[], float] = random.random) -> float:
    """E-44: 退避乘 (0.5 + rng) 抖动系数，避免多 executor 在同一 admin 窗口后
    同步重试（惊群）。范围对齐 node computeRetryBackoffMs 的 0.5~1.5。"""
    return CALLBACK_RETRY_BASE_DELAY_SECONDS * (2 ** (attempt - 1)) * (0.5 + rng())


async def _send_callback_with_retry(url: str, payload: dict, token: Optional[str]) -> bool:
    """Enqueue the terminal callback and flush the batch queue inline (O-20).

    Previously this POSTed ``json=[payload]`` per execution (one round-trip and
    one connection-pool open each). It now enqueues the payload and drains the
    queue in admin-acceptable batches (≤100/POST); the bounded retry + backoff
    and on-exhaustion persistence live in ``_send_callback_batch_with_retry`` /
    ``_flush_live_callbacks``. The synchronous "deliver-or-persist within this
    call" guarantee is preserved, so a transient admin outage still parks the
    payload on disk for the replay loop. The ``token`` arg is kept for signature
    compatibility; the flush re-signs with the token valid at send time (node
    admin-client parity).
    """
    enqueue_callback(payload)
    delivered = await _flush_live_callbacks()
    return bool(delivered)


# ---------------------------------------------------------------------------
# O-20 (parity with executor-node callback.ts pushCallback / processCallbacks):
# an in-memory terminal-callback batch queue.
#
# Previously every terminal result POSTed ``json=[payload]`` on its own — one
# HTTP round-trip (and one connection-pool open) per execution, so a burst of N
# finishing executions issued N callbacks. Node accumulates callbacks and the
# background thread flushes them in batches of up to 100 (admin hard-rejects
# batches larger than that). We mirror that shape:
#
#   - producers call ``enqueue_callback(payload)``; a later terminal result for
#     the same executionId supersedes an earlier queued one (the final state
#     wins — node pushCallback does the same map-lookup by executionId);
#   - ``_flush_live_callbacks()`` drains the queue in 100-item batches and posts
#     ``json=<items>`` with the SAME bounded retry + backoff as the single-item
#     path; a batch that exhausts its budget is persisted verbatim (the on-disk
#     replay already sends a ``payloads`` list as one batch), so terminal state
#     survives;
#   - the flush runs inline at the terminal-delivery point (the synchronous
#     "deliver-or-persist" guarantee the tests and the never-lose-a-terminal-
#     result semantics rely on), in the 1s retry loop, and once more at shutdown.
# ---------------------------------------------------------------------------
CALLBACK_LIVE_BATCH_SIZE = 100  # admin hard-rejects callback batches > 100
_live_callback_queue: list[dict] = []
_live_callback_lock = threading.Lock()


def _validate_callback_payload(payload: dict) -> None:
    """协议 SSOT 对账闸（本轮协议补全，descriptive / warn-only）。

    终态回调载荷（POST /executions/callback 的数组单条）由
    `packages/executor-protocol/protocol.json` 的 CallbackPayload 生成物校验。
    本文件此前有**五处**手拼 payload 字面量（_run_and_callback 主路径/异常路径、
    _push_killed_callback、fail_prepare_stage_executions_on_shutdown、
    reject_pulled_execution），字段形状/nullable 全靠注释互指——schema 闸
    （forbid 额外键 + 类型/枚举）让「新增字段先落协议再落实现」变成自动红线。

    为什么是 warn 而不是拦截：回调是终态的**唯一**结果通道，校验失败时把载荷
    扔掉等于把真实执行结果永久丢失（admin 侧另有 @IsIn/DTO 闸兜底）——对账
    失败只记 warn，载荷照发，线上语义逐字节不变。
    """
    try:
        ProtocolCallbackPayload.model_validate(payload)
    except ValidationError as exc:
        logger.warning(
            'Callback payload drifted from protocol.json CallbackPayload '
            '(sent anyway): %s — update packages/executor-protocol/protocol.json '
            'first when adding/changing callback fields',
            exc,
        )


def enqueue_callback(payload: dict) -> None:
    """Enqueue a terminal callback for batched delivery (node pushCallback
    parity). De-dupes by executionId: a later terminal result for the same
    execution supersedes an earlier queued one."""
    payload = _stamp_attempt_seq_from_live(payload)
    _validate_callback_payload(payload)
    execution_id = payload.get('executionId')
    with _live_callback_lock:
        if execution_id:
            for i, existing in enumerate(_live_callback_queue):
                if existing.get('executionId') == execution_id:
                    _live_callback_queue[i] = payload
                    return
        _live_callback_queue.append(payload)


def _drain_live_callback_queue(
        max_items: int = CALLBACK_LIVE_BATCH_SIZE) -> list[dict]:
    """Atomically pop up to ``max_items`` queued terminal callbacks."""
    with _live_callback_lock:
        if not _live_callback_queue:
            return []
        batch = _live_callback_queue[:max_items]
        del _live_callback_queue[:max_items]
        return batch


async def _send_callback_batch_with_retry(url: str, items: list[dict]) -> bool:
    """POST one batch (≤100) of terminal callbacks with the same bounded retry +
    backoff as the single-item path. Returns True only on 2xx. Terminal 4xx
    (not 401/408/429) is not retried — the whole batch is rejected by admin."""
    token = await get_current_token() or _get_callback_token()
    # node traceparentHeaderFor(requests): pick the first VALID queued traceparent.
    traceparent = next(
        (it['traceparent'] for it in items if is_valid_traceparent(it.get('traceparent'))), None)
    # B-2 parity: x-executor-address drives admin's per-executor rate limiting
    # (not per-egress-IP), so multi-executor NAT sharing never gets throttled.
    headers: dict = {}
    if traceparent:
        headers['traceparent'] = traceparent
    executor_address = _executor_callback_address()
    if executor_address:
        headers['x-executor-address'] = executor_address
    client = sched.get_http_client()  # O-24: shared per-loop pool
    last_error: Exception | None = None
    for attempt in range(1, CALLBACK_RETRY_ATTEMPTS + 1):
        try:
            response = await request_with_self_heal(
                client, 'post', url, token=token,
                headers=headers or None, json=items)
            if 200 <= response.status_code < 300:
                return True
            if (400 <= response.status_code < 500
                    and response.status_code not in (401, 408, 429)):
                logger.error('Callback batch rejected with HTTP %s (non-retryable); '
                             'giving up %d callback(s)', response.status_code, len(items))
                return False
            last_error = RuntimeError(
                f'callback batch failed with HTTP {response.status_code}')
            logger.warning('Callback batch attempt %d/%d failed: HTTP %s',
                           attempt, CALLBACK_RETRY_ATTEMPTS, response.status_code)
        except Exception as exc:
            last_error = exc
            logger.warning('Callback batch attempt %d/%d failed: %s',
                           attempt, CALLBACK_RETRY_ATTEMPTS, exc)
        if attempt < CALLBACK_RETRY_ATTEMPTS:
            await asyncio.sleep(_callback_retry_sleep_seconds(attempt))
    logger.error('Failed to send callback batch (%d item(s)) after %d attempts: %s',
                 len(items), CALLBACK_RETRY_ATTEMPTS, last_error)
    return False


async def _flush_live_callbacks() -> int:
    """Drain the in-memory queue into admin-acceptable batches (≤100/POST).
    Delivered batches are dropped; exhausted batches are persisted verbatim so
    the on-disk replay loop re-sends them. Returns the number of items
    delivered."""
    delivered = 0
    while True:
        batch = _drain_live_callback_queue()
        if not batch:
            break
        url = build_admin_api_url('/executions/callback')
        try:
            sent = await _send_callback_batch_with_retry(url, batch)
        except asyncio.CancelledError:
            # G3（审计轮 #15）：停机排水用 `wait_for(_flush_live_callbacks(), 10s)`，
            # 而单批重试预算是「3 次 × 10s + 退避」——admin 慢/不可达时必然超时被
            # 取消。此刻 batch 已被 `_drain_live_callback_queue()` 从内存队列摘走，
            # 取消会把它随协程销毁：既没发出、也没落盘，与「durability is the file」
            # 的承诺相反（同批 N 条终态里只有发起者自己那条被 `_run_and_callback`
            # 的 CancelledError 守卫单独持久化，其余全丢）。
            # 取消前先把整批写到磁盘，让 replay 循环接手。
            try:
                _persist_failed_callback(batch, url)
                logger.warning(
                    'Callback drain cancelled; persisted %d item(s) for replay instead of dropping them',
                    len(batch),
                )
            except Exception as exc:  # pragma: no cover - defensive
                logger.error('Failed to persist callback batch on cancel: %s', exc)
            raise
        if sent:
            delivered += len(batch)
        else:
            # E2 parity: park the whole batch on disk (replay sends it as one
            # `payloads` batch). Persistence must never crash the caller.
            try:
                _persist_failed_callback(batch, url)
            except Exception as exc:  # pragma: no cover - defensive
                logger.error('Failed to persist callback batch: %s', exc)
    return delivered


# ---------------------------------------------------------------------------
# E2 (parity with executor-node callback.ts): callback persistence + a
# background re-send loop + dead-lettering. When the bounded retry loop above
# is exhausted, the payload is written to <workDir>/callbacks/callback-*.json
# and a companion `<file>.meta` tracks the retry rounds; a background task
# periodically replays those files and moves them to callbacks/dead-letter/
# after CALLBACK_FILE_MAX_RETRIES failed rounds. Terminal results therefore
# survive executor restarts instead of being silently lost during a
# transient admin-api outage.
#
# Token policy (verified against node persistFailedCallbacks: node never
# stores credentials either — it queues the payload before post() added the
# Authorization header): the bearer token is deliberately NOT persisted. It
# is a dynamic per-executor credential that admin may rotate at any time;
# replay re-signs each request with the token that is valid at replay time
# (auth.get_current_token, falling back to the shared token), mirroring how
# fresh live callbacks are authenticated.
# ---------------------------------------------------------------------------

# E-05 (P2): replay rounds before dead-lettering. 轮数上限只防毒丸文件（永不可达
# 的回调被无限重发占满磁盘），真正的保护是"时长型预算"——下方指数退避（base 5s，
# cap 600s）配 150 轮上限，实算时长预算：
#   Σ_{k=0..149} min(5s·2^k, 600s) = 635s + 143×600s = 86435s ≈ 24.0h
# 足以覆盖 admin 的滚动升级窗口（期间 admin 完全不可达、回调只能排队）。
# node 侧 base 5s/cap 600s/150 轮同值 ⇒ 两侧逐字同量级（R14/task-53 前 python 是
# base 1s ≈ 23.6h，与本注释自称的「与 node 对齐」不符）。
CALLBACK_FILE_MAX_RETRIES = 150           # replay rounds before dead-lettering
CALLBACK_FILE_MAX_SIZE_BYTES = 64 * 1024 * 1024   # oversized payload guard
CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS = 1.0
CALLBACK_DRAIN_TIMEOUT_SECONDS = 10.0    # node stopCallbackThread drain cap
# E2/E-05: per-file exponential backoff between replay rounds (base * 2**retries,
# capped at 600s). cap 60→600 (node parity) 覆盖 admin 滚动升级窗口；
# dead-letter 轮数上限只防毒丸文件，时长预算约 24h 量级。
#
# R14/task-53：base 1.0 → 5.0，与 node ``CALLBACK_REPLAY_BACKOFF_BASE_MS`` 统一。
# 定夺依据（不是「为了整齐」）：两端重放的是**同一个** POST /executions/callback、
# 同一个 150 轮 / cap 600s 预算、同样 1s 一轮的扫描周期 ⇒ 语义逐字等价，没有
# 任何「python 的重放更便宜/更急」的理由。旧注释写「Base 1s matches node's
# fresh-failure cadence」是**过期的**：node 在 E-05 里已把 1s 改 5s（原固定 1s
# 间隔被判定为对 down admin 的无效猛打）。1s 的问题在多文件积压时最明显——
# admin 侧回调桶是 60/min/执行器，1s 一轮 × N 个文件会持续顶住恢复中的中台。
# 5s 只推迟前几轮（5/10/20/40/80/160/320s），尾部由同一个 600s cap 兜住。
CALLBACK_REPLAY_BACKOFF_BASE_SECONDS = 5.0
CALLBACK_REPLAY_BACKOFF_MAX_SECONDS = 600.0
DEAD_LETTER_COUNT_CACHE_TTL_SECONDS = 60.0

_callback_retry_task: Optional['asyncio.Task'] = None
_callback_retry_stop = threading.Event()
_callback_persistence_sequence = 0
_persistence_sequence_lock = threading.Lock()
# Dead-letter backlog cache: the retry sweep refreshes it every pass, so the
# heartbeat (and anything else) can read the count without rescanning the
# directory. [count, monotonic timestamp]; count < 0 = cache invalid.
_dead_letter_count_cache: list = [-1, 0.0]


def _callback_dir() -> Path:
    d = Path(settings.work_dir) / 'callbacks'
    d.mkdir(parents=True, exist_ok=True)
    return d


def _dead_letter_dir() -> Path:
    d = _callback_dir() / 'dead-letter'
    d.mkdir(parents=True, exist_ok=True)
    return d


# ---------------------------------------------------------------------------
# A6（DEEP_REVIEW §七）：死信目录定期对账（executor-node callback.ts 同语义）
#
# 死信此前是单向终点：文件进去就再也出不来。但两类死信的处置完全相反——
#   ① 重发预算耗尽（E-05，约 24h）：典型成因是 admin 长时间不可达。admin 恢复
#      后该执行可能仍是 RUNNING（admin 的 stale sweep 要等执行器心跳超时才跑），
#      此时回调是 admin 唯一能得知结果、并释放执行器槽位的通道，重发有价值。
#   ② 毒丸（>64MB / 坏 JSON）：重发永远失败，只等人来看。
# 区分二者必须问 admin「这条执行终态了没有」——GET /executors/:address/
# terminal-states 就是这个问句。处置分三层：终态→删；未终态且非毒丸→重发；
# 未终态但毒丸或救回次数用尽→保留待人工。
#
# 三条设计约束（与 node 侧一致，改这里前先读 node 的同名块注释）：
#   - 零死信则零请求：健康执行器不产生额外流量。
#   - 取不到就什么都不做：绝不把「没拿到终态清单」误读成「都没终态」。
#   - 救回次数有上限，否则执行行被删时会无限往返。
# ---------------------------------------------------------------------------

# 侧车后缀与 executor-node 的 src/dead-letter-sidecar.ts 保持一致：两端写同一
# 份磁盘布局，运维拿同一套命令即可排查。
DEAD_LETTER_SIDECAR_SUFFIX = '.deadletter.json'
DEAD_LETTER_RECONCILE_INTERVAL_SECONDS = 600.0
DEAD_LETTER_MAX_REQUEUES = 3
DEAD_LETTER_SINCE_SKEW_SECONDS = 300.0
DEAD_LETTER_MAX_LOOKBACK_SECONDS = 30 * 24 * 3600.0
DEAD_LETTER_RECONCILE_LIMIT = 500
# 超过此大小的死信不解析：多半就是「超大载荷」死信本身，为拿一个 executionId
# 去 parse 几十 MB 不划算。留给人工。
_DEAD_LETTER_MAX_PARSE_BYTES = 8 * 1024 * 1024


def _read_dead_letter_meta(payload_path: Path) -> Optional[dict]:
    """读死信侧车。缺失/损坏返回 None（对账据此退化为保守处置）。"""
    try:
        raw = json.loads(
            payload_path.with_name(payload_path.name + DEAD_LETTER_SIDECAR_SUFFIX
                                   ).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None
    requeues = raw.get('requeues')
    return {
        'reason': raw.get('reason') if isinstance(raw.get('reason'), str) else 'unknown',
        'poison': raw.get('poison') is True,
        'deadLetteredAt': raw.get('deadLetteredAt') if isinstance(raw.get('deadLetteredAt'), (int, float)) else 0,
        'requeues': int(requeues) if isinstance(requeues, (int, float)) and requeues >= 0 else 0,
    }


def _write_dead_letter_meta(payload_path: Path, meta: dict) -> None:
    try:
        payload_path.with_name(payload_path.name + DEAD_LETTER_SIDECAR_SUFFIX).write_text(
            json.dumps(meta), encoding='utf-8')
    except OSError:
        pass  # 侧车写不进去只影响对账精度，不影响 payload 本身


def _remove_dead_letter_meta(payload_path: Path) -> None:
    try:
        payload_path.with_name(payload_path.name + DEAD_LETTER_SIDECAR_SUFFIX).unlink()
    except OSError:
        pass


def _refresh_dead_letter_count() -> None:
    """Recount dead-letter files and stamp the cache. QA9: this is the only
    cache maintenance point — every dead-letter move happens inside
    retry_persisted_callbacks, which ends with this refresh on each sweep
    (1s cadence), so a separate invalidate hook had no reachable call site
    and was removed.

    A6: **排除 `.deadletter.json` 侧车**。上报的是「积压了多少条没送出去的
    回调」，侧车不是回调——不排除的话这个运维指标会凭空翻倍，而翻倍恰恰会
    掩盖对账的真实效果（对账删 payload 时连带删侧车，指标本该降一半）。"""
    try:
        count = sum(1 for p in _dead_letter_dir().iterdir()
                    if p.is_file() and not p.name.endswith(DEAD_LETTER_SIDECAR_SUFFIX))
    except OSError:
        count = 0
    _dead_letter_count_cache[0] = count
    _dead_letter_count_cache[1] = time.monotonic()


def get_dead_letter_count() -> int:
    """Current dead-letter backlog size (regular-file count, node
    getDeadLetterCount parity). Served from the cache the retry sweep keeps
    fresh (it refreshes at the end of every pass, so dead-letter moves are
    visible without any invalidate hook); a cache older than the TTL (or the
    never-computed initial value) is recomputed lazily so the heartbeat never
    scans a huge directory on every tick."""
    count, cached_at = _dead_letter_count_cache
    if count < 0 or time.monotonic() - cached_at > DEAD_LETTER_COUNT_CACHE_TTL_SECONDS:
        _refresh_dead_letter_count()
    return _dead_letter_count_cache[0]


def _persist_giving_up(payload: dict, url: str) -> None:
    """Give-up wrapper around _persist_failed_callback: persistence failures
    must never escalate into the caller's terminal path — the result was
    already reported as lost in the logs at that point."""
    try:
        _persist_failed_callback(_stamp_attempt_seq_from_live(payload), url)
    except Exception as exc:  # pragma: no cover - defensive
        logger.error('Callback persistence failed: %s', exc)


def _persist_failed_callback(payload, url: str) -> Optional[Path]:
    """Write an undeliverable callback payload to <workDir>/callbacks/.

    Node parity: the file holds ONLY the admin-acceptable payload batch (no
    Authorization header, no dynamic token) — replay re-signs at send time.
    ``payload`` is either a single callback dict or a list of them (O-20 batch:
    a whole 100-item batch that exhausted its retry budget is parked verbatim and
    replayed as one ``payloads`` list). Returns the payload file path, or None
    when persistence itself failed (nothing more can be done; the result was
    already logged).

    **H-4：文件名唯一性由随机部分保证，序号只作可读性前缀。**

    旧格式 ``callback-{ms}-{seq}.json`` 的 ``seq`` 来自**进程内**计数器
    （``_callback_persistence_sequence``，由 ``threading.Lock`` 保护）⇒ 同机两个
    执行器实例（共享同一 ``WORK_DIR``）在同一毫秒取到**同一个 seq** ⇒ 文件名逐字
    相同 ⇒ 后者 ``filename.unlink()`` + ``tmp.rename(filename)`` **覆盖**前者 ⇒
    前者的终态回调**永久丢失** ⇒ 中台侧任务永远停在 RUNNING。

    修法是**结构性**的：唯一性不再依赖「进程内计数器 + 锁」，而是由
    ``uuid4().hex`` 保证——**跨进程天然安全**（不需要任何锁），碰撞概率可忽略
    （122 bit）。序号保留在文件名里（``callback-{ms}-{seq}-{uuid8}.json``）纯粹为了
    排障时能看出写入顺序；**它不再参与唯一性判定**。

    兼容性：没有任何代码按文件名解析序号（仓内唯一的文件名消费面是
    ``startswith('callback-')`` / ``endswith('.json')`` 的前缀后缀判定，以及
    ``callback-*.json`` glob——三者对新旧格式一律成立）⇒ **无需兼容期**。
    旧的 ``callback-{ms}-{seq}.json`` 文件仍能被重发循环正常识别并重放。
    """
    global _callback_persistence_sequence
    try:
        callback_dir = _callback_dir()
        with _persistence_sequence_lock:
            sequence = _callback_persistence_sequence
            _callback_persistence_sequence += 1
        # H-4：唯一性由 uuid 段保证；seq 段只作可读性前缀（写序），**不参与**
        # 唯一性判定 ⇒ 跨进程/跨实例天然安全，无需任何跨进程锁。
        # 取 12 个 hex（48 bit）而不是 8 个（32 bit）：碰撞概率按生日界随文件数
        # 平方增长，32 bit 在 ~1 万个文件时已到 1% 量级（不能叫「可忽略」）；
        # 48 bit 在 10^6 文件时仍 < 2e-4。
        unique = uuid.uuid4().hex[:12]
        filename = callback_dir / (
            f'callback-{int(time.time() * 1000)}-{sequence}-{unique}.json')
        tmp = filename.with_name(filename.name + '.tmp')
        payloads = payload if isinstance(payload, list) else [payload]
        tmp.write_text(json.dumps({'url': url, 'payloads': payloads}, ensure_ascii=False), encoding='utf-8')
        # Windows rename-over-existing is not atomic-safe; unlink first.
        # H-4：文件名已含 uuid ⇒ 正常路径下**不可能**命中已存在的文件；这个
        # unlink 只是防御性残留（唯一名让覆盖窗口彻底关闭）。
        if filename.exists():
            filename.unlink()
        tmp.rename(filename)
        # The replay backoff counts from "last attempt" — the just-failed
        # live POSTs already consumed the round-trip time, so the stored
        # persistedAt is backdated by one gate interval and the sweep can
        # retry immediately instead of sleeping a full gate on a payload
        # that has already been waiting through the live retry budget.
        persisted_at = int((time.time() - CALLBACK_REPLAY_BACKOFF_BASE_SECONDS - 1) * 1000)
        meta_path = filename.with_name(filename.name + '.meta')
        meta_path.write_text(
            json.dumps({'retries': 0, 'persistedAt': persisted_at}), encoding='utf-8')
        logger.info('Persisted failed callback to %s', filename)
        return filename
    except OSError as exc:
        logger.error('Failed to persist callbacks: %s', exc)
        return None


def _write_retry_count(filepath: Path, retries: int,
                       dead_letter_requeues: Optional[int] = None) -> None:
    """Bump the .meta retry counter. ``updatedAt`` doubles as the
    last-attempt timestamp for the per-file replay backoff gate.

    A6: ``deadLetterRequeues`` 未显式给出时**保留原值**——对账重新入队只改
    retries，不能顺手把「已经被救过几次」抹掉（那样毒丸文件会无限往返）。"""
    try:
        if dead_letter_requeues is None:
            dead_letter_requeues = _read_retry_meta(filepath).get('deadLetterRequeues', 0)
        filepath.with_name(filepath.name + '.meta').write_text(
            json.dumps({'retries': retries,
                        'updatedAt': int(time.time() * 1000),
                        'deadLetterRequeues': dead_letter_requeues}), encoding='utf-8')
    except OSError as exc:
        logger.warning('Failed to update retry counter for %s: %s', filepath, exc)


def _read_retry_meta(filepath: Path) -> dict:
    """A6: 读 .meta 的原始 dict（retries / updatedAt / deadLetterRequeues）。
    缺失或损坏一律回落为空 dict——调用方已有各自的兜底。"""
    try:
        raw = json.loads(filepath.with_name(filepath.name + '.meta').read_text(encoding='utf-8'))
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def _replay_backoff_elapsed(filepath: Path, meta: dict, retries: int) -> bool:
    """True when the per-file exponential backoff since the last attempt has
    expired. The last-attempt timestamp is the .meta ``updatedAt`` (or the
    original ``persistedAt``, or the file mtime as a last resort); base*2**n
    grows with the failure count and is capped so a long backlog still
    cycles. node 侧 ``retryFailedCallbacks`` 有同一道门控（base 5s/cap 600s），
    R14/task-53 起两侧 base 同值 5s（旧注释「node has no gate — it resends
    every second」是 E-05 之前的描述，已过期）。"""
    now_ms = time.time() * 1000
    last_attempt_ms = None
    for key in ('updatedAt', 'persistedAt'):
        value = meta.get(key)
        if isinstance(value, (int, float)) and value > 0:
            last_attempt_ms = value
            break
    if last_attempt_ms is None:
        try:
            last_attempt_ms = filepath.stat().st_mtime * 1000
        except OSError:
            return True
    gate_ms = min(
        CALLBACK_REPLAY_BACKOFF_BASE_SECONDS * (2 ** retries),
        CALLBACK_REPLAY_BACKOFF_MAX_SECONDS,
    ) * 1000
    return (now_ms - last_attempt_ms) >= gate_ms


def _dead_letter_callback_file(filepath: Path, reason: str, poison: bool = False) -> None:
    """Move a permanently-failed callback file to dead-letter/ (node parity):
    the retry loop stops resending it, but the payload stays on disk for
    manual inspection/replay.

    A6: ``poison`` 标记载荷本身是否不可送达（超大 / 坏 JSON）——它决定对账
    能不能把文件救回重发队列（见 ``reconcile_dead_letter_files``）。同时在
    payload 旁写一个侧车，记下 reason / poison / 时间 / 已被救回次数。"""
    requeues = _read_retry_meta(filepath).get('deadLetterRequeues') or 0
    try:
        requeues = int(requeues)
    except (TypeError, ValueError):
        requeues = 0
    try:
        target = _dead_letter_dir() / filepath.name
        if target.exists():
            target.unlink()
        # requeues 由 live .meta 携带（重新入队时写入），跨「死信→重发→再死信」
        # 循环继承，救回次数才不会被无限重置。
        filepath.rename(target)
        _write_dead_letter_meta(target, {
            'reason': reason,
            'poison': bool(poison),
            'deadLetteredAt': int(time.time() * 1000),
            'requeues': requeues,
        })
        logger.warning('Callback file %s moved to dead-letter after %s; manual replay required',
                       filepath.name, reason)
    except OSError as exc:
        # Last resort: at least stop retrying it.
        try:
            filepath.unlink()
        except OSError:
            pass
        logger.error('Failed to move callback file %s to dead-letter: %s', filepath, exc)
    try:
        filepath.with_name(filepath.name + '.meta').unlink()
    except OSError:
        pass  # meta may not exist


async def _replay_persisted_callback_file(filepath: Path, requests: list[dict], url: str) -> bool:
    """One replay attempt of a persisted callback file, re-signed with the
    token that is valid NOW (node replays through admin-client.post, which
    attaches the current credential)."""
    token = await get_current_token() or _get_callback_token()
    # O-24: shared per-loop pool (replay sends the whole persisted batch).
    response = await request_with_self_heal(
        sched.get_http_client(), 'post', url, token=token, json=requests)
    # CALLBACK-3XX：同 _send_callback_with_retry —— 只有 2xx 才算投递成功。
    # 旧判据「< 400」会把 3xx 当成功，调用方随即 unlink 持久化文件，
    # 载荷永久丢失（重定向目标并非 admin）。
    if 200 <= response.status_code < 300:
        return True
    raise RuntimeError(f'回调重放失败，HTTP 状态码 {response.status_code}')


async def retry_persisted_callbacks() -> int:
    """Scan <workDir>/callbacks/ and replay persisted payloads. Returns the
    number of files successfully delivered (dead-letter moves are counted
    separately in logs). Mirrors node retryFailedCallbacks: per-file retry
    budget via the .meta counter, dead-letter on exhaustion, dead-letter for
    corrupt/unparseable poison files, and the oversized-payload hard stop."""
    callback_dir = _callback_dir()
    delivered = 0
    try:
        files = sorted(p for p in callback_dir.iterdir()
                       if p.is_file() and p.name.startswith('callback-') and p.name.endswith('.json'))
    except OSError:
        return 0
    for filepath in files:
        if _callback_retry_stop.is_set():
            break
        try:
            raw_meta = {}
            try:
                raw_meta = json.loads(
                    filepath.with_name(filepath.name + '.meta').read_text(encoding='utf-8'))
                if not isinstance(raw_meta, dict):
                    raw_meta = {}
            except (OSError, ValueError):
                raw_meta = {}
            retries = raw_meta.get('retries')
            if not isinstance(retries, int) or retries < 0:
                retries = 0
            if retries >= CALLBACK_FILE_MAX_RETRIES:
                _dead_letter_callback_file(filepath, f'{retries} failed retry rounds', False)
                continue
            if filepath.stat().st_size > CALLBACK_FILE_MAX_SIZE_BYTES:
                _dead_letter_callback_file(filepath, 'oversized payload', True)
                continue

            # Parse + validate BEFORE the backoff gate: a corrupt/poison file
            # must dead-letter on the first sweep (node dead-letters on
            # SyntaxError regardless of cadence), never idle behind a gate.
            data = json.loads(filepath.read_text(encoding='utf-8'))
            # executor-python writes {"url": ..., "payloads": [...]}; a bare
            # list is accepted for manual hand-repair / cross-format replay.
            if isinstance(data, list):
                data = {'payloads': data}
            url = data.get('url') or build_admin_api_url('/executions/callback')
            requests = data.get('payloads')
            if not isinstance(requests, list) or not requests:
                raise ValueError('空的载荷批次')
            if not _replay_backoff_elapsed(filepath, raw_meta, retries):
                continue  # per-file exponential backoff not yet expired

            try:
                await _replay_persisted_callback_file(filepath, requests, url)
            except Exception:
                # node parity: an in-flight replay interrupted by shutdown is
                # "already durable" — do not count it as a failed round, the
                # next process replays it from scratch.
                if _callback_retry_stop.is_set():
                    continue
                next_retries = retries + 1
                _write_retry_count(filepath, next_retries)
                if next_retries >= CALLBACK_FILE_MAX_RETRIES:
                    _dead_letter_callback_file(filepath, f'{next_retries} failed retry rounds', False)
                continue
            delivered += 1
            filepath.unlink()
            try:
                filepath.with_name(filepath.name + '.meta').unlink()
            except OSError:
                pass  # meta may not exist
            logger.info('Retried and removed %s', filepath)
        except (ValueError, json.JSONDecodeError):
            # Corrupt/unparseable poison files would never succeed —
            # dead-letter them instead of burning a re-send forever.
            _dead_letter_callback_file(filepath, 'corrupt payload', True)
        except OSError as exc:
            logger.warning('Failed to retry callback file %s: %s', filepath.name, exc)
    _refresh_dead_letter_count()
    return delivered


async def _fetch_terminal_states(address: str, since_ms: float) -> Optional[set]:
    """问 admin「这些执行终态了没有」。

    返回已终态的 executionId 集合；**拿不到（不可达 / 响应形状不对）返回
    None**——调用方据此整体放弃本轮，绝不退化成「空集合」（那等于说"都没
    终态"，会把毒丸文件一股脑推回重发队列）。"""
    from urllib.parse import quote, urlencode
    # ADR-017 阶段 3：指纹随机器面上报（服务端据此唯一定位本行）。
    # 采集器 `get_device_fingerprint` 已在本模块顶部模块级 import——此处原有的
    # 函数内重复 import 已随之删除（同款模块级风格见 main.py / scheduler.py /
    # commands.py）。
    since_iso = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(since_ms / 1000))
    # ADR-017 阶段 3：带上指纹，服务端据此唯一定位本行（pull 允许同地址多行
    # 并存）；采集失败不带该参数，服务端 legacy 路径，行为与引入前一致。
    _fp = get_device_fingerprint()
    _params = {'since': since_iso, 'limit': DEAD_LETTER_RECONCILE_LIMIT}
    if _fp:
        _params['deviceFingerprint'] = _fp
    path = (f'/executors/{quote(address, safe="")}/terminal-states?'
            + urlencode(_params))
    token = await get_current_token() or _get_callback_token()
    # O-24: shared per-loop pool.
    response = await request_with_self_heal(
        sched.get_http_client(), 'get', build_admin_api_url(path), token=token)
    if response.status_code >= 400:
        logger.warning('Terminal-states reconciled failed: HTTP %s', response.status_code)
        return None
    from auth import _unwrap_envelope
    try:
        payload = _unwrap_envelope(response.json())
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    items = payload.get('items')
    if not isinstance(items, list):
        logger.warning('Terminal-states response has no items array — treating as unavailable')
        return None
    terminal = {it.get('executionId') for it in items
                if isinstance(it, dict) and isinstance(it.get('executionId'), str)}
    if payload.get('hasMore') is True:
        logger.warning('Terminal-states page is partial (%d items, hasMore=true); '
                       'remaining dead-letter files handled next round', len(terminal))
    return terminal


async def reconcile_dead_letter_files() -> dict:
    """对账一轮死信目录。返回处置计数（与 node reconcileDeadLetters 同形）。

    见上方块注释的三条设计约束。零死信时一个请求都不发。"""
    result = {'scanned': 0, 'deleted': 0, 'requeued': 0, 'kept': 0,
              'orphans': 0, 'skipped': 0, 'fetched': -1, 'hasMore': False}
    dead_dir = Path(settings.work_dir) / 'callbacks' / 'dead-letter'
    try:
        entries = list(dead_dir.iterdir())
    except OSError:
        return result  # 目录不存在 = 零死信（刻意不 mkdir：只读动作不造目录）

    payloads = [p for p in entries
                if p.is_file() and p.name.startswith('callback-')
                and p.name.endswith('.json')
                and not p.name.endswith(DEAD_LETTER_SIDECAR_SUFFIX)]
    payload_names = {p.name for p in payloads}

    # 孤儿侧车：payload 已被 TTL 清理（maintenance 的 sweep 不认识侧车）。
    for entry in entries:
        if not entry.name.endswith(DEAD_LETTER_SIDECAR_SUFFIX):
            continue
        owner = entry.name[:-len(DEAD_LETTER_SIDECAR_SUFFIX)]
        if owner in payload_names:
            continue
        try:
            entry.unlink()
            result['orphans'] += 1
        except OSError:
            pass
    if not payloads:
        return result  # 健康路径：零死信 → 零请求

    items = []
    oldest_ms = time.time() * 1000
    for payload in payloads:
        try:
            stat = payload.stat()
        except OSError:
            continue
        meta = _read_dead_letter_meta(payload)
        result['scanned'] += 1
        # 侧车缺失（老版本留下的死信）时用文件 mtime 当水印起点。
        oldest_ms = min(oldest_ms, (meta or {}).get('deadLetteredAt') or stat.st_mtime * 1000)
        if stat.st_size > _DEAD_LETTER_MAX_PARSE_BYTES:
            result['skipped'] += 1
            continue
        try:
            data = json.loads(payload.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            result['skipped'] += 1
            continue
        if isinstance(data, dict):
            data = data.get('payloads')
        if not isinstance(data, list):
            result['skipped'] += 1
            continue
        ids = [row.get('executionId') for row in data
               if isinstance(row, dict) and isinstance(row.get('executionId'), str)]
        if not ids:
            result['skipped'] += 1
            continue
        items.append({'path': payload, 'ids': ids,
                      'poison': bool((meta or {}).get('poison')),
                      'requeues': int((meta or {}).get('requeues') or 0)})
    if not items:
        return result

    since_ms = max(oldest_ms - DEAD_LETTER_SINCE_SKEW_SECONDS * 1000,
                   time.time() * 1000 - DEAD_LETTER_MAX_LOOKBACK_SECONDS * 1000)
    address = settings.executor_address_public or settings.executor_address
    try:
        terminal = await _fetch_terminal_states(address, since_ms)
    except Exception as exc:  # 对账失败绝不能影响重发主循环
        logger.warning('Dead-letter reconciliation failed: %s', exc)
        return result
    if terminal is None:
        logger.warning('Dead-letter reconciliation skipped: terminal states unavailable; '
                       'dead-letter files left untouched')
        return result
    result['fetched'] = len(terminal)

    for item in items:
        path = item['path']
        if all(execution_id in terminal for execution_id in item['ids']):
            # admin 早有终态 —— 再发一次也只会被幂等丢弃。
            try:
                path.unlink()
                _remove_dead_letter_meta(path)
                result['deleted'] += 1
                logger.info('Dead-letter %s dropped: admin already recorded a terminal state',
                            path.name)
            except OSError as exc:
                result['skipped'] += 1
                logger.warning('Failed to drop reconciled dead-letter %s: %s', path.name, exc)
            continue

        if not item['poison'] and item['requeues'] < DEAD_LETTER_MAX_REQUEUES:
            # admin 仍未终态：回调是它唯一的结果通道，救回重发队列。
            try:
                live = _callback_dir() / path.name
                path.rename(live)
                _remove_dead_letter_meta(path)
                _write_retry_count(live, 0, item['requeues'] + 1)
                result['requeued'] += 1
                logger.warning('Dead-letter %s re-queued for retry (attempt %d/%d): '
                               'admin has no terminal state yet',
                               path.name, item['requeues'] + 1, DEAD_LETTER_MAX_REQUEUES)
            except OSError as exc:
                result['skipped'] += 1
                logger.warning('Failed to re-queue dead-letter %s: %s', path.name, exc)
            continue

        result['kept'] += 1
    _refresh_dead_letter_count()
    return result


_dead_letter_reconcile_state = {'last': 0.0, 'in_flight': False,
                                'interval': DEAD_LETTER_RECONCILE_INTERVAL_SECONDS}


def set_dead_letter_reconcile_interval(seconds: float) -> None:
    """测试用：把对账周期注入为 0 以强制每轮都对账。"""
    _dead_letter_reconcile_state['interval'] = seconds


async def _maybe_reconcile_dead_letters() -> None:
    """A6: 死信对账的节流入口（低频、只读、失败无副作用）。停机排空期间不跑——
    那时不该再发起新的 admin 请求。"""
    state = _dead_letter_reconcile_state
    if _callback_retry_stop.is_set() or state['in_flight']:
        return
    if time.monotonic() - state['last'] < state['interval']:
        return
    state['in_flight'] = True
    state['last'] = time.monotonic()
    try:
        await reconcile_dead_letter_files()
    except Exception as exc:  # 对账失败绝不能影响重发主循环
        logger.warning('Dead-letter reconciliation error: %s', exc)
    finally:
        state['in_flight'] = False


async def callback_retry_task() -> None:
    """Background re-send loop (node processCallbacks parity): replays
    persisted callbacks every CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS until
    stopped. The stop flag is polled between sweeps (and checked per file),
    so the shutdown drain only ever waits for one in-flight replay."""
    logger.info('Starting callback retry task')
    try:
        while not _callback_retry_stop.is_set():
            try:
                # O-20: drain the in-memory batch queue (kill-path + any
                # fire-and-forget producer) before replaying on-disk files.
                await _flush_live_callbacks()
                await retry_persisted_callbacks()
                # A6: 死信对账（默认 10min 一次；零死信时零请求）
                await _maybe_reconcile_dead_letters()
            except Exception as exc:  # never let the sweep die
                logger.error('Callback retry error: %s', exc)
            if _callback_retry_stop.is_set():
                break
            await asyncio.sleep(CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS)
    finally:
        logger.info('Callback retry task stopped')


def start_callback_retry_task() -> None:
    """node startCallbackThread parity (idempotent re-entry guard). Must be
    called from the running event loop (lifespan)."""
    global _callback_retry_task
    if _callback_retry_task is not None and not _callback_retry_task.done():
        return
    _callback_retry_stop.clear()
    _callback_retry_task = asyncio.create_task(callback_retry_task())


# E2: dead-letter backlog report — same provider pattern as the E1 liveness
# report above (node registerDeadLetterCountProvider(getDeadLetterCount)).
sched.register_dead_letter_count_provider(get_dead_letter_count)


async def stop_callback_retry_task() -> None:
    """Shutdown drain (node stopCallbackThread parity): give the in-flight
    sweep a bounded window to finish (it may be mid-POST), then cancel.
    Payloads that could not be delivered simply stay on disk for the next
    process's replay — durability is the file, not the loop."""
    global _callback_retry_task
    task = _callback_retry_task
    if task is None:
        return
    _callback_retry_stop.set()
    try:
        await asyncio.wait_for(asyncio.shield(task), timeout=CALLBACK_DRAIN_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass
    except asyncio.CancelledError:
        raise
    except Exception:
        pass
    _callback_retry_task = None
    # O-20: one last best-effort flush of the in-memory batch queue before exit
    # (node stopCallbackThread drain parity). Anything still undelivered is
    # persisted to disk by _flush_live_callbacks so the next process replays it.
    try:
        await asyncio.wait_for(_flush_live_callbacks(),
                               timeout=CALLBACK_DRAIN_TIMEOUT_SECONDS)
    except (asyncio.TimeoutError, Exception):
        pass
    # O-24: close the shared per-loop HTTP clients.
    try:
        await sched.aclose_http_clients()
    except Exception:
        pass


async def _push_killed_callback(executionId: str,
                               attempt_seq: Optional[int] = None) -> None:
    """E4: push the terminal killed callback for an execution that never got
    a live process (queued/prepare stage). The kill endpoint already marked
    ``killed_callback_pushed`` and removed the registry entry; the background
    ``_run_and_callback`` sees the flag and skips its own callback, so admin
    receives exactly one terminal result. ``attempt_seq`` is passed explicitly
    because the live entry is already gone at this point."""
    admin_api_url = _get_admin_api_url()
    if not admin_api_url:
        return
    payload = {
        'executionId': executionId,
        'status': 'failed',
        'errorMessage': '已按中台请求终止该执行',
        'failureReason': 'killed',
        'executorAddress': _executor_callback_address(),
        # ADR-017 阶段 3 / 协议 v6：被杀的终态回调同样盖章行身份。
        **_executor_callback_identity(),
    }
    if attempt_seq is not None:
        payload['attemptSeq'] = attempt_seq
    # O-20: enqueue into the batch queue and flush inline — the kill endpoint
    # (and its tests) expect the terminal result delivered-or-persisted here.
    enqueue_callback(payload)
    await _flush_live_callbacks()


#: 收尾 flush 的等待上限（秒）。RT-LOG 的 5 处收尾原本是
#: `asyncio.create_task(final_flush())` —— fire-and-forget，事件循环一关
#: （`asyncio.run` 返回 / 进程退出）这个任务就被取消在 connect_tcp 里，
#: httpx 的协程没人 await ⇒ RuntimeWarning 被 pytest 的 `filterwarnings=error`
#: 升级成 teardown ERROR，随机归罪到无关用例（R13 实测整套 5 次红 4 次；
#: R12 pristine 基线同样复现）。收尾 flush 本来就有 5s 的推送超时，
#: 这里给 2s 上限：正常路径毫秒级完成，异常路径最多多等 2s 也不会丢日志
#: （未发完的片由 pusher 自己的丢弃记账留 marker）。
_FLUSH_ON_EXIT_TIMEOUT_SECONDS = 2.0


async def _flush_log_stream_bounded(pusher) -> None:
    """有界地等待收尾 flush；失败/超时只记 debug，绝不向上抛。

    语义与原来的 fire-and-forget **一致**（都不影响任务的终态返回），区别只在
    于「把协程跑完再返回」而不是「扔给事件循环后不管」——后者在事件循环关闭时
    会留下未 await 的 connect_tcp 协程，被 warnings-as-errors 抓成 flake。
    """
    try:
        # 用 `asyncio.timeout`（3.11+）而不是 `wait_for`：后者是本仓多个用例的
        # 观测点（`captured['wait_for_timeouts']` 记录任务执行等待的预算），
        # 收尾 flush 的等待不该混进那个序列里。
        async with asyncio.timeout(_FLUSH_ON_EXIT_TIMEOUT_SECONDS):
            await pusher.final_flush()
    except (asyncio.TimeoutError, asyncio.CancelledError):
        logger.debug('[execute] final log-stream flush timed out after %.1fs',
                     _FLUSH_ON_EXIT_TIMEOUT_SECONDS)
    except Exception as err:  # noqa: BLE001 - 收尾尽力而为
        logger.debug('[execute] final log-stream flush failed: %s', err)


def _spawn_background(coro) -> None:
    """Keep a strong reference to a fire-and-forget task (R4-C P2)."""
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


@router.post('/executions/{executionId}/kill', dependencies=[Depends(verify_token)])
async def kill_execution(executionId: str):
    """E4 (改动1 port, node execute.ts:847-895 parity): admin's killExecution
    only flipped the DB row; the task kept running on this executor. Admin
    calls ``POST api/executions/:executionId/kill`` with the shared token and
    a 3s timeout (task.service.ts notifyExecutorKill).

    Response shape is field-for-field node's: running/known → 200 ``{ok:true}``
    (process tree killed, or cancellation flagged for the background flow);
    not in the live registry → 404 ``{ok:false}`` (never accepted / already
    terminal — admin treats both as done and ignores any late callback)."""
    entry = get_live_execution(executionId)
    if entry is None:
        # 不在运行表中（从未领取 / 已结束 / 已清理）
        return JSONResponse(status_code=404, content=_kill_body(False))

    if entry.terminal_result_ready or entry.shutdown_swept:
        # Round 255（node kill 端点 workerFinished 分支同义）：任务已经跑完，
        # 只是终态产物上传/回调投递还在途——proc=None 并不代表「还没开始」。
        # 这里绝不能补推 killed 回调（会与在途的 success/failed 终态形成双回调，
        # 且先到的 killed 会让中台把成功执行记成手动终止）；也不改
        # killed_by_request（否则 `_run_and_callback` 会把已定结果二次改写）。
        # admin 对已完成执行的 kill 按 200 受理，迟到回调由中台终态守卫忽略。
        #
        # `shutdown_swept` 同样属于「终态所有权已交给 worker」：停机
        # kill_running_task_processes 已摘走 proc，但 worker 还没走到
        # _run_and_callback 的 terminal_result_ready 置位点；这个窗口里 admin
        # kill 若走排队分支，会抢在自然 success 前补推 killed 并 unregister。
        logger.info(
            'Kill ignored (terminal result already produced or shutdown sweep owns it): %s',
            executionId,
        )
        return _kill_body(True)

    entry.killed_by_request = True
    entry.cancelled = True

    proc = entry.proc
    if proc is not None:
        # 已 spawn：终止整个进程树（复用 _kill_process_tree）。子进程死亡后
        # run_task 自然走失败返回，_run_and_callback 据 killed_by_request 推送
        # failureReason=killed 的终态回调并摘除注册表条目——与 node 的
        # "close 事件走 runTask 失败路径" 一致，这里不重复推送。
        # Round 257：admin 的 notifyExecutorKill 客户端超时是 3s，reap 只给
        # 1s，避免 D 状态子进程把 kill 请求本身拖超时；回收失败由 worker 的
        # 后续 proc.wait() 兜底。
        await _kill_process_tree(
            proc, reap_timeout=KILL_ENDPOINT_REAP_TIMEOUT_SECONDS)
        return _kill_body(True)

    # 排队/prepare（尚未 spawn）：立刻收尾——推送一次 killed 回调（后台任务，
    # 不阻塞 admin 的 3s 超时）、摘除注册表，并**立即归还容量槽位**。
    # 旧实现把 decrement 全押在后台 _run_and_callback 的 finally 上，而后台
    # 任务要等 _get_task_lock(task_id)（同任务串行）才进 run_task——若同任务
    # 前一个执行还在跑，kill 后槽位会长期挂在账本上， Heartbeat 报满、admin
    # 停止派发，直到前一个执行结束。现在 kill 即释放（幂等标志防止 finally
    # 重复扣减）：
    if not entry.killed_callback_pushed:
        entry.killed_callback_pushed = True
        _spawn_background(_push_killed_callback(executionId, entry.attempt_seq))
    if not entry.slot_released:
        entry.slot_released = True
        sched.decrement_running()
    unregister_live_execution(executionId)
    return _kill_body(True)


def _build_cancel_terminal_payload(
        req: 'ExecuteRequest', entry: Optional['_LiveExecution']) -> dict:
    """EXEC-CANCEL-1：停机取消时用**已可得**信息构造的最小终态载荷。

    只填 admin 必需字段 + 一个既有枚举的 failureReason（协议校验 @IsIn 会拒掉
    非法取值并让整批回调 4xx 放弃，所以绝不自造新值）：

      * ``killed``——admin 已请求终止（kill 端点置了 killed_by_request），分类与
        _push_killed_callback / 正常 killed 收尾一致；
      * ``unknown``——停机宽限到期被树杀的**运行期**执行（signal 退出，node
        abortFailureReason(executor_shutdown, running, signaled) 同值）；
      * ``executor_restart``——其余情形都是执行器自身停机（本函数只被停机取消
        路径调用），与 fail_prepare_stage_executions_on_shutdown 同款取值。
    """
    failed_by_request = entry is not None and entry.killed_by_request
    shutdown_signaled = bool(entry is not None and entry.shutdown_tree_killed)
    payload = {
        'executionId': req.executionId,
        'status': 'failed',
        'errorMessage': _truncate_error_message(
            '任务进程树已按中台请求终止' if failed_by_request
            else '执行器停机，终态回传在任务执行/产物上传阶段被取消（已落盘待重放）'
        ),
        'failureReason': (
            'killed' if failed_by_request
            else ('unknown' if shutdown_signaled else 'executor_restart')
        ),
        'executorAddress': _executor_callback_address(),
        **_executor_callback_identity(),
    }
    if entry is not None and entry.traceparent:
        payload['traceparent'] = entry.traceparent
    return payload


async def _run_and_callback(req: ExecuteRequest, entry: Optional['_LiveExecution'] = None):
    if entry is None:
        entry = get_live_execution(req.executionId)
    # E6 (node task-worker.ts 同任务串行 parity): task.id groups executions —
    # same-task executions queue on a per-task lock instead of concurrently
    # racing prepare/venv/run. QA4: the key comes from the single
    # _derive_task_key derivation, shared with run_task's .venvs/<id> path
    # and the E8 live-protection snapshot below. The lock covers run_task
    # only — the terminal callback POSTs after release, mirroring node where
    # the worker slot is freed by onComplete before the callback thread
    # delivers.
    # 第十一轮审计 R6（P0/P1）：非法 task.id 必须在进入 per-task 锁 / run_task
    # 之前就被截住。用 executionId 作为占位锁键（只是 dict 键，不进路径），把异常
    # 交给下方既有 `except Exception` 失败通道 → failed 回调；绝不抛未捕获 500，
    # 也不留下 live 注册条目（finally 的 unregister 照常执行）。
    task_key_error: Exception | None = None
    try:
        task_id = _derive_task_key(req)
    except UnsafeTaskKeyError as exc:
        task_id = req.executionId
        task_key_error = exc
    if entry is not None and task_key_error is None:
        entry.task_id = task_id
    cb_secret_redactor = SecretStreamRedactor.from_secrets(req.secrets)
    try:
        async with _get_task_lock(task_id):
            try:
                if task_key_error is not None:
                    raise task_key_error
                result = await run_task(req, entry)
                raw_err = result.get('errorMessage')
                safe_err = cb_secret_redactor.redact_text(raw_err) if isinstance(raw_err, str) else raw_err
                payload = {
                    'executionId': req.executionId,
                    'status': 'success' if result.get('success') else 'failed',
                    'exitCode': result.get('exitCode'),
                    'logs': result.get('logs'),
                    'errorMessage': _truncate_error_message(safe_err),
                    'durationMs': result.get('durationMs'),
                    'executorAddress': _executor_callback_address(),
                    **_executor_callback_identity(),
                }
                if entry is not None and entry.traceparent:
                    payload['traceparent'] = entry.traceparent
                # BUG-10: 运行期失败（依赖/Git/运行时）细分类，未命中不设
                # reason（admin inferFailureReason 兜底，旧语义不变）
                if not result.get('success'):
                    reason = _refine_failure_reason(str(safe_err or ''))
                    if reason is not None:
                        payload['failureReason'] = reason
                # FR-12/AC-12a（python_task_multiversion）：解释器失败的结构化
                # 留痕。只有任务侧真的产出了 result（解释器获取失败）才挂上——
                # 既有路径没有 result 键，payload 形状对存量任务零变化。
                if isinstance(result.get('result'), dict):
                    payload['result'] = result['result']
            except asyncio.CancelledError:
                # EXEC-CANCEL-1：停机 worker-flush 窗口耗尽时取消可能落在
                # **run_task** 段（被杀子进程 D 状态 / 日志落盘慢）。CancelledError
                # 是 BaseException，穿不过下面的 `except Exception`——payload 从
                # 未构造 ⇒ 终态既不投递也不落盘，admin 侧一直挂 RUNNING 直到
                # stale sweep，真实 killed/executor_restart 分类永久丢失。这里用
                # 已可得信息构造最小终态载荷并落盘（下个进程重放），然后**必须**
                # re-raise（取消语义不能被吞掉）；`finally` 的 decrement_running
                # 与最外层的 unregister_live_execution 照常执行。
                #
                # Round 257：若 `killed_callback_pushed` 已置（kill 端点的排队/
                # prepare 路径，或 fail_prepare 停机清扫），该 executionId 的终态
                # 已由另一个所有者推送/落盘。这里再落一条会给下个进程制造同一
                # executionId 的第二份重放（admin 虽以终态条件 UPDATE 幂等收敛，
                # 但 duplicate 计数/审计噪音以及「旧回合无 attemptSeq 的重放抢
                # 新回合」风险都不该由取消路径制造）。只跳过落盘，不跳过 re-raise。
                if entry is None or not entry.killed_callback_pushed:
                    from routers.diagnostics_metrics import record_job_outcome
                    record_job_outcome('cancelled')
                    payload = _build_cancel_terminal_payload(req, entry)
                    _persist_giving_up(
                        payload, build_admin_api_url('/executions/callback'))
                else:
                    logger.info(
                        'Cancel terminal callback not persisted '
                        '(killed callback already owned): %s',
                        req.executionId,
                    )
                raise
            except Exception as exc:
                safe_exc_msg = cb_secret_redactor.redact_text(str(exc)) or ''
                payload = {
                    'executionId': req.executionId,
                    'status': 'failed',
                    'errorMessage': _truncate_error_message(safe_exc_msg),
                    'executorAddress': _executor_callback_address(),
                    **_executor_callback_identity(),
                }
                if entry is not None and entry.traceparent:
                    payload['traceparent'] = entry.traceparent
                # BUG-10: prepare 阶段异常（git/venv/pip/uv）细分类
                # EXEC-02 / P2-6：prepare 超时等显式 catch 自带结构化码时优先——
                # 执行器在发生地就知道归因，不让文本二次猜测把它覆盖掉。
                reason = getattr(exc, 'failure_reason', None)
                if reason is None:
                    reason = _refine_failure_reason(safe_exc_msg)
                if reason is not None:
                    payload['failureReason'] = reason
            finally:
                # Round 255：run_task 段已经结束（返回/异常/取消均已在这里
                # 收敛）——从这一刻起该执行不再是「排队/prepare」，而是终态
                # 结果已定、只差产物上传/回调投递。kill 端点与停机 prepare 清扫
                # 都依赖这个标记把「回调在途」与「尚未开始」分开。
                if entry is not None:
                    entry.terminal_result_ready = True
                if entry is not None and entry.slot_released:
                    # E4-kill：kill 端点已在排队/prepare 路径立即释放槽位，
                    # 这里绝不重复 decrement_running（并发下会吃掉别的任务
                    # 的槽位；counter 的 max(0,...) 只防下溢不防误扣）。
                    pass
                else:
                    if entry is not None:
                        entry.slot_released = True
                    sched.decrement_running()

        if entry is not None and entry.killed_callback_pushed:
            # E4: the kill endpoint already pushed the terminal killed callback
            # for this execution — sending another would race admin's terminal
            # transition guard with a redundant (and possibly misleading) one.
            from routers.diagnostics_metrics import record_job_outcome
            record_job_outcome('cancelled')
            logger.info('Callback skipped (killed callback already pushed): %s',
                        req.executionId)
            return

        if entry is not None and entry.killed_by_request:
            # E4 (node runTask parity): the process tree was killed by admin
            # request — classify the failure callback accordingly instead of
            # surfacing the raw exit-code/-signal text.
            payload['status'] = 'failed'
            payload['errorMessage'] = '任务进程树已按中台请求终止'
            payload['failureReason'] = 'killed'
        elif (entry is not None and entry.shutdown_tree_killed
              and payload.get('status') == 'failed'
              and not payload.get('failureReason')
              # Round 257：只有 signal 退出（POSIX 负退出码）才可能是停机
              # SIGKILL。`kill_running_task_processes` 的「预检 returncode=None
              # → 树杀 → 复查」三步之间，worker 的 proc.wait() 可能先被唤醒并
              # 抢先构造回调——此时 shutdown_tree_killed 还未来得及撤销。
              # 用 task 自己产出的 exitCode 作第二道判据：POSIX 非负 = 自然退出，
              # 不得被 unknown 覆盖（admin 本可按 exitCode 兜底成 script_error）。
              # win32 的 taskkill 退出码不是 POSIX signal，保持既有 unknown 归因。
              and not (sys.platform != 'win32'
                       and isinstance(payload.get('exitCode'), int)
                       and payload['exitCode'] >= 0)):
            # 停机宽限到期：执行器自己 SIGKILL 了进程树（不是 admin kill，也
            # 不是任务文本失败）。signal 退出没有可分类文本，node 侧
            # abortFailureReason(executor_shutdown, running, signaled) 的既有
            # 取值是 unknown；必须显式上报——否则 admin 按 exitCode=-9 的兜底
            # 会误判成 script_error（把运维停机写成用户脚本错误）。
            #
            # 只在没有具体分类时兜底：进程可能在「returncode 预检 → 实际树杀」
            # 的竞态窗口里自然退出（例如任务自身依赖安装失败），此时
            # `_refine_failure_reason` 已给出 dependency_install_failed /
            # runtime_missing 等具体码，绝不能被 unknown 覆盖。
            payload['failureReason'] = 'unknown'

        from routers.diagnostics_metrics import record_job_outcome
        if payload.get('failureReason') == 'killed':
            record_job_outcome('cancelled')
        elif payload.get('failureReason') == 'timeout':
            record_job_outcome('timeout')
        else:
            record_job_outcome(str(payload.get('status') or 'failed'))

        admin_api_url = _get_admin_api_url()
        if admin_api_url:
            # E3: dynamic-capable token (node callback.ts post() parity) with
            # 401 self-heal inside _send_callback_with_retry; the settings
            # snapshot stays as the fallback for .env-file-only deployments
            # where os.environ carries nothing.
            token = await get_current_token() or _get_callback_token()
            # NETOPT-D P3-3（node execute-task-report.ts parity）：停机 drain
            # 期间跳过终态 artifacts 收集/上传。gather 的上传预算（≤20 个 ×30s）
            # 可能吃掉 worker-flush 窗口——已构造的终态回调若还在队列里，会随
            # 进程退出丢失；停机路径的产物清单价值远低于终态回调本身。只做
            # 「进入前跳过」：上传已开始时仍走既有取消 → 落盘重放语义，绝不
            # 强行中断在途 PUT。
            if _is_shutting_down():
                logger.warning(
                    'Artifacts collection/upload skipped (executor shutting down): %s',
                    req.executionId,
                )
            else:
                # FEAT-05: 收集 <work_dir>/artifacts/ 并 PUT 上传，把清单随终态回调
                # 上报。best-effort —— 任何异常只记日志，绝不阻塞/污染任务终态。
                try:
                    artifact_manifest = await gather_artifacts_for_callback(
                        req.executionId,
                        Path(settings.work_dir) / req.executionId,
                        admin_api_url,
                        token,
                    )
                    if artifact_manifest:
                        payload['artifacts'] = artifact_manifest
                except asyncio.CancelledError:
                    # EXEC-CANCEL-1：取消落在**产物段**（≤20 个 ×30s 的 PUT）——
                    # 与 run_task 段同款缺口：`except Exception` 接不住 BaseException，
                    # 载荷已构造但永远不会走到下面的发送分支。跳过未完成的产物上传
                    # 是安全的（artifacts 是可选字段），直接把已构造的终态载荷落盘
                    # 再 re-raise，交给下个进程重放。
                    _persist_giving_up(
                        payload, build_admin_api_url('/executions/callback'))
                    raise
                except Exception as art_err:  # noqa: BLE001
                    logger.warning(
                        "artifacts collection/upload failed (non-blocking) for %s: %s",
                        req.executionId, art_err,
                    )
            try:
                # O-20: the terminal payload goes through the batch queue
                # (enqueue + inline flush, delivered-or-persisted within this
                # call). _send_callback_with_retry is still the call site —
                # it now enqueues into the queue and flushes the batch inline,
                # preserving the synchronous terminal-delivery guarantee.
                await _send_callback_with_retry(
                    build_admin_api_url('/executions/callback'),
                    payload,
                    token,
                )
            except asyncio.CancelledError:
                # QA8: 停机 worker-flush 窗口耗尽被取消——投递已不可能，至少把
                # 终态载荷落盘交给下个进程重放（否则该执行只能等 admin 的
                # stale sweep 修复，真实 killed/timeout 分类随之丢失）。
                _persist_giving_up(
                    payload,
                    build_admin_api_url('/executions/callback'),
                )
                raise
    finally:
        # E1: terminal (callback sent or given up) — stop reporting liveness.
        unregister_live_execution(req.executionId)


# P3-14（执行器服务审计，2026-10-26）：prepare 阶段子进程输出的内存累积上限
# （与任务输出的 MAX_LOG_MEMORY_CHARS 同量级；marker 文案对齐任务侧截断标记，
# admin 的 LOG_TRUNCATION_MARKER（/\[\s*(?:logs\s+)?truncated\b/i）可命中）。
PREPARE_LOG_MEMORY_CHARS = 10_000_000
PREPARE_LOG_TRUNCATION_MARKER = (
    f'\n...[logs truncated in memory after {PREPARE_LOG_MEMORY_CHARS} chars]...'
)


async def _run_uv(args: list[str], timeout_seconds: float, *, env: dict[str, str] | None = None) -> tuple[int | None, str]:
    """Run a uv subprocess with combined output captured.

    R4-C P2: plain `asyncio.wait_for(proc.communicate(), ...)` leaves the uv
    process running as an orphan when it times out — kill it explicitly first.
    P3（executor 一致性审计）：超时收尾从 ``proc.kill()``（只杀直接子进程）
    升级为 ``_kill_process_tree``——uv 会再 spawn 自己的子进程（python 下载、
    解包等），直接 kill 留下孤儿树。对齐 node run-command.ts 超时走
    killProcessTree 的做法。前提：子进程必须自带进程组（POSIX 由 spawn 的
    ``start_new_session=True`` 建立，与任务子进程同款；EXEC-02 之前是
    preexec_fn=os.setsid），否则 killpg 会命中执行器自己
    所在的进程组；win32 无所谓——taskkill /T 按 pid 树走，不依赖进程组。

    P3-14：输出捕获从 ``communicate()``（全量驻留内存，无上限）改为流式
    readline 的 bounded 累积——超过 PREPARE_LOG_MEMORY_CHARS 后丢弃后续
    输出并附截断标记（对齐任务输出的 bounded 语义与 node runCommand 的
    CAP 上限形态）。坏字节按 UTF-8 replace 解码（与旧 communicate 的
    decode 口径一致）；超长单行（理论可达：uv 报错不带换行）由
    readline 的保护上限截断为一条（任务侧 MAX_STREAM_LINE_BYTES 同源
    问题，此处失败面只是 prepare 报错文案，无需树杀）。
    """
    # P2-6：POSIX 上给 uv 独立进程组（树杀前提）+ 与任务同款的 RLIMIT——prepare
    # 子进程（uv/uv pip）此前完全在资源上限之外。
    # EXEC-02：这两件事都不再走 ``preexec_fn``（fork 后 exec 前跑 Python，在多线程
    # 执行器里有死锁面）：进程组由 ``start_new_session=True``（内核/posix_spawn
    # 层，child 零 Python）建立，RLIMIT 由 ``task_launcher.py``（新 exec 的单线程
    # 解释器）施加后再 execvpe 真实命令。
    spawn_kwargs = {} if sys.platform == 'win32' else {'start_new_session': True}
    spawn_args = build_launcher_cmd(args, _prepare_rlimit_limits(timeout_seconds))
    proc = await asyncio.create_subprocess_exec(
        *spawn_args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=env,
        # limit= 传给 StreamReader：单行超过它 readline 会抛 ValueError——
        # 捕获后按"流不可信"截断收尾（与任务侧语义一致），绝不漏成未处理异常。
        limit=MAX_STREAM_LINE_BYTES,
        **spawn_kwargs,
    )
    captured: list[str] = []
    captured_chars = 0
    truncated = False

    # P3-14：流式 bounded 累积。生产路径 spawn 恒带 stdout=PIPE；个别测试
    # 桩（_FakeUvProc 等 40+ 处既有替身）只模拟 communicate()/wait() 而无
    # stdout 属性——对无 stdout 的句柄回落旧 communicate() 语义（语义等价：
    # 桩的输出本来就小，不经过 bounded 路径）。
    if getattr(proc, 'stdout', None) is None:
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
        except asyncio.TimeoutError:
            await _kill_process_tree(proc)
            try:
                await proc.wait()
            except Exception:
                pass
            raise
        return proc.returncode, (out.decode('utf-8', errors='replace') if out else '')

    async def _drain() -> None:
        nonlocal captured_chars, truncated
        assert proc.stdout is not None
        while True:
            try:
                raw_line = await proc.stdout.readline()
            except ValueError:
                # 单行超 limit：丢弃该行剩余部分，继续 drain 到 EOF，
                # 进程正常收尾（prepare 失败面只是错误文案）。
                truncated = True
                try:
                    await proc.stdout.read(-1)
                except Exception:
                    pass
                continue
            if not raw_line:
                return
            line = raw_line.decode('utf-8', errors='replace')
            if captured_chars < PREPARE_LOG_MEMORY_CHARS:
                captured.append(line)
                captured_chars += len(line)
            else:
                truncated = True

    # 非正常终止（超时 / 取消）的统一收尾。shield 让内部 gather 在外层被
    # 取消时依旧存活，所以两个 task 都必须主动 cancel 并 gather 回收；uv
    # 还会 spawn 下载/解包的孙进程，只 cancel 不算收尸——必须整树杀 + reap，
    # 否则孤儿继续写共享 venv。取消与超时在资源泄漏上等价，两条分支共用
    # 这一份，避免只改一处再次漂移。
    drain_task = None
    wait_task = None

    async def _abort_and_reap() -> None:
        nonlocal drain_task, wait_task
        # 清理本身每一步都吞异常（含 CancelledError），绝不覆盖原始异常。
        for task in (drain_task, wait_task):
            if task is not None:
                try:
                    task.cancel()
                except BaseException:  # noqa: BLE001 - best effort
                    pass
        try:
            await asyncio.gather(drain_task, wait_task, return_exceptions=True)
        except BaseException:
            pass
        try:
            await _kill_process_tree(proc)
        except BaseException:
            pass
        try:
            await proc.wait()
        except BaseException:  # noqa: BLE001 - reap 失败不掩盖原始取消/超时
            pass

    try:
        drain_task = asyncio.ensure_future(_drain())
        wait_task = asyncio.ensure_future(proc.wait())
        try:
            # (drain, wait) 同一截止时间——A-1 同款组合（任务等待路径的
            # 超时对象必须覆盖整个生命周期，不能只盖流）。
            await asyncio.wait_for(
                asyncio.shield(asyncio.gather(drain_task, wait_task)),
                timeout=timeout_seconds,
            )
        except asyncio.TimeoutError:
            await _abort_and_reap()
            raise
        except BaseException:
            await _abort_and_reap()
            raise
    except asyncio.TimeoutError:
        raise
    out = ''.join(captured)
    if truncated:
        out += PREPARE_LOG_TRUNCATION_MARKER
    return proc.returncode, out


def _venv_python_bin(venv_dir: Path) -> Path:
    """venv 内解释器路径（平台相关布局，W-02 follow-up 的单一来源）。"""
    if sys.platform == 'win32':
        return venv_dir / 'Scripts' / 'python.exe'
    return venv_dir / 'bin' / 'python'


def _read_pyvenv_cfg(venv_dir: Path) -> dict[str, str] | None:
    """读 `<venv>/pyvenv.cfg` 为 key→value 字典；缺失/损坏返回 None。

    `maintenance._read_pyvenv_cfg` 是同一实现的副本（那边用它做"这个解释器
    还有没有 venv 依赖"的引用扫描）。刻意不共享：maintenance 明确避免 import
    routers.execute（模块级注释说明了那个依赖方向会成环）。格式是 CPython
    冻结的 `key = value` 文本，两份实现都不该有演化空间。
    """
    try:
        raw = (venv_dir / 'pyvenv.cfg').read_text(encoding='utf-8', errors='replace')
    except (OSError, ValueError):
        return None
    parsed: dict[str, str] = {}
    for line in raw.splitlines():
        if '=' not in line:
            continue
        key, _, value = line.partition('=')
        parsed[key.strip().lower()] = value.strip()
    return parsed or None


def _venv_reuse_problem(venv_dir: Path, python_bin: Path,
                        python_version: str | None) -> str | None:
    """venv 目录存在但**不可用**时返回原因；健康则返回 None（可复用）。

    为什么需要这一步（lead 实测确认的生产事故类缺陷）：`uv venv` 建出的环境里，
    `bin/python` / `Scripts/python.exe` 只是约 600KB 的 shim，真正的解释器仍在
    缓存池里，依赖记在 `pyvenv.cfg` 的 `home = <UV_PYTHON_INSTALL_DIR>/cpython-…`。
    池里那个目录一旦被回收/换卷/清空，venv 当场报废（实测重跑：
    `No Python at '...'`，exit 103）。而 `venv_dir.exists()` 依旧为真，于是旧逻辑
    会"复用"一个死 venv，任务在 exec 阶段以一个令人费解的退出码失败——既不是
    干净的 interpreter_unavailable，也把 D14（不回退宿主）的语义搅浑。

    纯文件系统判定，**不 spawn 任何进程**（准备阶段的每一毫秒都在任务超时预算
    里）。任何读取/解析异常都按"不可用"处理——宁可多重建一次 venv，也不复用
    一个可能已死的环境。
    """
    if not python_bin.exists():
        return f'the venv python executable is missing ({python_bin})'
    cfg = _read_pyvenv_cfg(venv_dir)
    if cfg is None:
        return 'pyvenv.cfg is missing or unreadable'
    home = cfg.get('home')
    if not home:
        return 'pyvenv.cfg has no "home" entry (cannot tell which interpreter backs it)'
    if not Path(home).exists():
        return f'the interpreter it was built from no longer exists ({home})'
    if python_version is not None:
        # 版本不匹配 = 目录键撞车或 venv 是别的版本建的：必须重建，否则
        # AC-15b（不受 PATH 影响、必须用声明版本）被静默违反。
        recorded = cfg.get('version_info') or Path(home).name
        if not _version_matches(recorded, python_version):
            return (
                f'it was built for Python {recorded!r} but the task declares {python_version!r}'
            )
    return None


def _version_matches(recorded: str, requested: str) -> bool:
    """`recorded` 是否为 `requested` 的补丁版本（3.12.11 属于 3.12）。

    取首个 `X.Y[.Z]` 形状的 token 比对主.次；解析不出来时保守判定为**不匹配**
    （触发一次重建，代价只是重装依赖，远小于用错版本跑任务）。"""
    match = re.search(r'(\d+)\.(\d+)', recorded or '')
    if not match:
        return False
    return f'{match.group(1)}.{match.group(2)}' == requested


async def ensure_venv(
    venv_dir: Path,
    requirements: list[str],
    *,
    python_version: str | None = None,
    should_cancel: Optional[Callable[[], bool]] = None,
    venvs_root: Path | None = None,
) -> Path:
    """Create/reuse a virtual environment with uv and install dependencies. Returns python executable path.

    FR-15/AC-15a/b（python_task_multiversion）：新增 **keyword-only**
    `python_version`。

      * `None` → argv 与改造前**逐字节一致**：`uv venv --no-project <dir>`
        （兼容红线 §4.1 / AC-10a：存量任务的 venv 创建行为零变化）。
      * 非空 → 先经 `interpreters.ensure_version()` 拿到**池内绝对路径**，再
        `uv venv --python <abs_path> --no-project <dir>`。

    A-5（P2）：keyword-only `should_cancel`——kill 已下达时抛 _PrepareCancelled
    中断收敛（入口、venv 建成后 / pip install 前各一个检查点；单次 uv 子进程
    仍跑完自己的超时切片，不追求即时杀线程）。

    D8 硬约束：**venv 阶段绝不触发下载**。两道保障——
      1. 传给 uv 的是解析后的绝对路径，不是裸版本号（裸版本号会触发 uv 的
         "缺则自动下载"语义）；
      2. uv 环境带 `UV_PYTHON_DOWNLOADS=manual`（`_build_uv_env`），缺版本时
         uv 直接拒绝而不是偷偷下载，绕过 D13 全局单下载队列成为不可能。
    下载只发生在 `ensure_version()` 这个受控入口里（独立超时预算 + per-version
    锁 + 全局单下载队列）。

    复用前会校验 venv 是否**仍然可用**（`_venv_reuse_problem`）：健康的 venv
    照旧直接复用（AC-16b 的性能语义不变，不产生任何 uv 调用），损坏的（解释器
    被回收、pyvenv.cfg 损坏、版本不符）**删除后重建**而不是带着它往下跑。
    """
    # Validate before spawning even the venv phase. This keeps malformed or
    # credential-bearing registry configuration out of every uv subprocess.
    # 第十一轮审计 R6（P0/P1）：在任何 fs 操作（existsSync/rmtree）之前断言
    # venv_dir 是 `.venvs` 的直接子目录——run_task 已断言一次，这里保证
    # ensure_venv 未来被其它调用方复用时失败清理也不会递归删到外部目录。
    if venvs_root is not None:
        _resolved_venvs_root = Path(venvs_root).resolve()
        _resolved_venv_dir = venv_dir.resolve()
        if _resolved_venv_dir.parent != _resolved_venvs_root \
                or _resolved_venv_dir.name != venv_dir.name:
            raise UnsafeTaskKeyError(
                f'不安全的 venv 目录：{venv_dir} 解析为 {_resolved_venv_dir}，'
                f'不是 {_resolved_venvs_root} 的直接子目录'
            )
    registry_url = _validate_registry_url(settings.pypi_registry_url)
    # DEEP-AUDIT B·2.2：可选附加索引（PYPI_EXTRA_INDEX_URL）——设置时以
    # --extra-index-url 追加，让「私有源 + 官方源」同时可见（缓解私有源
    # 无上游、公共包必失败的部署陷阱）。校验与 PYPI_REGISTRY_URL 同源；
    # 不设（''）则下方 argv 与之前逐字节一致。
    extra_registry_url = _validate_registry_url(settings.pypi_extra_index_url)
    install_env = _build_uv_env(venv_dir.parent / '.uv-cache')

    def _check_cancelled() -> None:
        if should_cancel is not None and should_cancel():
            raise _PrepareCancelled()

    # W-02 follow-up (windows-findings): venv layout is platform-specific —
    # win32 uses Scripts\python.exe, POSIX uses bin/python. The old hardcoded
    # bin/python made every requirements-bearing task fail on Windows.
    python_bin = _venv_python_bin(venv_dir)

    # NFR-03 纵深防御：版本号要进 uv argv 与 `.venvs/<key>` 路径，先过白名单正则。
    # 正常链路里 admin DTO 已校验（FR-06b），这里是执行器侧的最后一道——
    # 一个畸形值（"3.7.9"、"../x"、"--index-url"）在这里就终止，绝不进 argv。
    if python_version is not None and not RUNTIME_VERSION_PATTERN.fullmatch(str(python_version)):
        raise RuntimeError(f'无效的 runtimeVersion（期望 X.Y 格式）：{python_version!r}')

    # A-5 检查点：spawn uv 之前。
    _check_cancelled()

    if venv_dir.exists():
        problem = _venv_reuse_problem(venv_dir, python_bin, python_version)
        if problem:
            # 重建是安全的：venv 里只有依赖安装结果，requirements 会重新装回来。
            logger.warning(
                'Discarding the cached venv %s and rebuilding it: %s', venv_dir, problem,
            )
            shutil.rmtree(venv_dir, ignore_errors=True)
        else:
            # 2026-10-31：命中即续期 mtime（LRU 语义），与 executor-node
            # `execute.ts::ensurePythonVenv` 逐条对等。
            #
            # 为什么必须做：`.venvs/<name>` 的回收只看目录 mtime（maintenance
            # 的 `('.venvs','venvs')` 分片 TTL 清扫，默认 7 天），而**两个写面
            # 都不会在"纯复用"时刷新它**：
            #   · `uv venv` 命中已存在的环境只打印 hint 后退出，不改目录 mtime；
            #   · `uv pip install` 会刷新，但只有 requirements 非空时才跑。
            # 于是"只声明 runtimeVersion、无依赖"的任务每 7 天必被删一次并重建；
            # 若解释器池同期被 LRU 回收，重建还要重新下载 250MB——正是本特性要
            # 根治的那件事。pkg_cache 对同类问题用的是 utime 续期
            # （`_try_copy_from_cache`），这里补齐同款语义。
            #
            # 续期失败不影响命中语义（best-effort）：最坏情况退回"按创建时间
            # 过期"，不 fail 任务。
            try:
                os.utime(venv_dir, None)
            except OSError:
                pass  # best-effort：续期失败只影响回收时机，不影响可用性

    if not venv_dir.exists():
        venv_args = [UV_BIN, 'venv']
        pool_python_registered: str | None = None
        try:
            if python_version is not None:
                # 已缓存的 venv 直接复用，不需要解释器池参与（AC-16b：同版本复用，
                # 不重复探测/下载）；只有真要新建 venv 时才解析解释器。
                pool_python = await _ensure_interpreter(
                    str(python_version), timeout=_interpreter_download_timeout()
                )
                venv_args.extend(['--python', str(pool_python)])
                # NETOPT-6②：`uv venv` 进行中该池目录还没有任何 venv 的 pyvenv.cfg
                # home 指向它（venv 依赖扫描覆盖不了这个窗口），先登记防并发 LRU
                # 回收；venv 建成后由 pyvenv.cfg home 接管，失败清理后自然解除。
                _register_live_pool_interpreter(str(pool_python))
                pool_python_registered = str(pool_python)
            # 兼容红线 §4.1：无版本分支的剩余 argv 与改造前逐字节相同。
            venv_args.extend(['--no-project', str(venv_dir)])
            logger.info(f'Creating venv with uv: {venv_dir}')
            try:
                code, out = await _run_uv(venv_args, UV_VENV_TIMEOUT_SECONDS, env=install_env)
            except asyncio.TimeoutError:
                # R4-C P2: a timed-out `uv venv` leaves a half-built directory behind;
                # the `if not venv_dir.exists()` check would then silently reuse the
                # broken venv forever. Remove it before surfacing the failure.
                shutil.rmtree(venv_dir, ignore_errors=True)
                raise RuntimeError(f'uv venv 超时（{UV_VENV_TIMEOUT_SECONDS}s 后已杀掉 uv 进程）')
            except Exception:
                shutil.rmtree(venv_dir, ignore_errors=True)
                raise
            if code != 0:
                shutil.rmtree(venv_dir, ignore_errors=True)
                raise RuntimeError(f'uv venv 执行失败：{_truncate_error_message(out)}')
        finally:
            # NETOPT-6②：成功 → pyvenv.cfg home 已指向池目录（依赖扫描接管）；
            # 失败 → venv 已删/未建成，无依赖者。严格按是否已登记 1:1 解除。
            if pool_python_registered is not None:
                _unregister_live_pool_interpreter(pool_python_registered)

    # A-5 检查点：venv 已建好、尚未 pip install——kill 命中即不再装依赖
    # （半成品 venv 留给下次 _venv_reuse_problem 重建，无需特殊清理）。
    _check_cancelled()
    if requirements:
        _validate_requirements(requirements)
        logger.info(f'Installing {len(requirements)} packages into {venv_dir}')
        install_args = [
            UV_BIN, 'pip', 'install',
            '--python', str(python_bin),
        ]
        # Use the explicitly configured credential-free private PyPI index.
        # Validate again here because tests/config reloads may mutate settings
        # after startup; never put a credential-bearing URL into uv argv.
        if registry_url:
            install_args.extend(['--index-url', registry_url])
        # DEEP-AUDIT B·2.2：可选附加索引——与 --index-url 并存（uv 会聚合两处
        # 的发行版；版本选择规则 uv 内建：同版本多索引时按索引声明顺序优先）。
        if extra_registry_url:
            install_args.extend(['--extra-index-url', extra_registry_url])
        install_args.extend(requirements)
        code, out = await _run_uv(install_args, UV_PIP_TIMEOUT_SECONDS, env=install_env)
        if code != 0:
            # DEEP-AUDIT B·2.2：失败信息带上实际生效的索引配置——此前只有
            # "uv pip install failed: ..."，当私有源为「替换默认索引、无上游」
            # 时，"私有源中不存在该包"这一最常见根因对用户完全不可见。
            # 截断必须作用于**拼装后的最终消息**（前缀+索引提示+uv 输出）：
            # 只截 out 会把提示段挤出 4096 DTO 预算，完整输出场景整条失败
            # 回调会被 admin ParseArrayPipe 拒收（R4-C P2 同型回归）。
            index_hint = _pypi_index_hint(registry_url, extra_registry_url)
            raise RuntimeError(
                _truncate_error_message(
                    f'uv pip install 执行失败{index_hint}：{out}'
                )
            )

    return python_bin


async def run_task(req: ExecuteRequest, entry: Optional['_LiveExecution'] = None) -> dict:
    started_at = time.monotonic()
    if entry is None:
        entry = get_live_execution(req.executionId)
    # E4: kill landed before the background flow even started — the kill
    # endpoint already pushed the terminal callback; do no work at all.
    if entry is not None and entry.cancelled:
        return {
            'success': False,
            'logs': '',
            'exitCode': None,
            'errorMessage': '已按中台请求终止该执行',
            'durationMs': int((time.monotonic() - started_at) * 1000),
        }
    # Working directory
    work_dir = Path(settings.work_dir) / req.executionId
    # S6/Q11: path traversal guard — executionId must not escape the base work_dir
    base = Path(settings.work_dir).resolve()
    resolved = work_dir.resolve()
    if not str(resolved).startswith(str(base) + os.sep) and resolved != base:
        raise HTTPException(status_code=400, detail='无效的 executionId：检测到路径穿越')
    # 与 node `ensureLogDir`（mkdirSync(..., {mode: LOG_DIR_MODE}) + chmod）同款：
    # mkdir 的 mode 受 umask 削减，故仍在其后补一次 chmod——既覆盖 umask 极端值，
    # 也覆盖「升级前已存在的 0755 旧目录」。日志文件就落在这个目录里。
    work_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    # S6/Q11: 0o700 权限收紧。NETOPT-6⑩ 注释如实化：同 UID 下 chmod **挡不住
    # 兄弟任务读本目录**（执行器进程与所有任务进程同一属主，DAC 对同 UID
    # 无隔离意义）；bwrap profile 的 `--ro-bind / /` 更是把其余任务目录只读
    # 挂入沙箱。跨任务的实际隔离来自**可写面收敛**——0o700 + 私有 .tmp +
    # bwrap 下除本 work_dir 外全盘只读，任务无法**篡改**兄弟目录；但不承诺
    # "读不到"。真正的跨任务读隔离需要 per-task uid 映射（user namespace
    # 内逐任务映射独立 uid），属行为变更，列残差待拍板。
    try:
        os.chmod(work_dir, stat.S_IRWXU)  # 0o700
    except Exception as chmod_err:
        logger.warning("chmod work_dir failed (non-critical): %s", chmod_err)

    # FEAT-05: 预建产物目录约定 <work_dir>/artifacts/（先校验非符号链接），供任务写入
    # 截图/报表等；best-effort，失败不阻断（收集阶段目录不存在则视为无产物）。
    _ensure_safe_artifacts_dir(work_dir)

    # --- Git version binding: if task specifies gitRepo, clone/checkout to work dir ---
    git_repo: str | None = req.task.get('gitRepo') or req.task.get('git_repo')
    git_commit: str | None = req.task.get('gitCommit') or req.task.get('git_commit')
    git_branch: str = req.task.get('gitBranch') or req.task.get('git_branch') or 'main'
    if git_repo:
        # R2-1（T3-P0 / D3）：六道闸已抽成 `_validate_git_repo_task`，与 accept
        # 路径**共用同一份实现**。本处（prepare）调用它既是**防御性复查**
        # （accept 已经拦过一遍），也是**唯一权威**——闸门只有一份实现，
        # 两侧不可能分叉。
        #
        # 与 node 的差异（如实记录，非本批范围）：node 的 SSRF 闸是**字符串级**
        # （`privateIpPattern` / `loopbackPattern`，`execute.ts:654-655`），本侧
        # 走 `_host_is_restricted` 的**真实 DNS 解析**且额外覆盖 169.254 /
        # 0.0.0.0 / 100.64 / [::1]。即同一份任务在 python 执行器被拒、在 node
        # 执行器放行——本侧是 fail-closed 的**收紧**（SEC-NEW-2 的既有裁定），
        # node 侧同源改造不在本批改动面内。
        _validate_git_repo_task(req.task)

        ref = git_commit if git_commit else git_branch

        # A-5 检查点：git clone 走 run_in_executor 线程，不追求即时杀线程；
        # 前后各查一次 cancelled，命中即不再进入/继续后续 prepare 阶段。
        # 收敛延迟 = 一次 git_checkout_to 的剩余时长（线程内各 subprocess 带
        # _git_clone_timeout()/60s/30s 超时切片）。
        if _prepare_cancelled(entry):
            return _killed_prepare_result(started_at)
        logger.info(f'Checking out {git_repo}@{ref} to {work_dir}')
        await asyncio.get_event_loop().run_in_executor(
            None, git_checkout_to, git_repo, ref, work_dir
        )
        if _prepare_cancelled(entry):
            return _killed_prepare_result(started_at)

    # Load manifest.yaml and merge with task (task fields take priority)
    manifest = load_manifest(work_dir)
    task = merge_task_with_manifest(req.task, manifest)

    runtime = task.get('runtime', 'python')
    entrypoint = task.get('entrypoint', 'main.py')
    # E-02: timeout 三语义收敛——0=不限时 / 缺省=settings 默认 / 其他=clamp
    # （_resolve_task_timeout，node routes/execute.ts 改动4 对齐）。
    timeout = _resolve_task_timeout(task)
    requirements: list[str] = task.get('requirements', [])
    # QA4: same derivation as the E6 task lock and the E8 live-protection
    # snapshot (_run_and_callback sets entry.task_id from it) — the venv
    # directory name, the lock key and the disk-sweep protection set can
    # never disagree (an empty request id falls back to executionId here
    # too, instead of collapsing onto the .venvs root).
    task_id = _derive_task_key(req)

    # ---------------------------------------------------------------------
    # FR-06b/FR-15（python_task_multiversion）：任务声明的 Python 版本。
    #
    # 只在 runtime=python 时消费（NG-02：node/shell 的多版本不在本期范围，
    # 声明了也不影响其既有 argv）。非法格式在此显式拒绝——绝不静默忽略，
    # 否则用户以为跑在 3.7 上、实际跑在宿主 3.12 上（最危险的一类静默降级）。
    # ---------------------------------------------------------------------
    runtime_version: str | None = None
    # 两个别名都要读：`runtime_version` 是历史/手写载荷形态，executor-node
    # 两种都收（execute.ts 的 `?? task.runtime_version`），只读驼峰会与 node
    # 分叉——同一条 `{"runtime_version":"3.11"}` 在 node 上按 3.11 跑、在这里
    # 却静默落回宿主默认解释器（D14 明令禁止的静默降级）。
    _raw_runtime_version = task.get('runtimeVersion')
    if _raw_runtime_version is None:
        _raw_runtime_version = task.get('runtime_version')
    if _raw_runtime_version is not None and str(_raw_runtime_version).strip():
        # **只接受真正的字符串**，绝不 `str()` 强转。
        #
        # 为什么不能宽容：JSON 数字会被 IEEE754 吃掉尾零——客户端写
        # `"runtimeVersion": 3.10`，服务端拿到的浮点就是 3.1，`str()` 出来是
        # `'3.1'`，于是用户声明 3.10、任务实际跑 3.1，且**校验通过**（3.1 形状
        # 合法）。这是"静默按错的版本跑"，比直接失败危险得多。
        # 且 node 侧 normalizeRuntimeVersion 要求 typeof === 'string'（数字一律
        # 抛 Invalid runtimeVersion），故强转还会造成两侧对同一载荷一收一拒。
        if not isinstance(_raw_runtime_version, str):
            return {
                'success': False,
                'logs': '',
                'exitCode': None,
                'errorMessage': (
                    f'无效的 runtimeVersion（期望形如 "3.11" 的字符串，'
                    f'实际为 {type(_raw_runtime_version).__name__}）：'
                    f'{_raw_runtime_version!r}'
                ),
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }
        declared_version = _raw_runtime_version.strip()
        if runtime != 'python':
            logger.warning(
                'Task %s declares runtimeVersion=%s but runtime=%s — the version '
                'declaration only applies to the python runtime and is ignored',
                task.get('name'), declared_version, runtime,
            )
        elif not RUNTIME_VERSION_PATTERN.fullmatch(declared_version):
            return {
                'success': False,
                'logs': '',
                'exitCode': None,
                'errorMessage': (
                    f'无效的 runtimeVersion（期望 X.Y，例如 3.7）：{declared_version!r}'
                ),
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }
        else:
            runtime_version = declared_version

    # ---------------------------------------------------------------------
    # FR-01/02/03/04（python_task_multiversion）：zip 整包渠道。
    #
    # **优先级显式化：git > glue > application_zip**（DESIGN.md §2.6 的存量推导
    # 优先级）。存量库里存在 `gitRepo` 与 `applicationId` 并存的历史行——
    # applicationId 历史上只是一个"关联到应用记录"的弱引用，**不表示"代码来自
    # 这个 zip"**；迁移正是靠 `git > glue > application_zip > NULL` 的优先级把
    # 这种行判成 git。若这里只看 `bool(applicationId)`，同一份工作目录会先被
    # git clone、再被 zip 解压覆盖（还叠加包内 requirements），既违反兼容红线
    # §4.4（三渠道既有行为与结果不变），也是"包内容覆盖已克隆源码"的安全意外。
    #
    # 触发条件（二选一，且必须没有更高优先级的代码来源）：
    #   1. `codeSource == 'application_zip'` —— 写面校验过的**显式信号**
    #      （CONTRACT.md §2.1：该取值要求 applicationId 必填）；
    #   2. 无 `codeSource` 但 `applicationId` + **`packageUrl` 同时存在**——
    #      历史行/迁移置 NULL 的歧义场景。这里刻意改看 `packageUrl` 这个
    #      **admin 生产出来的正向信号**（admin 只为 zip 任务附 packageUrl），
    #      而不是继续依赖 applicationId 这个歧义列：admin 不当作 zip 任务的行
    #      自然就没有 packageUrl，于是原样落回既有行为。
    #
    # 位置纪律：必须在 `load_manifest` **之前**——manifest 从 work_dir 读取，
    # 而 work_dir 此刻除了刚解压的包内容之外应当为空。若先读 manifest，包内
    # 自带的 manifest.yaml 就能劫持 entrypoint/requirements（把"包内数据"
    # 提权成"任务配置"），那是 zip 渠道独有的攻击面。
    # ---------------------------------------------------------------------
    application_id = task.get('applicationId') or task.get('application_id')
    package_url = task.get('packageUrl') or task.get('package_url')
    glue_source = task.get('glueSource') or task.get('glue_source')
    glue_language = task.get('glueLanguage') or task.get('glue_language')

    # R76（ADR-035）：渠道判定**只留一份**（`_zip_channel_enabled`）——
    # 此前这里还有一份内联副本（含 `packageUrl` 条件），与 accept 期的判定
    # 不是同一份代码 ⇒ 两期可能各判一套（R74 收的是「包 URL 闸」，这里收的是
    # 「渠道判定」本身）。ADR-035 裁决后两条路径必须同一口径：
    # `codeSource=='application_zip'` **或**（无 codeSource 且 applicationId 非空），
    # 再由 git > glue 优先级让位。
    is_zip_channel = _zip_channel_enabled(task)

    if is_zip_channel:
        if not package_url:
            # 绝不静默跑一个空工作目录（那会把"配置缺失"伪装成"脚本报错"）。
            # 只有**确实是** zip 任务（codeSource 显式声明）才会走到这里：歧义
            # 分支本就要求 packageUrl 存在，所以存量 git+applicationId 行不受影响。
            return {
                'success': False,
                'logs': '',
                'exitCode': None,
                'errorMessage': (
                    'application_zip 任务的派发载荷中没有 packageUrl '
                    '（中台必须附带已解析的 applications.packageUrl）；'
                    f'applicationId={application_id!r}'
                ),
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }
        # 2026-10-30：把 admin 下发的 packageUrl 同源改写成本执行器自己配置的
        # admin 地址（见 admin_api.rewrite_package_url_to_admin_base docstring）。
        # 局域网执行器因此直连中台，不再绕公网域名 + frp 隧道下包；跨网执行器的
        # ADMIN_API_URL 本就是公网域名，改写是恒等操作。
        rewritten_url = rewrite_package_url_to_admin_base(str(package_url))
        if rewritten_url != str(package_url):
            # 只打 origin + 路径末段，避免把查询串里的签名带进日志
            logger.info(
                'Package URL rewritten to local admin base: %s -> %s',
                _url_origin_for_log(str(package_url)),
                _url_origin_for_log(rewritten_url),
            )
        # 闸门走**单一入口**（R74）：与 accept 期同源 ⇒ 两期结论必然一致
        # （此前两处各写一份「该不该判 / 判哪个值」的逻辑，glue 优先级那格会分叉）。
        # 闸门**返回**被它判定过的那个 URL（改写后的）——避免「闸判 A、下载 B」。
        # （入口内部按同一规则改写，故返回值与上面的 `rewritten_url` 逐字节相同；
        #  取返回值而不是重算，是为了让「判的值」与「下载的值」**物理同源**。）
        safe_url = _guard_user_supplied_package_url(task) or rewritten_url
        # 下载到工作目录内的临时文件（不落内存：200MB 上限下内存驻留不可接受）。
        zip_path = work_dir / '.package.zip'
        # A-5 检查点：下载/解压前各查一次；下载循环内逐 chunk 检查（发现即
        # 中断，收敛延迟 = 一个 chunk 间隔）。_PrepareCancelled 由下方 except
        # 转为 killed 早退；临时半成品由 _download_package 的清理分支删除。
        if _prepare_cancelled(entry):
            return _killed_prepare_result(started_at)
        try:
            # R5b（部署模型评审 §九 9.4-5b）：外层换成带字节缓存的取件入口。
            # 未命中路径对 _download_package 的调用参数与无缓存时代**逐字节
            # 一致**（上述 SSRF/Bearer/超时/体积/取消检查语义全保留）；命中
            # 路径零网络往返。缓存侧一切故障 fail-open 回网络，绝不 fail 任务。
            #
            # 2026-10-31：`on_source` 把取件来源写进执行日志。此前"是否命中
            # 本地缓存"只在容器 stdout，中台的执行日志里完全不可见——被反复
            # 误读成"每次执行都重新下载"。只增日志，不改变任何取件/安全语义。
            def _note_source(source: str) -> None:
                if source == 'cache':
                    note = 'Package served from local byte cache (zero network round-trip)'
                elif source == 'cache-disabled':
                    note = ('Local byte cache disabled (PKG_CACHE_MAX_BYTES=0) — '
                            'downloaded from network')
                else:
                    note = 'Package downloaded from network and stored in local byte cache'
                _emit_prepare_note(work_dir, req.executionId, note)

            size = await pkg_cache.download_with_cache(
                _download_package,
                safe_url,
                zip_path,
                should_cancel=lambda: _prepare_cancelled(entry),
                on_source=_note_source,
            )
            logger.info(
                'Downloaded package for execution %s (%d bytes)', req.executionId, size
            )
            if _prepare_cancelled(entry):
                return _killed_prepare_result(started_at)
            # 红线（评审 §六 4）：缓存命中路径也每次执行照常执行 zip 安全审查
            # （_extract_package 内 vet_zip + safe_extract）——缓存只省下载，
            # 不做任何安全决策；审查拒绝时由其内部清除缓存条目。
            await asyncio.to_thread(
                _extract_package, zip_path, work_dir, package_url=safe_url,
            )
            if _prepare_cancelled(entry):
                return _killed_prepare_result(started_at)
        except _PrepareCancelled:
            # A-5：kill 在 zip 渠道 prepare 期间下达——静默收敛（killed 回调
            # 已由 kill 端点推送，见 _killed_prepare_result 注释）。
            return _killed_prepare_result(started_at)
        finally:
            # 包本身是中间产物：解压完即删，既省磁盘也让 TTL 清扫不必认识它。
            _remove_quietly(zip_path)
        logger.info('Package extracted into %s', work_dir)

        # D4/AC-04a/b：包内 requirements.txt ∪ 任务级 requirements（任务级同名覆盖）。
        package_requirements = _read_package_requirements(work_dir)
        if package_requirements:
            requirements = merge_requirements(package_requirements, requirements)
            logger.info(
                'Merged package + task requirements for %s: %s',
                req.executionId, requirements,
            )

    # Glue script support: write inline source to a temp file and use it as entrypoint
    if glue_source:
        # GLUE-LANG-01（本轮审计）：语言判定必须与 executor-node **逐字同形**。
        # node（routes/execute.ts）是 `glueLanguage.toLowerCase()` 后同时接受裸
        # 语言名（`python`/`javascript`/`shell`）与历史 `glue_*` 形态
        # （`glue_python`/`glue_node`/`glue_shell`）；协议 enum
        # （protocol.json schemas.TaskConfig.glueLanguage）也是这 6 个取值。
        #
        # 失败模式（改动前）：这里只做**精确字符串**比较，于是同一份
        # `{"glueSource":…, "glueLanguage": "glue_python"}` 在 node 上按 python
        # 跑、在这里被 400 拒掉（存量库里 `glue_*` 是迁移期的真实形态，
        # admin-api 的 `GlueLanguage` 类型与 builtin-runtimes 都还在用）。
        # 「同一载荷两个执行器一收一拒」正是 CONTRACT §3.3 明令禁止的分叉，
        # 且协议已把 `glue_python` 列为**合法**取值——故这里必须补齐。
        #
        # 归一化与 node 一致：lower + strip（node 是 `glueLanguage.toLowerCase()`，
        # python 侧额外 strip 以容忍手写载荷的空白——只放宽不收紧）。
        _glue_lang = glue_language.strip().lower() if isinstance(glue_language, str) else ''
        if _glue_lang in ('python', 'glue_python') or (not _glue_lang and runtime == 'python'):
            glue_file = work_dir / 'glue_script.py'
            glue_runtime = 'python'
        elif _glue_lang in ('javascript', 'glue_node') or (not _glue_lang and runtime == 'node'):
            glue_file = work_dir / 'glue_script.js'
            glue_runtime = 'node'
        elif _glue_lang in ('shell', 'glue_shell') or (not _glue_lang and runtime == 'shell'):
            # W-11 (windows-findings): parity with executor-node — accept a
            # missing glueLanguage (fall back to task.runtime) so shell glue
            # doesn't 400, and on win32 write `.cmd` so `cmd.exe /c` actually
            # runs it (a `.sh` file neither runs as batch nor exits cleanly —
            # it hangs and holds the task slot).
            ext = 'cmd' if sys.platform == 'win32' else 'sh'
            glue_file = work_dir / f'glue_script.{ext}'
            glue_runtime = 'shell'
        else:
            raise HTTPException(status_code=400, detail=f'不支持的 glue 语言：{glue_language}')

        glue_file.write_text(glue_source, encoding='utf-8')
        glue_file.chmod(0o755)
        logger.info(f'Glue script written to {glue_file} ({len(glue_source)} bytes)')
        runtime = glue_runtime
        entrypoint = str(glue_file) if glue_runtime == 'shell' else glue_file.name
        requirements = []  # Glue scripts use system Python/node, no per-task venv

    # R4-C P3: entrypoints must stay inside the work directory (glue's absolute
    # in-workdir path is allowed; `../evil.sh` is not).
    _ensure_entrypoint_in_workdir(entrypoint, work_dir)

    # SEC-01: only pass a whitelist of env vars to child process — never expose executor secrets
    env = _build_child_env()
    # inject task-scoped context
    env['EXECUTION_ID'] = req.executionId
    # E-42（DEEP_REVIEW 0ef3bbe）：task.id/name 可能是非 str（上游 DTO 误传数字/
    # 对象）——env dict 的值要求 str，非 str 进 subprocess env 构造时抛 TypeError，
    # 任务失败原因难定位。显式 str() 兜底；用 `or ''` 而不是 dict 默认值，是为了
    # 与 node `String(task.id || '')` / `String(task.name || '')` 逐字对齐：显式
    # null/0/false 在两侧都收敛成空串，而不是 python 的 'None'/'0'/'False'。
    env['TASK_ID'] = str(task.get('id') or '')
    env['TASK_NAME'] = str(task.get('name') or '')
    if req.params:
        # P2-2（2026-10-26 执行器域审计）：键名闸（防御纵深）——admin 源头主闸
        # （dispatch-params-keys.util.ts，同规则常量注释互指）已先行丢弃非法键，
        # 此处兜底的理由见 _is_injectable_param_key 头注：pull 载荷/直连 execute
        # 都是入口，执行器不能假设上游一定校验过。非法键 skip + warn（键名不是
        # 密值，可安全记日志），绝不因此让整次执行失败——跳过坏键、保留好键。
        _skipped_params = []
        for k, v in req.params.items():
            # A-11R：字符串回归裸值、非字符串走与 JSON.stringify 逐字节一致的
            # JS 序列化。A-11 曾把字符串也 JSON 化（多一对引号），导致所有经
            # 中台 UI 配置的参数与官方文档教的裸读方式冲突（生产实证：
            # tk-ship-notify 静默停摆 12 天）——详见 _serialize_param_value。
            if not _is_injectable_param_key(k):
                _skipped_params.append(k)
                continue
            env[f'AUTOFLOW_{k.upper()}'] = _serialize_param_value(v)
        if _skipped_params:
            # 与 secrets 的 skip-warn 同款口径：静默丢弃是最难排查的失败形态。
            logger.warning(
                'Ignored %d task param(s) whose names cannot become '
                'AUTOFLOW_<KEY> env names (must match [A-Za-z0-9_]{1,64}; '
                'equals/space/dash keys would corrupt the child env): %s',
                len(_skipped_params),
                ', '.join(_skipped_params[:10])
                + (f' … (+{len(_skipped_params) - 10} more)' if len(_skipped_params) > 10 else ''),
            )

        # EXEC-07 防御纵深：accept_execution 已 400 拒绝折叠冲突，但 run_task 可被
        # 进程内直调（不经 accept——测试与后续复用都会走这条路）。真到这里就必须
        # 留痕，否则「后者静默覆盖前者」又变回零信号的静默错参。
        _param_collisions = _param_env_key_collisions(req.params)
        if _param_collisions:
            logger.warning(
                'params key case-fold collision at injection (the later key silently '
                'overrides the earlier one): %s',
                _describe_param_env_key_collisions(_param_collisions),
            )

        # A-11R ②：类型化通道——整个 params 一份 JSON，供需要精确类型的消费方
        # （SDK 的 from_env/fromEnv）做类型还原。逐键通道的字符串形态原理上
        # 无法区分 `"true"`（字符串）与 `true`（布尔）。
        #
        # 位置在 params 循环**内/之后**（与 AUTOFLOW_CALLBACK_TOKEN 同一纪律）：
        # 用户参数不得覆盖平台变量；名为 params_json 的参数会被这一条覆盖，
        # 这是刻意的（该名字属平台命名空间）。node 侧同序。
        _params_json = _serialize_params_json(req.params)
        if _params_json is not None:
            env['AUTOFLOW_PARAMS_JSON'] = _params_json

    # SEC-02 续（生产故障）：secrets 按**原名**额外注入一份（与 node 侧对等）。
    # 生产实证：配置 FEISHU_APP_ID 后脚本读裸名拿到空串，因为 secrets 此前与
    # params 合并、被统一加 AUTOFLOW_ 前缀——报错文案里的名字与实际注入的名字
    # 不是同一个。params 循环保持原样（secrets 仍合并在其中），两种读法并存。
    # 保留名/非法名由 secret_env 拒绝（防止 secret 覆盖 PATH / PYTHONIOENCODING
    # 这类执行器赖以工作的变量）。
    #
    # EXEC-01：直接读字段（不再 `getattr(req, 'secrets', None)` 兜底）——本地
    # ExecuteRequest 现在**保证**有 secrets 字段（Optional[Dict[str, Any]]，缺省
    # None），兜底只会掩盖"模型又漂移成没有该字段的那一份"（那正是本单的旧故障：
    # SDK 模型没这个字段时，getattr 把凭据静默变成 None，一个 warning 都不留）。
    # 缺省值 None 由 inject_secret_env 自己当"无凭据"处理，无需在此再兜一层。
    _skipped_secrets = inject_secret_env(env, req.secrets)
    if _skipped_secrets:
        # 静默丢弃凭据是最难排查的失败形态——必须留痕（键名不是密值）。
        _secret_warn = (
            f'Ignored {len(_skipped_secrets)} task secret(s) whose names are reserved '
            f'or invalid (must match [A-Za-z_][A-Za-z0-9_]* and must not shadow '
            f'PATH/AUTOFLOW_*/PYTHON*): ' + ', '.join(_skipped_secrets)
        )
        logger.warning(_secret_warn)

    # N33 (round-9, parity with executor-node execute.ts N23/N27): per-execution
    # callback credentials — injected AFTER the params loop so user params can
    # never override them. AUTOFLOW_CALLBACK_TOKEN is an HMAC bound to this
    # executionId with a short TTL (task timeout + grace), letting task code
    # call POST /api/executions/callback without ever seeing the shared token
    # (SEC-01 whitelist untouched — this is the explicit extra-env channel).
    # AUTOFLOW_ADMIN_API_URL / AUTOFLOW_EXECUTOR_ADDRESS are non-secret routing
    # info, the same values this executor itself uses for its own callbacks —
    # without them the autoflow-sdk ctx.callback stays disabled on python.
    # E-02: timeout=0（不限时）任务的回调 token 必须有数字 TTL——取与 node
    # TOKEN_TTL_UNBOUNDED_SECONDS 一致的 10 年上限（Infinity 不可序列化，
    # 0 又会被 create_execution_callback_token 的 max(1, …) 当成 1s）。
    callback_token = create_execution_callback_token(
        req.executionId,
        (TOKEN_TTL_UNBOUNDED_SECONDS if timeout == 0 else timeout)
        + CALLBACK_TOKEN_GRACE_SECONDS,
    )
    if callback_token:
        env['AUTOFLOW_CALLBACK_TOKEN'] = callback_token
    # Local streaming secret-value redactor: scrubs req.secrets (len >= 6),
    # AUTOFLOW_CALLBACK_TOKEN, and URL-encoded forms across chunk boundaries
    # before BoundedLogBuffer, log file, LogStreamPusher, and errorMessage.
    secret_redactor = SecretStreamRedactor.from_secrets(
        req.secrets,
        extra_secrets=(callback_token,) if callback_token else (),
    )
    admin_api_url = _get_admin_api_url()
    if admin_api_url:
        env['AUTOFLOW_ADMIN_API_URL'] = admin_api_url
    registered_address = _executor_callback_address()
    if registered_address:
        env['AUTOFLOW_EXECUTOR_ADDRESS'] = registered_address
    # ADR-017 阶段 3（协议 v6）：把本执行器的**行身份**随 env 交给任务代码，
    # SDK 的 TaskContext/CallbackClient 据此在**任务自己发起**的回调上盖章
    # deviceFingerprint（与上面 AUTOFLOW_EXECUTOR_ADDRESS 同款管道）。为什么
    # 必须有这条：本执行器自己的五处终态回调由 _executor_callback_identity()
    # 盖章，但经 SDK 直接回调的任务代码走的是**另一条**出站路径（SDK 从 env 读
    # 凭据、自己拼载荷）——没有本注入时，那条路径的合法回调在「共享令牌 + 同址
    # 碰撞」下仍无法被 admin 归到正确的执行器行。指纹同属平台管道而非用户参数
    # （SDK 侧在 _CALLBACK_ENV_KEYS 里显式排除出 params，不泄漏进 ctx.params）。
    # 采集失败 → 不注入该键（SDK 侧 device_fingerprint 为 None → 省键），与
    # register/heartbeat/回调体同款「失败即省键、绝不发空串/None」纪律。
    fingerprint = get_device_fingerprint()
    if fingerprint:
        env['AUTOFLOW_DEVICE_FINGERPRINT'] = fingerprint
    # FEAT-05: 告诉任务产物目录约定位置（在 git/zip 解压之后、spawn 之前再次校验
    # 防止恶意代码包把 artifacts 替换成符号链接）。
    safe_art_dir = _ensure_safe_artifacts_dir(work_dir)
    if safe_art_dir is not None:
        env['AUTOFLOW_ARTIFACTS_DIR'] = str(safe_art_dir)
    else:
        env.pop('AUTOFLOW_ARTIFACTS_DIR', None)
    # OBS-01: 把 dispatch 请求的 W3C traceparent 头透传为任务 env（任务代码
    # 可读 AUTOFLOW_TRACE_ID 做下游关联）。在 params 注入之后（用户参数不可
    # 覆盖，与 AUTOFLOW_CALLBACK_TOKEN 同一纪律）。缺省不注入。
    if entry is not None and entry.traceparent:
        env['AUTOFLOW_TRACE_ID'] = entry.traceparent

    # I18N-01（与 executor-node 对等）：任务子进程的中文日志/异常回溯必须是
    # 可读的 UTF-8。Python 在 Windows 上 stderr 取 locale 默认编码（实测
    # cp936/GBK），而本模块按 UTF-8 解码子进程输出（见下方 readline +
    # decode('utf-8', errors='replace')），于是 GBK 字节被替换成 U+FFFD——
    # 报错文案（"缺少飞书凭证：…"）彻底不可读。
    #
    # 显式注入 PYTHONIOENCODING 让 stdout/stderr 都按 UTF-8 写，与解码口径对齐；
    # PYTHONUTF8=1 覆盖解释器启动早期的输出路径。POSIX 上本就是 UTF-8，此二项
    # 为语义 no-op（不改变任何现有行为），价值在 Windows 上运行本执行器时兜住
    # 同一缺陷。放在 params 注入之后，用户参数不得覆盖。
    env['PYTHONIOENCODING'] = 'utf-8'
    env['PYTHONUTF8'] = '1'

    # SEC-NEW (F-1/B-1): 任务私有临时目录（<work_dir>/.tmp，0o700）并把
    # TMPDIR/TEMP/TMP 指过去——即便未启用 bwrap 沙箱，任务临时文件也只落在
    # 自己的工作目录内（可被 TTL 清扫回收），不写宿主 /tmp（PrivateTmp 的
    # 轻量等价物；bwrap profile 另有 --tmpfs /tmp 兜底）。
    with_task_tmpdir(env, work_dir)

    # ---------------------------------------------------------------------
    # FR-07/11/12（python_task_multiversion）：解释器获取与解释器失败留痕。
    #
    # 位置在 cmd 构造**之前**、runtime 分派**之外**：glue（AC-11a）与
    # 无依赖 python（AC-04c）两条路径都要以"所选解释器"运行入口，它们都不建
    # venv，所以解释器解析不能藏在 ensure_venv 里。
    #
    # D14 明确失败：声明版本取不到就失败，**绝不回退宿主解释器**——回退会把
    # "版本不匹配"掩盖成"任务跑成功了"，是最坏的一种降级。
    # ---------------------------------------------------------------------
    interpreter_failure: dict | None = None
    resolved_interpreter: str | None = None
    registered_pool_interpreter: str | None = None
    pool_interpreter_registered = False

    def _release_registered_pool_interpreter() -> None:
        nonlocal pool_interpreter_registered, registered_pool_interpreter
        if pool_interpreter_registered and registered_pool_interpreter is not None:
            pool_interpreter_registered = False
            path_to_release = registered_pool_interpreter
            registered_pool_interpreter = None
            _unregister_live_pool_interpreter(path_to_release)

    if runtime_version is not None and runtime == 'python' and glue_source:
        # AC-11a：glue 不建 venv（FR-11/AC-11b 既有语义逐字保留），但声明了
        # 版本就必须用该版本的解释器执行脚本（仅 python glue 需要解释器；
        # shell glue 走 _build_shell_cmd，版本声明不适用）。
        try:
            resolved_interpreter = str(
                await _ensure_interpreter(runtime_version, timeout=_interpreter_download_timeout())
            )
            # NETOPT-6②：glue 用池解释器直接当 cmd[0] 跑（不建 venv，pyvenv.cfg
            # 依赖扫描覆盖不了），登记进引用计数表阻止 LRU 回收在跑期间删
            # 目录；run_task 任一退出路径通过 _release_registered_pool_interpreter 严格 1:1 注销。
            _register_live_pool_interpreter(resolved_interpreter)
            registered_pool_interpreter = resolved_interpreter
            pool_interpreter_registered = True
        except Exception as exc:  # noqa: BLE001 - 全部归类为解释器不可获取
            if not _is_interpreter_unavailable(exc):
                raise
            pool = _pool_summary()
            logger.error(
                'Interpreter %s unavailable for glue execution %s: %s',
                runtime_version, req.executionId, exc,
            )
            return _interpreter_failure_result(
                runtime_version, exc, pool, started_at, req.executionId,
            )
    elif runtime == 'python' and not requirements and runtime_version is not None:
        # AC-04c + D14：无依赖的 python 任务**同样**要按声明版本运行——它不建
        # venv，但解释器必须换。这条分支此前只在 glue 里处理，于是无依赖 +
        # 声明版本的任务会静默落回宿主解释器（D14 明令禁止的降级）。取不到
        # 就明确失败，绝不回退。使用 elif 避免 glue+无依赖场景重复登记。
        try:
            resolved_interpreter = str(
                await _ensure_interpreter(runtime_version, timeout=_interpreter_download_timeout())
            )
            # NETOPT-6②：无依赖 python 同样直接跑池解释器（不建 venv），登记
            # 进引用计数表；任一退出路径通过 _release_registered_pool_interpreter 严格 1:1 注销。
            _register_live_pool_interpreter(resolved_interpreter)
            registered_pool_interpreter = resolved_interpreter
            pool_interpreter_registered = True
        except Exception as exc:  # noqa: BLE001 - 全部归类为解释器不可获取
            if not _is_interpreter_unavailable(exc):
                raise
            pool = _pool_summary()
            logger.error(
                'Interpreter %s unavailable for dependency-free execution %s: %s',
                runtime_version, req.executionId, exc,
            )
            return _interpreter_failure_result(
                runtime_version, exc, pool, started_at, req.executionId,
            )

    entered_exec_try = False
    try:
        if runtime == 'python':
            if requirements:
                # Each task ID maps to a persistent venv; same task reuses the same env
                _validate_requirements(requirements)
                # FR-16/D6: task_id already carries the version signature
                # (_derive_task_key) — `.venvs/<id>` vs `.venvs/<id>-3.7` — so a
                # declared-version change can never reuse the old venv (AC-16a).
                venv_dir = Path(settings.work_dir) / '.venvs' / task_id
                # 第十一轮审计 R6（P0/P1）防御纵深：即使上面的键校验被短路/未来重构
                # 绕过，也绝不让拼接后的目录逃出 `.venvs`。resolve() 后必须是该根的直接
                # 子目录且末段与 task_id 逐字一致；违反即抛出，走 _run_and_callback 的
                # 既有失败通道（与非法 requirements 同族，不是未捕获 500）。
                venvs_root = (Path(settings.work_dir) / '.venvs').resolve()
                resolved_venv_dir = venv_dir.resolve()
                if resolved_venv_dir.parent != venvs_root or resolved_venv_dir.name != task_id:
                    raise UnsafeTaskKeyError(
                        f'不安全的 venv 目录：{venv_dir} 解析为 {resolved_venv_dir}，'
                        f'不是 {venvs_root} 的直接子目录'
                    )
                # E6: ensure_venv mutates .venvs/<task_id> — its only production
                # call site is here inside run_task, which only runs under the
                # per-task lock from _run_and_callback, so venv creation/install
                # never runs concurrently for the same task (E8 additionally
                # protects a live task's venv dir from the disk TTL sweep).
                try:
                    python_bin = await ensure_venv(
                        venv_dir, requirements, python_version=runtime_version,
                        # A-5：kill 已下达时中断 venv/依赖安装，静默收敛。
                        should_cancel=lambda: _prepare_cancelled(entry),
                        # 第十一轮审计 R6：ensure_venv 内部所有 rmtree 前的最后一道根断言。
                        venvs_root=Path(settings.work_dir) / '.venvs',
                    )
                except _PrepareCancelled:
                    # A-5：kill 在 venv/依赖安装阶段下达——killed 回调已由 kill
                    # 端点推送（proc is None 分支），这里静默早退、释放槽位。
                    return _killed_prepare_result(started_at)
                except Exception as exc:  # noqa: BLE001 - 仅解释器类失败改写留痕
                    if not _is_interpreter_unavailable(exc):
                        raise
                    return _interpreter_failure_result(
                        str(runtime_version), exc, _pool_summary(), started_at, req.executionId,
                    )
                resolved_interpreter = str(python_bin)
                cmd = [str(python_bin), entrypoint]
            else:
                # W-02 follow-up (windows-findings): hardcoded `python3` is absent on
                # Windows (Store stub returns 9009), so every non-venv python runtime
                # and python glue task failed to launch there. sys.executable is the
                # interpreter running this executor and exists on every platform; the
                # task inherits the same stdlib the executor was validated against.
                #
                # AC-10a/AC-04c 兼容红线：无声明版本 → `sys.executable` 逐字节不变。
                # 声明版本 → 用池内该版本解释器（解析已在上面完成，取不到即已返回
                # 失败，绝不落到这里）。
                cmd = [resolved_interpreter or sys.executable, entrypoint]
        elif runtime == 'node':
            node_exe = 'node.exe' if sys.platform == 'win32' else 'node'
            cmd = [node_exe, entrypoint]
            if requirements:
                # P3-18（执行器服务审计，2026-10-26）：node 依赖在本执行器上
                # **显式失败**而不是带着警告继续——旧实现只 warn 后照跑，任务
                # 在运行期以 MODULE_NOT_FOUND 死掉且无 failureReason 分类。
                # 归 runtime_missing（与 node 侧「runtime 不可用」同族：声明的
                # 运行面在这台机器上不完整，处置动作 = 改派 node 执行器）。
                # 正常调度按 capabilities 过滤不会把 node+requirements 任务派到
                # 本侧；这条闸只对直连派发 / 能力误报的路径快速失败。
                logger.warning(
                    'Task %s: runtime=node with requirements %s rejected — '
                    'npm dependency installation is not supported on the python '
                    'executor (dispatch should filter by capabilities)',
                    task.get('name'), requirements,
                )
                return {
                    'success': False,
                    'logs': '',
                    'exitCode': None,
                    # 文案同时承载两个职责：给用户指路（改派/去依赖）+ 命中
                    # _refine_failure_reason 的 runtime_missing 规则（`runtime
                    # "node" 不可用` 骨架，与 node 侧「runtime "node" 不可用」
                    # 同族，两侧行为同判）。
                    'errorMessage': (
                        '本执行器（python executor）不支持 runtime=node 的依赖安装：'
                        'runtime "node" 不可用（该任务声明了 requirements，'
                        '本执行器不具备 node 依赖运行面）；'
                        '请改派 node 执行器或去掉依赖声明'
                    ),
                    'durationMs': int((time.monotonic() - started_at) * 1000),
                }
        elif runtime == 'shell':
            cmd = _build_shell_cmd(work_dir, entrypoint)
        else:
            return {
                'success': False,
                'logs': '',
                'exitCode': None,
                'errorMessage': f'不支持的 runtime：{runtime}',
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }

        logger.info(f'Running task {task.get("name")} [{req.executionId}]: {cmd}')

        # E4: kill arrived while still queued/preparing (no live process yet) — the
        # kill endpoint already pushed the terminal killed callback and unregistered
        # the execution; bail out before spawning anything.
        if entry is not None and entry.cancelled:
            return {
                'success': False,
                'logs': '',
                'exitCode': None,
                'errorMessage': '已按中台请求终止该执行',
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }

        log_file = work_dir / f'{req.executionId}.log'
        # S4-C2：看门狗句柄在 try 之前初始化——finally 才能无条件 stop（spawn 之前
        # 就抛异常时它是 None，stop 是零开销）。
        memory_watchdog = None
        entered_exec_try = True
    finally:
        if not entered_exec_try:
            _release_registered_pool_interpreter()
    try:
        # SEC-NEW (F-1): 沙箱包装——bwrap 用户命名空间 + 只读根文件系统 +
        # PrivateTmp（TASK_SANDBOX=bwrap 时生效）。fail-closed：配置启用但
        # 不可用（bwrap 缺失 / 宿主禁用户命名空间）→ 任务直接失败，绝不静默
        # 降级为无沙箱运行（SandboxUnavailable 在下方 except 转失败结果）。
        cmd = build_sandbox_cmd(cmd, work_dir)
        # SEC-NEW (B-1): 任务资源上限（RLIMIT_AS/CPU/FSIZE/NOFILE/NPROC）。
        # EXEC-02：POSIX 上改由 task_launcher.py（新 exec 的单线程解释器）施加，
        # 不再用 preexec_fn —— fork 后 exec 前跑 Python 在多线程执行器里可能
        # 死锁；win32 无等价原语（build_rlimit_limits 返回 None）→ 不包 launcher，
        # spawn 参数与行为逐字节不变。
        spawn_cmd = build_launcher_cmd(cmd, build_rlimit_limits(settings, timeout))
        proc = await asyncio.create_subprocess_exec(
            *spawn_cmd,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            cwd=str(work_dir),
            env=env,
            # P1: raise the per-line StreamReader cap off the 64KB asyncio
            # default (MAX_STREAM_LINE_BYTES — node BoundedLogBuffer aligned);
            # an over-limit single line raises ValueError in the stream reader
            # and MUST take the child down instead of leaking a live process
            # with a slot (see the except Exception / finally corpse sweep).
            limit=MAX_STREAM_LINE_BYTES,
            # W-02/EXEC-02: POSIX 独立会话（start_new_session，child 内零 Python
            # 代码）、win32 进程组 + DETACHED_PROCESS（taskkill /T /F 走 pid 树）。
            **_spawn_kwargs_for_platform(),
        )
        if entry is not None:
            # E4/E5: publish the child so the kill endpoint and shutdown can
            # reach its process tree. Re-check cancelled right after: a kill
            # that landed between the checkpoint above and this registration
            # must take the fresh tree down instead of running un-killed.
            entry.proc = proc
            if entry.cancelled:
                await _kill_process_tree(proc)

        # S4-C2（与 node routes/execute.ts 的 startMemoryWatchdog 调用点同口径）：
        # 任务**进程树**内存看门狗。RLIMIT_AS 是 per-process 上限（fork 出来的
        # 子进程各自都能顶到自己的上限，树内聚合无界），见
        # task_memory_watchdog.py 模块注释；这里按树采样 RSS，超限即整树杀。
        #
        # 结算时机与 node 对齐：spawn **之后**起、进程退出**之前**停（下方
        # finally 无条件 stop）；上限 0 = 关闭，且判定位置与 node 一致
        # （node `config.taskMemoryLimitMb > 0`）——两侧守卫同位置，才不会出现
        # 「配置 0 在一边关闭、另一边照杀」的语义分叉。
        memory_limit_exceeded = False

        async def _on_memory_exceeded() -> None:
            """超限回调：整树杀 + 打标记（终态由下方既有返回路径产出）。

            node 在 onExceed 里 `reject(...)` 直接终态化；python 侧杀树之后
            `proc.wait()` 自然返回，于是这里只打标记，让**同一条**返回路径
            产出结果——终态只可能有一个，settled 守卫由结构保证（再加
            `proc.returncode is not None` 挡「采样与退出」的竞态）。
            """
            nonlocal memory_limit_exceeded
            if memory_limit_exceeded or proc.returncode is not None:
                # 已结算 / 进程已退出：不重复杀，也不改写终态。
                return
            memory_limit_exceeded = True
            await _kill_process_tree(proc)

        # getattr 而非 proc.pid：node 的判据是 `proc.pid !== undefined`（等价于
        # 「拿得到 pid 才起」），而测试替身可以没有 pid 属性——用属性访问会让
        # 一个缺字段的替身把整个任务打成 AttributeError（真实 asyncio Process
        # 恒有 pid，故生产语义不变）。
        if getattr(proc, 'pid', None) is not None and settings.task_memory_limit_mb > 0:
            memory_watchdog = start_memory_watchdog(
                proc.pid,
                settings.task_memory_limit_mb,
                interval_ms=settings.task_memory_watchdog_interval_ms,
                on_exceed=_on_memory_exceeded,
            )
        # R2-1/P1b·A6：改为「头 + 尾各 500KB」有界缓冲（契约 callbackLogRetention）。
        # 改前是「只留前 10MB」⇒ 尾部错误栈永远进不了回调载荷（见 _BoundedLogBuffer 头注）。
        log_buffer = _BoundedLogBuffer()
        streamed_bytes = 0        # bytes read from the child (drives disk cap)
        file_truncated = False
        file_disabled = False
        lines_since_flush = 0
        # RT-LOG: Initialize log stream pusher for real-time streaming
        log_stream_pusher = LogStreamPusher(req.executionId) if LogStreamPusher else None

        async def _stream_to_file() -> None:
            # R4-C P1: stdout/stderr used to accumulate without any cap
            # (OOM on large-output tasks) and flushed the log file once per
            # line (event-loop stall under high throughput). Now:
            # - memory accumulation stops at MAX_LOG_MEMORY_CHARS (marker added);
            # - disk writes stop at MAX_LOG_FILE_BYTES (marker added);
            # - file buffer is flushed in batches, not per line;
            # - every chunk passes through SecretStreamRedactor before entering
            #   BoundedLogBuffer, the log file, or LogStreamPusher.
            nonlocal streamed_bytes
            nonlocal file_truncated, file_disabled, lines_since_flush

            def _write_file_chunk(lf, text: str) -> None:
                nonlocal file_truncated, file_disabled, lines_since_flush
                if file_disabled:
                    return
                if streamed_bytes <= MAX_LOG_FILE_BYTES:
                    try:
                        lf.write(text)
                    except OSError as io_err:
                        logger.warning('Log file write failed (continuing in memory only): %s', io_err)
                        file_disabled = True
                    else:
                        lines_since_flush += 1
                        if lines_since_flush >= _LOG_FLUSH_EVERY_LINES:
                            try:
                                lf.flush()
                            except OSError as io_err:
                                logger.warning('Log file flush failed: %s', io_err)
                                file_disabled = True
                            lines_since_flush = 0
                elif not file_truncated:
                    file_truncated = True
                    try:
                        lf.write(f'\n...[file log truncated at {MAX_LOG_FILE_BYTES} bytes]...\n')
                        lf.flush()
                    except OSError as io_err:
                        logger.warning('Log file marker write failed: %s', io_err)
                        file_disabled = True

            with _open_task_log_append(log_file) as lf:
                try:
                    async for raw_line in proc.stdout:  # type: ignore[union-attr]
                        line = raw_line.decode('utf-8', errors='replace')
                        streamed_bytes += len(raw_line)
                        safe_chunk = secret_redactor.redact_chunk(line)
                        if not safe_chunk:
                            continue
                        # A6：头+尾有界缓冲（内部自己管理 500KB/500KB 与 truncated 标志）
                        log_buffer.append(safe_chunk)
                        # RT-LOG: Push to stream pusher for real-time streaming.
                        # 交给 pusher 自己按行切分——它保留跨 chunk 的半行缓冲，
                        # 行号才能与回调日志逐行对齐（此处再切一次会把一行劈成
                        # 两行、并丢掉真实存在的空行）。
                        if log_stream_pusher:
                            try:
                                await log_stream_pusher.add_output(safe_chunk)
                            except Exception as err:
                                logger.debug(f"[execute] Failed to stream line to pusher: {err}")
                        _write_file_chunk(lf, safe_chunk)
                finally:
                    tail = secret_redactor.flush()
                    if tail:
                        log_buffer.append(tail)
                        _write_file_chunk(lf, tail)
                    try:
                        lf.flush()
                    except OSError:
                        pass
                    if tail and log_stream_pusher:
                        try:
                            await log_stream_pusher.add_output(tail)
                        except BaseException:
                            pass

        stream_task = asyncio.ensure_future(_stream_to_file())
        # A-1（P1）：超时对象必须覆盖**整个任务生命周期**，而不只是 stdout 流。
        # 任务关掉自己的 stdout（os.close(1)，daemonize 自分离的常见动作）后流
        # 立即 EOF，旧实现只 wait_for(流) 就提前返回，下面的 `await proc.wait()`
        # 无超时——进程永不退出则槽位无限占用、entry 留 live 表（心跳
        # runningExecutionIds 持续上报）、admin 的 stale sweep 被活性保护抑制，
        # 即永久 RUNNING 僵尸。现在把 (stream, wait) 组合在同一截止时间下：
        # 进程挂住仍会触发既有的 TimeoutError → 杀树分支。node 侧同场景由
        # routes/execute.ts 的 setTimeout 兜底树杀覆盖，本修即两端对齐。
        proc_wait_task = asyncio.ensure_future(proc.wait())
        # R13（flake 修复）：`shield(gather(...))` 里的 gather future 必须留引用。
        # 超时分支 cancel 了被 gather 的两个子任务 ⇒ 这个 gather future 以
        # CancelledError 结束，但**没有任何人 await 它**（外层等的是 shield 的
        # 包装 future）⇒ asyncio 在 GC 时打 "_GatheringFuture exception was never
        # retrieved" 并抛未取回的 connect_tcp 协程警告，被 pytest 的
        # `filterwarnings = error` 升级成 teardown ERROR，随机归罪到无关用例
        # （实测整套 5 次里 4 次红，R12 pristine 基线同样复现）。这里在超时/取消
        # 分支显式取回它的结果，把悬挂引用消灭在源头。
        inner_gather = asyncio.gather(stream_task, proc_wait_task)
        try:
            # E-02: timeout=0（不限时）→ wait_for(None) 即无限等待——不设执
            # 行等待超时，TimeoutError 杀树分支对不限时任务不可达。
            await asyncio.wait_for(
                asyncio.shield(inner_gather),
                timeout=None if timeout == 0 else timeout,
            )
        except asyncio.TimeoutError:
            stream_task.cancel()
            proc_wait_task.cancel()
            try:
                # Let the streamer unwind so the log file is closed/flushed
                # before the process group is killed.
                await asyncio.gather(stream_task, proc_wait_task, return_exceptions=True)
            except BaseException:
                pass
            # R13：取回被 shield 包住的 gather 的结局，避免悬挂 future 警告。
            try:
                await inner_gather
            except BaseException:
                pass
            # Outer `except asyncio.TimeoutError` flushes log_stream_pusher once
            # after killing the process tree (avoid duplicate flush here).
            raise
        except BaseException:
            # 流/等待其一抛出（如日志文件打不开、外层取消）——同时取消并回收
            # 两个子任务及被 shield 包住的 inner_gather，杜绝悬挂任务或
            # "_GatheringFuture exception was never retrieved"。
            stream_task.cancel()
            proc_wait_task.cancel()
            try:
                await asyncio.gather(stream_task, proc_wait_task, return_exceptions=True)
            except BaseException:
                pass
            try:
                await inner_gather
            except BaseException:
                pass
            raise
        # gather 完成 = 流结束且进程已退出（proc_wait_task 已取到 returncode），
        # 旧实现此处还有一个无超时的 await proc.wait()，正是 A-1 的悬挂点。

        # RT-LOG: Fire-and-forget final flush of log stream pusher before building callback logs
        if log_stream_pusher:
            await _flush_log_stream_bounded(log_stream_pusher)

        # S4-C2：内存超限 → 树已被杀，必须按**内存文案**终态化。若放任走到下面
        # 的 `returncode != 0` 分支，用户看到的是「进程以退出码 -9 结束」——内存
        # 超限被伪装成普通崩溃（与 SIGSEGV/用户代码 kill 自己同形），排查方向
        # 直接跑偏。文案与 node 逐字同骨架（见 format_memory_limit_message），
        # 中台的文本匹配分类器因此对两端同一句给出同一归因。
        if memory_limit_exceeded:
            return {
                'success': False,
                'logs': _build_callback_logs(log_buffer, log_file),
                # exitCode 留 None（与 node 同口径：它的 memErr 不带 exitCode，
                # runTask 的 `typeof err.exitCode === 'number'` 判定因而省略该字段）。
                # 这里若填 proc.returncode，还会在「任务恰好先以 0 退出、SIGKILL
                # 后到」的竞态里产出 exitCode=0 + failed 的自相矛盾组合。
                'exitCode': None,
                'errorMessage': format_memory_limit_message(settings.task_memory_limit_mb),
                'durationMs': int((time.monotonic() - started_at) * 1000),
            }

        logs = _build_callback_logs(log_buffer, log_file)
        duration_ms = int((time.monotonic() - started_at) * 1000)
        if proc.returncode != 0:
            # SEC-NEW (F-1) 运行期补口：沙箱启用且 bwrap 启动失败时，把
            # stderr 证据翻成可诊断文案（否则用户只看到「退出码 1」→ 查错方向）。
            # EXEC-02：同一位置再加一层——资源限制 launcher 启动失败
            # （参数畸形 / setsid 失败 / 真实命令 exec 失败）同样是「任务根本没
            # 跑起来」，必须报可读原因而不是「进程以退出码 126 结束」。
            error_message = secret_redactor.redact_text(
                _sandbox_startup_failure_reason(logs)
                or _launcher_startup_failure_reason(logs)
                or f'进程以退出码 {proc.returncode} 结束'
            )
            return {
                'success': False,
                'logs': logs,
                'exitCode': proc.returncode,
                'errorMessage': error_message,
                'durationMs': duration_ms,
            }

        return {'success': True, 'logs': logs, 'exitCode': proc.returncode, 'durationMs': duration_ms}
    except asyncio.TimeoutError:
        # B-06: kill the entire process group so child processes spawned by the
        # task are also terminated. E4/E5: same platform branches now live in
        # _kill_process_tree (win32 taskkill /T /F, POSIX killpg SIGKILL).
        await _kill_process_tree(proc)
        # RT-LOG: Fire-and-forget final flush of log stream pusher on timeout exception
        if 'log_stream_pusher' in locals() and log_stream_pusher:
            await _flush_log_stream_bounded(log_stream_pusher)
        try:
            # Reap the killed child so its transport is finalized on a live
            # loop (otherwise it lingers until GC after the loop closed).
            await asyncio.wait_for(proc.wait(), timeout=5)
        except Exception:
            pass
        duration_ms = int((time.monotonic() - started_at) * 1000)
        return {
            'success': False,
            # R4-C P1: bounded + truncated like the normal path (fixed dead
            # `'log_chunks' in locals()` check so logs are never dropped on timeout).
            'logs': _build_callback_logs(log_buffer, log_file) if 'log_buffer' in locals() else '',
            'exitCode': None,
            'errorMessage': f'任务执行超时（{timeout}s）',
            'durationMs': duration_ms,
        }
    except HTTPException as e:
        logging.exception('HTTP error during task execution')
        # RT-LOG: Fire-and-forget final flush of log stream pusher on HTTP exception
        if 'log_stream_pusher' in locals() and log_stream_pusher:
            await _flush_log_stream_bounded(log_stream_pusher)
        safe_detail = secret_redactor.redact_text(str(e.detail)) or ''
        return {
            'success': False,
            'logs': _build_callback_logs(log_buffer, log_file) if 'log_buffer' in locals() else '',
            'exitCode': None,
            'errorMessage': _truncate_error_message(safe_detail),
            'durationMs': int((time.monotonic() - started_at) * 1000),
        }
    except Exception as e:
        logging.exception('Unexpected error during task execution')
        # RT-LOG: Fire-and-forget final flush of log stream pusher on general exception
        if 'log_stream_pusher' in locals() and log_stream_pusher:
            await _flush_log_stream_bounded(log_stream_pusher)
        # P1（executor 一致性审计）：意外异常路径的进程树收尸。典型场景——
        # 单行 stdout 超过 StreamReader limit 抛 ValueError：旧实现只返回失败
        # 载荷，子进程仍活着且占着 live 槽位（心跳持续上报、admin 留僵尸
        # RUNNING）。任何走到这里的异常若进程尚未退出，先整树杀掉再回报。
        # 'proc' in locals() = spawn 已发生（此前异常时未绑定）；returncode
        # 非 None = 已正常退出（成功/超时路径），跳过避免多余 taskkill。
        if 'proc' in locals() and proc.returncode is None:
            await _kill_process_tree(proc)
            try:
                await asyncio.wait_for(proc.wait(), timeout=5)
            except Exception:
                pass
        safe_exc = secret_redactor.redact_text(str(e)) or ''
        return {
            'success': False,
            'logs': _build_callback_logs(log_buffer, log_file) if 'log_buffer' in locals() else '',
            'exitCode': None,
            'errorMessage': _truncate_error_message(safe_exc),
            'durationMs': int((time.monotonic() - started_at) * 1000),
        }
    finally:
        # S4-C2：先停看门狗，再兜底收尸。顺序不能反——「终态已定但进程还没
        # 死透」的那一瞬间若还挂着采样，就会多触发一次超限回调（幂等虽在，
        # 但没必要留这个窗口）。stop() 幂等，任何退出路径都走到这里。
        if memory_watchdog is not None:
            memory_watchdog.stop()
        # P1（executor 一致性审计）：兜底进程树收尸——覆盖除上方 except 之外
        # 的所有异常路径（如外层 CancelledError：停机/杀端点取消 worker 时，
        # 刚 spawn 的子进程不能变成无人认领的孤儿）。正常成功/超时路径进程
        # 已退出（returncode 非 None）→ 此处是零开销 no-op；与 except 分支的
        # 树杀幂等（同一检查条件，杀过必已 reap）。
        if 'proc' in locals() and proc.returncode is None:
            try:
                await _kill_process_tree(proc)
            except Exception:
                pass
        # E4/E5: the child is dead or was never spawned — drop the process
        # handle so kill/shutdown never tree-kills a reaped or absent proc.
        # Registry removal itself stays with _run_and_callback (terminal
        # callback ownership), matching node's release-on-completion posture.
        if entry is not None:
            entry.proc = None
        # NETOPT-6②：按本地登记标记严格 1:1 解除池解释器引用计数（若此前早退已释放，
        # 此处为无害 no-op，绝不二次递减）。
        _release_registered_pool_interpreter()
