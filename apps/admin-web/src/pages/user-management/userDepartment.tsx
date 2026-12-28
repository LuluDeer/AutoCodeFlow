import type { ReactNode } from 'react';
import type { CreateUserDto, UpdateUserDto, User } from '../../api/users';

/** 用户部门读模型扩展（兼容 OpenAPI 重生成前的局部类型安全）。 */
export type UserWithDepartment = User & {
  department?: string | null;
};

export type CreateUserWithDepartmentDto = CreateUserDto & {
  department?: string | null;
};

export type UpdateUserWithDepartmentDto = UpdateUserDto & {
  department?: string | null;
};

export function readUserDepartment(user: User): string | null {
  const raw = (user as UserWithDepartment).department;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export function normalizeDepartmentInput(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function renderDepartmentCell(user: User, quaternary: string): ReactNode {
  const dept = readUserDepartment(user);
  return dept || <span style={{ color: quaternary }}>—</span>;
}

export function buildUserDepartmentColumn(
  t: (key: string) => string,
  quaternary: string,
) {
  return {
    title: t('users.field.department'),
    dataIndex: 'department',
    key: 'department',
    width: 140,
    ellipsis: true,
    render: (_: unknown, record: User) => renderDepartmentCell(record, quaternary),
  };
}

export function buildCreateUserPayload(values: Record<string, unknown>): CreateUserDto {
  const dept = normalizeDepartmentInput(values.department);
  const dto: CreateUserWithDepartmentDto = {
    ...(values as CreateUserDto),
  };
  if (dept) dto.department = dept;
  else delete dto.department;
  return dto;
}

export function buildUpdateUserPayload(
  values: Record<string, unknown>,
  editing: User,
): UpdateUserDto {
  const dto: UpdateUserWithDepartmentDto = {
    username: values.username as string | undefined,
    email: values.email as string | undefined,
    role: values.role as UpdateUserDto['role'],
  };
  const nextDept = normalizeDepartmentInput(values.department);
  const prevDept = readUserDepartment(editing);
  if (nextDept !== undefined && nextDept !== prevDept) {
    dto.department = nextDept;
  }
  return dto;
}
