"""R18/task-71：python pull 外层 deadline 的**真服务 e2e**（默认跳过）。

默认不跑：用例真等 45s，且需要 openssl 生成本机自签证书。显式开启：

    ACF_PULL_DEADLINE_E2E=1 .venv/bin/python -m pytest \
        tests/test_pull_deadline_e2e.py -q --no-cov

场景（R17 遗留的边界）：真实 TCP/TLS 服务先在 **TLS 握手（httpx 的
connect 阶段）卡 30s**，握手完成后读请求并**正常 hold 25s**才回 200。
- 修复前（无外层 deadline）：实测总耗时 ≈55.1s，超过 R17 的 50s 上界；
- 修复后（`PULL_REQUEST_DEADLINE_SECONDS=45`）：45.0s 取消在飞请求，
  `_pull_once` 返回 `_PULL_OUTCOME_ERROR`，总耗时 ≤ 50s。

这不是「sleep 替身」：客户端走真实 `request_with_self_heal` + 真实
httpx 网络栈 + 真实 TLS 服务；只有证书是测试自签（verify=False 仅此用例）。
反证：把 `scheduler.PULL_REQUEST_DEADLINE_SECONDS` 临时改成 `None` 再跑本
用例 ⇒ 总耗时 ≈55s、结果从 error 变 idle，断言红。
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket
import ssl
import subprocess
import threading
import time
from unittest.mock import AsyncMock

import httpx
import pytest

import scheduler as scheduler_module

pytestmark = pytest.mark.skipif(
    os.environ.get('ACF_PULL_DEADLINE_E2E') != '1',
    reason='真服务 e2e 默认跳过（真等 45s，需 openssl）；设 ACF_PULL_DEADLINE_E2E=1 开启',
)

CONNECT_DELAY_SECONDS = 30.0  # TLS 握手延迟 = httpx connect 阶段
HOLD_DELAY_SECONDS = 25.0  # 服务端正常长轮询 hold
R17_UPPER_BOUND_SECONDS = 50.0


def _make_self_signed_cert(tmp_path):
    if not shutil.which('openssl'):
        pytest.skip('openssl 不可用，无法构造 TLS 慢握手真服务')
    cert = tmp_path / 'cert.pem'
    key = tmp_path / 'key.pem'
    subprocess.run(
        [
            'openssl', 'req', '-x509', '-newkey', 'rsa:2048',
            '-keyout', str(key), '-out', str(cert), '-days', '1', '-nodes',
            '-subj', '/CN=127.0.0.1',
            '-addext', 'subjectAltName=IP:127.0.0.1',
        ],
        check=True,
        capture_output=True,
    )
    return cert, key


class _SlowConnectThenHoldServer:
    """真实 TCP/TLS 服务：accept 后先卡 TLS 握手 30s，再 hold 25s 后回 200。"""

    def __init__(self, cert, key):
        self._ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self._ctx.load_cert_chain(str(cert), str(key))
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind(('127.0.0.1', 0))
        self._sock.listen(5)
        self.port = self._sock.getsockname()[1]
        self.tls_handshake_done = threading.Event()
        self.request_seen = threading.Event()
        self.error: BaseException | None = None

    def serve_one(self):
        conn = None
        try:
            conn, _ = self._sock.accept()
            # httpx 的 connect timeout 覆盖 TCP connect + TLS 握手：这里在
            # wrap_socket 之前卡 30s，正是「connect 阶段慢 30s」。
            time.sleep(CONNECT_DELAY_SECONDS)
            tls = self._ctx.wrap_socket(conn, server_side=True)
            self.tls_handshake_done.set()
            data = b''
            while b'\r\n\r\n' not in data:
                chunk = tls.recv(65536)
                if not chunk:
                    break
                data += chunk
            self.request_seen.set()
            time.sleep(HOLD_DELAY_SECONDS)
            body = json.dumps(
                {'code': 0, 'message': 'ok', 'data': {'task': None, 'commands': []}}
            ).encode()
            tls.sendall(
                b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
                b'Content-Length: ' + str(len(body)).encode()
                + b'\r\nConnection: close\r\n\r\n' + body
            )
            tls.close()
        except BaseException as exc:  # noqa: BLE001 - 线程内错误带回主线程断言
            self.error = exc
            if conn is not None:
                try:
                    conn.close()
                except OSError:
                    pass

    def close(self):
        try:
            self._sock.close()
        except OSError:
            pass


@pytest.mark.asyncio
async def test_real_slow_connect_plus_normal_hold_is_capped_by_outer_deadline(
    monkeypatch, tmp_path
):
    cert, key = _make_self_signed_cert(tmp_path)
    server = _SlowConnectThenHoldServer(cert, key)
    thread = threading.Thread(target=server.serve_one, daemon=True)
    thread.start()

    monkeypatch.setattr(
        scheduler_module.settings, 'admin_api_url', f'https://127.0.0.1:{server.port}'
    )
    monkeypatch.setattr(scheduler_module.settings, 'admin_api_url_internal', '')
    monkeypatch.setattr(scheduler_module.settings, 'admin_api_url_external', '')
    monkeypatch.setattr(
        scheduler_module, 'get_current_token', AsyncMock(return_value='e2e-token')
    )
    client = httpx.AsyncClient(trust_env=False, timeout=10.0, verify=False)
    monkeypatch.setattr(scheduler_module, 'get_http_client', lambda: client)
    scheduler_module.running_count = 0

    started = time.monotonic()
    try:
        outcome = await scheduler_module._pull_once()
    finally:
        elapsed = time.monotonic() - started
        await client.aclose()
        scheduler_module.running_count = 0
        server.close()

    assert server.error is None, f'服务端线程异常: {server.error!r}'
    assert server.tls_handshake_done.is_set(), '30s 慢 connect 阶段没有完成（用例前提不成立）'
    assert server.request_seen.is_set(), '请求没有到达服务端'
    # 外层 deadline 必须在 45s 触发：早于「30s connect + 25s hold = 55s」的
    # 自然完成线，且不超过 R17 的 50s 上界。
    assert outcome == scheduler_module._PULL_OUTCOME_ERROR
    assert elapsed <= R17_UPPER_BOUND_SECONDS, (
        f'总耗时 {elapsed:.3f}s 超过 R17 的 50s 上界'
    )
    assert elapsed >= 40.0, f'总耗时 {elapsed:.3f}s —— deadline 触发得过早，可能误杀正常 hold'
    assert scheduler_module.get_running_count() == 0
