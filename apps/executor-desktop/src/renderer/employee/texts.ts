/**
 * 数字员工模块局部双语文案（仿 command-center/texts.ts 的局部表口径，
 * 不进共享 texts.ts / i18n.ts）。键集由 EmployeeTextKey 收口，
 * zh/en 成对，缺键回退键名。EMPLOYEE_TEXTS 导出供 selftest 核对键位一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.module.title': '数字员工',
  'employee.module.subtitle': '与已授权的数字员工对话、派活并处理审批',
  'employee.module.emptyTitle': '暂无可用的数字员工',
  'employee.module.emptyDescription': '连接中台并获得员工授权后，可在此选择员工开始对话。',
  'employee.action.refresh': '刷新',
  'employee.action.retry': '重试',
  'employee.action.closeDetails': '关闭员工详情',
  'employee.session.resources': '云端产物和本地文件问答',
  'employee.action.loading': '加载中…',
  'employee.error.generic': '请求失败，请稍后重试',
  'employee.error.bridgeMissing': '客户端桥接不可用，请更新桌面客户端后重试',
  'employee.error.badShape': '中台返回的数据形状异常，已停止渲染以免误导',
  'employee.auth.loading': '正在确认登录状态…',
  'employee.auth.title': '尚未连接中台',
  'employee.auth.description': '数字员工需要中台账号与员工授权。请先到执行器的「连接中台」页登录，登录后回到本模块即可使用。',
  'employee.auth.goConsole': '去连接中台',
  'employee.auth.sessionError': '登录状态读取失败',
  'employee.left.mine': '我的员工',
  'employee.left.discover': '发现员工',
  'employee.left.requests': '我的申请',
  'employee.mine.empty': '暂无已授权的员工，可到「发现员工」申请开通。',
  'employee.mine.capabilities': (n: string | number | boolean) => `${n} 项能力`,
  'employee.mine.remaining': (n: string | number | boolean) => `今日剩余 ${n} 次`,
  'employee.mine.unlimited': '今日不限次',
  'employee.mine.threads': (n: string | number | boolean) => `${n} 个会话`,
  'employee.mine.version': (n: string | number | boolean) => `v${n}`,
  'employee.mine.favorite': '收藏',
  'employee.mine.unfavorite': '取消收藏',
  'employee.discover.searchPlaceholder': '按姓名或岗位搜索',
  'employee.discover.search': '搜索',
  'employee.discover.empty': '没有符合条件的已发布员工。',
  'employee.grant.granted': '已授权',
  'employee.grant.pending': '待审批',
  'employee.grant.none': '可申请',
  'employee.discover.apply': '申请开通',
  'employee.discover.reasonPlaceholder': '申请理由（可选）',
  'employee.discover.submit': '提交申请',
  'employee.discover.cancelApply': '收起',
  'employee.discover.applied': '申请已提交，等待管理员审批。',
  'employee.requests.empty': '暂无授权申请记录。',
  'employee.requests.cancel': '撤销申请',
  'employee.requests.cancelled': '申请已撤销。',
  'employee.requestStatus.pending': '待审批',
  'employee.requestStatus.approved': '已批准',
  'employee.requestStatus.rejected': '已拒绝',
  'employee.requestStatus.cancelled': '已撤销',
  'employee.center.selectHint': '从左侧选择一位员工，查看会话历史或开始新对话。',
  'employee.center.sessions': '会话',
  'employee.center.newSession': '新会话',
  'employee.center.historyEmpty': '与该员工还没有会话记录，在下方输入第一条消息开始。',
  'employee.center.draftPlaceholder': '输入要交给员工的第一条消息…',
  'employee.center.start': '开始对话',
  'employee.center.untitled': '未命名会话',
  'employee.session.status.pending': '排队中',
  'employee.session.status.running': '运行中',
  'employee.session.status.waiting_input': '等待输入',
  'employee.session.status.succeeded': '已完成',
  'employee.session.status.failed': '失败',
  'employee.session.status.aborted': '已取消',
  'employee.session.status.budget_exceeded': '预算耗尽',
  'employee.session.status.unknown': '未知状态',
  'employee.export.markdown': '导出为 Markdown',
  'employee.export.json': '导出为 JSON',
  'employee.popout.open': '在独立窗口打开',
  'employee.session.emptySteps': '会话已创建，等待员工开始处理…',
  'employee.session.summary': '结果摘要',
  'employee.session.errorLabel': '错误',
  // R80-U3（D-6）：会话不可访问的终态页（已删 / 无权 / 登录失效）。
  'employee.session.terminal.badge': '会话不可用',
  'employee.session.terminal.gone.title': '这个会话已不存在',
  'employee.session.terminal.gone.body': '它可能已在其他设备被删除，或你已无权访问。',
  'employee.session.terminal.forbidden.title': '你已无权访问这个会话',
  'employee.session.terminal.forbidden.body': '访问权限可能已被撤销或转交。请返回会话列表选择其它会话。',
  'employee.session.terminal.auth.title': '登录状态已失效',
  'employee.session.terminal.auth.body': '请重新连接中台后再打开这个会话。',
  'employee.session.terminal.back': '返回会话列表',
  'employee.session.terminal.relogin': '重新登录',
  'employee.session.waitingFor': (v: string | number | boolean) => `等待：${v}`,
  // R68-C2（Wave 32）：等待原因三态的人话（`waitingKind` 由中台派生）。
  // 「在等你」与「系统自己会走」必须能一眼分开——同屏出现时这是唯一的区分点。
  'employee.session.waitingApproval': '在等你批准后继续',
  'employee.session.autoResumeCountdown': (sec: string | number | boolean, attempt: string | number | boolean) =>
    `${sec} 秒后自动重试（第 ${attempt} 次）`,
  'employee.session.autoResumePending': '系统会自动重试（无需你操作）',
  'employee.session.needsMe': '在等我',
  // R81-V1（D-8）：会话列表未读徽标的无障碍标签（徽标本身只显示数字/99+）。
  'employee.session.unreadAria': (n: string | number | boolean) => `${n} 条未读`,
  'employee.session.toolCall': '工具调用',
  'employee.session.role.user': '我',
  'employee.session.role.assistant': '员工',
  'employee.session.role.tool': '工具',
  'employee.session.role.system': '系统',
  'employee.composer.placeholder': '继续给员工发消息…',
  'employee.composer.send': '发送',
  'employee.composer.steerPlaceholder': '追加纠偏意图（steer）…',
  'employee.composer.steer': '纠偏',
  'employee.composer.cancelSession': '取消会话',
  'employee.approval.title': '待审批',
  'employee.approval.empty': '当前会话没有待审批项。',
  'employee.approval.grant': '批准',
  'employee.approval.deny': '拒绝',
  'employee.approval.scopeOnce': '仅本次',
  'employee.approval.scopeSession': '本会话内',
  'employee.approval.denyReasonPlaceholder': '拒绝理由（可选）',
  'employee.approval.phrasePlaceholder': '输入审批短语',
  'employee.approval.phraseSubmit': '短语批准',
  'employee.approval.preview': '参数预览',
  'employee.detail.capabilities': '能力集',
  'employee.detail.capabilitiesEmpty': '该员工当前无有效能力。',
  'employee.detail.taskBoard': '任务板',
  'employee.detail.taskBoardEmpty': '暂无工作事实记录。',
  'employee.detail.taskBoardVersion': (n: string | number | boolean) => `版本 ${n}`,
  'employee.detail.selectHint': '选择员工后在此查看能力集与任务板。',
  'employee.session.running': '员工正在处理…',
  'employee.session.toolCalls': (n: string | number | boolean) => `已调用 ${n} 个工具`,
  'employee.approval.impact': '员工想执行下面的操作。批准后它会继续；拒绝后它会换一种方式或停下来向你说明。',
  'employee.approval.phraseToggle': '用审批短语批准',
  'employee.composer.hint': 'Enter 发送 · Shift+Enter 换行',
  'employee.colleagues.title': '我的同事',
  'employee.colleagues.subtitle': '选一位同事，派活或直接问他',
  'employee.colleagues.activityNever': '还没有聊过，打个招呼吧',
  'employee.colleagues.activityRecent': (v: string | number | boolean) => `最近活跃 ${v}`,
  'employee.colleagues.chatted': (n: string | number | boolean) => `聊过 ${n} 次`,
  'employee.colleagues.more': '更多同事',
  'employee.center.greet': (v: string | number | boolean) => `和${v}打个招呼`,
  'employee.center.greetHint': '描述任务或直接提问。需要确认时，会在对话里提醒你。',
  'employee.center.draftFor': (v: string | number | boolean) => `给${v}发送消息…`,
  'employee.center.history': '之前的对话',
  'employee.detail.about': (v: string | number | boolean) => `关于${v}`,
  'employee.detail.canDo': '擅长的工作',
  'employee.detail.following': '正在跟进',
  'employee.detail.followingEmpty': '暂时没有正在跟进的事。分配任务后，可在这里查看进展。',
  'employee.detail.updated': (v: string | number | boolean) => `更新于 ${v}`,
  'employee.detail.quota': '今天还能派',
  'employee.session.resultCard': '交付结果',
  'employee.session.workingOnIt': (v: string | number | boolean) => `${v}正在处理…`,
  'employee.composer.for': (v: string | number | boolean) => `给${v}发消息…`,
  'employee.artifacts.title': '云端产物',
  'employee.artifacts.empty': '本会话暂无云端产物。',
  'employee.artifacts.execution': '执行',
  'employee.artifacts.downloadPath': '下载路径',
  'employee.artifacts.copyPath': '复制路径',
  'employee.artifacts.copied': '已复制下载路径',
  'employee.memories.open': '记忆',
  'employee.memories.empty': '该员工暂无可见记忆。',
  'employee.memories.scope.private': '私人',
  'employee.memories.scope.team': '团队',
  'employee.memories.scope.role': '角色共识',
  'employee.memories.scope.task': '任务',
  'employee.memories.updated': (v: string | number | boolean) => `更新于 ${v}`,
  'employee.memories.sensitivity.public': '公开',
  'employee.memories.sensitivity.internal': '内部',
  'employee.memories.sensitivity.sensitive': '敏感',
  'employee.history.button': '历史提示词',
  'employee.history.empty': '还没有历史提示词。',
  'employee.history.clear': '清空历史',
  'employee.history.cleared': '历史已清空',
  // C3（Wave 32）：上下文折叠只读小节。全部是**事实描述**，不说「已优化」这类
  // 让人以为模型记得更多的词——折叠就是「模型看到的变少了」。
  'employee.fold.title': '上下文折叠',
  'employee.fold.streak': (streak: string | number | boolean, limit: string | number | boolean, remaining: string | number | boolean) =>
    `已连续 ${streak} 轮折叠后仍超窗（阈值 ${limit} 轮，再 ${remaining} 轮将终止会话）`,
  'employee.fold.streakNoLimit': (streak: string | number | boolean) => `已连续 ${streak} 轮折叠后仍超窗`,
  'employee.fold.converged': '会话已因「折叠后仍超窗」终止，不再调用模型',
  'employee.fold.code.context_not_converging': '连续折叠仍超窗',
  'employee.fold.code.context_unrecoverable': '上下文已超窗且折叠无效',
  'employee.fold.code.unknown': '上下文问题',
  'employee.fold.entry': (round: string | number | boolean, folded: string | number | boolean, before: string | number | boolean, after: string | number | boolean) =>
    `第 ${round} 轮：折叠 ${folded} 条 → 摘要，token ${before} → ${after}`,
  'employee.fold.entryPartial': (round: string | number | boolean, folded: string | number | boolean) =>
    `第 ${round} 轮：折叠 ${folded} 条 → 摘要（token 计数缺失）`,
  'employee.fold.entryBare': (round: string | number | boolean) => `第 ${round} 轮发生了折叠（明细字段缺失）`,
  'employee.fold.truncated': (shown: string | number | boolean, total: string | number | boolean) =>
    `仅显示最近 ${shown} 次折叠（本会话共 ${total} 次）`,
  'employee.fold.dropped': (n: string | number | boolean) => `另有 ${n} 条账本记录无法解析，已略过`,
  'employee.fold.loadFailed': '折叠账本读取失败',
  // C5（Wave 32）：失败步骤徽标 + 自动续跑徽标（人话，不暴露 ·attempt= 这种结构）。
  'employee.retry.failure': '模型调用失败',
  'employee.retry.attempt': (a: string | number | boolean, b: string | number | boolean) => `第 ${a}/${b} 次尝试后放弃`,
  'employee.retry.attemptUnknown': '放弃前的尝试次数未知',
  'employee.retry.autoResume': '即将自动重试',
  'employee.retry.autoResumeDetail': (seconds: string | number | boolean, n: string | number | boolean, kind: string | number | boolean) =>
    `${seconds} 秒后第 ${n} 次重试（上次：${kind}）`,
  'employee.retry.kind.rate_limit': '限流',
  'employee.retry.kind.timeout': '超时',
  'employee.retry.kind.auth': '鉴权失败',
  'employee.retry.kind.context_length': '上下文超长',
  'employee.retry.kind.bad_request': '请求被拒',
  'employee.retry.kind.server': '服务端故障',
  'employee.retry.kind.network': '网络中断',
  'employee.retry.kind.canceled': '已取消',
  'employee.retry.kind.unknown': '原因未知',
} satisfies Record<string, TextEntry>;

const EN = {
  'employee.module.title': 'Digital Employees',
  'employee.module.subtitle': 'Chat with authorized digital employees, assign work, and handle approvals',
  'employee.module.emptyTitle': 'No digital employees available yet',
  'employee.module.emptyDescription': 'Connect to the platform and get employee access to start a conversation here.',
  'employee.action.refresh': 'Refresh',
  'employee.action.retry': 'Retry',
  'employee.action.closeDetails': 'Close employee details',
  'employee.session.resources': 'Cloud artifacts and local file questions',
  'employee.action.loading': 'Loading…',
  'employee.error.generic': 'Request failed. Please try again later.',
  'employee.error.bridgeMissing': 'Client bridge unavailable. Update the desktop client and retry.',
  'employee.error.badShape': 'The platform returned an unexpected data shape; rendering stopped to avoid misleading you.',
  'employee.auth.loading': 'Checking sign-in status…',
  'employee.auth.title': 'Not connected to the platform',
  'employee.auth.description': 'Digital employees need a platform account and employee access. Sign in on the executor “Connect platform” page first, then come back here.',
  'employee.auth.goConsole': 'Connect platform',
  'employee.auth.sessionError': 'Failed to read sign-in status',
  'employee.left.mine': 'Mine',
  'employee.left.discover': 'Discover',
  'employee.left.requests': 'Requests',
  'employee.mine.empty': 'No authorized employees yet. Apply under Discover.',
  'employee.mine.capabilities': (n: string | number | boolean) => `${n} capabilities`,
  'employee.mine.remaining': (n: string | number | boolean) => `${n} runs left today`,
  'employee.mine.unlimited': 'Unlimited today',
  'employee.mine.threads': (n: string | number | boolean) => `${n} sessions`,
  'employee.mine.version': (n: string | number | boolean) => `v${n}`,
  'employee.mine.favorite': 'Favorite',
  'employee.mine.unfavorite': 'Unfavorite',
  'employee.discover.searchPlaceholder': 'Search by name or title',
  'employee.discover.search': 'Search',
  'employee.discover.empty': 'No published employees match.',
  'employee.grant.granted': 'Authorized',
  'employee.grant.pending': 'Pending approval',
  'employee.grant.none': 'Can apply',
  'employee.discover.apply': 'Request access',
  'employee.discover.reasonPlaceholder': 'Reason (optional)',
  'employee.discover.submit': 'Submit request',
  'employee.discover.cancelApply': 'Collapse',
  'employee.discover.applied': 'Request submitted; waiting for admin approval.',
  'employee.requests.empty': 'No access requests yet.',
  'employee.requests.cancel': 'Withdraw',
  'employee.requests.cancelled': 'Request withdrawn.',
  'employee.requestStatus.pending': 'Pending',
  'employee.requestStatus.approved': 'Approved',
  'employee.requestStatus.rejected': 'Rejected',
  'employee.requestStatus.cancelled': 'Withdrawn',
  'employee.center.selectHint': 'Pick an employee on the left to see session history or start a new chat.',
  'employee.center.sessions': 'Sessions',
  'employee.center.newSession': 'New session',
  'employee.center.historyEmpty': 'No sessions with this employee yet. Send the first message below.',
  'employee.center.draftPlaceholder': 'Type the first message for this employee…',
  'employee.center.start': 'Start chat',
  'employee.center.untitled': 'Untitled session',
  'employee.session.status.pending': 'Queued',
  'employee.session.status.running': 'Running',
  'employee.session.status.waiting_input': 'Waiting for input',
  'employee.session.status.succeeded': 'Completed',
  'employee.session.status.failed': 'Failed',
  'employee.session.status.aborted': 'Cancelled',
  'employee.session.status.budget_exceeded': 'Budget exceeded',
  'employee.session.status.unknown': 'Unknown status',
  'employee.export.markdown': 'Export as Markdown',
  'employee.export.json': 'Export as JSON',
  'employee.popout.open': 'Open in separate window',
  'employee.session.emptySteps': 'Session created; waiting for the employee to start…',
  'employee.session.summary': 'Result summary',
  'employee.session.errorLabel': 'Error',
  // R80-U3 (D-6): terminal page for inaccessible sessions (deleted / forbidden / signed out).
  'employee.session.terminal.badge': 'Session unavailable',
  'employee.session.terminal.gone.title': 'This session no longer exists',
  'employee.session.terminal.gone.body': 'It may have been deleted on another device, or you no longer have access.',
  'employee.session.terminal.forbidden.title': 'You no longer have access to this session',
  'employee.session.terminal.forbidden.body': 'Access may have been revoked or handed over. Go back to the session list and pick another one.',
  'employee.session.terminal.auth.title': 'Your sign-in has expired',
  'employee.session.terminal.auth.body': 'Reconnect to the platform, then open this session again.',
  'employee.session.terminal.back': 'Back to sessions',
  'employee.session.terminal.relogin': 'Sign in again',
  'employee.session.waitingFor': (v: string | number | boolean) => `Waiting: ${v}`,
  // R68-C2（Wave 32）：waitingFor three states — "waiting on you" vs "it will retry by itself".
  'employee.session.waitingApproval': 'Waiting for your approval to continue',
  'employee.session.autoResumeCountdown': (sec: string | number | boolean, attempt: string | number | boolean) =>
    `Retrying automatically in ${sec}s (attempt ${attempt})`,
  'employee.session.autoResumePending': 'Retrying automatically (no action needed)',
  'employee.session.needsMe': 'Needs me',
  'employee.session.unreadAria': (n: string | number | boolean) => `${n} unread`,
  'employee.session.toolCall': 'Tool call',
  'employee.session.role.user': 'Me',
  'employee.session.role.assistant': 'Employee',
  'employee.session.role.tool': 'Tool',
  'employee.session.role.system': 'System',
  'employee.composer.placeholder': 'Send another message…',
  'employee.composer.send': 'Send',
  'employee.composer.steerPlaceholder': 'Add a steering note…',
  'employee.composer.steer': 'Steer',
  'employee.composer.cancelSession': 'Cancel session',
  'employee.approval.title': 'Pending approvals',
  'employee.approval.empty': 'No pending approvals in this session.',
  'employee.approval.grant': 'Approve',
  'employee.approval.deny': 'Deny',
  'employee.approval.scopeOnce': 'Once only',
  'employee.approval.scopeSession': 'This session',
  'employee.approval.denyReasonPlaceholder': 'Denial reason (optional)',
  'employee.approval.phrasePlaceholder': 'Enter approval phrase',
  'employee.approval.phraseSubmit': 'Approve by phrase',
  'employee.approval.preview': 'Parameter preview',
  'employee.detail.capabilities': 'Capabilities',
  'employee.detail.capabilitiesEmpty': 'This employee has no effective capabilities.',
  'employee.detail.taskBoard': 'Task board',
  'employee.detail.taskBoardEmpty': 'No work facts recorded yet.',
  'employee.detail.taskBoardVersion': (n: string | number | boolean) => `Version ${n}`,
  'employee.detail.selectHint': 'Select an employee to see capabilities and the task board here.',
  'employee.session.running': 'The employee is working…',
  'employee.session.toolCalls': (n: string | number | boolean) => `Used ${n} tools`,
  'employee.approval.impact': 'The employee wants to run the action below. Approve to let it continue; deny and it will find another way or explain.',
  'employee.approval.phraseToggle': 'Approve with a phrase',
  'employee.composer.hint': 'Enter to send · Shift+Enter for a new line',
  'employee.colleagues.title': 'My colleagues',
  'employee.colleagues.subtitle': 'Pick a colleague, assign work or just ask',
  'employee.colleagues.activityNever': 'No chats yet — say hello',
  'employee.colleagues.activityRecent': (v: string | number | boolean) => `Active ${v}`,
  'employee.colleagues.chatted': (n: string | number | boolean) => `${n} chats`,
  'employee.colleagues.more': 'More colleagues',
  'employee.center.greet': (v: string | number | boolean) => `Say hello to ${v}`,
  'employee.center.greetHint': 'Assign a task or just ask. They will get to work and come to you when a decision is needed.',
  'employee.center.draftFor': (v: string | number | boolean) => `Assign work to ${v}, or just ask…`,
  'employee.center.history': 'Earlier chats',
  'employee.detail.about': (v: string | number | boolean) => `About ${v}`,
  'employee.detail.canDo': 'What they can do for you',
  'employee.detail.following': 'Following up',
  'employee.detail.followingEmpty': 'Nothing in flight yet. Progress will be noted here once you assign work.',
  'employee.detail.updated': (v: string | number | boolean) => `Updated ${v}`,
  'employee.detail.quota': 'Assignments left today',
  'employee.session.resultCard': 'Delivered',
  'employee.session.workingOnIt': (v: string | number | boolean) => `${v} is working on it…`,
  'employee.composer.for': (v: string | number | boolean) => `Message ${v}…`,
  'employee.artifacts.title': 'Artifacts',
  'employee.artifacts.empty': 'No cloud artifacts in this session yet.',
  'employee.artifacts.execution': 'Execution',
  'employee.artifacts.downloadPath': 'Download path',
  'employee.artifacts.copyPath': 'Copy path',
  'employee.artifacts.copied': 'Download path copied',
  'employee.memories.open': 'Memories',
  'employee.memories.empty': 'No visible memories for this employee yet.',
  'employee.memories.scope.private': 'Private',
  'employee.memories.scope.team': 'Team',
  'employee.memories.scope.role': 'Role',
  'employee.memories.scope.task': 'Task',
  'employee.memories.updated': (v: string | number | boolean) => `Updated ${v}`,
  'employee.memories.sensitivity.public': 'Public',
  'employee.memories.sensitivity.internal': 'Internal',
  'employee.memories.sensitivity.sensitive': 'Sensitive',
  'employee.history.button': 'Prompt history',
  'employee.history.empty': 'No prompt history yet.',
  'employee.history.clear': 'Clear history',
  'employee.history.cleared': 'History cleared',
  // C3 (Wave 32): context-folding read-only section — facts only.
  'employee.fold.title': 'Context folding',
  'employee.fold.streak': (streak: string | number | boolean, limit: string | number | boolean, remaining: string | number | boolean) =>
    `Folded for ${streak} turns in a row and still over the window (threshold ${limit}; the session stops in ${remaining})`,
  'employee.fold.streakNoLimit': (streak: string | number | boolean) => `Folded for ${streak} turns in a row and still over the window`,
  'employee.fold.converged': 'Session stopped because folding could not fit the window; no further model calls',
  'employee.fold.code.context_not_converging': 'Still over the window after folding',
  'employee.fold.code.context_unrecoverable': 'Over the window and folding had no effect',
  'employee.fold.code.unknown': 'Context issue',
  'employee.fold.entry': (round: string | number | boolean, folded: string | number | boolean, before: string | number | boolean, after: string | number | boolean) =>
    `Turn ${round}: folded ${folded} message(s) into a summary, tokens ${before} → ${after}`,
  'employee.fold.entryPartial': (round: string | number | boolean, folded: string | number | boolean) =>
    `Turn ${round}: folded ${folded} message(s) into a summary (token counts unavailable)`,
  'employee.fold.entryBare': (round: string | number | boolean) => `Folding happened on turn ${round} (details unavailable)`,
  'employee.fold.truncated': (shown: string | number | boolean, total: string | number | boolean) =>
    `Showing the latest ${shown} fold(s) only (${total} in this session)`,
  'employee.fold.dropped': (n: string | number | boolean) => `${n} ledger row(s) were unreadable and skipped`,
  'employee.fold.loadFailed': 'Could not read the folding ledger',
  // C5 (Wave 32): failure badge + auto-resume badge (plain words, no raw prefix).
  'employee.retry.failure': 'Model call failed',
  'employee.retry.attempt': (a: string | number | boolean, b: string | number | boolean) => `Gave up after attempt ${a}/${b}`,
  'employee.retry.attemptUnknown': 'Number of attempts before giving up is unknown',
  'employee.retry.autoResume': 'Retrying automatically soon',
  'employee.retry.autoResumeDetail': (seconds: string | number | boolean, n: string | number | boolean, kind: string | number | boolean) =>
    `Retry #${n} in ${seconds}s (last failure: ${kind})`,
  'employee.retry.kind.rate_limit': 'rate limited',
  'employee.retry.kind.timeout': 'timed out',
  'employee.retry.kind.auth': 'authentication failed',
  'employee.retry.kind.context_length': 'context too long',
  'employee.retry.kind.bad_request': 'request rejected',
  'employee.retry.kind.server': 'server error',
  'employee.retry.kind.network': 'network interrupted',
  'employee.retry.kind.canceled': 'cancelled',
  'employee.retry.kind.unknown': 'unknown reason',
} satisfies Record<keyof typeof ZH, TextEntry>;

export type EmployeeTextKey = keyof typeof ZH;

export const EMPLOYEE_TEXTS = { zh: ZH, en: EN } as const;

/** 与 createCfgTexts 同口径：无 navigator 时按 zh。 */
export function tEmployee(key: EmployeeTextKey, ...args: (string | number | boolean)[]): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = EMPLOYEE_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}

/**
 * C5（Wave 32）：失败分类令牌 → 人话。
 *
 * 为什么要一个**函数**而不是让调用点自己查表：词表外的令牌（服务端将来新增一类）
 * 必须落到「原因未知」，而不是把 `quota_exhausted` 这种内部令牌直接显示给员工。
 * 词表本身在两个模块里各有一份（服务端 `LLM_FAILURE_KINDS` / 桌面
 * `CLIENT_LLM_FAILURE_KINDS`），这里只负责「令牌 → 文案」，不参与分类判定。
 */
export function tRetryKind(kind: string): string {
  switch (kind) {
    case 'rate_limit':
      return tEmployee('employee.retry.kind.rate_limit');
    case 'timeout':
      return tEmployee('employee.retry.kind.timeout');
    case 'auth':
      return tEmployee('employee.retry.kind.auth');
    case 'context_length':
      return tEmployee('employee.retry.kind.context_length');
    case 'bad_request':
      return tEmployee('employee.retry.kind.bad_request');
    case 'server':
      return tEmployee('employee.retry.kind.server');
    case 'network':
      return tEmployee('employee.retry.kind.network');
    case 'canceled':
      return tEmployee('employee.retry.kind.canceled');
    default:
      return tEmployee('employee.retry.kind.unknown');
  }
}

/**
 * C3（Wave 32）：上下文失败**受控码** → 人话。
 *
 * 只认服务端投影出来的两个码；正文（`detail`）原样展示、**不做**正则解析——
 * 受控的是码，不是那句话。
 */
export function tContextFoldCode(code: string): string {
  switch (code) {
    case 'context_not_converging':
      return tEmployee('employee.fold.code.context_not_converging');
    case 'context_unrecoverable':
      return tEmployee('employee.fold.code.context_unrecoverable');
    default:
      return tEmployee('employee.fold.code.unknown');
  }
}
