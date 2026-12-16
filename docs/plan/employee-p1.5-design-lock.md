# 数字员工 P1.5 设计锁：双模式三界面与工作台驾驶舱最小面

> **受众**：P1.5 前端实现 agent、设计评审人、产品负责人。
> **状态**：草稿 · **最后核对**：2026-12-14
> 锁定 P1 已交付界面的收敛规则与 P1.5 驾驶舱最小面；只写设计，不含实现，不改后端契约。

---

## 0. 锁什么、不锁什么

### 0.1 一页结论

| 界面 | 使用者 | P1.5 落点 | 主结构 | 回答的问题 |
|---|---|---|---|---|
| **聊天模式** | 业务人员 | `/workbench`（`#workbench?employeeId=<uuid>`） | 联系人栏 + 会话主区 + 详情抽屉 | 它帮我做完了吗？它要我决定什么？ |
| **工作台模式** | 员工主人 / 主管（P1.5 先由 ADMIN 兼） | `/workbench?view=cockpit&section=clones` | 分组导航 + 四个只读面板 | 我的人都在干什么？谁卡住了？ |
| **治理面** | ADMIN | `/employees`、`/employees/:id`、`/employee-decisions`、`/client-employees` | 既有页面 + 员工详情内嵌分区 | 编制、授权、裁决、审计是否合规？ |

P1.5 **不新增一级路由**：工作台模式是 `/workbench` 的一个视图状态；「待裁决」深链仍走既有 `/employee-decisions`。聊天与工作台不是同一界面的两种皮肤，页面壳、导航层级和视觉密度分别锁定。

### 0.2 事实源与优先级

| 事实 | 文档 / 代码 | 本锁怎么用 |
|---|---|---|
| 双模式、三界面、状态与指标 | [数字员工组织模型 v1](digital-employee-org-model-v1.md) §3 / §5 / §6 / §12 | 产品语义与角色边界 |
| P1 聊天三类消息与待裁决视图 | [P1 任务书](employee-clone-p1-tasks.md) §6 S3、§7 S4 | 消息类型、深链、既有入口 |
| P2-A 工作项字段与状态机 | [P2 任务书](employee-business-object-lease-p2-tasks.md) §2 / §3 | 工作项面板列与筛选 |
| P3-A 组织树读面 | [P3-A 任务书](employee-grade-org-p3-tasks.md) §2.2 | 组织树面板列与交互 |
| 工作台既有行为契约 | [工作台契约](../design/workbench-contract.md) | `/workbench` 壳层、三栏 / 两栏 / 单栏基线 |
| 运行时 token（唯一事实源） | `apps/admin-web/src/styles/acf-tokens.css` | 颜色、字号、间距、圆角、阴影、动效 |
| token 程序化镜像 | `apps/admin-web/src/theme/tokens.ts` | antd ConfigProvider / TS 常量 |
| 品牌上游 | [设计系统 MASTER](../../design-system/autocodeflow/MASTER.md)、[品牌规范](../../design-system/brand/README.md) | 色板与标识；与运行时冲突时以 `acf-tokens.css` 为准 |

### 0.3 四条硬原则

1. **入口有依据**：只允许本文件 §1.5 列出的收敛动作；新增页面、菜单或二级路由一律不进入 P1.5。
2. **状态可追溯**：每个状态必须能指向一个真实字段（session / clone / decision / work_item）；数据缺失时显示「未知」或不显示，禁止装饰性状态。
3. **一套 token**：所有视觉值只允许来自 `acf-tokens.css` 的 `--acf-*`；页面不得出现裸 hex、临时字号、临时圆角或新 token。
4. **聊天不露执行细节**：主消息流不出现 step、tool call、plan card、token 数、RU 消耗、trace id；这些只存在于「详情」抽屉。

---

## 1. 双模式三界面 IA 与导航

### 1.1 角色 × 界面矩阵

| 角色 | 主界面 | 默认落点 | 可见入口 | 不可见 |
|---|---|---|---|---|
| 业务人员 | 聊天 | `/workbench` 聊天视图 | 我的员工、我的会话、发现员工 | 驾驶舱、其他用户会话、成本 |
| 员工主人 / 主管 | 工作台 | `/workbench?view=cockpit` | 四个面板、待裁决深链 | 下属分身的私人对话内容 |
| ADMIN | 治理面 + 驾驶舱 | `/employees` | 员工、授权、裁决、审计、客户端员工 | 无业务必要不展开业务内容 |
| 平台运维 | 执行中心 | `/executions` 等既有页面 | 调度、执行器、失败与积压 | 员工对话内容 |

P1.5 首版驾驶舱只对 ADMIN 开放（P1 的裁决与授权均 ADMIN；Q-16 员工主人/主管双角色尚未拍板）。Q-16 拍板后只改 `shellVisible` 的角色集合，不改布局与组件。

### 1.2 聊天模式（业务人员）

```text
/workbench（聊天视图）
├─ 左栏 280px：我的员工（联系人，不是会话列表）
│  ├─ 搜索 / 发现员工
│  ├─ 联系人 A（一个员工一个条目）
│  │   └─ 我与 A 的历史会话（折叠，默认 5 条）
│  └─ 通用助手（0 号员工，原通用工作台会话，可折叠）
├─ 主区：会话头（员工名 + 状态 + 详情）+ 消息流 + Composer
└─ 右栏 / Drawer：详情（step / tool / 产物 / 耗时 / 成本，按需打开）
```

**联系人行规格**（替换 `WorkbenchEmployeeSection` 现有行的视觉，不换数据与测试钩子）：

| 区域 | 内容 | 规格 |
|---|---|---|
| 头像 | 姓名首字圆形块 | 32×32；背景 `--acf-color-neutral-bg`；文字 14 / 600 |
| 主行 | 员工姓名 + 真实状态 | 姓名 14 / `--acf-font-md` / 600；状态 12 / `--acf-font-xs`，图标 + 文案，取数见 §3.1 |
| 次行 | 岗位头衔；无则「员工」 | 12 / `--acf-color-text-secondary`；不显示 token、步骤数 |
| 尾部 | 待裁决角标、收藏星标 | 角标只在真实计数 > 0 时出现；星标按钮点击区 24×24 |
| 行高 / 内边距 | 56px / `8px 12px` | 选中态背景 `--acf-color-accent-soft`，左侧 2px `--acf-color-primary` 竖线 |
| 能力数 / 剩余次数 | 次行 12px 次要信息 | 保留 `workbench-employee-capabilities` / `workbench-employee-remaining` 数据与 testid；空间不足时剩余次数进 tooltip，不占主行 |

**排序与分组**：① 有真实「等你决定」计数的联系人优先；② 收藏优先；③ `lastActiveAt` 倒序；④ 同优先级按姓名本地化排序。没有计数来源时不得伪造角标，按②③④排序。

**会话历史**：收起在联系人下方，默认最多 5 条；`workbench-employee-history` 三态沿用现有实现；「查看全部」进入该员工的历史会话列表（仍在左栏展开，不新建页面）。`workbench-rail-session` 只服务「通用助手」分组，不混入员工会话。

**首屏空态**：没有已授权员工时，联系人组必须显示空态「还没有可用员工」+「发现员工」按钮（即使列表为空也渲染组头）；没有选中员工时，主区显示「选择一位员工开始」+ 最近联系人快捷入口。不得用大插画或营销文案。

### 1.3 工作台模式（员工主人 / 主管）

```text
/workbench?view=cockpit&section=clones|decisions|work-items|org
├─ 顶部模式开关：聊天 / 驾驶舱（仅 ADMIN 可见）
├─ 左侧 200px：分身台账 / 待裁决 / 工作项 / 组织树
└─ 主区：面板标题（16 / 600）+ 数量（13 次要）+ 筛选 + 表格 / 树 + 分页
```

- **入口**：`/workbench` 页面头部的分段控件「聊天 / 驾驶舱」。USER 不渲染该控件；USER 直接访问 `?view=cockpit` 时重定向回聊天并提示无权限，不显示空白驾驶舱。
- **默认面板**：`section=clones`；`section` 非法时回退 `clones`。筛选、页码写入 URL，刷新可恢复；切换面板保留各面板自己的筛选状态。
- **待裁决面板只做预览**：显示前 5 条 `status=proposed`，行点击跳 `/employee-decisions?decisionId=<id>`，复用 S4 抽屉；不在驾驶舱复制第二套裁决表单。
- **工作项面板只读**：行展开显示 `acceptanceCriteria` 摘要与时间戳，不新建工作项详情页；P2-C 的冲突写入仍走聊天 `ask`。
- **组织树只读**：节点点击进入既有 `/employees/:id`；不提供拖拽、内联编辑或新建关系。

### 1.4 治理面（ADMIN）

| 页面 | P1.5 动作 | 不做什么 |
|---|---|---|
| `/employees` | 保持列表 / 筛选；P3-A 后增加「级别」「主管」列（≥1440 显示，<1440 收进紧凑列） | 不改现有搜索与归档动作 |
| `/employees/:id` | 在既有「授权与权限」Tab 内嵌「分身（只读）」分区：业务人员、状态、最近活跃、待裁决入口、暂停 / 恢复 | 不新增第 7 个 Tab；保持现有六 Tab 结构（概览 / 授权 / 工作项 / 组织 / 使用 / 审计）不动 |
| `/employee-decisions` | 作为待裁决唯一事实页；列名在有读模型后显示员工名 / 分身名；状态色改用 token | 不在驾驶舱复制裁决表单 |
| `/client-employees` | 保持工位状态读面 | 不与员工列表合并，不冒充员工状态 |

**员工详情「分身」分区空态**：显示「该员工还没有分身；业务人员首次发起会话时自动创建」+ 「去授权与权限」锚点。P1 S1 的 `getOrCreateClone` 就是创建路径，治理面不新增手工创建按钮。

### 1.5 P1 已落地入口收敛清单

| 现有入口 | 现状 | P1.5 收敛到 | 保留的钩子 / 地址 |
|---|---|---|---|
| `/workbench` 的 `WorkbenchEmployeeSection` | 左栏「我的员工」分区，行含能力数 / 剩余次数 | 聊天联系人栏，主行只保留姓名 / 状态 / 待裁决 | `workbench-employees`、`workbench-rail-employee` |
| `/workbench#workbench?employeeId=<uuid>` | C2 员工深链，解析后进入草稿态 | 聊天视图选中该联系人 | hash 语法不变；无效目标沿用现有错误条 |
| `/workbench` 的「最近会话」 | 顶层会话列表 | 「通用助手（0 号员工）」分组；员工会话收进联系人下 | `workbench-rail-session` 仅用于通用助手 |
| `workbench-employee-history` | 当前员工历史会话三态 | 联系人下方折叠历史 | 行钩子 `workbench-employee-history-row` 不变 |
| `EmployeeDecisionBadge`（员工详情） | 待裁决角标入口 | 治理面待裁决入口 | 目标 `/employee-decisions?employeeId=<id>` |
| `/employee-decisions`（S4） | 列表 + 抽屉；员工 / 分身列显示短 UUID | 待裁决唯一事实页；有名称读模型后替换短码，否则保留短码 + 完整 ID title | `employee-decisions-page`、`decision-status-filter` |
| `decisionDeepLink()` / `acf:open-employee-decision`（桌面） | 打开 `/employee-decisions?decisionId=<id>` | 聊天 `ask` 卡唯一操作出口 | URL 与事件名不变 |
| `/client-employees` | 客户端员工工位列表 | 治理面只读工位状态 | 路由与列表不动 |
| `/employees` / `/employees/:id` | 员工 CRUD / 六 Tab | 治理面；详情内嵌分身分区 | 六 Tab 与路由不动 |
| `/workbench` 通用会话 | 通用 agent 工作台 | 「通用助手（0 号员工）」；不参与员工状态 | 现有会话行为不变 |

---

## 2. 消息三类（text / receipt / ask）

### 2.1 通用消息行

| 项 | 锁定值 |
|---|---|
| 结构 | 头像 28 + 消息体 + 元信息（发送者 / 时间 12）+ 可选动作；头像不加载真实人脸 |
| 最大宽度 | 桌面 560px；≤1024 为 78%；≤760 为 `calc(100% - 48px)` |
| 间距 | 消息间 16；同一发送者连续消息间 4；消息体内边距 12 / 16 |
| 正文 | 14 / 1.62 / `--acf-color-text`；中文与英文同一字号 |
| 元信息 | 12 / `--acf-color-text-tertiary`；时间只在有真实时间戳时显示 |
| 详情 | 每条 receipt / ask 右下角「详情」；只打开既有 `WorkbenchInspector` / `SessionInspector`，不在气泡内展开 trace |
| 兼容 | 无 `displayKind` 的消息按 `text` 渲染；未知 `displayKind` 也回落 `text`，正文原样保留 |
| 禁止 | 主消息流不出现 step、tool、plan card、token、RU、trace；不显示伪造的「已读 / 正在输入」 |

**信息层级**：L1 = 结论 / 问题（14–16 / 600）；L2 = 正文 / 选项（14）；L3 = 时间 / 依据 / 产物元信息（12 次要）。一张卡最多一个 L1，不叠加第二个标题。

### 2.2 text（普通文本）

| 元素 | 规格 |
|---|---|
| 容器 | 员工：`--acf-color-surface` + `--acf-color-border` 1px；用户：`--acf-color-accent-soft` + `--acf-color-accent-line` |
| 圆角 | 14px（`--acf-radius-lg`），靠近头像一侧底角 6px（`--acf-radius-sm`） |
| 操作 | 复制、引用（如已有）；发送失败显示行内错误 + 重试，不把失败消息伪装成已送达 |
| 空态 | 空字符串不渲染气泡；仅附件消息显示附件卡，不生成空文本行 |

### 2.3 receipt（工作回执）

| 区域 | 内容 | 规则 |
|---|---|---|
| 头部 | `check-circle` 图标 + 「工作回执」+ 时间 | 图标 16；标题 14 / 600；只有 `isConclusionStep` 为真且无 error 时渲染 |
| 结论 | 一句话结论 | 14 / 1.62；最多 3 行，超出折叠；不得从 step 文本截断拼造结论 |
| 产物 | 文件名 / 链接列表 | 13；真实产物才显示；空列表显示「无产物文件」 |
| 详情 | 「详情」文字按钮 | 打开 Inspector；详情加载失败在卡内显示错误 + 重试，卡本身不消失 |
| 失败 | 若同一步骤为错误态 | 改用 `ConversationNotice` 错误卡，不渲染 green receipt |

### 2.4 ask（请示 / 交接）

| 区域 | 内容 | 规则 |
|---|---|---|
| 头部 | 「请示」徽标 + `needsHuman` 提示 | 徽标 12 / warning；`needsHuman=true` 显示「需人工裁决」，不得显示「主脑建议」 |
| 问题 | `question` | 16 / 600；最多 3 行；无 question 时整卡降级为 text |
| 依据 | `evidence[]` | 默认折叠「依据（N 条）」；没有证据不显示该入口 |
| 选项 | A/B/C | 每项 44px 高；key 12 / 600 + label 14 + impact 12 次要；只读，不在聊天内选中或提交 |
| 状态 | proposed / decided / applied / superseded | 12px chip，颜色 token 见 §2.5；`slaAt` 存在时显示倒计时 |
| 操作 | 去工作台裁决 / 查看裁决结果 / 查看裁决记录 | 唯一动作是深链 `/employee-decisions?decisionId=<id>`；聊天内不出现「批准 / 拒绝」按钮 |
| 无效载荷 | 缺 `decisionId`、options < 2、status 不在枚举 | 有 `decisionId` 时保留「去工作台查看」；否则降级 text 并原样显示问题，不编造选项 |

### 2.5 ask 状态 × 操作

| 状态 | chip 文案 | 色 token（亮 / 暗） | 主操作 | 次操作 | 说明 |
|---|---|---|---|---|---|
| `proposed` | 待裁决 | `--acf-color-warning`（`#b45309` / `#fcd34d`） | 去工作台裁决 | 查看详情 | 只有 `proposed` 允许强调主按钮 |
| `decided` | 已裁决 | `--acf-color-info`（`#2563eb` / `#60a5fa`） | 查看裁决结果 | 查看详情 | 展示 `decidedBy`（brain / human）与 rationale 摘要 |
| `applied` | 已执行 | `--acf-color-success`（`#15803d` / `#4ade80`） | 查看执行结果 | 查看详情 | 不重复播放「成功」动画 |
| `superseded` | 已覆盖 | `--acf-color-neutral-text`（`#475569` / `#cbd5e1`） | 查看裁决记录 | 查看详情 | 不使用 danger 色，不暗示失败 |

### 2.6 空态与失败态

| 场景 | 展示 | 出口 |
|---|---|---|
| 无任何消息（新会话） | 「开始和 TA 说点什么」+ 3 条业务语言起步句 | Composer 聚焦；不显示假历史 |
| 历史会话加载失败 | 联系人下方 inline「历史会话加载失败」 | 重试；不把空列表当成功 |
| 发送失败 | 气泡下方 inline 错误 + 重试 | 保留本地草稿；不伪造已发送 |
| receipt 详情失败 | 卡内错误行 + 重试 | 重试 / 关闭详情；卡摘要保留 |
| ask 详情 / 深链失败 | 「无法打开裁决页」+ 复制 decision ID | 重试 / 复制；不显示「已裁决」 |
| ask 载荷缺失 | 降级 text 或「去工作台查看」 | 有 decisionId 用深链，无则提示联系管理员 |
| 空联系人 / 无授权 | 见 §1.2 空态 | 「发现员工」 |

---

## 3. 状态语义：在岗 / 工作中 / 等你决定 / 离岗

### 3.1 定义、优先级与取数

按以下优先级**短路**判定，只显示第一个命中的状态：

| 优先级 | 状态 | 判定（必须同时满足） | 取数来源 | 允许出现的位置 |
|---|---|---|---|---|
| 1 | **离岗** | `clone.status ∈ {paused, revoked}` 或员工已归档 | `employee_clone.status` / 员工状态 | 联系人行、员工详情、驾驶舱台账 |
| 2 | **等你决定** | 当前 thread 最新 ask 为 `proposed`，或 session 为 `waiting_approval` | `employee_decision.status` / session status | 联系人行、会话头、ask 卡 |
| 3 | **工作中** | session 为 `running` 或 `queued`；或工作项为 `assigned` / `running` | session status / `work_item.state` | 联系人行、会话头、驾驶舱 |
| 4 | **在岗** | `clone.status='active'` 且无上述命中 | `employee_clone.status` | 联系人行、员工详情 |
| — | **未知** | 上述数据都不可得或状态值不在白名单 | 无 | 不渲染状态位；不得回退成「在岗」 |

**取数缺口（P1.5 实现前置）**：`EmployeeDeskItemDto` 当前没有 `cloneStatus` 与待裁决计数，业务人员的联系人行只能实证「工作中 / 等你决定」；在补字段前不得显示「在岗 / 离岗」。治理面 / 驾驶舱可直接消费 `GET /api/employees/:employeeId/clones` 的 `status`。

### 3.2 视觉规则

| 状态 | 图标（SVG，非 emoji） | 色 token（亮 / 暗） | 文字规格 | 动效 |
|---|---|---|---|---|
| 在岗 | 实心圆点 + check | `--acf-color-success`（`#15803d` / `#4ade80`） | 12 / 500，始终带文字 | 无 |
| 工作中 | 旋转弧 / activity | `--acf-color-info`（`#2563eb` / `#60a5fa`） | 12 / 500；有真实阶段才加 12 次要说明 | 仅 120ms 淡入；`prefers-reduced-motion` 下静态 |
| 等你决定 | 感叹号圆形 | `--acf-color-warning`（`#b45309` / `#fcd34d`） | 12 / 600，联系人行加粗 | 120ms 淡入，不脉冲 |
| 离岗 | 减号圆形 | `--acf-color-neutral-text`（`#475569` / `#cbd5e1`） | 12 / 500，不置灰整行 | 无 |

- 状态**不能只靠颜色**：必须同时有图标形状 + 文案；颜色只做辅助。
- 联系人行点 8px、会话头 chip 高 24px；图标与文字间距 4；不使用表情、贴纸或拟人动画。
- `aria-live="polite"` 只播报状态变化，不逐秒播报倒计时；倒计时视觉每秒更新但读屏每 60 秒更新一次。

### 3.3 禁止推导（红线）

1. **`lastActiveAt` 只能是「最近活跃」**，不能推导「在线 / 在岗」。
2. **session `failed` / `cancelled` 不是「离岗」**：它们只表示本轮失败或取消，应显示在消息 / 会话级提示；P1 S3 的 `employeeStateText` 目前把二者映射为「离岗」，P1.5 实现时改为不进入员工状态位。
3. **没有 ETA 不写「约 N 分钟」**：只有 `deriveRunStage` 明确给出预计剩余时才显示；否则只显示「工作中」。
4. **没有数据不默认「在岗」**：宁可没有状态位，也不能用绿色装饰。
5. **HTTP 成功 / SSE 连接正常不等于员工工作中**：状态只认业务字段。
6. **不伪造员工在线、正在输入、已读**；`read_at` 为空时不显示已读。

---

## 4. 设计 token

### 4.1 单一事实源

- 上游品牌规范：[设计系统 MASTER](../../design-system/autocodeflow/MASTER.md) 与 [品牌规范](../../design-system/brand/README.md)。
- 运行时唯一事实源：`apps/admin-web/src/styles/acf-tokens.css`；TS 镜像 `apps/admin-web/src/theme/tokens.ts` 只做 antd ConfigProvider 与常量消费。
- P1.5 页面只允许 `var(--acf-*)`；既有别名（`--color-*` / `--space-*` / `--wb2-*`）只能由既有组件保留，不得在新代码新增。
- 不使用裸 hex、临时字号、临时圆角、临时阴影；新增 token 需先改设计系统，不在页面内造。
- 不新增基础组件：复用既有 antd Button / Input / Select / Segmented / Table / Tree / Tag / Drawer / Tooltip / Empty / Skeleton / Alert 共 12 类 primitive；页面内不内联造组件。

### 4.2 间距（只取五档）

| 值 | Token | P1.5 用途 |
|---|---|---|
| 4px | `--acf-space-1` | 图标与文字、chip 内边距 |
| 8px | `--acf-space-2` | 行内间距、按钮组、筛选 gap |
| 12px | `--acf-space-3` | 单元格内边距、卡片内边距、消息内边距 |
| 16px | `--acf-space-4` | 区块 gap、消息间距、面板 padding |
| 24px | `--acf-space-6` | 页面边距、面板间距、抽屉 padding |

> `--acf-space-5`（20px）保留给既有页面；P1.5 新界面不得使用，避免出现两套节奏。

### 4.3 字号阶梯（只取五档）

| 值 | Token | P1.5 用途 |
|---|---|---|
| 12px | `--acf-font-xs` | 元信息、状态、表头辅助、badge |
| 13px | `--acf-font-sm` | 表格正文、筛选标签、次要说明 |
| 14px | `--acf-font-md` | 聊天正文、卡片正文、按钮、输入 |
| 16px | `--acf-font-lg` | 会话头姓名、卡片标题、面板标题 |
| 24px | `--acf-font-2xl` | 页面标题（每页最多 1 个） |

正文最小 12px，不得出现 11px 或以下；英文界面同字号，不通过缩小字号容纳文案。

### 4.4 颜色与对比度

| 语义 | 亮色 token / 值 | 暗色 token / 值 | 实测对比度（亮 / 暗，典型底） | 用途 |
|---|---|---|---|---|
| 正文 | `--acf-color-text` `#0f172a` | `--acf-color-text` `#f8fafc` | 17.85:1 / 17.06:1 | 正文、标题 |
| 次级 | `--acf-color-text-secondary` `#475569` | 同 token `#cbd5e1` | 7.58:1 / 12.02:1 | 岗位、说明 |
| 三级 | `--acf-color-text-tertiary` `#64748b` | 同 token `#94a3b8` | 4.76:1 / 6.96:1 | 时间、计数 |
| 禁用 | `--acf-disabled-ink` `#51607a` | 同 token `#a3aebd` | 5.80:1 / 7.27:1 | 禁用文字、不可用动作 |
| 在岗 | `--acf-color-success` `#15803d` | 同 token `#4ade80` | 5.02:1 / 10.25:1 | 状态文字 / 图标 |
| 工作中 | `--acf-color-info` `#2563eb` | 同 token `#60a5fa` | 5.17:1 / 7.02:1 | 状态文字 / 图标 |
| 等你决定 | `--acf-color-warning` `#b45309` | 同 token `#fcd34d` | 5.02:1 / 12.38:1 | 状态文字 / 图标 |
| 离岗 | `--acf-color-neutral-text` `#475569` | 同 token `#cbd5e1` | 6.92:1 / 11.13:1 | 状态文字 / 图标 |
| 危险 | `--acf-color-danger` `#dc2626` | 同 token `#f87171` | 4.83:1 / 6.45:1 | 超时、错误 |
| 焦点环 | `--color-focus-ring` `#16a34a` | 同 token `#22c55e` | 3.30:1 / 7.83:1 | 键盘焦点（UI 组件，≥3:1） |

- 正文必须 ≥4.5:1；次级、三级、禁用、状态色与焦点环必须 ≥3:1；状态文字落在浅色语义底上时使用对应 `*-text` token（如 `--acf-color-warning-text`），不得直接把状态色当浅底文字。表内亮色按 `#ffffff` / `#f8fafc`、暗色按 `#0f172a` / `#020617` 计；浅色语义底（success / warning / danger / info 的 `*-bg`）上的文字另按对应 `*-text` 实测。
- 亮暗主题都走 `html[data-theme]`；不写死亮色。表格斑马纹、hover 只允许 `--acf-color-table-zebra` / `--acf-color-table-row-hover`。

### 4.5 圆角、阴影、动效

| 类别 | Token | 值 | 用途 |
|---|---|---|---|
| 圆角-小 | `--acf-radius-sm` | 6px | 按钮、输入、标签 |
| 圆角-中 | `--acf-radius-md` | 10px | 卡片、面板、表格容器 |
| 圆角-大 | `--acf-radius-lg` | 14px | 消息气泡、抽屉 |
| 阴影-1 | `--acf-shadow-1` | 双层 1px / 3px | 普通卡片 |
| 阴影-2 | `--acf-shadow-2` | 6px / 20px | hover、浮层 |
| 阴影-3 | `--acf-shadow-3` | 32px | 抽屉、弹层 |
| 动效 | `--acf-dur-fast` | 120ms（目标值） | 状态、hover、focus、淡入 |
| 缓动 | `--acf-ease` | `cubic-bezier(0.22, 1, 0.36, 1)` | 所有 P1.5 动效 |

- 所有 P1.5 状态切换统一 120ms；展开 / 收起如超过 120ms 只允许 200ms 且仅用于详情抽屉。
- `prefers-reduced-motion: reduce` 下所有动效为 0ms；旋转加载图标改为静态三点。

### 4.6 已知偏差（实现前必须收口）

| 项 | 本锁要求 | 现状 | 收口动作 |
|---|---|---|---|
| 动效 fast token | 120ms | `--acf-dur-fast: 140ms` | P1.5 实现前把 `--acf-dur-fast` 值改为 120ms（token 名不变）；若产品不允许改全局 token，则本锁的 120ms 不可验收，需另拍板 |
| 响应式断点 | 验收 1440 / 1024 / 760 / 375 | token 只有 375 / 820 / 1280；列表用 1439 / 1023 / 768 媒体查询 | 不改 token；用既有 `useListTableCompact`（≤1439）、`useListTableNarrow`（≤1023）、`useIsMobile`（≤768）实现四档验收 |
| 间距档 | 4 / 8 / 12 / 16 / 24 | 存在 20px `--acf-space-5` | P1.5 新界面不消费 20px；不删旧 token，避免影响既有页面 |
| 主色 | 主按钮 #15803d | MASTER 原始 `#22C55E` 白字仅 ~2.1:1 | 沿用 `acf-tokens.css` 的可访问绿，不按 MASTER 原值改回 |

---

## 5. 工作台驾驶舱 P1.5 最小面（只锁设计，不要求本轮实现）

### 5.1 页面骨架与 URL

- 路由：`/workbench?view=cockpit&section=clones|decisions|work-items|org`；不新增一级路由。
- 顶部：页面标题 24 / 600（「工作台驾驶舱」）+ 说明 13 次要；右上角「刷新」按钮（24×24）+ 模式开关。
- 左侧 200px 分组导航；≤1023 改为横向 tab；≤768 改为 `Select`（24×24 触发区）。
- 主区最大宽度 1280；页面 padding 24；面板间距 24；表格 / 树容器 `--acf-radius-md` + `--acf-shadow-1`。
- 每个面板独立加载；一个面板失败不阻塞其他面板。

### 5.2 分身台账

| 项 | 规格 |
|---|---|
| 数据源 | `GET /api/employees/:employeeId/clones`（按员工过滤）；「待裁决」由 `GET /api/employee-decisions?cloneId=` 聚合；跨员工聚合需补只读端点，未补前只做「员工筛选后的单员工台账」 |
| 列表列 | 员工（姓名 + 岗位）、分身（业务人员姓名 / username）、状态、最近活跃、待裁决（真实计数或 `—`）、操作 |
| 筛选 | 员工（服务端）、状态（全部 / provisioning / active / paused / revoked）；业务人员姓名按当前页客户端过滤 |
| 默认排序 | 状态 active 优先 → `lastActiveAt` 倒序 → owner 名称 |
| 空态 | 未选员工：「请选择员工」；该员工无分身：「该员工还没有分身；首次会话自动创建」+「打开员工详情」 |
| 加载 | 表格骨架 6 行；筛选栏保留可操作 |
| 错误 | 面板级 `StateError` + 重试；刷新失败保留旧行 + 「显示上次数据」提示 |
| 操作 | 「查看待裁决」→ `/employee-decisions?employeeId=<id>`；暂停 / 恢复仅 ADMIN 显示，按钮点击区 ≥24px |

### 5.3 待裁决

| 项 | 规格 |
|---|---|
| 数据源 | `GET /api/employee-decisions?status=proposed&page=&pageSize=5`；`employeeId` / `cloneId` 过滤可用 |
| 列表列 | 员工、分身、类型（事实 / 策略）、问题、SLA 剩余、状态、操作 |
| 筛选 | 状态（默认 proposed；可切换全部 / decided / applied / superseded）、员工（服务端）；类型按当前页客户端过滤（API 无 kind 参数） |
| 默认排序 | SLA 超时置顶 → `slaAt` 升序 → `createdAt` 倒序（沿用 S4 排序） |
| 空态 | 「当前没有待裁决」+「查看已裁决」次按钮；筛选无结果给「清除筛选」 |
| 加载 / 错误 | 骨架 5 行；错误 `StateError` + 重试；不显示假 0 条 |
| 操作 | 行 / 「处理」→ `/employee-decisions?decisionId=<id>`；不内嵌裁决按钮 |

### 5.4 工作项（P2-A）

| 项 | 规格 |
|---|---|
| 数据源 | `GET /employee-work-items`（`employeeId` / `cloneId` / `state` / `businessObjectId` / `page` / `pageSize`） |
| 列表列 | 工作项（短 ID + `acceptanceCriteria` 摘要第一行）、员工 / 分身、业务对象、状态、优先级、来源、截止 / SLA、更新时间 |
| 筛选 | 员工、分身、状态分组（全部 / 待执行 / 运行中 / 阻塞 / 待升级 / 已完成 / 失败 / 已取消）、业务对象 ID |
| 默认排序 | blocked / escalated 优先 → `priority` 降序 → `updatedAt` 倒序（当前页客户端排序；服务端排序待读模型） |
| 空态 | 「暂无工作项；工作项由员工运行自动产生」+「刷新」+「打开员工详情」 |
| 加载 / 错误 | 骨架 6 行；错误重试；`slaExpired=true` 行使用 danger 文字 + 「已超时」 |
| 操作 | 行展开只读显示验收条件 / 时间戳 / 父子关系；不新建详情页 |

**数据前提**：`WorkItemResponseDto` 目前只有 `businessObjectId`，没有 `businessObjectName`、员工名、分身名。P1.5 列表可先显示短 ID + `title` 属性；在补读模型前不得把 UUID 显示成「对象名称」。建议在 P2-C 读模型增补 `businessObjectName` / `employeeName` / `cloneOwnerName` 三个只读字段。

### 5.5 组织树（P3-A）

| 项 | 规格 |
|---|---|
| 数据源 | `GET /employees/org-tree`（`nodes` / `roots`）；`GET /employees/:id/reports` 只用于详情补充 |
| 列表列 | 姓名 + 岗位、级别（L1 / L2）、员工状态、直接下级数、操作 |
| 筛选 | 级别（全部 / L1 / L2）、员工状态（全部 / draft / published / archived）、姓名搜索（三项均按已加载树客户端过滤） |
| 默认排序 | 服务端 `grade DESC, name ASC`；默认展开 2 层，记住展开状态到 `sessionStorage` |
| 空态 | 「还没有组织关系」+「去员工列表设置主管」；筛选无结果「清除筛选」 |
| 加载 / 错误 | 树骨架 6 行；首次加载失败显示整树 `StateError` + 重试；刷新失败保留旧树 + 顶部提示 |
| 交互 | 行点击 → `/employees/:id`；展开 / 收起按钮 24×24；不提供拖拽、内联编辑、新建关系 |

### 5.6 共同状态、分页与刷新

- **三态不叠加**：加载时不出空态；错误时不出空态；有旧数据时错误以顶部 banner 呈现，不清空旧行。
- **空态必须有出口**：每个面板至少一个主按钮（刷新 / 去员工详情 / 清除筛选）或一个明确链接。
- **分页**：沿用 `page` / `pageSize`（20 / 50 / 100）；切换筛选重置页码；页码写入 URL。
- **刷新**：面板右上角手动刷新；不自动轮询；切回标签页不强制刷新，保留当前数据与时间戳。
- **权限**：每个面板独立校验 ADMIN；无权限的深链显示 403 说明，不渲染空表。

---

## 6. 响应式、表格卡片化与键盘

### 6.1 四档视口

| 视口 | 聊天模式 | 驾驶舱 | 表格策略 |
|---|---|---|---|
| **1440×900** | 左栏 280 + 主区 + 详情抽屉（可选） | 左导航 200 + 内容 1280；全列 | 全列；不出现页面横向滚动 |
| **1024×768** | 两栏：左栏 280 + 主区；详情抽屉 | 横向 tab；内容区约 762 | 使用紧凑列（`useListTableCompact` ≤1439）；一屏内不出现内部横滚 |
| **760×900** | 单栏：左栏 Drawer + 主区；详情 Drawer | 顶部 `Select` 面板切换 | 表格转卡片（`useIsMobile` ≤768）；无横向滚动 |
| **375×812** | 单栏；Composer 固定底部；安全区 16 | 单列卡片；筛选折叠为「筛选」按钮 | 卡片列表；触控目标 ≥44px |

### 6.2 表格在窄屏的卡片化规则

- **触发条件**：`useIsMobile()` 为 true（≤768px）；CSS 不得用 `display:none` 隐藏关键列来假装适配。
- **卡片结构**：第一行 = 主标识 + 状态 chip；第二行起 = 最多 3 行次要信息；底部 = 操作按钮组（换行，不横向滚动）。
- **每面板卡片优先级**：
  - 分身台账：员工名 + 分身名 / 状态 / 最近活跃 / 待裁决 / 查看。
  - 待裁决：问题（最多 2 行）/ 状态 + SLA / 员工·分身·类型 / 处理。
  - 工作项：工作项摘要或短 ID / 状态 + 优先级 / 业务对象·员工 / 展开。
  - 组织树：不做卡片；用 16px / 级缩进的树列表，保留展开按钮与层级线。
- **长文本**：最多 2 行省略，`title` 或详情抽屉给全文；不得把关键身份字段省略到只剩图标。

### 6.3 键盘、焦点与 ARIA

- **焦点顺序**：跳转主内容 → 模式开关 → 左栏 → 主区筛选 → 表格 / 树 → 分页 → 抽屉。
- **焦点环**：全局 `:focus-visible` 使用 `2px solid var(--color-focus-ring)` + `outline-offset: 2px`；不得 `outline:none` 后无替代。
- **表格行**：行本身可点击时，必须同时提供键盘可达的按钮 / 链接；不允许仅 `<tr onClick>`。
- **抽屉**：打开时焦点进入抽屉，Tab 圈闭，Esc 关闭并把焦点还给触发行；沿用 S4 `DecisionDetailDrawer` 的焦点逻辑。
- **状态播报**：状态变更 `role="status"` + `aria-live="polite"`；错误 `role="alert"`；倒计时读屏每 60 秒更新。
- **点击区**：桌面最小 24×24px；移动端 44×44px；图标按钮必须有 `aria-label`。
- **减少动效**：`prefers-reduced-motion: reduce` 下所有过渡 0ms，加载图标静态。

### 6.4 i18n（zh / en 成对）

- 新增文案必须同时写入对应 `*.zh.ts` / `*.en.ts`（桌面为 `apps/executor-desktop/src/renderer/i18n.ts`），键名成对；不得只写中文。
- 英文值不得含 CJK；中文值不得残留英文占位符；数量、日期、SLA 倒计时使用 i18n 插值。
- 英文长度按 +30% 预估；按钮、表格头、状态 chip 不得因英文变长换行溢出。
- 页面不得出现硬编码中文；测试需断言 `Object.keys(zh) === Object.keys(en)`（或等价 parity）。

---

## 7. 验收清单（每条可勾选）

### 7.1 视觉与 token

- [ ] 所有 P1.5 页面颜色 / 字号 / 间距 / 圆角 / 阴影只引用 `--acf-*`，无裸 hex、无临时值。
- [ ] 正文对比度 ≥4.5:1；次级 / 三级 / 禁用 / 状态色 / 焦点环 ≥3:1（亮暗两套实测）。
- [ ] 字号仅使用 12 / 13 / 14 / 16 / 24 五档，正文无 <12px。
- [ ] 间距仅使用 4 / 8 / 12 / 16 / 24 五档（P1.5 新界面无 20px）。
- [ ] 状态切换 / hover / focus 动效 120ms；`prefers-reduced-motion` 下为 0ms。
- [ ] 1440×900 / 1024×768 / 760×900 / 375×812 四档截图，`document.documentElement.scrollWidth <= clientWidth`，无页面横向滚动。

### 7.2 消息与状态

- [ ] text / receipt / ask 三类消息各 1 张（亮 / 暗、zh / en 成对），无 step / tool / token / trace 进入主消息流。
- [ ] receipt 无产物时显示「无产物文件」，不显示空白卡或假文件。
- [ ] ask 四状态（proposed / decided / applied / superseded）均按 §2.5 显示；proposed 才出现主操作「去工作台裁决」。
- [ ] ask 深链打开 `/employee-decisions?decisionId=<id>`，焦点落在对应抽屉，关闭后焦点返回原卡片。
- [ ] 联系人 / 会话头 / 台账状态与真实数据一致：清空 clone/decision 数据时不显示「在岗」「离岗」；`failed/cancelled` 不显示为离岗。
- [ ] 状态同时有图标 + 文案，不仅靠颜色；无装饰性状态点、无伪造在线 / 已读 / ETA。

### 7.3 驾驶舱

- [ ] 四个面板均有列表列、筛选、空态、加载、错误态；空态至少一个出口。
- [ ] 一个面板错误不影响其他面板；刷新失败保留旧行并显示「上次数据」提示。
- [ ] 待裁决 / 分身台账所有「处理 / 查看」均跳到既有 `/employee-decisions`，无第二套裁决表单。
- [ ] 工作项 / 组织树只读；无新建、编辑、拖拽入口。
- [ ] 筛选与页码写入 URL，刷新后恢复；非法 `section` 回退 `clones`。

### 7.4 响应式 / 键盘 / i18n

- [ ] ≤768px 表格全部转为卡片；375 / 760 无横向滚动、无被遮挡的操作按钮。
- [ ] 点击区 ≥24×24（桌面）、≥44×44（移动）；所有图标按钮有 `aria-label`。
- [ ] Tab / Shift+Tab 顺序符合 §6.3；Enter / Space 激活；Esc 关闭抽屉并归还焦点。
- [ ] 新增 zh / en key 成对且无 CJK 泄漏；英文无溢出、无截断关键动作。
- [ ] 跳过导航、状态播报、错误播报在键盘 / 读屏下可用。

---

## 8. 不做什么（与 D-23 / REV-01 / REV-02 的边界）

| 不做 | 原因 | 边界 / 替代 |
|---|---|---|
| 情绪表演、性格贴纸、无目的寒暄 | REV-01：表达层拟人，内核层克制 | 允许稳定人格、自然语气、在岗状态、主动汇报；不做情绪动画 / 表情包 |
| 伪造在线状态、正在输入、已读回执 | 状态必须可追溯；REV-01 只允许真实在岗状态 | 只显示 session / clone / decision / work_item 真实字段；无数据不显示 |
| 一个员工的有状态多路复用（多人共享同一会话上下文） | D-23 / REV-02：禁止有状态多路复用，不是禁止一对多 | 每个业务人员一个分身、独立 thread / private 记忆；聊天 UI 只展示当前用户自己的分身 |
| 在聊天内直接批准 / 拒绝 / 执行裁决 | P1 红档必须人批；S4 是唯一裁决页 | ask 卡只提供「去工作台裁决」深链 |
| 新增无依据页面 / 菜单 / 二级路由 | P1.5 只收敛既有入口 | 驾驶舱是 `/workbench` 的视图状态；裁决仍走 `/employee-decisions`；员工仍走 `/employees` |
| 在 P1.5 做 P2-C 冲突写入、P3-B 授权链 / 预算、P4 编排图 | 超出本期命题 | 工作项面板只读；组织树只读；不画 DAG、不做拖拽 |
| 拟人头像 / 真人照片 / 角色扮演 | 不伪造人类身份 | 姓名首字圆形块；员工头像 URL 如存在则使用既有资产，不做拟人化生成 |
| 大插画空态、营销文案、装饰性状态 | 工作台 / 治理面密度纪律 | 空态只给一句原因 + 一个出口；治理页无插图 |

---

## 9. 仍需产品拍板（≤5 条）

| # | 问题 | 选项 | 建议 | 阻塞 |
|---|---|---|---|---|
| 1 | 驾驶舱首版可见角色 | A. 仅 ADMIN<br>B. ADMIN + 员工主人 / 主管 | **A**：P1 裁决与授权均 ADMIN，Q-16 未拍板；先按 A 验收，Q-16 后只改可见角色 | P1.5 入口 |
| 2 | 120ms 动效与全局 `--acf-dur-fast: 140ms` 的冲突 | A. 把 `--acf-dur-fast` 改为 120ms<br>B. 接受 140ms 并改本锁 | **A**：差 20ms 对全站影响极小，token 名不变；否则设计锁与实现永久不一致 | P1.5 token 验收 |
| 3 | 聊天联系人是否显示「在岗 / 离岗」 | A. 补 `cloneStatus` 到 `EmployeeDeskItemDto` 后显示<br>B. 首版只显示「工作中 / 等你决定」 | **A**：状态是聊天核心信息；补只读字段即可，不引入新权限 | P1.5 聊天状态 |
| 4 | 驾驶舱是否允许补只读聚合读模型 | A. 允许（`GET /api/employee-clones` / 工作项名称字段）<br>B. 只做员工筛选后的单员工台账 | **A**：避免 N+1 与 UUID 冒充名称；仅只读，不扩写面 | P1.5 驾驶舱 |
| 5 | 「离岗」的定义 | A. clone paused/revoked + 员工归档<br>B. 任意会话失败 / 取消也算离岗 | **A**：会话失败是消息级事件，不是员工离岗；B 会制造假状态 | P1.5 状态语义 |
