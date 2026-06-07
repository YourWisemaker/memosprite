/**
 * Core domain types for MemoSprite.
 *
 * A "memory" is a small, user- or agent-authored unit of durable context.
 * Memories are plain, inspectable records: you can read, edit, and delete them
 * at any time. The model never gets to silently rewrite them.
 */

/**
 * The kind of knowledge a memory holds (borrowed from cognitive memory models
 * and Reflect Memory):
 *  - semantic   → durable facts and preferences ("user prefers TypeScript")
 *  - episodic   → things that happened ("we shipped v0.1 on Friday")
 *  - procedural → how to do something ("deploy with `npm run release`")
 */
export type MemoryType = "semantic" | "episodic" | "procedural";

/** A single stored memory. */
export interface Memory {
  /** Stable unique identifier (UUID v4). */
  id: string;
  /** The agent / namespace this memory belongs to (e.g. "claude", "cursor", "default"). */
  agent: string;
  /** Short human-readable headline. Optional but recommended. */
  title: string | null;
  /** The memory body. This is what gets surfaced back to the agent. */
  content: string;
  /** What kind of knowledge this is. Defaults to "semantic". */
  type: MemoryType;
  /** Free-form tags used for filtering and grouping. */
  tags: string[];
  /**
   * Relative importance from 0 (trivia) to 1 (critical).
   * Used to rank results and to bias recall.
   */
  importance: number;
  /** Where this memory came from, e.g. "chat", "code-review", a URL. */
  source: string | null;
  /** Ids of other memories this one is linked to (bidirectional). */
  links: string[];
  /** ISO-8601 timestamp after which the memory is considered expired, or null. */
  expiresAt: string | null;
  /** How many times this memory has been explicitly recalled. */
  accessCount: number;
  /** ISO-8601 timestamp of the last explicit recall, or null. */
  lastAccessedAt: string | null;
  /** ISO-8601 creation timestamp. */
  createdAt: string;
  /** ISO-8601 last-update timestamp. */
  updatedAt: string;
}

/** Input accepted when creating a memory. */
export interface CreateMemoryInput {
  content: string;
  title?: string | null;
  type?: MemoryType;
  tags?: string[];
  importance?: number;
  source?: string | null;
  agent?: string;
  /** Seconds until the memory expires. Omit for a permanent memory. */
  ttlSeconds?: number;
  /** Skip the redaction of obvious secrets in `content`. Default false. */
  noRedact?: boolean;
  /** Store even if an identical memory already exists. Default false. */
  force?: boolean;
}

/** Result of a remember() call, including whether a duplicate was detected. */
export interface RememberResult {
  memory: Memory;
  /** True when an identical memory already existed and was returned as-is. */
  deduped: boolean;
  /** True when secrets were detected and redacted from the stored content. */
  redacted: boolean;
}

/** Input accepted when updating a memory. All fields optional (partial patch). */
export interface UpdateMemoryInput {
  title?: string | null;
  content?: string;
  type?: MemoryType;
  tags?: string[];
  importance?: number;
  source?: string | null;
}

/** Options for listing / recalling memories. */
export interface RecallOptions {
  /** Restrict to a single agent namespace. */
  agent?: string;
  /** Only return memories carrying at least one of these tags. */
  tags?: string[];
  /** Restrict to a single memory type. */
  type?: MemoryType;
  /** Free-text query matched against title + content (case-insensitive). */
  query?: string;
  /** Maximum number of memories to return. Defaults to 10. */
  limit?: number;
  /** Include expired memories in results. Default false. */
  includeExpired?: boolean;
}

/** A condensed, session-start snapshot of what is remembered. */
export interface Briefing {
  agent: string | null;
  total: number;
  byType: Record<MemoryType, number>;
  topTags: Array<{ tag: string; count: number }>;
  lastMemory: Memory | null;
  importantMemories: Memory[];
  recentMemories: Memory[];
  staleCount: number;
}

/** Aggregate statistics about the store. */
export interface Stats {
  total: number;
  byType: Record<MemoryType, number>;
  byAgent: Record<string, number>;
  tags: Array<{ tag: string; count: number }>;
  expired: number;
}
