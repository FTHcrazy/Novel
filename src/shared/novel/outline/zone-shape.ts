/**
 * 区域并集轮廓（凹形 zone band 几何）。
 *
 * 区域成员不再按槽位区间画矩形——同槽堆叠多卡时「包住第 1~3 张」的成员集
 * 在网格上是 **L 形**，矩形 band 会把目标之后的同槽邻卡也罩进去。
 * 这里把成员卡视为网格占用单元，追踪占用格并集的外轮廓（含洞），
 * 产出 SVG path d：占用格相邻时共享边（自然合并），分离时各自成环。
 *
 * 算法：**坐标压缩**——把所有成员矩形的 x/y 边界排序去重成网格线，
 * 矩形并集落成压缩网格上的占用格集合（桥接共享边、重叠、凹形、含洞都成立，
 * 边界在凹角处哪怕有横向错位——渲染层桥接边与放宽边差 10px——也能正确追踪）。
 * 对每个被占压缩格的「无邻居」四边发射有向边（外环顺时针、洞逆时针），
 * 按端点链成闭合环；顶点用二次贝塞尔倒圆角（radius 按相邻半边长收口）。
 */

export type ZoneCell = { col: number; row: number };
export type ZoneRect = { x0: number; y0: number; x1: number; y1: number };
type Pt = { x: number; y: number };
type Seg = { fx: number; fy: number; tx: number; ty: number };

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

export function zoneOutlinePath(
  cells: readonly ZoneCell[],
  rectOf: (col: number, row: number) => ZoneRect,
  radius = 10,
): string {
  // 去重（同格重复成员产出同一矩形）
  const rects: ZoneRect[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    const r = rectOf(cell.col, cell.row);
    const key = `${r.x0},${r.y0},${r.x1},${r.y1}`;
    if (!seen.has(key)) {
      seen.add(key);
      rects.push(r);
    }
  }
  if (rects.length === 0) return "";

  // 坐标压缩：所有矩形边界 → 网格线；占用压缩格完全对齐，链环不会断
  const xs = [...new Set(rects.flatMap((r) => [r.x0, r.x1]))].sort(
    (a, b) => a - b,
  );
  const ys = [...new Set(rects.flatMap((r) => [r.y0, r.y1]))].sort(
    (a, b) => a - b,
  );
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const occ: boolean[][] = Array.from({ length: nx }, () =>
    new Array<boolean>(ny).fill(false),
  );
  for (const r of rects) {
    const i0 = xs.indexOf(r.x0);
    const i1 = xs.indexOf(r.x1);
    const j0 = ys.indexOf(r.y0);
    const j1 = ys.indexOf(r.y1);
    for (let i = i0; i < i1; i += 1) {
      for (let j = j0; j < j1; j += 1) occ[i][j] = true;
    }
  }
  const at = (i: number, j: number): boolean =>
    i >= 0 && i < nx && j >= 0 && j < ny && occ[i][j];

  // 有向边：内部始终在行进方向右侧（外环顺时针；被包围的空格成逆时针洞环）
  const segs: Seg[] = [];
  for (let i = 0; i < nx; i += 1) {
    for (let j = 0; j < ny; j += 1) {
      if (!occ[i][j]) continue;
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const y0 = ys[j];
      const y1 = ys[j + 1];
      if (!at(i, j - 1)) segs.push({ fx: x0, fy: y0, tx: x1, ty: y0 });
      if (!at(i + 1, j)) segs.push({ fx: x1, fy: y0, tx: x1, ty: y1 });
      if (!at(i, j + 1)) segs.push({ fx: x1, fy: y1, tx: x0, ty: y1 });
      if (!at(i - 1, j)) segs.push({ fx: x0, fy: y1, tx: x0, ty: y0 });
    }
  }
  if (segs.length === 0) return "";

  const byStart = new Map<string, Seg[]>();
  for (const seg of segs) {
    const key = `${seg.fx},${seg.fy}`;
    const list = byStart.get(key);
    if (list) list.push(seg);
    else byStart.set(key, [seg]);
  }

  // 按端点把有向边链成闭合环（每条边恰好用一次）
  const remaining = new Set<Seg>(segs);
  const loops: Pt[][] = [];
  while (remaining.size > 0) {
    const first = remaining.values().next().value as Seg;
    remaining.delete(first);
    const start: Pt = { x: first.fx, y: first.fy };
    const loop: Pt[] = [start];
    let cur: Pt = { x: first.tx, y: first.ty };
    let guard = segs.length + 1;
    while ((cur.x !== start.x || cur.y !== start.y) && guard-- > 0) {
      loop.push({ x: cur.x, y: cur.y });
      const candidates = (byStart.get(`${cur.x},${cur.y}`) ?? []).filter((s) =>
        remaining.has(s),
      );
      if (candidates.length === 0) break; // 断链防御：理论上不发生
      const next = candidates[0];
      remaining.delete(next);
      cur = { x: next.tx, y: next.ty };
    }
    if (loop.length >= 3) loops.push(loop);
  }

  // 顶点倒圆角：共线顶点直接穿过（不产出指令）；转角处 Q 顶点收弧
  const parts: string[] = [];
  for (const loop of loops) {
    const n = loop.length;
    const dir = (i: number): Pt => {
      const j = (i + 1) % n;
      return {
        x: Math.sign(loop[j].x - loop[i].x),
        y: Math.sign(loop[j].y - loop[i].y),
      };
    };
    const dist = (a: Pt, b: Pt): number => Math.hypot(b.x - a.x, b.y - a.y);
    type Cmd = { c: "L" | "Q"; x: number; y: number; ex?: number; ey?: number };
    const cmds: Cmd[] = [];
    for (let i = 0; i < n; i += 1) {
      const v = loop[i];
      const a = dir((i - 1 + n) % n);
      const b = dir(i);
      if (a.x === b.x && a.y === b.y) continue; // 共线：轮廓直穿，不折弯
      const r = Math.max(
        0,
        Math.min(
          radius,
          dist(v, loop[(i - 1 + n) % n]) / 2,
          dist(v, loop[(i + 1) % n]) / 2,
        ),
      );
      if (r <= 0) {
        cmds.push({ c: "L", x: v.x, y: v.y });
      } else {
        cmds.push({ c: "L", x: v.x - a.x * r, y: v.y - a.y * r });
        cmds.push({ c: "Q", x: v.x, y: v.y, ex: v.x + b.x * r, ey: v.y + b.y * r });
      }
    }
    if (cmds.length === 0) continue;
    let d = "";
    cmds.forEach((cmd, index) => {
      const lead = index === 0 ? "M" : cmd.c;
      if (cmd.c === "Q" && index > 0) {
        d += ` Q${fmt(cmd.x)} ${fmt(cmd.y)} ${fmt(cmd.ex ?? cmd.x)} ${fmt(cmd.ey ?? cmd.y)}`;
      } else {
        d += ` ${lead}${fmt(cmd.x)} ${fmt(cmd.y)}`;
      }
    });
    d = `${d.trimStart()} Z`;
    parts.push(d);
  }
  return parts.join(" ");
}
