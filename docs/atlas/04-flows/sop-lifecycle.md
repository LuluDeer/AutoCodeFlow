# SOP 生命周期（草稿 → 发布 → 指派 → 执行 → 澄清 → 验收）

> 所属: docs/atlas/04-flows · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/modules/sop、apps/executor-desktop/src/main、packages/mcp-server

SOP 是产品的主线（"跑在网络内的 SOP 执行运行时"），但它跨了中台、执行器 Agent、LLM 三条进程边界，单看任一模块都讲不清。本篇只讲链路与闸门，字段级契约在 [sop 模块](../01-apps/admin-api/modules/sop.md)。

## 全链路

```text
① 起草            POST /sop                      status=draft, currentVersion=NULL
      │            bodyMarkdown（人/LLM 读）+ frontMatterJson（平台校验）
      ▼
② 发布（四眼）     POST /sop/:id/publish           写 sop_versions 不可变快照
      │                                            currentVersion=<semver>, status=published
      ▼
③ 指派            POST /sop/:id/assign            sop_assignments.status=assigned
      │                                            钉住发布版本（执行方看到的就是快照）
      ▼
④ 拉取            POST /agent-collab/poll         长轮询领取 → status=in_progress
      │            （执行器只出网、不开放入站端口）
      ▼
⑤ 执行            POST /agent-collab/assignments/:id/progress   进度心跳
      │            POST /agent-collab/capability                上报模型/工具可用性
      ├─ 卡住 ──→   POST /agent-collab/clarifications           提交澄清问题
      │            中台答复 POST /sop/assignments/:aid/clarifications/:cid/reply
      │            执行器 ack  POST /agent-collab/assignments/:id/clarifications/ack
      ▼
⑥ 完成            POST /agent-collab/assignments/:id/complete
      │            body: status + acceptanceResults + artifacts + summary
      ▼
⑦ 验收            机器验收（frontMatter.acceptance 是唯一目标锚点）
      │            verification_status + 指派终态 completed / failed
      ▼
⑧ 修订            PATCH /sop/:id → 生成新 sop_versions；旧版本逐字保留
```

## 每段的闸门

**② 发布是唯一对外可见动作。** 起草只写 `sops` 当前态；`publish` 才把 `bodyMarkdown` + `frontMatterJson` 落成 `sop_versions` 里的一行。已发布版本**只增不改**——想改就发新版本，历史版本永远能回答"当时执行的是哪一版"。`currentVersion = NULL` 就是"从未发布过"，这是一个可靠的状态位，不要用 `status` 推断。

**③ 指派钉住版本。** 指派行记下发布时的版本号，执行器拿到的是那份快照；此后中台改 SOP 不会改变在途指派的验收标准。

**④ 执行器拉取而非被推。** 执行器在客户内网，只有出网权限：`poll` 是长轮询，`/agent-collab/llm` 还把 LLM 调用**代理**回中台——执行器自己不需要能访问模型供应商。这条设计决定了"断网内网也能跑"，也决定了排障时先看 poll 是否空转。

**⑤ 澄清是受控的双向通道**，不是自由聊天：执行器提交问题 → 中台答复 → 执行器 ack。结论只有三种（`answered` / `sop_amended` / `escalated_to_human`）；`sop_amended` 意味着这次执行暴露了 SOP 本身的缺口，要回到 ⑧。

**⑥⑦ 成败由验收判据决定，不由执行器自述。** `complete` 提交的 `acceptanceResults` 是**证据**，机器按 `frontMatter.acceptance` 复核；执行器说"做完了"不等于 `completed`。

**超时与卡死。** 指派状态机是 `assigned → in_progress → (blocked) → completed / failed / cancelled / stalled`。`stalled` 由超时扫描置位（领取后进度心跳超时），不是执行器上报的状态——所以"页面显示 stalled"意味着心跳断了，先查网络与 poll，而不是查业务逻辑。

## 实体与端点的对应

| 阶段 | 实体 | 端点 |
|---|---|---|
| 当前态 | `sops`（[sop](../03-data/entities/sop.md)） | `GET/POST/PATCH /sop` |
| 版本快照 | `sop_versions`（[sop-version](../03-data/entities/sop-version.md)） | `POST /sop/:id/publish`、`GET /sop/:id/versions` |
| 指派 | `sop_assignments`（[sop-assignment](../03-data/entities/sop-assignment.md)） | `POST /sop/:id/assign`、`GET /sop/:id/assignments` |
| 澄清 | `sop_clarifications`（[sop-clarification](../03-data/entities/sop-clarification.md)） | `POST /agent-collab/clarifications`、`.../reply`、`.../ack` |
| 产物 | `agent_media`（[agent-media](../03-data/entities/agent-media.md)） | `POST /agent-collab/assignments/:id/media`、`GET /sop/media/:mediaId` |
| 候选应用包 | `agent_media` + 应用域 | `POST /agent-collab/assignments/:id/candidate-package` |

## 常见故障点

- **指派成功但执行器拉不到**：`poll` 按执行器身份与能力匹配过滤，检查 `POST /agent-collab/capability` 是否上报了 SOP 要求的能力（`frontMatter.capabilities`）。
- **完成回报 409/422**：多因 `acceptanceResults` 缺键或版本对不上（在途指派钉的是旧版本，而 `frontMatter` 已随新版本变化）。
- **澄清一直 pending**：`resolution IS NULL` 的兜底扫描按 `createdAt ASC` 取，长时间未答复会把指派拖到 `stalled`。
- **产物取不到**：`/sop/media/:mediaId` 与 `/agent-collab/media/:mediaId` 是两条鉴权路径（中台人 vs 执行器），不要交叉调用。

## 相关文档

- 模块：[sop](../01-apps/admin-api/modules/sop.md) · [agent](../01-apps/admin-api/modules/agent.md) · [capability](../01-apps/admin-api/modules/capability.md)
- 设计原文：[04-sop-protocol](../../design/agent-and-deployment/04-sop-protocol.md) · [06-roadmap](../../design/agent-and-deployment/06-roadmap.md)
- 相邻流程：[task-lifecycle.md](task-lifecycle.md)（脚本任务链，与 SOP 链并行）· [execution-callback.md](execution-callback.md)
