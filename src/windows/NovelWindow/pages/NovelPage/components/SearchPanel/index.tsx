import { useEffect, useMemo, useState } from "react";
import { CloseOutlined, SearchOutlined, SwapOutlined } from "@ant-design/icons";
import { Button, Input, Popconfirm, Select } from "antd";
import { Virtuoso } from "react-virtuoso";
import { useEntityTypeMeta } from "../../hooks/entity-types-context";
import { splitByKeyword } from "../../novel-utils";
import { registerSearchRunner, useSearchStore } from "../../store/useSearchStore";
import NvSegmented from "../NvSegmented";
import { useEdgeFade } from "../SupportPanel/useEdgeFade";
import type { SearchScope } from "../../store/useSearchStore";
import type { NovelEntity, SearchHit } from "../../types";
import "./index.scss";

/** 作用域按钮 */
const SCOPES: Array<{ key: SearchScope; label: string }> = [
  { key: "book", label: "全书" },
  { key: "chapter", label: "本章" },
  { key: "entity", label: "要素名" },
];

interface SearchPanelProps {
  /** 正文检索实现（searchBook）：只用于注册进 store，不作为检索触发条件 */
  onSearch: (keyword: string) => Promise<SearchHit[]>;
  onSelectChapter: (chapterId: string) => void;
  /** 要素名作用域：在本地要素库里查名称 / 别名 / 一句话 */
  entities: NovelEntity[];
  /** 当前编辑章：本章作用域的过滤依据 */
  activeChapterId: string | null;
  /** 当前编辑章显示名（「第三章 灵潮初现」） */
  activeChapterName: string;
  /** 要素名作用域点开要素详情 */
  onOpenEntity: (entityId: string) => void;
  /**
   * 按卷筛选（P1-4 搜索增强）：`options` 供下拉，`of` 把章节映射回卷。
   * 不传则整条筛选行不出现 —— 没卷体系的旧书不该看到一个空下拉。
   */
  volumeFilter?: {
    options: Array<{ id: string; label: string }>;
    of: (chapterId: string) => string | null;
  };
  /**
   * 全书 / 本章替换：命中集的章 id 交给页面层执行。
   * 不传则不出现「替换」入口（只读场景）。
   */
  onReplaceAll?: (
    keyword: string,
    replacement: string,
    chapterIds: string[],
  ) => Promise<void>;
}

/**
 * 全书检索面板（需求稿 R10）
 *
 * 输入 300ms 防抖后才查库；命中词在片段里高亮，结果按章节聚合处数。
 * 命中列表用 Virtuoso 虚拟化：全书检索可能命中上千章，不允许全量挂载。
 * 作用域分三档：全书 / 本章 / 要素名——卡在某个人物写了什么时，
 * 「要素名」比在正文里翻片段快得多。
 *
 * 状态全部来自模块级 store（store/useSearchStore）：检索由状态自己调度，
 * 不挂在 effect 依赖数组上，因此父层重渲染 / 跳章保存都不会重跑检索，
 * 也不会闪骨架屏；切走 Tab 再回来关键词与结果仍在。
 */
export default function SearchPanel({
  onSearch,
  onSelectChapter,
  entities,
  activeChapterId,
  activeChapterName,
  onOpenEntity,
  volumeFilter,
  onReplaceAll,
}: SearchPanelProps) {
  const { metaOf } = useEntityTypeMeta();

  const keyword = useSearchStore((state) => state.keyword);
  const scope = useSearchStore((state) => state.scope);
  const hits = useSearchStore((state) => state.hits);
  const loading = useSearchStore((state) => state.loading);
  const recent = useSearchStore((state) => state.recent);
  const setKeyword = useSearchStore((state) => state.setKeyword);
  const setScope = useSearchStore((state) => state.setScope);
  const clear = useSearchStore((state) => state.clear);
  const rerun = useSearchStore((state) => state.rerun);
  // 最近搜索 chips 行横向溢出时两端渐隐提示（滚动条为隐藏设计）
  const { ref: chipsRef, fadeLeft, fadeRight } = useEdgeFade<HTMLDivElement>();

  /** 按卷筛选：空串 = 不筛（放在本地 state，不污染检索 store —— 它不影响命中集，
      只影响展示，与 keyword / scope 的生命周期不同） */
  const [volumeId, setVolumeId] = useState("");
  /** 替换行是否展开：默认收起，避免「找人」被一排输入框干扰 */
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replacement, setReplacement] = useState("");

  // 只做实现注册：identity 变化不再触发任何检索（此前这里是闪烁的根因）
  useEffect(() => {
    registerSearchRunner(onSearch);
    return () => registerSearchRunner(null);
  }, [onSearch]);

  const trimmed = keyword.trim();
  const isEntityScope = scope === "entity";

  /** 要素名作用域：内存比对，同步派生，零往返、无加载态 */
  const entityHits = useMemo<SearchHit[]>(() => {
    if (!trimmed || !isEntityScope) return [];
    const needle = trimmed.toLowerCase();
    return entities
      .filter((entity) =>
        `${entity.name} ${entity.aliases.join(" ")} ${entity.summary}`
          .toLowerCase()
          .includes(needle),
      )
      .map((entity) => ({
        id: `entity-${entity.id}`,
        chapterId: entity.id,
        chapterTitle: entity.name,
        count: 0,
        snippet: entity.summary,
      }));
  }, [trimmed, isEntityScope, entities]);

  /** 展示结果：全书直出；「本章」按当前编辑章过滤；「按卷」再筛一道（渲染期，零往返） */
  const visible = useMemo(() => {
    if (isEntityScope) return entityHits;
    let list = hits;
    if (scope === "chapter" && activeChapterId) {
      list = list.filter((hit) => hit.chapterId === activeChapterId);
    }
    if (volumeId && volumeFilter) {
      list = list.filter((hit) => volumeFilter.of(hit.chapterId) === volumeId);
    }
    return list;
  }, [isEntityScope, entityHits, scope, activeChapterId, hits, volumeId, volumeFilter]);

  const total = visible.reduce((sum, hit) => sum + hit.count, 0);

  /** 命中片段：关键词切成高亮片段 */
  const segments = useMemo(
    () => (hit: SearchHit) => splitByKeyword(hit.snippet, trimmed),
    [trimmed],
  );

  return (
    <div className="nv-search">
      <div className="nv-field nv-search__box">
        <SearchOutlined />
        <Input
          variant="borderless"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="按正文内容找"
          aria-label="全书检索"
        />
        {trimmed && !loading && (
          <span className="nv-search__count">
            {isEntityScope ? `${visible.length} 个要素` : `${total} 处 · ${visible.length} 章`}
          </span>
        )}
        {keyword && (
          <Button
            className="nv-field__clear"
            aria-label="清空检索"
            onClick={clear}
          >
            <CloseOutlined />
          </Button>
        )}
      </div>

      <NvSegmented<SearchScope>
        className="nv-search__scopes"
        ariaLabel="检索范围"
        value={scope}
        onChange={setScope}
        options={SCOPES.map((item) => ({
          value: item.key,
          label: item.label,
          // 未选章时「本章」没有可检索范围：禁用并说明原因，而不是让它查空
          disabled: item.key === "chapter" && !activeChapterId,
          title: item.key === "chapter" && !activeChapterId ? "先选一章" : undefined,
        }))}
      />

      {/* 按卷筛选 + 替换入口：只在正文作用域出现 —— 要素名没有卷，也没有正文可换 */}
      {!isEntityScope && (volumeFilter || onReplaceAll) && (
        <div className="nv-search__tools">
          {volumeFilter && volumeFilter.options.length > 0 && (
            <Select
              className="nv-search__volume"
              size="small"
              allowClear
              value={volumeId || undefined}
              placeholder="全部卷"
              aria-label="按卷筛选"
              onChange={(value?: string) => setVolumeId(value ?? "")}
              options={volumeFilter.options.map((item) => ({
                value: item.id,
                label: item.label,
              }))}
            />
          )}
          {onReplaceAll && (
            <Button
              className="nv-search__replace-toggle"
              size="small"
              icon={<SwapOutlined />}
              aria-pressed={replaceOpen}
              onClick={() => setReplaceOpen((open) => !open)}
            >
              替换
            </Button>
          )}
        </div>
      )}

      {replaceOpen && onReplaceAll && (
        <div className="nv-search__replace">
          <Input
            size="small"
            value={replacement}
            placeholder="替换为（留空 = 删除这些词）"
            aria-label="替换为"
            onChange={(event) => setReplacement(event.target.value)}
          />
          {/* 一次改多章是不可逆的批量动作，必须先问一句 ——
              文案里把「多少处 / 多少章 / 怎么回滚」都写清，作者才判断得出代价 */}
          <Popconfirm
            title={`把 ${total} 处「${trimmed}」换成「${replacement}」？`}
            description={`涉及 ${visible.length} 章。误换可在历史快照里逐章回滚；担心的话先到书架「数据安全」存一份整库备份。`}
            okText="全部替换"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            disabled={!trimmed || visible.length === 0}
            onConfirm={async () => {
              await onReplaceAll(
                trimmed,
                replacement,
                visible.map((hit) => hit.chapterId),
              );
              // 正文已经变了：处数、片段、命中章都可能过期。关键词没变，store
              // 会走缓存直接返回旧结果，所以这里显式作废并立刻按当前筛选重查。
              rerun();
            }}
          >
            <Button
              size="small"
              danger
              disabled={!trimmed || visible.length === 0}
            >
              全部替换
            </Button>
          </Popconfirm>
        </div>
      )}

      {loading ? (
        <>
          <div className="nv-sechead">检索中</div>
          <div className="nv-search__pending">
            <i />
            <i style={{ width: "82%" }} />
            <i style={{ width: "64%" }} />
          </div>
        </>
      ) : !trimmed ? (
        <>
          {recent.length > 0 && (
            <>
              <div className="nv-sechead">最近搜索</div>
              <div
                ref={chipsRef}
                className={`nv-chips${fadeLeft ? " is-fade-left" : ""}${
                  fadeRight ? " is-fade-right" : ""
                }`}
              >
                {recent.map((item) => (
                  <Button
                    key={item}
                    className="nv-chip"
                    onClick={() => setKeyword(item)}
                  >
                    {item}
                  </Button>
                ))}
              </div>
            </>
          )}
          <div className="nv-empty">
            <b>输入关键词开始检索</b>
            <span>
              {scope === "chapter" && activeChapterName
                ? `当前作用域：本章（${activeChapterName}）`
                : scope === "entity"
                  ? "当前作用域：要素名（名称 / 别名 / 一句话）"
                  : "命中按章节聚合，点一条即跳到该章"}
            </span>
          </div>
        </>
      ) : visible.length === 0 ? (
        <div className="nv-empty">
          <b>没有命中任何片段</b>
          <span>换个说法再试一次</span>
        </div>
      ) : (
        <>
          <div className="nv-sechead">
            {isEntityScope ? "要素" : "命中"}
            <em>
              {isEntityScope
                ? `${visible.length} 个`
                : `${total} 处 · ${visible.length} 章`}
            </em>
          </div>
          <Virtuoso
            className="nv-search__list"
            style={{ flex: 1, minHeight: 0 }}
            data={visible}
            overscan={8}
            computeItemKey={(_, hit) => hit.id}
            itemContent={(_, hit) => {
              const meta = isEntityScope
                ? metaOf(
                    entities.find((entity) => entity.id === hit.chapterId)?.type ??
                      "custom",
                  )
                : null;
              return (
                <div className="nv-search__item">
                  <Button
                    className="nv-search__hit"
                    onClick={() =>
                      isEntityScope
                        ? onOpenEntity(hit.chapterId)
                        : onSelectChapter(hit.chapterId)
                    }
                  >
                    <span className="nv-search__head">
                      <span className="nv-search__chapter">
                        {hit.chapterTitle}
                      </span>
                      {meta && (
                        <span
                          className="nv-search__kind"
                          style={{ color: meta.color, background: meta.colorWeak }}
                        >
                          {meta.label}
                        </span>
                      )}
                      {!isEntityScope && (
                        <span className="nv-search__n">{hit.count} 处</span>
                      )}
                    </span>
                    <span className="nv-search__snippet">
                      {segments(hit).map((segment, index) =>
                        segment.hit ? (
                          <mark key={index}>{segment.text}</mark>
                        ) : (
                          <span key={index}>{segment.text}</span>
                        ),
                      )}
                    </span>
                  </Button>
                </div>
              );
            }}
          />
        </>
      )}
    </div>
  );
}
