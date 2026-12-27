import type { GridPoint, LayoutDocument } from "iso-room-schema";

const key = ({ x, y }: GridPoint) => `${x},${y}`;
const point = (value: string): GridPoint => {
  const [x = 0, y = 0] = value.split(",").map(Number);
  return { x, y };
};

function blockedTiles(layout: LayoutDocument): Set<string> {
  const blocked = new Set<string>();
  for (const entity of layout.entities) {
    if (!entity.collision) continue;
    const rotated = entity.rotation === 90 || entity.rotation === 270;
    const width = rotated ? entity.footprint.height : entity.footprint.width;
    const height = rotated ? entity.footprint.width : entity.footprint.height;
    for (let x = 0; x < width; x += 1) for (let y = 0; y < height; y += 1) {
      blocked.add(`${entity.position.x + x},${entity.position.y + y}`);
    }
  }
  for (const zone of layout.zones) {
    if (zone.accessible === false || layout.navigation.blockedZoneIds?.includes(zone.id)) {
      zone.tiles.forEach((tile) => blocked.add(key(tile)));
    }
  }
  return blocked;
}

interface OpenEntry { key: string; x: number; y: number; g: number; f: number }

/** Lowest total first, then coordinate key, so routes are deterministic. */
const before = (a: OpenEntry, b: OpenEntry): boolean => a.f !== b.f ? a.f < b.f : a.key.localeCompare(b.key) < 0;

function heapPush(heap: OpenEntry[], entry: OpenEntry): void {
  let index = heap.push(entry) - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (!before(entry, heap[parent]!)) break;
    heap[index] = heap[parent]!; index = parent;
  }
  heap[index] = entry;
}

function heapPop(heap: OpenEntry[]): OpenEntry | undefined {
  const top = heap[0]; const last = heap.pop();
  if (!heap.length || !last) return top;
  let index = 0;
  for (;;) {
    let child = 2 * index + 1;
    if (child >= heap.length) break;
    if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child += 1;
    if (!before(heap[child]!, last)) break;
    heap[index] = heap[child]!; index = child;
  }
  heap[index] = last;
  return top;
}

/** Deterministic A*: cardinal neighbors precede diagonals and ties use coordinate order. */
export function findPath(layout: LayoutDocument, start: GridPoint, goal: GridPoint): GridPoint[] {
  const floor = new Set(layout.floors.flatMap((region) => region.tiles.map(key)));
  const blocked = blockedTiles(layout);
  if (!floor.has(key(start)) || !floor.has(key(goal)) || blocked.has(key(start)) || blocked.has(key(goal))) return [];
  const cardinal = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];
  const diagonal = [{ x: 1, y: 1 }, { x: -1, y: 1 }, { x: -1, y: -1 }, { x: 1, y: -1 }];
  const offsets = layout.navigation.allowDiagonal ? [...cardinal, ...diagonal] : cardinal;
  const goalKey = key(goal);
  const cameFrom = new Map<string, string>();
  const g = new Map([[key(start), 0]]);
  const estimate = (cost: number, tile: GridPoint) => cost + Math.abs(tile.x - goal.x) + Math.abs(tile.y - goal.y);
  const open: OpenEntry[] = [];
  heapPush(open, { key: key(start), x: start.x, y: start.y, g: 0, f: estimate(0, start) });
  while (open.length) {
    const current = heapPop(open)!;
    const currentKey = current.key;
    // Stale entry: a cheaper route to this tile was queued later and already expanded.
    if (current.g !== g.get(currentKey)) continue;
    if (currentKey === goalKey) {
      const route = [currentKey];
      for (let previous = cameFrom.get(goalKey); previous !== undefined; previous = cameFrom.get(previous)) route.push(previous);
      return route.reverse().map(point);
    }
    for (const offset of offsets) {
      const next = { x: current.x + offset.x, y: current.y + offset.y };
      const nextKey = key(next);
      if (!floor.has(nextKey) || blocked.has(nextKey)) continue;
      if (offset.x && offset.y && layout.navigation.preventCornerCutting) {
        if (blocked.has(`${current.x + offset.x},${current.y}`) || blocked.has(`${current.x},${current.y + offset.y}`)) continue;
      }
      const tentative = current.g + (offset.x && offset.y ? Math.SQRT2 : 1);
      if (tentative < (g.get(nextKey) ?? Infinity)) {
        cameFrom.set(nextKey, currentKey); g.set(nextKey, tentative);
        heapPush(open, { key: nextKey, x: next.x, y: next.y, g: tentative, f: estimate(tentative, next) });
      }
    }
  }
  return [];
}
