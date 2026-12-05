/**
 * i18n 翻译质量守卫：**zh 词条里不得残留整句未翻译英文**。
 *
 * ## 背景（为什么需要这一条）
 *
 * 本仓已有四道 i18n 守卫，但都看不见「翻译质量」：
 *
 *   · `lint:i18n`（i18n-scan / i18n-key-check）—— 源码硬编码中文、缺键/裸 key；
 *   · `i18n-infra` / `i18n-key-parity` —— zh↔en **键集合**严格相等、取值形态一致；
 *   · `i18n-punctuation-guard` —— 用户可见标点必须来自词条，不得写死在 JSX；
 *   · `check:user-facing-language` —— 面向用户文字的半英半中，但**明确排除
 *     `src/locales/**`**（那是 i18n 资源），故对词条内容本身是瞎的。
 *
 * 于是「整句英文被原样复制进 zh 词条」这类缺陷既有门禁全绿。实测 2026-12-02
 * 新增的 `glueEditor.saveFail` / `glueEditor.saveSuccess` 正是如此：zh 侧值等于
 * en 侧英文原句，中文用户点「保存脚本」后看到 `Glue script saved`。本守卫补这一面。
 *
 * ## 判据（保守，宁可漏报不制造假红）
 *
 * 一条 zh 值判违规，当且仅当：
 *   ① 不含任何 CJK（含汉字 ⇒ 是中文句子夹技术词，属正常翻译）；
 *   ② **非多行**值（多行是 YAML/命令模板示例，不是散文句子）；
 *   ③ 剥掉占位符 `{{var}}` 与 URL 后，出现「≥2 个**仅由空格分隔**的小写单词」
 *      的连续串——这是英文散文的形态，而非 `CPU` / `API Keys` / `Node.js` /
 *      `npm (Node.js)` / `macOS (Apple Silicon)` / `my-package` 这类技术标识、
 *      品牌名或值示例（它们要么首字母大写、要么被标点分隔）。
 *
 * 全量 3,738 条词条上实测：当前命中 0 条；把上面两个历史缺陷注入即刻 2 条转红。
 * 只判「整句未翻译」，不判「技术术语是否该保留英文」——后者是产品口径，
 * 由 `check:user-facing-language` 的豁免词表那一套处理，本守卫不越界。
 */
import { describe, expect, it } from 'vitest';
import zh from '../locales/zh';

/** 含 CJK 统一表意文字（与 check-user-facing-language.mjs 的 CJK_RE 同口径）。 */
const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 英文散文形态：≥2 个小写单词仅由空白分隔（句首大写词由后一个小写词触发）。
 * 词间若有 `-` / `.` / `/` / `(` 或换行则不构成连续串，故 `my-package`、
 * `https://…`、`npm (Node.js)` 与多行 YAML 模板不会误报。
 */
const PROSE_RE = /(?:^|[ \t])[a-z]{2,}(?:[ \t]+[a-z]{2,})+(?=[ \t]|$|[.,!?;:])/;

/** 该 zh 值是否是一整句未翻译的英文散文。 */
export function looksLikeUntranslatedEnglish(text: unknown): boolean {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (CJK_RE.test(text)) return false;
  // 多行值是 YAML / 命令模板示例（如 sops.frontMatterPlaceholder），不是待翻译散文。
  if (text.includes('\n')) return false;
  const cleaned = text.replace(/\{\{[^}]*\}\}/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  return PROSE_RE.test(cleaned);
}

/** 从字典里找出所有残留整句英文的 zh 词条，输出 `key => value` 便于定位。 */
export function findUntranslatedZh(dict: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(dict)) {
    if (looksLikeUntranslatedEnglish(value)) out.push(`${key} => ${String(value)}`);
  }
  return out.sort();
}

describe('翻译质量：zh 字典不得残留整句未翻译英文', () => {
  const dict = zh as unknown as Record<string, unknown>;

  it('规模守卫：字典非空且远超下界（挡「导入坏掉 ⇒ 空集假绿」）', () => {
    expect(Object.keys(dict).length).toBeGreaterThan(3000);
  });

  it('zh 侧无「不含汉字却成句英文」的词条', () => {
    const hits = findUntranslatedZh(dict);
    expect(
      `残留整句英文：共 ${hits.length} 条${hits.length ? `：${hits.join('; ')}` : ''}`,
    ).toBe('残留整句英文：共 0 条');
  });
});

describe('守卫自身有牙（反证：绿不能是正则写错 ⇒ 恒真）', () => {
  it('① 历史缺陷能抓到：两条原样复制的英文原句 ⇒ 各判一条', () => {
    const fake = {
      'glueEditor.saveFail': 'Failed to save glue script',
      'glueEditor.saveSuccess': 'Glue script saved',
      'glueEditor.save': '保存脚本', // 控制组：中文正常词条不进
    };
    expect(findUntranslatedZh(fake)).toEqual([
      'glueEditor.saveFail => Failed to save glue script',
      'glueEditor.saveSuccess => Glue script saved',
    ]);
  });

  it('② 合法技术标识 / 品牌名 / 占位符 / URL 不误报', () => {
    const legit = [
      'CPU',
      'SHA-256',
      'API Keys',
      'Node.js',
      'Python',
      'Cron',
      'npm (Node.js)',
      'macOS (Apple Silicon)',
      'Windows (x86_64)',
      'my-package',
      'https://github.com/org/repo.git',
      '{{address}} · {{status}}',
      '{{count}}',
      '中文', // 语言名以母语自称（nav.lang.zh），本来就该是中文
      '保存 Glue 脚本失败', // 中文句子夹技术词：含 CJK ⇒ 不在判据面
      '',
    ];
    for (const text of legit) expect(looksLikeUntranslatedEnglish(text)).toBe(false);
  });

  it('③ zh 里夹英文技术词的正常长句不误报（含 CJK 即放行）', () => {
    expect(
      looksLikeUntranslatedEnglish(
        '查看安装日志（pip/uv/npm）定位失败依赖，固定版本后重跑；离线执行器需可达的索引源。',
      ),
    ).toBe(false);
  });

  it('④ 多行 YAML / 命令模板示例不误报（不是散文句子）', () => {
    expect(
      looksLikeUntranslatedEnglish(
        'sop:\n  target:\n    application: daily-report-app\n  capabilities:\n    - browser\n  acceptance:\n    - kind: platform',
      ),
    ).toBe(false);
  });
});
