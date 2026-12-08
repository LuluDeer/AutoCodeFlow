// i18n 单元 `employeeDetail` 的双语打包入口（zh + en 同块）。
// 与 applicationDetail.ts 同形：路由切换时一次动态 import 同时装好 zh/en。
import zh from '../employeeDetail.zh';
import en from '../employeeDetail.en';

export { zh, en };
