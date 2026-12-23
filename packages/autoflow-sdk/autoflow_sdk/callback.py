"""Per-execution Admin API callback client (N23/N27 parity with node SDK).

Since round 7/8 the executors inject three variables into task subprocesses:

- ``AUTOFLOW_CALLBACK_TOKEN`` — a one-shot ``v1.<executionId>.<exp>.<hmac>``
  token bound to THIS execution (never the executor shared token, SEC-01);
- ``AUTOFLOW_ADMIN_API_URL`` — Admin API base URL (non-secret routing info);
- ``AUTOFLOW_EXECUTOR_ADDRESS`` — the address this executor registered with
  (N27), stamped onto callback items automatically;
- ``AUTOFLOW_DEVICE_FINGERPRINT`` — the executor's stable install identity
  ``sha256(deviceId + ':' + installSalt)`` (ADR-017 阶段 3, protocol v6),
  stamped onto callback items automatically. This is the callback face's
  **row identity**: a shared/legacy callback token is bound to no executor
  row, and pull mode allows several rows to share one address, so the
  fingerprint is what lets the admin attribute a callback to the row that
  dispatched it.

Task code uses them via ``TaskContext``::

    ctx = TaskContext.from_env()
    if ctx.callback.enabled:
        ctx.report_success(summary="3 rows written")
    # or, on failure:
    ctx.report_failure(ValueError("upstream 503"))

The client is ENABLED when the Admin API URL and the callback token are
present — ``AUTOFLOW_EXECUTOR_ADDRESS`` is optional (N27 made it optional on
the admin-api's ``v1.`` per-execution callback path, and the node SDK has
always treated it as optional; U14 aligns python with that semantics). When
disabled, construction still succeeds (so ``ctx.callback.enabled`` can be
checked), but any report attempt raises :class:`CallbackDisabledError`
naming the missing variables — the same contract as the node SDK's
``HttpClient.disabledReason``.

Payload shape follows admin-api's ``CallbackItemDto``
(apps/admin-api/src/modules/task/dto/execution-callback.dto.ts):
``POST {admin_api_url}/api/executions/callback`` with
``Authorization: Bearer <token>`` and a JSON array body of
``{executionId, status, executorAddress?, logs?, errorMessage?,
failureReason?, durationMs?}`` items.

Responses arrive in admin-api's global ``{code, message, data}`` envelope
(ResponseInterceptor); :meth:`CallbackClient.report` unwraps it and returns
the inner ``data`` — for the callback endpoint that is ``{results: [...]}``.
"""
from typing import Any, Dict, List, Optional

import datetime
import email.utils
import random
import time

import httpx

from .http import HttpClientError

# CallbackItemDto field constraints (keep in sync with the admin DTO).
ERROR_MESSAGE_MAX_LENGTH = 4096
# Callback ``logs`` cap, measured in UTF-16 code units (JavaScript
# ``String.length``): 512,000 astral characters are 1,024,000 units. Truncation
# never splits a surrogate pair, so a summary may end slightly shorter.
LOGS_MAX_LENGTH = 512_000
# admin-api's execution-callback controller rejects empty batches
# (EXECUTION_CALLBACK_BATCH_EMPTY) and batches over 100 items
# (EXECUTION_CALLBACK_BATCH_TOO_LARGE) as a whole with HTTP 400 — and 4xx is
# not retried. report() rejects both locally before issuing any request.
CALLBACK_BATCH_MAX_ITEMS = 100

# NETOPT-10-1: bounded retry for report(). A single transient network blip
# previously lost the terminal callback entirely — the execution then sat
# RUNNING until admin's stale sweep "recovered" it as stale_recovered, and the
# real failureReason/errorMessage was lost forever (see executor-python's
# _send_callback_with_retry, O-20). Retries are safe because admin's
# transitionToTerminal is guarded by `status IN (open gate)`: a duplicate
# terminal callback affects 0 rows (idempotent).
CALLBACK_MAX_ATTEMPTS = 3
CALLBACK_RETRY_BASE_DELAY_S = 0.5
CALLBACK_RETRY_MAX_DELAY_S = 2.0
CALLBACK_RETRY_JITTER_S = 0.25

# R177-A1: 单次重试等待的**硬上限**（秒），对指数退避与 Retry-After 一体适用。
#
# 为什么要上限：Retry-After 是**服务端可控**的输入。没有上限时一句
# "Retry-After: 3600" 就能把任务进程钉住一小时——本客户端是同步阻塞 API，
# 调用方（任务代码）没有任何脱身手段，而任务本身还有 executor 的超时预算。
# 有上限时最坏总耗时可算：attempts×timeout + (attempts-1)×上限。
#
# 为什么上限取 5s（而不是 node SDK 的 maxWaitMs=30s）：本通道是任务内**同步**
# 回调，阻塞的是任务自己的收尾路径；node 的 30s 上限对应它 4 次尝试的通用重试面
# （含幂等 GET）。两者都"尊重但封顶"，只是预算不同——差异在两边的 parity
# 注释里互相引用，改任何一端前先读另一端。
CALLBACK_RETRY_MAX_WAIT_S = 5.0

# ExecutionFailureReason enum values accepted by the DTO validation.
#
# A3（executor-protocol）：白名单收窄为**执行器可上报子集**——`stale_recovered`
# 是 admin 的 stale sweep 写入的溯源标记，语义上只有 admin 才该写，上报方无从
# 得知自己的执行是被谁终态化的。admin 的回调 DTO（@IsIn）已同步收窄，故此处
# 一并调整，否则 SDK 本地放行、admin 却 400（且一个非法取值会拒掉**整批**回调）。
#
# 单一事实源：packages/executor-protocol/protocol.json 的
# failureReason.executorReportable——tests/test_executor_protocol.py 逐值断言。
VALID_FAILURE_REASONS = frozenset({
    "package_fetch_failed",
    "script_error",
    "timeout",
    "executor_offline",
    "executor_restart",
    # BUG-10: 执行器侧细分分类（依赖安装 / Git 拉取 / 运行时缺失）
    "dependency_install_failed",
    "git_fetch_failed",
    "runtime_missing",
    # EXP-01（本轮体验审查）：沙箱已配置但不可用（bwrap 缺失 / 用户命名空间
    # 被禁 / 在 Windows 上启用）。python 执行器自 F-1 起就会产出该值，但四端
    # 枚举都没有它——admin 的 @IsIn 命中即 400，而执行器把 4xx 当不可重试、
    # **整批放弃**，导致该机所有任务的终态回调永久丢失。现补齐四端。
    "sandbox_unavailable",
    # python_task_multiversion: 任务声明的 Python 版本无法获取
    # （缓存池缺失且按需下载失败/下载源不可达）。明确失败语义——不回退宿主
    # 解释器（回退会静默掩盖版本不匹配）。
    "interpreter_unavailable",
    "killed",
    "unknown",
})


def _truncate_to_utf16_units(value: str, max_units: int = LOGS_MAX_LENGTH) -> str:
    """Truncate ``value`` to at most ``max_units`` UTF-16 code units.

    The callback ``logs`` budget follows JavaScript ``String.length`` (UTF-16
    code units): 512,000 astral characters are 1,024,000 units. Python's
    ``len()`` counts code points, so account for each astral code point as two
    units. Python strings are indexed by code point, so slicing here never
    splits a surrogate pair; the returned prefix can be one unit shorter than
    the budget (e.g. when the next character is an emoji). The installed
    admin validator.js ``isLength`` currently discounts surrogate pairs, so
    this is a conservative defensive cap rather than a reproduction of a 400.
    """
    # P-05: O(1) cheap fast path — 2 * len(value) is an upper bound on the
    # UTF-16 code-unit count, so short strings need no loop at all. Beware:
    # `len(value) <= max_units` alone is UNSAFE (512k astral chars already
    # occupy 1,024,000 UTF-16 units). Never encode the whole string here:
    # a multi-MB summary used to allocate a ~2x temporary bytes buffer before
    # discarding everything past the cap.
    if len(value) * 2 <= max_units:
        return value
    used = 0
    for index, char in enumerate(value):
        width = 2 if ord(char) > 0xFFFF else 1
        if used + width > max_units:
            return value[:index]
        used += width
    return value


def _parse_retry_after(raw: Any) -> Optional[float]:
    """解析 ``Retry-After`` 头（delta-seconds 或 HTTP-date）为秒数；无法解析 → None。

    R177-A1：429/503 是**服务端告诉我们什么时候再来**的唯一正式渠道。此前
    ``report()`` 完全忽略它，固定 0.5s/1.0s 退避——服务端说「5 秒后再来」，
    客户端 0.5 秒后就再撞一次，必然再吃一个 429，把 3 次尝试预算烧光。
    node SDK（``parseRetryAfterHeader``）一直是尊重的，此处对齐。

    只读头部，不做网络时间同步；HTTP-date 按本机时钟解释（与 node 同款语义）。
    返回值**未封顶**——封顶由 ``_retry_delay`` 统一施加，便于单测分别验证。
    """
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    # delta-seconds：只接受非负整数（HTTP 规范），"-5" / "1.5" 视为无效
    if text.isdigit():
        try:
            return float(int(text))
        except (TypeError, ValueError):  # pragma: no cover - isdigit 已保证
            return None
    # HTTP-date（如 Wed, 21 Oct 2015 07:28:00 GMT）；解析失败退化为 None（走普通退避）
    try:
        parsed = email.utils.parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        # 无时区的日期按 GMT 解释（HTTP-date 的规范时区），避免本机时区漂移
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    delta = (parsed - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
    return max(0.0, delta)


class CallbackDisabledError(RuntimeError):
    """Raised when a callback is attempted without the required credentials."""


def unwrap_envelope(payload: Any) -> Any:
    """Strip admin-api's global ``{code, message, data}`` response envelope.

    The ResponseInterceptor in apps/admin-api wraps every successful body;
    without this the caller's ``result["results"]`` lookup would hit the
    envelope and see nothing (U14). Bodies that do not look like the
    envelope (proxies, tests, future non-enveloped endpoints) are returned
    unchanged.

    PK-06 (DEEP_REVIEW 0ef3bbe): criterion unified with acf-cli /
    mcp-server / node-sdk — "payload is a dict, has a ``data`` key, and
    ``code`` is a number". The interceptor's ``code`` is always numeric
    (``response.statusCode ?? 200``), so a numeric ``code`` identifies the
    envelope precisely; the presence of ``message`` is no longer part of
    the test. A string-``code`` payload (e.g. ``{"code":"200","message":"x",
    "data":{...}}`` — a third-party body that merely carries the three keys)
    is passed through unchanged instead of being unwrapped, so the same
    payload now behaves identically on all four client ends.
    """
    if (
        isinstance(payload, dict)
        and "data" in payload
        and isinstance(payload.get("code"), int)
        and not isinstance(payload.get("code"), bool)
    ):
        return payload["data"]
    return payload


class CallbackClient:
    """Synchronous client for ``POST /api/executions/callback``."""

    def __init__(
        self,
        admin_api_url: Optional[str] = None,
        token: Optional[str] = None,
        executor_address: Optional[str] = None,
        execution_id: Optional[str] = None,
        timeout: float = 10.0,
        device_fingerprint: Optional[str] = None,
    ) -> None:
        self.admin_api_url = (admin_api_url or "").rstrip("/")
        self.token = token or ""
        self.executor_address = executor_address or ""
        self.execution_id = execution_id or ""
        self.timeout = timeout
        # ADR-017 阶段 3 (protocol v6): optional, exactly like
        # executor_address — the client stays enabled without it and simply
        # leaves the key off callback items. Note it is *appended* after the
        # existing keyword parameters so every positional/keyword call site
        # written against N23/N27 keeps working unchanged.
        self.device_fingerprint = device_fingerprint or ""
        # POOL-02（审计 P2，2026-10-17）：实例级 httpx.Client 单例。
        #
        # 此前 report() 的每次尝试（含 NETOPT-10-1 的三次重试）都在 with 里
        # 新建一个 httpx.Client——单次 report 最坏付 3 次完整 TLS 握手，而
        # 回调恰恰是在「网络已经不稳」时才重试，重复握手把重试预算烧在
        # 建立连接上。现与 autocodeflow-notify / autocodeflow-http 对齐：
        # 懒初始化实例级 client 复用连接池，close() 显式释放。
        #
        # 为什么可以安全复用：CallbackClient 本就是「一次执行一个实例」的
        # 短生命周期对象（TaskContext 持有），同步单线程使用，无并发写。
        self._client: Optional[httpx.Client] = None

        # U14: enabled semantics aligned with the node SDK — only url+token
        # are required. AUTOFLOW_EXECUTOR_ADDRESS is optional since N27: the
        # admin-api `v1.` per-execution callback path does not require
        # executorAddress on items (the token is already execution-bound),
        # so a N23-era executor that never injects it must not disable
        # callbacks. When present, it is still auto-stamped on items (N27).
        # AUTOFLOW_DEVICE_FINGERPRINT is optional for the same reason
        # (ADR-017 阶段 3): the shared/legacy token path is exactly the case
        # that *benefits* from it, so requiring it would break the callers
        # that need it most. Absent → the key is omitted from items.
        missing = []
        if not self.admin_api_url:
            missing.append("AUTOFLOW_ADMIN_API_URL")
        if not self.token:
            missing.append("AUTOFLOW_CALLBACK_TOKEN")
        #: Whether the Admin API URL and callback token are both present.
        self.enabled = not missing
        #: Reason for being disabled (populated only when ``enabled`` is False).
        self.disabled_reason: Optional[str] = None
        if not self.enabled:
            self.disabled_reason = (
                "CallbackClient is disabled: Admin API callback credentials are "
                "missing (" + ", ".join(missing) + " were not present in the "
                "environment; older executors never inject them, see SEC-01/N23). "
                "Provide them via TaskContext(callback_token=..., admin_api_url=...) "
                "if callbacks are required (AUTOFLOW_EXECUTOR_ADDRESS is optional "
                "and only used to auto-stamp callback items, N27)."
            )

    # ------------------------------------------------------------------ url

    @property
    def callback_url(self) -> str:
        """Full callback endpoint URL; tolerates a base that already ends in /api."""
        if self.admin_api_url.endswith("/api"):
            return f"{self.admin_api_url}/executions/callback"
        return f"{self.admin_api_url}/api/executions/callback"

    # ------------------------------------------------------------------ pool

    def _get_client(self) -> httpx.Client:
        """POOL-02: 懒初始化实例级 httpx.Client（复用连接池）。

        同步单线程使用（CallbackClient 一次执行一个实例），check-then-set
        无需锁。``is_closed`` 检查让 close() 之后的再次使用自动重建——
        report() 的语义因此不受「先 close 后 report」影响。
        """
        if self._client is None or self._client.is_closed:
            # NETOPT-E P3-4: 内部通道禁代理直连内网（与 http.py / notify 同款）
            self._client = httpx.Client(timeout=self.timeout, trust_env=False)
        return self._client

    def close(self) -> None:
        """显式关闭底层 client（连接池释放；幂等）。"""
        if self._client is not None and not self._client.is_closed:
            self._client.close()
        self._client = None

    def __enter__(self) -> "CallbackClient":
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()

    def __del__(self) -> None:  # pragma: no cover - 析构兜底，无法确定性测试
        """析构兜底：尽力而为地释放连接池，**绝不**抛异常。"""
        client = getattr(self, "_client", None)
        if client is None:
            return
        try:
            if not client.is_closed:
                client.close()
        except Exception:  # noqa: BLE001 - 析构路径禁止抛异常
            pass

    # ------------------------------------------------------------------ core

    def report(self, items: List[Dict[str, Any]]) -> Any:
        """POST a batch of CallbackItemDto dicts.

        Returns the unwrapped payload: admin-api wraps every response in a
        ``{code, message, data}`` envelope (global ResponseInterceptor) and
        the callback endpoint's ``data`` is ``{results: [{executionId,
        success, error?}, ...]}`` — callers get that inner object directly.
        Non-enveloped bodies are passed through unchanged.

        Raises CallbackDisabledError without credentials, HttpClientError on a
        non-2xx answer from the Admin API (the message is enriched with the
        envelope's ``message`` field when present; ``error_code`` / ``params``
        expose the stable code — R177-A1). HttpClientError subclasses
        httpx.HTTPStatusError, so pre-existing ``except`` clauses still match.

        Raises ValueError before any HTTP call when ``items`` is empty or has
        more than :data:`CALLBACK_BATCH_MAX_ITEMS` entries: admin-api rejects
        such a batch as a whole (``EXECUTION_CALLBACK_BATCH_EMPTY`` /
        ``EXECUTION_CALLBACK_BATCH_TOO_LARGE``) and 4xx is not retried.

        429/503 的重试尊重服务端 Retry-After（delta-seconds 或 HTTP-date），
        单次等待封顶 CALLBACK_RETRY_MAX_WAIT_S——尊重但不被钉死（R177-A1）。
        """
        if not self.enabled:
            raise CallbackDisabledError(self.disabled_reason)
        batch_size = len(items)
        if batch_size == 0:
            raise ValueError(
                "callback batch is empty; admin-api requires between 1 and "
                f"{CALLBACK_BATCH_MAX_ITEMS} items (EXECUTION_CALLBACK_BATCH_EMPTY)"
            )
        if batch_size > CALLBACK_BATCH_MAX_ITEMS:
            raise ValueError(
                f"callback batch has {batch_size} items but admin-api accepts at most "
                f"{CALLBACK_BATCH_MAX_ITEMS} (EXECUTION_CALLBACK_BATCH_TOO_LARGE)"
            )
        payload = [self._with_defaults(item) for item in items]
        # NETOPT-10-1: retry network-layer failures and 5xx/429 with bounded
        # exponential backoff + jitter. Non-retryable 4xx keep single-shot
        # semantics (a rejected batch is a contract violation — validation
        # errors won't heal on retry, and burning attempts only delays the
        # caller's own fallback).
        #
        # NETOPT-C P3: 与 executor 侧回调通道的重试差异是**有意的**——executor
        # (apps/executor-python/routers/execute.py) 对 401/408 做有限重试且有
        # 落盘重放兜底；SDK 是无状态任务代码的同步通道，4xx 一律单发即抛
        # （含 408），任务作者须自行处理终态上报。若要对等加 408 重试，必须
        # 同时补磁盘重放，否则只是放大重复回调（admin 终态幂等靠
        # status IN (open gate) 条件 UPDATE，不是万能）。
        #
        # NETOPT-D P3（跨包交叉引用）: 与 autocodeflow-http 的策略差异同样
        # **有意**——该包是通用任务出站通道，4xx 不抛（透传响应体）且对
        # ProtocolError 不重试（对端中途断连重试收益低）；本包与 autocodeflow-ai
        # 则重试 ProtocolError（有界）并对 4xx 抛异常（回调=契约、AI=可降级
        # 分类）。改任何一端的重试集前，先读对端 docstring 对齐语义。
        last_error: Optional[Exception] = None
        for attempt in range(1, CALLBACK_MAX_ATTEMPTS + 1):
            try:
                # POOL-02: 复用实例级连接池——重试不再每次新建 client
                # （此前最坏 3 次完整 TLS 握手，而重试恰恰发生在网络不稳时）。
                resp = self._get_client().post(
                    self.callback_url,
                    json=payload,
                    headers={"Authorization": f"Bearer {self.token}"},
                )
                if resp.status_code >= 500 or resp.status_code == 429:
                    last_error = self._status_error(resp)
                    if attempt < CALLBACK_MAX_ATTEMPTS:
                        # R177-A1: 429/503 尊重服务端 Retry-After（delta-seconds
                        # 或 HTTP-date）；解析不出 → None → 退回普通指数退避。
                        # 上限由 _retry_delay 统一封顶（CALLBACK_RETRY_MAX_WAIT_S）。
                        self._sleep_before_retry(
                            attempt,
                            _parse_retry_after(resp.headers.get("retry-after")),
                        )
                        continue
                    raise last_error
                if resp.status_code >= 300:
                    raise self._status_error(resp)
                try:
                    body = resp.json()
                except ValueError:
                    # NETOPT-C P3: 2xx 但 body 非 JSON = 服务端契约违约。按
                    # docstring 承诺的类型契约统一抛 HTTPStatusError（原先裸
                    # ValueError 不在契约内，调用方 catch HTTPStatusError 会漏）。
                    body_preview = resp.text[:200].replace("\n", " ")
                    # NETOPT-D P3: 消息带 body 摘要（前 200 字符），排障有信息量。
                    # R177-A1: 类型统一为 HttpClientError——回调通道抛出的每一个
                    # 状态错误都必须是同一个**导出的**类型，否则调用方要为本通道
                    # 单独写一份 except。
                    raise HttpClientError(
                        "Admin API returned non-JSON body on 2xx callback response: "
                        f"{body_preview!r}",
                        request=resp.request,
                        response=resp,
                    ) from None
                return unwrap_envelope(body)
            except httpx.TransportError as exc:
                # Transport-level failure (connect/read/write/timeout/protocol
                # reset). After the final attempt the original exception type
                # is re-raised so callers can still catch httpx.ReadTimeout & co.
                last_error = exc
                if attempt < CALLBACK_MAX_ATTEMPTS:
                    self._sleep_before_retry(attempt)
                    continue
                raise
        raise last_error  # pragma: no cover - loop always returns or raises

    @staticmethod
    def _retry_delay(attempt: int, retry_after_s: Optional[float] = None) -> float:
        """本次重试等待的秒数（**不含抖动**，纯函数，便于单测钉死）。

        R177-A1 的两条不变量：
        1. **尊重** Retry-After——服务端指定的等待优先于我们自己猜的指数退避
           （取大者，而不是取小者：退避只是下限猜测，Retry-After 才是服务端的
           明确答复）；
        2. **有硬上限**——退避与 Retry-After 一并封顶 CALLBACK_RETRY_MAX_WAIT_S，
           否则一句 "Retry-After: 3600" 就能把同步调用方钉死一小时。
        """
        backoff = min(
            CALLBACK_RETRY_BASE_DELAY_S * (2 ** (attempt - 1)),
            CALLBACK_RETRY_MAX_DELAY_S,
        )
        if retry_after_s is None:
            return backoff
        return min(max(backoff, retry_after_s), CALLBACK_RETRY_MAX_WAIT_S)

    @classmethod
    def _sleep_before_retry(
        cls, attempt: int, retry_after_s: Optional[float] = None
    ) -> None:
        """Sleep the bounded retry delay plus jitter between attempts.

        retry_after_s 是服务端 Retry-After 的解析结果（秒）；None 表示没有该头或
        无法解析——两种情况都退回普通指数退避。抖动只加在已封顶的延迟之上，
        不会把上限顶穿（最多 +CALLBACK_RETRY_JITTER_S）。
        """
        delay = cls._retry_delay(attempt, retry_after_s)
        time.sleep(delay + random.uniform(0, CALLBACK_RETRY_JITTER_S))

    @staticmethod
    def _status_error(resp: httpx.Response) -> HttpClientError:
        """HttpClientError whose message carries admin-api's envelope detail.

        ``raise_for_status`` alone would only say "401 Client Error", hiding
        the server-side reason ("Invalid or expired execution callback
        token", validation messages, ...).

        R177-A1（轴 1 错误面）：类型从裸 httpx.HTTPStatusError 收窄为
        HttpClientError —— 即 http.py 里那个**已导出**的子类。此前同一个 SDK
        的两条通道抛两种类型：client.get() 的 404 可以被
        `except autoflow_sdk.HttpClientError` 接住，ctx.report_failure() 的 401
        却接不住；而且回调错误拿不到 error_code / params，用户无法区分
        「4xx 契约拒绝（重试无用）」与「429 限流（该退避）」。子类关系保证
        既有的 `except httpx.HTTPStatusError` 逐字节照旧生效。
        """
        detail = ""
        try:
            body = resp.json()
        except ValueError:
            body = None
        if isinstance(body, dict):
            message = body.get("message")
            if isinstance(message, str) and message:
                detail = f": {message}"
            elif isinstance(message, list) and message:
                detail = ": " + "; ".join(str(m) for m in message)
        return HttpClientError(
            f"Client error {resp.status_code} for {resp.request.method} "
            f"{resp.request.url}{detail}",
            request=resp.request,
            response=resp,
        )

    def _with_defaults(self, item: Dict[str, Any]) -> Dict[str, Any]:
        """Fill executionId / executorAddress / deviceFingerprint on items
        that omit them (N27, ADR-017 阶段 3).

        executorAddress is only stamped when this client knows the address —
        the admin-api `v1.` callback path treats it as optional, so an
        executor that never injected AUTOFLOW_EXECUTOR_ADDRESS must not send
        an empty one. ``deviceFingerprint`` follows the identical rule
        (injected as ``AUTOFLOW_DEVICE_FINGERPRINT``, protocol v6): present
        only when known, never empty-string, and an explicit value supplied
        by the caller always wins.
        """
        filled = dict(item)
        if not filled.get("executionId"):
            filled["executionId"] = self.execution_id
        if not filled.get("executorAddress") and self.executor_address:
            filled["executorAddress"] = self.executor_address
        if not filled.get("deviceFingerprint") and self.device_fingerprint:
            filled["deviceFingerprint"] = self.device_fingerprint
        return filled

    # ------------------------------------------------------- convenience

    def report_success(
        self,
        summary: Optional[str] = None,
        duration_ms: Optional[int] = None,
    ) -> Any:
        """Report status=success for this client's execution."""
        item: Dict[str, Any] = {
            "executionId": self.execution_id,
            "status": "success",
        }
        if self.executor_address:
            item["executorAddress"] = self.executor_address
        if self.device_fingerprint:
            item["deviceFingerprint"] = self.device_fingerprint
        if summary:
            item["logs"] = _truncate_to_utf16_units(summary)
        if duration_ms is not None:
            item["durationMs"] = duration_ms
        return self.report([item])

    def report_failure(
        self,
        error: Any,
        summary: Optional[str] = None,
        duration_ms: Optional[int] = None,
        failure_reason: str = "script_error",
    ) -> Any:
        """Report status=failed for this client's execution.

        ``error`` (any object) is stringified into ``errorMessage`` and
        truncated to the DTO's 4 KB cap; ``failure_reason`` must be one of
        admin-api's ExecutionFailureReason values (default ``script_error``).
        """
        if failure_reason not in VALID_FAILURE_REASONS:
            raise ValueError(
                f"invalid failure_reason {failure_reason!r}; expected one of "
                + ", ".join(sorted(VALID_FAILURE_REASONS))
            )
        item: Dict[str, Any] = {
            "executionId": self.execution_id,
            "status": "failed",
            "errorMessage": str(error)[:ERROR_MESSAGE_MAX_LENGTH],
            "failureReason": failure_reason,
        }
        if self.executor_address:
            item["executorAddress"] = self.executor_address
        if self.device_fingerprint:
            item["deviceFingerprint"] = self.device_fingerprint
        if summary:
            item["logs"] = _truncate_to_utf16_units(summary)
        if duration_ms is not None:
            item["durationMs"] = duration_ms
        return self.report([item])
