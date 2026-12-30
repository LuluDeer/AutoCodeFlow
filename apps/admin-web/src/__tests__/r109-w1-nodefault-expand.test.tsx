import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * R109-W1: expand opt-in noDefaultButton to remaining irreversible deletions.
 * Each case pins the exact confirm call block by its unique title key so a
 * stray noDefaultButton elsewhere cannot satisfy the guard.
 */
interface Site {
  file: string;
  titleKey: string;
  helper: 'confirmDanger' | 'dangerPopconfirm';
  irreversibleReason: string;
}

const SITES: Site[] = [
  { file: 'pages/ExecutorPackagesPage.tsx', titleKey: 'execPkg.batchDeleteConfirm', helper: 'confirmDanger', irreversibleReason: 'execPkg.batchDeleteConfirmDesc: 此操作不可撤销' },
  { file: 'pages/settings/ApiKeysSettings.tsx', titleKey: 'apiKeys.revokeConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'apiKeys.revokeConfirm: 吊销后无法恢复' },
  { file: 'pages/NodeManagementPage.tsx', titleKey: 'nodes.revokeConfirmTitle', helper: 'confirmDanger', irreversibleReason: 'nodes.revokeConfirmDesc: 吊销不可恢复' },
  { file: 'pages/settings/aiProviderColumns.tsx', titleKey: 'aiProviders.deleteConfirm', helper: 'confirmDanger', irreversibleReason: 'aiProviders.deleteConfirm: 密钥一并清除' },
  { file: 'pages/kb-shares/KbSharesPanel.tsx', titleKey: 'kbShares.deleteConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'kbShares.deleteConfirm: 分享链接不可恢复' },
  { file: 'pages/guardrails/GuardrailsPanel.tsx', titleKey: 'guardrails.deleteConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'guardrails.deleteConfirm: 删除后不可恢复' },
  { file: 'pages/approval-delegations/ApprovalDelegationsPage.tsx', titleKey: 'approvalDelegations.deleteConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'approvalDelegations.deleteConfirm: 删除后不可恢复' },
  { file: 'pages/data-retention/DataRetentionPanel.tsx', titleKey: 'dataRetention.holds.releaseConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'dataRetention.holds.releaseConfirm: 解除后数据可能被清理删除' },
  { file: 'pages/data-retention/DataRetentionPanel.tsx', titleKey: 'dataRetention.sweep.realConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'dataRetention.sweep.realConfirm: 此操作不可逆，将真实删除过期数据' },
  { file: 'pages/executions/execTableColumns.tsx', titleKey: 'execs.killConfirm', helper: 'dangerPopconfirm', irreversibleReason: 'execs.killConfirmRunningDesc: 终止后执行将中断且不可恢复' },
];

function callBlock(src: string, helper: string, titleKey: string): string {
  const lines = src.split('\n');
  const idx = lines.findIndex((line) => line.includes(titleKey));
  expect(idx, `${helper} ${titleKey}`).toBeGreaterThan(-1);
  const start = Math.max(0, idx - 4);
  const end = Math.min(lines.length, idx + 14);
  return lines.slice(start, end).join('\n');
}

describe('R109-W1 — noDefaultButton on irreversible confirm sites', () => {
  it.each(SITES)('$file :: $titleKey ($irreversibleReason)', ({ file, titleKey, helper }) => {
    const src = readFileSync(path.resolve(process.cwd(), 'src', file), 'utf8');
    const block = callBlock(src, helper, titleKey);
    expect(block, `${helper}({ ... ${titleKey} ... })`).toContain(`${helper}({`);
    expect(block, `${file}: ${titleKey}`).toContain('noDefaultButton: true');
  });

  it('keeps helpers opt-in (no global default change)', () => {
    for (const helper of ['confirmDanger.ts', 'dangerPopconfirm.ts']) {
      const src = readFileSync(path.resolve(process.cwd(), 'src/utils', helper), 'utf8');
      expect(src, helper).toContain('noDefaultButton?: boolean');
    }
  });
});
