import { act, cleanup, render } from '@testing-library/react';
import { createInstance } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import shellEn from '../../../locales/groups/shell.en';
import shellZh from '../../../locales/groups/shell.zh';
import { formatDateTime, formatDuration } from '../../../utils/timeFormat';
import { GraphStatusLabel } from '../components/Labels';
import { displayDuration, displayTime } from '../view';

beforeEach(() => {
  vi.stubGlobal('__ACF_I18N__', i18n);
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('zh');
});

describe('编排读面格式化', () => {
  it('绝对时间与站内格式、本地时区一致，按语言切换且正确解析输入时区', async () => {
    const iso = '2026-12-14T23:40:19.000Z';
    const sameTime = '2026-12-15T07:40:19+08:00';
    const zh = displayTime(iso);
    expect(zh).toBe(formatDateTime(iso));
    expect(zh).not.toBe(iso);
    await i18n.changeLanguage('en');
    expect(displayTime(sameTime)).toBe(formatDateTime(iso));
    expect(displayTime(iso)).not.toBe(zh);
    await i18n.changeLanguage('zh');
    expect(displayTime(sameTime)).toBe(zh);
  });

  it('无效日期与时长显示占位，零时长与负时钟偏差不等同未知值', () => {
    for (const value of [undefined, null, '', 'not-a-date']) expect(displayTime(value)).toBe('—');
    for (const ms of [undefined, null, NaN, Infinity, -Infinity]) expect(displayDuration(ms)).toBe('—');
    expect(displayDuration(-1)).toBe('0ms');
    expect(displayDuration(0)).toBe('0ms');
    expect(displayDuration(17)).toBe('17ms');
  });

  it('仅加载首屏 shell 词典时，秒、分、小时与站内中英时长一致', async () => {
    const shell = createInstance();
    await shell.init({ lng: 'zh', resources: { zh: { translation: shellZh }, en: { translation: shellEn } } });
    vi.stubGlobal('__ACF_I18N__', shell);
    const times = [999, 1_500, 60_000, 62_000, 3_600_000, 3_725_000];
    expect(times.map(displayDuration)).toEqual(['999ms', '1.5秒', '1分0秒', '1分2秒', '1小时0分', '1小时2分']);
    expect(times.map(displayDuration)).toEqual(times.map((ms) => formatDuration(ms)));
    await shell.changeLanguage('en');
    await i18n.changeLanguage('en');
    expect(times.map(displayDuration)).toEqual(['999ms', '1.5s', '1m 0s', '1m 2s', '1h 0m', '1h 2m']);
    expect(times.map(displayDuration)).toEqual(times.map((ms) => formatDuration(ms)));
  });

  it('缺少 i18n 桥时，时长仍可读且不输出裸键', () => {
    vi.stubGlobal('__ACF_I18N__', undefined);
    expect([1_500, 62_000, 3_725_000].map(displayDuration)).toEqual(['1.5s', '1m 2s', '1h 2m']);
  });

  it.each([
    ['active', '已启用', 'Active'],
    ['archived', '已归档', 'Archived'],
    ['running', '未知状态', 'Unknown state'],
  ])('图定义状态 %s 随语言切换，不借用运行状态', async (status, zh, en) => {
    const { container } = render(<GraphStatusLabel status={status} />);
    expect(container.textContent).toBe(zh);
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(container.textContent).toBe(en);
  });
});
