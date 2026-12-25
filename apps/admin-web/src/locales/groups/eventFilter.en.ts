// i18n 分组词条（en）——单元 `eventFilter`：事件订阅过滤 DSL 条件编辑器（W16-5）。
// 扁平点分键；键集合必须与 eventFilter.zh.ts 100% 一致。

export default {
  'eventFilter.title': 'Delivery filters',
  'eventFilter.description':
    'Only events matching all conditions below are delivered (AND across clauses)',
  'eventFilter.hint':
    'Multiple values within one clause are OR-ed; leave empty for no filter',
  'eventFilter.addClause': 'Add condition',
  'eventFilter.removeClause': 'Remove condition',
  'eventFilter.clear': 'Clear filters',
  'eventFilter.noClauses': 'No filter conditions; all selected events will be delivered',

  'eventFilter.col.field': 'Field',
  'eventFilter.col.op': 'Operator',
  'eventFilter.col.values': 'Values (comma separated)',
  'eventFilter.valuesPlaceholder': 'Enter one or more values separated by commas',
  'eventFilter.valuesDisabled': 'No value needed for the exists operator',
  'eventFilter.valueHint': 'At most {{max}} values, each up to {{len}} characters',
  'eventFilter.limitClauses': 'At most {{max}} conditions',

  'eventFilter.field.event': 'Event name',
  'eventFilter.field.dataProjectId': 'Project ID (data.projectId)',
  'eventFilter.field.dataSeverity': 'Severity (data.severity)',
  'eventFilter.field.dataStatus': 'Status (data.status)',
  'eventFilter.field.dataTaskId': 'Task ID (data.taskId)',
  'eventFilter.field.dataExecutorId': 'Executor ID (data.executorId)',
  'eventFilter.field.dataApprovalKey': 'Approval key (data.approvalKey)',

  'eventFilter.op.eq': 'Equals any of',
  'eventFilter.op.neq': 'Not equal to any of',
  'eventFilter.op.in': 'In',
  'eventFilter.op.nin': 'Not in',
  'eventFilter.op.exists': 'Exists',

  'eventFilter.error.invalid':
    'Invalid filter condition; check fields, operators and value limits',
  'eventFilter.error.valueTooLong': 'Each value must be at most {{len}} characters',
  'eventFilter.error.tooManyValues': 'At most {{max}} values per condition',
};
