import { Spin, Typography } from 'antd';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { CONTROL_CHARS_RE } from '../../utils/control-chars';

/**
 * 任务名校验器（与后端 task-name.constraint.ts 同口径）：
 * 允许任意语言（中文/日文/emoji 均可），只禁控制字符与首尾空白、按码点限长 255。
 */
export function validateTaskName(value: unknown, t: TFunction): Promise<void> {
  if (value === undefined || value === null || value === '') {
    return Promise.resolve(); // 空值交给 required
  }
  if (typeof value !== 'string') {
    return Promise.reject(new Error(t('taskForm.field.name.invalid')));
  }
  if (value !== value.trim()) {
    return Promise.reject(new Error(t('taskForm.field.name.trimmed')));
  }
  // 控制字符（含换行/制表符）：会进日志行与通知标题，伪造结构
  if (CONTROL_CHARS_RE.test(value)) {
    return Promise.reject(new Error(t('taskForm.field.name.controlChars')));
  }
  // 长度按**码点**计，与后端 TASK_NAME_MAX_LENGTH 及 PG varchar(255) 同口径。
  if (Array.from(value).length > 255) {
    return Promise.reject(new Error(t('taskForm.field.name.tooLong')));
  }
  return Promise.resolve();
}

export interface AppSelectNotFoundProps {
  appsLoading: boolean;
  appsCount: number;
  t: TFunction;
}

/**
 * APP-SELECT-01：应用下拉空态三分支。区分「没有应用」与「搜索无命中」——
 * 两者用户要做的动作完全不同（去创建应用 vs 改关键词），混用一个
 * "No data" 会把新用户卡死在空表单前。
 */
export function AppSelectNotFound({
  appsLoading,
  appsCount,
  t,
}: AppSelectNotFoundProps) {
  if (appsLoading) {
    return <Spin size="small" />;
  }
  if (appsCount === 0) {
    return (
      <div
        style={{ padding: '8px 12px', maxWidth: 320 }}
        data-testid="app-select-empty-guide"
      >
        <Typography.Paragraph
          type="secondary"
          style={{ fontSize: 12, marginBottom: 4 }}
        >
          {t('taskForm.field.applicationId.emptyHint')}
        </Typography.Paragraph>
        <Link to="/applications" style={{ fontSize: 12 }}>
          {t('taskForm.field.applicationId.goManage')}
        </Link>
      </div>
    );
  }
  return (
    <Typography.Text
      type="secondary"
      style={{ fontSize: 12, display: 'block', padding: '8px 12px' }}
    >
      {t('taskForm.field.applicationId.noMatch')}
    </Typography.Text>
  );
}
