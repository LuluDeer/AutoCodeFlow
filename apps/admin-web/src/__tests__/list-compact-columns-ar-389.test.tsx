/**
 * AR-389-01/02：列表 compact 列集合的纯函数契约。
 *
 * 真浏览器像素验收在 `artifacts/verification/client-ui-r26/ar-389-01-03-probe.cjs`；
 * 本文件只钉住「哪些列在哪个档位参与渲染」这一声明层事实。
 */
import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import { buildAuditColumns } from '../pages/audit/auditColumns';
import { buildGrantColumns } from '../pages/agent-grants/GrantColumns';
import { buildSessionColumns } from '../pages/agent-sessions/SessionColumns';
import { buildAiProviderColumns } from '../pages/settings/aiProviderColumns';

const t = i18n.t.bind(i18n) as TFunction;
const keysOf = (columns: Array<{ key?: unknown; dataIndex?: unknown }>) =>
  columns.map((column) => String(column.key ?? column.dataIndex));

describe('AR-389-01/02 list compact columns', () => {
  it('audit：compact 收掉 ID / 资源类型，1440 全列保留', () => {
    const wide = keysOf(buildAuditColumns(t, false, { onViewDetail: () => {} }) as never);
    const compact = keysOf(buildAuditColumns(t, true, { onViewDetail: () => {} }) as never);
    expect(wide).toEqual(['id', 'username', 'action', 'resource', 'resourceId', 'result', 'detail', 'createdAt']);
    expect(compact).toEqual(['username', 'action', 'resourceId', 'result', 'detail', 'createdAt']);
  });

  it('agent grants：compact 收掉发起人 / 批准人，保留操作列', () => {
    const wide = keysOf(buildGrantColumns(t) as never);
    const compact = keysOf(buildGrantColumns(t, { compact: true }) as never);
    expect(wide).toEqual(['session', 'createdBy', 'tool', 'policyState', 'expiresAt', 'decidedBy', 'action']);
    expect(compact).toEqual(['session', 'tool', 'policyState', 'expiresAt', 'action']);
  });

  it('agent sessions：compact 收掉触发来源 / 用量，操作列仍固定右侧', () => {
    const wide = buildSessionColumns(t, { compact: false, pendingApprovalIds: null, onSelect: () => {} });
    const compact = buildSessionColumns(t, { compact: true, pendingApprovalIds: null, onSelect: () => {} });
    expect(keysOf(wide as never)).toEqual(['status', 'title', 'kind', 'triggerSource', 'usage', 'startedAt', 'actions']);
    expect(keysOf(compact as never)).toEqual(['status', 'title', 'kind', 'startedAt', 'actions']);
    const actions = compact.find((column) => column.key === 'actions');
    expect(actions?.fixed).toBe('right');
    expect(actions?.width).toBe(90);
  });

  it('ai providers：compact 收掉模型 / 支持视频，保留操作列', () => {
    const wide = keysOf(buildAiProviderColumns(t, () => {}, () => {}) as never);
    const compact = keysOf(buildAiProviderColumns(t, () => {}, () => {}, true) as never);
    expect(wide).toEqual(['id', 'model', 'baseUrl', 'supportsVideo', 'hasApiKey', 'enabled', 'actions']);
    expect(compact).toEqual(['id', 'baseUrl', 'hasApiKey', 'enabled', 'actions']);
  });
});
