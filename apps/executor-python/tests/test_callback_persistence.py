"""Tests for E2 (callback persistence + background replay + dead-letter).

CONSISTENCY round port of executor-node callback.ts:

- give-up paths of the bounded retry loop now park the payload under
  <workDir>/callbacks/ instead of losing the execution result
- the payload file carries NO Authorization credential — the dynamic
  per-executor token is replay-time state (node persists the bare request
  payload and posts through admin-client, which signs at send time)
- a background sweep replays persisted files with per-file retry budgets
  (.meta counter), dead-letters exhausted/corrupt/oversized files, and
  refreshes the cached deadLetterCount the heartbeat reports
- shutdown drains the sweep with a bounded wait (stopCallbackThread parity)
"""
import asyncio
import json
import logging
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

import scheduler as sched


class _FakeResponse:
    def __init__(self, status_code):
        self.status_code = status_code


def _patch_callback_env(monkeypatch):
    from routers import execute as execute_module
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'tok')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'pub:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))


class _DownClient:
    """Always-503 client counting every post."""

    calls = 0

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, json, headers):
        type(self).calls += 1
        return _FakeResponse(503)


# ---------------------------------------------------------------------------
# Failure -> persisted file
# ---------------------------------------------------------------------------

def test_run_and_callback_gives_up_persists_payload(monkeypatch, tmp_path):
    """Retry exhaustion must leave the payload on disk (not lost), with no
    Authorization/token material inside the file."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_BASE_DELAY_SECONDS', 0)
    _patch_callback_env(monkeypatch)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-persist', task={'name': 'n'})))

    callback_dir = tmp_path / 'callbacks'
    payloads = list(callback_dir.glob('callback-*.json'))
    assert len(payloads) == 1, 'exactly one payload file must be persisted'
    data = json.loads(payloads[0].read_text(encoding='utf-8'))
    assert data['url'] == 'http://admin.local/api/executions/callback'
    assert isinstance(data['payloads'], list) and len(data['payloads']) == 1
    item = data['payloads'][0]
    assert item['executionId'] == 'exec-persist'
    assert item['status'] == 'success'
    # no credential material anywhere in the persisted file
    assert 'Authorization' not in json.dumps(data)
    assert 'tok' not in json.dumps(data)
    # companion retry counter exists and starts at 0
    meta = json.loads((payloads[0].with_name(payloads[0].name + '.meta')).read_text())
    assert meta['retries'] == 0


def test_permanent_4xx_rejection_persists_payload(monkeypatch, tmp_path):
    """E2: terminal 4xx rejections lose the result unless persisted — the
    payload must land in callbacks/ so replay can re-confirm or dead-letter."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    calls = []

    class _RejectingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            calls.append(url)
            return _FakeResponse(422)

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _RejectingClient)
    _patch_callback_env(monkeypatch)

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 5}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-422-persist', task={'name': 'n'})))

    assert len(calls) == 1  # still no retry storm on terminal 4xx
    persisted = list((tmp_path / 'callbacks').glob('callback-*.json'))
    assert len(persisted) == 1


def test_persist_failure_does_not_crash_caller(monkeypatch, tmp_path):
    """If even persistence fails (unwritable dir) the give-up path must not
    raise out of _send_callback_with_retry."""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': '', 'exitCode': 0, 'durationMs': 5}

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_BASE_DELAY_SECONDS', 0)
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)

    def boom(payload, url):
        raise OSError('disk full')

    monkeypatch.setattr(execute_module, '_persist_failed_callback', boom)
    # must complete without raising
    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(executionId='exec-persist-boom', task={'name': 'n'})))


# ---------------------------------------------------------------------------
# Replay: success / retry budget / dead-letter
# ---------------------------------------------------------------------------

def test_retry_persisted_callbacks_replays_and_removes(monkeypatch, tmp_path):
    """A persisted file whose replay succeeds is removed together with its
    .meta; the dead-letter count stays zero."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)

    posted = []

    class _OkClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted.append((url, json, dict(headers)))
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _OkClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-replay', 'status': 'success'}, 'http://admin.local/api/executions/callback')
    assert payload_file is not None

    delivered = asyncio.run(execute_module.retry_persisted_callbacks())

    assert delivered == 1
    assert not payload_file.exists()
    assert not payload_file.with_name(payload_file.name + '.meta').exists()
    url, batch, headers = posted[0]
    assert url == 'http://admin.local/api/executions/callback'
    assert batch == [{'executionId': 'exec-replay', 'status': 'success'}]
    # replay re-signs with the current token (here the settings fallback)
    assert headers['Authorization'] == 'Bearer tok'
    assert execute_module.get_dead_letter_count() == 0


def test_redirect_response_is_not_treated_as_delivered_on_replay(monkeypatch, tmp_path):
    """CALLBACK-3XX（本轮审计）：httpx 默认 follow_redirects=False，3xx 会原样返回。

    旧判据是 `status_code < 400`，于是 301/302 被当成「已投递」→ replay 随即
    删掉持久化文件，而载荷其实从未到达 admin（重定向目标是网关中转页）。
    正确判据是 200<=sc<300（同文件族 auth.py:195 / main.py:233 / artifacts.py 均如此）。
    这里断言：3xx 必须算失败，文件必须保留下来等待下次重放。
    """
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)

    class _RedirectClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(302)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _RedirectClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-302', 'status': 'success'},
        'http://admin.local/api/executions/callback',
    )
    assert payload_file is not None

    delivered = asyncio.run(execute_module.retry_persisted_callbacks())

    assert delivered == 0, '3xx 不得计为已投递'
    assert payload_file.exists(), '3xx 时持久化文件必须保留以便下次重放'


def test_204_is_treated_as_delivered_on_replay(monkeypatch, tmp_path):
    """2xx（含 204）才是投递成功——防止把判据写窄成「必须 200」。"""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)

    class _NoContentClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(204)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _NoContentClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-204', 'status': 'success'},
        'http://admin.local/api/executions/callback',
    )
    assert payload_file is not None

    delivered = asyncio.run(execute_module.retry_persisted_callbacks())

    assert delivered == 1
    assert not payload_file.exists()


def test_retry_replays_with_current_token_not_persisted_one(monkeypatch, tmp_path):
    """The file holds no credential; replay signs with the token valid at
    replay time (node posts through admin-client at send time)."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'get_current_token',
                        AsyncMock(return_value='fresh-dynamic'))

    posted_headers = []

    class _OkClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            posted_headers.append(dict(headers))
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _OkClient)

    execute_module._persist_failed_callback(
        {'executionId': 'exec-resign'}, 'http://admin.local/api/executions/callback')
    asyncio.run(execute_module.retry_persisted_callbacks())

    assert posted_headers[0]['Authorization'] == 'Bearer fresh-dynamic'


def test_retry_failure_increments_meta_and_exhaustion_dead_letters(monkeypatch, tmp_path):
    """Each failed round bumps the .meta counter; reaching
    CALLBACK_FILE_MAX_RETRIES moves the file (not the meta) into
    callbacks/dead-letter/ and stops retrying it."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    # zero the per-file backoff gate: these sweeps run back-to-back
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 0)

    class _DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(503)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-dl'}, 'http://admin.local/api/executions/callback')

    for expected_retries in range(1, execute_module.CALLBACK_FILE_MAX_RETRIES):
        asyncio.run(execute_module.retry_persisted_callbacks())
        meta = json.loads(payload_file.with_name(payload_file.name + '.meta').read_text())
        assert meta['retries'] == expected_retries
        assert payload_file.exists(), 'file must stay in callbacks/ until the budget is spent'

    # final failed round crosses the budget -> dead-letter
    asyncio.run(execute_module.retry_persisted_callbacks())
    dead_letter = tmp_path / 'callbacks' / 'dead-letter'
    # A6: 死信目录里每份 payload 伴一个 .deadletter.json 侧车——glob 要排除它，
    # 否则「积压条数」会被侧车污染（get_dead_letter_count 同理）。
    moved = [p for p in dead_letter.glob('callback-*.json')
             if not p.name.endswith(execute_module.DEAD_LETTER_SIDECAR_SUFFIX)]
    assert len(moved) == 1
    assert json.loads(moved[0].read_text())['payloads'][0]['executionId'] == 'exec-dl'
    # A6: 侧车记下死信原因与毒丸标记——重发预算耗尽不是毒丸，对账可以救回重发。
    sidecar = json.loads(
        (dead_letter / (moved[0].name + execute_module.DEAD_LETTER_SIDECAR_SUFFIX)).read_text())
    assert sidecar['poison'] is False
    assert 'failed retry rounds' in sidecar['reason']
    # no stranded meta either in callbacks/ or dead-letter/
    assert not payload_file.with_name(payload_file.name + '.meta').exists()
    assert list(dead_letter.glob('*.meta')) == []
    assert not payload_file.exists()
    assert execute_module.get_dead_letter_count() == 1
    # a further sweep does not resend dead-lettered payloads
    delivered = asyncio.run(execute_module.retry_persisted_callbacks())
    assert delivered == 0


def test_retry_dead_letters_corrupt_payload(monkeypatch, tmp_path):
    """Unparseable poison files would never succeed — dead-letter instead of
    burning a replay round forever (node SyntaxError branch)."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    callback_dir = tmp_path / 'callbacks'
    callback_dir.mkdir(parents=True)  # sweep must tolerate a dir without dead-letter/
    poison = callback_dir / 'callback-0-0.json'
    poison.write_text('{not json', encoding='utf-8')
    poison.with_name(poison.name + '.meta').write_text('{"retries": 0}')

    asyncio.run(execute_module.retry_persisted_callbacks())

    assert not poison.exists()
    moved = [p for p in (callback_dir / 'dead-letter').glob('callback-*.json')
             if not p.name.endswith(execute_module.DEAD_LETTER_SIDECAR_SUFFIX)]
    assert moved == [callback_dir / 'dead-letter' / poison.name]
    # A6: 坏 JSON 是毒丸——重发永远失败，对账只能等它终态后删除，不能救回重发。
    sidecar = json.loads(
        (callback_dir / 'dead-letter'
         / (poison.name + execute_module.DEAD_LETTER_SIDECAR_SUFFIX)).read_text())
    assert sidecar['poison'] is True
    assert sidecar['reason'] == 'corrupt payload'


def test_retry_dead_letters_oversized_payload(monkeypatch, tmp_path):
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    callback_dir = tmp_path / 'callbacks'
    callback_dir.mkdir(parents=True)
    big = callback_dir / 'callback-0-1.json'
    big.write_text(json.dumps({'url': 'http://x', 'payloads': [{'pad': 'x' * 100}]}), encoding='utf-8')

    monkeypatch.setattr(execute_module, 'CALLBACK_FILE_MAX_SIZE_BYTES', 10)

    asyncio.run(execute_module.retry_persisted_callbacks())

    assert not big.exists()
    assert (callback_dir / 'dead-letter' / big.name).exists()


def test_retry_ignores_unrelated_files(monkeypatch, tmp_path):
    """Only callback-*.json payloads are replayed; the dead-letter directory
    and stray files must not be touched (and dead-letter is not descended)."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    callback_dir = tmp_path / 'callbacks'
    (callback_dir / 'dead-letter').mkdir(parents=True, exist_ok=True)
    stray = callback_dir / 'notes.txt'
    stray.write_text('keep me', encoding='utf-8')
    dead = callback_dir / 'dead-letter' / 'callback-9-9.json'
    dead.write_text('{}', encoding='utf-8')

    delivered = asyncio.run(execute_module.retry_persisted_callbacks())

    assert delivered == 0
    assert stray.exists()
    assert dead.exists()


def test_replay_backoff_gate_defers_recent_failure(monkeypatch, tmp_path):
    """E2 指数退避: a file that just failed a replay round is not re-attempted
    before base*2**retries have elapsed (gate reads .meta updatedAt); once the
    gate expires the sweep retries and bumps the counter again."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)

    class _DownClient:
        calls = 0

        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            type(self).calls += 1
            return _FakeResponse(503)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)
    # backdate persistence so the FIRST round is allowed immediately
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 1000.0)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-gate'}, 'http://admin.local/api/executions/callback')

    # round 1: persistedAt backdated past the gate -> attempted, fails, meta
    # records updatedAt=now with retries=1
    assert asyncio.run(execute_module.retry_persisted_callbacks()) == 0
    assert _DownClient.calls == 1
    meta = json.loads(payload_file.with_name(payload_file.name + '.meta').read_text())
    assert meta['retries'] == 1

    # round 2: gate = 1000*2**1 s — nowhere near elapsed -> skipped, no post
    assert asyncio.run(execute_module.retry_persisted_callbacks()) == 0
    assert _DownClient.calls == 1
    assert payload_file.exists()

    # age the meta past the (capped) gate -> the sweep retries
    meta['updatedAt'] = int((time.time() - execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS) * 1000)
    payload_file.with_name(payload_file.name + '.meta').write_text(json.dumps(meta))
    assert asyncio.run(execute_module.retry_persisted_callbacks()) == 0
    assert _DownClient.calls == 2
    meta = json.loads(payload_file.with_name(payload_file.name + '.meta').read_text())
    assert meta['retries'] == 2


def test_callback_retry_budget_threshold_and_cap(monkeypatch, tmp_path):
    """E-05: 死信轮数上限=150（只防毒丸文件），指数退避 base=5s/cap=600s ——
    两者共同给出约 24h 时长预算（覆盖 admin 滚动升级窗口，非无限每秒重发
    占满磁盘）。R14/task-53：base 1.0 → 5.0 与 node 同值。"""
    from routers import execute as execute_module
    assert execute_module.CALLBACK_FILE_MAX_RETRIES == 150
    assert execute_module.CALLBACK_REPLAY_BACKOFF_BASE_SECONDS == 5.0
    assert execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS == 600.0
    # 把「base/cap/轮数 ⇒ 约 24h」的推导钉进测试：任一常量被单独改动而注释
    # 未同步时这里先红（本轮复核发现 60 轮实为 ≈8.6h 而注释写 ≈24h 的漂移）。
    budget_seconds = sum(
        min(execute_module.CALLBACK_REPLAY_BACKOFF_BASE_SECONDS * (2 ** k),
            execute_module.CALLBACK_REPLAY_BACKOFF_MAX_SECONDS)
        for k in range(execute_module.CALLBACK_FILE_MAX_RETRIES)
    )
    assert 23.0 * 3600 <= budget_seconds <= 25.0 * 3600

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    # 零退避：让 150 轮重发背靠背跑完（门控被 0 穿透），验证轮数上限=150
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 0.0)

    class _DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(503)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-budget'}, 'http://admin.local/api/executions/callback')
    for _ in range(execute_module.CALLBACK_FILE_MAX_RETRIES):
        asyncio.run(execute_module.retry_persisted_callbacks())
    moved = [p for p in (tmp_path / 'callbacks' / 'dead-letter').glob('callback-*.json')
             if not p.name.endswith(execute_module.DEAD_LETTER_SIDECAR_SUFFIX)]
    assert len(moved) == 1
    assert not payload_file.exists()
    assert execute_module.get_dead_letter_count() == 1


def test_callback_retry_backoff_gate_caps_recent_failure(monkeypatch, tmp_path):
    """E-05: 指数退避门控 cap=600s——updatedAt 仅 60s 前（< cap）重发被挡下，
    updatedAt 700s 前（> cap）放行。避免 admin 短暂不可达时每秒重发占满磁盘。"""
    from routers import execute as execute_module
    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    # base 设为 600s 让 retries=0 的门控即等于 cap，验证 cap 行为更直观
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 600.0)
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_MAX_SECONDS', 600.0)

    class _DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(503)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-gate-cap'}, 'http://admin.local/api/executions/callback')

    # updatedAt 仅 60s 前（< cap 600s）→ 门控挡下，不重发
    meta = {'retries': 0, 'updatedAt': int((time.time() - 60) * 1000)}
    payload_file.with_name(payload_file.name + '.meta').write_text(json.dumps(meta))
    assert asyncio.run(execute_module.retry_persisted_callbacks()) == 0
    assert payload_file.exists()

    # updatedAt 700s 前（> cap 600s）→ 放行一次重发（失败，retries=1）
    meta['updatedAt'] = int((time.time() - 700) * 1000)
    payload_file.with_name(payload_file.name + '.meta').write_text(json.dumps(meta))
    assert asyncio.run(execute_module.retry_persisted_callbacks()) == 0
    assert payload_file.exists()
    meta2 = json.loads(payload_file.with_name(payload_file.name + '.meta').read_text())
    assert meta2['retries'] == 1


def test_callback_retry_sleep_has_jitter(monkeypatch):
    """E-44: 退避乘 (0.5 + rng) 抖动系数：rng=0 → 0.5×，rng=1 → 1.5×（范围对齐
    node computeRetryBackoffMs；避免多 executor 在同一 admin 恢复窗口后同步重试）。"""
    from routers import execute as execute_module
    base = execute_module.CALLBACK_RETRY_BASE_DELAY_SECONDS
    assert execute_module._callback_retry_sleep_seconds(1, lambda: 0.0) == base * 1 * 0.5
    assert execute_module._callback_retry_sleep_seconds(1, lambda: 1.0) == base * 1 * 1.5
    assert execute_module._callback_retry_sleep_seconds(3, lambda: 0.0) == base * 4 * 0.5
    assert execute_module._callback_retry_sleep_seconds(3, lambda: 1.0) == base * 4 * 1.5


def test_stop_mid_replay_leaves_file_durable(monkeypatch, tmp_path):
    """Shutting down while a replay POST is in flight must neither lose the
    payload nor count the interrupted round (node: 'Already durable; do not
    count an interrupted retry')."""
    from routers import execute as execute_module

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS', 0.01)
    monkeypatch.setattr(execute_module, 'CALLBACK_DRAIN_TIMEOUT_SECONDS', 0.2)

    entered = asyncio.Event()
    release = asyncio.Event()

    class _HangingClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            entered.set()
            await asyncio.wait_for(release.wait(), timeout=30)
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _HangingClient)

    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-cancel'}, 'http://admin.local/api/executions/callback')

    async def scenario():
        execute_module.start_callback_retry_task()
        await asyncio.wait_for(entered.wait(), timeout=5)
        started = time.monotonic()
        await execute_module.stop_callback_retry_task()
        elapsed = time.monotonic() - started
        assert elapsed < 5, 'drain must stay bounded'
        assert execute_module._callback_retry_task is None

    asyncio.run(scenario())

    assert payload_file.exists(), 'in-flight payload must remain durable'
    meta = json.loads(payload_file.with_name(payload_file.name + '.meta').read_text())
    assert meta['retries'] == 0, 'interrupted round must not be counted'


# ---------------------------------------------------------------------------
# Heartbeat reporting
# ---------------------------------------------------------------------------

def test_heartbeat_includes_dead_letter_count(monkeypatch):
    """E2: the heartbeat always carries deadLetterCount (node scheduler.ts
    sendHeartbeat sends deadLetterCountProvider()); the provider wired at
    import time reflects the dead-letter directory size."""
    import routers.execute  # noqa: F401  (import = provider wiring)
    from routers import execute as execute_module
    import tempfile

    monkeypatch.setattr(execute_module.settings, 'work_dir', Path(tempfile.mkdtemp(prefix='acf-dlc-')))
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 0)
    monkeypatch.setattr(sched.psutil, 'cpu_percent', lambda *a, **k: 1.0)
    monkeypatch.setattr(sched.psutil, 'virtual_memory',
                        lambda: SimpleNamespace(percent=2.0))

    execute_module._persist_failed_callback({'executionId': 'x'}, 'http://u')
    execute_module._persist_failed_callback({'executionId': 'y'}, 'http://u')
    # simulate one give-up so the file is dead-lettered
    class _DownClient:
        def __init__(self, *a, **k):
            pass
        async def __aenter__(self):
            return self
        async def __aexit__(self, *exc):
            return False
        async def post(self, url, json, headers):
            return _FakeResponse(503)
    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)
    for _ in range(execute_module.CALLBACK_FILE_MAX_RETRIES):
        asyncio.run(execute_module.retry_persisted_callbacks())

    mock_client = AsyncMock()
    mock_client.post = AsyncMock(return_value=httpx.Response(
        200, request=httpx.Request('POST', 'http://test.com')))
    asyncio.run(sched._send_heartbeat(mock_client, 'test-token'))

    body = mock_client.post.call_args.kwargs['json']
    assert body['deadLetterCount'] == 2


def test_heartbeat_idle_reports_zero_dead_letter_count(monkeypatch):
    """Idle executor: deadLetterCount must still be present (never omitted),
    reporting 0 (the only forbidden shape is a missing field)."""
    import routers.execute  # noqa: F401
    from routers import execute as execute_module

    monkeypatch.setattr(sched.psutil, 'cpu_percent', lambda *a, **k: 1.0)
    monkeypatch.setattr(sched.psutil, 'virtual_memory',
                        lambda: SimpleNamespace(percent=2.0))

    mock_client = AsyncMock()
    mock_client.post = AsyncMock(return_value=httpx.Response(
        200, request=httpx.Request('POST', 'http://test.com')))
    asyncio.run(sched._send_heartbeat(mock_client, 'test-token'))

    body = mock_client.post.call_args.kwargs['json']
    assert 'deadLetterCount' in body
    assert body['deadLetterCount'] == 0


def test_dead_letter_count_needs_no_invalidate_hook(monkeypatch, tmp_path):
    """QA9: _invalidate_dead_letter_count was dead code (defined, never
    called) and has been removed. The design needs no invalidate hook:
    every dead-letter move happens inside retry_persisted_callbacks, which
    refreshes the cache at the end of each sweep — so the heartbeat sees a
    fresh move immediately, without waiting for the TTL."""
    from routers import execute as execute_module

    assert not hasattr(execute_module, '_invalidate_dead_letter_count'), \
        'the dead-code invalidate helper must stay removed'

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'CALLBACK_REPLAY_BACKOFF_BASE_SECONDS', 0)

    class _DownClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(503)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _DownClient)
    execute_module._persist_failed_callback(
        {'executionId': 'exec-invalidate'}, 'http://admin.local/api/executions/callback')
    for _ in range(execute_module.CALLBACK_FILE_MAX_RETRIES):
        asyncio.run(execute_module.retry_persisted_callbacks())

    # the sweep's end-of-pass refresh already tracks the move — no invalidate,
    # no TTL expiry required
    assert execute_module.get_dead_letter_count() == 1


def test_dead_letter_count_cache_serves_repeated_reads(monkeypatch):
    """The provider serves the sweep-maintained cache; a manual refresh only
    happens after the TTL expires (no directory scan per heartbeat)."""
    from routers import execute as execute_module
    import tempfile
    from pathlib import Path as _Path

    monkeypatch.setattr(execute_module.settings, 'work_dir', _Path(tempfile.mkdtemp(prefix='acf-cache-')))
    execute_module._refresh_dead_letter_count()
    assert execute_module.get_dead_letter_count() == 0
    # drop a file directly (bypassing the sweep) — cache must NOT see
    # it until the next sweep refresh or TTL expiry
    dl = execute_module._dead_letter_dir()
    (dl / 'callback-0-0.json').write_text('{}', encoding='utf-8')
    execute_module._dead_letter_count_cache[1] = (
        time.monotonic() + execute_module.DEAD_LETTER_COUNT_CACHE_TTL_SECONDS)  # future stamp
    assert execute_module.get_dead_letter_count() == 0
    # after the cache expires the count is recomputed
    execute_module._dead_letter_count_cache[1] = time.monotonic() - 10_000
    assert execute_module.get_dead_letter_count() == 1


# ---------------------------------------------------------------------------
# Background loop start/stop (drain)
# ---------------------------------------------------------------------------

def test_callback_retry_task_start_stop_drain(monkeypatch):
    """The loop starts once, replays in the background, and stop() drains it:
    the stop call resolves after the loop exited (node stopCallbackThread
    bounded-wait semantics)."""
    from routers import execute as execute_module
    import tempfile
    from pathlib import Path as _Path

    monkeypatch.setattr(execute_module.settings, 'work_dir', _Path(tempfile.mkdtemp(prefix='acf-loop-')))
    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(execute_module, 'CALLBACK_RETRY_SWEEP_INTERVAL_SECONDS', 0.01)

    class _OkClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, json, headers):
            return _FakeResponse(200)

    monkeypatch.setattr(execute_module.httpx, 'AsyncClient', _OkClient)
    payload_file = execute_module._persist_failed_callback(
        {'executionId': 'exec-loop'}, 'http://admin.local/api/executions/callback')

    async def scenario():
        execute_module.start_callback_retry_task()
        first = execute_module._callback_retry_task
        assert first is not None
        # idempotent start (node startCallbackThread re-entry guard)
        execute_module.start_callback_retry_task()
        assert execute_module._callback_retry_task is first

        deadline = time.monotonic() + 5
        while payload_file.exists() and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        assert not payload_file.exists(), 'background sweep must replay the payload'

        await execute_module.stop_callback_retry_task()
        assert execute_module._callback_retry_task is None
        assert first.done()

    asyncio.run(scenario())


def test_stop_callback_retry_task_without_start_is_noop():
    from routers import execute as execute_module
    # must not raise when the loop was never started
    asyncio.run(execute_module.stop_callback_retry_task())


def test_lifespan_starts_retry_task_and_drains_on_shutdown(monkeypatch):
    """main.py lifespan wiring: the retry loop starts on startup and the
    shutdown chain drains it (stop_callback_retry_task awaited)."""
    import main as main_module
    from routers import execute as execute_module

    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock())
    monkeypatch.setattr(main_module, 'notify_offline', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes',
                        AsyncMock(return_value=0))
    stop_drain = AsyncMock()
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', stop_drain)
    start = lambda: None  # real start touches the loop; assert ordering instead
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', start)
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)

    async def scenario():
        async with main_module.lifespan(main_module.app):
            pass
        stop_drain.assert_awaited_once()

    asyncio.run(scenario())


def test_lifespan_closes_http_pool_after_notify_offline(monkeypatch):
    """巡查 2026-10-25（方向1 资源泄漏）：产品侧 lifespan 的最终收口。

    execute.stop_callback_retry_task 内部虽有一次 aclose_http_clients，但
    lifespan 在其后仍要跑 notify_offline()——它经 get_http_client() 重建
    共享池，这个池此后无人关闭（上轮「共享池 lifespan 不关」的产品侧遗留）。
    现在 lifespan 必须在 notify_offline **之后**再 aclose 一次，且顺序正确
    （先通知后关池，否则停机通知自身无连接可用）。"""
    import main as main_module
    import scheduler as sched
    from routers import execute as execute_module

    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes',
                        AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', lambda: None)
    monkeypatch.setattr(
        execute_module, 'await_background_tasks_after_kill',
        AsyncMock(return_value=0))
    monkeypatch.setattr(
        execute_module, 'fail_prepare_stage_executions_on_shutdown',
        AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)

    async def _park_forever():
        await asyncio.sleep(3600)
    monkeypatch.setattr(main_module, 'heartbeat_task', _park_forever)
    monkeypatch.setattr(main_module, 'pull_task', _park_forever)

    events: list[str] = []

    async def fake_notify():
        events.append('notify')
        # notify_offline 生产实现会经共享池发请求——这里在它内部确认池仍可用
        #（没有被过早 aclose 清掉）。
        client = sched.get_http_client()
        assert client is not None

    real_aclose = sched.aclose_http_clients

    async def spy_aclose():
        events.append('aclose')
        await real_aclose()

    monkeypatch.setattr(main_module, 'notify_offline', fake_notify)
    monkeypatch.setattr(sched, 'aclose_http_clients', spy_aclose)
    monkeypatch.setattr(main_module, 'aclose_http_clients', spy_aclose)

    async def scenario():
        async with main_module.lifespan(main_module.app):
            pass
        # notify_offline 之后必须有一次最终关池，且顺序是 notify → aclose
        assert events.count('aclose') >= 1
        assert events.index('aclose') > events.index('notify'), \
            '最终 aclose 必须发生在 notify_offline 之后（停机通知自身依赖共享池）'
        # 收口后 per-loop 池表为空：loop 关闭时不留未关闭的 httpx transport
        assert len(sched._http_client_by_loop) == 0

    asyncio.run(scenario())


def test_lifespan_aclose_failure_is_best_effort(monkeypatch):
    """最终关池抛异常不得阻断关机序列（后续 set_on_token_acquired(None) 等
    收尾步骤照常执行）。"""
    import main as main_module
    from routers import execute as execute_module

    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes',
                        AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', lambda: None)
    monkeypatch.setattr(
        execute_module, 'await_background_tasks_after_kill',
        AsyncMock(return_value=0))
    monkeypatch.setattr(
        execute_module, 'fail_prepare_stage_executions_on_shutdown',
        AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)

    async def _park_forever():
        await asyncio.sleep(3600)
    monkeypatch.setattr(main_module, 'heartbeat_task', _park_forever)
    monkeypatch.setattr(main_module, 'pull_task', _park_forever)
    monkeypatch.setattr(main_module, 'notify_offline', AsyncMock())

    async def boom():
        raise RuntimeError('pool close exploded')

    monkeypatch.setattr(main_module, 'aclose_http_clients', boom)

    import auth as auth_module

    async def scenario():
        async with main_module.lifespan(main_module.app):
            pass
        # 关机序列没被 aclose 异常炸断：hook 清理等尾步已执行
        assert auth_module._token_acquired_listener is None

    asyncio.run(scenario())


# ── QA8: shutdown worker-flush window ─────────────────────────────────────────
# 树杀（kill_running_task_processes）只杀 OS 进程；_run_and_callback 协程要先
# 观察到子进程退出才会产出终态回调。停机序列若从树杀直接进 stop_callback_retry_task
# （只 drain 已落盘重放环）再退出，这些 live 回调既不投递也不落盘——执行在
# admin 侧只能等 stale sweep 修复，真实 killed/timeout 分类丢失。

def test_await_background_tasks_after_kill_waits_for_in_flight_worker():
    """树杀后登记在册的 worker 协程拿到有限窗口完成终态回调。"""
    from routers import execute as execute_module

    async def scenario():
        async def worker():
            await asyncio.sleep(0.01)
            return 'callback-sent'
        task = asyncio.create_task(worker())
        execute_module._background_tasks.add(task)
        task.add_done_callback(execute_module._background_tasks.discard)
        try:
            flushed = await execute_module.await_background_tasks_after_kill(timeout_seconds=2)
            assert flushed == 1
            assert task.done() and not task.cancelled()
        finally:
            execute_module._background_tasks.clear()

    asyncio.run(scenario())


def test_await_background_tasks_after_kill_cancels_pending_workers_when_window_expires():
    """窗口耗尽的 worker 被取消——载荷落盘由 _run_and_callback 的
    CancelledError 守卫负责，本函数只保证不无限阻塞停机。"""
    from routers import execute as execute_module

    async def scenario():
        async def stuck():
            await asyncio.sleep(1000)
        task = asyncio.create_task(stuck())
        execute_module._background_tasks.add(task)
        try:
            flushed = await execute_module.await_background_tasks_after_kill(timeout_seconds=0.05)
            assert flushed == 0
            assert task.cancelled()
        finally:
            execute_module._background_tasks.discard(task)

    asyncio.run(scenario())


def test_run_and_callback_persists_payload_when_send_cancelled(monkeypatch):
    """停机窗口耗尽取消 worker 时，终态载荷必须落盘（下个进程重放），
    而不是随进程一起消失。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    persisted = {}

    def fake_persist_giving_up(payload, url):
        persisted['payload'] = payload
        persisted['url'] = url

    async def cancelled_send(url, payload, token):
        raise asyncio.CancelledError()

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', cancelled_send)
    monkeypatch.setattr(execute_module, '_persist_giving_up', fake_persist_giving_up)
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'dynamic-token')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'public-executor:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))

    req = ExecuteRequest(
        executionId='exec-cancelled-callback',
        task={'name': 'noop', 'runtime': 'python'},
    )

    async def scenario():
        with pytest.raises(asyncio.CancelledError):
            await execute_module._run_and_callback(req)

    asyncio.run(scenario())

    assert persisted['payload']['executionId'] == 'exec-cancelled-callback'
    assert persisted['payload']['status'] == 'success'
    assert persisted['url'].endswith('/executions/callback')


def test_lifespan_flushes_workers_between_kill_and_drain(monkeypatch):
    """QA8 顺序钉死：树杀 → worker flush → 回调 drain。"""
    import main as main_module
    from routers import execute as execute_module

    order = []
    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock())
    monkeypatch.setattr(main_module, 'notify_offline', AsyncMock())

    async def fake_kill():
        order.append('kill')
        return 0

    async def fake_flush():
        order.append('flush')
        return 0

    async def fake_drain():
        order.append('drain')

    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes', fake_kill)
    monkeypatch.setattr(main_module.execute, 'await_background_tasks_after_kill', fake_flush)
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', fake_drain)
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)

    async def scenario():
        async with main_module.lifespan(main_module.app):
            pass
        assert order == ['kill', 'flush', 'drain']

    asyncio.run(scenario())


# ── E-07: 优雅停机取消 pull 取件循环 ───────────────────────────────────────────
# 否则 pull 循环在 drain/关机阶段仍领取新任务，与停机流程竞争（node main.ts
# clearInterval 对等）。

def test_lifespan_cancels_pull_task_on_shutdown(monkeypatch):
    """E-07: 优雅停机第一步取消 _pull_task（node main.ts clearInterval 对等）。"""
    import main as main_module
    monkeypatch.setattr(main_module, 'check_admin_api_connectivity', AsyncMock())
    monkeypatch.setattr(main_module, 'register_executor', AsyncMock(return_value=True))
    monkeypatch.setattr(main_module, 'notify_offline', AsyncMock())
    monkeypatch.setattr(main_module.settings, 'executor_pull_mode', True)

    started = []
    cancelled = []

    async def fake_pull_loop():
        started.append(True)
        try:
            await asyncio.sleep(10_000)  # 模拟长轮询取件：直到被取消
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    monkeypatch.setattr(main_module, 'pull_task', fake_pull_loop)

    monkeypatch.setattr(main_module.execute, 'kill_running_task_processes', AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'await_background_tasks_after_kill', AsyncMock(return_value=0))
    monkeypatch.setattr(main_module.execute, 'stop_callback_retry_task', AsyncMock())
    monkeypatch.setattr(main_module.execute, 'start_callback_retry_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'start_disk_cleanup_task', lambda: None)
    monkeypatch.setattr(main_module.maintenance, 'stop_disk_cleanup_task', lambda: None)

    async def scenario():
        async with main_module.lifespan(main_module.app):
            await asyncio.sleep(0.02)  # 让 pull 任务真正开始运行（否则被取消时尚未启动）

    asyncio.run(scenario())

    assert started == [True]
    assert cancelled == [True]
    assert main_module._pull_task is None


# ── EXEC-CANCEL-1: 取消落在 run_task / 产物段时的终态落盘 ─────────────────────
# 停机序列 kill 后只有 10s worker-flush 窗口；窗口耗尽时 worker 被 cancel。
# 改动前只有 `_send_callback_with_retry` 外层接 CancelledError，取消落在
# run_task（被杀子进程 D 状态 / 日志落盘慢）或产物上传（≤20 个 ×30s）段时
# payload 从未构造/从未落盘——admin 侧执行停在 RUNNING 直到 stale sweep，
# 真实 killed/executor_restart 分类永久丢失。

def _reportable_failure_reasons() -> set[str]:
    """执行器可上报的 failureReason 集合——**读跨端契约**而不是 import SDK。

    为什么不用 `from autoflow_sdk.callback import VALID_FAILURE_REASONS`：
    executor-python 是独立安装单元，CI 的 venv 只装 `requirements.txt`，
    SDK 不在里面（本地能过是因为开发机装了 SDK）——CI 实测
    `ModuleNotFoundError: No module named 'autoflow_sdk'`。
    而 protocol.json 是四端共同的事实源（`check:failure-reasons` 守卫就是拿它
    与各端常量比对），测试直接读它，既不需要额外依赖，也钉的是真正的契约。
    """
    proto = json.loads(
        (Path(__file__).resolve().parents[3] / "packages" / "executor-protocol" / "protocol.json")
        .read_text(encoding="utf-8")
    )
    return set(proto["failureReason"]["executorReportable"])


def _patch_cancel_env(monkeypatch, execute_module):
    """取消路径用例共用的环境：admin 地址齐全，token 走 settings 快照。"""
    monkeypatch.setattr(execute_module.settings, 'admin_api_url', 'http://admin.local')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(execute_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(execute_module.settings, 'executor_shared_token', 'dynamic-token')
    monkeypatch.setattr(execute_module.settings, 'executor_secret', '')
    monkeypatch.setattr(execute_module.settings, 'executor_address_public', 'public-executor:9000')
    monkeypatch.setattr(execute_module, 'get_current_token', AsyncMock(return_value=None))


def test_run_and_callback_persists_terminal_payload_when_run_task_cancelled(monkeypatch):
    """EXEC-CANCEL-1：取消落在 run_task 段时，必须构造最小终态载荷并落盘一次，
    然后原样 re-raise（不吞取消），且 finally 的 unregister 仍然执行。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    persisted = []
    unregistered = []

    def fake_persist_giving_up(payload, url):
        persisted.append((payload, url))

    async def hanging_run_task(req, entry=None):
        await asyncio.sleep(1000)  # 模拟被杀子进程拖住的 run_task

    async def unexpected_send(url, payload, token):
        raise AssertionError('term payload must be persisted, not sent')

    monkeypatch.setattr(execute_module, 'run_task', hanging_run_task)
    monkeypatch.setattr(execute_module, '_persist_giving_up', fake_persist_giving_up)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', unexpected_send)
    monkeypatch.setattr(execute_module, 'unregister_live_execution',
                        lambda execution_id: unregistered.append(execution_id))
    _patch_cancel_env(monkeypatch, execute_module)

    req = ExecuteRequest(
        executionId='exec-cancel-during-run',
        task={'name': 'noop', 'runtime': 'python'},
    )

    async def scenario():
        task = asyncio.create_task(execute_module._run_and_callback(req))
        await asyncio.sleep(0.02)  # 让 worker 真正进入 run_task
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())

    assert len(persisted) == 1, persisted
    payload, url = persisted[0]
    assert payload['executionId'] == 'exec-cancel-during-run'
    assert payload['status'] == 'failed'
    # 停机取消（非 admin 主动 kill）→ executor_restart，且必须是既有枚举值
    assert payload['failureReason'] == 'executor_restart'
    assert payload['failureReason'] in _reportable_failure_reasons()
    assert url.endswith('/executions/callback')
    # 取消不能被吞：finally 的注销照常执行
    assert unregistered == ['exec-cancel-during-run']


def test_run_and_callback_persists_terminal_payload_when_artifact_upload_cancelled(monkeypatch):
    """EXEC-CANCEL-1：取消落在产物上传段（≤20 个 ×30s）时，跳过未完成产物、
    把已构造的终态载荷落盘；admin 主动 kill 的执行按 killed 分类。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest, _LiveExecution

    persisted = []

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    async def cancelled_artifacts(*args, **kwargs):
        raise asyncio.CancelledError()

    async def unexpected_send(url, payload, token):
        raise AssertionError('term payload must be persisted, not sent')

    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback',
                        cancelled_artifacts)
    monkeypatch.setattr(execute_module, '_persist_giving_up',
                        lambda payload, url: persisted.append((payload, url)))
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', unexpected_send)
    _patch_cancel_env(monkeypatch, execute_module)

    req = ExecuteRequest(
        executionId='exec-cancel-during-artifacts',
        task={'name': 'noop', 'runtime': 'python'},
    )
    entry = _LiveExecution('exec-cancel-during-artifacts')
    entry.killed_by_request = True  # kill 端点已请求终止

    async def scenario():
        with pytest.raises(asyncio.CancelledError):
            await execute_module._run_and_callback(req, entry)

    asyncio.run(scenario())

    assert len(persisted) == 1, persisted
    payload, _url = persisted[0]
    assert payload['status'] == 'failed'
    assert payload['failureReason'] == 'killed'
    assert payload['failureReason'] in _reportable_failure_reasons()
    assert 'artifacts' not in payload  # 未完成的产物上传不污染载荷


def test_run_and_callback_cancel_does_not_persist_duplicate_after_killed_callback(
        monkeypatch, tmp_path):
    """终止回调已由 kill 端点推送时，worker 取消路径不得再落盘同一
    executionId 的终态——否则下个进程重放会向 admin 再投一条互斥终态
    （duplicate 计数/审计噪音，极端时序下还可能抢占真实分类）。"""
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    async def hanging_run_task(req, entry=None):
        await asyncio.sleep(1000)  # 模拟被杀子进程/慢 prepare 拖住的 run_task

    async def unexpected_send(url, payload, token):
        raise AssertionError('kill 回调所有权已确定时不得再发送/落盘第二条')

    monkeypatch.setattr(execute_module.settings, 'work_dir', str(tmp_path))
    monkeypatch.setattr(execute_module, 'run_task', hanging_run_task)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', unexpected_send)
    _patch_cancel_env(monkeypatch, execute_module)

    req = ExecuteRequest(
        executionId='exec-cancel-dup-killed',
        task={'name': 'noop', 'runtime': 'python'},
    )
    entry = execute_module.register_live_execution('exec-cancel-dup-killed')
    entry.killed_by_request = True
    entry.killed_callback_pushed = True  # kill 端点已认领并推送 killed
    original = sched.running_count
    sched.running_count = 1
    try:
        async def scenario():
            task = asyncio.create_task(execute_module._run_and_callback(req, entry))
            await asyncio.sleep(0.02)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

        asyncio.run(scenario())
    finally:
        sched.running_count = original

    callback_dir = tmp_path / 'callbacks'
    persisted = sorted(callback_dir.glob('callback-*.json')) if callback_dir.exists() else []
    assert persisted == [], (
        'killed 回调已推送，取消路径又落盘同一 executionId 的终态：'
        f'{[p.name for p in persisted]}')


# ---------------------------------------------------------------------------
# NETOPT-D P3-3 (node execute-task-report.ts parity): 停机 drain 期间跳过
# 终态产物收集/上传。产物是可选字段，终态回调本身必须照常投递；非停机路径
# 的收集行为保持不变。
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('success', [True, False])
def test_run_and_callback_skips_artifacts_while_shutting_down(
        monkeypatch, caplog, success):
    """停机标志置位 → gather 不被调用、artifacts 键缺席、终态回调照发，
    并留下一条含 skip 的 info/warn 日志（成功/失败两条终态路径共用该闸）。"""
    import main as main_module
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(main_module, '_shutting_down', True)

    async def fake_run_task(req, entry=None):
        return {
            'success': success,
            'logs': 'done',
            'exitCode': 0 if success else 1,
            'errorMessage': None if success else 'boom',
            'durationMs': 1,
        }

    gather_mock = AsyncMock(return_value=[
        {'name': 'huge.bin', 'size': '10', 'sha256': 'deadbeef'},
    ])
    send_mock = AsyncMock(return_value=True)
    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', gather_mock)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', send_mock)

    caplog.set_level(logging.INFO, logger='routers.execute')

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(
            executionId='exec-shutdown-artifacts',
            task={'name': 'noop', 'runtime': 'python'},
        )
    ))

    gather_mock.assert_not_awaited()
    send_mock.assert_awaited_once()
    _url, payload = send_mock.await_args.args[:2]
    assert payload['executionId'] == 'exec-shutdown-artifacts'
    assert payload['status'] == ('success' if success else 'failed')
    assert 'artifacts' not in payload

    skip_records = [
        record for record in caplog.records
        if 'skip' in record.getMessage().lower()
        and 'exec-shutdown-artifacts' in record.getMessage()
    ]
    assert len(skip_records) == 1, [r.getMessage() for r in caplog.records]
    assert skip_records[0].levelno in (logging.INFO, logging.WARNING)


def test_run_and_callback_collects_artifacts_when_not_shutting_down(monkeypatch):
    """非停机路径不变：gather 被调用一次，清单随终态回调上报。"""
    import main as main_module
    from routers import execute as execute_module
    from routers.execute import ExecuteRequest

    _patch_callback_env(monkeypatch)
    monkeypatch.setattr(main_module, '_shutting_down', False)

    manifest = [{'name': 'ok.bin', 'size': '3', 'sha256': 'abc'}]

    async def fake_run_task(req, entry=None):
        return {'success': True, 'logs': 'done', 'exitCode': 0, 'durationMs': 1}

    gather_mock = AsyncMock(return_value=manifest)
    send_mock = AsyncMock(return_value=True)
    monkeypatch.setattr(execute_module, 'run_task', fake_run_task)
    monkeypatch.setattr(execute_module, 'gather_artifacts_for_callback', gather_mock)
    monkeypatch.setattr(execute_module, '_send_callback_with_retry', send_mock)

    asyncio.run(execute_module._run_and_callback(
        ExecuteRequest(
            executionId='exec-normal-artifacts',
            task={'name': 'noop', 'runtime': 'python'},
        )
    ))

    gather_mock.assert_awaited_once()
    execution_id, work_dir, admin_url, _token = gather_mock.await_args.args
    assert execution_id == 'exec-normal-artifacts'
    assert Path(work_dir).name == 'exec-normal-artifacts'
    assert admin_url == 'http://admin.local'
    send_mock.assert_awaited_once()
    _url, payload = send_mock.await_args.args[:2]
    assert payload['status'] == 'success'
    assert payload['artifacts'] == manifest
