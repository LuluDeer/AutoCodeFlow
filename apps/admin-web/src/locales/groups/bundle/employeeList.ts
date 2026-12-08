// i18n 单元 `employeeList` 的双语打包入口（zh + en 同块）。
// 与 applicationList.ts 同形：路由切换时一次动态 import 同时装好 zh/en。
import zh from '../employeeList.zh';
import en from '../employeeList.en';

export { zh, en };
