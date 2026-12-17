# 仓库看板与标签协作说明

本文件说明 AutoCodeFlow 在 GitHub 上如何通过路线图、Issue、Pull Request 与自动标签进行日常跟踪与模块分派。

## 协作入口

- **项目路线图与阶段规划**：见 [`docs/ROADMAP.md`](../docs/ROADMAP.md)
- **缺陷与需求跟踪**：见 [GitHub Issues](https://github.com/LuluDeer/AutoCodeFlow/issues)
- **使用咨询与方案讨论**：见 [GitHub Discussions](https://github.com/LuluDeer/AutoCodeFlow/discussions)
- **持续集成与运行监控**：见 [GitHub Actions](https://github.com/LuluDeer/AutoCodeFlow/actions)（由 [`cost-monitor.yml`](./workflows/cost-monitor.yml) 定期生成周度运行与成本汇总）
- **贡献规范与评审归属**：见 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 与 [`CODEOWNERS`](./CODEOWNERS)

## 目录与自动标签映射

PR 打开或更新时，[`auto-label.yml`](./workflows/auto-label.yml) 会依据 [`labeler.yml`](./labeler.yml) 自动为变更文件打上对应领域标签，便于按模块筛选与评审：

| 标签 | 对应目录或文件模式 |
|---|---|
| `backend` | `apps/admin-api/`、`apps/registry-npm/`、`apps/registry-pypi/` |
| `frontend` | `apps/admin-web/` |
| `executor` | `apps/executor-node/`、`apps/executor-python/`、`apps/executor-desktop/` |
| `sdk` | `packages/autocodeflow-node-sdk/`、`packages/autoflow-sdk/`、`packages/autocodeflow-ai/`、`packages/autocodeflow-db/`、`packages/autocodeflow-http/`、`packages/autocodeflow-notify/` |
| `cli` | `packages/acf-cli/` |
| `mcp` | `packages/mcp-server/` |
| `documentation` | `docs/`、`packages/docs-site/` 及仓库 Markdown 文档 |
| `ci/cd` | `.github/`、`deploy.sh`、`Makefile` |
| `docker` | `Dockerfile*`、`docker-compose*.yml`、`.dockerignore`、`infra/` |
| `database` | 迁移与实体目录（`**/migrations/**`、`**/entities/**`） |
| `security` | 认证与安全目录（`**/auth/**`、`**/security/**`）及 `.gitleaks.toml` |
| `testing` | 单元测试、自检脚本与端到端测试目录 |
| `dependencies` | 各子项目依赖清单与锁文件（`package.json`、`package-lock.json`、`requirements.txt`、`pyproject.toml`） |
| `performance` | 缓存与性能优化相关目录（`**/cache/**`、`**/optimization/**`） |

## Issue 与 PR 流转节奏

1. **登记与分流**：使用对应 Issue 模板提交缺陷、需求或文档问题；复杂方案可先在 Discussions 对齐。
2. **开发与自测**：从 `develop` 切出分支开发，本地通过对应单元测试、`npm run typecheck:all` 与 `npm run lint:all` 后发起 PR。
3. **自动标签与门禁**：PR 自动附加模块标签并触发 CI 检查，结合 `CODEOWNERS` 路由评审。
4. **合入与发布**：评审通过且 CI 全绿后合入 `develop`，由维护者按既定发版节奏合并至 `main` 发布。

## 历史归档参考

本文件早期曾用于记录 CI 成本优化专题草稿，相关历史记录已移入归档区（仅作历史快照保留）：

- [CI 优化总结（历史快照）](../docs/archive/reports/ci-optimization-summary.md)
- [CI 优化原始方案（历史快照）](../docs/archive/reports/ci-optimization-2026.md)
