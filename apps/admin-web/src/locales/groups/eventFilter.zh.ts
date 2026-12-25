// i18n 分组词条（zh）——单元 `eventFilter`：事件订阅过滤 DSL 条件编辑器（W16-5）。
// 扁平点分键；en 文件键集合必须与本文件 100% 一致。

export default {
  'eventFilter.title': '投递过滤条件',
  'eventFilter.description': '仅命中以下全部条件的事件才会投递（条件间为“且”）',
  'eventFilter.hint': '每条条件的多个值之间为“或”；留空表示不附加过滤',
  'eventFilter.addClause': '添加条件',
  'eventFilter.removeClause': '删除条件',
  'eventFilter.clear': '清空过滤',
  'eventFilter.noClauses': '暂无过滤条件，将接收所选事件的全部投递',

  'eventFilter.col.field': '字段',
  'eventFilter.col.op': '操作符',
  'eventFilter.col.values': '值（逗号分隔）',
  'eventFilter.valuesPlaceholder': '输入一个或多个值，以逗号分隔',
  'eventFilter.valuesDisabled': 'exists 操作符无需填写值',
  'eventFilter.valueHint': '最多 {{max}} 个值，每个值不超过 {{len}} 个字符',
  'eventFilter.limitClauses': '最多 {{max}} 条条件',

  'eventFilter.field.event': '事件名',
  'eventFilter.field.dataProjectId': '项目 ID（data.projectId）',
  'eventFilter.field.dataSeverity': '严重级别（data.severity）',
  'eventFilter.field.dataStatus': '状态（data.status）',
  'eventFilter.field.dataTaskId': '任务 ID（data.taskId）',
  'eventFilter.field.dataExecutorId': '执行器 ID（data.executorId）',
  'eventFilter.field.dataApprovalKey': '审批键（data.approvalKey）',

  'eventFilter.op.eq': '等于任一值',
  'eventFilter.op.neq': '不等于任一值',
  'eventFilter.op.in': '包含于',
  'eventFilter.op.nin': '不包含于',
  'eventFilter.op.exists': '字段存在',

  'eventFilter.error.invalid': '过滤条件不合法，请检查字段、操作符与取值上限',
  'eventFilter.error.valueTooLong': '单个值不能超过 {{len}} 个字符',
  'eventFilter.error.tooManyValues': '单条条件最多 {{max}} 个值',
};
