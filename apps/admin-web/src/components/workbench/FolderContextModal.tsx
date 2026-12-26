import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOutlined, CheckCircleOutlined, CloseOutlined, DatabaseOutlined,
  LockOutlined, PlusOutlined, ReloadOutlined, RobotOutlined,
  SafetyCertificateOutlined, SlidersOutlined, UndoOutlined,
} from '@ant-design/icons';
import { Alert, Button, Input, Modal, Segmented, Spin, Tabs, Tooltip } from 'antd';
import { isCancel } from 'axios';

import {
  SESSION_FOLDER_CONTEXT_LIMITS, computeHasContextOverrides,
  getSessionFolderEffectiveContext, isFolderUuidShape, sessionFolderStore,
  updateSessionFolderContext,
  type AgentSessionFolderContextFields, type AgentSessionFolderMemoryMode,
  type AgentSessionFolderViewDto, type UpdateAgentSessionFolderContextPayload,
} from '../../api/sessionFolders';
import { getErrMsg } from '../../utils/error';
import { message } from '../../utils/toast';

type BiFn = (zh: string, en: string) => string;

interface FolderContextDraft {
  systemPromptOverride: string;
  kbFolderPrefix: string;
  boundKbDocIds: string[];
  defaultModelRef: string;
  defaultEmployeeId: string;
  defaultExecutorId: string;
  defaultWorkingDir: string;
  memoryMode: AgentSessionFolderMemoryMode;
}

interface ValidationErrors {
  systemPromptOverride?: string;
  kbFolderPrefix?: string;
  boundKbDocIds?: string;
  defaultModelRef?: string;
  defaultEmployeeId?: string;
  defaultExecutorId?: string;
  defaultWorkingDir?: string;
}

const UNSAFE_MODEL_CHAR_RE = /[\s<>'"`\\]/;
const MODEL_REF_PRESETS = ['balanced', 'reasoning', 'fast'] as const;

const LABEL_STYLE: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: 'var(--acf-color-text-secondary)' };
const HINT_STYLE: React.CSSProperties = { fontSize: 11, lineHeight: '16px', color: 'var(--acf-color-text-tertiary)' };
const ERR_STYLE: React.CSSProperties = { fontSize: 11, lineHeight: '16px', color: 'var(--acf-color-danger-text)', marginTop: 4 };
const MONO_STYLE: React.CSSProperties = { fontFamily: 'var(--acf-font-family-mono)', fontSize: 12 };
const ROW_BETWEEN: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 };
const PILL_TRANSITION = 'background-color var(--acf-dur-fast) var(--acf-ease), border-color var(--acf-dur-fast) var(--acf-ease)';

function isAbortedError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'AbortError' || e.name === 'CanceledError' || e.code === 'ERR_CANCELED';
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasPathTraversal(rawPath: string): boolean {
  return rawPath.split(/[\\/]/).some((segment) => segment === '..');
}

function shortUuid(id: string): string {
  return id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function trimToNull(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function draftFromContext(ctx: AgentSessionFolderContextFields): FolderContextDraft {
  return {
    systemPromptOverride: ctx.systemPromptOverride ?? '',
    kbFolderPrefix: ctx.kbFolderPrefix ?? '',
    boundKbDocIds: [...ctx.boundKbDocIds],
    defaultModelRef: ctx.defaultModelRef ?? '',
    defaultEmployeeId: ctx.defaultEmployeeId ?? '',
    defaultExecutorId: ctx.defaultExecutorId ?? '',
    defaultWorkingDir: ctx.defaultWorkingDir ?? '',
    memoryMode: ctx.memoryMode,
  };
}

function emptyDraft(): FolderContextDraft {
  return {
    systemPromptOverride: '', kbFolderPrefix: '', boundKbDocIds: [],
    defaultModelRef: '', defaultEmployeeId: '', defaultExecutorId: '',
    defaultWorkingDir: '', memoryMode: 'inherit',
  };
}

function normalizedFromDraft(draft: FolderContextDraft): AgentSessionFolderContextFields {
  const base = {
    systemPromptOverride: trimToNull(draft.systemPromptOverride),
    boundKbDocIds: draft.boundKbDocIds,
    kbFolderPrefix: trimToNull(draft.kbFolderPrefix),
    defaultModelRef: trimToNull(draft.defaultModelRef),
    defaultEmployeeId: trimToNull(draft.defaultEmployeeId)?.toLowerCase() ?? null,
    defaultExecutorId: trimToNull(draft.defaultExecutorId)?.toLowerCase() ?? null,
    defaultWorkingDir: trimToNull(draft.defaultWorkingDir),
    memoryMode: draft.memoryMode,
  };
  return { ...base, hasContextOverrides: computeHasContextOverrides(base) };
}

function mergeKbDocTokens(
  existing: readonly string[], rawInput: string, bi: BiFn,
): { nextIds: string[]; error: string | null } {
  const tokens = rawInput.split(/[\s,;，；]+/).map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return { nextIds: [...existing], error: null };

  const invalid = tokens.filter((tok) => !isFolderUuidShape(tok));
  if (invalid.length > 0) {
    const sample = invalid.slice(0, 2).join(', ');
    return { nextIds: [...existing], error: bi(`包含非法 UUID：${sample}`, `Invalid UUID format: ${sample}`) };
  }

  const seen = new Set(existing.map((id) => id.toLowerCase()));
  const nextIds = [...existing];
  let overflow = 0;
  for (const tok of tokens) {
    const canonical = tok.toLowerCase();
    if (seen.has(canonical)) continue;
    if (nextIds.length >= SESSION_FOLDER_CONTEXT_LIMITS.maxBoundKbDocs) { overflow += 1; continue; }
    seen.add(canonical);
    nextIds.push(canonical);
  }
  const error = overflow > 0
    ? bi(`最多绑定 ${SESSION_FOLDER_CONTEXT_LIMITS.maxBoundKbDocs} 篇知识库文档（已忽略 ${overflow} 项）`, `Maximum ${SESSION_FOLDER_CONTEXT_LIMITS.maxBoundKbDocs} bound KB docs (${overflow} skipped)`)
    : null;
  return { nextIds, error };
}

function validateDraft(draft: FolderContextDraft, bi: BiFn): ValidationErrors {
  const errors: ValidationErrors = {};
  const lim = SESSION_FOLDER_CONTEXT_LIMITS;

  if (draft.systemPromptOverride.includes('\u0000')) {
    errors.systemPromptOverride = bi('指令中不能包含空字符', 'Prompt cannot contain null bytes');
  } else if (draft.systemPromptOverride.trim().length > lim.systemPromptMaxLength) {
    errors.systemPromptOverride = bi(`最多 ${lim.systemPromptMaxLength} 字符`, `Maximum ${lim.systemPromptMaxLength} characters`);
  }

  const prefix = draft.kbFolderPrefix.trim();
  if (prefix.length > lim.kbPrefixMaxLength) {
    errors.kbFolderPrefix = bi(`最多 ${lim.kbPrefixMaxLength} 字符`, `Maximum ${lim.kbPrefixMaxLength} characters`);
  } else if (prefix && (hasControlChar(prefix) || hasPathTraversal(prefix))) {
    errors.kbFolderPrefix = bi('不能包含控制字符或 .. 路径穿越片段', 'Cannot contain control characters or ".." path traversal');
  }

  if (draft.boundKbDocIds.length > lim.maxBoundKbDocs) {
    errors.boundKbDocIds = bi(`最多绑定 ${lim.maxBoundKbDocs} 篇知识库文档`, `Up to ${lim.maxBoundKbDocs} KB documents allowed`);
  } else if (draft.boundKbDocIds.some((id) => !isFolderUuidShape(id))) {
    errors.boundKbDocIds = bi('绑定文档列表中存在非法 UUID', 'Bound list contains invalid UUID');
  }

  const modelRef = draft.defaultModelRef.trim();
  if (modelRef.length > lim.modelRefMaxLength) {
    errors.defaultModelRef = bi(`最多 ${lim.modelRefMaxLength} 字符`, `Maximum ${lim.modelRefMaxLength} characters`);
  } else if (modelRef && (hasControlChar(modelRef) || UNSAFE_MODEL_CHAR_RE.test(modelRef))) {
    errors.defaultModelRef = bi('不能包含空白、控制字符或特殊引号符号', 'Cannot contain whitespace, control characters, or quotes');
  }

  if (draft.defaultEmployeeId.trim() && !isFolderUuidShape(draft.defaultEmployeeId)) {
    errors.defaultEmployeeId = bi('必须为合法 UUID', 'Must be a valid UUID');
  }
  if (draft.defaultExecutorId.trim() && !isFolderUuidShape(draft.defaultExecutorId)) {
    errors.defaultExecutorId = bi('必须为合法 UUID', 'Must be a valid UUID');
  }

  const workDir = draft.defaultWorkingDir.trim();
  if (workDir.length > lim.workingDirMaxLength) {
    errors.defaultWorkingDir = bi(`最多 ${lim.workingDirMaxLength} 字符`, `Maximum ${lim.workingDirMaxLength} characters`);
  } else if (workDir && (hasControlChar(workDir) || hasPathTraversal(workDir))) {
    errors.defaultWorkingDir = bi('不能包含控制字符或 .. 路径穿越片段', 'Cannot contain control characters or ".." path traversal');
  }
  return errors;
}

function memoryModeLabel(mode: AgentSessionFolderMemoryMode, bi: BiFn): string {
  if (mode === 'folder_only') return bi('仅限文件夹', 'Folder Only');
  if (mode === 'disabled') return bi('禁用记忆', 'Disabled');
  return bi('继承全局', 'Inherit');
}

function buildFolderContextTooltip(folder: AgentSessionFolderContextFields, bi: BiFn): string {
  const parts: string[] = [];
  if (folder.systemPromptOverride) {
    parts.push(bi(`追加指令(${folder.systemPromptOverride.length}字)`, `Prompt (${folder.systemPromptOverride.length} chars)`));
  }
  if (folder.boundKbDocIds.length > 0) {
    parts.push(bi(`${folder.boundKbDocIds.length} 篇知识库`, `${folder.boundKbDocIds.length} KB docs`));
  }
  if (folder.kbFolderPrefix) parts.push(bi(`目录 ${folder.kbFolderPrefix}`, `KB ${folder.kbFolderPrefix}`));
  if (folder.defaultModelRef) parts.push(bi(`模型 ${folder.defaultModelRef}`, `Model ${folder.defaultModelRef}`));
  if (folder.defaultEmployeeId) parts.push(bi('默认员工', 'Default employee'));
  if (folder.defaultExecutorId) parts.push(bi('默认执行器', 'Default executor'));
  if (folder.defaultWorkingDir) parts.push(bi('默认工作目录', 'Working dir'));
  if (folder.memoryMode !== 'inherit') {
    parts.push(bi(`记忆:${memoryModeLabel(folder.memoryMode, bi)}`, `Memory: ${memoryModeLabel(folder.memoryMode, bi)}`));
  }
  if (parts.length === 0) return bi('已配置文件夹上下文覆盖', 'Workspace context overrides active');
  return `${bi('已生效上下文', 'Active context')}: ${parts.join(' · ')}`;
}

/* ── Tab 1：受控追加指令与知识库绑定 ──────────────────────────────────── */

function InstructionsKbSection({
  draft, errors, kbInput, kbInputError, editable, bi,
  onPatch, onKbInputChange, onAddKbDocs, onRemoveKbDoc, onClearKbDocs,
}: {
  draft: FolderContextDraft;
  errors: ValidationErrors;
  kbInput: string;
  kbInputError: string | null;
  editable: boolean;
  bi: BiFn;
  onPatch: (patch: Partial<FolderContextDraft>) => void;
  onKbInputChange: (value: string) => void;
  onAddKbDocs: () => void;
  onRemoveKbDoc: (id: string) => void;
  onClearKbDocs: () => void;
}) {
  const lim = SESSION_FOLDER_CONTEXT_LIMITS;
  const promptLen = draft.systemPromptOverride.trim().length;
  const counterColor = promptLen > lim.systemPromptMaxLength
    ? 'var(--acf-color-danger-text)'
    : promptLen >= 3600 ? 'var(--acf-color-warning-text)' : 'var(--acf-color-text-tertiary)';
  const atKbCap = draft.boundKbDocIds.length >= lim.maxBoundKbDocs;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-info-bg)', border: '1px solid var(--acf-color-info-border)', color: 'var(--acf-color-info-text)', fontSize: 12, lineHeight: '18px' }}>
        <SafetyCertificateOutlined style={{ fontSize: 14, marginTop: 2, flexShrink: 0 }} aria-hidden />
        <span>
          {bi('文件夹系统指令仅作为追加层注入，始终位于平台管理员安全护栏之下，绝不覆盖或绕过组织安全策略。', 'Folder instructions layer additively strictly below platform admin security guardrails and never override safety policies.')}
        </span>
      </div>

      <div>
        <div style={ROW_BETWEEN}>
          <label htmlFor="acf-folder-ctx-prompt" style={LABEL_STYLE}>{bi('受控追加式系统指令', 'Additional system instructions')}</label>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span data-testid="folder-context-prompt-count" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: counterColor }}>
              {new Intl.NumberFormat().format(promptLen)} / {new Intl.NumberFormat().format(lim.systemPromptMaxLength)}
            </span>
            {editable && draft.systemPromptOverride ? (
              <Button type="link" size="small" onClick={() => onPatch({ systemPromptOverride: '' })} style={{ padding: 0, height: 'auto', fontSize: 11 }}>
                {bi('清空', 'Clear')}
              </Button>
            ) : null}
          </div>
        </div>
        <Input.TextArea
          id="acf-folder-ctx-prompt" data-testid="folder-context-prompt-input"
          value={draft.systemPromptOverride} disabled={!editable} maxLength={lim.systemPromptMaxLength}
          autoSize={{ minRows: 4, maxRows: 7 }} status={errors.systemPromptOverride ? 'error' : undefined}
          placeholder={bi('例如：优先核对支付网关变更单与近 24h 告警趋势，再给出回滚建议。', 'e.g. Check recent deployment changelogs and 24h alerts before suggesting rollbacks.')}
          onChange={(e) => onPatch({ systemPromptOverride: e.target.value })}
        />
        {errors.systemPromptOverride ? <div role="alert" style={ERR_STYLE}>{errors.systemPromptOverride}</div> : null}
      </div>

      <div>
        <div style={ROW_BETWEEN}>
          <label htmlFor="acf-folder-ctx-kb-prefix" style={LABEL_STYLE}>{bi('知识库目录前缀', 'KB folder prefix')}</label>
          <span style={HINT_STYLE}>{bi(`最长 ${lim.kbPrefixMaxLength} 字符`, `Max ${lim.kbPrefixMaxLength} chars`)}</span>
        </div>
        <Input
          id="acf-folder-ctx-kb-prefix" data-testid="folder-context-kb-prefix-input"
          value={draft.kbFolderPrefix} disabled={!editable} allowClear={editable} maxLength={lim.kbPrefixMaxLength}
          status={errors.kbFolderPrefix ? 'error' : undefined} style={MONO_STYLE}
          placeholder={bi('如：runbooks/payment-gateway/', 'e.g. runbooks/payment-gateway/')}
          onChange={(e) => onPatch({ kbFolderPrefix: e.target.value })}
        />
        {errors.kbFolderPrefix ? (
          <div role="alert" style={ERR_STYLE}>{errors.kbFolderPrefix}</div>
        ) : (
          <div style={{ ...HINT_STYLE, marginTop: 4 }}>{bi('自动检索该目录前缀下的知识库文档（禁止 .. 路径穿越）', 'Automatically scopes KB retrieval to this prefix (no ".." traversal)')}</div>
        )}
      </div>

      <div>
        <div style={ROW_BETWEEN}>
          <label htmlFor="acf-folder-ctx-kb-docs" style={LABEL_STYLE}>{bi('绑定知识库文档 UUID', 'Bound KB document UUIDs')}</label>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: 'var(--acf-color-text-tertiary)' }}>
              {draft.boundKbDocIds.length} / {lim.maxBoundKbDocs}
            </span>
            {editable && draft.boundKbDocIds.length > 0 ? (
              <Button type="link" size="small" onClick={onClearKbDocs} style={{ padding: 0, height: 'auto', fontSize: 11 }}>
                {bi('清空全部', 'Clear all')}
              </Button>
            ) : null}
          </div>
        </div>

        {editable ? (
          <div style={{ display: 'flex', gap: 6 }}>
            <Input
              id="acf-folder-ctx-kb-docs" data-testid="folder-context-kb-doc-input"
              value={kbInput} disabled={atKbCap} status={kbInputError || errors.boundKbDocIds ? 'error' : undefined}
              style={MONO_STYLE}
              placeholder={bi('输入或粘贴一个/多个 UUID（逗号或空格分隔），回车添加', 'Enter or paste UUID(s) separated by comma or space, press Enter')}
              onChange={(e) => onKbInputChange(e.target.value)}
              onPressEnter={(e) => { e.preventDefault(); onAddKbDocs(); }}
            />
            <Button icon={<PlusOutlined />} disabled={!kbInput.trim() || atKbCap} onClick={onAddKbDocs}>
              {bi('添加', 'Add')}
            </Button>
          </div>
        ) : null}

        {kbInputError || errors.boundKbDocIds ? <div role="alert" style={ERR_STYLE}>{kbInputError || errors.boundKbDocIds}</div> : null}

        {draft.boundKbDocIds.length > 0 ? (
          <div data-testid="folder-context-kb-doc-list" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, padding: 8, borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)' }}>
            {draft.boundKbDocIds.map((docId) => (
              <span key={docId} title={docId} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 7px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface)', border: '1px solid var(--acf-color-border)', color: 'var(--acf-color-text)', fontFamily: 'var(--acf-font-family-mono)', fontSize: 11 }}>
                <BookOutlined style={{ fontSize: 11, color: 'var(--acf-color-primary)' }} aria-hidden />
                <span>{shortUuid(docId)}</span>
                {editable ? (
                  <button type="button" aria-label={`${bi('移除文档', 'Remove document')} ${docId}`} onClick={() => onRemoveKbDoc(docId)} style={{ display: 'inline-flex', alignItems: 'center', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: 'var(--acf-color-text-tertiary)' }}>
                    <CloseOutlined style={{ fontSize: 10 }} />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : (
          <div style={{ ...HINT_STYLE, marginTop: 6 }}>{bi('未绑定指定知识库文档', 'No specific KB documents bound')}</div>
        )}
      </div>
    </div>
  );
}

/* ── Tab 2：默认运行配置与记忆隔离 ─────────────────────────────────────── */

function DefaultsMemorySection({
  draft, errors, editable, bi, onPatch,
}: {
  draft: FolderContextDraft;
  errors: ValidationErrors;
  editable: boolean;
  bi: BiFn;
  onPatch: (patch: Partial<FolderContextDraft>) => void;
}) {
  const lim = SESSION_FOLDER_CONTEXT_LIMITS;
  const memoryHelp = draft.memoryMode === 'folder_only'
    ? { bg: 'var(--acf-color-accent-soft)', border: 'var(--acf-color-accent-line)', color: 'var(--acf-color-info-text)', text: bi('记忆读写严格隔离在本文件夹范围内，防止跨项目上下文污染。', 'Memory reads and writes stay strictly scoped to this folder to prevent cross-project bleed.') }
    : draft.memoryMode === 'disabled'
      ? { bg: 'var(--acf-color-warning-bg)', border: 'var(--acf-color-warning-border)', color: 'var(--acf-color-warning-text)', text: bi('本文件夹下的新会话不读取也不写入长期记忆，适用于敏感排障或一次性隔离分析。', 'Sessions in this folder neither read nor persist long-term memory — ideal for sensitive or isolated runs.') }
      : { bg: 'var(--acf-color-neutral-bg)', border: 'var(--acf-color-neutral-border)', color: 'var(--acf-color-neutral-text)', text: bi('沿用全局与项目默认记忆策略。', 'Follows standard global and project memory policy.') };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={{ ...LABEL_STYLE, marginBottom: 6 }}>{bi('记忆隔离模式', 'Memory isolation mode')}</div>
        <Segmented
          block data-testid="folder-context-memory-mode" disabled={!editable} value={draft.memoryMode}
          onChange={(val) => onPatch({ memoryMode: val as AgentSessionFolderMemoryMode })}
          options={[
            { label: bi('继承全局', 'Inherit'), value: 'inherit' },
            { label: bi('仅限文件夹', 'Folder Only'), value: 'folder_only' },
            { label: bi('禁用记忆', 'Disabled'), value: 'disabled' },
          ]}
        />
        <div style={{ marginTop: 6, padding: '6px 10px', borderRadius: 'var(--acf-radius-sm)', background: memoryHelp.bg, border: `1px solid ${memoryHelp.border}`, color: memoryHelp.color, fontSize: 11, lineHeight: '17px', transition: PILL_TRANSITION }}>
          <LockOutlined style={{ marginRight: 6 }} aria-hidden />
          {memoryHelp.text}
        </div>
      </div>

      <div>
        <div style={ROW_BETWEEN}>
          <label htmlFor="acf-folder-ctx-model" style={LABEL_STYLE}>{bi('默认模型引用', 'Default model reference')}</label>
          {editable ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {MODEL_REF_PRESETS.map((preset) => {
                const active = draft.defaultModelRef.trim() === preset;
                return (
                  <button
                    key={preset} type="button" onClick={() => onPatch({ defaultModelRef: active ? '' : preset })}
                    style={{
                      padding: '1px 6px', borderRadius: 'var(--acf-radius-sm)', fontSize: 11, cursor: 'pointer',
                      fontFamily: 'var(--acf-font-family-mono)', transition: PILL_TRANSITION,
                      border: `1px solid ${active ? 'var(--acf-color-primary)' : 'var(--acf-color-border)'}`,
                      background: active ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-surface)',
                      color: active ? 'var(--acf-color-primary)' : 'var(--acf-color-text-secondary)',
                    }}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
        <Input
          id="acf-folder-ctx-model" data-testid="folder-context-model-input"
          value={draft.defaultModelRef} disabled={!editable} allowClear={editable} maxLength={lim.modelRefMaxLength}
          status={errors.defaultModelRef ? 'error' : undefined} style={MONO_STYLE}
          placeholder={bi('别名如 balanced / reasoning，或 provider/model', 'Alias e.g. balanced / reasoning, or provider/model')}
          onChange={(e) => onPatch({ defaultModelRef: e.target.value })}
        />
        {errors.defaultModelRef ? <div role="alert" style={ERR_STYLE}>{errors.defaultModelRef}</div> : null}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
        <div>
          <label htmlFor="acf-folder-ctx-employee" style={{ ...LABEL_STYLE, display: 'block', marginBottom: 6 }}>{bi('默认数字员工 ID', 'Default employee ID')}</label>
          <Input
            id="acf-folder-ctx-employee" data-testid="folder-context-employee-input"
            value={draft.defaultEmployeeId} disabled={!editable} allowClear={editable}
            status={errors.defaultEmployeeId ? 'error' : undefined} style={MONO_STYLE}
            placeholder="00000000-0000-0000-0000-000000000000"
            onChange={(e) => onPatch({ defaultEmployeeId: e.target.value })}
          />
          {errors.defaultEmployeeId ? <div role="alert" style={ERR_STYLE}>{errors.defaultEmployeeId}</div> : null}
        </div>
        <div>
          <label htmlFor="acf-folder-ctx-executor" style={{ ...LABEL_STYLE, display: 'block', marginBottom: 6 }}>{bi('默认执行器 ID', 'Default executor ID')}</label>
          <Input
            id="acf-folder-ctx-executor" data-testid="folder-context-executor-input"
            value={draft.defaultExecutorId} disabled={!editable} allowClear={editable}
            status={errors.defaultExecutorId ? 'error' : undefined} style={MONO_STYLE}
            placeholder="00000000-0000-0000-0000-000000000000"
            onChange={(e) => onPatch({ defaultExecutorId: e.target.value })}
          />
          {errors.defaultExecutorId ? <div role="alert" style={ERR_STYLE}>{errors.defaultExecutorId}</div> : null}
        </div>
      </div>

      <div>
        <label htmlFor="acf-folder-ctx-workdir" style={{ ...LABEL_STYLE, display: 'block', marginBottom: 6 }}>{bi('默认工作目录', 'Default working directory')}</label>
        <Input
          id="acf-folder-ctx-workdir" data-testid="folder-context-workdir-input"
          value={draft.defaultWorkingDir} disabled={!editable} allowClear={editable} maxLength={lim.workingDirMaxLength}
          status={errors.defaultWorkingDir ? 'error' : undefined} style={MONO_STYLE}
          placeholder={bi('如：/srv/workspaces/payment-gateway', 'e.g. /srv/workspaces/payment-gateway')}
          onChange={(e) => onPatch({ defaultWorkingDir: e.target.value })}
        />
        {errors.defaultWorkingDir ? (
          <div role="alert" style={ERR_STYLE}>{errors.defaultWorkingDir}</div>
        ) : (
          <div style={{ ...HINT_STYLE, marginTop: 4 }}>{bi(`最长 ${lim.workingDirMaxLength} 字符，禁止 .. 路径穿越`, `Max ${lim.workingDirMaxLength} chars, no ".." traversal`)}</div>
        )}
      </div>
    </div>
  );
}

/* ── 实时生效上下文预览卡片 ─────────────────────────────────────────────── */

function EffectiveContextPreview({ effective, bi }: { effective: AgentSessionFolderContextFields; bi: BiFn }) {
  const chips = useMemo(() => {
    const out: Array<{ key: string; label: string; value: string; mono?: boolean }> = [];
    if (effective.systemPromptOverride) {
      const snippet = effective.systemPromptOverride.length > 48
        ? `${effective.systemPromptOverride.slice(0, 48)}…`
        : effective.systemPromptOverride;
      out.push({ key: 'prompt', label: bi('追加指令', 'Prompt'), value: `${effective.systemPromptOverride.length} ${bi('字', 'ch')} · ${snippet}` });
    }
    if (effective.kbFolderPrefix) out.push({ key: 'kbPrefix', label: bi('知识库前缀', 'KB prefix'), value: effective.kbFolderPrefix, mono: true });
    if (effective.boundKbDocIds.length > 0) {
      out.push({ key: 'kbDocs', label: bi('绑定文档', 'KB docs'), value: bi(`${effective.boundKbDocIds.length} 篇`, `${effective.boundKbDocIds.length} docs`) });
    }
    if (effective.defaultModelRef) out.push({ key: 'model', label: bi('默认模型', 'Model'), value: effective.defaultModelRef, mono: true });
    if (effective.defaultEmployeeId) out.push({ key: 'employee', label: bi('默认员工', 'Employee'), value: shortUuid(effective.defaultEmployeeId), mono: true });
    if (effective.defaultExecutorId) out.push({ key: 'executor', label: bi('默认执行器', 'Executor'), value: shortUuid(effective.defaultExecutorId), mono: true });
    if (effective.defaultWorkingDir) out.push({ key: 'workdir', label: bi('工作目录', 'Working dir'), value: effective.defaultWorkingDir, mono: true });
    if (effective.memoryMode !== 'inherit') out.push({ key: 'memory', label: bi('记忆隔离', 'Memory'), value: memoryModeLabel(effective.memoryMode, bi) });
    return out;
  }, [effective, bi]);

  return (
    <div data-testid="folder-context-preview" style={{ marginTop: 14, padding: '10px 12px', borderRadius: 'var(--acf-radius-md)', background: 'var(--acf-color-surface-raised)', border: '1px solid var(--acf-color-border)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: chips.length > 0 ? 8 : 4 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--acf-color-text)' }}>
          <CheckCircleOutlined style={{ fontSize: 12, color: effective.hasContextOverrides ? 'var(--acf-color-primary)' : 'var(--acf-color-text-tertiary)' }} aria-hidden />
          {bi('新会话继承上下文实时预览', 'Live inherited context preview')}
        </span>
        <span style={{
          padding: '1px 7px', borderRadius: 999, fontSize: 11, fontWeight: 500,
          background: effective.hasContextOverrides ? 'var(--acf-color-accent-soft)' : 'var(--acf-color-neutral-bg)',
          border: `1px solid ${effective.hasContextOverrides ? 'var(--acf-color-accent-line)' : 'var(--acf-color-neutral-border)'}`,
          color: effective.hasContextOverrides ? 'var(--acf-color-primary)' : 'var(--acf-color-neutral-text)',
        }}>
          {effective.hasContextOverrides ? bi(`已生效 ${chips.length} 项覆盖`, `${chips.length} override(s) active`) : bi('全部继承默认', 'All inherited')}
        </span>
      </div>
      {chips.length === 0 ? (
        <div style={HINT_STYLE}>{bi('当前未配置额外覆盖项，该文件夹下的新会话将完全沿用平台与项目默认上下文。', 'No overrides configured. New sessions in this folder will inherit platform and project defaults.')}</div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {chips.map((chip) => (
            <span key={chip.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%', padding: '2px 8px', borderRadius: 'var(--acf-radius-sm)', background: 'var(--acf-color-surface)', border: '1px solid var(--acf-color-border)', fontSize: 11, lineHeight: '18px' }}>
              <span style={{ color: 'var(--acf-color-text-tertiary)', flexShrink: 0 }}>{chip.label}</span>
              <span style={{ color: 'var(--acf-color-text)', fontFamily: chip.mono ? 'var(--acf-font-family-mono)' : undefined, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260 }}>
                {chip.value}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── 主弹窗：FolderContextModal ────────────────────────────────────────── */

export interface FolderContextModalProps {
  folder: AgentSessionFolderViewDto | null;
  editable: boolean;
  bi: BiFn;
  onClose: () => void;
  onSaved?: (updated: AgentSessionFolderViewDto) => void;
}

export function FolderContextModal({ folder, editable, bi, onClose, onSaved }: FolderContextModalProps) {
  const [activeTab, setActiveTab] = useState<'instructions' | 'defaults'>('instructions');
  const [draft, setDraft] = useState<FolderContextDraft>(emptyDraft);
  const [kbInput, setKbInput] = useState('');
  const [kbInputError, setKbInputError] = useState<string | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const dirtyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const loadEffectiveContext = useCallback(async (folderId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoadingRemote(true);
    setFetchError(null);
    try {
      const remote = await getSessionFolderEffectiveContext(folderId, { signal: controller.signal, skipGlobalToast: true });
      if (!dirtyRef.current) setDraft(draftFromContext(remote));
    } catch (err) {
      if (isAbortedError(err)) return;
      setFetchError(getErrMsg(err, bi('获取最新上下文快照失败，已展示本地缓存', 'Failed to refresh effective context; showing cached values')));
    } finally {
      if (!controller.signal.aborted) setLoadingRemote(false);
    }
  }, [bi]);

  useEffect(() => {
    if (!folder) { abortRef.current?.abort(); return; }
    dirtyRef.current = false;
    setActiveTab('instructions');
    setDraft(draftFromContext(folder));
    setKbInput(''); setKbInputError(null); setSaveError(null); setFetchError(null);
    void loadEffectiveContext(folder.id);
    return () => { abortRef.current?.abort(); };
  }, [folder, loadEffectiveContext]);

  const patchDraft = useCallback((patch: Partial<FolderContextDraft>) => {
    dirtyRef.current = true;
    setSaveError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleAddKbDocs = useCallback(() => {
    const { nextIds, error } = mergeKbDocTokens(draft.boundKbDocIds, kbInput, bi);
    setKbInputError(error);
    if (nextIds.length !== draft.boundKbDocIds.length) patchDraft({ boundKbDocIds: nextIds });
    if (!error) setKbInput('');
  }, [draft.boundKbDocIds, kbInput, bi, patchDraft]);

  const errors = useMemo(() => validateDraft(draft, bi), [draft, bi]);
  const effective = useMemo(() => normalizedFromDraft(draft), [draft]);

  const handleSave = async () => {
    if (!folder || !editable) return;
    let working = draft;
    if (kbInput.trim()) {
      const merged = mergeKbDocTokens(draft.boundKbDocIds, kbInput, bi);
      if (merged.error) { setKbInputError(merged.error); setActiveTab('instructions'); return; }
      working = { ...draft, boundKbDocIds: merged.nextIds };
      setDraft(working); setKbInput(''); setKbInputError(null);
    }

    const nextErrors = validateDraft(working, bi);
    if (Object.keys(nextErrors).length > 0) {
      setActiveTab(nextErrors.systemPromptOverride || nextErrors.kbFolderPrefix || nextErrors.boundKbDocIds ? 'instructions' : 'defaults');
      return;
    }

    const norm = normalizedFromDraft(working);
    const payload: UpdateAgentSessionFolderContextPayload = {
      systemPromptOverride: norm.systemPromptOverride, boundKbDocIds: norm.boundKbDocIds,
      kbFolderPrefix: norm.kbFolderPrefix, defaultModelRef: norm.defaultModelRef,
      defaultEmployeeId: norm.defaultEmployeeId, defaultExecutorId: norm.defaultExecutorId,
      defaultWorkingDir: norm.defaultWorkingDir, memoryMode: norm.memoryMode,
    };
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await updateSessionFolderContext(folder.id, payload, { skipGlobalToast: true });
      sessionFolderStore.upsert(updated);
      message.success(bi(`已保存「${updated.name}」的上下文配置`, `Saved context settings for "${updated.name}"`));
      onSaved?.(updated);
      onClose();
    } catch (err) {
      setSaveError(getErrMsg(err, bi('保存文件夹上下文失败', 'Failed to save folder context')));
    } finally {
      setSaving(false);
    }
  };

  const tab1Errs = Number(Boolean(errors.systemPromptOverride)) + Number(Boolean(errors.kbFolderPrefix)) + Number(Boolean(errors.boundKbDocIds || kbInputError));
  const tab2Errs = Number(Boolean(errors.defaultModelRef)) + Number(Boolean(errors.defaultEmployeeId)) + Number(Boolean(errors.defaultExecutorId)) + Number(Boolean(errors.defaultWorkingDir));

  return (
    <Modal
      open={Boolean(folder)} destroyOnHidden width={620} onCancel={onClose} data-testid="folder-context-modal"
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingRight: 20 }}>
          <SlidersOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {editable ? bi('配置工作区上下文', 'Workspace Context Settings') : bi('查看工作区上下文', 'Workspace Context')}
            {folder ? ` · ${folder.name}` : ''}
          </span>
          {loadingRemote ? <Spin size="small" /> : null}
        </div>
      }
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            {editable ? (
              <Tooltip title={bi('清空所有覆盖项并恢复继承默认', 'Clear all overrides and inherit defaults')}>
                <Button size="small" icon={<UndoOutlined />} disabled={!effective.hasContextOverrides || saving} onClick={() => { dirtyRef.current = true; setKbInput(''); setKbInputError(null); setSaveError(null); setDraft(emptyDraft()); }}>
                  {bi('恢复全部默认', 'Reset defaults')}
                </Button>
              </Tooltip>
            ) : (
              <span style={HINT_STYLE}>{bi('只读预览（仅属主或管理员可修改）', 'Read-only preview (owner or admin only)')}</span>
            )}
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Button onClick={onClose}>{editable ? bi('取消', 'Cancel') : bi('关闭', 'Close')}</Button>
            {editable ? (
              <Button type="primary" data-testid="folder-context-save-btn" loading={saving} onClick={() => void handleSave()}>
                {bi('保存上下文', 'Save context')}
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      {fetchError ? (
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }} message={fetchError}
          action={folder ? <Button size="small" type="link" icon={<ReloadOutlined />} onClick={() => void loadEffectiveContext(folder.id)}>{bi('重试', 'Retry')}</Button> : null}
        />
      ) : null}
      {saveError ? <Alert type="error" showIcon closable onClose={() => setSaveError(null)} style={{ marginBottom: 12 }} message={saveError} /> : null}

      <Tabs
        activeKey={activeTab} onChange={(key) => setActiveTab(key as 'instructions' | 'defaults')} size="small"
        items={[
          {
            key: 'instructions',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <BookOutlined aria-hidden />{bi('指令与知识库', 'Instructions & KB')}
                {tab1Errs > 0 ? <span style={{ color: 'var(--acf-color-danger-text)', fontWeight: 600 }}>({tab1Errs})</span> : null}
              </span>
            ),
            children: (
              <InstructionsKbSection
                draft={draft} errors={errors} kbInput={kbInput} kbInputError={kbInputError} editable={editable} bi={bi}
                onPatch={patchDraft}
                onKbInputChange={(val) => { setKbInput(val); if (kbInputError) setKbInputError(null); }}
                onAddKbDocs={handleAddKbDocs}
                onRemoveKbDoc={(id) => { setKbInputError(null); patchDraft({ boundKbDocIds: draft.boundKbDocIds.filter((x) => x !== id) }); }}
                onClearKbDocs={() => { setKbInputError(null); patchDraft({ boundKbDocIds: [] }); }}
              />
            ),
          },
          {
            key: 'defaults',
            label: (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <RobotOutlined aria-hidden />{bi('默认配置与记忆隔离', 'Defaults & Memory')}
                {tab2Errs > 0 ? <span style={{ color: 'var(--acf-color-danger-text)', fontWeight: 600 }}>({tab2Errs})</span> : null}
              </span>
            ),
            children: <DefaultsMemorySection draft={draft} errors={errors} editable={editable} bi={bi} onPatch={patchDraft} />,
          },
        ]}
      />
      <EffectiveContextPreview effective={effective} bi={bi} />
    </Modal>
  );
}

/* ── 供侧栏使用的紧凑上下文徽标（复用 --acf-* token） ─────────────────── */

export function FolderContextBadge({ folder, bi }: { folder: AgentSessionFolderContextFields; bi: BiFn }) {
  if (!folder.hasContextOverrides) return null;
  const tooltip = buildFolderContextTooltip(folder, bi);
  return (
    <Tooltip title={tooltip} placement="top">
      <span
        data-testid="session-folder-context-badge" aria-label={tooltip}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
          padding: '0 5px', height: 16, borderRadius: 999, fontSize: 10, fontWeight: 500, lineHeight: '14px',
          background: 'var(--acf-color-accent-soft)', border: '1px solid var(--acf-color-accent-line)',
          color: 'var(--acf-color-primary)', transition: PILL_TRANSITION,
        }}
      >
        <DatabaseOutlined style={{ fontSize: 9 }} aria-hidden />
        <span>{bi('上下文', 'Context')}</span>
      </span>
    </Tooltip>
  );
}
