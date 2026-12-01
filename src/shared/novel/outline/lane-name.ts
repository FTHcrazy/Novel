/**
 * 泳道默认命名（纯函数）
 *
 * 无轨道 → 「主线」；已有轨道 → 「副线 N」（N = 现有条数 + 1，即轨道序，
 * 已有同名时顺延跳号）。命名只是落库时的初始值，作者随时可以双击行头改名——
 * 改名后跳号依然成立：只防重名，不追求序号连续（副线 5 后面跟副线 3 也无妨）。
 */

export const DEFAULT_LANE_NAME = "主线";

export const SUB_LANE_PREFIX = "副线";

/** 计算新建泳道的默认名：无线 = 主线；有线 = 副线 N（N 跳过已被占用的序号） */
export function nextLaneName(existingNames: readonly string[]): string {
  if (existingNames.length === 0) return DEFAULT_LANE_NAME;
  const used = new Set(existingNames);
  let n = existingNames.length + 1;
  while (used.has(`${SUB_LANE_PREFIX} ${n}`)) n += 1;
  return `${SUB_LANE_PREFIX} ${n}`;
}
