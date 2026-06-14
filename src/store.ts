import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { redactSecrets } from "./redact.js";
import type {
  Briefing,
  CreateMemoryInput,
  Memory,
  MemoryType,
  RecallOptions,
  RememberResult,
  Stats,
  UpdateMemoryInput,
} from "./types.js";

/** On-disk file shape. Kept versioned so the format can evolve safely. */
interface StoreFile {
  version: 1;
  memories: Memory[];
}

/** Merge strategy used when importing another store. */
export type ImportStrategy = "append" | "merge" | "replace";

const MEMORY_TYPES: MemoryType[] = ["semantic", "episodic", "procedural"];

function emptyTypeCounts(): Record<MemoryType, number> {
  return { semantic: 0, episodic: 0, procedural: 0 };
}

function clampImportance(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function normalizeTags(tags: string[] | undefined): string[] {
  if (!tags) return [];
  const cleaned = tags
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
  return Array.from(new Set(cleaned));
}

function normalizeType(type: MemoryType | undefined): MemoryType {
  return type && MEMORY_TYPES.includes(type) ? type : "semantic";
}

function contentHash(agent: string, type: MemoryType, content: string): string {
  return createHash("sha256")
    .update(`${agent}\u0000${type}\u0000${content.trim()}`)
    .digest("hex");
}

/**
 * MemoryStore is the local-first persistence layer for MemoSprite.
 *
 * Memories are kept as plain records in a single JSON file. There are no
 * embeddings and no external services: the store is something you can open in
 * any editor, diff in git, back up, or move between machines. Retrieval is
 * keyword + tag + recency based, which keeps it cheap and deterministic.
 *
 * The in-process state is the source of truth during a session; every mutation
 * is flushed to disk atomically (write-to-temp + rename) so a crash mid-write
 * can't corrupt the store.
 */
export class MemoryStore {
  private readonly path: string;
  private readonly persistent: boolean;
  private memories: Memory[] = [];
  /** Monotonic counter used to break ties when timestamps are equal. */
  private seq = 0;
  private readonly order = new WeakMap<Memory, number>();

  /**
   * @param dbPath Path to the JSON file. Use ":memory:" for an ephemeral
   *               in-process store (handy for tests).
   */
  constructor(dbPath: string) {
    this.path = dbPath;
    this.persistent = dbPath !== ":memory:";
    if (this.persistent) {
      const dir = dirname(dbPath);
      // Whether we are about to create the directory ourselves. We only drop a
      // .gitignore into directories we own — never into a pre-existing one
      // (which could be a host project's repo root), to avoid hijacking it.
      const dirIsOurs = !existsSync(dir);
      mkdirSync(dir, { recursive: true });
      if (dirIsOurs) this.ensureGitignore(dir);
      this.load();
    }
  }

  /**
   * Drop a `.gitignore` into the store directory so the memory file is never
   * accidentally committed when MemoSprite runs inside a host project's repo
   * (e.g. workspace scope writes ./.memosprite/memories.json). The pattern
   * ignores the whole directory, including the .gitignore itself; we never
   * overwrite an existing file.
   */
  private ensureGitignore(dir: string): void {
    const ignorePath = join(dir, ".gitignore");
    if (existsSync(ignorePath)) return;
    try {
      writeFileSync(ignorePath, "# Created by MemoSprite — local memory, do not commit.\n*\n", "utf8");
    } catch {
      // Best-effort: a missing .gitignore must never break persistence.
    }
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    try {
      const raw = readFileSync(this.path, "utf8");
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as StoreFile;
      const list = Array.isArray(parsed.memories) ? parsed.memories : [];
      this.memories = list.map((m) => this.hydrate(m));
      for (const m of this.memories) this.order.set(m, this.seq++);
    } catch (err) {
      throw new Error(
        `Failed to read memory store at ${this.path}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** Backfill defaults so stores written by older versions keep working. */
  private hydrate(m: Partial<Memory>): Memory {
    const now = new Date().toISOString();
    return {
      id: m.id ?? randomUUID(),
      agent: m.agent ?? "default",
      title: m.title ?? null,
      content: m.content ?? "",
      type: normalizeType(m.type),
      tags: normalizeTags(m.tags),
      importance: clampImportance(m.importance),
      source: m.source ?? null,
      links: Array.isArray(m.links) ? m.links : [],
      expiresAt: m.expiresAt ?? null,
      accessCount: m.accessCount ?? 0,
      lastAccessedAt: m.lastAccessedAt ?? null,
      createdAt: m.createdAt ?? now,
      updatedAt: m.updatedAt ?? m.createdAt ?? now,
    };
  }

  private flush(): void {
    if (!this.persistent) return;
    const data: StoreFile = { version: 1, memories: this.memories };
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    renameSync(tmp, this.path);
  }

  private isExpired(m: Memory, at = Date.now()): boolean {
    return m.expiresAt !== null && Date.parse(m.expiresAt) <= at;
  }

  /** Rank: highest importance first, then most-recently created/inserted. */
  private byImportanceThenRecency = (a: Memory, b: Memory): number => {
    if (b.importance !== a.importance) return b.importance - a.importance;
    if (b.createdAt !== a.createdAt) return b.createdAt < a.createdAt ? -1 : 1;
    return (this.order.get(b) ?? 0) - (this.order.get(a) ?? 0);
  };

  /** Rank purely by recency (newest first). */
  private byRecency = (a: Memory, b: Memory): number => {
    if (b.createdAt !== a.createdAt) return b.createdAt < a.createdAt ? -1 : 1;
    return (this.order.get(b) ?? 0) - (this.order.get(a) ?? 0);
  };

  /**
   * Persist a new memory and return the stored record alongside metadata about
   * whether it was de-duplicated or had secrets redacted.
   */
  rememberDetailed(input: CreateMemoryInput): RememberResult {
    const rawContent = input.content?.trim();
    if (!rawContent) {
      throw new Error("Cannot store an empty memory: 'content' is required.");
    }

    let content = rawContent;
    let redacted = false;
    if (!input.noRedact) {
      const result = redactSecrets(content);
      content = result.text;
      redacted = result.redacted;
    }

    const agent = (input.agent ?? "default").trim() || "default";
    const type = normalizeType(input.type);

    // De-duplicate: an identical (agent, type, content) memory is reused rather
    // than stored twice, unless the caller forces it.
    if (!input.force) {
      const hash = contentHash(agent, type, content);
      const existing = this.memories.find(
        (m) => contentHash(m.agent, m.type, m.content) === hash && !this.isExpired(m),
      );
      if (existing) return { memory: existing, deduped: true, redacted };
    }

    const now = new Date().toISOString();
    const memory: Memory = {
      id: randomUUID(),
      agent,
      title: input.title?.trim() || null,
      content,
      type,
      tags: normalizeTags(input.tags),
      importance: clampImportance(input.importance),
      source: input.source?.trim() || null,
      links: [],
      expiresAt:
        input.ttlSeconds && input.ttlSeconds > 0
          ? new Date(Date.now() + input.ttlSeconds * 1000).toISOString()
          : null,
      accessCount: 0,
      lastAccessedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.memories.push(memory);
    this.order.set(memory, this.seq++);
    this.flush();
    return { memory, deduped: false, redacted };
  }

  /** Convenience wrapper returning just the stored memory. */
  remember(input: CreateMemoryInput): Memory {
    return this.rememberDetailed(input).memory;
  }

  /** Increment access bookkeeping for an explicit single-memory recall. */
  private touch(memory: Memory): void {
    memory.accessCount += 1;
    memory.lastAccessedAt = new Date().toISOString();
    this.flush();
  }

  /**
   * Return the single most recent (non-expired) memory — the headline "remember
   * the last memory" capability. Optionally scoped to one agent namespace.
   */
  recallLast(agent?: string): Memory | null {
    const pool = this.memories.filter(
      (m) => (!agent || m.agent === agent) && !this.isExpired(m),
    );
    if (pool.length === 0) return null;
    const last = [...pool].sort(this.byRecency)[0];
    this.touch(last);
    return last;
  }

  /** Fetch a memory by id, or null if it does not exist. Bumps access stats. */
  get(id: string): Memory | null {
    const memory = this.memories.find((m) => m.id === id) ?? null;
    if (memory) this.touch(memory);
    return memory;
  }

  /** Like get(), but without mutating access bookkeeping. */
  peek(id: string): Memory | null {
    return this.memories.find((m) => m.id === id) ?? null;
  }

  /**
   * Search / list memories by agent, type, free-text query, and/or tags.
   * Results are ranked by importance then recency so the most useful context
   * surfaces first. Expired memories are excluded unless requested.
   */
  recall(options: RecallOptions = {}): Memory[] {
    const limit = options.limit && options.limit > 0 ? options.limit : 10;
    const query = options.query?.trim().toLowerCase();
    const wantedTags = normalizeTags(options.tags);

    const matches = this.memories.filter((m) => {
      if (!options.includeExpired && this.isExpired(m)) return false;
      if (options.agent && m.agent !== options.agent) return false;
      if (options.type && m.type !== options.type) return false;
      if (query) {
        const haystack = `${m.title ?? ""}\n${m.content}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      if (wantedTags.length > 0 && !m.tags.some((t) => wantedTags.includes(t))) {
        return false;
      }
      return true;
    });

    return matches.sort(this.byImportanceThenRecency).slice(0, limit);
  }

  /** Apply a partial update to an existing memory. Returns the updated record. */
  update(id: string, patch: UpdateMemoryInput): Memory | null {
    const index = this.memories.findIndex((m) => m.id === id);
    if (index === -1) return null;

    const existing = this.memories[index];
    const updated: Memory = {
      ...existing,
      title:
        patch.title === undefined ? existing.title : patch.title?.trim() || null,
      content:
        patch.content === undefined
          ? existing.content
          : patch.content.trim() || existing.content,
      type: patch.type === undefined ? existing.type : normalizeType(patch.type),
      tags: patch.tags === undefined ? existing.tags : normalizeTags(patch.tags),
      importance:
        patch.importance === undefined
          ? existing.importance
          : clampImportance(patch.importance),
      source:
        patch.source === undefined ? existing.source : patch.source?.trim() || null,
      updatedAt: new Date().toISOString(),
    };

    this.memories[index] = updated;
    // Preserve insertion order so recency ranking stays stable across updates.
    this.order.set(updated, this.order.get(existing) ?? this.seq++);
    this.flush();
    return updated;
  }

  /** Nudge a memory's importance up or down by `amount`, clamped to 0..1. */
  boost(id: string, amount: number): Memory | null {
    const memory = this.peek(id);
    if (!memory) return null;
    return this.update(id, { importance: memory.importance + amount });
  }

  /** Create a bidirectional link between two existing memories. */
  link(id: string, targetId: string): boolean {
    if (id === targetId) return false;
    const a = this.peek(id);
    const b = this.peek(targetId);
    if (!a || !b) return false;
    if (!a.links.includes(targetId)) a.links.push(targetId);
    if (!b.links.includes(id)) b.links.push(id);
    this.flush();
    return true;
  }

  /** Remove a bidirectional link between two memories. */
  unlink(id: string, targetId: string): boolean {
    const a = this.peek(id);
    const b = this.peek(targetId);
    if (!a || !b) return false;
    a.links = a.links.filter((x) => x !== targetId);
    b.links = b.links.filter((x) => x !== id);
    this.flush();
    return true;
  }

  /** Return the memories linked to the given memory. */
  related(id: string): Memory[] {
    const memory = this.peek(id);
    if (!memory) return [];
    return memory.links
      .map((linkedId) => this.peek(linkedId))
      .filter((m): m is Memory => m !== null);
  }

  /** Hard-delete a memory and clean up any links pointing at it. */
  forget(id: string): boolean {
    const index = this.memories.findIndex((m) => m.id === id);
    if (index === -1) return false;
    this.memories.splice(index, 1);
    for (const m of this.memories) {
      if (m.links.includes(id)) m.links = m.links.filter((x) => x !== id);
    }
    this.flush();
    return true;
  }

  /** Remove every expired memory. Returns the number deleted. */
  prune(): number {
    const now = Date.now();
    const expired = this.memories.filter((m) => this.isExpired(m, now));
    if (expired.length === 0) return 0;
    const expiredIds = new Set(expired.map((m) => m.id));
    this.memories = this.memories.filter((m) => !expiredIds.has(m.id));
    for (const m of this.memories) {
      m.links = m.links.filter((x) => !expiredIds.has(x));
    }
    this.flush();
    return expired.length;
  }

  /** Total number of stored memories (optionally scoped to one agent). */
  count(agent?: string): number {
    return agent
      ? this.memories.filter((m) => m.agent === agent).length
      : this.memories.length;
  }

  /** Tag → occurrence count, most frequent first. */
  tagCounts(agent?: string): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>();
    for (const m of this.memories) {
      if (agent && m.agent !== agent) continue;
      for (const tag of m.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /** Aggregate statistics about the store. */
  stats(agent?: string): Stats {
    const scoped = agent
      ? this.memories.filter((m) => m.agent === agent)
      : this.memories;
    const byType = emptyTypeCounts();
    const byAgent: Record<string, number> = {};
    let expired = 0;
    for (const m of scoped) {
      byType[m.type] += 1;
      byAgent[m.agent] = (byAgent[m.agent] ?? 0) + 1;
      if (this.isExpired(m)) expired += 1;
    }
    return {
      total: scoped.length,
      byType,
      byAgent,
      tags: this.tagCounts(agent),
      expired,
    };
  }

  /**
   * A condensed session-start snapshot: the last memory, the most important
   * memories, recent activity, type breakdown, and top tags. Designed to be
   * read once at the beginning of a session to restore context cheaply.
   */
  briefing(agent?: string, options: { topTags?: number; limit?: number } = {}): Briefing {
    const topTags = options.topTags ?? 5;
    const limit = options.limit ?? 5;
    const live = this.memories.filter(
      (m) => (!agent || m.agent === agent) && !this.isExpired(m),
    );
    const byType = emptyTypeCounts();
    for (const m of live) byType[m.type] += 1;

    return {
      agent: agent ?? null,
      total: live.length,
      byType,
      topTags: this.tagCounts(agent).slice(0, topTags),
      lastMemory: live.length ? [...live].sort(this.byRecency)[0] : null,
      importantMemories: [...live]
        .sort(this.byImportanceThenRecency)
        .slice(0, limit),
      recentMemories: [...live].sort(this.byRecency).slice(0, limit),
      staleCount: this.memories.filter((m) => this.isExpired(m)).length,
    };
  }

  /** Snapshot the full store for export/backup. */
  export(): StoreFile {
    return { version: 1, memories: this.memories.map((m) => ({ ...m })) };
  }

  /**
   * Import memories from another store snapshot.
   *  - append:  add all incoming memories with fresh ids
   *  - merge:   keep existing; add incoming whose id is not already present
   *  - replace: discard existing and use the incoming set
   * Returns the number of memories added.
   */
  import(data: StoreFile, strategy: ImportStrategy = "merge"): number {
    const incoming = (data.memories ?? []).map((m) => this.hydrate(m));

    if (strategy === "replace") {
      this.memories = incoming;
      for (const m of this.memories) this.order.set(m, this.seq++);
      this.flush();
      return incoming.length;
    }

    let added = 0;
    for (const m of incoming) {
      if (strategy === "merge" && this.memories.some((e) => e.id === m.id)) {
        continue;
      }
      const toAdd = strategy === "append" ? { ...m, id: randomUUID() } : m;
      this.memories.push(toAdd);
      this.order.set(toAdd, this.seq++);
      added += 1;
    }
    this.flush();
    return added;
  }

  /** Close the store. Present for API symmetry; the JSON store flushes eagerly. */
  close(): void {
    this.flush();
  }
}
