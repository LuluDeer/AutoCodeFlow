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

判据自证（反证）：把任意一侧的值改回旧值 ⇒ 本文件的对应用例红。
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

_APP_DIR = Path(__file__).resolve().parents[1]
_REPO_ROOT = _APP_DIR.parents[1]
_NODE_ROOT = _REPO_ROOT / 'apps' / 'executor-node'

#: admin 的请求死线（`apps/admin-api/src/config/configuration.ts` 的默认值）。
#: 客户端上传超时必须**严格大于**它，见下方用例。
_ADMIN_REQUEST_TIMEOUT_MS = 30_000


def _read_node_constant(rel: str, name: str) -> float:
    """读 executor-node 源码里的 `const NAME = <数值表达式>;`（只读，不执行）。

    与 `test_constant_budget_ledger.py::_node_const` 同款手法——`env-whitelist.spec.ts`
    读 python 源码、本仓读 node 源码，是既有先例，不是新发明。
    """
    source = (_NODE_ROOT / rel).read_text(encoding='utf-8')
    match = re.search(rf'(?:export\s+)?const\s+{re.escape(name)}\s*=\s*([^;]+);', source)
    assert match, f'{rel} 里找不到 node 常量 {name}'
    expr = match.group(1).replace('_', '').strip()
    assert re.fullmatch(r'[0-9.]+', expr), f'{rel} 的 {name} 不是数值字面量：{match.group(1)!r}'
    return float(expr)


def test_artifact_upload_timeout_matches_node() -> None:
    """产物上传超时：两端打同一个 PUT /executions/:id/artifacts/:name，必须同值。

    R14 定夺依据：两端是**同一后端接口**（admin `artifacts.controller.ts` 的
    `upload`）、同一个 100MB `MAX_ARTIFACT_SIZE`、同一个 20 件上限、同一套
    3 次尝试 / 10s 重试预算。不存在「python 传更小的产物」或「走另一个
    endpoint」这类可解释差异 ⇒ 旧值 30 vs 60 是遗留漂移，不是设计。
    """
    import artifacts

    node_ms = _read_node_constant('src/artifacts.ts', 'ARTIFACT_UPLOAD_TIMEOUT_MS')
    assert artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS * 1000 == node_ms


def test_artifact_upload_timeout_exceeds_admin_request_deadline() -> None:
    """上传超时必须**严格大于** admin 的请求死线，否则两侧同刻到期。

    admin 的 `TimeoutInterceptor` 覆盖整个 handler（**含** multer 解析），默认
    `REQUEST_TIMEOUT_MS=30000`。本机实测（慢速 PUT 到 `/api/executions/:id/artifacts/:name`）：
    服务端在 **30.01s** 回 HTTP 408「Request timed out」。旧值 30.0 与该死线
    **相等**——服务端正要写 201/408 的那一刻客户端先 abort，把「本可成功」的
    上传变成丢产物。60s 让服务端始终先裁决。
    """
    import artifacts

    timeout_ms = artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS * 1000
    assert timeout_ms > _ADMIN_REQUEST_TIMEOUT_MS
    # 上界：它决定 admin 不可达时单个产物占槽多久，且必须在终态回调之前完成。
    assert timeout_ms <= _ADMIN_REQUEST_TIMEOUT_MS * 4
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
    ('src/callback.ts', 'CALLBACK_REPLAY_BACKOFF_BASE_MS'),
])
def test_node_constant_is_still_present_and_numeric(rel: str, name: str) -> None:
    """哨兵：node 侧常量被删/改名/改成表达式时，上面几条会以晦涩方式失败。

    单独一条用例给出可读的失败信息（「找不到常量」而不是「值不相等」）。
    """
    assert _read_node_constant(rel, name) > 0
