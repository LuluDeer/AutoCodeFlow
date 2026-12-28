# packages/docs-site — AutoCodeFlow SDK 文档站

> **受众**：维护或本地预览 SDK 文档站的开发者。
> **状态**：稳定 · **最后更新**：2026-12-26
> 只想使用 SDK？直接打开[在线文档站](https://luludeer.github.io/AutoCodeFlow/)或[本地快速开始](getting-started.md)，无需安装 VitePress。

文档站有独立的依赖锁文件和[私有包清单](package.json)。站点包不发布到 npm，也不进入平台运行时产物。它的版本号**不是 SDK 版本**。

## 托管与发布

文档站部署在 **GitHub Pages**（项目页），由 `.github/workflows/docs-site-deploy.yml` 负责自动构建与发布：

- **访问地址与 `base` 路径**：项目页位于 `https://<owner>.github.io/AutoCodeFlow/`，因此 `packages/docs-site/.vitepress/config.mts` 中配置了 `base: '/AutoCodeFlow/'`。导航与侧栏配置使用站点根相对路径（如 `/sdk-node`），Markdown 页面内互链使用同目录相对路径（如 `sdk-node`），构建时均自动拼接 `base`。
- **触发方式**：仅在推送至 `main` 分支或手动触发 `workflow_dispatch` 时部署 Pages；PR 与其他分支的推送由 `.github/workflows/ci.yml` 中的 `docs-site-build` 任务执行同步校验与构建验证。
- **最小权限拆分**：部署工作流分为 `build`（`contents: read`）与 `deploy`（`pages: write`、`id-token: write`、`actions: read`）两个阶段。

## 页面与源头文档映射

文档站是仓库源头文档的导航化镜像视图，**修改内容时请优先更新源头文档，再同步至本站**：

| 页面 | 内容来源 |
|------|----------|
| `index.md` | 站点首页与快捷入口 |
| `getting-started.md` | 提炼自 `docs/sdk-guide.md` 与双语言 SDK README |
| `sdk-node.md` | 同步自 `packages/autocodeflow-node-sdk/README.md` 与 Node.js SDK 源码 |
| `sdk-python.md` | 同步自 `packages/autoflow-sdk/README.md` 与 Python SDK 源码 |
| `capability-matrix.md` | 同步自 `docs/sdk-guide.md` 中的 21 项能力矩阵与差异说明 |
| `examples.md` | 聚合 `examples/` 下的 8 组官方示例说明与仓库跳转链接 |
| `contract.md` | 同步自 `packages/contract-fixtures/README.md` 与 `CallbackItemDto` 字段定义 |
| `release.md` | 同步自 `docs/sdk-guide.md` 的版本发布流程说明 |
| `tutorials.md` / `tutorial-01..05` | 镜像自 `docs/tutorials/index.md` 及对应生产实战教程 |

页面中展示的 SDK 版本与 CLI、MCP Server 同步，参见[版本矩阵](release.md)。[发布配置](../../release-please-config.json)只更新指定页面上带 `x-release-please-version` 的行；编辑时保留这些标记，不要在其他页面手抄版本号。

## 本地开发与构建

从仓库根目录开始，使用与 Pages 工作流相同的 Node.js 24。只检查文档同步时无需安装站点依赖，直接运行下节的根目录命令即可。

```bash
cd packages/docs-site
npm ci             # 使用本站的独立锁文件
npm test           # 运行同步校验器自检与主校验（与 CI 一致）
npm run dev        # 按终端输出的地址浏览；按 Ctrl+C 停止后再构建
npm run build      # 构建静态产物至 .vitepress/dist/（不入库）
npm run preview    # 本地预览构建产物
```

VitePress 配置了 `ignoreDeadLinks: false`，构建过程会自动校验站内链接，存在死链时构建即失败。

## 与源头文档的同步校验

为防止镜像页面与仓库源头文档或源码常量发生漂移，`packages/docs-site/scripts/sync-check.mjs`（零外部依赖的 Node.js 脚本）会在构建与部署前自动校验以下 9 个维度：

| 校验维度 | 对账对象 |
|----------|----------|
| lockstep 版本号 | 四包 manifest 与 Python `__version__` ↔ 站点各页版本声明与 `x-release-please-version` 标记行 |
| 截断常量 | 双 SDK 源码的 `ERROR_MESSAGE_MAX_LENGTH` / `LOGS_MAX_LENGTH` ↔ 站点截断上限说明 |
| `failureReason` 枚举 | `admin-api` 枚举（15 类全集）↔ Python SDK 白名单（12 类可上报子集）↔ `packages/executor-protocol/protocol.json` |
| `CallbackItemDto` 字段 | `admin-api` 回调 DTO 源码 ↔ `contract.md` 字段表 |
| 环境变量注入表 | `docs/sdk-guide.md` ↔ `getting-started.md` 的环境变量清单 |
| 能力矩阵行数 | `docs/sdk-guide.md` ↔ `capability-matrix.md` 逐行比对，并核对首页与本说明中的 `21 项` 表述 |
| 契约面表述 | `packages/contract-fixtures/README.md` 与 `contract.json` ↔ `contract.md` |
| 教程索引条目 | `docs/tutorials/index.md` ↔ `packages/docs-site/.vitepress/config.mts` 中的教程侧栏条目 |
| 源码真值反查 | 以 `pyproject.toml` 的 `requires-python`、Node SDK 默认重试配置与本地 `failureReason` 校验实现反查站点口径 |

发现漂移时脚本退出码为 1 并输出差异清单，按清单人工同步即可（不自动覆盖，避免破坏站点专属导航与链接格式）。在仓库根目录可直接运行：

```bash
npm run check:docs-site-sync
# 或分别运行：
node packages/docs-site/scripts/sync-check.selftest.mjs
node packages/docs-site/scripts/sync-check.mjs
```
