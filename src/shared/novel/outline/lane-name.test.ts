/**
 * 泳道默认命名单测：主线 / 副线 N 跳号规则
 */
import { describe, expect, it } from "vitest";
import { nextLaneName } from "./lane-name";

describe("nextLaneName", () => {
  it("无轨道 → 主线", () => {
    expect(nextLaneName([])).toBe("主线");
  });

  it("只有主线 → 副线 2（序号 = 轨道序）", () => {
    expect(nextLaneName(["主线"])).toBe("副线 2");
  });

  it("主线 + 副线 2 → 副线 3", () => {
    expect(nextLaneName(["主线", "副线 2"])).toBe("副线 3");
  });

  it("序号被占用时顺延跳号（用户自建过「副线 3」）", () => {
    expect(nextLaneName(["主线", "副线 3"])).toBe("副线 4");
  });

  it("作者把副线改名后不碍事：只防重名，不管名字内容", () => {
    expect(nextLaneName(["主线", "明线", "暗线"])).toBe("副线 4");
  });

  it("全空名也按条数起跳（旧数据无名轨道）", () => {
    expect(nextLaneName(["", ""])).toBe("副线 3");
  });
});
