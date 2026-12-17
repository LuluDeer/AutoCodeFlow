# AutoCodeFlow 私有 npm 仓库（Verdaccio）

> **受众**：配置与运维私有 npm 仓库的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> 基于官方 `verdaccio/verdaccio:5.31.1` 镜像的私有 npm 仓库配置（`AGPL-3.0-only`，无自建业务代码），用于托管 `@autoflow/*` 内部包并缓存公共 npmjs 依赖。

## 部署与核心配置

服务已集成至仓库根 `docker-compose.yml`（服务名 `registry-npm`，监听端口 `4873`），`executor-node` 的 `NPM_REGISTRY_URL` 默认指向 `http://registry-npm:4873`。

```bash
# 启动全栈或单独启动 registry-npm
docker compose up -d
docker compose up -d registry-npm

# 健康检查（期望返回 200 与 {}）
curl http://localhost:4873/-/ping
```

配置文件 `apps/registry-npm/config.yaml` 以只读单文件挂载入容器，核心参数如下：

| 配置项 | 值 | 说明 |
| --- | --- | --- |
| 镜像版本 | `verdaccio/verdaccio:5.31.1` | 固定镜像版本与 digest，升级须显式变更 |
| `packages.'@autoflow/*'` | `access/publish/unpublish = $authenticated` | 内部私有包仅认证用户可读写，不回源 npmjs |
| `packages.'**'` | `access/publish/unpublish = $authenticated`，`proxy: npmjs` | 禁止匿名读写，认证后透明代理并缓存上游 npmjs |
| `auth.htpasswd.file` | `/verdaccio/storage/htpasswd` | 落盘于持久卷 `npm_data`，容器重建不丢凭证 |
| `auth.htpasswd.max_users` | `-1` | 禁止自助注册，账号由运维离线写入 `htpasswd` |
| `max_body_size` | `100mb` | 单包上传体积上限 |
| `web.enabled` | `true` | 纯内网可设为 `false` 关闭 Web UI（不影响 npm 协议） |
| 端口与网络 | 容器 `0.0.0.0:4873`，宿主默认 `127.0.0.1:4873:4873` | 仅接入内部网络，不对外网直接暴露 |

## 权限矩阵

| 主体 | 操作 | 预期 | 配置依据 |
| --- | --- | --- | --- |
| Anonymous | ping / healthcheck | ✅ Allowed | `/-/ping` 供容器健康检查使用，不暴露包元信息 |
| Anonymous | package metadata / tarball download | ❌ Denied | `packages.'**'.access = $authenticated` |
| Anonymous | publish / unpublish | ❌ Denied | `packages.'**'.publish/unpublish = $authenticated` |
| Anonymous | self-registration (`PUT /-/user/org.couchdb.user:*`) | ❌ Denied | `auth.htpasswd.max_users: -1`，由运维离线管理账号 |
| Authenticated user | package metadata / tarball download | ✅ Allowed | `@autoflow/*` 与 `**` 均要求 `$authenticated` |
| Authenticated user | publish / unpublish | ✅ Allowed | 认证后可发布与撤销内部包 |
| Public npm fallback | cache missing public package | ✅ Authenticated only | `packages.'**'.proxy = npmjs`，回源前仍校验认证 |

> 说明：Verdaccio 5.x 下匿名访问 `GET /-/v1/search` 或 `GET /-/all` 会按权限过滤后返回空集（不回源公共数据、不泄露私有包名）；未授权包名请求返回 401、非法路径名返回 400。容器以只读根文件系统、丢弃全部 Linux capabilities 与 `umask 077` 加固运行。

## 运维与日常使用

### 离线新增用户

自助注册关闭后，请在宿主机生成 bcrypt `htpasswd` 记录并追加至 `npm_data` 持久卷（无需重启容器）：

```bash
# 查询持久卷挂载路径
docker volume inspect <project>_npm_data

# 生成 bcrypt 账号行并追加至 htpasswd
docker run --rm httpd:alpine htpasswd -Bbn <user> '<pass>' >> <volume>/htpasswd
```

### 登录、安装与发布

```bash
# 使用已有账号登录换取 token（写入 ~/.npmrc）
npm login --registry http://<host>:4873/

# 项目级 .npmrc：仅内部 scope 走私服，其余走官方源
@autoflow:registry=http://<host>:4873/

# 发布与校验内部包
cd packages/<pkg>
npm publish --registry http://<host>:4873/
npm view @autoflow/<pkg> --registry http://<host>:4873/
```

`executor-node` 配置 `NPM_REGISTRY_URL` 后，会在任务依赖安装阶段注入临时 `.npmrc` 指向本仓库。

## 校验与故障排查

```bash
# 静态配置与权限基线校验（仓库根目录执行）
npm run test:registry-npm
```

- `/-/ping` 无响应：运行 `docker compose logs registry-npm`，排查 `config.yaml` 语法或 `4873` 端口冲突。
- 发布返回 401/403：确认用户已离线写入持久卷 `htpasswd`，且 `.npmrc` 中的 registry URL（含协议与末尾斜杠）与 `--registry` 完全一致。

## 相关文档

- [Node.js 执行器（executor-node）](../executor-node/README.md)
- [私有仓库依赖教程](../../docs/tutorials/02-private-registry-deps.md)
- [部署指南](../../docs/deployment.md)
