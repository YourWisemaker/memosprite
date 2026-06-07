/**
 * MemoSprite — a local-first memory layer for AI agents.
 *
 * Public programmatic API. Import this to embed MemoSprite directly in your
 * own agent/runtime instead of going through the MCP server or CLI.
 *
 * @example
 * ```ts
 * import { MemoryStore, resolveDbPath } from "memosprite";
 *
 * const store = new MemoryStore(resolveDbPath());
 * store.remember({ content: "User prefers TypeScript over Python", tags: ["preference"] });
 * const last = store.recallLast();
 * ```
 */
export { MemoryStore } from "./store.js";
export type { ImportStrategy } from "./store.js";
export { resolveDbPath } from "./config.js";
export { redactSecrets } from "./redact.js";
export type {
  Memory,
  MemoryType,
  CreateMemoryInput,
  RememberResult,
  UpdateMemoryInput,
  RecallOptions,
  Briefing,
  Stats,
} from "./types.js";
