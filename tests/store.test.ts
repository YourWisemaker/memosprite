import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../src/store.js";

describe("MemoryStore", () => {
  let store: MemoryStore;

  beforeEach(() => {
    store = new MemoryStore(":memory:");
  });

  it("stores and recalls a memory", () => {
    const memory = store.remember({
      content: "User prefers TypeScript",
      tags: ["Preference", "preference", " lang "],
      importance: 0.8,
    });

    expect(memory.id).toBeTruthy();
    expect(memory.agent).toBe("default");
    expect(memory.importance).toBe(0.8);
    // tags are normalized: lowercased, trimmed, de-duplicated
    expect(memory.tags).toEqual(["preference", "lang"]);

    const fetched = store.get(memory.id);
    expect(fetched?.content).toBe("User prefers TypeScript");
  });

  it("rejects empty content", () => {
    expect(() => store.remember({ content: "   " })).toThrow();
  });

  it("clamps importance to the 0..1 range", () => {
    expect(store.remember({ content: "a", importance: 5 }).importance).toBe(1);
    expect(store.remember({ content: "b", importance: -2 }).importance).toBe(0);
    expect(store.remember({ content: "c" }).importance).toBe(0.5);
  });

  it("recalls the most recent memory", async () => {
    store.remember({ content: "first" });
    await new Promise((r) => setTimeout(r, 5));
    const second = store.remember({ content: "second" });

    const last = store.recallLast();
    expect(last?.id).toBe(second.id);
    expect(last?.content).toBe("second");
  });

  it("scopes recallLast by agent", () => {
    store.remember({ content: "claude note", agent: "claude" });
    const cursor = store.remember({ content: "cursor note", agent: "cursor" });

    expect(store.recallLast("cursor")?.id).toBe(cursor.id);
    expect(store.recallLast("claude")?.content).toBe("claude note");
  });

  it("returns null from recallLast when empty", () => {
    expect(store.recallLast()).toBeNull();
  });

  it("searches by free-text query (case-insensitive)", () => {
    store.remember({ content: "The deadline is Friday" });
    store.remember({ content: "Lunch was good" });

    const results = store.recall({ query: "DEADLINE" });
    expect(results).toHaveLength(1);
    expect(results[0].content).toContain("deadline");
  });

  it("filters by tags", () => {
    store.remember({ content: "a", tags: ["work"] });
    store.remember({ content: "b", tags: ["home"] });
    store.remember({ content: "c", tags: ["work", "urgent"] });

    const results = store.recall({ tags: ["work"] });
    expect(results).toHaveLength(2);
  });

  it("ranks by importance then recency", () => {
    store.remember({ content: "low", importance: 0.1 });
    store.remember({ content: "high", importance: 0.9 });

    const results = store.recall({});
    expect(results[0].content).toBe("high");
  });

  it("respects the limit", () => {
    for (let i = 0; i < 20; i++) store.remember({ content: `m${i}` });
    expect(store.recall({ limit: 5 })).toHaveLength(5);
    expect(store.recall({})).toHaveLength(10); // default
  });

  it("updates a memory partially", async () => {
    const m = store.remember({ content: "original", tags: ["a"] });
    await new Promise((r) => setTimeout(r, 5));
    const updated = store.update(m.id, { content: "revised" });

    expect(updated?.content).toBe("revised");
    expect(updated?.tags).toEqual(["a"]); // unchanged
    expect(updated?.updatedAt).not.toBe(m.updatedAt);
  });

  it("returns null when updating a missing memory", () => {
    expect(store.update("nope", { content: "x" })).toBeNull();
  });

  it("forgets a memory", () => {
    const m = store.remember({ content: "temporary" });
    expect(store.forget(m.id)).toBe(true);
    expect(store.get(m.id)).toBeNull();
    expect(store.forget(m.id)).toBe(false);
  });

  it("counts memories, optionally by agent", () => {
    store.remember({ content: "a", agent: "x" });
    store.remember({ content: "b", agent: "x" });
    store.remember({ content: "c", agent: "y" });

    expect(store.count()).toBe(3);
    expect(store.count("x")).toBe(2);
    expect(store.count("y")).toBe(1);
  });
});

describe("MemoryStore — extended features", () => {
  let store: MemoryStore;

  beforeEach(() => {
    store = new MemoryStore(":memory:");
  });

  it("defaults type to semantic and accepts other types", () => {
    expect(store.remember({ content: "a" }).type).toBe("semantic");
    expect(store.remember({ content: "b", type: "procedural" }).type).toBe(
      "procedural",
    );
  });

  it("de-duplicates identical memories", () => {
    const first = store.rememberDetailed({ content: "same", tags: ["x"] });
    const second = store.rememberDetailed({ content: "same", tags: ["x"] });
    expect(second.deduped).toBe(true);
    expect(second.memory.id).toBe(first.memory.id);
    expect(store.count()).toBe(1);
  });

  it("can force-store a duplicate", () => {
    store.remember({ content: "same" });
    const forced = store.rememberDetailed({ content: "same", force: true });
    expect(forced.deduped).toBe(false);
    expect(store.count()).toBe(2);
  });

  it("treats memories of different types as distinct", () => {
    store.remember({ content: "do X", type: "procedural" });
    store.remember({ content: "do X", type: "episodic" });
    expect(store.count()).toBe(2);
  });

  it("redacts obvious secrets on store", () => {
    const result = store.rememberDetailed({
      content: "my key is sk-abcdefghijklmnopqrstuvwxyz123456",
    });
    expect(result.redacted).toBe(true);
    expect(result.memory.content).toContain("[REDACTED]");
    expect(result.memory.content).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });

  it("honours --no-redact via noRedact", () => {
    const result = store.rememberDetailed({
      content: "token sk-abcdefghijklmnopqrstuvwxyz123456",
      noRedact: true,
    });
    expect(result.redacted).toBe(false);
    expect(result.memory.content).toContain("sk-");
  });

  it("filters by type in recall", () => {
    store.remember({ content: "fact", type: "semantic" });
    store.remember({ content: "event", type: "episodic" });
    const results = store.recall({ type: "episodic" });
    expect(results).toHaveLength(1);
    expect(results[0].content).toBe("event");
  });

  it("expires memories via ttl and excludes them from recall", () => {
    store.remember({ content: "fleeting", ttlSeconds: 0.001 });
    // Force expiry by using a past expiry through a tiny ttl + wait.
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(store.recall({}).length).toBe(0);
        expect(store.recall({ includeExpired: true }).length).toBe(1);
        expect(store.recallLast()).toBeNull();
        resolve();
      }, 10);
    });
  });

  it("prunes expired memories", async () => {
    store.remember({ content: "fleeting", ttlSeconds: 0.001 });
    store.remember({ content: "permanent" });
    await new Promise((r) => setTimeout(r, 10));
    expect(store.prune()).toBe(1);
    expect(store.count()).toBe(1);
  });

  it("tracks access count on get and recallLast", () => {
    const m = store.remember({ content: "tracked" });
    store.get(m.id);
    store.get(m.id);
    expect(store.peek(m.id)?.accessCount).toBe(2);
    store.recallLast();
    expect(store.peek(m.id)?.accessCount).toBe(3);
  });

  it("links and unlinks memories bidirectionally", () => {
    const a = store.remember({ content: "a" });
    const b = store.remember({ content: "b" });
    expect(store.link(a.id, b.id)).toBe(true);
    expect(store.peek(a.id)?.links).toContain(b.id);
    expect(store.peek(b.id)?.links).toContain(a.id);
    expect(store.related(a.id).map((m) => m.id)).toEqual([b.id]);

    store.unlink(a.id, b.id);
    expect(store.peek(a.id)?.links).toHaveLength(0);
    expect(store.peek(b.id)?.links).toHaveLength(0);
  });

  it("won't link a memory to itself", () => {
    const a = store.remember({ content: "a" });
    expect(store.link(a.id, a.id)).toBe(false);
  });

  it("cleans up links when a memory is forgotten", () => {
    const a = store.remember({ content: "a" });
    const b = store.remember({ content: "b" });
    store.link(a.id, b.id);
    store.forget(b.id);
    expect(store.peek(a.id)?.links).toHaveLength(0);
  });

  it("boosts importance within bounds", () => {
    const m = store.remember({ content: "x", importance: 0.5 });
    expect(store.boost(m.id, 0.3)?.importance).toBeCloseTo(0.8);
    expect(store.boost(m.id, 5)?.importance).toBe(1);
  });

  it("computes tag counts", () => {
    store.remember({ content: "a", tags: ["work", "urgent"] });
    store.remember({ content: "b", tags: ["work"] });
    const counts = store.tagCounts();
    expect(counts[0]).toEqual({ tag: "work", count: 2 });
  });

  it("produces a briefing snapshot", () => {
    store.remember({ content: "low", importance: 0.2, tags: ["a"] });
    const important = store.remember({ content: "high", importance: 0.95, tags: ["a"] });
    const b = store.briefing();
    expect(b.total).toBe(2);
    expect(b.byType.semantic).toBe(2);
    expect(b.topTags[0]).toEqual({ tag: "a", count: 2 });
    expect(b.importantMemories[0].id).toBe(important.id);
    expect(b.lastMemory?.id).toBe(important.id);
  });

  it("reports aggregate stats", () => {
    store.remember({ content: "a", agent: "x", type: "semantic" });
    store.remember({ content: "b", agent: "y", type: "episodic" });
    const s = store.stats();
    expect(s.total).toBe(2);
    expect(s.byType.episodic).toBe(1);
    expect(s.byAgent).toEqual({ x: 1, y: 1 });
  });

  it("persists memories to disk and reloads them", () => {
    const dir = mkdtempSync(join(tmpdir(), "memosprite-"));
    const dbPath = join(dir, "nested", "memories.json");
    try {
      const a = new MemoryStore(dbPath);
      const m = a.remember({ content: "durable", agent: "claude", tags: ["x"] });
      a.close();

      expect(existsSync(dbPath)).toBe(true);
      const reopened = new MemoryStore(dbPath);
      expect(reopened.count()).toBe(1);
      expect(reopened.recallLast("claude")?.id).toBe(m.id);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes a .gitignore into a directory it creates, ignoring everything", () => {
    const base = mkdtempSync(join(tmpdir(), "memosprite-"));
    const dir = join(base, ".memosprite");
    try {
      new MemoryStore(join(dir, "memories.json"));
      const ignorePath = join(dir, ".gitignore");
      expect(existsSync(ignorePath)).toBe(true);
      expect(readFileSync(ignorePath, "utf8")).toContain("*");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("does not drop a .gitignore into a pre-existing directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "memosprite-"));
    try {
      new MemoryStore(join(dir, "memories.json"));
      // The directory already existed (mkdtemp created it), so we must not
      // impose ignore rules on it — it could be a host repo root.
      expect(existsSync(join(dir, ".gitignore"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never overwrites an existing .gitignore", () => {
    const base = mkdtempSync(join(tmpdir(), "memosprite-"));
    const dir = join(base, ".memosprite");
    try {
      // Pre-create the dir with a custom .gitignore, then point the store at it.
      const a = new MemoryStore(join(dir, "memories.json"));
      a.close();
      writeFileSync(join(dir, ".gitignore"), "custom\n", "utf8");
      new MemoryStore(join(dir, "memories.json"));
      expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("custom\n");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("exports and imports with merge/append/replace strategies", () => {
    store.remember({ content: "one" });
    store.remember({ content: "two" });
    const snapshot = store.export();

    const merged = new MemoryStore(":memory:");
    expect(merged.import(snapshot, "merge")).toBe(2);
    expect(merged.import(snapshot, "merge")).toBe(0); // ids already present
    expect(merged.count()).toBe(2);

    const appended = new MemoryStore(":memory:");
    appended.import(snapshot, "append");
    appended.import(snapshot, "append");
    expect(appended.count()).toBe(4); // fresh ids each time

    const replaced = new MemoryStore(":memory:");
    replaced.remember({ content: "old" });
    replaced.import(snapshot, "replace");
    expect(replaced.count()).toBe(2);
  });
});
