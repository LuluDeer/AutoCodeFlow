/**
 * Wave 42 AUTO-1：精选自动化模板画廊弹窗（"Start from Recipe"）。
 *
 * 拉取 `GET /api/personal-automations/recipes` 的 6 条内置模板，展示中英双语
 * 名称 / 描述与触发器 / 动作标签；点击「Use recipe」把 trigger + action 预填进
 * 规则编辑器。模板只做预填，不直接落库。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Empty,
  Modal,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import StateError from '../../components/StateError';
import { actionTypeLabel, triggerTypeLabel } from './labels';
import { listPersonalAutomationRecipes } from './personalAutomationsExtras.api';
import type { PersonalAutomationRecipe } from './types';

interface PersonalAutomationRecipesModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (recipe: PersonalAutomationRecipe) => void;
}

export default function PersonalAutomationRecipesModal({
  open,
  onClose,
  onSelect,
}: PersonalAutomationRecipesModalProps) {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.language ?? '').toLowerCase().startsWith('zh');

  const [recipes, setRecipes] = useState<PersonalAutomationRecipe[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listPersonalAutomationRecipes(signal);
      setRecipes(data.items ?? []);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      setLoadError(error);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [open, load]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={820}
      destroyOnHidden
      title={t('personalAutomations.recipes.title')}
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <Typography.Text type="secondary">
          {t('personalAutomations.recipes.intro')}
        </Typography.Text>

        {loadError ? (
          <StateError error={loadError} onRetry={() => void load()} />
        ) : loading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 32 }}>
            <Spin />
          </div>
        ) : recipes.length === 0 ? (
          <Empty description={t('personalAutomations.recipes.empty')} />
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
              gap: 16,
            }}
          >
            {recipes.map((recipe) => {
              const title = isZh ? recipe.name : recipe.nameEn;
              const description = isZh ? recipe.description : recipe.descriptionEn;
              return (
                <Card
                  key={recipe.id}
                  size="small"
                  title={title}
                  extra={
                    <Tag color="blue">{actionTypeLabel(t, recipe.actionType)}</Tag>
                  }
                  actions={[
                    <Button
                      key="use"
                      type="link"
                      onClick={() => onSelect(recipe)}
                      aria-label={t('personalAutomations.recipes.useRecipeAria', { title })}
                    >
                      {t('personalAutomations.recipes.useRecipe')}
                    </Button>,
                  ]}
                >
                  <Space orientation="vertical" size="small" style={{ width: '100%' }}>
                    <Space wrap size="small">
                      <Tag>{triggerTypeLabel(t, recipe.triggerType)}</Tag>
                      {recipe.requiresWebhookToken ? (
                        <Tag color="orange">{t('personalAutomations.recipes.webhookTokenRequired')}</Tag>
                      ) : null}
                    </Space>
                    <Typography.Paragraph
                      type="secondary"
                      style={{ marginBottom: 0 }}
                      ellipsis={{ rows: 3, expandable: true }}
                    >
                      {description}
                    </Typography.Paragraph>
                    {recipe.promptVariables && recipe.promptVariables.length > 0 ? (
                      <Space wrap size={4}>
                        {recipe.promptVariables.map((variable) => (
                          <Tag key={variable} style={{ marginInlineEnd: 0 }}>
                            {variable}
                          </Tag>
                        ))}
                      </Space>
                    ) : null}
                  </Space>
                </Card>
              );
            })}
          </div>
        )}
      </Space>
    </Modal>
  );
}