"""静态 token 选取优先级：python ↔ node **有效**顺序的可执行对等判据。

## 为什么需要这个文件（也是对「把两个 env 提前」修法的反证）

任务书曾提出：python 现状 `env SHARED → settings SHARED → env SECRET →
settings SECRET`，node 现状 `env SHARED → env SECRET → config.token`，故
「两端同时配置了不同值的 SHARED/SECRET 时会选不同 token」。逐行核对 node
真实实现后，**该漂移不存在**：

* `apps/executor-node/src/main.ts:8-10` 启动时 `dotenv.config()` 把 `.env`
  合并进 `process.env`（dotenv 默认**不覆盖**同名真 env）；
* `apps/executor-node/src/middleware/auth.ts:76-82` 的 `readStaticToken()`
  先读 `process.env.EXECUTOR_SHARED_TOKEN` 再读 `process.env.EXECUTOR_SECRET`，
  最后才回退 `config.token`；而 `config.ts:491` 的 `config.token` 又只是
  `env SHARED || env SECRET || --token`（前两项与 env 分支重复，唯一新增是
  `--token` CLI 兜底）⇒ node 的**有效**顺序是：
  `(env 或 .env) SHARED → (env 或 .env) SECRET → --token`。

* python `_get_static_token()` 的 `env SHARED → settings SHARED → env SECRET
  → settings SECRET` 与之等价（pydantic-settings 的 env 源对**每个字段**优先
  于 dotenv 源 ⇒ `settings SHARED` = env SHARED 或 .env SHARED）。

实测（2026-12-06，ts-node 真跑 node `readStaticToken()`）：
`EXECUTOR_SECRET=env-secret` + `.env` 里 `EXECUTOR_SHARED_TOKEN=dotenv-shared`
⇒ node 选 `dotenv-shared`；python 同场景也选 `dotenv-shared`。若按任务书把
python 改成「env SHARED → env SECRET → settings SHARED → settings SECRET」，
同场景会选 `env-secret` ⇒ **反而制造**跨端 401。

所以本文件钉住的是**当前实现**，并以 node 源码静态 oracle 守住「dotenv 合并
`.env` + env 两键先于 `config.token`」这个前提；node 侧若改掉 dotenv 加载或
读取顺序，静态守卫会转红，要求重新推导两端优先级。
"""
import pathlib

import pytest

import auth as auth_module
from config import settings

_REPO_ROOT = pathlib.Path(__file__).resolve().parents[3]
_NODE_MAIN = _REPO_ROOT / 'apps' / 'executor-node' / 'src' / 'main.ts'
_NODE_AUTH = _REPO_ROOT / 'apps' / 'executor-node' / 'src' / 'middleware' / 'auth.ts'
_NODE_CONFIG = _REPO_ROOT / 'apps' / 'executor-node' / 'src' / 'config.ts'


@pytest.fixture()
def static_sources(monkeypatch):
    """清空真 env 与 settings(.env) 四条来源，各用例按需注入。"""
    monkeypatch.delenv('EXECUTOR_SHARED_TOKEN', raising=False)
    monkeypatch.delenv('EXECUTOR_SECRET', raising=False)
    monkeypatch.setattr(settings, 'executor_shared_token', '')
    monkeypatch.setattr(settings, 'executor_secret', '')


def test_env_shared_beats_env_secret(static_sources, monkeypatch):
    """真 env 同时配 SHARED/SECRET 且值不同 ⇒ 选 SHARED（两端一致）。"""
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'shared-value')
    monkeypatch.setenv('EXECUTOR_SECRET', 'secret-value')
    assert auth_module._get_static_token() == 'shared-value'


def test_dotenv_shared_beats_env_secret(static_sources, monkeypatch):
    """`.env`(settings) SHARED + 真 env SECRET ⇒ 选 SHARED —— 与 node 同结论。

    这是对「env 两键整体优先于 settings」修法的**反证**：node 的 dotenv 把
    `.env` 合并进 `process.env`，`readStaticToken()` 先看到 SHARED；把 python
    改成 env SECRET 优先会与 node 选出不同值。
    """
    monkeypatch.setenv('EXECUTOR_SECRET', 'env-secret')
    monkeypatch.setattr(settings, 'executor_shared_token', 'dotenv-shared')
    assert auth_module._get_static_token() == 'dotenv-shared'


def test_env_secret_used_when_no_shared_configured(static_sources, monkeypatch):
    """只有真 env SECRET（无任何 SHARED）⇒ 选 SECRET。"""
    monkeypatch.setenv('EXECUTOR_SECRET', 'env-secret')
    assert auth_module._get_static_token() == 'env-secret'


def test_env_shared_beats_settings_shared(static_sources, monkeypatch):
    """同名来源真 env > settings(.env)（round-16 的既有语义不变）。"""
    monkeypatch.setenv('EXECUTOR_SHARED_TOKEN', 'env-shared')
    monkeypatch.setattr(settings, 'executor_shared_token', 'dotenv-shared')
    assert auth_module._get_static_token() == 'env-shared'


def test_env_secret_beats_settings_secret(static_sources, monkeypatch):
    """只有 SECRET 键时，同名来源仍是真 env > settings(.env)。"""
    monkeypatch.setenv('EXECUTOR_SECRET', 'env-secret')
    monkeypatch.setattr(settings, 'executor_secret', 'dotenv-secret')
    assert auth_module._get_static_token() == 'env-secret'


def test_settings_shared_used_when_no_env(static_sources, monkeypatch):
    """裸机只配 `.env`（settings SHARED）⇒ 选 SHARED（round-16 修复的回归钉）。"""
    monkeypatch.setattr(settings, 'executor_shared_token', 'dotenv-shared')
    assert auth_module._get_static_token() == 'dotenv-shared'


def test_settings_secret_fallback(static_sources, monkeypatch):
    """`.env` 只配 SECRET ⇒ 选 settings SECRET。"""
    monkeypatch.setattr(settings, 'executor_secret', 'dotenv-secret')
    assert auth_module._get_static_token() == 'dotenv-secret'


def test_nothing_configured_returns_empty(static_sources):
    assert auth_module._get_static_token() == ''


# ---------------------------------------------------------------------------
# node 侧静态 oracle：上面的「有效顺序」前提一旦被 node 改掉就转红
# ---------------------------------------------------------------------------


def test_node_still_merges_dotenv_into_process_env():
    """前提 ①：node 启动时确实把 `.env` 合并进 process.env（main.ts）。"""
    source = _NODE_MAIN.read_text(encoding='utf-8')
    assert 'dotenv.config(' in source, (
        'executor-node main.ts 不再调用 dotenv.config —— python 的 settings(.env) '
        '与 node 的 process.env 不再等价，本文件的优先级对等结论需要重新推导'
    )
    assert "'.env'" in source or '".env"' in source


def test_node_read_static_token_reads_env_shared_then_secret_before_config():
    """前提 ②：readStaticToken 先 env SHARED → env SECRET，最后才 config.token。"""
    source = _NODE_AUTH.read_text(encoding='utf-8')
    marker = 'export function readStaticToken'
    assert marker in source, 'executor-node auth.ts 的 readStaticToken 不见了'
    body = source.split(marker, 1)[1].split('\n}', 1)[0]
    shared_pos = body.find('process.env.EXECUTOR_SHARED_TOKEN')
    secret_pos = body.find('process.env.EXECUTOR_SECRET')
    config_pos = body.find('config.token')
    assert -1 not in (shared_pos, secret_pos, config_pos), (
        'readStaticToken 的实现形状变了 —— 需要重新核对两端有效优先级'
    )
    assert shared_pos < secret_pos < config_pos, (
        'readStaticToken 的 env/config 读取顺序变了 —— 需要重新核对两端有效优先级'
    )


def test_node_config_token_fallback_only_adds_cli_token():
    """前提 ③：config.token = env SHARED || env SECRET || --token（唯一增量是 CLI）。"""
    source = _NODE_CONFIG.read_text(encoding='utf-8')
    token_line = next(
        (line for line in source.splitlines() if line.strip().startswith('token:')),
        None,
    )
    assert token_line is not None, 'executor-node config.ts 的 token 字段不见了'
    assert 'process.env.EXECUTOR_SHARED_TOKEN' in token_line
    assert 'process.env.EXECUTOR_SECRET' in token_line
    assert '--token' in token_line, (
        'config.token 的兜底形状变了（不再是 --token）—— 本文件的等价推导需要复核'
    )
