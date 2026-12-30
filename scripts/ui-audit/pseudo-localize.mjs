/**
 * Pseudo-localization helper for ui-audit (R118-F3 / R117-E4 A-level gap).
 * 40% text expansion + diacritic markers to stress real DOM geometry.
 * Pure helpers here are the single source of truth for the browser init script
 * (serialized via Function.prototype.toString in buildPseudoLocalizeInitScript).
 */

/**
 * Expand a single UI string by ~40% with accented markers.
 * Placeholders {name}, URLs and pure numeric/punctuation tokens are preserved.
 * Already pseudo-localized strings are returned unchanged (idempotent).
 * @param {unknown} text
 * @param {{ expansion?: number }} [opts]
 * @returns {string}
 */
export function pseudoLocalizeText(text, opts = {}) {
  // 全部常量内聚在函数内，使 Function.prototype.toString() 可直接序列化到浏览器注入脚本。
  const ACCENTS = {
    a: 'ā', e: 'ē', i: 'ī', o: 'ō', u: 'ū', y: 'ȳ',
    A: 'Ā', E: 'Ē', I: 'Ī', O: 'Ō', U: 'Ū', Y: 'Ȳ',
  };
  const PSEUDO_MARKER = /[āēīōūȳĀĒĪŌŪȲ]/;
  const PLACEHOLDER = /^\{[^}]*\}$/;
  const URL_TOKEN = /^https?:\/\/\S+$/i;
  if (typeof text !== 'string' || !text.trim()) return typeof text === 'string' ? text : '';
  if (PSEUDO_MARKER.test(text)) return text;
  const expansion = Number.isFinite(opts.expansion) ? Math.max(0, Math.min(1, opts.expansion)) : 0.4;
  if (expansion === 0) return text;
  // Never expand whole strings made only of placeholders / URLs / numbers.
  const trimmed = text.trim();
  if (PLACEHOLDER.test(trimmed) || URL_TOKEN.test(trimmed) || !/[A-Za-z\u4e00-\u9fff]/.test(trimmed)) {
    return text;
  }
  return text
    .split(/(\s+)/)
    .map((token) => {
      if (!token || /^\s+$/.test(token)) return token;
      if (PLACEHOLDER.test(token) || URL_TOKEN.test(token)) return token;
      if (!/[A-Za-z\u4e00-\u9fff]/.test(token)) return token;
      const accented = token.replace(/[aeiouyAEIOUY]/g, (ch) => ACCENTS[ch] || ch);
      // Distribute expansion per word so narrow columns / buttons are stressed,
      // not merely given a long invisible tail.
      // +1 保证整串（含空格/标点）的实测膨胀率不低于 expansion（如 40%）。
      const pad = Math.max(1, Math.ceil((token.length + 1) * expansion));
      return accented + 'ā'.repeat(pad);
    })
    .join('');
}

/**
 * Build the browser-side init script from the pure helper above.
 * @param {{ expansion?: number }} [opts]
 * @returns {string}
 */
export function buildPseudoLocalizeInitScript(opts = {}) {
  const expansion = Number.isFinite(opts.expansion) ? Math.max(0, Math.min(1, opts.expansion)) : 0.4;
  return `
(() => {
  const expansion = ${expansion};
  const pseudoLocalizeText = ${pseudoLocalizeText.toString()};
  const states = new WeakMap();
  const stats = { nodes: 0, charsBefore: 0, charsAfter: 0 };
  const SKIP_SELECTOR = 'script,style,noscript,textarea,code,pre,[data-audit-no-pseudo]';
  let scheduled = false;

  function expandNode(node) {
    if (node.nodeType !== 3) return;
    const base = node.nodeValue;
    if (!base || !base.trim()) return;
    const prev = states.get(node);
    if (prev && (prev.base === base || prev.expanded === base)) return;
    const parent = node.parentElement;
    if (parent && parent.closest(SKIP_SELECTOR)) return;
    const expanded = pseudoLocalizeText(base, { expansion });
    if (expanded === base) {
      states.set(node, { base, expanded });
      return;
    }
    node.nodeValue = expanded;
    states.set(node, { base, expanded });
    stats.nodes += 1;
    stats.charsBefore += base.length;
    stats.charsAfter += expanded.length;
  }

  function applyNow() {
    const root = document.documentElement;
    if (!root) return stats;
    root.setAttribute('data-pseudo-localized', 'true');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      expandNode(node);
      node = walker.nextNode();
    }
    return window.__pseudoStats();
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; applyNow(); });
  }

  window.__pseudoLocalizeText = pseudoLocalizeText;
  window.__applyPseudoLocalization = applyNow;
  window.__pseudoStats = () => ({
    ...stats,
    ratio: stats.charsBefore ? Number((stats.charsAfter / stats.charsBefore).toFixed(3)) : 1,
  });
  new MutationObserver(schedule).observe(document, { childList: true, characterData: true, subtree: true });
  document.addEventListener('DOMContentLoaded', applyNow, { once: true });
  schedule();
})();
`;
}