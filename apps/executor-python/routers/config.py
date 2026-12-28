"""
Configuration hot-reload endpoint.
Allows admin-api to push configuration updates without executor restart.
"""
import asyncio
import os
import re
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import AliasChoices, BaseModel, Field, ValidationError
from admin_api import is_safe_single_admin_url, sanitize_admin_api_origin
from auth import verify_token
from config import settings, MAX_RUNNING_EXECUTION_IDS
# A3-C：协议闸门/响应契约（由 packages/executor-protocol/protocol.json 生成，勿手改产物）
from generated.protocol_schemas import (
    ConfigReloadRequest as ProtocolConfigReloadRequest,
    ConfigReloadResponse as ProtocolConfigReloadResponse,
)
# E-22：list_active_execution_ids 定义在 routers/execute.py（main.py 以
# `from routers import execute` 装载），须用包路径导入；routers/__init__.py 先 import
# execute 再 import config，故此处无循环加载。
from routers.execute import list_active_execution_ids
import logging

logger = logging.getLogger(__name__)

router = APIRouter()


class ConfigReloadRequest(BaseModel):
    """Configuration hot-reload request body."""
    max_concurrent_tasks: int | None = Field(
        default=None,
        validation_alias=AliasChoices('max_concurrent_tasks', 'maxConcurrentTasks'),
    )
    task_timeout_seconds: int | None = Field(
        default=None,
        validation_alias=AliasChoices('task_timeout_seconds', 'taskTimeoutSeconds'),
    )
    heartbeat_interval_seconds: int | None = Field(
        default=None,
        validation_alias=AliasChoices('heartbeat_interval_seconds', 'heartbeatIntervalSeconds'),
    )
    admin_api_url: str | None = Field(
        default=None,
        validation_alias=AliasChoices('admin_api_url', 'adminApiUrl'),
    )
    admin_api_url_internal: str | None = Field(
        default=None,
        validation_alias=AliasChoices('admin_api_url_internal', 'adminApiUrlInternal'),
    )
    admin_api_url_external: str | None = Field(
        default=None,
        validation_alias=AliasChoices('admin_api_url_external', 'adminApiUrlExternal'),
    )
    # E-22（DEEP_REVIEW 0ef3bbe）：旧 ConfigReloadRequest 无 workDir 字段，pydantic
    # extra='ignore' 静默丢弃 admin 下发的 workDir 并返回 success:true（不含 workDir），
    # 调用方误以为热更生效——与 node routes/config.ts 完整支持 workDir 切换的能力漂移。
    # 现补齐 workDir 热更（两字段名都收，与 node 对齐）。
    work_dir: str | None = Field(
        default=None,
        validation_alias=AliasChoices('work_dir', 'workDir', 'WORK_DIR'),
    )


class ConfigReloadResponse(BaseModel):
    """Configuration hot-reload response."""
    success: bool
    message: str
    updated_fields: list[str]
    # E-22（DEEP_REVIEW 0ef3bbe）：请求里本端点不认识的键。pydantic 的
    # extra='ignore' 会把它们静默丢掉，旧响应仍是 success:true + 空
    # updated_fields——调用方（运维/UI）读起来像「已生效」。改为显式回报，
    # 字段名拼错/下发不支持项时不再静默成功。与 node routes/config.ts 同名同义。
    ignored_fields: list[str]


# /config/reload 真正支持的请求键（两种命名都算，与 ConfigReloadRequest 的
# AliasChoices 一一对应）。注意 adminApiUrls 只在 node 侧支持——python 侧收到
# 会如实列进 ignored_fields，而不是假装已应用。
_KNOWN_CONFIG_FIELDS = {
    'max_concurrent_tasks', 'maxConcurrentTasks',
    'task_timeout_seconds', 'taskTimeoutSeconds',
    'heartbeat_interval_seconds', 'heartbeatIntervalSeconds',
    'admin_api_url', 'adminApiUrl',
    'admin_api_url_internal', 'adminApiUrlInternal',
    'admin_api_url_external', 'adminApiUrlExternal',
    'work_dir', 'workDir', 'WORK_DIR',
}


def _conform_response(resp: 'ConfigReloadResponse') -> 'ConfigReloadResponse':
    """A3-C：出参必经**生成的**协议 schema——契约不再只是被测试引用的产物。

    本地 ConfigReloadResponse 与生成物字段同名同义，这里再让生成物过一遍：
    若以后有人把响应改回 camelCase / 漏掉 required 字段，会在运行时直接抛
    ValidationError（走 500），而不是把一个 admin/UI 无法解析的载荷静默发回。
    """
    ProtocolConfigReloadResponse.model_validate(resp.model_dump())
    return resp


@router.post('/config/reload', response_model=ConfigReloadResponse, dependencies=[Depends(verify_token)])
async def reload_config(req: ConfigReloadRequest, request: Request) -> ConfigReloadResponse:
    """
    Hot-reload configuration from admin-api.

    This endpoint allows updating executor configuration without restart.
    Only specified fields will be updated.
    """
    updated_fields = []
    ignored_fields: list[str] = []
    # E-22: 读原始 body 取「不认识的键」。Starlette 会缓存请求体，FastAPI 解析过
    # 一次后这里再 json() 拿的是同一份缓存，不会二次读 socket。
    try:
        raw_body = await request.json()
    except Exception:
        raw_body = None
    if isinstance(raw_body, dict):
        ignored_fields = sorted(k for k in raw_body if k not in _KNOWN_CONFIG_FIELDS)

    # A3-C：先做手检（数值下界，400 文案更具体且被既有用例钉住），再过协议
    # 闸门——与 executor-node routes/config.ts 同一原则：手检兜具体文案，生成的
    # schema 兜手检没覆盖的**类型/形状**错误（如 maxConcurrentTasks 传字符串、
    # adminApiUrls 传非数组），且必须发生在任何 settings 写入**之前**。
    if req.max_concurrent_tasks is not None and req.max_concurrent_tasks < 1:
        raise HTTPException(status_code=400, detail='max_concurrent_tasks 必须 >= 1')
    # NETOPT-D P3-5 对齐（node routes/config.ts 同一句 'between 1 and 10000'）：
    # 上界必须与心跳体 runningExecutionIds 的封顶（MAX_RUNNING_EXECUTION_IDS）
    # 一致——否则放行 >10000 并发时，超出部分的在跑执行报不进心跳，会失去
    # stale sweep 的活性宽限而被误判 FAILED。此前 python 只检下界，是
    # 「容量账本与心跳申报脱节」的入口（见 config.py 常量处完整根因）。
    if req.max_concurrent_tasks is not None and req.max_concurrent_tasks > MAX_RUNNING_EXECUTION_IDS:
        raise HTTPException(
            status_code=400,
            detail=f'max_concurrent_tasks 必须在 1 到 {MAX_RUNNING_EXECUTION_IDS} 之间',
        )
    if req.task_timeout_seconds is not None and req.task_timeout_seconds < 1:
        raise HTTPException(status_code=400, detail='task_timeout_seconds 必须 >= 1')
    # NETOPT-9-5 对齐（node routes/config.ts 同一句 '必须在 5 到 60 之间'）：
    # 上界 60 不是审美，是**活性判据**。admin 的 stale sweep 用**自身**配置的
    # interval ×3（默认 30s×3=90s）判 OFFLINE，不读执行器上报值；一旦热更到
    # >=120s，每两次心跳之间的空档都落在 stale 窗之外 → 执行器被判 OFFLINE、
    # 派发静默停止（运维只看到「任务不派了」，且只能靠重启救回）。
    # 共享协议 schema 只声明 min(5)，故这里的执行器侧闸才是有效边界。
    if req.heartbeat_interval_seconds is not None and (
        req.heartbeat_interval_seconds < 5 or req.heartbeat_interval_seconds > 60
    ):
        raise HTTPException(
            status_code=400,
            detail='heartbeat_interval_seconds 必须在 5 到 60 之间',
        )
    if isinstance(raw_body, dict):
        try:
            # strict=True：pydantic 默认 lax 会把字符串 "4" 强转成 int，而 zod 与
            # JSON Schema 的 type:integer 都不强转。协议闸门要与 executor-node 同
            # 语义，必须用 strict，否则字符串型数值在 python 侧被静默洗白、node 侧 400。
            ProtocolConfigReloadRequest.model_validate(raw_body, strict=True)
        except ValidationError as exc:
            first = exc.errors()[0]
            where = '.'.join(str(p) for p in first['loc']) or '(root)'
            raise HTTPException(
                status_code=400,
                detail=f'无效的 config reload 请求：{where}：{first["msg"]}',
            ) from exc

    # P0-1 SSRF guard: validate admin API URL targets BEFORE mutating any settings
    # so cloud metadata, non-standard IPv4, IPv6 IMDS/NAT64, link-local,
    # unspecified, multicast, or DNS-rebound metadata hosts are rejected atomically.
    for field_name, raw_url in (
        ('admin_api_url', req.admin_api_url),
        ('admin_api_url_internal', req.admin_api_url_internal),
        ('admin_api_url_external', req.admin_api_url_external),
    ):
        if raw_url is not None and raw_url.strip():
            if not await asyncio.to_thread(is_safe_single_admin_url, raw_url):
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f'{field_name} 指向不允许的目标主机'
                        '（元数据/链路本地/未指定/组播或非法地址）'
                    ),
                )

    try:
        if req.max_concurrent_tasks is not None:
            if req.max_concurrent_tasks < 1:
                raise HTTPException(status_code=400, detail='max_concurrent_tasks 必须 >= 1')
            # 上界复查（与上方预检同域）。此处不能依赖 Settings 的
            # field_validator：pydantic 未开 validate_assignment，`settings.x = v`
            # 这种赋值**不**触发校验器——故端点必须自己守住上界。
            if req.max_concurrent_tasks > MAX_RUNNING_EXECUTION_IDS:
                raise HTTPException(
                    status_code=400,
                    detail=f'max_concurrent_tasks 必须在 1 到 {MAX_RUNNING_EXECUTION_IDS} 之间',
                )
            settings.max_concurrent_tasks = req.max_concurrent_tasks
            updated_fields.append('max_concurrent_tasks')
            logger.info(f'Hot-reloaded max_concurrent_tasks={req.max_concurrent_tasks}')
        
        if req.task_timeout_seconds is not None:
            if req.task_timeout_seconds < 1:
                raise HTTPException(status_code=400, detail='task_timeout_seconds 必须 >= 1')
            settings.task_timeout_seconds = req.task_timeout_seconds
            updated_fields.append('task_timeout_seconds')
            logger.info(f'Hot-reloaded task_timeout_seconds={req.task_timeout_seconds}')
        
        if req.heartbeat_interval_seconds is not None:
            # 上界复查（与上方预检同域）。此处同样不能依赖 Settings 的
            # field_validator：pydantic 未开 validate_assignment，裸赋值**不**触发
            # 校验器（settings.heartbeat_interval_seconds = 120 会真的写到 120，
            # 已实测）。故端点必须自己守住 5..60 两端。
            if (
                req.heartbeat_interval_seconds < 5
                or req.heartbeat_interval_seconds > 60
            ):
                raise HTTPException(
                    status_code=400,
                    detail='heartbeat_interval_seconds 必须在 5 到 60 之间',
                )
            settings.heartbeat_interval_seconds = req.heartbeat_interval_seconds
            updated_fields.append('heartbeat_interval_seconds')
            logger.info(f'Hot-reloaded heartbeat_interval_seconds={req.heartbeat_interval_seconds}')
        
        if req.admin_api_url is not None:
            # Pull-mode config reload root-cause（R12-fix，与 node
            # routes/config.ts:242-253 同一处置）：admin-api 自身没有配置时会**省略**
            # adminApiUrl，但旧版 admin / 第三方生产者仍可能发 ""。空值不携带任何
            # 可用信息，却会把 build_admin_api_url() 的 base 打成空串 → 派生 URL 变
            # 成相对路径 "/api/executors/heartbeat"（httpx 直接抛），心跳/注册/回调
            # 全挂且不可自愈（只有重启 + 改 env 能救）。故空值/纯空白**不应用**，
            # 如实列入 ignored_fields（与 adminApiUrls 的处置同形），拓扑保持不变。
            if req.admin_api_url.strip():
                settings.admin_api_url = req.admin_api_url
                updated_fields.append('admin_api_url')
                logger.info(
                    'Hot-reloaded admin_api_url=%s',
                    sanitize_admin_api_origin(req.admin_api_url) or '<redacted>',
                )
                # Node parity (apps/executor-node/src/routes/config.ts:244-246):
                # admin only pushes adminApiUrl; mirror it into the internal
                # base when no explicit internal was supplied, otherwise
                # get_admin_api_base_url() (external > internal > primary) keeps
                # returning a stale ADMIN_API_URL_INTERNAL while we answer
                # success:true. Explicit internal always wins. Python's
                # ConfigReloadRequest has no adminApiUrls field (see the
                # _KNOWN_CONFIG_FIELDS note above), so there is no second guard.
                # updated_fields stays node-shaped: only the explicit
                # adminApiUrl is reported; the derivation goes to the log,
                # never as a fabricated internal update.
                if req.admin_api_url_internal is None:
                    settings.admin_api_url_internal = req.admin_api_url
                    logger.info(
                        'Derived admin_api_url_internal=%s from adminApiUrl '
                        '(no explicit adminApiUrlInternal)',
                        sanitize_admin_api_origin(req.admin_api_url) or '<redacted>',
                    )
            else:
                ignored_fields.append('adminApiUrl(empty)')
                logger.warning(
                    'Config reload ignored empty admin_api_url '
                    '(kept existing admin API base URL)'
                )

        if req.admin_api_url_internal is not None:
            settings.admin_api_url_internal = req.admin_api_url_internal
            updated_fields.append('admin_api_url_internal')
            logger.info(
                'Hot-reloaded admin_api_url_internal=%s',
                sanitize_admin_api_origin(req.admin_api_url_internal) or '<cleared>',
            )

        if req.admin_api_url_external is not None:
            settings.admin_api_url_external = req.admin_api_url_external
            updated_fields.append('admin_api_url_external')
            logger.info(
                'Hot-reloaded admin_api_url_external=%s',
                sanitize_admin_api_origin(req.admin_api_url_external) or '<cleared>',
            )

        # E-22（DEEP_REVIEW 0ef3bbe）：WORK_DIR 热切换——新基目录必须过与 node
        # routes/config.ts 同一套四闸（规则不得漂移）：
        #   1) 绝对路径（Windows 盘符或 POSIX 根），无 ".." 段；
        #   2) 真实存在；
        #   3) 非 symlink；
        #   4) 旧目录上无活跃执行（避免运行中任务目录与清理/日志回捞脱钩）。
        # 全部消费方（logs/execute/maintenance）均在调用期读 settings.work_dir，
        # 改 settings.work_dir 即全链路惰性生效，无需模块级重算。
        if req.work_dir is not None:
            raw = req.work_dir.strip()
            is_absolute = os.path.isabs(raw) or (len(raw) >= 2 and raw[1] == ':')
            if not raw or not is_absolute:
                raise HTTPException(status_code=400, detail='workDir 必须是绝对路径')
            # 对原始路径段（resolve 之前）查 ".." 分量，对齐 node 的
            # /(^|[\\/])\.\.([\\/]|$)/ 正则——resolve() 会把 ".." 折叠掉，事后查不到。
            raw_parts = [p for p in re.split(r'[\\/]', raw) if p not in ('', '.')]
            if any(p == '..' for p in raw_parts):
                raise HTTPException(status_code=400, detail='workDir 不得包含 ".." 片段')
            # E-22：symlink 判定必须在 resolve() **之前**——Path.resolve() 本身
            # 就会把符号链接规范化掉，对结果再 is_symlink() 恒为 False（旧写法
            # 等于没有这道闸，与 node 的 path.resolve(词法) + lstatSync 语义漂移）。
            candidate = Path(raw)
            if candidate.is_symlink():
                raise HTTPException(status_code=400, detail='workDir 不能是符号链接')
            resolved_new = candidate.resolve()
            if not resolved_new.exists():
                raise HTTPException(status_code=400, detail=f'workDir 不存在：{resolved_new}')
            active = list_active_execution_ids()
            if active:
                raise HTTPException(
                    status_code=400,
                    detail=f'旧目录上仍有 {len(active)} 个执行在运行，此时不能切换 workDir',
                )
            settings.work_dir = str(resolved_new)
            # 同步真环境变量，与 node 写 process.env.WORK_DIR 对齐（裸机/子进程读取）。
            os.environ['WORK_DIR'] = str(resolved_new)
            updated_fields.append('workDir')
            logger.info(f'Hot-reloaded workDir={resolved_new}')

        if ignored_fields:
            logger.warning('Config reload ignored unsupported field(s): %s',
                           ', '.join(ignored_fields))

        if not updated_fields:
            return _conform_response(ConfigReloadResponse(
                success=True,
                message=(
                    '没有需要更新的字段（已忽略不支持的字段：'
                    f'{", ".join(ignored_fields)}）'
                    if ignored_fields else '没有需要更新的字段'
                ),
                updated_fields=[],
                ignored_fields=ignored_fields,
            ))

        return _conform_response(ConfigReloadResponse(
            success=True,
            message=f'已更新 {len(updated_fields)} 个字段',
            updated_fields=updated_fields,
            ignored_fields=ignored_fields,
        ))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f'Config reload failed: {e}')
        raise HTTPException(status_code=500, detail=f'config reload 失败：{str(e)}')
