#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolveDbPath } from "./config.js";
import { MemoryStore } from "./store.js";
import type { Briefing, Memory, MemoryType, Stats } from "./types.js";

/**
 * MemoSprite CLI.
 *
 * Two roles:
 *   - `memosprite mcp` launches the MCP server (the path agents use).
 *   - The other commands let humans inspect and manage memory directly,
 *     which keeps the store transparent and debuggable.
 */

const HELP = `memosprite — a local-first memory layer for AI agents

Usage:
  memosprite <command> [options]

Reading:
  briefing               Condensed session-start snapshot of memory
  last                   Show the most recent memory
  recall <query>         Search memories by text/tags/type
  list                   List recent memories
  show <id>              Show one memory (with its links)
  related <id>           Show memories linked to <id>
  stats                  Totals by type/agent and tag frequencies
  tags                   List tags with counts
  count                  How many memories are stored

Writing:
  remember <content>     Store a new memory
  update <id>            Update a memory (use write options below)
  boost <id> <amount>    Adjust a memory's importance by amount (e.g. 0.2 / -0.1)
  link <id> <id>         Link two memories bidirectionally
  unlink <id> <id>       Remove a link between two memories
  forget <id>            Delete a memory
  prune                  Delete all expired memories

Data:
  export                 Print the whole store as JSON
  import <file>          Import memories from a JSON file (--strategy)
  mcp                    Run the MCP server (stdio) for agent integration
  help                   Show this help

Write options (remember/update):
  --title <text>         Title
  --type <t>             semantic | episodic | procedural (default semantic)
  --tags <a,b,c>         Comma-separated tags
  --importance <0..1>    Importance
  --source <text>        Where the memory came from
  --ttl <seconds>        Expire after N seconds (remember only)
  --force                Store even if an identical memory exists (remember only)
  --no-redact            Do not redact detected secrets (remember only)

Filter/output options:
  --agent <name>         Scope to an agent namespace
  --tags <a,b,c>         Filter by tags (recall)
  --type <t>             Filter by type (recall)
  --limit <n>            Max results (recall/list)
  --strategy <s>         append | merge | replace (import; default merge)
  --db <path>            Use a specific store file
  --json                 Output raw JSON

Environment:
  MEMOSPRITE_DB_PATH     Path to the store file
  MEMOSPRITE_SCOPE       Set to "workspace" for ./.memosprite/memories.json

Examples:
  memosprite remember "User prefers dark mode" --tags ui,preference --type semantic
  memosprite briefing
  memosprite recall "deadline" --limit 5
  memosprite link <id1> <id2>
  memosprite mcp
`;

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  // Flags that never take a value (so the next token stays positional).
  const booleanFlags = new Set(["force", "no-redact", "json", "help"]);

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (booleanFlags.has(key) || next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(token);
    }
  }

  return { command, positional, flags };
}

function getString(flags: ParsedArgs["flags"], key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function parseTags(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function parseType(value: string | undefined): MemoryType | undefined {
  if (value === "semantic" || value === "episodic" || value === "procedural") {
    return value;
  }
  return undefined;
}

function printMemory(m: Memory): void {
  console.log(`\n${m.title ?? "(untitled)"}`);
  console.log(`  id:         ${m.id}`);
  console.log(`  agent:      ${m.agent}`);
  console.log(`  type:       ${m.type}`);
  console.log(`  importance: ${m.importance.toFixed(2)}`);
  console.log(`  tags:       ${m.tags.length ? m.tags.join(", ") : "—"}`);
  console.log(`  source:     ${m.source ?? "—"}`);
  if (m.links.length) console.log(`  links:      ${m.links.join(", ")}`);
  if (m.expiresAt) console.log(`  expires:    ${m.expiresAt}`);
  console.log(`  accessed:   ${m.accessCount}× (last ${m.lastAccessedAt ?? "never"})`);
  console.log(`  created:    ${m.createdAt}`);
  console.log("");
  console.log(m.content.replace(/^/gm, "  "));
  console.log("");
}

function printList(memories: Memory[]): void {
  if (memories.length === 0) {
    console.log("No memories found.");
    return;
  }
  for (const m of memories) {
    const title = m.title ?? m.content.slice(0, 60).replace(/\s+/g, " ");
    const tags = m.tags.length ? ` [${m.tags.join(", ")}]` : "";
    console.log(`• ${title}${tags}`);
    console.log(`  ${m.id} · ${m.type} · ${m.createdAt}`);
  }
}

function printBriefing(b: Briefing): void {
  const scope = b.agent ? ` for "${b.agent}"` : "";
  console.log(`\nMemory briefing${scope}`);
  console.log(
    `  ${b.total} memories — semantic ${b.byType.semantic}, ` +
      `episodic ${b.byType.episodic}, procedural ${b.byType.procedural}`,
  );
  if (b.staleCount) console.log(`  ${b.staleCount} expired (run \`memosprite prune\`)`);
  if (b.topTags.length) {
    console.log(`  top tags: ${b.topTags.map((t) => `${t.tag} (${t.count})`).join(", ")}`);
  }
  if (b.lastMemory) {
    console.log("\n  Most recent:");
    console.log(`  • ${b.lastMemory.title ?? b.lastMemory.content.slice(0, 60)}`);
    console.log(`    ${b.lastMemory.id}`);
  }
  if (b.importantMemories.length) {
    console.log("\n  Most important:");
    for (const m of b.importantMemories) {
      console.log(`  • [${m.importance.toFixed(2)}] ${m.title ?? m.content.slice(0, 60)}`);
    }
  }
  console.log("");
}

function printStats(s: Stats): void {
  console.log(`\nTotal: ${s.total} (expired: ${s.expired})`);
  console.log(
    `By type: semantic ${s.byType.semantic}, episodic ${s.byType.episodic}, procedural ${s.byType.procedural}`,
  );
  console.log("By agent:");
  for (const [agent, n] of Object.entries(s.byAgent)) console.log(`  ${agent}: ${n}`);
  console.log("Tags:");
  for (const { tag, count } of s.tags.slice(0, 20)) console.log(`  ${tag}: ${count}`);
  console.log("");
}

async function runMcp(): Promise<void> {
  // Lazily imported so plain CLI usage doesn't pull in the MCP SDK.
  const { createServer } = await import("./mcp/server.js");
  const { StdioServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/stdio.js"
  );
  const store = new MemoryStore(resolveDbPath());
  const server = createServer(store);
  await server.connect(new StdioServerTransport());
  process.stderr.write("memosprite MCP server running on stdio\n");
}

function fail(message: string): void {
  console.error(`Error: ${message}`);
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || flags.help) {
    console.log(HELP);
    return;
  }

  if (command === "mcp") {
    await runMcp();
    return;
  }

  const store = new MemoryStore(resolveDbPath(getString(flags, "db")));
  const asJson = flags.json === true;
  const agent = getString(flags, "agent");

  const writeOpts = () => ({
    title: getString(flags, "title"),
    type: parseType(getString(flags, "type")),
    tags: parseTags(getString(flags, "tags")),
    importance: flags.importance ? Number(getString(flags, "importance")) : undefined,
    source: getString(flags, "source"),
  });

  try {
    switch (command) {
      case "remember": {
        const content = positional.join(" ").trim();
        if (!content) return fail("provide the memory content to remember.");
        const opts = writeOpts();
        const { memory, deduped, redacted } = store.rememberDetailed({
          content,
          title: opts.title ?? null,
          type: opts.type,
          tags: opts.tags,
          importance: opts.importance,
          source: opts.source ?? null,
          agent,
          ttlSeconds: flags.ttl ? Number(getString(flags, "ttl")) : undefined,
          force: flags.force === true,
          noRedact: flags["no-redact"] === true,
        });
        if (asJson) {
          console.log(JSON.stringify({ memory, deduped, redacted }, null, 2));
        } else {
          if (deduped) console.log("(identical memory already existed — reused)");
          if (redacted) console.log("Secrets detected and redacted before storing.");
          printMemory(memory);
        }
        break;
      }

      case "update": {
        const id = positional[0];
        if (!id) return fail("provide a memory id.");
        const opts = writeOpts();
        const updated = store.update(id, {
          title: flags.title !== undefined ? opts.title ?? null : undefined,
          content: positional.slice(1).join(" ").trim() || undefined,
          type: opts.type,
          tags: opts.tags,
          importance: opts.importance,
          source: flags.source !== undefined ? opts.source ?? null : undefined,
        });
        if (!updated) return fail(`no memory found with id ${id}.`);
        if (asJson) console.log(JSON.stringify(updated, null, 2));
        else printMemory(updated);
        break;
      }

      case "boost": {
        const id = positional[0];
        const amount = Number(positional[1]);
        if (!id || Number.isNaN(amount)) return fail("usage: boost <id> <amount>");
        const updated = store.boost(id, amount);
        if (!updated) return fail(`no memory found with id ${id}.`);
        if (asJson) console.log(JSON.stringify(updated, null, 2));
        else printMemory(updated);
        break;
      }

      case "briefing": {
        const b = store.briefing(agent);
        if (asJson) console.log(JSON.stringify(b, null, 2));
        else printBriefing(b);
        break;
      }

      case "last": {
        const memory = store.recallLast(agent);
        if (asJson) console.log(JSON.stringify(memory, null, 2));
        else if (memory) printMemory(memory);
        else console.log("No memories stored yet.");
        break;
      }

      case "recall": {
        const memories = store.recall({
          query: positional.join(" ").trim() || undefined,
          tags: parseTags(getString(flags, "tags")),
          type: parseType(getString(flags, "type")),
          agent,
          limit: flags.limit ? Number(getString(flags, "limit")) : undefined,
        });
        if (asJson) console.log(JSON.stringify(memories, null, 2));
        else memories.forEach(printMemory);
        break;
      }

      case "list": {
        const memories = store.recall({
          agent,
          limit: flags.limit ? Number(getString(flags, "limit")) : undefined,
        });
        if (asJson) console.log(JSON.stringify(memories, null, 2));
        else printList(memories);
        break;
      }

      case "show": {
        const id = positional[0];
        if (!id) return fail("provide a memory id.");
        const memory = store.get(id);
        if (!memory) return fail(`no memory found with id ${id}.`);
        if (asJson) console.log(JSON.stringify(memory, null, 2));
        else printMemory(memory);
        break;
      }

      case "related": {
        const id = positional[0];
        if (!id) return fail("provide a memory id.");
        const memories = store.related(id);
        if (asJson) console.log(JSON.stringify(memories, null, 2));
        else printList(memories);
        break;
      }

      case "link": {
        const [a, b] = positional;
        if (!a || !b) return fail("usage: link <id> <id>");
        console.log(
          store.link(a, b)
            ? `Linked ${a} ↔ ${b}.`
            : "Could not link (check both ids exist and differ).",
        );
        break;
      }

      case "unlink": {
        const [a, b] = positional;
        if (!a || !b) return fail("usage: unlink <id> <id>");
        console.log(store.unlink(a, b) ? `Unlinked ${a} and ${b}.` : "No such link.");
        break;
      }

      case "forget": {
        const id = positional[0];
        if (!id) return fail("provide a memory id.");
        console.log(
          store.forget(id) ? `Forgot memory ${id}.` : `No memory found with id ${id}.`,
        );
        break;
      }

      case "prune": {
        const n = store.prune();
        console.log(`Pruned ${n} expired memory(ies).`);
        break;
      }

      case "stats": {
        const s = store.stats(agent);
        if (asJson) console.log(JSON.stringify(s, null, 2));
        else printStats(s);
        break;
      }

      case "tags": {
        const tags = store.tagCounts(agent);
        if (asJson) console.log(JSON.stringify(tags, null, 2));
        else if (tags.length === 0) console.log("No tags yet.");
        else tags.forEach((t) => console.log(`${t.tag}: ${t.count}`));
        break;
      }

      case "count": {
        console.log(String(store.count(agent)));
        break;
      }

      case "export": {
        console.log(JSON.stringify(store.export(), null, 2));
        break;
      }

      case "import": {
        const file = positional[0];
        if (!file) return fail("provide a JSON file to import.");
        const strategy = (getString(flags, "strategy") ?? "merge") as
          | "append"
          | "merge"
          | "replace";
        const data = JSON.parse(readFileSync(file, "utf8"));
        const added = store.import(data, strategy);
        console.log(`Imported ${added} memory(ies) using "${strategy}" strategy.`);
        break;
      }

      default:
        console.error(`Unknown command: ${command}\n`);
        console.log(HELP);
        process.exitCode = 1;
    }
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error(`memosprite: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
