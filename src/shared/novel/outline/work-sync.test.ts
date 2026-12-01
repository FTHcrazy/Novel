/**
 * work-sync 纯函数单测：镜像式同步计划的判定规则
 */
import { describe, expect, it } from "vitest";
import { planCharacterSync } from "./work-sync";
import type { OutlineEntityMirror, WorkCharacterSource } from "./work-sync";

const source = (patch: Partial<WorkCharacterSource> = {}): WorkCharacterSource => ({
  id: "e-1",
  type: "character",
  name: "林晚",
  aliases: ["晚晚"],
  summary: "主角",
  content: "",
  ...patch,
});

const mirror = (patch: Partial<OutlineEntityMirror> = {}): OutlineEntityMirror => ({
  id: "e-1",
  type: "char",
  name: "林晚",
  aliases: "晚晚",
  body: "主角",
  colorSlot: "",
  ...patch,
});

describe("planCharacterSync", () => {
  it("作品侧有、大纲侧没有 → 新建", () => {
    const plan = planCharacterSync([], [source()]);
    expect(plan).toHaveLength(1);
    expect(plan[0].isNew).toBe(true);
    expect(plan[0].entity).toEqual(mirror());
  });

  it("两边内容一致 → 不产出写入（幂等，重复装载零 UPDATE）", () => {
    expect(planCharacterSync([mirror()], [source()])).toEqual([]);
  });

  it("作品侧改名 / 改简介 → 覆写，但保留大纲侧展示色", () => {
    const plan = planCharacterSync(
      [mirror({ colorSlot: "rose" })],
      [source({ name: "林晚晴", summary: "女主角" })],
    );
    expect(plan).toHaveLength(1);
    expect(plan[0].isNew).toBe(false);
    expect(plan[0].entity.name).toBe("林晚晴");
    expect(plan[0].entity.body).toBe("女主角");
    expect(plan[0].entity.colorSlot).toBe("rose");
  });

  it("summary 为空时用 content 兜底；aliases 逗号拼接", () => {
    const plan = planCharacterSync(
      [],
      [source({ summary: "", content: "长简介", aliases: ["A", "B"] })],
    );
    expect(plan[0].entity.body).toBe("长简介");
    expect(plan[0].entity.aliases).toBe("A,B");
  });

  it("超长字段按大纲实体上限收敛（name 40 / aliases 200 / body 2000）", () => {
    const plan = planCharacterSync(
      [],
      [source({ name: "名".repeat(50), aliases: ["别".repeat(120), "号".repeat(120)], summary: "简".repeat(3000) })],
    );
    expect(plan[0].entity.name.length).toBe(40);
    expect(plan[0].entity.aliases.length).toBe(200);
    expect(plan[0].entity.body.length).toBe(2000);
  });

  it("大纲侧多出来的实体不动（手建 ol-n-* / 已删角色的存档都保留）", () => {
    const plan = planCharacterSync([mirror({ id: "ol-n-1", name: "手建角色" })], []);
    expect(plan).toEqual([]);
  });

  it("空 id / 空名的作品要素跳过", () => {
    const plan = planCharacterSync([], [source({ id: "" }), source({ id: "e-2", name: "  " })]);
    expect(plan).toEqual([]);
  });

  it("类型映射：location→place、faction→force、item→item（后续拓展只改过滤）", () => {
    const plan = planCharacterSync([], [
      source({ id: "e-l", type: "location", name: "北境" }),
      source({ id: "e-f", type: "faction", name: "天枢宗" }),
      source({ id: "e-i", type: "item", name: "断水剑" }),
    ]);
    expect(plan.map((row) => row.entity.type)).toEqual(["place", "force", "item"]);
  });

  it("未知类型兜底为 char（防脏数据把实体写成不可渲染的类型）", () => {
    const plan = planCharacterSync([], [source({ type: "level_system" })]);
    expect(plan[0].entity.type).toBe("char");
  });

  it("多条角色保持传入顺序", () => {
    const plan = planCharacterSync([], [source({ id: "e-b" }), source({ id: "e-a" })]);
    expect(plan.map((row) => row.entity.id)).toEqual(["e-b", "e-a"]);
  });
});
