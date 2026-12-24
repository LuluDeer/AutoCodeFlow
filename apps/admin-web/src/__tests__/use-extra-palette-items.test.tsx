/**
 * W4-10 命令面板快捷条目 hook 单测（MemoryRouter 包裹）。
 *
 * 覆盖：条目非空、每项具备现有 StaticAction 必填字段、`to` 路径与导航消费口径一致。
 */
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { zh, en } from '../locales/groups/bundle/bulkOps';
import { useExtraCommandPaletteItems } from '../components/command-palette-sources/useExtraCommandPaletteItems';

i18n.addResourceBundle('zh', 'translation', zh, true, true);
i18n.addResourceBundle('en', 'translation', en, true, true);

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <MemoryRouter>{children}</MemoryRouter>
);

describe('useExtraCommandPaletteItems', () => {
  it('返回非空条目，每项字段齐全，路径与导航消费口径一致', () => {
    const navigateSpy = vi.fn();
    const { result } = renderHook(
      () => useExtraCommandPaletteItems(),
      { wrapper },
    );

    const items = result.current;
    expect(items.length).toBeGreaterThan(0);

    for (const item of items) {
      expect(item.key).toBeTruthy();
      expect(item.id).toBeTruthy();
      expect(item.title).toBeTruthy();
      expect(typeof item.description).toBe('string');
      expect(item.description.length).toBeGreaterThan(0);
      expect(item.to).toBeTruthy();
      expect(item.icon).toBeTruthy();
    }

    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    expect(byId['wave4-todo']?.to).toBe('/me/todo');
    expect(byId['wave4-transfer']?.to).toBe('/asset-transfers');
    expect(byId['wave4-ledger']?.to).toBe('/change-ledger');
    expect(byId['wave4-duty']?.to).toBe('/employee-duty');
    expect(byId['wave4-presets']?.to).toBe('/run-presets');

    // 复刻 CommandPalette 的执行回调：runStaticAction(action) → navigate(action.to)
    navigateSpy(byId['wave4-transfer']!.to!);
    expect(navigateSpy).toHaveBeenCalledWith('/asset-transfers');
  });
});
