/**
 * 检索命中的单一产地（审阅 P1-6）
 *
 * 画布、托盘、大纲列表三处都要「哪些事件命中」，此前各算一遍：`outlineSearchHits`
 * 会对每个事件拼标题 / 摘要 / 时间文本 / 出场角色名与别名 / 结构名，正文最长
 * 两万字，三份扫描就是三倍的无谓开销（且输入完全相同）。
 *
 * 这里用**引用相等**做缓存键：三个消费方都从同一个 store 读同样六个数组，
 * 数据没变数组引用就一致 → 后两个消费方直接命中缓存，不再重扫。只留一格
 * （最近一次查询）：搜索场景同时只有一种口径，缓存多了反而占内存。
 *
 * 键比的是「六个数组 + 关键词」，不是深比较。数据一变 store 必换新引用
 * （不可变更新），所以引用相等等价于「输入没变」，不会读到过期结果。
 */
import { outlineSearchHits, type SearchScope } from "@/shared/novel/outline";

interface CacheEntry {
  refs: readonly unknown[];
  query: string;
  hits: Set<string> | null;
}

let cached: CacheEntry | null = null;

/**
 * 命中集合（`null` = 没有搜索词）。
 *
 * 入参就是 `outlineSearchHits` 的 scope，调用方把 store 里的六个数组直接传进来；
 * 返回的 Set 来自缓存，调用方只读（消费方全是 `.has`）。
 */
export function sharedSearchHits(scope: SearchScope, query: string): Set<string> | null {
  const refs: readonly unknown[] = [
    scope.events,
    scope.entities,
    scope.casts,
    scope.lanes,
    scope.zones,
    scope.eras,
  ];
  if (
    cached &&
    cached.query === query &&
    cached.refs.every((ref, index) => ref === refs[index])
  ) {
    return cached.hits;
  }
  const hits = outlineSearchHits(scope, query);
  cached = { refs, query, hits };
  return hits;
}

/** 测试隔离：丢掉上一格缓存，避免用例之间互相命中 */
export function resetSearchHitsCache(): void {
  cached = null;
}

/** 当前缓存的关键词（测试断言「第二次没有重算」用） */
export function searchHitsCacheQuery(): string | null {
  return cached?.query ?? null;
}
