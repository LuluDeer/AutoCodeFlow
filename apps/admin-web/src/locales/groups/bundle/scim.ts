// i18n 单元 `scim` 的双语打包入口（zh + en 同块）。
// 路由切换时一次动态 import 同时装好 zh/en，运行时切语言不会再出现裸 key 竞态。
import zh from '../scim.zh';
import en from '../scim.en';

export { zh, en };
