/**
 * 历史快照抽屉的关闭路径契约。
 *
 * 此前只有 ✕ 与 Esc 两条出口，点正文空白毫无反应 —— 真机上被读成
 * 「这个抽屉关不掉」。现在补了「点外部关闭」：文档级 `mousedown` 分流，
 * 落点在抽屉外才 `onClose()`，且绝不 preventDefault / stopPropagation
 * （同一次点击要继续派发给被点元素，与 SettingsDrawer 同一套战术）。
 *
 * 触发它的是顶栏「⋯ → 历史快照」：菜单浮层渲染在 body 上，不经过顶栏，
 * 所以「⋯」按钮与菜单项都带 `data-drawer-keep-open="snapshot"` —— 否则
 * mousedown 先把抽屉关掉、同一次 click 又 toggle 回来，表现为点了没反应。
 */
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as sass from "sass";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SnapshotDrawer from "./index";
import { useNovelViewStore } from "../../store/useNovelViewStore";

// P2-15：列表只回元数据，对比正文经服务按需取 —— 用桩控制返回内容
const { fetchSnapshotContent } = vi.hoisted(() => ({
  fetchSnapshotContent: vi.fn(),
}));
vi.mock("../../services/novel-service", () => ({ fetchSnapshotContent }));

/**
 * 抽屉开合已改由视图 store 持有（P2-11 第三刀）：原来 `open` / `onClose`
 * 由页面根透传，现在组件直接订阅。断言方式随之从「spy 回调」改成「读 store」——
 * 后者才能证明状态真的变了，而不只是「有人接了」。
 */
const buildProps = (
  over: Partial<Parameters<typeof SnapshotDrawer>[0]> = {},
) => ({
  snapshots: [],
  activeChapterId: "c1",
  currentContent: "",
  onRollback: vi.fn(),
  onSaveVersion: vi.fn(),
  ...over,
});

/** 收起态判据：两个右侧抽屉都没有开着 */
const isClosed = () => {
  const state = useNovelViewStore.getState();
  return !state.snapshotOpen && !state.settingsOpen;
};

beforeEach(() => {
  vi.clearAllMocks();
  useNovelViewStore.getState().reset();
  useNovelViewStore.setState({ snapshotOpen: true });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("SnapshotDrawer：关闭路径", () => {
  it("落点在抽屉外部 → 关闭，且不拦截这次点击", () => {
    render(<SnapshotDrawer {...buildProps()} />);

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const clickSpy = vi.fn();
    outside.addEventListener("click", clickSpy);

    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    const preventSpy = vi.spyOn(down, "preventDefault");
    outside.dispatchEvent(down);

    expect(isClosed()).toBe(true);
    // 关键：绝不拦截 —— 否则被点元素收不到这次点击（第一击被吞）
    expect(preventSpy).not.toHaveBeenCalled();

    outside.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("落点在抽屉内 → 不关闭", () => {
    const { container } = render(<SnapshotDrawer {...buildProps()} />);

    const drawer = container.querySelector(".nv-snap");
    expect(drawer).not.toBeNull();
    fireEvent.mouseDown(drawer!);
    expect(isClosed()).toBe(false);
  });

  it("落在触发入口上（data-drawer-keep-open=snapshot） → 不关闭", () => {
    render(<SnapshotDrawer {...buildProps()} />);

    // 顶栏「⋯」与菜单项都带这个标记：它们自带 toggle 语义，不算「外部」
    const trigger = document.createElement("button");
    trigger.setAttribute("data-drawer-keep-open", "snapshot");
    document.body.appendChild(trigger);

    fireEvent.mouseDown(trigger);
    expect(isClosed()).toBe(false);
  });

  it("✕ 与 Esc 两条老出口仍通", () => {
    render(<SnapshotDrawer {...buildProps()} />);

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(isClosed()).toBe(true);

    // Esc 是第二条路径：重新打开再按一次。setState 必须包 act ——
    // 让订阅触发的重渲染先 flush，Esc 监听的 effect 才挂得上
    act(() => useNovelViewStore.setState({ snapshotOpen: true }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isClosed()).toBe(true);
  });

  it("收起态不挂外部监听：点正文不会误关任何东西", () => {
    useNovelViewStore.setState({ snapshotOpen: false });
    render(<SnapshotDrawer {...buildProps()} />);

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    fireEvent.mouseDown(outside);
    expect(isClosed()).toBe(true);
  });
});

/**
 * 收起态必须真的下屏。
 *
 * 真机反馈：关掉「排版与偏好」后它还在，而且和历史快照并排。
 * 两个抽屉都是 `position:absolute; right:0; width:300px` 的自绘浮层，收起只靠
 * `translateX(100%)` 推出**定位容器**右缘 —— 容器比窗口窄（右侧还有支撑面板）时，
 * 推出去的那一块仍停在可见区。所以收起态必须同时 `visibility: hidden`
 * （不可见 / 不可点 / 不可聚焦），展开态再显式 visible，不靠位移赌父容器会裁切。
 */
describe("右侧抽屉收起的可见性隔离（.nv-snap / .nv-setting）", () => {
  const compile = (rel: string): string =>
    sass
      .compile(path.join(process.cwd(), rel), { style: "expanded" })
      .css.replace(/\/\*[\s\S]*?\*\//g, "");

  const block = (css: string, selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf("}", at));
  };

  const cases = [
    ["历史快照", "src/windows/NovelWindow/pages/NovelPage/components/SnapshotDrawer/index.scss", ".nv-snap"],
    ["排版与偏好", "src/windows/NovelWindow/pages/NovelPage/components/SettingsDrawer/index.scss", ".nv-setting"],
  ] as const;

  for (const [name, file, root] of cases) {
    it(`${name}：收起态 visibility:hidden，展开态 visible`, () => {
      const css = compile(file);

      const base = block(css, root);
      expect(base).toContain("transform: translateX(100%)");
      expect(base, "收起态不能只靠位移，必须真的不可见").toContain(
        "visibility: hidden",
      );

      const open = block(css, `${root}.is-open`);
      expect(open).toContain("transform: none");
      expect(open).toContain("visibility: visible");
    });
  }
});

describe("SnapshotDrawer：手动版本（P1-6）", () => {
  const manual = {
    id: "s2",
    chapterId: "c1",
    deltaWords: 12,
    kind: "manual" as const,
    label: "改完开头",
    createdAt: 1_700_000_000_000,
  };
  const auto = {
    id: "s1",
    chapterId: "c1",
    deltaWords: 5,
    kind: "auto" as const,
    label: "",
    createdAt: 1_700_000_100_000,
  };

  it("手动版本显示备注条，自动快照显示字数增量", () => {
    render(<SnapshotDrawer {...buildProps({ snapshots: [auto, manual] })} />);
    expect(screen.getByText("改完开头")).toBeTruthy();
    expect(screen.getByText(/\+5 字/)).toBeTruthy();
  });

  it("存为版本：先展开备注输入，回车才提交（备注可空）", () => {
    const onSaveVersion = vi.fn();
    render(<SnapshotDrawer {...buildProps({ onSaveVersion })} />);

    fireEvent.click(screen.getByRole("button", { name: /存为版本/ }));
    // 只点开输入框不该立刻写库 —— 作者还没说这一版叫什么
    expect(onSaveVersion).not.toHaveBeenCalled();

    const input = screen.getByLabelText("版本备注");
    fireEvent.change(input, { target: { value: "  大纲对齐前  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSaveVersion).toHaveBeenCalledWith("大纲对齐前");
  });

  it("对比：正文按需单条取，以当前正文为右侧，列出增删行与统计", async () => {
    fetchSnapshotContent.mockResolvedValueOnce("第一段。");
    render(
      <SnapshotDrawer
        {...buildProps({ snapshots: [auto], currentContent: "第一段。\n新增一段。" })}
      />,
    );

    fireEvent.click(screen.getByLabelText(/对比/));
    // 正文按需取：属于该章的快照用它的 id 拉一次
    await waitFor(() => expect(fetchSnapshotContent).toHaveBeenCalledWith("c1", "s1"));

    // 相对当前正文：新增 1 行、删除 0 行
    await waitFor(() => expect(screen.getByText("+1")).toBeTruthy());
    expect(screen.getByText("−0")).toBeTruthy();
    // 新增行带 + 前缀，保留行带两个空格前缀
    expect(screen.getByText(/\+ 新增一段。/)).toBeTruthy();
  });

  it("再点一次对比收起（同一时刻只展开一个版本）", async () => {
    fetchSnapshotContent.mockResolvedValue("第一段。");
    const { container } = render(
      <SnapshotDrawer {...buildProps({ snapshots: [auto], currentContent: "第一段。" })} />,
    );

    fireEvent.click(screen.getByLabelText(/对比/));
    await waitFor(() =>
      expect(container.querySelector(".nv-snap__diff")).not.toBeNull(),
    );

    fireEvent.click(screen.getByLabelText(/对比/));
    expect(container.querySelector(".nv-snap__diff")).toBeNull();
  });
});
