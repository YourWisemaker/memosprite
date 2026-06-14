# 🧚 MemoSprite

**Give your AI agent a memory it actually keeps.**

MemoSprite is a local-first memory layer for AI agents. It lets an agent
**remember its last memory** and recall earlier context across sessions, so it
can pick up exactly where it left off instead of starting from zero every time.

It plugs into any MCP-compatible agent (Claude, Cursor, Windsurf, Codex, …) and
ships with a CLI so you can read, edit, and delete what your agent remembers.

```text
Session 1:  "I prefer TypeScript and tabs over spaces."   →  remembered
Session 2:  agent calls recall_last  →  "User prefers TypeScript and tabs."
            …and writes code your way on the first try.
```

---

## Why MemoSprite?

Most agent memory is opaque: embeddings in a vector store you can't read, or
context silently injected into the prompt. MemoSprite takes the simple path,
borrowing the best ideas from tools like Acontext, Reflect Memory, flash-mem,
and Memora:

- **Local-first & inspectable** — memories live in a single JSON file you can
  open, diff in git, back up, or move between machines. No server, no vendor.
- **Last-memory recall & session briefing** — a dedicated `recall_last` plus a
  `briefing` that gives a condensed snapshot (totals, top tags, recent and
  important memories) so an agent can resume instantly.
- **Explicit, not magic** — the agent stores and recalls by calling tools and
  reasoning, not through hidden top-k search. You stay in control.
- **You can always edit it** — every memory is readable, updatable, and
  deletable from the CLI. Delete means delete.
- **Tag + text + type + importance ranking** — cheap, deterministic retrieval
  with no embeddings or API keys required.
- **Typed memory** — classify knowledge as `semantic` (facts/preferences),
  `episodic` (events), or `procedural` (how-to).
- **Linked memories** — connect related memories with bidirectional links and
  pull a memory together with everything it relates to.
- **Automatic de-duplication** — storing an identical memory reuses the
  existing one instead of piling up copies.
- **Secret redaction** — obvious credentials (API keys, tokens, private keys)
  are stripped before anything is written to disk.
- **Expiry & pruning** — give a memory a TTL and let `prune` clean up.
- **Per-agent namespaces** — keep Claude's, Cursor's, and your own memories
  separate, or share them.
- **Export / import** — back up or move memory between stores with
  append / merge / replace strategies.

## How it works

```text
        store                                   recall
  ┌──────────────┐                        ┌──────────────────┐
  │  agent calls │   remember(content)    │  agent calls     │
  │  "remember"  │ ─────────────────────► │  recall_last /   │
  └──────────────┘                        │  recall(query)   │
          │                               └──────────────────┘
          ▼                                        ▲
   ┌─────────────────────────────────────────────────────┐
   │   MemoryStore  →  ~/.memosprite/memories.json (JSON)  │
   └─────────────────────────────────────────────────────┘
```

A **memory** is a small record: `content`, optional `title`, a `type`
(semantic / episodic / procedural), `tags`, `importance` (0–1), a `source`,
links to related memories, an optional expiry, an `agent` namespace, access
stats, and timestamps. Retrieval ranks by importance then recency.

## Install

```bash
npm install -g memosprite
```

Or run from source:

```bash
git clone <your-fork-url> memosprite
cd memosprite
npm install
npm run build
npm link        # makes the `memosprite` command available
```

Requires Node.js >= 20. There are no native dependencies to compile.

## Use it with your agent (MCP)

MCP is the primary integration path. Point your agent at the MemoSprite server
and it gets a focused set of memory tools (`remember`, `recall_last`,
`briefing`, `recall`, and more).

**Claude Desktop** — `~/Library/Application Support/Claude/claude_desktop_config.json`
(macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "memosprite": {
      "command": "memosprite",
      "args": ["mcp"]
    }
  }
}
```

**Cursor** — `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "memosprite": {
      "command": "memosprite",
      "args": ["mcp"],
      "env": { "MEMOSPRITE_SCOPE": "workspace" }
    }
  }
}
```

Setting `MEMOSPRITE_SCOPE=workspace` keeps memory in `./.memosprite/memories.json`
so each project has its own store (handy for project-specific context). Omit it
to use the shared, cross-project store at `~/.memosprite/memories.json`.

When MemoSprite creates its store directory it drops a `.gitignore` (ignoring the
whole directory) so a workspace-scoped memory file is never accidentally committed
to the host project's repo. Existing directories are left untouched.

### A good system-prompt habit

Add something like this to your agent's instructions so it uses the memory:

> At the start of a session, call `briefing` (or `recall_last`) to restore
> context, and `recall` for anything relevant. When you learn a durable fact,
> preference, decision, or procedure, call `remember` to save it for next time.

### MCP tools

| Tool | What it does |
|------|--------------|
| `remember` | Store a memory (`content`, `title?`, `type?`, `tags?`, `importance?`, `source?`, `agent?`, `ttlSeconds?`). De-dupes and redacts secrets automatically. |
| `briefing` | Condensed session-start snapshot: totals by type, top tags, last memory, and most important memories. |
| `recall_last` | Return the single most recent memory. The "pick up where I left off" tool. |
| `recall` | Search memories by `query`, `tags`, and/or `type`, ranked by importance + recency. |
| `get_memory` | Fetch one memory by `id`, including its linked memories. |
| `list_memories` | Browse recent memories without a query. |
| `update_memory` | Patch an existing memory by `id`. |
| `link_memories` | Bidirectionally link two memories. |
| `forget` | Permanently delete a memory by `id`. |
| `memory_stats` | Totals by type and agent, plus tag frequencies. |

## Use it from the CLI

The CLI keeps the store transparent — you can see and curate exactly what your
agent remembers.

```bash
# Store a memory (auto-dedupes; redacts secrets)
memosprite remember "User prefers dark mode" --tags ui,preference --importance 0.8
memosprite remember "Deploy with npm run release" --type procedural --tags deploy

# Session-start snapshot, then the most recent memory
memosprite briefing
memosprite last

# Search
memosprite recall "deadline" --limit 5
memosprite recall --tags work --type semantic

# Browse and inspect
memosprite list
memosprite show <id>
memosprite related <id>
memosprite stats
memosprite tags

# Link related memories
memosprite link <id-a> <id-b>
memosprite unlink <id-a> <id-b>

# Curate
memosprite boost <id> 0.2
memosprite forget <id>
memosprite prune                 # remove expired memories
memosprite count

# Back up / move
memosprite export > backup.json
memosprite import backup.json --strategy merge
```

Add `--json` to any command for machine-readable output, and `--db <path>` to
target a specific store file.

## Use it as a library

```ts
import { MemoryStore, resolveDbPath } from "memosprite";

const store = new MemoryStore(resolveDbPath());

store.remember({
  content: "Migration deadline is Q4 2026",
  type: "episodic",
  tags: ["work", "deadline"],
  importance: 0.9,
  source: "standup",
});

const last = store.recallLast();          // most recent memory
const hits = store.recall({ query: "deadline", tags: ["work"], limit: 5 });
const brief = store.briefing();           // session-start snapshot
```

## Configuration

| Variable | Description |
|----------|-------------|
| `MEMOSPRITE_DB_PATH` | Absolute path to the JSON store file. |
| `MEMOSPRITE_SCOPE` | Set to `workspace` to store at `./.memosprite/memories.json`. |

Resolution order: `--db` flag → `MEMOSPRITE_DB_PATH` → workspace (if scoped) →
`~/.memosprite/memories.json`.

## Development

```bash
npm install
npm run dev -- last     # run the CLI via tsx without building
npm run mcp             # run the MCP server via tsx
npm test                # run the test suite (vitest)
npm run typecheck       # type-check without emitting
npm run build           # compile to dist/
```

## Design notes

- **No embeddings.** Retrieval is keyword + tag + type + recency. It's
  deterministic, fast, and needs no API key. Semantic search is a possible
  future add-on.
- **Atomic writes.** Each mutation is flushed to a temp file and renamed, so a
  crash mid-write can't corrupt the store.
- **One-directional trust.** The agent proposes memories; you can audit, edit,
  or delete any of them at any time.
- **Secrets stay out.** A conservative redactor strips high-confidence
  credential patterns before writing, so a synced/committed store doesn't leak
  keys. Use `--no-redact` to opt out.

## Roadmap

- Optional embeddings / semantic search backend
- Memory review prompts and consolidation suggestions
- Document/fragment storage and structured types (TODO, issue)
- Team / shared memory pools and per-vendor visibility

## License

MIT
