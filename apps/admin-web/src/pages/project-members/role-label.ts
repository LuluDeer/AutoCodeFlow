/** R32 · 项目角色标签文案（静态字面量映射：i18n-key-check 不认动态键模板）。 */
import type { TFunction } from 'i18next';
import type { ProjectRole } from '../../api/projects';

export type TFn = TFunction;

export const ROLE_COLOR: Record<ProjectRole, string> = {
  viewer: 'default',
  editor: 'blue',
  admin: 'gold',
};

export const roleLabel = (role: ProjectRole, t: TFn): string => {
  switch (role) {
    case 'viewer':
      return t('projects.role.viewer');
    case 'editor':
      return t('projects.role.editor');
    case 'admin':
      return t('projects.role.admin');
  }
};
