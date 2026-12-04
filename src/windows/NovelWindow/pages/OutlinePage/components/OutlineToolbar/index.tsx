/**
 * 工具条（§7.1）：左「切换器（草稿组/作品大纲组/新建）+ 草稿徽章 + 绑定作品
 * （由此建书 / 绑定已有作品双模式）」，中「时间轴/大纲 + 方向」，右「检索 + 一键整理 + 新事件」。
 * 组件库优先（AGENTS §6.1.2）：下拉 = Dropdown、按钮 = Button、分段 = Segmented。
 */
import { useEffect, useMemo, useState } from "react";
import { App, Button, Dropdown, Input, Modal, Segmented, Select, Tooltip } from "antd";
import {
  ArrowLeftOutlined,
  PlusOutlined,
  SearchOutlined,
  SortAscendingOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import SvgIcon from "@/shared/components/SvgIcon";
import horizontalSvg from "@/assets/novel/horizontal.svg?raw";
import verticalSvg from "@/assets/novel/vertical.svg?raw";
import {
  useOutlineStore,
  type OutlineDir,
  type OutlineMode,
} from "../../store/useOutlineStore";
import {
  fetchOutlineProjects,
  fetchUnboundWorks,
} from "../../../NovelPage/services/outline-service";
import type { OutlineProjectDTO } from "@/shared/types/electron";
import { openRenameDialog } from "../RenameDialog/openRename";
import { useDebouncedSync } from "./use-debounced-sync";
import "./index.scss";

/** 相对时间（切换器 meta 口径：刚刚 / N 分钟前 / 昨天 / N 天前） */
function relativeTime(updatedAt: number): string {
  const diff = Date.now() - updatedAt;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

export default function OutlineToolbar({
  onBackToShelf,
}: {
  onBackToShelf: () => void;
}) {
  const { message, modal } = App.useApp();
  const project = useOutlineStore((s) => s.project);
  const events = useOutlineStore((s) => s.events);
  const casts = useOutlineStore((s) => s.casts);
  const entities = useOutlineStore((s) => s.entities);
  const lanes = useOutlineStore((s) => s.lanes);
  const mode = useOutlineStore((s) => s.mode);
  const dir = useOutlineStore((s) => s.dir);
  const query = useOutlineStore((s) => s.query);
  const zoom = useOutlineStore((s) => s.zoom);
  const setMode = useOutlineStore((s) => s.setMode);
  const setDir = useOutlineStore((s) => s.setDir);
  const setQuery = useOutlineStore((s) => s.setQuery);
  const setZoom = useOutlineStore((s) => s.setZoom);
  const newDraft = useOutlineStore((s) => s.newDraft);
  const openDraft = useOutlineStore((s) => s.openDraft);
  const trashProject = useOutlineStore((s) => s.trashProject);
  const addLane = useOutlineStore((s) => s.addLane);
  const addEvent = useOutlineStore((s) => s.addEvent);
  const tidy = useOutlineStore((s) => s.tidy);
  const bindWork = useOutlineStore((s) => s.bindWork);
  const bindExistingWork = useOutlineStore((s) => s.bindExistingWork);

  /** 搜索：本地即时回显，静默 120ms 才写 store（击键不再触发三处全量扫描） */
  const [searchDraft, setSearchDraft, flushSearch] = useDebouncedSync(query, setQuery);

  const [projects, setProjects] = useState<OutlineProjectList>({
    drafts: [],
    works: [],
  });
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const [bindName, setBindName] = useState("");
  /** 绑定双模式：「create」由此建书 / 「existing」绑定已有作品（作品先行） */
  const [bindMode, setBindMode] = useState<"create" | "existing">("create");
  const [unboundWorks, setUnboundWorks] = useState<Array<{ id: string; name: string }>>([]);
  const [bindTarget, setBindTarget] = useState<string | null>(null);

  // 切换器面板打开时拉一次项目列表（草稿按最近编辑序，§7.1）
  useEffect(() => {
    if (!switcherOpen) return;
    fetchOutlineProjects()
      .then(setProjects)
      .catch(() => setProjects({ drafts: [], works: [] }));
  }, [switcherOpen]);

  const stats = useMemo(() => {
    const eventIds = new Set(events.map((event) => event.id));
    const chars = new Set<string>();
    for (const cast of casts) {
      if (eventIds.has(cast.eventId)) chars.add(cast.entityId);
    }
    return `事件 ${events.length} · 要素 ${chars.size} · 时间线 ${lanes.length}`;
  }, [events, casts, lanes]);

  const isDraft = project !== null && project.workId === null;
  const projectName = project ? project.name || "未命名大纲" : "大纲工作台";

  const menu = {
    items: [
      { type: "group" as const, label: `大纲草稿 ${projects.drafts.length}` },
      ...projects.drafts.map((draft) => ({
        key: draft.id,
        label: (
          <span className="ol-switcher__item">
            <span
              className={`ol-switcher__name${draft.id === project?.id ? " is-current" : ""}`}
            >
              {draft.name || "未命名大纲"}
            </span>
            <span className="ol-switcher__meta">
              {relativeTime(draft.updatedAt)}
            </span>
          </span>
        ),
      })),
      { type: "divider" as const },
      { type: "group" as const, label: "作品大纲（最近 5 部）" },
      ...projects.works.slice(0, 5).map((work) => ({
        key: work.id,
        label: (
          <span className="ol-switcher__item">
            <span
              className={`ol-switcher__name${work.id === project?.id ? " is-current" : ""}`}
            >
              {work.name || "未命名大纲"}
            </span>
            <span className="ol-switcher__meta">
              {relativeTime(work.updatedAt)}
            </span>
          </span>
        ),
      })),
      { type: "divider" as const },
      {
        key: "__new__",
        label: (
          <span className="ol-switcher__new">
            <PlusOutlined /> 新建草稿
          </span>
        ),
      },
      ...(project
        ? [
            {
              key: "__rename__",
              label: "重命名当前大纲",
            },
            ...(isDraft
              ? [
                  {
                    key: "__trash__",
                    label: (
                      <span className="ol-switcher__danger">
                        ✕ 移入回收站（30 天可恢复）
                      </span>
                    ),
                  },
                ]
              : []),
          ]
        : []),
    ],
    onClick: ({ key }: { key: string }) => {
      setSwitcherOpen(false);
      if (key === "__new__") {
        void newDraft();
        return;
      }
      if (key === "__rename__") {
        openRenameDialog(projectName);
        return;
      }
      if (key === "__trash__" && project) {
        modal.confirm({
          title: `删除「${projectName}」？`,
          content: `删除后移入回收站，30 天内可在回收站恢复。${lanes.length} 条时间线、${events.length} 个事件、${entities.length} 个角色会一并移入回收站。`,
          okText: "✕ 移入回收站",
          okButtonProps: { danger: true },
          cancelText: "取消",
          onOk: async () => {
            const ok = await trashProject(project.id);
            if (ok) await openDraft(); // 落到下一份草稿（没有则现场补一份）
          },
        });
        return;
      }
      const target = [...projects.drafts, ...projects.works].find(
        (item) => item.id === key,
      );
      if (target) void openDraft(target.id);
    },
  };

  return (
    <header className="ol-toolbar">
      <Button
        className="ol-toolbar__back"
        type="text"
        icon={<ArrowLeftOutlined />}
        onClick={onBackToShelf}
        aria-label="返回书架"
      />
      <Dropdown
        menu={menu}
        trigger={["click"]}
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        classNames={{ root: "ol-switcher-popup" }}
      >
        <Button
          className="ol-toolbar__switcher"
          type="text"
          aria-label="切换大纲"
        >
          <span className="ol-toolbar__title">{projectName}</span>
          {isDraft && <span className="ol-toolbar__badge">草稿</span>}
          <span className="ol-toolbar__meta">{stats}</span>
          <span className="ol-toolbar__caret">▾</span>
        </Button>
      </Dropdown>
      {isDraft && (
        <Tooltip title="绑定到新作品，或绑定到已有作品（一作品一份大纲）">
          {/* 大纲已有名字 → 预填书名；未命名 → 空，创建后书名自动回填大纲名 */}
          <Button
            className="ol-toolbar__bind"
            onClick={() => {
              setBindMode("create");
              setBindName(project?.name?.trim() ? project.name : "");
              setBindTarget(null);
              setBindOpen(true);
              // 绑定已有作品的候选：还没绑定任何大纲的书（作品先行场景）
              fetchUnboundWorks()
                .then(setUnboundWorks)
                .catch(() => setUnboundWorks([]));
            }}
          >
            绑定作品
          </Button>
        </Tooltip>
      )}
      <span className="ol-toolbar__sep" />
      <Segmented
        value={mode}
        onChange={(value) => setMode(value as OutlineMode)}
        options={[
          { label: "时间轴", value: "axis" },
          { label: "大纲", value: "list" },
        ]}
      />
      {mode === "axis" && (
        <Segmented
          className="ol-toolbar__layout"
          value={dir}
          onChange={(value) => setDir(value as OutlineDir)}
          options={[
            {
              label: (
                <span title="横向排布">
                  <SvgIcon svg={horizontalSvg} />
                </span>
              ),
              value: "h",
            },
            {
              label: (
                <span title="纵向排布">
                  <SvgIcon svg={verticalSvg} />
                </span>
              ),
              value: "v",
            },
          ]}
        />
      )}
      {mode === "axis" && (
        <>
          <Tooltip title="Ctrl + 滚轮也可以缩放画布">
            <Button
              className="ol-toolbar__zoom-control"
              icon={<ZoomOutOutlined />}
              onClick={() => setZoom(zoom - 0.1)}
              aria-label="缩小画布"
            />
          </Tooltip>
          <Tooltip title="点击重置为 100%">
            <Button
              className="ol-toolbar__zoom-reset"
              onClick={() => setZoom(1)}
              aria-label="重置缩放"
            >
              {Math.round(zoom * 100)}%
            </Button>
          </Tooltip>
          <Tooltip title="Ctrl + 滚轮也可以缩放画布">
            <Button
              className="ol-toolbar__zoom-control"
              icon={<ZoomInOutlined />}
              onClick={() => setZoom(zoom + 0.1)}
              aria-label="放大画布"
            />
          </Tooltip>
        </>
      )}
      <span className="ol-toolbar__spacer" />
      <Input
        className="ol-toolbar__search"
        prefix={<SearchOutlined />}
        placeholder="搜索事件、角色"
        value={searchDraft}
        onChange={(event) => setSearchDraft(event.target.value)}
        onPressEnter={flushSearch}
        allowClear
      />
      <Button onClick={() => void addLane()}>事件线轨道</Button>
      <Button icon={<SortAscendingOutlined />} onClick={tidy}>
        一键整理
      </Button>
      <Button
        type="primary"
        icon={<PlusOutlined />}
        onClick={() => void addEvent(null)}
      >
        新事件
      </Button>

      {/* 绑定作品（§7.1）：双模式——由此建书 / 绑定已有作品（作品先行） */}
      <Modal
        title="绑定作品"
        open={bindOpen}
        okText={bindMode === "create" ? "创建并绑定" : "绑定"}
        cancelText="取消"
        onCancel={() => setBindOpen(false)}
        onOk={async () => {
          if (bindMode === "existing") {
            const target = unboundWorks.find((item) => item.id === bindTarget);
            if (!target) {
              void message.warning("请选择要绑定的作品");
              return;
            }
            const ok = await bindExistingWork(target.id, target.name);
            if (ok) setBindOpen(false);
            return;
          }
          const name = bindName.trim();
          if (!name) {
            void message.warning("书名必填");
            return;
          }
          const wasUnnamed = !project?.name?.trim();
          const ok = await bindWork(name, null);
          if (ok) {
            // 大纲未命名 → 书名自动同步成大纲名（双向同步的另一半）
            if (wasUnnamed && project) {
              await useOutlineStore
                .getState()
                .renameProjectOf(project.id, name);
            }
            setBindOpen(false);
            setBindName("");
          }
        }}
      >
        <Segmented
          block
          value={bindMode}
          onChange={(value) => setBindMode(value as "create" | "existing")}
          options={[
            { label: "创建新作品", value: "create" },
            { label: "绑定已有作品", value: "existing" },
          ]}
        />
        {bindMode === "create" ? (
          <>
            <Input
              style={{ marginTop: 12 }}
              placeholder="书名（必填）"
              value={bindName}
              maxLength={60}
              onChange={(event) => setBindName(event.target.value)}
            />
            <p className="ol-toolbar__bindtip">题材可跳过，之后随时在书架补。</p>
          </>
        ) : (
          <div style={{ marginTop: 12 }}>
            {unboundWorks.length > 0 ? (
              <Select
                style={{ width: "100%" }}
                placeholder="选择要绑定的作品"
                value={bindTarget}
                onChange={(value) => setBindTarget(value)}
                options={unboundWorks.map((item) => ({
                  value: item.id,
                  label: item.name || "未命名作品",
                }))}
              />
            ) : (
              <p className="ol-toolbar__bindtip">
                没有可绑定的作品：还没有作品，或所有作品都已绑定过大纲（一作品一份大纲）。
              </p>
            )}
          </div>
        )}
      </Modal>
    </header>
  );
}

interface OutlineProjectList {
  drafts: OutlineProjectDTO[];
  works: OutlineProjectDTO[];
}
