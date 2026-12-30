import { describe, it, expect } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import i18n from '../i18n';
import changeLedgerZh from '../locales/groups/changeLedger.zh';
import DiffFieldsTable from '../pages/change-ledger/DiffFieldsTable';

describe('DiffFieldsTable display budget', () => {
  it('renders short values unchanged and bounds over-long values with head and tail', () => {
    i18n.addResourceBundle('zh', 'translation', changeLedgerZh, true, true);
    i18n.changeLanguage('zh');
    const head = 'A'.repeat(280);
    const tail = 'Z'.repeat(120);
    const huge = `${head}${'M'.repeat(500)}${tail}`;
    try {
      render(
        <DiffFieldsTable
          diffFields={[
            { field: 'short', before: '旧标题', after: '新标题', changeType: 'changed' },
            { field: 'huge', before: null, after: huge, changeType: 'added' },
          ]}
        />,
      );
      expect(screen.getByText('旧标题')).toBeTruthy();
      expect(screen.getByText('新标题')).toBeTruthy();
      expect(screen.getByText('null')).toBeTruthy();
      const cells = document.querySelectorAll('td');
      const text = Array.from(cells).map((cell) => cell.textContent ?? '').join('\n');
      expect(text).toContain('…');
      expect(text).toContain(head);
      expect(text).toContain(tail);
      expect(text).not.toContain('MMMMM');
    } finally {
      cleanup();
    }
  });
});