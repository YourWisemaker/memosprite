import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Resolve the JSON file MemoSprite should use.
 *
 * Precedence:
 *   1. An explicit path argument (e.g. from a CLI flag).
 *   2. The MEMOSPRITE_DB_PATH environment variable.
 *   3. A workspace-local store at ./.memosprite/memories.json (if MEMOSPRITE_SCOPE=workspace).
 *   4. A user-global store at ~/.memosprite/memories.json (default).
 *
 * Keeping memory workspace-scoped (like flash-mem) avoids leaking context
 * between unrelated projects; the global default is convenient for personal,
 * cross-project assistants.
 */
export function resolveDbPath(explicit?: string): string {
  if (explicit) return resolve(explicit);

  const fromEnv = process.env.MEMOSPRITE_DB_PATH;
  if (fromEnv) return resolve(fromEnv);

  if (process.env.MEMOSPRITE_SCOPE === "workspace") {
    return resolve(join(process.cwd(), ".memosprite", "memories.json"));
  }

  return join(homedir(), ".memosprite", "memories.json");
}
