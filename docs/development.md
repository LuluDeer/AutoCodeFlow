# 开发指南

> **受众**：在本地开发、调试或向仓库提交代码的贡献者 · **状态**：稳定 · **最后核对**：2026-11-22

## 环境要求

| 工具 | 版本要求 | 安装说明 |
|------|----------|----------|
| Node.js | 24.x（`engines: {"node":">=24"}`，CI 全量 24） | https://nodejs.org 或 nvm（`nvm install 24`） |
| npm | 11.x（`packageManager: npm@11.19.0`，随 Node 24 自带） | 随 Node.js 安装 |
| Python | 3.11+ | https://python.org 或 pyenv |
| Docker | 24.0+ | https://docs.docker.com/get-docker/ |
| Docker Compose | 2.20+ | 随 Docker Desktop 附带 |

> **包管理器是 npm，不是 pnpm**：仓库根 `package.json` 声明 `packageManager: npm@11.19.0`，
> 没有 `pnpm-lock.yaml` / `pnpm-workspace.yaml`，`scripts/check-no-hoisting.mjs`（ARCH-28b）
> 会在出现 workspace 发现清单时判红。不要 `npm install -g pnpm`，也不要在根目录 `pnpm install`。
>
> **根目录不承载任何依赖**：根 `package.json` 的 `dependencies` / `devDependencies` 都是空的
> （刻意不启用 npm/yarn workspace 提升，ARCH-20）。在根目录装依赖等于什么都没装，
> 依赖必须按各子项目分别安装（见下一步）。

## 本地启动步骤

### 1. 克隆仓库并安装依赖

```bash
git clone https://github.com/LuluDeer/AutoCodeFlow.git
cd AutoCodeFlow

# 注意：根目录没有依赖可装（见「环境要求」），不要在这里 npm install / pnpm install。
# 8 个 npm 子项目各自自持 package-lock.json（no-hoisting 安装模型），逐个装：
for d in apps/admin-api apps/admin-web apps/executor-node apps/executor-desktop \
         packages/acf-cli packages/mcp-server packages/autocodeflow-node-sdk packages/docs-site; do
  (cd "$d" && npm ci)
done

# Python 执行器（uv 优先，回退 venv + pip；与 Makefile 的 install 目标一致）
cd apps/executor-python && ([ -d .venv ] || uv venv .venv) && uv pip install -r requirements.txt && cd ../..
```

> `make install` 只覆盖 **apps/admin-api、apps/admin-web、apps/executor-node** 与
> Python 执行器四者，**不含** `apps/executor-desktop` 与 `packages/*` 五个包——
> 需要跑桌面端或客户端包测试时，仍要按上面的循环补装。

### 2. 配置本地环境变量

```bash
cp .env.example .env
cp apps/admin-api/.env.example apps/admin-api/.env
# 按需修改各 .env 文件中的配置
```

### 3. 启动依赖服务（数据库、Redis）

```bash
# 仅启动基础设施服务，不启动应用
docker compose up -d postgres redis
```

### 4. 执行数据库迁移

```bash
cd apps/admin-api
npm run migration:run
cd ../..
```

> **顺序硬约束**：迁移必须先于新服务代码启动。凡「加列即写」迁移（如 0206
> `agent_sessions.reviewKey`、0207 `sops.convertKey`），新服务 INSERT 会显式带新列；
> 先起服务后跑迁移 ⇒ 窗口内写入撞 `42703 undefined column`（列尚未创建）。列可空
> 只解决存量行回填，**不豁免**此顺序。

### 5. 启动各服务（各开一个终端）

```bash
# 终端 1：Admin API
cd apps/admin-api && npm run start:dev

# 终端 2：Admin Web
cd apps/admin-web && npm run dev

# 终端 3：Python 执行器
cd apps/executor-python && pip install -r requirements.txt && python main.py

# 终端 4：Node.js 执行器
cd apps/executor-node && npm install && npm run dev

# 终端 5：桌面执行器（可选）
cd apps/executor-desktop && npm install && npm run build:executor && npm run dev
```

## 各服务端口说明

| 服务 | 端口 | 说明 |
|------|------|------|
| admin-api | 3105 | NestJS REST API，含 Swagger 文档 |
| admin-web | 80 (prod) / 5176 (dev) | React 管理后台 |
| executor-python | 8001 | FastAPI Python 执行器 |
| executor-node | 8002 | Express Node.js 执行器 |
| executor-desktop | 由用户配置 | Electron 桌面执行器 |
| PostgreSQL | 5432 | 主数据库 |
| Redis | 6379 | 缓存与消息队列 |

## 数据库迁移命令

```bash
# 进入 admin-api 目录
cd apps/admin-api

# 运行所有待执行迁移
npm run migration:run

# 生成新迁移文件（根据 Entity 变化自动生成）
npm run migration:generate -- src/migrations/YourMigrationName

# 回滚最后一次迁移
npm run migration:revert

# 查看迁移状态
npm run migration:show
```

迁移文件位于 `apps/admin-api/src/migrations/`，采用时间戳前缀命名，例如 `1717473142678-InitialSchema.ts`。

## 测试命令

> 根级统一入口（`npm run test:unit` / `typecheck:all` 等，ARCH-20）见根 `package.json`；
> monorepo 依赖安装形态与 workspace/turbo 二期评估（ARCH-28）见
> [docs/arch-28-workspace-evaluation.md](archive/reports/arch-28-workspace-evaluation.md)。

```bash
# Admin API 单元测试
cd apps/admin-api
npm run test

# Admin API 单元测试（watch 模式）
npm run test:watch

# Admin API 覆盖率报告
npm run test:cov

# Admin API 端到端测试
npm run test:e2e

# Python 执行器测试
cd apps/executor-python
pytest

# Node.js 执行器测试
cd apps/executor-node
npm test

# 桌面执行器测试（该包**没有** `test` 脚本：主进程自测与渲染层自测是两条链）
cd apps/executor-desktop
npm run test:main      # 主进程 selftest 套件（含 agent-host e2e）
npm run test:renderer  # 渲染层自测

# SDK 测试
cd packages/autoflow-sdk && pytest
cd packages/autocodeflow-node-sdk && npm test
```

## 扩展组件开发

### 桌面执行器 (executor-desktop)

基于 Electron + React 构建的桌面应用，将 Node.js 执行器打包为桌面常驻程序。

```bash
cd apps/executor-desktop
npm install

# 首次开发需先打包 executor-node
npm run build:executor

# 启动开发模式（Electron + Vite HMR）
npm run dev

# 构建全平台安装包
npm run dist        # 全平台
npm run dist:win    # Windows .exe
npm run dist:mac    # macOS .dmg
npm run dist:linux  # Linux .AppImage
```

目录结构：

```text
src/
├── main/               # Electron 主进程
│   ├── index.ts             # 应用生命周期管理
│   ├── tray.ts              # 系统托盘图标与菜单
│   ├── executor-process.ts  # 子进程管理（启动/停止/日志）
│   ├── heartbeat.ts         # HTTP 心跳检测
│   ├── config-store.ts      # 配置持久化（electron-store）
│   ├── ipc-handlers.ts      # IPC 通道注册
│   ├── window-manager.ts    # 窗口管理
│   └── autolaunch.ts        # 开机自启
├── preload/            # contextBridge 安全桥接
├── renderer/           # React UI
│   ├── pages/Wizard.tsx      # 首次配置向导
│   ├── pages/StatusWindow.tsx # 状态/日志主窗口
│   └── pages/ConfigPage.tsx   # 配置编辑页
└── resources/
    └── executor-node/   # ncc 打包后的 executor-node 单文件
```

详见 [executor-desktop/README.md](../apps/executor-desktop/README.md)

### Packages 开发

#### CLI 工具 (acf-cli)

```bash
cd packages/acf-cli
npm install
npm run build
npm link                   # 全局安装到本地

# 使用
acf login --url http://localhost:3105 --user admin
acf task list
acf task trigger <taskId>
```

#### MCP Server

```bash
cd packages/mcp-server
npm install
npm run build

# 在 Claude Desktop config 中配置
# 详见 packages/mcp-server/README.md
```

#### Python SDK (autoflow-sdk)

```bash
cd packages/autoflow-sdk
pip install -e ".[dev]"
pytest
```

#### Node.js SDK (autocodeflow-node-sdk)

```bash
cd packages/autocodeflow-node-sdk
npm install
npm test
npm run build
```

### 任务 runtime 注册表（ARCH-25）

runtime 的能力描述（glue 语言、依赖安装器、entrypoint 扩展名、承载执行器等）
由单一事实源 `apps/admin-api/src/modules/runtime/` 提供，内置 `python` /
`node` / `shell` 三项，`RuntimeModule` 为 `@Global`（任意模块可直接注入）：

```ts
import { TaskRuntimeRegistry } from "../runtime/task-runtime-registry.service";

constructor(private readonly runtimes: TaskRuntimeRegistry) {}

const shell = this.runtimes.get(TaskRuntime.SHELL); // → TaskRuntimeDefinition | null
const all = this.runtimes.list();                   // → 副本快照
```

注册一个自定义 runtime（示例：deno，仅演示协议，未内置进生产）：

```ts
this.runtimes.register({
  runtime: "deno" as TaskRuntime,
  label: "Deno",
  glueLanguage: "node",
  dependencyInstaller: "none",
  defaultEntrypointExtension: "ts",
  defaultRuntimeVersion: null,
  executorKind: "any",
  description: "示例 runtime：演示第三方 runtime 的注册协议。",
});
// 同名已存在时需显式声明覆盖，否则抛错（防插件静默改写内置语义）：
this.runtimes.register(definition, { override: true });
```

纪律（本阶段红线）：

- 注册表是**描述层**：未知 runtime `get()` 返回 `null`（fail-open），任何消费方
  都不得因注册表缺项而拒绝既有任务——避免把描述层变成新的准入闸门。
- `TaskRuntime` 枚举与 DTO `@IsEnum` 校验**保持不变**，因此零迁移、零 openapi
  变更；新增枚举值必须同步注册（spec 用「枚举值 ↔ 注册表键」一致性断言守住）。
- executor 侧（executor-node/python）本阶段零触碰：runtime 的实际执行语义仍由
  各执行器分支实现，注册表只描述能力。

## 代码规范

### 配置读取规约（ARCH-27，apps/admin-api）

**痛点**：env 直读散布曾导致死配置（W-22：`@Throttle` 装饰器在模块求值期读
`process.env.LOGIN_THROTTLE_LIMIT`，早于 ConfigModule 载入 `.env`，配置静默失效）。

**规则**（ESLint `no-restricted-properties` 已封禁 `process.env` 直读，违规即 lint 失败）：

1. **新增配置必须先注册**：`apps/admin-api/src/app.module.ts` 的
   ConfigModule `validationSchema`（Joi）声明变量与默认值 →
   `src/config/configuration.ts` 映射为配置对象 → 消费方注入 `ConfigService`
   以 `configService.get("section.key")` 读取。
2. **直读豁免清单**（维护位置：`apps/admin-api/eslint.config.js` 里
   `no-restricted-properties` 的豁免段；该文件用 flat config（ESLint 9+），
   没有 `.eslintrc.js` / `overrides` 这个旧形态。每处必须带理由注释）：
   - `src/config/configuration.ts` —— 唯一合法的 env → 配置映射层；
   - `src/config/env.ts`（`getEnvVar()`）—— 模块求值期（装饰器参数、模块级
     常量）或无 DI 环境（如 TypeORM CLI）的唯一收口 util，调用点必须注释
     W-22 前科与豁免理由；
   - `**/*.spec.ts`、`test/**` —— 测试 fixture 需直接操纵 env。
3. **回归守卫**：`src/__tests__/main-env-preload.spec.ts` 钉住
   main.ts 在 import app.module 前预载 `.env` + 动态 import 的顺序 ——
   求值期读取依赖该顺序，请勿"整理"回静态 import。
4. 完整规约原文见 `src/config/configuration.ts` 头部注释。

### TypeScript / JavaScript

- 使用 ESLint + Prettier 进行代码检查和格式化
- 提交前自动运行 lint：`npm run lint`
- 格式化代码：`npm run format`
- 遵循 NestJS 官方最佳实践，模块化组织代码
- 所有公共 API 方法须添加 JSDoc 注释

### Python

- 使用 `black` 格式化代码：`black .`
- 使用 `flake8` 进行代码检查：`flake8 .`
- 类型注解：所有函数签名必须包含类型注解
- 遵循 PEP 8 规范

### Git 提交规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范：

```text
feat: 新增功能
fix: 修复 Bug
docs: 文档变更
refactor: 代码重构（不影响功能）
test: 新增或修改测试
chore: 构建流程或辅助工具变更
```

示例：
```text
feat: 新增任务批量执行接口
fix: 修复执行器心跳超时导致的误下线问题
docs: 更新 SDK 使用示例
```

### 分支策略

- `main`：稳定发布分支，合并进入 `main` 会触发 `release-please` 生成/更新 Release PR（以及文档站部署与 README 切片同步）
- `develop`：日常集成分支，功能与修复 PR 默认面向 `develop`（与 [CONTRIBUTING.md](../CONTRIBUTING.md) 对齐），确认稳定后再合入 `main` 发版
- `feat/xxx`：功能开发分支
- `fix/xxx`：Bug 修复分支
- `chore/xxx`：治理、构建或文档维护分支

## PR 前检查清单（DOC-01）

提交 PR 时 `.github/PULL_REQUEST_TEMPLATE.md` 会自带「API 变更？」检查项，
发起 PR 前先逐项自查（模板不适用的小节勾「否」保留，不要删除）：

1. **新增/修改端点** → 同一 PR 内更新 `docs/api-reference.md`（列明方法 + 路径与
   请求/响应契约），不留「文档后补」——历轮多次出现端点已合入、文档滞后数轮的补漏。
2. **Breaking 变更**（删字段/改语义/改状态码/收紧鉴权）→ 列明影响面，四个客户端包
   （`acf-cli` / `mcp-server` / `autocodeflow-node-sdk` / `autoflow-sdk`）是否需要
   同批适配；鉴权类收紧参考「前后端同批发布」先例（W2 RBAC）。
3. **新增环境变量** → 三处同批登记：`configuration.ts`（+ app.module Joi 校验）、
   `.env.example`、`docs/` 对应环境变量表——规约详见上文「配置读取规约（ARCH-27）」。
4. **新增数据库迁移** → 时间戳先在 `docs/PLAN-CLAIMS.md`「迁移时间戳分配表」登记
   （分配规则=在盘最大时间戳 +1，先登记再建文件），CI `check-migrations` job 会拦截
   撞号与漏登（scripts/check-migrations.mjs，可本地预跑；判据自检用 `--selftest`）。
5. **平台影响** → `executor-node` 源码改动必须与重打的 `bundle` 同 commit 提交；
   涉及执行器/调度行为变更对照 `docs/VERIFY-MATRIX.md` 补真机验证项。

## 版本与发布流程·CHANGELOG 自动化（DOC-05）

发版手工链路（三包 version 同批 bump → 手写 CHANGELOG → 打 tag）自本轮起由
[release-please](https://github.com/googleapis/release-please) 自动化。**选型裁定
（vs changesets）**：

1. 本仓 commit 纪律是中文 conventional commits（见上文「Git 提交规范」）——
   release-please 对 conventional commits 原生解析、零迁移成本；changesets
   需要 PR 手写 `.changeset/*.md` 增量文件，与既有纪律并行多一套仪式。
2. 四包走 **lockstep 单版本线**（`@autocodeflow/sdk` / `autocodeflow-mcp-server` /
   `@autocodeflow/cli` / `autoflow-sdk`，`release.yml` 的 version-guard 强制
   多处 version 一致），不需要 changesets 的按包独立版本管理。
3. release-please 对 node（package.json）+ python（pyproject.toml）混合仓原生
   支持；changesets 只管 npm 包。

### 接入形态（2026-10 根治后的「最小正确」）

| 文件 | 作用 |
|------|------|
| `.github/workflows/release-please.yml` | push 到 `main` 时汇总 conventional commits：有可发布变更 → 创建/更新 **Release PR**（bump 版本 + 生成/追加根级 `CHANGELOG.md`）；Release PR 合并 → 打 tag `vX.Y.Z` + 创建 GitHub Release |
| `release-please-config.json` | **单一 root 条目（`.`）**承担整条平台版本线（当前 2.x）+ `extra-files` **广播**到全部版本承载文件；`include-component-in-tag: false` 使 tag 为裸 `vX.Y.Z` |
| `release-please-manifest.json` | 记录基线：`"."`（平台线）+ 四个 py-libs 各自版本 |
| `version.txt` | root 条目的 `version-file`（`release-type: simple` 的事实源） |

**版本号只有一个来源**：root 条目算出新版本后，由 `extra-files` 写入根 `package.json`
与 `package-lock.json`（**两个** version 槽位各一条 jsonpath）、三个 npm 包的
`package.json`、它们的 `package-lock.json`（同样两个槽位）、
`pyproject.toml`、py SDK `__init__.py`、docs-site 五页与 `docs/sdk-guide.md`。
因此包之间**结构上不可能**出现版本漂移，不再需要任何人工补齐。

> 根 `package.json` 的版本曾长期停在 `1.11.0`（不在广播面、永远不会被 bump）；2026-11-02
> 已把它与根 `package-lock.json` 一并纳入 `extra-files` 并归位到 `2.0.0`。

> **为什么不再是「每包一个条目 + `linked-versions`」**（2026-10 实测三条硬事实，
> 详见 `.github/workflows/release-please.yml` 头部注释与 `scripts/check-release-config.mjs`）：
> ① `linked-versions` 只能写在 `plugins` 数组里，写顶层会被**静默丢弃**；
> ② 即便写对位置，`include-component-in-tag: false` 会让
> `getComponent()` 恒返回 `''`，`preconfigure()` 匹配零组员 → 版本统一**永不执行**，
> 而打开该开关 tag 又变成 `pkg-vX.Y.Z`，与 `v*` 触发器不再匹配（⇒ 裸 tag 与
> `linked-versions` 在本仓**不可兼得**，上游 issue #1750 至今未修）；
> ③ 每包 component 都是 `''` 时 `getPathsByComponent()` 把全部包塌缩成同一个键，
> 基线永远解析不到。

### 与 release.yml 的衔接（release.yml 本体零改动）

```text
push main ──→ release-please.yml：开/更新 Release PR（version bump + 根 CHANGELOG.md）
Release PR 合并 ──→ release-please 自动打 tag v(X.Y.Z)
tag v* push ──→ 既有 release.yml：version-guard → environment 审批闸 → npm (3 包) + PyPI (OIDC) 发布 → demote-sdk-release
```

即 release-please 产出的 tag **恰好触发**既有 tag 触发的 `release.yml`——发布管道、
审批闸、幂等语义全部复用既有实现（见 `docs/sdk-guide.md`「版本与发布流程」）。
根级 `CHANGELOG.md` 与四个 lockstep 包（`@autocodeflow/sdk`、`@autocodeflow/cli`、
`autocodeflow-mcp-server`、`autoflow-sdk`）均由单一 root 条目（`.`）统一广播更新，
无需人工同步版本或手写根级 CHANGELOG；配置一致性由 `npm run check:release-config` 在 CI 守护。

### v1.2.0 遗留排查：tag 需人工推的根因与修复（2026-09-13）

- **现象回顾**：v1.1.1 与 v1.2.0 的 Release PR 合并后 release-please 均不自动
  打 tag（v1.2.0 run `34705535091` abort「untagged, merged release PRs
  outstanding」），两次都以人工重推 tag 收尾。
- **根因（第十五轮遗留建议的定位结论）**：release-please-action@v4 把命令
  拆为 `release-pr`（默认）与 `github-release` 两个命令——本 workflow 只配了
  默认 step，**从未运行 github-release**，因此永远无人创建 tag。此前假设的
  「merge commit 形态导致 merged-PR 检测失败」是次级因素，不是根因。
- **修复**：release-please.yml 补第二个 step（`command: github-release`，同
  PAT/config/manifest）。Release PR 合并（其 merge commit 即一次 push main）
  触发 workflow → github-release step 打 tag `v*` → PAT 解决 tag 级联 →
  release.yml 全链自动。v1.3.0 发布时按此验证；若 abort 复现，备选方案为
  Release PR 改用 squash 合并。
- **GITHUB_TOKEN 的 tag 不级联（2026-09-11 v1.1.1 实测确认，原假设已证伪）**：
  GitHub 会抑制所有由 `GITHUB_TOKEN` 产生的事件（含 `on: push: tags`）以防递归，
  故 release-please（默认 GITHUB_TOKEN）打出的 tag **不会触发** `release.yml`——实测
  表现为「tag 已生成、Release 流水线零 run」。**必须**配置仓库 secret
  `RELEASE_PLEASE_TOKEN`（fine-grained PAT：Contents read/write + Pull requests
  read/write）后级联才成立；未配置时的恢复路径是人工重推同名 tag（内容不变且
  尚未发布任何产物时安全），详见 `docs/sdk-guide.md`「版本与发布流程」。
- **lockstep 不再需要人工兜底（2026-10 根治）**：此前靠 `linked-versions` 插件
  联动，但该插件在本仓**结构性失效**（写顶层被静默丢弃；写进 `plugins` 后又被
  `include-component-in-tag: false` 导致的 `getComponent() === ''` 挡在
  `preconfigure()` 之外，组员匹配为 0）。现改为**单一 root 条目 + `extra-files`
  广播**：版本号只有一个来源，所有包清单与文档在同一次 Release PR 内被写入，
  不存在「某个包被跳过」的路径。历史欠账（7cedb109 / b4cf9be6 / b913726f 等
  多次人工补齐）由此终结。

## 项目结构

```text
AutoCodeFlow/
├── apps/
│   ├── admin-api/             # NestJS 后端 API（22 模块 / 146 迁移）
│   │   └── src/
│   │       ├── modules/       # 业务模块（auth/task/scheduler/executor/application/sop/agent/...）
│   │       ├── common/        # 公共工具、守卫、过滤器、拦截器、DTO
│   │       ├── config/        # 配置管理（ARCH-27）
│   │       └── migrations/    # 数据库迁移文件
│   ├── admin-web/             # React 19 管理前端（Vite 8 / Ant Design 6）
│   ├── executor-python/       # Python 执行器 (FastAPI, :8001)
│   ├── executor-node/         # Node.js 执行器 (Express, :8002)
│   ├── executor-desktop/      # Electron 桌面执行器（独立版本线 desktop-v*）
│   ├── registry-npm/          # 私有 npm 注册中心 (Verdaccio, :4873)
│   └── registry-pypi/         # 私有 PyPI 注册中心 (FastAPI, :8003)
├── packages/
│   ├── acf-cli/               # 命令行工具（@autocodeflow/cli，bin: acf）
│   ├── mcp-server/            # MCP Server（autocodeflow-mcp-server，56 工具）
│   ├── autoflow-sdk/          # Python 任务 SDK（PyPI: autoflow-sdk）
│   ├── autocodeflow-node-sdk/ # Node.js 完整 SDK（@autocodeflow/sdk）
│   ├── autocodeflow-ai/       # AI 分析引擎（Python，仓内）
│   ├── autocodeflow-db/       # 数据库连接工具（Python，仓内）
│   ├── autocodeflow-http/     # HTTP 客户端（Python，仓内）
│   ├── autocodeflow-notify/   # 通知发送工具（Python，仓内）
│   ├── executor-protocol/     # 跨端执行器协议与网络策略契约（protocol.json）
│   ├── contract-fixtures/     # 跨端响应信封与失败分类契约夹具（contract.json）
│   └── docs-site/             # VitePress SDK 文档站（GitHub Pages）
├── examples/
│   ├── daily-report/          # 每日报表导出场景示例
│   ├── intranet-inspection/   # 内网巡检场景示例
│   ├── desktop-data-entry/    # 桌面数据填报场景示例
│   ├── desktop-automation/    # 桌面自动化（RPA）示例
│   ├── callback-report/       # Python 回调上报示例
│   ├── callback-report-node/  # Node.js 回调上报示例
│   ├── private-registry-deps/      # Python 私服依赖示例
│   └── private-registry-deps-node/ # Node.js 私服依赖示例
├── deploy/                    # 隧道/反代与本地部署配置（frp/gost/local）
├── design-system/             # 设计系统与品牌视觉源资产
├── infra/                     # nginx 与本地基础设施 compose
├── scripts/                   # 部署、demo、守卫与自测脚本
├── docs/                      # 项目文档与 Atlas 图谱
├── docker-compose.yml         # 容器编排配置
├── .env.example               # 环境变量模板
└── Makefile                   # 常用命令快捷方式
```
