"""R257/R258：``_OpenFileResponse`` 对 Starlette ``FileResponse`` 私有契约的守卫。

R258 把守卫从「存在即可调用」升级为签名级：

- ``FileResponse.__init__`` 必须接受 ``path`` / ``stat_result`` / ``filename``
  关键字（``_OpenFileResponse`` 构造时按关键字传，``filename`` 经
  ``_serve_download`` → ``**kwargs`` 转发）；
- ``_handle_simple`` 必须是 ``(self, send, send_header_only, send_pathsend)``；
- ``_open_file`` 必须是 async generator（Starlette 1.10 用
  ``@asynccontextmanager`` 包装，直接 ``inspect.isasyncgenfunction`` 为 False，
  需检查 ``__wrapped__``）。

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

HANDLE_SIMPLE_PARAMS = ("send", "send_header_only", "send_pathsend")


def _signature(names, positional_only=(), keyword_only=()):
    """按名字构造签名；``positional_only`` / ``keyword_only`` 指定参数种类。

    Python 的签名顺序要求 POSITIONAL_ONLY 必须排在 POSITIONAL_OR_KEYWORD
    之前，因此把目标参数之前的参数一并降为 POSITIONAL_ONLY。
    """
    names = list(names)
    last_positional_only = max(
        (index for index, name in enumerate(names) if name in positional_only),
        default=-1,
    )
    return inspect.Signature([
        inspect.Parameter(
            name,
            inspect.Parameter.POSITIONAL_ONLY
            if index <= last_positional_only
            else inspect.Parameter.KEYWORD_ONLY
            if name in keyword_only
            else inspect.Parameter.POSITIONAL_OR_KEYWORD,
        )
        for index, name in enumerate(names)
    ])


def _fake_file_response(
    *,
    has_open_file=True,
    open_file_async_gen=True,
    open_file_params=(),
    open_file_keyword_only=(),
    has_handle_simple=True,
    handle_simple_params=HANDLE_SIMPLE_PARAMS,
    handle_simple_keyword_only=(),
    init_params=("path", "stat_result", "filename"),
    init_positional_only=(),
):
    """构造满足/缺少指定契约项的假 FileResponse 类。

    用 ``__signature__`` 表达参数表，避免用真实调用行为掩盖签名检查；fake
    只用于 ``getattr`` / ``inspect.signature``，不会被实例化。
    """
    attrs = {}

    if has_open_file:
        if open_file_async_gen:
            async def _open_file(self, *args, **kwargs):
                yield None
        else:
            def _open_file(self, *args, **kwargs):
                return None
        _open_file.__signature__ = _signature(
            ("self",) + tuple(open_file_params) + tuple(open_file_keyword_only),
            keyword_only=open_file_keyword_only)
        attrs["_open_file"] = _open_file

    if has_handle_simple:
        async def _handle_simple(self, *args, **kwargs):
            return None
        _handle_simple.__signature__ = _signature(
            ("self",) + tuple(handle_simple_params)
            + tuple(handle_simple_keyword_only),
            keyword_only=handle_simple_keyword_only)
        attrs["_handle_simple"] = _handle_simple

    def __init__(self, *args, **kwargs):
        pass
    __init__.__signature__ = _signature(
        ("self",) + tuple(init_params), positional_only=init_positional_only)
    attrs["__init__"] = __init__
    return type("FakeFileResponse", (), attrs)


class TestFileResponseContractR257:
    def test_real_starlette_file_response_passes(self):
        """当前 pin 的 Starlette 1.10.0 必须正常通过，守卫不能误报。"""
        assert m.file_response_contract_problems() == []
        assert m.file_response_contract_problems(m.FileResponse) == []
        assert m.assert_file_response_contract() is None
        assert m.assert_file_response_contract(m.FileResponse) is None
        # 默认参数就是实际的基类，而不是某个副本/别名
        params = inspect.signature(
            m.assert_file_response_contract).parameters
        assert params["cls"].default is m.FileResponse

    @pytest.mark.parametrize("kwargs, expected", [
        pytest.param({"has_open_file": False}, "_open_file", id="missing-open-file"),
        pytest.param({"has_handle_simple": False}, "_handle_simple", id="missing-handle-simple"),
        pytest.param({"init_params": ("path", "filename")}, "stat_result", id="missing-stat-result"),
    ])
    def test_missing_contract_item_fails_and_names_it(self, kwargs, expected):
        """缺任一依赖项都必须 RuntimeError，且错误信息点名缺失项并可操作。"""
        fake_cls = _fake_file_response(**kwargs)
        assert any(expected in problem for problem in
                   m.file_response_contract_problems(fake_cls))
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
        assert any("_open_file" in problem for problem in
                   m.file_response_contract_problems(fake_cls))
        with pytest.raises(RuntimeError, match="_open_file"):
            m.assert_file_response_contract(fake_cls)


class TestFileResponseContractR258:
    def test_real_starlette_1_10_signature_is_what_guard_assumes(self):
        """实测 pin 的 Starlette 1.10.0，守卫假设必须与真实签名一致。"""
        init_parameters = inspect.signature(m.FileResponse.__init__).parameters
        assert tuple(init_parameters)[:2] == ("self", "path")
        for name in ("path", "stat_result", "filename"):
            assert name in init_parameters
            assert (init_parameters[name].kind
                    is not inspect.Parameter.POSITIONAL_ONLY), name
        handle_parameters = inspect.signature(
            m.FileResponse._handle_simple).parameters
        assert tuple(handle_parameters) == ("self",) + HANDLE_SIMPLE_PARAMS
        open_file = m.FileResponse._open_file
        assert tuple(inspect.signature(open_file).parameters) == ("self",)
        # Starlette 1.10 的 @asynccontextmanager 包装层 -> __wrapped__ 才是 async gen
        assert inspect.isasyncgenfunction(open_file.__wrapped__)

    def test_problem_builder_is_pure_and_repeatable(self):
        """纯函数只返回清单：不抛异常、不累积、不依赖调用次数。"""
        fake_cls = _fake_file_response(init_params=("stat_result", "filename"))
        first = m.file_response_contract_problems(fake_cls)
        second = m.file_response_contract_problems(fake_cls)
        assert first == second
        assert any("__init__ 缺少 path 参数" in problem for problem in first)
        assert m.file_response_contract_problems(m.FileResponse) == []

    @pytest.mark.parametrize("init_params, expected", [
        pytest.param(("stat_result", "filename"), "path", id="missing-path"),
        pytest.param(("file_path", "stat_result", "filename"), "path", id="renamed-path"),
        pytest.param(("path", "stat_result"), "filename", id="missing-filename"),
        pytest.param(("path", "stat_result", "file_name"), "filename", id="renamed-filename"),
    ])
    def test_init_keyword_missing_or_renamed_fails_and_names_it(
            self, init_params, expected):
        """``__init__`` 缺/改名 path 或 filename 必须点名，且可操作。"""
        fake_cls = _fake_file_response(init_params=init_params)
        problems = m.file_response_contract_problems(fake_cls)
        assert any(f"__init__ 缺少 {expected} 参数" in problem
                   for problem in problems), problems
        with pytest.raises(RuntimeError) as excinfo:
            m.assert_file_response_contract(fake_cls)
        message = str(excinfo.value)
        assert f"__init__ 缺少 {expected} 参数" in message
        assert "需回归 registry 下载面或升级实现" in message

    @pytest.mark.parametrize("name", ["path", "stat_result", "filename"])
    def test_init_positional_only_keyword_fails_and_names_it(self, name):
        """参数存在但 POSITIONAL_ONLY 时，按关键字构造会 TypeError，必须红。"""
        fake_cls = _fake_file_response(init_positional_only=(name,))
        problems = m.file_response_contract_problems(fake_cls)
        expected = f"__init__ 的 {name} 只能按位置传入（本实现按关键字调用）"
        assert expected in problems, problems
        with pytest.raises(RuntimeError, match=name):
            m.assert_file_response_contract(fake_cls)

    @pytest.mark.parametrize("params", [
        pytest.param(("send", "header_only", "path_send"), id="renamed-params"),
        pytest.param(("send", "send_header_only"), id="missing-param"),
        pytest.param(
            ("send", "send_header_only", "send_pathsend", "extra"),
            id="extra-required-param"),
    ])
    def test_handle_simple_wrong_parameters_fails_and_names_expected(self, params):
        """``_handle_simple`` 必须是三个指定位置参数，错一个都要点名期望签名。"""
        fake_cls = _fake_file_response(handle_simple_params=params)
        problems = m.file_response_contract_problems(fake_cls)
        assert any(
            "_handle_simple" in problem
            and "(send, send_header_only, send_pathsend)" in problem
            for problem in problems
        ), problems
        with pytest.raises(RuntimeError) as excinfo:
            m.assert_file_response_contract(fake_cls)
        message = str(excinfo.value)
        assert "_handle_simple" in message
        assert "(send, send_header_only, send_pathsend)" in message

    def test_handle_simple_extra_required_keyword_only_fails_and_names_it(self):
        """``_handle_simple`` 多一个必需 keyword-only 参数也必须点名。"""
        fake_cls = _fake_file_response(handle_simple_keyword_only=("audit",))
        problems = m.file_response_contract_problems(fake_cls)
        assert any("_handle_simple" in problem and "audit" in problem
                   for problem in problems), problems
        with pytest.raises(RuntimeError) as excinfo:
            m.assert_file_response_contract(fake_cls)
        message = str(excinfo.value)
        assert "_handle_simple" in message
        assert "audit" in message, message

    def test_open_file_not_async_generator_fails_and_names_it(self):
        """``_open_file`` 变成普通同步函数时必须红，不能只查「可调用」。"""
        fake_cls = _fake_file_response(open_file_async_gen=False)
        problems = m.file_response_contract_problems(fake_cls)
        assert any("_open_file" in problem and "异步" in problem
                   for problem in problems), problems
        with pytest.raises(RuntimeError, match="_open_file"):
            m.assert_file_response_contract(fake_cls)

    def test_open_file_required_positional_parameter_fails_and_names_it(self):
        """async generator 但多出必需位置参数（调用约定变了）同样必须红。"""
        fake_cls = _fake_file_response(open_file_params=("path",))
        problems = m.file_response_contract_problems(fake_cls)
        assert any("_open_file" in problem and "path" in problem
                   for problem in problems), problems
        with pytest.raises(RuntimeError, match="_open_file"):
            m.assert_file_response_contract(fake_cls)

    def test_open_file_required_keyword_only_parameter_fails_and_names_it(self):
        """async generator 多一个必需 keyword-only 参数也必须点名。"""
        fake_cls = _fake_file_response(open_file_keyword_only=("scope",))
        problems = m.file_response_contract_problems(fake_cls)
        assert any("_open_file" in problem and "scope" in problem
                   for problem in problems), problems
        with pytest.raises(RuntimeError) as excinfo:
            m.assert_file_response_contract(fake_cls)
        message = str(excinfo.value)
        assert "_open_file" in message
        assert "scope" in message, message

    def test_open_file_response_actual_init_accepts_all_base_keywords(
            self, tmp_path):
        """真实 ``_OpenFileResponse`` → 真实 Starlette 的 path/stat_result/filename 接线。"""
        wrapper_params = inspect.signature(
            m._OpenFileResponse.__init__).parameters
        assert tuple(wrapper_params) == (
            "self", "file_obj", "path", "stat_result", "filename", "kwargs")
        artifact = tmp_path / "demo-1.0.0-py3-none-any.whl"
        artifact.write_bytes(b"payload")
        with artifact.open("rb") as file_obj:
            stat_result = os.fstat(file_obj.fileno())
            response = m._OpenFileResponse(
                file_obj, path=artifact, filename=artifact.name,
                stat_result=stat_result)
            assert response.path == str(artifact)
            assert response.filename == artifact.name
            assert response.stat_result is stat_result
            assert response.headers["content-disposition"] == (
                f'attachment; filename="{artifact.name}"')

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
        for item in ("_open_file", "_handle_simple", "filename", "stat_result"):
            assert item in proc.stdout, proc.stdout

    def test_import_time_guard_rejects_signature_only_drift(self):
        """签名级反证：成员都在、只有 __init__ 关键字改名时 import 也必须红。"""
        script = textwrap.dedent("""
            import os
            os.environ['REGISTRY_USER'] = 'testuser'
            os.environ['REGISTRY_PASS'] = 'testpass'
            import fastapi.responses

            class DriftedFileResponse:
                async def _open_file(self):
                    yield None

                async def _handle_simple(self, send, send_header_only, send_pathsend):
                    return None

                def __init__(self, file_path, *, stat_result_v2=None,
                             filename_v2=None):
                    self.path = file_path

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
        for item in ("path", "stat_result", "filename"):
            assert item in proc.stdout, proc.stdout
