import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon';
import HighlightText from './HighlightText';
import FormattedLogText, { extractLineTrace } from './FormattedLogText';
import { createCfgTexts, resolveRendererLocale } from '../i18n';
import type { ViewerLine } from './LogViewer';

/** V4 后续优化（6）：行内工具文案入双语表（zh 值与原硬编码逐字一致）。 */
const t = createCfgTexts(resolveRendererLocale(() => navigator.language));

/**
 * 共享日志行渲染层（V4-2 日志管线归一，「同一对象一种渲染」）。
 *
 * LogViewer（全屏）与 StatusWindow（页内预览）的行渲染统一收口到本组件：
 * trace 块合并（块内 hideTrace + 左舷竖线分组）、E-02 到达动效（首屏行不闪）、
 * 行号、搜索态命中高亮，以及行内工具（hover 浮现「复制此行」，warn/error 行
 * 另有「打开文件」入口）。
 *
 * 本组件只负责「行」——滚动容器、窗口化加载更早、搜索/级别过滤、跟随底部
 * 仍由调用方承接（LogViewer 内置，StatusWindow 预览自持）。
 *
 * 性能（V4 后续优化 4）：行渲染 memo 化——hover/复制反馈按行下标传递，受影响
 * 的行才重渲染（350 行窗口内 hover 不再整列表 diff）。trace 合并/到达动效
 * 的判定语义自原 LogViewer 原样保留：
 *  - trace 块只在「展示窗口内」连续同 trace 行构成（无 trace 行打断）；
 *  - 搜索态走 HighlightText 原样渲染（匹配计数/高亮必须基于完整行文本）；
 *  - 首次拿到非空 lines 时记录已有 id 集合，之后新增的行才应用动画类。
 *  - 块首**不**渲染 trace 标签（2026-10-13 真机报障：标签与时间戳正文粘连，
 *    且 30s 心跳 2 行小块上纯噪音）——分组只靠左舷竖线 + hideTrace，
 *    完整 trace 仍在落盘文件，搜索/复制不受影响。
 */

export interface LogLineListProps {
  /** 完整行缓冲：到达动效的「已有行」集合与行号偏移按它计算 */
  lines: ViewerLine[];
  /** 本次要渲染的窗口行（窗口化/过滤/搜索切片由调用方完成） */
  displayed: Array<{ line: ViewerLine; i: number }>;
  /** 搜索关键词；非空时走 HighlightText 且跳过 trace 合并（语义与迁移前一致） */
  query?: string;
  /** 当前命中行（搜索态上下跳转的行高亮） */
  currentIdx?: number | null;
  /** buffered = 行号 = 数据数组下标 + 1；hidden = 不渲染行号（预览区） */
  lineNumbers?: 'hidden' | 'buffered';
  /** 传入时行号 = lineNoOffset - lines.length + index + 1（全局行号） */
  lineNoOffset?: number | null;
  /** 新行到达 2s 绿底淡出（E-02） */
  arriveAnimation?: boolean;
  /** 行内「打开文件」入口：仅 warn/error 行 hover 浮现，打开逻辑由调用方注入 */
  onOpenFile?: () => void;
  /** 行内入口的 title 文案（应用查看器为「打开部署目录」等） */
  onOpenFileTitle?: string;
}

type CopyFeedback = 'none' | 'copied' | 'error';

/**
 * ST-04 roving tabindex：方向键/Home/End 在行工具间移动焦点，返回下一个全局工具下标；
 * 非导航键返回 null（交还容器原有的滚动/语义）。纯函数，selftest 直接断言全分支。
 */
export function rovingToolIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  const at = Math.min(Math.max(current, 0), count - 1);
  switch (key) {
    case 'ArrowDown': return (at + 1) % count;
    case 'ArrowUp': return (at - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

interface LogRowProps {
  line: ViewerLine;
  i: number;
  /** 块内行（trace 合并：剥离正文 trace 段 + 左舷竖线） */
  inBlock: boolean;
  isCurrent: boolean;
  isNew: boolean;
  lineNo: number;
  showLineNo: boolean;
  copyFeedback: CopyFeedback;
  /** P3-3：失败态 title（父组件按错误类别区分「内容过大 / 一般失败」）。 */
  copyFailTitle: string;
  searching: boolean;
  q: string;
  onOpenFile?: () => void;
  onOpenFileTitle: string;
  onCopy: (text: string, i: number) => void;
  /** 全局行工具下标（打开/复制），同一时刻仅 rovingIdx 对应项 tabIndex=0 */
  openToolIdx?: number;
  copyToolIdx: number;
  rovingIdx: number;
  onToolFocus: (idx: number) => void;
  onToolKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => void;
}

const LogRow = memo(function LogRow({
  line,
  i,
  inBlock,
  isCurrent,
  isNew,
  lineNo,
  showLineNo,
  copyFeedback,
  copyFailTitle,
  searching,
  q,
  onOpenFile,
  onOpenFileTitle,
  onCopy,
  openToolIdx,
  copyToolIdx,
  rovingIdx,
  onToolFocus,
  onToolKeyDown,
}: LogRowProps) {
  return (
    <div
      data-logidx={i}
      className={`log-line ${line.level}${isCurrent ? ' log-highlight' : ''}${inBlock ? ' log-trace-block' : ''}${isNew ? ' log-line-arrive' : ''}${copyFeedback !== 'none' ? ' is-tools-visible' : ''}`}
    >
      {showLineNo && <span className="log-line-no">{lineNo}</span>}
      {searching ? <HighlightText text={line.text} query={q} /> : <FormattedLogText text={line.text} hideTrace={inBlock} />}
      <span className="log-line-tools">
        {onOpenFile && line.level !== '' && (
          <button
            type="button"
            className="log-line-tool"
            title={onOpenFileTitle}
            aria-label={onOpenFileTitle}
            tabIndex={openToolIdx === rovingIdx ? 0 : -1}
            onFocus={() => onToolFocus(openToolIdx!)}
            onKeyDown={(e) => onToolKeyDown(e, openToolIdx!)}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={onOpenFile}
          >
            <Icon name="external" className="icon-xs" />
          </button>
        )}
        <button
          type="button"
          className={`log-line-tool${copyFeedback === 'copied' ? ' is-ok' : copyFeedback === 'error' ? ' is-err' : ''}`}
          title={copyFeedback === 'error' ? copyFailTitle : t('logviewer.copyLine')}
          aria-label={t('logviewer.copyLine')}
          tabIndex={copyToolIdx === rovingIdx ? 0 : -1}
          onFocus={() => onToolFocus(copyToolIdx)}
          onKeyDown={(e) => onToolKeyDown(e, copyToolIdx)}
          onClick={() => onCopy(line.text, i)}
        >
          <Icon name={copyFeedback === 'copied' ? 'check' : copyFeedback === 'error' ? 'close' : 'copy'} className="icon-xs" />
        </button>
      </span>
    </div>
  );
});

export default function LogLineList({
  lines,
  displayed,
  query = '',
  currentIdx = null,
  lineNumbers = 'buffered',
  lineNoOffset = null,
  arriveAnimation = false,
  onOpenFile,
  onOpenFileTitle = t('logviewer.openFile'),
}: LogLineListProps) {
  // ── E-02 到达动效：首次拿到非空 lines 时记录已有 id 集合（effect 置 ref），
  // 之后新增的行才应用动画类——打开时刻已存在的行（首屏）不加动画类。
  const arrivalIdsRef = useRef<Set<string | number> | null>(null);
  useEffect(() => {
    if (!arriveAnimation || arrivalIdsRef.current || lines.length === 0) return;
    arrivalIdsRef.current = new Set(lines.map((line) => line.id));
  }, [arriveAnimation, lines]);

  // ── 行内工具状态：显隐走 CSS :hover/:focus-within（零 hover 重渲染且键盘可达），
  // 仅复制反馈按行下标下发至对应 memo 行组件。
  const [copyIdx, setCopyIdx] = useState<number | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>('none');
  // ST-04：整列表同一时刻只有 1 个行工具在 Tab 序（tabIndex=0），其余 -1；
  // 焦点进入工具后方向键/Home/End 在同一 .log-viewer 容器内遍历全部工具。
  // DOM 顺序：warn/error 行「打开文件」在前，「复制此行」在后，逐行累计全局下标。
  const [rovingIdx, setRovingIdx] = useState(0);
  const toolIndexByRow = useMemo(() => {
    const map = new Map<number, { open?: number; copy: number }>();
    let seq = 0;
    for (const { line, i } of displayed) {
      const entry: { open?: number; copy: number } = { copy: 0 };
      if (onOpenFile && line.level !== '') entry.open = seq++;
      entry.copy = seq++;
      map.set(i, entry);
    }
    return { map, count: seq };
  }, [displayed, onOpenFile]);
  const effectiveRovingIdx = Math.min(rovingIdx, Math.max(0, toolIndexByRow.count - 1));
  const handleToolFocus = useCallback((idx: number) => setRovingIdx(idx), []);
  const handleToolKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const next = rovingToolIndex(event.key, idx, toolIndexByRow.count);
    if (next === null) return;
    event.preventDefault();
    setRovingIdx(next);
    const tools = event.currentTarget.closest('.log-viewer')
      ?.querySelectorAll<HTMLElement>('.log-line-tool');
    tools?.[next]?.focus();
  }, [toolIndexByRow.count]);
  // P3-3：最近一次复制失败是否因内容过大（超 1MiB 被 preload 拒绝）——
  // 失败 title 据此区分「内容过大 / 一般失败」。
  const copyFailTooLargeRef = useRef(false);
  useEffect(() => {
    if (copyFeedback === 'none') return;
    const timer = setTimeout(() => {
      setCopyFeedback('none');
      setCopyIdx(null);
    }, 1200);
    return () => clearTimeout(timer);
  }, [copyFeedback]);

  const handleCopy = useCallback((text: string, i: number) => {
    const api = (window as unknown as {
      electronAPI?: { writeClipboardText?: (t: string) => Promise<{ ok: boolean; error?: string }> };
    }).electronAPI;
    setCopyIdx(i);
    if (typeof api?.writeClipboardText !== 'function') {
      copyFailTooLargeRef.current = false;
      setCopyFeedback('error');
      return;
    }
    api.writeClipboardText(text)
      .then((r) => {
        // P3-3：超 1MiB 被 preload 诚实拒绝（error:'tooLarge'）——同样按失败
        // 反馈，title 区分「内容过大」。
        copyFailTooLargeRef.current = r?.ok === false && r?.error === 'tooLarge';
        setCopyFeedback(r?.ok === false ? 'error' : 'copied');
      })
      .catch(() => {
        copyFailTooLargeRef.current = false;
        setCopyFeedback('error');
      });
  }, []);

  // P3-3：失败行的 title 文案（按最近一次失败类别取词）。
  const copyFailTitleText =
    copyFeedback === 'error' && copyFailTooLargeRef.current
      ? t('status.copyTooLarge')
      : t('logviewer.copyFail');
  const copyLiveText =
    copyFeedback === 'copied'
      ? t('status.copied')
      : copyFeedback === 'error'
        ? copyFailTitleText
        : '';

  // ── trace 合并：对展示行抽取 trace 段（渲染层能力，不改行文本）──
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const displayedTraces = displayed.map(({ line }) => extractLineTrace(line.text));
  const arrivalIds = arrivalIdsRef.current;
  const showLineNo = lineNumbers !== 'hidden';

  return (
    <>
      {displayed.map(({ line, i }, di) => {
        const trace = displayedTraces[di];
        const inBlock = !searching && trace !== null;
        const isNew = Boolean(
          arriveAnimation
          && arrivalIds !== null
          && !arrivalIds.has(line.id),
        );
        const lineNo = lineNoOffset !== null ? lineNoOffset - lines.length + i + 1 : i + 1;
        return (
          <LogRow
            key={line.id}
            line={line}
            i={i}
            inBlock={inBlock}
            isCurrent={currentIdx !== null && currentIdx === i}
            isNew={isNew}
            lineNo={lineNo}
            showLineNo={showLineNo}
            copyFeedback={copyIdx === i ? copyFeedback : 'none'}
            copyFailTitle={copyFailTitleText}
            searching={searching}
            q={q}
            onOpenFile={onOpenFile}
            onOpenFileTitle={onOpenFileTitle}
            onCopy={handleCopy}
            openToolIdx={toolIndexByRow.map.get(i)?.open}
            copyToolIdx={toolIndexByRow.map.get(i)?.copy ?? 0}
            rovingIdx={effectiveRovingIdx}
            onToolFocus={handleToolFocus}
            onToolKeyDown={handleToolKeyDown}
          />
        );
      })}
      <span className="sr-only" role="status" aria-live="polite">{copyLiveText}</span>
    </>
  );
}
