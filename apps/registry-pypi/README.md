# AutoCodeFlow 私有 PyPI Registry

> **受众**：开发、调试或运维私有 PyPI 仓库的工程师。
> **状态**：稳定 · **最后核对**：2026-12-28
> 自研轻量 PEP 503 兼容私有 PyPI 服务（`AutoFlow PyPI Registry 1.0.0`，基于 FastAPI + Python 3.12，非 `pypiserver`，`AGPL-3.0-only`），供执行器安装私有 Python 依赖包。

## 核心能力与架构

- **协议兼容**：完整提供 PEP 503 `/simple/` 根索引与包级索引（带 `#sha256=` 校验片段）、twine/pip 包上传（`POST /` 与 `POST /upload`）、包下载（`GET` / `HEAD /packages/{package_name}/{filename}`）与管理删除（`DELETE /admin/packages/{package_name}`）。
- **fail-closed 认证**：启动时强制校验 `REGISTRY_PASS` 非空、不在弱口令黑名单（内置默认 `autoflow123`、曾发布样例 `admin`/`change_me`、`changeme`/`password` 等常见占位，以及「与用户名相同」「弱词仅加数字后缀」等组合）且凭据仅含 ASCII 字符，否则拒绝启动；`ALLOW_DEFAULT_CREDS=1` 仅本地调试放行空密码/内置默认对，不能绕过弱口令黑名单。
- **防覆盖与幂等上传**：相同包名和版本号重复上传时，字节完全一致返回幂等 `200`，内容不同返回 `409 Conflict` 拒绝覆盖已发布制品。
- **体积与防爆破防护**：上传入口在读入请求体前预检 `Content-Length`（缺失返回 `411`，超过 `50 MiB` 限制返回 `413`）；同一对端 IP 连续认证失败 5 次后触发指数退避（返回 `429` 与 `Retry-After`，上限 `300s`）。
- **原子落盘与审计日志**：制品与其 `.sha256` sidecar 均采用同目录临时文件 + 原子硬链到位，sidecar 落盘失败自动回滚制品；上传、下载、删除与认证事件均输出单行 JSON 审计日志（`registry.pypi.upload` / `.download` / `.delete` / `.auth`）。
- **与控制面的关系**：服务默认监听 `8003`（容器编排中仅映射至宿主回环地址）；`admin-api` 经 `/api/registry/` 代理上传与管理请求，`admin-web` 不直连本服务。

## 快速开始

前置要求：Python 3.12（开发兼容 Python `>= 3.10`）。

```bash
cd apps/registry-pypi
pip install -r requirements.txt

# 推荐方式：显式设置强口令启动（默认监听 8003）
REGISTRY_USER=autoflow REGISTRY_PASS=<your-strong-secret> \
  uvicorn main:app --host 127.0.0.1 --port 8003

# 仅本地调试：显式放行默认/空凭据
ALLOW_DEFAULT_CREDS=1 uvicorn main:app --host 127.0.0.1 --port 8003
```

上传与安装示例：

```bash
# 使用 twine 上传 wheel / sdist
twine upload --repository-url http://localhost:8003/ -u autoflow -p '<your-strong-secret>' dist/*

# 手动一次性安装（注意：执行器侧 PYPI_REGISTRY_URL 严禁内嵌凭据）
pip install --index-url http://autoflow:<your-strong-secret>@localhost:8003/simple/ <your-package>
```

## HTTP 路由

| 路由 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 公开 | 服务健康检查 |
| `GET /` · `GET /simple/` · `GET /simple/{package_name}/` | Basic | PEP 503 HTML 简单索引（支持 ETag / 条件请求） |
| `GET` / `HEAD /packages/{package_name}/{filename}` | Basic | 制品下载与元信息探测 |
| `POST /` · `POST /upload` | Basic | twine / pip 兼容上传（单包上限 `50 MiB`，同版本异字节返回 `409`） |
| `DELETE /admin/packages/{package_name}` | Basic | 删除指定包目录及全部制品 |

## 常用环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `REGISTRY_USER` | `autoflow` | Basic 认证用户名（仅 ASCII） |
| `REGISTRY_PASS` | 空 | Basic 认证密码（仅 ASCII）；为空、内置默认弱口令或命中弱口令黑名单时拒绝启动 |
| `ALLOW_DEFAULT_CREDS` | 空 | 设为 `1` 仅允许空密码/内置默认对 `autoflow`/`autoflow123` 启动（**仅限本地调试**；不能绕过弱口令黑名单） |
| `PACKAGES_DIR` | `./packages` | 制品与 `.sha256` sidecar 存储目录 |
| `REGISTRY_CORS_ORIGINS` | 空 | 允许的 CORS 来源白名单（逗号分隔）；留空不挂载 CORS 中间件 |

## 故障恢复与维护

- **sidecar 异常或旧代残留**：索引访问时会自动检测非法或滞后的 `.sha256` sidecar 并在校验 `(dev, ino)` 快照一致后自愈重写；制品被就地篡改不会触发自愈，由 `pip` 的哈希校验暴露。
- **残余临时上传文件**：服务启动及上传路径会自动清理超过 24 小时的 `.upload` 残留临时文件。
- **磁盘写满恢复**：清理存储卷空间后重新上传即可，原子落盘与 `409` 防覆盖语义保证不会产生半成品包。
- **多副本 NFS 共享卷锁预检**：多副本共用 `PACKAGES_DIR` 上线前，务必在仓库根目录运行 `npm run preflight:registry-lock-nfs`（脚本 `scripts/registry-lock-nfs-preflight.mjs`），依次核验同卷锚 inode、NFS 版本 / locking / `actimeo` 挂载项、跨副本 `flock` 活性、原子文件操作可见性与代际开关状态（任一失败或跳过均返回非零 NO-GO）：

```bash
# 仓库根目录执行：自检判据本身（离线）
npm run preflight:registry-lock-nfs -- --selftest

# Staging / 多副本环境预检（指向共享 NFS 挂载目录与对端副本）
PACKAGES_DIR=/data/packages npm run preflight:registry-lock-nfs -- --check --peer-host <peer-host>
```

## 测试与校验

```bash
cd apps/registry-pypi
pip install -r requirements-dev.txt
python3 -m pytest -q
```

也可在仓库根目录运行 `npm run test:pypi`。

## 相关文档

- [Python 执行器（executor-python）](../executor-python/README.md)
- [私有仓库依赖教程](../../docs/tutorials/02-private-registry-deps.md)
- [部署指南](../../docs/deployment.md)
