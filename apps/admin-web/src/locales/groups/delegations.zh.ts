// i18n 分组词条（zh）——单元 `delegations`。
// 内部委派（R40-S4）页面文案；flat dotted keys，键集合与 delegations.en.ts 保持一致。

export default {
  'delegations.title': '内部委派',
  'delegations.description':
    '把一件事委派给同事员工跟进，附交接说明，全程留痕。',

  'delegations.tabReceived': '接收',
  'delegations.tabSent': '发起',
  'delegations.tabAll': '全部',

  'delegations.filterStatus': '按状态筛选',
  'delegations.empty': '暂无委派事项',
  'delegations.proposeAction': '发起委派',

  'delegations.proposeTitle': '发起委派',
  'delegations.proposeSubmit': '提交委派',
  'delegations.proposeSuccess': '委派已发起',
  'delegations.proposeFail': '委派发起失败',
  'delegations.loadEmployeesFail': '员工列表加载失败',
  'delegations.detailLoadFail': '委派详情加载失败',
  'delegations.actionFail': '操作失败，请稍后重试',

  'delegations.fieldFromEmployee': '委派方员工',
  'delegations.fieldToEmployee': '接收方员工',
  'delegations.fieldTitle': '标题',
  'delegations.fieldHandoffNote': '交接说明',
  'delegations.fieldExpectedOutcome': '期望产出',
  'delegations.fieldDueAt': '期望截止时间',
  'delegations.fieldInitiator': '发起人',
  'delegations.fieldWorkItem': '关联工作项',
  'delegations.fieldRejectReason': '拒绝原因',
  'delegations.createdAt': '创建时间',
  'delegations.fieldRoundtableSource': '圆桌来源',
  'delegations.viewRoundtableSource': '查看圆桌来源',

  'delegations.pickEmployee': '选择员工',
  'delegations.fieldRequired': '必填项',
  'delegations.sameEmployee': '不能委派给同一员工自身',
  'delegations.titleTooLong': '标题不能超过 200 字符',
  'delegations.noteTooLong': '说明不能超过 4000 字符',
  'delegations.titlePlaceholder': '一句话说明这件事',
  'delegations.notePlaceholder': '背景、上下文、需要对方留意的事项',
  'delegations.expectedOutcomePlaceholder': '希望最终交付什么（可空）',
  'delegations.dueAtPlaceholder': '选择截止时间（可空）',

  'delegations.colTitle': '标题',
  'delegations.colFrom': '委派方',
  'delegations.colTo': '接收方',
  'delegations.colStatus': '状态',
  'delegations.colChildren': '子单',
  'delegations.colDueAt': '截止时间',
  'delegations.colCreatedAt': '创建时间',

  'delegations.childrenCount': '{{count}} 条子单',
  'delegations.backToAll': '返回全部委派',

  'delegations.status.pending': '待接收',
  'delegations.status.accepted': '已接受',
  'delegations.status.completed': '已完成',
  'delegations.status.rejected': '已拒绝',
  'delegations.status.cancelled': '已撤回',

  'delegations.action.propose': '发起委派',
  'delegations.action.accept': '接受委派',
  'delegations.action.reject': '拒绝委派',
  'delegations.action.complete': '标记完成',
  'delegations.action.cancel': '撤回委派',

  'delegations.actionAccept': '接受',
  'delegations.actionReject': '拒绝',
  'delegations.actionComplete': '完成',
  'delegations.actionCancel': '撤回',
  'delegations.confirmReject': '确认拒绝',
  'delegations.confirmComplete': '确认完成',
  'delegations.reasonPlaceholder': '请填写拒绝原因',
  'delegations.acceptSuccess': '已接受委派',
  'delegations.rejectSuccess': '已拒绝委派',
  'delegations.completeSuccess': '已标记完成',
  'delegations.cancelSuccess': '委派已撤回',

  'delegations.dispatch.status.pending_dispatch': '待派发',
  'delegations.dispatch.status.dispatching': '派发中',
  'delegations.dispatch.status.dispatched': '已派发',
  'delegations.dispatch.status.dispatch_failed': '派发失败',
  'delegations.dispatch.run': '派发执行',
  'delegations.dispatch.retry': '重试派发',
  'delegations.dispatch.fieldError': '失败摘要',
  'delegations.dispatch.success': '已派发',

  'delegations.timelineTitle': '处理记录',
  'delegations.loading': '加载中…',
};
