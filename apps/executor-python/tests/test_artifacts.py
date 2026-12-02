"""Tests for FEAT-05 executor-python artifacts collection & upload (artifacts.py)."""
import asyncio
import hashlib
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path

import httpx
import pytest

import artifacts
from artifacts import (
    _api_base,
    _sha256_of,
    collect_artifacts,
    gather_artifacts_for_callback,
    MAX_ARTIFACT_COUNT,
)


def _make_art(work_dir: Path, name: str, data: bytes) -> Path:
    d = work_dir / "artifacts"
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    p.write_bytes(data)
    return p


def test_sha256_of_matches_hashlib(tmp_path):
    data = b"report-bytes-123"
    p = tmp_path / "x.bin"
    p.write_bytes(data)
    assert _sha256_of(p) == hashlib.sha256(data).hexdigest()


def test_collect_artifacts_builds_manifest(tmp_path):
    _make_art(tmp_path, "shot.png", b"png-bytes")
    _make_art(tmp_path, "report.csv", b"a,b,c\n")
    items = collect_artifacts(tmp_path)
    names = [i["name"] for i in items]
    assert names == ["report.csv", "shot.png"]  # 按名排序、确定性
    for i in items:
        assert i["size"] == len(Path(i["path"]).read_bytes())
        assert i["sha256"] == _sha256_of(Path(i["path"]))


def test_collect_no_dir_returns_empty(tmp_path):
    assert collect_artifacts(tmp_path) == []


def test_collect_skips_oversized(tmp_path, monkeypatch):
    monkeypatch.setattr(artifacts, "MAX_ARTIFACT_SIZE", 4)
    _make_art(tmp_path, "big.bin", b"way-too-long-for-cap")
    _make_art(tmp_path, "ok.bin", b"ab")
    names = [i["name"] for i in collect_artifacts(tmp_path)]
    assert names == ["ok.bin"]


def test_collect_skips_subdirectories(tmp_path):
    _make_art(tmp_path, "keep.txt", b"x")
    (tmp_path / "artifacts" / "nested").mkdir()
    (tmp_path / "artifacts" / "nested" / "ignored.txt").write_bytes(b"y")
    names = [i["name"] for i in collect_artifacts(tmp_path)]
    assert names == ["keep.txt"]


def test_collect_enforces_count_cap(tmp_path):
    for i in range(MAX_ARTIFACT_COUNT + 5):
        _make_art(tmp_path, f"file_{i:03d}.txt", b"z")
    items = collect_artifacts(tmp_path)
    assert len(items) == MAX_ARTIFACT_COUNT


def test_api_base_normalizes_api_suffix():
    assert _api_base("http://admin:3105") == "http://admin:3105/api"
    assert _api_base("http://admin:3105/") == "http://admin:3105/api"
    assert _api_base("http://admin:3105/api") == "http://admin:3105/api"  # 不双前缀


def test_gather_returns_only_successfully_uploaded(tmp_path, monkeypatch):
    _make_art(tmp_path, "a.png", b"1")
    _make_art(tmp_path, "b.csv", b"2")
    _make_art(tmp_path, "c.txt", b"3")

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        # b.csv 上传失败 → 不入清单
        return item["name"] != "b.csv"

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)
    manifest = asyncio.run(
        gather_artifacts_for_callback("exec-1", tmp_path, "http://admin:3105", "tok")
    )
    assert [m["name"] for m in manifest] == ["a.png", "c.txt"]
    assert all(set(m.keys()) == {"name", "size", "sha256"} for m in manifest)


def test_gather_no_admin_url_returns_empty(tmp_path):
    _make_art(tmp_path, "a.png", b"1")
    assert asyncio.run(gather_artifacts_for_callback("e", tmp_path, None, "t")) == []


def test_gather_reuses_shared_client(tmp_path, monkeypatch):
    """O-24：产物上传复用 scheduler 的 per-loop 共享连接池，不再自建 client。"""
    _make_art(tmp_path, "a.png", b"1")
    captured = {}

    class _SharedClient:
        pass

    shared = _SharedClient()

    def factory():
        captured["called"] = True
        return shared

    monkeypatch.setattr("scheduler.get_http_client", factory, raising=False)

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        captured["client"] = client
        return True

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)
    asyncio.run(
        gather_artifacts_for_callback("e", tmp_path, "http://admin:3105", "t")
    )
    assert captured.get("called") is True
    assert captured.get("client") is shared


def test_gather_no_artifacts_returns_empty(tmp_path):
    assert asyncio.run(
        gather_artifacts_for_callback("e", tmp_path, "http://admin:3105", "t")
    ) == []


def test_gather_upload_exception_is_best_effort(tmp_path, monkeypatch):
    _make_art(tmp_path, "a.png", b"1")

    async def boom(client, admin_base_url, execution_id, item, token):
        raise RuntimeError("network down")

    monkeypatch.setattr(artifacts, "_upload_one", boom)
    # _upload_one 内部吞异常返回 False 的语义由 fake 直接抛模拟最外层保护：
    # gather 本身不应抛出。
    result = asyncio.run(
        gather_artifacts_for_callback("e", tmp_path, "http://admin:3105", "t")
    )
    assert result == []


# --------------------------------------------------------------------------
# ART-NAME-01（本轮审计）：产物名过滤必须与 admin 的权威守卫逐字对齐。
#
# 此前只检查「首尾空白 + 路径分隔符」，于是 `.hidden.txt` / `a b.txt` /
# `x#frag.txt` / `_under.csv` / 超长名等在本地放行、admin 一律 400。
# 其中 `#` 最阴险：httpx 把它当 URL fragment，`x#frag.txt` 实际只上传了 `x`，
# 而清单里仍记 `x#frag.txt` —— DB 挂着一个下载必 404 的条目、真实文件成孤儿，
# 违反本模块「清单只收录实际上传成功的条目」的铁律。
# --------------------------------------------------------------------------

# 与 admin artifacts.constants.ts 的 SAFE_ARTIFACT_NAME_RE 同源的期望表
_ADMIN_SAFE_CASES = [
    ("ok.txt", True),
    ("report.csv", True),
    ("A1_-x.png", True),
    ("a..b.sh", True),
    ("a" * 255, True),
    # 以下 admin 全部 400：
    (".hidden.txt", False),
    ("_under.csv", False),
    ("a b.txt", False),
    ("x#frag.txt", False),
    ("q?x.txt", False),
    ("pct%20.txt", False),
    ("semi;colon.txt", False),
    ("a/b.txt", False),
    ("a\\b.txt", False),
    ("-lead.txt", False),
    ("", False),
    ("a" * 256, False),
]


def test_is_safe_artifact_name_matches_admin_regex():
    for name, expected in _ADMIN_SAFE_CASES:
        assert artifacts.is_safe_artifact_name(name) is expected, name


def test_collect_artifacts_skips_names_admin_would_reject(tmp_path):
    """本地过滤必须与 admin 一致：不合法名不进清单（否则清单会挂 404 条目）。"""
    _make_art(tmp_path, "good.txt", b"1")
    for bad in (".hidden.txt", "x#frag.txt", "_under.csv", "a b.txt"):
        _make_art(tmp_path, bad, b"2")

    names = [i["name"] for i in collect_artifacts(tmp_path)]
    assert names == ["good.txt"]


def test_upload_one_refuses_unsafe_name_without_building_url(monkeypatch):
    """纵深防御：即便绕过 collect 直接投喂非法名，也绝不把原始名拼进 URL。"""
    seen_urls: list[str] = []

    class _FakeResp:
        status_code = 200

    class _FakeClient:
        async def put(self, url, **kwargs):  # pragma: no cover - 不应被调用
            seen_urls.append(url)
            return _FakeResp()

    ok = asyncio.run(
        artifacts._upload_one(
            _FakeClient(),
            "http://admin:3105",
            "e1",
            {"name": "x#frag.txt", "size": 1, "sha256": "x", "path": "p"},
            "tok",
        )
    )
    assert ok is False
    assert seen_urls == []


def test_upload_one_percent_encodes_is_moot_but_fragment_stays_out():
    """确认 `#` 确实会被 httpx 当 fragment —— 这正是必须前置过滤的原因。"""
    req = httpx.Request(
        "PUT", "http://h/api/executions/E/artifacts/x#frag.txt"
    )
    assert req.url.raw_path == b"/api/executions/E/artifacts/x"


# ---------------------------------------------------------------------------
# 发现 3（executor-runtime.md 2026-12-01 第 4 节）：产物阶段同步 sha256 阻塞
# 事件循环 + 20 个文件串行上传。python 侧同构修复：哈希走 asyncio.to_thread，
# 上传走 asyncio.gather + Semaphore(4)，清单顺序必须与 readdir 排序一致。
# 下列 a/b 两条在旧实现上必红（同步哈希 0 拍 / 串行 peak=1）。
# ---------------------------------------------------------------------------
import threading  # noqa: E402  —— 本段测试专用，避免与文件头导入风格冲突


def test_collect_runs_in_worker_thread(tmp_path, monkeypatch):
    """a-1：collect_artifacts（含 hashlib 哈希）必须离开事件循环线程。"""
    _make_art(tmp_path, "a.txt", b"x")
    seen: dict[str, threading.Thread] = {}
    real_collect = artifacts.collect_artifacts

    def wrapper(work_dir):
        seen["thread"] = threading.current_thread()
        return real_collect(work_dir)

    monkeypatch.setattr(artifacts, "collect_artifacts", wrapper)

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        return True

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)
    asyncio.run(
        gather_artifacts_for_callback("exec-1", tmp_path, "http://admin:3105", "tok")
    )
    assert seen["thread"] is not threading.main_thread()


def test_hash_does_not_block_event_loop(tmp_path, monkeypatch):
    """a-2：哈希期间定时器仍在推进（旧实现整段同步 → 0 拍）。"""
    chunk = b"x" * (2 * 1024 * 1024)
    for i in range(MAX_ARTIFACT_COUNT):
        _make_art(tmp_path, f"big_{i:02d}.bin", chunk)

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        return True

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)

    async def scenario() -> tuple[list[dict[str, str]], int]:
        ticks = 0
        stop = asyncio.Event()

        async def ticker() -> None:
            nonlocal ticks
            while not stop.is_set():
                ticks += 1
                await asyncio.sleep(0.001)

        task = asyncio.create_task(ticker())
        await asyncio.sleep(0.01)  # 让 ticker 先上线
        base = ticks
        manifest = await gather_artifacts_for_callback(
            "exec-1", tmp_path, "http://admin:3105", "tok"
        )
        stop.set()
        await task
        return manifest, ticks - base

    manifest, delta = asyncio.run(scenario())
    assert len(manifest) == MAX_ARTIFACT_COUNT
    assert delta > 0


def test_upload_peak_concurrency_capped(tmp_path, monkeypatch):
    """b：20 个文件上传峰值并发 = Semaphore(4)，不再串行、也不放大。"""
    for i in range(MAX_ARTIFACT_COUNT):
        _make_art(tmp_path, f"f_{i:02d}.bin", b"payload")

    state = {"inflight": 0, "peak": 0}

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        state["inflight"] += 1
        state["peak"] = max(state["peak"], state["inflight"])
        try:
            await asyncio.sleep(0.005)
        finally:
            state["inflight"] -= 1
        return True

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)
    manifest = asyncio.run(
        gather_artifacts_for_callback("exec-1", tmp_path, "http://admin:3105", "tok")
    )
    assert len(manifest) == MAX_ARTIFACT_COUNT
    assert state["peak"] == artifacts.ARTIFACT_UPLOAD_CONCURRENCY
    assert state["peak"] <= 4


def test_manifest_order_preserved_under_concurrent_uploads(tmp_path, monkeypatch):
    """c：完成顺序与清单顺序相反时，清单仍按文件名排序（并发不得打乱）。"""
    names = [f"f_{i:02d}.bin" for i in range(MAX_ARTIFACT_COUNT)]
    for n in names:
        _make_art(tmp_path, n, b"payload")

    async def fake_upload(client, admin_base_url, execution_id, item, token):
        idx = int(item["name"][2:4])
        await asyncio.sleep((MAX_ARTIFACT_COUNT - idx) * 0.002)
        return True

    monkeypatch.setattr(artifacts, "_upload_one", fake_upload)
    manifest = asyncio.run(
        gather_artifacts_for_callback("exec-1", tmp_path, "http://admin:3105", "tok")
    )
    assert [m["name"] for m in manifest] == names


# ---------------------------------------------------------------------------
# ARTIFACT-THROTTLE（2026-12-02，executor-runtime 审计）：产物上传请求必须带
# ``x-executor-address``，否则 admin 侧 ``ExecutorAwareThrottlerGuard`` 把这条
# 机器面请求退回**出口 IP** 桶 —— 同 NAT 后 3 台执行器同时收尾（3×20 个产物）
# 即打满全局 60/min，429 又落在「确定性 4xx ⇒ 跳过」分支 ⇒ 产物静默丢弃。
#
#   a) 头值与回调同一表达式（``executor_address_public or executor_address``）；
#   b) 429/4xx 不再静默：warn 一条含 execId、产物名、状态码、脱敏地址，
#      且**不抛**、不 failover（跳过语义不变）。
# ---------------------------------------------------------------------------
import logging  # noqa: E402  —— 本段测试专用


class _RecordingClient:
    """记录每次 outbound 请求的 (url, headers)。"""

    def __init__(self, status_code: int = 200):
        self.status_code = status_code
        self.calls: list[tuple[str, dict]] = []

    async def put(self, url, **kwargs):
        self.calls.append((url, dict(kwargs.get("headers") or {})))
        return httpx.Response(
            self.status_code, request=httpx.Request("PUT", url)
        )


def _item(tmp_path: Path, name: str = "a.png", data: bytes = b"1") -> dict:
    p = _make_art(tmp_path, name, data)
    return {
        "name": name,
        "size": p.stat().st_size,
        "sha256": _sha256_of(p),
        "path": str(p),
    }


def _patch_address(monkeypatch, *, public: str, address: str) -> None:
    import config

    monkeypatch.setattr(config.settings, "executor_address_public", public, raising=False)
    monkeypatch.setattr(config.settings, "executor_address", address, raising=False)


def test_upload_one_sends_executor_address_header(tmp_path, monkeypatch):
    """a：上传请求带 x-executor-address（值与注册地址同源）。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    client = _RecordingClient(200)

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert len(client.calls) == 1
    headers = client.calls[0][1]
    assert headers["x-executor-address"] == "exec-py:8001"
    # 既有鉴权头与 multipart 形态不受影响。
    assert headers["Authorization"] == "Bearer tok"


def test_upload_one_prefers_public_address(tmp_path, monkeypatch):
    """a-2：对外通告地址优先（与回调 x-executor-address 同一表达式）。"""
    _patch_address(monkeypatch, public="public-py:9001", address="exec-py:8001")
    client = _RecordingClient(200)

    asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert client.calls[0][1]["x-executor-address"] == "public-py:9001"


def test_upload_one_omits_header_when_no_address(tmp_path, monkeypatch):
    """a-3：两个地址都空 ⇒ 不发该头（旧配置的形态；会退回 IP 桶，但不得发空值）。"""
    _patch_address(monkeypatch, public="", address="")
    client = _RecordingClient(200)

    asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert "x-executor-address" not in client.calls[0][1]


def test_mask_address_keeps_only_edges():
    assert artifacts._mask_address("exec-py:8001") == "ex***01"
    assert artifacts._mask_address("") == "<none>"
    assert artifacts._mask_address(None) == "<none>"
    assert artifacts._mask_address("abcd") == "***"


def test_upload_one_429_warns_with_context_and_skips(tmp_path, monkeypatch, caplog):
    """b：429 时 warn 含 execId/产物名/状态码/脱敏地址，不抛、不 failover。

    ARTIFACT-RETRY：429 现在会退避重试到上限（3 次尝试），用假时钟避开真实
    等待；不 failover 的语义不变（三次打的是同一个地址）。
    """
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _RecordingClient(429)

    with caplog.at_level(logging.WARNING, logger="artifacts"):
        ok = asyncio.run(  # 不得抛异常（best-effort 铁律）
            artifacts._upload_one(client, "http://admin:3105", "exec-42", _item(tmp_path), "tok")
        )

    assert ok is False
    # 有界：1 次首发 + 2 次重试，且始终打同一个地址（不 failover）。
    assert len(client.calls) == artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS
    assert len({url for url, _h in client.calls}) == 1
    assert clock.sleeps == list(artifacts.ARTIFACT_RETRY_DELAYS)
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "429" in text
    assert "exec-42" in text                 # execId
    assert "a.png" in text                   # 产物名
    assert "x-executor-address=" in text
    assert "ARTIFACT_UPLOAD_THROTTLE_LIMIT" in text  # 可执行的下一步
    # 脱敏：完整地址不得进日志。
    assert "exec-py:8001" not in text
    assert artifacts._mask_address("exec-py:8001") in text


def test_upload_one_other_4xx_warns_without_throttle_hint(tmp_path, monkeypatch, caplog):
    """b-2：其它确定性 4xx 同样带上下文，但不误报成限流。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    client = _RecordingClient(400)

    with caplog.at_level(logging.WARNING, logger="artifacts"):
        ok = asyncio.run(
            artifacts._upload_one(client, "http://admin:3105", "exec-7", _item(tmp_path, "b.csv"), "tok")
        )

    assert ok is False
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "HTTP 400" in text
    assert "exec-7" in text
    assert "b.csv" in text
    assert "ARTIFACT_UPLOAD_THROTTLE_LIMIT" not in text


def test_gather_uploads_carry_executor_address_header(tmp_path, monkeypatch):
    """a-4：gather 全链路上每个产物 PUT 都带该头（不是只在单测桩里带）。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    for i in range(3):
        _make_art(tmp_path, f"f_{i}.txt", b"x")
    client = _RecordingClient(200)

    manifest = asyncio.run(
        gather_artifacts_for_callback(
            "exec-1", tmp_path, "http://admin:3105", "tok", client=client
        )
    )

    assert len(manifest) == 3
    assert client.calls, "应至少有 1 次上传"
    for _url, headers in client.calls:
        assert headers["x-executor-address"] == "exec-py:8001"


# ===========================================================================
# ARTIFACT-RETRY（2026-12-02）：产物上传对 **429 / 503** 做有界退避重试。
#
# 先红后绿：把 artifacts.py 的 `_upload_one` 重试分支删掉、或把
# ``ARTIFACT_RETRY_MAX_ATTEMPTS`` 临时改成 1，用例 a 会在
# ``assert len(client.calls) == 2`` 处转红（实测 1 次）—— 反证 f。
#
#   a) 429 → 成功：恰好 2 次请求，退避 1 次 = 0.2s（表首项，jitter=1）；
#   a-2) 两次失败后成功：退避序列 [0.2, 0.6]（真增长，不是等间隔）；
#   b) ``Retry-After: 2`` ⇒ 用 2s（秒形式 / HTTP-date 两种编码）；
#   c) 连续 429 ⇒ 3 次尝试后放弃、只 warn 一次、不抛、不 failover；
#   d) 400/500 ⇒ 不重试（确定性错误 / 非 429-503）；
#   e) 总预算超限（Retry-After 过大 / 请求本身吃掉预算）⇒ 不再尝试。
# 全部用例用假时钟 + 假休眠：**不真等**。
# ===========================================================================
class _FakeClock:
    """ARTIFACT-RETRY 的假时钟 / 假休眠（monkeypatch 到模块级钩子，不真等）。"""

    ORIGIN = 1_700_000_000.0

    def __init__(self) -> None:
        self.now = self.ORIGIN
        self.sleeps: list[float] = []

    def install(self, monkeypatch, *, random_value: float = 0.5) -> "_FakeClock":
        # random=0.5 ⇒ jitter factor = 1 ⇒ 延迟逐字等于退避表（0.2 / 0.6）。
        monkeypatch.setattr(artifacts, "_now", lambda: self.now)
        monkeypatch.setattr(artifacts, "_random", lambda: random_value)

        async def _fake_sleep(seconds: float) -> None:
            self.sleeps.append(seconds)
            self.now += seconds

        monkeypatch.setattr(artifacts, "_sleep", _fake_sleep)
        return self


class _SequenceClient:
    """按顺序返回 (status, headers)；记录每次 outbound 请求。"""

    def __init__(self, *responses: tuple[int, dict]):
        self.responses = list(responses) or [(200, {})]
        self.calls: list[tuple[str, dict]] = []

    async def put(self, url, **kwargs):
        idx = min(len(self.calls), len(self.responses) - 1)
        self.calls.append((url, dict(kwargs.get("headers") or {})))
        status, headers = self.responses[idx]
        return httpx.Response(status, headers=headers, request=httpx.Request("PUT", url))


def test_retry_429_then_success(tmp_path, monkeypatch):
    """a：429 → 成功。恰好 2 次请求，退避被调用 1 次且 = 0.2s。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((429, {}), (201, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True  # 重试成功后产物入库（不再「一次 429 就丢」）
    assert len(client.calls) == 2
    assert clock.sleeps == [artifacts.ARTIFACT_RETRY_DELAYS[0]]
    # 两次请求打的是同一个地址（429 的桶按执行器/地址分，换地址无益）。
    assert len({url for url, _h in client.calls}) == 1


def test_retry_two_failures_then_success(tmp_path, monkeypatch):
    """a-2：两次 429 后成功 ⇒ 退避序列 [0.2, 0.6]，真增长不是等间隔。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((429, {}), (429, {}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert len(client.calls) == 3
    assert clock.sleeps == list(artifacts.ARTIFACT_RETRY_DELAYS)


def test_retry_503_is_retryable(tmp_path, monkeypatch):
    """a-3：503 同样重试（唯一另一档「等一会儿可能就好」）。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((503, {}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert len(client.calls) == 2
    assert clock.sleeps == [artifacts.ARTIFACT_RETRY_DELAYS[0]]


def test_retry_honours_retry_after_seconds(tmp_path, monkeypatch):
    """b：``Retry-After: 2`` ⇒ 用服务端的 2s（不是本地 0.2s）。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((429, {"retry-after": "2"}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert clock.sleeps == [2.0]


def test_retry_honours_retry_after_http_date(tmp_path, monkeypatch):
    """b-2：``Retry-After`` 用 HTTP-date 编码时同样生效。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    when = datetime.fromtimestamp(_FakeClock.ORIGIN + 2, tz=timezone.utc)
    header = format_datetime(when, usegmt=True)
    client = _SequenceClient((429, {"retry-after": header}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert clock.sleeps == [2.0]


def test_retry_ignores_unparsable_retry_after(tmp_path, monkeypatch):
    """b-3：``Retry-After`` 解析失败 ⇒ 忽略并退回本地退避。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((429, {"retry-after": "not-a-delay"}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is True
    assert clock.sleeps == [artifacts.ARTIFACT_RETRY_DELAYS[0]]


def test_retry_exhausted_after_three_429_warns_once(tmp_path, monkeypatch, caplog):
    """c：连续 429 ⇒ 3 次尝试后放弃，warn 恰好一次、不抛、不 failover。"""
    import logging as _logging

    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _RecordingClient(429)

    with caplog.at_level(_logging.DEBUG, logger="artifacts"):
        ok = asyncio.run(  # 不得抛异常（best-effort 铁律）
            artifacts._upload_one(
                client, "http://admin:3105", "exec-42", _item(tmp_path), "tok"
            )
        )

    assert ok is False
    assert len(client.calls) == artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS  # = 3
    assert clock.sleeps == list(artifacts.ARTIFACT_RETRY_DELAYS)  # 2 段退避
    warns = [
        r.getMessage() for r in caplog.records
        if r.levelno >= _logging.WARNING and "a.png" in r.getMessage()
    ]
    # 不刷屏：中间重试只 debug，最终失败才 warn（且只有一条）。
    assert len(warns) == 1
    assert "HTTP 429" in warns[0]
    assert f"attempt={artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS}/{artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS}" in warns[0]
    debug_msgs = "\n".join(
        r.getMessage() for r in caplog.records if r.levelno == _logging.DEBUG
    )
    assert "200ms 后重试" in debug_msgs
    assert "600ms 后重试" in debug_msgs


def test_no_retry_on_deterministic_400(tmp_path, monkeypatch):
    """d：400 是确定性错误 ⇒ 只发 1 次、不睡。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _RecordingClient(400)

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is False
    assert len(client.calls) == 1
    assert clock.sleeps == []


def test_no_retry_on_500(tmp_path, monkeypatch):
    """d-2：500（非 429/503）不重试，走既有 failover 语义。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _RecordingClient(500)

    asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    # 关键：一次 500 不产生任何退避等待（也不会睡满 10s 预算）。
    assert clock.sleeps == []
    # 尝试总数仍被 ARTIFACT_RETRY_MAX_ATTEMPTS 夹住（换地址不算新预算）。
    assert len(client.calls) <= artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS


def test_retry_after_beyond_budget_skips(tmp_path, monkeypatch, caplog):
    """e：``Retry-After`` 超出剩余预算 ⇒ 不再尝试（只发 1 次）。"""
    import logging as _logging

    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SequenceClient((429, {"retry-after": "30"}))  # 30s ≫ 10s 预算

    with caplog.at_level(_logging.WARNING, logger="artifacts"):
        ok = asyncio.run(
            artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
        )

    assert ok is False
    assert len(client.calls) == 1
    assert clock.sleeps == []  # 明知越界就不睡
    assert any("HTTP 429" in r.getMessage() for r in caplog.records)  # 仍留一条 warn


def test_request_time_consumes_retry_budget(tmp_path, monkeypatch):
    """e-2：重试阶段的请求吃掉预算 ⇒ 放弃（首请求不计入预算）。"""

    class _SlowClient(_SequenceClient):
        async def put(self, url, **kwargs):
            clock.now += 9.9  # 每次请求耗时 9.9s
            return await super().put(url, **kwargs)

    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    client = _SlowClient((429, {}), (429, {}), (200, {}))

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is False
    # 首请求 9.9s（完整 30s 超时，不受预算约束）返回 429 ⇒ 重试预算从此刻起 10s；
    # 第 2 次尝试再耗 9.9s 就顶到边界，600ms 退避已越界 ⇒ 不再发第 3 个请求。
    assert len(client.calls) == 2
    assert clock.sleeps == [artifacts.ARTIFACT_RETRY_DELAYS[0]]
    assert clock.now - _FakeClock.ORIGIN < 40.0


def test_slow_first_request_not_cut_by_retry_budget(tmp_path, monkeypatch):
    """f-1：首请求用完整 30s 超时 —— 40s 的大产物上传不被 10s 重试预算打断。

    回归护栏：若把首请求也夹进重试预算（10s），这条 40s 的上传会被 timeout
    打断 ⇒ 产物丢失、本用例转红。
    """
    state: dict[str, list] = {"timeouts": []}

    class _SlowSuccess:
        async def put(self, url, **kwargs):
            state["timeouts"].append(kwargs.get("timeout"))
            clock.now += 40.0  # 100MB @ 20Mbps ≈ 40s
            return httpx.Response(201, request=httpx.Request("PUT", url))

    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)

    ok = asyncio.run(
        artifacts._upload_one(
            _SlowSuccess(), "http://admin:3105", "e1", _item(tmp_path), "tok"
        )
    )

    assert ok is True
    assert clock.sleeps == []  # 一次都没重试
    # 首请求拿到完整超时（= ARTIFACT_UPLOAD_TIMEOUT_SECONDS），不是 10s 预算。
    assert state["timeouts"] == [artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS]


def test_slow_first_request_then_429_still_retries(tmp_path, monkeypatch):
    """f-2：40s 慢请求之后才 429 ⇒ 重试预算从「决定重试」时刻起算（仍能成功）。"""
    state: dict[str, list] = {"timeouts": []}
    seq = {"n": 0}

    class _SlowThenOk:
        async def put(self, url, **kwargs):
            state["timeouts"].append(kwargs.get("timeout"))
            seq["n"] += 1
            if seq["n"] == 1:
                clock.now += 40.0
                return httpx.Response(429, request=httpx.Request("PUT", url))
            return httpx.Response(201, request=httpx.Request("PUT", url))

    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)

    ok = asyncio.run(
        artifacts._upload_one(
            _SlowThenOk(), "http://admin:3105", "e1", _item(tmp_path), "tok"
        )
    )

    assert ok is True  # 慢请求没吃掉重试额度
    assert clock.sleeps == [artifacts.ARTIFACT_RETRY_DELAYS[0]]
    # 首请求 30s；重试请求被「剩余重试预算」夹到 9.8s（10s - 200ms 退避）。
    assert state["timeouts"][0] == artifacts.ARTIFACT_UPLOAD_TIMEOUT_SECONDS
    assert state["timeouts"][1] == pytest.approx(9.8, abs=0.001)


def test_only_429_and_503_are_retryable():
    """纯函数：只有 429/503 可重试。"""
    assert artifacts.is_retryable_artifact_status(429) is True
    assert artifacts.is_retryable_artifact_status(503) is True
    for status in (200, 201, 400, 401, 403, 404, 409, 413, 422, 500, 502, 504):
        assert artifacts.is_retryable_artifact_status(status) is False


def test_parse_retry_after_variants():
    """纯函数：秒 / HTTP-date / 过去时间 / 垃圾值。"""
    origin_ms = _FakeClock.ORIGIN * 1000.0
    assert artifacts.parse_retry_after_ms("2", origin_ms) == 2000.0
    assert artifacts.parse_retry_after_ms(" 0 ", origin_ms) == 0.0
    future = datetime.fromtimestamp(_FakeClock.ORIGIN + 2, tz=timezone.utc)
    assert artifacts.parse_retry_after_ms(format_datetime(future, usegmt=True), origin_ms) == 2000.0
    past = datetime.fromtimestamp(_FakeClock.ORIGIN - 5, tz=timezone.utc)
    assert artifacts.parse_retry_after_ms(format_datetime(past, usegmt=True), origin_ms) == 0.0
    # 解析失败一律 None ⇒ 调用方退回本地退避（不是「立即重试」）。
    for bad in ("", "   ", "abc", "-1", "1.5", "2s", None):
        assert artifacts.parse_retry_after_ms(bad, origin_ms) is None


def test_retry_delay_bounds_and_jitter():
    """纯函数：退避表 ±20% 的闭区间边界 + Retry-After 优先。"""
    assert artifacts.artifact_retry_delay(1, None, lambda: 0.0) == 0.16
    assert artifacts.artifact_retry_delay(1, None, lambda: 0.5) == 0.2
    assert artifacts.artifact_retry_delay(1, None, lambda: 1.0) == 0.24
    assert artifacts.artifact_retry_delay(2, None, lambda: 0.0) == 0.48
    assert artifacts.artifact_retry_delay(2, None, lambda: 0.5) == 0.6
    assert artifacts.artifact_retry_delay(2, None, lambda: 1.0) == 0.72
    # Retry-After 优先于本地退避。
    assert artifacts.artifact_retry_delay(1, 2000.0, lambda: 1.0) == 2.0
    # 越界随机源被夹取，不会跑出区间。
    assert artifacts.artifact_retry_delay(1, None, lambda: 5.0) == 0.24
    assert artifacts.artifact_retry_delay(1, None, lambda: -5.0) == 0.16


def test_retry_keeps_peak_concurrency_bounded(tmp_path, monkeypatch):
    """契约回归：重试**不放大**并发，在飞请求数恒 ≤ ARTIFACT_UPLOAD_CONCURRENCY。"""
    for i in range(MAX_ARTIFACT_COUNT):
        _make_art(tmp_path, f"f_{i:02d}.bin", b"payload")
    _FakeClock().install(monkeypatch)  # 退避不真等
    state = {"inflight": 0, "peak": 0}
    seen: dict[str, int] = {}

    class _Client:
        async def put(self, url, **kwargs):
            state["inflight"] += 1
            state["peak"] = max(state["peak"], state["inflight"])
            try:
                await asyncio.sleep(0.005)  # 让出事件循环（不是真等退避）
                n = seen[url] = seen.get(url, 0) + 1
                status = 200 if n > 1 else 429
                return httpx.Response(status, request=httpx.Request("PUT", url))
            finally:
                state["inflight"] -= 1

    manifest = asyncio.run(
        gather_artifacts_for_callback(
            "exec-1", tmp_path, "http://admin:3105", "tok", client=_Client()
        )
    )

    assert len(manifest) == MAX_ARTIFACT_COUNT  # 每个产物都靠 1 次重试救回来
    assert state["peak"] == artifacts.ARTIFACT_UPLOAD_CONCURRENCY
    assert state["peak"] <= 4


def test_503_exhausted_falls_over_to_next_admin(tmp_path, monkeypatch):
    """503 耗尽 ⇒ 沿用既有 failover（备用 admin 是另一个端点，额度独立）。

    与 ``__tests__/artifacts-streaming.spec.ts``（node）里「b.txt 主地址 503 后
    仍试了备用地址」同一契约：重试是「同一请求打同一端点」，failover 不是重试。
    """
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    clock = _FakeClock().install(monkeypatch)
    monkeypatch.setattr(
        artifacts, "_candidate_bases", lambda _b: ["http://p/api", "http://b/api"]
    )
    client = _RecordingClient(503)

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is False  # 两端点都 503 ⇒ 仍跳过（best-effort 铁律）
    # 每个端点各 3 次尝试（= ARTIFACT_RETRY_MAX_ATTEMPTS），两个端点都试过。
    assert len(client.calls) == 2 * artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS
    bases = {url.split("/executions/")[0] for url, _h in client.calls}
    assert bases == {"http://p/api", "http://b/api"}
    # 退避按端点重新从表首项开始。
    assert clock.sleeps == list(artifacts.ARTIFACT_RETRY_DELAYS) * 2


def test_429_exhausted_does_not_fail_over(tmp_path, monkeypatch):
    """429 耗尽 ⇒ **不** failover：限流桶按执行器/地址分，换 admin 不会回血。"""
    _patch_address(monkeypatch, public="", address="exec-py:8001")
    _FakeClock().install(monkeypatch)
    monkeypatch.setattr(
        artifacts, "_candidate_bases", lambda _b: ["http://p/api", "http://b/api"]
    )
    client = _RecordingClient(429)

    ok = asyncio.run(
        artifacts._upload_one(client, "http://admin:3105", "e1", _item(tmp_path), "tok")
    )

    assert ok is False
    assert len(client.calls) == artifacts.ARTIFACT_RETRY_MAX_ATTEMPTS
    assert {url.split("/executions/")[0] for url, _h in client.calls} == {"http://p/api"}
