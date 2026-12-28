import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 指令片段可见范围封闭枚举：private 仅属主本人可见可改；team 团队共享（全员可读可用，改删仅属主或管理员）。 */
export const PROMPT_SNIPPET_SCOPES = ["private", "team"] as const;
export type PromptSnippetScope = (typeof PROMPT_SNIPPET_SCOPES)[number];

/** 列表查询范围过滤：all = 当前用户私有 + 全部团队共享。 */
export const PROMPT_SNIPPET_QUERY_SCOPES = ["all", "private", "team"] as const;
export type PromptSnippetQueryScope =
  (typeof PROMPT_SNIPPET_QUERY_SCOPES)[number];

/** 参数表单控件类型封闭枚举（缺省视为普通单行文本 `text`，完全向后兼容）。 */
export const PROMPT_SNIPPET_VARIABLE_TYPES = [
  "text",
  "textarea",
  "select",
  "number",
  "date",
  "boolean",
] as const;
export type PromptSnippetVariableType =
  (typeof PROMPT_SNIPPET_VARIABLE_TYPES)[number];

/** 片段占位符变量声明（持久化在 `prompt_snippets.variables` jsonb 列）。 */
export interface PromptSnippetVariable {
  name: string;
  label?: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
  type?: PromptSnippetVariableType;
  options?: string[];
  min?: number;
  max?: number;
  pattern?: string;
}

/**
 * `prompt_snippets` 表：服务端持久化企业指令片段 / 参数化 Playbook 库。
 *
 * 物理列名采用 snake_case（与迁移 `1790000000387-AddPromptSnippets` 逐字对齐），
 * TS 属性用 camelCase。索引统一由迁移 DDL 声明，实体不挂 `@Index`（与
 * `employee.entity.ts` / `employee-favorite.entity.ts` 同款取舍：避免
 * `check-index-drift` 守卫把物理列名与属性路径误判为漂移）。
 */
@Entity("prompt_snippets")
export class PromptSnippet {
  @PrimaryGeneratedColumn("uuid")
  id: string;

  /** 属主用户 id（对齐 `users.id` integer / `AuthUser.id`）。 */
  @Column({ name: "owner_user_id", type: "integer" })
  ownerUserId: number;

  /** `'private' | 'team'`，缺省 `'private'`。 */
  @Column({
    name: "scope",
    type: "varchar",
    length: 16,
    default: "private",
  })
  scope: PromptSnippetScope;

  @Column({ name: "title", type: "varchar", length: 120 })
  title: string;

  @Column({ name: "description", type: "varchar", length: 300, nullable: true })
  description: string | null;

  /** 指令正文（支持 `{{varName}}` 占位符）。 */
  @Column({ name: "content", type: "text" })
  content: string;

  /** 参数变量声明数组（保存时自动补齐 `content` 中出现但未声明的 `{{var}}`）。 */
  @Column({
    name: "variables",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  variables: PromptSnippetVariable[];

  @Column({
    name: "category",
    type: "varchar",
    length: 60,
    default: "general",
  })
  category: string;

  @Column({
    name: "tags",
    type: "jsonb",
    default: () => "'[]'::jsonb",
  })
  tags: string[];

  /** 可选推荐绑定的数字员工主键（`employee.id` uuid）。 */
  @Column({ name: "employee_id", type: "uuid", nullable: true })
  employeeId: string | null;

  /** 可选工作台斜杠唤起指令（如 `/weekly-check`），统一小写存储。 */
  @Column({
    name: "slash_command",
    type: "varchar",
    length: 48,
    nullable: true,
  })
  slashCommand: string | null;

  /** 渲染使用次数（成功渲染时原子自增）。 */
  @Column({ name: "usage_count", type: "integer", default: 0 })
  usageCount: number;

  /** 是否置顶（列表排序优先置顶项）。 */
  @Column({ name: "is_pinned", type: "boolean", default: false })
  isPinned: boolean;

  @CreateDateColumn({ name: "created_at", type: "timestamptz" })
  createdAt: Date;

  @UpdateDateColumn({ name: "updated_at", type: "timestamptz" })
  updatedAt: Date;
}
