# 工作流（08-workflows）

> 所属: docs/atlas/08-workflows · 最后核对: 2026-12-28 · 对应代码: Makefile、scripts/check.mjs、scripts/sem-search.py、scripts/ui-audit/、apps/admin-web/scripts/gen-i18n-units.mjs、docs/atlas/（全部）

面向「人」的操作流程：按任务类型挑一篇照着做，并把仓库当前标准开发工具链（CodeGraph + 语义检索 + 增量验收门 + 前端几何审计 + i18n 单元清单 + 参考库代号检索）作为默认动作嵌入每一步。

| 文档 | 内容 |
|---|---|
| [onboarding.md](onboarding.md) | 新人上手路径（环境、标准工具链、权限、第一个 PR） |
| [add-new-api-module.md](add-new-api-module.md) | 新增一个后端模块（含迁移号基准、守卫与验收） |
| [add-new-web-page.md](add-new-web-page.md) | 新增一个前端页面（路由登记、i18n 单元、ui-audit 验收） |
| [add-new-sdk-capability.md](add-new-sdk-capability.md) | 扩展 SDK 能力（四包 lockstep / 双 SDK 对称） |
| [release-process.md](release-process.md) | 发版流程（version.txt 事实源、lockstep 单版本线、桌面独立线） |
| [task-board/README.md](task-board/README.md) | 任务分配规范 + 任务卡模板 |
| [troubleshooting/README.md](troubleshooting/README.md) | 问题记录规范 + 模板 + 已知问题 |

## 标准开发工具链（2026-12-28）

| 做什么 | 命令 / 入口 |
|---|---|
| 探查代码（硬规则：先于 grep/逐文件 Read） | CodeGraph MCP `codegraph_explore`，或 CLI `codegraph explore "<符号/问题>"` / `codegraph node <符号>` |
| 中文需求语义检索（只给候选文件，需再精确定位） | `make sem Q="<中文需求>" EN="<english keywords>"`；改完代码后 `make sem-sync` 同步 CodeGraph 与向量索引 |
| 改动后的最小验收门 | `make check`（或 `make check FILES="a.ts,b.ts"`、`NO_SYNC=1` 跳过索引同步）：codegraph sync → 受影响包 typecheck → 改动文件 eslint → 相邻单测；Markdown 改动同时查文档结构与样式 |
| 前端视觉/几何布局验收（真 Chromium） | `make ui-audit-selftest`（正负样本自检）、`make ui-audit`（双端 186 例基线）、`make ui-audit TARGET=web PAGES=... FAIL_ON=err`、`make ui-audit-diff BASE=<旧 json>` |
| i18n 词条单元清单 | 改 `apps/admin-web/src/locales/groups/<unit>.{zh,en}.ts` 后跑 `make i18n-units` 重新生成 `units.generated.ts`；`make check-i18n-units` 只校验无漂移 |
| 参考库跨库检索（严格代号制 R1–R14） | `make ref Q="<需求>" EN="<keywords>"`；主仓任何文件不得出现参考库真名或仓库地址（AGENTS.md §6） |

> 完整规则见仓库根 `AGENTS.md`（§1 CodeGraph 优先、§2 索引新鲜、§2.5 `make check`、§2.6 `make ui-audit`、§6 代号制）与 `docs/DOCS-STYLE.md`。