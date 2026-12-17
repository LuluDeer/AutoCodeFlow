# AutoCodeFlow Admin API

> **受众**：开发、调试或部署控制面后端的工程师。
> **状态**：稳定 · **最后核对**：2026-12-17
> AutoCodeFlow 控制面后端（`AGPL-3.0-only`），承担任务调度、执行状态机、SOP 与 Agent 协作、数字员工与显式编排、权限治理与全量审计。

## 技术栈与定位

- **运行时与框架**：Node.js `>= 24` + NestJS 12 + TypeORM 1.1 + PostgreSQL 16 + BullMQ 6 / Redis 7
- **默认端口与路由前缀**：HTTP 监听 `3105`，所有业务路由挂载于全局 `/api` 前缀下；非 `production` 环境自动开放 Swagger UI（`/api/docs`）
- **配置约束**：新增环境变量须在 `src/app.module.ts` 的 Joi `validationSchema` 中注册，并在 `src/config/configuration.ts` 中完成映射，业务代码统一经 `ConfigService` 读取

## 模块结构

`src/app.module.ts` 共注册 **39 个模块**，覆盖四大能力域：

- **自动化调度与执行**：任务与模板（`task`、`task-template`）、Cron / 固定间隔 / Webhook / DAG 调度（`scheduler`、`leader-gate`）、运行时与执行器注册/升级包（`runtime`、`executor`、`executor-package`）、应用与互斥组及部署审批（`application`）、产物存储（`artifacts`）、私有仓库代理（`registry`）、出站事件订阅（`event-subscriptions`）、领域事件（`domain-event`）、告警通知与用户通知（`notification`、`user-notification`）
- **安全与治理**：认证、TOTP 与 OIDC SSO（`auth`）、用户与 RBAC（`users`）、作用域 API Key（`api-keys`）、项目隔离（`project`）、全量审计日志（`audit`）、系统配置与凭据加密（`config`）、出站私网预检（`private-network-preflight`）、健康探针、指标与链路追踪（`health`、`metrics`、`tracing`）
- **SOP 与 Agent 协作**：SOP 起草/版本/指派/澄清（`sop`）、Agent 会话/审批/免审授权与多模态中继（`agent`）、会话归档（`session-archive`）、AI 诊断（`ai`）、工作台（`workbench`）、IM 身份映射（`im-identity`）
- **数字员工与显式编排**：能力注册与用量统计（`capability`、`capability-activation`）、数字员工版本/授权/分身/主脑裁决/业务对象与工作项/组织与主管审批（`employee`）、资源租约 Fencing（`employee-lease`）、三层配额（`employee-quota-layer`）、层级预算与成本报表（`employee-budget`）、四域记忆（`memory`）、显式编排图/Fork-Join/Checkpoint/Reconciler/传输层（`orchestration`）、个人节点与只读本地文件授权（`node`）

## 快速开始

前置依赖：Node.js `>= 24`、PostgreSQL 16、Redis 7（可在仓库根目录执行 `make infra-up` 拉起依赖容器）。

```bash
cd apps/admin-api
npm install

# 显式运行数据库迁移（migrationsRun=false，启动前必须先执行迁移）
npm run migration:run

# 开发模式（默认监听 3105，非生产环境暴露 /api/docs）
npm run start:dev
```

生产构建与启动：

```bash
npm run build
npm run migration:run:prod
npm run start:prod
```

## 默认端口与端点

| 端点 | 默认地址 / 路径 | 说明 |
| --- | --- | --- |
| HTTP API 根路径 | `http://localhost:3105/api` | 由 `PORT` 控制，默认 `3105` |
| Swagger / OpenAPI | `http://localhost:3105/api/docs` | 仅非 `production` 环境启用，支持中英文描述 |
| 存活 / 就绪探针 | `/api/health/live` · `/api/health/ready` | 容器与负载均衡健康检查 |
| Prometheus 指标 | `/api/metrics` | 默认需认证；可通过 `METRICS_PROMETHEUS_ENABLED=false` 关闭 |

## 常用环境变量

完整清单见仓库根 `.env.example` 与 [部署指南](../../docs/deployment.md)：

| 变量 | 说明 | 默认值 / 要求 |
| --- | --- | --- |
| `PORT` | HTTP 监听端口 | `3105` |
| `NODE_ENV` | 运行环境（`development` / `production` / `test`） | `development` |
| `DB_HOST` / `DB_PORT` / `DB_USERNAME` / `DB_PASSWORD` / `DB_DATABASE` | PostgreSQL 连接参数（亦支持 `DATABASE_URL`） | 必填 |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Redis / BullMQ 连接参数 | 必填 |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | 访问与刷新令牌签名密钥 | 生产必填 |
| `EXECUTOR_SECRET` | 执行器共享注册密钥 | 生产必填 |
| `INITIAL_ADMIN_PASSWORD` | 首次启动初始化 `admin` 密码（`>= 8` 位强口令） | 首次启动必填 |
| `API_BASE_URL` / `ADMIN_API_URL` | 对外可达基址（供执行器下载包与回连） | 按部署环境填写 |
| `ALLOW_LOOPBACK_CORS` | 是否在 `NODE_ENV=production` 放行 `localhost` CORS | `false` |
| `ALLOW_PRIVATE_NETWORK` | 出站 SSRF 守卫是否放行 RFC1918 私网（loopback 恒拒） | `false` |

## 常用脚本与测试

```bash
npm run typecheck           # 应用源码类型检查
npm run typecheck:specs     # 测试用例类型检查
npm run lint                # ESLint 只读检查（自动修复用 npm run lint:fix）
npm test                    # Jest 单元测试
npm run test:e2e            # Jest E2E 测试（需可用 PG / Redis）
npm run check:route-authz   # 路由鉴权矩阵守卫
npm run swagger:export      # 导出 openapi.json 并注入英文翻译
npm run migration:show      # 查看 TypeORM 迁移状态
```

## 相关文档

- [API 参考](../../docs/api-reference.md)
- [部署指南](../../docs/deployment.md)
- [开发指南](../../docs/development.md)
- [运维手册](../../docs/operations.md)
- [架构图谱（Atlas）](../../docs/atlas/README.md)
