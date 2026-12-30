import { describe, it, expect } from 'vitest';
import {
  TAB_DENSITY_COMPACT_MIN_PX,
  TAB_DENSITY_FULL_MIN_PX,
  tabDensityForStripWidth,
  tabDensityForWidth,
} from './tab-density';

describe('tab-density - three-tier tab density (R16 pattern)', () => {
  it('threshold constants: full >= 132px / icon <= 60px', () => {
    expect(TAB_DENSITY_FULL_MIN_PX).toBe(132);
    expect(TAB_DENSITY_COMPACT_MIN_PX).toBe(60);
  });

  it('tabDensityForWidth: 132 -> full, 60/61 boundary, invalid falls back to icon', () => {
    expect(tabDensityForWidth(200)).toBe('full');
    expect(tabDensityForWidth(132)).toBe('full');
    expect(tabDensityForWidth(131.9)).toBe('compact');
    expect(tabDensityForWidth(61)).toBe('compact');
    expect(tabDensityForWidth(60)).toBe('icon');
    expect(tabDensityForWidth(59)).toBe('icon');
    expect(tabDensityForWidth(0)).toBe('icon');
    expect(tabDensityForWidth(Number.NaN)).toBe('icon');
  });

  it('tabDensityForStripWidth: unmeasured (0 / invalid) falls back to full; tiers by average width per tab', () => {
    expect(tabDensityForStripWidth(0, 4)).toBe('full');
    expect(tabDensityForStripWidth(Number.NaN, 4)).toBe('full');
    expect(tabDensityForStripWidth(800, 0)).toBe('full');
    expect(tabDensityForStripWidth(1200, 8)).toBe('full'); // 150
    expect(tabDensityForStripWidth(800, 8)).toBe('compact'); // 100
    expect(tabDensityForStripWidth(400, 8)).toBe('icon'); // 50
  });
});
