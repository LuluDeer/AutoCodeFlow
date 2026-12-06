"""P2-10（执行器服务审计，2026-10-26）：请求体大小上限中间件。

对齐 executor-node 的 `express.json({ limit: JSON_BODY_LIMIT = '2mb' })`
（main.ts:63）：FastAPI/uvicorn 默认**不限制**请求体长度——一个持有执行器
令牌的调用方（或令牌泄漏后的攻击者）可以向 `/api/execute` 发送任意大的
JSON（glueSource / params / secrets 无上限），单请求即可打爆执行器内存。

实现采用 **Content-Length 预检 + 流式字节计数** 双闸（starlette BaseHTTPMiddleware
形态，零新依赖）：

1. 带 `Content-Length` 的请求在**读 body 之前**就 413（连接上没有任何大
   载荷被物化）；
2. chunked / 无 Content-Length 的请求在接收过程中逐 chunk 计数，超限即
   413 并停止读取（`receive` 包装短路，下游读 body 的 await 处抛出）。

## chunked 路径的两个坑（2026-12-06 实测）

`_BodyTooLarge` 从 `receive` 抛出后，**不是**原样回到本中间件的 `dispatch`：

* **被 anyio TaskGroup 包成 `ExceptionGroup`**：`BaseHTTPMiddleware.call_next`
  在 TaskGroup 里跑下游应用（starlette 1.10 的 `receive_or_disconnect` 内层
  还有一层 TaskGroup），anyio 4 对**单**异常也包。旧 `except _BodyTooLarge`
  捕获不到 ⇒ 冒到 `ServerErrorMiddleware` ⇒ **500**（纯 Starlette 下游可复现）。
  ⇒ 必须递归展开异常组（嵌套组也要覆盖）。
* **被下游自己吞掉**：FastAPI 的 body 解析对读取异常统一
  `except Exception → HTTPException(400, "There was an error parsing the body")`
  ⇒ 真实 `/api/execute` 上异常组根本到不了 `dispatch`，客户端看到 **400**
  （仍不是 node 的 413）。⇒ 计数本身也要留痕：`call_next` 正常返回后若已计数
  超限，就用 413 **覆盖**下游响应（此时下游不可能读到完整 body，413 是唯一
  正确结论）。

合法上限评估：admin 侧 params 有 64KB 字节门（TASK_PARAMS_MAX_BYTES = 65_536，
params-size.util.ts），glueSource 无显式限长但 node 执行器以 2MB JSON body
上限接收同一载荷（A-6：默认 100KB 会把超长 glueSource 的派发在 node 上
必然 413，python 对齐放宽到 2MB）——2MB 覆盖 admin 现有合法载荷（params
64KB + glue 源码 + requirements），与 node 逐字节同值。执行器入站只有
admin 的 dispatch/kill/logs 轮询与 config 推送，2MB 足够。
"""
from __future__ import annotations

import logging

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

logger = logging.getLogger(__name__)

# 与 executor-node config.ts JSON_BODY_LIMIT（'2mb'）同值同语义。
MAX_BODY_BYTES = 2 * 1024 * 1024


class _BodyTooLarge(Exception):
    """receive 流计数超限——由 dispatch 捕获并转 413。"""

    def __init__(self, received: int):
        super().__init__(f'body exceeded limit at {received} bytes')
        self.received = received


class _BodyCounter:
    """单请求的已读字节计数（dispatch 局部持有，不跨请求共享）。"""

    __slots__ = ('received',)

    def __init__(self) -> None:
        self.received = 0


def _find_body_too_large(exc: BaseException) -> _BodyTooLarge | None:
    """在（可嵌套的）异常组里递归找 `_BodyTooLarge`；找不到返回 None。

    为什么不用 `except* BaseExceptionGroup` / `except BaseExceptionGroup`：
    `BaseExceptionGroup` 是 Python 3.11 内建，而本仓 README 声明前置要求
    `>= 3.10`；`exceptiongroup` 包只会在 3.10 上由 anyio 传递依赖引入，并未在
    `requirements.txt` 里声明——直接 import 等于给 3.10 加一条未登记的硬依赖。
    这里用 `getattr(exc, 'exceptions')` 鸭子类型展开，3.10/3.11+ 同一条路径。
    """
    if isinstance(exc, _BodyTooLarge):
        return exc
    sub_exceptions = getattr(exc, 'exceptions', None)
    if isinstance(sub_exceptions, (list, tuple)):
        for sub in sub_exceptions:
            found = _find_body_too_large(sub)
            if found is not None:
                return found
    return None


class RequestSizeLimitMiddleware(BaseHTTPMiddleware):
    """Reject request bodies larger than MAX_BODY_BYTES with 413."""

    def __init__(self, app, max_bytes: int = MAX_BODY_BYTES):
        super().__init__(app)
        self._max_bytes = max_bytes

    async def dispatch(self, request: Request, call_next):
        counter: _BodyCounter | None = None
        content_length = request.headers.get('content-length')
        if content_length:
            # ① Content-Length 预检：读 body 之前拒绝，不物化大载荷。
            try:
                declared = int(content_length)
            except ValueError:
                declared = None
            if declared is not None and declared > self._max_bytes:
                logger.warning(
                    'Request %s %s rejected: Content-Length %s exceeds %s bytes',
                    request.method, request.url.path, declared, self._max_bytes,
                )
                return self._too_large(declared)
        elif request.method in ('POST', 'PUT', 'PATCH'):
            # ② 无 Content-Length（chunked 等）：包装 receive 流式计数，
            # 超限在读 body 的 await 处抛出 → 下方 except / 计数兜底转 413。
            counter = _BodyCounter()
            self._wrap_receive(request, counter)

        try:
            response = await call_next(request)
        except _BodyTooLarge as exc:
            return self._too_large(exc.received)
        except BaseException as exc:
            # BaseHTTPMiddleware 的 anyio TaskGroup 会把 receive 抛出的异常包成
            # （可能嵌套的）ExceptionGroup ⇒ 递归展开后再判；未命中原样抛出，
            # 不改变取消/中断语义。
            too_large = _find_body_too_large(exc)
            if too_large is None:
                raise
            return self._too_large(too_large.received)

        if counter is not None and counter.received > self._max_bytes:
            # ③ 下游把异常吞了（FastAPI body 解析统一转 400）⇒ 以计数为准
            # 覆盖成 413：body 已被截断，下游不可能正确处理这个请求。
            logger.warning(
                'Request %s %s rejected: chunked body exceeded %s bytes '
                '(downstream swallowed the read error)',
                request.method, request.url.path, self._max_bytes,
            )
            return self._too_large(counter.received)
        return response

    def _wrap_receive(self, request: Request, counter: _BodyCounter) -> None:
        original_receive = request.receive

        async def counting_receive():
            message = await original_receive()
            if message.get('type') == 'http.request':
                body = message.get('body') or b''
                counter.received += len(body)
                if counter.received > self._max_bytes:
                    raise _BodyTooLarge(counter.received)
            return message

        request._receive = counting_receive  # type: ignore[attr-defined]

    def _too_large(self, received: int) -> Response:
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=413,
            content={
                'detail': (
                    f'请求体超过 {self._max_bytes} 字节上限'
                    f'（received ≈ {received}）——与 executor-node 的 2MB JSON '
                    'body 上限对齐'
                )
            },
        )
