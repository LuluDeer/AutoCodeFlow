/**
 * W40-11（X-18）：知识文档敏感级标签 —— 前端**最小展示**，不动设计系统。
 *
 * 键名写成静态分支而不是 `t(\`knowledgeBase.sensitivity.${value}\`)`：
 * `scripts/i18n-key-check.mjs` 只识别字面量键，动态键要把文件登记进
 * `dynamicCallFiles` 基线；一个三值枚举不值得为它扩共享基线。
 *
 * 两种渲染：
 *  - 列表（默认）：只在**已标注**时出标签，不给存量行刷一片「未标注」噪音；
 *  - 详情（`showUnmarked`）：未标注也出标签并写明「按内部处理」——详情页是
 *    操作者决定要不要改档位的地方，这里藏起来等于让人看不出「没标过」。
 */
import { Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import type { KbDocSensitivity } from '../types';

interface SensitivityTagProps {
  value: KbDocSensitivity | null;
  /** true ⇒ value 为 null 时也渲染（详情页用）。 */
  showUnmarked?: boolean;
}

export default function SensitivityTag({
  value,
  showUnmarked = false,
}: SensitivityTagProps) {
  const { t } = useTranslation();

  if (!value) {
    if (!showUnmarked) return null;
    return <Tag>{t('knowledgeBase.sensitivity.unmarked')}</Tag>;
  }

  const label =
    value === 'confidential'
      ? t('knowledgeBase.sensitivity.confidential')
      : value === 'public'
        ? t('knowledgeBase.sensitivity.public')
        : t('knowledgeBase.sensitivity.internal');

  return <Tag color={value === 'confidential' ? 'red' : undefined}>{label}</Tag>;
}
