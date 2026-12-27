import logging
import os
import re
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from config_env_file import env_file_for_settings

# S4-C2：采样间隔下限与看门狗模块**同源**（模块只依赖标准库，不构成环）——
# 两处各写一个 100 迟早漂移成「config 放行 10ms、看门狗却按 100ms 跑」。
from task_memory_watchdog import MIN_INTERVAL_MS

# CONTRACT.md §1.1（D1）：任务声明的 Python 版本格式为 `X.Y`（主.次，无补丁号）。
# 该正则同时是执行器侧的命令注入闸门（NFR-03）：版本只有过白后才会拼进 uv argv。
RUNTIME_VERSION_PATTERN = re.compile(r'^\d+\.\d+$')

# NETOPT-C P2-1：心跳体 runningExecutionIds 的封顶值，以及 max_concurrent_tasks
# 的上界。**三端同值**（executor-node scheduler.ts / admin-api
# executor.service.ts 的 MAX_RUNNING_EXECUTION_IDS 均为 10_000）——它是
# 「执行器上报面」与「中台采纳面」的公共上界，任一处不同值都会造成越界部分被
# 静默丢弃，进而让在跑执行失去 stale sweep 的活性宽限。
#
# 修的是 python 侧一个**真缺陷**：此处原先没有上界（只有 reload 端点的 >=1
# 下界），而 scheduler.py 的心跳体把 ids 截断到 **200**（注释还谎称 "node
# parity"——node 从来是 10000）。两个缺口叠加的效果：
#
#   1. 运维把 MAX_CONCURRENT_TASKS 设成 >200（无上界拦截，真的放行）；
#   2. 第 201+ 个在跑执行从心跳的 runningExecutionIds 里消失；
#   3. admin stale sweep 以「id 是否出现在该数组里」为**唯一**活性判据
#      （scheduler.service.ts recoverStaleExecutions），未命中即按 stale 判死；
#   4. 于是健康长跑的任务（prepare 期 git clone + venv 可达 ~600s）被提前恢复
#      成 FAILED——正是 E1 引入该字段要消灭的误判，只是触发条件从「0 个 id」
#      变成了「>200 个 id」。
#
# 为什么上界是 10000 而不是另取一个数：
# ① 与 admin 的 sanitizeRunningExecutionIds 截顶、E9 的 maxConcurrentTasks
#    采纳域 1..10000 同源（三处必须同值）；
# ② 心跳 body 体积可行：admin main.ts 只给 /api/executions/callback 开了
#    55mb，/api/executors/heartbeat 走全局 **1mb**。UUID 形态 id 的单个 JSON
#    字面量 38 字节 → 10000 个 + 逗号 + 方括号 = 390,001 字节 ≈ 381 KiB，
#    占 1mb 上限的 37%，跑满封顶仍留 2.6× 余量，不会把心跳打成 413（413 会让
#    中台把执行器判 OFFLINE，比少报 id 严重得多——故这个上界必须算过账）。
MAX_RUNNING_EXECUTION_IDS = 10_000


def _validate_credential_free_http_url(value: str, setting_name: str) -> str:
    """Shared rule for every setting that is handed to uv as a URL.

    Credentials must not be embedded in such a URL: these settings have no
    credential transport and must never put a secret in argv, logs, or
    ``/proc``. A future controlled credentials mechanism can be added
    separately without changing these URLs' semantics.

    NOTE（B-3 边界）：执行器侧这两个 URL 是**强制无凭据**的（userinfo/query/
    fragment 一律拒绝），不存在 token 明文上网的问题，因此这里**不**强制
    https——内网镜像（D9 私有化模式的 ``http://mirror.internal:…``）是文档化
    拓扑（test_config_interpreters.py 的契约）。带凭据的 registry URL 的
    https 强制在 admin 侧实施（NPM_REGISTRY_URL / REGISTRY_PASS 等）。
    解释器下载内容完整性由 F-2 的 SHA-256 pin 兜底，不依赖镜像协议。
    """
    if not isinstance(value, str):
        raise ValueError(f'{setting_name} 必须是合法的 http(s) URL')
    url = value.strip()
    if not url:
        return ''
    try:
        parsed = urlsplit(url)
        hostname = parsed.hostname
        # Accessing .port also rejects malformed ports before uv sees the URL.
        parsed.port
    except ValueError as exc:
        raise ValueError(f'{setting_name} 必须是合法的 http(s) URL') from exc
    if parsed.scheme not in {'http', 'https'} or not parsed.netloc or not hostname:
        raise ValueError(f'{setting_name} 必须是合法的 http(s) URL')
    if (
        parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(
            f'{setting_name} 不得包含 userinfo、query 或 fragment；'
            '注册表凭据请通过受控的凭据机制提供'
        )
    return url


def validate_pypi_registry_url(value: str) -> str:
    """Validate the optional explicit PyPI index URL.

    The URL is passed as uv's ``--index-url`` argument. Credentials therefore
    must not be embedded in it: this setting has no credential transport and
    must never put a secret in argv, logs, or ``/proc``. A future controlled
    credentials mechanism can be added separately without changing this URL's
    semantics.
    """
    return _validate_credential_free_http_url(value, 'PYPI_REGISTRY_URL')


def validate_uv_python_install_mirror(value: str) -> str:
    """Validate the optional uv Python install mirror (D9/NFR-14).

    Same rules as ``PYPI_REGISTRY_URL`` (CONTRACT.md §3.2): http(s) only, no
    userinfo / query / fragment — the value ends up in uv argv (``--mirror``)
    and in ``UV_PYTHON_INSTALL_MIRROR``, so it must stay credential-free.
    """
    return _validate_credential_free_http_url(value, 'UV_PYTHON_INSTALL_MIRROR')


def validate_runtime_version(value: str) -> str:
    """Validate a declared Python runtime version (`X.Y`, CONTRACT.md §1.1).

    WS4 (routers/execute.py) uses this for the task-declared ``runtimeVersion``
    so the executor rejects malformed input with the same rule the admin side
    applies — before the value can reach any uv argv.
    """
    if not isinstance(value, str) or not RUNTIME_VERSION_PATTERN.fullmatch(value.strip()):
        raise ValueError(
            'Python 运行时版本必须是 "X.Y"（主版本.次版本，例如 "3.7"、"3.13"）'
        )
    return value.strip()


def _version_key(value: str) -> tuple[int, int]:
    """`X.Y` → (X, Y) for numeric range comparison (never string compare)."""
    major, minor = value.split('.', 1)
    return int(major), int(minor)


logger = logging.getLogger(__name__)

# AC-03a / NFR-04（CON-03）：zip 整包渠道单包下载体积上限的**默认值**（字节）。
# 与 node executor（executor-node/src/config.ts 的 packageDownloadMaxBytes）的
# 200MB 默认同源同值；env 名与无效值处置规则见
# Settings.package_download_max_bytes 的字段注释。
PACKAGE_DOWNLOAD_MAX_BYTES_DEFAULT = 200 * 1024 * 1024

# R19/task-79：死信文件在盘上的**最大存活天数**（30 天）——与 admin
# `apps/admin-api/src/common/utils/executor-numeric-contract.util.ts` 和 node
# `apps/executor-node/src/config.ts` 的 `DEAD_LETTER_TTL_MAX_DAYS` **同名同值**，
# 三处是同一份跨端契约（admin 侧还导出 `clampDeadLetterTtlDays` 作为逐字规格）。
#
# 为什么磁盘 TTL 必须受它约束：admin 的 `GET /executors/:address/terminal-states`
# 只回查 30 天（`TERMINAL_STATES_MAX_LOOKBACK_MS` 由该值派生），而执行器的死信
# 文件（`<work_dir>/callbacks/dead-letter`）由 `disk_cleanup_ttl_days` 清扫
# （node 侧对应 `LOG_RETENTION_DAYS`）。TTL 配到 >30d ⇒ 死信活得比查询窗口长，
# 永远对不上账：既回收不掉，运维在 admin 侧也看不见它。R19 方案 C 与 node 一致
# 取「钳制 + warn」而非拒绝启动（两侧都是活性优先）。
DEAD_LETTER_TTL_MAX_DAYS = 30


class Settings(BaseSettings):
    # Do not echo rejected environment values: registry credentials must not
    # appear in startup errors or logs either.
    model_config = SettingsConfigDict(
        # R24（2026-11-05）：`.env` 读入受 `SELFTEST_SKIP_ENV_FILE` 约束（三态，逐字对齐
        # admin-api 的 R04 与 executor-node 的 R23）。未设置 ⇒ 仍是 `.env`（生产/compose 行为
        # 与引入开关前逐字节一致）；`="1"` ⇒ **不读任何 env 文件**，pytest 跑在干净环境里
        # （否则 `tests/conftest.py` 的 `os.environ.setdefault` 改不动已被 pydantic 载入的
        # `.env` 值，测试可能真连开发者的本机 admin-api）。
        env_file=env_file_for_settings(), extra='ignore', hide_input_in_errors=True
    )

    app_name: str = 'executor-python-1'
    port: int = 8001
    executor_address: str = 'executor-python:8001'
    executor_address_public: str = ''
    admin_api_url: str = 'http://admin-api:3105'
    admin_api_url_internal: str = ''
    admin_api_url_external: str = ''
    # Multi-Admin active-standby failover list (comma-separated http(s) URLs).
    # Empty (default) falls back to single-URL resolution (external > internal > default).
    admin_api_urls: str = ''
    executor_shared_token: str = ''
    executor_secret: str = ''
    work_dir: str = '/tmp/autocodeflow/tasks'
    max_concurrent_tasks: int = 10

    @field_validator('max_concurrent_tasks')
    @classmethod
    def _validate_max_concurrent_tasks(cls, value: int) -> int:
        """钳到 1..MAX_RUNNING_EXECUTION_IDS（与 node 同域）。

        NETOPT-D P3-5（node config.ts）为同一问题在 node 侧做的钳制：
        `Math.min(Math.max(envInt('MAX_CONCURRENT_TASKS', 10), 1), 10_000)`，
        注释写明「否则设到 50000 时 accept 放行 50000 而心跳体截到 10000，
        容量账本与心跳申报永久脱节」。python 此前**只有下界**（reload 端点手检
        >=1），env 与 reload 都没有上界——于是 MAX_CONCURRENT_TASKS=500 可以
        真的放行 500 并发，而心跳体只报得出 MAX_RUNNING_EXECUTION_IDS 条 id，
        第 201+（旧）/第 10001+（今）个在跑执行失去 stale sweep 的活性宽限。

        这里对 env 取**钳制**而非报错（与 node 逐语义一致）：env 是运维启动
        参数，钳到边界比让执行器起不来更符合「活性优先」。reload 端点走
        **400 拒绝**（同样对齐 node routes/config.ts 的手检），因为那是交互式
        推送、报错能立刻反馈给推送方。
        """
        if value < 1:
            return 1
        if value > MAX_RUNNING_EXECUTION_IDS:
            return MAX_RUNNING_EXECUTION_IDS
        return value

    # ARCH-32（ADR-015）: pull 派发模式——true 时执行器不依赖入站可达（NAT 内
    # 部署），改经 POST /executors/pull 长轮询取件；register 自报 dispatchMode
    # 'pull'，admin 侧据此走队列传输分支。默认 False = push 行为逐字节不变。
    executor_pull_mode: bool = False
    task_timeout_seconds: int = 300  # Default task timeout (5 minutes)
    heartbeat_interval_seconds: int = 30  # Heartbeat interval

    # 执行器分组名（可选；与 executor-node config.ts 的 groupName 同源，
    # 契约见 protocol.json schemas.RegisterPayload.groupName）。调度按精确名匹配
    # （admin executor-filters.util.ts 的 `e.groupName === criteria.group`）；空串 =
    # 未分组，注册载荷整体省略 groupName 键（与 node 的 `config.groupName || undefined`
    # 同形：缺席 = 未上报，中台保留既有行值）。环境变量两键：GROUP_NAME 优先，
    # EXECUTOR_GROUP 兜底（与 node 读取顺序一致）。
    group_name: str = Field(
        default='',
        validation_alias=AliasChoices('GROUP_NAME', 'EXECUTOR_GROUP'),
    )

    @field_validator('heartbeat_interval_seconds')
    @classmethod
    def _validate_heartbeat_interval_seconds(cls, value: int) -> int:
        """钳到 5..60 秒（P2-5，对齐 executor-node config.ts 的同款钳制）。

        node 侧口径（config.ts heartbeatIntervalSeconds 注释逐字互指）：
        - 上界 60：与 /config/reload 的热更闸同界。一个配错的
          HEARTBEAT_INTERVAL_SECONDS（如 300）会落在 admin 自身 30s×3 的
          stale 判死窗之外——两拍之间执行器被判 OFFLINE，dispatch 静默停止
          直到下一拍，运维看到的只是「任务不派了」。
        - 下界 5：env=0 / 负值不能变成每秒一次的心跳风暴（node 侧
          NETOPT-C P3 的下界语义同源）。

        与 node 一致取**钳制**而非报错：env 是运维启动参数，钳到边界比让
        执行器起不来更符合「活性优先」。
        """
        if value < 5:
            logger.warning(
                'HEARTBEAT_INTERVAL_SECONDS=%s is outside the supported '
                'range [5, 60] — clamped to 5 (parity with executor-node '
                'config.ts heartbeatIntervalSeconds)',
                value,
            )
            return 5
        if value > 60:
            logger.warning(
                'HEARTBEAT_INTERVAL_SECONDS=%s is outside the supported '
                'range [5, 60] — clamped to 60 (a slower beat would sit '
                "outside admin's 30s*3 stale-detection window and get the "
                'executor marked OFFLINE between heartbeats)',
                value,
            )
            return 60
        return value

    pypi_registry_url: str = ''  # Optional credential-free private PyPI index URL

    @field_validator('pypi_registry_url')
    @classmethod
    def _validate_pypi_registry_url(cls, value: str) -> str:
        return validate_pypi_registry_url(value)

    # DEEP-AUDIT B·2.2：可选**附加**索引（--extra-index-url）。语义与
    # PYPI_REGISTRY_URL 的"替换默认索引"互补：私有源 + 官方源同时可见，缓解
    # "私有源无上游、公共包必失败"的部署陷阱。校验规则与 PYPI_REGISTRY_URL
    # 同源（http(s)、无凭据）；不设（默认 ''）行为与之前逐字节一致。
    pypi_extra_index_url: str = ''

    @field_validator('pypi_extra_index_url')
    @classmethod
    def _validate_pypi_extra_index_url(cls, value: str) -> str:
        return validate_pypi_registry_url(value)

    # P1（契约断裂修复，2026-10-25）：registry-pypi Basic 凭据对。设计稿见
    # docs/archive/reports/pypi-credential-channel-design.md——凭据经 per-host
    # netrc 文件（0600）注入 uv install 子进程（NETRC env 键），绝不进
    # argv/日志/URL userinfo，也绝不写进执行器主进程 os.environ。
    # 空（默认）= 无凭据通道，安装行为与历史逐字节一致。
    pypi_registry_username: str = ''
    pypi_registry_password: str = ''

    @model_validator(mode='after')
    def _validate_pypi_credentials_pair(self) -> 'Settings':
        """凭据对非空时必须至少配置一个索引（fail-fast，不回显凭据值）。

        防两类配错：① 凭据配了但索引未配置——凭据永远用不上，运维误以为
        私有源认证已生效；② 将来误把凭据指向非私有源 host。消息只提键名，
        绝不含 username/password 的值（config 红线：凭据不入日志）。
        """
        has_user = bool(self.pypi_registry_username.strip())
        has_pass = bool(self.pypi_registry_password)
        if has_user != has_pass:
            raise ValueError(
                'PYPI_REGISTRY_USERNAME 与 PYPI_REGISTRY_PASSWORD 必须同时配置（当前只配置了其一）'
            )
        if has_user and not (self.pypi_registry_url or self.pypi_extra_index_url):
            raise ValueError(
                '配置了 PYPI_REGISTRY_USERNAME/PASSWORD 但未配置任何索引'
                '（PYPI_REGISTRY_URL / PYPI_EXTRA_INDEX_URL 至少其一）'
            )
        return self
    # R4-C P2: when true, an executor without a configured token refuses
    # /api/* requests (503) instead of the dev-mode allow-all behavior.
    require_token: bool = False
    # E-25（DEEP_REVIEW 0ef3bbe）：默认绑定 127.0.0.1——裸机部署不再暴露
    # 0.0.0.0。容器场景由 docker-compose 显式设 BIND_ADDRESS=0.0.0.0。
    bind_address: str = '127.0.0.1'
    # SEC-NEW-2: S7 gitRepo SSRF 守卫的私网放行开关（与 admin-api 侧
    # EXECUTOR_ALLOW_PRIVATE_NETWORK 同名镜像——同一变量在两侧语义对齐，
    # 拓扑描述见 routers/execute.py S7 段 ADR 注释）。默认 False = 现状
    # 安全姿态零变化（私网/loopback gitRepo 一律拒绝）。
    allow_private_network: bool = False
    # E8: disk TTL reclamation (node file-logger.ts parity — there TTL days
    # = max(1, LOG_RETENTION_DAYS || 7) and the sweep runs every 6h; python
    # adds a deferred first sweep so a fresh boot doesn't scan+delete while
    # executions from the previous process may still be recovering).
    # R19/task-79：默认 7d 不变，但可配域从 [1, ∞) 收紧到 [1, 30]——上界即
    # `DEAD_LETTER_TTL_MAX_DAYS`（见下方 validator 与模块级注释）。
    disk_cleanup_ttl_days: int = 7

    @field_validator('disk_cleanup_ttl_days', mode='before')
    @classmethod
    def _clamp_disk_cleanup_ttl_days(cls, value: object) -> int:
        """把 `DISK_CLEANUP_TTL_DAYS` 钳到 ``[1, DEAD_LETTER_TTL_MAX_DAYS]``。

        R19/task-79：此前该字段**没有任何 validator**，`maintenance.py` 只做
        ``max(1, ...)`` ⇒ 可配到 ``[1, ∞)``；而 admin 的死信对账窗口有 30d 硬钳
        （`executor.controller.ts` 的 terminal-states `since` 钳位，由
        `TERMINAL_STATES_MAX_LOOKBACK_MS` 派生）。死信文件活得比查询窗口长就
        永远对不上账。node 侧已用同口径修好 `LOG_RETENTION_DAYS`，本函数与之
        逐条对齐（admin `clampDeadLetterTtlDays` 是双方共同的逐字规格）：

          * 空串 / 非数字（`abc`）→ 默认 7d（`parseInt` 得 NaN ⇒ fallback）；
          * `0` / 负数 → 1d（0 会让清扫停摆、负值等于「删除一切」）；
          * `7` → 7d（默认档，**不** warn）；
          * `> 30` → 钳到 30d 并 ``logger.warning`` **一次**（说明原因）。

        解析取 ``parseInt`` 的**前缀**口径（`"31abc"` → 31、`"7.9"` → 7），不用
        `int()` 的严格口径——两端必须对同一份 env 得到同一个天数。
        ``mode='before'``：pydantic 默认的 int 强转会先把 `abc` 变成
        ValidationError（执行器直接起不来），而契约要求回落默认（活性优先，
        与 node `envInt` 同语义）。
        """
        raw = value
        if isinstance(value, bool):
            # bool 是 int 子类（True 会被当 1 天，等于「一启动就清空工作目录」）。
            value = None
        elif isinstance(value, (int, float)):
            value = int(value)  # Math.trunc 同语义
        elif isinstance(value, str):
            match = re.match(r'[+-]?\d+', value.strip())
            value = int(match.group(0)) if match else None
        else:
            value = None
        if value is None:
            fallback = cls.model_fields['disk_cleanup_ttl_days'].default
            logger.warning(
                'DISK_CLEANUP_TTL_DAYS=%r 不是整数，回落默认 %sd（与 admin '
                'clampDeadLetterTtlDays 的 parseInt/NaN 口径一致）',
                raw,
                fallback,
            )
            return fallback
        if value > DEAD_LETTER_TTL_MAX_DAYS:
            logger.warning(
                'DISK_CLEANUP_TTL_DAYS=%sd 超过死信对账窗口上限 %dd（admin '
                'terminal-states 只回查 %dd）——已钳到 %dd，否则死信会活得比'
                '查询窗口长、永远对不上账',
                value,
                DEAD_LETTER_TTL_MAX_DAYS,
                DEAD_LETTER_TTL_MAX_DAYS,
                DEAD_LETTER_TTL_MAX_DAYS,
            )
        return min(max(value, 1), DEAD_LETTER_TTL_MAX_DAYS)

    disk_cleanup_interval_seconds: int = 6 * 60 * 60
    disk_cleanup_initial_delay_seconds: int = 600
    # P2/L-2: 磁盘水位红线（对齐 node config.diskWarnPercent /
    # diskCriticalPercent）。TTL 清扫基于 mtime，磁盘在 TTL 窗口内被撑满时无
    # 主动应对：告警水位触发减半 TTL 的紧急清理；临界水位由 accept_execution
    # 拒新任务（429/503）。计量失败按"无压力"处理，不误拒任务。
    disk_warn_percent: int = 90
    disk_critical_percent: int = 95

    # 第四轮审计（A5）: 共享 uv 下载缓存（`<work_dir>/.venvs/.uv-cache`）治理。
    # 旧实现只在缓存目录**自身** mtime 超 disk_cleanup_ttl_days 时整目录回收
    # ——任何安装都会刷新顶层 mtime，整目录门几乎永不触发，缓存实际只增不删。
    # 现按条目（命名空间目录下的 per-hash 子目录/文件）粒度治理：
    #   - uv_cache_ttl_days：条目 mtime 超过该天数即回收（默认 30d；0 = 关闭
    #     TTL，只受体积上限约束）——与 node 侧 UV_CACHE_TTL_DAYS 同默认值；
    #   - uv_cache_max_mb：体积上限（MB），超限时按条目 mtime 升序回收直到
    #     落回上限（默认 0 = 不设体积上限）。uv 对缺失条目自动重新下载，回收
    #     安全；活跃 venv 任务安装期间仍整轮跳过（live guard 保留）。
    uv_cache_ttl_days: int = 30
    uv_cache_max_mb: int = 0

    # R5b（部署模型评审 2026-10-23 §九 9.4-5b）：zip 包字节缓存
    # （`<work_dir>/.pkg-cache`）的体积预算，超限按 mtime 淘汰最旧
    # （pkg_cache.py）。默认 4GiB 与 node config.pkgCacheMaxBytes 同源：与解释
    # 器池总预算（INTERPRETER_TOTAL_GB）同量级，单包上限 200MB 下可容纳 ~20 个
    # 不同包。每次使用时读取（热重载一致）；**0 = 显式关闭缓存**（不读不写，
    # 行为与无缓存时代一致）；负数按 0 处理（手滑防御，静默钳制而不是启动失败
    # ——缓存是性能优化，不是红线配置；与 node `Math.max(raw, 0)` 同语义）。
    pkg_cache_max_bytes: int = 4 * 1024 * 1024 * 1024

    # zip 整包渠道的**单包下载体积上限**（字节）。此前是 routers/execute.py 的
    # 硬编码常量 ZIP_DOWNLOAD_MAX_BYTES；部署模型评审 2026-10-23 §9（commit
    # 3f3f56c0 提交信息）登记过它与 node 侧的不对称：node 的同语义配置
    # PACKAGE_DOWNLOAD_MAX_BYTES（executor-node config.ts 的
    # packageDownloadMaxBytes）可经 env 覆盖，python 侧不可。本字段收口该
    # 遗留项：
    #   - env 名：pydantic snake_case → 大写的默认映射恰好产出与 node 完全
    #     同名的 PACKAGE_DOWNLOAD_MAX_BYTES，运维只需记一个变量名——与
    #     PKG_CACHE_MAX_BYTES / MAX_CONCURRENT_TASKS / TASK_TIMEOUT_SECONDS
    #     等「两侧同名」既有惯例一致；
    #   - 默认 200MB 不变（行为零漂移，与 admin 上传侧同值 CON-03）；
    #   - 无效值（非数字/非正数）回落默认并 warn：对齐本文件「env 是运维
    #     启动参数，救回比拒启更符合可用性」的既有裁定（见
    #     max_concurrent_tasks 的钳制注释；node 侧 envInt 对空串/NaN 同样是
    #     回退默认）。**不复制 node 的缺陷**：node 侧 `parseInt` 对垃圾值产出
    #     NaN，`bytes > NaN` 恒 False，等于静默解除上限；0/负数 node 放行
    #     原值会让一切下载立即超限——python 侧两者都视为手滑，回落默认并告警。
    package_download_max_bytes: int = PACKAGE_DOWNLOAD_MAX_BYTES_DEFAULT

    @field_validator('package_download_max_bytes', mode='before')
    @classmethod
    def _validate_package_download_max_bytes(cls, value: object) -> int:
        raw = value
        if isinstance(value, str):
            try:
                value = int(value.strip())
            except ValueError:
                value = None
        # bool 是 int 子类（True 会被当 1 字节上限），显式排除。
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            logger.warning(
                'PACKAGE_DOWNLOAD_MAX_BYTES=%r 无效（须为正整数），'
                '回落默认 %d 字节',
                raw,
                PACKAGE_DOWNLOAD_MAX_BYTES_DEFAULT,
            )
            return PACKAGE_DOWNLOAD_MAX_BYTES_DEFAULT
        return value

    @field_validator('pkg_cache_max_bytes')
    @classmethod
    def _validate_pkg_cache_max_bytes(cls, value: int) -> int:
        if value < 0:
            return 0
        return value

    @field_validator('disk_warn_percent', 'disk_critical_percent')
    @classmethod
    def _validate_disk_percent(cls, value: int) -> int:
        # 钳到 [1, 100]：0/负值会让水位门永远不触发（形同拆除防线），
        # >100 无意义。
        if value < 1 or value > 100:
            raise ValueError('磁盘水位百分比必须在 [1, 100] 之间')
        return value

    @model_validator(mode='after')
    def _validate_disk_threshold_order(self) -> 'Settings':
        # 告警水位必须低于临界水位，否则两条防线语义重叠（紧急清理永不触发
        # 而拒新任务提前生效）。
        if self.disk_warn_percent >= self.disk_critical_percent:
            raise ValueError(
                'DISK_WARN_PERCENT 必须小于 DISK_CRITICAL_PERCENT'
            )
        return self

    # P3 (lightweight configuration): the executor-side `git clone --bare`
    # timeout and the callback-payload log truncation were previously hardcoded
    # (120s and 10000 chars). Expose them as settings with defaults equal to the
    # previous hardcoded values so default behavior is byte-identical; only
    # deployments that need different bounds opt in via env vars.
    git_clone_timeout_seconds: int = 120
    callback_logs_max_chars: int = 10000

    # ---- 解释器缓存池（FR-07/13/14/15、NFR-02/10/12/13/15、D8/D9/D11/D12）----
    # 解释器缓存池根目录：uv 把 `uv python install` 下载的解释器放在
    # `<dir>/cpython-<完整版本>-<平台>-none/`（CONTRACT.md §0 命名约定）。
    # 默认值**必须独立于 work_dir**（NFR-15）：TTL 清扫只扫 work_dir，物理
    # 隔离是解释器层豁免回收的第一道保险。
    uv_python_install_dir: str = '/data/interpreters'
    # 可选内网镜像（D9/NFR-14）：非空时以 `uv python install --mirror <url>`
    # 走内网源。校验规则与 PYPI_REGISTRY_URL 同源（http(s)、无凭据）。
    uv_python_install_mirror: str = ''
    # D11/NFR-13：单次解释器下载的**独立**超时预算。
    # NETOPT-6⑧ 声明收敛：本预算**不与任务剩余超时联动**——三个调用点
    # （execute.py 的 venv/glue/无依赖 python 三条 _ensure_interpreter 路径）
    # 恒传 _interpreter_download_timeout()（缺省 300s，独立计时）。此前注释
    # 声称"与任务剩余超时取较小者生效"与实现不符，已按真实语义改写。
    # 若要实现 min 联动属行为变更（长任务与短任务的下载预算将不同），需先
    # 拍板再动代码。
    interpreter_download_timeout_seconds: int = 300
    # D12/NFR-12/15：缓存池体积红线——单版本上限与总池上限，超限告警 + 回收
    # 最久未使用版本（maintenance 消费）。
    interpreter_single_version_mb: int = 250
    interpreter_total_gb: int = 4
    # D13/NFR-16：解释器下载全局有界并发（默认 2；1 = 旧版全局单队列）。
    # 不同版本写池内不同目录，uv 的"同目录并发写不安全"不跨版本；同版本由
    # per-version 锁去重。部署方可按网络/磁盘调 [1, 8]（越界在读取处钳制）。
    interpreter_download_concurrency: int = 2
    # CONTRACT.md §1.1：可声明的 Python 版本区间（默认 3.7~3.14，部署方可收紧）。
    # 在线可下载下界固定为 3.8（见 ONLINE_DOWNLOAD_MIN），3.7 只能由部署方
    # 离线预填缓存卷获得。
    python_runtime_version_min: str = '3.7'
    python_runtime_version_max: str = '3.14'

    @field_validator('uv_python_install_mirror')
    @classmethod
    def _validate_uv_python_install_mirror(cls, value: str) -> str:
        return validate_uv_python_install_mirror(value)

    @field_validator('python_runtime_version_min', 'python_runtime_version_max')
    @classmethod
    def _validate_python_runtime_version_bound(cls, value: str) -> str:
        return validate_runtime_version(value)

    @field_validator('interpreter_download_timeout_seconds')
    @classmethod
    def _validate_interpreter_download_timeout(cls, value: int) -> int:
        # 下界 1s（0/负值会让每次下载立即超时）；上界对齐既有 timeout 语义上限，
        # 避免一次悬挂下载把执行槽钉死一整天以上。
        if value < 1 or value > 86400:
            raise ValueError('INTERPRETER_DOWNLOAD_TIMEOUT_SECONDS 必须在 [1, 86400] 之间')
        return value

    @field_validator('interpreter_single_version_mb')
    @classmethod
    def _validate_interpreter_single_version_mb(cls, value: int) -> int:
        # pbs 单版本解压后 ≈57MB（CONTRACT.md §0）；小于 64MB 的红线会让任何
        # 真实解释器一入池即超限，视为配置错误而非合法收紧。
        if value < 64:
            raise ValueError('INTERPRETER_SINGLE_VERSION_MB 必须 >= 64')
        return value

    @field_validator('interpreter_total_gb')
    @classmethod
    def _validate_interpreter_total_gb(cls, value: int) -> int:
        if value < 1:
            raise ValueError('INTERPRETER_TOTAL_GB 必须 >= 1')
        return value

    @field_validator('git_clone_timeout_seconds', 'callback_logs_max_chars')
    @classmethod
    def _validate_positive_bound(cls, value: int) -> int:
        # Lower bound 1: 0/negative would make the clone time out instantly or
        # truncate every log payload to nothing. Mirrors the download-timeout
        # guard; execute.py additionally clamps defensively at read time.
        if value < 1:
            raise ValueError('该设置必须 >= 1')
        return value

    # ---- 任务沙箱与资源限制（SEC-NEW: F-1/B-1）----
    # F-1: 任务代码沙箱。'' = 不启用（基础 compose 默认；任务仍在 non-root +
    # cap_drop + rlimit 容器内运行）；'bwrap' = 用 bubblewrap 用户命名空间 +
    # 只读根文件系统 + PrivateTmp 隔离任务进程——需要时显式叠加
    # docker-compose.secure.yml 开启（宿主须允许非特权 userns）。配置了 bwrap
    # 但二进制缺失/不可用时任务**直接失败**（fail-closed），绝不静默降级。
    # bwrap 用户命名空间同时阻断任务读取执行器宿主进程的 /proc/<pid>/environ
    # （跨命名空间 uid 映射后 ptrace 访问被拒），这是 F-1 对
    # EXECUTOR_SECRET / EXECUTION_CALLBACK_SECRET 外泄的核心缓解。
    task_sandbox: str = ''
    # B-1: 单任务资源上限（POSIX RLIMIT_*，由 task_launcher.py 在 exec 前施加于
    # 任务进程树——EXEC-02 起不再用 preexec_fn；Windows 无等价原语，该项在
    # win32 上跳过并记录 warning）。
    # memory 用 RLIMIT_AS（地址空间字节数）：`a=[0]*10**10` 类任务在**子进程**
    # 内 OOM，而不是拖垮执行器上所有并发任务。0 = 不设该限。
    task_memory_limit_mb: int = 2048
    # CPU 秒数上限；0 = 回落为「墙钟 × 4 + 60s」（sandbox.derive_cpu_limit_seconds，
    # 与 node 侧 process-rlimits.ts 同源同默认值；任务超时本身会 kill，这里是防
    # timeout 未生效的第二道保险）。口径：RLIMIT_CPU 计本进程含其全部线程累计的
    # CPU 秒、**不含**已 wait 的子进程 CPU——旧口径「超时 + 60s」会让 4 路线程并行
    # 的任务在墙钟超时前被 SIGKILL（审计 2026-12-01 / executor-runtime 发现 6）。
    task_cpu_limit_seconds: int = 0
    # 单文件写上限（MB）；0 = 不设。防止任务把磁盘写爆（日志另有独立上限）。
    task_fsize_limit_mb: int = 4096
    # 打开文件描述符上限；0 = 不设。防止 fd 耗尽拖累同机其他进程。
    task_nofile_limit: int = 1024
    # 进程数上限（RLIMIT_NPROC，按真实 UID 计——任务与执行器同 UID 时同样
    # 约束执行器，故默认 0 = 不设，仅显式开启）；0 = 不设。
    task_nproc_limit: int = 0
    # S4-C2：任务**进程树**内存看门狗的采样间隔（毫秒）。默认 2000 与 node
    # executor 的 `taskMemoryWatchdogIntervalMs`（config.ts，env
    # TASK_MEMORY_WATCHDOG_INTERVAL_MS，默认 2000）同名同默认值——两侧同一
    # 份运维旋钮，跨端调参不需要记两套名字。
    #
    # 为什么要下限：node 侧 setInterval(NaN/0) 会退化成每 tick 1ms 的忙轮询，
    # python 侧 asyncio.sleep(0) 更糟（`/proc` 读文件 + 递归在事件循环上占满
    # 每个 tick，任务 IO 被饿死）。故钳到 MIN_INTERVAL_MS（100ms）并记一行
    # warning，而不是让一个笔误把执行器变成 CPU 烤机。上限不设——采样是 O(树
    # 大小) 的只读操作，运维想拉到 1 小时也只是"晚发现"。
    task_memory_watchdog_interval_ms: int = 2000

    @field_validator('task_memory_watchdog_interval_ms')
    @classmethod
    def _clamp_task_memory_watchdog_interval(cls, value: int) -> int:
        """钳到 >= MIN_INTERVAL_MS（与看门狗内部的钳制同源，见字段注释）。"""
        return max(MIN_INTERVAL_MS, value)

    @field_validator('task_sandbox')
    @classmethod
    def _validate_task_sandbox(cls, value: str) -> str:
        if value not in ('', 'bwrap'):
            raise ValueError("TASK_SANDBOX 必须是 '' 或 'bwrap'")
        return value

    @field_validator('task_memory_limit_mb', 'task_cpu_limit_seconds',
                     'task_fsize_limit_mb', 'task_nofile_limit', 'task_nproc_limit')
    @classmethod
    def _validate_task_limit_non_negative(cls, value: int) -> int:
        if value < 0:
            raise ValueError('任务资源上限必须 >= 0（0 表示不限制）')
        return value

    # ---- 解释器下载完整性（F-2）----
    # uv_python_sha256_pins: { '<major>.<minor>': '<sha256-hex>' }。部署方在
    # 首次从可信源安装解释器后记录（见 interpreters.py 的 pin 记录辅助函数），
    # 此后每次在线下载都会把池内 python 二进制的 SHA-256 与 pin 比对
    # （constant-time），不匹配 → 判定 corrupt（绝不运行）。未配置 pin 的版本
    # 只做「可执行 + --version 版本匹配」抽查，并在 pool_summary 中标记
    # integrity='unverified'。
    # 支持两种注入方式：JSON 环境变量 UV_PYTHON_SHA256_PINS='{"3.12":"<hex>"}'，
    # 或逐版本变量 UV_PYTHON_SHA256_3_12=<hex>（后者优先级更高，二者可混用）。
    uv_python_sha256_pins: dict[str, str] = {}

    @field_validator('uv_python_sha256_pins')
    @classmethod
    def _validate_sha256_pins(cls, value: dict[str, str]) -> dict[str, str]:
        hex_re = re.compile(r'^[0-9a-fA-F]{64}$')
        for version, digest in value.items():
            if not RUNTIME_VERSION_PATTERN.fullmatch(version):
                raise ValueError(
                    f'UV_PYTHON_SHA256_PINS 的键 {version!r} 必须是 "X.Y"'
                )
            if not isinstance(digest, str) or not hex_re.fullmatch(digest.strip()):
                raise ValueError(
                    f'UV_PYTHON_SHA256_PINS[{version!r}] 必须是 64 个字符的 SHA-256 十六进制摘要'
                )
        return {v: d.strip() for v, d in value.items()}

    @model_validator(mode='after')
    def _merge_sha256_pin_env(self) -> 'Settings':
        """把逐版本环境变量 UV_PYTHON_SHA256_<MAJ>_<MIN> 并入 pins（覆盖 JSON）。"""
        merged = dict(self.uv_python_sha256_pins)
        for key, value in os.environ.items():
            prefix = 'UV_PYTHON_SHA256_'
            if not key.upper().startswith(prefix):
                continue
            rest = key.upper()[len(prefix):]
            if '_' not in rest:
                continue
            major, minor = rest.split('_', 1)
            if not major.isdigit() or not minor.isdigit():
                continue
            version = f'{int(major)}.{int(minor)}'
            digest = value.strip()
            if not re.fullmatch(r'[0-9a-fA-F]{64}', digest):
                raise ValueError(
                    f'{key} 必须是 64 个字符的 SHA-256 十六进制摘要'
                )
            merged[version] = digest.lower()
        self.uv_python_sha256_pins = merged
        return self

    @model_validator(mode='after')
    def _validate_interpreter_settings(self) -> 'Settings':
        """跨字段校验：区间下界 ≤ 上界；单版本红线不得大于总池红线。"""
        if _version_key(self.python_runtime_version_min) > _version_key(
            self.python_runtime_version_max
        ):
            raise ValueError(
                'PYTHON_RUNTIME_VERSION_MIN 不得大于 PYTHON_RUNTIME_VERSION_MAX'
            )
        if self.interpreter_single_version_mb > self.interpreter_total_gb * 1024:
            raise ValueError(
                'INTERPRETER_SINGLE_VERSION_MB 不得超过 INTERPRETER_TOTAL_GB * 1024'
            )
        return self


settings = Settings()

# CONTRACT.md §1.1 / §0.1：uv 0.8.17 的在线可下载区间为 **3.8 ~ 3.14**（实测）。
# `< 3.8`（即 3.7 / 3.6）在线下载必然失败（`uv python install 3.7` →
# `error: No download found for request: cpython-3.7-<platform>`），只能由部署方
# 离线预填解释器缓存卷获得（python-build-standalone 3.7.9 的
# `python/install/*` 放入 `<UV_PYTHON_INSTALL_DIR>/cpython-3.7.9-<uv平台三元组>-none/`
# 后 uv 即识别）。`interpreters.is_online_downloadable` 以此常量为界。
#
# ⚠ 平台三元组必须是 **uv 自己的词汇**（`linux-x86_64-gnu` / `windows-x86_64-none`
# / `macos-x86_64-none`），**不是** pbs 的发布名（`x86_64-unknown-linux-gnu` /
# `x86_64-pc-windows-msvc`）——实测 uv 对不匹配的目录名**静默忽略**（不报错，
# 只是永不出现在 `uv python list --only-installed` 里）。详见 CONTRACT.md §0.2。
ONLINE_DOWNLOAD_MIN = '3.8'

# EXE-VER-1: 执行器版本上报源（main._register_payload 与 scheduler 心跳共用，
# 单一定义处）。升级执行器 = 重新安装 / 重跑 install-cmd，版本随之跟进；
# 中心端 EXECUTOR_MIN_VERSION 门禁按此值判定（低于下限 register 403）。
# R5（python_task_multiversion）：1.0.0 → 2.0.0 —— 新增 interpreters 上报、
# 版本化 venv（--python）与 zip 整包渠道，属执行器能力变更，必须版本可见。
EXECUTOR_VERSION = '2.0.0'

# PROTOCOL-VER（B-3/U-2）：协议版本与实现版本（EXECUTOR_VERSION）**解耦**。
# 随 register 载荷上报，中台按兼容矩阵分支（低于 supportedMin 只 warn + 兜底，
# 不拒绝注册——与 EXECUTOR_MIN_VERSION 实现版本门禁是两套闸）。演进规则见
# packages/executor-protocol/protocol.json 的 `versioning` 段：新增可选字段时
# bump 此值；不向后兼容改动必须同时 bump $schemaVersion 与 PROTOCOL_VERSION。
# 两侧（executor-python / executor-node config.ts）必须同值。
#
# ARCH-33（ADR-016）：1 → 2。新增 pull 响应的可选 `commands` 数组与
# /api/executors/command-result 结果上报端点。中台必须能区分「该执行器认识
# commands」与「不认识」，否则会把控制命令发进一个被静默忽略的字段里。
# 中台侧门禁：PROTOCOL_CONTROL_PLANE_MIN = 2（protocol-compat.util.ts）。
# `supportedMinProtocolVersion` 保持 1——旧执行器照常注册，只是收不到命令。
#
# ARCH-36（ADR-017 阶段 2）：2 → 3。register/heartbeat 新增**可选**
# `deviceFingerprint`（device_identity.py）。中台据此区分「v3 执行器**应**上报
# 指纹」与「存量执行器从未上报」——前者缺失 = 采集失败，后者缺失 = 预期为空。
#
# E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：3 → 4。
# heartbeat 新增**可选** `reservedSlots`——pull 长轮询「已预留但尚未认领」的
# 槽位数。E-01 让预留计入 runningTaskCount（防超卖），而 runningExecutionIds
# 来自另一个账本，故空闲执行器稳态上报「1 + []」，中台详情页恒亮「活性上报
# 0 条，与运行计数 1 不一致」。中台据此区分「v4 执行器上报了预留数（可换算
# 实际运行数）」与「旧执行器未上报（按已占槽位显示）」——没有这道区分，中台
# 只能猜，而猜错的方向（把预留当空闲）恰好会重开 E-01 要关闭的超卖竞态。
# 方向为**执行器→中台**，PROTOCOL_CONTROL_PLANE_MIN 仍为 2。
#
# A-11R（2026-10-14，生产回归修复）：4 → 5。params→子进程 env 的注入口径变更
# （逐键通道字符串回归**裸值** + 新增类型化通道 `AUTOFLOW_PARAMS_JSON`）。
# 必须 bump 的理由：A-11 当年把逐键通道一律 JSON 化（字符串也被加引号，生产
# 实证 tk-ship-notify 静默停摆 12 天）时**没有** bump 版本，于是 **v4 被两种
# 语义共用**——中台仅凭 protocolVersion === 4 无法判断注入的字符串带不带引号。
# v5 让「字符串裸值 + 有 PARAMS_JSON」可判定，中台才能对已部署机队做观测与
# 兼容兜底（与 v2/v3/v4 同款理由）。方向同为**执行器→中台**，
# PROTOCOL_CONTROL_PLANE_MIN 仍为 2，不改变任何既有分支。
#
# ADR-017 阶段 3（2026-10-15，回调面行身份补口）：5 → 6。**终态回调载荷**新增
# **可选** `deviceFingerprint`（= register/heartbeat 上报的同一稳定安装身份
# sha256(deviceId + ':' + installSalt)，64 位小写十六进制；两侧五处手拼回调
# dict 经 `_executor_callback_identity()` 统一盖章）。必须 bump 的理由：回调
# 鉴权有三条路径，per-executor 令牌能精确解析到「哪一行」，而 **shared/legacy
# 令牌是全机队单一密钥、不绑定任何行**；同时 pull 模式允许同址多行并存
# （ADR-017 §5），使 `executorAddress` 不再能指代一行。于是「共享令牌 + 同址
# 碰撞」下 admin 无法把回调归到 dispatcher 实际派发的那一行（判据 =
# task_executions.executorId）——本字段把行身份直接送上回调面，使该判定重新
# 可做。bump 到 6 的目的与 v2~v5 同款（protocol.json evolutionRules 第 1 条）：
# 让中台能区分「v6 执行器的回调**应**带行身份」与「旧执行器的回调无行身份可
# 判」，从而对前者做真实行身份判定、对后者保持既有地址判据，并为机队覆盖率
# 做观测（否则一个静默丢失指纹的 v5 执行器会被误判成「旧执行器，预期为空」）。
# 方向同为**执行器→中台**；仅新增回调**可选**字段——PROTOCOL_CONTROL_PLANE_MIN
# 仍为 2、supportedMinProtocolVersion 仍为 1，不改变任何既有分支。与 node 侧
# config.ts PROTOCOL_VERSION 必须同值（强一致性闸 = admin-api
# protocol-version-consistency.spec.ts）。
#
# R3-B（2026-10-24，部署模型评审 §4.3/P5）：6 → 7。register/heartbeat 新增
# **可选**键 `deployedApps`（设备级应用版本事实）与 `installedPackages`（已
# 安装执行器包清单），方向为**执行器→中台**（中台只采信落库：executor_app_
# versions 整替语义 / executors.installedPackages jsonb）。协议版本声明的是
# 「讲 v7 语言」（与 v2 的 commands python 仅实现两型本地路由仍列实现方同款
# 口径）。PROTOCOL_CONTROL_PLANE_MIN 仍为 2、supportedMinProtocolVersion 仍
# 为 1，不改变任何既有分支。同值闸同上（node === python === protocol.json）。
#
# python 侧两键**恒省略**的裁定（2026-10-24 落地核查，fail-honest：不硬造）。
# node 蓝本的事实源在本执行器**均不存在**，缺省即「未上报」（admin 三态收口
# normalizeDeployedApps/normalizeInstalledPackages 对省略=不动 DB），没有可
# 扫描的对象就没有可上报的事实——补空数组会把「不知道」伪装成「没有」：
#
# · deployedApps：事实源是 deploy 路由落盘的 `<workDir>/apps/<appId>/`
#   （current 软链 + app.json + releases/）。python 执行器**没有 /api/deploy
#   路由**（commands.py 能力缺口表 + protocol.json executorNodeOnly 段均登记
#   deploy/app-stop/app-uninstall/update-package 为 node-only），故本侧从不
#   创建该目录树——node 形态的目录只可能出现在与 node 执行器共用的 workDir
#   里，那是**另一台执行器的事实**，本侧上报等于替别人代报（且无从区分
#   归属），恒省略是唯一诚实姿态。
# · installedPackages：事实源是 update-package 路由在 checksum 验证通过后
#   落盘的 `.pkg-updates/manifests/<packageId>.json`。python 同样**没有
#   /api/update-package 路由**（同上 node-only），从不写 manifests——省略
#   即如实声明「本执行器无包安装事实」。注意 `.pkg-updates` 名字仍留在
#   maintenance._PROTECTED_WORKDIR_NAMES（workDir 若与 node 共用，清扫不得
#   误删别人的制品；保护名 ≠ 事实源）。
#
# 将来 python 补齐这两条路由（并按 protocol.json 要求把 executorNodeOnly
# 条目提升进 schemas 段）时，在此两键落地 node 同款扫描 + TTL 缓存 + 心跳
# 接入（蓝本：node 侧 deployed-apps.ts / installed-packages.ts），本注释
# 与 scheduler._heartbeat_payload / main._register_payload 处的省略注释
# 一并移除。
#
# 方案 b（2026-10-26，接管自愈死锁修复）：7 → 8。heartbeat 新增**可选**键
# `registrationConflict: boolean`（方向为**执行器→中台**，语义「自最近一次
# /token 409 起至成功取回 token」，键缺席 = 未上报）。本执行器**两处缺席**
# 的裁定（同上方 deployedApps/installedPackages 的 fail-honest 同款）：
# ① 载荷缺键——auth.py 现无 /token 409 识别（缺口登记见 auth.py 头注），
#   没有 409 观测就没有可上报的冲突态；中台对「键缺席」按 v7 语义完全不动
#   活性判定（protocol.json v8 条目明示），本执行器心跳行为与引入前逐字节
#   一致。后续批补齐时：auth.py 记录 409 态（写方 409 置位 / 成功清除）+
#   scheduler._heartbeat_payload 加 `registrationConflict: _conflict_active()`，
#   蓝本 node 侧 heartbeat-state.ts + middleware/auth.ts。
# ② 同一次 bump 合并登记 protocol.json 顶层 params 键名运行时语义段——
#   本侧对等实现 routers/execute.py `_is_injectable_param_key`（注入循环
#   skip+warn，admin/node 同款常量互指），已随本批落地。
#
# S4-C4（2026-11-01，沙箱姿态在控制面可见）：8 → 9。heartbeat 新增**可选**键
# `taskSandbox: '' | 'bwrap'`——本机的任务沙箱姿态（事实源 = 本文件的
# `settings.task_sandbox`，即环境变量 TASK_SANDBOX；执行路径只认 'bwrap'，
# 其余取值一律直跑，sandbox.py 的 build_sandbox_command 是唯一消费点）。
#
# 与 v8 的 `registrationConflict` 不同，本键在本侧**恒发送**（含空串）：沙箱
# 姿态是**本机配置的直接回显**，不需要任何「观测」能力——本侧有
# `settings.task_sandbox` 这个真值（pydantic 校验器只放行 '' 与 'bwrap'，
# 其它取值启动即失败），故没有理由把它报成「未上报」。
#
# bump 的目的与 v2~v8 同款（protocol.json evolutionRules 第 1 条）：让中台能
# 区分「v9 执行器**已上报**沙箱姿态（'' = 直跑 / 'bwrap' = 沙箱）」与「旧执行
# 器**未上报**（不知道）」——这正是本项的核心：**缺席 ≠ 直跑**。没有这道区
# 分，「默认关沙箱」到底是运维的显式取舍还是疏忽在控制面上不可区分，安全评
# 审只能 SSH 上机看环境变量。方向同为**执行器→中台**（中台从不下发），
# PROTOCOL_CONTROL_PLANE_MIN 仍为 2、supportedMinProtocolVersion 仍为 1，
# 不改变任何既有分支。与 node 侧 config.ts PROTOCOL_VERSION 必须同值（强一致
# 性闸 = admin-api protocol-version-consistency.spec.ts）。
PROTOCOL_VERSION = 9

