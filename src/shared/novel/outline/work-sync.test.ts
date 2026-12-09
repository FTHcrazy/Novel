/**
 * work-sync 纯函数单测：两个方向的同步计划判定规则
 */
import { describe, expect, it } from "vitest";
import { planCharacterSync, planOutlineToWorkSync, splitOutlineAliases } from "./work-sync";
import type {
  OutlineEntityMirror,
  WorkCharacterSource,
  WorkEntityTarget,
} from "./work-sync";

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

const local = (patch: Partial<OutlineEntityMirror> = {}): OutlineEntityMirror => ({
  id: "ol-n-1",
  type: "char",
  name: "林晚",
  aliases: "",
  body: "主角",
  colorSlot: "",
  ...patch,
});

const target = (patch: Partial<WorkEntityTarget> = {}): WorkEntityTarget => ({
  id: "ol-n-1",
  name: "林晚",
  summary: "主角",
  deleted: false,
  ...patch,
});

describe("planOutlineToWorkSync（大纲 → 作品）", () => {
  it("手建实体推成作品要素：char → character，body 落到一句话简介", () => {
    const plan = planOutlineToWorkSync([local()], []);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      id: "ol-n-1",
      type: "character",
      name: "林晚",
      summary: "主角",
      isNew: true,
    });
  });

  it("镜像实体（id 不是 ol-n-*）不推：反过来写会把作品旧值覆盖回去", () => {
    expect(planOutlineToWorkSync([local({ id: "e-1" })], [])).toEqual([]);
  });

  it("作品侧已有一致的同 id 卡 → 零写入（装载时可放心重跑）", () => {
    expect(planOutlineToWorkSync([local()], [target()])).toEqual([]);
  });

  it("作品侧同 id 但名字 / 简介变了 → 覆盖，isNew=false", () => {
    const plan = planOutlineToWorkSync(
      [local({ name: "林晚晴", body: "女主角" })],
      [target()],
    );
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ isNew: false, name: "林晚晴", summary: "女主角" });
  });

  it("只改别名也会推：别名清单变了同样要落到作品侧", () => {
    const plan = planOutlineToWorkSync(
      [local({ aliases: "晚晚,阿晚" })],
      [target({ aliases: ["晚晚"] })],
    );
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ isNew: false, aliases: ["晚晚", "阿晚"] });
  });

  it("作品侧已进回收站 → 跳过，不替作者复活", () => {
    expect(planOutlineToWorkSync([local()], [target({ deleted: true })])).toEqual([]);
  });

  it("线索（clue）没有作品侧槽位 → 不推", () => {
    expect(planOutlineToWorkSync([local({ type: "clue" })], [])).toEqual([]);
  });

  it("地点 / 势力 / 物品按反向表映射", () => {
    const plan = planOutlineToWorkSync(
      [
        local({ id: "ol-n-p", type: "place", name: "北境" }),
        local({ id: "ol-n-f", type: "force", name: "天枢宗" }),
        local({ id: "ol-n-i", type: "item", name: "断水剑" }),
      ],
      [],
    );
    expect(plan.map((row) => row.type)).toEqual(["location", "faction", "item"]);
  });

  it("空名跳过；超长字段按作品侧上限收敛", () => {
    const plan = planOutlineToWorkSync(
      [local({ name: "  " }), local({ id: "ol-n-2", name: "名".repeat(50), body: "简".repeat(3000) })],
      [],
    );
    expect(plan).toHaveLength(1);
    expect(plan[0].name.length).toBe(40);
    expect(plan[0].summary.length).toBe(2000);
  });

  it("保持大纲实体的传入顺序", () => {
    const plan = planOutlineToWorkSync(
      [local({ id: "ol-n-b" }), local({ id: "ol-n-a" })],
      [],
    );
    expect(plan.map((row) => row.id)).toEqual(["ol-n-b", "ol-n-a"]);
  });
});

describe("splitOutlineAliases", () => {
  it("中英文逗号、顿号、换行都当分隔符，去空白", () => {
    expect(splitOutlineAliases("晚晚, 阿晚，小晚、晚\n", "林晚")).toEqual([
      "晚晚",
      "阿晚",
      "小晚",
      "晚",
    ]);
  });

  it("丢弃与正名相同的别名与重复项", () => {
    expect(splitOutlineAliases("林晚,林晚,晚晚", "林晚")).toEqual(["晚晚"]);
  });

  it("空字符串得到空数组", () => {
    expect(splitOutlineAliases("", "林晚")).toEqual([]);
  });
});
