/**
 * 编辑器全量装载 / 崩溃恢复 / 会话标记 / 快照 / 书内检索（novel-editor-load 等）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { NovelWorkRow, NovelVolumeRow, NovelChapterRow, NovelSnapshotRow, NovelNoteRow, NovelOutlineEntryRow, NovelEntityRow, NovelLinkRow, NovelSettingCategoryRow, NovelSettingLevelRow, NovelSettingLevelDto, NovelRecoveryDto, NovelBundleDto } from "./novel-handlers-shared";
import { SNAPSHOT_KEEP, MANUAL_SNAPSHOT_KEEP, SEARCH_MAX_HITS, SEARCH_KEYWORD_MAX, SNAPSHOT_DELTA_WORDS, SNAPSHOT_INTERVAL_MS, SESSION_KEY, createId, parseAliases, isEntryStatus, DEFAULT_SUB_PATTERN, isSettingKind, isCarryDir, setConfig, getConfigValue, logUsage, toChapterDto, toEntityDto, toLinkDto } from "./novel-handlers-shared";
import { ipcMain } from "electron";
import { log } from "../../core/logger";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { decodeSnapshotContent, encodeSnapshotContent } from "../../novel/novel-snapshot-codec";
import { buildFtsMatchQuery, canUseFts, rebuildChapterFts } from "../../novel/novel-fts";
import { isChapterFtsReady } from "../../novel/novel-db";
import { buildSearchSnippet, countTextOccurrences } from "../../../src/shared/novel/search-text";
import type { NovelSearchHitDTO } from "../../../src/shared/types/electron";

/** 崩溃恢复只回溯最近 7 天的快照：再往前对「上次会话写了什么」没有意义 */
const RECOVERY_SNAPSHOT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 崩溃恢复最多比多少条快照（时间倒序，命中即停）。
 *
 * 快照正文压缩后没法在 SQL 里比字符串，只能取回来在 JS 里逐条解码 ——
 * 于是需要一个上限，否则「这一个会话什么都没改」时会退化成扫全表。
 * 400 条 ≈ 最近 20 个章节的完整快照历史，足够覆盖「崩在最近一次保存之后」。
 */
const SNAPSHOT_SCAN_LIMIT = 400;

/**
 * 会话令牌：`novel-session-open` 每开一次编辑器会话就换一个新值。
 *
 * 会话标记在整个应用会话里一直是 running（窗口活着 = 会话进行中），而
 * 「快照与正文不一致」是编辑的正常状态（最后一次快照后又写过字）——两者
 * 叠加的结果是：每次回书架再进编辑器、每次切书，恢复横幅都会重新弹一次
 * （真机反馈「老是提示，创建一本新书也提示」）。令牌把「报过一次」对账到
 * 当前会话：同一会话内重进编辑器不再打扰；新会话（含崩溃后的新会话）重新
 * 允许上报。
 */
const SESSION_TOKEN_KEY = "novel_editor_session_token";
const RECOVERY_REPORTED_KEY = "novel_recovery_reported_token";
let sessionSeq = 0;


function buildRecovery(): NovelRecoveryDto | null {
  const session = dbGet("SELECT value FROM novel_config WHERE key = ?", [SESSION_KEY]) as
    | { value?: string }
    | undefined;
  if (session?.value !== "running") return null;

  // 同一次编辑器会话只报一次（对账依据见 SESSION_TOKEN_KEY 的说明）
  const token = getConfigValue(SESSION_TOKEN_KEY);
  if (token && getConfigValue(RECOVERY_REPORTED_KEY) === token) return null;

  // 挑「快照与当前正文不一致」的最新一条：
  // - 只取全局最新快照会把结论钉死在「恰好最后写过快照的那一章」上 —— A 章写满
  //   500 字产生快照后切到 B 章写几十字就崩溃，B 的改动会被完全忽略；
  // - JOIN 章节表同时排除了 chapter_id 已悬空的孤儿快照（删章后残留），
  //   否则一条孤儿快照因为 created_at 最新会把恢复提示彻底屏蔽。
  // ⚠️ 必须带时间下界：崩溃恢复只在乎「上次会话」留下的快照，翻一年前的没有意义。
  // 没有下界时 SQLite 要对整张快照表逐行读出 content 与正文做整串比较
  // （快照是正文的整份拷贝，每章保留 20 版，2000 章就是 4 万条 × 3000 字），
  // 而这条查询挂在装载通道上 —— 每次打开书架都要跑一遍。
  // 配合 idx_novel_snapshots_created 从最新往回扫，命中第一条即停。
  //
  // ⚠️ 比较已经**搬到 JS**（P2-13）：快照正文按 codec 压缩落盘后，SQL 的
  // `c.content <> s.content` 比的是「BLOB 与 TEXT」，永远不等 —— 恢复横幅会对
  // 每一条快照都误报。改成按时间倒序取一批、逐条解码后比字符串，仍然「命中即停」；
  // 批量上限 SNAPSHOT_SCAN_LIMIT 只是给最坏情况封顶（全部命中 = 什么都没改，
  // 那种情况下少报一次也远好过每次开书架扫全表）。
  const mismatches = dbAll(
    `SELECT s.created_at AS snapshot_time, s.word_count AS snapshot_words,
            s.content AS snapshot_content, s.codec AS snapshot_codec,
            c.word_count AS chapter_words, c.content AS chapter_content,
            c.id AS chapter_id, c.title AS chapter_title
       FROM novel_snapshots s
       JOIN novel_chapters c ON c.id = s.chapter_id
      WHERE s.created_at >= ?
        AND c.deleted_at IS NULL
      ORDER BY s.created_at DESC LIMIT ?`,
    [Date.now() - RECOVERY_SNAPSHOT_WINDOW_MS, SNAPSHOT_SCAN_LIMIT],
  ) as Array<{
    snapshot_time: number;
    snapshot_words: number;
    snapshot_content: string | Buffer;
    snapshot_codec: string | null;
    chapter_words: number;
    chapter_content: string;
    chapter_id: string;
    chapter_title: string | null;
  }>;
  const mismatch = mismatches.find(
    (row) =>
      decodeSnapshotContent({
        content: row.snapshot_content,
        codec: row.snapshot_codec,
      }) !== row.chapter_content,
  );
  if (!mismatch) return null;

  // 报过即记账：本会话内重进编辑器 / 切书不再重复弹（见 SESSION_TOKEN_KEY 说明）
  if (token) setConfig(RECOVERY_REPORTED_KEY, token);

  return {
    snapshotTime: mismatch.snapshot_time,
    /*
     * 取**绝对值**：横幅要说的是「快照与正文差了多少字」，删稿同样是需要
     * 用户核对的分歧。此前取 max(0, 正文 - 快照) 只在「写多了」时才非零，
     * 删掉半章后反而显示 0 字差异，看起来像「没什么要恢复的」。
     */
    deltaWords: Math.abs(mismatch.chapter_words - mismatch.snapshot_words),
    chapterId: mismatch.chapter_id,
    chapterTitle: mismatch.chapter_title ?? "",
  };
}

export function registerNovelEditorHandlers(): void {
  /**
   * 开启编辑器会话（崩溃恢复标记的**唯一**写入口）。
   *
   * 标记必须与「真正进了编辑器」这件事绑定：装载数据是通用动作，开个行囊
   * 面板也会做，用它当判据会把没进过编辑器的会话也记成「进行中」。
   * 关闭侧见 `markNovelSessionClosed()`（NovelWindow closed / 应用退出）。
   */
  ipcMain.handle("novel-session-open", () => {
    // 会话令牌随会话开启换新：上一个会话的「已上报」记账随之作废——若本次
    // 会话崩溃，下次启动的恢复提示仍然允许弹一次（buildRecovery 会对账）
    sessionSeq += 1;
    setConfig(SESSION_TOKEN_KEY, `${Date.now()}-${sessionSeq}`);
    setConfig(SESSION_KEY, "running");
    // R14：编辑器唤起埋点（北极星「打开→开始输入」漏斗的起点）
    logUsage("editor_open", {});
    return true;
  });
  // 全量装载：编辑器启动一次拉取所有 novel_* 表 + 崩溃恢复信息
  //
  // ⚠️ 这里**不做任何自动播种**：新用户打开小说窗口就是空书架（由 UI 引导
  // 「新建作品 / 导入书籍」），模板书只能经「重置为模板书籍」手动获取。
  //
  // 曾经的实现是「works 为空且 novel_seeded 未落过 → seedTemplateBook()」，
  // 它有两个绕不开的毛病，所以整条删除：
  // 1. seedTemplateBook 是**清库重播种**，只要判据被误触发就会连用户灵感
  //    （work_id = '' 的全局池）与行囊草稿一起抹掉；
  // 2. 判据依赖 config 里的 novel_seeded，而**老版本升级上来的用户没有这个键** ——
  //    他们删光自己的作品的下一刻就会触发一次清库，表现为「删掉的书全回来了，
  //    还多出一本模板书」。判据天生不可靠，不如不判。
  ipcMain.handle("novel-editor-load", (_event, includeContent: boolean = false) => {
    // ⚠️ 回收站（deleted_at）必须在装载层就过滤掉：卷章 / 要素 / 行囊都还在库里
    // （软删除只标记作品行），漏掉这条会让「已删除的作品」照旧出现在书架，
    // 并且它的章节还会参与续写位置与统计。彻底删除 see novel-work-delete。
    const works = dbAll(
      "SELECT * FROM novel_works WHERE deleted_at IS NULL ORDER BY created_at",
    ) as NovelWorkRow[];

    /*
     * ⚠️ 卷 / 章同样要在这里过滤回收站（2.4.0）。软删除只给卷章行打时间戳，
     * 正文与快照仍在库里 —— 漏掉这两条，删掉的章节会照旧出现在章节目录里，
     * 而且还会参与卷章计数与「续写位置」的定位。
     */
    const volumes = (
      dbAll(
        "SELECT * FROM novel_volumes WHERE deleted_at IS NULL ORDER BY sort",
      ) as NovelVolumeRow[]
    ).map((row) => ({ id: row.id, workId: row.work_id, name: row.name, sort: row.sort }));
    /*
     * ⚠️ 正文是这条通道里唯一的大字段，且**书架根本不用它**（只算章节数 / 字数 /
     * 状态）。原先无条件 `SELECT *`，打开一次书架要把全书正文拉过 IPC：
     * 2000 章 × 3000 字 ≈ 600 万字符，JS 侧 UTF-16 约 12MB，还要经
     * structured-clone 双份驻留并同步阻塞主进程与渲染进程。
     * 书架显式传 false，只取元数据列。
     * P2-15：默认值从 true 改为 false —— 正文的大头只有编辑器装载真正需要，
     * 而它显式传 true；下拉清单 / 关系图联想这类「只要元数据」的调用方忘传时，
     * 缺省不再静默拉全书正文（两处调用方已显式改传 false）。
     */
    const chapters = (dbAll(
      includeContent
        ? "SELECT * FROM novel_chapters WHERE deleted_at IS NULL"
        : "SELECT id, work_id, volume_id, title, word_count, status, sort, updated_at, outline_note, ai_summary, ai_summary_at, ai_summary_model, ai_summary_batch FROM novel_chapters WHERE deleted_at IS NULL",
    ) as NovelChapterRow[]).map((row) => toChapterDto(row, includeContent));
    // 回收站里的要素（deleted_at 非空）不进在架数据包：它们只该出现在回收站，
    // 否则正文标注、要素库、行囊会一起显示一张「已经删掉」的卡
    const entities = (
      dbAll("SELECT * FROM novel_entities WHERE deleted_at IS NULL ORDER BY sort") as NovelEntityRow[]
    ).map(toEntityDto);
    // 关联的两端都可能指向已进回收站的要素：这类悬空关联不能进数据包，
    // 否则别的卡上会凭空多一条「指向空」的关系（恢复要素时它们随本体一起回来）
    const trashedEntityIds = new Set(
      (dbAll("SELECT id FROM novel_entities WHERE deleted_at IS NOT NULL") as Array<{
        id: string;
      }>).map((row) => row.id),
    );
    const links = (dbAll("SELECT * FROM novel_links") as NovelLinkRow[])
      .map(toLinkDto)
      .filter(
        (link) =>
          !(link.fromType === "entity" && trashedEntityIds.has(link.fromId)) &&
          !(link.toType === "entity" && trashedEntityIds.has(link.toId)),
      );

    // 设定：等级项一次取回后在 JS 分组（每个分类一条 SQL 会变成 N+1）
    const settingLevelRows = dbAll(
      "SELECT * FROM novel_setting_levels ORDER BY category_id, rank",
    ) as NovelSettingLevelRow[];
    const levelsByCategory = new Map<string, NovelSettingLevelDto[]>();
    for (const level of settingLevelRows) {
      const list = levelsByCategory.get(level.category_id) ?? [];
      list.push({
        id: level.id,
        categoryId: level.category_id,
        name: level.name,
        rank: level.rank,
        aliases: parseAliases(level.aliases),
        note: level.note ?? "",
        subLevels: level.sub_levels ?? 1,
        power: level.power,
        parentId: level.parent_id,
        segFrom: level.seg_from,
        segTo: level.seg_to,
        subPattern: level.sub_pattern ?? "",
      });
      levelsByCategory.set(level.category_id, list);
    }
    const settings = (
      dbAll("SELECT * FROM novel_setting_categories ORDER BY sort_order") as NovelSettingCategoryRow[]
    ).map((category) => ({
      id: category.id,
      workId: category.work_id,
      name: category.name,
      color: category.color,
      kind: isSettingKind(category.kind) ? category.kind : "custom",
      sortOrder: category.sort_order,
      note: category.note ?? "",
      subLevels: category.sub_levels ?? 1,
      carryDir: isCarryDir(category.carry_dir) ? category.carry_dir : "asc",
      subPattern: category.sub_pattern ?? DEFAULT_SUB_PATTERN,
      levels: levelsByCategory.get(category.id) ?? [],
      // 1.4x：引用态透出（渲染层据此显示只读徽标 / 固化提示）
      sourceGlobalId: category.source_global_id ?? null,
      detachedFromName: category.detached_from_name ?? null,
    }));

    const notes = (dbAll("SELECT * FROM novel_notes") as NovelNoteRow[]).map((row) => ({
      id: row.id,
      workId: row.work_id,
      content: row.content,
      createdAt: row.created_at,
      pinned: row.pinned === 1,
      ...(row.foreshadow_id !== null ? { foreshadowId: row.foreshadow_id } : {}),
    }));

    /*
     * ⚠️ 指向已删卷 / 已删章节的大纲条目必须挡在装载层之外：伏笔挂在具体卷章上，
     * 卷章进了回收站却在面板里照旧列着，点进去就是一个不存在的目标。
     *
     * 数据本身**不删**（软删除时没动这张表）—— 卷章恢复后条目自动重现。
     * 这里用已装载的在架集合做内存过滤，而不是再写一条带子查询的 SQL：卷章两个
     * 集合本来就在手上，多打一遍库没有收益。
     */
    const liveVolumeIds = new Set(volumes.map((volume) => volume.id));
    const liveChapterIds = new Set(chapters.map((chapter) => chapter.id));
    const outlineEntries = (dbAll(
      "SELECT * FROM novel_outline_entries",
    ) as NovelOutlineEntryRow[])
      .filter(
        (row) =>
          liveVolumeIds.has(row.volume_id) &&
          (row.chapter_id == null || liveChapterIds.has(row.chapter_id)),
      )
      .map((row) => ({
        id: row.id,
        workId: row.work_id,
        kind: "foreshadow" as const,
        volumeId: row.volume_id,
        ...(row.chapter_id !== null ? { chapterId: row.chapter_id } : {}),
        title: row.title,
        note: row.note,
        status: isEntryStatus(row.status) ? row.status : "open",
        createdAt: row.created_at,
      }));

    /**
     * ⚠️ 这里**不再**置会话标记、也不再上报 `editor_open`。
     *
     * 本通道是通用数据装载，不止编辑器在用：书架（`bookshelf-service`）与
     * 行囊「绑定主角」下拉（`fetchPackBindableEntities`）都调它。把
     * `running` 写在这里，等于「打开过行囊」也会被记为「编辑器会话进行中」——
     * 而清除标记只发生在 NovelWindow 的 closed 与应用退出，PackWindow 关掉
     * 时没人清 → 下次启动凭空弹出「检测到未正常关闭」。
     * 标记改由 `novel-session-open` 显式开启（只有真正进入编辑器才会调）。
     */
    const recovery = buildRecovery();

    const bundle: NovelBundleDto = {
      works: works.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: row.created_at,
        // 题材：老库该列为 NULL → 归一成 undefined，渲染层只需判真值
        genre: row.genre ?? undefined,
        // 封面同理：没有封面就不带这个字段，渲染层回落程序化渐变封面
        cover: row.cover ?? undefined,
      })),
      volumes,
      chapters,
      entities,
      links,
      settings,
      notes,
      outlineEntries,
      recovery,
    };
    return bundle;
  });

  // 章节正文保存：保存 + 增量快照 + 埋点同事务（需求稿 §7 / R14）
  ipcMain.handle(
    "novel-chapter-save",
    (_event, id: string, content: string, wordCount: number) => {
      const db = getDb();
      const now = Date.now();
      const save = db.transaction(() => {
        const chapter = dbGet(
          "SELECT word_count FROM novel_chapters WHERE id = ? AND deleted_at IS NULL",
          [id],
        ) as { word_count?: number | null } | undefined;
        // ⚠️ 章节不存在就中止：继续跑会写一条 chapter_id 悬空的孤儿快照，
        // 而崩溃恢复挑的是「最新一条快照」—— 孤儿快照时间戳最新，会把真正
        // 需要恢复的那次改动屏蔽掉。宁可报错也不能污染恢复链路。
        // 已进回收站的章节同样按「不存在」处理：删除瞬间压在队列里的自动保存
        // 不能把回收站里的正文改掉，否则恢复出来的就不是删除那一刻的样子了。
        if (!chapter) return false;
        const delta = wordCount - (chapter.word_count ?? 0);
        // 只取用到的两列：这里是每次自动保存都要跑的高频路径，
        // SELECT * 会白读一份完整正文（长章 20KB+）却一次都不用。
        // ⚠️ 只比**自动**快照：作者手动存一版同名正文后，不该因此把下一次
        // 自动快照推迟 5 分钟（手动版本是里程碑，不是保存节奏的锚点）
        const last = dbGet(
          "SELECT word_count, created_at FROM novel_snapshots WHERE chapter_id = ? AND kind = 'auto' ORDER BY created_at DESC LIMIT 1",
          [id],
        ) as { word_count: number; created_at: number } | undefined;
        const shouldSnapshot =
          !last ||
          wordCount - last.word_count >= SNAPSHOT_DELTA_WORDS ||
          now - last.created_at >= SNAPSHOT_INTERVAL_MS;
        if (shouldSnapshot) {
          // 正文压缩后再落盘（P2-13）：快照是整章全文副本，明文会让这个表
          // 随「章数 × 20 版」线性膨胀到几百 MB。codec 与 content 必须成对写入。
          const packed = encodeSnapshotContent(content);
          dbRun(
            "INSERT INTO novel_snapshots (id, chapter_id, content, codec, word_count, delta_words, kind, label, created_at) VALUES (?, ?, ?, ?, ?, ?, 'auto', '', ?)",
            [
              createId("s"),
              id,
              packed.content,
              packed.codec,
              wordCount,
              wordCount - (last?.word_count ?? 0),
              now,
            ],
          );
          // 环形保留：只留最近 SNAPSHOT_KEEP 版**自动**快照。
          // 手动版本（kind='manual'）不参与回收 —— 那是作者明确要留下的里程碑，
          // 写满 20 版正文就被清掉等于「存了也白存」。
          dbRun(
            `DELETE FROM novel_snapshots WHERE chapter_id = ? AND kind = 'auto' AND id IN (
               SELECT id FROM novel_snapshots WHERE chapter_id = ? AND kind = 'auto'
               ORDER BY created_at DESC LIMIT -1 OFFSET ?
             )`,
            [id, id, SNAPSHOT_KEEP],
          );
          logUsage("snapshot", { chapterId: id, words: wordCount });
        }
        dbRun(
          "UPDATE novel_chapters SET content = ?, word_count = ?, updated_at = ? WHERE id = ?",
          [content, wordCount, now, id],
        );
        // R14：保存事件带净增字数（负值 = 删字回退），今日新增 = 当日 delta 求和
        logUsage("chapter_save", { chapterId: id, delta, words: wordCount });
        return true;
      });
      try {
        return save() === true;
      } catch (error) {
        // 2026-12-03 实机事故：FTS 索引页损坏时，UPDATE 触发 `au` 触发器写索引
        // 会抛 `database disk image is malformed` —— 用户看到的是「保存失败」，
        // 但正文表毫发无损，坏的只是派生索引。在这里 rebuild 一次再重试，
        // 用户体感是「这一次保存慢几秒」而不是「保存失败」。
        if (error instanceof Error && error.message.includes("database disk image is malformed")) {
          log("warn", "novel", "novel-db", "章节保存触发 FTS 索引损坏，自动 rebuild 后重试", {
            chapterId: id,
          });
          rebuildChapterFts(getDb());
          return save() === true;
        }
        throw error;
      }
    },
  );

  /**
   * 全书正文检索（P2-12）：只把**命中章**的正文读进主进程，处数与片段在这里算。
   *
   * 为什么不在渲染层做：旧实现先 `ensureAllContents` 把整本正文（2000 章 × 3000 字
   * ≈ 12 MB 字符串对象，实际内存两三倍）搬进渲染进程再逐章 indexOf —— 首搜慢、
   * 内存翻倍，而 `novel_chapters.content` 本来就在库里，是白白搬了一遍。
   *
   * 匹配用 `instr()` 而不是 `LIKE`：`LIKE` 会把关键词里的 `%` / `_` 当通配符（得转义），
   * 且对 ASCII 大小写不敏感 —— 那样主进程算出的处数与渲染层补算当前章的口径就不一致了。
   * `instr` 是全等子串匹配，和 `indexOf` 同语义。
   */
  ipcMain.handle(
    "novel-search-book",
    (_event, workId: string, keyword: string): NovelSearchHitDTO[] => {
      const needle = String(keyword ?? "").trim().slice(0, SEARCH_KEYWORD_MAX);
      if (!needle || !workId || !isNovelDbReady()) return [];
      type SearchRow = { id: string; title: string; content: string };
      const searchByInstr = (): SearchRow[] =>
        dbAll(
          `SELECT id, title, content FROM novel_chapters
            WHERE work_id = ? AND deleted_at IS NULL AND instr(content, ?) > 0`,
          [workId, needle],
        ) as SearchRow[];
      // P2-17：命中章的圈定下推 FTS5（trigram 全等子串，与 instr 同口径），
      // 主进程不再为一次搜索全扫正文；处数与片段仍在主进程算完（只对命中的
      // ≤200 章做），渲染层契约不变。短词（<3 字）或 FTS 不可用走 instr 全扫。
      //
      // ⚠️ MATCH 左侧必须是**完整表名**——FTS5 不接受别名（`f MATCH ?` 会报
      // `no such column: f`，实机踩过坑）；ORDER BY rank 用的是 FTS5 bm25，
      // 只决定超 200 命中时谁留下，最终排序仍按处数倒序。
      const searchByFts = (): SearchRow[] =>
        dbAll(
          `SELECT c.id, c.title, c.content
            FROM novel_chapters_fts
            JOIN novel_chapters c ON c.rowid = novel_chapters_fts.rowid
            WHERE novel_chapters_fts MATCH ? AND c.work_id = ? AND c.deleted_at IS NULL
            ORDER BY rank
            LIMIT ?`,
          [buildFtsMatchQuery(needle), workId, SEARCH_MAX_HITS],
        ) as SearchRow[];
      // FTS 查询异常（索引损坏 / SQLite 差异）降级回 instr —— 检索是高频链路，
      // 绝不能把 SQL 异常抛成渲染层未处理的 Promise 拒绝（实机踩过坑）
      const rows =
        canUseFts(needle) && isChapterFtsReady()
          ? (() => {
              try {
                return searchByFts();
              } catch (error) {
                log(
                  "warn",
                  "novel",
                  "novel-search-book",
                  "FTS 检索异常，降级 instr 全扫",
                  { reason: error instanceof Error ? error.message : String(error) },
                );
                return searchByInstr();
              }
            })()
          : searchByInstr();
      return rows
        .map((row) => ({
          chapterId: row.id,
          chapterTitle: row.title,
          count: countTextOccurrences(row.content, needle),
          snippet: buildSearchSnippet(row.content, needle),
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, SEARCH_MAX_HITS);
    },
  );

  // 章节历史快照列表（快照抽屉按需加载）。
  // P2-15 性能修复：只回元数据，不逐条解压正文 —— 列表通常有 20~70 条，每条
  // 都是一次 BLOB 解压 + 全文过 IPC；正文只在上层「对比 / 回滚」时经
  // novel-snapshot-content 按需取一条。
  ipcMain.handle("novel-snapshot-list", (_event, chapterId: string) =>
    (dbAll(
      "SELECT id, chapter_id, delta_words, kind, label, created_at FROM novel_snapshots WHERE chapter_id = ? ORDER BY created_at DESC",
      [chapterId],
    ) as Array<Pick<NovelSnapshotRow, "id" | "chapter_id" | "delta_words" | "kind" | "label" | "created_at">>).map((row) => ({
      id: row.id,
      chapterId: row.chapter_id,
      deltaWords: row.delta_words,
      kind: row.kind === "manual" ? ("manual" as const) : ("auto" as const),
      label: row.label ?? "",
      createdAt: row.created_at,
    })),
  );

  /** 按需取单条快照正文（对比 / 回滚用）；不属于该章的 id 返回 null */
  ipcMain.handle(
    "novel-snapshot-content",
    (_event, chapterId: string, snapshotId: string): string | null => {
      if (!chapterId || !snapshotId || !isNovelDbReady()) return null;
      const row = dbGet(
        "SELECT content, codec FROM novel_snapshots WHERE id = ? AND chapter_id = ?",
        [snapshotId, chapterId],
      ) as NovelSnapshotRow | undefined;
      return row ? decodeSnapshotContent(row) : null;
    },
  );

  /**
   * 手动「存为版本」（P1-6）：正文由渲染层传。
   *
   * 为什么不让主进程自己读库里的 content：作者点「存为版本」时，最后的改动
   * 可能还在 800ms 防抖里没落库 —— 主进程读到的是上一个版本，存下来的
   * 「里程碑」比屏幕上看到的少一段，而这类差错事后无法察觉。
   * 渲染层手里就是作者眼前的正文，直接收下最可靠。
   *
   * 与自动快照共用一张表：回滚、抽屉列表、删章级联清理都不必写第二套。
   */
  ipcMain.handle(
    "novel-snapshot-create",
    (_event, chapterId: string, content: string, wordCount: number, label: string) => {
      const now = Date.now();
      // 与自动保存同一道校验：章节已删 / 进了回收站就不写，避免留下悬空快照
      const chapter = dbGet(
        "SELECT word_count FROM novel_chapters WHERE id = ? AND deleted_at IS NULL",
        [chapterId],
      ) as { word_count?: number | null } | undefined;
      if (!chapter) return null;
      const id = createId("s");
      // 备注上限 40 字：抽屉只有 300px 宽，再长也显示不全，还会把时间行挤掉
      const trimmed = String(label ?? "").trim().slice(0, 40);
      const packed = encodeSnapshotContent(content);
      dbRun(
        "INSERT INTO novel_snapshots (id, chapter_id, content, codec, word_count, delta_words, kind, label, created_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?)",
        [
          id,
          chapterId,
          packed.content,
          packed.codec,
          wordCount,
          wordCount - (chapter.word_count ?? 0),
          trimmed,
          now,
        ],
      );
      // 手动版本保留上限（P2-15）：超出 MANUAL_SNAPSHOT_KEEP 时最老的先出。
      // 与自动快照同款 FIFO 子查询，只对 kind='manual' 生效。
      dbRun(
        `DELETE FROM novel_snapshots WHERE chapter_id = ? AND kind = 'manual' AND id IN (
           SELECT id FROM novel_snapshots WHERE chapter_id = ? AND kind = 'manual'
           ORDER BY created_at DESC LIMIT -1 OFFSET ?
         )`,
        [chapterId, chapterId, MANUAL_SNAPSHOT_KEEP],
      );
      logUsage("snapshot", { chapterId, words: wordCount, manual: true });
      // 只回元数据：正文渲染层手里就有（它刚传进来），不必再过一遍 IPC
      return {
        id,
        chapterId,
        deltaWords: wordCount - (chapter.word_count ?? 0),
        kind: "manual" as const,
        label: trimmed,
        createdAt: now,
      };
    },
  );
}

