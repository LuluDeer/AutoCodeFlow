// i18n 单元 `appAuthz` 的双语打包入口（zh + en 同块）。
// 两种语言放同一模块：路由切换时一次动态 import 就同时装好 zh/en，之后运行时
// 切语言在该单元上恒为同步操作，不会再出现「切到未加载语言 → 裸 key」的形态。
import zh from '../appAuthz.zh';
import en from '../appAuthz.en';

export { zh, en };
