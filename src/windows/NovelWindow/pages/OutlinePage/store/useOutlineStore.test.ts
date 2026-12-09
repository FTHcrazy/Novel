/**
 * 大纲 store 关键路径单测（覆盖评审 P0/P1 里最容易再犯的回归）
 *
 * 1. openDraft(workId) 必须反查到已绑定作品的大纲（不能退化成「最近草稿」）；
 * 2. tidy → undo 槽号必须还原（快照不能拍在原地修改之后）；
 * 3. placeEvent 必须触发 era 收包（槽位变更路径统一自适应）；
 * 4. addEraNextTo 不得落库出重叠区间。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OutlineEntityDTO,
  OutlineEraDTO,
  OutlineEventDTO,
  OutlineProjectDTO,
} from "@/shared/types/electron";

vi.mock("antd", () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
  Modal: { confirm: vi.fn() },
}));

vi.mock("../../NovelPage/services/outline-service", () => ({
  fetchOutlineProjects: vi.fn(),
  fetchOutlineBundle: vi.fn(),
  createOutlineDraft: vi.fn(),
  bulkSaveOutline: vi.fn(async () => true),
  deleteOutlineEntity: vi.fn(async () => true),
  deleteOutlineEra: vi.fn(async () => true),
  deleteOutlineEvent: vi.fn(async () => true),
  deleteOutlineLane: vi.fn(async () => true),
  deleteOutlineZone: vi.fn(async () => true),
  moveOutlineCast: vi.fn(async () => true),
  removeOutlineCast: vi.fn(async () => true),
  renameOutlineProject: vi.fn(async () => true),
  saveOutlineEra: vi.fn(async () => true),
  saveOutlineEras: vi.fn(async () => true),
  saveOutlineEntity: vi.fn(async () => true),
  saveOutlineEvent: vi.fn(async () => true),
  saveOutlineLane: vi.fn(async () => true),
  saveOutlineZone: vi.fn(async () => true),
  setOutlineCast: vi.fn(async () => true),
  trashOutlineProject: vi.fn(async () => true),
  bindOutlineWork: vi.fn(async () => null),
  bindOutlineToExistingWork: vi.fn(async () => true),
  syncOutlineWorkCharacters: vi.fn(async () => null),
}));

import {
  bindOutlineWork,
  fetchOutlineBundle,
  fetchOutlineProjects,
  saveOutlineEra,
  saveOutlineEras,
  syncOutlineWorkCharacters,
} from "../../NovelPage/services/outline-service";
import {
  PLACEHOLDER_ERA_ID,
  compactedEras,
  resetOutlineStore,
  useOutlineStore,
} from "./useOutlineStore";

const project = (id: string, workId: string | null): OutlineProjectDTO => ({
  id,
  name: id,
  workId,
  updatedAt: 1,
  eventCount: 0,
});

const event = (
  id: string,
  laneId: string | null,
  slot: number,
  sort = 0,
): OutlineEventDTO => ({
  id,
  laneId,
  slot,
  sort,
  breakBefore: false,
  title: id,
  body: "",
  whenText: "",
  starred: false,
});

const era = (id: string, fromSlot: number, toSlot: number): OutlineEraDTO => ({
  id,
  name: id,
  note: "",
  colorSlot: "",
  fromSlot,
  toSlot,
  sort: fromSlot,
});

const bundle = (projectId: string) => ({
  project: project(projectId, projectId === "p2" ? "w9" : null),
  lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
  events: [],
  entities: [],
  casts: [],
  zones: [],
  eras: [],
  chapterRefs: {},
});

beforeEach(() => {
  resetOutlineStore();
  vi.mocked(fetchOutlineProjects).mockReset();
  vi.mocked(fetchOutlineBundle).mockReset();
  vi.mocked(syncOutlineWorkCharacters).mockReset();
  vi.mocked(syncOutlineWorkCharacters).mockResolvedValue(null);
});

describe("openDraft：projectId / workId 双键反查", () => {
  it("传 workId 打开已绑定作品的大纲，而不是最近草稿", async () => {
    vi.mocked(fetchOutlineProjects).mockResolvedValue({
      drafts: [project("d1", null)],
      works: [project("p2", "w9")],
    });
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));

    await useOutlineStore.getState().openDraft("w9");

    expect(fetchOutlineBundle).toHaveBeenCalledWith("p2");
    expect(useOutlineStore.getState().project?.id).toBe("p2");
  });

  it("无参仍落到最近编辑草稿", async () => {
    vi.mocked(fetchOutlineProjects).mockResolvedValue({
      drafts: [project("d1", null), project("d2", null)],
      works: [project("p2", "w9")],
    });
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));

    await useOutlineStore.getState().openDraft();

    expect(fetchOutlineBundle).toHaveBeenCalledWith("d1");
  });
});

describe("load：已绑定大纲装载即同步作品角色", () => {
  const entityDto = (id: string, name: string): OutlineEntityDTO => ({
    id,
    type: "char",
    name,
    aliases: "",
    body: "",
    colorSlot: "",
  });

  it("已绑定项目：同步被调用且实体全量写回内存", async () => {
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));
    vi.mocked(syncOutlineWorkCharacters).mockResolvedValue({
      inserted: 2,
      updated: 1,
      pushed: 0,
      entities: [entityDto("e-1", "林晚"), entityDto("e-2", "陆沉")],
    });

    await useOutlineStore.getState().load("p2");

    expect(syncOutlineWorkCharacters).toHaveBeenCalledWith("p2");
    expect(useOutlineStore.getState().entities.map((e) => e.id)).toEqual([
      "e-1",
      "e-2",
    ]);
  });

  it("未绑定草稿：不触发同步", async () => {
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));

    await useOutlineStore.getState().load("d1");

    expect(syncOutlineWorkCharacters).not.toHaveBeenCalled();
  });

  it("绑定新建作品后立刻同步：空作品也能拿到大纲里手建的角色", async () => {
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));
    vi.mocked(bindOutlineWork).mockResolvedValueOnce("w-new");
    vi.mocked(syncOutlineWorkCharacters).mockResolvedValueOnce({
      inserted: 0,
      updated: 0,
      pushed: 2,
      entities: [entityDto("ol-n-1", "林晚"), entityDto("ol-n-2", "陆沉")],
    });

    await useOutlineStore.getState().load("d1");
    // 草稿装载本身不发同步 IPC，这条断言保证下面的调用只来自绑定
    expect(syncOutlineWorkCharacters).not.toHaveBeenCalled();

    const ok = await useOutlineStore.getState().bindWork("新书", null);

    expect(ok).toBe(true);
    expect(bindOutlineWork).toHaveBeenCalledWith("d1", "新书", null);
    expect(useOutlineStore.getState().project?.workId).toBe("w-new");
    // 绑定后必须跑一次同步：作品是空的，这一趟只做「大纲手建角色 → 作品要素」
    expect(syncOutlineWorkCharacters).toHaveBeenCalledTimes(1);
    expect(syncOutlineWorkCharacters).toHaveBeenCalledWith("d1");
  });

  it("同步失败不阻断装载：bundle 数据保留", async () => {
    vi.mocked(fetchOutlineBundle).mockImplementation(async (id: string) => bundle(id));
    vi.mocked(syncOutlineWorkCharacters).mockRejectedValue(new Error("ipc down"));

    await useOutlineStore.getState().load("p2");

    expect(useOutlineStore.getState().loading).toBe(false);
    expect(useOutlineStore.getState().project?.id).toBe("p2");
  });
});

describe("tidy：先快照后应用，撤销可还原槽号", () => {
  it("整理把空洞展开成连续格，Ctrl+Z 还原", () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0), event("e2", "l1", 3)],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    useOutlineStore.getState().tidy();
    const tidied = useOutlineStore.getState().events;
    expect(tidied.find((item) => item.id === "e2")?.slot).toBe(1);

    useOutlineStore.getState().undo();
    const restored = useOutlineStore.getState().events;
    expect(restored.find((item) => item.id === "e2")?.slot).toBe(3);
  });
});

describe("placeEvent：槽位变更触发 era 收包", () => {
  it("把尾卡移到前面，时代带按剩余成员收缩", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0), event("e2", "l1", 1), event("e3", "l1", 3)],
      eras: [era("era1", 0, 3)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().placeEvent("e3", "l1", 1);

    const next = useOutlineStore.getState().eras.find((item) => item.id === "era1");
    expect(next).toMatchObject({ fromSlot: 0, toSlot: 1 });
  });

  it("拖进第二段的卡随段收拢一起走，仍停在段首（不留在旧槽）", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      // 第一段槽 0/1；第二段是作者手动拉的两格（4..5），卡 14 从槽 2 拖进去
      events: [event("e1", "l1", 0), event("e2", "l1", 1), event("e14", "l1", 2)],
      eras: [era("era1", 0, 1), era("era2", 4, 5)],
      zones: [],
      casts: [],
      entities: [],
    });

    // 落到第二段的首格
    await useOutlineStore.getState().placeEvent("e14", "l1", 4);

    const state = useOutlineStore.getState();
    const era2 = state.eras.find((item) => item.id === "era2");
    // 段被收拢到紧贴第一段（4..5 → 2..2：只有一张成员卡，bbox 只剩一格）
    expect(era2).toMatchObject({ fromSlot: 2, toSlot: 2 });
    // 卡必须跟着段走：留在槽 4 就是「框在左、卡在右」——拖进第二段的卡
    // 会停在该段开头右侧两格，等于没落进段
    expect(state.events.find((item) => item.id === "e14")?.slot).toBe(2);
  });

  it("删事件后段收缩，后续段的卡跟着段左移", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      // 第一段 0..2，第二段 5..5；删掉 e3 后第一段收到 0..1，第二段跟着左移
      events: [
        event("e1", "l1", 0),
        event("e2", "l1", 1),
        event("e3", "l1", 2),
        event("e4", "l1", 5),
      ],
      eras: [era("era1", 0, 2), era("era2", 5, 5)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().deleteEvent("e3");

    const state = useOutlineStore.getState();
    const era2 = state.eras.find((item) => item.id === "era2");
    const e4 = state.events.find((item) => item.id === "e4");
    // 第二段紧贴第一段（to=1 → from=2），卡与段同步左移 3 格
    expect(era2).toMatchObject({ fromSlot: 2, toSlot: 2 });
    expect(e4?.slot).toBe(2);
  });

  it("落格后 store 的段已收拢，渲染层 compactedEras 不再搬框", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0), event("e2", "l1", 1), event("e14", "l1", 2)],
      eras: [era("era1", 0, 1), era("era2", 4, 5)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().placeEvent("e14", "l1", 4);

    const state = useOutlineStore.getState();
    // 渲染层会对 eras 再跑一遍 compactEras：若 store 里的段还带洞，这一步就会
    // 只搬段框、卡留在原槽——两次收拢必须同源，否则首帧就是错位的
    expect(compactedEras(state.eras)).toEqual(state.eras);
  });
});

describe("addLane：默认命名（无线 = 主线，有线 = 副线 N 跳号）", () => {
  it("首条线叫主线，第二、三条按序号顺延且跳过占用", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [],
      events: [],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().addLane();
    expect(useOutlineStore.getState().lanes[0]?.name).toBe("主线");

    await useOutlineStore.getState().addLane();
    expect(useOutlineStore.getState().lanes[1]?.name).toBe("副线 2");

    // 作者把第二条改成「副线 3」的自定义序 → 新线跳号到 4
    useOutlineStore.setState({
      lanes: useOutlineStore.getState().lanes.map((lane, index) =>
        index === 1 ? { ...lane, name: "副线 3" } : lane,
      ),
    });
    await useOutlineStore.getState().addLane();
    expect(useOutlineStore.getState().lanes[2]?.name).toBe("副线 4");
  });
});

describe("addEraNextTo：新增段不得与邻段重叠", () => {
  it("在两段之间新增一段，邻段让位后区间互不重叠", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [],
      eras: [era("era1", 0, 1), era("era2", 2, 3)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().addEraNextTo("era1", false);

    const eras = useOutlineStore
      .getState()
      .eras.filter((item) => item.id !== "__placeholder__")
      .sort((a, b) => a.fromSlot - b.fromSlot);
    expect(eras.length).toBe(3);
    for (let index = 1; index < eras.length; index += 1) {
      expect(eras[index].fromSlot).toBeGreaterThan(eras[index - 1].toSlot);
    }
  });
});

describe("patchEra：纯改名也要落库", () => {
  it("只改名字（区间不变）同样调用 saveOutlineEra，名字不随重启回退", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [],
      eras: [era("era1", 0, 1)],
      zones: [],
      casts: [],
      entities: [],
    });
    vi.mocked(saveOutlineEra).mockClear();

    await useOutlineStore.getState().patchEra("era1", { name: "第一卷" });

    expect(
      useOutlineStore.getState().eras.find((item) => item.id === "era1")?.name,
    ).toBe("第一卷");
    expect(saveOutlineEra).toHaveBeenCalledWith(
      expect.objectContaining({ id: "era1", name: "第一卷", projectId: "p1" }),
    );
  });
});

describe("addEraNextTo：占位段（空白大纲首段）邻接新增", () => {
  it("先转正占位段再贴着新增：原领地保留，两段都落库", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [],
      eras: [
        {
          id: PLACEHOLDER_ERA_ID,
          name: "",
          note: "",
          colorSlot: "",
          fromSlot: 0,
          toSlot: 2,
          sort: 0,
        },
      ],
      zones: [],
      casts: [],
      entities: [],
    });
    vi.mocked(saveOutlineEra).mockClear();

    const newId = await useOutlineStore
      .getState()
      .addEraNextTo(PLACEHOLDER_ERA_ID, false);
    expect(newId).toBeTruthy();

    const eras = useOutlineStore.getState().eras;
    // 占位段已转正成真实段，原 3 格领地保留（不被新段顶替吞掉）
    const promoted = eras.find(
      (item) => item.id !== PLACEHOLDER_ERA_ID && item.id !== newId,
    );
    expect(promoted).toMatchObject({ fromSlot: 0, toSlot: 2 });
    // 新段紧贴其后
    const created = eras.find((item) => item.id === newId);
    expect(created).toMatchObject({ fromSlot: 3, toSlot: 3 });
    // 两段都落库（转正 + 新增各一次）
    expect(saveOutlineEra).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", fromSlot: 0, toSlot: 2 }),
    );
    expect(saveOutlineEra).toHaveBeenCalledWith(
      expect.objectContaining({ id: newId, projectId: "p1" }),
    );
  });
});

describe("addEraAt：时间条空白按列新增", () => {  it("默认 2 格、返回新段 id，并让原有段让位", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [],
      eras: [era("era1", 0, 1)],
      zones: [],
      casts: [],
      entities: [],
    });

    const id = await useOutlineStore.getState().addEraAt(0);
    expect(id).toBeTruthy();

    const eras = useOutlineStore
      .getState()
      .eras.filter((item) => item.id !== "__placeholder__")
      .sort((a, b) => a.fromSlot - b.fromSlot);
    const created = eras.find((item) => item.id === id);
    expect(created).toMatchObject({ fromSlot: 0, toSlot: 1 });
    for (let index = 1; index < eras.length; index += 1) {
      expect(eras[index].fromSlot).toBeGreaterThan(eras[index - 1].toSlot);
    }
  });
});

describe("createZoneFromPair：默认色轮换", () => {
  it("连续框两个区域，默认色从色槽交替取值（不再清一色 teal）", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0), event("e2", "l1", 2), event("e3", "l1", 5)],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    const { createZoneFromPair } = useOutlineStore.getState();
    await createZoneFromPair("e1", "e2");
    await createZoneFromPair("e2", "e3");

    const zones = useOutlineStore.getState().zones;
    expect(zones).toHaveLength(2);
    expect(zones[0].colorSlot).toBeTruthy();
    expect(zones[0].colorSlot).not.toBe(zones[1].colorSlot);
    // 区间归一：a/b 乱序传入也取 min..max
    expect(zones[1]).toMatchObject({ fromSlot: 2, toSlot: 5 });
  });
});

describe("createZoneFromPair：链序成员（包住起点 → 目标章节的所有章节）", () => {
  it("同槽堆叠下框第 1、3 张，成员含链上中间章节、不卷入目标之后的同槽邻卡", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      // 槽 0 堆 e1/e2、槽 2 堆 e3/e4（横向同列 / 纵向同行的多卡排布）；
      // 链序 = e1 → e2 → e3 → e4
      events: [
        event("e1", "l1", 0, 0),
        event("e2", "l1", 0, 1),
        event("e3", "l1", 2, 0),
        event("e4", "l1", 2, 1),
      ],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    const { createZoneFromPair } = useOutlineStore.getState();
    await createZoneFromPair("e1", "e3");

    const zone = useOutlineStore.getState().zones[0];
    // 链序切片：e1 → e2 → e3（含中间章节），e4 与 e3 同槽但不卷入
    expect(zone.memberIds).toEqual(["e1", "e2", "e3"]);
    expect(zone).toMatchObject({ fromSlot: 0, toSlot: 2 });
  });
});

describe("addEventAfter / addTrayEvent：右键新增的两种落点", () => {
  it("在此事件后新增＝同槽堆叠尾（不改链上其他事件的槽号）", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0), event("e2", "l1", 3, 4)],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().addEventAfter("e2");

    const added = useOutlineStore.getState().events.find((item) => item.id !== "e1" && item.id !== "e2");
    expect(added).toMatchObject({ laneId: "l1", slot: 3, sort: 5 });
    expect(useOutlineStore.getState().events.find((item) => item.id === "e1")?.slot).toBe(0);
  });

  it("空白新增＝待归类（laneId null），不进任何时间格", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", null, 0, 2)],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().addTrayEvent();

    const loose = useOutlineStore.getState().events.filter((item) => item.laneId === null);
    expect(loose).toHaveLength(2);
    expect(loose.some((item) => item.sort === 3)).toBe(true);
  });
});

describe("patchEra：改长度带着段内的卡一起走", () => {
  it("A 段加长 → 邻段保跨度右移，邻段里的卡同步右移（框与卡不脱节）", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("a", "l1", 0), event("b", "l1", 3)],
      eras: [era("era1", 0, 1), era("era2", 2, 3)],
      zones: [],
      casts: [],
      entities: [],
    });

    // 第 1 格起、共 4 格 → era1 = 0-3，era2 被推到 4-5
    await useOutlineStore.getState().patchEra("era1", { fromSlot: 0, toSlot: 3 });

    const state = useOutlineStore.getState();
    expect(state.eras.find((item) => item.id === "era1")).toMatchObject({
      fromSlot: 0,
      toSlot: 3,
    });
    // era2 保 2 格跨度，从 2 挪到 4
    expect(state.eras.find((item) => item.id === "era2")).toMatchObject({
      fromSlot: 4,
      toSlot: 5,
    });
    // b 属于 era2 → 跟着 +2
    expect(state.events.find((item) => item.id === "b")?.slot).toBe(5);
    expect(state.events.find((item) => item.id === "a")?.slot).toBe(0);
  });

  it("缩短不会把段内的事件甩到框外（下界取成员 bbox）", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("a", "l1", 0), event("b", "l1", 2)],
      eras: [era("era1", 0, 2)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().patchEra("era1", { fromSlot: 0, toSlot: 0 });

    expect(useOutlineStore.getState().eras.find((item) => item.id === "era1")).toMatchObject({
      fromSlot: 0,
      toSlot: 2,
    });
  });
});

describe("pushUndo：快照共享引用（不做 JSON 深拷贝）", () => {
  it("快照里的六表就是当时的 state 引用，后续编辑生成新数组、不污染快照", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [{ id: "l1", name: "", note: "", sort: 0 }],
      events: [event("e1", "l1", 0)],
      eras: [],
      zones: [],
      casts: [],
      entities: [],
    });
    const before = useOutlineStore.getState();
    useOutlineStore.getState().pushUndo();

    const snapshot = useOutlineStore.getState().undoStack.at(-1);
    expect(snapshot?.events).toBe(before.events);
    expect(snapshot?.lanes).toBe(before.lanes);

    // 走真实写路径：不可变更新 → 新数组，旧引用留在快照里做撤销底本
    await useOutlineStore.getState().patchEvent("e1", { title: "改过的标题" });
    expect(useOutlineStore.getState().events).not.toBe(before.events);
    expect(snapshot?.events[0].title).toBe("e1");

    useOutlineStore.getState().undo();
    expect(useOutlineStore.getState().events[0].title).toBe("e1");
  });
});

describe("deleteLane：收缩的时间段一次批量落库（评审 P2-14）", () => {
  beforeEach(() => {
    vi.mocked(saveOutlineEra).mockClear();
    vi.mocked(saveOutlineEras).mockClear();
  });

  it("删掉一条线 → 只发一次 erasSave，不再逐条 eraSave", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [
        { id: "l1", name: "主线", note: "", sort: 0 },
        { id: "l2", name: "副线", note: "", sort: 1 },
      ],
      events: [
        event("e1", "l1", 0),
        event("e2", "l1", 1),
        event("e3", "l2", 5),
      ],
      eras: [era("er1", 0, 5)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().deleteLane("l1");

    // 内存先收包：成员只剩 e3（槽 5）→ 区间收缩到 5..5
    expect(useOutlineStore.getState().eras[0]).toMatchObject({
      fromSlot: 5,
      toSlot: 5,
    });
    // 一次批量、零次逐条：50 个时间段也不该变成 50 次往返
    expect(saveOutlineEra).not.toHaveBeenCalled();
    expect(saveOutlineEras).toHaveBeenCalledTimes(1);
    expect(saveOutlineEras).toHaveBeenCalledWith("p1", [
      expect.objectContaining({ id: "er1", fromSlot: 5, toSlot: 5 }),
    ]);
  });

  it("区间没变化时不发多余的批量写", async () => {
    useOutlineStore.setState({
      project: project("p1", null),
      lanes: [
        { id: "l1", name: "主线", note: "", sort: 0 },
        { id: "l2", name: "副线", note: "", sort: 1 },
      ],
      events: [event("e1", "l1", 0), event("e3", "l2", 5)],
      // 只包 l2 成员：删 l1 不会改变它的区间
      eras: [era("er1", 5, 5)],
      zones: [],
      casts: [],
      entities: [],
    });

    await useOutlineStore.getState().deleteLane("l1");

    expect(saveOutlineEras).not.toHaveBeenCalled();
  });
});
