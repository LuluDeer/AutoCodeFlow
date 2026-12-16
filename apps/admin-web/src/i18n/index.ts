// UI-10 i18n：本轮先落基础设施 + 公共文案（中/英），示范页随演进逐页迁移。
//
// 设计（渐进式、零后端依赖）：
//  - 单一 i18n 实例，lng 优先级 = localStorage('autoflow-lang') > **浏览器语言** >
//    **默认英文**（见 detectLanguage）。产品要求原文：「默认是英文，但是也优先
//    跟随浏览器/系统语言，后面想换也可以进行更换」——故：
//      · 用户显式切过 → 永远听用户的（持久化在 localStorage）；
//      · 没切过 → 浏览器是中文（zh*）给中文，**其余一律英文**（含 en* 与 fr 等
//        未支持语言；未支持语言回落英文而不是中文，这是「默认英文」的体现）；
//      · 不引 browser-languagedetector 插件（零新增依赖，行为可测）。
//  - zh 与 en 两套扁平 key；缺失时回退 zh（fallbackLng 清净，避免「英文环境
//    看到 key 名」）。
//  - 未迁移页仍硬编码中文（本文件只承载已迁移文案 + 少量公共项）；逐页迁移时
//    把该页文案搬进 locales 并对齐测试。
//
// ⚠️ 「默认英文」只决定**首次进入时的语言**，不改变词条覆盖度：zh 是 fallbackLng，
//    且部分页面仍有硬编码中文，故中文用户与英文用户都不应看到裸 key（由
//    i18n-source-guard.test.ts 钉住「源码用到的 key 必须存在于字典」）。
//
// ── 历史决策与本次修正（F-42 → F1）────────────────────────────────────────
// F-42（UIUX 审计 P1-3）曾把 en 改为**静态 import 同步注册**，理由是正确的：动态
// 包会让 `initI18n` 必须 await，而 React 树在模块求值后立即挂载，这段异步窗口里
// 组件拿**未初始化**的 i18next 渲染 ⇒ 冷启动 EN 侧边栏整块回退中文、运行时切 EN
// 在 17 个页面复现裸 key。F-42 的注释同时写「en/zh 两包都很小（en 产物 ~140KB raw /
// ~40KB gzip）」——F1（web-perf 2026-12-01，P0）实测**该前提已过期 6 倍**：
// 拆分前两词典合计 4,623 键 / 195.3 KB gz / 占首屏 31.6%（`i18n-*.js` 单件
// 853 KB raw / 258 KB gz 是首屏最大单项）。
//
// F1 的修法**不放弃 F-42 的正确性结论**，而是把它拆成两半：
//   ① 首屏所需词条（壳层 717 键：登录页 / 导航 / 错误边界 / 加载态 / 后端错误码）
//      —— 仍然**同步静态 import**（`locales/groups/shell`），init 无 await，
//      模块求值完成时 shell 已就位 ⇒ F-42 记录的竞态窗口在首屏**物理消失**。
//   ② 其余 32 个单元 —— 在**路由级**由 `RouteI18nGate` 先 await 装载再渲染
//      （Suspense 的 throw-promise，fallback 是既有 PageFallback 骨架屏，不是
//      裸 key），且 zh/en **同时**装载 ⇒ 页面内切语言恒为同步。
// 因此「禁止裸 async init + 立即渲染」这条纪律依旧成立：init 仍然同步，只是
// **首屏词条集合**从全量收敛为 shell；异步部分被隔离在路由边界内。
//
// 单元划分 / 每个单元的键数与字节 / 键完整性守卫见：
//   · src/locales/groups/**（33 个单元，zh+en 成对，键集互不相交且并集==拆分前全量）
//   · src/i18n/units.generated.ts（单元 → 动态 import 加载器）
//   · src/i18n/units.ts（装载器 + 幂等/去重）
//   · src/i18n/RouteI18nGate.tsx（路由级渲染前 await）
//   · __tests__/i18n-route-units.test.ts（键完整性 / 路由覆盖 / 装载器语义守卫）
//   · __tests__/first-paint-no-unused-vendor.test.ts（首屏字节 + 单元 chunk 双语守卫）
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

// F1：首屏同步词条（717 键 / ≈37 KB gz，含 err.* 440 键）——**只有这一份**进 entry。
// ⚠️ 这里**不要**再 `import zh from '../locales/zh'`（全量 barrel）：实测 rolldown 会
// 保留该静态边（zh 的 33 个单元文件因此被提成共享 chunk 并重新进 modulepreload，
// 首屏 modulepreload 从 24 条涨到 57 条，gzip 反而 +22 KB）。测试/开发需要的全量
// 字典改由 `./register-full-dictionary` 在 **test-setup** 里注册（不进生产图）。
import shellEn from '../locales/groups/shell.en';
import shellZh from '../locales/groups/shell.zh';
import { markAllUnitsLoaded } from './units';

export const STORAGE_KEY = 'autoflow-lang';

/**
 * F-42：双存储键收敛。历史上 i18next 的 LanguageDetector 写过 `i18nextLng`
 * （真机 localStorage 实证两键并存，语义漂移风险：改了 autoflow-lang 却读到
 * 旧键的值）。现收敛为**单一来源**：写入只走 STORAGE_KEY（setLanguage）；
 * 旧键保留**只读兼容**（老用户已选语言不丢），读到即一次性迁移写回新键。
 */
const LEGACY_STORAGE_KEYS: readonly string[] = ['i18nextLng'];

/**
 * 解析初始语言。优先级：**已保存的选择 > 旧键迁移 > 浏览器语言 > 默认英文**。
 *
 * 分支语义（缺一不可）：
 *   ① 已保存 'zh'/'en' → 直接返回（用户的显式选择永远最高优先，否则「设置」
 *      形同虚设——切到中文刷新又变回英文是最典型的坏体验）；
 *   ①b 旧键 `i18nextLng` 合法值 → 采用并迁移写入 STORAGE_KEY（F-42 收敛）；
 *   ② 浏览器 `zh*` → 中文（含 zh-CN / zh-TW / zh-Hans 等）；
 *   ③ 其余全部 → **英文**。刻意**不**用 `startsWith('en')` 判定：那样 fr/de/ja
 *      等未支持语言会掉进「非 en」分支拿到中文，与「默认英文」的产品要求相反。
 *      localStorage 不可用（隐私模式）时抛错被吞，走 ②/③，绝不因此崩渲染。
 */
export function detectLanguage(): 'zh' | 'en' {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
    for (const legacy of LEGACY_STORAGE_KEYS) {
      const migrated = localStorage.getItem(legacy);
      if (migrated === 'zh' || migrated === 'en') {
        try {
          localStorage.setItem(STORAGE_KEY, migrated);
        } catch {
          /* 迁移写失败不阻断本次判定（下次进入重试） */
        }
        return migrated;
      }
    }
  } catch {
    /* storage 不可用（隐私模式等）→ 走浏览器判定 */
  }
  try {
    const nav = String(navigator.language ?? '').toLowerCase();
    if (nav.startsWith('zh')) return 'zh';
  } catch {
    /* navigator 不可用（极少数非浏览器环境）→ 走默认 */
  }
  return 'en';
}

export function setLanguage(lng: 'zh' | 'en'): Promise<unknown> {
  try {
    localStorage.setItem(STORAGE_KEY, lng);
  } catch {
    /* 持久化失败不阻断切换 */
  }
  // F1：当前页面渲染所需的单元**一定**已在该页面渲染前装载完毕，且每个单元
  // zh/en 同块注册（groups/bundle/*），因此切换恒为同步 changeLanguage——不存在
  // 「addResourceBundle 落定前 changeLanguage 已被消费」的时序，也无需
  // hasResourceBundle 分支。切到**尚未进过的页面**时，那个页面的 RouteI18nGate
  // 会在渲染前把它的 unit 双语一起装好。
  return i18n.changeLanguage(lng);
}

export const availableLanguages = [
  { code: 'zh', label: '中文' },
  { code: 'en', label: 'English' },
];

/**
 * F-42：html lang 与实际界面语言同步。index.html 静态 lang="zh-CN"，EN 用户
 * 的文档语言声明失真（读屏发音规则/翻译器按 html lang 判定）。zh 产物是
 * 简体中文 → zh-CN。初始化时按检测语言设置一次，之后随 languageChanged 跟随。
 */
function applyDocumentLang(lng: string | null | undefined): void {
  try {
    document.documentElement.lang = lng === 'en' ? 'en' : 'zh-CN';
    const t = i18n.getFixedT(lng === 'en' ? 'en' : 'zh');
    const title = t('doc.title');
    if (typeof title === 'string' && title !== 'doc.title') {
      document.title = title;
    }
    const meta = document.querySelector('meta[name="description"]');
    const description = t('doc.description');
    if (
      meta &&
      typeof description === 'string' &&
      description !== 'doc.description'
    ) {
      meta.setAttribute('content', description);
    }
  } catch {
    /* 非 DOM 环境（测试/SSR 边界）忽略 */
  }
}

/**
 * F1：是否跑在 **vitest** 形态（生产构建与 `vite dev` 均为 false，define 替换后
 * 是常量，分支不可达且不引用任何词条模块）。
 *
 * 唯一用途：把单元装载表标记为「全部就绪」——测试里全量词条由
 * `./register-full-dictionary`（test-setup 调用）一次性注册进同一实例，因此
 * RouteI18nGate 不该再悬停等待（那些用例不经过路由）。
 *
 * 刻意**不**把 `DEV` 也算进来：`vite dev` 下要和生产保持同一条路径
 * （shell + 路由级 gate），否则手工验证时看不到真实的按需装载行为。
 */
const USE_FULL_DICTIONARY: boolean = import.meta.env.MODE === 'test';

/**
 * F-42/F1：**首屏词条同步注册**。init 在模块求值期完成（无 await，i18next 纯
 * 内联资源时 isInitialized 同步置位）——首个组件渲染前 shell 词条已就绪，
 * 冷启动 EN / 首屏往返切换都不再有 raw key 或整块错语窗口。
 */
function initI18n(): void {
  const lng = detectLanguage();
  void i18n.use(initReactI18next).init({
    resources: { zh: { translation: shellZh }, en: { translation: shellEn } },
    lng,
    fallbackLng: 'zh',
    returnEmptyString: true, // i18next 27 默认改为 false；保留蓄意留白列头（如 execs.col.action=''）不回退显示 raw key
    interpolation: { escapeValue: false }, // React 已转义，无需 i18next 二次转义
    react: { useSuspense: false },
  });
  if (USE_FULL_DICTIONARY) markAllUnitsLoaded();
  applyDocumentLang(lng);
  i18n.on('languageChanged', applyDocumentLang);
}

initI18n();

export default i18n;
