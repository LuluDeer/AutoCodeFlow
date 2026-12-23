# 工作台（/workbench）行为契约与测试钉子清单

> 用途：`apps/admin-web` UI 全面重构的"不许碰坏"清单。只读探查产出，未改动任何源码。

> **文档性质**：**活文档**——本文随代码更新维护；与实现冲突时以代码为准，并回头改本文（改完更新文首日期）。
> **口径提示（2026-12-04 补）**：本文写作时 i18n 还是 `src/locales/zh.ts` + `en.ts` 两个大文件，文中相关的文件路径、键数与「三处同改」说法均按当时布局。2026-12-01 的 F1 分包后，词条的事实源是 `src/locales/groups/<unit>.{zh,en}.ts`（33 组），`zh.ts`/`en.ts` 退化为 83 行 barrel，生产按路由动态装载（`RouteI18nGate`）。现行结构见 [admin-web i18n 分包](../atlas/01-apps/admin-web/README.md#i18n-分包f12026-12-01-起)。本文其余部分属设计时点记录，读时以「当时的判断」为准。

> 探查口径：CodeGraph 1.6.4（`codegraph explore/node`）+ 少量 grep（测试、json、css、locale）。
> 生成时间：2026-11-30 19:30（Asia/Shanghai）。基线 commit `e822fbf7`。
>
> **现状校准（2026-12-04）**：文中「工作区未提交重构」已全部落地——`373a5a60`（2026-12-01，feat(web-workbench): 工作台收敛为单一流程，下线草稿/预览双轨）把 refactor 提交了，`LegacyFlow.tsx` 及其 5 个子组件**已删除**；`49b00d0a` 同步下线 6 个双轨用例、新增 17 个缺陷/契约用例。因此 §1.2/§1.3/§5.4 与「风险 5」里关于 legacy 的描述属**重构前快照**，读 §5 的必留清单时以「本条仍存在」为准（已逐条核过，凡已删的都标了）。

---

## 0. 摘要（先看这段）

| 项 | 数量 | 证据 |
|---|---|---|
| data-testid 字面量 | **86**（可达 59 + 仅 legacy 27）+ 3 组动态拼接（9 个实例） | §3 |
| i18n key（去重） | **250** = `workbench.*`228 / `statusLabel.*`12 / `diagwb.*`6 / 其它 4 | §4，全部在 zh.ts + en.ts 存在 |
| 相关单测文件 | **27**（19 + 8 两批跑），**157 用例，当前全绿** | §5，2026-11-30 19:26/19:27 实跑 |
| e2e 相关文件 | 3 spec + 1 helper + 1 config + 1 编排脚本 | §6 |
| CSS | `workbench-v2.css` 132 类（**新增未跟踪**）；`acf-page-overrides.css` 44 个 wb-* 类中 **14 个已无标记** | §7 |

**风险 top5**（细节 §9.3）

1. **L4 e2e 已经与工作区源码脱节**：`workbench-session-fullstack.spec.ts` / `hardening-browser.spec.ts` / `workbench-preview.spec.ts` 全部依赖 `workbench-legacy-toggle` → `LegacyFlow`，而工作区 `WorkbenchPage.tsx` 已下线 LegacyFlow（`diagwb` 与 `bizcard` 单测正是断言该 testid **为 null**）。最后一次通过记录是 `artifacts/verification/fullstack-workbench-20261127-232928`（重构前）。**现在跑必红**，不是重构引入的。
2. **12 个测试文件 `vi.mock` 了 5 条具体模块路径**（`../hooks/workbench-form`、`../hooks/useWorkbenchSession`、`../api/workbench`、`../api/sse-client`、`../hooks/workbench/useWorkbenchLiveSession`；另有 `webux-turnaround-chat-input` mock `../api/client`）：改文件名/移动目录 = 整批连锁失败。
3. **3 个测试按路径读源码文本**：`pages/WorkbenchPage.tsx`（`webux-turnaround-chat-input.test.ts:39`、`i18n-migration-verify.test.tsx:97`）、`styles/workbench-v2.css`（`primary-button-contrast.ux.test.ts:64`）。改名/移动即红。
4. **`components/workbench/WorkbenchSessionRail.tsx` 登记在 `apps/admin-web/scripts/i18n-key-baseline.json` 的 `dynamicCallFiles`**，`pages/WorkbenchPage.tsx` 亦然；改名不更新基线 → `npm run lint:i18n` exit 1。
5. ~~**`LegacyFlow` 派系已无生产引用，但仍有 3 个整文件单测 + e2e 依赖**~~ —— **已闭环**：`373a5a60` 删掉 `LegacyFlow.tsx` 与 5 个 section，`49b00d0a` 退役了对应单测。残留的 e2e（§6）仍按 legacy testid 写，属「已脱节、跑必红」，见下方 §6 说明。

---

## 1. 基线与口径

### 1.1 当前生产渲染树（唯一可达路径）

```text
router.tsx:113  lazy → pages/WorkbenchPage.tsx
  └ PageCanvas testId="workbench-page"
      ├ workbench-history-truncated (Alert，条件)
      ├ div.wb-ux-page-strip > DesktopAgentStrip
      └ WorkbenchShell (pages/workbench/WorkbenchShell.tsx)
          ├ [≥1280] section workbench-rail-column → WorkbenchSessionRail
          ├ section (无 testid) → WorkbenchCenter
          │    ├ 空态: workbench-empty-composer + workbench-center-empty(4 张起步卡)
          │    └ 会话态: workbench-center-timeline → WorkbenchTimeline + workbench-composer-dock
          ├ [≥1280] section workbench-inspector-column → WorkbenchInspector
          └ Drawer #wb-ux-rail-drawer / #wb-ux-inspector-drawer (窄屏)
```

### 1.2 已死但仍在仓库里的代码

`pages/workbench/LegacyFlow.tsx` **没有任何生产文件 import 它**（只有它自己 import 那 5 个子组件）。整条 legacy 链路：`LegacyFlow.tsx` → `WorkbenchPlanSection / WorkbenchRecordsSection / WorkbenchSubmitSection / WorkbenchSessionAction / WorkbenchSessionPanel`。

### 1.3 工作区状态（影响你的判断，务必注意）

~~`git status` 显示本轮重构尚未提交~~——**2026-12-01 已提交**（`373a5a60`）：`WorkbenchPage.tsx` 收敛为单一流程，`LegacyFlow` 双轨下线；5 个旧测试的删除与 17 个新用例在 `49b00d0a` 一并落地。`e2e/` 当时零改动这一事实仍成立（e2e 至今停留在重构前语法，见 §6）。

当前实际结构（2026-12-04 核过）：

- `pages/workbench/`：`{format,session-status,stream,types,types-public}.ts` + `WorkbenchCenter.tsx` + `WorkbenchShell.tsx`；`LegacyFlow.tsx` **已删**。
- `components/workbench/`（生产在用）：`WorkbenchComposer`、`WorkbenchTimeline`、`WorkbenchInspector`、`WorkbenchSessionRail`、`DesktopAgentStrip`（均由 `WorkbenchPage.tsx` / `WorkbenchCenter.tsx` 渲染）。
- `components/workbench/`（**生产已无 import，但仍是测试夹具**）：`WorkbenchPlanSection`、`WorkbenchRecordsSection`、`WorkbenchSubmitSection`、`WorkbenchSessionAction`，以及只被 `WorkbenchSessionAction` 引用的 `WorkbenchSessionPanel`。它们被 `positioning-ux-overhaul` / `workbench-approval-status(-honest)` / `workbench-resume-panel` 直接挂载断言，**不能单删组件**——要清理必须连带退役这些测试。

---

## 2. 状态机与数据流

### 2.1 四个壳层的职责（改造时不要合并语义）

| 组件 | 职责 | 不做什么 |
|---|---|---|
| `WorkbenchShell` (`pages/workbench/WorkbenchShell.tsx`, 223 行) | 纯布局壳：V4 三栏 / 两栏 / 单栏 + 两条 Drawer；`useMediaFlag('(min-width:1280px)')` 与 `('(max-width:819px)')` 决定 `inlineInspector`；`isMobile` 只影响 Drawer 宽度（86vw/92vw）；Drawer 关闭后 `requestAnimationFrame` 把焦点还给 toggle | 不持业务状态、不发请求；`working` / `pendingApprovals` 是**兼容占位 prop，已不渲染** |
| `WorkbenchCenter` (`pages/workbench/WorkbenchCenter.tsx`, 201 行) | 主区：`detail === null` 走空态（标题+说明+hero Composer+4 起步卡）；否则会话头（title / sessionId 前 8 位 / phase / 待审批数 / running Tag）+ 限高时间线 + 底部紧凑 Composer。Composer 由本地闭包 `composer(testId, hero)` 渲染两次 | 不做审批/取消决策，只透传 `onDecide/onCancel/onRetry/onSend` |
| `WorkbenchInspector` (`components/workbench/WorkbenchInspector.tsx`, 367 行) | 只读检查面板，两个 Tab（`facts` / `about`，均 `forceRender`）：会话事实、计划、审批摘要（+ 跳时间线按钮）、产物列表（预览/下载）、文件上下文、历史 5 条、验证信息。自带 `useArtifactPreview`：图片走 `artifactsApi.fetchBlob` + `URL.createObjectURL`（cleanup 时 revoke），文本走 `fetchWorkbenchArtifactPreview`，`AbortController` 取消 | **不提供第二个审批处置入口**（`onDecide` 仅为兼容入参保留）；不写任何状态到 store |
| `WorkbenchSessionRail` (`components/workbench/WorkbenchSessionRail.tsx`, 338 行) | 左栏：新建会话 + 3 张 starter + 「最近会话」；本地 `query/status/kind` 三滤镜（**纯前端过滤**，`useMemo`）；`filterActive && hasMore && !loadingMore` 时自动 `onLoadMore()`；按 `running/waiting_input/waiting_approval` 分「进行中 / 最近」两组 | 不拥有会话状态；`state/error/total/hasMore` 全由 hook 传入 |

### 2.2 `useWorkbenchForm`（`hooks/workbench-form.ts`, 421 行）

`UseWorkbenchFormResult`（`:132`）逐字段：

- 表单态：`goal/setGoal`、`cadence/setCadence`（默认 `'daily'`）、`paramText/setParamText`
- 预览态：`result: PreviewPlanResult|null`、`submittedInput: SubmittedInput|null`、`error`、`previewing`
- 落库态：`committing`、`commitError`、`commitResult: CommitResult|null`、`records: ConfirmRecord[]`
- 派生：`hasFail`、`canConfirm`、`approvalKey`、`approvalStatus`、`isAdmin`（`user?.role === 'admin'`）
- 转换（切片 E1）：`converting`、`convertError`、`convertResult{slug,sopId,status:'draft',published,deeplink}`
- 方法：`handlePreview()`、**`previewFromDraft(input: ComposerPreviewInput)`**（"提问即出卡"，复用 previewPlan，**不重置会话**）、`handleConfirm()`、`handleConvertToSop(sessionId)`

持久化（同文件导出，重构勿改 key 串）：`PREVIEW` 快照 `readWorkbenchPreview/persistWorkbenchPreview/clearWorkbenchPreview`（校验 `cardHash` 一致 + cadence ∈ daily/weekly/monthly，否则丢弃）。

### 2.3 `useWorkbenchSession`（`hooks/useWorkbenchSession.ts`, 684 行）

`UseWorkbenchSessionResult`（`:59`）：

- 会话：`sessionId`、`session: WorkbenchSessionView|null`、`detail: WorkbenchSessionDetail|null`
- 直播：`streamStatus: 'connecting'|'live'|'polling'`、`historyTruncated`
- 错误：`error`（建会话）、`actionError`（追加/审批/取消）
- 列表：`sessions`、`sessionsState: 'idle'|'loading'|'ready'|'error'`、`sessionsError`、`sessionsTotal`、`hasMoreSessions`、`loadingMoreSessions`、`loadMoreSessions()`
- 动作：`start()`（旧草案路径，需 anchor）、**`startChat(input)`**、`sendMessage(content, mode='followup'|'steer')`、`cancel()`、`decideApproval(key, 'grant'|'deny'|'withdraw', note?)`、`restore(id)`、`reloadSessions()`、`reset()`

存储键（`localStorage`，改名=断恢复）：`workbench.sessionId`、`workbench.anchor`、`workbench.commitResult`、`?session=` query、`workbench.inspector.<sessionId>|.default`（在 WorkbenchPage）。

### 2.4 行为入口与语义（按"用户动作 → 契约"）

| 行为 | 入口 | 语义（不得变） |
|---|---|---|
| **SSE 直播** | `useWorkbenchLiveSession`（`hooks/workbench/useWorkbenchLiveSession.ts`） | SSE 事件名只认 `event/delta/synced/resync_required/error`；失败才落 REST 轮询 `POLL_INTERVAL_MS=2000`；`workbenchStreamQuery(lastSeq)` 回 `{fromSeq:lastSeq}`（**不是 lastSeq+1**）；会话切换靠 effect 卸载关流，"一页两流"结构上不可能；每次 `attachStream()` 建立新 client 都复位 `promotedFromPolling`，故每次断连都允许一次 healthy poll→live 恢复，不会永久停在 polling |
| **锚点恢复** | `readSessionId()`（URL `?session=` 优先 → localStorage）、`readWorkbenchAnchor/persistWorkbenchAnchor/clearWorkbenchAnchor`、`sessionAnchor(commit, cardHash, goal)` | 三件齐（commit + cardHash + goal）才算完整锚点；`WorkbenchPage` 里 `activeAnchor = sessionAnchor(...) ?? restoredAnchor`；`restore(id)` 必清 `detail/error/actionError/historyTruncated/lastSeq` |
| **审批处置** | `WorkbenchPage.handleDecide(key, 'grant'\|'deny'\|'withdraw'\|'grant-session')` | `grant-session` 只置前端策略并降级成一次 `grant`；后端仍逐单收 grant。`ok:false` ⇒ 写 `actionError`（有 `reason` 原样展示，无则 `agents.approval.decideFailed`）、**不 refresh**、不制造假成功 |
| **会话级自动允许** | `sessionAutoGrant` + `autoGrantKeysRef`/`autoGrantAttemptRef` + 2 个 effect（`WorkbenchPage.tsx:161-206`） | 只处理"新出现 + pending + canDecide + 未处置过"；失败后把本轮 key 从去重集合摘掉、关策略、置 `autoGrantFailedKeys`，错误位提示 `workbench.approval.autoGrantPartialFailed` 并给 `retryAutoGrant` 出口；`sessionId` 变化时全部重置 |
| **取消** | Center `onCancel` → Composer `workbench-stop` → 有 `cancelConfirmation` 时经 `Popconfirm` 二次确认 | Popconfirm 会克隆 trigger 并注入 onClick ⇒ **stop 按钮在确认态不能再挂 onCancel**（现实现用 `stopButton()` 无 onClick + `guardedStopButton` 包裹） |
| **重试** | `handleRetry(text)` | `terminal` 时先本地拦截（`rejectIfTerminal` → `workbench.session.terminalReject`）；`detail.errorMessage && lastUserPrompt` 才给重试出口；自动允许失败时重试出口换成 `retryAutoGrant` |
| **终态守卫** | `rejectIfTerminal()` + hook 内 `isTerminalRejection()`（`ok:false` + `rejected_terminal/closed`） | 双保险：页面本地挡 + 后端 `ok:false` 也要显式报错，不允许静默 |
| **产物下载** | Inspector `workbench-artifact-download` → `artifactsApi.downloadArtifact(execId, name)`；`workbench-artifact-preview` → Modal | `parseArtifactUrl` 解析失败的产物**两颗按钮都不渲染**（不是 disabled）；图片走 blob+objectURL，文本截断走 `workbench.artifact.truncated` |
| **提交通报** | `WorkbenchSubmitSection` 三态（`submitted` / `failed` / `not_requested`） | `submitted` 才渲染审批卡 + `/inbox` + `/sops?sop=…`；`failed` 用 warning 且**不出 /sops 链接**；`not_requested` 用 info；USER 端一律"已提交审阅、草稿未运行"。**现状（2026-12-04 核）：该组件生产无 import，V5 收敛后"确认方案 → commit → 提交审阅"整条 UI 链无入口，三态只剩测试守卫（见 §9.4）** |

---

## 3. data-testid 全量（逐字）

### 3.1 生产可达（重构必须保留，59 个字面量）

**WorkbenchPage.tsx**（2）
`workbench-page`(:281, 走 PageCanvas `testId=`) · `workbench-history-truncated`(:47)

**WorkbenchShell.tsx**（7）
`workbench-rail-toggle`:93 · `workbench-inspector-toggle`:105 · `workbench-start-task`:115 · `page-header`:135（**全局共用钩子**，MainLayout 等也用它） · `workbench-shell`:162 · `workbench-rail-column`:166 · `workbench-inspector-column`:178

**WorkbenchCenter.tsx**（3 静态 + 5 动态实例）
`workbench-center-empty`:101 · `workbench-working-indicator`:159 · `workbench-center-timeline`:182
动态：`workbench-empty-composer`(:95) / `workbench-composer-dock`(:198) —— 同一 `composer(testId, hero)` 两处渲染
动态：`workbench-empty-start` + `workbench-empty-quick-{sop|plan|review}`（`:80-81 starterTestId`）

**WorkbenchComposer.tsx**（15）
`workbench-stop`:350 · `workbench-cancel-popconfirm`:356 · `workbench-cancel-confirm-ok`:361 · `workbench-cancel-confirm-cancel`:362（后两个在 `okButtonProps/cancelButtonProps` 里） · `workbench-composer`:374 · `workbench-composer-input`:388 · `workbench-composer-text-previews`:406 · `workbench-composer-attach-error`:421 · `workbench-composer-attach-unsupported`:427 · `workbench-composer-more`:440 · `workbench-composer-disabled-hint`:448 · `workbench-send`:464 · `workbench-composer-more-body`:472 · `workbench-composer-file`:492 与 :519（**桌面桥 + 浏览器两个隐藏 input，同名**）

**WorkbenchInspector.tsx**（6）
`workbench-inspector-approval-jump`:192 · `workbench-artifact`:208 · `workbench-artifact-preview`:221 · `workbench-artifact-download`:231 · `workbench-inspector-intro`:265 · `workbench-inspector`:314

**WorkbenchTimeline.tsx**（8）
`workbench-step`:79 · `workbench-tool-card`:97 · `workbench-approval-card`:147 · `workbench-approval-command`:156 · `workbench-timeline`:272 · `workbench-auto-grant-tag`:281 · `workbench-auto-grant-stop`:284 · `workbench-timeline-back-latest`:375

**WorkbenchSessionRail.tsx**（10 + 3 动态实例）
`workbench-rail-session`:129 · `workbench-rail`:160 · `workbench-new-session`:166 · `workbench-starter-{summarize|sop|plan}`:198（模板串） · `workbench-rail-filter-toggle`:233 · `workbench-rail-filter-panel`:238 · `workbench-session-list`:272 · `workbench-rail-retry`:276 · `workbench-rail-clear-filters`:290 · `workbench-rail-empty-new`:303 · `workbench-session-load-more`:326

**DesktopAgentStrip.tsx**（8）
`desktop-agent-strip`:49 · `desktop-agent-executor`:55 · `desktop-agent-enabled`:58 · `desktop-agent-platform`:61 · `desktop-agent-cancel`:74 · `desktop-agent-events`:82 · `desktop-agent-event`:87 · `desktop-agent-cancel-error`:98

### 3.2 仅 legacy 可达（27 个，随 `LegacyFlow` 一起处置）

**WorkbenchSubmitSection.tsx**（7）
`workbench-commit-success`:23 · `workbench-submitted-for-review`:65 · `workbench-commit-slug`:59 · `workbench-commit-approval`:76 · `workbench-approval-status`:83 · `workbench-approval-key`:86 · `workbench-approval-link`:90

**WorkbenchSessionPanel.tsx**（17）
`workbench-session-restore-card`:76 · `workbench-run-draft`:85 · `workbench-session-retry`:99 · `workbench-session-list`:127 · `workbench-session-restore`:148 · `workbench-session-panel`:171 · `workbench-session-id`:175 · `workbench-session-status`:176 · `workbench-session-steps`:187 · `workbench-session-tool-calls`:215 · `workbench-session-tool-call`:222 · `workbench-session-tool-error`:229 · `workbench-session-approvals`:235 · `workbench-session-approval-item`:246 · `workbench-session-approval-link`:258 · `workbench-session-artifacts`:269 · `workbench-session-artifact-link`:279

**WorkbenchSessionAction.tsx**（2）
`workbench-run-draft`:30 · `workbench-session-retry`:44

**WorkbenchRecordsSection.tsx**（1）
`workbench-confirm-record`:23

> `WorkbenchPlanSection.tsx` / `LegacyFlow.tsx` 无任何 testid。

### 3.3 测试里出现但产品已不存在

`workbench-legacy-toggle`、`workbench-legacy-explanation`（`diagwb:249-250`、`bizcard:115` 断言为 **null**；e2e helper 却仍在找它）。

---

## 4. i18n key 全量（逐字）与 locale 存在性

**统一结论：250 个 key 全部在 `src/locales/zh.ts` 与 `src/locales/en.ts` 存在**（`node scripts/i18n-key-check.mjs` 通过：静态键 4075 / zh 4616 / en 4616 / 缺失 0；本报告另用脚本逐键核对 250 个 key 双端命中，`diagwb.*` 已内联进 zh/en（zh.ts:72-79））。`workbench-v2` 的 `statusLabel.*` 12 个键也全部存在。

| 文件 | key（逐字） |
|---|---|
| **WorkbenchPage.tsx** | `workbench.history.truncated` · `workbench.cancel.confirmDescription` · `workbench.cancel.confirmOk` · `workbench.cancel.confirmCancel` · `workbench.session.terminalReject` · `workbench.approval.autoGrantPartialFailed` |
| **WorkbenchShell.tsx** | `workbench.page.title` · `workbench.v2.topValue` · `workbench.v2.live` · `workbench.v2.offline` · `workbench.v2.startTask` · `workbench.layout.sessions` · `workbench.layout.inspector` · `workbench.v2.conversation` · `workbench.action.retry` · `workbench.stream.fallback` |
| **WorkbenchCenter.tsx** | `workbench.starter.summarize.label/.prompt` · `workbench.starter.sop.label/.prompt` · `workbench.starter.plan.label/.prompt` · `workbench.v2.starterReview` · `workbench.v2.starterReviewPrompt` · `workbench.empty.title` · `workbench.empty.desc` · `workbench.starter.title` · `workbench.session.status.pending/.running` · `workbench.session.id` · `workbench.v2.planSummary` · `workbench.v2.pendingApprovals` · `workbench.layout.inspector` |
| **WorkbenchComposer.tsx** | `workbench.cadence.once/.hourly/.daily/.weekly/.monthly` · `workbench.composer.placeholder` · `workbench.composer.enterHint` · `workbench.composer.disabledHint` · `workbench.action.send` · `workbench.action.stop` · `workbench.field.cadence` · `workbench.params.title` · `workbench.params.button` · `workbench.params.key` · `workbench.params.value` · `workbench.params.add` · `workbench.params.remove` · `workbench.attach.button` · `workbench.attach.hint` · `workbench.attach.previewLabel` · `workbench.attach.pickFailed` · `workbench.v2.moreOptions` · `diagwb.attach.fileTooLarge` · `diagwb.attach.totalTooLarge` · `diagwb.attach.backendUnsupported` |
| **WorkbenchTimeline.tsx** | `workbench.role.user/.assistant/.reasoning/.tool/.system` · `workbench.timeline.emptyStep` · `workbench.timeline.empty` · `workbench.timeline.none` · `workbench.timeline.live` · `workbench.timeline.steps` · `workbench.timeline.tools` · `workbench.timeline.conclusion` · `workbench.timeline.collapse` · `workbench.timeline.expand` · `workbench.timeline.backToLatest` · `workbench.tool.args` · `workbench.tool.output` · `workbench.approval.willRun` · `workbench.approval.digest` · `workbench.approval.noDigest` · `workbench.approval.grant` · `workbench.approval.grantOnce` · `workbench.approval.grantSessionSameArgs` · `workbench.approval.deny` · `workbench.approval.withdraw` · `workbench.approval.noAction` · `workbench.approval.review` · `workbench.approval.decidedBy` · `workbench.approval.sessionPolicyOn` · `workbench.approval.sessionPolicyOff` · `workbench.inspector.approvals` · `workbench.action.retry` · `workbench.v2.conversation` · `workbench.v2.executionDetails` |
| **WorkbenchInspector.tsx** | `workbench.inspector.session` · `workbench.inspector.plan` · `workbench.inspector.phase` · `workbench.inspector.waiting` · `workbench.inspector.approvals` · `workbench.inspector.approvalSummary` · `workbench.inspector.noApprovals` · `workbench.inspector.noPlan` · `workbench.inspector.jumpTimeline` · `workbench.inspector.artifacts` · `workbench.inspector.noArtifacts` · `workbench.inspector.verification` · `workbench.inspector.tabs.facts` · `workbench.inspector.tabs.about` · `workbench.artifact.preview` · `workbench.artifact.download` · `workbench.artifact.truncated` · `workbench.artifact.binary` · `workbench.history.cardHash` · `workbench.history.generation` · `workbench.layout.inspector` · `workbench.v2.sessionHead` · `workbench.v2.pendingApprovals` · `workbench.v2.topValue` · `workbench.v2.conversation` · `workbench.v2.planSummary` · `workbench.v2.fileContext` · `workbench.v2.noFileContext` · `workbench.v2.history` · `workbench.v2.noHistory` · `workbench.v2.readOnlyNote` · `statusLabel.technicalDetails` |
| **WorkbenchSessionRail.tsx** | `workbench.session.new` · `workbench.session.recent` · `workbench.session.reload` · `workbench.session.loading` · `workbench.session.empty` · `workbench.session.emptyFiltered` · `workbench.session.clearFilters` · `workbench.session.groupActive` · `workbench.session.search` · `workbench.session.filter.status` · `workbench.session.filter.kind` · `workbench.session.status.pending/.running/.succeeded/.failed/.waiting_input/.cancelled` · `workbench.filter.all` · `workbench.filter.allStatus` · `workbench.filter.allKind` · `workbench.kind.chat` · `workbench.kind.sop` · `workbench.kind.plan` · `workbench.approval.status.pending` · `workbench.starter.title` · `workbench.empty.desc` · `workbench.v2.quickStartCollapsed` · `workbench.v2.filterToggle` · `diagwb.session.loadedCount` · `diagwb.session.loadMore` |
| **DesktopAgentStrip.tsx** | `workbench.desktop.title` · `.executor` · `.executorUnknown` · `.agentEnabled` · `.agentDisabled` · `.platformConfigured` · `.platformMissing` · `.cancel` · `.noEvents` · `.cancelFailed` · `workbench.desktop.eventType.phase/.plan/.file/.trial/.browser/.gui/.screenshot/.verify/.status/.error` (10) |
| **statusLabel.ts**（共用映射，键值不可改） | `workbench.session.status.{pending,running,succeeded,failed,waiting_input,cancelled}` · `workbench.tool.status.{ok,running,error}` · `workbench.approval.status.{pending,granted,denied,consumed,expired}` · `statusLabel.status.unknown` · `statusLabel.route.{403,404,500,503,unknown}` · `statusLabel.artifact.{invalidUrl,forbidden,notFound,unavailable,failed}` |
| **useWorkbenchSession.ts** | `workbench.session.listLoadFail` · `workbench.session.createFail.{notFound,forbidden,notDraft,unavailable}` · `workbench.session.createFailed` · `workbench.session.terminalReject` · `workbench.action.{forbidden,failed}` · `common.operateFailed` · `diagwb.session.loadMoreFail` · `agents.approval.decideFailed` |
| **workbench-form.ts** | `workbench.previewFailed` · `workbench.goalRequired` · `workbench.missingIds` · `workbench.currentUser` · `workbench.confirmFailed` · `workbench.confirmFailedDetail` · `workbench.convert.missingInputs` · `workbench.convert.failed` |
| **legacy 组件** | `WorkbenchPlanSection`: `workbench.preview.title` `workbench.card.trigger/.hints/.acceptance/.budget/.checks` `workbench.check.ok/.warn/.fail` `workbench.notEligible` `workbench.confirm.action` `workbench.hasFail`；`WorkbenchRecordsSection`: `workbench.history.title/.noteLabel/.note/.cardHashLabel/.cardHash/.generationLabel/.generation/.timeLabel/.time/.userLabel/.user`；`WorkbenchSessionAction`: `workbench.runDraft` `workbench.runDraftHint` `workbench.session.retry`；`WorkbenchSessionPanel`: `workbench.session.started/.id/.status/.terminal/.steps/.stepsSummaryHint/.toolCalls/.approvals/.artifacts/.retry` `sopFromVideo.sessions.pick` `security.session.refresh`；`WorkbenchSubmitSection`: `workbench.confirm.title/.success` `workbench.commit.approvalFailed/.approvalNotRequested/.approvalUnknown` `workbench.status.label/.draft` `workbench.sopId` `workbench.slug` `workbench.approval.submittedNext/.alert/.status/.keyLabel/.link` `workbench.submittedForReview` `workbench.sopLink` `workbench.sopLink.textOnly` `workbench.approval.failedNoSopLink` |

---

## 5. 单测钉子（`apps/admin-web/src/__tests__`）

**实跑证据**：2026-11-30 19:26 / 19:27 两批 `vitest run`，**27 文件 / 157 用例全绿**（19 files 97 tests；8 files 60 tests）。下表"分类"：**B** = 行为契约必须保留；**V** = 纯视觉/结构，可随重构更新（但通常建议保留钩子）。

### 5.1 直接 import `WorkbenchPage`（6 个）—— 改名/移动的高危面

| 文件（行数） | 断言什么 | 分类 | 关键行 | mock 路径 |
|---|---|---|---|---|
| `workbench-page-contract.test.tsx` (142) | ①`synced.truncated=true` → `workbench-history-truncated` 出现；②取消必须经 Popconfirm：`workbench-stop` → `workbench-cancel-confirm-ok` | B | 断言 :129 / :134,:138；describe :111 | `../api/sse-client`(:23, importOriginal 保留其余) · `../api/workbench`(:28) |
| `workbench-ux-visible-composer.test.tsx` (239) | ①②空态 Composer+4 起步卡可点（`workbench-empty-composer/-input/-send/-empty-start/-empty-quick-sop\|plan\|review`）；③检查栏 `workbench-inspector-intro`；④⑤空态发送 → `onSend` 真草稿 / 经 `handleSend` 走 `startChat`；⑥⑦⑧**类名结构**：`workbench-shell` 含 `v4-workspace`+`wb-ux-shell`、`style.height===''`、`workbench-rail-column` 含 `v4-col`、时间线含 `v4-col-scroll`+`wb-ux-center-timeline`、dock 含 `wb-ux-composer-dock`；移动端含 `v4-workspace--one`+`wb-ux-shell-mobile` | ①-⑤ B；⑥-⑧ **V** | 断言 :151-158 / :165 / :174-189 / :193-237 | `../hooks/workbench-form`(:43) · `../hooks/useWorkbenchSession`(:47)（返回对象**逐字段写死**） |
| `workbench-resume-refresh.test.tsx` (112) | URL `?session=` 优先于 localStorage / URL 丢失回落 localStorage / 两者皆丢时点 `workbench-rail-session` 恢复 → URL 写回 | B | :79 :90 :106 :110 | `../api/workbench`(:12) |
| `diagwb-workbench-main-path.test.tsx` (253) | 深链 `workbenchDraftPath` 含 `session=`+`draft=` 且不含 `/sops`、`/workbench` 非 adminOnly；附件选后正文进草稿且**不进请求体**、`workbench-composer-attach-unsupported` 出现、本地 staging 命中；>1MB 拒绝（`workbench-composer-attach-error`）；会话列表加载更多（`workbench-session-load-more` 语义，靠注入探针）；**旧双轨入口不存在**（`workbench-legacy-toggle`/`-explanation` = null，`workbench-composer-input`+`workbench-shell` 存在） | B | :160-169 / :175-192 / :201-202 / :247-250 | `../api/workbench`(:33) |
| `bizcard-main-path.test.tsx` (146) | 空态发送 → `previewFromDraft` + `startChat`、**不产生** `workbench-commit-success`、`workbench-legacy-toggle` 为 null、`workbench-center-timeline` 存在；深链渲染 `workbench-page`+`workbench-shell` | B | :105-116 / :130 / :142-143 | `../api/workbench`(:20) |
| `webux-turnaround-fallback.test.tsx` (96) | `streamStatus='polling'` + `detail=null` 仍显示降级横幅（**逐字中文**『实时连接暂不可用，已切换为定时刷新。』）；旧"草稿流程入口"文案不再出现 | B | :89-92 | `../hooks/workbench-form`(:33) · `../hooks/useWorkbenchSession`(:37) |

### 5.2 直接挂载子组件（重构改 props 即红）

| 文件（行数） | 断言什么 | 分类 | 关键行 | 依赖路径 |
|---|---|---|---|---|
| `workbench-approval-result.test.tsx` (141) | 审批 `ok:false` 无 reason → `actionError` 且**不 refresh**；带 `reason` → 原样展示；`ok:true` → 清空 + refresh；重复点击第二次 `ok:false` 不再 refresh | B | :72-125 | `../api/workbench`(:14) · `../hooks/workbench/useWorkbenchLiveSession`(:20, 用 `mockImplementation(({setDetail}))`) · `../hooks/useWorkbenchSession` |
| `workbench-approval-status.test.tsx` (121) | `submitted`：success Alert + `workbench-approval-link` href=`/inbox` + 文案含 `sop-0001`/`workbench-card-abc1`/『后续步骤：方案卡已提交发布审批，待主管四眼批准』；`failed`：warning + 无审批卡/无 `/sops` 链接 + 无『已提交四眼审批』；`not_requested`：info + 同禁；空白 approvalKey 不渲染空壳卡；英文界面无硬编码中文 | B | :55-64 / :69-87 / :91-101 / :104-108 / :111-119 | `components/workbench/WorkbenchSubmitSection`（:10） |
| `workbench-approval-status-honest.test.tsx` (114) | 同上三态稳定码 + `a[href^="/sops?"]` 精确等于 `/sops?sop=sop-0001`；未知值不得渲染成审批成功 | B | :48-60 / :64-78 / :81-94 / :97-112 | 同上（:9） |
| `workbench-composer-cancel-confirmation.test.tsx` (58) | 不传 `cancelConfirmation` → stop 直调 `onCancel`、无 `workbench-cancel-popconfirm`；传了 → 只有确认按钮调 `onCancel`，取消不调，ok/cancel 文案逐字来自入参 | B | :25-31 / :33-56 | `WorkbenchComposer`（:4） |
| `workbench-composer-draft-reset.test.tsx` (57) | `seedToken` 变化**无条件清空**旧 draft；同时保留 `initialPrompt` 回填 | B | :25-47 | 同上（:4） |
| `workbench-desktop-pick.test.tsx` (139) | 桥缺失/不全 → `getDesktopBridge()` 返回 null 且保留 `<input>` 路径；有桥 → 调 `pickLocalFiles`、写 `attachmentNames`、`textPreview` **仅本地**不进请求（读 `workbench-composer-input`/`workbench-send`/`workbench-composer-more`/`workbench-composer-file`） | B | :57-68 / :78 / :90 / :103-126 | `WorkbenchComposer`（:5）· `../api/desktop-bridge` |
| `workbench-desktop-agent.test.tsx` (179) | 无桥不渲染状态条；有桥渲染 `desktop-agent-executor/-enabled/-platform/-events`，事件白名单纯文本，取消后卸载退订；部分桥只渲染可用区块；无运行事件不显示取消 | B | :77-92 / :112-119 / :128-138 / :143-153 | `DesktopAgentStrip`（:5）· `../api/desktop-bridge` |
| `webux-turnaround-timeline.test.tsx` (96) | 待审批卡片在**主时间线内**（`workbench-timeline` 下 `workbench-approval-card`，含『批准』『拒绝』）；按 `callId` 关联 `argsRaw`（`workbench-approval-command` 含『批准后将执行：second command』）；解析失败 → 无 `workbench-approval-command`、无『unknown command』 | B | :53-57 / :75-76 / :92-94 | `WorkbenchTimeline`（:8）· `pages/workbench/types-public`（:9） |
| `workbench-resume-panel.test.tsx` (81) | 工具调用展示名/状态/错误摘要（`workbench-session-tool-call/-tool-error`）；审批项展示业务键 + 管理员入口 + 产物链接；普通用户**不伪造**审批链接 | **B（仅当 SessionPanel 保留）** | :52-79 | `WorkbenchSessionPanel`（:8） |

### 5.3 hook / 纯逻辑 / 源码文本级

| 文件（行数） | 断言什么 | 分类 | 关键行 |
|---|---|---|---|
| `workbench-live-contract.test.ts` (209) | 用后端真实 SSE 帧名（`event`/`delta`）驱动；禁止前端自造顶层 `type` | B | `vi.mock('../api/sse-client')` :16，import `useWorkbenchLiveSession` :9-10 |
| `workbench-sse-resume.test.ts` (258) | `fromSeq=lastSeq`（非 +1）；`resync_required` 必须**重建 SSE**，不能只 REST 重取；R274 两次 reconnecting→healthy poll→live 必得 3 个 client 且终态 live，对照组覆盖 bootstrap 失败恢复/终态不重连/切会话重置 | B | :13-15 mock，:9-11 import，:180-258 R274 |
| `workbench-session-guards.test.tsx` (154) | 刷新等待期切会话，旧 A 快照不覆盖 B；`loadMore` 先发后到不覆盖 `reload` 结果 | B | :95-105 / :143-152 |
| `src/pages/workbench/session-status.test.ts` (21) | `isTerminalStatus` 真值集（含 `budget_exceeded`/`canceled`/`aborted`）与 `waiting_input` 可恢复不可终态 | B | 全文 |
| `src/pages/workbench/workbench-helpers.test.ts` (85) | stream reducer（`parseWorkbenchFrame`/`applyWorkbenchFrame`/`maxObservedSeq`）+ `formatBytes/sessionFallbackTitle/statusTone` | B | 全文 |
| `webux-turnaround-i18n.test.ts` (55) | `sessionStatusLabel`/`routeErrorLabel`/`artifactPreviewErrorLabel` 的中英文**逐字**值（如 `'运行中'`/`'Running'`/`'没有访问权限'`/`'产物地址无效'`）；且 `Object.keys(en) === Object.keys(zh)` 完全 parity | B | :25-53 |
| `webux-turnaround-chat-input.test.ts` (46) | `POST /workbench/chat-sessions` 载荷**不含 `kind`**；并读源码 `src/pages/WorkbenchPage.tsx` 断言无 `kind: starter.kind`、无 `startChat({…kind:` | B（**源码文本级**，见 §9.3-③） | :29-40 |
| `i18n-migration-verify.test.tsx` (344) | 5 个文件（含 `pages/WorkbenchPage.tsx`，`expected:45`）**零 CJK 字面量**；其 `t(key)` 在 zh/en 成对存在且 en 无 CJK；en 值无全角标点；`npm run lint:i18n` exit 0 | B（**按路径读文件**） | :97 / :175-182 / :213-236 / :248-252 |
| `positioning-ux-overhaul.test.tsx` (268) | USER 提交后无 `/sops` 链接、`workbench-submitted-for-review` 出现；`workbench.previewSnapshot`+`workbench.commitResult` 恢复链路；`createWorkbenchSession` 载荷**无 `kind`**；403 重试；11 个 `workbench.*` 新文案 zh/en 双全 | B（其中 SessionPanel markup 断言为 V） | :121 / :183-201 / :231-241 / :243-247 / :255-262 |
| `primary-button-contrast.ux.test.ts` (222) | **按路径读 `styles/workbench-v2.css`**：`.wb2-primary` 规则存在、无 `--wb2-green*`、各状态复用 `--color-cta*`、`.wb2-cta-token.ant-btn-primary` 用 `--color-cta` | B（**按路径读 CSS**） | :64 / :200-213 |
| `a11y-focus.test.tsx` (383) | 与工作台页面内部无关，仅 `route:/workbench` 作为首页落点（依赖 `homePathForRole`） | B（弱耦合） | :261 |

### 5.4 已删（不是「待删」）

`workbench-anchor-reset.test.tsx`、`workbench-convert-cta.test.tsx`、`workbench-convert-resume.test.tsx`、`workbench-preview.test.tsx`、`workbench-split-form.test.tsx` —— 随 `373a5a60` 的单一流程收敛在 `49b00d0a` 正式删除（共下线 6 个双轨用例，同提交新增 17 个缺陷/契约用例）。**不要再按这些文件名找钉子**；它们守护的行为现在由 `workbench-page-contract` / `workbench-session-guards` / `workbench-ux-visible-composer` / `diagwb-workbench-main-path` 等承接。

---

## 6. e2e 钉子

### 6.1 `e2e/workbench-session-fullstack.spec.ts`（331 行，L4 真后端）

- 配置：`playwright.workbench.config.ts` → `testMatch: /e2e\/workbench-session-fullstack\.spec\.ts$/`，`workers:1`、`timeout:180s`、`baseURL=http://127.0.0.1:${WORKBENCH_WEB_PORT ?? 5176}`；**不启服务**。
- 编排：`scripts/fullstack-verify-workbench.sh`（`pick_port 5176 5177 5178`、`WORKBENCH_API_BASE` 默认 `http://127.0.0.1:3105`、`npx playwright test --config=playwright.workbench.config.ts`、产物落 `artifacts/verification/fullstack-workbench-<ts>/`）。**CI 未接线**（`.github/workflows/*.yml` 无 workbench 关键字）。
- 依赖的 testid（逐字）：`workbench-page`(:195) · `workbench-commit-success`(:208) · `workbench-submitted-for-review`(:214) · `workbench-run-draft`(:232) · `workbench-session-panel`(:235) · `workbench-session-id`(:237) · `workbench-session-status`(:245,:247) · `workbench-session-steps/-approvals/-artifacts/-tool-calls`(:248-251) · **`workbench-legacy-toggle`（经 `openLegacyFlow`）**。
- 依赖文案/role：`执行频率`、`每周`、`方案卡：`（heading）、`/确\s*认\s*方\s*案/`（确认方案）、`方案已提交审阅`、`草稿尚未运行`、`无权访问该页面`、侧栏 `/工\s*作\s*台/`、`/待\s*办\s*收\s*件\s*箱/`。
- 路由/参数：`/login`、`/workbench`、`/sops`；无 query 依赖（session 从 DOM 读）。

### 6.2 `e2e/workbench-preview.spec.ts`（252 行，浏览器 + 传输层 mock）

- **没有任何 playwright config 的 `testMatch` 命中它**（`check-e2e-wiring.mjs` 只管 `ux-*.spec.ts`）→ 目前是**孤儿 spec**。文件头注释写"config：playwright.config.ts"，实际 `playwright.config.ts` 未列出它。
- 依赖 testid：`workbench-page`(:146,:160,:237,:239) · `workbench-commit-success`(:204) · `workbench-confirm-record`(:216,:248)。
- 依赖文案（**全是 legacy UI**）：`业务目标`、`执行频率`、`预览方案`、`方案卡：`、`每月 N 日`、`完成「…」并留存可复核结果。`、`最多 10 轮`、`能力提示：`、`核查结果：`、`目标已登记`、`当前方案尚不满足执行条件`、`已存为草稿`、`去 SOP 页审阅`、`确认方案`；`RUNTIME_TERMS = ['cron','executor','uuid','glue','front-matter']` 断言工作台 DOM 不含这些词。
- 断言 `.ant-select`、`.ant-card` 结构（AntD 内部类）。

### 6.3 `e2e/workbench-legacy.helper.ts`（`openLegacyFlow`）

等 `workbench-legacy-toggle` 可见，用 `getByPlaceholder('例如：每周汇总项目状态并生成报告')` 判断展开态。**被 3 个 spec 使用**：`workbench-session-fullstack:198`、`hardening-browser:220/296/364`（后者由 `playwright.hardening.config.ts` 圈定，属权威套件）。

### 6.4 结论（e2e）

> 三个 spec 全部以 `LegacyFlow` 为前提，而工作区源码已删除它 ⇒ **当前 e2e 基线是红的，不能当作重构守卫**；它的价值是"契约形状"参考（哪些 testid/文案曾经被真浏览器验证过）。重构要么把 e2e 改写到新 UI（Composer 直发 + `workbench-center-timeline`），要么明确把 L4 标为 `skip` 并登记。

---

## 7. CSS 层

`WorkbenchPage.tsx:8`、`WorkbenchShell.tsx:8`、`WorkbenchCenter.tsx:7` 各 import 一份（`workbench-v2.css` / `console-v4.css`）。

| 文件 | 状态 | 工作台相关类 | 被测试/e2e 引用 |
|---|---|---|---|
| `src/styles/workbench-v2.css` | **未跟踪新文件**，145 行 / 132 个 `wb-ux-*·wb2-*·v4-*` 选择器 | `.v4-page`、`.wb-ux-shell`、`.wb-ux-col(-rail/-center/-inspector)`、`.wb-ux-drawer`、`.wb2-center-inner(--empty)`、`.v4-quick-grid.wb2-starters`、`.v4-quick-card`、`.wb-ux-composer-dock(--empty)`、`.wb2-composer*`、`.wb2-session-head*`、`.wb-ux-timeline*`、`.wb-ux-approval-*`、`.wb2-approval-*`、`.wb2-inspector`、`.wb2-stat*`、`.wb2-rail*`、`.wb2-session-row/-dot/-title/-meta/-time`、`.wb2-badge`、`.wb2-primary`、`.wb2-cta-token` | `primary-button-contrast.ux.test.ts:64` **按路径读整份文件**；`workbench-ux-visible-composer` 断 `wb-ux-shell`/`wb-ux-center-timeline`/`wb-ux-composer-dock`/`wb-ux-shell-mobile` 类名存在（**只断 DOM class，不断 CSS**） |
| `src/styles/acf-page-overrides.css` | 已跟踪 | 44 个工作台类；**14 个已无标记**：`.wb-ux-approval-actions` `.wb-ux-empty-body` `.wb-ux-empty-reason` `.wb-ux-lower` `.wb-ux-quick-card` `.wb-ux-quick-card-label` `.wb-ux-quick-card-prompt` `.wb-ux-quick-grid` `.wb-ux-rail-session` `.wb-ux-shell-compact` `.wb2-brand` `.wb2-lower` `.wb2-lower-card` `.wb2-message-bubble` | 无测试引用 |
| `src/styles/console-v4.css` | 已跟踪，**共享**（多页复用） | `.v4-workspace(--one/--two)`、`.v4-col`、`.v4-col-scroll`、`.v4-page-header`、`.v4-composer*`、`.v4-session-head*`、`.v4-conversation`、`.v4-timeline`、`.v4-msg*`、`.v4-fold`、`.v4-inspector*`、`.v4-quick-*`、`.v4-artifact-row` | `workbench-ux-visible-composer` 断 `v4-workspace`/`v4-workspace--one`/`v4-col`/`v4-col-scroll` |

`acf-tokens.css` 无 `wb-*` 类（只有变量）。

**CSS 契约**：文件名 `workbench-v2.css` + `.wb2-primary` / `.wb2-cta-token` 两条规则 = 硬约束（测试按路径 + 按正则读）。`.wb-ux-*` 仅测试钩子，可搬去别的文件但**类名不能改**（`workbench-ux-visible-composer` 断言类名）。

---

## 8. 全局守卫（对工作台的硬约束）

| 守卫 | 对工作台的具体约束 |
|---|---|
| `apps/admin-web/scripts/i18n-scan.mjs --check`（+ `--selftest`，`npm run lint:i18n` 第一段） | AST 扫 `src/**` 的 `JsxText`/`StringLiteral`/模板串里的 CJK，**`i18n-baseline.json` 中 workbench 相关条目数 = 0** ⇒ 工作台 17 个文件里出现**任何新的硬编码中文界面串即 exit 1**。排除面仅 `__tests__/`、`locales/`、`node_modules/`、`SKIP_FILES`(2 个 test-setup)。 |
| `apps/admin-web/scripts/i18n-key-check.mjs`（+ `i18n-key-baseline.json`） | 静态 `t('key')` 必须在 `zh.ts`/`en.ts` **双侧存在**；动态键文件必须登记。**`dynamicCallFiles` 已登记 `pages/WorkbenchPage.tsx` 与 `components/workbench/WorkbenchSessionRail.tsx`** ⇒ 这两个文件改名/移动必须同步基线，否则"未登记动态键文件"exit 1；同时 `allowedMissing` 必须保持空（新增缺键即红）。 |
| `i18n-migration-verify.test.tsx` | 独立口径（不信任 baseline）：`pages/WorkbenchPage.tsx` **必须存在**且零 CJK；其 `t(key)` 的 en 值零 CJK；en 词条值零全角标点（`workbench.` 前缀零容忍）；`npm run lint:i18n` 必须 exit 0。 |
| `webux-turnaround-i18n.test.ts` | `Object.keys(en) === Object.keys(zh)` 完全 parity（新增键必须双写）；`statusLabel` 三个映射函数的**中英逐字值**不可改。 |
| `primary-button-contrast.ux.test.ts` | `styles/workbench-v2.css` 必须存在，且 `.wb2-primary` / `.wb2-cta-token.ant-btn-primary` 必须用 `--color-cta*`，不得回到 `--wb2-green*`。 |
| `design-audit-shard-a.ux.test.ts` | **不覆盖工作台**（grep 零命中；它守 TaskList/TaskDetail/DAG/Dashboard/Login/MainLayout 源码形态）。 |
| `a11y-focus.test.tsx` | 间接：`/workbench` 是各角色首页落点（`homePathForRole`），Logo/Enter 回到 `/workbench`。 |
| `apps/admin-web/scripts/check-e2e-wiring.mjs` | 只管 `e2e/ux-*.spec.ts`，**不覆盖** workbench spec（所以 `workbench-preview.spec.ts` 的孤儿状态不会被拦）。 |

---

## 9. 结论

### 9.1 必须保留（重构的"红线"）

1. **可达 testid 59 个字面量 + 3 组动态族**（§3.1）——尤其 `workbench-page` / `workbench-shell` / `workbench-center-timeline` / `workbench-composer-input` / `workbench-send` / `workbench-stop` / `workbench-approval-card` / `workbench-approval-command` / `workbench-rail-session` / `workbench-rail-toggle` / `workbench-inspector-toggle`。
2. **250 个 i18n key 与其语义映射**（§4），`statusLabel.*` 的**值**尤其不能改（有逐字断言）。
3. **行为语义 12 条**（§2.4），其中不可妥协的：`ok:false` 不得 refresh 成假成功；`fromSeq=lastSeq`；`rescan/resync_required` 必须重建流；`grant-session` 只降级成一次 grant；终态本地 + 后端双拦截；Popconfirm 确认态不得直连 onCancel；`seedToken` 变化必清 draft；`parseArtifactUrl` 失败不渲染产物按钮。
4. **文件路径 17 处**（改名=连锁）：`pages/WorkbenchPage.tsx`、`hooks/workbench-form.ts`、`hooks/useWorkbenchSession.ts`、`hooks/workbench/useWorkbenchLiveSession.ts`、`api/workbench.ts`、`api/sse-client.ts`、`components/workbench/{WorkbenchComposer,WorkbenchInspector,WorkbenchTimeline,WorkbenchSessionRail,DesktopAgentStrip}.tsx`（5）、`pages/workbench/types-public.ts`、`pages/workbench/stream.ts`、`pages/workbench/session-status.ts`、`styles/workbench-v2.css`、`locales/{zh,en}.ts`（2）。**另加 2 处"只被基线记录"的路径**：`apps/admin-web/scripts/i18n-key-baseline.json` 的 `dynamicCallFiles` 指向 `pages/WorkbenchPage.tsx` 与 `components/workbench/WorkbenchSessionRail.tsx`。
5. **导出的公共符号**：`workbenchDraftPath`、`readStagedWorkbenchAttachments` / `clearStagedWorkbenchAttachments`（Composer）、`ComposerDraft` / `ComposerCadence`、`WorkbenchApprovalAction`、`WorkbenchShellProps`、`WorkbenchSessionView`、`sessionAnchor` / `readWorkbenchAnchor` / `persistWorkbenchAnchor`、`workbenchStreamQuery`、`isTerminalStatus` / `isRecoverableStatus`、`formatBytes` / `sessionFallbackTitle` / `statusTone`、`parseWorkbenchFrame` / `applyWorkbenchFrame` / `maxObservedSeq`。

### 9.2 可删结构（先退役其测试，再删代码）

| 目标 | 现状 | 删除前必须处理 |
|---|---|---|
| `pages/workbench/LegacyFlow.tsx`（151 行，零生产引用） | 死代码 | 无单测直接挂它；但 3 个 e2e 通过 `openLegacyFlow` 依赖它 |
| `WorkbenchPlanSection.tsx`（89） / `WorkbenchRecordsSection.tsx`（41） / `WorkbenchSessionAction.tsx`（53） / `WorkbenchSubmitSection.tsx`（98） / `WorkbenchSessionPanel.tsx`（296） | **LegacyFlow 已删（`373a5a60`），这 5 个仍在**：生产 0 import；SubmitSection 被 3 个测试、SessionPanel 被 2 个测试直接挂载；Plan/Records 连测试都没有。完整证据与两条出路见 §9.4 | `workbench-approval-status*.test.tsx`(2)、`workbench-resume-panel.test.tsx`、`positioning-ux-overhaul` 的 WORK-BUSINESS 段；50 个孤儿词条（`workbench.card.*` / `workbench.history.*` / `workbench.approval.{alert,keyLabel,link,status,submittedNext}` / `workbench.confirm.*` / `workbench.{sopId,slug,sopLink*}`）；`i18n-key-check` 只查"用→有定义"，删键后需跑 `lint:i18n` 确认基线无反向依赖 |
| 27 个 legacy-only testid（§3.2） | 不可达 | 同上 |
| `acf-page-overrides.css` 14 个无标记类（含 `.wb-ux-lower` `.wb2-lower` `.wb2-message-bubble` `.wb-ux-shell-compact`） | 死 CSS | 无引用，可直接删 |
| `e2e/workbench-preview.spec.ts` + `e2e/workbench-legacy.helper.ts` | 孤儿/已脱节 | 若保留 helper，`hardening-browser.spec.ts` 三处会连带失败 |
| `workbench-v2.css` 内 `.v4-quick-*` 之外的重复分面 | 与 `console-v4.css` 有重叠 | 需先确认 `console-v4.css` 覆盖同等形态（它被多页共享，改它会外溢） |

### 9.3 高风险点（会连锁失败）

1. **改任何 `vi.mock` 目标文件名** → `hooks/workbench-form`、`hooks/useWorkbenchSession`、`api/workbench`、`api/sse-client`、`hooks/workbench/useWorkbenchLiveSession` 共 5 条路径、**12 个测试文件**连锁（`agent-session-live-session`、`bizcard-main-path`、`diagwb-workbench-main-path`、`positioning-ux-overhaul`、`webux-turnaround-fallback`、`workbench-approval-result`、`workbench-live-contract`、`workbench-page-contract`、`workbench-resume-refresh`、`workbench-session-guards`、`workbench-sse-resume`、`workbench-ux-visible-composer`）。改目录（如把 hook 收进 `hooks/workbench/*`）必须先批量改 mock 字面量。
2. **mock 返回对象是"逐字段写死"的**（`workbench-ux-visible-composer:47`、`webux-turnaround-fallback:37`）⇒ **给 hook 返回值加字段不必改测试，删字段/改名字必红**（TypeScript 不查 mock，运行期才炸）。
3. **源码文本级断言会"变绿而不是变红"**：`webux-turnaround-chat-input.test.ts:39` 读 `src/pages/WorkbenchPage.tsx` 断言 `startChat` 载荷无 `kind`；若把 `startChat` 调用搬到 `WorkbenchCenter` 或 hook，两条 `not.toContain` 会**恒真通过**（仓库自己在 `design-audit-shard-a.ux.test.ts:41-50` 记录过这个坑）。重构后必须把这条钉子重指到新调用点。
4. **`i18n-migration-verify` 的 `expected:45` 是元数据**，实际只断言"文件存在 + 零 CJK + t(key) 双端齐全"；但**文件路径写死** ⇒ `pages/WorkbenchPage.tsx` 移动即红（`existsSync` 断言先挂）。
5. **`workbench-v2.css` 被测试按路径读**（`primary-button-contrast.ux.test.ts:64`）：改名/拆分成多份 → 该测试读到空串 → `.wb2-primary 规则缺失` 红。
6. **`i18n-key-baseline.json` 的 `dynamicCallFiles`** 已含 `pages/WorkbenchPage.tsx`、`components/workbench/WorkbenchSessionRail.tsx`：移动/改名不同步基线 → `lint:i18n` exit 1（而 `i18n-migration-verify` 又要求 `lint:i18n` exit 0，双重红）。反向也成立：新文件若引入 `t(变量)` 必须登记。
7. **`page-header` testid 是全局钩子**（WorkbenchShell 也渲染一份）：`a11y-focus` / `main-layout-sider` 等用 `getByTestId('page-header')`，工作台若改成别的 id 或保留两份，可能触发 `getAllByTestId` 冲突。
8. **`workbench-composer-file` 有两个同名隐藏 input**（Composer:492 桌面桥、:519 浏览器）：测试用 `getByTestId` 单数取值，重构若把两个都常驻渲染会变成 "multiple elements" 红。
9. **`WorkbenchComposer` 的 ref 语义**：`seedToken`/`lastSeedTokenRef`（:155-174）是"新建任务清空 draft"的唯一机制，改成受控组件或 `key` 重挂会同时打破 `workbench-composer-draft-reset` 两条。
10. **e2e 现状红 vs CI 绿**：`workbench-*` spec 未被任何 CI job 引用，`fullstack-verify-workbench.sh` 是手动编排 ⇒ 重构期间**没有任何 L4 保护网**；只能靠 §5 的 157 条单测（第 2 级）。

---

### 9.4 V5 收敛后的现状与「这 5 个组件删不删」（2026-12-04 评估）

**结论：暂不删，先把它变成"看得见的未挂载"。** 2026-12-04 经用户确认为**有意下线**（不是 V5 收敛时漏掉的），决定「保留现状、后续开发再定去留」。理由不是"删了会编译失败"——删了不会；而是删掉会让一条**已断的功能链**从"可见残留"变成"不可见"，后人既看不出这里曾经有什么，也看不出它是断的。

#### 证据（4 项机械核对，均可复跑）

| 核对项 | 方法 | 结果 |
|---|---|---|
| 生产 import | `grep -rn <组件名> apps/admin-web/src --include=*.ts{,x}` 排除 `__tests__` 与自身 | 5 个组件**全部 0 处**生产 import（`WorkbenchSessionActionResult*` 是同名前缀类型，出自 `pages/workbench/types.ts` 与 `types/generated/api-types.ts`，与组件无关） |
| 测试依赖 | 同上，查 `src/__tests__` | `SubmitSection`：`positioning-ux-overhaul`(108) / `workbench-approval-status`(26) / `workbench-approval-status-honest`(23)；`SessionPanel`：`positioning-ux-overhaul`(206) / `workbench-resume-panel`(53,62,73)；`Plan/Records/Action`：**0 处** |
| 词条存活 | 抽 56 个 `t()` 键，查 `src`（排除 `locales/`、`__tests__`、这 5 个文件） | **50 个孤儿**（只有词条表 + 这 5 个文件在用）；仍活的 6 个属别的语义：`workbench.session.id`→`WorkbenchCenter`、`workbench.session.status`→`useWorkbenchLiveSession`、`workbench.session.terminal`→`useWorkbenchSession`、`security.session.refresh`/`sopFromVideo.sessions.pick`/`i18next` 是跨模块顺带命中。V5 的 Inspector 用的是另一套键（`workbench.inspector.*` / `workbench.v2.*`） |
| 上游入口 | `useWorkbenchForm` 的 `handleConfirm` / `handleConvertToSop`、`api/workbench.commitPlan` / `convertSessionToSop` | **全仓零调用方**。页面只消费 `form.result` / `form.submittedInput` / `form.previewFromDraft` / `form.commitResult`（后者只用于算会话锚点）。`handleSend` 只做 preview + 起会话，**不 commit** |

#### 这意味着什么（不是"冗余代码"，是"断链"）

V5 的 `/workbench` 只剩两件事：**提问出方案卡（preview）** 与 **跑会话**。原双轨里的「确认方案 → `commitPlan` 落库 → 出审批单（ADR-045）→ `convertSessionToSop` 生成 SOP 草稿」整条链：

- 后端 API 在、hook 逻辑在（连 `approvalStatus = commitResult?.approvalStatus ?? (approvalKey ? 'submitted' : 'not_requested')` 的判断都在）、
- **UI 入口不在**——`workbench-submitted-for-review` 这个 testid 全仓只出现在 `WorkbenchSubmitSection.tsx:65`。

所以这三个测试不是"测废代码"，而是**在给一段没有用户可达路径的行为守文案口径**。它们的存在是前一轮有意识的选择（`workbench-approval-status.test.tsx` 头注释原话：「单一流程下线了旧版 commit UI；这些断言改为直接渲染展示组件」）。

#### 两条出路（将来要收口时选一条，别停在中间）

**A. 恢复入口**（若产品仍要"对话产出 SOP 草稿"）：把 `SubmitSection`+`SessionPanel` 接回 V5，锚点是 `commitResult` → 一个"确认并提交审阅"动作位；同时 `WorkbenchRecordsSection` 可作为 Inspector 说明页的历史段。

**B. 彻底移除**（若确认只走 SOP 页手工/模板创建）：按此顺序，缺一即红：

1. 退役测试：`workbench-approval-status.test.tsx`、`workbench-approval-status-honest.test.tsx`、`workbench-resume-panel.test.tsx` 整文件；`positioning-ux-overhaul.test.tsx` 只删 WORK-BUSINESS 段（108-206 区间的 SubmitSection/SessionPanel 挂载），保留其余 6 例；
2. 删 5 个组件文件；
3. 删 50 个孤儿词条（zh/en 成对），跑 `npm run lint:i18n` 确认基线无反向依赖；
4. 删 `useWorkbenchForm` 的 committing/commitError/commitResult/records/hasFail/canConfirm/approvalKey/approvalStatus/handleConfirm/handleConvertToSop 与 `api/workbench` 的 `commitPlan`/`convertSessionToSop`——**注意 `commitResult` 还参与 `sessionAnchor` 换算与 localStorage 恢复（`workbench.commitResult` 键），这条要单独评估，不能顺手删**；
5. 改本文 §2.4 提交通报行、§5.2、§9.1/§9.2，以及 §3.2 legacy testid 表。

本轮已做的最小动作（不进 B 也不进 A）：5 个组件文件头加「状态：未挂载」标注，含各自的引用面与删除前置，避免下一个人再从零 grep 一遍。

---

## 附：可复现命令

```bash
cd /data/project/AutoCodeFlow/apps/admin-web
# 单测（当前 27 文件 / 157 用例全绿）
npx vitest run src/__tests__/workbench-*.test.ts* src/__tests__/webux-turnaround-*.test.ts* \
  src/__tests__/diagwb-workbench-main-path.test.tsx src/__tests__/positioning-ux-overhaul.test.tsx \
  src/__tests__/bizcard-main-path.test.tsx src/__tests__/i18n-migration-verify.test.tsx \
  src/__tests__/primary-button-contrast.ux.test.ts src/__tests__/a11y-focus.test.tsx \
  src/__tests__/design-audit-shard-a.ux.test.ts src/pages/workbench/*.test.ts
# 守卫
npm run lint:i18n
node scripts/i18n-key-check.mjs --json | grep -i workbench
# e2e（需先编排真栈；当前预期失败，见 §6.4）
bash ../../scripts/fullstack-verify-workbench.sh
```
