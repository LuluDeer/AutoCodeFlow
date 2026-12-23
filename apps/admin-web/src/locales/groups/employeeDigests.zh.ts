// i18n 分组词条（zh）——单元 `employeeDigests`：员工周期汇总（日报 / 周报）与订阅计划（R40-W2）。
// 扁平点分键；en 文件键集合必须与本文件 100% 一致。

export default {
  'employeeDigests.title': '员工周期汇总',
  'employeeDigests.subtitle':
    '日报 / 周报：本周期做了什么、完成多少、卡在哪（日报推送上一自然日，周报推送上一完整周）',

  'employeeDigests.tab.digests': '周期汇总',
  'employeeDigests.tab.subscriptions': '订阅计划',

  'employeeDigests.filter.employee': '员工',
  'employeeDigests.filter.periodType': '周期类型',
  'employeeDigests.filter.reload': '刷新',

  'employeeDigests.periodType.daily': '日报',
  'employeeDigests.periodType.weekly': '周报',

  'employeeDigests.source.cron': '定时推送',
  'employeeDigests.source.manual': '手动生成',

  'employeeDigests.column.label': '期次',
  'employeeDigests.column.employee': '员工',
  'employeeDigests.column.periodType': '周期类型',
  'employeeDigests.column.source': '来源',
  'employeeDigests.column.metrics': '完成 / 失败 / 成功率',
  'employeeDigests.column.reports': '主动汇报',
  'employeeDigests.column.deliveredAt': '投递时间',
  'employeeDigests.column.pushTime': '推送时间',
  'employeeDigests.column.notify': '通知提醒',
  'employeeDigests.column.enabled': '启用',
  'employeeDigests.column.lastLabel': '已投递期次',
  'employeeDigests.column.actions': '操作',

  'employeeDigests.metrics.created': '新建',
  'employeeDigests.metrics.completed': '完成',
  'employeeDigests.metrics.failed': '失败',
  'employeeDigests.metrics.active': '进行中',
  'employeeDigests.metrics.successRate': '成功率',
  'employeeDigests.metrics.reports': '主动汇报',
  'employeeDigests.metrics.urgentParen': '{{total}} 条（重点 {{urgent}}）',

  'employeeDigests.digest.highlights': '亮点事项',
  'employeeDigests.digest.blockers': '风险与阻塞',
  'employeeDigests.digest.body': '汇总正文',
  'employeeDigests.digest.noBody': '暂无正文',

  'employeeDigests.action.generate': '立即生成',
  'employeeDigests.action.newSubscription': '新建订阅',
  'employeeDigests.action.edit': '编辑',
  'employeeDigests.action.delete': '删除',
  'employeeDigests.action.view': '查看',
  'employeeDigests.action.save': '保存',
  'employeeDigests.action.close': '关闭',
  'employeeDigests.action.copy': '复制全文',
  'employeeDigests.action.download': '下载 .md',
  'employeeDigests.action.copySuccess': '已复制到剪贴板',
  'employeeDigests.action.copyFail': '复制失败，请手动复制',

  'employeeDigests.generate.title': '手动生成周期汇总',
  'employeeDigests.generate.employee': '选择员工',
  'employeeDigests.generate.periodType': '周期类型',
  'employeeDigests.generate.label': '期次标签（可选）',
  'employeeDigests.generate.labelHint':
    '缺省取上一自然日 / 上一完整周；日报 YYYY-MM-DD，周报 YYYY-Www',
  'employeeDigests.generate.submit': '生成',
  'employeeDigests.generate.success': '汇总已生成',

  'employeeDigests.subscription.titleNew': '新建订阅计划',
  'employeeDigests.subscription.titleEdit': '编辑订阅计划',
  'employeeDigests.subscription.employee': '选择员工',
  'employeeDigests.subscription.periodType': '周期类型',
  'employeeDigests.subscription.time': '推送时间（本地时区）',
  'employeeDigests.subscription.weekday': '推送周几',
  'employeeDigests.subscription.notify': '生成后通知提醒',
  'employeeDigests.subscription.enabled': '启用订阅',
  'employeeDigests.subscription.saved': '订阅计划已保存',
  'employeeDigests.subscription.deleted': '订阅计划已删除',
  'employeeDigests.subscription.deleteConfirm': '确定删除该订阅计划？',
  'employeeDigests.subscription.empty': '还没有订阅计划',

  'employeeDigests.state.loading': '加载中…',
  'employeeDigests.state.loadFailed': '加载失败',
  'employeeDigests.state.empty': '暂无周期汇总',

  'employeeDigests.weekday.0': '周日',
  'employeeDigests.weekday.1': '周一',
  'employeeDigests.weekday.2': '周二',
  'employeeDigests.weekday.3': '周三',
  'employeeDigests.weekday.4': '周四',
  'employeeDigests.weekday.5': '周五',
  'employeeDigests.weekday.6': '周六',
};
