/**
 * 自包含企业级会话报告内联样式（零外部 CDN / 零远程字体 / 零脚本）。
 * 支持浏览器直接阅读以及 Ctrl+P / 打印导出 A4 PDF。
 */
export const SESSION_REPORT_HTML_CSS = `
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-subtle: #f1f5f9;
  --border: #e2e8f0;
  --border-strong: #cbd5e1;
  --text: #0f172a;
  --text-secondary: #334155;
  --text-muted: #64748b;
  --accent: #1d4ed8;
  --accent-soft: #eff6ff;
  --ok-bg: #ecfdf5;
  --ok-text: #065f46;
  --ok-border: #a7f3d0;
  --warn-bg: #fffbeb;
  --warn-text: #92400e;
  --warn-border: #fde68a;
  --err-bg: #fef2f2;
  --err-text: #991b1b;
  --err-border: #fecaca;
  --info-bg: #eff6ff;
  --info-text: #1e40af;
  --info-border: #bfdbfe;
  --neutral-bg: #f1f5f9;
  --neutral-text: #334155;
  --neutral-border: #cbd5e1;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--sans);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

.report-shell {
  max-width: 1020px;
  margin: 24px auto 48px;
  padding: 0 20px;
}

.report-header {
  background: var(--surface);
  border: 1px solid var(--border);
  border-top: 4px solid var(--accent);
  border-radius: 10px;
  padding: 24px 28px;
  margin-bottom: 20px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.report-eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 10px;
  letter-spacing: 0.02em;
}

.report-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.report-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--text);
  word-break: break-word;
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
  margin-top: 16px;
}

.kpi-card {
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
}

.kpi-label {
  font-size: 11px;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.kpi-value {
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
  margin-top: 2px;
}

.kpi-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.section {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 20px 24px;
  margin-bottom: 18px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.section-title {
  margin: 0 0 14px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
  font-size: 16px;
  font-weight: 700;
  color: var(--text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-count {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
}

.meta-table, .data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.meta-table th, .meta-table td,
.data-table th, .data-table td {
  padding: 8px 10px;
  border: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
  word-break: break-word;
}

.meta-table th {
  width: 160px;
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-weight: 600;
}

.data-table thead th {
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-weight: 600;
  white-space: nowrap;
}

.data-table tbody tr:nth-child(even) {
  background: #fcfdff;
}

.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  border: 1px solid transparent;
  white-space: nowrap;
}

.badge-ok { background: var(--ok-bg); color: var(--ok-text); border-color: var(--ok-border); }
.badge-warn { background: var(--warn-bg); color: var(--warn-text); border-color: var(--warn-border); }
.badge-err { background: var(--err-bg); color: var(--err-text); border-color: var(--err-border); }
.badge-info { background: var(--info-bg); color: var(--info-text); border-color: var(--info-border); }
.badge-neutral { background: var(--neutral-bg); color: var(--neutral-text); border-color: var(--neutral-border); }

.mono {
  font-family: var(--mono);
  font-size: 12px;
}

.callout {
  border-radius: 8px;
  padding: 12px 14px;
  margin: 10px 0;
  border: 1px solid var(--border);
  font-size: 13px;
}

.callout-error {
  background: var(--err-bg);
  border-color: var(--err-border);
  color: var(--err-text);
}

.callout-warn {
  background: var(--warn-bg);
  border-color: var(--warn-border);
  color: var(--warn-text);
}

.callout-info {
  background: var(--info-bg);
  border-color: var(--info-border);
  color: var(--info-text);
}

.callout-title {
  font-weight: 700;
  margin-bottom: 4px;
}

.summary-box {
  background: var(--surface-subtle);
  border-left: 3px solid var(--accent);
  border-radius: 6px;
  padding: 12px 16px;
  margin-bottom: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.timeline {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.step-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface);
}

.step-user { border-left: 4px solid #2563eb; }
.step-assistant { border-left: 4px solid #0f766e; }
.step-tool { border-left: 4px solid #7c3aed; }
.step-system { border-left: 4px solid #64748b; }

.step-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  background: var(--surface-subtle);
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}

.step-role-group {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}

.step-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--text-muted);
  font-size: 11px;
}

.step-body {
  padding: 12px 14px;
}

.message-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--sans);
  font-size: 13.5px;
  line-height: 1.65;
}

details.fold {
  margin-top: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fafcff;
}

details.fold-error {
  border-color: var(--err-border);
  background: #fffafa;
}

details.fold > summary {
  cursor: pointer;
  padding: 8px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-secondary);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  list-style: none;
}

details.fold > summary::-webkit-details-marker {
  display: none;
}

details.fold > summary::before {
  content: "▸";
  font-size: 11px;
  color: var(--text-muted);
  display: inline-block;
  transition: transform 0.12s ease;
}

details.fold[open] > summary::before {
  content: "▾";
}

.fold-body {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border);
}

.fold-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  text-transform: uppercase;
  margin: 8px 0 4px;
}

.fold-label:first-child {
  margin-top: 0;
}

pre.code-block {
  margin: 0;
  padding: 10px 12px;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 6px;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.diff-add { color: var(--ok-text); font-weight: 600; }
.diff-del { color: var(--err-text); font-weight: 600; }

.empty-state {
  color: var(--text-muted);
  font-size: 13px;
  padding: 6px 0;
}

.security-footer {
  background: var(--surface-subtle);
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  padding: 14px 18px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.security-footer ul {
  margin: 6px 0 0;
  padding-left: 18px;
}

.security-footer li {
  margin-bottom: 4px;
}

@media print {
  @page {
    size: A4;
    margin: 14mm 12mm;
  }

  html, body {
    background: #ffffff;
    font-size: 11.5px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .report-shell {
    max-width: none;
    margin: 0;
    padding: 0;
  }

  .report-header, .section {
    box-shadow: none;
    border-radius: 4px;
    margin-bottom: 12px;
    padding: 14px 16px;
  }

  .report-header, .kpi-grid, .callout, .security-footer, tr, details.fold {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .step-header {
    break-after: avoid;
    page-break-after: avoid;
  }

  pre.code-block {
    background: #f8fafc;
    color: #0f172a;
    border: 1px solid #cbd5e1;
    font-size: 10.5px;
  }
}
`;
