/**
 * Round5 DF：新增文案中英键对齐守卫（i18n 守卫的切片级回归）。
 * 只检查本次新增键；全量静态键覆盖由 npm run lint:i18n 负责。
 */
import { describe, it, expect } from 'vitest';
import zh from '../locales/zh';
import en from '../locales/en';

const NEW_KEYS = [
  'appDeploy.op.ownerOrAdminOnlyApprove',
  'appDeploy.action.applyDeploy',
  'appDeploy.action.submitApply',
  'appDeploy.alert.pendingApprovalOwner',
  'appDeploy.modal.applyTitle',
  'appDeploy.alert.applyIntro',
  'appDeploy.field.applyExecutorId',
  'appDeploy.field.applyExecutorIdHint',
  'appDeploy.placeholder.applyExecutorId',
  'appDeploy.msg.applyExecutorRequired',
  'appDeploy.msg.applyPendingOwner',
  'appDeploy.msg.applyFail',
] as const;

describe('跨用户部署申请文案 zh/en 对齐', () => {
  it.each(NEW_KEYS)('%s 在 zh 与 en 均有非空词条', (key) => {
    const z = (zh as Record<string, unknown>)[key];
    const e = (en as Record<string, unknown>)[key];
    expect(typeof z).toBe('string');
    expect(typeof e).toBe('string');
    expect((z as string).length).toBeGreaterThan(0);
    expect((e as string).length).toBeGreaterThan(0);
    expect(z).not.toBe(e);
  });
});
