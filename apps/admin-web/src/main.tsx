// BOOTSTRAP-EARLY：必须保持为第一个 import——ESM 先求值它再求值 react/antd 等，
// 保证全局错误兜底在「模块求值期」白屏之前就装好（详见 ./bootstrap-errors）。
import './bootstrap-errors';
// DatePicker 由 ConfigProvider 选择语言，Day.js 需先注册对应的月份和星期名称。
import 'dayjs/locale/zh-cn';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { ErrorBoundary } from 'react-error-boundary';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { router } from './router';
import ErrorFallback from './components/ErrorFallback';
import { ThemedProviders, wireThemeSync } from './theme/ThemeProviders';
import { wireAppearanceSync } from './utils/appearance-prefs';
// F-32（DEEP_REVIEW 0ef3bbe）：QueryClient 默认配置（含重试职责归一）抽到
// api/queryClient.ts，便于单测断言默认值；main.tsx 只负责挂载。
import { queryClient } from './api/queryClient';
import { prefetchBootstrap } from './lib/bootstrap-prefetch';
import { runStartupRecovery } from './lib/startup-recovery';
// Global CSS: one cascade chain — tokens -> base -> components -> motion ->
// responsive -> page-overrides. index.css keeps only guarded shell rules.
import './index.css';
import './styles/acf-tokens.css';
import './styles/acf-base.css';
import './styles/a11y-focus.css';
import './styles/acf-components.css';
import './styles/acf-motion.css';
import './styles/acf-responsive.css';
import './styles/range-picker-responsive.css';
import './styles/acf-page-overrides.css';
// CONSOLE-V5 全局词汇：cx-* 类名只在消费它的元素上生效（无元素选择器、无
// .ant-* 覆盖），因此全站引入是安全的，且让 30+ 实体页可以按同一套骨架施工。
// console-lists-v5 只含列表/面板/工具条词汇；页面私有细节仍留在各自 *-v5.css。
import './styles/console-v5.css';
import './styles/console-lists-v5.css';
import './styles/motion-polish.css';
import './styles/workbench-polish.css';
import './styles/ux-delight-wave51.css';
import './components/settings/appearance-wave58.css';

// UI-02：data-theme 属性 + system 态 matchMedia 订阅（模块加载期接线一次）
wireThemeSync();
wireAppearanceSync();
// R120-H3：启动刷新/冷启动分流与 fail-closed 恢复决议（不阻塞渲染）
runStartupRecovery();
// R90-D1（R4 范式）：启动预取首屏 profile，不阻塞渲染；未登录/角色已知时不发请求
prefetchBootstrap();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <QueryClientProvider client={queryClient}>
        <ThemedProviders>
          <RouterProvider router={router} />
        </ThemedProviders>
        {process.env.NODE_ENV === 'development' && (
          <ReactQueryDevtools initialIsOpen={false} />
        )}
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
