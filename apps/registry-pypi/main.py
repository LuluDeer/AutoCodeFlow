"""AutoFlow 私有 PyPI 服务

兼容 pip install --index-url http://host:8003/simple/ 协议。
支持：
  - 包上传（twine upload / pip upload）
  - 简单索引（PEP 503 /simple/）
  - 人类可读落地页（GET / 与 /simple/ HTML 页）
  - 包下载
  - 基本认证（REGISTRY_USER / REGISTRY_PASS）
"""
from contextlib import asynccontextmanager, contextmanager, ExitStack
from datetime import datetime, timezone
from email.utils import format_datetime, parsedate_to_datetime
from html import escape
from pathlib import Path
import base64
import binascii
import fcntl
import hashlib
import inspect
import json
import logging
import math
import os
import re
import stat
import sys
import tempfile
import threading
import time
import uuid

import anyio
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, FileResponse, JSONResponse, Response
import secrets
import shutil

app = FastAPI(title="AutoFlow PyPI Registry", version="1.0.0")

# E-39（DEEP_REVIEW 0ef3bbe）：CORS 收紧——原 allow_origins=["*"] 对本服务收益
# 为零：pip/twine 不是浏览器、不走 CORS；浏览器也不会跨域自动携带 Basic 凭据
# （且本服务索引面 S9 起一律要求认证）。通配来源唯一实际效果是把预检面开放给
# 任意站点，属净负债。改为显式来源白名单（env REGISTRY_CORS_ORIGINS，逗号
# 分隔）；**未配置时不挂 CORS 中间件**——生产是 admin-web 经 nginx 同源 / 经
# admin-api 代理（apps/admin-web/src/api/registry.ts 注释与 uploadPypiPackage
# 均走代理），本就不需要 CORS 响应头。
_CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv("REGISTRY_CORS_ORIGINS", "").split(",")
    if origin.strip()
]
if _CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_CORS_ORIGINS,
        allow_methods=["GET", "HEAD", "POST", "OPTIONS"],
        allow_headers=["*"],
    )


# Use PACKAGES_DIR env var; default to a local ./packages dir for dev convenience
_default_packages_dir = Path(__file__).parent / "packages"
PACKAGES_DIR = Path(os.getenv("PACKAGES_DIR", str(_default_packages_dir)))
PACKAGES_DIR.mkdir(parents=True, exist_ok=True)

REGISTRY_USER = os.getenv("REGISTRY_USER", "autoflow")
REGISTRY_PASS = os.getenv("REGISTRY_PASS", "")

# E-10（DEEP_REVIEW 0ef3bbe）：fail-closed——未配置 REGISTRY_PASS 或仍用
# 内置默认弱口令时拒绝启动，而非 warn-and-continue。提供 ALLOW_DEFAULT_CREDS=1
# 逃生阀（仅限本地开发）。容器部署由 docker-compose 强制注入 REGISTRY_PASS。
_DEFAULT_USER = "autoflow"
_DEFAULT_PASS = "autoflow123"
_using_default = (
    REGISTRY_USER == _DEFAULT_USER and REGISTRY_PASS == _DEFAULT_PASS
)

# R33（AUDIT-PLATFORM F2）：E-10 的判据只认内置那一对 autoflow/autoflow123，
# 而仓库 .env.example 曾把 admin/change_me 当样例外发——照抄即可启动一个
# 接受上传的私有仓。这里把「已公开样例 + 常见占位弱口令」也纳入 fail-closed：
# 只拒「归一后命中弱词 / 弱词（或用户名）后只跟纯数字 / 与用户名相同」的
# 口令，不设长度或字符集复杂度门槛，随机长串等强口令不会被误伤。
# ALLOW_DEFAULT_CREDS=1 仅保留 E-10 既有的内置默认对/空密码本地豁免，
# **不能**绕过这份黑名单（否则新增守卫形同虚设）。
_WEAK_PASSWORD_VALUES = frozenset({
    # 内置默认 + 仓库发布过的样例（admin/change_me）与 change_me 系列占位
    "autoflow", "autoflow123", "admin", "change_me", "changeme", "changeit",
    # 常见通用弱口令/占位
    "administrator", "root", "guest", "user", "test", "demo", "default",
    "password", "passwd", "pass", "pwd", "secret", "letmein", "welcome",
    "pypi", "registry", "pypi123", "registry123",
    "123456", "12345678", "123456789", "1234567890", "111111", "000000",
    "qwerty", "qwerty123", "abc123", "password123", "passw0rd", "p@ssw0rd",
    "admin123", "admin@123", "admin123456",
})
_WEAK_PASSWORD_CORES = frozenset(
    re.sub(r"[^a-z0-9]", "", value) for value in _WEAK_PASSWORD_VALUES
)
# change_me… 系列（如 change_me_to_a_random_secret_32chars）无论尾巴是什么
# 都是占位；同样适用于 changeit…。
_WEAK_PASSWORD_PREFIXES = ("changeme", "changeit")


def _normalize_cred(value: str) -> str:
    """弱口令比较用归一：小写并去掉符号/空白（Change_Me! → changeme）。"""
    return re.sub(r"[^a-z0-9]", "", value.lower())


def _weak_credential_reason(user: str, password: str) -> str | None:
    """命中弱口令黑名单时返回类别（**绝不包含口令本身**），否则 None。"""
    if not password.strip():
        return "is empty"
    normalized_pass = _normalize_cred(password)
    if not normalized_pass:
        return "contains no letters or digits"
    normalized_user = _normalize_cred(user)
    if normalized_pass in _WEAK_PASSWORD_CORES:
        return "is a well-known weak or placeholder value"
    if normalized_pass.startswith(_WEAK_PASSWORD_PREFIXES):
        return "is a well-known placeholder value"
    if normalized_user and normalized_pass == normalized_user:
        return "is identical to REGISTRY_USER"
    # admin123 / autoflow2026! / password-123：弱词（或用户名）后只跟纯数字。
    stem = normalized_pass.rstrip("0123456789")
    if stem != normalized_pass and (
            stem in _WEAK_PASSWORD_CORES
            or (normalized_user and stem == normalized_user)):
        return "is a weak value with only a numeric suffix added"
    return None


if not REGISTRY_PASS.strip() or _using_default:
    if os.getenv("ALLOW_DEFAULT_CREDS", "") == "1":
        print(
            "[AutoFlow] WARNING: ALLOW_DEFAULT_CREDS=1 allows empty or built-in "
            "default credentials for local development only. Set REGISTRY_USER "
            "and REGISTRY_PASS to a strong, unique credential before exposing "
            "this registry.",
            file=sys.stderr,
        )
    else:
        print(
            "[AutoFlow] FATAL: REGISTRY_PASS is empty or still uses the built-in "
            "default weak credentials. Set REGISTRY_USER and REGISTRY_PASS to a "
            "strong, unique credential (for example, generate one with "
            "`openssl rand -hex 24`). ALLOW_DEFAULT_CREDS=1 only permits the "
            "built-in default/empty local-dev case.",
            file=sys.stderr,
        )
        sys.exit(1)
else:
    _weak_reason = _weak_credential_reason(REGISTRY_USER, REGISTRY_PASS)
    if _weak_reason:
        print(
            f"[AutoFlow] FATAL: refusing to start: REGISTRY_PASS {_weak_reason}. "
            "Set REGISTRY_USER and REGISTRY_PASS to a strong, unique credential "
            "(for example, generate one with `openssl rand -hex 24`). "
            "ALLOW_DEFAULT_CREDS=1 does not override this weak-credential check.",
            file=sys.stderr,
        )
        sys.exit(1)
    if not REGISTRY_USER.strip():
        print(
            "[AutoFlow] FATAL: REGISTRY_USER is empty. Set REGISTRY_USER and "
            "REGISTRY_PASS to a strong, unique credential (for example, generate "
            "one with `openssl rand -hex 24`).",
            file=sys.stderr,
        )
        sys.exit(1)

# P3-6（2026-10-26 审计）：凭据必须还是 ASCII——Basic 认证头按 ascii 解码后与
# REGISTRY_USER/PASS 做 compare_digest，非 ASCII 凭据永远无法匹配；而且
# secrets.compare_digest 对非 ASCII str 直接抛 TypeError，会把「密码错」变成
# 500。与其运行期 500，不如启动期 fail-fast（E-10 一并拒启动），错误信息给出
# 可操作的修法。此处无逃生阀：非 ASCII 凭据在 Basic 语义下不存在可用形态。
for _cred_name, _cred_value in (
        ("REGISTRY_USER", REGISTRY_USER), ("REGISTRY_PASS", REGISTRY_PASS)):
    if not _cred_value.isascii():
        print(
            f"[AutoFlow] FATAL: {_cred_name} contains non-ASCII characters. "
            "Basic auth credentials are ASCII-only (the header is decoded as "
            "ASCII before comparison). Reconfigure with an ASCII-only value.",
            file=sys.stderr,
        )
        sys.exit(1)


# P2-3（2026-10-26 审计）：Basic 凭据防爆破——进程内失败计数 + 指数退避。
# 容器探针实证本服务是单 worker（uvicorn 默认单进程），进程内 dict 即全局
# 状态；键取 TCP 对端 IP（_peer_ip，不可伪造——XFF 从不参与键）。连续失败
# 达到阈值后按 2^n 秒拒答（429 + Retry-After，指数封顶防无界），成功认证
# 清零；失败态带 TTL 清扫防 dict 增长。
# 残余风险（README「安全基线」同步登记）：多 worker/多副本部署时计数退化为
# per-process；同一 NAT 出口后的多用户会互相连坐（任何一次成功登录即清零，
# 也部分缓解了连坐）。中期方向：per-identity token（每个调用方独立凭据，
# 可单独吊销/限速），共享 Basic 口令只作过渡。
AUTH_FAILURE_THRESHOLD = 5        # 连续失败达到 N 次后开始退避
AUTH_BACKOFF_CAP_SECONDS = 300    # 2^n 秒封顶：指数不能无界
AUTH_STATE_TTL_SECONDS = 3600     # 失败态最后更新超过 TTL 视为过期（可清扫）
AUTH_STATE_PRUNE_SIZE = 1024      # dict 超过该规模才做 O(n) 清扫（常态零开销）
_auth_failures: dict[str, dict[str, float]] = {}
#: R253：失败计数是「读 → 加一 → 写」，必须原子。verify_auth 是**同步依赖**，
#: FastAPI 把它放进 anyio 线程池执行（默认 40 线程），同一 IP 的并发失败会在该
#: 序列上互相覆盖——N 个并发失败只留下 1 次计数，阈值永远到不了，退避闸可被
#: 「并发发请求」直接绕过（GIL 只保证单次 dict 操作原子，不保证这个序列；
#: _auth_record_failure 里还有一次 O(n) 的 TTL 清扫，窗口随 dict 规模放大）。
#: 锁只覆盖「读-改-写」：条目每次整体替换（entry 新建后赋值），所以读侧
#: _auth_lockout_remaining 与成功清零的 pop 都无需加锁。
_auth_state_lock = threading.Lock()


def _auth_lockout_remaining(ip: str, now: float) -> int:
    """该对端仍需等待的秒数（向上取整，至少 1）；不在退避期返回 0。"""
    state = _auth_failures.get(ip)
    if not state:
        return 0
    until = state["lockout_until"]
    if now >= until:
        return 0
    # 向上取整且不低于 1——math.ceil 保证 remaining 不超过退避总时长本身
    # （int()+1 的写法会把整秒边界顶成 cap+1）。
    return max(1, math.ceil(until - now))


def _auth_record_failure(ip: str, now: float) -> bool:
    """记一次失败并（必要时）进入退避；返回**本次是否新进入退避**。

    REG-AUTH-1：返回值供 verify_auth 落一条可归因的审计行——此前退回里只有
    一句无 ip、无 action 的 warning，日志聚合侧无法把「谁在被爆破」与
    registry.pypi.* 审计面关联。「新进入」＝失败前不在退避期、本次达到阈值
    （含 TTL 过期/退避到期后重新进入），避免每 5 次失败都重复刷一条。
    """
    with _auth_state_lock:
        if len(_auth_failures) >= AUTH_STATE_PRUNE_SIZE:
            stale = [key for key, value in _auth_failures.items()
                     if now - value["last_seen"] > AUTH_STATE_TTL_SECONDS]
            for key in stale:
                _auth_failures.pop(key, None)
        state = _auth_failures.get(ip)
        was_locked = state is not None and state["lockout_until"] > now
        count = (state["count"] + 1) if state else 1
        entry = {"count": count, "last_seen": now, "lockout_until": 0.0}
        engaged = False
        if count >= AUTH_FAILURE_THRESHOLD:
            # R260: 2.0 ** count 在 count>=1024 时直接 OverflowError（float
            # 指数先求值、后 min），失败状态不再落盘、退避失效；先夹指数。
            backoff = min(2.0 ** min(count, 32),
                          float(AUTH_BACKOFF_CAP_SECONDS))
            entry["lockout_until"] = now + backoff
            # 只在退避（重）生效时打一条 warn；429 响应本身不再逐请求刷日志，
            # 否则攻击者能用垃圾请求把日志预算刷爆。
            logger.warning(
                "auth backoff engaged: peer reached %d consecutive failures",
                count)
            engaged = not was_locked
        _auth_failures[ip] = entry
        return engaged


def _auth_record_success(ip: str) -> None:
    # R260：成功清零与 _auth_record_failure 的 TTL 清扫会并发改同一 dict。
    # 只锁 pop 本身，保证遍历方不会看到 size 变化（dict 迭代期间 pop 会抛
    # RuntimeError，认证路径因此 500）。
    with _auth_state_lock:
        _auth_failures.pop(ip, None)


def verify_auth(request: Request):
    # 所有失败路径汇聚到同一个 unauthorized——畸形凭据与错误口令对外完全
    # 同形（401 + WWW-Authenticate: Basic），不泄露是哪一步没过。
    unauthorized = HTTPException(
        status_code=401, detail="Unauthorized",
        headers={"WWW-Authenticate": "Basic"})
    ip = _peer_ip(request) or "unknown"
    now = time.monotonic()
    retry_after = _auth_lockout_remaining(ip, now)
    if retry_after:
        # 退避期内直接拒答（凭据都不看）：爆破方得到的信息只有「稍后再来」，
        # 每次拒答的边际成本是一次 dict 查询。
        #
        # REG-AUTH-1：429 是「认证失败」这条链上最容易丢归因的形态——它连
        # 凭据都不解析，此前在审计面完全不可见。ip 由 _audit_event 的 _peer_ip
        # 自动带上（TCP 对端，XFF 只作独立字段）；**绝不**记录口令或
        # Authorization（那两样在本函数里根本没解出来）。
        _audit_event(request, action=AUDIT_ACTION_AUTH, result="failure",
                     user="", reason="auth_backoff")
        raise HTTPException(
            status_code=429,
            detail="Too many failed authentication attempts; retry later",
            headers={"Retry-After": str(retry_after)})
    ok = False
    username = ""
    header = request.headers.get("authorization")
    if header:
        scheme, separator, encoded = header.partition(" ")
        if separator and scheme.lower() == "basic" and encoded:
            decoded = None
            try:
                decoded = base64.b64decode(encoded, validate=True).decode("ascii")
            except (binascii.Error, UnicodeDecodeError):
                pass
            if decoded is not None:
                username, separator, password = decoded.partition(":")
                if separator and username and password:
                    ok = (secrets.compare_digest(username, REGISTRY_USER)
                          and secrets.compare_digest(password, REGISTRY_PASS))
    if ok:
        _auth_record_success(ip)
        return username
    # REG-AUTH-1：连续失败达到阈值、**本次新进入退避**时落一条可归因审计
    # （action=registry.pypi.auth / result=failure / reason=auth_failed / ip）。
    # 刻意不逐次 401 都记：401 的量完全由攻击者控制，逐条审计等于把日志预算
    # 交给爆破方；「进入退避」是低频、有阈值的事件，足以回答「谁在被爆破」。
    if _auth_record_failure(ip, now):
        _audit_event(request, action=AUDIT_ACTION_AUTH, result="failure",
                     user="", reason="auth_failed")
    raise unauthorized


# ── 审计面（R90-A1）───────────────────────────────────────────────────────────
# 本服务是**接受包上传**的面：上传动作必须有可追溯记录，否则投毒/误传无法
# 归因。改动前本服务一条日志都没有——本仓 audit 目录里的 registry.pypi.upload
# 只由 admin-api 的代理写 (apps/admin-api/src/modules/registry/registry.controller.ts
# 的 recordUploadAudit)，而 twine 的默认行为是**直连**本服务
# (http://host:8003/)，那条路径完全不落审计。这里补上服务端自己的审计行：
#
#   logger = audit.registry.pypi   （一行一条 JSON，便于日志平台解析）
#   action = registry.pypi.upload / .delete / .download
#
# P2-1/P2-2（2026-10-26 审计）：删除链与下载面此前完全不落痕——admin-api 没有
# pypi 删除/下载代理，直连 8003 的删除（制品销毁）与下载（私有制品外泄主路径）
# 在两层都看不到。三者共用 _audit_event：
#
# 只记「谁、动了哪个包的什么制品、成功/失败、失败原因码」——**不记**口令、
# 不记 Authorization 头、不记内部绝对路径（审计日志会外流到 SIEM/日志平台）；
# 拒绝原因一律用稳定码（invalid_filename / invalid_format /
# invalid_package_name / invalid_version / too_large / conflict /
# not_found / storage_error / internal_error），不把异常文本或堆栈写进去。
AUDIT_LOGGER_NAME = "audit.registry.pypi"
AUDIT_ACTION_UPLOAD = "registry.pypi.upload"
AUDIT_ACTION_DELETE = "registry.pypi.delete"
AUDIT_ACTION_DOWNLOAD = "registry.pypi.download"
#: REG-AUTH-1：认证失败/退避的可归因留痕（此前只有一条无 ip、无 action 的
#: warning）。只在「进入退避」与「退避命中 429」两种低频事件上落行，见
#: verify_auth 的注释。
AUDIT_ACTION_AUTH = "registry.pypi.auth"
#: 审计里回显的客户端可控字段上限——不能让单条请求把日志行撑爆。
#: filename/package/version 同一上限（P3-4），与 R90-A1 的 filename 闸同风格。
AUDIT_FILENAME_MAX = 120

audit_logger = logging.getLogger(AUDIT_LOGGER_NAME)
logger = logging.getLogger("registry-pypi")


def _setup_audit_logging() -> None:
    """保证审计行真的落 stderr，而不是被宿主 logging 的默认 WARNING 静默吞掉。

    uvicorn 只配置自己的 logger（uvicorn / uvicorn.error / uvicorn.access），
    root 既不设 level 也没有 handler——兜底的 lastResort 只放 WARNING 及以上，
    于是 INFO 级审计行会被整条丢弃（审计面最坏的失败形态：以为记了，其实没记）。
    这里给审计 logger 自备 level + stderr handler。

    propagate 保持 True：宿主若另配了 handler，同一行可能在两处出现——审计的
    第一性质是「不能丢」，重复落行由采集侧去重，不做静默丢弃。
    """
    if audit_logger.level == logging.NOTSET:
        audit_logger.setLevel(logging.INFO)
    if not audit_logger.handlers:
        handler = logging.StreamHandler()  # stderr
        handler.setFormatter(logging.Formatter("%(message)s"))
        audit_logger.addHandler(handler)


_setup_audit_logging()


def _peer_ip(request: Request) -> str | None:
    """真实对端地址。

    X-Forwarded-For 在经 admin-api/nginx 代理时才有意义，但它是**客户端可伪造**
    的：因此 ip 永远取 TCP 对端，XFF 只作为独立字段 x_forwarded_for 附上，绝不
    回填 ip（否则审计可被伪造）。
    """
    client = getattr(request, "client", None)
    return getattr(client, "host", None)


def _audit_event(
    request: Request,
    *,
    action: str,
    result: str,
    user: str,
    package: str | None = None,
    version: str | None = None,
    filename: str | None = None,
    size: int | None = None,
    sha256: str | None = None,
    reason: str | None = None,
    unchanged: bool | None = None,
    artifact_count: int | None = None,
    warning: str | None = None,
) -> None:
    """写一条审计行（best-effort：审计故障绝不影响业务语义）。

    P3-4：客户端可控字段（package/version/filename）统一截断到
    AUDIT_FILENAME_MAX；package 记 normalize 后的值（与索引/落盘形态一致，
    聚合口径稳定）。未提供的可选字段不出现在行里（消费方按需取）。
    """
    record = {
        "action": action,
        "service": "registry-pypi",
        "result": result,
        "user": user,
        "package": (normalize(package)[:AUDIT_FILENAME_MAX]
                    if package else package),
        "version": version[:AUDIT_FILENAME_MAX] if version else version,
        "filename": filename[:AUDIT_FILENAME_MAX] if filename else filename,
        "size": size,
        "sha256": sha256,
        "reason": reason,
        "ip": _peer_ip(request),
    }
    if unchanged is not None:
        record["unchanged"] = unchanged
    if artifact_count is not None:
        record["artifact_count"] = artifact_count
    if warning is not None:
        record["warning"] = warning
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        record["x_forwarded_for"] = forwarded[:AUDIT_FILENAME_MAX]
    try:
        audit_logger.info(json.dumps(record, ensure_ascii=False, sort_keys=True))
    except Exception:  # pragma: no cover - 审计故障不得影响业务语义
        logger.exception("%s audit write failed", action)


def audit_upload(
    request: Request,
    *,
    user: str,
    result: str,
    package: str,
    version: str,
    filename: str,
    size: int | None = None,
    sha256: str | None = None,
    reason: str | None = None,
    unchanged: bool | None = None,
    warning: str | None = None,
) -> None:
    """写一条 registry.pypi.upload 审计（见 _audit_event 的统一形态）。"""
    _audit_event(request, action=AUDIT_ACTION_UPLOAD, result=result, user=user,
                 package=package, version=version, filename=filename,
                 size=size, sha256=sha256, reason=reason, unchanged=unchanged,
                 warning=warning)


def normalize(name: str) -> str:
    """PEP 503 name normalization."""
    return re.sub(r"[-_.]+", "-", name).lower()


#: R253：包目录名是**单个路径分量**，因此除结构合法外还必须「可表示」——
#: 受文件系统 NAME_MAX（Linux ext4/overlayfs/tmpfs 与 APFS 均为 255 字节）约束。
#: 上传面的 name 闸是 128 字节，这里取 NAME_MAX 本身作上界：不拒绝任何**真实存在**
#: 的目录（历史制品/手工放置的目录可能比 128 长），同时把「比 NAME_MAX 还长」的
#: 名字收敛在闸上。否则 ``PACKAGES_DIR / name`` 的 stat/mkdir 抛
#: OSError(ENAMETOOLONG)，而 Python ≤3.13 的 ``Path.exists()`` 只吞
#: ENOENT/ENOTDIR/EBADF/ELOOP —— 在 ``GET /simple/<name>/`` 与
#: ``DELETE /admin/packages/<name>`` 上逃逸成 500（删除面还会因 exists 预检在
#: 审计之前而**一条审计行都没有**）。
MAX_PACKAGE_NAME_BYTES = 255

#: R253：控制字符（含 NUL）一律拒绝。NUL 让 ``os.stat``/``os.mkdir`` 抛
#: **ValueError**（"embedded null character in path"），而读取/删除/上传三处只
#: 守卫了 OSError——下载面 ``f.stat()`` 与上传面 ``pkg_dir().mkdir()`` 都会把它
#: 逃逸成 500（上传面连审计行都没有）。文件名闸（_UNSAFE_FILENAME_CHARS）早已
#: 拒绝这些字符，包目录名用同一判据；其余 C0/DEL 在目录名里没有任何合法用途。
_UNSAFE_PACKAGE_NAME_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def is_safe_package_name(normalized: str) -> bool:
    """PKG-DIR-01: 归一化后的包目录名必须是**单个、可表示的相对路径分量**。

    normalize() 只折叠 `[-_.]+` 并转小写，不处理路径结构：
    - 前导 `/`（POSIX）与盘符（`C:`）/ UNC 前缀（`\\\\?\\`）会原样存活；
    - 而 ``PACKAGES_DIR / seg`` 在 seg 为绝对路径时**整体丢弃**左操作数
      （pathlib 语义），于是 `PACKAGES_DIR / "/tmp/x"` 就是 `/tmp/x`——
      上传制品会落到包根之外，且 pkg_dir 的 mkdir(parents=True) 还会主动
      把那个目录创建出来。文件名侧的目录分量早已被剥掉，这里补上包目录侧
      的同一道闸：只要是绝对路径、带盘符/UNC，或仍含分隔符，一律拒绝。

    R253：结构合法之外还要求**可表示**——含控制字符（NUL 会让 os.stat 抛
    ValueError）或超过 NAME_MAX 字节（os.stat 抛 OSError(ENAMETOOLONG)）的名字
    同样拒绝。本闸是上传/索引/下载/删除四条路径共用的唯一判据，任何「OS 层才会
    发现」的名字都不该穿过去变成 500：上传面的 name 闸（128 字节）保证本服务
    不可能创建这类目录，它们在语义上就是「不存在」（读取/删除 404、上传 400）。

    合法 PEP 503 名（含 `..`——已被 normalize 折叠为 `-`）与含 `&` 等字符
    的名称都继续放行：它们归一化后都是单个分量。
    """
    if not normalized or normalized in (".", ".."):
        return False
    # R253 ①：控制字符（NUL 的 ValueError 面，见 _UNSAFE_PACKAGE_NAME_CHARS）。
    if _UNSAFE_PACKAGE_NAME_CHARS.search(normalized):
        return False
    # R253 ②：NAME_MAX 按**字节**算（非 ASCII 名一个字符占多字节）。孤立代理项
    # 等不可编码形态同样拒绝——落盘时它会在 os.stat 处抛 UnicodeEncodeError。
    try:
        encoded = normalized.encode("utf-8")
    except UnicodeEncodeError:
        return False
    if len(encoded) > MAX_PACKAGE_NAME_BYTES:
        return False
    # 绝对路径（POSIX 的 `/`、Windows 的 `C:`/`\\`），以及归一化后仍存在的
    # 任意分隔符（防御 normalize 未来被改动后重新引入 `a/b` 形态）。
    if normalized.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", normalized):
        return False
    if "/" in normalized or "\\" in normalized:
        return False
    # 归一化后 `..` 已被折叠成 `-`，此处再兜一层，宁可拒也不放行。
    return os.path.basename(normalized) == normalized


def pkg_dir(name: str) -> Path:
    normalized = normalize(name)
    if not is_safe_package_name(normalized):
        # 上传侧的调用点会先校验并转成 400；这里是纵深防御——任何绕过
        # （含未来新增调用方）都不得在包根之外建目录。
        raise ValueError(f"Invalid package name: {name!r}")
    d = PACKAGES_DIR / normalized
    d.mkdir(parents=True, exist_ok=True)
    return d


# N18: sha256 sidecar helpers.
# Hashes are computed once at upload time and stored in a `<filename>.sha256`
# sidecar next to the artifact, so the per-package index page never has to
# read whole wheels into memory on every pip request.
HASH_CHUNK_SIZE = 1024 * 1024
# S10: cumulative per-artifact upload cap — matches the admin-api proxy's
# multer limit (FileInterceptor fileSize: 50 * 1024 * 1024), so a client
# cannot bypass the proxy path by uploading oversized artifacts directly.
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
SIDECAR_SUFFIX = ".sha256"
UPLOAD_SUFFIX = ".upload"
# R247: per-artifact 锁文件后缀。锁落在 PACKAGES_DIR 根，但 is_meta_file 同样
# 过滤它——防止未来误落包目录时作为制品出现在索引/下载面。
LOCK_SUFFIX = ".lock"
# R257 代际锁协议（常驻全局锚 A + 每制品代际文件 G_K + 在途持有者 E + L_{K,G}）。
# 全部放在共享卷 PACKAGES_DIR 的包根/隐藏目录、全部以 LOCK_SUFFIX 结尾以复用
# is_meta_file；rmtree 只删包目录，不触及这些 inode。协议受显式开关 gate，
# 默认关闭时完全走 R247 旧稳定锁路径且禁用 GC（混部期间不得锁分裂）。
_GEN_ENABLED_FLAG = ".registry-lock-gen-enabled.lock"  # 共享卷开关：存在即开启
_LOCK_ANCHOR_NAME = ".registry-lock-anchor.lock"        # 常驻全局锚 A，永不 unlink
_GEN_DIR_NAME = ".registry-lock-gen"                    # G_K 目录：<K>.lock
_INFLIGHT_DIR_NAME = ".registry-lock-inflight"          # E 目录：<K>.<G>.<uuid>.lock
_GEN_ID_RE = re.compile(r"[0-9a-f]{32}")                # secrets.token_hex(16)
_HEX64 = re.compile(r"[0-9a-f]{64}")
# R261: sidecar 比制品旧超过该间隔才判定为「旧代残留」，值得付一次全文件
# I/O 做校验并自愈。上传面先写制品再写 sidecar（sc.mtime >= path.mtime），
# 常态零额外读取；制品被 out-of-band 就地篡改只令 mtime 略微变新（远小于
# 此阈值），不触发重算——保留「sidecar 是完整性锚点、篡改由 pip hash
# mismatch 暴露」的既有语义。失败上传/delete+同名重传留下的旧代 sidecar
# 则明显更旧，触发自愈。
SIDECAR_STALE_SECONDS = 1.0

# B-6（413 预检）+ P1-1（2026-10-26 审计：认证前无界 body 缓冲）：
# FastAPI 0.141 在依赖解析（含 verify_auth）之前就 await request.form() 完整
# 消费 body——401 之前整个 multipart 已被 Starlette MultiPartParser 收进
# SpooledTemporaryFile（>1MB 部分落 /tmp tmpfs）。两级中间件闸在**读 body 之前**
# 短路：
#   ① P1-1 上传路由必须带 Content-Length：twine/pip 恒带；admin-api 代理已同步
#      改为显式 content-length（registry.controller.ts uploadPypiPackage——
#      form-data 的 form.pipe() 默认 chunked，2026-10-26 节点探针实证）。缺失
#      一律 411 Length Required：无界长度让「预检」失去意义，也堵死认证前的
#      tmpfs/内存 DoS 面（一个 body 字节都不读）。
#   ② B-6 Content-Length 超限 413 短路：multipart 有 boundary 与表单字段
#      （name/version）开销，给 64 KiB 余量避免边界误杀；畸形头不预检
#      （交给底层协议栈——h11 会拒畸形 Content-Length）。
# 既有防线保留为纵深：handler 内流式累计闸（S10）与 compose tmpfs size 上限
# （P1-1，/tmp:size=1g）。
#
# 根治方案登记（本轮不做）：改造上传 handler 自行读 request.stream() 的
# raw-body——绕开 MultiPartParser 的整体 spool，边收边写包目录 .upload 临时
# 文件并逐块累计，chunked 形态下也有 O(chunk) 的落盘/内存上限。代价是放弃
# FastAPI 的 multipart 契约（name/version 表单字段要手解）与 python-multipart
# 的边界处理，测试矩阵大改，登记为后续项。
CONTENT_LENGTH_MARGIN = 64 * 1024


@app.middleware("http")
async def content_length_precheck(request: Request, call_next):
    """P1-1/B-6: upload 路由的预认证请求体闸（缺长 411、超限 413 短路）。

    仅拦 POST/PUT 且路径命中上传面（/ 与 /upload——E-39 的单一实现 + 薄
    alias）；其余请求原样放行。411/413 响应体形态与 FastAPI HTTPException
    一致（{"detail": ...}），客户端解析无需分支。
    """
    if request.method in ("POST", "PUT") and request.url.path in ("/", "/upload"):
        raw = request.headers.get("content-length")
        if raw is None:
            # P1-1：chunked（无 Content-Length）一律拒收——正规客户端
            # （twine/pip/admin-api 代理）都带长度；411 稳定码，不读 body。
            return JSONResponse(
                status_code=411,
                content={"detail": (
                    "Length required: uploads must declare Content-Length "
                    "(chunked transfer encoding is not accepted)")},
            )
        try:
            length = int(raw)
        except ValueError:
            length = None  # 畸形头不预检，交给底层协议栈/流式闸处理
        if length is not None and length > MAX_UPLOAD_BYTES + CONTENT_LENGTH_MARGIN:
            return JSONResponse(
                status_code=413,
                content={
                    "detail": (
                        "Payload too large: request body exceeds the "
                        f"{MAX_UPLOAD_BYTES} byte upload limit"
                    )
                },
            )
    return await call_next(request)


def sidecar_path(path: Path) -> Path:
    return path.with_name(path.name + SIDECAR_SUFFIX)


def is_meta_file(name: str) -> bool:
    """Sidecar / in-flight upload / lock files must never appear in the index."""
    return (name.endswith(SIDECAR_SUFFIX)
            or name.endswith(UPLOAD_SUFFIX)
            or name.endswith(LOCK_SUFFIX))


# P3-1（2026-10-26 审计）：.upload 半成品清扫——上传进程崩溃/容器被杀会在包
# 目录留下 mkstemp 的 .upload 残留（is_meta_file 挡住了它们进索引，但磁盘
# 占用只进不出）。mtime 超过 UPLOAD_STALE_SECONDS 即删；启动时清一次（见文
# 件末尾的 startup 钩子），上传路由节流共享（进程内至多每小时实扫一次）。
# 判据与 is_meta_file 同源：能以 .upload 结尾的只可能是上传流程落盘的临时
# 文件（制品后缀白名单 .whl/.tar.gz/.zip 不含 .upload），误删风险为零。
UPLOAD_STALE_SECONDS = 24 * 3600
UPLOAD_SWEEP_MIN_INTERVAL = 3600
_last_upload_sweep = 0.0

#: R260：在途上传临时文件（本进程视角）。清扫只按 mtime 无法区分「崩溃残留」
#: 与「客户端零进展 >24h 的在途长传」——后者 fd 仍被上传线程持有，unlink
#: 后 os.link 必 ENOENT，整个上传 500。这里登记活跃路径供清扫跳过。
_active_upload_paths: set[Path] = set()
_active_upload_paths_lock = threading.Lock()

#: R260：created_dir 判定 + pkg_dir + 两个 mkstemp 与失败尾部的 rmdir 互斥，
#: 避免并发上传在「目录存在预检」与「首个临时文件创建」之间被 rmdir 踩空。
_upload_setup_lock = threading.Lock()


def _upload_path_key(path: Path) -> Path:
    """活跃集合用绝对路径，避免 PACKAGES_DIR 相对路径下 glob 结果不等。"""
    return Path(os.path.abspath(path))


def _register_active_upload(path: Path) -> None:
    with _active_upload_paths_lock:
        _active_upload_paths.add(_upload_path_key(path))


def _unregister_active_upload(path: Path) -> None:
    with _active_upload_paths_lock:
        _active_upload_paths.discard(_upload_path_key(path))


def _active_upload_snapshot() -> set[Path]:
    with _active_upload_paths_lock:
        return set(_active_upload_paths)


def _sweep_stale_uploads(now: float | None = None) -> int:
    """删除 mtime 超阈值的 *.upload 残留，返回删除数（OSError 全守卫）。

    R260：在途上传路径不参与 mtime 判断——客户端停滞期间文件 mtime 不再
    刷新，但 fd 仍被上传线程持有，删掉会让恢复后的 os.link 必然 ENOENT。
    """
    now = time.time() if now is None else now
    active = _active_upload_snapshot()
    removed = 0
    for d in _all_package_dirs():
        try:
            candidates = list(d.glob("*"))
        except OSError:
            continue
        for f in candidates:
            if not f.name.endswith(UPLOAD_SUFFIX):
                continue
            if _upload_path_key(f) in active:
                continue
            try:
                if now - f.stat().st_mtime <= UPLOAD_STALE_SECONDS:
                    continue
                f.unlink()
                removed += 1
            except OSError:
                continue
    return removed


def _maybe_sweep_stale_uploads() -> None:
    """上传路由的节流入口：每进程至多每小时实际扫一次盘。"""
    global _last_upload_sweep
    now = time.monotonic()
    if now - _last_upload_sweep < UPLOAD_SWEEP_MIN_INTERVAL:
        return
    _last_upload_sweep = now
    try:
        removed = _sweep_stale_uploads()
    except Exception:  # pragma: no cover - 清扫绝不影响上传
        logger.exception("stale .upload sweep failed")
        return
    if removed:
        logger.info("swept %d stale .upload temp file(s)", removed)
    # R257: 代际锁 GC 与 .upload 清扫共用启动/周期入口；受协议开关 gate，关闭时
    # no-op（防混部锁分裂）。GC 绝不触碰制品/sidecar，且异常绝不影响上传。
    try:
        reclaimed = _gc_all_generations()
    except Exception:  # pragma: no cover - GC 绝不影响上传
        logger.exception("generation lock GC failed")
        return
    if reclaimed:
        logger.info("reclaimed %d retired generation lock(s)", reclaimed)


# ── 上传面文件名闸（R90-A1）───────────────────────────────────────────────────
# filename 是**客户端完全可控**的字符串，此前直接成为落盘名与 mkstemp 的
# prefix：超过 NAME_MAX 的名字让 mkstemp 抛 OSError(ENAMETOOLONG) 逃逸成 500；
# NUL/换行/Windows 非法字符同样 500；`?` `#` `%` 在 Linux 上虽能落盘，却会
# 破坏索引页 href（`#` 甚至能把 #sha256= 片段截断/重定向）。这里在落盘之前把
# 它收敛成「单分量 + 有界 + URL 干净」的名字，不合法一律 400（稳定错误码），
# 而不是让 OS 层的 OSError 变成 500。
#
# 跨平台一致性：Path(raw).name 的结果依赖运行平台（Windows 剥反斜杠与盘符，
# Linux 不剥），同一请求在两个平台会得到不同落盘名——所以这里不依赖 OS 语义，
# 直接按「出现 / 或 \ 就是带目录分量」拒绝。
MAX_FILENAME_BYTES = 200

#: 控制字符 + Windows 非法字符 + URL 分隔符。% 一并拒：索引页的 href 不做
#: 百分号编码，%2f 这类字面量会在二次解码时变成分隔符。
_UNSAFE_FILENAME_CHARS = re.compile(r'[\x00-\x1f\x7f<>:"|?*\\/%#]')

_ALLOWED_SUFFIX_RE = re.compile(r"\.(whl|tar\.gz|zip)$", re.IGNORECASE)


def _is_safe_artifact_filename(name: str) -> bool:
    """制品名必须是单个、有界、可安全编码进 href 的路径分量。

    上传侧（400）与下载侧（404）共用同一判据，避免两侧闸不一致。
    """
    if not name or name in (".", ".."):
        return False
    if _UNSAFE_FILENAME_CHARS.search(name):
        return False
    try:
        encoded = name.encode("utf-8")
    except UnicodeEncodeError:  # 孤立代理项等不可编码形态
        return False
    return len(encoded) <= MAX_FILENAME_BYTES


def sanitize_artifact_filename(raw: str) -> tuple[str, str | None]:
    """把上传表单里的 filename 收敛成可安全落盘的单分量名。

    返回 (filename, None)；不合法返回 ("", 稳定错误文案)。错误文案会原样回给
    客户端并进审计，因此**不含**内部路径或异常文本。
    """
    if not raw:
        return "", "No filename"
    if not _is_safe_artifact_filename(raw):
        return "", (
            "Invalid filename: must be a single path component, at most "
            f"{MAX_FILENAME_BYTES} bytes, without control characters or any of "
            '<>:"|?*/\\%#')
    return raw, None


def hash_file_streamed(path: Path) -> str:
    """sha256 of a file on disk, read in 1 MiB chunks (bounded memory)."""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(HASH_CHUNK_SIZE), b""):
            h.update(chunk)
    return h.hexdigest()


def _read_sidecar_digest(sc: Path) -> str | None:
    """读 sidecar；缺失/不可读/非法 UTF-8/非 64 hex 一律按无缓存处理。

    R261: ``Path.read_text`` 对非法 UTF-8（如 ``b'\\xff\\xfe...'``）抛
    UnicodeDecodeError（ValueError 子类）；旧实现只捕 OSError，索引面因此
    500。纳入 ValueError 后与「缺失/非法 hex64 一律重算」同语义——交给
    ``artifact_sha256`` 懒回填并把 sidecar 重写为合法内容。
    """
    try:
        if not sc.is_file():
            return None
        digest = sc.read_text().strip()
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    return digest if _HEX64.fullmatch(digest) else None


def _backfill_sidecar(sc: Path, digest: str) -> None:
    """原子回填 sidecar：tmp → os.link，绝不覆盖已存在的 sidecar。

    R260：此前 ``sc.write_text`` 会在「旧制品懒回填」与「delete + 同名重传」
    并发时，把旧代哈希覆盖到新代 sidecar 上——60 字节 hex 一旦合法就会被
    ``artifact_sha256`` 永久信任，索引对 pip 宣告错误哈希。os.link 的
    EEXIST 语义保证并发写入者只有一个生效；上传路径对过期 sidecar 的
    ``os.replace`` 仍是权威矫正。
    """
    fd, tmp_name = tempfile.mkstemp(
        dir=sc.parent, prefix=sc.name + ".", suffix=UPLOAD_SUFFIX)
    try:
        with os.fdopen(fd, "w") as out:
            out.write(digest)
        try:
            os.link(tmp_name, sc)
        except FileExistsError:
            pass
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def _identity(path: Path) -> tuple[int, int, int] | None:
    """(st_dev, st_ino, st_ctime_ns) 快照；文件缺失/并发删除时返回 None。

    R262（Linux/ext4 实证）：只比 ``(dev, ino)`` **不可靠**——unlink + 同名重建
    在 ext4/overlayfs 上会复用刚释放的 inode 号，换代前后快照相等 ⇒ CAS 误判
    「还是同一代」，旧代哈希写回新代 sidecar（正是 R260 修掉的 pip hash
    mismatch）。补 ``st_ctime_ns``：新建/重写/改元数据都会推进 ctime，
    而同一次「读快照→重算→复核」窗口内我们不碰文件，ctime 不会无故变化。
    **不要**把 ctime 用在 rename 前后比对的场景：rename 本身会更新 ctime
    （见 ``_rollback_identity``，那里必须用 rename 稳定的字段）。
    """
    try:
        s = path.stat()
    except OSError:
        return None
    return (s.st_dev, s.st_ino, s.st_ctime_ns)


def _rel_key(sc: Path) -> str:
    """制品 sidecar 相对共享卷的路径；跨副本挂载点不同也得到同一字符串。"""
    try:
        return str(sc.relative_to(PACKAGES_DIR))
    except (ValueError, TypeError):
        return os.path.abspath(str(sc))


def _lock_key(sc: Path) -> str:
    """R247 key 推导原样拆出：sha256(相对 sidecar 路径) → 同一制品同一 K。"""
    return hashlib.sha256(_rel_key(sc).encode()).hexdigest()


def _generation_enabled() -> bool:
    """R257 协议开关：共享卷上显式放 ``.registry-lock-gen-enabled.lock`` 才开启。

    默认关闭。关闭时 ``_sidecar_lock`` 完全走 R247 旧稳定路径且 GC no-op——混部
    期间新旧副本若锁不同文件会破互斥，故未全副本升级并置位前必须保持关闭。
    每次动态读 PACKAGES_DIR/flag（测试 monkeypatch 与运行时置位都即时生效）。
    """
    try:
        return (PACKAGES_DIR / _GEN_ENABLED_FLAG).is_file()
    except OSError:
        return False


def _gen_dir() -> Path:
    return PACKAGES_DIR / _GEN_DIR_NAME


def _inflight_dir() -> Path:
    return PACKAGES_DIR / _INFLIGHT_DIR_NAME


def _gen_file_path(K: str) -> Path:
    return _gen_dir() / f"{K}{LOCK_SUFFIX}"


def _gen_lock_path(K: str, G: str) -> Path:
    """L_{K,G}：真正的 per-artifact 互斥目标；随机 G 使 retired inode 永不复活。"""
    return PACKAGES_DIR / f".registry-sidecar-{K}.g{G}{LOCK_SUFFIX}"


def _anchor_path() -> Path:
    return PACKAGES_DIR / _LOCK_ANCHOR_NAME


@contextmanager
def _anchor_lock():
    """全局常驻锚 A 的阻塞式 flock（只串行化 O(1) 元数据，非业务全局锁）。

    A 只把「读/建 G_K + 建并 flock E」与「GC 判定 + 回收」原子化。持有时长是
    若干系统调用：**绝不**覆盖 hash_file_streamed / os.link / os.replace /
    shutil.rmtree / 任何 await，也不覆盖 flock(L) 的等待——业务临界区不在 A 下，
    R247 的 per-artifact 并发保持。A 文件常驻，永不 unlink。
    """
    fd = os.open(_anchor_path(), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)


def _atomic_write(path: Path, data: str) -> None:
    """tmp + os.replace 的崩溃安全写入；tmp 同目录且以 .lock 结尾被 meta 过滤。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        dir=str(path.parent), prefix=path.name + ".", suffix=LOCK_SUFFIX)
    try:
        with os.fdopen(fd, "w") as out:
            out.write(data)
        os.replace(tmp, path)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def _try_flock(path: Path):
    """非阻塞 flock 判活账：成功返回持有中的 fd，失败/文件缺失返回 None。

    刻意不 O_CREAT——GC 不能凭空造出 E/L；持 fd 到 unlink 之后，防名字复活。
    """
    try:
        fd = os.open(path, os.O_RDWR)
    except OSError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def _gc_rel_is_safe(K: str, rel: str) -> bool:
    """G_K 的 rel 是 GC 反查候选的唯一依据：须是包根下单链相对路径且回指本 K。"""
    if not rel or rel.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", rel):
        return False
    p = Path(rel)
    if p.is_absolute() or ".." in p.parts or not rel.endswith(SIDECAR_SUFFIX):
        return False
    if _lock_key(PACKAGES_DIR / rel) != K:  # 完整性锚点：篡改 rel 不得回收别的 K
        return False
    return True


def _gen_from_file(gp: Path, K: str):
    """读 G_K 的 (G, rel)；损坏 / 被篡改一律按缺失处理。"""
    try:
        text = gp.read_text().strip()
        G, rel = text.split("\n", 1)
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    if not _GEN_ID_RE.fullmatch(G) or not _gc_rel_is_safe(K, rel):
        return None
    return G, rel


def _sidecar_lock_path(sc: Path) -> Path:
    """R247 旧稳定锁路径（开关关闭）；开关开启时返回当前代际 L_{K,G}。

    R246 把锁放在 ``tempfile.gettempdir()``：多副本共享 PACKAGES_DIR 卷但 /tmp
    各自隔离时，同一制品在不同副本得到不同锁文件，flock 形同虚设。改到共享卷
    才能跨副本互斥。

    放包**根**而非包目录的三个理由：
    ① delete 的 rmtree 只删 ``PACKAGES_DIR/<name>``，锁 inode 不会被删/重建
       （否则持锁方与后来者会各自锁在不同 inode 上，互斥失效）；
    ② 根索引只扫目录、下载按包名拼路径，锁文件不会作为制品暴露；
    ③ ``is_meta_file`` 仍过滤 ``.lock`` 作纵深防御（误落包目录也不泄露）。
    key 优先取相对 PACKAGES_DIR 的路径——即便两个副本挂载点不同，同一制品仍
    得到同一把锁；取不到相对路径时退回绝对路径。R257 的代际路径同样在包根、
    以 .lock 结尾；正常 acquire 走 _generation_lock_acquire（在 A 内入账）。
    """
    K = _lock_key(sc)
    if not _generation_enabled():
        return PACKAGES_DIR / f".registry-sidecar-{K}{LOCK_SUFFIX}"
    gp = _gen_file_path(K)
    parsed = _gen_from_file(gp, K)
    if parsed is not None:
        return _gen_lock_path(K, parsed[0])
    # 尚未建代：在 A 内创建，保持与 acquire 同一写入协议（探测/外部调用者用）
    with _anchor_lock():
        parsed = _gen_from_file(gp, K)
        if parsed is None:
            _atomic_write(gp, f"{secrets.token_hex(16)}\n{_rel_key(sc)}")
        parsed = _gen_from_file(gp, K)
        assert parsed is not None
        return _gen_lock_path(K, parsed[0])


#: R247: 同线程重入深度，按锁 key 计数。_store_upload 持锁期间会调用
#: artifact_sha256（同 sha 重传的 FileExistsError 分支），后者同样走
#: _sidecar_lock；flock 的锁属于 open file description，同一进程第二个 fd
#: 再 flock 会阻塞自锁，故同线程用 depth 直接重入（跨线程/跨进程仍真 flock）。
#: R257: 代际模式的 key 按 K 而非 G——G 受 GC 推进，K 稳定；GC 因 E 活账不会
#: 在持有期间推进代际，故按 K 的重入判定在嵌套调用中始终一致。
_sidecar_lock_local = threading.local()


def _generation_lock_acquire(sc: Path):
    """I1/I2：A 内原子入账（建/读 G_K + 建并 flock E），A 外才 flock L。"""
    K = _lock_key(sc)
    with _anchor_lock():
        gp = _gen_file_path(K)
        parsed = _gen_from_file(gp, K)
        if parsed is None:
            G = secrets.token_hex(16)  # 随机、永不复用，消除旧 inode 复活
            _atomic_write(gp, f"{G}\n{_rel_key(sc)}")
        else:
            G = parsed[0]
        epath = _inflight_dir() / f"{K}.{G}.{uuid.uuid4().hex}{LOCK_SUFFIX}"
        epath.parent.mkdir(parents=True, exist_ok=True)
        efd = os.open(epath, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
        try:
            fcntl.flock(efd, fcntl.LOCK_EX)  # I1：释放 A 前 E 已存在且被 flock
        except BaseException:
            os.close(efd)
            try:
                os.unlink(epath)
            except OSError:
                pass
            raise
    lp = _gen_lock_path(K, G)
    lfd = os.open(lp, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lfd, fcntl.LOCK_EX)  # I2：真互斥；等待发生在 A 之外
    except BaseException:
        os.close(lfd)
        with _anchor_lock():
            try:
                os.unlink(epath)
            except OSError:
                pass
            fcntl.flock(efd, fcntl.LOCK_UN)
            os.close(efd)
        raise
    return (K, G, epath, efd, lp, lfd)


def _generation_lock_release(state) -> None:
    """I3：先退 L，再在 A 内退账（unlink E → unlock/close E fd）。"""
    K, G, epath, efd, lp, lfd = state
    fcntl.flock(lfd, fcntl.LOCK_UN)
    os.close(lfd)
    with _anchor_lock():
        try:
            os.unlink(epath)
        except FileNotFoundError:
            pass
        fcntl.flock(efd, fcntl.LOCK_UN)
        os.close(efd)


@contextmanager
def _sidecar_lock(sc: Path):
    """自愈/上传/删除共用的 per-artifact 独占锁（R247 语义，R257 代际增强）。

    R246: 自愈全过程（hash 快照 → inode 复核 → replace）持有本锁，关闭 CAS
    复核通过后到 ``os.replace`` 之间的换代窗口。R247 把「换代方」也纳入同一
    把锁：上传的 制品 link → sidecar link → 失败回滚、删除的 rmtree 都必须
    先拿到它。inode CAS（``_repair_sidecar``）仍保留，作为「持锁前已发生」
    换代的纵深防御；本锁关闭的是「持锁期间」的换代。

    开关关闭：完全等同 R247 旧实现——确定性路径 open(O_CREAT) + 阻塞 flock，
    try/finally 释放，同线程 depth 重入。
    开关开启：acquire/release 换成 A + E + L_{K,G} 代际协议；E 活着 ⇒ GC 不敢
    回收 L 的 inode（CE1/CE2 均被挡）；进程崩溃时内核释放 flock，GC 用非阻塞
    flock 判死账回收，无 TTL/时钟依赖。业务临界区（全文件 hash / link /
    replace / rmtree / await）与 flock(L) 的等待始终在 A 之外。
    """
    use_gen = _generation_enabled()
    key = ("gen:" + _lock_key(sc)) if use_gen else str(_sidecar_lock_path(sc))
    depth = getattr(_sidecar_lock_local, "depth", None)
    if depth is None:
        depth = {}
        _sidecar_lock_local.depth = depth
    if depth.get(key, 0) > 0:
        depth[key] += 1
        try:
            yield
        finally:
            depth[key] -= 1
        return
    depth[key] = 1
    state = None
    fd = None
    try:
        if use_gen:
            state = _generation_lock_acquire(sc)
        else:
            fd = os.open(key, os.O_CREAT | os.O_RDWR, 0o600)
            fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        depth.pop(key, None)
        if state is not None:
            _generation_lock_release(state)
        else:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)


# R255（registry 治理切片 / lock-file GC 可行性结论）：
# 下面登记可执行证明的结论，避免未来「清理常驻小文件」的改动重新引入 R247 已修
# 掉的换代竞态。R257 已在**显式开关 gate**下实现第 3 点的代际协议；开关关闭时
# 仍严格遵守本结论（旧稳定锁常驻、GC no-op），防混部锁分裂。
#
# 1) POSIX flock 锁的是 open file description（inode）。持锁者 A 仍持 fd 时若把
#    锁文件路径 unlink，A 继续锁旧 inode I1；新请求 B 重新 open(O_CREAT) 会拿到
#    新 inode I2 并立刻加锁成功 —— A、B 同时进临界区，互斥失效。故「持有锁 fd
#    后 unlink」不是安全的 GC。
# 2) 等待者 W 若在 unlink 前已 open 到 I1、只是阻塞在 flock 上，GC 释放后 W 会
#    在 I1 上获得锁；同期新请求在 I2 上获得锁，二者同样失去互斥。故「额外全局
#    GC 锁只在 open/GC-unlink 期间短暂持有」也不安全。
# 3) 唯一严格安全的「不全局串行化」形态是跨进程「代际 / 在途持有者」协议：
#    常驻锚 A 只把元数据入账/退账与 GC 判定原子化，业务临界区不在 A 下。R256
#    设计报告、R257 实现见 _generation_lock_acquire / _gc_generation；载体是
#    A + G_K + E + L_{K,G}（上方常量区）。
#
# 结论：锁文件按 R247 设计**常驻**、不回收（制品删除后同样不 unlink），以保证
# inode 稳定；`is_meta_file` 继续过滤 `.lock`（索引/下载面零泄露）。仅当共享卷
# 上显式放置 `.registry-lock-gen-enabled.lock` 才启用 R257 代际协议 + GC。
# 覆盖上述证明与不变量的红测见 tests/test_registry.py::TestLockFileGCSafetyR255
# 与 TestLockGenerationR256。
#
# R257 上线前置 / NFS 语义（未满足禁止置位开关）：
#   ① 所有副本挂**同一共享卷** PACKAGES_DIR；A / G_K / E / L_{K,G} 均在其上。
#   ② 该卷须提供跨副本一致的 flock（NFSv4 或启用 locking 的挂载）；NFSv3 把
#      flock 映射为 POSIX record lock 时语义有差异，A 与 E 的活性探针都不可信。
#   ③ O_EXCL / mkdir / unlink / rename 须原子且跨副本可见（actimeo=0 / noac 或
#      等价配置），GEN_DIR / INFLIGHT_DIR 不得被各副本本地属性缓存；E 名用
#      uuid4 而非 host:pid 规避副本间 PID 撞名。
#   ④ 正确性不依赖墙上时钟：随机代际 id 无全局计数器，崩溃由内核释放 flock，
#      无 TTL、无跨副本时钟偏斜依赖。
#   ⑤ 上线序：先全量部署本代码但**不**放开关文件（新旧副本都走旧稳定路径、GC
#      no-op，混部不锁分裂）；确认无回退计划后再在共享卷放开关文件置位，由启动/
#      周期清扫入口（_maybe_sweep_stale_uploads）驱动 GC。若 flock 语义未验证，
#      保持关闭并退回 R255「常驻不 GC」现状。
def _gc_generation(K: str) -> bool:
    """回收 K 的死亡代：A 内判候选 → 非阻塞 flock E 判活账 → 无活账才回收 L/G_K。

    开关关闭时 no-op（False），防混部锁分裂。GC 全程持 A，与所有 acquire/release
    的入账/退账串行化；任一 E 的 LOCK_NB 失败（活账）即放弃整个 K 的回收。崩溃
    残留的 E 由内核释放 flock，LOCK_NB 成功 ⇒ 判死账回收，无需 TTL。GC 绝不触碰
    制品/sidecar 路径，不 invalidate L0 的 inode CAS 快照。
    """
    if not _generation_enabled():
        return False
    with _anchor_lock():
        gp = _gen_file_path(K)
        parsed = _gen_from_file(gp, K)
        if parsed is None:
            return False
        G, rel = parsed
        sc = PACKAGES_DIR / rel
        # 候选条件：sidecar 与制品都不存在（宽限期只降本，正确性来自 drain）。
        if sc.exists():
            return False
        if str(sc).endswith(SIDECAR_SUFFIX):
            artifact = Path(str(sc)[:-len(SIDECAR_SUFFIX)])
            if artifact.exists():
                return False
        # 逐个 E：任一活账 ⇒ 放弃整个 K 的回收（持 A 期间集合稳定）。
        for ep in _inflight_dir().glob(f"{K}.{G}.*{LOCK_SUFFIX}"):
            efd = _try_flock(ep)
            if efd is None:
                return False
            try:
                os.unlink(ep)
            except OSError:
                pass
            finally:
                os.close(efd)
        lp = _gen_lock_path(K, G)
        if lp.exists():
            lfd = _try_flock(lp)
            if lfd is None:  # I2/I3 下不应有持有者；保守放弃，绝不 unlink 活跃 L
                return False
            try:
                os.unlink(lp)
            finally:
                os.close(lfd)
        os.unlink(gp)  # 撤代际；下次 acquire 生成新 G'、新 L inode
        return True


def _gc_all_generations() -> int:
    """枚举 GEN_DIR 的 GC 入口（启动/周期清扫调用）；开关关闭时 no-op。"""
    if not _generation_enabled():
        return 0
    try:
        gps = list(_gen_dir().glob(f"*{LOCK_SUFFIX}"))
    except OSError:
        return 0
    removed = 0
    for gp in gps:
        K = gp.name[:-len(LOCK_SUFFIX)]
        try:
            if _gc_generation(K):
                removed += 1
        except OSError:
            continue
    return removed


def _repair_sidecar(
        sc: Path, digest: str, path: Path, *,
        sc_identity: tuple[int, int, int] | None,
        artifact_identity: tuple[int, int, int] | None) -> None:
    """R261/P2-1: 用权威哈希原子覆盖「已存在但非法」的 sidecar。

    与 ``_backfill_sidecar`` 的 ``os.link``（绝不覆盖已有 sidecar）互补：
    sidecar 已存在且内容无效（非法 UTF-8 / 非 hex64 / 旧代错误哈希）时必须
    ``os.replace`` 才能自愈。rename 不新增数据块，无 ENOSPC 面。

    P2-1（决定性复现）：hash 快照之后、``os.replace`` 之前若发生
    delete + 同名重传（换代），无条件覆盖会把旧代哈希写进新代 sidecar，
    重新打开 R260 已修的 pip hash mismatch。因此入参携带**重算前**采集的
    sidecar/制品 (dev, ino) 快照，``os.replace`` 前逐个复核；任一换代即
    放弃写入（不覆盖新代，新代自己的 sidecar 才是权威）。
    """
    if _identity(sc) != sc_identity:
        logger.warning("skip sidecar repair: sidecar replaced since hash")
        return
    if artifact_identity is None or _identity(path) != artifact_identity:
        logger.warning("skip sidecar repair: artifact generation changed since hash")
        return
    fd, tmp_name = tempfile.mkstemp(
        dir=sc.parent, prefix=sc.name + ".", suffix=UPLOAD_SUFFIX)
    try:
        with os.fdopen(fd, "w") as out:
            out.write(digest)
        os.replace(tmp_name, sc)
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def _sidecar_is_stale(sc: Path, path: Path) -> bool:
    """R261: sidecar 是否明显早于制品（旧代残留的信号）。

    常态上传先写制品再写 sidecar，故 ``sc.mtime >= path.mtime``；只有超出
    ``SIDECAR_STALE_SECONDS`` 才值得付一次全文件 I/O 做校验。阈值避免把
    「制品被 out-of-band 就地篡改」（仅令 mtime 略微变新）误判为旧代残留。
    """
    try:
        sc_mtime = sc.stat().st_mtime
        path_mtime = path.stat().st_mtime
    except OSError:
        return False
    return path_mtime - sc_mtime > SIDECAR_STALE_SECONDS


def _verify_and_repair_sidecar(sc: Path, path: Path, advertised: str) -> str:
    """R261: 旧代 sidecar 重算一次校验；不一致则以制品为准回填返回真实哈希。"""
    sc_identity = _identity(sc)
    before = _identity(path)
    if before is None:
        return advertised
    real = hash_file_streamed(path)
    after = _identity(path)
    if after != before:
        # 换代中：返回刚算出的哈希，但不写 sidecar（避免旧代结果写进新代）。
        return real
    if real != advertised:
        _repair_sidecar(sc, real, path,
                        sc_identity=sc_identity, artifact_identity=after)
    return real


def artifact_sha256(path: Path) -> str:
    """Read the hash from the sidecar; lazily compute + backfill if missing.

    R261: 合法 hex 的 sidecar 也可能是旧代残留（内容错误）。仅当它明显早于
    制品时才重算一次校验并自愈；常态（sidecar 与制品同批落位）零额外全文件
    I/O。缺失/非法内容走原懒回填路径；sidecar 已存在但非法时用 os.replace
    重写为合法内容（os.link 无法覆盖，会让非法 sidecar 永久残留）。
    """
    sc = sidecar_path(path)
    # R246/R247: 自愈全过程（读 sidecar → hash 快照 → inode 复核 → replace）
    # 持有 per-artifact flock，关闭 CAS 复核通过后到 os.replace 之间的换代
    # 窗口；R247 起上传/删除换代方也抢同一把共享卷上的锁。锁文件在包根、
    # is_meta_file 亦过滤 .lock，不污染索引/下载面；异常路径由 contextmanager 释放。
    with _sidecar_lock(sc):
        digest = _read_sidecar_digest(sc)
        if digest is not None:
            if _sidecar_is_stale(sc, path):
                return _verify_and_repair_sidecar(sc, path, digest)
            return digest
        # R260：hash_file_streamed 按路径打开；若读完后 path 已指向新 inode
        # （并发 delete+重传），不要把旧代结果写进新代 sidecar。
        sc_identity = _identity(sc)
        before = _identity(path)
        digest = hash_file_streamed(path)
        after = _identity(path)
        if before is not None and after != before:
            return digest
        # R261: 已存在的非法 sidecar 必须覆盖才能自愈；不存在时才用 os.link 的
        # 「绝不覆盖已出现的新代 sidecar」语义（R260 并发保证）。
        try:
            if sc_identity is not None:
                _repair_sidecar(sc, digest, path,
                                sc_identity=sc_identity, artifact_identity=after)
            else:
                _backfill_sidecar(sc, digest)
        except OSError:
            pass
        return digest


def _probe_storage_writable() -> None:
    """P3-3（2026-10-26 审计）：轻量可写性探针——包根 touch 一个临时文件并
    立即删除。os.access(W_OK) 查不出卷满（ENOSPC）/只读挂载（EROFS）/属主
    漂移；touch+删三个 syscall 全覆盖。探针文件落在包**根**（非包目录），
    索引面永远扫不到；异常原样上抛，由 /health 决定 503。
    """
    fd, probe_name = tempfile.mkstemp(
        dir=PACKAGES_DIR, prefix=".healthprobe-", suffix=".tmp")
    os.close(fd)
    os.unlink(probe_name)


@app.get("/health")
def health():
    # P3-3：/health 从「进程活着」升级为「存储真的可写」——pypi_data 卷只读/
    # 属主漂移/写满时返回 503（compose healthcheck 语义不变：非 2xx 即
    # unhealthy）。探针本身三个 syscall，无自身 DoS 面。
    try:
        _probe_storage_writable()
    except OSError:
        return JSONResponse(
            status_code=503,
            content={"status": "unavailable", "service": "pypi-registry"},
        )
    return {"status": "ok", "service": "pypi-registry"}


# S9: also protect simple-index and download endpoints so unauthenticated
# clients cannot enumerate or download private packages
def _human_size(n: int) -> str:
    # FEAT-12: 人类可读体积（索引页展示用；API/pip 语义不变）
    size = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{int(size)} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} GB"


def _version_from_filename(name: str) -> str:
    # wheel: {dist}-{version}(-build)?-{python}-{abi}-{platform}.whl
    # sdist: {name}-{version}.tar.gz / .zip
    if name.endswith(".whl"):
        parts = name[:-4].split("-")
        return parts[1] if len(parts) >= 2 else "-"
    stem = name
    for ext in (".tar.gz", ".zip", ".tar.bz2"):
        if stem.endswith(ext):
            stem = stem[: -len(ext)]
            break
    return stem.rsplit("-", 1)[1] if "-" in stem else "-"


# ── FEAT-12: 人类可读 HTML 索引页 ─────────────────────────────────────────────
# 约束：零外部资源——私服可能离线部署，样式全部内联，不引用任何 CDN/字体/JS。
# 缓存取舍：选 no-cache 而非短 max-age——索引必须在 CI 上传后立即可见，陈旧
# 索引会让 pip 解析不到刚推送的版本；私服页面体量为 KB 级，每次回源代价可
# 忽略。O-26：在 no-cache 之上补 ETag/Last-Modified 弱校验器——no-cache 语义不变
# （每次使用都必须 revalidate），但索引未变时 revalidate 直接命中 304，省去整页
# 重渲染；上传/删包导致 mtime 或条目数变化时校验器变化，立即全量返回。
_CACHE_HEADERS = {"Cache-Control": "no-cache"}


def _http_date(ts: float) -> str:
    """POSIX 时间戳 → HTTP-date（IMF-fixdate，GMT），供 Last-Modified 使用。"""
    return format_datetime(datetime.fromtimestamp(ts, tz=timezone.utc), usegmt=True)


def _all_package_dirs() -> list[Path]:
    try:
        # R257: 隐藏的代际锁元数据目录（.registry-lock-gen / .registry-lock-inflight）
        # 不是包；normalize 会把前导 `.` 折叠成 `-`，故没有任何合法包名以 `.` 开头。
        # 不排除它们会被根索引当成空包列出（meta 名暴露）。
        return sorted((d for d in PACKAGES_DIR.iterdir()
                       if d.is_dir() and not d.name.startswith(".")),
                      key=lambda p: p.name)
    except OSError:
        return []


def _artifact_files(pkg_dir: Path) -> list[Path]:
    try:
        return [f for f in sorted(pkg_dir.glob("*"))
                if f.is_file() and not is_meta_file(f.name)]
    except OSError:
        return []


def _scan_package_entries() -> list[tuple[str, float, float, int, int]]:
    """B-4②: 根索引（/ 与 /simple/）的**单次遍历**扫描。

    此前一次请求最多扫两到三遍盘：listing 一遍（iterdir + 每包 glob 计数）、
    ETag/Last-Modified 状态再一遍（_root_listing_state 重复 iterdir + glob）。
    现在一次扫描构建条目结构，listing / 计数 / 校验器三处消费同一份结果。
    条目按包名排序（继承 _all_package_dirs 的排序），五元组为
    (包名, 目录 mtime, 目录+制品的最大 mtime, 非元数据文件数,
    目录+制品的最大 mtime_ns)。OSError 守卫语义与 _all_package_dirs /
    _artifact_files 一致——枚举失败按空处理。
    """
    entries: list[tuple[str, float, float, int, int]] = []
    for d in _all_package_dirs():
        dir_mtime = 0.0
        dir_mtime_ns = 0
        try:
            dir_stat = d.stat()
        except OSError:
            pass
        else:
            dir_mtime = dir_stat.st_mtime
            dir_mtime_ns = dir_stat.st_mtime_ns
        latest = dir_mtime
        latest_ns = dir_mtime_ns
        file_count = 0
        for f in _artifact_files(d):
            file_count += 1
            try:
                file_stat = f.stat()
            except OSError:
                continue
            latest = max(latest, file_stat.st_mtime)
            latest_ns = max(latest_ns, file_stat.st_mtime_ns)
        entries.append((d.name, dir_mtime, latest, file_count, latest_ns))
    return entries


def _root_state_from_entries(
    entries: list[tuple[str, float, float, int, int]],
) -> tuple[str, float]:
    """从单次扫描结果推导全量索引的 (weak ETag, Last-Modified 秒)。

    R260：ETag 必须用纳秒级 mtime。旧实现 ``int(mtime)`` 在「删除后同一秒
    重建另一个包」时生成完全相同的 ETag，客户端 If-None-Match 命中 304，
    仍看到已删除的旧包列表。Last-Modified 保持秒级（HTTP 头语义）。
    """
    latest = max((e[2] for e in entries), default=0.0)
    # 兼容旧的 4 元组调用方（历史测试/外部直接构造）：没有 ns 时用秒级
    # float 的纳秒近似；_scan_package_entries 新形态带精确 st_mtime_ns。
    latest_ns = max(
        (e[4] if len(e) > 4 else int(e[2] * 1_000_000_000)
         for e in entries),
        default=0)
    file_count = sum(e[3] for e in entries)
    return f'W/"root-{latest_ns}-{len(entries)}-{file_count}"', latest


def _package_listing_state(
        pkg_dir: Path,
        files: list[Path] | None = None,
        stats: list[os.stat_result] | None = None,
) -> tuple[str, float]:
    """单包索引（/simple/<name>/）的 (weak ETag, Last-Modified 秒)。

    R260：同 _root_state_from_entries——纳秒 mtime + 文件总字节数，保证
    delete + 同名/同秒重传后的哈希变化不会被 304 掩盖。

    R260 P2：``files``/``stats`` 必须由调用方的 body 扫描传入，不能在这里
    再 glob 一次。否则并发 delete+重传会让 body 来自旧快照、ETag 来自新
    快照——客户端把旧哈希缓存到新 ETag 下，后续 304 永久陈旧。
    """
    if files is None:
        files = _artifact_files(pkg_dir)
    if stats is None:
        stats = []
        for f in files:
            try:
                stats.append(f.stat())
            except OSError:
                continue
    latest = 0.0
    latest_ns = 0
    total_bytes = 0
    for file_stat in stats:
        latest = max(latest, file_stat.st_mtime)
        latest_ns = max(latest_ns, file_stat.st_mtime_ns)
        total_bytes += file_stat.st_size
    return f'W/"pkg-{latest_ns}-{len(files)}-{total_bytes}"', latest


def _etag_matches(header_value: str, etag: str) -> bool:
    """弱比较 If-None-Match 中的引用标签是否命中本端 ETag。"""
    our_tag = etag[2:] if etag.startswith("W/") else etag  # 去 weak 前缀
    for _weak, quoted in re.findall(r'(W/)?"([^"]*)"', header_value):
        if quoted and f'"{quoted}"' == our_tag:
            return True
    return False


def _conditional_html_response(request: Request, etag: str,
                               last_modified_ts: float, body: str) -> Response:
    """返回渲染后的 HTML；条件命中时返回 304 Not Modified（O-26）。

    R260 P2：存在 ``If-None-Match`` 时它是唯一判据——匹配 304、不匹配 200，
    绝不回退 ``If-Modified-Since``（否则「同秒重建/空根索引」只要 IMS 较新就
    会拿到旧 304）。只有完全没有 INM 时才看 IMS。空索引（last_modified_ts
    <= 0）不发 ``Last-Modified: 1970``，并让 IMS 永不命中。保持
    ``Cache-Control: no-cache`` 语义——客户端每次都 revalidate，未变走廉价
    304。
    """
    headers = {"ETag": etag, **_CACHE_HEADERS}
    if last_modified_ts > 0:
        headers["Last-Modified"] = _http_date(last_modified_ts)
    inm = request.headers.get("if-none-match")
    if inm is not None:
        if _etag_matches(inm, etag):
            return Response(status_code=304, headers=headers)
        return HTMLResponse(body, headers=headers)
    ims = request.headers.get("if-modified-since")
    if ims and last_modified_ts > 0:
        try:
            ims_dt = parsedate_to_datetime(ims)
            if ims_dt is not None and int(last_modified_ts) <= int(ims_dt.timestamp()):
                return Response(status_code=304, headers=headers)
        except (TypeError, ValueError):
            pass  # 畸形日期 → 不命中 304，正常返回内容
    return HTMLResponse(body, headers=headers)

_PAGE_STYLE = """<style>
:root{color-scheme:dark}
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;background:#101014;color:#e4e4e9;margin:0;padding:2rem 1rem 4rem}
main{max-width:52rem;margin:0 auto}
h1{font-size:1.3rem;margin:0 0 .3rem}
p.meta{color:#9a9aa5;font-size:.85rem;margin:.3rem 0 1.1rem}
ul.pkg{list-style:none;margin:0 0 1.5rem;padding:0;border:1px solid #26262e;border-radius:8px;overflow:hidden}
ul.pkg li{padding:.5rem .9rem;border-bottom:1px solid #1f1f26;font-size:.9rem}
ul.pkg li:nth-child(odd){background:#15151a}
a{color:#7ab3ff;text-decoration:none}
a:hover{text-decoration:underline}
.muted{color:#9a9aa5}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.85em;background:#1a1a21;border:1px solid #26262e;border-radius:4px;padding:.05rem .3rem}
footer{margin-top:2rem;color:#6e6e78;font-size:.75rem}
</style>"""


def _page(title: str, body_html: str) -> str:
    """共享页面外壳。title 在此处转义；body_html 是受信组装的标记——其中
    一切用户可控值（包名/文件名/版本号）必须先经 _render_* 里的 html.escape
    （quote=True 默认转义引号，属性/文本两个上下文都覆盖）。"""
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>{escape(title)}</title>
{_PAGE_STYLE}
</head>
<body>
<main>
{body_html}
<footer>AutoFlow PyPI Registry · 私有 Python 包服务 · pip 入口 <code>/simple/</code>（PEP 503）</footer>
</main>
</body>
</html>"""


def _render_root_index(packages: list, total_files: int) -> str:
    """GET / 落地页：包名列表（链到 /simple/<name>/）+ 包数量 + 服务说明。"""
    if packages:
        listing = '<ul class="pkg">\n' + "".join(
            f'<li><a href="/simple/{escape(p)}/">{escape(p)}</a></li>\n'
            for p in packages
        ) + "</ul>"
    else:
        listing = '<p class="muted">暂无已上传的包。</p>'
    body = (
        "<h1>AutoFlow PyPI Registry</h1>\n"
        '<p class="meta">AutoCodeFlow 私有 Python 包索引（PEP 503 协议）。'
        "pip 安装示例：<code>pip install --index-url "
        "http://&lt;host&gt;:8003/simple/ &lt;package&gt;</code></p>"
        f'<p class="meta">{len(packages)} 个包 · {total_files} 个文件</p>'
        f"{listing}"
    )
    return _page("AutoFlow PyPI Registry", body)


def _render_simple_index(packages: list, counts: list, total_files: int) -> str:
    """PEP 503 根索引。

    pip 只解析 <a> 锚点（admin-api parsePypiIndex 同样只取锚点文本），锚点
    href/文本语义不变；计数等附加内容为纯文本/span，不影响 PEP 503 兼容性。
    包名来自上传表单——normalize() 不剥离 <>&'" 等字符——必须 escape。
    """
    if packages:
        listing = '<ul class="pkg">\n' + "".join(
            f'<li><a href="/simple/{escape(p)}/">{escape(p)}</a>'
            f' <span class="muted">({c} file{"s" if c != 1 else ""})</span></li>\n'
            for p, c in zip(packages, counts)
        ) + "</ul>"
    else:
        listing = '<p class="muted">No packages published yet.</p>'
    body = (
        "<h1>Simple Index</h1>\n"
        f'<p class="meta">{len(packages)} package{"s" if len(packages) != 1 else ""} · '
        f'{total_files} file{"s" if total_files != 1 else ""}</p>\n'
        f"{listing}"
    )
    return _page("Simple Index", body)


def _render_package_index(package_name: str, rows: list,
                          file_count: int, version_count: int) -> str:
    """PEP 503 包级索引。

    rows: (version, filename, sha256, size, mtime)——version/filename 均可被
    上传方控制，href 属性与文本节点统一 escape；锚点 href#sha256 语义与
    PEP 503 完全不变，pip 解析不受影响。
    """
    links = "".join(
        f'<li><a href="/packages/{escape(normalize(package_name))}/'
        f'{escape(filename)}#sha256={sha256}">{escape(filename)}</a>'
        f'<br/><span class="muted">版本 {escape(version)} · {size} · {mtime} UTC</span></li>\n'
        for version, filename, sha256, size, mtime in rows
    )
    body = (
        f"<h1>Links for {escape(package_name)}</h1>\n"
        f'<p class="meta">{file_count} file{"s" if file_count != 1 else ""} · '
        f'{version_count} version{"s" if version_count != 1 else ""}</p>\n'
        f'<ul class="pkg">\n{links}</ul>'
    )
    return _page(f"Links for {package_name}", body)


def _version_sort_key(v: str):
    # 混合 int/str 版本段此前会让 sorted() 抛 TypeError（文件名解析不出版本
    # 时得到 "-"，与 "1.0.0" 同页排序即 500）；打标签后任意两段均可比。
    return tuple((0, int(x)) if x.isdigit() else (1, x) for x in v.split("."))


@app.get("/", response_class=HTMLResponse)
def root_index(request: Request, _user: str = Depends(verify_auth)):
    """FEAT-12: 人类可读服务首页（HTML，需认证——与 S9 索引保护策略一致）。"""
    # D1-P2-4: 根/simple 索引此前裸用 PACKAGES_DIR.iterdir()——目录不可读/被删
    # 时迭代直接 OSError 500。改用已带 OSError 守卫且排序的 _all_package_dirs()
    # （B-4②起经 _scan_package_entries 的单次遍历间接使用，守卫语义不变）。
    entries = _scan_package_entries()
    pkgs = [e[0] for e in entries]
    total_files = sum(e[3] for e in entries)
    etag, last_modified = _root_state_from_entries(entries)
    return _conditional_html_response(
        request, etag, last_modified, _render_root_index(pkgs, total_files))


@app.get("/simple/", response_class=HTMLResponse)
def simple_index(request: Request, _user: str = Depends(verify_auth)):
    """PEP 503 root index (pip 消费入口)."""
    # D1-P2-4: 守卫语义见 root_index 注释。B-4②：listing/计数/ETag 合并为
    # 单次遍历（此前同一请求最多扫三遍盘），行为逐字节不变。
    entries = _scan_package_entries()
    pkgs = [e[0] for e in entries]
    counts = [e[3] for e in entries]
    etag, last_modified = _root_state_from_entries(entries)
    return _conditional_html_response(
        request, etag, last_modified, _render_simple_index(pkgs, counts, sum(counts)))


@app.get("/simple/{package_name}/", response_class=HTMLResponse)
def package_index(package_name: str, request: Request, _user: str = Depends(verify_auth)):
    """PEP 503 per-package index (pip 消费入口)."""
    # NETOPT-5⑥: 读取路径与上传侧（PKG-DIR-01）共用同一道包名安全闸。
    # Windows 主机上 ``Path("C:/base") / "C:foo"`` 会**丢弃左操作数**
    # （pathlib 语义），归一化后仍带盘符/分隔符的包名可让本端点落包根之外。
    # 不合法按 404 处理——对 pip 而言与「包不存在」不可区分，不泄露闸的存在。
    normalized = normalize(package_name)
    if not is_safe_package_name(normalized):
        raise HTTPException(status_code=404, detail="Package not found")
    d = PACKAGES_DIR / normalized
    if not d.exists():
        raise HTTPException(status_code=404, detail="Package not found")
    # N18: hashes come from upload-time sidecars (lazily backfilled for
    # legacy files); no whole-file reads into memory per request.
    files = [f for f in sorted(d.glob("*")) if f.is_file() and not is_meta_file(f.name)]
    by_version: dict = {}
    for f in files:
        by_version.setdefault(_version_from_filename(f.name), []).append(f)
    rows = []
    # R260 P2：body 的 stat 与 ETag 共用这一份快照；state 不再二次 glob。
    file_stats: list[os.stat_result] = []
    for version in sorted(by_version, key=_version_sort_key):
        for f in sorted(by_version[version], key=lambda x: x.name):
            # P3-2（2026-10-26 审计）：glob 到 stat/读 sidecar 之间制品可能被
            # 并发删除——f.stat()/open 的 OSError 此前会整页 500。守卫语义与
            # _artifact_files 一致：该文件按不存在处理（正在被删除的索引短暂
            # 少一行，好过 pip 拿到 500）。
            try:
                file_stat = f.stat()
                size = file_stat.st_size
                mtime = datetime.fromtimestamp(
                    file_stat.st_mtime, timezone.utc).strftime("%Y-%m-%d %H:%M")
                digest = artifact_sha256(f)
            except OSError:
                continue
            file_stats.append(file_stat)
            rows.append((
                version,
                f.name,
                digest,
                _human_size(size),
                mtime,
            ))
    etag, last_modified = _package_listing_state(
        d, files=files, stats=file_stats)
    return _conditional_html_response(
        request, etag, last_modified,
        _render_package_index(package_name, rows, len(files), len(by_version)))


_HANDLE_SIMPLE_PARAMS = ("send", "send_header_only", "send_pathsend")
_FILE_RESPONSE_INIT_KEYWORDS = ("path", "stat_result", "filename")


def _parameters_without_self(func):
    """``inspect.signature`` 参数列表，去掉惯例的 ``self``/``cls``。"""
    parameters = list(inspect.signature(func).parameters.values())
    if parameters and parameters[0].name in ("self", "cls"):
        return parameters[1:]
    return parameters


def _required_arguments(parameters):
    """没有默认值的必需参数（位置参数或 keyword-only 参数）。

    ``KEYWORD_ONLY`` 且无默认值同样必须计入：例如
    ``_handle_simple(..., *, audit)`` 或 ``_open_file(*, scope)`` 都会让
    现有三类调用点（三个位置实参 / 无参 async with）直接 ``TypeError``。
    """
    return [
        parameter for parameter in parameters
        if parameter.kind in (inspect.Parameter.POSITIONAL_ONLY,
                              inspect.Parameter.POSITIONAL_OR_KEYWORD,
                              inspect.Parameter.KEYWORD_ONLY)
        and parameter.default is inspect.Parameter.empty
    ]


def _is_async_generator_shape(member) -> bool:
    """``@asynccontextmanager`` 会把 async generator 包成普通函数。

    Starlette 1.10.0 的 ``FileResponse._open_file`` 正是这种形态：直接对
    包装函数调 ``inspect.isasyncgenfunction`` 得到 False，必须看
    ``__wrapped__`` 才能识别。
    """
    return inspect.isasyncgenfunction(member) or inspect.isasyncgenfunction(
        getattr(member, "__wrapped__", None))


def file_response_contract_problems(cls=FileResponse) -> list[str]:
    """R258：返回 ``_OpenFileResponse`` 依赖的 Starlette 契约漂移清单。

    纯函数：只读 ``cls`` 的属性与签名，返回问题描述（空列表 = 契约满足），
    不抛异常、不修改类。``assert_file_response_contract`` 负责把清单变成
    导入期 RuntimeError；测试可直接断言清单内容与点名项。

    签名口径以 ``starlette==1.10.0`` 实测为准：
    - ``FileResponse.__init__(self, path, ..., filename=None, stat_result=None, ...)``
      的 ``path``/``stat_result``/``filename`` 均可按关键字传入；
    - ``FileResponse._handle_simple(self, send, send_header_only, send_pathsend)``；
    - ``FileResponse._open_file`` 是 ``@asynccontextmanager`` 包装的 async
      generator（``__wrapped__`` 为 async generator function），且除 self 外
      不能有必需参数（含 keyword-only 参数）。
    """
    problems: list[str] = []

    open_file = getattr(cls, "_open_file", None)
    if open_file is None or not callable(open_file):
        problems.append("_open_file 缺失或不可调用")
    else:
        try:
            open_file_parameters = _parameters_without_self(open_file)
        except (TypeError, ValueError):
            problems.append(
                "_open_file 签名不可检视，无法确认 async context manager 形态")
        else:
            required = _required_arguments(open_file_parameters)
            if required:
                problems.append(
                    "_open_file 含必需参数 "
                    f"({', '.join(p.name for p in required)})；"
                    "应为无参 async context manager/async generator")
            if not _is_async_generator_shape(open_file):
                problems.append(
                    "_open_file 不是异步生成器形态（应为 "
                    "@asynccontextmanager async def ... yield 或 async generator function）")

    handle_simple = getattr(cls, "_handle_simple", None)
    if handle_simple is None or not callable(handle_simple):
        problems.append("_handle_simple 缺失或不可调用")
    else:
        try:
            handle_simple_parameters = _parameters_without_self(handle_simple)
        except (TypeError, ValueError):
            problems.append(
                "_handle_simple 签名不可检视，无法确认 "
                "(send, send_header_only, send_pathsend) 三个位置参数")
        else:
            positional = [
                parameter for parameter in handle_simple_parameters
                if parameter.kind in (inspect.Parameter.POSITIONAL_ONLY,
                                      inspect.Parameter.POSITIONAL_OR_KEYWORD)
            ]
            required = _required_arguments(handle_simple_parameters)
            extra_required = [
                p.name for p in required if p.name not in _HANDLE_SIMPLE_PARAMS
            ]
            if (tuple(p.name for p in positional[:3]) != _HANDLE_SIMPLE_PARAMS
                    or extra_required):
                problems.append(
                    "_handle_simple 参数应为 "
                    "(send, send_header_only, send_pathsend) 三个位置参数，"
                    f"实际为 {inspect.signature(handle_simple)}"
                    + (f"；存在额外必需参数 ({', '.join(extra_required)})"
                       if extra_required else ""))

    try:
        init_parameters = inspect.signature(cls.__init__).parameters
    except (TypeError, ValueError):
        problems.append(
            "__init__ 签名不可检视，无法确认 path/stat_result/filename 参数")
    else:
        for name in _FILE_RESPONSE_INIT_KEYWORDS:
            parameter = init_parameters.get(name)
            if parameter is None:
                problems.append(f"__init__ 缺少 {name} 参数")
            elif parameter.kind is inspect.Parameter.POSITIONAL_ONLY:
                problems.append(
                    f"__init__ 的 {name} 只能按位置传入（本实现按关键字调用）")
    return problems


def assert_file_response_contract(cls=FileResponse) -> None:
    """R257/R258：导入期校验 ``_OpenFileResponse`` 依赖的 Starlette 私有契约。

    ``_OpenFileResponse`` 覆盖了 ``FileResponse._open_file`` /
    ``_handle_simple``，并在构造时按关键字向基类传 ``path`` /
    ``stat_result`` / ``filename``；其中 ``_open_file`` / ``_handle_simple`` /
    ``stat_result`` 不是 Starlette 的公共 API。requirements.txt 虽精确 pin
    ``starlette==1.10.0``，但镜像替换或绕过
    requirements 的升级只会在请求期表现为 500（甚至只在并发删除/Range/HEAD
    等分支上出现）。这里在导入（uvicorn 启动即导入 main）时 fail-fast，把
    契约漂移挡在进程启动之前。

    只检查**基类**（默认 ``FileResponse``）。测试通过传入 fake 类制造结构红，
    不 monkeypatch 全局 Starlette 类，避免污染其它用例。
    """
    problems = file_response_contract_problems(cls)
    if problems:
        raise RuntimeError(
            "Starlette FileResponse 内部契约变更，需回归 registry 下载面或升级实现："
            f"{cls.__module__}.{cls.__qualname__} " + "；".join(problems)
            + "。requirements.txt 固定 starlette==1.10.0，请对照 "
              "apps/registry-pypi/main.py 的 _OpenFileResponse 覆盖点回归下载面。"
        )


class _OpenFileResponse(FileResponse):
    """FileResponse 读取**已打开**文件对象的单快照版本（R254）。

    背景：Starlette 1.10.0 的 ``FileResponse`` 只接受路径（responses.py:305
    的 ``path: str | os.PathLike``）。构造后若 ``stat_result`` 缺失，``__call__``
    会再次 ``os.stat(self.path)``（:353-358），``_open_file`` 又
    ``anyio.open_file(self.path)``（:417-424）；handler 里 ``f.stat()`` 成功
    后、响应真正 open 之前若制品被并发 delete，第二次 stat/open 会抛
    ``FileNotFoundError`` → Starlette 包成 ``RuntimeError`` → 500。实测
    ``FileResponse(open(...))`` 直接 ``TypeError``（expected str, bytes or
    os.PathLike object, not BufferedReader）。

    本类保留基类的 Range/ETag/Last-Modified/HEAD/Content-Disposition 逻辑：
    - 用调用方的 ``os.fstat`` 快照填 ``stat_result``，基类不再 stat 路径；
    - 覆盖 ``_open_file()``，只包装/消费已打开的 fd，绝不按路径重开；
    - 覆盖 ``_handle_simple()`` 强制关闭 path send——否则 ASGI 服务器若声明
      ``http.response.pathsend`` 扩展，基类会在发送时按 ``self.path`` 重新
      打开，快照失效；
    - ``__call__`` 的 finally 兜底关闭 fd（HEAD 或异常路径不会进入
      ``_open_file``）。
    """

    def __init__(self, file_obj, *, path, stat_result=None, filename=None,
                 **kwargs):
        self._file_obj = file_obj
        super().__init__(
            path=str(path),
            stat_result=(
                os.fstat(file_obj.fileno()) if stat_result is None else stat_result
            ),
            filename=filename,
            **kwargs,
        )

    @asynccontextmanager
    async def _open_file(self):
        file_obj = self._file_obj
        self._file_obj = None
        try:
            async_file = anyio.wrap_file(file_obj)
        except BaseException:
            file_obj.close()
            raise
        try:
            yield async_file
        finally:
            with anyio.CancelScope(shield=True):
                await async_file.aclose()

    async def _handle_simple(self, send, send_header_only, send_pathsend):
        # pathsend 会在发送阶段按 self.path 重新 open；必须走 fd 流式路径。
        await super()._handle_simple(send, send_header_only, False)

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            file_obj = self._file_obj
            self._file_obj = None
            if file_obj is not None:
                file_obj.close()


# R257：导入期 fail-fast。uvicorn 启动时先导入 main，契约漂移会在这里直接
# 让进程起不来；不能等到首个下载请求才暴露（镜像/绕过 requirements 的升级
# 不受 requirements pin 约束）。测试中导入 main 同样会执行本行。
assert_file_response_contract()


def _serve_download(package_name: str, filename: str, request: Request,
                    _user: str) -> Response:
    """GET/HEAD 共用的下载实现（鉴权已由路由依赖完成）。"""
    # S9: path-traversal guard — reject filenames that escape the package directory
    safe_name = normalize(package_name)
    # NETOPT-5⑥: 包目录名同样过 is_safe_package_name——文件名侧的目录分量
    # 下一行剥掉，但 `C:foo` 这类盘符名会在此处让 ``PACKAGES_DIR / safe_name``
    # 丢根（pathlib 语义），与上传侧同一威胁模型，同闸同语义（404）。
    if not is_safe_package_name(safe_name):
        # REG-AUDIT-1：失败路径此前直接 raise，一行审计都没有——对外是 404
        # （与读取路径同闸同语义），但对审计面而言「被审计的下载」只覆盖
        # 成功，正是目录穿越/元数据探测这类最有价值的请求不可归因。稳定码
        # 复用既有取值（与删除/上传面同一套），不新增枚举。
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="failure",
                     user=_user, package=safe_name,
                     reason="invalid_package_name")
        raise HTTPException(status_code=404, detail="File not found")
    safe_filename = Path(filename).name  # strip any directory components
    # R90-A1: 索引侧用 is_meta_file 过滤的元数据文件，下载侧此前没有任何闸——
    # .sha256 sidecar（只是哈希，危害低）与 **.upload 半成品**（别人正在上传的
    # 部分字节，可跨请求读走）都能整段下载。这里与索引同一判据；顺带用
    # _is_safe_artifact_filename 兜住 NUL 等会让 Path.exists() 抛 ValueError 的
    # 形态（否则是一个 500 而不是 404）。
    if is_meta_file(safe_filename) or not _is_safe_artifact_filename(safe_filename):
        # REG-AUDIT-1：.sha256 sidecar / 上传中 .upload 半成品的探测请求同属
        # 失败面（有人尝试读不该读的字节），按 invalid_filename 留痕。
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="failure",
                     user=_user, package=safe_name, filename=safe_filename,
                     reason="invalid_filename")
        raise HTTPException(status_code=404, detail="File not found")
    f = PACKAGES_DIR / safe_name / safe_filename
    # R254：单次 open 快照。此前是 f.stat() → FileResponse(path)：FileResponse
    # 在响应阶段会按路径二次 stat/open，两步之间被并发 delete 时 Starlette 抛
    # RuntimeError 逃逸成 500。现在只 open 一次，响应从同一 fd 读取——路径被
    # 删除后已打开的文件仍能完整读完（POSIX unlink 语义），stat→open 的 500
    # 窗口消失。O_NONBLOCK 只用于防止包目录里出现 FIFO 时 open 永久阻塞；
    # fstat 后立即按非普通文件拒绝（与旧 f.is_file() 同一语义）。
    try:
        fd = os.open(f, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0))
    except (OSError, ValueError):
        # REG-AUDIT-1：并发删除 / 存储异常导致的 404 也必须留痕，否则
        # 「下载失败」在审计面与「没人下载过」无法区分。
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="failure",
                     user=_user, package=safe_name, filename=safe_filename,
                     reason="not_found")
        raise HTTPException(status_code=404, detail="File not found")
    try:
        stat_result = os.fstat(fd)
    except OSError:
        os.close(fd)
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="failure",
                     user=_user, package=safe_name, filename=safe_filename,
                     reason="not_found")
        raise HTTPException(status_code=404, detail="File not found")
    if not stat.S_ISREG(stat_result.st_mode):
        # REG-AUDIT-1：open 成功但不是普通文件（目录/设备/FIFO 等）——与
        # 「不存在」同一对外语义（404），审计侧同样按 not_found 记。
        # 必须在 fdopen 之前判：fd 指向目录时 os.fdopen 会抛
        # IsADirectoryError（fdopen 不在上面的 fstat 守卫里，会变成 500）。
        os.close(fd)
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="failure",
                     user=_user, package=safe_name, filename=safe_filename,
                     reason="not_found")
        raise HTTPException(status_code=404, detail="File not found")
    try:
        file_obj = os.fdopen(fd, "rb")
    except BaseException:
        os.close(fd)
        raise
    size = stat_result.st_size
    # P2-2（2026-10-26 审计）：下载是私有制品外泄的主路径，直连 8003 时
    # admin-api 完全看不见——响应前落 best-effort 审计（谁、取了哪个包的
    # 哪个文件、多大）。下载是高频面：_audit_event 内部 try/except 兜底，
    # 审计写入失败绝不影响下载本身；行开销 = 一行 JSON 到 stderr，内网低频
    # 可接受。若未来需要压量，降级形态是「只记失败 + 成功按请求采样」（登记，
    # 不做——审计的第一性质是「不能丢」）。
    #
    # HEAD 不落 success：它只取元数据、不传输制品字节，把 HEAD 记成下载会让
    # 下载量/次数虚增；失败路径（404 等）仍按上面既有稳定码留痕。
    if request.method != "HEAD":
        _audit_event(request, action=AUDIT_ACTION_DOWNLOAD, result="success",
                     user=_user, package=safe_name, filename=safe_filename,
                     size=size)
    try:
        return _OpenFileResponse(
            file_obj, path=f, filename=safe_filename,
            stat_result=stat_result)
    except BaseException:
        file_obj.close()
        raise


# GET/HEAD 共用 _serve_download：鉴权、路径闸、404 语义完全一致；HEAD 的 body
# 由 FileResponse 的 send_header_only 分支保证为空。成功下载审计只记 GET——
# HEAD 是探测/元数据请求，不传输制品字节，记成功会让「下载次数」虚增。
@app.get("/packages/{package_name}/{filename}")
def download_package(package_name: str, filename: str, request: Request,
                     _user: str = Depends(verify_auth)) -> Response:
    return _serve_download(package_name, filename, request, _user)


@app.head("/packages/{package_name}/{filename}")
def download_package_head(package_name: str, filename: str, request: Request,
                          _user: str = Depends(verify_auth)) -> Response:
    """HEAD：同 GET 的鉴权/404/响应头语义，无 body；不落下载成功审计。"""
    return _serve_download(package_name, filename, request, _user)


@app.delete("/admin/packages/{package_name}")
def delete_package(package_name: str, request: Request,
                   _user: str = Depends(verify_auth)):
    """B-4①: 制品生命周期管理面（最小面：**整包删除**）。

    此前制品只进不出——无任何删除端点，pypi_data 卷无界增长，且误传的
    恶意/错误包没有任何运维出口（只能进容器手动 rm，绕过索引一致性）。
    本端点删整个包目录（制品 + .sha256 sidecar + 残留 .upload 临时文件）。

    取舍：按版本删除刻意不做——PEP 440 版本解析、wheel/sdist 混合命名是
    又一层契约面，最小可信面是「整包删除 + 重新上传」（409 闸允许同 sha
    幂等重传）。认证复用 verify_auth——本服务只有一套 Basic 凭据
    （REGISTRY_USER/PASS），具备上传权即具备删除权，与上传面同一信任级。

    P2-1（2026-10-26 审计）：删除链此前零审计——admin-api 无 pypi 删除代理，
    直连删除在两层都不落痕。这里复用上传审计面新增 registry.pypi.delete，
    成功/失败都记：user / package（归一化）/ 制品数 / 字节数 / ip；失败用
    稳定码（invalid_package_name / not_found / storage_error）。

    返回：204（删除成功，无响应体）/ 404（包不存在或包名不合法——与读取
    路径同闸同语义，不泄露闸的存在）。
    """
    normalized = normalize(package_name)
    # NETOPT-5⑥ 同款读取路径闸：归一化后仍带盘符/分隔符的名字按 404 处理。
    if not is_safe_package_name(normalized):
        _audit_event(request, action=AUDIT_ACTION_DELETE, result="failure",
                     user=_user, package=normalized,
                     reason="invalid_package_name")
        raise HTTPException(status_code=404, detail="Package not found")
    d = PACKAGES_DIR / normalized
    if not d.exists() or not d.is_dir():
        _audit_event(request, action=AUDIT_ACTION_DELETE, result="failure",
                     user=_user, package=normalized, reason="not_found")
        raise HTTPException(status_code=404, detail="Package not found")
    # rmtree 的范围有界：包目录内只可能是上传流程落盘的制品/sidecar/临时
    # 文件（PKG-DIR-01 保证目录名是包根下的单分量，N14 保证文件名无目录
    # 分量，os.link 只在包目录内建链）。
    # P2-1：审计字段在删除前统计（制品数/字节），OSError 守卫——「记账」
    # 失败按 None/0 处理，绝不能反过来挡住「删除」。
    artifacts = _artifact_files(d)
    total_bytes = 0
    for f in artifacts:
        try:
            total_bytes += f.stat().st_size
        except OSError:
            pass
    # R247: 删除换代同样要持锁——否则 rmtree 能切进 artifact_sha256 的
    # 「CAS 复核通过 → sidecar 落位」窗口，把旧代哈希写进新代 sidecar。
    # 整包删除按路径排序（_artifact_files 已 sorted）拿齐包内每个制品的
    # per-artifact 锁，锁序固定，避免两个并发 delete 互相持锁等待。
    # 锁文件在包根、不在被删目录内，rmtree 不会让锁 inode 漂移。
    with ExitStack() as locks:
        for f in artifacts:
            locks.enter_context(_sidecar_lock(sidecar_path(f)))
        try:
            shutil.rmtree(d)
        except FileNotFoundError:
            # P3-2：并发删除竞态——exists 预检后另一请求已整包删完。目录确已
            # 不存在 → 与上方 404 预检同语义（幂等 404）；目录仍在 → 属部分删除
            # （rmtree 中途子项消失/并发上传重建了目录），按 storage_error 落 500。
            if d.exists():
                _audit_event(request, action=AUDIT_ACTION_DELETE, result="failure",
                             user=_user, package=normalized,
                             artifact_count=len(artifacts), size=total_bytes,
                             reason="storage_error")
                raise
            _audit_event(request, action=AUDIT_ACTION_DELETE, result="failure",
                         user=_user, package=normalized, reason="not_found")
            raise HTTPException(status_code=404, detail="Package not found")
        except OSError:
            # 非预期存储故障（权限/EBUSY……）：落 storage_error 审计后原样抛给
            # 框架（对外 500，不额外泄露内部路径）——与上传面 storage_error 同形。
            _audit_event(request, action=AUDIT_ACTION_DELETE, result="failure",
                         user=_user, package=normalized,
                         artifact_count=len(artifacts), size=total_bytes,
                         reason="storage_error")
            raise
    _audit_event(request, action=AUDIT_ACTION_DELETE, result="success",
                 user=_user, package=normalized, artifact_count=len(artifacts),
                 size=total_bytes)
    return Response(status_code=204)


@app.post("/")
async def upload_package(
    request: Request,
    content: UploadFile = File(...),
    # P3-5：name/version 不用 Form(...) 必填——缺失/空值在框架层是 422 文案，
    # 收敛不进稳定码体系。默认空串 + handler 内非空闸 → 统一 400。
    name: str = Form(""),
    version: str = Form(""),
    _user: str = Depends(verify_auth),
):
    """Canonical upload endpoint — the twine/pip wire contract.

    twine posts a multipart form to the index root, so ``POST /`` is the only
    path a stock client can reach. E-39: this is the single implementation;
    ``POST /upload`` is a thin deprecated alias over it (see below), not a
    second code path — auth, format whitelist, 50 MB cap, sha256 sidecar and
    the 409 no-overwrite guard are shared verbatim.

    R90-A1：本函数只承载 FastAPI 的线上契约（路由 + 表单解析），校验、落盘与
    审计全在 _store_upload——alias 必须走同一份实现，否则审计会漏或重复。
    """
    return await _store_upload(request, _user, content, name, version)


@app.post("/upload")
async def upload_package_alt(
    request: Request,
    content: UploadFile = File(...),
    # P3-5：name/version 不用 Form(...) 必填——缺失/空值在框架层是 422 文案，
    # 收敛不进稳定码体系。默认空串 + handler 内非空闸 → 统一 400。
    name: str = Form(""),
    version: str = Form(""),
    _user: str = Depends(verify_auth),
):
    """Deprecated alias of ``POST /`` (E-39).

    Kept for one release so existing admin-api proxy routes / scripts that
    target ``/upload`` keep working; it delegates to :func:`_store_upload`
    with no semantic difference. New integrations must use ``POST /``
    (twine-compatible). Removal is a breaking change for those callers and
    therefore belongs to a documented release, not this cleanup.
    """
    return await _store_upload(request, _user, content, name, version)


def _rollback_identity(s: os.stat_result) -> tuple[int, int, int, int]:
    """回滚用的发布指纹：``(dev, ino, size, mtime_ns)``——**rename 稳定、换代必变**。

    这里的快照来自 tmp 文件的 ``fstat``，随后 ``os.replace(tmp, dest)`` 才让它
    成为 dest。rename 保留 inode 与 mtime，但**会更新 ctime**，所以不能用
    ``_identity``（ctime 版）。只比 ``(dev, ino)`` 在 inode 号被复用的文件系统
    （ext4/overlayfs 的 unlink+同名重建）上会把「并发重传的新制品」误判成
    「自己刚发布的那个」，从而删掉对方已成功的上传（R260 要消除的形态）。
    补 size 与 mtime_ns：新上传的字节数与写入时刻几乎必然不同。
    """
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns)


def _rollback_published_artifact(
        dest: Path, published_stat: os.stat_result) -> None:
    """P2-4 恢复路径：sidecar 落位失败时撤下刚发布的制品（best-effort）。

    R260：不能按路径盲删。并发 delete 可能已把本上传的包目录清掉，随后
    另一上传以同名重建并成功发布——此时 ``dest`` 是**新上传的制品**，盲删
    会把对方已返回 200 的成果静默回滚（只留下它的 sidecar 孤儿）。调用方
    传入发布时 ``tmp`` 的 fstat 快照；只有 dest 仍指向同一 inode 才 unlink。

    R261（反证/说明）：``published_stat`` 曾带 ``= None`` 默认值，任何未来
    新调用方漏传即静默退回「按路径盲删」——正是 R260 要消除的并发误删风险。
    改为必填后漏传直接 ``TypeError``，不可能无声退化；两个现有调用点
    （sidecar link 失败 / os.replace 失败分支）均已显式传入 fstat 快照。
    显式传 ``None`` 仍是盲删路径（测试有反证），但不再是「漏传即中招」。

    unlink 不占用新数据块，ENOSPC 场景下几乎必然成功；若它也失败（极少），
    残留的制品没有 sidecar——下载/索引侧 artifact_sha256 的懒回填会在下次
    访问时补上哈希，一致性最终收敛。完整恢复路径见 README「故障恢复」。
    """
    if published_stat is not None:
        try:
            current = dest.stat()
        except OSError:
            return
        if _rollback_identity(current) != _rollback_identity(published_stat):
            logger.warning(
                "skip artifact rollback: destination was replaced by a "
                "concurrent upload")
            return
    try:
        dest.unlink(missing_ok=True)
    except OSError:
        logger.error(
            "rollback after sidecar write failure failed too; artifact may "
            "remain without its sha256 sidecar (lazy backfill will recover)")


async def _store_upload(
    request: Request,
    user: str,
    content: UploadFile,
    name: str,
    version: str,
):
    """上传的唯一实现：名版闸 → 文件名闸 → 包名闸 → 临时文件 → 原子落盘 → sidecar → 审计。"""
    raw_filename = content.filename or ""
    # P3-1：上传路由节流清扫 .upload 残留（与启动清扫共享判据，每小时至多
    # 实扫一次盘，常态 O(1)）。
    _maybe_sweep_stale_uploads()

    def reject(status: int, detail: str, reason: str, **extra) -> None:
        """拒绝 = 落一条 failure 审计 + 抛稳定 HTTP 错误码。

        reason 是稳定码（不随文案变），审计消费方按它聚合；detail 是回给客户端
        的文案。两者都不含内部绝对路径或异常文本。
        """
        audit_upload(request, user=user, result="failure", package=name,
                     version=version, filename=raw_filename, reason=reason,
                     **extra)
        raise HTTPException(status_code=status, detail=detail)

    # P3-5（2026-10-26 审计）：直连面补 name/version 显式校验——非空 + 长度
    # 上限 128/64 字节（与 admin-api 代理的 A7 闸同值，registry.controller.ts
    # uploadPypiPackage；按字节限对代理白名单里的 ASCII 名字数值一致，且额外
    # 保证 normalize 后的目录名到不了 NAME_MAX——此前超长名由 mkdir 的
    # ENAMETOOLONG 逃逸成 500，空版本则静默收进审计行）。
    if not name or len(name.encode("utf-8", "replace")) > 128:
        reject(400, ("Invalid package name: must be non-empty and at most "
                     "128 bytes"), "invalid_package_name")
    if not version or len(version.encode("utf-8", "replace")) > 64:
        reject(400, ("Invalid package version: must be non-empty and at most "
                     "64 bytes"), "invalid_version")
    # R90-A1: 文件名闸必须在**落盘之前**——包括 mkstemp 的 prefix。此前客户端
    # 可控的 300 字节名字会让 mkstemp 抛 OSError(ENAMETOOLONG) 逃逸成 500；
    # NUL/换行/Windows 非法字符同理，`?` `#` `%` 则在 Linux 上落盘后破坏索引页
    # 的 href（`#` 能把 #sha256= 片段截断或重定向）。
    filename, filename_error = sanitize_artifact_filename(raw_filename)
    if filename_error:
        reject(400, filename_error, "invalid_filename")
    if not _ALLOWED_SUFFIX_RE.search(filename):
        reject(400, "Invalid package format. Only .whl, .tar.gz, .zip are allowed",
               "invalid_format")
    # PKG-DIR-01: 文件名侧的目录分量/非法字符上面已拒；包目录名同样必须先判
    # 安全再交给 pkg_dir——否则绝对路径/盘符名会让 PACKAGES_DIR / name 丢弃
    # 包根（pathlib 语义），制品落到包根之外。
    normalized = normalize(name)
    if not is_safe_package_name(normalized):
        reject(400, "Invalid package name: must be a single relative name "
                    "(no leading '/', drive letter or path separator)",
               "invalid_package_name")
    # P3-8（2026-10-26 审计）：wheel 的 dist 段（文件名首段）与表单 name 理论
    # 上应一致。评估后选「warning 审计字段」而非 400：pip 按归一化名在
    # /simple/<name>/ 里匹配、再按锚点文件名解析，dist 段不一致的 wheel 仍能
    # 被显式安装（受 pip 侧匹配限制），400 会破坏既有发布流；这里只留痕供
    # 聚合告警。wheel dist 段的转义（PEP 427 把 [-_.] 连跑折叠成 _）被
    # normalize 一并折叠，两侧同函数比较。
    warning = None
    if filename.endswith(".whl"):
        dist_segment = filename[:-4].split("-", 1)[0]
        if normalize(dist_segment) != normalized:
            warning = "wheel_dist_name_mismatch"
    # R90-A1: 记下包目录是不是本次新建的——失败清理只删自己新建的空目录
    # （见函数末尾 finally），已发布的包一律不动。
    # R260: created_dir 判定、pkg_dir 与两个 mkstemp 必须在同一临界区：
    # 旧实现里并发上传 B 可能刚通过「目录已存在」预检、尚未创建临时文件，
    # 上传 A 的失败 finally 就把空目录 rmdir——B 的 mkstemp ENOENT -> 500。
    created_dir = False
    d = PACKAGES_DIR / normalized
    dest = d / filename

    # N21 + memory control: stream the upload to a unique temp file in the
    # package directory while computing sha256 in the same 1 MiB-chunk pass,
    # so peak memory stays O(chunk) instead of O(wheel size). The hash is
    # computed once and reused for both the duplicate check and the sidecar.
    #
    # P2-4（2026-10-26 审计）：sidecar 与制品同一 CAS 风格——sidecar 的 tmp
    # 文件也放包目录（/data 卷内，同文件系统 os.link 才可行；/tmp 是 tmpfs，
    # 跨设备 link 必失败）。写入顺序保证「500 ⇒ 未发布」：
    #   ① 两个 tmp 先建（含 sidecar tmp，ENOSPC 在此暴露，制品尚未 link；
    #      建临时文件纳入下方 try 的审计面——此前 mkstemp 失败是无审计的 500）；
    #   ② 流式写制品 tmp + 算 sha；
    #   ③ os.link 制品（CAS：409/幂等分支不变）；
    #   ④ os.link sidecar 到位；失败则**回滚 unlink 制品**再抛——回滚窗口内
    #      已开始的下载可能短暂 404，可接受（恢复路径见 README「故障恢复」）。
    total = 0
    sha = None
    tmp: Path | None = None
    sidecar_tmp: Path | None = None
    published_fd: int | None = None
    published_stat: os.stat_result | None = None
    try:
        # R260: 目录判定+创建+两个 mkstemp 是同一「建目录事务」。与 finally
        # 的 rmdir 同一把锁互斥，才能保证另一并发上传要么看到已存在目录，
        # 要么在自己的临界区里重建（不会拿到一个刚被 rmdir 的路径）。
        with _upload_setup_lock:
            created_dir = not d.is_dir()
            d = pkg_dir(name)
            dest = d / filename
            # 先建 sidecar tmp 并立即关 fd（mkstemp 失败时不留任何打开的句柄）；
            # 制品 tmp 的 fd 随后由 os.fdopen 接管。两个 tmp 的创建都在审计面内。
            sc_fd, sc_tmp_name = tempfile.mkstemp(
                dir=d, prefix=filename + SIDECAR_SUFFIX + ".",
                suffix=UPLOAD_SUFFIX)
            os.close(sc_fd)
            sidecar_tmp = Path(sc_tmp_name)
            _register_active_upload(sidecar_tmp)
            fd, tmp_name = tempfile.mkstemp(
                dir=d, prefix=filename + ".", suffix=UPLOAD_SUFFIX)
            tmp = Path(tmp_name)
            _register_active_upload(tmp)
        h = hashlib.sha256()
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = await content.read(HASH_CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                # S10: enforce the cap mid-stream — reject() raises before
                # os.link so the destination is never created; the finally
                # below removes the partial .upload temp file.
                if total > MAX_UPLOAD_BYTES:
                    reject(413, (f"Package too large: exceeds the "
                                 f"{MAX_UPLOAD_BYTES} byte upload limit"),
                           "too_large", size=total)
                h.update(chunk)
                out.write(chunk)
        sha = h.hexdigest()

        # P2-4 ①：先把 sidecar 内容写进 tmp——ENOSPC 在此暴露，此时制品尚未
        # link，「500 ⇒ 未发布」的保证成立（旧实现是制品 link 之后再
        # write_text，磁盘写满时得到「500 但制品已发布」的语义劈叉）。
        sidecar_tmp.write_text(sha)

        # R260: 留一个只读 fd 钉住本次发布的 inode 身份。回滚只能在 dest
        # 仍是这个 inode 时执行；fd 同时防止 inode 在回滚前被系统复用。
        published_fd = os.open(tmp, os.O_RDONLY)
        published_stat = os.fstat(published_fd)

        # N30 (R8): atomic check-and-set via os.link replaces the old
        # dest.exists() pre-check + os.replace, which raced: two concurrent
        # uploads (multi-worker/multi-process deployments) could both pass
        # the pre-check and the later os.replace silently clobbered the
        # earlier artifact — the N21 409 guard only covered sequential
        # re-uploads. os.link creates the destination atomically and raises
        # FileExistsError if it already exists, so exactly one writer wins;
        # the loser compares hashes: same sha256 -> idempotent 200, different
        # -> 409. (POSIX hard link; tmp lives in the same directory, hence
        # the same filesystem. Deployment target is Linux — Windows clients
        # without hard-link support are not a concern here.)
        # R247: 换代三段（制品 CAS link → sidecar 落位 → 失败回滚）与
        # artifact_sha256 自愈、delete_package 共用同一把 per-artifact 锁，
        # 覆盖「CAS/复核通过 → sidecar 真正落位」之间的换代窗口。临界区内
        # 没有 await（body 已在锁外流式读完），不会阻塞事件循环；同 sha 重传
        # 的 artifact_sha256 由 _sidecar_lock 的同线程重入承接，不会自锁。
        with _sidecar_lock(sidecar_path(dest)):
            try:
                try:
                    os.link(tmp, dest)
                except FileExistsError:
                    existing = artifact_sha256(dest)
                    if existing == sha:
                        # Idempotent re-upload (twine retry / CI double-run): same
                        # bytes -> 200, original artifact untouched.
                        audit_upload(request, user=user, result="success", package=name,
                                     version=version, filename=filename, size=total,
                                     sha256=sha, unchanged=True, warning=warning)
                        return {"message": f"Uploaded {filename} (unchanged)",
                                "package": name, "version": version, "unchanged": True}
                    reject(409, (f"Artifact {filename} already exists with a different "
                                 f"sha256 ({existing} != {sha}); overwriting published "
                                 f"packages is not allowed"),
                           "conflict", size=total, sha256=sha)

                try:
                    os.link(sidecar_tmp, sidecar_path(dest))
                except FileExistsError:
                    # 制品是本次 CAS 新建的：同名 sidecar 只可能是旧失败轮残留或懒
                    # 回填的过期内容——os.replace 原子矫正（sidecar 是派生数据，制品
                    # 才是权威；replace 是 rename，不新增数据块，无 ENOSPC 面）。
                    try:
                        os.replace(sidecar_tmp, sidecar_path(dest))
                    except OSError:
                        # R253：rename 同样会失败（EACCES/EROFS/EIO/挂载点消失）。
                        # 此前这个异常从 except 分支里直接逃到外层：制品**已发布**却返回
                        # 500，且残留的旧 sidecar 会被索引当成新制品的哈希——`_HEX64`
                        # 合法就永不重算（artifact_sha256 只对缺失/非法内容做懒回填），
                        # 于是 pip 对该制品永远 hash mismatch。与 sidecar link 失败同一
                        # 恢复路径：撤下制品再抛，保住「500 ⇒ 未发布」（README P2-4）。
                        _rollback_published_artifact(dest, published_stat)
                        raise
                except OSError:
                    # ENOSPC/权限等：撤下刚发布的制品再抛——保证「500 必然未发布」。
                    _rollback_published_artifact(dest, published_stat)
                    raise
            finally:
                # R247: 临时文件清理必须在锁**释放前**完成。否则排在锁上的
                # delete 一拿到锁就 rmtree 包目录，会与本清理的 unlink 竞争
                # （rmtree 枚举到已被删的条目 → FileNotFoundError → 500）。
                # 外层 finally 的同款清理是幂等的，重复调用无副作用。
                if tmp is not None:
                    _unregister_active_upload(tmp)
                    tmp.unlink(missing_ok=True)
                if sidecar_tmp is not None:
                    _unregister_active_upload(sidecar_tmp)
                    sidecar_tmp.unlink(missing_ok=True)
    except HTTPException:
        raise  # reject() 已落过 failure 审计，不重复记
    except Exception as exc:
        # 非预期故障（磁盘满、权限、链接失败……）：也留痕，原因码不含异常文本；
        # 异常原样抛给框架（对外仍是 500，但不额外泄露内部路径）。
        audit_upload(request, user=user, result="failure", package=name,
                     version=version, filename=filename, size=total,
                     reason="storage_error")
        logger.error("upload failed while storing artifact (%s)", type(exc).__name__)
        raise
    finally:
        if published_fd is not None:
            try:
                os.close(published_fd)
            except OSError:
                pass
        if tmp is not None:
            _unregister_active_upload(tmp)
            tmp.unlink(missing_ok=True)  # no-op after a successful os.link
        if sidecar_tmp is not None:
            _unregister_active_upload(sidecar_tmp)
            sidecar_tmp.unlink(missing_ok=True)  # P2-4: sidecar tmp 同样清理
        # R90-A1: 失败路径不留「幻影包」——pkg_dir 在流式累计闸之前就 mkdir，
        # 413/异常之后空目录会永久留在盘上并出现在根索引与包索引里（脏数据，
        # 同时也是「某个包名被尝试过」的枚举面）。只删本次新建且仍为空的目录：
        # rmdir 对非空目录抛 OSError（已发布的包自然保住），并发第二发的临时
        # 文件也让 rmdir 失败——两者都按「不删」处理。
        # R260: rmdir 与建目录事务互斥；否则会删掉另一上传「已通过存在性
        # 预检、但还没有创建临时文件」的空目录。
        if created_dir:
            with _upload_setup_lock:
                try:
                    os.rmdir(d)
                except OSError:
                    pass

    audit_upload(request, user=user, result="success", package=name,
                 version=version, filename=filename, size=total, sha256=sha,
                 warning=warning)
    return {"message": f"Uploaded {filename}", "package": name, "version": version}


@app.on_event("startup")
def _startup_sweep_stale_uploads() -> None:
    """P3-1：进程启动时清一次 .upload 残留（uvicorn lifespan 触发；测试里
    不经 with TestClient 不跑 lifespan，清扫判据由 _sweep_stale_uploads 的
    单测直接钉住）。"""
    try:
        removed = _sweep_stale_uploads()
    except Exception:  # pragma: no cover - 清扫绝不阻塞启动
        logger.exception("startup .upload sweep failed")
        return
    if removed:
        logger.info("startup sweep removed %d stale .upload temp file(s)",
                    removed)
