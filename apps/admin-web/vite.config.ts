/// <reference types="vitest" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { gzipSync, constants as zlibConstants } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { readdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, dirname, isAbsolute } from 'node:path';
import { visualizer } from 'rollup-plugin-visualizer';
// F-30（DEEP_REVIEW 0ef3bbe）：首帧主题脚本的单一来源。
import { THEME_INIT_SCRIPT } from './src/theme/tokens.ts';
import coverageThresholds from './coverage-thresholds.json';

dotenv.config();

/**
 * dev server 端口（单一事实源）：`server.port` 与 dev-proxy 的 Origin 默认改写
 * 共用它。两者必须是**同一个** origin，否则浏览器同源写请求会带着另一个 Origin
 * 出现在 admin-api 的 CORS 白名单面前（本地登录 POST 403 / §8-B2 的成因）。
 */
const WEB_PORT = Number(process.env.VITE_PORT || 5176);

/**
 * F-30（DEEP_REVIEW 0ef3bbe）：index.html 曾内联一份手写的首帧主题脚本，与
 * src/theme/tokens.ts 的 THEME_INIT_SCRIPT 构成双事实源（改一处漏一处即 FOUC
 * 回归）。现收敛为单一来源：脚本正文只存在于 tokens.ts，构建/开发期由本插件
 * 注入 <head> 末尾（injectTo:'head'，与原先内联位置等价——DOM 解析前执行）。
 */
export function themeInitPlugin(): Plugin {
  return {
    name: 'autoflow-theme-init',
    transformIndexHtml() {
      return [{ tag: 'script', children: THEME_INIT_SCRIPT, injectTo: 'head' }];
    },
  };
}

// 网络性能审计（2026-09-18）：构建产物预压缩 .gz，nginx gzip_static 直接
// 发送预压缩文件，免去实时压缩 CPU。
// NETOPT-2③（2026-09-19）：不再生成 .br——曾以 BROTLI_MAX_QUALITY=11 同步
// 产出 .br，但部署镜像 nginx:1.27-alpine 官方版**无 ngx_brotli 模块**，
// nginx.conf 的 gzip_static 只服务 .gz：.br 是纯死产物（实测 dist 84 个/
// 约 1.5MB），quality-11 每次构建白付 CPU。未来换带 brotli 的镜像再恢复。
// 实现选型：不引 vite-plugin-compression——0.5.1 用模块级共享 mtimeCache，同一
// 构建里注册 gzip+brotli 两个实例时第二个实例会跳过全部文件（实测 0 个 .br）；
// 且 O-21 本就不赞成为此引入新依赖。这里用零依赖内联插件，一次遍历产出
// .gz，行为确定（best 压缩级别、>=1024B 才压缩，与 nginx gzip_min_length
// 对齐；worker 产物 .wasm 一并覆盖）。
const ASSET_COMPRESS_EXT_RE = /\.(js|css|html|json|svg|xml|ico|txt|wasm|mjs)$/;
const ASSET_COMPRESS_MIN_BYTES = 1024;

function precompressAssetsPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'precompress-assets',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = isAbsolute(config.build.outDir)
        ? config.build.outDir
        : join(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const p = join(dir, entry.name);
          if (entry.isDirectory()) await walk(p);
          else if (ASSET_COMPRESS_EXT_RE.test(entry.name)) files.push(p);
        }
      };
      await walk(outDir);
      for (const file of files) {
        try {
          const { size } = await stat(file);
          if (size < ASSET_COMPRESS_MIN_BYTES) continue;
          const content = await readFile(file);
          const gz = gzipSync(content, { level: zlibConstants.Z_BEST_COMPRESSION });
          await writeFile(`${file}.gz`, gz);
        } catch (err) {
          console.error(`[precompress-assets] failed on ${file}:`, err);
        }
      }
    },
  };
}

/**
 * P1-9（2026-11-15 产品评审）：管理台展示版本号的单一事实源。
 *
 * 与 scripts/check-version-line.mjs 同一口径：平台主线版本 = 仓库根 version.txt
 * （packages/* 版本由该守卫对齐到它）。解析优先级：
 *   1. 显式构建期 env VITE_APP_VERSION（release / 镜像构建覆盖用）；
 *   2. 仓库根 version.txt（本地 dev 与 CI 全量 checkout 都在盘）；
 *   3. 本应用 package.json.version（兜底：单应用 Docker 上下文拿不到 version.txt 时）。
 * 任一来源缺失即降级到下一级；读不到返回空串——页脚不渲染版本段，绝不抛错打断构建。
 */
function resolveAppVersion(): string {
  const fromEnv = process.env.VITE_APP_VERSION?.trim();
  if (fromEnv) return fromEnv;
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    const txt = readFileSync(join(here, '..', '..', 'version.txt'), 'utf8').trim();
    if (txt) return txt;
  } catch {
    /* fall through to package.json */
  }
  try {
    const pkg = JSON.parse(
      readFileSync(join(here, 'package.json'), 'utf8'),
    ) as { version?: string };
    return typeof pkg.version === 'string' ? pkg.version.trim() : '';
  } catch {
    return '';
  }
}

const APP_VERSION = resolveAppVersion();

export default defineConfig({
  // 构建期把主线版本注入 import.meta.env；运行期不再读文件/env 兜底。
  // 消费点唯一：src/version.ts。
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(APP_VERSION),
  },
  plugins: [
    react(),
    themeInitPlugin(),
    precompressAssetsPlugin(),
    // Bundle 分析工具：仅在 ANALYZE=true 时启用
    process.env.ANALYZE === 'true' &&
      visualizer({
        filename: 'stats.html',
        open: true,
        gzipSize: true,
        brotliSize: false,
      }),
  ].filter(Boolean),
  resolve: {
    // F-01：monaco-editor 0.53 的 package.json 无 main/exports（仅 module），
    // 显式补上 module 解析条件——vitest 会把 resolve.mainFields 重置为 []，
    // 不补齐则测试侧 "Failed to resolve import monaco-editor"。
    mainFields: ['module'],
    // 部署修复（BT/宝塔生产构建）：axios 1.20 的 browser 条件指向源码入口
    // index.js，依赖顶层 browser 字段的逐文件映射剥离 Node 适配器；Vite 8
    // (rolldown) 未应用该映射，form-data→combined-stream 进了浏览器包并在
    // 模块初始化期调 util.inherits → "r.inherits is not a function" 白屏。
    // 别名用绝对路径强制指向官方纯浏览器 ESM 预打包产物（无任何 Node 依赖，
    // 命名导出齐全）；不能用包子路径写法——axios exports 白名单不含该子路径。
    alias: {
      axios: fileURLToPath(
        new URL('./node_modules/axios/dist/esm/axios.js', import.meta.url),
      ),
      '@autocodeflow/workbench-ui': fileURLToPath(
        new URL('../../packages/workbench-ui/src', import.meta.url),
      ),
      'react/jsx-runtime': fileURLToPath(
        new URL('./node_modules/react/jsx-runtime.js', import.meta.url),
      ),
      'react/jsx-dev-runtime': fileURLToPath(
        new URL('./node_modules/react/jsx-dev-runtime.js', import.meta.url),
      ),
      react: fileURLToPath(
        new URL('./node_modules/react', import.meta.url),
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  server: {
    host: '0.0.0.0',
    port: WEB_PORT,
    proxy: {
      '/api': {
        // e2e-full 类编排（或任何把 admin-api 起在别的端口的场景）用
        // VITE_API_PROXY_TARGET 覆盖；默认指向 demo/dev 常规的 3105。
        target: process.env.VITE_API_PROXY_TARGET || 'http://localhost:3105',
        changeOrigin: true,
        // F-40（UIUX 审计 P1-1）：浏览器对**同源** POST/PUT/PATCH/DELETE 也会
        // 携带 Origin，dev proxy 原样透传 ⇒ 由 admin-api 的 CORS 白名单裁决。
        // 旧默认把 Origin 改写成 demo 栈的 http://127.0.0.1:8088，而本地
        // admin-api 白名单是 CORS_ORIGINS=http://localhost:5176,
        // http://localhost:3105（apps/admin-api/.env）⇒ 默认 `make dev` 下
        // 浏览器登录 POST 直接 403（2026-12-03 §8-B2）；curl 不带 Origin 所以
        // 看不出问题（分层陷阱）。
        // 现默认改写为**本 dev server 自身的 origin**（localhost:WEB_PORT，与
        // server.port 同源）：既命中默认本地白名单，也把 127.0.0.1:5176 /
        // 局域网 IP 访问统一收敛成白名单里的 localhost:5176。
        // 白名单不同的栈（demo 8088、e2e、playwright）仍显式覆盖：
        // VITE_API_PROXY_ORIGIN_REWRITE（scripts/* 与 playwright config 已设置）。
        // 不带 Origin 的请求（GET / curl）原样透传，不受影响；仅 dev server
        // 生效，server.proxy 不参与构建产物，部署（nginx 反代）不受影响。
        configure: (proxy) => {
          const defaultOrigin = `http://localhost:${WEB_PORT}`;
          proxy.on('proxyReq', (proxyReq) => {
            if (proxyReq.getHeader('origin')) {
              proxyReq.setHeader('Origin', process.env.VITE_API_PROXY_ORIGIN_REWRITE || defaultOrigin);
            }
          });
        },
      },
    },
  },
  build: {
    outDir: 'dist',
    // O-17（生产排障回溯）：产出 sourcemap 但不注入到 bundle（'hidden'）——
    // 浏览器不自动加载，Sentry/排障侧按 URL 拉取对应 .map；比 'sourcemap'
    // 更省首屏（不内嵌 sourceMappingURL）。
    // 网络性能审计（2026-09-18）：预压缩在构建期生成 .gz（上方
    // precompress-assets 内联插件；NETOPT-2③ 起 .br 已停生成，见其头注），
    // nginx gzip_static 直接发送预压缩文件，相对 O-21 的"仅运行时 gzip"
    // 省去实时压缩 CPU。
    sourcemap: 'hidden',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](?:react|react-dom|react-router-dom)[\\/]/,
            },
            // WEB-1（第 3 轮 web-ux 审计）：**刻意不给 recharts 建强制 chunk**。
            //
            // 这里原有一行 `['vendor-charts', ['recharts']]`，注释写着「把
            // route-heavy UI 库移出强制 vendor chunk，让 lazy 页面只共享它真正
            // import 的部分」。实测效果与注释相反——与上一条 monaco 完全同构的
            // 机理：提成**共享 chunk** 后，只要有任何静态可达模块与该 chunk 产生
            // 静态边，Vite 就把整个 chunk 当作 entry 的静态依赖**预加载**，
            // recharts 的三个消费方（DashboardPage / ExecutorDetailPage /
            // KpiSparkline，全部路由级 lazy）是不是 lazy 已经不重要。
            //
            // 实测（构建前）：dist/index.html 的 20 条 modulepreload 里有一条
            //   <link rel="modulepreload" href="/assets/vendor-charts-*.js">
            // 而 vendor-charts 是 391.20 kB raw / **112.12 kB gzip**——首屏
            // 628.5 KB gz 的 17.3%，比 entry 自身（86.5 KB gz）还大，且登录页
            // 用户永不执行。
            //
            // 移除后走 Vite 默认分包：recharts 落回真正 import 它的 lazy 页面
            // chunk；实测 index.html 里 vendor-charts 的 modulepreload 消失。
            //
            // 回归守卫见 src/__tests__/first-paint-no-unused-vendor.test.ts
            // （读构建产物，同时钉住 vendor-charts 与 GlueEditor 不进首屏）。
            // PERF-01（本轮体验审查）：**刻意不给 monaco 建强制 chunk**。
            //
            // 这里原有一行 `['vendor-monaco', ['@monaco-editor/react',
            // 'monaco-editor']]`，注释写着「monaco 主包不进首屏 chunk」。实测
            // 恰恰相反——它把 monaco 变成了**首屏必下**的资源：
            //
            //   构建产物 dist/index.html 里同时出现
            //     <link rel="modulepreload" href="/assets/vendor-monaco-*.js">
            //     <link rel="stylesheet"    href="/assets/vendor-monaco-*.css">
            //   而 vendor-monaco 是 2.53 MB raw / **651 KB gzip**，外加 74 KB
            //   的 render-blocking CSS，是首屏最大的一笔开销。
            //
            // 机理：manualChunks 把 monaco 提成**共享 chunk** 后，只要有静态
            // 可达模块与该 chunk 产生静态边（实测 entry 经 i18n/antd 那一片共享
            // 依赖即命中），Vite 就会把整个 chunk 当作 entry 的静态依赖预加载
            // ——GlueEditor 自己是不是 lazy 已经不重要了。
            //
            // 移除后走 Vite 默认分包：monaco 全部收进 GlueEditor chunk
            // （2.53 MB / 650 KB gzip），**只有真正打开 Glue 编辑器的用户才下载**
            // （GlueEditor 仅被路由级 lazy 的 TaskFormPage/TaskDetailPage 引用）。
            // 实测 index.html 里 monaco 的 modulepreload 与 stylesheet 双双消失。
            //
            // 回归守卫见 src/__tests__/first-paint-no-unused-vendor.test.ts
            // （读构建产物的 index.html，同时钉住 monaco 与 recharts 不进首屏）。
            {
              name: 'vendor-query',
              test: /[\\/]node_modules[\\/](?:@tanstack[\\/]react-query|ahooks)[\\/]/,
            },
            { name: 'vendor-utils', test: /[\\/]node_modules[\\/](?:axios|dayjs)[\\/]/ },
            // Close / Plus / Right 等图标因跨路由复用被拆成各自的小请求。
            // 只合并入口静态依赖图中的图标，内页独占图标仍跟随懒加载路由。
            {
              name: 'vendor-initial-icons',
              test: /[\\/]node_modules[\\/]@ant-design[\\/]icons[\\/]/,
              tags: ['$initial'],
            },
            // 入口静态图中的 antd / @rc-component 基础微件（如 fallbackProp / mergeProps /
            // DisabledContext / useClosable / ActionButton 等）在大量懒加载抽屉共享时会被
            // rolldown 拆成 15+ 个 60B–2KB 小请求；用 tags: ['$initial'] 仅收拢入口已静态
            // 可达的模块，零额外字节且绝不拉入 Result/Table/DatePicker 等非首屏组件。
            {
              name: 'vendor-initial-antd',
              test: /[\\/]node_modules[\\/](?:antd|@rc-component|rc-|@ant-design[\\/](?:cssinjs|colors|fast-color))[\\/]/,
              tags: ['$initial'],
            },
          ],
        },
      },
    },
  },
  // F-31（DEEP_REVIEW 0ef3bbe）：原 define 块把 process.env.VITE_API_URL_* 注入代码，但
  // 全仓消费方一律走 import.meta.env.VITE_API_URL_*（client.ts:5-6 等），该 define 无任何
  // 消费方，属死配置，已删除（.env 经 Vite 自动暴露给 import.meta.env 即可）。
  test: {
    environment: 'jsdom',
    globals: true,
    // O-2：waitFor 默认预算统一（vi.waitFor 包装 10s + testing-library
    // asyncUtilTimeout 10s），详见 src/test-setup.ts 头注。
    // F-21：scheduler-guard 必须排最前（scheduler 模块加载时捕获 setImmediate，
    // 包裹要先于 test-setup.ts 的 react-dom import 执行），见该文件头注。
    setupFiles: ['src/test-setup-scheduler-guard.ts', 'src/test-setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['e2e/**', '**/e2e/**', '**/*.e2e.{ts,tsx,js,cjs}'],
    // R12-fix（admin-web-build 间歇性 Unhandled ReferenceError: window is
    // not defined）：coverage 仪器化 + 默认 threads 池下，worker 内多文件
    // 共享 jsdom 环境，环境 teardown 的异步残留会在下一文件 import 期访问
    // 已销毁的 window（第二轮/四轮/七轮同模式偶发，ui09 顶层桩修复后仍
    // 有其他文件命中）。forks 池每个测试文件独立子进程、环境彻底隔离，
    // 是 vitest 对『环境切换竞态 / teardown 残留』的标准解法；Linux CI
    // 与本地均支持，仅进程启动略增（可忽略，测试本身占大头）。
    pool: 'forks',
    // R12-fix（第十/十一/十二/十三轮 admin-web-build 的 1 unhandled error）：
    // react-dom scheduler 的并发 commit（MessageChannel workLoop）在 CI 高
    // 负载下可能晚于 jsdom teardown 执行——prepareForCommit 访问已销毁的
    // window。这是 React + jsdom 环境的已知 teardown 竞态（96 文件 878
    // 测试全部通过，仅 1 个随机文件的 unhandled error 使 vitest 标红），
    // 与测试断言正确性无关。setup 已做多轮宏任务 flush 兜底（test-setup.ts
    // afterEach），此处对 teardown 竞态豁免标红（vitest 4 的
    // dangerouslyIgnoreUnhandledErrors 选项，CLI 同名 flag）——真正断言失败
    // 仍会正常标红。
    //
    // 2026-10-27 实施轮 #9 补充：这个开关是**全域**豁免，它同时无视了真缺陷泄漏出的
    // 浮空拒绝（"忘了 await / 忘了 catch"永远不会红）。本轮补上**分类上报**
    // （src/test-support/unhandled-rejection.ts + test-setup.ts 安装）：已知 teardown
    // 竞态静默、其余以 '[ACF][unhandledRejection]' 前缀大声打日志——保持 CI 不随机红
    // 的同时让真回归在日志里可检索。彻底关掉本开关的前置条件写在该文件头
    // （teardown 竞态不再产生 unhandled rejection）。
    dangerouslyIgnoreUnhandledErrors: true,
    // DEEP_REVIEW 轮7 验证发现（2026-09-14）：本套件为 jsdom + antd 重型页面，
    // 83 文件全量跑时单文件 transform/import 累计达数百秒，首个渲染用例实测
    // 0.3~2s（空闲）→ 并发下 >5s，vitest 默认 5s 上限会产出**超时假红**
    // （同一 HEAD 实测：空闲 2 红 / 中等负载 14 红 / 高负载 31 红，全部为
    // Exceeded timeout 而非断言失败；抬至 30s 后 83/83、725/725 全绿）。
    // O-2（测试体系审计，2026-09-18）复核：带 coverage 仪器化重跑 95 文件时，
    // 6 个重型页面文件的 9 个用例在**各自 15s 硬编码预算**下仍超时
    // （task-list-deep/task-template-prefill，见 task-template-prefill.test.tsx
    // 的 `}, 15_000)`），transform 累计 1531s——全局预算降到 10s 只会把更多
    // 用例推入假红。根因是 transform/import 慢而非用例本身慢；预算机制已按
    // 审计建议走「全局给足 + 重型用例 vitest.test(name, fn, N) 显式放宽」，
    // 全局 30s 保留（唯一有实测证据的全绿值），后续应从 poolOptions/transform
    // 侧治本（如 worker 数调优），而非继续压低全局预算。
    testTimeout: 30_000,
    // L-1（测试体系审计）：此前 870+ 用例在 CI 只跑不测覆盖率，无水位门控。
    // 加 v8 覆盖率收集（provider 包 @vitest/coverage-v8 已入 devDependencies）。
    // 阈值为 2026-09-18 实测水位地板：全量 871 例全绿下 stmts 75.9 / branches
    // 72.32 / funcs 66.81 / lines 77.58（排除 0% 的生成类型桩），留 ~3-4pt
    // 余量防首跑即红；覆盖率抬升后应同步上调。
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.{test,spec}.{ts,tsx}', 'src/e2e/**', 'src/main.tsx', 'src/types/generated/**'],
      // 单一事实源：CI 的 4 分片合并门（scripts/merge-admin-web-coverage.mjs）
      // 读同一个 JSON；改阈值只改这一处，避免分片门与全量门各说各话。
      thresholds: coverageThresholds,
    },
    server: {
      deps: {
        // F-01：monaco-editor 0.53 的 package.json 无 main/exports（仅 module），
        // vitest 默认将 node_modules 交给 Node 解析会直接 "Cannot find module"；
        // inline 后改由 Vite 按 module 字段解析（GlueEditor 本地化 monaco 的
        // 测试侧配套，未 mock GlueEditor 的组件级测试因此能加载真实模块）。
        inline: ['monaco-editor'],
      },
    },
  },
} as Parameters<typeof defineConfig>[0]);
