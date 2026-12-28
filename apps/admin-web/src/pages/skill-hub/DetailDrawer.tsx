/**
 * R40-S7：能力详情抽屉。
 *
 * 完整说明 / manifest 安全展示（只读 JSON 文本，不渲染 HTML）、版本与可见范围、
 * 收藏切换、评价列表 + 写评价（星级 1-5 + 评论）、安装 / 升级按钮。
 */
import { useState } from 'react';
import { formatDateTime } from '../../utils/timeFormat';
import {
  Alert,
  Button,
  Descriptions,
  Drawer,
  Input,
  Rate,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { skillHubApi } from './api';
import type { InstallationItem, SkillHubCapability } from './types';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

const { Text, Paragraph } = Typography;
const { TextArea } = Input;

interface DetailDrawerProps {
  capKey: string | null;
  favored: boolean;
  installRow?: InstallationItem;
  onClose: () => void;
  onToggleFavorite: (cap: SkillHubCapability) => void;
  onInstall: (cap: SkillHubCapability) => void;
  onReviewChanged: () => void;
}

const REVIEW_PAGE_SIZE = 20;

export function DetailDrawer({
  capKey,
  favored,
  installRow,
  onClose,
  onToggleFavorite,
  onInstall,
  onReviewChanged,
}: DetailDrawerProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');

  const detail = useQuery({
    queryKey: ['skillHub', 'detail', capKey],
    enabled: capKey !== null,
    queryFn: () => skillHubApi.detail(capKey as string),
  });

  const reviews = useQuery({
    queryKey: ['skillHub', 'reviews', capKey, REVIEW_PAGE_SIZE],
    enabled: capKey !== null,
    queryFn: ({ signal }) =>
      skillHubApi.reviews(capKey as string, 1, REVIEW_PAGE_SIZE, signal),
  });

  const submitReview = useMutation({
    mutationFn: () =>
      skillHubApi.submitReview(capKey as string, {
        rating,
        comment: comment.trim() || undefined,
      }),
    onSuccess: () => {
      message.success(t('skillHub.review.submitSuccess'));
      setRating(0);
      setComment('');
      void queryClient.invalidateQueries({
        queryKey: ['skillHub', 'reviews', capKey],
      });
      onReviewChanged();
    },
    onError: (err) => showApiError(err, t('skillHub.review.submitFailed')),
  });

  const cap = detail.data;
  const reviewItems = reviews.data?.items ?? [];
  const summary = reviews.data?.summary;
  const updateAvailable = installRow?.updateAvailable ?? false;

  const kindLabel = (kind: string): string => {
    const key = `skillHub.kind.${kind}`;
    const translated = t(key);
    return translated === key ? kind : translated;
  };

  return (
    <Drawer
      open={capKey !== null}
      onClose={onClose}
      size={520}
      title={cap?.label ?? t('skillHub.detail.title')}
      data-testid="skill-hub-detail-drawer"
    >
      {detail.error ? (
        <Alert type="error" showIcon title={t('skillHub.detail.notFound')} />
      ) : null}

      {cap ? (
        <div className="sys-form-stack">
          <div className="skill-hub-detail-head">
            <Space size={8} wrap>
              <Tag color="blue">{kindLabel(cap.kind)}</Tag>
              <Text type="secondary" className="sys-mono">
                v{cap.version}
              </Text>
              <Tag>{t(`skillHub.visibility.${cap.visibility}`)}</Tag>
            </Space>
            <Button
              type="text"
              onClick={() => onToggleFavorite(cap)}
              data-testid={`skill-hub-detail-fav-${cap.key}`}
            >
              {favored
                ? t('skillHub.detail.favorited')
                : t('skillHub.detail.favorite')}
            </Button>
          </div>

          <Paragraph type="secondary">
            {cap.description || t('skillHub.card.noDescription')}
          </Paragraph>

          <Descriptions column={1} size="small" bordered={false}>
            <Descriptions.Item label={t('skillHub.detail.key')}>
              <Text className="sys-mono">{cap.key}</Text>
            </Descriptions.Item>
            <Descriptions.Item label={t('skillHub.detail.source')}>
              {cap.source?.type ?? '—'}
              {cap.source?.ref ? ` · ${cap.source.ref}` : ''}
            </Descriptions.Item>
            {cap.owner ? (
              <Descriptions.Item label={t('skillHub.detail.owner')}>
                {cap.owner}
              </Descriptions.Item>
            ) : null}
          </Descriptions>

          <div>
            <Text strong>{t('skillHub.detail.manifest')}</Text>
            <pre className="sys-code" data-testid="skill-hub-detail-manifest">
              {JSON.stringify(cap.manifest ?? {}, null, 2)}
            </pre>
          </div>

          <div>
            <Space size={8} align="center">
              <Text strong>{t('skillHub.detail.reviews')}</Text>
              {summary && summary.count > 0 ? (
                <Text type="secondary">
                  {t('skillHub.card.rating', {
                    avg: summary.averageRating,
                    count: summary.count,
                  })}
                </Text>
              ) : (
                <Text type="secondary">{t('skillHub.detail.reviewEmpty')}</Text>
              )}
            </Space>

            <div className="skill-hub-review-form">
              <Rate
                value={rating}
                onChange={(value) => setRating(value)}
                data-testid="skill-hub-review-rating"
              />
              <TextArea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                rows={3}
                maxLength={500}
                placeholder={t('skillHub.detail.commentPlaceholder')}
                data-testid="skill-hub-review-comment"
              />
              <Button
                type="primary"
                size="small"
                loading={submitReview.isPending}
                disabled={rating < 1}
                onClick={() => submitReview.mutate()}
                data-testid="skill-hub-review-submit"
              >
                {t('skillHub.detail.submitReview')}
              </Button>
            </div>

            {reviews.isLoading ? (
              <Text type="secondary">{t('skillHub.detail.loading')}</Text>
            ) : reviewItems.length === 0 ? (
              <Text type="secondary">{t('skillHub.detail.reviewEmpty')}</Text>
            ) : (
              <div className="skill-hub-review-list">
                {reviewItems.map((review) => (
                  <div className="skill-hub-review-item" key={review.id}>
                    <Space size={8} align="center">
                      <Rate
                        disabled
                        value={review.rating}
                        style={{ fontSize: 12 }}
                      />
                      <Text strong>{review.userName}</Text>
                      <Text type="secondary">
                        {formatDateTime(review.createdAt)}
                      </Text>
                    </Space>
                    {review.comment ? <div>{review.comment}</div> : null}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="skill-hub-detail-foot">
            <Button
              type="primary"
              loading={installRow ? false : undefined}
              disabled={!!installRow && !updateAvailable}
              onClick={() => onInstall(cap)}
              data-testid={`skill-hub-detail-install-${cap.key}`}
            >
              {updateAvailable
                ? t('skillHub.card.upgrade')
                : installRow
                  ? t('skillHub.card.installed')
                  : t('skillHub.card.install')}
            </Button>
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}
