export type CockpitSection = 'clones' | 'decisions' | 'work-items' | 'org';

export const COCKPIT_SECTIONS: readonly CockpitSection[] = [
  'clones',
  'decisions',
  'work-items',
  'org',
];

export const COCKPIT_DEFAULT_SECTION: CockpitSection = 'clones';

export function normalizeCockpitSection(raw: string | null): CockpitSection {
  return COCKPIT_SECTIONS.includes(raw as CockpitSection)
    ? (raw as CockpitSection)
    : COCKPIT_DEFAULT_SECTION;
}

/** 驾驶舱 URL 键：值与 section 同名，便于刷新恢复与深链复制。 */
export const COCKPIT_SECTION_PARAM = 'section';

/** 分身台账行（前端只读形状）；卡片与表格共用，避免两处各写一份。 */
export type CloneStatus = 'provisioning' | 'active' | 'paused' | 'revoked';

export interface EmployeeCloneRow {
  id: string;
  employeeId: string;
  ownerUserId: number;
  ownerUsername?: string | null;
  ownerEmail?: string | null;
  status: CloneStatus;
  lastActiveAt?: string | null;
  createdAt: string;
}
