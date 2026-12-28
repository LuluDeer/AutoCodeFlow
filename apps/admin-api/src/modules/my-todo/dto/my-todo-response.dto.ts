import { ApiProperty } from "@nestjs/swagger";
import { MY_TODO_KINDS, MY_TODO_SEVERITIES } from "../my-todo.constants";

export class MyTodoItemDto {
  @ApiProperty({ enum: MY_TODO_KINDS })
  kind: string;

  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: MY_TODO_SEVERITIES })
  severity: string;

  @ApiProperty({ type: String, nullable: true })
  dueAt: string | null;

  @ApiProperty()
  sourceId: string;

  @ApiProperty()
  actionUrl: string;

  @ApiProperty({ type: Object, additionalProperties: true })
  meta: Record<string, unknown>;
}

export class MyTodoPartialErrorDto {
  @ApiProperty()
  source: string;

  @ApiProperty()
  message: string;
}

export class MyTodoListResultDto {
  @ApiProperty({ type: [MyTodoItemDto] })
  items: MyTodoItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ type: Object, additionalProperties: { type: "integer" } })
  counts: Partial<Record<string, number>>;

  @ApiProperty({ type: [String] })
  degradedSources: string[];

  @ApiProperty({ type: [MyTodoPartialErrorDto] })
  partialErrors: MyTodoPartialErrorDto[];
}

export class CredentialReminderScanResultDto {
  @ApiProperty()
  scanned: number;

  @ApiProperty()
  reminded: number;

  @ApiProperty()
  skipped: number;

  @ApiProperty()
  dryRun: boolean;
}
