// i18n 单元 `notificationSettings` 的双语打包入口（zh + en 同块）。
// 这里刻意把两种语言放同一模块：路由切换时一次动态 import 就同时装好 zh/en，
// 之后运行时切语言（zh↔en）在该 group 上恒为同步操作，不会再出现「切到未加载
// 语言 → 裸 key」的 F-42 竞态形态。
import zh from '../notificationSettings.zh';
import en from '../notificationSettings.en';

export { zh, en };
