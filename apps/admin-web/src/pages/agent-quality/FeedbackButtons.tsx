/**
 * W6-4：AI 回答反馈按钮（受控组件）。
 *
 * 职责边界：只负责「点赞 / 点踩 + 选原因 + 补评论」这一段的交互与呈现，
 * **不发起请求、不依赖任何页面/store**——提交由调用方在 `onRate` 里做。
 * 因此工作台、会话详情等任何展示 AI 回答的地方都可以直接挂上（Lead 后续接线）。
 *
 * 受控口径：
 *  - 已保存的取值由 `value` 驱动（高亮哪一侧、原因回显）；
 *  - 用户的每一次**确认**都通过 `onRate` 上报完整选择，组件不自行落库；
 *  - 本地 state 只保留「点踩面板是否展开」与「展开中的草稿」，属于纯 UI 状态，
 *    外部 `value` 变化时草稿跟随重填（见 useEffect），不会出现两套事实源。
 */
import { useEffect, useState } from 'react';
import { Button, Checkbox, Input, Space, Typography } from 'antd';
import { DislikeFilled, DislikeOutlined, LikeFilled, LikeOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  FEEDBACK_REASON_LABEL_KEYS,
  FEEDBACK_REASON_TAGS,
  type FeedbackReasonTag,
  type FeedbackSelection,
} from './types';

/** 与后端 `FEEDBACK_REASON_TAGS_MAX` / 迁移 CHECK 同口径。 */
const MAX_REASONS = 5;
/** 与后端 `FEEDBACK_COMMENT_MAX`（comment varchar(1000)）同口径。 */
const MAX_COMMENT = 1000;

export interface FeedbackButtonsProps {
  /** 已保存的反馈（无 = 尚未评价）。 */
  value?: FeedbackSelection | null;
  /** 用户确认一次评价时回调；调用方负责提交与失败处理。 */
  onRate: (next: FeedbackSelection) => void;
  /** 提交中：禁用按钮，避免重复点击。 */
  submitting?: boolean;
  /** 整体禁用（如回答尚未生成完）。 */
  disabled?: boolean;
  /** 测试锚点（可选）。 */
  testId?: string;
}

export default function FeedbackButtons({
  value = null,
  onRate,
  submitting = false,
  disabled = false,
  testId,
}: FeedbackButtonsProps) {
  const { t } = useTranslation();
  const [panelOpen, setPanelOpen] = useState(false);
  const [draftReasons, setDraftReasons] = useState<FeedbackReasonTag[]>([]);
  const [draftComment, setDraftComment] = useState('');

  // 外部取值变化（提交成功回写 / 切换回答）时把草稿对齐到已保存值，
  // 避免面板里还留着上一条回答的原因与评论。
  useEffect(() => {
    setDraftReasons(value?.rating === 'down' ? [...value.reasonTags] : []);
    setDraftComment(value?.comment ?? '');
  }, [value]);

  const isUp = value?.rating === 'up';
  const isDown = value?.rating === 'down';

  const handleUp = () => {
    setPanelOpen(false);
    onRate({ rating: 'up', reasonTags: [], comment: value?.comment ?? '' });
  };

  const handleToggleDown = () => {
    if (isDown && !panelOpen) {
      // 已点踩时再点一次：展开面板供修改原因 / 评论。
      setDraftReasons([...value.reasonTags]);
      setDraftComment(value.comment);
      setPanelOpen(true);
      return;
    }
    setPanelOpen((prev) => !prev);
  };

  const toggleReason = (tag: FeedbackReasonTag, checked: boolean) => {
    setDraftReasons((prev) => {
      if (checked) {
        if (prev.includes(tag) || prev.length >= MAX_REASONS) return prev;
        return [...prev, tag];
      }
      return prev.filter((item) => item !== tag);
    });
  };

  const handleSubmitDown = () => {
    onRate({
      rating: 'down',
      reasonTags: draftReasons,
      comment: draftComment.trim(),
    });
    setPanelOpen(false);
  };

  return (
    <div data-testid={testId ?? 'agent-feedback-buttons'}>
      <Space orientation="horizontal" size="small" wrap>
        <Button
          size="small"
          type={isUp ? 'primary' : 'default'}
          icon={isUp ? <LikeFilled /> : <LikeOutlined />}
          aria-pressed={isUp}
          aria-label={t('agentQuality.feedback.up')}
          disabled={disabled || submitting}
          loading={submitting && isUp}
          onClick={handleUp}
        >
          {t('agentQuality.feedback.up')}
        </Button>
        <Button
          size="small"
          danger={isDown}
          type={isDown ? 'primary' : 'default'}
          icon={isDown ? <DislikeFilled /> : <DislikeOutlined />}
          aria-pressed={isDown}
          aria-expanded={panelOpen}
          aria-label={t('agentQuality.feedback.down')}
          disabled={disabled || submitting}
          onClick={handleToggleDown}
        >
          {t('agentQuality.feedback.down')}
        </Button>
      </Space>

      {panelOpen ? (
        <div
          style={{ marginTop: 8, padding: 12, border: '1px solid var(--color-border)', borderRadius: 8 }}
        >
          <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
            {t('agentQuality.feedback.reasons')}
          </Typography.Text>
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            {FEEDBACK_REASON_TAGS.map((tag) => {
              const checked = draftReasons.includes(tag);
              return (
                <Checkbox
                  key={tag}
                  checked={checked}
                  // 满 5 项后只锁未选项：已选项必须仍可取消，否则用户被卡死。
                  disabled={!checked && draftReasons.length >= MAX_REASONS}
                  onChange={(e) => toggleReason(tag, e.target.checked)}
                >
                  {t(FEEDBACK_REASON_LABEL_KEYS[tag])}
                </Checkbox>
              );
            })}
          </Space>
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
            {t('agentQuality.feedback.maxReasons')}
          </Typography.Text>

          <Typography.Text strong style={{ display: 'block', margin: '10px 0 6px' }}>
            {t('agentQuality.feedback.comment')}
          </Typography.Text>
          <Input.TextArea
            value={draftComment}
            maxLength={MAX_COMMENT}
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder={t('agentQuality.feedback.commentPlaceholder')}
            onChange={(e) => setDraftComment(e.target.value)}
          />

          <Space orientation="horizontal" size="small" style={{ marginTop: 8 }}>
            <Button
              size="small"
              type="primary"
              loading={submitting}
              disabled={disabled}
              onClick={handleSubmitDown}
            >
              {t('agentQuality.feedback.down')}
            </Button>
            <Button size="small" disabled={submitting} onClick={() => setPanelOpen(false)}>
              {t('common.cancel')}
            </Button>
          </Space>
        </div>
      ) : null}
    </div>
  );
}
