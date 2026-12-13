/**
 * LG-25（2026-12 台账审计）：失败记录 → 「相关设置」分区的错误分类。
 *
 * 用户看完「No module named pandas」想去改 Python 镜像源，此前历史页没有任何
 * 去配置页的入口。这里按错误信息给出**最多一个**最相关的分区；对不上已知
 * 模式就返回 null——宁可不给链接，也不给无关链接（把人引到错的分区比没有
 * 入口更伤）。
 *
 * 与 history-nav.ts 同理：本文件被裸 Node selftest 直接以 .ts 加载，故不 import
 * 其它运行时模块（事件名/深链逻辑在页面侧拼接）。
 */

/** 配置页里可作为跳转目标的分区 id（与 ConfigPage 的 SectionId 同名子集）。 */
export type HistoryRelatedSection = 'python' | 'network';

export interface RelatedSettingLink {
  section: HistoryRelatedSection;
  /** 命中的关键词（供 selftest / 调试；不进 UI 文案）。 */
  matched: string;
}

/**
 * 关键词表按优先级从上到下匹配，首个命中即返回。
 *  - Python 运行环境：模块 / 解释器 / pip 相关的导入与准备失败；
 *  - 网络地址：连接、超时、DNS、网络类失败。
 *
 * 匹配对大小写不敏感；英文关键词只在**词边界**处匹配，避免 `pip` 命中
 * `pipeline`、`module` 命中 `modular` 之类过度泛化（见 selftest 的反例）。
 * `connect` 单独收录：Node 的网络错误常写作 `connect ECONNREFUSED` /
 * `upstream connect error`，没有 `connection` 这个名词形态。
 * 执行器自身的失败描述有中文形态（如「解释器 3.11 准备失败」），故同时收录
 * 对应中文词——否则一条纯中文的错误拿不到任何入口。
 */
const RULES: ReadonlyArray<{ section: HistoryRelatedSection; patterns: RegExp[] }> = [
  {
    section: 'python',
    patterns: [/\bmodules?\b/i, /\binterpreter\b/i, /\bpip\d?\b/i, /\bpython\d?(?:\.\d+)?\b/i, /模块/, /解释器/],
  },
  {
    section: 'network',
    patterns: [/\bconnection\b/i, /\bconnect(?:ed|ing|error|ion)?\b/i, /\btimeout\b/i, /\btimed out\b/i, /\bECONNREFUSED\b/, /\bENOTFOUND\b/, /\bECONNRESET\b/, /\bnetwork(?:ing)?\b/i, /连接/, /超时/, /网络/],
  },
];

/** 失败信息 → 最相关的一个配置分区；没有把握时返回 null。 */
export function relatedSettingOf(errorMessage: string | undefined | null): RelatedSettingLink | null {
  const text = typeof errorMessage === 'string' ? errorMessage : '';
  if (text.trim() === '') return null;
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(text)) return { section: rule.section, matched: pattern.source };
    }
  }
  return null;
}
