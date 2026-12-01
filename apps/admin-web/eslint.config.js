import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  // dist 是构建产物；e2e/.real-verify/ 是第 4 轮真机验收的一次性 harness
  // （已被 .gitignore 排除、CI clean checkout 不存在）。让 eslint 扫它只会把
  // 不入库的临时脚本的 lint 错误带进本地全链，与 CI 判定不一致——故一并忽略。
  { ignores: ['dist', 'e2e/.real-verify/'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // eslint-plugin-react-hooks 7 的 'recommended' 并入了 React Compiler
      // 时代的新规则（set-state-in-effect / refs / purity / immutability /
      // globals / static-components / use-memo 等）。它们要求「编译器可推导」
      // 的组件写法，存量代码（在 effect 里同步 setState 回填派生态等既定
      // 模式）大面积命中。本次依赖升级只对齐工具链版本，不借机重写组件；
      // 故显式关闭这批新规则（置于 spread 之后以覆盖之），保留经典契约
      // （rules-of-hooks / exhaustive-deps），待专门的编译器适配轮再逐条启用。
      'react-hooks/static-components': 'off',
      'react-hooks/use-memo': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/incompatible-library': 'off',
      'react-hooks/immutability': 'off',
      'react-hooks/globals': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/error-boundaries': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-render': 'off',
      'react-hooks/unsupported-syntax': 'off',
      'react-hooks/config': 'off',
      'react-hooks/gating': 'off',
      // react-refresh/only-export-components 收官（66→0）：本应用存在一类
      // 「页面/组件 + 纯函数同文件导出供测试锚定」的既定测试策略——纯函数
      // （状态派生/格式化/分类判定）与组件同文件，__tests__ 直接 import 断言。
      // 这些导出并非给其它组件消费（不破坏 fast-refresh 边界），而是测试锚点；
      // 挪文件会造成组件与被测纯函数的长期分叉（KpiSparkline 先例已证明此策略
      // 有效）。故用插件 0.5.x 的 allowExportNames 显式登记这批测试锚定函数：
      // 名单出现新条目时必须先确认「导出仅测试消费」再登记，组件间共享的逻辑
      // 一律挪 utils/（copyErrorText→utils/clipboard.copyText 先例）。
      'react-refresh/only-export-components': [
        'warn',
        {
          allowConstantExport: true,
          allowExportNames: [
            // ErrorFallback/RouteErrorBoundary（route-error-boundary.test 锚定）
            'isChunkLoadError',
            'isOfflineNow',
            // DashboardPage（design-audit-shard-a-stream / dashboard-trend-zerofill 锚定）
            'streamStatusBadge',
            'buildTrendData',
            // ApiKeysSettings（api-keys-settings.test 锚定）
            'apiKeyStatus',
            'apiKeyDeletable',
            // ExecutorPackagesPage（包名缩短纯函数，页内+测试消费）
            'shortUploader',
            // SsoCompletePage（sso-complete-page.test 锚定）
            'resolveErrorHint',
            // EventSubscriptionsSettings（event-subscriptions-settings.test 锚定）
            'subscriptionFailureStats',
            // F-9（UIAUDIT P3-2）：webhook URL 形状闸门（同文件测试锚定）
            'isValidWebhookUrl',
            // SecuritySettings（security-settings.test 锚定）
            'summarizeUserAgent',
            // DashboardEmptyGuide（显隐纯函数与组件天然同文件）
            'shouldShowEmptyGuide',
            // GroupFilterBar（executor-ui07.test 锚定）
            'groupBuckets',
            // BatchActionBar 向后兼容 re-export（executor-ui07.test 锚定）
            'runBatch',
            // ExecutionInfoCard 常量（ui09-mobile-pages / antd-deprecation-clean 锚定；
            // 常量对象字面量不在 allowConstantExport 覆盖内，登记名字豁免）
            'UI09_DESCRIPTIONS_COLUMN',
            // settings AI 配置数值校验（P3-1，settings.ai.test 锚定；
            // 仅测试消费——组件间共享需挪 utils/）
            'isValidAiNumber',
            'AI_NUMBER_FIELDS',
          ],
        },
      ],
    },
  },
  // V3 重构护栏：工作台 / 执行总览 / 页面原语只允许 antd token 与 theme.useToken()，
  // 任何新增的硬编码色值在这里直接写不进去，避免再靠事后 UX 测试逐条捞漂移。
  {
    files: [
      'src/components/ui/page-kit.tsx',
      'src/pages/DashboardPage.tsx',
      'src/pages/WorkbenchPage.tsx',
      'src/pages/workbench/*.tsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i]',
          message: '禁止硬编码色值：从 theme.useToken() 或 src/theme/tokens.ts 的令牌取值。',
        },
      ],
    },
  },
)
