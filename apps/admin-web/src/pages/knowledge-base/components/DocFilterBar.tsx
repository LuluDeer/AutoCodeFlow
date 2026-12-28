/**
 * R40-S4 KB Docs：顶部筛选工具栏（关键词 / 标签 / 可见范围）。
 *
 * 从 KnowledgeBasePage 抽出，避免主函数体触达体量上限；纯受控组件，
 * 状态与翻页重置仍由页面层持有。
 */
import { useTranslation } from 'react-i18next';
import { Input, Select, Space } from 'antd';
import { SearchOutlined } from '@ant-design/icons';

import type { KbDocVisibility } from '../types';

interface DocFilterBarProps {
  keyword: string;
  onKeywordChange: (value: string) => void;
  tag?: string;
  onTagChange: (value?: string) => void;
  allTags: string[];
  visibility?: KbDocVisibility;
  onVisibilityChange: (value?: KbDocVisibility) => void;
}

export default function DocFilterBar({
  keyword,
  onKeywordChange,
  tag,
  onTagChange,
  allTags,
  visibility,
  onVisibilityChange,
}: DocFilterBarProps) {
  const { t } = useTranslation();

  const visibilityOptions = (
    ['private', 'project', 'authenticated'] as const
  ).map((v) => ({ value: v, label: t(`knowledgeBase.visibility.${v}`) }));

  return (
    <Space wrap style={{ marginBottom: 12 }}>
      <Input
        allowClear
        prefix={<SearchOutlined />}
        style={{ width: 240 }}
        placeholder={t('knowledgeBase.keywordPlaceholder')}
        value={keyword}
        onChange={(e) => onKeywordChange(e.target.value)}
      />
      <Select
        allowClear
        style={{ width: 160 }}
        placeholder={t('knowledgeBase.tagPlaceholder')}
        value={tag}
        onChange={(v?: string) => onTagChange(v)}
        options={allTags.map((tg) => ({ value: tg, label: tg }))}
      />
      <Select
        allowClear
        style={{ width: 180 }}
        placeholder={t('knowledgeBase.visibilityPlaceholder')}
        value={visibility}
        onChange={(v?: KbDocVisibility) => onVisibilityChange(v)}
        options={visibilityOptions}
      />
    </Space>
  );
}
