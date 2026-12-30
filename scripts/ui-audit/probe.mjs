/**
 * Unified frontend geometry, typography, hierarchy, alignment, contrast & occlusion probe.
 *
 * Pure ES module with ZERO external runtime dependencies.
 * Every exported function is 100% self-contained so Playwright can serialize it directly
 * via `page.evaluate(fn, arg)`.
 */

/**
 * Run the full quantitative UI geometry & visual integrity probe in the current page.
 *
 * @param {object} [options]
 * @param {string|null} [options.scopeSelector=null]
 * @param {number} [options.maxPerKind=40]
 * @param {boolean} [options.checkContrast=true]
 * @param {boolean} [options.checkOcclusion=true]
 * @param {boolean} [options.checkAlignment=true]
 * @param {string[]} [options.ignoreSelectors=[]]
 * @param {boolean} [options.scrollSweep=false] 额外滚动到 50%/100% 复测 sticky/fixed 顶栏遮挡
 * @param {string|null} [options.mode=null] 主题模式（runner 传入；缺省时从 DOM 推断暗色）
 */
export function runGeometryProbe(options = {}) {
  const opts = {
    scopeSelector: null,
    maxPerKind: 40,
    checkContrast: true,
    checkOcclusion: true,
    checkAlignment: true,
    ignoreSelectors: [],
    scrollSweep: false,
    mode: null,
    ...(options || {}),
  };

  const OVERLAY_ID = '__acf_ui_audit_overlay';
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const de = document.documentElement;
  const scope = (opts.scopeSelector && document.querySelector(opts.scopeSelector)) || document.body || de;

  // ── WeakMap caches for performance on large DOM trees ───────────────────────
  const csCache = new WeakMap();
  const rectCache = new WeakMap();
  const vrCache = new WeakMap();
  const hiddenTreeCache = new WeakMap();
  const overlayCache = new WeakMap();
  const layerCache = new WeakMap();
  const elemIdMap = new WeakMap();
  let nextElemId = 1;

  function elemId(el) {
    let id = elemIdMap.get(el);
    if (!id) {
      id = nextElemId++;
      elemIdMap.set(el, id);
    }
    return id;
  }

  function csOf(el) {
    let cs = csCache.get(el);
    if (!cs) {
      cs = window.getComputedStyle(el);
      csCache.set(el, cs);
    }
    return cs;
  }

  function rectOf(el) {
    let r = rectCache.get(el);
    if (!r) {
      r = el.getBoundingClientRect();
      rectCache.set(el, r);
    }
    return r;
  }

  // ── Element naming & formatting ─────────────────────────────────────────────
  function shortClassList(el) {
    if (!el || typeof el.className !== 'string') return '';
    const classes = el.className
      .trim()
      .split(/\s+/)
      .filter((c) => c && c.length <= 40 && !c.includes(':'))
      .slice(0, 2);
    return classes.length ? '.' + classes.join('.') : '';
  }

  function elemLabel(el) {
    if (!el || !el.tagName) return '?';
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = id ? '' : shortClassList(el);
    return tag + id + cls;
  }

  function targetOf(el) {
    if (!el || !el.tagName) return '?';
    if (el === de) return 'html';
    if (el === document.body) return 'body';
    const parts = [];
    let cur = el;
    for (let i = 0; i < 4 && cur && cur !== document.body && cur !== de; i++) {
      parts.unshift(elemLabel(cur));
      if (cur.id) break;
      cur = cur.parentElement;
    }
    return parts.join(' > ') || elemLabel(el);
  }

  function textOf(el) {
    return (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
  }

  function directTextOf(el) {
    let out = '';
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue) out += n.nodeValue;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function fmtRect(r) {
    if (!r) return null;
    const x = r.left !== undefined ? r.left : (r.x || 0);
    const y = r.top !== undefined ? r.top : (r.y || 0);
    const w = r.width !== undefined ? r.width : (r.w || 0);
    const h = r.height !== undefined ? r.height : (r.h || 0);
    return {
      x: +x.toFixed(1),
      y: +y.toFixed(1),
      w: +w.toFixed(1),
      h: +h.toFixed(1),
    };
  }

  // ── Visibility, SVG exclusion, sr-only & ignore selectors ───────────────────
  const NON_RENDERED_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD', 'TITLE',
    'BASE', 'BR', 'WBR', 'OPTION', 'OPTGROUP', 'PARAM', 'SOURCE', 'TRACK',
    'COL', 'COLGROUP', 'DATALIST',
  ]);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ignoreSelectors = Array.isArray(opts.ignoreSelectors)
    ? opts.ignoreSelectors.filter((s) => typeof s === 'string' && s.trim())
    : [];

  function isSvgInternal(el) {
    return el.namespaceURI === SVG_NS && el.tagName.toLowerCase() !== 'svg';
  }

  function matchesIgnored(el) {
    if (el.id === OVERLAY_ID) return true;
    for (let i = 0; i < ignoreSelectors.length; i++) {
      try {
        if (el.matches(ignoreSelectors[i])) return true;
      } catch {
        // Ignore invalid user selector
      }
    }
    return false;
  }

  function isVisuallyHiddenSrOnly(el, cs, r) {
    if (el.classList && (el.classList.contains('sr-only') || el.classList.contains('visually-hidden'))) {
      return true;
    }
    const clip = cs.clip;
    if (clip === 'rect(0px, 0px, 0px, 0px)' || clip === 'rect(1px, 1px, 1px, 1px)') return true;
    const clipPath = cs.clipPath;
    if (clipPath === 'inset(50%)' || clipPath === 'inset(100%)') return true;
    if (
      r.width <= 1.5 &&
      r.height <= 1.5 &&
      (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden')
    ) {
      return true;
    }
    return false;
  }

  function isHiddenInTree(el) {
    if (!el || el === de) return false;
    const cached = hiddenTreeCache.get(el);
    if (cached !== undefined) return cached;

    let hidden = false;
    if (
      NON_RENDERED_TAGS.has(el.tagName) ||
      matchesIgnored(el) ||
      el.hasAttribute('hidden') ||
      el.hasAttribute('inert') ||
      el.getAttribute('aria-hidden') === 'true'
    ) {
      hidden = true;
    } else {
      const cs = csOf(el);
      if (
        cs.display === 'none' ||
        cs.visibility === 'hidden' ||
        cs.visibility === 'collapse' ||
        parseFloat(cs.opacity) <= 0.05
      ) {
        hidden = true;
      } else {
        const r = rectOf(el);
        if (isVisuallyHiddenSrOnly(el, cs, r)) {
          hidden = true;
        }
      }
    }

    if (!hidden && el.parentElement) {
      const parent = el.parentElement;
      // Closed <details>: hide all descendants except direct <summary> (and its subtree)
      if (parent.tagName === 'DETAILS' && !parent.hasAttribute('open') && el.tagName !== 'SUMMARY') {
        hidden = true;
      } else if (isHiddenInTree(parent)) {
        hidden = true;
      }
    }

    hiddenTreeCache.set(el, hidden);
    return hidden;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (NON_RENDERED_TAGS.has(el.tagName)) return false;
    if (isSvgInternal(el)) return false;
    if (isHiddenInTree(el)) return false;
    const r = rectOf(el);
    if (r.width < 1 || r.height < 1) return false;
    return true;
  }

  function pointerTransparent(el) {
    let p = el;
    while (p && p !== de) {
      if (csOf(p).pointerEvents === 'none') return true;
      p = p.parentElement;
    }
    return false;
  }

  // ── Clipping intersection: visibleRect(el) ──────────────────────────────────
  const CLIPPING = new Set(['hidden', 'clip', 'auto', 'scroll', 'overlay']);

  function isContainingBlockForAbsolute(p, cs) {
    if (cs.position !== 'static') return true;
    if (cs.transform && cs.transform !== 'none') return true;
    if (cs.filter && cs.filter !== 'none') return true;
    if (cs.perspective && cs.perspective !== 'none') return true;
    if (cs.contain && (cs.contain.includes('layout') || cs.contain.includes('paint') || cs.contain === 'strict' || cs.contain === 'content')) {
      return true;
    }
    return false;
  }

  function visibleRect(el) {
    const cached = vrCache.get(el);
    if (cached) return cached;

    const r = rectOf(el);
    let x0 = r.left;
    let y0 = r.top;
    let x1 = r.right;
    let y1 = r.bottom;

    let pos = csOf(el).position;
    let waitingForAbsCB = pos === 'absolute';
    if (pos !== 'fixed') {
      let p = el.parentElement;
      while (p && p !== de) {
        const cs = csOf(p);
        if (waitingForAbsCB) {
          if (isContainingBlockForAbsolute(p, cs)) {
            waitingForAbsCB = false;
          } else {
            p = p.parentElement;
            continue;
          }
        }
        const cx = CLIPPING.has(cs.overflowX);
        const cy = CLIPPING.has(cs.overflowY);
        if (cx || cy) {
          const pr = rectOf(p);
          if (cx) {
            x0 = Math.max(x0, pr.left);
            x1 = Math.min(x1, pr.right);
          }
          if (cy) {
            y0 = Math.max(y0, pr.top);
            y1 = Math.min(y1, pr.bottom);
          }
        }
        if (cs.position === 'fixed') break;
        if (cs.position === 'absolute') waitingForAbsCB = true;
        p = p.parentElement;
      }
    }

    const res = {
      left: x0,
      top: y0,
      right: x1,
      bottom: y1,
      width: Math.max(0, x1 - x0),
      height: Math.max(0, y1 - y0),
    };
    vrCache.set(el, res);
    return res;
  }

  function hasScrollableXAncestor(el) {
    let p = el.parentElement;
    while (p && p !== de) {
      const cs = csOf(p);
      if (
        (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay') &&
        p.scrollWidth > p.clientWidth + 1
      ) {
        return true;
      }
      p = p.parentElement;
    }
    return false;
  }

  // ── Overlay & stacking layer detection: layerOf(el) ─────────────────────────
  function bgAlphaOf(el) {
    const bg = csOf(el).backgroundColor;
    if (!bg || bg === 'transparent') return 0;
    const m = bg.match(/^rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:[,\s/]+([\d.]+%?))?\s*\)$/i);
    if (m) {
      if (m[1] === undefined) return 1;
      return m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
    }
    const slash = bg.match(/\/\s*([\d.]+%?)\s*\)$/);
    if (slash) {
      return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
    }
    return 1;
  }

  const OVERLAY_SELECTOR = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="tooltip"]',
    'dialog[open]',
    '[aria-modal="true"]',
    '[data-radix-popper-content-wrapper]',
    '[data-radix-dialog-content]',
    '.ant-modal',
    '.ant-modal-wrap',
    '.ant-modal-root',
    '.ant-modal-mask',
    '.ant-drawer',
    '.ant-drawer-content-wrapper',
    '.ant-drawer-mask',
    '.ant-popover',
    '.ant-dropdown',
    '.ant-select-dropdown',
    '.ant-tooltip',
    '.ant-picker-dropdown',
  ].join(',');

  const MODAL_PRESENT_SELECTOR =
    '[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open],.ant-modal,.ant-drawer';

  const hasOpenModal = [...document.querySelectorAll(MODAL_PRESENT_SELECTOR)].some((m) => isVisible(m));

  function isOverlayContainer(p) {
    if (!p || p === document.body || p === de) return false;
    try {
      if (p.matches(OVERLAY_SELECTOR)) return true;
    } catch {
      // ignore
    }
    const cs = csOf(p);
    if (cs.position === 'fixed') {
      // A fixed wrapper containing an open dialog/modal/drawer, or a full-viewport modal backdrop
      if (p.querySelector(MODAL_PRESENT_SELECTOR)) return true;
      if (hasOpenModal) {
        const r = rectOf(p);
        if (r.width >= winW * 0.85 && r.height >= winH * 0.85) return true;
      }
    }
    return false;
  }

  function overlayOf(el) {
    if (!el || el === document.body || el === de) return null;
    const cached = overlayCache.get(el);
    if (cached !== undefined) return cached;

    let res = null;
    let p = el;
    while (p && p !== document.body && p !== de) {
      if (isOverlayContainer(p)) {
        res = p;
        break;
      }
      p = p.parentElement;
    }
    overlayCache.set(el, res);
    return res;
  }

  function layerOf(el) {
    if (!el || el === document.body || el === de) return document.body || de;
    const cached = layerCache.get(el);
    if (cached) return cached;

    const ov = overlayOf(el);
    if (ov) {
      layerCache.set(el, ov);
      return ov;
    }

    let res = document.body || de;
    let p = el;
    while (p && p !== document.body && p !== de) {
      const pos = csOf(p).position;
      if (pos === 'sticky' && (p.tagName === 'TH' || p.tagName === 'TD' || bgAlphaOf(p) >= 0.9)) {
        res = p;
        break;
      }
      if (pos === 'fixed' && bgAlphaOf(p) >= 0.9) {
        res = p;
        break;
      }
      p = p.parentElement;
    }
    layerCache.set(el, res);
    return res;
  }

  function isScrolledBehindStickyChrome(topHit, targetEl) {
    let p = topHit;
    while (p && p !== document.body && p !== de) {
      if (p.contains(targetEl)) break;
      const pos = csOf(p).position;
      if (pos === 'sticky' && (p.tagName === 'TH' || p.tagName === 'TD') && bgAlphaOf(p) >= 0.9) {
        return true;
      }
      if (
        (pos === 'fixed' || pos === 'sticky') &&
        (p.tagName === 'HEADER' || p.tagName === 'NAV' || p.getAttribute('role') === 'banner')
      ) {
        return true;
      }
      p = p.parentElement;
    }
    const chrome = topHit.closest ? topHit.closest('header, nav, [role="banner"]') : null;
    if (chrome && !chrome.contains(targetEl)) {
      let cp = chrome;
      while (cp && cp !== document.body && cp !== de) {
        if (cp.contains(targetEl)) break;
        const pos = csOf(cp).position;
        if (pos === 'fixed' || pos === 'sticky') return true;
        cp = cp.parentElement;
      }
    }
    return false;
  }

  // ── Interactive element classification ──────────────────────────────────────
  function isInteractive(el) {
    if (!el || !el.tagName) return false;
    const t = el.tagName;
    if (t === 'BUTTON' || t === 'SELECT' || t === 'TEXTAREA') return true;
    if (t === 'A' && el.hasAttribute('href')) return true;
    if (t === 'INPUT' && el.type !== 'hidden') return true;
    const role = el.getAttribute('role');
    return role === 'button' || role === 'tab' || role === 'menuitem' || role === 'link' || role === 'switch';
  }

  function isEnabledInteractiveForOcclusion(el) {
    const t = el.tagName;
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
    if (t === 'BUTTON' || t === 'SELECT' || t === 'TEXTAREA') return true;
    if (t === 'A' && el.hasAttribute('href')) return true;
    if (t === 'INPUT' && el.type !== 'hidden') return true;
    const role = el.getAttribute('role');
    return role === 'button' || role === 'tab';
  }

  // ── Issue collection ────────────────────────────────────────────────────────
  const issues = [];
  const byKind = {};
  const seen = new Set();

  function push(kind, sev, el, detail, extra = {}) {
    if (!el) return;
    const r = fmtRect(extra.rect || rectOf(el));
    const target = targetOf(el);
    const dedupKey = extra.dedupKey ||
      `${kind}|${target}|${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}|${String(detail).slice(0, 60)}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    const count = byKind[kind] || 0;
    if (count >= opts.maxPerKind) return;
    byKind[kind] = count + 1;

    issues.push({
      id: issues.length + 1,
      kind,
      sev,
      target,
      text: (extra.text !== undefined ? extra.text : textOf(el)).slice(0, 80),
      detail,
      rect: r,
      peerRect: extra.peerRect ? fmtRect(extra.peerRect) : null,
      guideLine: extra.guideLine || null,
    });
  }

  // ── DOM inventory ───────────────────────────────────────────────────────────
  const rawAll = [...scope.querySelectorAll('*')];
  const all = rawAll.filter(isVisible);
  const textLeaves = [];
  const textLeavesSet = new Set();
  const interactive = [];
  const painted = [];

  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const hasDirText = directTextOf(el).length > 0;
    const isInter = isInteractive(el);
    const isMedia = el.tagName === 'IMG' || el.tagName === 'SVG' || el.tagName === 'CANVAS' || el.tagName === 'VIDEO';
    if (hasDirText) {
      textLeaves.push(el);
      textLeavesSet.add(el);
    }
    if (isInter) interactive.push(el);
    if (hasDirText || isInter || isMedia) {
      painted.push(el);
    } else if (el.children.length === 0) {
      const cs = csOf(el);
      const hasBg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
      if (hasBg || hasBorder) painted.push(el);
    }
  }

  // ── Single TreeWalker pass for text node line rects ─────────────────────────
  // Powers: text-bleed (#6), unexpected-wrap (#7), line-collision (#8), text-overlap (#10)
  const textNodeEntries = []; // { node, el, text, rawLines, visualLines, visibleLines }
  const range = document.createRange();
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);

  function extractVisualLines(rawRects, singleLineOnly, hasEllipsis) {
    // Merge horizontally adjacent rects sharing the same baseline (e.g. font-fallback / bidi splits),
    // and collapse Chromium's duplicate full+truncated rects on single-line `text-overflow: ellipsis`.
    // Never merge vertically overlapping wrapped lines from cramped line-height.
    const filtered = [];
    for (let i = 0; i < rawRects.length; i++) {
      const r = rawRects[i];
      if (r.width >= 0.5 && r.height >= 1) {
        filtered.push({
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        });
      }
    }
    const merged = [];
    for (let i = 0; i < filtered.length; i++) {
      const cur = filtered[i];
      const prev = merged.length ? merged[merged.length - 1] : null;
      const sameBaseline =
        prev &&
        Math.abs(cur.top - prev.top) <= 1.5 &&
        Math.abs(cur.bottom - prev.bottom) <= 1.5;
      if (sameBaseline) {
        const horizAdjacent = cur.left >= prev.right - 1.5 || prev.left >= cur.right - 1.5;
        if (horizAdjacent) {
          prev.left = Math.min(prev.left, cur.left);
          prev.top = Math.min(prev.top, cur.top);
          prev.right = Math.max(prev.right, cur.right);
          prev.bottom = Math.max(prev.bottom, cur.bottom);
          prev.width = prev.right - prev.left;
          prev.height = prev.bottom - prev.top;
          continue;
        }
        if (hasEllipsis) {
          // Chromium emits both the full unclipped text rect and the truncated ellipsis rect on the same baseline;
          // retain the narrower visible span so it neither triggers line-collision nor inflates text-overlap.
          prev.left = Math.max(prev.left, cur.left);
          prev.right = Math.min(prev.right, cur.right);
          prev.width = Math.max(0, prev.right - prev.left);
          continue;
        }
        if (singleLineOnly) {
          prev.left = Math.min(prev.left, cur.left);
          prev.right = Math.max(prev.right, cur.right);
          prev.width = prev.right - prev.left;
          continue;
        }
      }
      merged.push({ ...cur });
    }
    return merged;
  }

  let tn;
  while ((tn = walker.nextNode())) {
    const raw = tn.nodeValue;
    if (!raw) continue;
    const start = raw.search(/\S/);
    if (start < 0) continue;
    const parent = tn.parentElement;
    if (!parent || !isVisible(parent)) continue;
    if (parent.closest('svg')) continue;
    if (NON_RENDERED_TAGS.has(parent.tagName) || parent.tagName === 'TEXTAREA') continue;

    let end = raw.length;
    while (end > start && /\s/.test(raw[end - 1])) end--;
    if (end <= start) continue;

    try {
      range.setStart(tn, start);
      range.setEnd(tn, end);
    } catch {
      continue;
    }
    const clientRects = range.getClientRects();
    if (!clientRects || clientRects.length === 0) continue;

    const pcs = csOf(parent);
    const hasClamp = Boolean(pcs.webkitLineClamp && pcs.webkitLineClamp !== 'none' && pcs.webkitLineClamp !== '0');
    const hasEllipsis = pcs.textOverflow === 'ellipsis' || hasClamp;
    const singleLineOnly = pcs.whiteSpace === 'nowrap';
    const visualLines = extractVisualLines(clientRects, singleLineOnly, hasEllipsis);
    if (visualLines.length === 0) continue;

    const vr = visibleRect(parent);
    const visibleLines = [];
    for (let i = 0; i < visualLines.length; i++) {
      const lr = visualLines[i];
      const x0 = Math.max(lr.left, vr.left);
      const y0 = Math.max(lr.top, vr.top);
      const x1 = Math.min(lr.right, vr.right);
      const y1 = Math.min(lr.bottom, vr.bottom);
      if (x1 - x0 > 1 && y1 - y0 > 1) {
        visibleLines.push({
          left: x0,
          top: y0,
          right: x1,
          bottom: y1,
          width: x1 - x0,
          height: y1 - y0,
        });
      }
    }

    textNodeEntries.push({
      node: tn,
      el: parent,
      text: raw.slice(start, end).replace(/\s+/g, ' '),
      rawValue: raw.slice(start, end),
      visualLines,
      visibleLines,
    });
  }

  // ── 1. doc-overflow (err) ───────────────────────────────────────────────────
  if (de.scrollWidth > winW + 1) {
    push(
      'doc-overflow',
      'err',
      de,
      `document scrollWidth=${de.scrollWidth} > viewport=${winW} (+${de.scrollWidth - winW}px)`,
      {
        rect: { left: 0, top: 0, width: winW, height: Math.min(winH, rectOf(de).height || winH) },
        text: '',
      }
    );
  }

  // ── 2. region-overflow (err) ────────────────────────────────────────────────
  const MAIN_SEL = 'main, #main-content, [role="main"]';
  const mainEl = (scope.matches && scope.matches(MAIN_SEL) ? scope : scope.querySelector(MAIN_SEL)) ||
    document.querySelector(MAIN_SEL);
  let mainInfo = null;
  if (mainEl && isVisible(mainEl)) {
    mainInfo = {
      selector: targetOf(mainEl),
      scrollWidth: mainEl.scrollWidth,
      clientWidth: mainEl.clientWidth,
      scrollHeight: mainEl.scrollHeight,
      clientHeight: mainEl.clientHeight,
    };
    const mcs = csOf(mainEl);
    const mainScrollableX = mcs.overflowX === 'auto' || mcs.overflowX === 'scroll' || mcs.overflowX === 'overlay';
    const mr = rectOf(mainEl);
    if (mainEl.scrollWidth > mainEl.clientWidth + 2 && !mainScrollableX) {
      push(
        'region-overflow',
        'err',
        mainEl,
        `main container scrollWidth=${mainEl.scrollWidth} > clientWidth=${mainEl.clientWidth} (overflowX=${mcs.overflowX})`,
        { text: '' }
      );
    } else if (mr.width > winW + 2 && !hasScrollableXAncestor(mainEl)) {
      push(
        'region-overflow',
        'err',
        mainEl,
        `main container width=${mr.width.toFixed(1)} > viewport=${winW}`,
        { text: '' }
      );
    }
  }

  // ── 3. viewport-spill (err) ─────────────────────────────────────────────────
  for (let i = 0; i < painted.length; i++) {
    const el = painted[i];
    if (el === de || el === document.body) continue;
    if (hasScrollableXAncestor(el)) continue;
    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;
    // Exempt far-offscreen a11y skip links (e.g. parked at left: -9999px)
    if (vr.right <= -500 || vr.left <= -1000) continue;
    if (vr.right > winW + 2 || vr.left < -2) {
      const side = vr.right > winW + 2 ? `right=${vr.right.toFixed(1)} > ${winW}` : `left=${vr.left.toFixed(1)} < 0`;
      push('viewport-spill', 'err', el, `visible rect spills viewport (${side})`, { rect: vr });
    }
  }

  // ── 4 & 5. clipped-text (err) & content-cut (err) ──────────────────────────
  const FORM_SCROLL_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
  const clippedTextEls = new Set();

  function hasOnlyInlineVisibleChildren(el) {
    let hasVisibleChild = false;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (!isVisible(c)) continue;
      hasVisibleChild = true;
      const d = csOf(c).display;
      if (d !== 'inline' && d !== 'contents') return false;
    }
    return hasVisibleChild;
  }

  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (FORM_SCROLL_TAGS.has(el.tagName)) continue;
    const isLeaf = textLeavesSet.has(el) || (!textLeavesSet.has(el) && textOf(el).length > 0 && hasOnlyInlineVisibleChildren(el));
    if (!isLeaf) continue;

    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;

    const cs = csOf(el);
    const clipX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    const clipY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    if (!clipX && !clipY) continue;

    const scrollX = cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay';
    const scrollY = cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay';
    const hasEllipsis = cs.textOverflow === 'ellipsis';
    const hasClamp = Boolean(cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && cs.webkitLineClamp !== '0');

    const overX = clipX && !scrollX && !hasEllipsis && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2;
    const overY =
      clipY &&
      !scrollY &&
      !hasClamp &&
      !(hasEllipsis && cs.whiteSpace === 'nowrap') &&
      el.clientHeight > 0 &&
      el.scrollHeight > el.clientHeight + 3;

    if (overX) {
      clippedTextEls.add(el);
      push(
        'clipped-text',
        'err',
        el,
        `text clipped horizontally: scrollW=${el.scrollWidth} > clientW=${el.clientWidth} (overflowX=${cs.overflowX}, textOverflow=${cs.textOverflow})`
      );
    } else if (overY) {
      clippedTextEls.add(el);
      push(
        'clipped-text',
        'err',
        el,
        `text clipped vertically: scrollH=${el.scrollHeight} > clientH=${el.clientHeight} (overflowY=${cs.overflowY})`
      );
    }
  }

  // Non-leaf containers with vertical content cut
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.children.length === 0 || textLeavesSet.has(el) || clippedTextEls.has(el)) continue;
    if (FORM_SCROLL_TAGS.has(el.tagName)) continue;

    const cs = csOf(el);
    if (cs.overflowY !== 'hidden' && cs.overflowY !== 'clip') continue;
    if (el.clientHeight < 6) continue; // skip collapsed 0-height accordion/animation containers
    if (el.getAttribute('data-state') === 'closed') continue;
    if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' && cs.webkitLineClamp !== '0') continue;
    if (cs.display === '-webkit-box') continue;
    if (cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap') continue;
    if (el.scrollHeight <= el.clientHeight + 6) continue;

    // Must actually hold visible content (text or interactive/media)
    if (textOf(el).length === 0 && !el.querySelector('button,a,input,select,textarea,img,svg,canvas')) continue;

    // Check if there is a scrollable descendant providing access to the content
    let hasInnerScroller = false;
    const desc = el.querySelectorAll('*');
    for (let j = 0; j < desc.length; j++) {
      const c = desc[j];
      const ccs = csOf(c);
      if (
        (ccs.overflowY === 'auto' || ccs.overflowY === 'scroll' || ccs.overflowY === 'overlay') &&
        c.scrollHeight > c.clientHeight + 2
      ) {
        hasInnerScroller = true;
        break;
      }
    }
    if (hasInnerScroller) continue;

    push(
      'content-cut',
      'err',
      el,
      `container clips vertical content: scrollH=${el.scrollHeight} > clientH=${el.clientHeight} (overflowY=${cs.overflowY})`
    );
  }

  // ── 6. text-bleed (warn) ────────────────────────────────────────────────────
  for (let i = 0; i < textNodeEntries.length; i++) {
    const entry = textNodeEntries[i];
    const parent = entry.el;
    const pcs = csOf(parent);
    if (pcs.display === 'inline' || pcs.display === 'contents') continue;
    if (pcs.overflowX !== 'visible') continue;

    const pr = rectOf(parent);
    for (let j = 0; j < entry.visualLines.length; j++) {
      const lr = entry.visualLines[j];
      if (lr.right > pr.right + 2.5) {
        push(
          'text-bleed',
          'warn',
          parent,
          `text bleeds +${(lr.right - pr.right).toFixed(1)}px past parent right edge (lineRight=${lr.right.toFixed(1)}, parentRight=${pr.right.toFixed(1)})`,
          { rect: lr, peerRect: pr, text: entry.text }
        );
        break;
      }
    }
  }

  // ── 7. unexpected-wrap (warn) ───────────────────────────────────────────────
  const NAV_ANCESTOR_SEL = 'nav, header, [role="navigation"], [role="tablist"], [role="menubar"]';

  function findCompactWrapControl(el) {
    let cur = el;
    for (let depth = 0; depth < 4 && cur && cur !== document.body && cur !== de; depth++) {
      const tag = cur.tagName;
      const role = cur.getAttribute('role');
      if (tag === 'BUTTON' || role === 'tab' || role === 'menuitem') return cur;
      if (tag === 'A' && cur.closest(NAV_ANCESTOR_SEL)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

 function isIntentionalMultilineCard(ctrl) {
   const r = rectOf(ctrl);
   if (r.height < 56) return false;
   if (ctrl.querySelector('p, h1, h2, h3, h4, h5, h6, ul, ol')) return true;
   let blockOrTextKids = 0;
   for (let c = ctrl.firstElementChild; c; c = c.nextElementSibling) {
     if (!isVisible(c)) continue;
     const d = csOf(c).display;
     if (!d.startsWith('inline') || textOf(c).length > 0) blockOrTextKids++;
   }
    if (blockOrTextKids >= 2) return true;
    // R84：单内容容器的多行卡（如「图标 + 标题/描述」按钮）。内容容器自身按列堆叠
    // （flex column / wrap 或 grid），且内部 ≥2 个带文本的块级子项 ⇒ 刻意多行卡，
    // 不是被挤到换行的紧凑控件。只认「容器自身是堆叠布局」这一形态，避免放过普通按钮。
    for (let c = ctrl.firstElementChild; c; c = c.nextElementSibling) {
      if (!isVisible(c) || textOf(c).length === 0) continue;
      const ccs = csOf(c);
      const stacked =
        (ccs.display === 'flex' &&
          (ccs.flexDirection === 'column' || ccs.flexDirection === 'column-reverse' || ccs.flexWrap === 'wrap')) ||
        ccs.display === 'grid';
      if (!stacked) continue;
      let textKids = 0;
      for (let g = c.firstElementChild; g; g = g.nextElementSibling) {
        if (!isVisible(g) || textOf(g).length === 0) continue;
        if (!csOf(g).display.startsWith('inline')) textKids++;
      }
      if (textKids >= 2) return true;
    }
    return false;
 }

  for (let i = 0; i < textNodeEntries.length; i++) {
    const entry = textNodeEntries[i];
    if (entry.visualLines.length < 2) continue;

    const ctrl = findCompactWrapControl(entry.el);
    if (!ctrl || !isVisible(ctrl)) continue;
    if (isIntentionalMultilineCard(ctrl)) continue;

    // Skip explicit newlines in pre-formatted text or <br>-separated content
    const pcs = csOf(entry.el);
    if ((pcs.whiteSpace === 'pre' || pcs.whiteSpace === 'pre-wrap' || pcs.whiteSpace === 'pre-line') && entry.rawValue.includes('\n')) {
      continue;
    }
    if (ctrl.querySelector('br')) continue;

    // Count distinct vertical lines whose midY values differ by > 6px
    const distinctMidYs = [];
    for (let j = 0; j < entry.visualLines.length; j++) {
      const lr = entry.visualLines[j];
      const midY = (lr.top + lr.bottom) / 2;
      if (!distinctMidYs.some((y) => Math.abs(y - midY) <= 6)) {
        distinctMidYs.push(midY);
      }
    }

    if (distinctMidYs.length >= 2) {
      const cr = rectOf(ctrl);
      push(
        'unexpected-wrap',
        'warn',
        ctrl,
        `compact control text wrapped to ${distinctMidYs.length} lines (w=${cr.width.toFixed(0)}px, h=${cr.height.toFixed(0)}px)`,
        { text: entry.text }
      );
    }
  }

  // ── 8. line-collision (err) ─────────────────────────────────────────────────
  for (let i = 0; i < textNodeEntries.length; i++) {
    const entry = textNodeEntries[i];
    if (csOf(entry.el).whiteSpace === 'nowrap') continue;
    const lines = entry.visualLines;
    for (let j = 1; j < lines.length; j++) {
      const prev = lines[j - 1];
      const curr = lines[j];
      const horizOverlap = Math.min(prev.right, curr.right) - Math.max(prev.left, curr.left);
      if (horizOverlap <= 0) continue;
      if (curr.top < prev.bottom - 2.5) {
        const overlapPx = prev.bottom - curr.top;
        push(
          'line-collision',
          'err',
          entry.el,
          `adjacent text lines overlap vertically by ${overlapPx.toFixed(1)}px (lineHeight=${csOf(entry.el).lineHeight}, fontSize=${csOf(entry.el).fontSize})`,
          { rect: curr, peerRect: prev, text: entry.text }
        );
        break;
      }
    }
  }

  // Collapsed text leaf height (< fontSize * 0.72)
  for (let i = 0; i < textLeaves.length; i++) {
    const el = textLeaves[i];
    if (el.tagName === 'SUB' || el.tagName === 'SUP') continue;
    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;
    if (directTextOf(el).length < 2) continue;
    const cs = csOf(el);
    const fs = parseFloat(cs.fontSize);
    const r = rectOf(el);
    if (fs > 0 && r.height > 0 && r.height < fs * 0.72) {
      push(
        'line-collision',
        'err',
        el,
        `collapsed text box height=${r.height.toFixed(1)}px < 0.72 * fontSize (${fs.toFixed(1)}px)`
      );
    }
  }

  // ── 9. occluded-control (err) ───────────────────────────────────────────────
  if (opts.checkOcclusion !== false) {
    let checked = 0;
    for (let i = 0; i < interactive.length && checked < 250; i++) {
      const el = interactive[i];
      if (!isEnabledInteractiveForOcclusion(el)) continue;
      if (pointerTransparent(el)) continue;

      const r = rectOf(el);
      if (r.width < 6 || r.height < 6) continue;

      const vr = visibleRect(el);
      const area = r.width * r.height;
      const vArea = vr.width * vr.height;
      if (vArea < area * 0.9) continue;
      if (vr.left < 0 || vr.top < 0 || vr.right > winW || vr.bottom > winH) continue;

      checked++;
      const cx = vr.left + vr.width / 2;
      const cy = vr.top + vr.height / 2;
      const rawHits = document.elementsFromPoint(cx, cy);
      if (!rawHits || rawHits.length === 0) continue;

      // Exclude diagnostic overlay if mounted
      const hits = [];
      for (let h = 0; h < rawHits.length; h++) {
        const node = rawHits[h];
        if (node.id === OVERLAY_ID || (node.closest && node.closest('#' + OVERLAY_ID))) continue;
        hits.push(node);
      }
      if (hits.length === 0) continue;

      const topHit = hits[0];
      if (topHit === el || el.contains(topHit) || topHit.contains(el)) continue;

      // Ignore <label> explicitly bound to this control
      const lbl = topHit.closest ? topHit.closest('label') : null;
      if (lbl && (lbl.control === el || (el.id && lbl.htmlFor === el.id))) continue;

      // Intentional overlay (dialog/modal/drawer/popover/menu/listbox/tooltip) over background is NOT occlusion
      const hitOverlay = overlayOf(topHit);
      const elOverlay = overlayOf(el);
      if (hitOverlay && hitOverlay !== elOverlay) continue;

      // Control scrolled behind fixed/sticky shell chrome (header/nav/banner) or opaque sticky table column
      if (isScrolledBehindStickyChrome(topHit, el)) continue;

      const elHitIdx = hits.findIndex((h) => h === el || el.contains(h));
      const topZ = csOf(topHit).zIndex;
      push(
        'occluded-control',
        'err',
        el,
        `covered at (${Math.round(cx)},${Math.round(cy)}) by ${targetOf(topHit)} (zIndex=${topZ}; target ${elHitIdx > 0 ? `at hits[${elHitIdx}]` : 'missing from hit stack'})`,
        { rect: vr, peerRect: rectOf(topHit) }
      );
    }
  }

  // ── 10. text-overlap (err) ──────────────────────────────────────────────────
  const flatTextRects = [];
  for (let i = 0; i < textNodeEntries.length; i++) {
    const entry = textNodeEntries[i];
    const layer = layerOf(entry.el);
    for (let j = 0; j < entry.visibleLines.length; j++) {
      const lr = entry.visibleLines[j];
      if (lr.width > 2 && lr.height > 2) {
        flatTextRects.push({
          el: entry.el,
          id: elemId(entry.el),
          layer,
          text: entry.text,
          left: lr.left,
          top: lr.top,
          right: lr.right,
          bottom: lr.bottom,
          width: lr.width,
          height: lr.height,
        });
      }
    }
  }
  flatTextRects.sort((a, b) => a.top - b.top);

  const reportedTextPairs = new Set();
  for (let i = 0; i < flatTextRects.length; i++) {
    if ((byKind['text-overlap'] || 0) >= opts.maxPerKind) break;
    const a = flatTextRects[i];
    for (let j = i + 1; j < flatTextRects.length; j++) {
      const b = flatTextRects[j];
      if (b.top >= a.bottom - 3) break;
      if (a.el === b.el) continue;
      if (a.layer !== b.layer) continue;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;

      const ow = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      if (ow <= 3) continue;
      const oh = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (oh <= 3 || ow * oh <= 16) continue;

      const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      if (reportedTextPairs.has(pairKey)) continue;
      reportedTextPairs.add(pairKey);

      push(
        'text-overlap',
        'err',
        a.el,
        `text collides with ${targetOf(b.el)} (${ow.toFixed(0)}x${oh.toFixed(0)}px): "${a.text.slice(0, 24)}" vs "${b.text.slice(0, 24)}"`,
        { rect: a, peerRect: b, text: a.text, dedupKey: `text-overlap|${pairKey}` }
      );
      if ((byKind['text-overlap'] || 0) >= opts.maxPerKind) break;
    }
  }

  // ── 11. control-overlap (err) ───────────────────────────────────────────────
  const ctrlEntries = [];
  for (let i = 0; i < interactive.length; i++) {
    const el = interactive[i];
    // Exclude visually hidden native checkbox/radio inputs
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      const cs = csOf(el);
      if (parseFloat(cs.opacity) <= 0.05 || cs.position === 'absolute') continue;
    }
    const vr = visibleRect(el);
    if (vr.width < 4 || vr.height < 4) continue;
    ctrlEntries.push({
      el,
      id: elemId(el),
      layer: layerOf(el),
      vr,
    });
  }
  ctrlEntries.sort((a, b) => a.vr.top - b.vr.top);

  const reportedCtrlPairs = new Set();
  for (let i = 0; i < ctrlEntries.length; i++) {
    if ((byKind['control-overlap'] || 0) >= opts.maxPerKind) break;
    const a = ctrlEntries[i];
    for (let j = i + 1; j < ctrlEntries.length; j++) {
      const b = ctrlEntries[j];
      if (b.vr.top >= a.vr.bottom - 3) break;
      if (a.layer !== b.layer) continue;
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;

      // Exclude sibling .ant-checkbox-wrapper inside table rows
      const aRow = a.el.closest('tr');
      if (
        aRow &&
        aRow === b.el.closest('tr') &&
        (a.el.closest('.ant-checkbox-wrapper') || b.el.closest('.ant-checkbox-wrapper'))
      ) {
        continue;
      }

      const ow = Math.min(a.vr.right, b.vr.right) - Math.max(a.vr.left, b.vr.left);
      if (ow <= 3) continue;
      const oh = Math.min(a.vr.bottom, b.vr.bottom) - Math.max(a.vr.top, b.vr.top);
      if (oh <= 3 || ow * oh <= 20) continue;

      const pairKey = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      if (reportedCtrlPairs.has(pairKey)) continue;
      reportedCtrlPairs.add(pairKey);

      push(
        'control-overlap',
        'err',
        a.el,
        `interactive control overlaps ${targetOf(b.el)} (${ow.toFixed(0)}x${oh.toFixed(0)}px)`,
        { rect: a.vr, peerRect: b.vr, dedupKey: `control-overlap|${pairKey}` }
      );
      if ((byKind['control-overlap'] || 0) >= opts.maxPerKind) break;
    }
  }

  // ── 12 & 13. near-misalign (warn) & gap-irregular (info/warn) ───────────────
  function medianOf(nums) {
    if (nums.length === 0) return 0;
    const sorted = nums.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function modeWithinTolerance(nums, tol) {
    let bestVal = medianOf(nums);
    let bestCount = 0;
    for (let i = 0; i < nums.length; i++) {
      let c = 0;
      for (let j = 0; j < nums.length; j++) {
        if (Math.abs(nums[j] - nums[i]) <= tol) c++;
      }
      if (c > bestCount) {
        bestCount = c;
        bestVal = nums[i];
      }
    }
    return bestVal;
  }

  function isDividerEl(el) {
    if (el.tagName === 'HR' || el.tagName === 'BR' || el.tagName === 'WBR') return true;
    if (el.getAttribute('role') === 'separator') return true;
    if (el.classList && el.classList.contains('ant-divider')) return true;
    const r = rectOf(el);
    if (Math.min(r.width, r.height) <= 2 && textOf(el) === '') return true;
    return false;
  }

  const SKIP_ALIGN_CONTAINERS = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'SVG', 'SELECT', 'OPTGROUP']);

  if (opts.checkAlignment !== false) {
    for (let i = 0; i < all.length; i++) {
      const container = all[i];
      if (SKIP_ALIGN_CONTAINERS.has(container.tagName)) continue;
      if (container.children.length < 3) continue;

      const rawKids = [];
      let hasDividerBetween = false;
      for (let c = container.firstElementChild; c; c = c.nextElementSibling) {
        if (!isVisible(c)) continue;
        const ccs = csOf(c);
        if (ccs.position === 'absolute' || ccs.position === 'fixed') continue;
        if (isDividerEl(c)) {
          hasDividerBetween = true;
          continue;
        }
        rawKids.push(c);
      }

      if (rawKids.length < 3) continue;
      // Skip inline prose flow containers
      if (rawKids.some((k) => csOf(k).display === 'inline')) continue;

      const items = rawKids.map((el) => {
        const r = rectOf(el);
        return {
          el,
          r,
          midX: (r.left + r.right) / 2,
          midY: (r.top + r.bottom) / 2,
        };
      });

      const ccs = csOf(container);
      const isFlexRow = ccs.display.includes('flex') && (ccs.flexDirection === 'row' || ccs.flexDirection === 'row-reverse');

      // Detect single horizontal row: sorted by left, siblings overlap vertically >= 50% and share one row
      const byLeft = items.slice().sort((a, b) => a.r.left - b.r.left);
      const maxTop = Math.max(...byLeft.map((k) => k.r.top));
      const minBottom = Math.min(...byLeft.map((k) => k.r.bottom));
      let horizOverlapOk = maxTop < minBottom;
      if (horizOverlapOk) {
        for (let k = 1; k < byLeft.length; k++) {
          const prev = byLeft[k - 1].r;
          const cur = byLeft[k].r;
          const vOv = Math.min(prev.bottom, cur.bottom) - Math.max(prev.top, cur.top);
          const minH = Math.min(prev.height, cur.height);
          if (vOv < minH * 0.5) {
            horizOverlapOk = false;
            break;
          }
        }
      }
      // Also make sure items actually span horizontally rather than being stacked at the same X
      const isHorizontalRow =
        horizOverlapOk &&
        (isFlexRow || byLeft[byLeft.length - 1].r.left > byLeft[0].r.left + 8);

      // Detect vertical stack: sorted by top, siblings stack top-to-bottom
      const byTop = items.slice().sort((a, b) => a.r.top - b.r.top);
      let stackPairs = 0;
      for (let k = 1; k < byTop.length; k++) {
        if (byTop[k].r.top >= byTop[k - 1].r.bottom - 6) stackPairs++;
      }
      const isVerticalStack = !isHorizontalRow && stackPairs >= Math.ceil((byTop.length - 1) * 0.8);

      // ── 12a. Horizontal near-misalign ──
      if (isHorizontalRow) {
        const midYs = byLeft.map((k) => k.midY);
        const tops = byLeft.map((k) => k.r.top);
        const bottoms = byLeft.map((k) => k.r.bottom);
        const heights = byLeft.map((k) => k.r.height);
        const midY = modeWithinTolerance(midYs, 1.5);
        const medTop = medianOf(tops);
        const medBottom = medianOf(bottoms);
        const medH = medianOf(heights);

        const alignedCount = byLeft.filter((k) => Math.abs(k.midY - midY) <= 1.5).length;
        if (alignedCount / byLeft.length >= 0.6) {
          const rowLeft = Math.min(...byLeft.map((k) => k.r.left));
          const rowRight = Math.max(...byLeft.map((k) => k.r.right));

          for (let k = 0; k < byLeft.length; k++) {
            const item = byLeft[k];
            const delta = item.midY - midY;
            const absDelta = Math.abs(delta);
            if (absDelta < 2.5 || absDelta > 8) continue;

            // Ignore huge height differences (> 2x)
            const hRatio = Math.max(item.r.height, medH) / Math.max(1, Math.min(item.r.height, medH));
            if (hRatio > 2) continue;

            // Ignore intentional top-aligned or bottom-aligned items of different heights
            const alignItems = ccs.alignItems;
            const alignSelf = csOf(item.el).alignSelf;
            // Chromium 把 flex/grid 容器上的 `align-items: flex-end` 计算为 `flow-end`（`flex-start` 同理为 `flow-start`），
            // 旧判据只认 flex-*/start/end/baseline ⇒ grid 的边缘对齐豁免从不生效（R87-A1）。
            const EDGE_ALIGNED_H = new Set(['flex-start', 'start', 'flex-end', 'end', 'baseline', 'flow-start', 'flow-end']);
            const isEdgeAlignedH = EDGE_ALIGNED_H.has(alignItems) || EDGE_ALIGNED_H.has(alignSelf);
            if (
              isEdgeAlignedH &&
              Math.abs(item.r.height - medH) >= 3 &&
              (Math.abs(item.r.top - medTop) <= 1.5 || Math.abs(item.r.bottom - medBottom) <= 1.5)
            ) {
              continue;
            }

            push(
              'near-misalign',
              'warn',
              item.el,
              `horizontal row center off by ${delta > 0 ? '+' : ''}${delta.toFixed(1)}px from sibling midY=${midY.toFixed(1)}`,
              {
                guideLine: {
                  orientation: 'h',
                  pos: +midY.toFixed(1),
                  start: +rowLeft.toFixed(1),
                  end: +rowRight.toFixed(1),
                },
              }
            );
          }
        }
      }

      // ── 12b. Vertical stack near-misalign ──
      if (isVerticalStack) {
        // Compensate CSS negative-gutter rows (e.g. margin-left: -8px with child padding-left: 8px)
        const effItems = byTop.map((item) => {
          let effLeft = item.r.left;
          const ml = parseFloat(csOf(item.el).marginLeft);
          if (ml < -0.5) {
            for (let c = item.el.firstElementChild; c; c = c.nextElementSibling) {
              if (!isVisible(c)) continue;
              const pl = parseFloat(csOf(c).paddingLeft);
              if (pl >= Math.abs(ml) - 1.5) {
                effLeft = item.r.left - ml;
              }
              break;
            }
          }
          return { ...item, effLeft };
        });

        const lefts = effItems.map((k) => k.effLeft);
        const midXs = effItems.map((k) => k.midX);
        const rights = effItems.map((k) => k.r.right);
        const baseX = modeWithinTolerance(lefts, 1.0);
        const medMidX = medianOf(midXs);
        const medRight = medianOf(rights);

        const alignedCount = effItems.filter((k) => Math.abs(k.effLeft - baseX) <= 1.0).length;
        if (alignedCount / effItems.length >= 0.6) {
          const stackTop = Math.min(...effItems.map((k) => k.r.top));
          const stackBottom = Math.max(...effItems.map((k) => k.r.bottom));

          // 负 gutter 整宽条豁免（视觉正确的「贴边吸顶带」）：
          // 父容器用对称 padding 制造内缩，子项用等量负 margin 抵消，形成比内容区左右各宽
          // 一个 gutter 的整宽条（如 margin: -12px -8px 配父级 padding: 12px 8px）。
          // 仅当「偏移量恰等于父容器左侧 gutter」且「宽度 ≥ 父内容宽 98%」时豁免；
          // 半宽元素被负 margin 推出、或偏移量与 gutter 不等的真错位仍会被抓。
          const padLeft = parseFloat(ccs.paddingLeft) || 0;
          const padRight = parseFloat(ccs.paddingRight) || 0;
          const contentWidth = container.clientWidth - padLeft - padRight;
          const isNegativeGutterFullBleed = (item) => {
            if (contentWidth <= 0) return false;
            if (item.r.width < contentWidth * 0.98) return false;
            const ml = parseFloat(csOf(item.el).marginLeft);
            if (!(ml < -0.5)) return false;
            if (Math.abs(-ml - padLeft) > 1.0) return false;
            return Math.abs(item.effLeft - baseX + padLeft) <= 1.0;
          };

          // 对称内缩（水平居中）豁免：元素比父内容区窄、且左右间隙差 ≤1px 时，
          // 属于 `max-width + margin:0 auto` 式的居中收窄块（聊天输入区/气泡等），
          // 不是左错位。只有单侧 8px 间隙的真左偏（leftGap≠rightGap）仍会报。
          const containerRect = rectOf(container);
          const contentLeft =
            containerRect.left + (parseFloat(ccs.borderLeftWidth) || 0) + padLeft;
          const isCenteredInset = (item) => {
            if (contentWidth <= 0) return false;
            if (item.r.width >= contentWidth - 0.5) return false;
            const leftGap = item.r.left - contentLeft;
            const rightGap = contentLeft + contentWidth - item.r.right;
            return Math.abs(leftGap - rightGap) <= 1.0;
          };

          for (let k = 0; k < effItems.length; k++) {
            const item = effItems[k];
            const delta = item.effLeft - baseX;
            const absDelta = Math.abs(delta);
            if (absDelta < 1.5 || absDelta > 8) continue;
            if (isCenteredInset(item)) continue;
            if (isNegativeGutterFullBleed(item)) continue;

            // Ignore intentional center-aligned or right-aligned items (when container/self explicitly sets it)
            const alignItems = ccs.alignItems;
            const justifyItems = ccs.justifyItems;
            const alignSelf = csOf(item.el).alignSelf;
            const isCenteredV = alignItems === 'center' || justifyItems === 'center' || alignSelf === 'center';
            const isRightAlignedV =
              alignItems === 'flex-end' || alignItems === 'end' || justifyItems === 'end' ||
              alignSelf === 'flex-end' || alignSelf === 'end';
            if (isCenteredV && Math.abs(item.midX - medMidX) <= 1.5) continue;
            if (isRightAlignedV && Math.abs(item.r.right - medRight) <= 1.5) continue;

            push(
              'near-misalign',
              'warn',
              item.el,
              `vertical stack left edge off by ${delta > 0 ? '+' : ''}${delta.toFixed(1)}px from sibling axis x=${baseX.toFixed(1)}`,
              {
                guideLine: {
                  orientation: 'v',
                  pos: +baseX.toFixed(1),
                  start: +stackTop.toFixed(1),
                  end: +stackBottom.toFixed(1),
                },
              }
            );
          }
        }
      }

      // ── 13. gap-irregular (info, or warn if negative) ──
      if (!hasDividerBetween && items.length >= 4 && (isHorizontalRow || isVerticalStack)) {
        const seq = isHorizontalRow ? byLeft : byTop;
        const gaps = [];
        for (let k = 1; k < seq.length; k++) {
          const g = isHorizontalRow
            ? seq[k].r.left - seq[k - 1].r.right
            : seq[k].r.top - seq[k - 1].r.bottom;
          gaps.push({ g, prev: seq[k - 1], curr: seq[k] });
        }

        const gapVals = gaps.map((x) => x.g);
        const medGap = medianOf(gapVals);
        const consistentCount = gapVals.filter((g) => Math.abs(g - medGap) <= 1.0).length;
        const mostlyIdentical = consistentCount / gapVals.length >= 0.6;

        const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
        for (let k = 0; k < gaps.length; k++) {
          const { g, prev, curr } = gaps[k];
          if (g < -1) {
            push(
              'gap-irregular',
              'warn',
              curr.el,
              `negative sibling gap ${g.toFixed(1)}px (median=${medGap.toFixed(1)}px)`,
              { peerRect: prev.r }
            );
          } else if (mostlyIdentical && medGap >= 2) {
            // Headings intentionally sit closer to their following content block (Gestalt proximity)
            if (HEADING_TAGS.has(prev.el.tagName) && !HEADING_TAGS.has(curr.el.tagName)) continue;
            const diff = Math.abs(g - medGap);
            if (diff >= 2 && diff <= 8) {
              push(
                'gap-irregular',
                'info',
                curr.el,
                `irregular sibling gap ${g.toFixed(1)}px vs median ${medGap.toFixed(1)}px (delta=${(g - medGap > 0 ? '+' : '') + (g - medGap).toFixed(1)}px)`,
                { peerRect: prev.r }
              );
            }
          }
        }
      }
    }
  }

  // ── 14. flex-squeeze (warn) ─────────────────────────────────────────────────
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const cs = csOf(el);
    if (!cs.display.includes('flex')) continue;
    if (cs.flexDirection !== 'row' && cs.flexDirection !== 'row-reverse') continue;

    const kids = [];
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (!isVisible(c)) continue;
      const pos = csOf(c).position;
      if (pos === 'absolute' || pos === 'fixed') continue;
      kids.push(c);
    }
    if (kids.length < 2) continue;

    const er = rectOf(el);
    const scrollableX = cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay';

    if (cs.flexWrap === 'nowrap' && !scrollableX) {
      let sumW = 0;
      for (let k = 0; k < kids.length; k++) sumW += rectOf(kids[k]).width;
      if (sumW > er.width + 4) {
        push(
          'flex-squeeze',
          'warn',
          el,
          `nowrap flex row children sumW=${sumW.toFixed(0)}px > containerW=${er.width.toFixed(0)}px`
        );
      }
    }

    for (let k = 0; k < kids.length; k++) {
      const child = kids[k];
      if (isDividerEl(child) || pointerTransparent(child)) continue;
      // flex-shrink:0 的子项不可收缩：宽度小是它本来的尺寸（如 span.shrink-0 的「· 33」），不是被挤扁（R87-A1）。
      if (parseFloat(csOf(child).flexShrink) === 0) continue;
      const kt = textOf(child);
      if (/^[·•|/\\,，.。:：\-–—]+$/.test(kt)) continue;
      const isInter = isInteractive(child);
      if (kt.length < 3 && !isInter) continue;
      const kr = rectOf(child);
      if (kr.width > 0 && kr.width < 18) {
        push(
          'flex-squeeze',
          'warn',
          child,
          `flex child squeezed to width=${kr.width.toFixed(1)}px inside ${targetOf(el)}`
        );
      }
    }
  }

  // ── 15. tiny-target (warn / err) ────────────────────────────────────────────
  const PROSE_ANCESTOR_SEL = 'p, li, td, dd, blockquote, figcaption';
  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'password', 'number', 'tel']);
  // 组合控件：真正接收点击的是外层带边框/底色的控件，内层 <input> 只承担输入/搜索职责。
  // 典型例子：AntD Select 的搜索框空值时会缩到 4px；RangePicker 的两个 input 各自 90x22，
  // 但用户实际点的是外层 .ant-picker（32px 高）。不用外层量测会把大控件误报成 tiny-target。
  const COMPOSITE_CONTROL_SELECTOR =
    '.ant-select, .ant-picker, .ant-input-affix-wrapper, .ant-input-number, .ant-cascader, .ant-tree-select, .ant-time-picker';

  // WCAG 2.5.8「Target Size (Minimum)」的 Spacing 例外：未达标目标若以自身包围盒中心为圆心、
  // 24 CSS px 为直径画圆，且该圆不与其它可交互目标（或其它未达标目标各自的圆）相交，
  // 则认为目标之间留有足够间距，不再按 tiny-target 上报。
  // 只有产品侧显式声明 `data-audit-target="compact"` 的密集可视化网格（热力图格子等）走这条例外；
  // 24×24 阈值本身不放宽，真实 20×20 可见图标按钮、以及间距不足的紧凑格子仍会被抓（warn）。
  const compactHostOf = (el) => el.closest('[data-audit-target="compact"]');
  function compactSpacingPasses(target, hitRect) {
    const radius = 12;
    const cx = (hitRect.left + hitRect.right) / 2;
    const cy = (hitRect.top + hitRect.bottom) / 2;
    for (let j = 0; j < interactive.length; j++) {
      const other = interactive[j];
      if (other === target) continue;
      // 自身后代/祖先不算「相邻目标」，避免嵌套控件自己和自己相交
      if (other.contains(target) || target.contains(other)) continue;
      if (other.hasAttribute('disabled') || other.getAttribute('aria-disabled') === 'true') continue;
      if (!isVisible(other)) continue;
      const or = rectOf(other);
      if (or.width < 1 || or.height < 1) continue;
      const oMinDim = Math.min(or.width, or.height);
      if (oMinDim < 24) {
        // 两个未达标目标：比较各自 24px 圆的圆心距，<24 即相交
        const ocx = (or.left + or.right) / 2;
        const ocy = (or.top + or.bottom) / 2;
        if (Math.hypot(ocx - cx, ocy - cy) < 2 * radius - 0.5) return false;
      } else {
        // 与达标目标：24px 圆与其矩形最近点的距离 < 半径即相交
        const nx = Math.max(or.left, Math.min(cx, or.right));
        const ny = Math.max(or.top, Math.min(cy, or.bottom));
        if (Math.hypot(cx - nx, cy - ny) < radius - 0.5) return false;
      }
    }
    return true;
  }

  for (let i = 0; i < interactive.length; i++) {
    const el = interactive[i];
    const tag = el.tagName;
    const role = el.getAttribute('role');

    // Skip inline prose links inside <p>/<li>/<td>
    if (tag === 'A') {
      const cs = csOf(el);
      if (cs.display === 'inline' && el.closest(PROSE_ANCESTOR_SEL)) continue;
    }

    // Skip native checkbox/radio if wrapped by an adequately sized <label>
    if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
      const lbl = el.closest('label');
      if (lbl) {
        const lr = rectOf(lbl);
        if (Math.min(lr.width, lr.height) >= 24) continue;
      }
    }

    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;
    // Skip far-offscreen a11y skip links
    if (vr.right <= -500 || vr.left <= -1000) continue;

    const r = rectOf(el);

    // Compact toggle switches (e.g. 32x18) are intentional; only flag if < 16px tall or < 24px wide
    if (role === 'switch') {
      if (r.height < 16 || r.width < 24) {
        const minDim = Math.min(r.width, r.height);
        const sev = r.height < 16 || r.width < 20 ? 'err' : 'warn';
        push(
          'tiny-target',
          sev,
          el,
          `switch target too small: ${r.width.toFixed(1)}x${r.height.toFixed(1)}px (min=${minDim.toFixed(1)}px)`
        );
      }
      continue;
    }

    let hitRect = r;

    // 组合控件内层 input 的通用豁免：opacity:0 / visibility:hidden / width<8px
    // 且父链存在组合控件时，该 input 本身不是可点目标（AntD 用它做隐藏搜索/只读占位），
    // 直接跳过；否则 4px 的隐藏搜索框会被当成「极小可点目标」误报成 err。
    if (tag === 'INPUT') {
      const ics = csOf(el);
      const comboAncestor = el.closest(COMPOSITE_CONTROL_SELECTOR);
      const opacity = parseFloat(ics.opacity);
      if (
        comboAncestor &&
        comboAncestor !== el &&
        (opacity <= 0.01 || ics.visibility === 'hidden' || r.width < 8)
      ) {
        continue;
      }
      // 可点的外层组合控件才是量测口径
      if (comboAncestor && comboAncestor !== el && isVisible(comboAncestor)) {
        const cr = rectOf(comboAncestor);
        if (cr.width >= 1 && cr.height >= 1) {
          // 统一由下方「组合控件专项扫描」判定，避免同一控件以「内层 input」和
          // 「外层控件」两个身份重复上报。
          continue;
        }
      }
    }

    // Wrapped text-like <input>: measure enclosing bordered/filled input wrapper (up to 2 ancestors)
    if (tag === 'INPUT' && TEXT_INPUT_TYPES.has((el.type || 'text').toLowerCase())) {
      let anc = el.parentElement;
      for (let depth = 0; depth < 2 && anc && anc !== document.body && anc !== de; depth++, anc = anc.parentElement) {
        const acs = csOf(anc);
        const hasBorder =
          parseFloat(acs.borderTopWidth) >= 1 ||
          parseFloat(acs.borderBottomWidth) >= 1 ||
          parseFloat(acs.borderLeftWidth) >= 1 ||
          parseFloat(acs.borderRightWidth) >= 1;
        const hasBg = bgAlphaOf(anc) > 0.01;
        if (!hasBorder && !hasBg) continue;

        const ar = rectOf(anc);
        if (ar.height <= r.height) continue;
        if (ar.width > r.width + 140) continue;

        const visInputs = [...anc.querySelectorAll('input')].filter((n) => n.type !== 'hidden' && isVisible(n));
        if (visInputs.length > 1) continue;

        const hasWideBtn = [...anc.querySelectorAll('button, [role="button"]')].some(
          (b) => isVisible(b) && rectOf(b).width > 36
        );
        if (hasWideBtn) continue;

        hitRect = ar;
        break;
      }
    }

    // Wrapped [role="tab"]: measure immediate parent tab wrapper when it wraps a single tab
    if (role === 'tab' && el.parentElement) {
      const p = el.parentElement;
      const pr = rectOf(p);
      const visTabs = [...p.querySelectorAll('[role="tab"]')].filter(isVisible);
      if (visTabs.length === 1 && pr.height >= 24 && pr.width >= 24 && pr.width <= r.width + 48) {
        hitRect = pr;
      }
    }

    const minDim = Math.min(hitRect.width, hitRect.height);
    if (minDim < 24) {
      // 显式 compact 标记 + Spacing 例外通过 → 放行；间距不足 → 仍按 warn 上报
      const compactHost = compactHostOf(el);
      if (compactHost && compactSpacingPasses(el, hitRect)) continue;
      const isCoreControl =
        tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || role === 'tab' || role === 'button';
      const sev = compactHost ? 'warn' : minDim < 20 && isCoreControl ? 'err' : 'warn';
      const spacingNote = compactHost ? ' [data-audit-target=compact spacing failed]' : '';
      push(
        'tiny-target',
        sev,
        el,
        `interactive target too small: ${hitRect.width.toFixed(1)}x${hitRect.height.toFixed(1)}px (min=${minDim.toFixed(1)}px)${spacingNote}`,
        { rect: hitRect }
      );
    }
  }

  // ── 15b. tiny-target：组合控件本体（内层 input 被隐藏/压缩时的兜底量测）─────
  // AntD Select 的搜索 input 空值时只有 4px 宽、DatePicker 的 input 也不承载边框，
  // 只量内层 input 会漏掉「外层控件本身真的只有 20px 高」的缺陷。这里对最外层组合控件
  // 按自身 rect 量测：≥24px 视为正常（内层 input 已按外层口径放过），<24px 判 err，
  // 由产品侧调整控件尺寸，而不是用豁免掩盖。
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (!el.matches(COMPOSITE_CONTROL_SELECTOR)) continue;
    // 只量最外层组合控件，避免嵌套时重复上报
    if (el.closest(COMPOSITE_CONTROL_SELECTOR) !== el) continue;
    // 仅处理真正承载输入的组合控件；空壳/装饰容器不参与
    if (!el.querySelector('input, textarea, [role="combobox"], [role="searchbox"]')) continue;
    const cr = rectOf(el);
    if (cr.width < 1 || cr.height < 1) continue;
    const minDim = Math.min(cr.width, cr.height);
    if (minDim < 24) {
      push(
        'tiny-target',
        'err',
        el,
        `composite control too small: ${cr.width.toFixed(1)}x${cr.height.toFixed(1)}px (min=${minDim.toFixed(1)}px)`,
        { rect: cr }
      );
    }
  }

  // ── 16. tiny-text (info) ────────────────────────────────────────────────────
  const SKIP_TINY_TEXT_TAGS = new Set(['SUB', 'SUP', 'KBD']);
  const fontHistogram = {};

  for (let i = 0; i < textLeaves.length; i++) {
    const el = textLeaves[i];
    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;
    const dt = directTextOf(el);
    if (dt.length === 0) continue;

    const cs = csOf(el);
    const fs = parseFloat(cs.fontSize);
    if (fs > 0) {
      const label = `${+fs.toFixed(1)}px`;
      fontHistogram[label] = (fontHistogram[label] || 0) + 1;
    }

    if (dt.length < 2) continue;
    if (SKIP_TINY_TEXT_TAGS.has(el.tagName)) continue;
    if (el.closest('svg, sub, sup, kbd')) continue;
    if (fs > 0 && fs < 10.5) {
      push('tiny-text', 'info', el, `fontSize=${fs.toFixed(1)}px < 10.5px`, { text: dt });
    }
  }

  // ── 17. heading-scale-drift (info) ──────────────────────────────────────────
  for (const hTag of ['H1', 'H2', 'H3']) {
    const headings = all.filter((el) => {
      if (el.tagName !== hTag) return false;
      const vr = visibleRect(el);
      return vr.width >= 1 && vr.height >= 1;
    });
    if (hTag === 'H1' && headings.length > 1) {
      push(
        'heading-scale-drift',
        'info',
        headings[1],
        `multiple h1 elements detected on page (count=${headings.length})`
      );
    }
    if (headings.length >= 2) {
      const sizes = headings.map((h) => ({ el: h, fs: parseFloat(csOf(h).fontSize) })).filter((x) => x.fs > 0);
      if (sizes.length >= 2) {
        const minFs = Math.min(...sizes.map((x) => x.fs));
        const maxFs = Math.max(...sizes.map((x) => x.fs));
        if (maxFs - minFs > 1) {
          const distinct = [...new Set(sizes.map((x) => `${+x.fs.toFixed(1)}px`))];
          const offender = sizes.find((x) => Math.abs(x.fs - sizes[0].fs) > 1) || sizes[1];
          push(
            'heading-scale-drift',
            'info',
            offender.el,
            `${hTag.toLowerCase()} has inconsistent font sizes: ${distinct.join(', ')}`
          );
        }
      }
    }
  }

  // ── CSS 颜色解析（对比度 / 暗色浅底检测共用）───────────────────────────────
  // getComputedStyle 多数返回 rgb()/rgba()，但 oklch()/lab()/hsl() 等会保留颜色空间；
  // 统一用 Canvas 2D 兜底换算成 sRGB，避免解析失败导致漏检。
  const colorCache = new Map();
  let colorCanvasCtx = null;

  function parseCssColor(str) {
    if (!str || str === 'transparent') return [0, 0, 0, 0];
    const cached = colorCache.get(str);
    if (cached !== undefined) return cached;

    let res = null;
    const m = String(str).match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i);
    if (m) {
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      }
      res = [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), a];
    } else {
      const ms = String(str).match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i);
      if (ms) {
        let a = 1;
        if (ms[4] !== undefined) {
          a = ms[4].endsWith('%') ? parseFloat(ms[4]) / 100 : parseFloat(ms[4]);
        }
        res = [parseFloat(ms[1]) * 255, parseFloat(ms[2]) * 255, parseFloat(ms[3]) * 255, a];
      } else {
        // Canvas fallback for oklch(), lab(), hsl(), etc. (Tailwind v4 support)
        try {
          if (!colorCanvasCtx) {
            const canvas = document.createElement('canvas');
            canvas.width = 1;
            canvas.height = 1;
            colorCanvasCtx = canvas.getContext('2d', { willReadFrequently: true });
          }
          if (colorCanvasCtx) {
            colorCanvasCtx.clearRect(0, 0, 1, 1);
            colorCanvasCtx.fillStyle = str;
            colorCanvasCtx.fillRect(0, 0, 1, 1);
            const d = colorCanvasCtx.getImageData(0, 0, 1, 1).data;
            res = [d[0], d[1], d[2], d[3] / 255];
          }
        } catch {
          res = null;
        }
      }
    }
    colorCache.set(str, res);
    return res;
  }

  function compositeOver(fg, bg) {
    const a = Math.max(0, Math.min(1, fg[3]));
    return [
      fg[0] * a + bg[0] * (1 - a),
      fg[1] * a + bg[1] * (1 - a),
      fg[2] * a + bg[2] * (1 - a),
    ];
  }

  function relativeLuminance(rgb) {
    const lin = (v) => {
      const x = Math.max(0, Math.min(255, v)) / 255;
      return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  }

  // ── 18. low-contrast (warn, < 3.0 -> err) ───────────────────────────────────
  if (opts.checkContrast !== false) {
    function contrastRatio(fgRgb, bgRgb) {
      const l1 = relativeLuminance(fgRgb);
      const l2 = relativeLuminance(bgRgb);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    function effectiveOpacityAndDisabled(el) {
      let eff = 1;
      let p = el;
      while (p && p !== de) {
        if (p.hasAttribute('disabled') || p.getAttribute('aria-disabled') === 'true') {
          return { skip: true, eff: 0 };
        }
        const op = parseFloat(csOf(p).opacity);
        if (!Number.isNaN(op)) {
          if (op < 0.6) return { skip: true, eff: op };
          eff *= op;
          if (eff < 0.6) return { skip: true, eff };
        }
        p = p.parentElement;
      }
      return { skip: false, eff };
    }

    function resolveBackground(el) {
      const layers = [];
      let p = el;
      while (p) {
        const cs = csOf(p);
        // Skip if an ancestor before an opaque fill paints a background-image (gradient/photo)
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return null;
        const c = parseCssColor(cs.backgroundColor);
        if (c && c[3] > 0) {
          layers.push(c);
          if (c[3] >= 0.999) break;
        }
        if (p === de) break;
        p = p.parentElement;
      }
      let bg = [255, 255, 255];
      if (layers.length === 0 && csOf(de).colorScheme === 'dark') {
        bg = [18, 18, 18];
      }
      for (let i = layers.length - 1; i >= 0; i--) {
        bg = compositeOver(layers[i], bg);
      }
      return bg;
    }

    for (let i = 0; i < textLeaves.length; i++) {
      const el = textLeaves[i];
      const vr = visibleRect(el);
      if (vr.width < 1 || vr.height < 1) continue;
      const dt = directTextOf(el);
      if (dt.length < 2) continue;

      const cs = csOf(el);
      if (cs.backgroundClip === 'text' || cs.webkitBackgroundClip === 'text') continue;

      const opState = effectiveOpacityAndDisabled(el);
      if (opState.skip) continue;

      const fg = parseCssColor(cs.color);
      if (!fg || fg[3] <= 0.05) continue;

      const bg = resolveBackground(el);
      if (!bg) continue;

      const fgAlpha = fg[3] * opState.eff;
      const fgRgb = fgAlpha >= 0.999 ? [fg[0], fg[1], fg[2]] : compositeOver([fg[0], fg[1], fg[2], fgAlpha], bg);
      const ratio = contrastRatio(fgRgb, bg);

      const fpx = parseFloat(cs.fontSize) || 14;
      const fw = Number(cs.fontWeight) || (cs.fontWeight === 'bold' ? 700 : 400);
      const isLarge = fpx >= 24 || (fpx >= 18.66 && fw >= 700);
      const threshold = isLarge ? 3.0 : 4.5;

      if (ratio < threshold - 0.05) {
        const sev = ratio < 3.0 ? 'err' : 'warn';
        const opSuffix = opState.eff < 0.99 ? `, opacity=${opState.eff.toFixed(2)}` : '';
        push(
          'low-contrast',
          sev,
          el,
          `contrast=${ratio.toFixed(2)} < ${threshold} (${fpx.toFixed(0)}px/${fw}, fg=${cs.color}, bg=rgb(${bg.map((n) => Math.round(n)).join(',')})${opSuffix})`,
          { text: dt }
        );
      }
    }
  }

  // ── 19. sticky-column-crowding (err) ────────────────────────────────────────
  function findScrollableXContainer(el) {
    let p = el.parentElement;
    while (p && p !== de) {
      const cs = csOf(p);
      if (
        (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay') &&
        p.scrollWidth > p.clientWidth + 2
      ) {
        return p;
      }
      p = p.parentElement;
    }
    return null;
  }

  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (el.tagName !== 'TH' && el.tagName !== 'TD') continue;
    if (csOf(el).position !== 'sticky') continue;

    const vr = visibleRect(el);
    if (vr.width < 1 || vr.height < 1) continue;

    const container = findScrollableXContainer(el);
    if (!container || container.clientWidth <= 0) continue;

    const r = rectOf(el);
    const ratio = r.width / container.clientWidth;
    if (ratio > 0.55 && r.width >= 120) {
      const tbl = el.closest('table') || container;
      const colKey = typeof el.cellIndex === 'number' && el.cellIndex >= 0 ? el.cellIndex : Math.round(r.left);
      const pct = Math.round(ratio * 100);
      push(
        'sticky-column-crowding',
        'err',
        el,
        `sticky column consumes ${pct}% of table width (${Math.round(r.width)}px / ${container.clientWidth}px)`,
        {
          peerRect: rectOf(container),
          dedupKey: `sticky-column-crowding|${elemId(tbl)}|${colKey}`,
        }
      );
    }
  }

  // ── 20. attached-badge-drift (warn) ─────────────────────────────────────────
  if (opts.checkAlignment !== false) {
    const BADGE_HOST_SEL = 'button, a[href], [role="button"], [role="tab"]';
    const NON_BADGE_HOST_ROLES = new Set(['switch', 'checkbox', 'radio', 'slider']);

    function isBadgeHostControl(el) {
      if (!el || !el.tagName) return false;
      const role = el.getAttribute('role');
      if (role && NON_BADGE_HOST_ROLES.has(role)) return false;
      const t = el.tagName;
      if (t === 'BUTTON') return true;
      if (t === 'A' && el.hasAttribute('href')) return true;
      return role === 'button' || role === 'tab';
    }

    function findAttachedBadgeControl(badgeEl, br) {
      // Topology 1: badge is a descendant of an interactive control within 3 DOM hops
      let p = badgeEl.parentElement;
      for (let hop = 1; hop <= 3 && p && p !== document.body && p !== de; hop++, p = p.parentElement) {
        if (isBadgeHostControl(p) && isVisible(p)) return p;
      }
      // Topology 2: badge's parent or grandparent tightly wraps a single interactive control
      p = badgeEl.parentElement;
      for (let hop = 1; hop <= 2 && p && p !== document.body && p !== de; hop++, p = p.parentElement) {
        const controls = [...p.querySelectorAll(BADGE_HOST_SEL)].filter(
          (c) => !badgeEl.contains(c) && isBadgeHostControl(c) && isVisible(c)
        );
        if (controls.length !== 1) continue;
        const ctrl = controls[0];
        const cr = rectOf(ctrl);
        const pr = rectOf(p);
        // Wrapper must tightly enclose the single control and badge must sit on/near the control
        if (pr.width > cr.width + 48 || pr.height > cr.height + 48) continue;
        if (
          br.left <= cr.right + 16 &&
          br.right >= cr.left - 16 &&
          br.top <= cr.bottom + 16 &&
          br.bottom >= cr.top - 16
        ) {
          return ctrl;
        }
      }
      return null;
    }

    function nonBadgeVisibleText(ctrl, badgeEl) {
      let out = '';
      const tw = document.createTreeWalker(ctrl, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = tw.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const parent = node.parentElement;
        if (!parent || !isVisible(parent)) continue;
        if (badgeEl.contains(parent) || parent.closest('svg')) continue;
        out += node.nodeValue;
      }
      return out.replace(/\s+/g, ' ').trim();
    }

    const fmtSigned = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}`;

    // 1. Collect candidate small absolute badges attached to controls
    const rawBadges = [];
    const rawBadgeSet = new Set();
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (csOf(el).position !== 'absolute') continue;
      if (overlayOf(el) !== null) continue;
      if (isInteractive(el)) continue;

      const vr = visibleRect(el);
      if (vr.width < 1 || vr.height < 1) continue;
      const r = rectOf(el);
      if (r.width < 4 || r.width > 48 || r.height < 4 || r.height > 28) continue;

      const cs = csOf(el);
      const hasBg = bgAlphaOf(el) > 0.05;
      const hasBorder = parseFloat(cs.borderTopWidth) >= 1 || parseFloat(cs.borderLeftWidth) >= 1;
      if (!hasBg && !hasBorder) continue;

      if (textOf(el).length > 8) continue;
      if (el.querySelector(BADGE_HOST_SEL)) continue;

      const control = findAttachedBadgeControl(el, r);
      if (!control) continue;

      const cr = rectOf(control);
      // Skip full-control overlays/ripples/highlights
      if (r.width >= cr.width * 0.85 && r.height >= cr.height * 0.85) continue;

      rawBadges.push({ el, r, control, cr });
      rawBadgeSet.add(el);
    }

    // Deduplicate nested absolute elements inside an outer badge
    const badges = [];
    for (let i = 0; i < rawBadges.length; i++) {
      const cand = rawBadges[i];
      let nested = false;
      let p = cand.el.parentElement;
      for (let hop = 0; hop < 3 && p; hop++, p = p.parentElement) {
        if (rawBadgeSet.has(p)) {
          nested = true;
          break;
        }
      }
      if (nested) continue;

      // Primary SVG icon inside control (single visible svg 10..32px)
      const svgs = [...cand.control.querySelectorAll('svg')].filter((s) => {
        if (cand.el.contains(s) || !isVisible(s)) return false;
        const sr = rectOf(s);
        return sr.width >= 10 && sr.width <= 32 && sr.height >= 10 && sr.height <= 32;
      });
      const icon = svgs.length === 1 ? svgs[0] : null;
      const ir = icon ? rectOf(icon) : null;
      const cx = cand.r.left + cand.r.width / 2;
      const cy = cand.r.top + cand.r.height / 2;
      const dx = ir ? cx - ir.right : null;
      const dy = ir ? cy - ir.top : null;
      const isIconOnly = Boolean(icon) && nonBadgeVisibleText(cand.control, cand.el).length === 0;

      badges.push({
        el: cand.el,
        r: cand.r,
        rMidY: (cand.r.top + cand.r.bottom) / 2,
        control: cand.control,
        cr: cand.cr,
        crMidX: (cand.cr.left + cand.cr.right) / 2,
        crMidY: (cand.cr.top + cand.cr.bottom) / 2,
        layer: layerOf(cand.control),
        icon,
        ir,
        dx,
        dy,
        iconDist: ir ? Math.hypot(dx, dy) : Infinity,
        isIconOnly,
      });
    }

    // 2. Invariant A: Peer badge horizontal-row alignment
    const reportedBadges = new Set();
    const visited = new Array(badges.length).fill(false);

    function arePeerBadges(a, b) {
      if (a.control === b.control) return false;
      if (a.layer !== b.layer) return false;
      if (Math.abs(a.crMidY - b.crMidY) > 4) return false;
      if (Math.abs(a.cr.height - b.cr.height) > 4) return false;
      if (Math.abs(a.crMidX - b.crMidX) > 360) return false;
      if (Math.abs(a.r.height - b.r.height) > 6) return false;
      return true;
    }

    for (let i = 0; i < badges.length; i++) {
      if (visited[i]) continue;
      // Connected component of horizontal peer badges
      const group = [];
      const queue = [i];
      visited[i] = true;
      while (queue.length > 0) {
        const idx = queue.shift();
        group.push(badges[idx]);
        for (let j = 0; j < badges.length; j++) {
          if (!visited[j] && arePeerBadges(badges[idx], badges[j])) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }
      if (group.length < 2) continue;

      // Choose reference peer: for n===2 pick the one closer to its icon corner; for n>=3 pick closest to median top
      let peer;
      if (group.length === 2) {
        const [a, b] = group;
        if (a.icon && b.icon) {
          peer = a.iconDist <= b.iconDist ? a : b;
        } else if (a.icon && !b.icon) {
          peer = a;
        } else if (b.icon && !a.icon) {
          peer = b;
        } else {
          peer = a;
        }
      } else {
        const refY = medianOf(group.map((g) => g.r.top));
        peer = group[0];
        let bestScore = Math.abs(peer.r.top - refY);
        for (let k = 1; k < group.length; k++) {
          const score = Math.abs(group[k].r.top - refY);
          if (score < bestScore - 0.1 || (Math.abs(score - bestScore) <= 0.1 && group[k].iconDist < peer.iconDist)) {
            bestScore = score;
            peer = group[k];
          }
        }
      }

      const spanStart = Math.min(...group.map((g) => g.r.left));
      const spanEnd = Math.max(...group.map((g) => g.r.right));

      for (let k = 0; k < group.length; k++) {
        const b = group[k];
        if (b === peer) continue;
        const dyPeer = b.r.top - peer.r.top;
        const topDrifted = Math.abs(dyPeer) >= 2.5;
        const canCompareIcon = Boolean(b.icon && peer.icon && b.isIconOnly === peer.isIconOnly);
        const iconDrifted =
          canCompareIcon &&
          (Math.abs(b.dx - peer.dx) >= 3.5 || Math.abs(b.dy - peer.dy) >= 3.5);

        if (topDrifted || iconDrifted) {
          reportedBadges.add(b.el);
          const relPart = canCompareIcon
            ? `; relToIcon=(${fmtSigned(b.dx)},${fmtSigned(b.dy)}) vs (${fmtSigned(peer.dx)},${fmtSigned(peer.dy)})`
            : '';
          push(
            'attached-badge-drift',
            'warn',
            b.el,
            `top=${b.r.top.toFixed(1)} vs peer ${peer.r.top.toFixed(1)} (Δy=${fmtSigned(dyPeer)}px)${relPart}`,
            {
              peerRect: peer.r,
              guideLine: {
                orientation: 'h',
                pos: +peer.rMidY.toFixed(1),
                start: +spanStart.toFixed(1),
                end: +spanEnd.toFixed(1),
              },
            }
          );
        }
      }
    }

    // 3. Invariant B: Detached icon badge (even for an isolated icon-only button)
    for (let i = 0; i < badges.length; i++) {
      const b = badges[i];
      if (reportedBadges.has(b.el)) continue;
      if (!b.isIconOnly || !b.icon || !b.ir) continue;
      if (b.dx > 7 || b.dy < -7) {
        reportedBadges.add(b.el);
        push(
          'attached-badge-drift',
          'warn',
          b.el,
          `badge detached from icon corner: relToIcon=(${fmtSigned(b.dx)},${fmtSigned(b.dy)})px`,
          { peerRect: b.ir }
        );
      }
    }
  }

  // ── 21. dark-mode-light-leak (warn) ─────────────────────────────────────────
  // 抓什么：暗色主题下仍然铺着「高亮度 + 不透明」浅色底的块。深色页面里出现整块白底
  // （常见于把浅色 surface 变量写死、或漏了 dark 主题覆盖）会刺眼并打断视觉层级。
  // 防误报：
  //  1. 只在暗色模式运行：优先用 runner 传入的 opts.mode；缺省时看
  //     html[data-theme=dark] / color-scheme:dark；opts.mode==='light' 时强制不跑。
  //  2. 跳过祖先链显式声明 color-scheme:light 的隔离区（有意反色/打印/预览面板），
  //     以及 [data-theme="light"] 这类显式反色标记。
  //  3. 跳过弹层遮罩（.ant-modal-root 等）与背景图/渐变容器（颜色不可靠）。
  //  4. 跳过装饰块：无可见文本且无可交互后代（等价于 ::before/::after 装饰、纯色块），
  //     并要求尺寸至少 48×24，避开开关滑块、徽标点、复选框等天然浅色小控件。
  //  5. 祖先已有同色不透明浅底并完全覆盖本元素时只报最外层，避免父子重复计数。
  const themeIsDark =
    opts.mode === 'dark' ||
    (opts.mode !== 'light' &&
      (de.getAttribute('data-theme') === 'dark' ||
        csOf(de).colorScheme === 'dark' ||
        (typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-color-scheme: dark)').matches)));

  if (themeIsDark) {
    const LEAK_LUMINANCE_MIN = 0.55;
    const LEAK_SKIP_SELECTOR =
      '.ant-modal-root, .ant-modal-mask, .ant-modal-wrap, .ant-drawer-mask, ' +
      '[data-theme="light"], [data-color-scheme="light"]';
    const lumCache = new Map();
    const luminanceOf = (rgba) => {
      const key = `${Math.round(rgba[0])},${Math.round(rgba[1])},${Math.round(rgba[2])}`;
      let lum = lumCache.get(key);
      if (lum === undefined) {
        lum = relativeLuminance(rgba);
        lumCache.set(key, lum);
      }
      return lum;
    };
    const isOpaqueLight = (rgba) =>
      Boolean(rgba) && rgba[3] >= 0.95 && luminanceOf(rgba) >= LEAK_LUMINANCE_MIN;

    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el === de || el === document.body) continue;
      if (el.closest(LEAK_SKIP_SELECTOR)) continue;
      const cs = csOf(el);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') continue;
      const bg = parseCssColor(cs.backgroundColor);
      if (!isOpaqueLight(bg)) continue;

      // 祖先链显式 color-scheme:light 的隔离区
      let isolated = false;
      let anc = el;
      while (anc && anc !== de) {
        if (csOf(anc).colorScheme === 'light') {
          isolated = true;
          break;
        }
        anc = anc.parentElement;
      }
      if (isolated) continue;

      const r = rectOf(el);
      if (r.width < 48 || r.height < 24) continue;

      // 有意反色：可交互控件（主按钮/强调按钮）在暗色主题里常用浅色 accent + 深色字，
      // 这是设计上的反转前景，不是「浅色主题漏进来」的 surface；容器内部的浅色子节点
      // 也一并跳过，避免同一个 accent 按钮被拆成多条。
      if (
        isInteractive(el) ||
        el.closest('button, a[href], [role="button"], [role="tab"], input, select, textarea')
      ) {
        continue;
      }

      // 装饰块（::before/::after 等价物）跳过：没有可见文本、也没有可交互后代
      const hasText = textOf(el).length >= 2;
      const hasInteractive = Boolean(
        el.querySelector('button, a[href], input, select, textarea, [role="button"], [tabindex]')
      );
      if (!hasText && !hasInteractive) continue;

      // 父级已有同色不透明浅底并完全覆盖本元素 → 只报最外层
      let coveredByParent = false;
      let p = el.parentElement;
      for (let depth = 0; p && p !== de && depth < 4; depth++, p = p.parentElement) {
        const pcs = csOf(p);
        if (pcs.backgroundImage && pcs.backgroundImage !== 'none') continue;
        if (!isOpaqueLight(parseCssColor(pcs.backgroundColor))) continue;
        const pr = rectOf(p);
        if (
          pr.left <= r.left + 1 &&
          pr.top <= r.top + 1 &&
          pr.right >= r.right - 1 &&
          pr.bottom >= r.bottom - 1
        ) {
          coveredByParent = true;
          break;
        }
      }
      if (coveredByParent) continue;

      push(
        'dark-mode-light-leak',
        'warn',
        el,
        `opaque light surface in dark mode: bg=${cs.backgroundColor}, ` +
          `luminance=${luminanceOf(bg).toFixed(2)}, ${r.width.toFixed(0)}x${r.height.toFixed(0)}px`
      );
    }
  }

  // ── 22. media-broken (err) / media-distorted (warn) ─────────────────────────
  // 抓什么：
  //  - <img> 加载失败：complete===true 且 naturalWidth===0（无 src 的占位图不算）；
  //  - <img> 拉伸失真：渲染盒宽高比 vs naturalWidth/naturalHeight 偏差 >5%，
  //    只对 object-fit:fill（默认）生效——cover/contain/none/scale-down 都是有意改变盒子比例；
  //  - <svg> 压扁：viewBox 宽高比 vs 渲染盒宽高比偏差 >5%。
  // 防误报：跳过隐藏元素、无 src 占位图、<1px 装饰/裁切元素、无 viewBox 的 svg、嵌套 svg。
  const MEDIA_RATIO_TOLERANCE = 0.05;
  const imgEls = scope.querySelectorAll('img');
  for (let i = 0; i < imgEls.length; i++) {
    const img = imgEls[i];
    if (isHiddenInTree(img)) continue;
    const ir = rectOf(img);
    if (ir.width < 1 || ir.height < 1) continue;
    const hasSource = Boolean(img.currentSrc || img.getAttribute('src') || img.getAttribute('srcset'));
    if (!hasSource) continue;
    if (img.complete === true && img.naturalWidth === 0) {
      push(
        'media-broken',
        'err',
        img,
        `image failed to load: src=${(img.currentSrc || img.getAttribute('src') || '').slice(0, 120)}`
      );
      continue;
    }
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      const objectFit = csOf(img).objectFit || 'fill';
      if (objectFit === 'fill') {
        const naturalRatio = img.naturalWidth / img.naturalHeight;
        const renderedRatio = ir.width / ir.height;
        const deviation = Math.abs(renderedRatio - naturalRatio) / naturalRatio;
        if (deviation > MEDIA_RATIO_TOLERANCE) {
          push(
            'media-distorted',
            'warn',
            img,
            `image aspect distorted: rendered ${ir.width.toFixed(0)}x${ir.height.toFixed(0)} ` +
              `(${renderedRatio.toFixed(2)}) vs natural ${img.naturalWidth}x${img.naturalHeight} ` +
              `(${naturalRatio.toFixed(2)}), Δ=${(deviation * 100).toFixed(1)}%`
          );
        }
      }
    }
  }

  const svgRoots = scope.querySelectorAll('svg');
  for (let i = 0; i < svgRoots.length; i++) {
    const svg = svgRoots[i];
    if (svg.ownerSVGElement) continue; // 只看最外层 <svg>
    if (isHiddenInTree(svg)) continue;
    const sr = rectOf(svg);
    if (sr.width < 2 || sr.height < 2) continue;
    let vbWidth = 0;
    let vbHeight = 0;
    try {
      if (svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width > 0 && svg.viewBox.baseVal.height > 0) {
        vbWidth = svg.viewBox.baseVal.width;
        vbHeight = svg.viewBox.baseVal.height;
      }
    } catch {
      /* ignore */
    }
    if (!vbWidth || !vbHeight) {
      const raw = svg.getAttribute('viewBox');
      if (raw) {
        const parts = raw.trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
          vbWidth = parts[2];
          vbHeight = parts[3];
        }
      }
    }
    if (!vbWidth || !vbHeight) continue;
    const vbRatio = vbWidth / vbHeight;
    const renderedRatio = sr.width / sr.height;
    const deviation = Math.abs(renderedRatio - vbRatio) / vbRatio;
    if (deviation > MEDIA_RATIO_TOLERANCE) {
      push(
        'media-distorted',
        'warn',
        svg,
        `svg squashed: viewBox ${vbWidth}x${vbHeight} (${vbRatio.toFixed(2)}) vs rendered ` +
          `${sr.width.toFixed(0)}x${sr.height.toFixed(0)} (${renderedRatio.toFixed(2)}), Δ=${(deviation * 100).toFixed(1)}%`
      );
    }
  }

  // ── 23. sticky-collision (warn；仅 opts.scrollSweep===true 启用) ─────────────
  // 抓什么：滚动到 50% / 100% 后，position:sticky/fixed 的顶栏/表头与正文文字矩形相交，
  // 且该顶栏自身背景半透明（bg alpha < 0.95 且无 backdrop-filter/背景图），正文会从
  // 顶栏里透出来甚至互相压字。
  // 防误报：
  //  - 默认关闭（scrollSweep:false），默认扫描不滚动、耗时不变；只有显式要求才扫。
  //  - 只检查带 top 偏移的 sticky/fixed「顶栏/表头」：排除左侧吸顶列、整屏遮罩、弹层、
  //    以及高度超过半屏的 fixed 浮层。
  //  - 顶栏背景不透明（alpha>=0.95）或声明了 backdrop-filter / 背景图 → 正常遮挡，不报；
  //  - 文字取 Range.getClientRects() 的真实行矩形，且排除顶栏自身后代文字；
  //  - 扫描前保存所有滚动位置，结束在 finally 里恢复，不影响后续截图/叠层。
  if (opts.scrollSweep === true) {
    const STICKY_SKIP_SELECTOR =
      '.ant-modal-root, .ant-modal-wrap, .ant-modal-mask, .ant-drawer-mask, .ant-drawer-content-wrapper, ' +
      '.ant-popover, .ant-dropdown, .ant-select-dropdown, .ant-tooltip, .ant-picker-dropdown';
    const chromeCandidates = [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.closest(STICKY_SKIP_SELECTOR)) continue;
      if (overlayOf(el)) continue; // 弹层/抽屉内的吸顶条不是页面顶栏
      const cs = csOf(el);
      if (cs.position !== 'sticky' && cs.position !== 'fixed') continue;
      // 顶栏/表头才带 top 偏移；左侧吸顶列（top:auto）跳过
      if (cs.position === 'sticky' && Number.isNaN(parseFloat(cs.top))) continue;
      const r = rectOf(el);
      if (r.width < 64 || r.height < 16 || r.height > winH * 0.5) continue;
      chromeCandidates.push(el);
    }

    if (chromeCandidates.length > 0) {
      const docScroller = document.scrollingElement || de;
      const scrollRoots = [docScroller];
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        const cs = csOf(el);
        if (!(cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay')) continue;
        if (el.clientHeight < 80 || el.scrollHeight <= el.clientHeight + 8) continue;
        if (scrollRoots.indexOf(el) < 0) scrollRoots.push(el);
      }
      const savedScroll = scrollRoots.map((root) =>
        root === docScroller ? (window.scrollY || docScroller.scrollTop || 0) : root.scrollTop
      );
      // 只扫含 sticky/fixed 候选的内部滚动容器（固定顶栏由文档滚动覆盖），
      // 避免对页面里每个可滚动代码块/面板都做一次 50%/100% 往返。
      const rootHasChrome = (root) => {
        for (let i = 0; i < chromeCandidates.length; i++) {
          if (root.contains(chromeCandidates[i])) return true;
        }
        return false;
      };

      const rangeC = document.createRange();
      const paintOfChrome = (el) => {
        let bgLayer = null;
        let backdrop = false;
        let image = false;
        let p = el;
        while (p && p !== de) {
          const pcs = csOf(p);
          // 只把顶栏自身及其 sticky/fixed 祖先算作同一块 chrome 背景；
          // 静态父级的底色会随页面滚走，不能替吸顶条遮挡正文。
          if (p !== el && pcs.position !== 'sticky' && pcs.position !== 'fixed') break;
          if (pcs.backdropFilter && pcs.backdropFilter !== 'none') backdrop = true;
          if (pcs.backgroundImage && pcs.backgroundImage !== 'none') image = true;
          const c = parseCssColor(pcs.backgroundColor);
          if (c && c[3] > 0) {
            bgLayer = c;
            break;
          }
          p = p.parentElement;
        }
        let opacity = 1;
        for (let q = el; q && q !== de; q = q.parentElement) {
          const o = parseFloat(csOf(q).opacity);
          if (!Number.isNaN(o)) opacity *= o;
        }
        return {
          alpha: (bgLayer ? bgLayer[3] : 0) * opacity,
          backdrop,
          image,
        };
      };

      const overlappingLines = (chrome, chromeRect) => {
        const lines = [];
        for (let i = 0; i < textNodeEntries.length; i++) {
          const entry = textNodeEntries[i];
          const tel = entry.el;
          if (tel === chrome || chrome.contains(tel) || tel.contains(chrome)) continue;
          const tr = tel.getBoundingClientRect();
          if (tr.width < 1 || tr.height < 1) continue;
          if (tr.right < chromeRect.left + 1 || tr.left > chromeRect.right - 1) continue;
          if (tr.bottom < chromeRect.top + 1 || tr.top > chromeRect.bottom - 1) continue;
          try {
            const raw = entry.node.nodeValue || '';
            const start = raw.search(/\S/);
            if (start < 0) continue;
            let end = raw.length;
            while (end > start && /\s/.test(raw[end - 1])) end--;
            rangeC.setStart(entry.node, start);
            rangeC.setEnd(entry.node, end);
          } catch {
            continue;
          }
          const rects = rangeC.getClientRects();
          for (let k = 0; k < rects.length; k++) {
            const lr = rects[k];
            const ovX = Math.min(lr.right, chromeRect.right) - Math.max(lr.left, chromeRect.left);
            const ovY = Math.min(lr.bottom, chromeRect.bottom) - Math.max(lr.top, chromeRect.top);
            if (ovX > 2 && ovY > 2 && ovX * ovY >= 24) {
              lines.push({
                left: lr.left,
                top: lr.top,
                right: lr.right,
                bottom: lr.bottom,
                width: lr.width,
                height: lr.height,
              });
              break;
            }
          }
        }
        return lines;
      };

      // 表头常见「外层 thead 透明、内层 th 各自铺不透明底色」：只要顶栏区域被不透明
      // 子元素覆盖 ≥90%，正文就不会从顶栏里透出，按正常遮挡放行。用子元素矩形与顶栏
      // 矩形的交叠面积累计（允许少量重叠高估——宁可少报，也不要误报正常表头）。
      const opaqueDescendantCoverage = (chrome, chromeRect) => {
        const area = Math.max(1, chromeRect.width * chromeRect.height);
        let covered = 0;
        const nodes = chrome.querySelectorAll('*');
        const limit = Math.min(nodes.length, 160);
        for (let i = 0; i < limit; i++) {
          const d = nodes[i];
          const dcs = csOf(d);
          if (dcs.backgroundImage && dcs.backgroundImage !== 'none') continue;
          const dbg = parseCssColor(dcs.backgroundColor);
          if (!dbg || dbg[3] < 0.95) continue;
          const dr = d.getBoundingClientRect();
          const ovX = Math.min(dr.right, chromeRect.right) - Math.max(dr.left, chromeRect.left);
          const ovY = Math.min(dr.bottom, chromeRect.bottom) - Math.max(dr.top, chromeRect.top);
          if (ovX > 0 && ovY > 0) covered += ovX * ovY;
          if (covered >= area * 0.9) return 1;
        }
        return covered / area;
      };

      const evaluateSweep = (pct) => {
        for (let i = 0; i < chromeCandidates.length; i++) {
          const chrome = chromeCandidates[i];
          if ((byKind['sticky-collision'] || 0) >= opts.maxPerKind) return;
          const cr = chrome.getBoundingClientRect();
          if (cr.width < 2 || cr.height < 2) continue;
          if (cr.bottom <= 0 || cr.top >= winH || cr.right <= 0 || cr.left >= winW) continue;
          const paint = paintOfChrome(chrome);
          if (paint.alpha >= 0.95 || paint.backdrop || paint.image) continue;
          if (opaqueDescendantCoverage(chrome, cr) >= 0.9) continue;
          const lines = overlappingLines(chrome, cr);
          if (lines.length === 0) continue;
          push(
            'sticky-collision',
            'warn',
            chrome,
            `sticky/fixed chrome overlaps ${lines.length} body text node(s) while translucent ` +
              `(bg alpha=${paint.alpha.toFixed(2)}, backdrop-filter=${paint.backdrop ? 'yes' : 'no'}) ` +
              `@scroll=${Math.round(pct * 100)}%`,
            {
              rect: cr,
              peerRect: lines[0],
              dedupKey: `sticky-collision|${elemId(chrome)}`,
            }
          );
        }
      };

      try {
        for (let ri = 0; ri < scrollRoots.length; ri++) {
          const root = scrollRoots[ri];
          if (root !== docScroller && !rootHasChrome(root)) continue;
          const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
          if (maxScroll <= 8) {
            if (root !== docScroller) root.scrollTop = savedScroll[ri];
            continue;
          }
          if (root !== docScroller) {
            const rr = root.getBoundingClientRect();
            if (rr.bottom < 0 || rr.top > winH) root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
          for (let pi = 0; pi < 2; pi++) {
            const pct = pi === 0 ? 0.5 : 1;
            const y = Math.round(maxScroll * pct);
            if (root === docScroller) window.scrollTo(0, y);
            else root.scrollTop = y;
            evaluateSweep(pct);
          }
          if (root === docScroller) window.scrollTo(0, savedScroll[ri]);
          else root.scrollTop = savedScroll[ri];
          // 内部滚动容器的 scrollIntoView 可能移动过文档，一并复位
          if (root !== docScroller && scrollRoots[0] === docScroller) window.scrollTo(0, savedScroll[0]);
        }
      } finally {
        for (let ri = 0; ri < scrollRoots.length; ri++) {
          const root = scrollRoots[ri];
          if (root === docScroller) window.scrollTo(0, savedScroll[ri]);
          else root.scrollTop = savedScroll[ri];
        }
      }
    }
  }

  // ── 24. drag-region-hit (err) ───────────────────────────────────────────────
  // 抓什么：可交互元素落在 -webkit-app-region:drag 拖拽区里且没有 no-drag 兜底。
  // 拖拽区会吞掉鼠标事件（点击变成拖拽窗口），按钮/链接/输入框点不动，是真实的死区。
  // 判定口径：从每个可交互元素向上找**最近的一次显式 app-region 声明**——
  //   no-drag → 放行（CSS 通常已给 button/a/input/[role=button] 批量设 no-drag）；
  //   drag    → 报 err（说明这个控件被拖拽区吞掉）。
  // 防误报：只看可交互元素、跳过 disabled/aria-disabled、每个元素最多一条；
  // Chromium 里属性名同时支持 cs.webkitAppRegion 与 getPropertyValue('-webkit-app-region')，
  // 取到非空即用（后者作为旧内核/属性别名兜底）。
  const appRegionOf = (el) => {
    const cs = csOf(el);
    const direct = cs.webkitAppRegion;
    if (typeof direct === 'string' && direct !== '') return direct;
    if (typeof cs.getPropertyValue === 'function') return cs.getPropertyValue('-webkit-app-region') || '';
    return '';
  };
  for (let i = 0; i < interactive.length; i++) {
    const el = interactive[i];
    if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
    let p = el;
    let region = '';
    while (p && p !== de) {
      const r = appRegionOf(p);
      if (r === 'drag' || r === 'no-drag') {
        region = r;
        break;
      }
      p = p.parentElement;
    }
    if (region !== 'drag') continue;
    push(
      'drag-region-hit',
      'err',
      el,
      `interactive target inside -webkit-app-region:drag dead zone ` +
        `(nearest drag declaration on ${targetOf(p)})`
    );
  }

  // ── Edge alignment grid summary ─────────────────────────────────────────────
  const leftEdgeCounts = {};
  for (let i = 0; i < painted.length; i++) {
    const el = painted[i];
    const vr = visibleRect(el);
    if (vr.width < 4 || vr.height < 4) continue;
    const x = Math.round(rectOf(el).left);
    leftEdgeCounts[x] = (leftEdgeCounts[x] || 0) + 1;
  }
  const topLeftEdges = Object.entries(leftEdgeCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([x, count]) => ({ x: Number(x), count }));
  const offGridLeftEdges = topLeftEdges.filter((e) => Math.abs(e.x) % 4 !== 0).length;

  let errCount = 0;
  let warnCount = 0;
  let infoCount = 0;
  for (let i = 0; i < issues.length; i++) {
    if (issues[i].sev === 'err') errCount++;
    else if (issues[i].sev === 'warn') warnCount++;
    else infoCount++;
  }

  return {
    viewport: { width: winW, height: winH, dpr },
    doc: {
      scrollWidth: de.scrollWidth,
      clientWidth: de.clientWidth,
      scrollHeight: de.scrollHeight,
      clientHeight: de.clientHeight,
    },
    main: mainInfo,
    counts: {
      total: rawAll.length,
      visible: all.length,
      textNodes: textNodeEntries.length,
      interactive: interactive.length,
    },
    summary: {
      err: errCount,
      warn: warnCount,
      info: infoCount,
      byKind,
      distinctFontSizes: Object.keys(fontHistogram).length,
      fontHistogram,
      offGridLeftEdges,
      topLeftEdges,
    },
    issues,
  };
}

/**
 * Render visual bounding boxes, peer boxes, alignment guides, optional 8px grid,
 * and summary legend pill over the live page.
 *
 * Self-contained for `page.evaluate(renderDiagnosticOverlay, { report, showGrid, showInfo, fullPage })`.
 *
 * @param {object} payload
 * @param {object} payload.report
 * @param {boolean} [payload.showGrid=false]
 * @param {boolean} [payload.showInfo=false]
 * @param {boolean} [payload.fullPage=false]
 */
export function renderDiagnosticOverlay(payload) {
  const OVERLAY_ID = '__acf_ui_audit_overlay';
  const existing = document.getElementById(OVERLAY_ID);
  if (existing) existing.remove();

  const { report, showGrid = false, showInfo = false, fullPage = false } = payload || {};
  const issues = Array.isArray(report && report.issues) ? report.issues : [];
  const summary = (report && report.summary) || { err: 0, warn: 0, info: 0 };

  const de = document.documentElement;
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const ox = fullPage ? (window.scrollX || 0) : 0;
  const oy = fullPage ? (window.scrollY || 0) : 0;

  const root = document.createElement('div');
  root.id = OVERLAY_ID;
  root.setAttribute('data-audit-mode', fullPage ? 'full-page' : 'viewport');
  if (fullPage) {
    const docW = Math.max(de ? de.scrollWidth : 0, winW);
    const docH = Math.max(de ? de.scrollHeight : 0, winH);
    root.style.cssText =
      `position:absolute;left:0;top:0;width:${docW}px;height:${docH}px;` +
      'z-index:2147483640;pointer-events:none;overflow:hidden;' +
      'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;';
  } else {
    root.style.cssText =
      'position:fixed;inset:0;z-index:2147483640;pointer-events:none;overflow:hidden;' +
      'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;';
  }

  if (showGrid) {
    const grid = document.createElement('div');
    grid.setAttribute('data-audit-grid', 'true');
    grid.style.cssText =
      'position:absolute;inset:0;' +
      'background-image:linear-gradient(to right, rgba(59,130,246,0.08) 1px, transparent 1px),' +
      'linear-gradient(to bottom, rgba(59,130,246,0.08) 1px, transparent 1px);' +
      'background-size:8px 8px;';
    root.appendChild(grid);
  }

  const palette = {
    err: { border: '#ef4444', fill: 'rgba(239,68,68,0.10)', badge: '#ef4444' },
    warn: { border: '#f59e0b', fill: 'rgba(245,158,11,0.10)', badge: '#f59e0b' },
    info: { border: '#3b82f6', fill: 'rgba(59,130,246,0.08)', badge: '#3b82f6' },
  };

  let renderedBoxes = 0;
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i];
    if (!issue) continue;
    if (issue.sev === 'info' && !showInfo) continue;

    const colors = palette[issue.sev] || palette.info;

    if (issue.guideLine) {
      const gl = issue.guideLine;
      const line = document.createElement('div');
      line.setAttribute('data-audit-guide', String(issue.id));
      if (gl.orientation === 'h') {
        const len = Math.max(1, (gl.end || 0) - (gl.start || 0));
        line.style.cssText =
          `position:absolute;left:${(gl.start || 0) + ox}px;top:${(gl.pos || 0) + oy}px;width:${len}px;height:0;` +
          'border-top:1px dashed #06b6d4;';
      } else {
        const len = Math.max(1, (gl.end || 0) - (gl.start || 0));
        line.style.cssText =
          `position:absolute;left:${(gl.pos || 0) + ox}px;top:${(gl.start || 0) + oy}px;width:0;height:${len}px;` +
          'border-left:1px dashed #06b6d4;';
      }
      root.appendChild(line);
    }

    if (issue.peerRect) {
      const pr = issue.peerRect;
      const peer = document.createElement('div');
      peer.setAttribute('data-audit-peer', String(issue.id));
      peer.style.cssText =
        `position:absolute;left:${pr.x + ox}px;top:${pr.y + oy}px;` +
        `width:${Math.max(2, pr.w)}px;height:${Math.max(2, pr.h)}px;` +
        'border:1.5px dashed #a855f7;background:rgba(168,85,247,0.06);box-sizing:border-box;';
      root.appendChild(peer);
    }

    if (issue.rect) {
      const r = issue.rect;
      const bx = r.x + ox;
      const by = r.y + oy;
      const box = document.createElement('div');
      box.setAttribute('data-audit-issue', String(issue.id));
      box.setAttribute('data-audit-kind', String(issue.kind));
      box.setAttribute('data-audit-sev', String(issue.sev));
      box.style.cssText =
        `position:absolute;left:${bx}px;top:${by}px;` +
        `width:${Math.max(2, r.w)}px;height:${Math.max(2, r.h)}px;` +
        `border:2px solid ${colors.border};background:${colors.fill};box-sizing:border-box;`;

      const inside = by < 18;
      const tag = document.createElement('span');
      tag.textContent = `#${issue.id} ${issue.kind}`;
      tag.style.cssText =
        `position:absolute;left:${inside ? 2 : 0}px;top:${inside ? 2 : -18}px;` +
        `font:600 10px/14px ui-monospace,SFMono-Regular,Menlo,monospace;` +
        `background:${colors.badge};color:#fff;padding:1px 4px;border-radius:2px;` +
        'white-space:nowrap;box-shadow:0 1px 2px rgba(0,0,0,0.25);';
      box.appendChild(tag);
      root.appendChild(box);
      renderedBoxes++;
    }
  }

  const legend = document.createElement('div');
  legend.setAttribute('data-audit-legend', 'true');
  legend.textContent = `ERR: ${summary.err || 0} · WARN: ${summary.warn || 0} · INFO: ${summary.info || 0}`;
  legend.style.cssText =
    'position:fixed;right:12px;bottom:12px;background:rgba(15,23,42,0.88);color:#f8fafc;' +
    'padding:5px 10px;border-radius:9999px;font:600 11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;' +
    'letter-spacing:0.02em;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
  root.appendChild(legend);

  (document.body || document.documentElement).appendChild(root);
  return { mounted: true, boxes: renderedBoxes, fullPage: Boolean(fullPage) };
}

/**
 * Remove the diagnostic overlay from the current page.
 * Self-contained for `page.evaluate(removeDiagnosticOverlay)`.
 */
export function removeDiagnosticOverlay() {
  const existing = document.getElementById('__acf_ui_audit_overlay');
  if (existing) existing.remove();
  return { removed: Boolean(existing) };
}
