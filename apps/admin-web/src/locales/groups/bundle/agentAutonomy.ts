// i18n 单元 `agentAutonomy` 的双语打包入口（zh + en 同块）。
// 路由切换时一次动态 import 就同时装好 zh/en，运行时切语言在该 group 上恒为同步。
import zh from '../agentAutonomy.zh';
import en from '../agentAutonomy.en';

export { zh, en };
export default { zh, en };
