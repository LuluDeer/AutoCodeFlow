"""R257：``_OpenFileResponse`` 对 Starlette ``FileResponse`` 私有契约的守卫。

测试原则：结构红只用传入 fake 类制造，绝不 monkeypatch
``starlette.responses.FileResponse``（全局类被改会让同进程的下载面/TestClient
用例一起失真）。
"""
import inspect
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

os.environ.setdefault("REGISTRY_USER", "testuser")
os.environ.setdefault("REGISTRY_PASS", "testpass")

import main as m  # noqa: E402  (必须在设置凭据环境变量之后导入)


def _fake_file_response(*, has_open_file=True, has_handle_simple=True,
                        has_stat_result=True):
    """构造满足/缺少指定契约项的假 FileResponse 类。"""
    attrs = {}
    if has_open_file:
        attrs["_open_file"] = lambda self: None
    if has_handle_simple:
        attrs["_handle_simple"] = (
            lambda self, send, send_header_only, send_pathsend: None)
    if has_stat_result:
        def __init__(self, path, *, stat_result=None):
            self.path = path
            self.stat_result = stat_result
    else:
        def __init__(self, path):
            self.path = path
    attrs["__init__"] = __init__
    return type("FakeFileResponse", (), attrs)


class TestFileResponseContractR257:
    def test_real_starlette_file_response_passes(self):
        """当前 pin 的 Starlette 1.10.0 必须正常通过，守卫不能误报。"""
        assert m.assert_file_response_contract() is None
        assert m.assert_file_response_contract(m.FileResponse) is None
        # 默认参数就是实际的基类，而不是某个副本/别名
        params = inspect.signature(
            m.assert_file_response_contract).parameters
        assert params["cls"].default is m.FileResponse

    @pytest.mark.parametrize("kwargs, expected", [
        pytest.param({"has_open_file": False}, "_open_file", id="missing-open-file"),
        pytest.param({"has_handle_simple": False}, "_handle_simple", id="missing-handle-simple"),
        pytest.param({"has_stat_result": False}, "stat_result", id="missing-stat-result"),
    ])
    def test_missing_contract_item_fails_and_names_it(self, kwargs, expected):
        """缺任一依赖项都必须 RuntimeError，且错误信息点名缺失项并可操作。"""
        fake_cls = _fake_file_response(**kwargs)
        with pytest.raises(RuntimeError) as excinfo:
            m.assert_file_response_contract(fake_cls)
        message = str(excinfo.value)
        assert "Starlette FileResponse 内部契约变更" in message
        assert "需回归 registry 下载面或升级实现" in message
        assert expected in message, message
        assert "starlette==1.10.0" in message
        assert "FakeFileResponse" in message

    def test_non_callable_contract_item_fails_and_names_it(self):
        """属性存在但不可调用（例如被改成 None）同样算契约破坏。"""
        fake_cls = _fake_file_response()
        fake_cls._open_file = None
        with pytest.raises(RuntimeError, match="_open_file"):
            m.assert_file_response_contract(fake_cls)

    def test_import_time_guard_rejects_drifted_base_class(self):
        """导入期接线反证：基类漂移后 ``import main`` 必须直接 RuntimeError。

        monkeypatch 只发生在独立子进程里，不用全局 Starlette 类污染本进程的
        其它用例（TestClient/下载面）。
        """
        script = textwrap.dedent("""
            import os
            os.environ['REGISTRY_USER'] = 'testuser'
            os.environ['REGISTRY_PASS'] = 'testpass'
            import fastapi.responses

            class DriftedFileResponse:
                def __init__(self, path, *, stat_result_v2=None):
                    self.path = path

            fastapi.responses.FileResponse = DriftedFileResponse
            try:
                import main
            except RuntimeError as exc:
                print('CONTRACT-RED: ' + str(exc))
            else:
                raise SystemExit('main imported without contract error')
        """)
        app_dir = Path(__file__).resolve().parents[1]
        proc = subprocess.run(
            [sys.executable, "-c", script], cwd=str(app_dir),
            capture_output=True, text=True, timeout=30)
        assert proc.returncode == 0, proc.stderr
        assert "CONTRACT-RED: Starlette FileResponse 内部契约变更" in proc.stdout
        for item in ("_open_file", "_handle_simple", "stat_result"):
            assert item in proc.stdout, proc.stdout
