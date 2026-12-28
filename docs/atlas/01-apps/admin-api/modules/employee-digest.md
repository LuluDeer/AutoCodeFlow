# employee-digest 模块 — 员工周期汇总（日报 / 周报）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-23 · 对应代码: apps/admin-api/src/modules/employee-digest

## 职责与权限边界

按订阅计划把员工在一周期内的工作项与主动汇报汇总成确定性规则模板 Markdown（不走 LLM 摘要），并按配置时区定时生成与通知。

普通 USER 只能查看/生成自己有有效 grant 的员工汇总并只读自己创建的订阅；写面走 WriteGuard 且 service 内二次校验归属。

## 端点

- GET /employee-digests/accessible-employees — 可访问员工选择器
- GET /employee-digests / GET /employee-digests/:id — 分页列表 / 详情（不可见与不存在统一 404）
- POST /employee-digests/generate — 手动生成（同员工+周期类型+期次标签幂等更新）
- GET /employee-digests/subscriptions/list、POST /employee-digests/subscriptions、PATCH/DELETE /employee-digests/subscriptions/:id — 订阅 CRUD

## 数据表与一致性

- 主表：`employee_digests`；关联表/存储：`employee_digest_subscriptions`。迁移 DDL 与实体属性名按 camelCase 双引号列对齐（跨模块配置键除外）。
- 日报推上一自然日（`YYYY-MM-DD`），周报推上一完整 ISO 周（`YYYY-Www`）；5 分钟扫描窗口 + CAS 更新 `lastDeliveredPeriodLabel` 防多副本重发；`(employeeId, periodType, periodLabel)` 唯一索引防重复期次。`inbox` 主动汇报面板同步补了 `status` 筛选。

## Web 入口与验收说明

- Web 路由与 API 前缀见 `apps/admin-web/src/router.tsx`（本模块 API 路由主前缀 `employee-digests`）。
- 模块含聚焦单测/纯函数测试；本批另做了真 PG 迁移与全 AppModule 真进程引导验证，本轮实测与交接验收口径见 `docs/AGENT_HANDOFF.md`「本次交接」段。
