/**
 * R32 收尾自检聚合器（独立 runner）。
 *
 * 背景：`local-agent.selftest.mjs` 已逼近体量闸（非注释行 900 上限），不能再继续
 * 追加直连 import。这里把 R32 收尾补齐的一批 local-agent 自检拆到第二个聚合文件，
 * 由主入口 `await import('./local-agent-extra.selftest.mjs')` 串起来；两者共享同一
 * 测试进程顺序执行，不并入主入口的 R22–R29 共享状态数组。
 */
await import('./__tests__/action-error.selftest.mjs');
await import('./__tests__/session-filter.selftest.mjs');
await import('./attention-badge.selftest.mjs');
await import('./bridge-console.selftest.mjs');
await import('./connection-state.selftest.mjs');
await import('./composer/use-command-catalog.selftest.mjs');
await import('./conversation/planSteps.selftest.mjs');
await import('./executor-metrics.selftest.mjs');
await import('./first-run-workbench.selftest.mjs');
await import('./git-diff.selftest.mjs');
await import('./model-picker-groups.selftest.mjs');
await import('./perf-fixes.selftest.mjs');
await import('./perf-typing-r33.selftest.mjs');
await import('./perf-renderer-r33.selftest.mjs');
await import('./prompt-history.selftest.mjs');
await import('./relay-dynamic.selftest.mjs');
await import('./result-util.selftest.mjs');
await import('./retryable-chain.selftest.mjs');
await import('./revert-ui.selftest.mjs');
await import('./rewind-ui.selftest.mjs');
await import('./spec-tests.selftest.mjs');
await import('./unread-write.selftest.mjs');
await import('./workspace-hub.selftest.mjs');
// 2026-12-26/27 对齐轮：侧栏交互、设置层级、对话审批/输入密度/步骤阅读。
// 主入口已贴 900 行体量闸，按本文件既有分工继续由第二个聚合器串起。
await import('./rail-ux.selftest.mjs');
await import('../pages/settings/settings-hierarchy.selftest.mjs');
await import('./approval-reading.selftest.mjs');
await import('./composer-density.selftest.mjs');
await import('./flow-reading.selftest.mjs');
// Wave 60：待我处理全会话聚合 + 会话栏 R16 交互（此前未接线，补齐入口闭包）。
await import('../components/needsYou/__tests__/needs-you.selftest.mjs');
await import('./components/__tests__/r16-interactions.selftest.mjs');
await import('./approval-facts.selftest.mjs');
