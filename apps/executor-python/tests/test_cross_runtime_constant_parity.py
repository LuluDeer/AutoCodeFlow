"""R14/task-53：**跨端常量一致性**守卫（python 侧）。

## 为什么要单独一个文件

R13 的常量预算普查发现三对常量在 python / node 之间**值不同**：
`ARTIFACT_UPLOAD_TIMEOUT_SECONDS`（30s vs 60s）、`CONFIG_RETRY_THROTTLE_MS`
（60s vs 30s）、`CALLBACK_REPLAY_BACKOFF_BASE_SECONDS`（1s vs 5s）。R13 按
「当前真实值」钉住并注明「见残余风险」，但没定夺谁对。

R14 逐处追调用链 + 实测后端死线后的结论是**三处语义等价**（同一后端接口、
同一套预算/上限），差异属遗留漂移 ⇒ 全部统一。统一之后要防的是**再次漂移**：
有人只改一侧，另一侧静默保留旧值，同一个任务在两种执行器上表现不同。

单侧断言（`assert CONST == 60.0`）防不住这个——改 node 不会让 python 套件红。
所以这里**直接读 node 源码文本**与本地常量逐字比对，反向由
`apps/executor-node/src/cross-runtime-constants.spec.ts` 承担（读本仓 python
源码）。两侧各有一道闸 ⇒ 改任意一侧都会在那一侧红。

## R16/task-63：双向闸 → 三方闸

R15 在 admin-api 加了 `ARTIFACT_UPLOAD_TIMEOUT_MS = 60_000` 的**镜像常量**
（`apps/admin-api/src/common/utils/artifact-upload-timeout-contract.util.ts`），
并用它做启动期 fail-fast 阈值。于是这个数有**三个持有者**：node 60s、python
60s、admin 60000ms。R14 的双向闸只覆盖 node↔python ⇒ 改执行器而忘了改 admin
时，admin 的阈值会静默过期。本文件现在**同时读 admin 源码文本**，断言
python === node === admin；反向由 node 的 `cross-runtime-constants.spec.ts`
承担（它同样读 admin）。

## CI 可读性（核对过 `.github/workflows/ci.yml`）

`executor-python-test` 的 `actions/checkout` 在**仓库根全量 checkout**（无
`path:` / `sparse-checkout` / 子目录），`working-directory: apps/executor-python`
只作用于后续命令；`_REPO_ROOT = _APP_DIR.parents[1]` 在 CI 的
`apps/executor-python/tests/` 下仍指向仓库根 ⇒ 跨 app 读文本成立。

判据自证（反证）：把任意一侧的值改掉 ⇒ 本文件的对应用例红（R16/task-63
对 node / python / admin 三方各做了一次真跑，记录见交付说明）。
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

_APP_DIR = Path(__file__).resolve().parents[1]
_REPO_ROOT = _APP_DIR.parents[1]
_NODE_ROOT = _REPO_ROOT / 'apps' / 'executor-node'

#: admin 侧契约源文件（只读；R16/task-63 的三方闸读它们，绝不改）。
_ADMIN_UPLOAD_TIMEOUT_UTIL = (
    'apps/admin-api/src/common/utils/artifact-upload-timeout-contract.util.ts'
)
_ADMIN_ARTIFACT_CONSTANTS = 'apps/admin-api/src/modules/artifacts/artifacts.constants.ts'
_ADMIN_CALLBACK_DTO = 'apps/admin-api/src/modules/task/dto/execution-callback.dto.ts'
_ADMIN_CALLBACK_CONTROLLER = 'apps/admin-api/src/modules/task/execution-callback.controller.ts'
# R18/task-71：R17 的 pull 等待窗口契约源（admin 只读）。
_ADMIN_PULL_WAIT_UTIL = (
    'apps/admin-api/src/common/utils/executor-pull-wait-contract.util.ts'
)
# R18/task-74：实时日志单行上限的唯一事实源 + DTO 使用点（admin 只读）。
_ADMIN_NUMERIC_CONTRACT_UTIL = (
    'apps/admin-api/src/common/utils/executor-numeric-contract.util.ts'
)
_ADMIN_APPEND_LOG_DTO = (
    'apps/admin-api/src/modules/task/dto/append-log-chunk.dto.ts'
)


def _parse_numeric_expr(raw: str, label: str) -> float:
    """只解析不执行：数字字面量或 `a * b * c` 纯乘法表达式。"""
    expr = raw.replace('_', '').strip()
    factors = [part.strip() for part in expr.split('*')]
    assert all(re.fullmatch(r'\d+(\.\d+)?', factor) for factor in factors), (
        f'{label} 不是可解析的数值字面量：{raw!r}'
    )
    value = 1.0
    for factor in factors:
        value *= float(factor)
    return value


def _read_ts_constant(rel: str, name: str) -> float:
    """读 TS 源码里的 `const NAME = <数值表达式>;`（repo 相对路径，只读不执行）。

    与 `env-whitelist.spec.ts` 读 python 源码、`test_constant_budget_ledger.py`
    的 `_node_const` 同款手法——解析正则取值，绝不 import / eval。
    """
    source = (_REPO_ROOT / rel).read_text(encoding='utf-8')
    match = re.search(
        rf'(?:export\s+)?(?:const|let)\s+{re.escape(name)}\s*=\s*([^;\n]+);',
        source,
    )
    assert match, f'{rel} 里找不到 TS 常量 {name}'
    return _parse_numeric_expr(match.group(1), f'{rel}::{name}')


def _read_node_constant(rel: str, name: str) -> float:
    """读 executor-node 源码里的常量（兼容 R14 既有调用点）。"""
    return _read_ts_constant(f'apps/executor-node/{rel}', name)


def _read_admin_constant(rel: str, name: str) -> float:
    """读 admin-api 源码里的常量——admin 是只读 app，只做文本解析。"""
    return _read_ts_constant(rel, name)


def _read_admin_callback_batch_limit() -> int:
    """admin 回调控制器的硬拒线：源码形态 `if (callbacks.length > 100)`。"""
    source = (_REPO_ROOT / _ADMIN_CALLBACK_CONTROLLER).read_text(encoding='utf-8')
    match = re.search(r'callbacks\.length\s*>\s*(\d+)', source)
    assert match, (
        f'{_ADMIN_CALLBACK_CONTROLLER} 里找不到回调批大小硬拒线（callbacks.length > N）'
    )
    return int(match.group(1))


def test_artifact_upload_timeout_matches_node_and_admin() -> None:
    """产物上传超时：python === node === admin，三方必须同值。

    R14 定夺依据：两端是**同一后端接口**（admin `artifacts.controller.ts` 的
    `upload`）、同一个 100MB `MAX_ARTIFACT_SIZE`、同一个 20 件上限、同一套
    3 次尝试 / 10s 重试预算。不存在「python 传更小的产物」或「走另一个
    endpoint」这类可解释差异 ⇒ 旧值 30 vs 60 是遗留漂移，不是设计。

    R16/task-63：admin 的 `ARTIFACT_UPLOAD_TIMEOUT_MS` 是 R15 加的镜像阈值
    （启动期 fail-fast 要求 `REQUEST_TIMEOUT_MS` 严格小于它），必须与执行器
    两侧同值——否则执行器单改后 admin 的阈值静默过期，R14 的竞态会以镜像
    形态复现。
    """
    import artifacts

    node_ms = _read_node_constant('src/artifacts.ts', 'ARTIFACT_UPLOAD_TIMEOUT_MS')
    admin_ms = _read_admin_constant(
        _ADMIN_UPLOAD_TIMEOUT_UTIL, 'ARTIFACT_UPLOAD_TIMEOUT_MS'
    )
    assert artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS * 1000 == node_ms == admin_ms


def test_artifact_upload_timeout_exceeds_admin_request_deadline() -> None:
    """上传超时必须**严格大于** admin 的请求死线，否则两侧同刻到期。

    admin 的 `TimeoutInterceptor` 覆盖整个 handler（**含** multer 解析），默认
    `REQUEST_TIMEOUT_MS=30000`。本机实测（慢速 PUT 到 `/api/executions/:id/artifacts/:name`）：
    服务端在 **30.01s** 回 HTTP 408「Request timed out」。旧值 30.0 与该死线
    **相等**——服务端正要写 201/408 的那一刻客户端先 abort，把「本可成功」的
    上传变成丢产物。60s 让服务端始终先裁决。

    R16/task-63：默认死线从 admin 源码读取（此前本文件手抄 30_000），admin
    调整默认值也会被这条关系断言看到。
    """
    import artifacts

    admin_default_ms = _read_admin_constant(
        _ADMIN_UPLOAD_TIMEOUT_UTIL, 'DEFAULT_REQUEST_TIMEOUT_MS'
    )
    timeout_ms = artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS * 1000
    assert timeout_ms > admin_default_ms
    # 上界：它决定 admin 不可达时单个产物占槽多久，且必须在终态回调之前完成。
    assert timeout_ms <= admin_default_ms * 4
    # 重试预算不含首请求（首请求拿完整超时），二者是两段独立预算。
    assert artifacts.ARTIFACT_RETRY_BUDGET_SECONDS * 1000 < timeout_ms


def test_config_retry_throttle_matches_node() -> None:
    """配置拉取节流：同一对端点 + 同一触发条件 ⇒ 冷却窗必须同值。

    R14 定夺依据：两端都是「configVersion 指纹不一致 ⇒ GET /executors/config
    ⇒ 回环本地 POST /config/reload」，失败保留旧版本号下一轮再试。python 侧
    还是**后台任务**（不阻塞长轮询），单次尝试比 node 的内联 await 更便宜——
    没有任何结构性理由让窗口比 node 长一倍；旧值只把配置生效推迟一倍。
    """
    import config_pull

    node_ms = _read_node_constant('src/pull.ts', 'CONFIG_RETRY_THROTTLE_MS')
    assert config_pull.CONFIG_RETRY_THROTTLE_MS == node_ms


def test_pull_request_deadline_matches_node_watchdog_and_r17_window() -> None:
    """R18/task-71：python 的外层总 deadline 与 node 停摆看门狗同值，且同落 R17 区间。

    为什么需要这条：R17/task-67 只钉了**单次请求超时**（node 40s / python
    per-op 35s）落在区间内，但 python 的 httpx per-operation 语义允许
    「connect 35s + read 35s」串行叠加（最坏 70s），而 node 另有
    `PULL_STALL_TIMEOUT_MS=45s` 的总截止线。R18 给 python 补上
    `PULL_REQUEST_DEADLINE_SECONDS` 后，两侧**总截止线**必须一致——否则同一个
    慢连接在两种执行器上表现不同（一侧 45s 放弃、另一侧拖到 55s+）。

    R17 的关系式（不是相等）：
        下界 = min(客户端 waitMs, admin 默认 hold, 硬帽) + 轮询粒度 + 网络余量
             = 25s + 0.5s + 2s = 27.5s
        上界 = min(实际 hold × 2, 硬帽) = min(50s, 55s) = 50s
    """
    import scheduler

    node_ms = _read_node_constant('src/pull.ts', 'PULL_STALL_TIMEOUT_MS')
    default_hold_ms = _read_admin_constant(
        _ADMIN_PULL_WAIT_UTIL, 'EXECUTOR_PULL_WAIT_DEFAULT_MS'
    )
    hard_cap_ms = _read_admin_constant(
        _ADMIN_PULL_WAIT_UTIL, 'EXECUTOR_PULL_WAIT_HARD_CAP_MS'
    )
    poll_ms = _read_admin_constant(
        _ADMIN_PULL_WAIT_UTIL, 'EXECUTOR_PULL_POLL_INTERVAL_MS'
    )

    python_ms = scheduler.PULL_REQUEST_DEADLINE_SECONDS * 1000
    # 两侧的「总截止线」必须同值：都是整轮 pull 的硬上限。
    assert python_ms == node_ms == 45_000

    # R17 的区间关系：客户端请求 waitMs 固定 25s（两端源码均如此）。
    client_wait_ms = 25_000
    server_max_hold_ms = min(client_wait_ms, default_hold_ms, hard_cap_ms)
    lower_exclusive = server_max_hold_ms + poll_ms + 2_000  # 网络余量 2s
    upper_inclusive = min(server_max_hold_ms * 2, hard_cap_ms)
    assert lower_exclusive == 27_500
    assert upper_inclusive == 50_000
    assert lower_exclusive < python_ms <= upper_inclusive
    assert lower_exclusive < node_ms <= upper_inclusive


def test_callback_replay_backoff_base_matches_node() -> None:
    """回调重放退避基准：同一 POST /executions/callback、同一 150 轮/600s 预算。

    R14 定夺依据：node 在 E-05 里已把「固定 1s 间隔」改成 base 5s 指数退避
    （1s 被判定为对 down admin 的无效猛打）；python 侧仍是 1s，且其注释
    「Base 1s matches node's fresh-failure cadence」在 E-05 之后已过期。
    两端重放的是同一个端点、同一套预算 ⇒ 语义等价，1s 只会持续顶住恢复中的
    admin 回调桶（60/min/执行器）。
    """
    from routers import execute as execute_module

    node_ms = _read_node_constant('src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_BASE_MS')
    assert execute_module.CALLBACK_REPLAY_BACKOFF_BASE_SECONDS * 1000 == node_ms
    # base 必须 ≤ cap，否则第一轮就被 cap 截断，指数退避形同虚设。
    assert (execute_module.CALLBACK_REPLAY_BACKOFF_BASE_SECONDS
            <= execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS)


def test_callback_replay_budget_derivation_still_holds() -> None:
    """150 轮 / cap 600s / base 5s ⇒ ≈24h 时长预算（两端同一推导）。

    这条把「base 改动会改变时长预算」这件事钉住：只改 base 不改注释/轮数时，
    这里先红，而不是等有人发现 admin 滚动升级窗口没被覆盖。
    """
    from routers import execute as execute_module

    node_retries = _read_node_constant('src/callback.ts', 'CALLBACK_FILE_MAX_RETRIES')
    node_max_ms = _read_node_constant('src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_MAX_MS')

    assert execute_module.CALLBACK_FILE_MAX_RETRIES == node_retries
    assert execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS * 1000 == node_max_ms

    budget_seconds = sum(
        min(execute_module.CALLBACK_REPLAY_BACKOFF_BASE_SECONDS * (2 ** k),
            execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS)
        for k in range(execute_module.CALLBACK_FILE_MAX_RETRIES)
    )
    assert 23.0 * 3600 <= budget_seconds <= 25.0 * 3600


@pytest.mark.parametrize('rel,name', [
    ('src/artifacts.ts', 'ARTIFACT_UPLOAD_TIMEOUT_MS'),
    ('src/pull.ts', 'CONFIG_RETRY_THROTTLE_MS'),
    ('src/pull.ts', 'PULL_STALL_TIMEOUT_MS'),
    ('src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_BASE_MS'),
])
def test_node_constant_is_still_present_and_numeric(rel: str, name: str) -> None:
    """哨兵：node 侧常量被删/改名/改成表达式时，上面几条会以晦涩方式失败。

    单独一条用例给出可读的失败信息（「找不到常量」而不是「值不相等」）。
    """
    assert _read_node_constant(rel, name) > 0


def test_admin_hard_caps_match_executors() -> None:
    """R16/task-63：admin 硬校验数值契约——三方同值（只收会致错的常量）。

    漂移后果不是「慢一点」而是「整批 400 / 静默丢产物」：
      · `MAX_ARTIFACT_SIZE`：执行器本地先跳过 >100MB，admin PUT 也拒绝；
        任一侧收紧都会让本可成功的大产物被静默丢弃（清单 best-effort）。
      · `MAX_ARTIFACT_COUNT`：回调 DTO `@ArrayMaxSize(20)`，超过则**整条回调**
        400，同批其它执行的终态一起陪葬。
      · `CALLBACK_RESULT_MAX_BYTES`：admin `IsBoundedJsonObjectConstraint` 校验
        4096B，超限整批 400；node/python 都做了同值预钳。
      · `CALLBACK_BATCH_SIZE`：admin 控制器对 `callbacks.length > 100` 直接 400；
        两端都按 100 切片，改大即整批丢失。
    只钉这 4 个「改大改小会改变判定结果」的镜像；纯调优量仍由
    `constant_budget_ledger.py` 管，不给每个常量都写一条。
    """
    import artifacts
    from routers import execute as execute_module

    cases = [
        # (label, node_rel, node_name, python_value, admin_rel, admin_name)
        ('单产物字节上限 MAX_ARTIFACT_SIZE',
         'src/artifacts.ts', 'MAX_ARTIFACT_SIZE',
         artifacts.MAX_ARTIFACT_SIZE,
         _ADMIN_ARTIFACT_CONSTANTS, 'MAX_ARTIFACT_SIZE_BYTES'),
        ('单执行产物件数 MAX_ARTIFACT_COUNT',
         'src/artifacts.ts', 'MAX_ARTIFACT_COUNT',
         artifacts.MAX_ARTIFACT_COUNT,
         _ADMIN_ARTIFACT_CONSTANTS, 'MAX_ARTIFACT_COUNT'),
        ('回调 result 字节上限 CALLBACK_RESULT_MAX_BYTES',
         'src/routes/execute-interpreter.ts', 'CALLBACK_RESULT_MAX_BYTES',
         execute_module.CALLBACK_RESULT_MAX_BYTES,
         _ADMIN_CALLBACK_DTO, 'CALLBACK_RESULT_MAX_BYTES'),
    ]
    for label, node_rel, node_name, python_value, admin_rel, admin_name in cases:
        node_value = _read_node_constant(node_rel, node_name)
        admin_value = _read_admin_constant(admin_rel, admin_name)
        assert node_value == python_value == admin_value, (
            f'{label} 三方漂移：node={node_value} python={python_value} '
            f'admin={admin_value}'
        )

    # 批大小在 admin 侧不是具名常量，而是控制器里的硬拒分支 `> 100`。
    node_batch = _read_node_constant('src/callback.ts', 'CALLBACK_BATCH_SIZE')
    admin_batch = _read_admin_callback_batch_limit()
    assert node_batch == execute_module.CALLBACK_LIVE_BATCH_SIZE == admin_batch, (
        '回调批大小三方漂移：'
        f'node={node_batch} python={execute_module.CALLBACK_LIVE_BATCH_SIZE} '
        f'admin={admin_batch}'
    )


def test_dead_letter_ttl_max_days_matches_node_and_admin() -> None:
    """R19/task-79：死信 TTL 上限——python === node === admin（读源码文本）。

    背景：admin 的 `terminal-states` 只回查 30 天（`TERMINAL_STATES_MAX_LOOKBACK_MS`
    由 `DEAD_LETTER_TTL_MAX_DAYS` 派生），而死信文件由执行器的磁盘 TTL 清扫。
    这个数有**三个持有者**：admin（契约事实源 + `clampDeadLetterTtlDays` 规格）、
    node（`LOG_RETENTION_DAYS` 的钳位）、python（`DISK_CLEANUP_TTL_DAYS` 的钳位）。
    只改一侧 ⇒ 另一种执行器上的死信会活过查询窗口、永远对不上账，而该侧的
    单测仍全绿。所以这里直接读两侧源码文本逐字比对（R16/R18 同款三方闸）。

    附带钉住两条**同源关系**（不是重复断言）：
      * 本端死信对账回看窗 `routers/execute.py::DEAD_LETTER_MAX_LOOKBACK_SECONDS`
        必须同样等于 30 天——否则「本端扫描窗」与「admin 查询窗」错位，同一个
        账目问题换个形态复现；
      * 本端 `disk_cleanup_ttl_days` 的**字段默认值**必须 ≤ 该上限（默认值本身
        不得踩线；>30 的 env 由 validator 钳制，见 test_disk_cleanup_ttl_clamp.py）。
    """
    import config
    from routers import execute as execute_module

    admin_days = _read_admin_constant(
        _ADMIN_NUMERIC_CONTRACT_UTIL, 'DEAD_LETTER_TTL_MAX_DAYS'
    )
    node_days = _read_node_constant('src/config.ts', 'DEAD_LETTER_TTL_MAX_DAYS')

    assert config.DEAD_LETTER_TTL_MAX_DAYS == node_days == admin_days == 30, (
        '死信 TTL 上限三方漂移：'
        f'python={config.DEAD_LETTER_TTL_MAX_DAYS} node={node_days} admin={admin_days}'
    )

    # 本端死信对账回看窗必须与 admin 的查询窗同宽（30 天）。
    assert (
        execute_module.DEAD_LETTER_MAX_LOOKBACK_SECONDS
        == config.DEAD_LETTER_TTL_MAX_DAYS * 24 * 3600
    ), (
        'python 死信回看窗与 admin terminal-states 窗口不再同宽：'
        f'{execute_module.DEAD_LETTER_MAX_LOOKBACK_SECONDS}s vs '
        f'{config.DEAD_LETTER_TTL_MAX_DAYS}d'
    )

    # 字段默认值不得踩线（钳制只处理「配出来的」越界值）。
    field_default = config.Settings.model_fields['disk_cleanup_ttl_days'].default
    assert 1 <= field_default <= config.DEAD_LETTER_TTL_MAX_DAYS


def test_realtime_log_line_cap_matches_admin_and_node() -> None:
    """R18/task-74：实时日志单行上限——python === node === admin（读源码文本）。

    admin 的 `AppendLogChunkDto.lines` 用 `@MaxLength(LOG_LINE_MAX_LENGTH)`
    （validator.js `isLength()` 按 Unicode 码点计数）；执行器两侧 pusher 必须用
    同一单位（字符，不是字节）截断。任一端漂移 ⇒ 超长单行让整片推送 400，
    同片最多 99 行正常日志一起丢实时视图。
    """
    import log_stream_pusher

    admin_cap = _read_admin_constant(_ADMIN_NUMERIC_CONTRACT_UTIL, 'LOG_LINE_MAX_LENGTH')
    node_cap = _read_node_constant('src/log-stream-pusher.ts', 'ADMIN_LOG_LINE_MAX_CHARS')
    dto_source = (_REPO_ROOT / _ADMIN_APPEND_LOG_DTO).read_text(encoding='utf-8')
    assert '@MaxLength(LOG_LINE_MAX_LENGTH, { each: true })' in dto_source, (
        'admin AppendLogChunkDto 不再用 LOG_LINE_MAX_LENGTH 逐行约束'
    )
    assert log_stream_pusher.ADMIN_LOG_LINE_MAX_CHARS == node_cap == admin_cap, (
        '实时日志单行上限三方漂移：'
        f'python={log_stream_pusher.ADMIN_LOG_LINE_MAX_CHARS} '
        f'node={node_cap} admin={admin_cap}'
    )
