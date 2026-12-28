"""FEAT-05: 执行产物（artifacts）收集与上传 —— executor-python 侧。

约定：任务在其工作目录下的 ``artifacts/`` 里写文件（截图 / 报表 / CSV …）。
任务结束时本模块扫描该目录，构造清单 ``[{name, size, sha256}]``，把每个文件以
multipart PUT 上传到 admin 的 ``/api/executions/<execId>/artifacts/<name>``
（复用执行器回调用的同一 token 做机器鉴权），再把清单随终态回调上报。

铁律：artifacts 永远是 best-effort —— 收集 / 上传任何异常都只记日志，绝不抛出、
绝不阻塞任务终态回调。清单只收录"实际上传成功"的条目，保证 DB 清单与可下载文件一致。
"""
from __future__ import annotations

import asyncio
import errno
import hashlib
import logging
import os
import random
import re
import stat
import time
from datetime import timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Callable

import httpx

from admin_api import build_admin_api_url
import auth as _auth_module
from auth import request_with_self_heal as _default_request_with_self_heal

# Module-level alias retained so existing tests can monkeypatch
# ``artifacts.request_with_self_heal``.
request_with_self_heal = _default_request_with_self_heal

logger = logging.getLogger(__name__)

# 与 admin 回调 DTO @ArrayMaxSize / 上传端点上限一致。
MAX_ARTIFACT_COUNT = 20
MAX_ARTIFACT_SIZE = 100 * 1024 * 1024  # 100 MB

_ART_DIR_NAME = "artifacts"
_CHUNK = 1024 * 1024  # 1 MiB，流式哈希

# 发现 3（executor-runtime.md 2026-12-01 第 4 节）：20 个产物原先**串行**上传，
# 单次回调前的墙钟 ≈ 20 × 单文件耗时；内网 4–40s，admin 慢时更长，这段时间
# admin 侧 execution 行一直是 running。改为有界并发 4（与 node
# ARTIFACT_UPLOAD_CONCURRENCY 对齐）：墙钟降到 ≈ Σt/4，同时在飞连接数有界，
# 不会把 admin 的上传端点或本地连接池打满。
ARTIFACT_UPLOAD_CONCURRENCY = 4

# ---------------------------------------------------------------------------
# ARTIFACT-RETRY（2026-12-02，与 executor-node/src/artifacts.ts 同一套语义）：
# 产物上传对 **429 / 503** 做**有界退避重试**，仍在终态回调之前完成。
#
# 为什么需要：上一轮（ARTIFACT-THROTTLE）把 429 从「静默丢弃」改成「warn 后
# 丢弃」，但**丢弃本身没变**。而 429 恰恰是唯一「等一会儿就好」的一档 ——
# admin 的 ``ARTIFACT_UPLOAD_THROTTLE_LIMIT``（默认 600/min/执行器）在 4 路
# 并发收尾、或多台执行器共用桶身份时会被瞬时打满；一次不加退避的 PUT 撞上去，
# 产物就永久丢了（任务成功、下载 404）。503 同理（admin 滚动重启 / 上游短暂
# 不可用）。
#
# 边界（数字即契约，测试逐条断言）：
#   - **只重试 429/503**。其它 4xx（400 非法名/id、401 token 轮换、403 无权限、
#     sha 不符…）是**确定性**的：重试只会把同样的拒绝重复三遍并推迟回调。
#   - **最多 3 次尝试**（1 次首发 + 2 次重试）。
#   - 退避表 ±20% jitter：0.2s → 0.6s（与 node ``ARTIFACT_RETRY_DELAYS_MS``
#     逐字对齐；jitter 幅度与 admin 侧 retry-backoff 同口径 0.2）。
#   - **总预算 ≤10s/文件**且**含请求时间**：deadline 在第一次 PUT 之前定下，
#     单次 ``timeout`` 被夹到「剩余预算」。
#   - ``Retry-After``（秒或 HTTP-date）优先于本地退避；解析失败忽略。
#   - **429 重试耗尽 ⇒ 维持「跳过 + warn」语义**，不抛、**不 failover**：限流桶
#     按执行器/地址分，换一台 admin 不会让同一个桶回血。
#   - **503 重试耗尽 ⇒ 回到既有 failover**（再试备用地址）：503 是端点级瞬时
#     故障，备用 admin 是另一台机器、另一套桶，与 429 不是一回事。
#   - **预算耗尽 ⇒ 不再发任何请求**（任何状态）：剩下的是终态回调的时间。
#   - 尝试次数按**端点**计：重试 = 同一请求打同一端点（3 次上限落在同一地址），
#     failover 不是重试（不消耗主地址额度）；真正的墙钟上界是
#     「首请求 60s + 重试阶段 10s」。
#   - **重试预算只覆盖退避 + 重试请求**，首请求保留原本 60s 超时（大产物不被误杀）。
#
# ## 为什么 429 与 503 不对称（评审要点）
#
# 两档共用同一套「3 次尝试 / 0.2→0.6s±20% / 10s 重试预算 / Retry-After 优先」的
# 机器，**差别只在耗尽之后做什么**，因为故障域不同：
#   - **429 = 限流，桶跟着执行器走**：admin 侧 ``ExecutorAwareThrottlerGuard`` 的桶键
#     是 ``executor:{x-executor-address}``。换到备用 admin 地址，同一执行器**仍落进
#     同一个键** ⇒ failover 只是再打一次注定被拒的请求并把重试额度烧掉。429 唯一
#     有效的动作是**等**（Retry-After 优先，其次本地退避）⇒ 耗尽即跳过 + 一条 warn。
#   - **503 = 端点级不可用**（滚动重启 / 连接池耗尽 / 单机过载）：故障域是「这一台
#     admin」，备用地址是另一台机器、另一套桶、另一份连接池 ⇒ 重试耗尽后回到**既有
#     failover**（每端点各 3 次尝试、各自退避）才是正确动作，且这是上一轮已验收的
#     契约（node ``__tests__/artifacts-streaming.spec.ts``：b.txt 主地址 503 后仍试
#     备用地址），重试不得把它吞掉。
#
# 一句话：**429 等（换地址无用），503 换（换地址有用）**；两者都不抛、不越预算、
# 只留一条 warn。
#
# 与「上传顺序 / 有界并发 4 / 背压 / 回调前完成」的关系：全部不变 —— 重试发生在
# ``_upload_one`` 内部、仍持有 ``asyncio.Semaphore`` 槽位，在飞请求数不放大。
# ---------------------------------------------------------------------------
ARTIFACT_RETRY_MAX_ATTEMPTS = 3
#: 退避基准（秒）：第 1 次失败后 0.2s，第 2 次失败后 0.6s（表比公式更好审计）。
ARTIFACT_RETRY_DELAYS: tuple[float, ...] = (0.2, 0.6)
#: 抖动幅度 ±20%（与 node ARTIFACT_RETRY_JITTER_RATIO 同口径）。
ARTIFACT_RETRY_JITTER_RATIO = 0.2
#: 单文件总预算（秒），**含**请求时间。
ARTIFACT_RETRY_BUDGET_SECONDS = 10.0
#: 单次 PUT 的硬超时（秒）；实际生效值再被剩余预算夹小。
#:
#: R14/task-53：30.0 → 60.0，与 node ``ARTIFACT_UPLOAD_TIMEOUT_MS`` 统一。
#: 定夺依据（不是「为了整齐」）：
#:   ① 两端上传的是**同一个后端接口**——``PUT /api/executions/:id/artifacts/:name``
#:      （admin ``artifacts.controller.ts`` 的 ``upload``），同一个 100MB
#:      ``MAX_ARTIFACT_SIZE``、同一个 20 件上限、同一套 3 次尝试 / 10s 重试预算。
#:      不存在「python 传的是更小的产物」或「走另一个 endpoint」这类可解释差异。
#:   ② 客户端超时**必须严格大于服务端死线**，否则两侧同刻到期：服务端正要
#:      返回 201/408，客户端先 abort，把「本可成功」的上传变成丢产物。
#:      admin 的 ``REQUEST_TIMEOUT_MS`` 默认 30000（TimeoutInterceptor 覆盖整个
#:      handler，**含** multer 解析；本机慢速 PUT 实测 30.01s 收到 HTTP 408）。
#:      旧值 30.0 与该死线**相等**，正是这种竞态。
#:   ③ 旧注释自己写明「100MB 产物在 20Mbps 链路约 40s」——40 > 30，旧值连自己
#:      写下的需求都满足不了，属遗留值而非有意差异。
#: 60s 让服务端始终先裁决，客户端只在端点真挂死（连接已建立、永不回包）时兜底；
#: 代价是那种情形下多占槽 30s，但此时同样注定失败，只影响 failover 的启动时刻。
#: R16/task-63：admin 的镜像常量 ``ARTIFACT_UPLOAD_TIMEOUT_MS``（R15 启动校验
#: 阈值）也由两侧 cross-runtime spec 一并读取断言，node/python/admin 三方同值。
ARTIFACT_UPLOAD_TIMEOUT_SECONDS = 60.0
#: 可重试状态码：只有这两档是「等一会儿可能就好」的。
ARTIFACT_RETRYABLE_STATUSES = frozenset({429, 503})


async def _sleep(seconds: float) -> None:  # pragma: no cover - 默认实现被测试替换
    """默认休眠实现；测试 monkeypatch 成「只记录不真等」（ARTIFACT-RETRY）。"""
    await asyncio.sleep(seconds)


def _now() -> float:
    """单调时钟（预算判定用；测试可 monkeypatch）。"""
    return time.monotonic()


def _random() -> float:
    """抖动随机源（测试可 monkeypatch 成固定值，退避值即确定）。"""
    return random.random()


def is_retryable_artifact_status(status: int) -> bool:
    """429/503 是唯一可重试的档位（见 ARTIFACT-RETRY 边界）。"""
    return status in ARTIFACT_RETRYABLE_STATUSES


#: RFC 9110 的 IMF-fixdate（服务端实际只会发这种）。
_IMF_FIXDATE_RE = re.compile(
    r"^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} "
    r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) "
    r"\d{4} \d{2}:\d{2}:\d{2} GMT$"
)


def parse_retry_after_ms(
    value: str | None, now_ms: float | None = None
) -> float | None:
    """解析 ``Retry-After`` 头（RFC 9110）：delta-seconds 或 HTTP-date。

    返回**毫秒**延迟（与 node 侧同名函数同单位）；**解析失败返回 None**
    （调用方退回本地退避），过去的日期返回 0（= 服务端说「现在可以了」）。

    只接受 IMF-fixdate 形状的日期，不用「解析器能吃下就收」：
    ``email.utils.parsedate_to_datetime('2s')`` 之类松解析会把畸形限流头变成
    几十年的延迟，把 10s 预算直接判死。秒数上限夹到 24h，同理。
    """
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None
    if raw.isdigit():
        return min(int(raw), 24 * 3600) * 1000.0
    if not _IMF_FIXDATE_RE.match(raw):
        return None
    try:
        at = parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        return None
    if at is None:
        return None
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    base = _now() * 1000.0 if now_ms is None else now_ms
    return max(0.0, at.timestamp() * 1000.0 - base)


def artifact_retry_delay(
    attempt: int,
    retry_after_ms: float | None = None,
    random_fn: "Callable[[], float] | None" = None,
) -> float:
    """第 ``attempt`` 次尝试失败后的延迟（**秒**）。纯函数，随机源可注入。

    attempt 是刚失败那次的序号（1 起）：1 ⇒ 0.2s±20%，2 ⇒ 0.6s±20%。
    ``retry_after_ms`` 非 None 时直接用它（服务端权威值）。

    ``random_fn`` 的默认值**在调用时**才取模块级 ``_random``（不是默认参数那样在
    定义时就绑定函数对象），否则 ``monkeypatch.setattr(artifacts, "_random", ...)``
    对这条路径完全无效 —— 测试会「看起来注入了固定值」却仍拿到随机延迟。
    """
    if retry_after_ms is not None:
        return max(0.0, retry_after_ms / 1000.0)
    rnd = _random if random_fn is None else random_fn
    effective = attempt if isinstance(attempt, int) and attempt >= 1 else 1
    idx = min(effective, len(ARTIFACT_RETRY_DELAYS)) - 1
    # 表内取字面值；表外按 2 倍继续外推（当前不可达，总尝试数上限是 3）。
    base = ARTIFACT_RETRY_DELAYS[idx] * (
        2 ** max(0, effective - len(ARTIFACT_RETRY_DELAYS))
    )
    # 随机源理论上 ∈ [0,1)，注入值不受控 —— 先夹取再映射，保证落在闭区间内。
    clamped = min(max(rnd(), 0.0), 1.0)
    factor = 1 + (clamped * 2 - 1) * ARTIFACT_RETRY_JITTER_RATIO
    return round(base * factor, 6)

# ART-NAME-01（本轮审计）：与 admin 的权威守卫**逐字对齐**。
# apps/admin-api/src/modules/artifacts/artifacts.constants.ts：
#   SAFE_ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/
# 此前这里只检查「首尾空白 + 路径分隔符」，于是 `.hidden.txt` / `a b.txt` /
# `x#frag.txt` / `_under.csv` / 超长名等本地放行、admin 一律 400。
# 其中 `#` 最阴险：它被 httpx 当作 URL fragment，`x#frag.txt` 实际只上传了
# `x`（admin 存的是 `x`），而清单里仍记 `x#frag.txt` —— DB 里挂着一个下载
# 必 404 的条目，真实文件则成了孤儿。这直接违反本模块开头「清单只收录实际上
# 传成功的条目，保证 DB 清单与可下载文件一致」的铁律。
# 现在按 admin 同一字符集**先过滤再构造 URL**，从源头消除该类不一致。
SAFE_ARTIFACT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$")

# ART-EXEC-ID-01（audit-r4 7-2）：executionId 会被拼进上传 URL 的路径段
# （``/api/executions/<executionId>/artifacts/...``）。executionId 由 admin 生成，
# 但纵深防御要求在拼接前做白名单校验——`#`（fragment）/ `?`（query）/ `/`
# （路径逃逸）等字符会让 URL 静默错位或打到别的资源上。字符集与 admin 侧
# executionId 的生成口径（URL-safe、字母数字开头）保持一致，并做长度上限约束。
SAFE_EXECUTION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def is_safe_execution_id(execution_id: str) -> bool:
    """executionId 是否满足上传 URL 的路径段白名单（见 ART-EXEC-ID-01）。

    使用 ``fullmatch`` 拒绝末尾带 ``\\n`` 的字符串（``match`` + ``$`` 会放行）。
    """
    return isinstance(execution_id, str) and bool(SAFE_EXECUTION_ID_RE.fullmatch(execution_id))


def is_safe_artifact_name(name: str) -> bool:
    """裸文件名是否满足 admin 的 SAFE_ARTIFACT_NAME_RE（同一字符集与长度）。

    使用 ``fullmatch`` 拒绝末尾带 ``\\n`` 的文件名（``match`` + ``$`` 会放行）。
    """
    return isinstance(name, str) and bool(SAFE_ARTIFACT_NAME_RE.fullmatch(name))


def artifacts_dir_for(work_dir: Path) -> Path:
    """任务工作目录下的产物目录约定路径。"""
    return Path(work_dir) / _ART_DIR_NAME


def _open_regular_nofollow(path: str | Path):
    """Open ``path`` read-only with ``O_NOFOLLOW`` and verify ``fstat`` is ``S_ISREG``."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    fd = os.open(path, flags)
    try:
        fst = os.fstat(fd)
        if not stat.S_ISREG(fst.st_mode):
            raise OSError(errno.EINVAL, "artifact target is not a regular file", str(path))
        return os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise


def _verify_parent_dir_not_symlink(path: str | Path) -> None:
    """Reject symlinked/non-directory artifact parent before opening leaf file."""
    parent = Path(path).parent
    st = os.lstat(parent)
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise OSError(errno.ELOOP, "artifact directory is a symlink or not a directory", str(parent))


def _sha256_of_fileobj(fh, *, max_size: int | None = None) -> tuple[str, int]:
    """Stream-hash an already-opened binary file object, returning ``(hexdigest, total_bytes)``."""
    h = hashlib.sha256()
    total = 0
    for chunk in iter(lambda: fh.read(_CHUNK), b""):
        total += len(chunk)
        if max_size is not None and total > max_size:
            raise ValueError(f"artifact exceeded MAX_ARTIFACT_SIZE ({total} > {max_size})")
        h.update(chunk)
    return h.hexdigest(), total


def _sha256_of(path: Path) -> str:
    with _open_regular_nofollow(path) as f:
        digest, _ = _sha256_of_fileobj(f)
    return digest


def collect_artifacts(work_dir: Path) -> list[dict[str, Any]]:
    """扫描 ``<work_dir>/artifacts/``（仅顶层普通文件，不递归），返回待上传项。

    过滤规则（均 best-effort + 记日志）：
      - 产物目录本身为符号链接或非目录时直接返回空列表（防软链逃逸）；
      - 符号链接 / 目录 / 非常规文件跳过；
      - 文件名含路径分隔符或非法字符（与 admin 裸文件名规则不一致）跳过；
      - 通过 ``O_NOFOLLOW`` 打开并 ``fstat`` 确认 ``S_ISREG``、大小 ``<= MAX_ARTIFACT_SIZE``、
        复验产物目录 ``(st_dev, st_ino)`` 未被调包，直接从已打开的 fd 计算 sha256；
      - 收集数量达到 MAX_ARTIFACT_COUNT 后跳过其余。

    每项含 name（裸文件名）、size、sha256、path。
    """
    art_dir = artifacts_dir_for(work_dir)
    try:
        dir_st = os.lstat(art_dir)
    except OSError:
        return []
    if stat.S_ISLNK(dir_st.st_mode) or not stat.S_ISDIR(dir_st.st_mode):
        logger.warning("artifacts: 拒绝非目录或符号链接产物目录 %s", art_dir)
        return []
    dir_id = (dir_st.st_dev, dir_st.st_ino)

    try:
        entries = sorted(art_dir.iterdir(), key=lambda p: p.name)
    except OSError as exc:
        logger.warning("artifacts: 无法列举产物目录 %s: %s", art_dir, exc)
        return []

    items: list[dict[str, Any]] = []
    for entry in entries:
        if len(items) >= MAX_ARTIFACT_COUNT:
            logger.warning(
                "artifacts: 超过 %d 个上限，跳过 %s 及其后文件",
                MAX_ARTIFACT_COUNT, entry.name,
            )
            break
        try:
            est = os.lstat(entry)
        except OSError as exc:
            logger.warning("artifacts: 无法 lstat %s: %s", entry.name, exc)
            continue
        if stat.S_ISLNK(est.st_mode):
            logger.warning("artifacts: 跳过符号链接 %s", entry.name)
            continue
        if not stat.S_ISREG(est.st_mode):
            continue
        # 与 admin SAFE_ARTIFACT_NAME_RE 对齐：以字母/数字开头，仅含
        # [A-Za-z0-9._-]，长度 ≤255（fullmatch 拒绝末尾换行）。不满足者本地即跳过
        # （admin 必 400），从源头杜绝「清单记了但下载 404」的 DB/磁盘不一致。
        if not is_safe_artifact_name(entry.name):
            logger.warning("artifacts: 跳过非法文件名 %r", entry.name)
            continue

        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
        try:
            fd = os.open(entry, flags)
        except OSError as exc:
            logger.warning("artifacts: 无法以 O_NOFOLLOW 打开 %s: %s", entry.name, exc)
            continue

        try:
            fst = os.fstat(fd)
            if not stat.S_ISREG(fst.st_mode):
                os.close(fd)
                logger.warning("artifacts: 跳过非常规文件 %s", entry.name)
                continue
            if fst.st_size > MAX_ARTIFACT_SIZE:
                os.close(fd)
                logger.warning(
                    "artifacts: 跳过超限文件 %s (%d bytes > %d)",
                    entry.name, fst.st_size, MAX_ARTIFACT_SIZE,
                )
                continue
            try:
                cur_dir_st = os.lstat(art_dir)
            except OSError as exc:
                os.close(fd)
                logger.warning("artifacts: 产物目录复验失败 %s: %s", art_dir, exc)
                return []
            if (
                stat.S_ISLNK(cur_dir_st.st_mode)
                or not stat.S_ISDIR(cur_dir_st.st_mode)
                or (cur_dir_st.st_dev, cur_dir_st.st_ino) != dir_id
            ):
                os.close(fd)
                logger.warning("artifacts: 检测到产物目录被替换（%s），中止收集", art_dir)
                return []
            with os.fdopen(fd, "rb") as fh:
                sha, actual_size = _sha256_of_fileobj(fh, max_size=MAX_ARTIFACT_SIZE)
        except ValueError:
            logger.warning(
                "artifacts: 跳过读取中超限文件 %s (> %d bytes)",
                entry.name, MAX_ARTIFACT_SIZE,
            )
            continue
        except OSError as exc:
            logger.warning("artifacts: 哈希失败 %s: %s", entry.name, exc)
            continue

        items.append({
            "name": entry.name,
            "size": actual_size,
            "sha256": sha,
            "path": str(entry),
        })
    return items


def _api_base(admin_base_url: str) -> str:
    """归一化到带 /api 前缀的 API base（与 admin_api.build_admin_api_url 同逻辑）。"""
    base = admin_base_url.rstrip("/")
    if not base.endswith("/api"):
        base = f"{base}/api"
    return base


def _executor_address_header() -> dict[str, str]:
    """ARTIFACT-THROTTLE：上传请求的**限流桶身份**头。

    admin 侧 ``ExecutorAwareThrottlerGuard`` 把产物上传认作机器面（已登记进
    ``EXECUTOR_MACHINE_PATH_PATTERNS``），桶键 = ``executor:{x-executor-address}``。
    不带这个头 ⇒ 退回出口 IP 桶：同 NAT 后多台执行器同时收尾（3 台 × 20 个产物）
    就会把 ``ARTIFACT_UPLOAD_THROTTLE``（600/min）之外的请求打成 429，而 429 落在
    ``_upload_one`` 的「确定性 4xx ⇒ 跳过」分支 ⇒ **产物静默丢弃**。

    取值口径与回调（``routers/execute.py`` 的 ``x-executor-address``）**同一表达式**：
    ``executor_address_public or executor_address`` —— 对外通告地址优先，否则用
    注册地址。该头**只影响限流桶**，不进被管应用 env。
    """
    from config import settings

    address = (
        getattr(settings, "executor_address_public", "")
        or getattr(settings, "executor_address", "")
        or ""
    ).strip()
    return {"x-executor-address": address} if address else {}


def _mask_address(address: str | None) -> str:
    """日志脱敏（ARTIFACT-THROTTLE）：保留首 2 / 尾 2 字符，够在同一批日志内区分执行器。"""
    if not address:
        return "<none>"
    if len(address) <= 4:
        return "***"
    return f"{address[:2]}***{address[-2:]}"


def _masked_executor_address() -> str:
    """本执行器的限流桶身份（脱敏后可进日志）；与请求头同一出处。"""
    return _mask_address(_executor_address_header().get("x-executor-address"))


def _candidate_bases(admin_base_url: str) -> list[str]:
    """主 URL + 同一执行器配置里的备用 admin URL（去重，保序）。

    与 node ``getAllAdminUrls`` 的 failover 语义对齐：主地址 401 自愈失败
    （token 刷新不可用）或连接失败时，依次尝试备用地址（它们读同一个 DB，
    令牌与产物互相可见）。"""
    from config import settings

    candidates = [admin_base_url]
    for url in (settings.admin_api_url_external, settings.admin_api_url_internal,
                settings.admin_api_url):
        if url and url.strip() and url.strip().rstrip('/') not in [c.rstrip('/') for c in candidates]:
            candidates.append(url.strip().rstrip('/'))
    return [_api_base(c) for c in candidates if c]


async def _upload_one(
    client: httpx.AsyncClient,
    admin_base_url: str,
    execution_id: str,
    item: dict[str, Any],
    token: str | None,
) -> bool:
    """PUT 上传单个产物；成功返回 True。任何异常吞掉并记日志。

    走 :func:`request_with_self_heal`（401 → 强制刷新 token → 重试一次）并
    在主地址失败时 failover 到配置里的备用 admin URL——与 node 侧
    admin-client 的 401 自愈 + 多地址 failover 对齐。文件以流式
    ``files={...: fh}`` 交给 httpx，多副本重试时重新 open，避免句柄耗尽。
    """
    name = item["name"]
    if not is_safe_artifact_name(name):
        logger.warning("artifacts: 拒绝上传非法产物名 %r", name)
        return False
    if not is_safe_execution_id(execution_id):
        logger.warning("artifacts: 拒绝上传非法 executionId %r", execution_id)
        return False
    current_token = token
    # ARTIFACT-RETRY：重试预算**不在文件开头启动** —— 首个请求保留它原本的
    # 60s（100MB 产物在 20Mbps 链路约 40s；把首请求也夹进 10s 会把「原本传得
    # 完的大产物」变成必丢，那是回归）。预算只在「第一次因 429/503 决定重试」
    # 那一刻开始计时，故单文件墙钟上界 =
    # **首请求 60s + 重试阶段 10s**，且只有撞上 429/503 才进入重试阶段。
    retry_deadline: float | None = None
    last_status = 0
    last_attempts = 0
    warned = False

    async def _put_with_reopen_self_heal(req_url: str, req_timeout: float) -> httpx.Response:
        nonlocal current_token
        req_headers = dict(_executor_address_header())
        if current_token:
            req_headers["Authorization"] = f"Bearer {current_token}"
        _verify_parent_dir_not_symlink(item["path"])
        if request_with_self_heal is not _default_request_with_self_heal:
            with _open_regular_nofollow(item["path"]) as fh:
                files = {"file": (name, fh, "application/octet-stream")}
                return await request_with_self_heal(
                    client, "put", req_url, token=current_token, files=files,
                    params={"sha256": item["sha256"]}, headers=req_headers,
                    timeout=req_timeout,
                )
        with _open_regular_nofollow(item["path"]) as fh:
            files = {"file": (name, fh, "application/octet-stream")}
            resp = await client.put(
                req_url, files=files, params={"sha256": item["sha256"]},
                headers=req_headers, timeout=req_timeout,
            )
        if resp.status_code != 401:
            return resp
        # 401 self-heal: refresh token and REOPEN with O_NOFOLLOW+fstat so the
        # retry streams full file bytes matching sha256 instead of an EOF handle.
        fresh = await _auth_module.force_token_refresh(failed_token=current_token)
        if not fresh or fresh == current_token:  # constant-time-exempt: 比较刷新前后自有令牌是否变化，非外部不可信输入校验
            return resp
        current_token = fresh
        retry_headers = dict(_executor_address_header())
        retry_headers["Authorization"] = f"Bearer {fresh}"
        _verify_parent_dir_not_symlink(item["path"])
        with _open_regular_nofollow(item["path"]) as fh:
            retry_files = {"file": (name, fh, "application/octet-stream")}
            return await client.put(
                req_url, files=retry_files, params={"sha256": item["sha256"]},
                headers=retry_headers, timeout=req_timeout,
            )

    for base in _candidate_bases(admin_base_url):
        url = f"{base}/executions/{execution_id}/artifacts/{name}"
        # 尝试次数按**端点**计（一个 admin 地址 = 一个端点）：重试是「同一请求打
        # 同一端点」，所以 3 次上限逐字落在一个地址上；而 failover 不是重试
        # （备用 admin 是另一台机器、另一套桶），它不消耗主地址的额度，否则 2 台
        # admin 的部署里 503 永远试不到备用地址，把上一轮已验收的 failover 语义
        # 改坏。墙钟上界由 deadline（10s/文件，含请求时间）兜住。
        attempts = 0
        while attempts < ARTIFACT_RETRY_MAX_ATTEMPTS:
            attempts += 1
            last_attempts = attempts
            if retry_deadline is None:
                # 首请求：完整超时，不受重试预算约束。
                timeout = ARTIFACT_UPLOAD_TIMEOUT_SECONDS
            else:
                # 重试阶段：夹到「剩余重试预算」。
                timeout = max(
                    0.1,
                    min(ARTIFACT_UPLOAD_TIMEOUT_SECONDS, retry_deadline - _now()),
                )
            try:
                # 每次尝试（含 401 自愈重试）均以 O_NOFOLLOW + fstat 重新打开文件：
                # 避免 httpx 已读至 EOF 的句柄被复用成空体上传。
                resp = await _put_with_reopen_self_heal(url, timeout)
            except Exception as exc:  # noqa: BLE001 —— best-effort
                logger.warning("artifacts: 上传 %s 失败: %s", name, exc)
                break  # 网络错 ⇒ 沿用既有 failover（换地址），不在此处退避重试
            last_status = resp.status_code
            if 200 <= last_status < 300:
                return True
            if is_retryable_artifact_status(last_status):
                # 429/503：有界退避重试，**同一地址**。第一次需要重试时才启动
                # 预算计时（见上方注释）：预算只覆盖「退避 + 重试请求」。
                if retry_deadline is None:
                    retry_deadline = _now() + ARTIFACT_RETRY_BUDGET_SECONDS
                delay = artifact_retry_delay(
                    attempts,
                    parse_retry_after_ms(
                        (resp.headers.get("retry-after") if resp.headers else None)
                    ),
                )
                exhausted = attempts >= ARTIFACT_RETRY_MAX_ATTEMPTS
                # 预算按「现在 + 这次要睡的」判：睡下去就越界 ⇒ 立刻放弃，把
                # 剩下的时间留给终态回调（铁律：绝不阻塞回调）。
                over_budget = (_now() + delay) > retry_deadline
                if not exhausted and not over_budget:
                    logger.debug(
                        "artifacts: 上传 %s 返回 HTTP %s，第 %d/%d 次尝试失败，"
                        "%dms 后重试 execId=%s",
                        name, last_status, attempts, ARTIFACT_RETRY_MAX_ATTEMPTS,
                        round(delay * 1000), execution_id,
                    )
                    await _sleep(delay)
                    continue
                # 预算耗尽：任何状态都不再发请求（剩下的是回调的时间）。
                # 429 耗尽：限流桶按执行器/地址分，换 admin 不会让同一个桶回血
                # ⇒ 直接跳过。
                if over_budget or last_status == 429:
                    _warn_artifact_skipped(item, execution_id, last_status, attempts)
                    warned = True
                    return False
                # 503 耗尽：端点级瞬时故障 ⇒ 沿用既有 failover（试备用地址）。
                logger.debug(
                    "artifacts: 上传 %s 在 %s 连续 HTTP 503，尝试下一个 admin 地址 "
                    "execId=%s",
                    name, _masked_executor_address(), execution_id,
                )
                break
            # 确定性 4xx（非法名/id、sha 不符、403）failover 无意义。401 不在此列：
            # request_with_self_heal 已经自愈过一轮，仍 401 ⇒ 试备用地址。
            if 400 <= last_status < 500 and last_status != 401:
                warned = True
                _warn_artifact_skipped(item, execution_id, last_status, attempts)
                return False
            logger.debug(
                "artifacts: 上传 %s 在 %s 失败（HTTP %s），尝试下一个 admin 地址",
                name, _masked_executor_address(), last_status,
            )
            break
    if not warned and last_status:
        _warn_artifact_skipped(item, execution_id, last_status, last_attempts)
    return False


def _warn_artifact_skipped(
    item: dict[str, Any], execution_id: str, status: int, attempts: int
) -> None:
    """最终失败（跳过）时的唯一一条 warn：状态码、尝试次数、execId、脱敏地址。"""
    logger.warning(
        "artifacts: 上传 %s 返回 HTTP %s（跳过，不阻塞回调） attempt=%d/%d "
        "execId=%s x-executor-address=%s%s",
        item["name"], status, attempts, ARTIFACT_RETRY_MAX_ATTEMPTS,
        execution_id, _masked_executor_address(),
        (
            "; 429=限流桶被打满 ⇒ 该产物已丢弃：检查 admin 侧 "
            "ARTIFACT_UPLOAD_THROTTLE_LIMIT（默认 600/min/执行器）与该路由的"
            "机器面白名单登记"
        ) if status == 429 else "",
    )


async def gather_artifacts_for_callback(
    execution_id: str,
    work_dir: Path,
    admin_base_url: str | None,
    token: str | None,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, str]]:
    """收集 + 上传产物，返回可入库的清单 ``[{name,size,sha256}]``（仅上传成功项）。

    任何失败均 best-effort 吞掉并返回**尽量**的清单（可能为空）。绝不抛异常。
    """
    if not admin_base_url:
        return []
    # ART-EXEC-ID-01（audit-r4 7-2）：入口处对 executionId 做白名单断言——
    # 非法 id 直接返回空清单（best-effort 铁律），绝不把异常字符拼进上传 URL。
    if not is_safe_execution_id(execution_id):
        logger.warning("artifacts: 拒绝为非法 executionId %r 收集/上传", execution_id)
        return []
    try:
        # 发现 3：collect_artifacts 对每个文件做 hashlib.sha256（20×100MB = 2GB），
        # 直接调用会把事件循环整段占住 —— 心跳、pull 长轮询、日志落盘、kill 命令
        # 全部停摆。搬到工作线程（与 maintenance.py:894 的
        # `await asyncio.to_thread(cleanup_work_dir)` 同款写法），排序/过滤/上限
        # 语义完全不变（to_thread 只是换执行线程）。
        items = await asyncio.to_thread(collect_artifacts, Path(work_dir))
    except Exception as exc:  # noqa: BLE001
        logger.warning("artifacts: 收集阶段异常: %s", exc)
        return []
    if not items:
        return []

    if client is None:
        # NETOPT-D P3 / O-24：复用 scheduler 的 per-loop 共享连接池，不再
        # 为每次回调产物上传新建/关闭一个 AsyncClient（冷连接抖动会放大
        # 上传失败率）。延迟导入避免模块级 artifacts↔scheduler 环。
        from scheduler import get_http_client
        client = get_http_client()
    http_client = client  # 非 None：上面分支已兜底
    sem = asyncio.Semaphore(ARTIFACT_UPLOAD_CONCURRENCY)

    async def _upload(item: dict[str, Any]) -> bool:
        # 单文件 best-effort：异常只记日志并让该条目落选，不打断其余并发上传，
        # 也不影响回调（铁律）。failover / 401 自愈仍在 _upload_one 内部逐文件完成。
        async with sem:
            try:
                return await _upload_one(
                    http_client, admin_base_url, execution_id, item, token
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("artifacts: 上传 %s 抛出（跳过）: %s", item["name"], exc)
                return False

    # gather 保序返回 ⇒ 清单顺序 = collect_artifacts 的排序结果，与串行实现逐字
    # 一致（完成顺序不参与清单排序）。
    results = await asyncio.gather(*(_upload(item) for item in items))
    manifest: list[dict[str, str]] = [
        {"name": item["name"], "size": item["size"], "sha256": item["sha256"]}
        for item, ok in zip(items, results)
        if ok
    ]
    if manifest:
        logger.info("artifacts: 已上传 %d 个产物 for %s", len(manifest), execution_id)
    return manifest
