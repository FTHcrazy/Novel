/**
 * 项目生命周期切片（装载 / 草稿 / 改名 / 回收 / 绑作品）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例 ——
 * 所以本文件不读 store 单例（getState），一律走 `get()` / `set()`。
 */
import type {
  OutlineCharacterSyncResultDTO,
  OutlineProjectListResult,
} from "@/shared/types/electron";
import type { OutlineState, OutlineSlice } from "../outline-types";
import {
  bindOutlineToExistingWork,
  bindOutlineWork,
  createOutlineDraft,
  fetchOutlineBundle,
  fetchOutlineProjects,
  renameOutlineProject,
  syncOutlineWorkCharacters,
  trashOutlineProject,
} from "../../../NovelPage/services/outline-service";
import {
  commit,
  fb,
  adaptEras,
  ensurePlaceholderEra,
  currentLoadSeq,
  nextLoadSeq,
} from "../outline-support";

export type ProjectSlice = Pick<
  OutlineState,
  | "load"
  | "openDraft"
  | "newDraft"
  | "renameProject"
  | "renameProjectOf"
  | "trashProject"
  | "bindWork"
  | "bindExistingWork"
>;

export const createProjectSlice: OutlineSlice<ProjectSlice> = (set, get) => {
  /**
   * 作品要素 ⇄ 大纲实体的同步出口（绑定作品成功后 / 装载已绑定大纲时各调一次）。
   * 一次调用两个方向都做，幂等：内容没变的行不产出写入。
   *
   * - 作品 → 大纲：作品的要素卡是事实源，镜像进大纲当出场实体；
   * - 大纲 → 作品：把作者在大纲里手建的角色（`ol-n-*`）带进作品，绑定时
   *   （作品可能还是空的）与之后每次装载都补一次；
   * - 有实际写入时提示一条，让「为什么大纲里多了角色 / 作品里多了卡」可解释；
   * - 零变化静默：每次进大纲都跑，弹 toast 就是噪音；
   * - 失败静默：同步是锦上添花，大纲装载本身已经成功，不该再弹错打断作者；
   * - expectSeq 传入时（装载路径）只有最新代次能写状态，防止切换大纲后被
   *   迟到的同步结果覆盖新项目的实体；bind 路径不传 seq，靠项目 id 比对兜底。
   */
  const syncWorkCharactersInto = async (
    projectId: string,
    expectSeq?: number,
  ): Promise<void> => {
    let result: OutlineCharacterSyncResultDTO | null;
    try {
      result = await syncOutlineWorkCharacters(projectId);
    } catch (error) {
      console.error("[outline] 作品角色同步失败", error);
      return;
    }
    if (!result) return;
    if (expectSeq !== undefined && expectSeq !== currentLoadSeq()) return;
    if (get().project?.id !== projectId) return;
    set({ entities: result.entities });
    const pulled = result.inserted + result.updated;
    const pushed = result.pushed ?? 0;
    if (pulled > 0 || pushed > 0) {
      const parts: string[] = [];
      if (pulled > 0) parts.push(`同步作品要素 ${pulled} 条`);
      if (pushed > 0) parts.push(`带进作品 ${pushed} 条`);
      void fb().message.success(`已${parts.join(" · ")}`);
    }
  };

  return {
  load: async (projectId) => {
    const seq = nextLoadSeq();
    set({ loading: true });
    try {
      const bundle = await fetchOutlineBundle(projectId);
      if (seq !== currentLoadSeq()) return; // 过期结果：用户已经切到别的大纲
      if (!bundle) {
        set({ loading: false, project: null });
        return;
      }
      // 装载即对齐（段框与卡同源）：库里可能留着「段间有洞」的历史区间，而
      // 渲染层会按 compactedEras 收拢段框——框左移而卡不动就是首帧错位
      // （卡看着没落在段里）。这里用同一套自适应把卡与段一次对齐；算法幂等，
      // 不额外写库，后续任何编辑都会把对齐后的槽号自然写回。
      const seeded = ensurePlaceholderEra(bundle.eras);
      const adapted = adaptEras(bundle.events, seeded);
      set({
        loading: false,
        project: bundle.project,
        lanes: bundle.lanes,
        events: adapted.events,
        entities: bundle.entities,
        casts: bundle.casts,
        zones: bundle.zones,
        eras: adapted.eras,
        chapterRefs: bundle.chapterRefs,
        selEventId: null,
        selEntityId: null,
        zoneArm: null,
        drag: null,
        undoStack: [],
      });
      // 已绑定作品：装载即同步一遍角色要素（作品要素卡是事实源）。同步结果
      // 带全量实体，直接对齐内存；seq 守卫防止切换大纲时迟到结果覆盖新项目。
      // 草稿（workId 为空）没有可同步的来源，连 IPC 都不发。
      if (bundle.project.workId) {
        await syncWorkCharactersInto(bundle.project.id, seq);
      }
    } catch (error) {
      if (seq !== currentLoadSeq()) return; // 过期请求的失败不该弹 toast
      // 错误必须透出：吞掉它排查就只能靠猜（曾经为此空转过一轮）
      console.error("[outline] 大纲装载失败", error);
      set({ loading: false });
      void fb().message.error("大纲装载失败，请稍后重试");
    }
  },

  /** 打开草稿（大纲先行）：无参 = 最近编辑的草稿，没有就现场建一份（§7.1）。
   *  有参 = 目标 id，**projectId 或 workId 均可**：书卡角标 / 编辑器快捷键
   *  传的是 workId，早期只按 project.id 匹配，导致作品大纲永远打不开、还会
   *  凭空多出一份草稿（评审 P0-1）。
   *  并发去重：挂载 effect / 工具条切换器可能在极短时间内重复调进来；不去重
   *  就会各自 projectList + createOutlineDraft —— 一次进入凭空造出两个草稿
   *  （库里曾出现两条相差 2ms 的记录），迟到的 load 还会重置用户刚点的选中态。
   *  按目标 key 合并：同一目标的并发调用复用在途 Promise，带显式 id 的切换
   *  是不同 key，照常发起，不会被吞掉。 */
  openDraft: (() => {
    let inflight: Promise<void> | null = null;
    let inflightKey = "";
    const impl = async (projectId?: string): Promise<void> => {
      let list: OutlineProjectListResult;
      try {
        list = await fetchOutlineProjects();
      } catch (error) {
        console.error("[outline] 大纲列表读取失败", error);
        void fb().message.error("大纲列表读取失败，请稍后重试");
        return;
      }
      const pool = [...list.drafts, ...list.works];
      // workId 与 projectId 都可能是入口传入的目标：两种键都试
      const explicit = projectId
        ? pool.find((item) => item.id === projectId || item.workId === projectId)
        : undefined;
      if (projectId && !explicit) {
        // 目标还存在但还没建大纲（或已被删除）：明确告知，再落到最近草稿
        void fb().message.warning("没有找到这个目标的大纲，已打开最近的草稿");
      }
      const target = explicit ?? list.drafts[0] ?? null;
      if (target) {
        await get().load(target.id);
        return;
      }
      const created = await createOutlineDraft("");
      if (created) await get().load(created.id);
    };
    return (projectId?: string): Promise<void> => {
      const key = projectId ?? "*";
      // 无参默认打开与同目标的并发请求合并；带显式 id 的切换是
      // 另一个意图，必须真正发起（旧请求的结果由 outlineLoadSeq 拦掉）。
      if (inflight && key === inflightKey) return inflight;
      const run = impl(projectId).finally(() => {
        if (inflight === run) {
          inflight = null;
          inflightKey = "";
        }
      });
      inflight = run;
      inflightKey = key;
      return run;
    };
  })(),

  newDraft: async () => {
    const created = await createOutlineDraft("");
    if (created) {
      await get().load(created.id);
      void fb().message.success("已新建大纲草稿 · 随时从左上角切换器切回");
    } else {
      void fb().message.error("新建草稿失败，请稍后重试");
    }
  },

  renameProject: async (name) => {
    const project = get().project;
    if (!project) return;
    await get().renameProjectOf(project.id, name);
  },

  renameProjectOf: async (projectId, name) => {
    const trimmed = name.trim();
    if (!projectId || !trimmed) return;
    if (await commit(renameOutlineProject(projectId, trimmed))) {
      const current = get().project;
      if (current?.id === projectId) set({ project: { ...current, name: trimmed } });
    }
  },

  /** 软删除（回收站，30 天可恢复）；返回是否成功（组件据而切走） */
  trashProject: async (projectId) => {
    const ok = await trashOutlineProject(projectId);
    if (ok) void fb().message.success("已移入回收站，30 天内可恢复");
    return ok;
  },

  bindWork: async (name, genre) => {
    const project = get().project;
    if (!project) return false;
    const workId = await bindOutlineWork(project.id, name, genre);
    if (!workId) {
      void fb().message.error("创建作品失败：该书可能已绑定过其他大纲");
      return false;
    }
    set({ project: { ...project, workId } });
    void fb().message.success(`已创建《${name}》并绑定此大纲`);
    // 新建的作品是空的：此刻同步没有「作品 → 大纲」可拉，但会把大纲里已经
    // 写好的角色一并推成作品要素（否则同一批人要在两侧各录一遍）。
    await syncWorkCharactersInto(project.id);
    return true;
  },

  /** 绑定已有作品（作品先行场景）：成功后本大纲脱离草稿态，
   *  并立刻把作品的角色要素镜像进大纲（bindOutlineToExistingWork 幂等 +
   *  syncOutlineWorkCharacters 幂等，重试安全） */
  bindExistingWork: async (workId, workName) => {
    const project = get().project;
    if (!project) return false;
    const ok = await bindOutlineToExistingWork(project.id, workId);
    if (!ok) {
      void fb().message.error("绑定失败：该书可能已绑定过其他大纲");
      return false;
    }
    set({ project: { ...project, workId } });
    void fb().message.success(`已绑定到《${workName}》`);
    // 绑定成功 = 大纲第一次见到这本书：拉一遍角色，右侧 CastPicker 马上可选
    await syncWorkCharactersInto(project.id);
    return true;
  },

  };
};
