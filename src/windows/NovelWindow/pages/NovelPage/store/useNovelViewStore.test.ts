import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  selectEffectiveLeftOpen,
  selectEffectiveRightOpen,
  selectPageOverlayOpen,
  selectRightDrawer,
  useNovelViewStore,
} from "./useNovelViewStore";

/**
 * 视图状态 store 的单元契约（P2-11 第三刀）。
 *
 * 这一层原来由 `useNovelViewState` 的 useState 持有，靠组件测试间接覆盖。
 * 搬到 store 后它成了「多组件共享的单一真相」，几条容易改坏的语义必须直接钉住：
 *
 * 1. **右侧一格抽屉互斥**：settings / snapshot 同时 open 会完全重叠，
 *    表现是「关不掉」「怎么冒出历史快照」；
 * 2. **专注模式让位**：`leftOpen` / `rightOpen` 的派生值要为 false；
 * 3. **顶栏 toggle 语义**：设定中心再点一次必须收起（REQ-050 修法 ③）；
 * 4. **首屏 Tab 只定一次**：用户切过之后不能再被数据拽回去（O-14）。
 */

const state = () => useNovelViewStore.getState();

beforeEach(() => {
  state().reset();
});

describe("初始状态", () => {
  it("左栏展开、右栏收起、无抽屉、无浮层", () => {
    const s = state();
    expect(s.leftOpen).toBe(true);
    expect(s.rightOpen).toBe(false);
    expect(s.focusMode).toBe(false);
    expect(selectRightDrawer(s)).toBeNull();
    expect(selectPageOverlayOpen(s)).toBe(false);
    expect(s.panelTab).toBe("entity");
    expect(s.toast).toBeNull();
  });
});

describe("左右栏与专注模式", () => {
  it("toggleLeft / toggleRight 只翻自己", () => {
    state().toggleLeft();
    expect(state().leftOpen).toBe(false);
    expect(state().rightOpen).toBe(false);

    state().toggleRight();
    expect(state().rightOpen).toBe(true);
    expect(state().leftOpen).toBe(false);
  });

  it("专注模式下左右栏派生值让位，但底层开关不被抹掉", () => {
    state().toggleFocus();
    const s = state();
    expect(s.focusMode).toBe(true);
    // 派生值为 false（视觉让位）
    expect(selectEffectiveLeftOpen(s)).toBe(false);
    expect(selectEffectiveRightOpen(s)).toBe(false);
    // 退出专注后回到用户原来的开合状态，不需要重新点开
    expect(s.leftOpen).toBe(true);
    state().exitFocus();
    expect(selectEffectiveLeftOpen(state())).toBe(true);
  });

  it("右栏宽度夹取到 280–460", () => {
    state().setRightWidth(100);
    expect(state().rightWidth).toBe(280);
    state().setRightWidth(9999);
    expect(state().rightWidth).toBe(460);
    state().setRightWidth(360);
    expect(state().rightWidth).toBe(360);
  });
});

describe("右侧一格抽屉互斥", () => {
  it("开排版会关掉快照，开快照会关掉排版", () => {
    state().openSettings();
    expect(selectRightDrawer(state())).toBe("settings");

    state().openSnapshot();
    const s = state();
    expect(selectRightDrawer(s)).toBe("snapshot");
    expect(s.settingsOpen).toBe(false);

    state().toggleSettings();
    expect(selectRightDrawer(state())).toBe("settings");
    expect(state().snapshotOpen).toBe(false);
  });

  it("rightDrawer 派生优先级固定为 settings（两个都真也只显示一个）", () => {
    // 绕过开关直接 set：派生值仍只给一个答案，永不两个叠一屏
    useNovelViewStore.setState({ settingsOpen: true, snapshotOpen: true });
    expect(selectRightDrawer(state())).toBe("settings");
  });

  it("closeRightDrawer 一次关干净（关排版不该露出底下那个快照）", () => {
    useNovelViewStore.setState({ settingsOpen: true, snapshotOpen: true });
    state().closeRightDrawer();
    const s = state();
    expect(s.settingsOpen).toBe(false);
    expect(s.snapshotOpen).toBe(false);
  });

  it("顶栏按钮即开关：再点一次收起", () => {
    state().toggleSettings();
    expect(state().settingsOpen).toBe(true);
    state().toggleSettings();
    expect(state().settingsOpen).toBe(false);

    state().toggleSnapshot();
    expect(state().snapshotOpen).toBe(true);
    state().toggleSnapshot();
    expect(state().snapshotOpen).toBe(false);
  });
});

describe("设定中心与页内浮层", () => {
  it("openSettingCenter 可带聚焦分类，close 清空", () => {
    state().openSettingCenter("realm-1");
    expect(state().settingCenterOpen).toBe(true);
    expect(state().settingFocusId).toBe("realm-1");

    state().closeSettingCenter();
    expect(state().settingCenterOpen).toBe(false);
    expect(state().settingFocusId).toBeNull();
  });

  it("toggleSettingCenter 收起时清掉聚焦分类（REQ-050 修法 ③）", () => {
    state().openSettingCenter("realm-1");
    state().toggleSettingCenter();
    const s = state();
    expect(s.settingCenterOpen).toBe(false);
    expect(s.settingFocusId).toBeNull();
  });

  it("pageOverlayOpen 只看两个带遮罩的 Modal", () => {
    state().openSettings();
    expect(selectPageOverlayOpen(state())).toBe(false);

    state().openTypeManager();
    expect(selectPageOverlayOpen(state())).toBe(true);

    state().openSettingCenter();
    state().closeTypeManager();
    expect(selectPageOverlayOpen(state())).toBe(true);
  });

  it("dismissPageOverlays 同时收掉设定中心与类型管理", () => {
    state().openSettingCenter("realm-1");
    state().openTypeManager();
    state().dismissPageOverlays();
    const s = state();
    expect(s.settingCenterOpen).toBe(false);
    expect(s.settingFocusId).toBeNull();
    expect(s.typeManagerOpen).toBe(false);
  });
});

describe("右栏 Tab / 工具面板", () => {
  it("selectPanelTab 退出工具二级面板并展开右栏", () => {
    state().openToolSub("naming");
    expect(state().toolSub).toBe("naming");
    expect(state().panelTab).toBe("tools");
    expect(state().rightOpen).toBe(true);

    state().selectPanelTab("outline");
    const s = state();
    expect(s.panelTab).toBe("outline");
    expect(s.toolSub).toBeNull();
  });

  it("openToolSub 必须同时切到工具 Tab（否则面板渲染在看不见的地方）", () => {
    state().selectPanelTab("entity");
    state().openToolSub("sensitive");
    const s = state();
    expect(s.panelTab).toBe("tools");
    expect(s.toolSub).toBe("sensitive");
    expect(s.rightOpen).toBe(true);
  });

  it("seedPanelTab 只在用户没切过时生效一次（O-14）", () => {
    // 空书：首屏落大纲
    state().seedPanelTab(false);
    expect(state().panelTab).toBe("outline");
    expect(state().panelTabSeeded).toBe(true);

    // 之后再调不覆盖
    state().seedPanelTab(true);
    expect(state().panelTab).toBe("outline");
  });

  it("用户手动切过 Tab 后 seedPanelTab 不再插手", () => {
    state().selectPanelTab("search");
    state().seedPanelTab(false);
    expect(state().panelTab).toBe("search");
  });

  it("有要素时 seedPanelTab 保持默认的「要素」", () => {
    state().seedPanelTab(true);
    expect(state().panelTab).toBe("entity");
  });
});

describe("要素详情与跳转浮层", () => {
  it("openEntityDetail 必须一并切回「要素」tab（否则详情渲染在看不见的地方）", () => {
    state().selectPanelTab("note");
    state().openEntityDetail("e1");
    const s = state();
    expect(s.detailEntityId).toBe("e1");
    expect(s.panelTab).toBe("entity");
    expect(s.rightOpen).toBe(true);

    state().closeEntityDetail();
    expect(state().detailEntityId).toBeNull();
  });

  it("跳转浮层开关", () => {
    state().openJump();
    expect(state().jumpOpen).toBe(true);
    state().closeJump();
    expect(state().jumpOpen).toBe(false);
  });
});

describe("轻提示计时", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("到点自动消失", () => {
    state().showToast("已保存");
    expect(state().toast?.text).toBe("已保存");
    expect(state().toast?.tone).toBe("success");

    vi.runAllTimers();
    expect(state().toast).toBeNull();
  });

  it("重复同文案会重置计时器（不因旧 timer 提前消失）", () => {
    state().showToast("已保存");
    vi.advanceTimersByTime(2000);
    // 第二条：旧 timer 必须被清掉，否则 400ms 后就消失了
    state().showToast("已保存");
    vi.advanceTimersByTime(2000);
    expect(state().toast).not.toBeNull();
    vi.runAllTimers();
    expect(state().toast).toBeNull();
  });

  it("closeToast 立即清掉并取消计时器", () => {
    state().showToast("出错了", "error");
    state().closeToast();
    expect(state().toast).toBeNull();
    // 残留的 timer 不该在之后把状态改出意外值
    vi.runAllTimers();
    expect(state().toast).toBeNull();
  });
});

describe("reset（切书 / 测试复位）", () => {
  it("把全部视图态恢复初始值", () => {
    state().toggleLeft();
    state().openSettings();
    state().openSettingCenter("realm-1");
    state().openTypeManager();
    state().openEntityDetail("e1");
    state().selectPanelTab("tools");

    state().reset();

    const s = state();
    expect(s.leftOpen).toBe(true);
    expect(s.rightOpen).toBe(false);
    expect(s.focusMode).toBe(false);
    expect(s.panelTab).toBe("entity");
    expect(s.panelTabSeeded).toBe(false);
    expect(s.detailEntityId).toBeNull();
    expect(selectRightDrawer(s)).toBeNull();
    expect(selectPageOverlayOpen(s)).toBe(false);
  });
});
