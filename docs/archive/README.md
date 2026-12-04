# 归档区（Archive）

> **这些文档是历史快照，不随代码更新。** 用于追溯「当时为什么这么做」，
> 不作为当前行为的依据。当前有效文档请回 [文档中心](../README.md)。

## 为什么单独放这里

治理前，一次性报告（审计结论、实施总结、CI 排查记录）和已完成的优化计划
散落在**仓库根目录**，与 `README.md`、`LICENSE`、`CONTRIBUTING.md` 混在一起。
后果是：新读者分不清哪份是当前事实、哪份是三个月前的快照；根目录也失去了
「一眼看懂这个仓库是什么」的作用。

归档不是删除：文件用 `git mv` 迁移，**历史完整保留**，全仓引用已同步重写。

## 目录结构

| 目录 | 内容 | 典型来源 |
|---|---|---|
| [`plans/`](plans) | 已完成的优化计划、历史开发计划、变更日志快照 | `docs/COMMIT-PLAN-*`、`docs/delivery/*`、`docs/PLAN-CLAIMS.md` 的旧变更日志 |
| [`reports/`](reports) | 一次性实施报告、审计结论、排查记录、状态快照 | `docs/QA-*`、`docs/PROJECT-STATUS.md`、`docs/ARCH-28*`、`docs/ORCHESTRATION-LEDGER.md` |
| [`audits/`](audits) | 全栈 / 前端 / UX / 安全 / 性能专项审计（按 `YYYY-MM-DD-*` 归集） | `docs/audit/*`、`docs/*-AUDIT-*.md` |
| [`reviews/`](reviews) | 深度评审、逐轮复核与独立验收报告 | `docs/ui-audit/*`、`docs/DEEP_REVIEW_*`、`docs/reviews/*` |
| [`progress/`](progress) | 轮次进度快照 | `docs/PROGRESS-round*` |
| [`handoffs/`](handoffs) | 已过期的会话交接与滚动归档的日志段 | `docs/HANDOFF-*`、`docs/AGENT_HANDOFF.md` 的旧段落 |
| [`verifies/`](verifies) | 真机验证与复演记录 | `docs/VERIFY-<日期>-*.md`、`docs/plan/{ci-replay-verification,migration-roundtrip-review,prod-migration-replay}.md` |
| [`incidents/`](incidents) | 事故复盘与演练报告 | `docs/INCIDENT-*`、`docs/CHAOS-DRILL-*` |

### 2026-12 滚动归档

两个 append-only 日志长期增长到接近 2MB，拖慢 GitHub 渲染与全文检索，因此做了一次滚动切分
（原文逐字保留、只重写相对链接）：

| 归档文件 | 来源 | 保留在主文档面的部分 |
|---|---|---|
| [`handoffs/agent-handoff-2026-11.md`](handoffs/agent-handoff-2026-11.md) | `docs/AGENT_HANDOFF.md` 中 2026-11-30 及更早的 134 段 | 近 30 天的交接段仍然在主文件 |
| [`plans/plan-claims-changelog-2026-11.md`](plans/plan-claims-changelog-2026-11.md) | `docs/PLAN-CLAIMS.md`「变更日志」中 2026-11-20 及更早的 322 条 | 认领总表、任务池、**迁移时间戳分配表**留在主文件（脚本必读） |

同期迁入的还有：`docs/audit/` 全部 22 篇按日期审计、`docs/ui-audit/` 2 篇、`docs/delivery/` 交付计划，
以及根目录 6 篇一次性报告（`QA-05-*`、`COMMIT-PLAN-*`、`ARCH-28*`、`PROJECT-STATUS`、`ORCHESTRATION-LEDGER`）。

2026-12-04 补迁：`PLAN-CLAIMS.md` 尾部「分轮记录」的 2026-11-04 两条轮次长文
（原段落标题写着"已迁出"但内容仍在），已追加到
[`plans/plan-claims-changelog-2026-11.md`](plans/plan-claims-changelog-2026-11.md) 末尾，
主文件只留指针。

## 使用约定

1. **引用归档文档时**，在链接文字里写明「历史快照」与日期，避免被当成当前契约。
   例：`[2026-10 审计结论（历史快照）](reports/audit-final-report-2026-10-17.md)`。
2. **不要把归档文档当规范**。规范在 [文档中心](../README.md) 的 2.1 / 2.2 两节。
3. **新增归档**：直接把文件放进对应子目录，并在本文件的目录表补一行。
   CI 的孤儿检查对 `archive/` 豁免，但本文件仍建议保持索引完整。
4. **不要从归档里「复活」旧计划**：若结论已过时，写新的 ADR 或在
   [PLAN-CLAIMS.md](../PLAN-CLAIMS.md) 开新行，而不是修改历史快照。

## 仍然有效的「历史」文档

以下文档虽然名字带日期或轮次，但**仍在维护**，因此留在主文档面：

| 文档 | 为什么不算归档 |
|---|---|
| [`../PLAN-CLAIMS.md`](../PLAN-CLAIMS.md) | 任务认领唯一事实源，脚本会读（`check-migrations.mjs`） |
| [`../AGENT_HANDOFF.md`](../AGENT_HANDOFF.md) | 跨会话交接的活文档，持续追加 |
| [`../VERIFY-MATRIX.md`](../VERIFY-MATRIX.md) | 长期复用的验证清单，不是一次性记录 |
| [`../ARCH-MULTI-INSTANCE-MATRIX.md`](../ARCH-MULTI-INSTANCE-MATRIX.md) | 多实例行为矩阵，结论仍然有效 |
