const { relatedSettingOf } = await import('./history-error-link.ts');

const eq = (got, want, msg) => {
  if (got !== want) {
    throw new Error(`history-error-link.selftest: ${msg} (got ${String(got)}, want ${String(want)})`);
  }
};

// ── Python 运行环境（英文关键词）──────────────────────────────────
eq(relatedSettingOf('python: No module named pandas')?.section, 'python', 'No module named → Python 分区');
eq(relatedSettingOf('ModuleNotFoundError: No module named requests')?.section, 'python', 'ModuleNotFoundError → Python 分区');
eq(relatedSettingOf('failed to create interpreter for 3.12')?.section, 'python', 'interpreter → Python 分区');
eq(relatedSettingOf('pip install exited with code 1')?.section, 'python', 'pip → Python 分区');
eq(relatedSettingOf('pip3 install failed')?.section, 'python', 'pip3 → Python 分区');
eq(relatedSettingOf("python3.11: can't open file")?.section, 'python', 'python3.11 → Python 分区');
eq(relatedSettingOf('Python process exited with code 2')?.section, 'python', '大小写无关');

// ── Python 运行环境（执行器自身的中文失败描述）────────────────────
eq(relatedSettingOf('解释器 3.11 准备失败')?.section, 'python', '纯中文「解释器」→ Python 分区');
eq(relatedSettingOf('缺少依赖模块：pandas')?.section, 'python', '纯中文「模块」→ Python 分区');

// ── 网络地址 ─────────────────────────────────────────────────────
eq(relatedSettingOf('Error: connect ECONNREFUSED 127.0.0.1:5432')?.section, 'network', 'ECONNREFUSED → 网络分区');
eq(relatedSettingOf('getaddrinfo ENOTFOUND registry.example.com')?.section, 'network', 'ENOTFOUND → 网络分区');
eq(relatedSettingOf('socket hang up · read ECONNRESET')?.section, 'network', 'ECONNRESET → 网络分区');
eq(relatedSettingOf('request timeout after 30000ms')?.section, 'network', 'timeout → 网络分区');
eq(relatedSettingOf('upstream timed out (110: Connection timed out)')?.section, 'network', 'timed out → 网络分区');
eq(relatedSettingOf('Connection to server lost')?.section, 'network', 'connection（大小写无关）→ 网络分区');
eq(relatedSettingOf('upstream connect error or disconnect/reset before headers')?.section, 'network', '网关连接错误 → 网络分区');
eq(relatedSettingOf('Network is unreachable')?.section, 'network', 'network → 网络分区');
eq(relatedSettingOf('下载超时：请检查网络')?.section, 'network', '纯中文「超时」「网络」→ 网络分区');
eq(relatedSettingOf('与中台的连接已断开')?.section, 'network', '纯中文「连接」→ 网络分区');

// ── 不给无关链接：对不上已知模式就返回 null ──────────────────────
eq(relatedSettingOf('exit code 1'), null, '纯退出码不分类');
eq(relatedSettingOf('AssertionError: expected 3 got 4'), null, '业务断言失败不指向任何配置');
eq(relatedSettingOf('FATAL: password authentication failed for user "backup"'), null, '鉴权失败不是网络地址问题');
eq(relatedSettingOf(''), null, '空字符串不分类');
eq(relatedSettingOf('   '), null, '纯空白不分类');
eq(relatedSettingOf(undefined), null, 'undefined 不分类');
eq(relatedSettingOf(null), null, 'null 不分类');

// ── 词边界反例：不得过度匹配 ─────────────────────────────────────
eq(relatedSettingOf('pipeline step failed'), null, 'pip 不得命中 pipeline');
eq(relatedSettingOf('modular design violation'), null, 'module 不得命中 modular');
eq(relatedSettingOf('copying the file failed'), null, 'py 不得作为独立缩写命中 copy');

// ── 至多一个：两类关键词同时出现时按固定优先级取 Python ───────────
// Python 准备失败常连带「下载超时」；根因在环境，改网络地址解决不了。
eq(relatedSettingOf('python: No module named pandas（解释器 3.11 准备失败：下载超时）')?.section, 'python',
  '同时含 module 与超时时 Python 优先');
eq(relatedSettingOf('connection refused while running pip install')?.section, 'python',
  '同时含 pip 与 connection 时 Python 优先');
eq(relatedSettingOf('连接被重置')?.section, 'network', '只含网络词时仍是网络分区');

console.log('history-error-link selftest passed');
