/**
 * 应用「所属项目」候选：默认项目 + projectsApi.list() 返回的项目列表。
 *
 * 写面契约（application.dto.ts ApplicationProjectIdConstraint）：默认项目用
 * `'default'` 字面量，服务层再映射成 DEFAULT_PROJECT_ID（版本位 0 的 UUID，
 * 会被 class-validator 的 `@IsUUID()` 拒绝，故**不能**直接下发给后端）。
 * `projectsApi.list()` 已包含默认项目行，这里按 id 去重；读面 null / 默认 UUID
 * 一并归一成 `'default'` 表单值。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { projectsApi, type ProjectViewRow } from '../../api/projects';
import { DEFAULT_PROJECT_ID } from '../../constants/project';

export interface ApplicationProjectOption {
  value: string;
  label: string;
}

export const APPLICATION_PROJECT_DEFAULT = 'default';

/** 读面 projectId（null / 默认 UUID）→ 表单值 `'default'`；其余 UUID 原样返回。 */
export function toApplicationProjectFormValue(projectId?: string | null): string {
  return !projectId || projectId === DEFAULT_PROJECT_ID
    ? APPLICATION_PROJECT_DEFAULT
    : projectId;
}

export function useApplicationProjectOptions(enabled = true) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<ProjectViewRow[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const fn = (projectsApi as { list?: typeof projectsApi.list }).list;
    if (typeof fn !== 'function') return;
    void Promise.resolve(fn())
      .then((rows) => {
        if (!cancelled) setProjects(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!cancelled) setProjects([]);
      });
    return () => { cancelled = true; };
  }, [enabled]);

  const defaultLabel = t('appList.field.projectDefault');
  const options: ApplicationProjectOption[] = [
    { value: APPLICATION_PROJECT_DEFAULT, label: defaultLabel },
    ...projects
      .filter((p) => p && p.id && p.id !== DEFAULT_PROJECT_ID)
      .map((p) => ({ value: p.id, label: p.name })),
  ];
  const labelOf = (projectId?: string | null) =>
    toApplicationProjectFormValue(projectId) !== APPLICATION_PROJECT_DEFAULT
      ? projects.find((p) => p.id === projectId)?.name ?? projectId ?? ''
      : defaultLabel;

  return { options, labelOf };
}
