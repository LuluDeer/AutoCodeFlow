# 全中台 UI 打磨 — 收口报告（2026-12-01）

## 1. 最终验收数字

| 判定项 | 结果 |
| --- | --- |
| 浏览器全量审计 | **296/296 行通过**（37 页 × 4 视口 × 2 主题），失败项合计 **0** |
| 横向溢出 / 交互重叠 / 过小字号 / 裁切文本 / 运行错误 / h1 规范 / 对比度 | 全部 **0** |
| 前端单测 | **434 文件 / 3484 通过 + 1 跳过**（0 失败） |
| `tsc -b` | 通过 |
| i18n 守卫（硬编码串 + 缺键） | 通过，静态键 4114 / zh 5096 / en 5096 无新增缺失 |
| 体量棘轮（`check-size-caps`） | 通过，2955 文件 / 18028 函数 / 115 构造器全在阈值内 |

复现命令：

```bash
cd apps/admin-web
node scripts/console-audit.mjs --dir final --viewports 1440x900,1280x800,1024x768,390x844 --modes light,dark
npx vitest run
npx tsc -b && npm run lint:i18n
cd ../.. && node scripts/check-size-caps.mjs
```

## 2. 本轮修复

### 2.1 文件外提引发的 5 处守卫回归（全部为「位置变了、语义没变」）

| 守卫 | 症状 | 修法 |
| --- | --- | --- |
| `dangerous-action-consequences` ① | 移动端删除确认的 `deleteForceTerminateDesc` 随卡片外提到 `pages/task-list/mobileCards.tsx`，守卫只扫页面文件 | 守卫改读「页面 + 外提文件」两份源码，仍要求桌面端词条与移动端 `description` 成对出现 |
| `dangerous-action-consequences` ② | 终止确认的 running/waiting 两句说明移到 `pages/executions/{execTableColumns,mobileCards}.tsx` | 同上，三文件合并扫描；`rule "waiting ? x : undefined"` 反例仍生效 |
| `ai-analysis-jump` | 页头动作分级后「AI 分析」变图标按钮，可访问名由 `aria-label` 提供（不再拼 `robot + 文案`），旧查询 `^robot AI 分析$` 落空 | 查询放宽到 `/AI 分析/`，并在多命中时优先取 `cdp-icon-btn`（页头那枚） |
| `antd-deprecation-clean` | 执行器属性卡外提成 `pages/executors/ExecutorBaseInfoCard.tsx`，`span="filled"` 随之迁移 | 守卫改扫两个文件：老位置回潮写数字 span 仍红，新位置必须出现 `span="filled"` |
| `theme.store` | 亮色 `token.colorSuccess` 从品牌绿 `#22C55E` 收敛为 CTA 深绿（白底 2.28:1 → 5.02:1） | 断言从「写死 hex」改为**对比度契约**：亮面 ≥4.5:1、暗面 ≥3:1，并保留 `colorPrimary` 品牌色断言 |

### 2.2 工作台 1280 底栏 chip 压住「发送」（真实视觉缺陷）

- **现象**：1280×800 下 composer 底栏可用宽 297px，左组内容（更多 / 附件 / 5 枚频率 chip）合计 313px，`flex: 0 0 auto` + `overflow: visible` 让 chip 直接画到「发送」按钮底下 —— 与「每天」相交 15×22px、「每周」38×22px、「每月」10×22px，合计 836px²，连跑 5 次全中。
- **否决的两种修法**：`overflow: hidden` 会把 chip 裁成半截（审计判 `clipped`，用户也读不全）；横向滚动把单选控件藏进底栏，等于藏功能。
- **落地**：`@media (max-width: 1360px)` 下左组内部换行 —— 首行仍是「更多 / 附件」，频率 chip 整组落到第二行；`更多选项` 同时退成纯图标（`aria-label` 保名）。右组（发送）用 `:has(.cxwb-cadence)` 限定为仅在真的换成两行时才上对齐，避免 390px 单行态下发送与输入框相交 4px。
- **验证**：1280 / 1024 / 1440 / 390 × 明暗 = 0 重叠、0 裁切、0 溢出。

## 3. 视觉规范落地范围

- 页面骨架统一到 `cx-page`（灰底 + 面包屑 + 26px 主标题 + 分隔线 + 白色 `cx-card` 内容卡）。
- 统计块统一到 `cx-stat`（小写标签 + 28px/800 数值 + 分隔竖线）。
- 工作台 hero 与 whisper 阶段、任务/执行/产物的列表-详情排版、登录页品牌面、策略/能力/统计等高耗页的层级一并收口。
- 说明：`task-new`、`task-detail`、`execution-detail`、`sop-from-video`、`executor-install` 走各自既有版式（双栏表单、详情 Tab 版式），未套用 `cx-card` 词汇，但与全局栅格、字号阶、卡片圆角/描边一致。

## 4. 审计产物

- `summary.md` — 判定项汇总表
- 首屏截图 296 张（`/tmp/acf-console-audit/final2/shots`），命名 `页面-视口-主题.png`
