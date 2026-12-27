import math
import re
import time
from urllib.parse import urlsplit, urlunsplit
from fastapi import APIRouter
from fastapi.responses import JSONResponse, PlainTextResponse
from datetime import datetime, timezone
from typing import Literal
from pydantic import ValidationError
import psutil
import auth
from admin_api import build_admin_api_url, get_admin_api_base_url
from auth import has_dynamic_token, is_registration_conflict_active
from config import settings, EXECUTOR_VERSION, PROTOCOL_VERSION
# A3-C：就绪出参必经生成的协议 schema（契约不再只是被测试引用的产物）
from generated.protocol_schemas import HealthReadyResponse as ProtocolHealthReadyResponse
# R67-C4（Wave31）：/health 与 /health/admin-status 同样必经生成的 schema
# （此前 /health 是裸 dict、admin-status 只有本模块手写的 AdminStatusResponse）。
from generated.protocol_schemas import AdminStatus as ProtocolAdminStatus
from generated.protocol_schemas import HealthStatus as ProtocolHealthStatus

router = APIRouter()

# Module-level state updated by heartbeat task
_last_heartbeat_time: str | None = None
_admin_api_reachable: bool | None = None
# F-2（与 executor-node heartbeat-state.ts 同义）：结构化 admin 连通性状态。
# `unknown` = 启动早期或从未得到结论——调用方不得把它当 offline。
_heartbeat_status: Literal['ok', 'failed', 'unknown'] = 'unknown'
_registration_status: Literal['unknown', 'registered', 'failed'] = 'unknown'

def _process_start_monotonic() -> float:
    """进程启动时刻的 monotonic 锚点（对齐 node process.uptime() 的起点）。"""
    try:
        return time.monotonic() - max(0.0, time.time() - psutil.Process().create_time())
    except Exception:  # pragma: no cover - psutil 不可用/权限受限时退回模块加载时刻
        return time.monotonic()


_PROCESS_START_MONOTONIC = _process_start_monotonic()


def _iso_utc_now() -> str:
    """UTC ISO-8601，毫秒精度 + Z 后缀（对齐 node `new Date().toISOString()`）。"""
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _uptime_sec() -> int:
    """进程运行秒数，取整方式对齐 node 的 Math.round(process.uptime())。"""
    return max(0, math.floor(time.monotonic() - _PROCESS_START_MONOTONIC + 0.5))


def _get_health_token() -> str:
    """Return the executor auth token using the same precedence as auth.py (including .env settings)."""
    return auth.get_static_token() or ''


def _is_shutting_down() -> bool:
    """Read the process-wide shutdown drain flag owned by ``main.py``."""
    from main import is_shutting_down
    return is_shutting_down()


def _is_draining() -> bool:
    """Read the process-wide draining state owned by ``main.py``."""
    from main import is_draining
    return is_draining()


def _scrub_url_userinfo(url: str) -> str:
    """Strip embedded userinfo (user[:pass]@) before surfacing a URL in probe payloads."""
    if not url:
        return url
    try:
        parts = urlsplit(url)
        if '@' in parts.netloc:
            _, _, hostport = parts.netloc.rpartition('@')
            return urlunsplit((parts.scheme, hostport, parts.path, parts.query, parts.fragment))
    except Exception:
        pass
    return re.sub(r'([a-zA-Z][a-zA-Z0-9+.-]*://)[^\s/?#\[\],;]+@', r'\1', url)


def record_heartbeat(success: bool) -> None:
    """Called by the heartbeat task to update last heartbeat state."""
    global _last_heartbeat_time, _admin_api_reachable, _heartbeat_status
    _admin_api_reachable = success
    _heartbeat_status = 'ok' if success else 'failed'
    if success:
        _last_heartbeat_time = _iso_utc_now()


def record_registration(success: bool) -> None:
    """Record the latest registration verdict (writer: main.register_executor).

    Mirrors executor-node heartbeat-state.recordRegistration: before the first
    verdict the state stays 'unknown'; a rejected/failed register flips it to
    'failed' (desktop treats that as a structured offline signal).
    """
    global _registration_status
    _registration_status = 'registered' if success else 'failed'


def reset_admin_status_for_test() -> None:
    """Reset structured admin-status state (mirror node resetAdminStatusForTest)."""
    global _last_heartbeat_time, _admin_api_reachable, _heartbeat_status, _registration_status
    _last_heartbeat_time = None
    _admin_api_reachable = None
    _heartbeat_status = 'unknown'
    _registration_status = 'unknown'


async def _check_admin_api():
    """OPS-02: Check connectivity to admin-api for readiness probe."""
    try:
        # 网络性能审计（2026-09-18）：改用 O-24 共享连接池（k8s 探针高频
        # 轮询不再每次新建连接池）。
        from scheduler import get_http_client
        resp = await get_http_client().get(build_admin_api_url('/health'), timeout=5)
        return resp.status_code < 500
    except Exception:
        return False


def _health_json(content: dict) -> dict:
    """R67-C4：/health 载荷必经**生成的** HealthStatus 校验（同 _ready_json 纪律）。

    构造方就是本模块；形状漂移（改字段名 / 少 canonical 键 / 状态枚举多出第四种
    取值）在这里抛错，而不是静默发出一个桌面与运维脚本都解析不了的载荷。
    """
    try:
        ProtocolHealthStatus.model_validate(content)
    except ValidationError as exc:  # pragma: no cover - 仅在本模块改漂移时触发
        first = exc.errors()[0]
        where = '.'.join(str(p) for p in first['loc']) or '(root)'
        raise RuntimeError(
            f'/health 响应违反 executor-protocol 的 HealthStatus，位置 {where}：{first["msg"]}'
        ) from exc
    return content


@router.get('/health')
async def health():
    """Liveness probe - returns resource metrics and connectivity state."""
    # Use cached reachability if available, otherwise probe on demand
    admin_ok = _admin_api_reachable if _admin_api_reachable is not None else await _check_admin_api()
    token = _get_health_token()
    # 延迟导入避免与 scheduler 形成模块级环。
    from scheduler import get_running_count
    # R67-C4（D-1/D-2 漂移收口）：canonical 键与枚举与 executor-node 对齐——
    #   · `cpuUsage`/`memUsage` 为准（旧键 `cpu`/`mem` 保留**一版**，见协议
    #     schemas.HealthStatus 的 DEPRECATED 描述）；
    #   · `status` 在 CPU/内存达到临界水位（>= READY_RESOURCE_LIMIT_PERCENT）时报
    #     'degraded'，否则报 'healthy'，并补齐 runningTasks / maxConcurrentTasks /
    #     timestamp 对齐 executor-node。
    cpu_usage = min(100.0, max(0.0, float(psutil.cpu_percent())))
    mem_usage = min(100.0, max(0.0, float(psutil.virtual_memory().percent)))
    degraded = (
        cpu_usage >= READY_RESOURCE_LIMIT_PERCENT
        or mem_usage >= READY_RESOURCE_LIMIT_PERCENT
    )
    return _health_json({
        'status': 'degraded' if degraded else 'healthy',
        'appName': settings.app_name,
        'address': settings.executor_address,
        'cpuUsage': cpu_usage,
        'memUsage': mem_usage,
        # DEPRECATED（D-1，保留一版）：旧键与 canonical 键同值，下一版删除。
        'cpu': cpu_usage,
        'mem': mem_usage,
        'runningTasks': max(0, int(get_running_count())),
        'maxConcurrentTasks': max(0, int(settings.max_concurrent_tasks)),
        'adminApiReachable': admin_ok,
        # E-42（DEEP_REVIEW 0ef3bbe）：tokenValid 保持向后兼容（= 静态 token 已配置），
        # 另拆出 dynamicTokenActive 暴露动态 /token 链路是否当前持有凭证——旧探针只报
        # 静态，动态链路坏了不报警；双布尔让运维一眼看出「静态配了但动态没下来」。
        'tokenValid': bool(token),
        'tokenConfigured': bool(token),
        'dynamicTokenActive': has_dynamic_token(),
        'lastHeartbeat': _last_heartbeat_time,
        'timestamp': _iso_utc_now(),
    })


# R67-C5（Wave31）：**探针路径对称**。executor-node 一直有 `/health/live`
# （routes/health.ts 的 healthRouter.get('/health/live') 回文本 'OK'）；python 侧
# 只有 /health、/health/ready、/health/readiness ⇒ 任何「同一套探针宿主管两种
# 执行器」的场景里，按容器惯例写 liveness=/health/live 的探针在 python 上 404，
# 而多数探针实现把 404 读成「路径错」直接判死（不是「不健康」，因此既看不到
# 排水/就绪语义，也不会产生正确的告警）。
#
# 语义与 node 逐字一致：**恒 200 + 文本 'OK'**，无载荷。排水（30s 排空）期间
# 照常 200——liveness 不得用于「可接单」判定（那是 /health/ready 的事）。
@router.get('/health/live')
async def live():
    """Liveness probe — 恒 200 文本 'OK'（与 executor-node /health/live 逐字同形）。"""
    return PlainTextResponse('OK', status_code=200)


def _admin_status_json(content: dict) -> JSONResponse:
    """构造方自校验（同 /health/ready 的 model_validate 纪律）：形状漂移直接抛错。

    R67-C4（Wave31）：校验模型从**本模块手写的 AdminStatusResponse** 换成
    protocol.json 生成物 `schemas.AdminStatus`——手写模型与 generated 各存一份，
    正是「注释/手抄里的 parity」。手写版与生成版唯一的差异是严格度来源：
    生成版由 `additionalProperties:false` 得到 `extra=forbid`，与手写版等价；
    字段集/枚举/可空性逐字相同（生成版在 strict=True，仍拒绝 lax 强转）。
    """
    try:
        ProtocolAdminStatus.model_validate(content)
    except ValidationError as exc:  # pragma: no cover - 仅在本模块改漂移时触发
        first = exc.errors()[0]
        where = '.'.join(str(p) for p in first['loc']) or '(root)'
        raise RuntimeError(
            f'admin-status 响应违反 /health/admin-status 契约，位置 {where}：{first["msg"]}'
        ) from exc
    return JSONResponse(status_code=200, content=content)


@router.get('/health/admin-status')
async def admin_status():
    """F-2: 结构化 admin 连通性视图（desktop 在线/离线判据，与 node 同形同义）。

    判定契约（desktop 侧按此消费）：
    - `registration === 'failed'` 或 `heartbeatStatus === 'failed'` → 离线；
    - `heartbeatStatus === 'ok'` → 在线（admin 面心跳已确认）；
    - `unknown`（启动早期或从未成功）→ 维持现状，不得据「未知」降级为离线。

    纯读端点：**不**做网络探测（/health 与 /health/ready 才探），只回读
    心跳/注册/冲突状态。`registrationConflict` 与心跳上报同源（auth.py）。
    """
    content = {
        'registered': _registration_status == 'registered',
        'registration': _registration_status,
        'heartbeatStatus': _heartbeat_status,
        'lastHeartbeatTime': _last_heartbeat_time,
        'adminApiReachable': _admin_api_reachable,
        'registrationConflict': is_registration_conflict_active(),
        'executorVersion': EXECUTOR_VERSION,
        'protocolVersion': PROTOCOL_VERSION,
        'uptimeSec': _uptime_sec(),
        'timestamp': _iso_utc_now(),
    }
    return _admin_status_json(content)


# A3（executor-protocol）：就绪判定维度与 executor-node 对齐为「资源 + admin 连通性」
# ——此前 python 只看 admin 连通性、node 只看资源，各缺一块。阈值与 node 同为 90%。
# 注意：这里**不**用 HTTPException——它会把载荷包进 {"detail": {...}}，与 node 的
# 扁平载荷、以及契约「payload 外不得再包一层自定义键」冲突。
READY_RESOURCE_LIMIT_PERCENT = 90


def _resources_ok() -> tuple[bool, str | None]:
    """资源维度判定（与 executor-node /health/ready 同阈值）。"""
    cpu = psutil.cpu_percent()
    mem = psutil.virtual_memory().percent
    if cpu >= READY_RESOURCE_LIMIT_PERCENT or mem >= READY_RESOURCE_LIMIT_PERCENT:
        return False, f'资源占用过高（cpu={cpu:.1f}% mem={mem:.1f}%）'
    return True, None


def _ready_json(status_code: int, content: dict) -> JSONResponse:
    """A3-C：/health/ready 载荷必经**生成的** HealthReadyResponse 校验。

    构造方就是本模块，校验失败 = 探针形状被改漂移（如退回旧值 'unready'），
    直接抛错让上层看见，而不是静默发出 LB 无法理解的状态。
    """
    try:
        ProtocolHealthReadyResponse.model_validate(content)
    except ValidationError as exc:  # pragma: no cover - 仅在本模块改漂移时触发
        first = exc.errors()[0]
        where = '.'.join(str(p) for p in first['loc']) or '(root)'
        raise RuntimeError(
            f'readiness 响应违反 executor-protocol 协议，位置 {where}：{first["msg"]}'
        ) from exc
    return JSONResponse(status_code=status_code, content=content)


async def _readiness() -> JSONResponse:
    """Readiness probe — shutdown drain gate + admin 连通性 + 本机资源（A3 三方契约同形）。"""
    if _is_shutting_down():
        return _ready_json(
            503,
            {'status': 'not_ready', 'reason': 'executor is shutting down'},
        )
    if _is_draining():
        return _ready_json(
            503,
            {'status': 'not_ready', 'reason': 'executor is draining'},
        )
    admin_api_ok = await _check_admin_api()
    if not admin_api_ok:
        return _ready_json(
            503,
            {
                'status': 'not_ready',
                'reason': 'admin-api 不可达',
                'adminApiUrl': _scrub_url_userinfo(get_admin_api_base_url()),
            },
        )
    ok, reason = _resources_ok()
    if not ok:
        return _ready_json(
            503,
            {'status': 'not_ready', 'reason': reason},
        )
    return _ready_json(
        200,
        {
            'status': 'ready',
            'appName': settings.app_name,
            'address': settings.executor_address,
            'adminApiReachable': admin_api_ok,
        },
    )


# E-20（DEEP_REVIEW 0ef3bbe）：就绪探针规范路径统一为 /health/ready——与 admin-api
# /api/health/ready、executor-node /health/ready 全链路对齐。旧路径
# /health/readiness 保留为 deprecated alias 一个版本（运维存量探针不致 404）。
@router.get('/health/ready')
async def readiness():
    return await _readiness()


@router.get('/health/readiness')
async def readiness_alias():
    """Deprecated alias for /health/ready — kept for one release, see E-20."""
    return await _readiness()
