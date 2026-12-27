import type { GridPoint, LayoutDocument } from "iso-room-schema";
import { describe, expect, it } from "vitest";
import { AnimatedSprite, Assets, Container, Graphics, Texture } from "pixi.js";
import { IsoRoomPixiEngine, PixiRoomRenderer, applyCommand, createEmptyLayout, findPath, gridToScreen, screenToGrid } from "../packages/engine/src/index.js";

describe("Pixi engine behavior", () => {
  it("projects and picks tiles deterministically", () => {
    const options = { tileWidth: 256, tileHeight: 128, originX: 500, originY: 100 };
    const screen = gridToScreen({ x: 4, y: 7 }, options);
    expect(screenToGrid(screen, options)).toEqual({ x: 4, y: 7 });
  });

  it("supports command undo and redo", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(4, 4));
    engine.execute({ type: "entity.add", entity: {
      id: "crate", name: "Crate", assetId: "procedural.crate", roomId: "room.main",
      position: { x: 2, y: 2 }, footprint: { width: 1, height: 1 }, rotation: 0,
      elevation: 0, collision: true,
    } });
    expect(engine.exportLayout().entities).toHaveLength(1);
    expect(engine.undo()).toBe(true);
    expect(engine.exportLayout().entities).toHaveLength(0);
    expect(engine.redo()).toBe(true);
    expect(engine.exportLayout().entities).toHaveLength(1);
  });

  it("clears selections that no longer exist after edits and loads", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(4, 4));
    const entity = {
      id: "crate", name: "Crate", assetId: "procedural.crate", roomId: "room.main",
      position: { x: 2, y: 2 }, footprint: { width: 1, height: 1 }, rotation: 0 as const,
      elevation: 0, collision: true,
    };
    engine.execute({ type: "entity.add", entity }); engine.select([entity.id]);
    engine.execute({ type: "entity.remove", ids: [entity.id] });
    expect(engine.getSelection()).toEqual([]);
    engine.undo(); engine.select([entity.id]);
    expect(engine.loadLayout(createEmptyLayout(4, 4)).valid).toBe(true);
    expect(engine.getSelection()).toEqual([]);
  });

  it("returns stable A* routes", () => {
    const layout = createEmptyLayout(4, 4);
    expect(findPath(layout, { x: 0, y: 0 }, { x: 3, y: 0 }))
      .toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }]);
  });

  it("extends complete floors when a room grows", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(4, 4));
    engine.execute({ type: "room.resize", width: 5, height: 5 });
    expect(engine.exportLayout().floors[0]?.tiles).toHaveLength(25);
    expect(engine.queryPath({ x: 0, y: 0 }, { x: 4, y: 4 }).at(-1)).toEqual({ x: 4, y: 4 });
  });

  it("renders registered textures and anchors in deterministic painter order", async () => {
    const layout = createEmptyLayout(3, 3);
    layout.assets = [
      {
        id: "sprite.alpha", name: "Alpha", kind: "sprite", source: "test-alpha",
        footprint: { width: 1, height: 1 }, anchors: { x: 0.2, y: 0.8 },
      },
      {
        id: "sprite.beta", name: "Beta", kind: "sprite", footprint: { width: 1, height: 1 },
        anchors: { x: 0.75, y: 0.25 },
        extensions: { "pixi.iso-room": { frames: ["test-beta-1", "test-beta-2"] } },
      },
    ];
    layout.entities = [
      {
        id: "entity.beta", name: "Beta", assetId: "sprite.beta", roomId: "room.main",
        position: { x: 1, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0,
        elevation: 0, collision: false,
      },
      {
        id: "entity.alpha", name: "Alpha", assetId: "sprite.alpha", roomId: "room.main",
        position: { x: 0, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0,
        elevation: 0, collision: false,
      },
    ];
    const alphaTexture = new Texture();
    const betaTexture1 = new Texture();
    const betaTexture2 = new Texture();
    Assets.cache.set("test-alpha", alphaTexture);
    Assets.cache.set("test-beta-1", betaTexture1);
    Assets.cache.set("test-beta-2", betaTexture2);

    const engine = new IsoRoomPixiEngine(layout);
    engine.registerCatalog(layout.assets);
    await engine.preloadCatalog();
    const { entityLayer } = engine.getRendererSurfaces();
    expect(entityLayer.children.map((child) => child.label))
      .toEqual(["entity.alpha", "entity.beta"]);
    expect(entityLayer.children[0]?.children[0]).toMatchObject({
      texture: alphaTexture,
      anchor: { x: 0.2, y: 0.8 },
    });
    expect(entityLayer.children[1]?.children[0]).toBeInstanceOf(AnimatedSprite);
    expect(entityLayer.children[1]?.children[0]?.anchor).toMatchObject({ x: 0.75, y: 0.25 });
  });

  it("applies render policy without removing consumer-owned layers", () => {
    const layout = createEmptyLayout(2, 2);
    layout.walls.push({
      id: "wall.one", roomId: "room.main", tile: { x: 0, y: 0 }, direction: "north",
    });
    layout.entities.push({
      id: "entity.one", name: "One", assetId: "procedural.crate", roomId: "room.main",
      position: { x: 0, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0,
      elevation: 0, collision: false,
    });
    const engine = new IsoRoomPixiEngine(layout);
    engine.registerCatalog(layout.assets);
    const surfaces = engine.getRendererSurfaces();
    const bakedFloor = new Container({ label: "consumer-baked-floor" });
    const overlay = new Container({ label: "consumer-overlay" });
    surfaces.staticLayer.addChild(bakedFloor);
    surfaces.overlayLayer.addChild(overlay);

    engine.select(["entity.one"]);
    engine.setRenderPolicy({
      floors: false,
      walls: false,
      selections: false,
      placeholders: false,
    });
    engine.queryPath({ x: 0, y: 0 }, { x: 1, y: 0 });

    expect(surfaces.staticLayer.children).toEqual([bakedFloor]);
    expect(surfaces.overlayLayer.children).toEqual([overlay]);
    engine.setCamera({ x: 15, y: -4, zoom: 2 });
    expect(surfaces.world.position).toMatchObject({ x: 15, y: -4 });
    expect(surfaces.world.scale).toMatchObject({ x: 2, y: 2 });
    expect(surfaces.consumerLayer.parent).toBe(surfaces.world);
  });

  it("redraws in-place edits when using the renderer directly", () => {
    const layout = createEmptyLayout(2, 2);
    const renderer = new PixiRoomRenderer();
    const { staticLayer } = renderer.getSurfaces();
    renderer.render(layout);
    expect(staticLayer.children).toHaveLength(4);
    layout.floors[0]!.tiles.pop();
    renderer.render(layout);
    expect(staticLayer.children).toHaveLength(3);
    layout.walls.push({ id: "test", roomId: "room.main", tile: { x: 0, y: 0 }, direction: "north" });
    renderer.rerender(new Set(), []);
    expect(staticLayer.children.some((child) => child.label === "wall:test")).toBe(true);
  });

  it("keeps painted tiles independent of the command across edits and undo", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(2, 2));
    const tile = { x: 1, y: 1 };
    engine.execute({ type: "floor.paint", floorId: "floor.main", tiles: [tile] });
    const painted = engine.exportJSON();
    engine.execute({ type: "entity.remove", ids: [] });
    tile.x = 9;
    expect(engine.exportJSON()).toBe(painted);
    expect(engine.undo()).toBe(true);
    expect(engine.exportJSON()).toBe(painted);
  });

  it("redraws floors and walls only when they change", () => {
    const layout = createEmptyLayout(3, 3);
    layout.entities.push({
      id: "crate", name: "Crate", assetId: "procedural.crate", roomId: "room.main",
      position: { x: 0, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0,
      elevation: 0, collision: false,
    });
    const engine = new IsoRoomPixiEngine(layout); engine.registerCatalog(layout.assets);
    const { staticLayer } = engine.getRendererSurfaces();
    engine.select(["crate"]);
    const tiles = [...staticLayer.children];
    expect(tiles).toHaveLength(9);

    engine.execute({ type: "entity.move", ids: ["crate"], delta: { x: 1, y: 0 } });
    engine.undo(); engine.redo(); engine.queryPath({ x: 0, y: 0 }, { x: 2, y: 2 });
    expect(staticLayer.children.every((child, index) => child === tiles[index])).toBe(true);

    engine.execute({ type: "wall.add", wall: { id: "wall", roomId: "room.main", tile: { x: 0, y: 0 }, direction: "north" } });
    expect(staticLayer.children).toHaveLength(10);
    engine.undo();
    expect(staticLayer.children).toHaveLength(9);
    engine.execute({ type: "floor.paint", floorId: "floor.main", tiles: [{ x: 2, y: 2 }], remove: true });
    expect(staticLayer.children).toHaveLength(8);
    engine.setRenderPolicy({ floors: false });
    expect(staticLayer.children).toHaveLength(0);
  });

  it("destroys the graphics it replaces", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(2, 2));
    const { staticLayer } = engine.getRendererSurfaces();
    engine.select([]);
    const tiles = staticLayer.children.filter((child) => child instanceof Graphics);
    expect(tiles).toHaveLength(4);
    engine.execute({ type: "room.resize", width: 3, height: 3 });
    expect(tiles.every((tile) => tile.destroyed)).toBe(true);
  });

  it("destroys catalog sprites it replaces but not objects from entityRenderer", () => {
    const layout = createEmptyLayout(2, 2);
    layout.assets.push({
      id: "sprite.animated", name: "Animated", kind: "sprite", footprint: { width: 1, height: 1 },
      extensions: { "pixi.iso-room": { frames: ["missing-1", "missing-2"] } },
    });
    layout.entities.push({
      id: "animated", name: "Animated", assetId: "sprite.animated", roomId: "room.main",
      position: { x: 0, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0, elevation: 0, collision: false,
    });
    const engine = new IsoRoomPixiEngine(layout); engine.registerCatalog(layout.assets);
    const { entityLayer } = engine.getRendererSurfaces();
    engine.select([]);
    const sprite = entityLayer.children[0]!.children[0]!;
    expect(sprite).toBeInstanceOf(AnimatedSprite);
    const own = new Container();
    engine.setRenderPolicy({ entityRenderer: () => own });
    expect(sprite.destroyed).toBe(true);
    engine.select([]);
    expect(own.destroyed).toBe(false);
    expect(entityLayer.children[0]!.children[0]).toBe(own);
  });

  it("returns a layout from applyCommand that shares nothing with its input", () => {
    const layout = createEmptyLayout(2, 2);
    const next = applyCommand(layout, { type: "entity.remove", ids: [] });
    next.floors[0]!.tiles.length = 0; next.assets.length = 0;
    expect(layout.floors[0]!.tiles).toHaveLength(4);
    expect(layout.assets).not.toHaveLength(0);
  });

  it("keeps undo history intact across edits", () => {
    const engine = new IsoRoomPixiEngine(createEmptyLayout(3, 3));
    const states = [engine.exportJSON()];
    const edits = [
      { type: "entity.add", entity: { id: "a", name: "A", assetId: "procedural.crate", roomId: "room.main", position: { x: 0, y: 0 }, footprint: { width: 1, height: 1 }, rotation: 0, elevation: 0, collision: true } },
      { type: "entity.move", ids: ["a"], delta: { x: 1, y: 1 } },
      { type: "entity.rotate", ids: ["a"] },
      { type: "floor.paint", floorId: "floor.main", tiles: [{ x: 2, y: 0 }], remove: true },
      { type: "entity.duplicate", ids: ["a"] },
    ] as const;
    for (const command of edits) { engine.execute(structuredClone(command) as never); states.push(engine.exportJSON()); }
    for (const state of states.slice(0, -1).reverse()) { engine.undo(); expect(engine.exportJSON()).toBe(state); }
    for (const state of states.slice(1)) { engine.redo(); expect(engine.exportJSON()).toBe(state); }
  });

  it("finds the same routes as an A* that sorts its whole open set", () => {
    let seed = 7;
    const random = () => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return (seed >>> 8) / 2 ** 24; };
    for (let round = 0; round < 200; round += 1) {
      const size = 4 + Math.floor(random() * 9);
      const layout = createEmptyLayout(size, size);
      layout.navigation = { allowDiagonal: random() < 0.5, preventCornerCutting: random() < 0.5 };
      layout.floors[0]!.tiles = layout.floors[0]!.tiles.filter(() => random() > 0.25);
      const pick = () => ({ x: Math.floor(random() * size), y: Math.floor(random() * size) });
      const start = pick(); const goal = pick();
      expect(findPath(layout, start, goal)).toEqual(sortedAStar(layout, start, goal));
    }
  });
});

/** Straightforward reference: re-sorts the open set by score, then coordinate key. */
function sortedAStar(layout: LayoutDocument, start: GridPoint, goal: GridPoint): GridPoint[] {
  const key = (tile: GridPoint) => `${tile.x},${tile.y}`;
  const floor = new Map(layout.floors.flatMap((region) => region.tiles).map((tile) => [key(tile), { x: tile.x, y: tile.y }]));
  if (!floor.has(key(start)) || !floor.has(key(goal))) return [];
  const offsets = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  if (layout.navigation.allowDiagonal) offsets.push([1, 1], [-1, 1], [-1, -1], [1, -1]);
  const score = (id: string) => cost.get(id)! + Math.abs(floor.get(id)!.x - goal.x) + Math.abs(floor.get(id)!.y - goal.y);
  const cost = new Map([[key(start), 0]]); const came = new Map<string, string>(); const open = [key(start)];
  while (open.length) {
    open.sort((a, b) => score(a) - score(b) || a.localeCompare(b));
    const id = open.shift()!; const tile = floor.get(id)!;
    if (id === key(goal)) {
      const route = [tile];
      for (let previous = came.get(id); previous !== undefined; previous = came.get(previous)) route.unshift(floor.get(previous)!);
      return route;
    }
    for (const [dx = 0, dy = 0] of offsets) {
      const next = `${tile.x + dx},${tile.y + dy}`;
      const total = cost.get(id)! + (dx && dy ? Math.SQRT2 : 1);
      if (!floor.has(next) || total >= (cost.get(next) ?? Infinity)) continue;
      came.set(next, id); cost.set(next, total);
      if (!open.includes(next)) open.push(next);
    }
  }
  return [];
}
