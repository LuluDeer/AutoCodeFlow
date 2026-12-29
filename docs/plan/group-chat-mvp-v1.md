# 群聊 MVP（群 + 数字员工）契约 v1

> 状态：Wave 62 冻结合同 · 2026-12-29 · 净室借鉴 R16 群聊结构 + 复用主仓 `employee-roundtable` 的唤醒谓词/投递信封/预览 · 只借思路不复制代码。

## 0. 目标与非目标

- 目标：常驻群（human + employee 成员）、群消息流（@ / 回复 / 私语 / toMemberIds / important）、发送前受众预览、被唤醒数字员工回帖、群级未读/已读游标、群内消息转待受理委派（pending→accept 不变）。
- 非目标：移动端壳、外部 IM 网关、Thread 子回复、文件上传、实时 SSE（本波用轮询/刷新）、群内审批卡、自动多人辩论（用圆桌）。

## 1. 数据模型（迁移 `1790000000461-AddChatGroups.ts`，next free `1790000000462`）

- `chat_groups`：`id uuid pk`、`name varchar(120)`、`description text null`、`project_id uuid null`、`created_by varchar(64)`（`user:<id>`）、`status varchar(16) default 'active'`（`active|archived`）、`last_message_at timestamptz null`、`created_at`、`updated_at`。
- `chat_group_members`：`id uuid pk`、`group_id uuid fk cascade`、`member_type varchar(16)`（`human|employee`）、`member_key varchar(120)`（`user:<id>` / `employee:<employeeUuid>`）、`member_ref varchar(80)`、`display_name varchar(120)`、`role_label varchar(64) null`、`listen_mode varchar(16) default 'active'`（`active|passive`）、`notification_level varchar(16) default 'all'`（`all|important|none`）、`active boolean default true`、`last_read_seq bigint default 0`、`joined_at timestamptz`；UNIQUE `(group_id, member_key)`。
- `chat_group_messages`：`id uuid pk`、`group_id uuid fk cascade`、`seq bigint`（群内递增，从 1 起）、`sender_type varchar(16)`（`human|employee|system`）、`sender_key varchar(120)`、`sender_label varchar(120)`、`content text`、`mode varchar(16) default 'request'`（`request|notice`）、`mentioned_member_keys jsonb default []`、`mention_all bool default false`、`whisper_to_member_keys jsonb null`、`to_member_keys jsonb null`、`reply_to_message_id uuid null`、`important bool default false`、`created_at`；UNIQUE `(group_id, seq)`；INDEX `(group_id, seq DESC)`。
- up/down 对称、IF [NOT] EXISTS/IF EXISTS；所有 Named index/constraint 叫明确名字（`uq_chat_group_members_group_member`、`uq_chat_group_messages_group_seq`、`idx_chat_group_messages_group_seq`）。

## 2. 后端模块 `apps/admin-api/src/modules/group-chat/`

- 控制器 `@Controller("chat-groups")`，`@UseGuards(JwtAuthGuard)` + 类级 `@Roles(UserRole.ADMIN, UserRole.USER)`（对齐 roundtable.controller.ts；写端点不挂 @WriteGuard 避免与 @Roles 冲突）。
- 模块 `GroupChatModule` 注册进 `app.module.ts`；可 import `AiModule`（`AiService` 为 optional），`EmployeeDelegationModule`（转委派用 `EmployeeDelegationService.propose`）。**不** import `EmployeeRoundtableModule`；唤醒/预览/信封直接 import 纯函数文件：`../employee-roundtable/wake-recipients.util`、`../employee-roundtable/roundtable-delivery-envelope`（这些是纯函数，无 DI，不构成模块边）。
- 唤醒语义直接复用 `selectWakeRecipients(message, roster)`：roster 的 `memberId` 即 `memberKey`（`user:<id>` / `employee:<uuid>`）；`kind` 从 memberType 映射；发送者记为 `senderId = senderKey`；`mentionedMemberIds = mentionedMemberKeys`；`replyToMemberId` = 被回复消息的 `senderKey`。洪峰降级：近 60s 消息数 ≥ 20 时把 active 的 `listenMode` 临时视作 `passive`（`resolveEffectiveListenMode` 同款常量），preview 与唤醒共用同一份 effective roster。

### 端点（base `/api/chat-groups`，JWT）

1. `GET /` → `{ items: ChatGroupSummary[] }`（可见性：active 成员、创建者或 ADMIN；按 `lastMessageAt` desc nulls last, `updatedAt` desc）。
   - `ChatGroupSummary = { id, name, description: string|null, status: 'active'|'archived', memberCount: number, unreadCount: number, lastMessageAt: string|null, lastMessagePreview: string|null, createdAt, updatedAt }`
2. `POST /` body `{ name, description?, memberUserIds?: number[], memberEmployeeIds?: string[] }` → 201 `ChatGroupDetail`（创建者自动入群为 human；员工按 `employee.name` 填 displayName，归档员工拒绝 400；不存在用户/员工 400/404）。
3. `GET /:id` → `ChatGroupDetail = ChatGroupSummary & { members: ChatGroupMember[] }`。
   - `ChatGroupMember = { id, memberType: 'human'|'employee', memberKey, memberRef, displayName, roleLabel: string|null, listenMode: 'active'|'passive', notificationLevel: 'all'|'important'|'none', active: boolean, lastReadSeq: number }`
4. `PATCH /:id` body `{ name?, description? }` → `ChatGroupDetail`。
5. `POST /:id/archive` → `ChatGroupDetail`（status='archived'；归档群只读）。
6. `POST /:id/members` body `{ memberType: 'human'|'employee', memberRef: string|number, roleLabel?, listenMode?, notificationLevel? }` → `ChatGroupDetail`；已存在的重新激活（`active=true`）；新成员 joined read seq = 当前最大 seq。
7. `PATCH /:id/members/:memberKey` body `{ listenMode?, notificationLevel?, active? }` → `ChatGroupMember`。
8. `DELETE /:id/members/:memberKey` → `{ ok: true }`（软移除：active=false）。
9. `GET /:id/messages?afterSeq=&beforeSeq=&limit=&q=` → `{ items: ChatGroupMessage[], lastSeq: number, hasMore: boolean }`（默认 limit 50，上限 200；按 seq desc 取再正序返回；`q` 对 content ILIKE 转义；私语消息仅 sender 与 whisper 收件人可见）。
   - `ChatGroupMessage = { id, seq, senderType: 'human'|'employee'|'system', senderKey, senderLabel, content, mode: 'request'|'notice', mentionedMemberKeys: string[], mentionAll: boolean, whisperToMemberKeys: string[]|null, toMemberKeys: string[]|null, replyToMessageId: string|null, important: boolean, createdAt }`
10. `POST /:id/messages` body `{ content (1..8000), mentionedMemberKeys?: string[], mentionAll?: boolean, whisperToMemberKeys?: string[], toMemberKeys?: string[], replyToMessageId?: string, important?: boolean }` → 201 `{ message: ChatGroupMessage, replies: ChatGroupMessage[], wakeMemberKeys: string[] }`。
    - 发送者必须是群 active human 成员（ADMIN 也可）；非成员 403；`memberKey` 引用未知成员 400；`senderKey = user:<id>`。
    - 写消息后：计算唤醒集（含员工 + 人类）；对每个被唤醒的 employee 成员生成一条回帖（`senderType='employee'`，`senderKey=employee:<uuid>`，`senderLabel=displayName`，若原消息为私语则回复也带相同 `whisperToMemberKeys`；可引用 `replyToMessageId=原消息 id`），同步生成并插入（后续 seq 递增，`sender_label`），返回 `replies`。AI 调用：`AiService.chatMultimodal`（@Optional）失败或未配置时写入 deterministic 兜底回复（短文本、标注为离线兜底），不得抛错阻塞主消息。系统 notice 消息（`mode='notice'`）不唤醒任何员工、不产生待办/委派。
    - 未指定 toMemberKeys 的 employee 发送方：不唤醒（沿用谓词：员工群发必须显式收件人/@/回复/@all）。
11. `POST /:id/recipients/preview` body `{ mentionedMemberKeys?, mentionAll?, whisperToMemberKeys?, toMemberKeys?, important?, content? }` → `{ directed: boolean, everyone: boolean, recipientIds: string[], activeIds: string[], blockedCount: number, incomplete: boolean, unknownMemberKeys: string[] }`（复用 `previewRoundtableRecipients` 同款语义；`activeIds` 只含会被唤醒的成员；未知成员计入 `unknownMemberKeys`）。
12. `GET /:id/read-cursor` → `{ groupId, lastReadSeq, unreadCount }`；`POST /:id/read-cursor` body `{ seq }` → 同形（GREATEST 单调、幂等；unread = 对当前用户可见且 `seq > lastReadSeq` 且 senderKey != 自己的消息条数）。
13. `POST /:id/messages/:messageId/delegate` body `{ fromEmployeeId, toEmployeeId, title?, expectedOutcome? }` → `{ delegationId, status: 'pending' }`（两者必须都是群 active employee 成员且不同；title 默认 `message.content.slice(0,60)`；handoffNote 含群名 + 消息正文片段；调用 `EmployeeDelegationService.propose`，保留 pending→accept 人工受理闸；重复调用同一消息+同一 toEmployeeId 幂等返回已有 Delegation 或 409？——本版：同一 (messageId,toEmployeeId) 再做一次会新建，报表声明；也可以做幂等更好：若已有同 to 的 delegation 链接到该消息则返回既有）。

### 审计动作（字面量，`audit.log` fail-open）

- `chat_group.create`（resource `chat_group`，resourceId group.id）、`chat_group.member_update`（add/update/remove 共用，detail 记 action/memberKey）、`chat_group.archive`、`chat_group.message_delegate`。`POST /:id/messages` 不写审计（高频）。

### 唤醒/回帖/预览纯函数（新建 `group-chat-wake.util.ts`，若与 service 合并也可）

- `buildGroupRoster(members, recentMessageCount, policy?)` → `{ memberKey, kind, listenMode(effective), notificationLevel, active }[]`；`resolveGroupPreview(...)` 与发送用同一份 effective roster。
- `resolveGroupRecipients(input, roster)` 返回 `{ wakeKeys, preview }`；`wakeKeys` 里 employee 子集驱动回帖。

## 3. 前端（admin-web）

- 页面目录 `apps/admin-web/src/pages/chat-groups/`：`ChatGroupsPage.tsx`（左群列表 + 新建群 modal[名称/描述/选人/选员工] + 未读徽标；空态；选中群 `/chat-groups/:groupId` 或 query `?groupId=`）+ 详情（消息流气泡：human 右/employee 左/system 居中；@ 提及 chip；私语标注「仅 @x 可见」；时间；发送者标签与角色；回复条；底部 composer[textarea + 成员 @ 选择 + 预览「将通知 N 人」+ 发送中/失败重试]；右侧成员抽屉[加成员、改 listenMode / notificationLevel / 移除]；消息气泡操作「回复」「转为委派」[选 from/to 员工]；已读：加载到最后一条后 ack）。轮询每 5s 拉最新消息（可简单实现）。
- API 客户端 `apps/admin-web/src/api/chatGroups.ts`：**不要在该文件声明顶层 interface/type**（`check-web-type-drift` 只扫 `api/*.ts` 顶格类型声明）；类型放 `pages/chat-groups/chatGroupTypes.ts`，api 文件只 import/导出函数和 re-export type。导出：`listChatGroups`、`createChatGroup`、`getChatGroup`、`updateChatGroup`、`archiveChatGroup`、`addChatGroupMember`、`updateChatGroupMember`、`removeChatGroupMember`、`listChatGroupMessages`、`postChatGroupMessage`、`previewChatGroupRecipients`、`getChatGroupReadCursor`、`ackChatGroupRead`、`delegateChatGroupMessage`。`api/chatGroups.ts` 用 `client` from `./client`。
- 路由：`apps/admin-web/src/router.tsx` 在 roundtables 附近加 `{ path: 'chat-groups', element: gatedPage([], () => import('./pages/chat-groups/ChatGroupsPage')) }`；`routes/route-registry.ts` 加 `/chat-groups`（labelKey `nav.chatGroups`，descriptionKey `palette.pageNav.chatGroupsDesc`，sidebar/palette true，adminOnly false，shellVisible ['admin','user']）；`layouts/buildShellMenu.tsx` 加 `/chat-groups` 图标（`MessageOutlined` 或 `TeamOutlined`）；shell.zh/en 加 nav 两个 key。
- i18n：新组 `apps/admin-web/src/locales/groups/chatGroups.zh.ts` / `.en.ts`（键 `chatGroups.*`，并在 `locales/zh.ts`、`locales/en.ts` import + spread）。至少供工作台 rail 使用的 `chatGroups.rail.title`、`chatGroups.rail.empty`、`chatGroups.rail.unreadAria` 也放这里。
- 工作台 rail 入口（另一 fork 做）：不新建页面，只在 `WorkbenchSessionRail` 顶部/「我的员工」附近挂一个「群聊」分区入口（显示 N 个群/未读合计，点击跳 `/chat-groups` 或首个有未读的群），数据来自 `listChatGroups()`。

## 4. 验收口径

- admin-api：tsc 0 错；新模块 jest（service/controller/wake 纯函数，假仓储）通过；相邻 route-authz-matrix / write-guard-coverage / app-module-di-graph / migrations.spec 通过；check:module-cycles 不新增环。
- admin-web：tsc 0 错；vitest 新页面/纯函数测试通过；`check:web-type-drift` / `check:web-type-field-drift` 不新增红；`lint:i18n` + `gen-i18n-units --check` 通过；build:web 通过。
- 主 agent 收口：PLAN-CLAIMS 迁移 461、audit.md 4 个 action + auditMeta + audit.zh/en 标签、rest-api.md `/chat-groups` 域 + 头部计数、openapi 待活体、handoff。