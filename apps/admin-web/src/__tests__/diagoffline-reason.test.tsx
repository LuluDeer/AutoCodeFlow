import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  OfflineReasonDiagnosis,
  matchesOfflineReasonFilter,
  normalizeOfflineReason,
  type OfflineReasonDiagnosisProps,
} from '../pages/ExecutorListPage';
import zhDiag from '../locales/diagoffline.zh';
import enDiag from '../locales/diagoffline.en';

const t = ((key: string) =>
  (zhDiag as Record<string, string>)[key] ?? key) as OfflineReasonDiagnosisProps['t'];
const LAST_HEARTBEAT = '2026-11-29T03:00:00.000Z';

function renderDiag(props: Omit<OfflineReasonDiagnosisProps, 't'>) {
  return render(<OfflineReasonDiagnosis t={t} {...props} />);
}

afterEach(() => cleanup());

describe('DIAG-OFFLINE 离线原因徽标与诊断动作（组件级）', () => {
  it('manual：主动下线 + 重新上线，不给出心跳超时动作', () => {
    const { container } = renderDiag({
      status: 'offline',
      reason: 'manual',
      lastHeartbeat: LAST_HEARTBEAT,
      consecutiveHeartbeatMisses: 0,
    });

    expect(screen.getByText('主动下线')).toBeTruthy();
    expect(screen.getByText(/建议动作:\s*重新上线/)).toBeTruthy();
    expect(screen.getByText(/最后心跳:\s*\S+/)).toBeTruthy();
    expect(screen.getByText(/连续心跳失败:\s*0/)).toBeTruthy();
    expect(screen.queryByText('检查网络/执行器进程')).toBeNull();
    expect(container.querySelector('.ant-tag-blue')).toBeTruthy();
  });

  it('stale_timeout：心跳超时 + 检查网络/执行器进程', () => {
    const { container } = renderDiag({
      status: 'offline',
      reason: 'stale_timeout',
      lastHeartbeat: LAST_HEARTBEAT,
      consecutiveHeartbeatMisses: 3,
    });

    expect(screen.getByText('心跳超时')).toBeTruthy();
    expect(screen.getByText(/建议动作:\s*检查网络\/执行器进程/)).toBeTruthy();
    expect(screen.getByText(/连续心跳失败:\s*3/)).toBeTruthy();
    expect(container.querySelector('.ant-tag-red')).toBeTruthy();
  });

  it('no_heartbeat_409（后端预留态）：心跳被 409 拒绝 + 检查 token/版本', () => {
    const { container } = renderDiag({
      status: 'offline',
      reason: 'no_heartbeat_409',
      lastHeartbeat: null,
      consecutiveHeartbeatMisses: undefined,
    });

    expect(screen.getByText('心跳被 409 拒绝')).toBeTruthy();
    expect(screen.getByText(/建议动作:\s*检查 token\/版本/)).toBeTruthy();
    expect(screen.getByText(/最后心跳:\s*未知/)).toBeTruthy();
    expect(screen.getByText(/连续心跳失败:\s*未知/)).toBeTruthy();
    expect(container.querySelector('.ant-tag-orange')).toBeTruthy();
  });

  it('null：在线/未知，不误报为确定在线，也不伪造成任何离线原因', () => {
    const { container } = renderDiag({ status: 'offline', reason: null });

    expect(screen.getByText('在线/未知')).toBeTruthy();
    expect(screen.queryByText('在线', { exact: true })).toBeNull();
    expect(screen.getByText(/最后心跳:\s*未知/)).toBeTruthy();
    expect(screen.getByText(/连续心跳失败:\s*未知/)).toBeTruthy();
    expect(screen.getByText(/建议动作:\s*查看执行器日志或重新注册/)).toBeTruthy();
    expect(screen.queryByText('主动下线')).toBeNull();
    expect(screen.queryByText('检查网络/执行器进程')).toBeNull();
    expect(container.querySelector('.ant-tag-default')).toBeTruthy();
  });

  it('在线行只渲染原因徽标，不渲染离线诊断动作', () => {
    renderDiag({ status: 'online', reason: null, lastHeartbeat: LAST_HEARTBEAT });
    expect(screen.getByText('在线/未知')).toBeTruthy();
    expect(screen.queryByText(/建议动作:/)).toBeNull();
    expect(screen.queryByText(/最后心跳:/)).toBeNull();
  });
});

describe('DIAG-OFFLINE 筛选与字典契约', () => {
  it('原因筛选：unknown 命中 null/undefined，no_heartbeat_409 可精确命中', () => {
    expect(normalizeOfflineReason(undefined)).toBe('unknown');
    expect(matchesOfflineReasonFilter(null, 'unknown')).toBe(true);
    expect(matchesOfflineReasonFilter(undefined, 'unknown')).toBe(true);
    expect(matchesOfflineReasonFilter('manual', 'unknown')).toBe(false);
    expect(matchesOfflineReasonFilter('manual', 'stale_timeout')).toBe(false);
    expect(matchesOfflineReasonFilter('no_heartbeat_409', 'no_heartbeat_409')).toBe(true);
    expect(matchesOfflineReasonFilter('manual', undefined)).toBe(true);
  });

  it('zh/en 新字典键集严格一致', () => {
    expect(Object.keys(zhDiag).sort()).toEqual(Object.keys(enDiag).sort());
  });
});
