"""Tests for the AutoFlow PyPI registry service."""
import io
import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Set default credentials before importing the app so the module uses them
os.environ.setdefault("REGISTRY_USER", "testuser")
os.environ.setdefault("REGISTRY_PASS", "testpass")


@pytest.fixture()
def tmp_packages_dir(tmp_path, monkeypatch):
    """Override PACKAGES_DIR to an isolated temp directory per test."""
    pkg_dir = tmp_path / "packages"
    pkg_dir.mkdir()
    monkeypatch.setenv("PACKAGES_DIR", str(pkg_dir))
    monkeypatch.setenv("REGISTRY_USER", "testuser")
    monkeypatch.setenv("REGISTRY_PASS", "testpass")
    return pkg_dir


@pytest.fixture()
def client(tmp_packages_dir):
    """Return a TestClient with a fresh packages directory."""
    # Re-import app with patched env vars
    import importlib
    import sys
    # Remove cached module so env vars take effect
    sys.modules.pop("main", None)
    import main as app_module
    # Patch the packages dir on the already-loaded module
    app_module.PACKAGES_DIR = tmp_packages_dir
    app_module.REGISTRY_USER = "testuser"
    app_module.REGISTRY_PASS = "testpass"
    return TestClient(app_module.app)


AUTH = ("testuser", "testpass")
BAD_AUTH = ("bad", "creds")


class TestHealth:
    def test_health_returns_ok(self, client):
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"

    def test_health_no_auth_required(self, client):
        """Health endpoint must be publicly accessible."""
        resp = client.get("/health")
        assert resp.status_code == 200


class TestAuth:
    def test_simple_index_requires_auth(self, client):
        resp = client.get("/simple/")
        assert resp.status_code == 401

    def test_package_index_requires_auth(self, client):
        resp = client.get("/simple/my-pkg/")
        assert resp.status_code in (401, 404)

    def test_download_requires_auth(self, client):
        resp = client.get("/packages/my-pkg/foo-1.0.whl")
        assert resp.status_code in (401, 404)

    def test_upload_requires_auth(self, client):
        resp = client.post("/", data={"name": "pkg", "version": "1.0"},
                           files={"content": ("pkg-1.0.whl", b"data", "application/octet-stream")})
        assert resp.status_code == 401

    def test_bad_credentials_rejected(self, client):
        resp = client.get("/simple/", auth=BAD_AUTH)
        assert resp.status_code == 401
        assert resp.json() == {"detail": "Unauthorized"}
        assert resp.headers["www-authenticate"] == "Basic"

    @pytest.mark.parametrize("authorization", [
        None,
        "Bearer test-token",
        "Basic",
        "Basic ",
        "Basic !!!not-base64!!!",
        "Basic dGVz!dHVzZXI6dGVzdHBhc3M=",
        "Basic " + __import__("base64").b64encode(b"missing-colon").decode(),
        "Basic " + __import__("base64").b64encode("tést:testpass".encode()).decode(),
        "Basic " + __import__("base64").b64encode(b":testpass").decode(),
        "Basic " + __import__("base64").b64encode(b"testuser:").decode(),
    ])
    def test_malformed_basic_auth_matches_bad_credentials(self, client, authorization):
        headers = {} if authorization is None else {"Authorization": authorization}
        malformed = client.get("/simple/", headers=headers)
        bad_credentials = client.get("/simple/", auth=BAD_AUTH)
        assert malformed.status_code == bad_credentials.status_code == 401
        assert malformed.json() == bad_credentials.json() == {"detail": "Unauthorized"}
        assert malformed.headers["www-authenticate"] == bad_credentials.headers["www-authenticate"] == "Basic"

    def test_valid_basic_auth_still_succeeds(self, client):
        resp = client.get("/simple/", auth=AUTH)
        assert resp.status_code == 200


class TestSimpleIndex:
    def test_empty_index(self, client):
        resp = client.get("/simple/", auth=AUTH)
        assert resp.status_code == 200
        assert "Simple Index" in resp.text

    def test_uploaded_package_appears_in_index(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "mypackage", "version": "1.0.0"},
                    files={"content": ("mypackage-1.0.0.whl", b"wheel content", "application/octet-stream")})
        resp = client.get("/simple/", auth=AUTH)
        assert "mypackage" in resp.text

    def test_package_index_lists_files(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "mypackage", "version": "1.0.0"},
                    files={"content": ("mypackage-1.0.0.whl", b"wheel bytes", "application/octet-stream")})
        resp = client.get("/simple/mypackage/", auth=AUTH)
        assert resp.status_code == 200
        assert "mypackage-1.0.0.whl" in resp.text
        # sha256 fragment must be present
        assert "sha256=" in resp.text

    def test_package_index_shows_version_size_time(self, client):
        # FEAT-12: 人类可读增强——版本/体积/时间行；锚点语义不变
        client.post("/", auth=AUTH,
                    data={"name": "richpkg", "version": "1.0.0"},
                    files={"content": ("richpkg-1.0.0-py3-none-any.whl", b"w" * 2048, "application/octet-stream")})
        resp = client.get("/simple/richpkg/", auth=AUTH)
        assert resp.status_code == 200
        # 版本聚合行存在
        assert "1.0.0" in resp.text
        # 体积（>1KB → KB 保留一位小数）
        assert "2.0 KB" in resp.text
        # UTC 时间戳行
        assert "UTC" in resp.text
        # PEP 503 兼容：锚点仍在且带 sha256
        assert 'href="/packages/richpkg/richpkg-1.0.0-py3-none-any.whl#sha256=' in resp.text
        # 计数行
        assert "1 file" in resp.text and "1 version" in resp.text

    def test_simple_index_shows_package_and_file_counts(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "countpkg", "version": "0.2.0"},
                    files={"content": ("countpkg-0.2.0.tar.gz", b"tar bytes", "application/octet-stream")})
        resp = client.get("/simple/", auth=AUTH)
        assert resp.status_code == 200
        assert "countpkg" in resp.text
        # 计数行（包数 + 文件数）
        assert "package" in resp.text and "file" in resp.text
        # PEP 503 兼容：包锚点仍以 /simple/{name}/ 结尾
        assert 'href="/simple/countpkg/"' in resp.text

    def test_missing_package_returns_404(self, client):
        resp = client.get("/simple/nonexistent/", auth=AUTH)
        assert resp.status_code == 404


class TestUpload:
    def test_upload_whl(self, client):
        resp = client.post("/", auth=AUTH,
                           data={"name": "mypkg", "version": "0.1.0"},
                           files={"content": ("mypkg-0.1.0-py3-none-any.whl",
                                             b"fake wheel", "application/octet-stream")})
        assert resp.status_code == 200
        assert "mypkg-0.1.0-py3-none-any.whl" in resp.json()["message"]

    def test_upload_tar_gz(self, client):
        resp = client.post("/", auth=AUTH,
                           data={"name": "mypkg", "version": "0.1.0"},
                           files={"content": ("mypkg-0.1.0.tar.gz",
                                             b"fake sdist", "application/octet-stream")})
        assert resp.status_code == 200

    def test_upload_invalid_format_rejected(self, client):
        resp = client.post("/", auth=AUTH,
                           data={"name": "mypkg", "version": "0.1.0"},
                           files={"content": ("mypkg-0.1.0.exe",
                                             b"malware", "application/octet-stream")})
        assert resp.status_code == 400

    def test_upload_alt_endpoint(self, client):
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "mypkg", "version": "0.2.0"},
                           files={"content": ("mypkg-0.2.0.whl",
                                             b"wheel v2", "application/octet-stream")})
        assert resp.status_code == 200

    def test_name_normalised(self, client):
        """PEP 503: My-Package and my_package should resolve to same dir."""
        client.post("/", auth=AUTH,
                    data={"name": "My_Package", "version": "1.0"},
                    files={"content": ("My_Package-1.0.whl",
                                      b"data", "application/octet-stream")})
        # The normalised name should appear in /simple/
        resp = client.get("/simple/", auth=AUTH)
        assert "my-package" in resp.text

    def test_path_traversal_in_filename_rejected(self, client):
        """Filename with directory components must be stripped safely."""
        resp = client.post("/", auth=AUTH,
                           data={"name": "mypkg", "version": "1.0"},
                           files={"content": ("../evil-1.0.whl",
                                             b"evil", "application/octet-stream")})
        # Either accepted with stripped name or rejected — must NOT write outside packages dir
        if resp.status_code == 200:
            # File should be stored as evil-1.0.whl inside the package dir, not above
            assert "../" not in resp.json().get("message", "")

    # ------------------------------------------------------------------
    # PKG-DIR-01（本轮审计）：上传表单的 `name` 只过 normalize()（PEP 503：
    # 折叠 [-_.]+、转小写），**不剥离前导 `/` 或盘符**。而 pathlib 的
    # `PACKAGES_DIR / seg` 在 seg 为绝对路径时会**整体丢弃**左操作数——
    # 于是 name="/tmp/x"（Linux）或 "C:/tmp/x"（Windows）让制品直接落在
    # PACKAGES_DIR 之外，且 pkg_dir 会 mkdir(parents=True) 主动创建它。
    # 文件名侧的目录分量早已被剥掉，包目录侧此前完全没有对应防护。
    # ------------------------------------------------------------------
    @pytest.mark.parametrize("evil_name", [
        "/tmp/acf-traversal-abs",
        "C:/tmp/acf-traversal-drive",
        "\\\\?\\C:/tmp/acf-traversal-unc",
    ])
    def test_absolute_package_name_rejected(self, client, tmp_packages_dir, evil_name):
        """绝对/带盘符的包名必须被拒，绝不能在 PACKAGES_DIR 之外建目录。"""
        resp = client.post("/", auth=AUTH,
                           data={"name": evil_name, "version": "1.0"},
                           files={"content": ("probe-1.0.whl", b"pwned",
                                              "application/octet-stream")})
        assert resp.status_code == 400
        assert "Invalid package name" in resp.json()["detail"]

    def test_absolute_package_name_creates_nothing_outside(self, client, tmp_packages_dir):
        """反证核心：被拒之后，包根之外不得出现任何新目录/文件。"""
        outside = tmp_packages_dir.parent / "outside-sentinel"
        outside.mkdir()
        before = set(p.name for p in outside.iterdir())

        for evil in ("/tmp/acf-t2", "C:/tmp/acf-t2"):
            client.post("/", auth=AUTH,
                        data={"name": evil, "version": "1.0"},
                        files={"content": ("probe-1.0.whl", b"pwned",
                                           "application/octet-stream")})

        assert set(p.name for p in outside.iterdir()) == before
        # 包根内也不该留下任何痕迹
        assert list(tmp_packages_dir.iterdir()) == []

    @pytest.mark.parametrize("path", ["/", "/upload"])
    def test_alias_shares_the_name_guard(self, client, path):
        """/upload 是 POST / 的薄 alias，必须共享同一道包目录防护。"""
        resp = client.post(path, auth=AUTH,
                           data={"name": "/tmp/acf-t3", "version": "1.0"},
                           files={"content": ("probe-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 400

    @pytest.mark.parametrize("good_name", [
        "mypkg", "My_Package", "my.pkg", "my---pkg", "a&b", "1.0",
    ])
    def test_legitimate_names_still_accepted(self, client, good_name):
        """回归护栏：合法 PEP 503 包名（含大小写/分隔符/&）不受影响。"""
        resp = client.post("/", auth=AUTH,
                           data={"name": good_name, "version": "1.0"},
                           files={"content": ("probe-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200


class TestDownload:
    def test_download_uploaded_file(self, client):
        content = b"real wheel bytes"
        client.post("/", auth=AUTH,
                    data={"name": "dl-pkg", "version": "1.0"},
                    files={"content": ("dl-pkg-1.0.whl", content, "application/octet-stream")})
        resp = client.get("/packages/dl-pkg/dl-pkg-1.0.whl", auth=AUTH)
        assert resp.status_code == 200
        assert resp.content == content

    def test_download_missing_file_returns_404(self, client):
        resp = client.get("/packages/nopackage/nofile-1.0.whl", auth=AUTH)
        assert resp.status_code == 404


class TestDownloadConcurrencyAndHttpSemanticsR254:
    """R254：单次 open 快照、HEAD、Content-Disposition、Range 回归。"""

    @staticmethod
    def _upload(client, name, filename, content=b"r254-bytes"):
        return client.post(
            "/", auth=AUTH,
            data={"name": name, "version": "1.0.0"},
            files={"content": (filename, content, "application/octet-stream")})

    def test_concurrent_delete_after_open_still_serves_full_body(
            self, client, tmp_packages_dir, monkeypatch):
        """R254 反证：删除发生在 handler 快照之后、响应发送之前。

        旧实现 ``f.stat()`` 成功后返回 ``FileResponse(str(f))``，Starlette 在
        响应阶段按路径二次 stat/open；本钩子在该窗口 unlink 后旧实现必 500
        （RuntimeError: File ... does not exist）。新实现已持有 fd，仍须完整
        返回全部字节。
        """
        import main as m
        name = "r254-race"
        filename = "r254-race-1.0.0-py3-none-any.whl"
        content = b"R254-single-open-snapshot-" * 5000
        assert self._upload(client, name, filename, content).status_code == 200
        artifact = tmp_packages_dir / name / filename
        assert artifact.is_file()

        real_audit = m._audit_event
        deleted = []

        def audit_then_unlink(*args, **kwargs):
            real_audit(*args, **kwargs)
            if (kwargs.get("action") == m.AUDIT_ACTION_DOWNLOAD
                    and kwargs.get("result") == "success"):
                artifact.unlink()
                deleted.append(True)

        # 成功审计在 handler 内、响应构造/发送之前——用它作为「stat 之后、
        # 响应之前」的确定性删除点（旧实现的 FileResponse 此刻尚未 open）。
        monkeypatch.setattr(m, "_audit_event", audit_then_unlink)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/packages/{name}/{filename}", auth=AUTH)

        assert deleted == [True], "测试钩子未命中：删除必须发生在 open 之后、响应之前"
        assert not artifact.exists()
        assert resp.status_code == 200, (resp.status_code, resp.text[:200])
        assert resp.content == content
        assert resp.headers["content-length"] == str(len(content))

    def test_directory_named_like_artifact_is_404_not_500(
            self, client, tmp_packages_dir, audit_caplog):
        """非普通文件（目录）仍是 404：fdopen 目录会抛 IsADirectoryError。"""
        import main as m
        package = tmp_packages_dir / "r254-dir"
        artifact = package / "r254-dir-1.0.0-py3-none-any.whl"
        artifact.mkdir(parents=True)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/packages/r254-dir/{artifact.name}", auth=AUTH)
        assert resp.status_code == 404, (resp.status_code, resp.text[:200])
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "not_found"

    def test_head_matches_get_headers_no_body_and_no_success_audit(
            self, client, audit_caplog):
        name = "r254-head"
        filename = "r254-head-1.0.0-py3-none-any.whl"
        content = b"head-content-" * 128
        assert self._upload(client, name, filename, content).status_code == 200

        audit_caplog.clear()
        head = client.head(f"/packages/{name}/{filename}", auth=AUTH)
        assert head.status_code == 200
        assert head.content == b""
        # HEAD 不是下载成功：不传输制品字节，不落 success 审计。
        assert _audit_records(audit_caplog) == []

        get = client.get(f"/packages/{name}/{filename}", auth=AUTH)
        assert get.status_code == 200
        assert get.content == content
        for header in ("content-type", "content-length", "etag",
                       "last-modified", "content-disposition", "accept-ranges"):
            assert head.headers[header] == get.headers[header], header
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "success"
        assert records[0]["size"] == len(content)

    def test_head_requires_auth_and_missing_file_keeps_404_semantics(
            self, client, audit_caplog):
        url = "/packages/r254-none/r254-none-1.0.0-py3-none-any.whl"
        assert client.head(url).status_code == 401
        audit_caplog.clear()
        resp = client.head(url, auth=AUTH)
        assert resp.status_code == 404
        assert resp.content == b""
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["action"] == "registry.pypi.download"
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "not_found"

    def test_content_disposition_ascii_is_attachment_filename(self, client):
        name = "r254-cd-ascii"
        filename = "r254-cd-ascii-1.0.0-py3-none-any.whl"
        assert self._upload(client, name, filename).status_code == 200
        resp = client.get(f"/packages/{name}/{filename}", auth=AUTH)
        assert resp.status_code == 200
        disposition = resp.headers["content-disposition"]
        assert disposition == f'attachment; filename="{filename}"'
        assert "\r" not in disposition and "\n" not in disposition
        assert resp.headers["content-type"] == "application/octet-stream"

    def test_content_disposition_non_ascii_uses_rfc5987_filename_star(self, client):
        from urllib.parse import quote
        name = "r254-cd-unicode"
        filename = "café-1.0.0-py3-none-any.whl"
        assert self._upload(client, name, filename).status_code == 200
        resp = client.get(f"/packages/{name}/{quote(filename)}", auth=AUTH)
        assert resp.status_code == 200
        disposition = resp.headers["content-disposition"]
        assert disposition == "attachment; filename*=utf-8''caf%C3%A9-1.0.0-py3-none-any.whl"
        assert disposition.isascii(), "头值必须是 ASCII（RFC 5987 百分号编码）"
        assert "\r" not in disposition and "\n" not in disposition

    @pytest.mark.parametrize("payload", [
        'evil"name-1.0.0-py3-none-any.whl',
        "evil\r\nX-Injected: yes-1.0.0-py3-none-any.whl",
        "evil\nX-Injected: yes-1.0.0-py3-none-any.whl",
    ])
    def test_download_filename_cannot_inject_headers(self, client, payload):
        """引号/CRLF 文件名在下载闸按 404 拒，绝不进入响应头。"""
        from urllib.parse import quote
        resp = client.get(
            f"/packages/r254-inject/{quote(payload, safe='')}", auth=AUTH)
        assert resp.status_code == 404
        assert "x-injected" not in resp.headers
        assert "content-disposition" not in resp.headers

    def test_range_request_still_returns_206_with_expected_headers(self, client):
        name = "r254-range"
        filename = "r254-range-1.0.0-py3-none-any.whl"
        content = b"0123456789"
        assert self._upload(client, name, filename, content).status_code == 200
        url = f"/packages/{name}/{filename}"
        resp = client.get(url, headers={"Range": "bytes=2-5"}, auth=AUTH)
        assert resp.status_code == 206
        assert resp.content == b"2345"
        assert resp.headers["content-range"] == f"bytes 2-5/{len(content)}"
        assert resp.headers["content-length"] == "4"
        assert resp.headers["accept-ranges"] == "bytes"
        full = client.get(url, auth=AUTH)
        for header in ("etag", "last-modified", "content-type",
                       "content-disposition"):
            assert resp.headers[header] == full.headers[header], header

    def test_unsatisfiable_range_still_returns_416(self, client):
        name = "r254-range416"
        filename = "r254-range416-1.0.0-py3-none-any.whl"
        content = b"0123456789"
        assert self._upload(client, name, filename, content).status_code == 200
        resp = client.get(
            f"/packages/{name}/{filename}",
            headers={"Range": "bytes=999-1000"}, auth=AUTH)
        assert resp.status_code == 416
        assert resp.headers["content-range"] == f"bytes */{len(content)}"


# ------------------------------------------------------------------------------
# NETOPT-5⑥: 读取路径（package_index / download_package）此前直接
# ``PACKAGES_DIR / normalize(name)``，包名安全闸 is_safe_package_name 只有
# 上传侧在调用。Windows 主机上 ``Path("C:/base") / "C:foo"`` 会丢弃左操作数
# （pathlib 语义），读取路径可落包根之外。两个读取端点现在对非法包名按
# 404 处理（与既有 404 形态一致，对 pip 不可区分）。
#
# 断言分两层：
# - HTTP 层：盘符/绝对名请求 404 的对外契约。注：`C:foo` 这类盘符名在
#   NTFS 上不可能作为目录存在，无闸时 exists() 也是 False → 404，故 HTTP
#   层无法单独区分「闸拒绝」与「路径不存在」；
# - 函数级：直接以非法名调用端点函数（绕过路由器对路径段的约束），
#   无闸时 ``PACKAGES_DIR / ".."`` 与 ``PACKAGES_DIR / "a/b"`` 可被预置为
#   真实存在的目录 → 无闸版本会把父目录/越权目录内容当包索引返回、把
#   包根之外的文件当制品下载 —— 有牙的反证差异。
# ------------------------------------------------------------------------------
class TestReadPathNameGate:
    @pytest.mark.parametrize("evil_name", [
        "C:foo",        # Windows 盘符相对形态：pathlib 丢根的经典形态
        "C:/tmp/x",     # 盘符绝对路径
        r"\\?\C:/tmp/x",  # UNC/长路径前缀
        "/tmp/x",       # POSIX 绝对路径
    ])
    def test_package_index_rejects_unsafe_names(self, client, evil_name):
        assert client.get(f"/simple/{evil_name}/", auth=AUTH).status_code == 404

    @pytest.mark.parametrize("evil_name", ["C:foo", "C:/tmp/x", "/tmp/x"])
    def test_download_rejects_unsafe_names(self, client, evil_name):
        assert client.get(
            f"/packages/{evil_name}/probe-1.0.whl", auth=AUTH
        ).status_code == 404

    def _bare_request(self):
        from starlette.requests import Request
        return Request({"type": "http", "method": "GET",
                        "headers": [], "query_string": b""})

    # 注：`..` 不构成读取路径威胁——normalize() 先把 `..` 折叠为 `-`
    # （PEP 503 语义），is_safe_package_name 的 `.`/`..` 分支只对「绕过
    # normalize 直接调用」的形态兜底，故有牙用例使用归一化后仍含分隔符
    # 的 `a/b` 形态（纵深防御分支）：无闸时 PACKAGES_DIR/a/b 可被预置为
    # 真实存在的目录/文件 → 索引照渲染、文件照下载；有闸时 404。

    def test_package_index_separator_name_cannot_read_nested_dir(
        self, tmp_packages_dir, monkeypatch
    ):
        import main as app_module
        from fastapi import HTTPException
        # 端点读的是模块属性：与 client fixture 同法 patch 到隔离目录
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        nested = tmp_packages_dir / "a" / "b"
        nested.mkdir(parents=True)
        (nested / "evil-1.0-py3-none-any.whl").write_bytes(b"x")
        with pytest.raises(HTTPException) as ei:
            app_module.package_index("a/b", self._bare_request(), _user="t")
        assert ei.value.status_code == 404

    def test_download_separator_name_cannot_fetch_nested_file(
        self, tmp_packages_dir, monkeypatch
    ):
        import main as app_module
        from fastapi import HTTPException
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        nested = tmp_packages_dir / "a" / "b"
        nested.mkdir(parents=True)
        (nested / "evil-1.0.whl").write_bytes(b"leak")
        with pytest.raises(HTTPException) as ei:
            # request 形参随 P2-2 下载审计加入（同 _bare_request 桩）
            app_module.download_package("a/b", "evil-1.0.whl",
                                        self._bare_request(), _user="t")
        assert ei.value.status_code == 404

    def test_gate_function_rejects_dot_and_dotdot(self):
        """is_safe_package_name 对 `.` / `..` 的兜底（防御 normalize 被
        改动后重新放行相对分量的纵深）。"""
        from main import is_safe_package_name
        assert not is_safe_package_name(".")
        assert not is_safe_package_name("..")
        assert is_safe_package_name("-")  # normalize("..") 的无害折叠产物

    def test_read_path_creates_nothing_outside(self, client, tmp_packages_dir):
        """读取路径的非法包名不得在包根之外创建/触碰任何目录。"""
        outside = tmp_packages_dir.parent / "outside-read-sentinel"
        outside.mkdir()
        before = set(p.name for p in outside.iterdir())

        client.get("/simple/C:foo/", auth=AUTH)
        client.get("/packages/C:foo/probe-1.0.whl", auth=AUTH)

        assert set(p.name for p in outside.iterdir()) == before
        assert list(tmp_packages_dir.iterdir()) == []

    def test_legitimate_read_paths_still_work(self, client):
        """合法回归：上传后 /simple/{name}/ 与 /packages/... 照常工作。"""
        client.post("/", auth=AUTH,
                    data={"name": "gate-ok", "version": "1.0"},
                    files={"content": ("gate_ok-1.0-py3-none-any.whl", b"ok",
                                       "application/octet-stream")})
        assert client.get("/simple/gate-ok/", auth=AUTH).status_code == 200
        resp = client.get("/packages/gate-ok/gate_ok-1.0-py3-none-any.whl", auth=AUTH)
        assert resp.status_code == 200
        assert resp.content == b"ok"


class TestNormalize:
    """Unit tests for the normalize() helper."""

    def test_normalize_lowercases(self):
        from main import normalize
        assert normalize("MyPkg") == "mypkg"

    def test_normalize_replaces_separators(self):
        from main import normalize
        assert normalize("my-pkg") == "my-pkg"
        assert normalize("my_pkg") == "my-pkg"
        assert normalize("my.pkg") == "my-pkg"
        assert normalize("my---pkg") == "my-pkg"


class TestHashSidecar:
    """N18: index-page sha256 anchors come from upload-time sidecars."""

    def test_upload_writes_sidecar(self, client, tmp_packages_dir):
        import hashlib
        payload = b"sidecar wheel bytes"
        resp = client.post("/", auth=AUTH,
                           data={"name": "sc-pkg", "version": "1.0.0"},
                           files={"content": ("sc-pkg-1.0.0.whl", payload, "application/octet-stream")})
        assert resp.status_code == 200
        sidecar = tmp_packages_dir / "sc-pkg" / "sc-pkg-1.0.0.whl.sha256"
        assert sidecar.is_file()
        assert sidecar.read_text().strip() == hashlib.sha256(payload).hexdigest()

    def test_index_anchor_matches_sidecar(self, client, tmp_packages_dir):
        import hashlib
        payload = b"anchor bytes"
        client.post("/", auth=AUTH,
                    data={"name": "sc-pkg", "version": "1.0.0"},
                    files={"content": ("sc-pkg-1.0.0.whl", payload, "application/octet-stream")})
        resp = client.get("/simple/sc-pkg/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={hashlib.sha256(payload).hexdigest()}" in resp.text

    def test_index_reads_sidecar_not_file(self, client, tmp_packages_dir):
        """Out-of-band file mutation must not change the advertised hash:
        proof the index serves the sidecar value, never re-hashes the file."""
        import hashlib
        payload = b"original bytes"
        client.post("/", auth=AUTH,
                    data={"name": "sc-pkg", "version": "1.0.0"},
                    files={"content": ("sc-pkg-1.0.0.whl", payload, "application/octet-stream")})
        artifact = tmp_packages_dir / "sc-pkg" / "sc-pkg-1.0.0.whl"
        artifact.write_bytes(b"tampered out-of-band")
        resp = client.get("/simple/sc-pkg/", auth=AUTH)
        assert f"#sha256={hashlib.sha256(payload).hexdigest()}" in resp.text
        assert f"#sha256={hashlib.sha256(b'tampered out-of-band').hexdigest()}" not in resp.text

    def test_sidecar_not_listed_in_index(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "sc-pkg", "version": "1.0.0"},
                    files={"content": ("sc-pkg-1.0.0.whl", b"x", "application/octet-stream")})
        resp = client.get("/simple/sc-pkg/", auth=AUTH)
        assert ".sha256" not in resp.text.replace("#sha256=", "")
        assert "sc-pkg-1.0.0.whl.sha256" not in resp.text

    def test_missing_sidecar_backfilled_lazily(self, client, tmp_packages_dir):
        """Legacy artifacts without a sidecar still get a correct hash, and
        the sidecar is written on first index access."""
        import hashlib
        pkg = tmp_packages_dir / "legacy"
        pkg.mkdir(parents=True)
        payload = b"legacy wheel content"
        (pkg / "legacy-1.0.0.whl").write_bytes(payload)
        assert not (pkg / "legacy-1.0.0.whl.sha256").exists()

        resp = client.get("/simple/legacy/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={hashlib.sha256(payload).hexdigest()}" in resp.text
        sidecar = pkg / "legacy-1.0.0.whl.sha256"
        assert sidecar.is_file()
        assert sidecar.read_text().strip() == hashlib.sha256(payload).hexdigest()

    def test_invalid_utf8_sidecar_index_200_and_rewritten(
            self, client, tmp_packages_dir):
        """R261: 非法 UTF-8 sidecar 曾让 Path.read_text 抛 UnicodeDecodeError
        （旧实现只捕 OSError）⇒ 索引面 500。现应与缺失/非法 hex 同语义：
        索引 200、宣告真实文件哈希、sidecar 被重写为合法内容。"""
        import hashlib
        pkg = tmp_packages_dir / "bad-utf8"
        pkg.mkdir(parents=True)
        payload = b"utf8 hostile wheel bytes"
        artifact = pkg / "bad-utf8-1.0.whl"
        artifact.write_bytes(payload)
        sc = artifact.with_name(artifact.name + ".sha256")
        sc.write_bytes(b"\xff\xfe" + b"0" * 62)  # 非法 UTF-8
        real = hashlib.sha256(payload).hexdigest()

        resp = client.get("/simple/bad-utf8/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={real}" in resp.text
        assert sc.read_text().strip() == real

    def test_valid_sidecar_still_served_without_rehash(
            self, tmp_packages_dir, monkeypatch):
        """R261: 正常 sidecar 仍 200，且走快路径——每文件仅额外 stat，
        零全文件重算（重算调用计数为 0）。"""
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        pkg = tmp_packages_dir / "valid-sc"
        pkg.mkdir()
        payload = b"valid sidecar bytes"
        artifact = pkg / "valid-sc-1.0.whl"
        artifact.write_bytes(payload)
        real = hashlib.sha256(payload).hexdigest()
        artifact.with_name(artifact.name + ".sha256").write_text(real)

        calls = []
        real_hash = m.hash_file_streamed

        def counting_hash(path):
            calls.append(path)
            return real_hash(path)

        monkeypatch.setattr(m, "hash_file_streamed", counting_hash)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get("/simple/valid-sc/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={real}" in resp.text
        assert calls == [], "正确 sidecar 不得触发全文件重算"


class TestUploadDedup:
    """N21: duplicate (name, filename) uploads are hash-checked, never silently overwritten."""

    def test_reupload_same_content_is_idempotent_200(self, client, tmp_packages_dir):
        payload = b"retry me"
        for _ in range(2):
            resp = client.post("/", auth=AUTH,
                               data={"name": "dup-pkg", "version": "1.0.0"},
                               files={"content": ("dup-pkg-1.0.0.whl", payload, "application/octet-stream")})
            assert resp.status_code == 200
        artifact = tmp_packages_dir / "dup-pkg" / "dup-pkg-1.0.0.whl"
        assert artifact.read_bytes() == payload

    def test_reupload_different_content_rejected_409(self, client, tmp_packages_dir):
        original = b"published artifact"
        resp = client.post("/", auth=AUTH,
                           data={"name": "dup-pkg", "version": "1.0.0"},
                           files={"content": ("dup-pkg-1.0.0.whl", original, "application/octet-stream")})
        assert resp.status_code == 200
        resp = client.post("/", auth=AUTH,
                           data={"name": "dup-pkg", "version": "1.0.0"},
                           files={"content": ("dup-pkg-1.0.0.whl", b"evil replacement", "application/octet-stream")})
        assert resp.status_code == 409
        assert "sha256" in resp.json()["detail"]
        # Original artifact and its sidecar must be untouched
        artifact = tmp_packages_dir / "dup-pkg" / "dup-pkg-1.0.0.whl"
        assert artifact.read_bytes() == original
        assert artifact.with_name(artifact.name + ".sha256").read_text().strip() == \
            __import__("hashlib").sha256(original).hexdigest()

    def test_failed_reupload_leaves_no_temp_files(self, client, tmp_packages_dir):
        client.post("/", auth=AUTH,
                    data={"name": "dup-pkg", "version": "1.0.0"},
                    files={"content": ("dup-pkg-1.0.0.whl", b"v1", "application/octet-stream")})
        client.post("/", auth=AUTH,
                    data={"name": "dup-pkg", "version": "1.0.0"},
                    files={"content": ("dup-pkg-1.0.0.whl", b"v2", "application/octet-stream")})
        leftovers = [f.name for f in (tmp_packages_dir / "dup-pkg").iterdir()
                     if f.name.endswith(".upload")]
        assert leftovers == []

    def test_alt_endpoint_shares_dedup(self, client):
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "dup-pkg", "version": "1.0.0"},
                           files={"content": ("dup-pkg-1.0.0.whl", b"same", "application/octet-stream")})
        assert resp.status_code == 200
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "dup-pkg", "version": "1.0.0"},
                           files={"content": ("dup-pkg-1.0.0.whl", b"changed", "application/octet-stream")})
        assert resp.status_code == 409


class TestConcurrentUpload:
    """N30 (R8): concurrent same-name uploads are first-write-wins via
    os.link's atomic create — the old exists()-precheck + os.replace had a
    TOCTOU window where two racing writers both passed the check and the
    later replace silently clobbered the earlier artifact."""

    @staticmethod
    def _upload(client, payload, name="race-pkg", filename="race-pkg-1.0.0.whl"):
        return client.post("/", auth=AUTH,
                           data={"name": name, "version": "1.0.0"},
                           files={"content": (filename, payload, "application/octet-stream")})

    def test_concurrent_different_content_exactly_one_wins(self, client, tmp_packages_dir):
        """Two threads upload different bytes under the same filename:
        exactly one 200 + one 409, and the surviving artifact is whole
        (never a torn or silently-overwritten mix)."""
        import hashlib
        import threading

        a, b = b"content-alpha-payload", b"content-beta-payload"
        barrier = threading.Barrier(2)
        results = {}

        def worker(key, payload):
            barrier.wait()
            results[key] = self._upload(client, payload).status_code

        t1 = threading.Thread(target=worker, args=("a", a))
        t2 = threading.Thread(target=worker, args=("b", b))
        t1.start()
        t2.start()
        t1.join(timeout=30)
        t2.join(timeout=30)

        assert sorted(results.values()) == [200, 409]
        winner = a if results["a"] == 200 else b
        artifact = tmp_packages_dir / "race-pkg" / "race-pkg-1.0.0.whl"
        assert artifact.read_bytes() == winner
        sidecar = artifact.with_name(artifact.name + ".sha256")
        assert sidecar.read_text().strip() == hashlib.sha256(winner).hexdigest()
        # no temp upload files left behind by the loser
        leftovers = [f.name for f in (tmp_packages_dir / "race-pkg").iterdir()
                     if f.name.endswith(".upload")]
        assert leftovers == []

    def test_concurrent_same_content_both_succeed(self, client, tmp_packages_dir):
        """Identical bytes racing are idempotent: winner 200, loser sees the
        same sha256 and also gets 200 (unchanged)."""
        import threading

        payload = b"identical wheel bytes"
        barrier = threading.Barrier(2)
        results = {}

        def worker(key):
            barrier.wait()
            results[key] = self._upload(client, payload).status_code

        threads = [threading.Thread(target=worker, args=(k,)) for k in ("a", "b")]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)

        assert results == {"a": 200, "b": 200}
        artifact = tmp_packages_dir / "race-pkg" / "race-pkg-1.0.0.whl"
        assert artifact.read_bytes() == payload

    def test_stale_precheck_cannot_bypass_the_guard(self, client, tmp_packages_dir, monkeypatch):
        """Deterministic TOCTOU regression: force Path.exists() to lie
        (simulating the racing writer that passed the pre-check before the
        winner published). The old code trusted the pre-check and silently
        overwrote via os.replace; the os.link path must still return 409 and
        leave the published artifact untouched."""
        import hashlib

        original = b"published-original"
        assert self._upload(client, original).status_code == 200

        monkeypatch.setattr(Path, "exists", lambda self: False)
        resp = self._upload(client, b"evil-replacement")
        assert resp.status_code == 409
        assert "sha256" in resp.json()["detail"]

        artifact = tmp_packages_dir / "race-pkg" / "race-pkg-1.0.0.whl"
        assert artifact.read_bytes() == original
        assert artifact.with_name(artifact.name + ".sha256").read_text().strip() == \
            hashlib.sha256(original).hexdigest()


class TestUploadSizeLimit:
    """S10: direct uploads are capped at 50 MB (parity with the admin-api
    proxy's multer limit). Exceeding it returns 413 and leaves no partial
    artifact — neither the destination nor a leftover .upload temp file."""

    def test_oversized_upload_rejected_413(self, client, tmp_packages_dir, monkeypatch):
        import main as app_module
        # Two chunks: the first fits, the second crosses the cumulative cap.
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES",
                            app_module.HASH_CHUNK_SIZE + 1)
        chunk = b"x" * app_module.HASH_CHUNK_SIZE
        payload = chunk + chunk  # 2 MiB > 1 MiB + 1 cap
        resp = client.post("/", auth=AUTH,
                           data={"name": "big-pkg", "version": "1.0"},
                           files={"content": ("big-pkg-1.0.whl", payload,
                                              "application/octet-stream")})
        assert resp.status_code == 413

    def test_oversized_upload_leaves_no_partial_file(self, client, tmp_packages_dir, monkeypatch):
        import main as app_module
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES",
                            app_module.HASH_CHUNK_SIZE + 1)
        chunk = b"x" * app_module.HASH_CHUNK_SIZE
        payload = chunk + chunk
        client.post("/", auth=AUTH,
                    data={"name": "big-pkg", "version": "1.0"},
                    files={"content": ("big-pkg-1.0.whl", payload,
                                       "application/octet-stream")})
        # No published artifact, no sidecar, no .upload temp leftover.
        # B-6：Content-Length 预检短路后**连包目录都不会创建**（此前 handler
        # 内 pkg_dir 先建目录、流式累计才触发 413）——目录可能不存在，存在则
        # 必须为空；用 glob（对不存在目录返回空）而非 iterdir。
        pkg = tmp_packages_dir / "big-pkg"
        assert not (pkg / "big-pkg-1.0.whl").exists()
        assert not (pkg / "big-pkg-1.0.whl.sha256").exists()
        leftovers = [f.name for f in pkg.glob("*")
                     if f.name.endswith(".upload")]
        assert leftovers == []
        assert list(pkg.glob("*")) == [], \
            "only the (pre-created) empty package dir may exist — no files"

    def test_upload_just_under_limit_succeeds(self, client, tmp_packages_dir, monkeypatch):
        """Boundary: a payload exactly at the cap must still be accepted
        (cumulative total, not > cap)."""
        import hashlib
        import main as app_module
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES", 8)
        payload = b"12345678"  # exactly 8 bytes == cap
        resp = client.post("/", auth=AUTH,
                           data={"name": "edge-pkg", "version": "1.0"},
                           files={"content": ("edge-pkg-1.0.whl", payload,
                                              "application/octet-stream")})
        assert resp.status_code == 200
        artifact = tmp_packages_dir / "edge-pkg" / "edge-pkg-1.0.whl"
        assert artifact.read_bytes() == payload
        assert artifact.with_name(artifact.name + ".sha256").read_text().strip() == \
            hashlib.sha256(payload).hexdigest()


class TestEggRejected:
    """S11: the .egg contract is removed from the registry to match the
    admin-api proxy whitelist (.whl/.tar.gz/.zip only)."""

    @pytest.mark.parametrize("path", ["/", "/upload"])
    def test_egg_upload_rejected(self, client, path):
        resp = client.post(path, auth=AUTH,
                           data={"name": "legacy-egg", "version": "1.0"},
                           files={"content": ("legacy-egg-1.0.egg", b"egg bytes",
                                              "application/octet-stream")})
        assert resp.status_code == 400

    def test_all_still_accepted_formats_unchanged(self, client):
        for fname in ("fmt-pkg-1.0.whl", "fmt-pkg-1.0.tar.gz", "fmt-pkg-1.0.zip"):
            resp = client.post("/", auth=AUTH,
                               data={"name": "fmt-pkg", "version": "1.0"},
                               files={"content": (fname, b"fmt bytes",
                                                  "application/octet-stream")})
            assert resp.status_code == 200, fname


class TestRootIndex:
    """FEAT-12: GET / 人类可读落地页（HTML 索引 + 服务信息）。"""

    def test_root_requires_auth(self, client):
        # S9 一致性：索引面一律要求认证，/ 不应是匿名枚举入口
        resp = client.get("/")
        assert resp.status_code == 401

    def test_root_returns_html_with_service_info(self, client):
        resp = client.get("/", auth=AUTH)
        assert resp.status_code == 200
        assert resp.headers["content-type"] == "text/html; charset=utf-8"
        # 服务信息：标题 + 简短说明 + pip 用法
        assert "AutoFlow PyPI Registry" in resp.text
        assert "PEP 503" in resp.text
        assert "pip install" in resp.text

    def test_root_lists_packages_with_links_to_simple(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "homepage-pkg", "version": "1.0.0"},
                    files={"content": ("homepage-pkg-1.0.0.whl", b"x",
                                       "application/octet-stream")})
        resp = client.get("/", auth=AUTH)
        assert "homepage-pkg" in resp.text
        assert 'href="/simple/homepage-pkg/"' in resp.text
        # 包数量
        assert "1 个包" in resp.text

    def test_root_lists_packages_alphabetically(self, client):
        for name, fname in (("beta-pkg", "beta-pkg-1.0.0.whl"),
                            ("alpha-pkg", "alpha-pkg-1.0.0.whl")):
            client.post("/", auth=AUTH,
                        data={"name": name, "version": "1.0.0"},
                        files={"content": (fname, b"x",
                                           "application/octet-stream")})
        resp = client.get("/", auth=AUTH)
        assert resp.text.index("alpha-pkg") < resp.text.index("beta-pkg")

    def test_root_empty_state(self, client):
        resp = client.get("/", auth=AUTH)
        assert resp.status_code == 200
        assert "暂无" in resp.text

    def test_root_no_external_resources(self, client):
        """零外部资源：离线私服不得引用任何 CDN/远程脚本/字体。"""
        client.post("/", auth=AUTH,
                    data={"name": "offline-pkg", "version": "1.0.0"},
                    files={"content": ("offline-pkg-1.0.0.whl", b"x",
                                       "application/octet-stream")})
        for path in ("/", "/simple/", "/simple/offline-pkg/"):
            resp = client.get(path, auth=AUTH)
            lower = resp.text.lower()
            assert "<script" not in lower
            assert "<link " not in lower
            assert 'src="http' not in lower
            assert "url(" not in lower
            assert "cdn." not in lower

    def test_index_pages_cache_headers(self, client):
        # 缓存取舍：no-cache——索引必须在 CI 上传后立即可见，陈旧索引会让
        # pip 漏掉刚推送的版本；页面为 KB 级静态拼装，回源代价可忽略。
        client.post("/", auth=AUTH,
                    data={"name": "cache-pkg", "version": "1.0.0"},
                    files={"content": ("cache-pkg-1.0.0.whl", b"x",
                                       "application/octet-stream")})
        for path in ("/", "/simple/", "/simple/cache-pkg/"):
            resp = client.get(path, auth=AUTH)
            assert resp.headers["cache-control"] == "no-cache"

    def test_index_pages_content_type(self, client):
        client.post("/", auth=AUTH,
                    data={"name": "ct-pkg", "version": "1.0.0"},
                    files={"content": ("ct-pkg-1.0.0.whl", b"x",
                                       "application/octet-stream")})
        for path in ("/", "/simple/", "/simple/ct-pkg/"):
            resp = client.get(path, auth=AUTH)
            assert resp.headers["content-type"] == "text/html; charset=utf-8"


class TestIndexEscaping:
    """FEAT-12 XSS 加固：包名/文件名/版本号来自用户上传，normalize() 不剥离
    <>&'" 等字符，HTML 输出必须全部转义。"""

    def test_render_functions_escape_malicious_names(self):
        # 单测注入：渲染层 escape 验证（不依赖文件系统对 <> 的支持，
        # Windows 测试环境无法创建含 < 的目录名）
        import main as app_module

        html = app_module._render_root_index(
            ['<script>alert("xss")</script>&pkg'], 3)
        assert "<script>" not in html
        assert "&lt;script&gt;" in html
        assert 'href="/simple/&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;pkg/"' in html

        html = app_module._render_simple_index(
            ['<img src=x onerror=alert(1)>'], [1], 1)
        assert "<img " not in html
        assert "&lt;img" in html

        html = app_module._render_package_index(
            "evil&pkg",
            [("1.0<2", '<script>alert(1)</script>-1.0.whl',
              "a" * 64, "1 B", "2026-01-01 00:00")],
            1, 1)
        assert "<script>" not in html
        assert "&lt;script&gt;alert(1)&lt;/script&gt;-1.0.whl" in html
        assert "#sha256=" + "a" * 64 in html  # sha256 为服务端计算的 hex，不受影响

    def test_page_title_escapes_package_name(self, client, tmp_packages_dir):
        # Windows/Linux 均合法的 & 注入：目录直接落盘（绕过上传层），
        # GET /simple/x&y/ 的路径参数反射进 <h1>/<title> 时必须转义
        pkg = tmp_packages_dir / "x&y"
        pkg.mkdir()
        (pkg / "x&y-1.0.0.zip").write_bytes(b"payload")
        resp = client.get("/simple/x&y/", auth=AUTH)
        assert resp.status_code == 200
        assert "<title>Links for x&amp;y</title>" in resp.text
        assert "<h1>Links for x&amp;y</h1>" in resp.text
        # 未转义的原始形式不得出现在任何标题/文本位置
        assert "Links for x&y<" not in resp.text

    def test_index_escapes_uploaded_filenames(self, client):
        # 文件名同样可控（上传层只校验扩展名）：& 必须转义
        resp = client.post("/", auth=AUTH,
                           data={"name": "esc-pkg", "version": "1.0"},
                           files={"content": ("esc-pkg-1.0-&.zip", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        page = client.get("/simple/esc-pkg/", auth=AUTH)
        assert "esc-pkg-1.0-&amp;.zip" in page.text
        # 锚点 href 仍完整（转义后的实体在属性内，pip/浏览器解析一致）
        assert 'href="/packages/esc-pkg/esc-pkg-1.0-&amp;.zip#sha256=' in page.text
        root = client.get("/", auth=AUTH)
        assert "esc-pkg" in root.text
        assert "esc-pkg-1.0-&" not in root.text  # 根页不含文件名，原始 & 不泄漏

    def test_simple_index_escapes_package_names(self, client, tmp_packages_dir):
        pkg = tmp_packages_dir / "a&b"
        pkg.mkdir()
        (pkg / "a&b-1.0.0.zip").write_bytes(b"payload")
        resp = client.get("/simple/", auth=AUTH)
        assert 'href="/simple/a&amp;b/">a&amp;b</a>' in resp.text

    def test_root_escapes_package_names(self, client, tmp_packages_dir):
        pkg = tmp_packages_dir / "a&b"
        pkg.mkdir()
        (pkg / "a&b-1.0.0.zip").write_bytes(b"payload")
        resp = client.get("/", auth=AUTH)
        assert 'href="/simple/a&amp;b/">a&amp;b</a>' in resp.text


class TestPackageIndexPipCompat:
    """FEAT-12 回归护栏：/simple/<name>/ 的锚点结构必须保持 pip 消费兼容
    （admin-api parsePypiIndex 也按 <a> 锚点文本解析包名）。"""

    def test_anchor_structure_survives_html_upgrade(self, client):
        import hashlib
        import re
        payload = b"compat bytes"
        client.post("/", auth=AUTH,
                    data={"name": "compat-pkg", "version": "1.0.0"},
                    files={"content": ("compat-pkg-1.0.0-py3-none-any.whl",
                                       payload, "application/octet-stream")})
        resp = client.get("/simple/compat-pkg/", auth=AUTH)
        assert resp.status_code == 200
        assert resp.headers["content-type"] == "text/html; charset=utf-8"
        # pip 消费契约：href 指向 /packages/<file> 且带 sha256 片段
        expected_sha = hashlib.sha256(payload).hexdigest()
        assert (f'href="/packages/compat-pkg/compat-pkg-1.0.0-py3-none-any.whl'
                f'#sha256={expected_sha}"') in resp.text
        # 锚点文本仍为纯文件名（无内嵌标签），正则解析器可提取
        m = re.search(r'<a[^>]*>([^<]+)</a>', resp.text)
        assert m is not None
        assert m.group(1) == "compat-pkg-1.0.0-py3-none-any.whl"

    def test_simple_index_anchor_structure_survives_html_upgrade(self, client):
        import re
        client.post("/", auth=AUTH,
                    data={"name": "compat-idx", "version": "1.0.0"},
                    files={"content": ("compat-idx-1.0.0.whl", b"x",
                                       "application/octet-stream")})
        resp = client.get("/simple/", auth=AUTH)
        assert 'href="/simple/compat-idx/"' in resp.text
        m = re.search(r'<a[^>]*>([^<]+)</a>', resp.text)
        assert m is not None
        assert m.group(1) == "compat-idx"

    def test_version_sort_survives_unparseable_version(self, client):
        # 回归：此前 _version_key 对混合 int/str 段会抛 TypeError——文件名
        # 解析不出版本号（得 "-"）与正常版本同页排序即 500
        client.post("/", auth=AUTH,
                    data={"name": "sort-pkg", "version": "1.0"},
                    files={"content": ("sort-pkg-1.0.0.zip", b"x",
                                       "application/octet-stream")})
        client.post("/", auth=AUTH,
                    data={"name": "sort-pkg", "version": "1.0"},
                    files={"content": ("weird.zip", b"y",
                                       "application/octet-stream")})
        resp = client.get("/simple/sort-pkg/", auth=AUTH)
        assert resp.status_code == 200
        assert "1.0.0" in resp.text
        assert "weird.zip" in resp.text


# E-10（DEEP_REVIEW 0ef3bbe）：fail-closed 凭据守卫——未配置 REGISTRY_PASS
# 或仍用内置默认弱口令时拒绝启动（sys.exit(1)），而非 warn-and-continue。
class TestFailClosedCredentials:
    def test_exits_when_no_registry_pass(self, monkeypatch, tmp_path):
        monkeypatch.delenv("REGISTRY_PASS", raising=False)
        monkeypatch.delenv("ALLOW_DEFAULT_CREDS", raising=False)
        monkeypatch.setenv("REGISTRY_USER", "autoflow")
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        import sys
        sys.modules.pop("main", None)
        with pytest.raises(SystemExit) as exc_info:
            import main  # noqa: F401
        assert exc_info.value.code == 1

    def test_exits_when_default_credentials(self, monkeypatch, tmp_path):
        monkeypatch.setenv("REGISTRY_USER", "autoflow")
        monkeypatch.setenv("REGISTRY_PASS", "autoflow123")
        monkeypatch.delenv("ALLOW_DEFAULT_CREDS", raising=False)
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        import sys
        sys.modules.pop("main", None)
        with pytest.raises(SystemExit) as exc_info:
            import main  # noqa: F401
        assert exc_info.value.code == 1

    def test_starts_with_allow_default_creds(self, monkeypatch, tmp_path):
        monkeypatch.setenv("REGISTRY_USER", "autoflow")
        monkeypatch.setenv("REGISTRY_PASS", "autoflow123")
        monkeypatch.setenv("ALLOW_DEFAULT_CREDS", "1")
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        import sys
        sys.modules.pop("main", None)
        import main as app_module
        assert app_module.REGISTRY_PASS == "autoflow123"

    def test_starts_with_custom_credentials(self, monkeypatch, tmp_path):
        monkeypatch.setenv("REGISTRY_USER", "customuser")
        monkeypatch.setenv("REGISTRY_PASS", "custompass")
        monkeypatch.delenv("ALLOW_DEFAULT_CREDS", raising=False)
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        import sys
        sys.modules.pop("main", None)
        import main as app_module
        assert app_module.REGISTRY_USER == "customuser"
        assert app_module.REGISTRY_PASS == "custompass"


# R33（AUDIT-PLATFORM F2）：弱口令黑名单覆盖「仓库发布过的样例 + 常见占位」，
# 不只是 E-10 内置那一对。ALLOW_DEFAULT_CREDS=1 仅保留内置默认对/空密码的
# 本地开发豁免，不能绕过新黑名单。
class TestWeakCredentialBlacklistR33:
    @staticmethod
    def _reload_with_env(monkeypatch, tmp_path, user, password, allow_default=None):
        monkeypatch.setenv("REGISTRY_USER", user)
        monkeypatch.setenv("REGISTRY_PASS", password)
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        if allow_default is None:
            monkeypatch.delenv("ALLOW_DEFAULT_CREDS", raising=False)
        else:
            monkeypatch.setenv("ALLOW_DEFAULT_CREDS", allow_default)
        import sys
        sys.modules.pop("main", None)

    def _assert_rejected(self, monkeypatch, tmp_path, capsys, user, password,
                         allow_default=None):
        self._reload_with_env(monkeypatch, tmp_path, user, password, allow_default)
        with pytest.raises(SystemExit) as exc_info:
            import main  # noqa: F401
        assert exc_info.value.code == 1
        err = capsys.readouterr().err
        # 可操作：点名两个环境变量 + 要求强口令
        assert "REGISTRY_USER" in err
        assert "REGISTRY_PASS" in err
        assert "strong" in err.lower()
        # 安全：错误信息绝不回显实际口令（含样例字面量）
        if password.strip():
            assert password not in err
        return err

    @pytest.mark.parametrize("user,password", [
        ("admin", "change_me"),          # 仓库 .env.example 曾发布的样例
        ("admin", "changeme"),
        ("admin", "Change_Me!"),
        ("admin", "password"),
        ("admin", "admin"),
        ("admin", "admin123"),
        ("registry-bot", "autoflow"),
        ("registry-bot", "autoflow123"),
        ("registry-bot", "Autoflow@2026"),
        ("registry-bot", "password123"),
        ("registry-bot", "P@ssw0rd123"),
        ("registry-bot", "registry-bot123"),
    ])
    def test_weak_or_placeholder_credentials_rejected(
            self, monkeypatch, tmp_path, capsys, user, password):
        self._assert_rejected(monkeypatch, tmp_path, capsys, user, password)

    def test_empty_password_rejected(self, monkeypatch, tmp_path, capsys):
        err = self._assert_rejected(monkeypatch, tmp_path, capsys, "admin", "")
        assert "empty" in err.lower()

    def test_whitespace_password_rejected(self, monkeypatch, tmp_path, capsys):
        self._assert_rejected(monkeypatch, tmp_path, capsys, "admin", "   ")

    def test_empty_username_rejected(self, monkeypatch, tmp_path, capsys):
        self._assert_rejected(monkeypatch, tmp_path, capsys, "",
                              "Kj8#vQ2m!Zx9Lp4wT6")

    @pytest.mark.parametrize("user,password", [
        ("pypi-svc", "Kj8#vQ2m!Zx9Lp4wT6"),
        ("registry-ops", "Qz7-Vt2-Mp9-Xr4Wn8K"),
        ("ops", "N0t-A-W3ak-Pl4ceh0lder!"),
    ])
    def test_strong_password_still_starts(
            self, monkeypatch, tmp_path, user, password):
        self._reload_with_env(monkeypatch, tmp_path, user, password)
        import main as app_module
        assert app_module.REGISTRY_USER == user
        assert app_module.REGISTRY_PASS == password

    @pytest.mark.parametrize("user,password", [
        ("admin", "change_me"),
        ("admin", "password"),
        ("registry-bot", "autoflow"),
        ("registry-bot", "autoflow123"),
        ("registry-bot", "changeme"),
    ])
    def test_allow_default_creds_cannot_bypass_weak_blacklist(
            self, monkeypatch, tmp_path, capsys, user, password):
        self._assert_rejected(monkeypatch, tmp_path, capsys, user, password,
                              allow_default="1")

    def test_allow_default_creds_only_exempts_builtin_pair(
            self, monkeypatch, tmp_path, capsys):
        # 既有豁免只认精确的 autoflow/autoflow123（见 TestFailClosedCredentials）；
        # 同一用户名的其它弱变体仍被新黑名单拒绝。
        self._assert_rejected(monkeypatch, tmp_path, capsys,
                              "autoflow", "autoflow1234", allow_default="1")


# ---------------------------------------------------------------------------
# E-39（DEEP_REVIEW 0ef3bbe）：CORS 从 allow_origins=["*"] 收紧为显式白名单
# （env REGISTRY_CORS_ORIGINS），未配置时不挂 CORS 中间件。
# ---------------------------------------------------------------------------


class TestCorsLockdownE39:
    """Basic-auth 接口配 `*` 收益为零（浏览器不会跨域携带 Basic 凭据），却把
    预检面开放给任意站点；pip/twine 根本不走 CORS。"""

    @staticmethod
    def _fresh_client(monkeypatch, tmp_path, origins):
        pkg = tmp_path / "packages"
        pkg.mkdir(exist_ok=True)
        monkeypatch.setenv("PACKAGES_DIR", str(pkg))
        monkeypatch.setenv("REGISTRY_USER", "testuser")
        monkeypatch.setenv("REGISTRY_PASS", "testpass")
        if origins is None:
            monkeypatch.delenv("REGISTRY_CORS_ORIGINS", raising=False)
        else:
            monkeypatch.setenv("REGISTRY_CORS_ORIGINS", origins)
        import sys
        sys.modules.pop("main", None)
        import main as app_module
        app_module.PACKAGES_DIR = pkg
        app_module.REGISTRY_USER = "testuser"
        app_module.REGISTRY_PASS = "testpass"
        return TestClient(app_module.app)

    def test_no_cors_headers_when_unconfigured(self, monkeypatch, tmp_path):
        client = self._fresh_client(monkeypatch, tmp_path, None)

        resp = client.get("/health", headers={"Origin": "http://evil.example"})

        assert "access-control-allow-origin" not in {k.lower() for k in resp.headers}

    def test_wildcard_origin_is_never_emitted(self, monkeypatch, tmp_path):
        client = self._fresh_client(monkeypatch, tmp_path, None)

        resp = client.options("/simple/", headers={
            "Origin": "http://evil.example",
            "Access-Control-Request-Method": "GET",
        })

        assert resp.headers.get("access-control-allow-origin") != "*"

    def test_allowlisted_origin_is_echoed(self, monkeypatch, tmp_path):
        client = self._fresh_client(monkeypatch, tmp_path, "http://localhost:5176")

        resp = client.options("/simple/", headers={
            "Origin": "http://localhost:5176",
            "Access-Control-Request-Method": "GET",
        })

        assert resp.headers.get("access-control-allow-origin") == "http://localhost:5176"

    def test_non_allowlisted_origin_is_refused(self, monkeypatch, tmp_path):
        client = self._fresh_client(monkeypatch, tmp_path, "http://localhost:5176")

        resp = client.options("/simple/", headers={
            "Origin": "http://evil.example",
            "Access-Control-Request-Method": "GET",
        })

        assert resp.headers.get("access-control-allow-origin") is None

    def test_multiple_origins_are_parsed_and_trimmed(self, monkeypatch, tmp_path):
        client = self._fresh_client(
            monkeypatch, tmp_path, " http://localhost:5176 , http://localhost:4173 ")

        for origin in ("http://localhost:5176", "http://localhost:4173"):
            resp = client.options("/simple/", headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            })
            assert resp.headers.get("access-control-allow-origin") == origin


# ---------------------------------------------------------------------------
# E-39（续）：POST / 是唯一实现（twine 契约），/upload 是它的薄 alias——
# 鉴权、格式白名单、体积上限、sha256 sidecar、409 防覆盖必须完全一致。
# ---------------------------------------------------------------------------


class TestUploadEndpointAliasE39:
    def test_both_endpoints_share_the_response_shape(self, client):
        root = client.post("/", auth=AUTH,
                           data={"name": "alias-a", "version": "1.0.0"},
                           files={"content": ("alias-a-1.0.0.whl", b"a-bytes",
                                              "application/octet-stream")})
        alias = client.post("/upload", auth=AUTH,
                            data={"name": "alias-b", "version": "1.0.0"},
                            files={"content": ("alias-b-1.0.0.whl", b"b-bytes",
                                               "application/octet-stream")})

        assert root.status_code == alias.status_code == 200
        assert set(root.json()) == set(alias.json()) == {"message", "package", "version"}
        assert root.json()["message"] == "Uploaded alias-a-1.0.0.whl"
        assert alias.json()["message"] == "Uploaded alias-b-1.0.0.whl"

    def test_alias_requires_the_same_auth(self, client):
        resp = client.post("/upload", data={"name": "pkg", "version": "1.0"},
                           files={"content": ("pkg-1.0.whl", b"data",
                                              "application/octet-stream")})

        assert resp.status_code == 401
        assert resp.json() == {"detail": "Unauthorized"}

    def test_alias_rejects_non_basic_schemes(self, client):
        resp = client.post("/upload", headers={"Authorization": "Bearer nope"},
                           data={"name": "pkg", "version": "1.0"},
                           files={"content": ("pkg-1.0.whl", b"data",
                                              "application/octet-stream")})

        assert resp.status_code == 401

    def test_alias_shares_the_size_cap(self, client, tmp_path, monkeypatch):
        import main as app_module
        monkeypatch.setattr(app_module, "MAX_UPLOAD_BYTES", 4)

        resp = client.post("/upload", auth=AUTH,
                           data={"name": "big-alias", "version": "1.0"},
                           files={"content": ("big-alias-1.0.whl", b"123456789",
                                              "application/octet-stream")})

        assert resp.status_code == 413

    def test_alias_shares_the_format_whitelist(self, client):
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "fmt-alias", "version": "1.0"},
                           files={"content": ("fmt-alias-1.0.egg", b"egg",
                                              "application/octet-stream")})

        assert resp.status_code == 400
        assert "Invalid package format" in resp.json()["detail"]

    def test_alias_writes_the_same_sidecar_and_index_entry(self, client, tmp_packages_dir):
        import hashlib
        payload = b"alias sidecar bytes"
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "alias-sc", "version": "2.0.0"},
                           files={"content": ("alias-sc-2.0.0.whl", payload,
                                              "application/octet-stream")})
        assert resp.status_code == 200

        sidecar = tmp_packages_dir / "alias-sc" / "alias-sc-2.0.0.whl.sha256"
        assert sidecar.read_text().strip() == hashlib.sha256(payload).hexdigest()
        index = client.get("/simple/alias-sc/", auth=AUTH)
        assert f"#sha256={hashlib.sha256(payload).hexdigest()}" in index.text

    def test_alias_and_root_are_the_same_resource(self, client, tmp_packages_dir):
        """同一 (name, filename) 先走 / 再走 /upload：命中同一个 409 防覆盖闸，
        证明两个路径写的是同一份存储而不是两套逻辑。"""
        payload = b"same artifact"
        assert client.post("/", auth=AUTH,
                           data={"name": "alias-same", "version": "1.0.0"},
                           files={"content": ("alias-same-1.0.0.whl", payload,
                                              "application/octet-stream")}).status_code == 200

        resp = client.post("/upload", auth=AUTH,
                           data={"name": "alias-same", "version": "1.0.0"},
                           files={"content": ("alias-same-1.0.0.whl", b"different",
                                              "application/octet-stream")})

        assert resp.status_code == 409
        assert "sha256" in resp.json()["detail"]
        artifact = tmp_packages_dir / "alias-same" / "alias-same-1.0.0.whl"
        assert artifact.read_bytes() == payload


# ---------------------------------------------------------------------------
# D1-P2-4：GET / 与 GET /simple/ 此前裸用 PACKAGES_DIR.iterdir()——目录被删/
# 不可读时迭代直接抛 OSError → 500。两处现已共用带 OSError 守卫且排序的
# _all_package_dirs()。这里钉死守卫行为：枚举失败返回空列表而非上抛，且
# 正常 listing 保持按名排序。
# ---------------------------------------------------------------------------
class TestAllPackageDirsGuard:
    def test_iterdir_oserror_returns_empty_list(self, monkeypatch):
        import main as app_module

        class _BoomDir:
            def iterdir(self):
                raise OSError("permission denied on packages dir")

        monkeypatch.setattr(app_module, "PACKAGES_DIR", _BoomDir())
        assert app_module._all_package_dirs() == []

    def test_normal_listing_sorted_by_name(self, tmp_packages_dir, monkeypatch):
        import main as app_module
        # 端点读的是模块属性——与 client fixture 同法 patch 到隔离目录。
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        (tmp_packages_dir / "b-pkg").mkdir()
        (tmp_packages_dir / "a-pkg").mkdir()
        (tmp_packages_dir / "c-pkg").mkdir()
        names = [d.name for d in app_module._all_package_dirs()]
        assert names == ["a-pkg", "b-pkg", "c-pkg"]

    def test_root_and_simple_endpoints_survive_broken_enumeration(self, client, monkeypatch):
        """端点层反证：枚举失败时 / 与 /simple/ 不再 500，而是渲染空索引(200)。"""
        import main as app_module

        class _BoomDir:
            def iterdir(self):
                raise OSError("removed")

        monkeypatch.setattr(app_module, "PACKAGES_DIR", _BoomDir())
        for path in ("/", "/simple/"):
            resp = client.get(path, auth=AUTH)
            assert resp.status_code == 200, f"{path} must not 500 on broken enumeration"


# ---------------------------------------------------------------------------
# B-4②: 根索引（/ 与 /simple/）单次遍历扫描——listing / 计数 / 校验器三处
# 消费同一份 _scan_package_entries() 结果（此前同一请求最多扫两三遍盘）。
# ---------------------------------------------------------------------------


class TestScanPackageEntries:
    def test_scan_sorted_with_file_counts(self, tmp_packages_dir, monkeypatch):
        import main as app_module
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        (tmp_packages_dir / "b-pkg").mkdir()
        (tmp_packages_dir / "a-pkg").mkdir()
        (tmp_packages_dir / "a-pkg" / "a-1.0.whl").write_bytes(b"x")
        (tmp_packages_dir / "a-pkg" / "a-1.0.whl.sha256").write_text("0" * 64)
        (tmp_packages_dir / "a-pkg" / "a-1.1.whl.upload").write_text("in-flight")
        entries = app_module._scan_package_entries()
        assert [e[0] for e in entries] == ["a-pkg", "b-pkg"]
        # sidecar / .upload 不计入（is_meta_file 语义保持）
        assert entries[0][3] == 1
        assert entries[1][3] == 0

    def test_root_state_composition_unchanged(self, tmp_packages_dir, monkeypatch):
        """ETag 组成：root-{max mtime_ns}-{dirs}-{files}，latest 取目录与
        制品的秒级最大 mtime（R260 把 ETag 从整数秒升级到纳秒，避免同秒重建
        命中旧 304；Last-Modified 仍为秒）。"""
        import main as app_module
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        (tmp_packages_dir / "pkg").mkdir()
        (tmp_packages_dir / "pkg" / "p-1.0.whl").write_bytes(b"y")
        entries = app_module._scan_package_entries()
        etag, latest = app_module._root_state_from_entries(entries)
        dir_stat = (tmp_packages_dir / "pkg").stat()
        file_stat = (tmp_packages_dir / "pkg" / "p-1.0.whl").stat()
        assert etag == (
            f'W/"root-{max(dir_stat.st_mtime_ns, file_stat.st_mtime_ns)}-1-1"')
        assert int(latest) == int(max(dir_stat.st_mtime, file_stat.st_mtime))

    def test_empty_root_uses_zero_latest(self, tmp_packages_dir, monkeypatch):
        """空仓回归：无包时 latest=0（max 的 default 分支），ETag 为 root-0-0-0。"""
        import main as app_module
        monkeypatch.setattr(app_module, "PACKAGES_DIR", tmp_packages_dir)
        etag, latest = app_module._root_state_from_entries(
            app_module._scan_package_entries())
        assert etag == 'W/"root-0-0-0"'
        assert latest == 0.0


# ---------------------------------------------------------------------------
# B-4①: DELETE /admin/packages/{name} —— 制品生命周期最小管理面（整包删除）。
# ---------------------------------------------------------------------------


class TestPackageDeletion:
    @staticmethod
    def _upload(client, name="del-pkg", filename="del-pkg-1.0.0.whl"):
        return client.post("/", auth=AUTH,
                           data={"name": name, "version": "1.0.0"},
                           files={"content": (filename, b"delete me",
                                              "application/octet-stream")})

    def test_delete_returns_204_and_removes_artifacts_and_sidecar(self, client, tmp_packages_dir):
        import hashlib
        assert self._upload(client).status_code == 200
        resp = client.delete("/admin/packages/del-pkg", auth=AUTH)
        assert resp.status_code == 204
        assert resp.content == b""
        # 包目录整体移除：制品、sha256 sidecar 与任何残留一并消失
        assert not (tmp_packages_dir / "del-pkg").exists()
        assert not (tmp_packages_dir / "del-pkg" / "del-pkg-1.0.0.whl.sha256").exists()

    def test_delete_requires_auth(self, client):
        assert self._upload(client).status_code == 200
        resp = client.delete("/admin/packages/del-pkg")
        assert resp.status_code == 401
        # 未删成：索引面仍在
        assert client.get("/simple/del-pkg/", auth=AUTH).status_code == 200

    def test_delete_missing_package_returns_404(self, client):
        resp = client.delete("/admin/packages/nonexistent", auth=AUTH)
        assert resp.status_code == 404

    def test_delete_unsafe_name_returns_404(self, client):
        # NETOPT-5⑥ 同闸同语义：非法名 404，不泄露闸的存在
        assert client.delete("/admin/packages/C:foo", auth=AUTH).status_code == 404

    def test_deleted_package_disappears_from_indexes(self, client):
        self._upload(client)
        for path in ("/", "/simple/"):
            assert "del-pkg" in client.get(path, auth=AUTH).text
        assert client.delete("/admin/packages/del-pkg", auth=AUTH).status_code == 204
        for path in ("/", "/simple/"):
            assert "del-pkg" not in client.get(path, auth=AUTH).text
        assert client.get("/simple/del-pkg/", auth=AUTH).status_code == 404

    def test_index_validators_change_after_deletion(self, client):
        """O-26 语义回归：删除改变 ETag——缓存端不会拿到陈旧索引。"""
        self._upload(client)
        before = client.get("/simple/", auth=AUTH).headers["etag"]
        assert client.delete("/admin/packages/del-pkg", auth=AUTH).status_code == 204
        after = client.get("/simple/", auth=AUTH).headers["etag"]
        assert before != after

    def test_delete_then_reupload_same_name_succeeds(self, client, tmp_packages_dir):
        """生命周期闭环：删除释放包名后可重新上传（409 闸只挡未删除的覆盖）。"""
        payload = b"v1 bytes"
        assert client.post("/", auth=AUTH, data={"name": "cycle-pkg", "version": "1.0"},
                           files={"content": ("cycle-pkg-1.0.whl", payload,
                                              "application/octet-stream")}).status_code == 200
        assert client.delete("/admin/packages/cycle-pkg", auth=AUTH).status_code == 204
        resp = client.post("/", auth=AUTH, data={"name": "cycle-pkg", "version": "2.0"},
                           files={"content": ("cycle-pkg-2.0.whl", payload,
                                              "application/octet-stream")})
        assert resp.status_code == 200
        assert (tmp_packages_dir / "cycle-pkg" / "cycle-pkg-2.0.whl").is_file()

    def test_delete_normalizes_name(self, client, tmp_packages_dir):
        # My_Pkg → my-pkg 归一化删除，与上传/索引侧同语义
        assert client.post("/", auth=AUTH, data={"name": "My_Pkg", "version": "1.0"},
                           files={"content": ("my-pkg-1.0.whl", b"x",
                                              "application/octet-stream")}).status_code == 200
        assert client.delete("/admin/packages/My_Pkg", auth=AUTH).status_code == 204
        assert not (tmp_packages_dir / "my-pkg").exists()


# ---------------------------------------------------------------------------
# B-6: upload 面的 Content-Length 预检中间件——超限 413 短路，不进入
# multipart 解析（此前 50MB 上限要等 handler 逐块累加才判）。
# ---------------------------------------------------------------------------


class TestContentLengthPrecheck:
    OVERSIZED = str(999 * 1024 * 1024)

    def test_oversized_content_length_short_circuits_413(self, client, tmp_packages_dir):
        resp = client.post("/", auth=AUTH,
                           headers={"content-length": self.OVERSIZED},
                           data={"name": "big-cl", "version": "1.0"},
                           files={"content": ("big-cl-1.0.whl", b"tiny",
                                              "application/octet-stream")})
        assert resp.status_code == 413
        assert "limit" in resp.json()["detail"]
        # 短路意味着没有进入 multipart 解析：不产生任何包目录/临时文件
        assert not (tmp_packages_dir / "big-cl").exists()
        assert list(tmp_packages_dir.glob("*")) == []

    def test_alias_endpoint_gets_the_same_precheck(self, client):
        # /upload 是薄 alias（E-39），预检必须同覆盖
        resp = client.post("/upload", auth=AUTH,
                           headers={"content-length": self.OVERSIZED},
                           data={"name": "big-cl", "version": "1.0"},
                           files={"content": ("big-cl-1.0.whl", b"tiny",
                                              "application/octet-stream")})
        assert resp.status_code == 413

    def test_precheck_is_scoped_to_upload_routes(self, client, tmp_packages_dir):
        """预检只拦上传面（POST|PUT 的 / 与 /upload）；索引面同头照常 200。"""
        pkg = tmp_packages_dir / "scoped"
        pkg.mkdir()
        (pkg / "scoped-1.0.0.whl").write_bytes(b"x")
        resp = client.get("/simple/scoped/", auth=AUTH,
                          headers={"content-length": self.OVERSIZED})
        assert resp.status_code == 200

    def test_malformed_content_length_falls_through(self, client, tmp_packages_dir):
        """畸形 Content-Length 不预检（交给底层/流式闸），不 500。"""
        pkg = tmp_packages_dir / "weird-cl"
        pkg.mkdir()
        (pkg / "weird-cl-1.0.0.whl").write_bytes(b"x")
        resp = client.get("/simple/weird-cl/", auth=AUTH,
                          headers={"content-length": "not-a-number"})
        assert resp.status_code == 200


# ---------------------------------------------------------------------------
# R90-A1（registry-pypi 私有上传面安全审计）
#
# 本服务是「接受包上传」的面，此前从未被系统审计。以下四组用例分别钉住四条
# 判定表里的缺口（先红后绿，均已做过还原反证）：
#   ① 上传面：用户可控的 filename 直接成为落盘名与 mkstemp 前缀——超过
#      NAME_MAX 的名字让 mkstemp 抛 OSError 逃逸成 500；Windows/URL 敌对字符
#      同样 500，或（Linux）产生 href 里带 ?/#/% 的坏锚点。
#   ② 下载面：/packages/<pkg>/<file> 只做 is_file 判定，索引侧用的
#      is_meta_file 闸没跟到下载侧——.sha256 sidecar 与**并发上传中的
#      .upload 半成品**都能被整段读走。
#   ③ 大小/失败面：pkg_dir 在流式累计闸之前就 mkdir，413 之后空包目录永久
#      留在盘上 → 根索引/包索引里出现「幻影包」。
#   ④ 审计面：本仓 audit 目录登记了 registry.pypi.upload，但那个 action 只由
#      admin-api 的代理（apps/admin-api/src/modules/registry/registry.controller.ts
#      的 recordUploadAudit）写；**直连 8003 的上传（twine 默认行为）不留任何
#      痕迹**——main.py 此前一条日志/审计都没有。
# ---------------------------------------------------------------------------

AUDIT_LOGGER_NAME = "audit.registry.pypi"
AUDIT_ACTION = "registry.pypi.upload"


def _audit_records(caplog):
    """从 caplog 里取本服务写的审计行（JSON），忽略其它 logger 的噪声。"""
    import json
    out = []
    for record in caplog.records:
        if record.name != AUDIT_LOGGER_NAME:
            continue
        try:
            out.append(json.loads(record.getMessage()))
        except ValueError:  # 非 JSON 行不是审计记录
            continue
    return out


def json_dumps_lower(obj) -> str:
    import json
    return json.dumps(obj, ensure_ascii=False).lower()


@pytest.fixture()
def audit_caplog(caplog):
    import logging
    caplog.set_level(logging.INFO, logger=AUDIT_LOGGER_NAME)
    return caplog


class TestR90A1UploadAudit:
    """④ 上传必须落 registry.pypi.upload 审计（成功与失败都要有）。"""

    def test_successful_upload_emits_audit_record(self, client, audit_caplog):
        resp = client.post("/", auth=AUTH,
                           data={"name": "audit-pkg", "version": "1.2.3"},
                           files={"content": ("audit-pkg-1.2.3.whl", b"payload",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        rec = records[0]
        assert rec["action"] == AUDIT_ACTION
        assert rec["result"] == "success"
        assert rec["user"] == AUTH[0]
        assert rec["package"] == "audit-pkg"
        assert rec["version"] == "1.2.3"
        assert rec["filename"] == "audit-pkg-1.2.3.whl"
        assert rec["size"] == len(b"payload")
        import hashlib
        assert rec["sha256"] == hashlib.sha256(b"payload").hexdigest()

    def test_audit_record_never_contains_the_password(self, client, audit_caplog):
        """审计行会进日志聚合：口令绝不能随行。"""
        client.post("/", auth=AUTH,
                    data={"name": "audit-pw", "version": "1.0"},
                    files={"content": ("audit-pw-1.0.whl", b"x",
                                       "application/octet-stream")})
        raw = "\n".join(r.getMessage() for r in audit_caplog.records
                        if r.name == AUDIT_LOGGER_NAME)
        assert AUTH[1] not in raw
        assert "password" not in raw.lower()

    def test_unauthorized_upload_is_not_a_credential_submission(self, client, audit_caplog):
        """401 是「凭据不对」，不该被记成一次上传尝试的内容（避免伪造审计）。"""
        resp = client.post("/", auth=BAD_AUTH,
                           data={"name": "audit-401", "version": "1.0"},
                           files={"content": ("audit-401-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 401
        assert _audit_records(audit_caplog) == []

    @pytest.mark.parametrize("file_tuple,data,reason_code", [
        (("bad-1.0.exe", b"x", "application/octet-stream"),
         {"name": "audit-bad", "version": "1.0"}, "invalid_format"),
        (("probe-1.0.whl", b"x", "application/octet-stream"),
         {"name": "/tmp/audit-escape", "version": "1.0"}, "invalid_package_name"),
    ])
    def test_rejected_upload_emits_failure_audit(self, client, audit_caplog,
                                                 file_tuple, data, reason_code):
        resp = client.post("/", auth=AUTH, data=data,
                           files={"content": file_tuple})
        assert resp.status_code == 400
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "failure"
        assert records[0]["action"] == AUDIT_ACTION
        # 失败原因用稳定码，不把内部路径/异常文本写进审计
        assert reason_code in json_dumps_lower(records[0])

    def test_conflict_upload_emits_failure_audit(self, client, audit_caplog):
        client.post("/", auth=AUTH, data={"name": "audit-cf", "version": "1.0"},
                    files={"content": ("audit-cf-1.0.whl", b"one",
                                       "application/octet-stream")})
        audit_caplog.clear()
        resp = client.post("/", auth=AUTH,
                           data={"name": "audit-cf", "version": "1.0"},
                           files={"content": ("audit-cf-1.0.whl", b"two",
                                              "application/octet-stream")})
        assert resp.status_code == 409
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "failure"
        assert "conflict" in json_dumps_lower(records[0])

    def test_idempotent_reupload_is_audited_as_success_unchanged(self, client, audit_caplog):
        """幂等重传（同 sha）也必须留痕：它同样是「有人往仓库里推字节」。"""
        payload = b"same-bytes"
        for _ in range(2):
            assert client.post("/", auth=AUTH,
                               data={"name": "audit-idem", "version": "1.0"},
                               files={"content": ("audit-idem-1.0.whl", payload,
                                                  "application/octet-stream")}).status_code == 200
        records = _audit_records(audit_caplog)
        assert [r["result"] for r in records] == ["success", "success"]
        assert records[1].get("unchanged") is True

    def test_alias_endpoint_also_audits_once(self, client, audit_caplog):
        """/upload 是薄 alias：审计只能写一条，不能重复也不能漏。"""
        resp = client.post("/upload", auth=AUTH,
                           data={"name": "audit-alias", "version": "1.0"},
                           files={"content": ("audit-alias-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["package"] == "audit-alias"


class TestR90A1FilenameGate:
    """① 上传面的 filename 闸：可控落盘名必须收敛成「安全、有界、URL 干净」。"""

    @pytest.mark.parametrize("bad_filename", [
        "pkg-1.0-" + "a" * 300 + ".whl",  # 超 NAME_MAX：mkstemp/落盘 OSError → 500
        "bad\x00name-1.0.whl",          # NUL：OS 层 ValueError/OSError
        "bad\nname-1.0.whl",            # 换行：日志/响应头注入面
        "bad#name-1.0.whl",             # 索引 href 的 fragment 分隔符（可篡改 #sha256）
        "bad?name-1.0.whl",             # query 分隔符：href 被截断 → 404
        "bad%2fname-1.0.whl",           # 已编码分隔符：二次解码面
        "bad:name-1.0.whl",             # 盘符形态 / Windows 非法
        "bad*name-1.0.whl",
        "bad|name-1.0.whl",
        r"..\..\evil-1.0.whl",          # 反斜杠：Windows 上是分隔符，Linux 上不是
    ])
    def test_hostile_filenames_rejected_with_400(self, client, tmp_packages_dir, bad_filename):
        resp = client.post("/", auth=AUTH,
                           data={"name": "gate-pkg", "version": "1.0"},
                           files={"content": (bad_filename, b"x",
                                              "application/octet-stream")})
        # 稳定 400（此前多种形态直接 500），且 detail 不泄露内部路径
        assert resp.status_code == 400, (bad_filename, resp.status_code, resp.text)
        assert "Internal Server Error" not in resp.text
        assert str(tmp_packages_dir) not in resp.text

    @pytest.mark.parametrize("good_filename", [
        "gate-ok-1.0.whl",
        "Gate_Ok-1.0.0-py3-none-any.whl",
        "gate-ok-1.0.tar.gz",
        "gate-ok-1.0-&.zip",            # & 在 HTML 里被转义，仍是合法文件名
        "gate-ok-1.0+build.7.whl",
        "gate.ok-1.0.whl",
    ])
    def test_legitimate_filenames_still_accepted(self, client, good_filename):
        """回归护栏：真实 wheel/sdist 命名形态（含 +、&、_、.）不受影响。"""
        resp = client.post("/", auth=AUTH,
                           data={"name": "gate-ok", "version": "1.0"},
                           files={"content": (good_filename, b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200, (good_filename, resp.text)

    def test_rejected_filename_leaves_no_partial_state(self, client, tmp_packages_dir):
        """被拒的上传不得留下包目录/临时文件（否则是幻影包 + 磁盘垃圾）。"""
        client.post("/", auth=AUTH,
                    data={"name": "gate-clean", "version": "1.0"},
                    files={"content": ("gate-clean-1.0-" + "a" * 300 + ".whl", b"x",
                                       "application/octet-stream")})
        pkg = tmp_packages_dir / "gate-clean"
        assert list(pkg.glob("*")) == []
        assert client.get("/simple/gate-clean/", auth=AUTH).status_code == 404


class TestR90A1MetaFileDownload:
    """② 下载面：索引侧过滤的元数据文件，下载侧也必须过滤。"""

    def test_sha256_sidecar_is_not_downloadable(self, client):
        assert client.post("/", auth=AUTH,
                           data={"name": "meta-pkg", "version": "1.0"},
                           files={"content": ("meta-pkg-1.0.whl", b"bytes",
                                              "application/octet-stream")}).status_code == 200
        # 制品本身照常可下
        assert client.get("/packages/meta-pkg/meta-pkg-1.0.whl", auth=AUTH).status_code == 200
        assert client.get("/packages/meta-pkg/meta-pkg-1.0.whl.sha256",
                          auth=AUTH).status_code == 404

    def test_inflight_upload_temp_file_is_not_downloadable(self, client, tmp_packages_dir):
        """上传中的 .upload 半成品被读走等于跨请求数据泄露。"""
        pkg = tmp_packages_dir / "meta-pkg"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "meta-pkg-2.0.whl").write_bytes(b"published")
        (pkg / "meta-pkg-2.0.whl.abc123.upload").write_bytes(b"IN-FLIGHT-SECRET")
        resp = client.get("/packages/meta-pkg/meta-pkg-2.0.whl.abc123.upload", auth=AUTH)
        assert resp.status_code == 404
        assert b"IN-FLIGHT-SECRET" not in resp.content

    def test_meta_download_still_requires_auth(self, client, tmp_packages_dir):
        pkg = tmp_packages_dir / "meta-pkg"
        pkg.mkdir(parents=True, exist_ok=True)
        (pkg / "meta-pkg-1.0.whl.sha256").write_text("0" * 64)
        assert client.get("/packages/meta-pkg/meta-pkg-1.0.whl.sha256",
                          auth=BAD_AUTH).status_code == 401


class TestR90A1FailedUploadLeavesNoPhantomPackage:
    """③ 413 之后不得让「幻影包」出现在索引里（枚举面 + 脏数据）。"""

    def test_streaming_413_leaves_no_package_dir(self, client, tmp_packages_dir, monkeypatch):
        """让 Content-Length 预检放行、由 handler 的流式累计闸触发 413。"""
        import main as m
        monkeypatch.setattr(m, "MAX_UPLOAD_BYTES", 4)
        resp = client.post("/", auth=AUTH, data={"name": "ghost-pkg", "version": "1.0"},
                           files={"content": ("ghost-pkg-1.0.whl", b"0123456789",
                                              "application/octet-stream")})
        assert resp.status_code == 413
        assert not (tmp_packages_dir / "ghost-pkg").exists(), \
            "failed upload must not leave an empty package dir behind"
        assert client.get("/simple/ghost-pkg/", auth=AUTH).status_code == 404
        assert "ghost-pkg" not in client.get("/simple/", auth=AUTH).text

    def test_cleanup_never_touches_a_package_that_already_has_artifacts(self, client, tmp_packages_dir, monkeypatch):
        """失败清理只能删「本次尝试新建的空目录」，不能动已发布的包。"""
        import main as m
        assert client.post("/", auth=AUTH, data={"name": "keep-pkg", "version": "1.0"},
                           files={"content": ("keep-pkg-1.0.whl", b"published",
                                              "application/octet-stream")}).status_code == 200
        # 先发布成功再收紧上限：把 413 精确打在「同包目录已非空」的第二发上
        monkeypatch.setattr(m, "MAX_UPLOAD_BYTES", 4)
        resp = client.post("/", auth=AUTH, data={"name": "keep-pkg", "version": "2.0"},
                           files={"content": ("keep-pkg-2.0.whl", b"0123456789",
                                              "application/octet-stream")})
        assert resp.status_code == 413
        assert (tmp_packages_dir / "keep-pkg" / "keep-pkg-1.0.whl").exists()
        assert client.get("/simple/keep-pkg/", auth=AUTH).status_code == 200


# ---------------------------------------------------------------------------
# 2026-10-26 registry-pypi 修复轮（P1-1 / P2-1..4 / P3 批量）。
# 各组用例与 main.py 内同号注释一一对应；新增先红后绿，均已做还原反证。
# ---------------------------------------------------------------------------


class TestChunkedUploadRejectedP1P1:
    """P1-1：上传路由必须带 Content-Length（411），且在认证/读 body 之前短路。

    背景：FastAPI 0.141 在依赖解析（含 verify_auth）之前 await request.form()
    完整消费 body——chunked 请求可在 401 之前把无界字节收进 /tmp tmpfs。
    注意：admin-api 代理（form-data 的 form.pipe()）默认 chunked，已同步改为
    显式 content-length（registry.controller.ts uploadPypiPackage）。
    """

    @staticmethod
    def _post_chunked(client, path="/", auth=AUTH):
        body = (
            b"--testbound\r\n"
            b'Content-Disposition: form-data; name="name"\r\n\r\nchunked-pkg\r\n'
            b"--testbound\r\n"
            b'Content-Disposition: form-data; name="version"\r\n\r\n1.0\r\n'
            b"--testbound\r\n"
            b'Content-Disposition: form-data; name="content"; '
            b'filename="chunked-pkg-1.0.whl"\r\n'
            b"Content-Type: application/octet-stream\r\n\r\n"
            b"payload-bytes\r\n"
            b"--testbound--\r\n"
        )
        # httpx 对迭代器 content 走 chunked（实测：scope 无 content-length）
        return client.post(
            path, auth=auth,
            headers={"content-type": "multipart/form-data; boundary=testbound",
                     "transfer-encoding": "chunked"},
            content=iter([body]),
        )

    def test_chunked_upload_rejected_411_without_reading_body(
            self, client, tmp_packages_dir):
        resp = self._post_chunked(client)
        assert resp.status_code == 411
        assert "content-length" in resp.json()["detail"].lower()
        # 一个 body 字节都没消费：不产生任何包目录/临时文件
        assert list(tmp_packages_dir.glob("*")) == []

    def test_chunked_rejected_even_without_credentials(self, client,
                                                       tmp_packages_dir):
        # 长度闸在认证之前——无凭据同样 411（不先 401，也不再读 body）
        resp = self._post_chunked(client, auth=None)
        assert resp.status_code == 411
        assert list(tmp_packages_dir.glob("*")) == []

    def test_alias_endpoint_rejects_chunked_too(self, client):
        # /upload 是薄 alias（E-39），预检必须同覆盖
        assert self._post_chunked(client, path="/upload").status_code == 411

    def test_chunked_length_gate_is_scoped_to_upload_routes(self, client):
        # GET /simple/ 即便声明 chunked 也照常——闸只收敛上传面
        resp = client.get("/simple/", auth=AUTH,
                          headers={"transfer-encoding": "chunked"})
        assert resp.status_code == 200

    def test_middleware_unit_missing_length_never_calls_next(self):
        """单元级：无 Content-Length 时 411 且 call_next（body 消费）不被触达。"""
        import asyncio
        import main as m
        from starlette.requests import Request
        scope = {"type": "http", "method": "POST", "path": "/", "scheme": "http",
                 "server": ("testserver", 80), "query_string": b"",
                 "headers": [(b"host", b"testserver")]}
        reached = []

        async def call_next(req):
            reached.append(True)
            from starlette.responses import Response
            return Response(status_code=200)

        async def run():
            return await m.content_length_precheck(Request(scope), call_next)

        resp = asyncio.run(run())
        assert resp.status_code == 411
        assert reached == []

    def test_regular_clients_with_content_length_still_pass(self, client):
        # 既有形态回归护栏：twine/pip/代理（带 Content-Length 的 multipart）不受影响
        resp = client.post("/", auth=AUTH,
                           data={"name": "normal-cl", "version": "1.0"},
                           files={"content": ("normal-cl-1.0.whl", b"bytes",
                                              "application/octet-stream")})
        assert resp.status_code == 200


class TestAuthBackoffP2P3:
    """P2-3：Basic 凭据防爆破——进程内失败计数 + 指数退避 + 成功清零 + TTL 清扫。"""

    def test_backoff_synthetic_timing_threshold_and_cap(self, monkeypatch):
        import main as m
        monkeypatch.setattr(m, "_auth_failures", {})
        ip = "10.9.8.7"
        now = 1000.0
        for _ in range(m.AUTH_FAILURE_THRESHOLD - 1):
            m._auth_record_failure(ip, now)
        assert m._auth_lockout_remaining(ip, now) == 0  # 阈值前不退避
        m._auth_record_failure(ip, now)  # 第 5 次 → 2^5 秒
        assert m._auth_lockout_remaining(ip, now + 0.5) == 32
        assert m._auth_lockout_remaining(ip, now + 32) == 0  # 退避过期自动解除
        m._auth_record_failure(ip, now + 32)  # 第 6 次 → 2^6 秒
        assert m._auth_lockout_remaining(ip, now + 33) == 63
        for _ in range(20):  # 指数封顶：2^n 无界增长被 cap 截断
            m._auth_record_failure(ip, now + 100)
        remaining = m._auth_lockout_remaining(ip, now + 100)
        assert remaining <= m.AUTH_BACKOFF_CAP_SECONDS

    def test_repeated_failures_then_429_then_success_clears(self, client):
        import main as m
        for _ in range(m.AUTH_FAILURE_THRESHOLD):
            assert client.get("/simple/", auth=BAD_AUTH).status_code == 401
        locked = client.get("/simple/", auth=BAD_AUTH)
        assert locked.status_code == 429
        assert int(locked.headers["retry-after"]) >= 1
        # 退避期内「正确凭据」同样被拒（退避优先于便利；NAT 连坐由成功清零缓解）
        assert client.get("/simple/", auth=AUTH).status_code == 429
        # 拨动内部状态模拟退避过期（monotonic 由 lockout_until 承载）
        for state in m._auth_failures.values():
            state["lockout_until"] = 0.0
        assert client.get("/simple/", auth=AUTH).status_code == 200
        assert m._auth_failures == {}  # 成功认证清零

    def test_success_clears_failure_count_below_threshold(self, client):
        import main as m
        for _ in range(m.AUTH_FAILURE_THRESHOLD - 1):
            client.get("/simple/", auth=BAD_AUTH)
        assert client.get("/simple/", auth=AUTH).status_code == 200
        assert m._auth_failures == {}

    def test_failure_state_ttl_prune_bounds_growth(self, monkeypatch):
        import main as m
        monkeypatch.setattr(m, "_auth_failures", {})
        now = 10_000.0
        for i in range(m.AUTH_STATE_PRUNE_SIZE):
            m._auth_failures[f"ip-{i}"] = {
                "count": 1, "last_seen": 0.0, "lockout_until": 0.0}
        m._auth_record_failure("fresh-ip", now)
        # 过期条目（last_seen 远早于 TTL）被清扫，dict 规模有界
        assert len(m._auth_failures) == 1
        assert "fresh-ip" in m._auth_failures

    def test_locked_out_requests_are_429_on_all_authed_routes(self, client):
        import main as m
        for _ in range(m.AUTH_FAILURE_THRESHOLD):
            client.get("/simple/", auth=BAD_AUTH)
        # 下载面/删除面同样收敛在 verify_auth，退避期内一律 429
        assert client.get("/packages/any-pkg/any-1.0.whl",
                          auth=AUTH).status_code == 429
        assert client.delete("/admin/packages/any-pkg",
                             auth=AUTH).status_code == 429


class TestDeleteAuditP2P1:
    """P2-1：删除链审计（成功/失败都记，storage_error 形态覆盖部分失败）。"""

    @staticmethod
    def _upload(client, name, filename=None):
        return client.post("/", auth=AUTH, data={"name": name, "version": "1.0"},
                           files={"content": (filename or f"{name}-1.0.whl",
                                              b"payload-bytes",
                                              "application/octet-stream")})

    def test_successful_delete_emits_audit_record(self, client, audit_caplog):
        self._upload(client, "del-audit")
        audit_caplog.clear()
        assert client.delete("/admin/packages/del-audit",
                             auth=AUTH).status_code == 204
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        rec = records[0]
        assert rec["action"] == "registry.pypi.delete"
        assert rec["result"] == "success"
        assert rec["user"] == AUTH[0]
        assert rec["package"] == "del-audit"
        assert rec["artifact_count"] == 1
        assert rec["size"] == len(b"payload-bytes")
        assert rec["ip"] is not None

    def test_missing_package_delete_emits_failure_audit(self, client, audit_caplog):
        assert client.delete("/admin/packages/no-such-pkg",
                             auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert len(records) == 1
        assert records[0]["result"] == "failure"
        assert records[0]["action"] == "registry.pypi.delete"
        assert records[0]["reason"] == "not_found"

    def test_invalid_name_delete_emits_failure_audit(self, client, audit_caplog):
        # NETOPT-5⑥ 闸保持 404 不泄露；审计侧用可区分的稳定码
        assert client.delete("/admin/packages/C:foo", auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "invalid_package_name"

    def test_rmtree_oserror_emits_storage_error_audit(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        import errno
        import main as m
        self._upload(client, "del-err")
        audit_caplog.clear()

        def exploding_rmtree(path, *args, **kwargs):
            raise OSError(errno.EACCES, "Permission denied")

        monkeypatch.setattr(m.shutil, "rmtree", exploding_rmtree)
        raw = TestClient(m.app, raise_server_exceptions=False)
        assert raw.delete("/admin/packages/del-err", auth=AUTH).status_code == 500
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "storage_error"
        assert records[0]["result"] == "failure"

    def test_concurrent_delete_race_is_idempotent_404(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        """P3-2：rmtree 抛 FileNotFoundError 且目录确已不在 → 与 404 预检同语义。"""
        import errno
        import shutil as shutil_mod
        import main as m
        self._upload(client, "race-del")
        audit_caplog.clear()
        real_rmtree = shutil_mod.rmtree

        def racing_rmtree(path, *args, **kwargs):
            real_rmtree(path)  # 模拟「另一请求抢先删完」
            raise FileNotFoundError(errno.ENOENT, "No such file or directory")

        monkeypatch.setattr(m.shutil, "rmtree", racing_rmtree)
        raw = TestClient(m.app, raise_server_exceptions=False)
        assert raw.delete("/admin/packages/race-del", auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "not_found"

    def test_partial_delete_race_is_storage_error_500(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        """P3-2：FileNotFoundError 但目录仍在（部分删除/并发重建）→ storage_error。"""
        import errno
        import main as m
        self._upload(client, "race-part")
        audit_caplog.clear()

        def partial_rmtree(path, *args, **kwargs):
            raise FileNotFoundError(errno.ENOENT, "No such file or directory")

        monkeypatch.setattr(m.shutil, "rmtree", partial_rmtree)
        raw = TestClient(m.app, raise_server_exceptions=False)
        assert raw.delete("/admin/packages/race-part", auth=AUTH).status_code == 500
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "storage_error"


class TestDownloadAuditP2P2:
    """P2-2：下载面审计（外泄主路径），best-effort 不影响下载语义。"""

    def test_download_emits_audit_record(self, client, audit_caplog):
        assert client.post("/", auth=AUTH,
                           data={"name": "dl-audit", "version": "1.0"},
                           files={"content": ("dl-audit-1.0.whl", b"payload",
                                              "application/octet-stream")}
                           ).status_code == 200
        audit_caplog.clear()
        resp = client.get("/packages/dl-audit/dl-audit-1.0.whl", auth=AUTH)
        assert resp.status_code == 200
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        rec = records[0]
        assert rec["action"] == "registry.pypi.download"
        assert rec["result"] == "success"
        assert rec["user"] == AUTH[0]
        assert rec["package"] == "dl-audit"
        assert rec["filename"] == "dl-audit-1.0.whl"
        assert rec["size"] == len(b"payload")
        assert rec["ip"] is not None

    def test_failed_download_is_audited_as_failure(self, client, audit_caplog):
        # REG-AUDIT-1（2026-10-30）反转了此处原有的「404 不落下载审计」取舍：
        # 失败面（穿越包名 / .sha256 与 .upload 探测 / 并发删除）恰恰是最需要
        # 归因的请求，而它的量级远低于成功下载（噪声前提不成立时按「审计不能
        # 丢」优先）。401 仍由认证层拒、不进 handler，因此不产生 download 行
        # （认证面的留痕见 TestAuthAuditRegAuth1 的 registry.pypi.auth）。
        assert client.get("/packages/no-pkg/no-file.whl",
                          auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["action"] == "registry.pypi.download"
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "not_found"
        audit_caplog.clear()
        assert client.get("/packages/no-pkg/no-file.whl").status_code == 401
        assert _audit_records(audit_caplog) == []


class TestSidecarWriteFailureP2P4:
    """P2-4：sidecar 写入走「tmp → link 到位」，任何失败回滚制品——
    保证「500 必然未发布」（旧实现磁盘写满时 500 但制品已发布）。"""

    @staticmethod
    def _upload_expect_500(client, tmp_packages_dir, monkeypatch, name):
        import errno
        import main as m
        real_write_text = Path.write_text

        def exploding_write_text(self, data, *args, **kwargs):
            # 只炸包目录内的落盘写（sidecar tmp）；测试自身对 tmp_path 的
            # 写不受影响（tmp_path 不在 PACKAGES_DIR 下）
            if str(self).startswith(str(tmp_packages_dir)):
                raise OSError(errno.ENOSPC, "No space left on device")
            return real_write_text(self, data, *args, **kwargs)

        monkeypatch.setattr(Path, "write_text", exploding_write_text)
        raw = TestClient(m.app, raise_server_exceptions=False)
        return raw.post("/", auth=AUTH, data={"name": name, "version": "1.0"},
                        files={"content": (f"{name}-1.0.whl", b"artifact-bytes",
                                           "application/octet-stream")})

    def test_enospc_on_sidecar_write_leaves_artifact_unpublished(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        resp = self._upload_expect_500(client, tmp_packages_dir, monkeypatch,
                                       "sc-fail")
        assert resp.status_code == 500
        pkg = tmp_packages_dir / "sc-fail"
        assert not (pkg / "sc-fail-1.0.whl").exists()
        assert not (pkg / "sc-fail-1.0.whl.sha256").exists()
        leftovers = [f.name for f in pkg.glob("*") if f.name.endswith(".upload")]
        assert leftovers == []
        assert client.get("/simple/sc-fail/", auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "storage_error"

    def test_sidecar_link_failure_rolls_back_published_artifact(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        """P2-4 恢复路径：制品 link 成功后 sidecar link 失败 → unlink 回滚。"""
        import errno
        import os as os_mod
        import main as m
        real_link = os_mod.link
        calls = []

        def flaky_link(src, dst, *args, **kwargs):
            calls.append(str(dst))
            if len(calls) == 1:
                return real_link(src, dst, *args, **kwargs)  # 制品 link 成功
            raise OSError(errno.ENOSPC, "No space left on device")

        monkeypatch.setattr(m.os, "link", flaky_link)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.post("/", auth=AUTH, data={"name": "sc-rollback", "version": "1.0"},
                        files={"content": ("sc-rollback-1.0.whl", b"bytes",
                                           "application/octet-stream")})
        assert resp.status_code == 500
        pkg = tmp_packages_dir / "sc-rollback"
        assert not (pkg / "sc-rollback-1.0.whl").exists(), \
            "sidecar 落位失败后刚发布的制品必须被回滚"
        assert client.get("/simple/sc-rollback/", auth=AUTH).status_code == 404
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "storage_error"

    def test_preexisting_stale_sidecar_is_atomically_corrected(
            self, client, tmp_packages_dir):
        """P2-4 FileExistsError 分支：CAS 新建制品时残留的过期 sidecar 被
        os.replace 原子矫正（旧失败轮孤儿，内容可能错）。"""
        import hashlib
        payload = b"fresh bytes"
        pkg = tmp_packages_dir / "sc-stale"
        pkg.mkdir()
        (pkg / "sc-stale-1.0.whl.sha256").write_text("0" * 64)  # 过期孤儿
        resp = client.post("/", auth=AUTH, data={"name": "sc-stale", "version": "1.0"},
                           files={"content": ("sc-stale-1.0.whl", payload,
                                              "application/octet-stream")})
        assert resp.status_code == 200
        sidecar = pkg / "sc-stale-1.0.whl.sha256"
        assert sidecar.read_text().strip() == hashlib.sha256(payload).hexdigest()

    def test_sidecar_replace_failure_rolls_back_published_artifact(
            self, client, tmp_packages_dir, audit_caplog, monkeypatch):
        """R253：上面那条矫正路径自己的失败此前**不回滚**——os.replace 在
        ``except FileExistsError`` 分支里抛出时异常直接逃到外层：制品已发布却
        返回 500，而残留的旧 sidecar 会被索引永久当成新制品的哈希（`_HEX64`
        合法就永不重算）⇒ pip 对该制品永远 hash mismatch。P2-4 的
        「500 ⇒ 未发布」必须同样覆盖 rename 失败。"""
        import errno
        import main as m
        payload = b"fresh bytes"
        pkg = tmp_packages_dir / "sc-rep-fail"
        pkg.mkdir()
        (pkg / "sc-rep-fail-1.0.whl.sha256").write_text("0" * 64)  # 过期孤儿

        def exploding_replace(src, dst, *args, **kwargs):
            raise OSError(errno.EACCES, "Permission denied")

        monkeypatch.setattr(m.os, "replace", exploding_replace)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.post("/", auth=AUTH, data={"name": "sc-rep-fail", "version": "1.0"},
                        files={"content": ("sc-rep-fail-1.0.whl", payload,
                                           "application/octet-stream")})
        assert resp.status_code == 500
        assert not (pkg / "sc-rep-fail-1.0.whl").exists(), \
            "os.replace 失败后刚发布的制品必须被回滚（500 ⇒ 未发布）"
        # 索引不得再宣告该制品（也就不会带着过期哈希被 pip 取走）
        assert "sc-rep-fail-1.0.whl" not in client.get(
            "/simple/sc-rep-fail/", auth=AUTH).text
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "storage_error"


class TestRollbackPublishedStatRequiredR261:
    """R261: published_stat 必填——漏传即 TypeError，杜绝静默退回盲删。"""

    def test_omitting_published_stat_raises_typeerror(self, tmp_packages_dir):
        import main as m
        dest = tmp_packages_dir / "x-1.0.whl"
        dest.write_bytes(b"x")
        with pytest.raises(TypeError):
            m._rollback_published_artifact(dest)

    def test_replaced_destination_not_deleted(self, tmp_packages_dir):
        """反证：dest 被并发 delete + 同名重传换代后，传入旧 fstat 快照
        必须跳过回滚，否则会静默删除对方已返回 200 的新制品。"""
        import main as m
        dest = tmp_packages_dir / "x-1.0.whl"
        dest.write_bytes(b"old")
        old_stat = dest.stat()
        dest.unlink()
        dest.write_bytes(b"new")
        new_stat = dest.stat()
        # 换代判据必须与实现同一口径：ext4/overlayfs 会复用刚释放的 inode 号，
        # 裸 (dev, ino) 在 CI 上实测相等（R262），不能拿它证明「确实换代了」。
        assert m._rollback_identity(old_stat) != m._rollback_identity(new_stat)
        m._rollback_published_artifact(dest, old_stat)
        assert dest.read_bytes() == b"new"

    def test_same_inode_still_rolled_back(self, tmp_packages_dir):
        import main as m
        dest = tmp_packages_dir / "x-1.0.whl"
        dest.write_bytes(b"x")
        stat = dest.stat()
        m._rollback_published_artifact(dest, stat)
        assert not dest.exists()

    def test_explicit_none_blind_deletes_counterevidence(self, tmp_packages_dir):
        """反证：显式 None 仍走盲删——说明「默认值」才是漏传中招的根因，
        去掉默认值后漏传立即 TypeError，不可能再无声退化。"""
        import main as m
        dest = tmp_packages_dir / "x-1.0.whl"
        dest.write_bytes(b"new")
        m._rollback_published_artifact(dest, None)
        assert not dest.exists()


class TestStaleUploadSweepP3P1:
    """P3-1：*.upload 残留清扫（启动 + 上传路由共享判据）。"""

    def test_stale_upload_files_removed_fresh_kept(self, client, tmp_packages_dir):
        import time as time_mod
        import main as m
        pkg = tmp_packages_dir / "sweep-pkg"
        pkg.mkdir()
        stale = pkg / "sweep-pkg-0.9.whl.stale.upload"
        fresh = pkg / "sweep-pkg-1.1.whl.fresh.upload"
        stale.write_bytes(b"old")
        fresh.write_bytes(b"new")
        old = time_mod.time() - m.UPLOAD_STALE_SECONDS - 60
        os.utime(stale, (old, old))
        assert m._sweep_stale_uploads() == 1
        assert not stale.exists()
        assert fresh.exists()

    def test_sweep_never_touches_artifacts_or_sidecars(self, client,
                                                       tmp_packages_dir):
        # 制品后缀白名单（.whl/.tar.gz/.zip）不含 .upload——清扫不可能误删制品
        client.post("/", auth=AUTH, data={"name": "sweep-safe", "version": "1.0"},
                    files={"content": ("sweep-safe-1.0.whl", b"real",
                                       "application/octet-stream")})
        import main as m
        m._sweep_stale_uploads()
        assert (tmp_packages_dir / "sweep-safe" / "sweep-safe-1.0.whl").exists()
        assert (tmp_packages_dir / "sweep-safe" / "sweep-safe-1.0.whl.sha256").exists()

    def test_upload_route_sweeps_with_shared_criteria(self, client,
                                                      tmp_packages_dir):
        import time as time_mod
        import main as m
        pkg = tmp_packages_dir / "sweep-via-route"
        pkg.mkdir()
        residue = pkg / "sweep-via-route-1.0.whl.junk.upload"
        residue.write_bytes(b"junk")
        old = time_mod.time() - m.UPLOAD_STALE_SECONDS - 1
        os.utime(residue, (old, old))
        # 节流复位：_maybe_sweep_stale_uploads 用 time.monotonic()（进程运行秒数），
        # 直接置 0 在「刚启动的进程」里仍落在节流窗内（CI 全套仅 ~25s）——必须把
        # 上次清扫时刻推回到节流窗之前，任何进程年龄下都能触发（否则本地长跑绿、
        # CI 短跑红的时序依赖）。
        m._last_upload_sweep = time_mod.monotonic() - m.UPLOAD_SWEEP_MIN_INTERVAL - 1
        resp = client.post("/", auth=AUTH,
                           data={"name": "sweep-via-route", "version": "1.0"},
                           files={"content": ("sweep-via-route-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        assert not residue.exists()

    def test_sweep_survives_missing_directory(self, client, monkeypatch):
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR",
                            Path("/nonexistent-sweep-target-xyz"))
        # _all_package_dirs 的 OSError 守卫：清扫失败按 0 处理，不抛
        assert m._sweep_stale_uploads() == 0


class TestHealthProbeP3P3:
    """P3-3：/health 真实化——轻量可写性探针，失败 503。"""

    def test_health_still_ok_with_unchanged_shape(self, client):
        # 成功形态逐字节不变（compose healthcheck 语义不变）
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "service": "pypi-registry"}

    def test_storage_failure_returns_503(self, client, monkeypatch):
        import errno
        import main as m

        def broken_probe():
            raise OSError(errno.EROFS, "Read-only file system")

        monkeypatch.setattr(m, "_probe_storage_writable", broken_probe)
        resp = client.get("/health")
        assert resp.status_code == 503
        assert resp.json() == {"status": "unavailable", "service": "pypi-registry"}

    def test_probe_leaves_no_files_behind(self, client, tmp_packages_dir):
        client.get("/health")
        assert list(tmp_packages_dir.glob("*")) == []


class TestUploadNameVersionGateP3P5:
    """P3-5：直连面 name/version 显式校验（非空 + 128/64 字节上限），
    收敛 422 文案与 mkdir ENAMETOOLONG 的 500 面。"""

    @pytest.mark.parametrize("name,version", [
        ("", "1.0"),            # 空名
        ("a" * 129, "1.0"),     # 超长名（此前 mkdir ENAMETOOLONG → 500）
        ("ok-name", ""),        # 空版本（此前静默收进审计行）
        ("ok-name", "1" * 65),  # 超长版本
    ])
    def test_invalid_name_or_version_rejected_400(self, client,
                                                  tmp_packages_dir,
                                                  name, version):
        resp = client.post("/", auth=AUTH, data={"name": name, "version": version},
                           files={"content": ("gate-nv-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 400
        # 稳定码而非框架 422 文案/内部异常
        assert "detail" in resp.json()
        # 不得落盘（包目录都不该建）
        assert list(tmp_packages_dir.glob("*")) == []

    def test_boundary_lengths_accepted(self, client, tmp_packages_dir):
        resp = client.post("/", auth=AUTH,
                           data={"name": "n" * 128, "version": "1" * 64},
                           files={"content": ("n" * 128 + "-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        assert (tmp_packages_dir / ("n" * 128) / ("n" * 128 + "-1.0.whl")).is_file()

    def test_gate_rejects_carry_stable_reason_codes(self, client, audit_caplog):
        client.post("/", auth=AUTH, data={"name": "", "version": "1.0"},
                    files={"content": ("reason-nv-1.0.whl", b"x",
                                       "application/octet-stream")})
        records = _audit_records(audit_caplog)
        assert records and records[0]["reason"] == "invalid_package_name"


class TestAuditFieldHygieneP3P4:
    """P3-4：审计字段截断（filename/package/version 同一 120 上限）+
    package 记 normalize 后值。"""

    def test_long_client_fields_are_truncated(self, client, audit_caplog):
        resp = client.post("/", auth=AUTH,
                           data={"name": "p" * 300, "version": "v" * 300},
                           files={"content": ("f" * 300 + ".whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 400
        rec = _audit_records(audit_caplog)[0]
        assert len(rec["package"]) == 120
        assert len(rec["version"]) == 120
        assert len(rec["filename"]) == 120

    def test_package_recorded_normalized(self, client, audit_caplog):
        resp = client.post("/", auth=AUTH,
                           data={"name": "My_Test.Pkg", "version": "1.0"},
                           files={"content": ("my-test-pkg-1.0.whl", b"x",
                                              "application/octet-stream")})
        assert resp.status_code == 200
        assert _audit_records(audit_caplog)[0]["package"] == "my-test-pkg"


class TestWheelDistMismatchP3P8:
    """P3-8：wheel dist 段与表单 name 不一致 → warning 审计字段（不 400，
    避免 400 破坏既有发布流——pip 侧匹配已有限制）。"""

    def test_mismatched_wheel_dist_segment_warns_but_publishes(
            self, client, audit_caplog):
        resp = client.post("/", auth=AUTH,
                           data={"name": "declared-name", "version": "1.0"},
                           files={"content": (
                               "other-dist-1.0-py3-none-any.whl", b"x",
                               "application/octet-stream")})
        assert resp.status_code == 200
        rec = _audit_records(audit_caplog)[0]
        assert rec["warning"] == "wheel_dist_name_mismatch"

    def test_matching_wheel_has_no_warning_field(self, client, audit_caplog):
        # PEP 427 转义（下划线折叠）由 normalize 统一，_ 与 - 等价
        resp = client.post("/", auth=AUTH,
                           data={"name": "declared-name", "version": "1.0"},
                           files={"content": (
                               "declared_name-1.0-py3-none-any.whl", b"x",
                               "application/octet-stream")})
        assert resp.status_code == 200
        assert "warning" not in _audit_records(audit_caplog)[0]


class TestAsciiCredentialGateP3P6:
    """P3-6：启动闸补凭据 ASCII 校验（E-10 一并拒启动，错误信息可读）。"""

    @staticmethod
    def _import_with_env(monkeypatch, tmp_path, user, password):
        """设好凭据环境并弹出缓存的 main 模块，返回 True 供调用方 import。"""
        monkeypatch.setenv("REGISTRY_USER", user)
        monkeypatch.setenv("REGISTRY_PASS", password)
        monkeypatch.setenv("PACKAGES_DIR", str(tmp_path))
        import sys
        sys.modules.pop("main", None)
        return True

    def test_exits_when_user_non_ascii(self, monkeypatch, tmp_path):
        assert self._import_with_env(monkeypatch, tmp_path, "用户", "okpass")
        with pytest.raises(SystemExit) as exc_info:
            import main  # noqa: F401
        assert exc_info.value.code == 1

    def test_exits_when_password_non_ascii(self, monkeypatch, tmp_path):
        assert self._import_with_env(monkeypatch, tmp_path, "okuser", "密码123")
        with pytest.raises(SystemExit) as exc_info:
            import main  # noqa: F401
        assert exc_info.value.code == 1

    def test_ascii_credentials_still_start(self, monkeypatch, tmp_path):
        assert self._import_with_env(monkeypatch, tmp_path, "okuser", "okpass")
        import main as app_module  # noqa: F401
        assert app_module.REGISTRY_PASS == "okpass"


# ---------------------------------------------------------------------------
# 2026-10-30 审计面收口（REG-AUDIT-1 / REG-AUTH-1）。
#
# REG-AUDIT-1：README 声称「上传/删除/下载三面都落审计行」，但下载面的三条
# 失败路径（非法包名 / 元数据或非法制品名 / stat OSError）直接 raise，只有
# 成功才落 result="success"——目录穿越、.sha256 sidecar、.upload 半成品探测
# 这类最有价值的请求在审计面完全不可见。以下用例逐路径钉住「先审计后 raise，
# 且 reason 用既有稳定码」。
# ---------------------------------------------------------------------------


class TestDownloadFailureAuditRegAudit1:
    """REG-AUDIT-1：下载 404 必须落 registry.pypi.download / result=failure。"""

    @staticmethod
    def _download_failure_records(caplog):
        return [rec for rec in _audit_records(caplog)
                if rec["action"] == "registry.pypi.download"
                and rec["result"] == "failure"]

    def test_unsafe_package_name_404_is_audited(self, client, audit_caplog):
        """穿越/盘符包名（is_safe_package_name 闸拒绝）必须留痕。"""
        resp = client.get("/packages/C:foo/probe-1.0.whl", auth=AUTH)
        assert resp.status_code == 404
        records = self._download_failure_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["reason"] == "invalid_package_name"
        assert records[0]["user"] == AUTH[0]
        assert records[0]["ip"]  # 可归因：谁在探测
        # 不记录口令/Authorization
        raw = "\n".join(rec.getMessage() for rec in audit_caplog.records
                        if rec.name == AUDIT_LOGGER_NAME)
        assert AUTH[1] not in raw
        assert "authorization" not in raw.lower()

    def test_meta_sidecar_404_is_audited(self, client, audit_caplog):
        """.sha256 sidecar（is_meta_file 闸拒绝）必须留痕。"""
        assert client.post(
            "/", auth=AUTH, data={"name": "meta-audit", "version": "1.0"},
            files={"content": ("meta-audit-1.0.whl", b"bytes",
                               "application/octet-stream")}).status_code == 200
        audit_caplog.clear()
        resp = client.get("/packages/meta-audit/meta-audit-1.0.whl.sha256",
                          auth=AUTH)
        assert resp.status_code == 404
        records = self._download_failure_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["reason"] == "invalid_filename"
        assert records[0]["package"] == "meta-audit"
        assert records[0]["filename"] == "meta-audit-1.0.whl.sha256"

    def test_missing_artifact_404_is_audited(self, client, audit_caplog):
        """不存在的制品（stat/is_file 失败）必须留痕为 not_found。"""
        resp = client.get("/packages/missing-pkg/missing-1.0.whl", auth=AUTH)
        assert resp.status_code == 404
        records = self._download_failure_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["reason"] == "not_found"
        assert records[0]["package"] == "missing-pkg"
        assert records[0]["filename"] == "missing-1.0.whl"

    def test_successful_download_still_audited_once(self, client, audit_caplog):
        """回归护栏：成功路径仍是 result=success，且不叠加 failure 行。"""
        content = b"audit-bytes"
        assert client.post(
            "/", auth=AUTH, data={"name": "dl-audit", "version": "1.0"},
            files={"content": ("dl-audit-1.0.whl", content,
                               "application/octet-stream")}).status_code == 200
        audit_caplog.clear()
        assert client.get("/packages/dl-audit/dl-audit-1.0.whl",
                          auth=AUTH).status_code == 200
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "success"
        assert records[0]["size"] == len(content)


# ---------------------------------------------------------------------------
# REG-AUTH-1：认证失败/退避必须可归因（action + ip），且绝不记录口令。
# 取舍：只在「新进入退避」与「退避命中 429」两种低频事件上落行——401 的量
# 由攻击者控制，逐条审计等于把日志预算交给爆破方（与 _auth_record_failure
# 原有的「不逐请求刷日志」同一理由）。
# ---------------------------------------------------------------------------


class TestAuthAuditRegAuth1:
    AUTH_ACTION = "registry.pypi.auth"

    @staticmethod
    def _auth_records(caplog):
        return [rec for rec in _audit_records(caplog)
                if rec["action"] == TestAuthAuditRegAuth1.AUTH_ACTION]

    def test_backoff_engagement_is_audited_with_ip_and_no_secret(
            self, client, audit_caplog):
        import main as m
        for _ in range(m.AUTH_FAILURE_THRESHOLD):
            assert client.get("/simple/", auth=BAD_AUTH).status_code == 401
        records = self._auth_records(audit_caplog)
        assert len(records) == 1, records
        rec = records[0]
        assert rec["result"] == "failure"
        assert rec["reason"] == "auth_failed"
        assert rec["ip"], "审计行必须能归因到对端（此前 warning 无 ip）"
        # 明文口令绝不入审计行（BAD_AUTH 与真实口令都不行）
        raw = "\n".join(r.getMessage() for r in audit_caplog.records
                        if r.name == AUDIT_LOGGER_NAME)
        assert BAD_AUTH[1] not in raw
        assert AUTH[1] not in raw
        assert "authorization" not in raw.lower()

    def test_lockout_hit_is_audited_as_auth_backoff(self, client, audit_caplog):
        import main as m
        for _ in range(m.AUTH_FAILURE_THRESHOLD):
            assert client.get("/simple/", auth=BAD_AUTH).status_code == 401
        audit_caplog.clear()
        # 退避期内第 6 次（正确凭据也拒）：429，且必须留下 auth_backoff 归因
        assert client.get("/simple/", auth=AUTH).status_code == 429
        records = self._auth_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "auth_backoff"
        assert records[0]["ip"]

    def test_successful_auth_emits_no_auth_audit(self, client, audit_caplog):
        """回归护栏：成功认证不产生认证失败审计（否则噪声淹没归因）。"""
        assert client.get("/simple/", auth=AUTH).status_code == 200
        assert self._auth_records(audit_caplog) == []


# ---------------------------------------------------------------------------
# R253（registry-pypi 安全与一致性审计）：包目录名闸只校验「结构」，没校验
# 「可表示」——两类客户端可控的名字穿过 is_safe_package_name，让 OS 层错误直接
# 逃逸成 500。
#
# is_safe_package_name 是上传 / 索引 / 下载 / 删除四条路径共用的**唯一**包目录名
# 判据（pkg_dir 亦以它做纵深防御），但它此前只拦绝对路径 / 盘符 / 分隔符：
#
#   ① **NUL 等控制字符**：``os.stat`` / ``os.mkdir`` 抛 ValueError
#      （"embedded null character in path"），而下载面只 ``except OSError``、
#      上传面的 ``pkg_dir()`` 在 try 之外 —— 下载 500、上传 500 且**零审计行**
#      （审计面最坏的形态：以为记了，其实没记）。
#   ② **超过文件系统 NAME_MAX（255 字节）的名字**：``os.stat`` 抛
#      OSError(ENAMETOOLONG)；Python ≤3.13 的 ``Path.exists()`` 只吞
#      ENOENT/ENOTDIR/EBADF/ELOOP，不吞 ENAMETOOLONG —— ``GET /simple/<name>/``
#      与 ``DELETE /admin/packages/<name>`` 都变成 500，删除面还因此跳过审计
#      （exists 预检在两条 _audit_event 之前）。
#
# 上传面的 name 闸（128 字节）保证本服务**不可能**创建 >128 字节的包目录，所以
# 这些名字在语义上就是「不存在」：正确形态是 404（读取/删除）/ 400（上传），
# 与闸的其他分支完全一致（不泄露闸的存在）。
# ---------------------------------------------------------------------------
class TestPackageNameRepresentability:
    LONG_NAME = "a" * 300  # > NAME_MAX(255) ⇒ 必然不可能是真实目录

    def test_overlong_name_simple_index_is_404_not_500(self, client):
        """ENAMETOOLONG 从 d.exists() 逃逸 → 500（此前）。"""
        import main as m
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{self.LONG_NAME}/", auth=AUTH)
        assert resp.status_code == 404, (resp.status_code, resp.text[:200])
        assert "Internal Server Error" not in resp.text

    def test_overlong_name_delete_is_404_and_audited(self, client, audit_caplog):
        """删除面：500 之外还**一条审计都没有**（P2-1「失败也记」的缺口）。"""
        import main as m
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.delete(f"/admin/packages/{self.LONG_NAME}", auth=AUTH)
        assert resp.status_code == 404, (resp.status_code, resp.text[:200])
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["action"] == "registry.pypi.delete"
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "invalid_package_name"

    def test_nul_in_package_name_download_is_404_and_audited(self, client, audit_caplog):
        """下载面 f.stat() 抛 ValueError（不是 OSError）→ 500（此前）。"""
        import main as m
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get("/packages/%00/probe-1.0.whl", auth=AUTH)
        assert resp.status_code == 404, (resp.status_code, resp.text[:200])
        records = [rec for rec in _audit_records(audit_caplog)
                   if rec["action"] == "registry.pypi.download"]
        assert len(records) == 1, records
        assert records[0]["result"] == "failure"
        assert records[0]["reason"] == "invalid_package_name"

    def test_nul_in_package_name_upload_is_400_and_audited(
            self, client, audit_caplog, tmp_packages_dir):
        """上传面 pkg_dir().mkdir() 在 try 之外 → 500 且无审计（此前）。"""
        import main as m
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.post("/", auth=AUTH,
                        data={"name": "nul\x00pkg", "version": "1.0"},
                        files={"content": ("probe-1.0.whl", b"x",
                                           "application/octet-stream")})
        assert resp.status_code == 400, (resp.status_code, resp.text[:200])
        assert "Internal Server Error" not in resp.text
        assert str(tmp_packages_dir) not in resp.text
        records = _audit_records(audit_caplog)
        assert len(records) == 1, records
        assert records[0]["action"] == "registry.pypi.upload"
        assert records[0]["reason"] == "invalid_package_name"
        assert list(tmp_packages_dir.glob("*")) == []

    def test_gate_bounds_bytes_and_control_chars(self):
        """闸的边界：按**字节**算 NAME_MAX，控制字符（含 NUL）一律拒。"""
        import main as m
        assert m.is_safe_package_name("a" * 255)
        assert not m.is_safe_package_name("a" * 256)
        assert m.is_safe_package_name("é" * 127)       # 254 字节
        assert not m.is_safe_package_name("é" * 128)   # 256 字节（按字节而非字符）
        assert not m.is_safe_package_name("a\x00b")
        assert not m.is_safe_package_name("a\nb")
        assert not m.is_safe_package_name("a\x7fb")
        # 回归护栏：合法名（含 & 与 PEP 503 归一化产物）照常放行
        assert m.is_safe_package_name("normal-pkg")
        assert m.is_safe_package_name("a&b")


# ---------------------------------------------------------------------------
# R253：退避计数器是「读 → 加一 → 写」，而 verify_auth 是**同步依赖**——FastAPI
# 把它放在 anyio 线程池里执行（默认 40 线程），同一 IP 的并发失败会在这个序列上
# 互相覆盖：N 个并发失败只留下 1 次计数，阈值永远到不了，退避闸形同虚设。
# GIL 只保证单次 dict 操作原子，不保证这个序列（_auth_record_failure 里还有一次
# O(n) 的 TTL 清扫，窗口随 dict 规模放大）。
# ---------------------------------------------------------------------------
class TestAuthCounterConcurrencyR253:
    def test_concurrent_failures_from_same_peer_are_all_counted(self, monkeypatch):
        """并发失败不得被 read-modify-write 覆盖（否则退避阈值可被并发绕过）。

        用「get 里睡 200ms」的 dict 把窗口拉宽到可稳定复现的量级：修复前两个
        并发失败都读到 count=None，最终只留 1；修复后第二个必须看到 1。
        """
        import threading
        import time

        import main as m

        class SlowGetDict(dict):
            def get(self, key, default=None):
                value = super().get(key, default)
                time.sleep(0.2)
                return value

        state = SlowGetDict()
        monkeypatch.setattr(m, "_auth_failures", state)
        worker = threading.Thread(
            target=m._auth_record_failure, args=("10.0.0.9", 1000.0))
        worker.start()
        time.sleep(0.05)  # 让 worker 先进入 get 的窗口，主线程再发第二个并发请求
        m._auth_record_failure("10.0.0.9", 1000.0)
        worker.join(timeout=5)
        assert state["10.0.0.9"]["count"] == 2


# ---------------------------------------------------------------------------
# R260：上传/删除/下载并发 + 活跃清扫 + sidecar 回填一致性
# ---------------------------------------------------------------------------
class TestUploadDeleteConcurrencyR260:
    """``_store_upload`` 与 ``delete_package`` 的跨请求交错。

    这些用例用真实临时目录 + TestClient，不 mock 文件系统；只通过
    ``m.os.link`` / ``m.pkg_dir`` / ``m.os.rmdir`` 的窄钩子把竞态窗口
    拉到确定可达（否则要依赖纳秒级调度）。
    """

    @staticmethod
    def _upload(raw, name, payload, filename=None):
        return raw.post(
            "/", auth=AUTH, data={"name": name, "version": "1.0"},
            files={"content": (filename or f"{name}-1.0.whl", payload,
                               "application/octet-stream")})

    def test_rollback_after_delete_keeps_newer_upload(
            self, tmp_packages_dir, monkeypatch):
        """并发 delete + 同名重传不得把 U2 已发布的制品回滚掉。

        R247 前：U1 制品 link 后被钩子暂停，delete 清目录、U2 重建并 200，
        U1 的 sidecar link ENOENT 后按路径盲删会误删 U2 制品（U1 500）。
        R247 后：发布段持有 per-artifact 锁，delete 被挡在锁外，U1 反而 200；
        两种实现都必须保住 U2 的制品和 sidecar。回滚的 inode CAS 本身由
        TestRollbackPublishedStatRequiredR261 单独钉住。
        """
        import hashlib
        import threading

        import main as m

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r260-rollback"
        filename = f"{name}-1.0.whl"
        raw = TestClient(m.app, raise_server_exceptions=False)
        real_link = os.link
        paused = threading.Event()
        release = threading.Event()
        results = {}

        def controlled_link(src, dst, *args, **kwargs):
            result = real_link(src, dst, *args, **kwargs)
            # U1 的制品 link（sidecar 临时文件名含 .sha256.）成功后暂停，
            # 让主线程完成 delete + U2 的整体上传，再放行 U1 的 sidecar link。
            if not paused.is_set() and ".sha256." not in Path(src).name:
                paused.set()
                assert release.wait(timeout=10), "U1 未被放行"
            return result

        monkeypatch.setattr(m.os, "link", controlled_link)

        artifact = tmp_packages_dir / name / filename

        def upload_u1():
            results["u1"] = self._upload(raw, name, b"AAAA", filename).status_code

        worker = threading.Thread(target=upload_u1)
        worker.start()
        assert paused.wait(timeout=10), "U1 未到制品已 link 的暂停点"
        changer = {}

        def do_changer():
            try:
                changer["del"] = raw.delete(
                    f"/admin/packages/{name}", auth=AUTH).status_code
                changer["u2"] = self._upload(
                    raw, name, b"BBBB", filename).status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                changer["error"] = exc

        changer_thread = threading.Thread(target=do_changer)
        changer_thread.start()
        # 给两种实现都留调度窗口：旧实现 changer 能在窗口内完成换代；
        # 新实现它会被 per-artifact 锁挡住，随后统一放行，最终串行收敛。
        changer_thread.join(timeout=0.3)
        release.set()
        worker.join(timeout=10)
        changer_thread.join(timeout=10)
        assert not worker.is_alive() and not changer_thread.is_alive()
        assert "error" not in changer, changer.get("error")
        assert changer.get("del") == 204 and changer.get("u2") == 200, changer
        assert results.get("u1") in (200, 500), results
        # 关键断言：U1 的失败回滚不得删除 U2 已成功发布的制品。
        assert artifact.is_file(), "U2 的 200 制品被 U1 的回滚误删"
        assert artifact.read_bytes() == b"BBBB"
        sidecar = artifact.with_name(artifact.name + ".sha256")
        assert sidecar.read_text().strip() == hashlib.sha256(b"BBBB").hexdigest()

    def test_created_dir_cleanup_does_not_break_concurrent_upload(
            self, tmp_packages_dir, monkeypatch):
        """首个上传失败后的 ``os.rmdir`` 不得把另一并发上传的建目录步骤踩掉。

        旧实现 ``created_dir`` 判断、``pkg_dir()`` 与 mkstemp 不在同一临界区：
        U1 已失败并在 finally 清空目录时，U2 已通过 ``created_dir`` 预检但
        还没 mkstemp，rmdir 删掉空目录 → U2 的 mkstemp ENOENT 500。
        """
        import asyncio
        import threading

        import main as m
        from starlette.requests import Request

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        name = "r260-created-dir"
        filename = f"{name}-1.0.whl"
        monkeypatch.setattr(m, "_maybe_sweep_stale_uploads", lambda: None)
        monkeypatch.setattr(m, "MAX_UPLOAD_BYTES", 4)

        def make_request():
            return Request({
                "type": "http", "method": "POST", "path": "/",
                "headers": [], "client": ("127.0.0.1", 12345),
                "server": ("testserver", 80), "scheme": "http",
                "http_version": "1.1", "query_string": b"",
            })

        class FakeContent:
            def __init__(self, chunks):
                self.filename = filename
                self._chunks = list(chunks)

            async def read(self, _size):
                return self._chunks.pop(0) if self._chunks else b""

        real_pkg_dir = m.pkg_dir
        real_rmdir = os.rmdir
        rm_dir_entered = threading.Event()
        release_rmdir = threading.Event()
        pkg_dir_entered = threading.Event()
        release_pkg_dir = threading.Event()
        ids = {}

        def controlled_pkg_dir(pkg_name):
            result = real_pkg_dir(pkg_name)
            if threading.get_ident() == ids.get("u2"):
                pkg_dir_entered.set()
                assert release_pkg_dir.wait(timeout=10), "U2 pkg_dir 未被放行"
            return result

        def controlled_rmdir(path):
            if threading.get_ident() == ids.get("u1"):
                rm_dir_entered.set()
                assert release_rmdir.wait(timeout=10), "U1 rmdir 未被放行"
            return real_rmdir(path)

        monkeypatch.setattr(m, "pkg_dir", controlled_pkg_dir)
        monkeypatch.setattr(m.os, "rmdir", controlled_rmdir)
        out = {}

        def run_upload(key, chunks):
            ids[key] = threading.get_ident()

            async def go():
                return await m._store_upload(
                    make_request(), "testuser", FakeContent(chunks), name, "1.0")

            try:
                out[key] = asyncio.run(go())
            except BaseException as exc:  # HTTPException 413 is expected for U1
                out[key] = exc

        u1 = threading.Thread(target=run_upload, args=("u1", [b"12345678"]))
        u1.start()
        try:
            assert rm_dir_entered.wait(timeout=10), "U1 未进入 rmdir 清理"
            u2 = threading.Thread(target=run_upload, args=("u2", [b"ok", b""]))
            u2.start()
            # 旧实现里 U2 会先走到 pkg_dir 再被钩子暂停；修复后 U2 在
            # setup 锁上等待，不会在 U1 的 rmdir 前进入。给两种实现都留出
            # 调度时间，随后统一放行。
            pkg_dir_entered.wait(timeout=0.3)
        finally:
            release_rmdir.set()
            u1.join(timeout=10)
        release_pkg_dir.set()
        u2.join(timeout=10)
        assert not u1.is_alive() and not u2.is_alive()

        from fastapi import HTTPException
        assert isinstance(out.get("u1"), HTTPException) and out["u1"].status_code == 413
        assert isinstance(out.get("u2"), dict), out.get("u2")
        assert (tmp_packages_dir / name / filename).read_bytes() == b"ok"


class TestSidecarBackfillConcurrencyR260:
    def test_lazy_backfill_does_not_overwrite_newer_sidecar(
            self, tmp_packages_dir, monkeypatch):
        """旧制品无 sidecar 时索引触发懒回填；回填期间 delete+同名重传。

        旧实现 ``sc.write_text`` 直接把旧代制品哈希覆盖到新代 sidecar 上，
        之后索引永久信任错误哈希（pip hash mismatch）。修复必须保证回填
        不覆盖已出现的 sidecar，并在制品已被替换时不写缓存。
        """
        import hashlib
        import threading

        import main as m

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r260-sidecar"
        filename = f"{name}-1.0.whl"
        package = tmp_packages_dir / name
        package.mkdir()
        artifact = package / filename
        artifact.write_bytes(b"old bytes")
        old_digest = hashlib.sha256(b"old bytes").hexdigest()
        new_digest = hashlib.sha256(b"new bytes").hexdigest()

        real_hash = m.hash_file_streamed
        hash_entered = threading.Event()
        release_hash = threading.Event()

        def slow_hash(path):
            digest = real_hash(path)
            if Path(path).name == filename:
                hash_entered.set()
                assert release_hash.wait(timeout=10), "回填未被放行"
            return digest

        monkeypatch.setattr(m, "hash_file_streamed", slow_hash)
        raw = TestClient(m.app, raise_server_exceptions=False)
        result = {}

        def read_legacy_index():
            result["response"] = raw.get(f"/simple/{name}/", auth=AUTH)

        worker = threading.Thread(target=read_legacy_index)
        worker.start()
        assert hash_entered.wait(timeout=10), "索引未触发懒回填"
        changer = {}

        def do_changer():
            try:
                changer["del"] = raw.delete(
                    f"/admin/packages/{name}", auth=AUTH).status_code
                r = raw.post(
                    "/", auth=AUTH, data={"name": name, "version": "1.0"},
                    files={"content": (filename, b"new bytes",
                                       "application/octet-stream")})
                changer["post"] = r.status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                changer["error"] = exc

        changer_thread = threading.Thread(target=do_changer)
        changer_thread.start()
        # R247 后 delete 会被 artifact_sha256 持有的 per-artifact 锁挡住；
        # 旧实现则在窗口内完成换代。两种实现都统一放行后校验最终 sidecar。
        changer_thread.join(timeout=0.3)
        release_hash.set()
        worker.join(timeout=10)
        changer_thread.join(timeout=10)
        assert not worker.is_alive() and not changer_thread.is_alive()
        assert "error" not in changer, changer.get("error")
        assert changer.get("del") == 204 and changer.get("post") == 200, changer
        assert result["response"].status_code == 200

        sidecar = artifact.with_name(artifact.name + ".sha256")
        assert sidecar.read_text().strip() == new_digest
        assert m.artifact_sha256(artifact) == new_digest
        page = raw.get(f"/simple/{name}/", auth=AUTH)
        assert f"#sha256={new_digest}" in page.text
        assert f"#sha256={old_digest}" not in page.text


class TestSidecarStaleSelfHealR261:
    """R261: 自愈仅限「旧代残留（制品 mtime 明显新于 sidecar）」的代际错位。"""

    def test_wrong_valid_sidecar_old_generation_self_heals(
            self, tmp_packages_dir, monkeypatch):
        import hashlib
        import time
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "stale-sc"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / f"{name}-1.0.whl"
        sc = artifact.with_name(artifact.name + ".sha256")
        # 旧代 sidecar：合法 64 hex 但内容错误，mtime 明显早于制品。
        sc.write_text("0" * 64)
        old = time.time() - (m.SIDECAR_STALE_SECONDS + 60)
        os.utime(sc, (old, old))
        payload = b"genuine artifact bytes"
        artifact.write_bytes(payload)
        real = hashlib.sha256(payload).hexdigest()

        calls = []
        real_hash = m.hash_file_streamed

        def counting_hash(path):
            calls.append(path)
            return real_hash(path)

        monkeypatch.setattr(m, "hash_file_streamed", counting_hash)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{name}/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={real}" in resp.text
        assert f"#sha256={'0' * 64}" not in resp.text
        assert len(calls) == 1, "旧代错位只重算一次，不做每次 GET 全文件读"
        assert sc.read_text().strip() == real, "权威哈希已回填 sidecar"

        calls.clear()
        resp2 = raw.get(f"/simple/{name}/", auth=AUTH)
        assert resp2.status_code == 200
        assert calls == [], "自愈后 sidecar 已新于制品，不得再全文件重算"

    def test_inplace_tamper_slightly_newer_keeps_sidecar_anchor(
            self, tmp_packages_dir, monkeypatch):
        """R261 约束：就地篡改只让 mtime 略微变新（<1s），不得触发自愈；
        索引仍宣告 sidecar 的旧哈希，篡改由 pip hash mismatch 暴露。"""
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "tamper-sc"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / f"{name}-1.0.whl"
        payload = b"original artifact bytes"
        artifact.write_bytes(payload)
        real = hashlib.sha256(payload).hexdigest()
        sc = artifact.with_name(artifact.name + ".sha256")
        sc.write_text(real)
        artifact.write_bytes(b"tampered in place")
        sc_mtime = sc.stat().st_mtime
        os.utime(artifact, (sc_mtime + 0.2, sc_mtime + 0.2))
        gap = artifact.stat().st_mtime - sc.stat().st_mtime
        assert 0 < gap < m.SIDECAR_STALE_SECONDS

        calls = []
        real_hash = m.hash_file_streamed

        def counting_hash(path):
            calls.append(path)
            return real_hash(path)

        monkeypatch.setattr(m, "hash_file_streamed", counting_hash)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{name}/", auth=AUTH)
        assert resp.status_code == 200
        assert f"#sha256={real}" in resp.text, "仍宣告旧 sidecar 哈希（完整性锚点）"
        tampered = hashlib.sha256(b"tampered in place").hexdigest()
        assert f"#sha256={tampered}" not in resp.text
        assert calls == [], "轻微 mtime 差不得触发全文件重算"
        assert sc.read_text().strip() == real, "sidecar 未被篡改内容污染"

    def test_repair_abandons_when_generation_changes_at_entry(
            self, tmp_packages_dir, monkeypatch):
        """P2-1 决定性复现：换代事件卡在 _repair_sidecar 入口（hash 已完成
        之后），无条件 os.replace 会把旧代哈希写进新代 sidecar——R260 的
        pip hash mismatch 回归。修复必须在 replace 前复核 sidecar/制品
        inode，换代即放弃写入。"""
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "race-sc"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / f"{name}-1.0.whl"
        sc = artifact.with_name(artifact.name + ".sha256")
        artifact.write_bytes(b"generation one")
        sc.write_bytes(b"\xff\xfe" + b"0" * 62)  # 非法 sidecar ⇒ 触发 repair
        new_payload = b"generation two"
        new_digest = hashlib.sha256(new_payload).hexdigest()

        real_repair = m._repair_sidecar
        switched = {"done": False}

        def switch_then_repair(sc_arg, digest, path, **kwargs):
            if not switched["done"]:
                switched["done"] = True
                # 换代：旧代制品 + sidecar 同时换成新 inode。
                artifact.unlink()
                sc.unlink()
                artifact.write_bytes(new_payload)
                sc.write_text(new_digest)
            return real_repair(sc_arg, digest, path, **kwargs)

        monkeypatch.setattr(m, "_repair_sidecar", switch_then_repair)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{name}/", auth=AUTH)
        assert switched["done"] is True
        assert resp.status_code == 200
        assert sc.read_text().strip() == new_digest, \
            "换代后新代 sidecar 不得被旧代哈希覆盖"

    def test_repair_abandons_when_sidecar_identity_changes_at_entry(
            self, tmp_packages_dir, monkeypatch):
        """P2-1：只换代 sidecar（制品 inode 不变）时同样必须放弃覆盖。"""
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "race-sc-sidecar"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / f"{name}-1.0.whl"
        sc = artifact.with_name(artifact.name + ".sha256")
        artifact.write_bytes(b"stable artifact")
        sc.write_bytes(b"\xff\xfe" + b"0" * 62)
        new_digest = hashlib.sha256(b"another writer").hexdigest()

        real_repair = m._repair_sidecar
        switched = {"done": False}

        def switch_then_repair(sc_arg, digest, path, **kwargs):
            if not switched["done"]:
                switched["done"] = True
                sc.unlink()  # 新 inode
                sc.write_text(new_digest)
            return real_repair(sc_arg, digest, path, **kwargs)

        monkeypatch.setattr(m, "_repair_sidecar", switch_then_repair)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{name}/", auth=AUTH)
        assert switched["done"] is True
        assert resp.status_code == 200
        assert sc.read_text().strip() == new_digest, \
            "并发写入的新 sidecar 不得被旧代 repair 覆盖"


class TestSidecarSelfHealLockR246:
    """R246: 自愈的 hash→replace 窗口必须由 per-artifact sidecar 锁覆盖。

    P2-1 现有实现只有 inode CAS：复核发生在 ``os.replace`` 之前，复核通过后
    到 replace 之间的亚微秒窗口里，同 inode 的历史换代仍可被改名换入，旧代
    哈希随之写进新代 sidecar。修复要求自愈全过程持有跨进程 flock；换代方
    （锁的合作者）在窗口内抢锁失败即推迟换代，最终 sidecar 保持新代哈希。
    """

    @staticmethod
    def _lock_path(m, sc):
        """换代方使用的锁路径：新实现暴露 helper；旧实现用无人持有的路径。"""
        helper = getattr(m, "_sidecar_lock_path", None)
        if helper is not None:
            return helper(sc)
        import hashlib as _hl
        key = _hl.sha256(str(sc).encode()).hexdigest()
        return Path(tempfile.gettempdir()) / f"r246-old-{key}.lock"

    def test_self_heal_holds_lock_across_hash_to_replace(
            self, tmp_packages_dir, monkeypatch):
        import fcntl
        import hashlib
        import threading
        import main as m

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r246-lock"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / f"{name}-1.0.whl"
        sc = artifact.with_name(artifact.name + ".sha256")
        artifact.write_bytes(b"generation one")
        # 非法 sidecar ⇒ artifact_sha256 走 _repair_sidecar 分支。
        sc.write_bytes(b"\xff\xfe" + b"0" * 62)
        new_payload = b"generation two"
        new_digest = hashlib.sha256(new_payload).hexdigest()

        lock_path = self._lock_path(m, sc)
        state = {"swapped": False, "deferred": False}
        swap_requested = threading.Event()
        swap_done = threading.Event()

        def generation_swapper():
            """换代方专线程：恰在 replace 前抢锁；抢到即窗口内换代，否则推迟。"""
            try:
                if not swap_requested.wait(timeout=10):
                    return
                fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
                try:
                    try:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except OSError:
                        # 抢锁失败 ⇒ 自愈方持有锁覆盖了该窗口 ⇒ 推迟换代。
                        state["deferred"] = True
                        return
                    artifact.unlink()
                    sc.unlink()
                    artifact.write_bytes(new_payload)
                    sc.write_text(new_digest)
                    state["swapped"] = True
                finally:
                    os.close(fd)
            finally:
                swap_done.set()

        swapper = threading.Thread(target=generation_swapper)
        swapper.start()

        real_replace = os.replace

        def hooked_replace(src, dst, *a, **kw):
            # 卡在 _repair_sidecar 的 CAS 复核之后、真正 os.replace 之前。
            if Path(dst) == sc:
                swap_requested.set()
                assert swap_done.wait(timeout=10), "换代方未在窗口内结束"
            return real_replace(src, dst, *a, **kw)

        monkeypatch.setattr(m.os, "replace", hooked_replace)
        outcome = {}

        def do_repair():
            try:
                outcome["digest"] = m.artifact_sha256(artifact)
            except BaseException as exc:  # pragma: no cover - 暴露异常
                outcome["error"] = exc

        worker = threading.Thread(target=do_repair)
        worker.start()
        worker.join(timeout=15)
        swapper.join(timeout=10)
        assert not worker.is_alive() and not swapper.is_alive()
        assert "error" not in outcome, outcome.get("error")

        if state["deferred"]:
            # 窗口内抢锁失败 ⇒ 自愈结束后（锁已释放）补做换代。
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                artifact.unlink()
                sc.unlink()
                artifact.write_bytes(new_payload)
                sc.write_text(new_digest)
                state["swapped"] = True
            finally:
                os.close(fd)

        assert state["swapped"] is True, "换代方未执行换代"
        assert sc.read_text().strip() == new_digest, \
            "换代后的 sidecar 不得被旧代 repair 的哈希覆盖"

    def test_lock_released_on_exception(self, tmp_packages_dir, monkeypatch):
        """锁释放必须可靠：临界区抛异常也要解锁，后续持有者可立即拿到。"""
        import fcntl
        import main as m

        sc = tmp_packages_dir / "r246-exception.sha256"
        lock_path = m._sidecar_lock_path(sc)
        with pytest.raises(RuntimeError):
            with m._sidecar_lock(sc):
                raise RuntimeError("boom")
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            os.close(fd)

    def test_lock_is_cross_process_flock(self, tmp_packages_dir, monkeypatch):
        """锁必须是 fcntl.flock（跨进程），不是 threading.Lock 或纯内存锁。"""
        import subprocess
        import sys
        import main as m

        sc = tmp_packages_dir / "r246-cross-process.sha256"
        lock_path = m._sidecar_lock_path(sc)
        probe = (
            "import fcntl, os, sys\n"
            "fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o600)\n"
            "try:\n"
            "    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "except OSError:\n"
            "    print('blocked')\n"
            "else:\n"
            "    print('acquired')\n"
            "finally:\n"
            "    os.close(fd)\n"
        )

        def ask_child():
            out = subprocess.run(
                [sys.executable, "-c", probe, str(lock_path)],
                capture_output=True, text=True, timeout=15, check=True)
            return out.stdout.strip()

        with m._sidecar_lock(sc):
            assert ask_child() == "blocked", "持锁期间子进程应抢锁失败"
        assert ask_child() == "acquired", "释放后子进程应能抢到锁"

    def test_waiter_completes_after_lock_release(self, tmp_packages_dir, monkeypatch):
        """避免死循环/无限等待：持锁期间的等待方在释放后有限时间内完成。"""
        import hashlib
        import threading
        import main as m

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        pkg = tmp_packages_dir / "r246-wait"
        pkg.mkdir()
        artifact = pkg / "a-1.0.whl"
        payload = b"abc"
        artifact.write_bytes(payload)
        digest = hashlib.sha256(payload).hexdigest()
        sc = m.sidecar_path(artifact)
        sc.write_text(digest)  # 合法且与制品同批 ⇒ 快路径，仅验证锁行为

        done = threading.Event()
        result = {}

        def waiter():
            result["digest"] = m.artifact_sha256(artifact)
            done.set()

        with m._sidecar_lock(sc):
            t = threading.Thread(target=waiter)
            t.start()
            assert not done.wait(timeout=0.2), "持锁期间另一线程不应进入临界区"
        assert done.wait(timeout=10), "释放后等待方应完成（不得无限等待）"
        t.join(timeout=10)
        assert not t.is_alive()
        assert result["digest"] == digest


class TestAuthLockoutStateR260:
    def test_backoff_counter_does_not_overflow_at_large_count(self, monkeypatch):
        """攻击者持续失败到 count≥1024 时 ``2.0 ** count`` 会 OverflowError。

        一旦溢出，这次失败状态不落盘（count 停在 1023、退避过期后每次
        错误口令都 500 且不再延长退避），指数退避对长期攻击者失效。
        """
        import main as m

        ip = "10.10.0.1"
        now = 1000.0
        monkeypatch.setattr(m, "_auth_failures", {
            ip: {"count": 1023, "last_seen": now, "lockout_until": 0.0},
        })
        m._auth_record_failure(ip, now)
        assert m._auth_failures[ip]["count"] == 1024
        assert 0 < m._auth_lockout_remaining(ip, now + 1) <= m.AUTH_BACKOFF_CAP_SECONDS
        # 退避到期后再失败一次也不得溢出。
        m._auth_record_failure(ip, now + m.AUTH_BACKOFF_CAP_SECONDS + 1)
        assert m._auth_failures[ip]["count"] == 1025

    def test_success_clear_does_not_mutate_dict_during_prune(self, monkeypatch):
        """``_auth_record_failure`` 的 TTL 清扫遍历 dict 时，成功登录的
        ``pop`` 不得并发改表——否则 RuntimeError 把认证 500。"""
        import threading
        import time

        import main as m

        class SlowItemsDict(dict):
            def items(self):
                for key, value in super().items():
                    yield key, value
                    time.sleep(0.02)

        monkeypatch.setattr(m, "AUTH_STATE_PRUNE_SIZE", 4)
        state = SlowItemsDict({
            f"ip-{i}": {"count": 1, "last_seen": 0.0, "lockout_until": 0.0}
            for i in range(4)
        })
        monkeypatch.setattr(m, "_auth_failures", state)
        errors = []

        def fail():
            try:
                m._auth_record_failure("fresh-ip", 10_000.0)
            except BaseException as exc:  # pragma: no cover - 红路径
                errors.append(exc)

        worker = threading.Thread(target=fail)
        worker.start()
        time.sleep(0.03)  # 让 worker 进入 items() 遍历窗口
        m._auth_record_success("ip-0")
        worker.join(timeout=5)
        assert not worker.is_alive()
        assert errors == [], errors
        assert "fresh-ip" in state
        assert "ip-0" not in state


class TestIndexValidatorRebuildR260:
    """R260：索引 ETag 必须能区分「同一秒内 delete + 重建」。

    旧 ETag 把 mtime 截断到整秒：删除后同秒重传（甚至换成另一个包）仍命
    旧 ETag，客户端带 If-None-Match 拿到 304 + 旧哈希，随后下载新制品
    直接 hash mismatch。
    """

    @staticmethod
    def _upload(client, name, payload, filename=None):
        return client.post(
            "/", auth=AUTH, data={"name": name, "version": "1.0"},
            files={"content": (filename or f"{name}-1.0.whl", payload,
                               "application/octet-stream")})

    def test_package_index_etag_changes_after_same_second_rebuild(
            self, client, tmp_packages_dir):
        import hashlib

        name = "r260-etag-pkg"
        filename = f"{name}-1.0.whl"
        assert self._upload(client, name, b"AAAA", filename).status_code == 200
        artifact = tmp_packages_dir / name / filename
        # 两次上传的 mtime 都落在同一整数秒（旧 ETag 只看 int(mtime)）。
        os.utime(artifact, ns=(1_700_000_000_100_000_000,
                               1_700_000_000_100_000_000))
        etag_before = client.get(f"/simple/{name}/", auth=AUTH).headers["etag"]

        assert client.delete(f"/admin/packages/{name}", auth=AUTH).status_code == 204
        assert self._upload(client, name, b"BBBB", filename).status_code == 200
        artifact = tmp_packages_dir / name / filename
        os.utime(artifact, ns=(1_700_000_000_900_000_000,
                               1_700_000_000_900_000_000))
        etag_after = client.get(f"/simple/{name}/", auth=AUTH).headers["etag"]

        assert etag_before != etag_after
        resp = client.get(f"/simple/{name}/", auth=AUTH,
                          headers={"If-None-Match": etag_before})
        assert resp.status_code == 200, "同一秒重建后不得 304 旧索引"
        assert f"#sha256={hashlib.sha256(b'BBBB').hexdigest()}" in resp.text

    def test_root_index_etag_changes_after_same_second_package_swap(
            self, client, tmp_packages_dir):
        old_name = "r260-etag-old"
        new_name = "r260-etag-new"
        assert self._upload(client, old_name, b"old").status_code == 200
        old_dir = tmp_packages_dir / old_name
        os.utime(old_dir, ns=(1_700_000_001_100_000_000,
                              1_700_000_001_100_000_000))
        os.utime(old_dir / f"{old_name}-1.0.whl",
                 ns=(1_700_000_001_100_000_000, 1_700_000_001_100_000_000))
        etag_before = client.get("/simple/", auth=AUTH).headers["etag"]

        assert client.delete(f"/admin/packages/{old_name}", auth=AUTH).status_code == 204
        assert self._upload(client, new_name, b"new").status_code == 200
        new_dir = tmp_packages_dir / new_name
        os.utime(new_dir, ns=(1_700_000_001_900_000_000,
                              1_700_000_001_900_000_000))
        os.utime(new_dir / f"{new_name}-1.0.whl",
                 ns=(1_700_000_001_900_000_000, 1_700_000_001_900_000_000))
        etag_after = client.get("/simple/", auth=AUTH).headers["etag"]

        assert etag_before != etag_after
        resp = client.get("/simple/", auth=AUTH,
                          headers={"If-None-Match": etag_before})
        assert resp.status_code == 200
        assert new_name in resp.text and old_name not in resp.text


class TestConditionalRequestsR260:
    """R260 P2：If-None-Match 存在时不得回退 If-Modified-Since。"""

    @staticmethod
    def _upload(client, name, payload, filename=None):
        return client.post(
            "/", auth=AUTH, data={"name": name, "version": "1.0"},
            files={"content": (filename or f"{name}-1.0.whl", payload,
                               "application/octet-stream")})

    def test_inm_mismatch_ignores_ims(self, client):
        name = "r260-cond"
        filename = f"{name}-1.0.whl"
        assert self._upload(client, name, b"conditional").status_code == 200
        etag = client.get(f"/simple/{name}/", auth=AUTH).headers["etag"]
        url = f"/simple/{name}/"

        # 不匹配的 INM + 命中的旧 IMS：INM 优先，必须返回 200 新内容。
        resp = client.get(url, auth=AUTH, headers={
            "If-None-Match": '"stale-etag"',
            "If-Modified-Since": "Wed, 21 Oct 2099 07:28:00 GMT",
        })
        assert resp.status_code == 200
        assert filename in resp.text

        # 根索引同样必须 INM 优先（不能因 IMS 较新而 304）。
        resp = client.get("/simple/", auth=AUTH, headers={
            "If-None-Match": '"stale-root-etag"',
            "If-Modified-Since": "Wed, 21 Oct 2099 07:28:00 GMT",
        })
        assert resp.status_code == 200
        assert name in resp.text

        # 命中的 INM + 旧 IMS：必须仍以 ETag 判定为 304。
        resp = client.get(url, auth=AUTH, headers={
            "If-None-Match": etag,
            "If-Modified-Since": "Thu, 01 Jan 1970 00:00:00 GMT",
        })
        assert resp.status_code == 304

    def test_empty_root_has_no_epoch_last_modified_and_ignores_ims(self, client):
        resp = client.get("/simple/", auth=AUTH)
        assert resp.status_code == 200
        assert "last-modified" not in resp.headers,             "空根索引不能发 Last-Modified: 0（1970）"
        resp = client.get(
            "/simple/", auth=AUTH,
            headers={"If-Modified-Since": "Wed, 21 Oct 2015 07:28:00 GMT"})
        assert resp.status_code == 200
        assert "Simple Index" in resp.text


class TestPackageIndexSnapshotR260:
    """R260 P2：包索引 body 与 ETag 必须来自同一次 files 扫描。"""

    def test_body_and_etag_share_single_files_snapshot(
            self, client, tmp_packages_dir, monkeypatch):
        import hashlib
        import shutil

        import main as m

        name = "r260-snapshot"
        filename = f"{name}-1.0.whl"
        old_bytes = b"old-snapshot-bytes"
        new_bytes = b"new-snapshot-bytes"
        old_digest = hashlib.sha256(old_bytes).hexdigest()
        new_digest = hashlib.sha256(new_bytes).hexdigest()
        assert client.post(
            "/", auth=AUTH, data={"name": name, "version": "1.0"},
            files={"content": (filename, old_bytes,
                               "application/octet-stream")}).status_code == 200
        package = tmp_packages_dir / name
        old_etag = m._package_listing_state(package)[0]

        real_state = m._package_listing_state
        switched = {"done": False}

        def state_after_delete_reupload(pkg_dir, *args, **kwargs):
            # 模拟 body 已按旧 files 扫描完成后，delete + 同名重传刚好在
            # _package_listing_state 之前完成；旧实现会在这里二次 glob 到新
            # 制品，body 还是旧哈希、ETag 却变成新哈希。
            if not switched["done"]:
                switched["done"] = True
                shutil.rmtree(pkg_dir)
                pkg_dir.mkdir()
                new_artifact = pkg_dir / filename
                new_artifact.write_bytes(new_bytes)
                new_artifact.with_name(new_artifact.name + ".sha256").write_text(
                    new_digest)
            return real_state(pkg_dir, *args, **kwargs)

        monkeypatch.setattr(m, "_package_listing_state",
                            state_after_delete_reupload)
        raw = TestClient(m.app, raise_server_exceptions=False)
        resp = raw.get(f"/simple/{name}/", auth=AUTH)
        assert switched["done"] is True
        assert resp.status_code == 200
        assert old_digest in resp.text
        assert new_digest not in resp.text
        assert resp.headers["etag"] == old_etag,             "ETag 必须与 body 使用同一份 files/stat 快照"


class TestActiveUploadSweepR260:
    def test_inflight_upload_is_not_swept_as_stale(self, tmp_packages_dir, monkeypatch):
        """客户端停滞导致 ``.upload`` mtime 超过 24h 时，清扫不得删在途文件。

        旧实现只按 mtime 判断，把仍被上传线程持有的临时文件 unlink；上传恢复
        后 ``os.link`` 目标路径消失，整个上传 500（且 finally 把空包目录删掉）。
        """
        import asyncio
        import threading
        import time

        import main as m
        from starlette.requests import Request

        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        name = "r260-live-sweep"
        filename = f"{name}-1.0.whl"
        monkeypatch.setattr(m, "_maybe_sweep_stale_uploads", lambda: None)

        request = Request({
            "type": "http", "method": "POST", "path": "/",
            "headers": [], "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80), "scheme": "http",
            "http_version": "1.1", "query_string": b"",
        })

        class SlowContent:
            def __init__(self):
                self.filename = filename
                self.calls = 0
                self.entered = threading.Event()
                self.resume = threading.Event()

            async def read(self, _size):
                self.calls += 1
                if self.calls == 1:
                    return b"first-chunk"
                if self.calls == 2:
                    self.entered.set()
                    assert self.resume.wait(timeout=10), "上传未被放行"
                    return b"second-chunk"
                return b""

        content = SlowContent()
        out = {}

        def run_upload():
            try:
                out["value"] = asyncio.run(m._store_upload(
                    request, "testuser", content, name, "1.0"))
            except BaseException as exc:  # pragma: no cover - 红路径
                out["error"] = exc

        worker = threading.Thread(target=run_upload)
        worker.start()
        try:
            assert content.entered.wait(timeout=10), "上传未进入停滞点"
            # now 远超 24h 阈值，证明「只看 mtime」会命中在途临时文件。
            removed = m._sweep_stale_uploads(
                now=time.time() + m.UPLOAD_STALE_SECONDS + 60)
            assert removed == 0, f"清掉了 {removed} 个在途 .upload"
        finally:
            content.resume.set()
            worker.join(timeout=10)
        assert not worker.is_alive()
        assert "error" not in out, out.get("error")
        assert isinstance(out.get("value"), dict)
        assert (tmp_packages_dir / name / filename).read_bytes() == b"first-chunksecond-chunk"


# ---------------------------------------------------------------------------
# R247：所有改写 sidecar/制品代际的生产面共用同一把「共享卷」per-artifact 锁
# ---------------------------------------------------------------------------
class TestSharedVolumeArtifactLockR247:
    """R247: 自愈 / 上传 / 删除必须共用同一把落在新共享卷上的 per-artifact flock。

    R246 只让 artifact_sha256 持锁，且锁文件落在 ``tempfile.gettempdir()``：
    多副本共享 PACKAGES_DIR 卷而 /tmp 各自隔离时锁不互斥；上传/删除换代方根本
    不持锁，仍能在自愈的 hash→replace 窗口里换代，把旧代哈希写进新代 sidecar。
    """

    @staticmethod
    def _auth_client(m):
        return TestClient(m.app, raise_server_exceptions=False)

    @staticmethod
    def _probe_lock(m, sc):
        """非阻塞探测 sc 对应的 per-artifact 锁此刻是否被别人持有。"""
        import fcntl
        lp = m._sidecar_lock_path(sc)
        fd = os.open(lp, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return True
            return False
        finally:
            os.close(fd)

    def test_lock_path_on_shared_volume_and_meta_filtered(
            self, tmp_packages_dir, monkeypatch):
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        sc = tmp_packages_dir / "pkg" / "a-1.0.whl.sha256"
        lp = m._sidecar_lock_path(sc)
        assert lp.parent == tmp_packages_dir, (
            "锁文件必须落在共享卷 PACKAGES_DIR 根，不能是进程私有 /tmp")
        assert m.is_meta_file(lp.name), "锁文件必须被 is_meta_file 过滤"

    def test_lock_is_reentrant_same_thread(self, tmp_packages_dir, monkeypatch):
        """上传面持锁时调用 artifact_sha256（同线程）不得 flock 自锁。"""
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        sc = tmp_packages_dir / "r247-reentrant.sha256"
        entered = threading.Event()

        def nested():
            with m._sidecar_lock(sc):
                with m._sidecar_lock(sc):
                    entered.set()

        t = threading.Thread(target=nested)
        t.daemon = True
        t.start()
        assert entered.wait(timeout=3), "同一线程嵌套持锁应直接重入，不得阻塞"
        t.join(timeout=5)

    def test_lock_shared_across_replicas_with_isolated_tmp(
            self, tmp_packages_dir, monkeypatch):
        """两个副本 PACKAGES_DIR 相同、TMPDIR 不同，仍是同一把锁。"""
        import subprocess
        import sys
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        sc = tmp_packages_dir / "replica" / "a-1.0.whl.sha256"
        replica_tmp = tmp_packages_dir.parent / "replica-tmp"
        replica_tmp.mkdir(exist_ok=True)
        app_dir = str(Path(m.__file__).parent)
        probe = (
            "import os, sys, fcntl\n"
            "from pathlib import Path\n"
            "import main as m\n"
            "fd = os.open(m._sidecar_lock_path(Path(sys.argv[1])),\n"
            "             os.O_CREAT | os.O_RDWR, 0o600)\n"
            "try:\n"
            "    try:\n"
            "        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
            "    except OSError:\n"
            "        print('blocked')\n"
            "    else:\n"
            "        print('acquired')\n"
            "finally:\n"
            "    os.close(fd)\n"
        )
        env = dict(os.environ)
        env["PYTHONPATH"] = app_dir + os.pathsep + env.get("PYTHONPATH", "")
        env["TMPDIR"] = str(replica_tmp)
        env["PACKAGES_DIR"] = str(tmp_packages_dir)
        with m._sidecar_lock(sc):
            out = subprocess.run(
                [sys.executable, "-c", probe, str(sc)],
                capture_output=True, text=True, timeout=15, env=env, check=True)
        assert out.stdout.strip() == "blocked", (out.stdout, out.stderr)

    def test_upload_publication_holds_artifact_lock(
            self, tmp_packages_dir, monkeypatch):
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r247-upload-lock"
        filename = f"{name}-1.0.whl"
        real_link = os.link
        at_link = threading.Event()
        release = threading.Event()
        observed = {}

        def hooked_link(src, dst, *a, **kw):
            if ".sha256." in Path(src).name and not at_link.is_set():
                at_link.set()
                observed["locked"] = self._probe_lock(m, Path(dst))
                assert release.wait(timeout=10), "上传未被放行"
            return real_link(src, dst, *a, **kw)

        monkeypatch.setattr(m.os, "link", hooked_link)
        client = self._auth_client(m)
        out = {}

        def do_upload():
            try:
                r = client.post(
                    "/", auth=AUTH, data={"name": name, "version": "1.0"},
                    files={"content": (filename, b"payload",
                                       "application/octet-stream")})
                out["status"] = r.status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                out["error"] = exc

        t = threading.Thread(target=do_upload)
        t.start()
        try:
            assert at_link.wait(timeout=10), "上传未到达 sidecar link 点"
        finally:
            release.set()
        t.join(timeout=10)
        assert not t.is_alive()
        assert "error" not in out, out.get("error")
        assert out.get("status") == 200, out
        assert observed.get("locked") is True, "上传发布段必须持有 per-artifact 锁"

    def test_delete_holds_artifact_lock(self, tmp_packages_dir, monkeypatch):
        import hashlib
        import shutil
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r247-delete-lock"
        filename = f"{name}-1.0.whl"
        d = tmp_packages_dir / name
        d.mkdir()
        artifact = d / filename
        artifact.write_bytes(b"payload")
        sc = m.sidecar_path(artifact)
        sc.write_text(hashlib.sha256(b"payload").hexdigest())
        real_rmtree = shutil.rmtree
        at_rmtree = threading.Event()
        release = threading.Event()
        observed = {}

        def hooked_rmtree(path, *a, **kw):
            if Path(path) == d and not at_rmtree.is_set():
                at_rmtree.set()
                observed["locked"] = self._probe_lock(m, sc)
                assert release.wait(timeout=10), "删除未被放行"
            return real_rmtree(path, *a, **kw)

        monkeypatch.setattr(m.shutil, "rmtree", hooked_rmtree)
        client = self._auth_client(m)
        out = {}

        def do_delete():
            try:
                r = client.delete(f"/admin/packages/{name}", auth=AUTH)
                out["status"] = r.status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                out["error"] = exc

        t = threading.Thread(target=do_delete)
        t.start()
        try:
            assert at_rmtree.wait(timeout=10), "删除未到达 rmtree 点"
        finally:
            release.set()
        t.join(timeout=10)
        assert not t.is_alive()
        assert "error" not in out, out.get("error")
        assert out.get("status") == 204, out
        assert observed.get("locked") is True, "删除整包必须持有 per-artifact 锁"

    def test_generation_change_vs_self_heal_serializes(
            self, tmp_packages_dir, monkeypatch):
        """delete+重传换代不得把旧代 repair 的哈希写进新代 sidecar。"""
        import hashlib
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r247-gen-race"
        filename = f"{name}-1.0.whl"
        pkg = tmp_packages_dir / name
        pkg.mkdir()
        artifact = pkg / filename
        artifact.write_bytes(b"OLD")
        sc = m.sidecar_path(artifact)
        sc.write_bytes(b"\xff\xfe" + b"0" * 62)  # 非法 ⇒ 走 repair 分支
        new_payload = b"NEW-GENERATION"
        new_digest = hashlib.sha256(new_payload).hexdigest()
        real_replace = os.replace
        real_rmtree = __import__("shutil").rmtree
        at_replace = threading.Event()
        changer_done = threading.Event()

        def hooked_replace(src, dst, *a, **kw):
            if Path(dst) == sc:
                at_replace.set()
                # 新实现里换代方会被同一把锁挡住；有界等待避免测试死锁。
                changer_done.wait(timeout=3)
            return real_replace(src, dst, *a, **kw)

        def generation_rmtree(path, *a, **kw):
            """换代：删制品与 sidecar，保留自愈的 .upload 临时文件。

            rmtree 会把 repair 的 tmp 一并删掉，让 os.replace 抛 ENOENT 从而
            掩盖竞态；只删「已发布代」才能把 hash→replace 窗口真正拉到可达。
            """
            if Path(path) == pkg:
                for p in sorted(pkg.iterdir()):
                    if p.is_file() and not p.name.endswith(".upload"):
                        p.unlink()
                return
            return real_rmtree(path, *a, **kw)

        monkeypatch.setattr(m.os, "replace", hooked_replace)
        monkeypatch.setattr(m.shutil, "rmtree", generation_rmtree)
        client = self._auth_client(m)
        changer = {}

        def generation_changer():
            try:
                changer["del"] = client.delete(
                    f"/admin/packages/{name}", auth=AUTH).status_code
                r = client.post(
                    "/", auth=AUTH, data={"name": name, "version": "1.0"},
                    files={"content": (filename, new_payload,
                                       "application/octet-stream")})
                changer["post"] = r.status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                changer["error"] = exc
            finally:
                changer_done.set()

        heal = {}

        def do_self_heal():
            try:
                heal["digest"] = m.artifact_sha256(artifact)
            except BaseException as exc:  # pragma: no cover - 暴露异常
                heal["error"] = exc

        w = threading.Thread(target=do_self_heal)
        w.start()
        assert at_replace.wait(timeout=10), "自愈未到达 replace 前窗口"
        t = threading.Thread(target=generation_changer)
        t.start()
        w.join(timeout=25)
        t.join(timeout=25)
        assert not w.is_alive() and not t.is_alive(), "线程未收敛（疑似死锁）"
        assert "error" not in heal, heal.get("error")
        assert "error" not in changer, changer.get("error")
        assert changer.get("del") == 204 and changer.get("post") == 200, changer
        assert sc.is_file() and sc.read_text().strip() == new_digest, \
            "换代后 sidecar 必须是新代哈希，不得被旧代 self-heal 覆盖"

    def test_lock_file_not_exposed_in_index_or_download(
            self, tmp_packages_dir, monkeypatch):
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r247-leak"
        d = tmp_packages_dir / name
        d.mkdir()
        artifact = d / f"{name}-1.0.whl"
        payload = b"abc"
        artifact.write_bytes(payload)
        sc = m.sidecar_path(artifact)
        sc.write_text(hashlib.sha256(payload).hexdigest())
        # 规范锁文件在包根；再模拟一个误落进包目录的同名锁文件，索引/下载必须挡住。
        lock_name = m._sidecar_lock_path(sc).name
        in_pkg = d / lock_name
        in_pkg.touch()
        assert m.is_meta_file(lock_name), "is_meta_file 必须过滤 .lock"
        assert in_pkg not in m._artifact_files(d)
        client = self._auth_client(m)
        idx = client.get(f"/simple/{name}/", auth=AUTH)
        assert idx.status_code == 200
        assert lock_name not in idx.text, "锁文件不得出现在包索引页"
        dl = client.get(f"/packages/{name}/{lock_name}", auth=AUTH)
        assert dl.status_code == 404, "锁文件不得被下载"

    def test_idempotent_reupload_while_lock_held_does_not_deadlock(
            self, tmp_packages_dir, monkeypatch):
        """同 sha 重传的 FileExistsError 分支会在持锁时调 artifact_sha256。"""
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r247-reentrant-upload"
        filename = f"{name}-1.0.whl"
        client = self._auth_client(m)
        args = ("/",)

        def post():
            return client.post(
                "/", auth=AUTH, data={"name": name, "version": "1.0"},
                files={"content": (filename, b"same bytes",
                                   "application/octet-stream")})

        assert post().status_code == 200
        out = {}

        def again():
            try:
                out["status"] = post().status_code
            except BaseException as exc:  # pragma: no cover - 暴露异常
                out["error"] = exc

        t = threading.Thread(target=again)
        t.daemon = True
        t.start()
        t.join(timeout=10)
        assert not t.is_alive(), "同 sha 重传在持锁调用 artifact_sha256 时自锁"
        assert "error" not in out, out.get("error")
        assert out.get("status") == 200, out


class TestLockFileGCSafetyR255:
    """R255: 锁文件 GC 可行性证明 + 「不可安全 GC」限制登记。

    R247 把 per-artifact flock 锁文件常驻 PACKAGES_DIR 根以保 inode 稳定，交接
    登记「大量制品会留下小文件，安全 GC 需额外代际协议」。本组用可执行证据
    证明：在当前「按确定性路径 open(O_CREAT) + flock」的设计下，任何 unlink
    锁文件的 GC 都会破坏互斥；因此本轮不实施 GC，仅登记限制并锁定不变量。
    """

    @staticmethod
    def _open_lock(lp: Path) -> int:
        return os.open(lp, os.O_CREAT | os.O_RDWR, 0o600)

    def test_naive_unlink_while_holder_active_breaks_mutual_exclusion(
            self, tmp_packages_dir, monkeypatch):
        """持锁者未释放时 unlink ⇒ 新请求锁到新 inode，互斥失效（证明面）。"""
        import fcntl
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        lp = m._sidecar_lock_path(
            tmp_packages_dir / "gc-race" / "a-1.0.whl.sha256")

        holder = self._open_lock(lp)
        fcntl.flock(holder, fcntl.LOCK_EX)
        holder_ino = os.fstat(holder).st_ino
        try:
            lp.unlink()  # 模拟 GC：持锁者仍在临界区
            new = self._open_lock(lp)
            try:
                new_ino = os.fstat(new).st_ino
                assert new_ino != holder_ino, "unlink 后路径必须指向新 inode"
                # 若互斥仍成立，这里应阻塞；实际立即成功 ⇒ 两 inode 各有一把锁。
                fcntl.flock(new, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(new)
        finally:
            os.close(holder)

    def test_waiter_on_retired_inode_races_new_opener(
            self, tmp_packages_dir, monkeypatch):
        """等待者已 open 旧 inode：GC unlink 后它与新请求分锁两 inode。"""
        import fcntl
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        lp = m._sidecar_lock_path(
            tmp_packages_dir / "gc-waiter" / "a-1.0.whl.sha256")

        holder = self._open_lock(lp)
        fcntl.flock(holder, fcntl.LOCK_EX)
        waiter = self._open_lock(lp)  # 等待者：已在旧 inode 上，阻塞于 flock
        try:
            waiter_ino = os.fstat(waiter).st_ino
            lp.unlink()  # GC
            fcntl.flock(holder, fcntl.LOCK_UN)  # 持锁者退出，等待者拿到旧 inode
            fcntl.flock(waiter, fcntl.LOCK_EX | fcntl.LOCK_NB)
            new = self._open_lock(lp)  # 新请求：新 inode
            try:
                assert os.fstat(new).st_ino != waiter_ino
                fcntl.flock(new, fcntl.LOCK_EX | fcntl.LOCK_NB)  # 立即成功 ⇒ 破互斥
            finally:
                os.close(new)
        finally:
            os.close(waiter)
            os.close(holder)

    def test_gc_preserves_mutual_exclusion_desired_property(
            self, tmp_packages_dir, monkeypatch):
        """R257: 代际协议下，GC 期间旧持有/等待者与新请求仍互斥（可达）。

        R255 时该性质以 ``xfail(strict=True)`` 登记（旧确定性路径 + flock 模型下
        任何 unlink 都会分叉 inode，不可达）。R257 的「全局锚 A + 每制品代际文件
        G_K + 在途持有者 E + 代际锁 L_{K,G}」协议使活动持有者的 E 活账挡住 GC，
        代际不推进，新请求与旧持有者仍在**同一把 L** 上互斥——故本用例在协议
        开关置位后可达，移除 xfail。开关关闭时仍走 R247 旧稳定锁、GC no-op。
        """
        import fcntl
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        # 显式打开协议开关（共享卷 gate）；默认关闭时本性质仍不可达。
        (tmp_packages_dir / m._GEN_ENABLED_FLAG).touch()
        sc = tmp_packages_dir / "gc-xfail" / "a-1.0.whl.sha256"
        with m._sidecar_lock(sc):
            K = m._lock_key(sc)
            G = (tmp_packages_dir / m._GEN_DIR_NAME / f"{K}.lock").read_text(
            ).strip().split("\n", 1)[0]
            lp = m._gen_lock_path(K, G)
            assert m._gc_generation(K) is False, "活动持有者的 E 活账必须挡住 GC"
            fd = os.open(lp, os.O_RDWR)
            try:
                # 安全 GC 下，新请求必须被未退账的旧代持有者挡住。
                with pytest.raises(OSError):
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(fd)

    def test_delete_keeps_lock_inode_stable(self, tmp_packages_dir, monkeypatch):
        """R247 不变量：制品删除后锁文件常驻、inode 不漂移，故不可 GC。"""
        import hashlib
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r255-delete-inode"
        d = tmp_packages_dir / name
        d.mkdir()
        artifact = d / f"{name}-1.0.whl"
        payload = b"abc"
        artifact.write_bytes(payload)
        sc = m.sidecar_path(artifact)
        sc.write_text(hashlib.sha256(payload).hexdigest())
        lp = m._sidecar_lock_path(sc)
        lp.touch()
        ino_before = os.stat(lp).st_ino

        client = TestClient(m.app, raise_server_exceptions=False)
        assert client.delete(f"/admin/packages/{name}", auth=AUTH).status_code == 204
        assert not d.exists()
        assert lp.exists() and os.stat(lp).st_ino == ino_before, \
            "删除不得 unlink/重建锁文件（否则持锁者与后来者分锁不同 inode）"

    def test_stale_lock_file_never_exposed_in_index_or_download(
            self, tmp_packages_dir, monkeypatch):
        """GC 候选（制品已删）锁文件仍被 is_meta_file 挡在索引/下载之外。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        name = "r255-stale-lock"
        sc = tmp_packages_dir / name / "a-1.0.whl.sha256"
        lp = m._sidecar_lock_path(sc)
        lp.touch()  # 制品不存在 ⇒ 该锁文件是「GC 候选」
        assert m.is_meta_file(lp.name), "禁止放宽 is_meta_file"
        assert lp not in m._artifact_files(tmp_packages_dir)

        client = TestClient(m.app, raise_server_exceptions=False)
        # 包目录内伪造一个同名锁文件：索引页与下载端点都必须挡住。
        d = tmp_packages_dir / name
        d.mkdir(exist_ok=True)
        (d / lp.name).touch()
        idx = client.get(f"/simple/{name}/", auth=AUTH)
        assert idx.status_code == 200
        assert lp.name not in idx.text, "锁文件不得出现在包索引页"
        dl = client.get(f"/packages/{name}/{lp.name}", auth=AUTH)
        assert dl.status_code == 404, "锁文件不得被下载"


class TestLockGenerationR256:
    """R256/R257 代际 flock 协议（A + G_K + E + L_{K,G}）的可执行验收。

    全部用真 flock / 真 fork / 真共享 tmp 卷（monkeypatch ``PACKAGES_DIR`` 到
    tmp_path），不 mock fcntl、不引入墙上时钟 TTL。协议由共享卷上的显式开关
    ``.registry-lock-gen-enabled.lock`` gate：**默认关闭**时完全走 R247 旧稳定
    锁路径且 GC no-op（防混部锁分裂）；置位后生产持锁点（自愈/上传换代三段/
    删除 rmtree）统一走新协议，业务临界区不在 A 下，同线程重入不重复入账。

    NFS 语义（上线前置，未满足禁止置位）：所有副本必须挂**同一共享卷**；卷须
    提供跨副本一致的 flock（NFSv4 或启用 locking 的挂载），否则 A 与 E 的活性
    探针都不可信；O_EXCL / mkdir / unlink / rename 须原子且跨副本可见
    （actimeo=0 / noac 或等价配置），GEN_DIR / INFLIGHT_DIR 不得被各副本本地
    属性缓存；E 名用 uuid4 而非 host:pid 规避副本间 PID 撞名；正确性不依赖
    时钟（随机代际 id，无全局计数器、无 TTL）。GC 可由多副本并发发起，A 把
    判定+回收串行化，后到者重读状态即 no-op。

    上线序：先全量部署本代码但**不**放开关文件——此时新旧副本都走旧稳定路径、
    GC 关闭，混部不会锁分裂；确认全副本已升级且无回退计划后，再在共享卷放
    开关文件置位，由启动/周期清扫入口驱动 GC。若未经真实卷验证 flock 语义，
    保持开关关闭（退回 R255「常驻不 GC」现状），不得上本协议。
    """

    @staticmethod
    def _enable_gate(m, pkg: Path) -> None:
        (pkg / m._GEN_ENABLED_FLAG).write_text("1")

    @staticmethod
    def _read_gen(m, pkg: Path, K: str):
        gp = pkg / m._GEN_DIR_NAME / f"{K}.lock"
        G, rel = gp.read_text().strip().split("\n", 1)
        return G, rel, gp

    @staticmethod
    def _inflight(m, pkg: Path, K: str, G: str):
        return sorted((pkg / m._INFLIGHT_DIR_NAME).glob(f"{K}.{G}.*.lock"))

    def test_ce1_holder_blocks_gc(self, tmp_packages_dir, monkeypatch):
        """CE1（R255 反例 1）在新协议下消失：持 L 且 E 活 ⇒ GC 放弃。"""
        import fcntl
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "ce1" / "a-1.0.whl.sha256"
        with m._sidecar_lock(sc):
            K = m._lock_key(sc)
            G, _, gp = self._read_gen(m, tmp_packages_dir, K)
            lp = m._gen_lock_path(K, G)
            ino = os.stat(lp).st_ino
            assert m._gc_generation(K) is False, "活账必须挡住 GC"
            assert os.stat(lp).st_ino == ino, "GC 不得重建/漂移代际锁 inode"
            assert self._read_gen(m, tmp_packages_dir, K)[0] == G, "代际不得推进"
            assert len(self._inflight(m, tmp_packages_dir, K, G)) == 1
            # 第二个请求在同一 L 上被拒：互斥仍成立（A 只做元数据，不串行化业务）
            fd = os.open(lp, os.O_RDWR)
            try:
                with pytest.raises(OSError):
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(fd)
        # 退账后无活账且制品/ sidecar 不存在 ⇒ 候选成立，GC 成功
        assert m._gc_generation(K) is True
        assert not lp.exists() and not gp.exists()

    def test_ce2_waiter_blocks_gc(self, tmp_packages_dir, monkeypatch):
        """CE2（R255 反例 2）在新协议下消失：等待者已入账 ⇒ 代际不推进。"""
        import threading
        import time
        import fcntl
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "ce2" / "a-1.0.whl.sha256"
        entered_h, release_h = threading.Event(), threading.Event()
        entered_w, release_w = threading.Event(), threading.Event()
        seen, errors = {}, []

        def holder():
            try:
                with m._sidecar_lock(sc):
                    K = m._lock_key(sc)
                    G, _, _ = self._read_gen(m, tmp_packages_dir, K)
                    seen.update(K=K, G=G,
                                ino=os.stat(m._gen_lock_path(K, G)).st_ino)
                    entered_h.set()
                    assert release_h.wait(10)
            except BaseException as exc:  # pragma: no cover - 暴露异常
                errors.append(exc)
                entered_h.set()

        def waiter():
            try:
                with m._sidecar_lock(sc):
                    entered_w.set()
                    assert release_w.wait(10)
            except BaseException as exc:  # pragma: no cover - 暴露异常
                errors.append(exc)
                entered_w.set()

        th = threading.Thread(target=holder)
        th.start()
        assert entered_h.wait(10)
        tw = threading.Thread(target=waiter)
        tw.start()
        deadline = time.time() + 10
        while time.time() < deadline and len(
                self._inflight(m, tmp_packages_dir, seen["K"], seen["G"])) < 2:
            time.sleep(0.01)
        assert len(self._inflight(m, tmp_packages_dir, seen["K"], seen["G"])) == 2, \
            "waiter 必须先入账（E 活账）再阻塞在 flock(L)"
        assert m._gc_generation(seen["K"]) is False, "waiter 活账必须挡住 GC"
        lp = m._gen_lock_path(seen["K"], seen["G"])
        assert os.stat(lp).st_ino == seen["ino"], "GC 不得推进/重建代际锁"
        release_h.set()
        assert entered_w.wait(10), "waiter 应在同一 inode 上获得锁"
        assert os.stat(lp).st_ino == seen["ino"], "waiter 不得分锁到新 inode"
        fd = os.open(lp, os.O_RDWR)
        try:
            with pytest.raises(OSError):
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        finally:
            os.close(fd)
        release_w.set()
        th.join(10)
        tw.join(10)
        assert not th.is_alive() and not tw.is_alive()
        assert not errors, errors

    def test_gc_success_advances_generation(self, tmp_packages_dir, monkeypatch):
        """无活账 + 候选成立 ⇒ GC 回收旧 L/G_K，下次 acquire 得新 G、新 inode。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "gc-ok" / "a-1.0.whl.sha256"
        with m._sidecar_lock(sc):
            K = m._lock_key(sc)
            G, _, gp = self._read_gen(m, tmp_packages_dir, K)
            lp = m._gen_lock_path(K, G)
            old_identity = m._identity(lp)
        assert m._gc_generation(K) is True
        assert not lp.exists() and not gp.exists(), "旧代 L 与 G_K 必须被回收"
        with m._sidecar_lock(sc):
            G2, _, gp2 = self._read_gen(m, tmp_packages_dir, K)
            lp2 = m._gen_lock_path(K, G2)
            assert G2 != G, "随机代际 id 必须换代"
            assert lp2 != lp, "新代锁必须是不同路径"
            # 指纹判据（含 ctime）而不是裸 st_ino：inode 号会被复用，
            # 「新代锁必须是新 inode」在 ext4 上本身就是错判据（R262）。
            assert m._identity(lp2) != old_identity, "新代锁不得复用旧代身份"
            assert not lp.exists(), "旧代路径不得复活（ABA）"
        assert m._gc_generation(K) is True  # 退账后再次可回收

    def test_crash_recovery_no_ttl(self, tmp_packages_dir, monkeypatch):
        """子进程持锁后 os._exit（无 finally）：内核释放 flock，GC 无需 TTL 回收。"""
        import time
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "crash" / "a-1.0.whl.sha256"
        rd, wr = os.pipe()
        pid = os.fork()
        if pid == 0:  # child：入账 + 持 L 后硬退出，不执行 contextmanager finally
            os.close(rd)
            try:
                with m._sidecar_lock(sc):
                    K = m._lock_key(sc)
                    G = (tmp_packages_dir / m._GEN_DIR_NAME / f"{K}.lock").read_text(
                    ).strip().split("\n", 1)[0]
                    os.write(wr, f"{K}|{G}".encode())
                    os._exit(0)
            except BaseException:  # pragma: no cover - 子进程异常标记
                os.write(wr, b"ERR")
                os._exit(9)
        os.close(wr)
        payload = b""
        while True:
            chunk = os.read(rd, 256)
            if not chunk:
                break
            payload += chunk
        os.close(rd)
        os.waitpid(pid, 0)
        assert payload != b"ERR", "子进程未能入账并持锁"
        K, G = payload.decode().split("|")
        lp = m._gen_lock_path(K, G)
        assert lp.exists() and len(self._inflight(m, tmp_packages_dir, K, G)) == 1, \
            "崩溃应残留 E/L，由 GC 而非 finally 回收"
        recovered = False
        for _ in range(10):  # 有限次重试；不依赖 sleep 到 TTL
            if m._gc_generation(K):
                recovered = True
                break
            time.sleep(0.02)
        assert recovered, "崩溃后应可立即回收死账（内核已释放 flock）"
        assert not lp.exists()
        assert not (tmp_packages_dir / m._GEN_DIR_NAME / f"{K}.lock").exists()
        with m._sidecar_lock(sc):  # 换代后新 acquire 正常
            assert len(self._inflight(
                m, tmp_packages_dir, K,
                self._read_gen(m, tmp_packages_dir, K)[0])) == 1

    def test_nested_sidecar_lock_single_inflight(self, tmp_packages_dir, monkeypatch):
        """同线程重入不重复入账：INFLIGHT 始终只有一条活账，退出后清零。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "reentrant" / "a-1.0.whl.sha256"
        K = m._lock_key(sc)
        with m._sidecar_lock(sc):
            with m._sidecar_lock(sc):
                with m._sidecar_lock(sc):
                    G = self._read_gen(m, tmp_packages_dir, K)[0]
                    assert len(self._inflight(m, tmp_packages_dir, K, G)) == 1
            G = self._read_gen(m, tmp_packages_dir, K)[0]
            assert len(self._inflight(m, tmp_packages_dir, K, G)) == 1
        assert not list((tmp_packages_dir / m._INFLIGHT_DIR_NAME).glob("*.lock"))

    def test_upload_reentrant_no_double_inflight(self, tmp_packages_dir, monkeypatch):
        """真实同 sha 重传触发 artifact_sha256 重入：只有一条 E，且 200 unchanged。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        self._enable_gate(m, tmp_packages_dir)
        raw = TestClient(m.app, raise_server_exceptions=False)
        name = "r257-reupload"
        filename = f"{name}-1.0.whl"
        data = {"name": name, "version": "1.0"}
        files = {"content": (filename, b"same-bytes", "application/octet-stream")}
        assert raw.post("/", auth=AUTH, data=data, files=files).status_code == 200
        real_sha = m.artifact_sha256
        observed = {}

        def probing(path):
            K = m._lock_key(m.sidecar_path(path))
            G = self._read_gen(m, tmp_packages_dir, K)[0]
            observed["inflight"] = len(self._inflight(m, tmp_packages_dir, K, G))
            return real_sha(path)

        monkeypatch.setattr(m, "artifact_sha256", probing)
        resp = raw.post("/", auth=AUTH, data=data, files=files)
        assert resp.status_code == 200
        assert resp.json().get("unchanged") is True
        assert observed["inflight"] == 1, "重入不得重复入账（也不得自锁）"

    def test_delete_upload_selfheal_races_preserved(self, tmp_packages_dir, monkeypatch):
        """协议开启后复用 R260 上传/删除竞态：哈希一致、无 500、无回滚误删。"""
        import hashlib
        import threading
        import time
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        self._enable_gate(m, tmp_packages_dir)
        name = "r257-race"
        filename = f"{name}-1.0.whl"
        raw = TestClient(m.app, raise_server_exceptions=False)
        real_link = os.link
        paused, release = threading.Event(), threading.Event()

        def controlled_link(src, dst, *a, **kw):
            result = real_link(src, dst, *a, **kw)
            if not paused.is_set() and ".sha256." not in Path(src).name:
                paused.set()
                assert release.wait(timeout=10)
            return result

        monkeypatch.setattr(m.os, "link", controlled_link)
        out = {}

        def u1():
            out["u1"] = raw.post(
                "/", auth=AUTH, data={"name": name, "version": "1.0"},
                files={"content": (filename, b"AAAA", "application/octet-stream")}
            ).status_code

        t1 = threading.Thread(target=u1)
        t1.start()
        assert paused.wait(timeout=10), "U1 未到暂停点"

        changer = {}

        def do_changer():
            changer["del"] = raw.delete(
                f"/admin/packages/{name}", auth=AUTH).status_code
            changer["u2"] = raw.post(
                "/", auth=AUTH, data={"name": name, "version": "1.0"},
                files={"content": (filename, b"BBBB", "application/octet-stream")}
            ).status_code

        t2 = threading.Thread(target=do_changer)
        t2.start()
        # 确定性等待：delete 已在同一代际锁上入账（E 达到 2 条）并阻塞在 L，
        # 再放行 U1——避免依赖固定 sleep 造成delete 抢在 U1 落盘前跑的抖动。
        K = m._lock_key(m.sidecar_path(tmp_packages_dir / name / filename))
        deadline = time.time() + 10
        while time.time() < deadline:
            G = self._read_gen(m, tmp_packages_dir, K)[0]
            if len(self._inflight(m, tmp_packages_dir, K, G)) >= 2:
                break
            time.sleep(0.01)
        assert len(self._inflight(m, tmp_packages_dir, K, G)) == 2, \
            "delete 必须在同一代际锁上入账等待"
        release.set()
        t1.join(timeout=10)
        t2.join(timeout=10)
        assert not t1.is_alive() and not t2.is_alive(), "上传/删除竞态死锁"
        # 204=删掉旧目录；404=幂等删除（上传尾部 os.rmdir 与 delete 的 rmtree
        # 在目录清空后抢最后一个 rmdir，代码本身把该情形定义为幂等 404）。
        # 两者都证明 delete 没有切进 U1 的 CAS→sidecar 临界区（否则 500）。
        assert changer.get("del") in (204, 404) and changer.get("u2") == 200, changer
        artifact = tmp_packages_dir / name / filename
        assert artifact.read_bytes() == b"BBBB", "U1 回滚误删了 U2 制品"
        assert artifact.with_name(artifact.name + ".sha256").read_text().strip() == \
            hashlib.sha256(b"BBBB").hexdigest()
        idx = raw.get(f"/simple/{name}/", auth=AUTH)
        assert f"#sha256={hashlib.sha256(b'BBBB').hexdigest()}" in idx.text, \
            "pip 宣告哈希必须等于制品真实哈希（完整性锚点）"

    def test_selfheal_runs_under_generation_lock(self, tmp_packages_dir, monkeypatch):
        """R261 自愈在协议开启时同样持有 E 活账（业务临界区不在 A 下）。"""
        import hashlib
        import time
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        self._enable_gate(m, tmp_packages_dir)
        d = tmp_packages_dir / "r257-selfheal"
        d.mkdir()
        path = d / "a-1.0.whl"
        payload = b"authoritative-bytes"
        path.write_bytes(payload)
        sc = m.sidecar_path(path)
        sc.write_text("0" * 64)
        old = time.time() - m.SIDECAR_STALE_SECONDS - 10
        os.utime(sc, (old, old))  # 制造 R261 陈旧 sidecar
        real_hash = m.hash_file_streamed
        observed = {}

        def spy(p):
            K = m._lock_key(m.sidecar_path(p))
            G = self._read_gen(m, tmp_packages_dir, K)[0]
            observed["inflight"] = len(self._inflight(m, tmp_packages_dir, K, G))
            return real_hash(p)

        monkeypatch.setattr(m, "hash_file_streamed", spy)
        assert m.artifact_sha256(path) == hashlib.sha256(payload).hexdigest()
        assert observed.get("inflight") == 1, "自愈全文件的 hash 必须在代际锁内"
        assert sc.read_text().strip() == hashlib.sha256(payload).hexdigest()

    def test_multi_delete_lock_order(self, tmp_packages_dir, monkeypatch):
        """并发两个多制品 delete + 一个 upload：无死锁、无残留 .upload。"""
        import hashlib
        import threading
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        self._enable_gate(m, tmp_packages_dir)
        raw = TestClient(m.app, raise_server_exceptions=False)
        for name in ("r257-a", "r257-b"):
            d = tmp_packages_dir / name
            d.mkdir()
            for i in range(3):
                f = d / f"{name}-{i}.whl"
                payload = f"{name}-{i}".encode()
                f.write_bytes(payload)
                m.sidecar_path(f).write_text(hashlib.sha256(payload).hexdigest())
        results = {}

        def delete(name):
            results[name] = raw.delete(
                f"/admin/packages/{name}", auth=AUTH).status_code

        def upload():
            results["upload"] = raw.post(
                "/", auth=AUTH, data={"name": "r257-c", "version": "1.0"},
                files={"content": ("r257-c-1.0.whl", b"new",
                                   "application/octet-stream")}).status_code

        threads = [threading.Thread(target=delete, args=(n,))
                   for n in ("r257-a", "r257-b")]
        threads.append(threading.Thread(target=upload))
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=15)
        assert all(not t.is_alive() for t in threads), "多删除锁序死锁"
        assert results.get("r257-a") == 204 and results.get("r257-b") == 204
        assert results.get("upload") == 200
        assert not list(tmp_packages_dir.rglob("*" + m.UPLOAD_SUFFIX)), "残留 .upload"

    def test_meta_names_never_exposed(self, tmp_packages_dir, monkeypatch):
        """A / G_K / E / L_{K,G} / 开关文件名全部不暴露在索引与下载面。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        monkeypatch.setattr(m, "REGISTRY_USER", "testuser")
        monkeypatch.setattr(m, "REGISTRY_PASS", "testpass")
        self._enable_gate(m, tmp_packages_dir)
        sc = tmp_packages_dir / "meta" / "a-1.0.whl.sha256"
        with m._sidecar_lock(sc):
            K = m._lock_key(sc)
            G, _, gp = self._read_gen(m, tmp_packages_dir, K)
            lp = m._gen_lock_path(K, G)
        (tmp_packages_dir / m._INFLIGHT_DIR_NAME).mkdir(exist_ok=True)
        fake_e = tmp_packages_dir / m._INFLIGHT_DIR_NAME / f"{K}.{G}.fake.lock"
        fake_e.touch()
        names = [m._LOCK_ANCHOR_NAME, m._GEN_ENABLED_FLAG, gp.name,
                 lp.name, fake_e.name, "plain.lock"]
        for n in names:
            assert m.is_meta_file(n), f"is_meta_file 不得放宽：{n}"

        raw = TestClient(m.app, raise_server_exceptions=False)
        root = raw.get("/", auth=AUTH)
        assert root.status_code == 200
        assert m._GEN_DIR_NAME not in root.text, "隐藏元数据目录不得作为包列出"
        assert m._INFLIGHT_DIR_NAME not in root.text
        assert m._LOCK_ANCHOR_NAME not in root.text

        d = tmp_packages_dir / "meta"
        d.mkdir(exist_ok=True)
        for n in names:
            (d / n).touch()
            assert raw.get(f"/packages/meta/{n}", auth=AUTH).status_code == 404, n
        idx = raw.get("/simple/meta/", auth=AUTH)
        assert idx.status_code == 200
        for n in names:
            assert n not in idx.text, n

    def test_rollout_gate(self, tmp_packages_dir, monkeypatch):
        """开关关闭 = 完全走 R247 旧稳定锁 + GC no-op；置位后新协议才生效。"""
        import main as m
        monkeypatch.setattr(m, "PACKAGES_DIR", tmp_packages_dir)
        flag = tmp_packages_dir / m._GEN_ENABLED_FLAG
        assert not flag.exists() and m._generation_enabled() is False
        sc = tmp_packages_dir / "gate" / "a-1.0.whl.sha256"
        K = m._lock_key(sc)
        old_lp = tmp_packages_dir / f".registry-sidecar-{K}.lock"
        assert m._sidecar_lock_path(sc) == old_lp
        with m._sidecar_lock(sc):
            pass
        # 关闭时不得产生任何新协议元数据
        assert not (tmp_packages_dir / m._GEN_DIR_NAME).exists()
        assert not (tmp_packages_dir / m._INFLIGHT_DIR_NAME).exists()
        assert m._gc_all_generations() == 0
        assert m._gc_generation(K) is False
        ino = os.stat(old_lp).st_ino
        assert m._sidecar_lock_path(sc) == old_lp and os.stat(old_lp).st_ino == ino

        flag.write_text("1")  # 全副本升级完成，显式置位
        assert m._generation_enabled() is True
        with m._sidecar_lock(sc):
            G, _, gp = self._read_gen(m, tmp_packages_dir, K)
            assert len(self._inflight(m, tmp_packages_dir, K, G)) == 1
            assert m._sidecar_lock_path(sc) == m._gen_lock_path(K, G)
        assert m._gc_generation(K) is True
