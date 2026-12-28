import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

import i18n from '../../../i18n';
import FeedbackButtons from '../FeedbackButtons';
import {
  FEEDBACK_REASON_LABEL_KEYS,
  FEEDBACK_REASON_TAGS,
  type FeedbackReasonTag,
} from '../types';
import agentQualityZh from '../../../locales/groups/agentQuality.zh';
import agentQualityEn from '../../../locales/groups/agentQuality.en';

/**
 * W15-4：差评原因机器码扩展（security / stability / cost）。
 *
 * 覆盖：
 *  (a) 机器码顺序（新增三项，other 保持最后）与前端类型数组同步；
 *  (b) 每个机器码都能映射到 zh/en 成对词条；
 *  (c) FeedbackButtons 按数组渲染全部选项，并按机器码回调 onRate；
 *  (d) 最多选 5 项时未选项禁用，已选项仍可取消。
 */

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

describe('W15-4 差评原因机器码扩展', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh');
  });

  afterEach(() => {
    cleanup();
  });

  it('机器码顺序：security / stability / cost 追加在 format 之后，other 保持最后', () => {
    expect(FEEDBACK_REASON_TAGS).toEqual([
      'irrelevant',
      'incorrect',
      'slow',
      'verbose',
      'format',
      'security',
      'stability',
      'cost',
      'other',
    ]);
  });

  it('每个机器码都有 zh/en 成对标签键，新增标签文案已落地', () => {
    const zh = agentQualityZh as Record<string, string>;
    const en = agentQualityEn as Record<string, string>;

    for (const tag of FEEDBACK_REASON_TAGS) {
      const key = FEEDBACK_REASON_LABEL_KEYS[tag];
      expect(key).toBeTruthy();
      expect(zh[key], `${key} 缺 zh 词条`).toBeTruthy();
      expect(en[key], `${key} 缺 en 词条`).toBeTruthy();
    }

    expect(Object.keys(agentQualityEn).sort()).toEqual(
      Object.keys(agentQualityZh).sort(),
    );
    expect(zh['agentQuality.reason.security']).toBe('安全/权限');
    expect(zh['agentQuality.reason.stability']).toBe('服务稳定性');
    expect(zh['agentQuality.reason.cost']).toBe('资源成本');
    expect(en['agentQuality.reason.security']).toBe('Security & permissions');
    expect(en['agentQuality.reason.stability']).toBe('Service stability');
    expect(en['agentQuality.reason.cost']).toBe('Resource cost');
  });

  it('FeedbackButtons 渲染全部原因选项并按机器码回调', () => {
    const onRate = vi.fn();
    render(<FeedbackButtons onRate={onRate} />);

    fireEvent.click(screen.getByRole('button', { name: '踩' }));

    for (const label of [
      '答非所问',
      '事实错误',
      '太慢',
      '太啰嗦',
      '格式差',
      '安全/权限',
      '服务稳定性',
      '资源成本',
      '其他',
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }

    fireEvent.click(screen.getByLabelText('安全/权限'));
    fireEvent.click(screen.getByLabelText('服务稳定性'));
    fireEvent.click(screen.getByLabelText('资源成本'));

    const buttons = screen.getAllByRole('button', { name: '踩' });
    fireEvent.click(buttons[buttons.length - 1]);

    expect(onRate).toHaveBeenCalledWith({
      rating: 'down',
      reasonTags: ['security', 'stability', 'cost'],
      comment: '',
    });
  });

  it('选满 5 项后未选项禁用，已选项仍可取消', () => {
    const onRate = vi.fn();
    render(<FeedbackButtons onRate={onRate} />);

    fireEvent.click(screen.getByRole('button', { name: '踩' }));

    const selected: FeedbackReasonTag[] = [
      'slow',
      'verbose',
      'security',
      'stability',
      'cost',
    ];
    const labelOf: Record<FeedbackReasonTag, string> = {
      irrelevant: '答非所问',
      incorrect: '事实错误',
      slow: '太慢',
      verbose: '太啰嗦',
      format: '格式差',
      security: '安全/权限',
      stability: '服务稳定性',
      cost: '资源成本',
      other: '其他',
    };

    for (const tag of selected) {
      fireEvent.click(screen.getByLabelText(labelOf[tag]));
    }

    const other = screen.getByLabelText('其他') as HTMLInputElement;
    expect(other.disabled).toBe(true);
    const slow = screen.getByLabelText('太慢') as HTMLInputElement;
    expect(slow.disabled).toBe(false);

    fireEvent.click(screen.getByLabelText('太慢'));
    const buttons = screen.getAllByRole('button', { name: '踩' });
    fireEvent.click(buttons[buttons.length - 1]);

    expect(onRate).toHaveBeenCalledWith({
      rating: 'down',
      reasonTags: ['verbose', 'security', 'stability', 'cost'],
      comment: '',
    });
  });
});
