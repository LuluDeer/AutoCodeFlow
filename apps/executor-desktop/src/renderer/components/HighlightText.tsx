import React from 'react';

// 日志搜索关键词高亮：大小写不敏感地切分文本，命中片段包 <mark class="log-mark">。
// StatusWindow 全屏查看器与 AppsPage 应用日志查看器共用，避免两处各写一份。
const MAX_MARKS_PER_LINE = 8;
export default function HighlightText({ text, query }: { text: string; query: string }) {
  const q = query.toLowerCase();
  if (!q) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  const lower = text.toLowerCase();
  let last = 0;
  let idx = lower.indexOf(q, last);
  let marks = 0;
  while (idx !== -1) {
    if (idx > last) parts.push(text.slice(last, idx));
    if (marks < MAX_MARKS_PER_LINE) {
      parts.push(<mark key={idx} className="log-mark">{text.slice(idx, idx + q.length)}</mark>);
      marks += 1;
    } else {
      // 达到单行高亮上限后，后续命中片段按普通文本原样保留；
      // 否则这些字符既不进 <mark> 也不进普通文本段，会从行内被丢掉。
      parts.push(text.slice(idx, idx + q.length));
    }
    last = idx + q.length;
    idx = lower.indexOf(q, last);
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
