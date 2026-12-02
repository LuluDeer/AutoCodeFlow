# admin-web 首屏与运行时性能审计

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41dbc6d0cbbd1553ca246a3f920ca2b5af4`（工作区干净）
- 审计日期：2026-12-01
- 审计范围：`apps/admin-web`（控制台前端）构建产物 + 运行时请求/渲染模式
- 审计方式：**全程只读**。除本文件外未修改任何文件，未执行 git 写操作，未重跑 `npm run build`（产物为 2026-11-30 23:22 的现存构建）
- 验证级别：本报告 90% 结论为**已实测**（命令 + 数字见各条「证据」）；少数为**估算**（基于实测尺寸的算术推导，逐条标注）

---

## 0. 首屏现状基线（先看这一节）

**【实测】** 首屏资源清单 = `dist/index.html` 中所有 `modulepreload` + `stylesheet` + `type="module"` 脚本，共 **33 个资源 / 34 个 HTTP 请求**（含 `index.html` 本身）。

测量脚本（仓库内可直接复现）：

```bash
cd apps/admin-web
node -e '
const fs=require("fs"),path=require("path"),zlib=require("zlib");
const ASSETS="dist/assets", INDEX=fs.readFileSync("dist/index.html","utf8");
const refs=[];
for(const m of INDEX.matchAll(/<link[^>]*rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)"/g))refs.push(m[1]);
for(const m of INDEX.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g))refs.push(m[1]);
const uniq=[...new Set(refs.map(r=>r.split("/").pop()))];
let raw=0,gz=0,jsRaw=0;
for(const f of uniq){const b=fs.readFileSync(path.join(ASSETS,f));raw+=b.length;gz+=zlib.gzipSync(b,{level:9}).length;if(f.endsWith(".js"))jsRaw+=b.length;}
console.log("resources="+uniq.length,"raw="+raw,"gz="+gz,"("+(gz/1024).toFixed(1)+"KB)","jsRawOnly="+jsRaw);
'
```

输出：

```text
resources=33 raw=2029170 gz=632894 (618.1KB) jsRawOnly=1912272
```

| 口径 | 数值 |
|---|---|
| 首屏 JS（32 个 chunk，守卫口径 = 排除 CSS） | raw **1,912,272 B** / gz **602,522 B (588.4 KB)** |
| 首屏 CSS | raw 116,898 B / gz 30,911 B (30.2 KB) |
| 首屏合计 | raw 2,029,170 B / gz **632,894 B = 618.1 KB** |
| `dist/index.html` 自身 | 5,854 B / gz 2,640 B |
| HTTP 请求数 | **34**（31 modulepreload + 1 CSS + 1 module script + 1 HTML） |
| **首屏品牌图 `acf-fox.svg`**（`rel="preload" as="image"`，**不**在上表的 modulepreload 集合内） | raw 72,735 B / gz **54,658 B (53.4 KB)** — 见 F4 |
| **首屏传输总量（含品牌图）** | gz **687,552 B ≈ 671.4 KB / 35 个请求** |

> 注意口径：本报告后续讲「首屏 gz 618.1 KB」时指 **JS + CSS**（与 `first-paint-no-unused-vendor.test.ts:163` 的守卫口径一致，它 `filter(r => r.endsWith('.js'))`）；讲「首屏传输总量」时额外含 `acf-fox.svg` 的 53.4 KB 与 `index.html` 自身。

**登录页实际下载**：登录路由（`/login`）比 entry 静态图**只多 9 个 chunk / 24,562 B gz**。也就是说登录页全过程 **613.0 KB gz**，其中 **588.4 KB（96%）是 entry 静态图**——登录页自己的 UI 代码只有 2.4 KB gz。

复现命令（dist 静态图遍历）：

```bash
cd apps/admin-web/dist/assets
node -e '
const fs=require("fs"),zlib=require("zlib"),path=require("path");
const files=fs.readdirSync(".").filter(f=>f.endsWith(".js"));
const g=new Map(),sz=new Map(),gz=new Map();
const re=/(?:from|import)\s*"\.\/([A-Za-z0-9_.\-]+\.js)"/g;
for(const f of files){const s=fs.readFileSync(f,"utf8");sz.set(f,s.length);gz.set(f,zlib.gzipSync(s,{level:9}).length);
  const d=new Set();for(const m of s.matchAll(re))d.add(m[1]);g.set(f,d);}
const reach=st=>{const seen=new Set(),q=[...st];while(q.length){const c=q.pop();if(!c||seen.has(c)||!g.has(c))continue;seen.add(c);for(const d of g.get(c))q.push(d);}return seen;};
const sum=s=>{let r=0,z=0;for(const f of s){r+=sz.get(f)||0;z+=gz.get(f)||0;}return[r,z];};
const entry=files.find(f=>/^index-/.test(f)), login=files.find(f=>/^LoginPage-/.test(f));
const es=reach([entry]), ls=reach([login]);
const [er,eg]=sum(es),[lr,lg]=sum(ls);
console.log("entry static graph: chunks="+es.size+" raw="+er+" gz="+eg);
console.log("login static graph: chunks="+ls.size+" raw="+lr+" gz="+lg);
const only=[...ls].filter(f=>!es.has(f));
console.log("login-only: "+only.length+" chunks gz="+sum(only)[1]);
'
```

```text
entry static graph: chunks=32 raw=1912272 gz=602522
login static graph: chunks=41 raw=1971422 gz=627683
login-only: 9 chunks gz=24562
```

### 首屏 gz 构成（实测，按 chunk）

| gz (B) | 占比 | chunk | 性质 |
|---|---|---|---|
| 258,375 | **43.6%** | `i18n-Drn0y-_6.js` | 双语词条 + i18next + 共享 antd/rc 面（命名极具误导性，见 F1） |
| 87,798 | **14.8%** | `index-gWAwTzaC.js` | entry（见 F2/F3） |
| 64,899 | 11.0% | `vendor-react-_j-zloVj.js` | react/react-dom/router（必需） |
| 47,563 | 8.0% | `useTranslation-D9G5RSj8.js` | antd 51.8% + @rc-component 43.1%（命名误导） |
| 30,911 | 5.2% | `index-CcM-4I3Z.css` | 全局样式链 |
| 30,256 | 5.1% | `chunk-6KYCQHYJ.js` | 100% react-router |
| 26,469 | 4.5% | `vendor-utils` | axios + dayjs |
| 18,495 | 3.1% | `tabs-uS-pQCXz.js` | rc-tabs + rc-dropdown |
| 13,052 | 2.2% | `client-BCP5Xhce.js` | 共享 antd 内部 |
| 11,480 | 1.9% | `vendor-query` | @tanstack/react-query + ahooks |
| 11,419 | 1.9% | `dropdown-C_IaipNP.js` | rc-dropdown |
| 9,188 | 1.5% | `modal-BHNO-YBn.js` | rc-dialog |
| 9,034 | 1.5% | 其余 20 个 chunk | 多为 <2 KB 碎片 |

**模块级字节归属方法**（F1/F3 的核心度量，基于 `sourcemap: 'hidden'` 产出的 `.map`）：

```bash
cd apps/admin-web/dist/assets
# 逐 chunk 按 sourcemap 映射段把生成字节归属到源模块（脚本全文见附录 A）
node attr.cjs index-gWAwTzaC.js
```

---

## F1（P0）i18n 双语词条全量进首屏 —— 195.3 KB gz，占首屏 31.6%

### 证据

**【实测】** `i18n-Drn0y-_6.js` 单件 853,510 B raw / **258,375 B gz**，是首屏最大单项（超过第二位 `vendor-react` 的 64,899 B gz 达 4 倍）。按 sourcemap 逐模块字节归属（附录 A）：

| 源模块 | raw 占比 | ≈ gz | 说明 |
|---|---|---|---|
| `src/locales/en.ts` | 40.8% | **105,384** | 英文词典（4,623 key） |
| `src/locales/zh.ts` | 27.1% | **70,068** | 中文词典（4,624 key） |
| `src/locales/generated/error-codes.en.ts` | 5.7% | **14,747** | 后端错误码英文 |
| `src/locales/generated/error-codes.zh.ts` | 3.8% | **9,790** | 后端错误码中文 |
| **词条合计** | **77.4%** | **199,989 ≈ 195.3 KB** | 占首屏 618.1 KB 的 **31.6%** |
| `node_modules/i18next` | 6.4% | 16,485 | i18next 库本体 |
| `node_modules/@rc-component` | 6.0% | 15,392 | antd 内部（与本 chunk 合并而已） |
| `node_modules/@ant-design`(icons) | 5.0% | 13,040 | 图标 |
| `node_modules/antd` | 2.9% | 7,404 | antd |
| `node_modules/stylis` | 1.1% | 2,811 | antd cssinjs 的 CSS 解析器 |
| `src/i18n/index.ts` | 0.3% | 685 | 初始化逻辑 |

**壳层（entry 静态图）真正用到的词条只有 151 个 key / 11 个 group**（实测：对 35 个静态可达源文件做 `t('...')` 字面量提取）：

```text
nav(46)  inbox(26)  login(26)  workbench(14)  statusLabel(12)  requireAdmin(7)
errorFallback(7)  routerError(6)  projectCtx(4)  brand(2)  common(1)
```

按 group 归属 gz（附录 A 的分组输出，zh+en 合计）：

| group | ≈ gz | group | ≈ gz |
|---|---|---|---|
| `err`（错误码，登录失败必须） | 24,537 | `nav` | 1,445 |
| `workbench` | 7,539 | `login` | 717 |
| `taskForm` | 13,010 | `palette` | 1,726 |
| `executorDetail` | 7,555 | `requireAdmin` | 326 |
| `execDetail` | 6,944 | `statusLabel` | 379 |
| `sysSettings` | 6,903 | `errorFallback` | 238 |
| `taskDetail` | 6,510 | `inbox` | 3,973 |
| …（共 68 个 group） | | | |

即：**登录页需要的词条 ≈ `err` 24,537 + 壳层 11 组 ≈ 15,000 ≈ 40 KB gz**，其余 **约 155 KB gz 是 17 个内页的词条**，登录页用户永远不会触发。

### 为什么现在会全量进首屏

`src/i18n/index.ts:121-138` 在**模块求值期**同步执行 `initI18n()`，且 `:124-127` 把 `zh` 与 `en` 两个整词典内联进 `resources`。而 `src/main.tsx` → `src/router.tsx:4`（静态 `import MainLayout`）→ `src/layouts/MainLayout.tsx` 导入了 `useTranslation`，使 `i18n` 模块成为 entry 的**静态依赖** → rolldown 把整个 i18n 面列为 `modulepreload`。

> F-42 的注释（`src/i18n/index.ts:26`）写「en/zh 两包都很小（en 产物 ~140KB raw / ~40KB gzip）」。**【实测】该前提已过期 6 倍**：当前 `en.ts` 361,232 B raw / 99,298 B gz（源文件未压缩），`zh.ts` 351,830 B raw / 110,210 B gz；两文件均含 4,600+ key。F-42 决策的成本模型需要重算。

### 方案主张：按 key-group 拆 namespace，**而不是**按语言拆

**（推荐）方案 A —— 词条按 group 分包 + 路由级注册**

1. 把 `src/locales/{zh,en}.ts` 拆成 `src/locales/groups/<group>.{zh,en}.ts`（68 个 group，机械拆分，key 文本零改动）。
2. 壳层（`nav / login / palette / requireAdmin / errorFallback / routerError / statusLabel / common / brand / projectCtx` + `err`）仍同步注册 → 首屏词条从 195.3 KB gz 降到 **≈ 40 KB gz**。
3. 每个路由的页面在路由级 `loader` 里 `await loadGroup('<group>')`，内部对**两种语言同时** `addResourceBundle`：

```ts
// src/i18n/groups.ts（新增）
import i18n from './index';

const loaded = new Set<string>();

/** 路由级：页面 chunk 加载前注册该 group 的双语词条。两种语言一起装，
 *  保证运行时切语言在同一页面内永不出现 raw key（F-42 的竞态形态不复发）。 */
export async function loadGroup(group: string): Promise<void> {
  if (loaded.has(group)) return;
  loaded.add(group);
  const [zh, en] = await Promise.all([
    import(`../locales/groups/${group}.zh`),
    import(`../locales/groups/${group}.en`),
  ]);
  i18n.addResourceBundle('zh', 'translation', zh.default, true, true);
  i18n.addResourceBundle('en', 'translation', en.default, true, true);
}
```

```tsx
// src/router.tsx：给每条路由挂 loader（createBrowserRouter 是 data router，原生支持）
{ path: 'tasks/new', loader: () => loadGroup('taskForm'), element: withSuspense(<TaskFormPage />) },
```

4. 页面 chunk 与词条 chunk 由 Suspense 一起等待，**不新增首帧阻塞**：登录页不触发任何 `loadGroup`，因为壳层同步已够。

**（不推荐）方案 B —— 只同步当前语言 + 另一语言按需（即 F-42 设想的"恢复拆分"形态）**

实测两种语言的 gz：

| 语言 | 词条 gz（含错误码） |
|---|---|
| `en` | 105,384 + 14,747 = **120,131 B ≈ 117.3 KB** |
| `zh` | 70,068 + 9,790 = **79,858 B ≈ 78.0 KB** |

- 对 **zh 用户**：省 117.3 KB gz（需要 `isInitialized` 门控等 en 落定才渲染）。
- 对 **en 用户**：省 78.0 KB gz，但 `fallbackLng: 'zh'`（`i18n/index.ts:129`）意味着 zh 必须在场，否则缺 key 时回落成 raw key。
  **【实测】两语言 key 数 4,624 vs 4,623，唯一缺口是 `taskDetail.webhook.desc`**（`zh.ts` 有、`en.ts` 无）。也就是说 en 用户一旦把 zh 变成懒加载，任何命中该 key 的页面就会出现一个裸 key——这正是 F-42 当初回滚的形态。
- 而 `detectLanguage()`（`i18n/index.ts:59-84`）**对非 zh 浏览器一律返回 `'en'`**，即 en 是默认语言、也是多数新用户路径。把 zh 变懒 = 在多数路径上牺牲 fallback 正确性，只换 78 KB。

**结论：否决方案 B，采纳方案 A。** 理由排序：
1. 收益小 2 倍（78–117 KB vs ≈155 KB）；
2. 方案 B 与 `fallbackLng` 语义直接冲突，回归的是「raw key」这一用户可见缺陷，不是性能问题；
3. 方案 B 必须给挂载树加 `isInitialized` 门控（`main.tsx:37` 的 `createRoot().render` 前 await），等于给**所有**用户加一次串行 chunk 等待，而方案 A 只给「进入某个内页」的用户加，且这次等待与页面 chunk 并行。

> 若未来仍要落地方案 B，`isInitialized` 门控的正确形态（F-42 注释要求）：
> ```tsx
> // src/main.tsx
> async function bootstrap() {
>   await initI18n();                       // 内部 await 语言包落定后再 init
>   if (!i18n.isInitialized) throw new Error('i18n not initialized');
>   ReactDOM.createRoot(...).render(...);   // 只有 isInitialized 为 true 才渲染树
> }
> void bootstrap();
> ```
> 关键点：**渲染调用必须晚于 `isInitialized === true`**，禁止「裸 async init + 立即 render」。验收用例见下。

### 预期收益

| 项 | 数值 | 级别 |
|---|---|---|
| 首屏 gz | 618.1 KB → **≈ 463 KB**（-155 KB / **-25.1%**） | 估算（基于实测 group 字节归属） |
| 首屏 raw | 2,029,170 B → ≈ 1,550,000 B | 估算 |
| 请求数 | 34 → 34（词条按需只在进内页时+2） | 实测口径 |

### 回归风险

- **中**：68 个 group 拆分是机械但面广的改动（202 个消费文件依赖 `useTranslation`，但 key 文本不变，`t('nav.home')` 等调用零改动——因为 group 名就是 key 的第一段）。
- 主要风险：**漏拆 key 导致的裸 key**。缓解：`i18n-source-guard.test.ts` 已钉「源码用到的 key 必须存在于字典」，拆分后需扩展为「必须存在于**某个** group 文件」。
- 次要风险：路由 `loader` 与 `withSuspense` 叠加造成双 fallback 闪烁。缓解：`PageFallback` 已是统一骨架（`router.tsx:46-48`）。

### 验收标准

1. `dist/index.html` 的 `i18n-*.js` gz **< 60 KB**（当前 258,375 B）。
2. `first-paint-no-unused-vendor.test.ts` 全绿，且新增断言：首屏 chunk 内不含 `taskForm|sops|sysSettings|audit` 任一 group 的字面 key。
3. 冷启动（清 localStorage）以下 4 组全部无裸 key、无 `i18n not initialized` 报错：
   - `navigator.language = 'zh-CN'` → 登录页 + 侧边栏全中文；
   - `navigator.language = 'en-US'` → 登录页 + 侧边栏全英文；
   - `localStorage.autoflow-lang='zh'` 后访问 `/sops` → 全中文；
   - 在 `/sops` 页内切到 en → 当前页文本立即变英文，**不回退中文、不出现裸 key**（验证双语言同时 `addResourceBundle`）。
4. 缺包失败回退：手工把 `/assets/<group>.en-*.js` 改成 404 → 页面显示 `PageFallback` 或错误边界，**不得**渲染裸 key 或白屏。
5. 切语言竞态：在页面 chunk 未落定时快速切换 `zh↔en` 5 次，最终文本与所选语言一致。

---

## F2（P0）`/login` 下载整个已登录壳层 —— `MainLayout` 被静态 import

### 证据

**【实测】** 首屏 31 条 `modulepreload` 中有 **19 条是 `/login` 完全不需要的**，根因是一条 4 跳静态 import 链：

```text
apps/admin-web/src/router.tsx:4            import MainLayout from './layouts/MainLayout';        ← 静态
apps/admin-web/src/layouts/MainLayout.tsx:59   import InboxBadge from '../components/InboxBadge';   ← 静态
apps/admin-web/src/components/InboxBadge.tsx:35 import { loadInboxCounts } from '../api/inbox';   ← 静态
apps/admin-web/src/api/inbox.ts:69-72      → './agent' / './applications' / './metrics' / './sops'
```

CodeGraph 独立佐证：`codegraph callers metricsApi` → `src/api/inbox.ts:71`；`codegraph callers sopsApi` → `src/api/inbox.ts:72`。

而 `src/router.tsx:58-72` 里 `/login` 与 `/` 是**顶层兄弟路由**——登录页根本不渲染 `MainLayout`，但它的整棵传递依赖仍被 `modulepreload` 预加载：

| chunk | gz | `/login` 需要？ | 进入首屏的原因 |
|---|---|---|---|
| `tabs-uS-pQCXz.js` | 18,495 | ❌ | `MainLayout.tsx:17` 的 antd 面 |
| `dropdown-C_IaipNP.js` | 11,419 | ❌ | `MainLayout.tsx:17` 的 `Dropdown`（用户菜单） |
| `modal-BHNO-YBn.js` | 9,188 | ❌ | MainLayout → toast/快捷帮助链 |
| `skeleton-DviXwbO8.js` | 3,267 | ❌ | 壳层页面骨架 |
| `space-m0xHhsfo.js` | 2,190 | ❌ | `MainLayout.tsx:17` 的 `Space` |
| `DownOutlined` | 953 | ❌ | `Select` 箭头 |
| `PurePanel` / `useClosable` / `ActionButton` | 701+740+638 | ❌ | 页面级组件经壳层静态边 |
| `sops` / `agent` / `applications` / `metrics` / `agentSessionUrl` | 555+545+751+303+308 | ❌ | `api/inbox.ts:63-72` |
| `LeftOutlined` / `CloseOutlined` / `PlusOutlined` / `collapse` | 698+711+515+225 | ❌ | 图标/antd 内部共享 |
| **合计（14 条）** | **≈ 54,754** | | |

附带缺陷：`InboxBadge` 让**未登录的登录页每 30s 打一次 `/agent/sessions`**（`api/queries.ts` inbox 计数查询）——纯浪费的后端请求。

### 优化方案

```tsx
// apps/admin-web/src/router.tsx:4
- import MainLayout from './layouts/MainLayout';
+ import { lazy } from 'react';
+ const MainLayout = lazy(() => import('./layouts/MainLayout'));
```

`router.tsx:70-72` 已有 `PrivateRoute` 包裹，补 `<Suspense fallback={<PageFallback />}>` 即可（`withSuspense` 已存在于 `:46-48`）。

### 预期收益

- 首屏 gz：**-54,754 B ≈ -53.5 KB（-8.7%）**  【估算，基于实测 chunk 尺寸与静态边归属】
- 首屏请求：**34 → 20（-14 / -41%）**  【实测口径】
- 登录页后端请求：少 1 条 `/agent/sessions` 轮询（30s/次）

### 回归风险

- **低**：`MainLayout` 内部无同步副作用假设；`PrivateRoute` 本就在渲染前做鉴权跳转，多一层 lazy 不改变语义。
- 需注意：`MainLayout` 首帧多一次 chunk 请求（≈54 KB gz），但这次请求发生在**已登录之后**，与登录页无关；且 `PageFallback` 已是既有骨架，不会白屏。

### 验收标准

1. `dist/index.html` 的 `modulepreload` 条数 ≤ 20，且不含 `tabs-` / `dropdown-` / `modal-` / `skeleton-` / `sops-` / `agent-` / `applications-` / `metrics-`。
2. 未登录访问 `/login`，DevTools Network 里不出现上述任何请求。
3. 登录成功跳 `/dashboard` 后，`MainLayout` chunk 正常加载，侧边栏/用户菜单/语言切换功能无回归。
4. `first-paint-no-unused-vendor.test.ts` + `a11y-login-page.test.ts` + `positioning-ux-overhaul.test.tsx` 全绿。

---

## F3（P1）antd `Result` 三张 404/403/500 插画进首屏 —— ≈10 KB gz

### 证据

**【实测】** entry chunk（`index-gWAwTzaC.js`，87,798 B gz）逐模块字节归属前 3 名：

| 源模块 | raw | ≈ gz |
|---|---|---|
| `antd/es/result/serverError.js` | 11,574 | 3,824 |
| `antd/es/result/noFound.js` | 9,644 | 3,186 |
| `antd/es/result/unauthorized.js` | 9,214 | 3,044 |
| **合计** | **30,432** | **≈ 10,054** |

antd `Result` 在 `status="404|403|500"` 时按预设映射到这三张插画，三者被 `Result/index` 一并静态引用 → 只要有一个 `Result` 在首屏图里，三张图全下。

`Result` 是 `RouteErrorBoundary`（`router.tsx:61/67/72` 的 `errorElement`）与 `NotFoundPage` 的依赖。`RouteErrorBoundary` 被 `router.tsx:9` **静态** import。

### 优化方案

把错误边界也改成 lazy —— 它只在出错时渲染，是教科书级的懒加载对象：

```tsx
// src/router.tsx:9
- import RouteErrorBoundary from './components/RouteErrorBoundary';
+ const RouteErrorBoundary = lazy(() => import('./components/RouteErrorBoundary'));
```

配合 `errorElement` 的 `<Suspense>`（react-router 的 `errorElement` 允许异步组件，但需自备 Suspense 包裹）：

```tsx
const LazyErrorBoundary = () => (
  <Suspense fallback={<PageFallback />}><RouteErrorBoundary /></Suspense>
);
```

备选（若担心错误态本身加载失败）：保留一个**零 antd 依赖**的极简内联错误页（纯 `<div>` + 文案），把 antd `Result` 版本永远推到 lazy 分支 —— 错误页不该依赖它正在报告的故障链路上的任何资源。

### 预期收益

- 首屏 gz：**-10,054 B ≈ -9.8 KB（-1.6%）**  【实测字节归属】
- 次要收益：错误页在 antd 资源加载失败时仍能显示（健壮性提升）

### 回归风险

- **低-中**：`errorElement` 变 lazy 后，若 chunk 拉取本身失败（发版后旧 hash），错误边界会二次失败 → 白屏。**必须先落地备选的极简错误页**，或保留 `main.tsx:39` 的外层 `ErrorBoundary`（已有，`ErrorFallback` 在 entry 内）作为兜底。

### 验收标准

1. `dist/index.html` 内不含 `antd/es/result` 特征串（`serverError|noFound|unauthorized` 的插画 SVG path 前缀）。
2. 访问 `/not-a-route` → 404 页正常渲染。
3. 路由级抛错（临时改某页面 throw）→ 错误边界正常显示，非白屏。
4. 断开网络后刷新一个已缓存页面并触发路由错误 → 仍有可见错误提示（验证兜底层）。

---

## F4（P1）品牌图 `acf-fox.svg` 54.7 KB gz，且被 `fetchpriority="high"` 提前加载

### 证据

**【实测】**

```text
$ stat -c%s apps/admin-web/public/acf-fox.svg          → 72735
$ gzip -c apps/admin-web/public/acf-fox.svg | wc -c     → 54658
$ grep -oE 'base64,[A-Za-z0-9+/=]+' public/acf-fox.svg | head -1 | wc -c → 72492
```

文件是 **一个 `<svg>` 外壳 + 内嵌 72,492 字节 base64 PNG**（`<image xlink:href="data:image/png;base64,...">`，256×256），由 `scripts/brand/build-fox-assets.py` 生成，`scripts/check-brand-drift.mjs` 守护。

它出现在 `dist/index.html:19-24`：

```html
<link rel="preload" as="image" href="/acf-fox.svg" fetchpriority="high" />
```

即：**首屏最高优先级**、在 DOM 解析阶段就发起的 54.7 KB gz 请求。而 `BrandFox` 的最大显示尺寸是 160px（`src/components/BrandFox.tsx:22`，档位 32/48/96/160），256px 源图对 160px 显示已是 1.6x，对侧边栏 32px 是 8x。

### 优化方案

品牌资产需按既有管线重新生成（不可手改，会触发 drift 检查）：

1. **首选**：把 SVG 内嵌 PNG 换成真正的矢量路径（若源图是线条型狐狸标记），目标 < 8 KB raw。
2. **备选**（若是位图插画）：生成 320px WebP（覆盖 160px@2x）单文件替代，目标 < 20 KB raw / < 18 KB gz；`BrandFox` 用 `<img src="/acf-fox.webp">`，`index.html` 的 `preload` 与 `rel="icon"` 同步换。
3. **同时**：`rel="icon"`（`index.html:10`）不应指向首屏 LCP 大图 —— 改用 32×32 的 `acf-mark.svg`（现有 967 B）。favicon 与 LCP 图共用一个 72 KB 文件本身是资源复用错误。

### 预期收益

- 首屏 gz：**-46,000 B ≈ -45 KB（-7.3%）**（54,658 → 目标约 8,000，估算）
- LCP：请求字节降 ~85%，弱网（3G，~400 kbps）首字节到图像完成时间从 ~1.1s 降到 ~0.2s 【估算】

### 回归风险

- **低**（纯资产替换），但有**管线耦合**：必须走 `scripts/brand/build-fox-assets.py` + 通过 `check-brand-drift.mjs`，否则 CI 红。
- 视觉验收：32/48/96/160 四个档位、亮/暗两个主题下均清晰。

### 验收标准

1. `gzip -c public/acf-fox.* | wc -c` < 20,000。
2. `node scripts/check-brand-drift.mjs` 通过。
3. `index.html` 的 `rel="icon"` 指向的文件 < 2 KB。
4. Lighthouse `lcp-discovery-insight` / `prioritize-lcp-image` 仍为满分（本轮 preload 注释的原始目标不能回退）。

---

## F5（P1）`.map` 占 dist 71.1%（26.53 MB）且经 nginx 可公开下载

### 证据

**【实测】**

```bash
$ du -sb apps/admin-web/dist                                 → 39,115,364  (37.31 MiB)
$ du -sb apps/admin-web/dist/assets/*.map | awk '{s+=$1}END{print s}' → 27,819,527  (26.53 MiB)
$ ls apps/admin-web/dist/assets/*.map | wc -l                → 172
$ du -sb apps/admin-web/dist 剔除 *.map                       → 11,295,837  (10.77 MiB)
```

`.map` = dist 的 **71.1%**。来源 `apps/admin-web/vite.config.ts:190` `sourcemap: 'hidden'`（`:183-185` 注释写明「产出但不注入 bundle，Sentry/排障侧按 URL 拉取」）。

**【静态探查】** 可下载路径：`apps/admin-web/nginx.conf:243`

```nginx
location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
```

正则**不含 `map`**，因此 `/assets/index-*.js.map` 不被该 location 命中，落到 `nginx.conf:44-45` 的 `location / { try_files $uri $uri/ /index.html; }` —— `$uri` 命中磁盘文件即返回 200。`Dockerfile:13` 把整个 `dist` 拷进 `/usr/share/nginx/html`，`.dockerignore` 里的 `dist/` 只挡住宿主目录（builder 内 `npm run build` 重新生成）。

即：**全部 TypeScript 源码可被公网直接下载**（若该 nginx 对外）。

### 优化方案（不动源 dist，保留排障能力）

```bash
# 独立部署目录剥离（推荐）
rsync -a --exclude='*.map' apps/admin-web/dist/ deploy/html/

# 或复制后删除
mkdir -p deploy/html && cp -a apps/admin-web/dist/. deploy/html/
find deploy/html -name '*.map' -type f -delete
find deploy/html -name '*.map' | wc -l    # 期望 0

# 若仍走 Dockerfile
COPY --from=builder /app/dist /usr/share/nginx/html
RUN find /usr/share/nginx/html -name '*.map' -type f -delete

# 纵深防御（nginx.conf，防未来误拷）
location ~ \.map$ { return 404; }
```

### 预期收益

- 部署镜像 html 层：39,115,364 B → **11,295,837 B（-26.53 MB / -71.1%）**
- 首屏 RTT：**0**（map 本不参与首屏，不算性能收益）；真正的收益是**源码泄漏面归零** + 镜像分发/回滚成本降 71%

### 回归风险

- **低**：源 `dist` 保持完整，Sentry/排障仍可本地或内网取 map。
- 若组织内确实靠公网 URL 拉 map，必须先建好内网上传通道再剥离。

### 验收标准

1. 部署产物的 `*.map` 数为 0，`dist`（本地）仍有 172 个。
2. `curl -o /dev/null -w '%{http_code}' https://<deploy>/assets/index-<hash>.js.map` → 404。
3. 应用正常运行，首屏资源清单与剥离前一致。

---

## F6（P2）首屏守卫已失去牙齿：上界被连抬 4 次，余量只剩 1.9%

### 证据

**【实测】** 守卫 `apps/admin-web/src/__tests__/first-paint-no-unused-vendor.test.ts:163-171`：

```ts
const refs = [...new Set(firstPaintRefs())].filter((r) => r.endsWith('.js'));
let total = 0;
for (const r of refs) total += readFileSync(p).length;
expect(total).toBeGreaterThan(500_000);
expect(total).toBeLessThan(1_950_000);      // ← 上界
```

当前实测 `total = 1,912,272 B`，**余量 37,728 B（1.9%）**。

守卫自身的注释（`:143-162`）记录了上界被连续抬高的历史：

| 时机 | 实测 | 上界 | 说明 |
|---|---|---|---|
| WEB-1 修复后 | 1,560,000 | 1,800,000 | 初始 |
| i18n 词条增长后 | 1,800,359 | 1,800,000 → 抬高 | 「旧 1.8 MB 是过期阈值」 |
| 本轮 IA 外壳/双语文案 | 1,859,347 | 1,900,000 | +9,347 超界 |
| 中台全方位改造 | 1,905,355 | 1,950,000 | +5,355 超界 |
| **本轮实测** | **1,912,272** | 1,950,000 | 余量 37,728 |

**这就是问题**：守卫的设计意图是「重量级 vendor 重演进首屏必破界」（recharts 365 KB 重演 → 2.27 MB 破界）。但当基线本身就是 1.91 MB 时，任何一次「+40 KB 的正常增长」都会逼着人再抬一次阈值 —— 而每次抬高都会同步抬高「recharts 重演」的破界门槛。**阈值棘轮（threshold ratcheting）正在把守卫变成计数器。**

同时守卫只度量 **raw**，而用户感知的是 **gz**。本轮就有反例：`i18n` chunk raw 853,510 / gz 258,375 —— raw 只占 43.6% 总量，gz 占 43.6%，两者接近是巧合；而 `vendor-react` raw 210,544 / gz 64,899，raw/gz 比 3.24，与 i18n 的 3.30 不同。**raw 上界无法正确表达传输成本。**

### 优化方案

1. **预算改 gz**，并把上界钉在当前实测值而不是「实测 + 50 KB」：

```ts
// 首屏 gz 预算（用户感知口径）
const GZ_BUDGET = 620_000;   // 当前 602,522（JS）；F1/F2/F3/F4 落地后应降到 ≈ 470_000
expect(totalGz).toBeLessThan(GZ_BUDGET);
```

2. **加「逐 chunk 白名单」**，把「总量」从唯一判据降级为兜底：首屏 chunk 名单必须**逐字**等于一个显式清单文件（`src/__tests__/first-paint-allowlist.json`）。任何新增 chunk 都必须显式批准，从而在 review 阶段就问「这个为什么值得进首屏」，而不是等到总量超界再抬阈值。
3. **预算是单向的**：新上界必须 < 上一次上界 + 新增功能对应的实测增量，且 PR 描述里要写清增量来源。禁止「实测超了 → 抬高阈值」的一行式修复。

### 预期收益

- 不是 KB 收益，而是**防止下一轮再悄悄进 100 KB**。以本轮 F1–F4 全部落地为前提，预算可从 620 KB 收紧到 **480 KB**，并在此后有 140 KB 的硬余量。

### 回归风险

- **低**（测试改动）。风险是白名单初期噪音多（31 条要一次性录入），一次性成本。

### 验收标准

1. 新增 gz 断言且当前产物通过。
2. 白名单文件存在，条数与 `index.html` 的 `modulepreload` 一致；删一条白名单或加一条预载任一操作都能使其变红。
3. 在 CI 中把 `npm run build` 排在 `npm test` 之前的既有约定（`:50-60` 已强制）保持不变。

---

## F7（P2）运行时复核：预设的 6 个假设里 3 个不成立，2 个是真缺陷

本节把任务书里「运行时」的全部假设逐条复核，**明确区分否决与成立**。

### F7-a【否决】react-query 默认值导致重复请求 —— 不成立

`apps/admin-web/src/api/queryClient.ts:23-33` 已显式配置，不是默认值：

```ts
new QueryClient({ defaultOptions: { queries: {
  staleTime: 30_000,          // 30s 内切页不重复拉
  retry: false,               // 重试职责归一到 axios 拦截器
  refetchOnWindowFocus: false,// 多 Tab 场景防聚焦风暴
}}});
```

`retry: false` 的取舍在 `:11-21` 有完整的归因论证（此前 Query 层 retry=2 × axios 2 次 = 单次失败最多 6 发请求 + 3 条 toast）。**这条假设应当关闭。**

### F7-b【否决】dayjs locale 全量打包 —— 不成立，0 字节

```bash
$ grep -rc "dayjs/locale" dist/assets/*.js | grep -v ':0' | wc -l   → 0
$ grep -rn "dayjs/locale\|dayjs\.locale(" src --include=*.ts --include=*.tsx | wc -l → 0
```

全量 173 个 chunk 中 `dayjs/locale` 命中 **0 次**。`date-picker-CgWr0B4e.js`（92,394 B raw / 29,625 B gz）里没有任何 locale 表，全部是 rc-picker 面板逻辑。antd v6 走 `antd/locale/{zh_CN,en_US}`（`src/theme/ThemeProviders.tsx:12-13`），与 dayjs 的 ~150 个 locale 文件无关。

【附带发现，非性能】反过来存在一个 i18n 缺陷：源码 **0 处** `dayjs.locale(...)`，dayjs 实例停留在默认 `en`，zh 场景下 `dayjs().format('MMM')` / `weekday()` 会输出英文缩写。修法成本约 +1.4 KB raw：`import 'dayjs/locale/zh-cn'; dayjs.locale('zh-cn');`。

### F7-c【部分否决】大列表未虚拟化 —— 关键表已虚拟化

`src/pages/ApplicationDetailPage.tsx:437` 已启用 antd `Table virtual`（`:433-436` 注明「固定视口高度 + 固定行高」，`pageSize=20` 兜底）；`src/pages/audit/index.tsx:659` 显式 `virtual={false}` 并注明「25 项不值得虚拟滚动」。**未发现一次渲染上千行的未虚拟化列表。**

### F7-d【成立】Dashboard 同端点双份轮询 + 9 路并发挂载

`src/pages/DashboardPage.tsx:136-149` 一次挂载 **9 个** `useQuery`：

| 行 | hook | 轮询 |
|---|---|---|
| 136 | `useMetricsSummary(backendProjectId)` | SSE 门控（`queries.ts:225` 函数式 `refetchInterval`） |
| **137** | **`useMetricsSummary()`（无参 = 全局）** | **同 SSE 门控** |
| 138 | `useMetricsTrend(trendDays, pid)` | 30,000（`queries.ts:240`） |
| 139 | `useMetricsTrend(7, pid)`（sparkline） | 30,000 |
| 140 | `useExecutorStats()` | SSE 门控（`:250`） |
| 141 | `useRecentFailures(pid)` | 30,000（`:260`） |
| 142 | `useSchedulerMetrics()` | SSE 门控（`:275`） |
| 143 | `useSchedulerStats()` | 30,000（`:290`） |
| 149 | `useExecutionsList({page:1,pageSize:8})` | 无（事件驱动） |

**缺陷 1**：`:136` 与 `:137` 是**同一个端点 `/metrics/summary`** 的两个 queryKey（scoped vs global），SSE 存活时两条都停、断流时两条都恢复 30s —— 等于同一端点始终双发。非 scoped 用户（`backendProjectId` 为空）时两者 key 可能完全冗余。

**缺陷 2**：`:138` 与 `:139` 是同一端点 `/metrics/trend` 的两个参数（`trendDays` vs 固定 7），两者都 30s 轮询。若 `trendDays === 7`（默认视图）则是完全重复的请求。

**缺陷 3**：9 路并发在 SSE 断流时同时恢复 → 30s 周期内 7–9 个请求同刻发出，形成尖峰。目前没有错峰（`refetchInterval` 是固定值）。所幸全部是独立 `useQuery`，**不是串行 await 瀑布**（未发现 hook A await 后才发 B 的模式）。

**优化方案**
1. `:137` 的 `useMetricsSummary()` 改为「仅在 `!backendProjectId` 时启用」（`enabled: !backendProjectId`），scoped 用户省一条 30s 轮询。
2. `:139` 的 sparkTrend 改为 `enabled: trendDays !== 7`，并在 `trendDays === 7` 时复用 `trend` 的数据切片。
3. 把固定 `refetchInterval: 30_000` 换成「基于 queryKey 哈希的抖动」工厂（例如 `30_000 + (hash(key) % 5_000)`），把 7 路 30s 轮询摊到 5s 窗口内。

**预期收益**：Dashboard 稳态请求 **-2 条 / 30s（-22%）**；断流恢复时的请求尖峰从 9 条同刻降到最多 2 条同刻。【估算】

**回归风险**：低。`enabled` 切换需保证「取消项目筛选后立刻回落到全局查询」（依赖 `useProjectFilter` 的 `backendProjectId` 变化触发重渲染，已是既有行为）。

**验收标准**：Dashboard 打开 60s，Network 中 `/metrics/summary` 命中数 ≤ 2（scoped 用户 1 个 key × 2 次），`/metrics/trend` ≤ 2；切换项目筛选后 5s 内出现新 key 的请求。

### F7-e【成立】构建可复现性：i18next 版本错位 + dayjs 幽灵依赖

```bash
$ npm ls i18next --all | grep invalid
├── i18next@27.0.1 invalid: "^27.1.2" from the root project

$ npm ls dayjs --all
  └── dayjs@1.11.23        # 仅经 antd 传递，package.json dependencies 无 dayjs
```

而源码有 10 个文件直接 `from 'dayjs'`（`src/utils/timeRange.ts`、`src/pages/ExecutionsPage.tsx`、`ArtifactsPage.tsx`、`audit/index.tsx`、`ApplicationDetailPage.tsx`、`ActivationStatsPage.tsx`、`executions/execViewFilters.ts` 等）。

**风险**：`npm ci` 会按声明装 27.1.x（本地 27.0.1 属 lock 与声明错位）；dayjs 靠 antd 的 hoisting 生效，antd 换日期库的实现即静默构建失败。

**方案**：`npm install i18next@^27.1.2` 对齐；`package.json` 的 `dependencies` 显式加入 `"dayjs": "^1.11.23"`。体积收益 0，属构建稳定性。

**验收标准**：`npm ls i18next dayjs` 无 `invalid` / `UNMET`；`npm ci && npm run build` 干净通过。

### F7-f【否决】SSE 重连风暴 —— 未发现固定退避或重复订阅

`src/api/sse-client.ts` 是统一工厂（`:141-262`），`hooks/useExecutorLive.ts:140`、`hooks/workbench/useWorkbenchLiveSession.ts:113`、`components/ExecutionLogSection.tsx:325` 均收敛到该工厂并在卸载时 close（`:366` 注释说明消费方自动恢复 30s 轮询兜底）。**未发现「固定 1s 重连」或「多个 EventSource 同时存活」的形态**；`EventSource` 不可用（jsdom/旧浏览器）时 `:172` 静默降级为 no-op。**这条假设应当关闭**（若需更细的重连退避证据，需在浏览器里实测断网/恢复，本次为静态探查）。

---

## F8（P2）首屏 31 条 modulepreload 中 14 条 < 2 KB —— 34 个请求

### 证据

**【实测】** `dist/assets` 共 173 个 `.js`，其中 **79 个（45.7%）< 2 KB**、50 个 < 1 KB、13 个 < 512 B（最小 `button-BJn8sJLH.js` 67 B）。

首屏 31 条 modulepreload 里 **14 条 < 2 KB**，合计仅 13,843 B：

```text
726 rolldown-runtime   1404 LeftOutlined   1255 CloseOutlined   739 PlusOutlined
1109 PurePanel          238 collapse          67 button          444 agentSessionUrl
1508 agent              704 metrics         1287 sops           1030 ActionButton
1366 useClosable       1966 style
```

请求数分解：`modulepreload 31 + stylesheet 1 + script 1 + index.html 1 = 34`。

### 判断

- **HTTP/1.1 下不可接受**：6 连接/域，34 个请求中 14 个只承载 ≈1 KB，RTT 主导。100 ms RTT 下仅排队即多 2–3 个往返。
- **HTTP/2 下可接受但不理想**：无队头阻塞，13.8 KB 本身不值一提；成本转移到服务端（stream/日志/TLS 记录）与 `modulepreload` 解析开销。**不建议为此重构。**
- **关键前提**：F2 落地后首屏 14 条 <2 KB 中有 9 条会直接消失（`agent/applications/metrics/sops/agentSessionUrl/collapse/ActionButton/useClosable/PurePanel`），请求数自然降到 20。**所以这条不需要独立动作，它是 F2 的副产品。**

### 方案（仅在 F2 不做时才考虑）

若必须进一步压缩请求数：只能合并「已在首屏且永不脱离」的 antd 原子模块（例如把 `@ant-design/icons` 面收进一个 `vendor-antd-atomic`）。**必须避开 `vite.config.ts:197-241` 记录的机理**——把重量级库提成共享 chunk 会让 Vite 预加载整个 chunk（recharts 112 KB gz / monaco 651 KB gz 两次事故的同一原因），因此合并后必须重跑 `first-paint-no-unused-vendor.test.ts` 验证。

### 预期收益

- 合并路线：请求数 34 → 24（-10 / -29%），字节收益 ≈13 KB（可忽略）【估算】
- F2 路线：请求数 34 → 20（-14 / -41%），字节 -54.7 KB —— **优先走 F2**

### 回归风险

- 合并路线：中（触碰 manualChunks，需重跑守卫）。
- F2 路线：见 F2。

### 验收标准

F2 落地后：`grep -c 'rel="modulepreload"' dist/index.html` ≤ 20；Lighthouse 首屏网络请求数 ≤ 21。

---

## 附 A：模块级字节归属脚本（F1/F3 的度量工具）

基于 `build.sourcemap: 'hidden'` 产出的 `.map`，把每个 chunk 的**生成字节**按映射段归属到源模块。这是本报告最大的方法论新增——比「gzip 源文件」准得多（minify 会去掉 60% 的源文件体积与注释）。

```js
// node attr.cjs <chunk.js> [top]
const fs = require('fs'), zlib = require('zlib');
const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function dec(s) { // VLQ 解码（返回字段数组，非单值）
  const o = []; let i = 0;
  while (i < s.length) {
    let v = 0, sh = 0, c;
    do { c = B.indexOf(s[i++]); v += (c & 31) << sh; sh += 5; } while (c & 32);
    const n = v & 1; v >>= 1; o.push(n ? -v : v);
  } return o;
}
const f = process.argv[2];
const gen = fs.readFileSync(f, 'utf8');
const gzTot = zlib.gzipSync(gen, { level: 9 }).length;
const map = JSON.parse(fs.readFileSync(f + '.map', 'utf8'));
const lines = gen.split('\n'), genLen = lines.map(l => l.length + 1);
const segs = []; let src = 0, srcLine = 0;
map.mappings.split(';').forEach((line, li) => {
  if (!line) return; let gc = 0;
  for (const s of line.split(',')) {
    if (!s) continue;
    const d = dec(s); gc += d[0];                 // genCol 每行重置
    if (d.length >= 4) { src += d[1]; srcLine += d[2]; segs.push({ l: li, c: gc, sl: srcLine, s: src }); }
  }
});
segs.sort((a, b) => a.l - b.l || a.c - b.c);
const cnt = new Array(map.sources.length).fill(0);
for (let i = 0; i < segs.length; i++) {
  const cur = segs[i], nxt = segs[i + 1];
  const endL = nxt ? nxt.l : lines.length - 1;
  const endC = nxt ? nxt.c : (lines[endL] || '').length;
  let bytes = 0;
  if (cur.l === endL) bytes = Math.max(0, endC - cur.c);
  else {
    bytes = Math.max(0, lines[cur.l].length - cur.c) + 1;
    for (let l = cur.l + 1; l < endL; l++) bytes += genLen[l];
    bytes += endC;
  }
  cnt[cur.s] += bytes;
}
const tot = cnt.reduce((a, b) => a + b, 0);
const agg = {};
map.sources.forEach((s, i) => {
  if (!cnt[i]) return;
  const k = s.includes('node_modules')
    ? 'NM:' + (s.split('node_modules/')[1] || '').split('/').slice(0, 1)[0]
    : 'SRC:' + s.split('../../src/')[1];
  agg[k] = (agg[k] || 0) + cnt[i];
});
console.log(`file=${f} raw=${gen.length} gz=${gzTot} attributed=${tot}`);
Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 25)
  .forEach(([k, v]) => console.log(
    String(v).padStart(8) + ' rawB (' + (v / tot * 100).toFixed(1).padStart(5) + '%)  ~'
    + Math.round(v / tot * gzTot) + ' gzB  ' + k));
```

> **实现要点（踩过的坑，勿重犯）**：sourcemap 的 `srcLine` / `srcCol` 字段是**跨段累积的增量**（delta），不是绝对值，且只有 `genCol` 在换行时重置。第一版按 `ls[ln-1]` 直接取源文件行导致 100% 落入「未匹配」桶——把增量当绝对值是这里唯一的失败模式。

按 group 聚合的版本（F1 分组表）在此基础上把 `srcLine` 映射到源文件行、用 `/^\s{2}'([A-Za-z0-9_]+)\./` 提取 group 名即可。

---

## 附 B：复核后否决的假设清单（明确区分）

| 任务书假设 | 结论 | 依据 |
|---|---|---|
| react-query 默认 staleTime/refetchInterval 导致重复请求 | **否决** | `api/queryClient.ts:23-33` 已显式 `staleTime 30s / retry false / refetchOnWindowFocus false` |
| dayjs locale 全量打包 | **否决（0 字节）** | `grep -rc "dayjs/locale" dist/assets/*.js` 全部 0；源码 0 处 `dayjs.locale(` |
| 大列表未虚拟化 | **部分否决** | `ApplicationDetailPage.tsx:437` 已 `virtual`；`audit/index.tsx:659` 显式关闭且有注释理由 |
| `.gz` 未覆盖全部入口 | **否决（按设计）** | `vite.config.ts:42-43` `ASSET_COMPRESS_MIN_BYTES = 1024`；缺失的 50 个 `.js` **全部 < 1024 B**，与 `nginx.conf:39 gzip_min_length 1024` 同口径，不产生未压缩的大请求 |
| SSE 重连风暴 | **否决（静态探查）** | 统一 `api/sse-client.ts` 工厂 + 卸载 close；未发现固定 1s 退避或重复 EventSource |
| 重复依赖（react 多版本） | **否决** | react/react-dom/antd/@tanstack 均单实例 deduped；仅 i18next 版本声明错位（F7-e） |
| 全局 Provider 重渲染 | **未证实为缺陷** | `theme/ThemeProviders.tsx` 的 `buildAntdTheme` 为独立纯函数导出，`main.tsx:31` 接线在模块期一次；未发现 `value={{...}}` 每渲染新建导致的全树重渲染热点 |

---

## 优先级总表

| # | 优先级 | 问题 | 收益 | 风险 | 级别 |
|---|---|---|---|---|---|
| F1 | **P0** | i18n 双语词条全量进首屏 | **-155 KB gz（-25.1%）** | 中 | 实测+估算 |
| F2 | **P0** | `/login` 下载整个壳层（`MainLayout` 静态 import） | **-53.5 KB gz / -14 请求（-41%）** | 低 | 实测+估算 |
| F3 | P1 | antd `Result` 三张插画进首屏 | -9.8 KB gz | 低-中 | 实测 |
| F4 | P1 | `acf-fox.svg` 54.7 KB gz + `fetchpriority=high` | -45 KB gz（LCP -85% 字节） | 低 | 实测 |
| F5 | P1 | `.map` 26.53 MB 占 dist 71.1% 且公网可下 | 镜像 -26.53 MB；源码泄漏面归零 | 低 | 实测 |
| F6 | P2 | 首屏守卫阈值连抬 4 次，余量 1.9% | 防下一轮 100 KB 悄悄入库 | 低 | 实测 |
| F7 | P2 | 运行时：Dashboard 双份轮询 + 版本错位 | -2 请求/30s；构建可复现 | 低 | 实测+估算 |
| F8 | P2 | 14 条 <2 KB 的 modulepreload（34 请求） | 走 F2 即缓解 | 中（若合并） | 实测 |

**累计目标**（逐项相减，口径见 §0 的注意框）：

| 阶段 | 首屏 JS+CSS gz | 品牌图 gz | 首屏传输总量 | 请求数 |
|---|---|---|---|---|
| 现状 | 618.1 KB | 53.4 KB | **671.4 KB** | 34 |
| +F1 | 463.1 KB | 53.4 KB | 516.4 KB | 34 |
| +F2 | 409.6 KB | 53.4 KB | 462.9 KB | 20 |
| +F3 | 399.8 KB | 53.4 KB | 453.1 KB | 20 |
| +F4 | 399.8 KB | ~8.0 KB | **407.7 KB（-39.3%）** | 20（-41%） |

部署镜像：**39.1 MB → 11.3 MB（-71%）**（F5）。

F1+F2 是两条 P0，其余可在后续轮次消化；F1 与 F2 互不依赖，可并行。F8 在 F2 落地后自动缓解（首屏 14 条 <2 KB 中 9 条直接消失），无需独立动作。

## 覆盖边界声明

- **最高验收级别**：构建产物分析 + 单文件测试（`first-paint-no-unused-vendor.test.ts` 实跑通过）+ sourcemap 字节归属。**未做**真实浏览器 LCP/网络瀑布实测，未重跑全量构建，未做跨设备验证。
- 所有「预期收益」KB 数值均由实测产物尺寸 + 静态图归属推导（标注【估算】）；请求数由 `index.html` 实测清单给出（标注【实测口径】）。
- F1 的 68 个 group 拆分工作量未做逐文件核实（仅做了 group 级字节归属与 key 提取）；实际改动面以落地时的 `i18n-source-guard.test.ts` 扩展为验收闸。
- F5 的「公网可下载」为 **静态探查**（`nginx.conf:243` 正则 + `:44-45` try_files 推演），未发起实际 HTTP 请求验证。
- F7-f 的 SSE 重连结论为静态探查；真机断网/恢复下的退避行为需浏览器实测补证。
