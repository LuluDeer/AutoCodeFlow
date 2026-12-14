# P1.5 工作项读模型第一批（v1）

> **状态**：契约冻结（2026-12-14）· **来源**：[P1.5 设计锁](employee-p1.5-design-lock.md) §5.4 数据前提
> **验收级别**：真 PG + HTTP + 组件测试

## 0. 命题

P1.5 工作项面板要求「不把 UUID 显示成对象名称」。要给 `WorkItemResponseDto` 补三个**只读名称字段**，由服务端按 id 批量回填；缺失时 null，前端回退短 id + title 全文，不伪造。

**不做**：P1.5 完整驾驶舱、列宽 token 全量改造、读模型新表/物化视图、工作项写面变化。

## 1. 后端契约

`WorkItemResponseDto` 增三个字段（全部 `@ApiPropertyOptional({nullable:true,type:String})`）：

| 字段 | 来源 | 缺失时 |
|---|---|---|
| `businessObjectName` | `business_object.name WHERE id = work_item.business_object_id` | null |
| `employeeName` | `employee.name WHERE id = work_item.employee_id` | null |
| `cloneOwnerName` | `users.username WHERE id = employee_clone.owner_user_id`（经 `work_item.clone_id`） | null |

- `WorkItemService.list()` 与 `get()` 都回填；用 id 集合 `IN` 批量查询，不得 N+1；
- `toWorkItemDto` 接受可选 enrichments（保持既有调用签名兼容，新增参数放最后且有默认值）；
- 创建响应 `CreateWorkItemResponseDto` 继承新字段，也回填；
- 无新错误码、无新审计动作、无新迁移。

## 2. 前端契约

`apps/admin-web/src/pages/employee-detail/EmployeeWorkItemsTab.tsx`：

- 业务对象列：优先 `businessObjectName`，否则短 id + Tooltip 全 id；
- 增加「员工 / 分身」次要文本：用 `employeeName` / `cloneOwnerName`，缺失显示「—」，不显示 UUID 冒充姓名；
- 工作项列摘要第一行：从 `acceptanceCriteria` 取第一个可显示字符串值（≤80 字，超出省略 + Tooltip），无值显示短 id；
- 保持既有 loading/error/empty/分页/SLA 红标与键盘可达性；不新增路由。

## 3. 文件边界

只改：`apps/admin-api/src/modules/employee/objects/dto/work-item.dto.ts`、`work-item.service.ts`、对应单测与真 PG spec；`apps/admin-web/src/pages/employee-detail/EmployeeWorkItemsTab.tsx` 与其测试、`apps/admin-web/src/api/employee-work-items.ts`（如需类型别名则从生成 schema 派生）；`docs/api-reference.md`（如需说明）。

不得改：其它模块、migrations、PLAN-CLAIMS、任务书、README。

## 4. 验收

| 用例 | 级别 | 判据 |
|---|---|---|
| list/get 三字段 | 真 PG + HTTP | 与 DB 真实 name/username 一致；不存在关联 → null |
| 批量查询 | 单测/静态 | 3 条 `IN` 查询（object/employee/clone+user），不随行数增长 |
| 前端名称展示 | 组件测试 | 有名称渲染名称；无名称回退短 id；摘要第一行 ≤80 字 |
| 既有不回归 | 全量相关 | work-item 真 PG、employee e2e、`make check` 全绿 |

门禁：`make check`、`check:precommit`、`check:api-reference`（生成链需 lead 跑）、`check:size-caps`、`check:web-type-drift`、`lint:i18n`、全仓守卫链。
