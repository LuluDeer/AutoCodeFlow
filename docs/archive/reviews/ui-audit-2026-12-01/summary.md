# 全中台浏览器审计 — summary

- 生成时间：2026-11-30T23:44:22.975Z
- 基座 URL：http://127.0.0.1:5177
- 用例：37 页 × 4 视口 × 2 主题 = **296** 次访问
- 视口：1440x900, 1280x800, 1024x768, 390x844　主题：light, dark
- 判定项：横向溢出、交互元素重叠、过小字号(<11px)、裁切文本、运行错误、h1 规范、对比度(辅助)（structure 仅计数不计失败）
- 结果：**296/296 行通过**，失败行 0，失败项合计 0

## 判定项失败行数（每条独立计数）

| 判定项 | 失败行 | 占比 | 说明 |
| --- | ---: | ---: | --- |
| 横向溢出 | 0 | 0% | documentElement 横向溢出 >1px |
| 交互元素重叠 | 0 | 0% | 可见交互元素两两相交 >2px |
| 过小字号(<11px) | 0 | 0% | 可见 leaf 文本 <11px |
| 裁切文本 | 0 | 0% | overflow 裁切且含文本 |
| 运行错误 | 0 | 0% | pageerror + console.error（已滤噪声） |
| h1 规范 | 0 | 0% | 可见 h1 数量 ≠ 1 |
| 对比度(辅助) | 0 | 0% | WCAG 对比度不足（**辅助信号**，见噪声说明） |

## Top 10 问题页（按严重度加权排序：errors > hScroll > overlaps > h1 > clipped > tiny > contrast）

| # | 页面 | 路径 | 失败行/总行 | 最差视口 | 最差项 | h1 字号 | cx-card | cx-kpi | ant-table |
| ---: | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: |
| 1 | login | /login | 0/8 | — | — | 26 | 0 | 0 | 0 |
| 2 | dashboard | /dashboard | 0/8 | — | — | 26 | 8 | 4 | 0 |
| 3 | tasks | /tasks | 0/8 | — | — | 26、22 | 1 | 0 | 1 |
| 4 | task-new | /tasks/new | 0/8 | — | — | 26、22 | 0 | 0 | 0 |
| 5 | task-detail | /tasks/t-1001 | 0/8 | — | — | 26、22 | 0 | 0 | 0 |
| 6 | task-edit | /tasks/t-1001/edit | 0/8 | — | — | 26、22 | 0 | 0 | 0 |
| 7 | execution-detail | /tasks/t-1001/executions/e-9001 | 0/8 | — | — | 26、22 | 0 | 0 | 0 |
| 8 | executions | /executions | 0/8 | — | — | 26、22 | 1 | 0 | 1 |
| 9 | artifacts | /artifacts | 0/8 | — | — | 26、22 | 1 | 0 | 1 |
| 10 | artifacts-task | /artifacts?taskId=t-1001 | 0/8 | — | — | 26、22 | 1 | 0 | 1 |

## 全页面聚合表

| 页面 | 路径 | 失败行 | 溢出 | 重叠 | 小字 | 裁切 | 错误 | h1 | 对比度 | h1 字号 | cx-card | cx-kpi | ant-card | ant-table | cx-page-head |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| login | /login | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26 | 0 | 0 | 1 | 0 | 0 |
| dashboard | /dashboard | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26 | 8 | 4 | 0 | 0 | 1 |
| tasks | /tasks | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 0 | 1 | 0 |
| task-new | /tasks/new | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 5 | 0 | 0 |
| task-detail | /tasks/t-1001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 2 | 0 | 0 |
| task-edit | /tasks/t-1001/edit | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 5 | 0 | 0 |
| execution-detail | /tasks/t-1001/executions/e-9001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 3 | 0 | 0 |
| executions | /executions | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 0 | 1 | 0 |
| artifacts | /artifacts | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 0 | 1 | 0 |
| artifacts-task | /artifacts?taskId=t-1001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 0 | 1 | 0 |
| agent-sessions | /agent-sessions | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 5 | 1 | 0 |
| inbox | /inbox | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 4 | 0 | 0 | 0 | 0 |
| sops | /sops | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 4 | 1 | 0 |
| projects | /projects | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 5 | 1 | 0 |
| project-detail | /projects/p-1001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 2 | 0 | 6 | 2 | 0 |
| users | /users | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 5 | 1 | 0 |
| registry | /registry | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 0 | 1 | 0 |
| settings-token | /settings | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 1 | 0 | 0 |
| settings-ai | /settings?tab=ai | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 1 | 1 | 0 |
| settings-config | /settings?tab=config | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 0 | 1 | 0 |
| settings-security | /settings?tab=security | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 3 | 1 | 0 |
| settings-api-keys | /settings?tab=api-keys | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 1 | 1 | 0 |
| settings-events | /settings?tab=event-subscriptions | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 1 | 2 | 0 |
| notifications | /notifications | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 2 | 0 | 1 | 0 | 0 |
| applications | /applications | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 4 | 1 | 0 |
| app-detail | /applications/app-2001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 2 | 0 | 0 |
| executors | /executors | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 5 | 1 | 0 |
| executor-install | /executors/install | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 1 | 0 | 0 |
| executor-detail | /executors/ex-3001 | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 8 | 1 | 0 |
| executor-packages | /executor-packages | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 0 | 1 | 0 |
| task-templates | /task-templates | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 6 | 0 | 0 |
| capabilities | /capabilities | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 3 | 0 | 0 | 1 | 0 |
| activation-stats | /activation-stats | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 3 | 0 | 0 | 2 | 0 |
| workbench | /workbench | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 0 | 0 | 0 |
| sop-from-video | /sops/from-video | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 0 | 0 | 2 | 0 | 0 |
| audit | /audit | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26、22 | 1 | 0 | 5 | 1 | 0 |
| not-found | /this-route-does-not-exist-xyz | 0/8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 26 | 0 | 0 | 0 | 0 | 0 |

## V5 词汇迁移度（structure 计数，不计失败）

- 已出现 .cx-card / .cx-kpi 的页面：**19/37**
- 仍以 .ant-card 为主的页面：login, task-new, task-detail, task-edit, execution-detail, settings-token, settings-ai, settings-security, settings-api-keys, settings-events, app-detail, executor-install, executor-detail, sop-from-video

## 页头尺度（h1 字号）— 「页头尺度统一」验收口径

> 要求：每页**恰好 1 个可见 h1**，且字号收敛到设计令牌（当前基线 26px / 22px / 24px 三档）。
> 「h1 数量」计入失败项；「字号分散」只记录，不判失败（供人工定档）。

| 页面 | h1 数量(去重) | h1 字号(去重) | 判定 |
| --- | --- | --- | --- |
| login | 1 | 26 | ✓ 数量合规 |
| dashboard | 1 | 26 | ✓ 数量合规 |
| tasks | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| task-new | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| task-detail | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| task-edit | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| execution-detail | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| executions | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| artifacts | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| artifacts-task | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| agent-sessions | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| inbox | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| sops | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| projects | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| project-detail | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| users | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| registry | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-token | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-ai | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-config | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-security | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-api-keys | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| settings-events | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| notifications | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| applications | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| app-detail | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| executors | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| executor-install | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| executor-detail | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| executor-packages | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| task-templates | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| capabilities | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| activation-stats | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| workbench | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| sop-from-video | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| audit | 1 | 26、22 | ✓ 数量合规 · 跨视口不一致(2 档) |
| not-found | 1 | 26 | ✓ 数量合规 |

- 全站出现的 h1 字号档位：**22, 26** —— 档位越少说明页头尺度越统一。
- 缺失 h1 的页面：（无）
- 多个 h1 的页面：（无）

## 附：contrast 为辅助信号

对比度检测依赖 `getComputedStyle` 采样 —— 半透明叠层、背景图、渐变、antd 伪元素遮罩都会让「沿祖先链找到的第一个非透明背景」偏离真实视觉底色。
因此 contrast 项按「像素级噪声候选」对待：修复前请以截图为证，不要直接按行数排优先级。
