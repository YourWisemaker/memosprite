import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { resolveDbPath } from "../config.js";
import { MemoryStore } from "../store.js";
import type { Briefing, Memory } from "../types.js";

/**
 * MemoSprite MCP server.
 *
 * Exposes the memory store to any MCP-compatible agent (Claude, Cursor,
 * Windsurf, Codex, ...). The agent decides when to store and recall context;
 * retrieval is by explicit tool call and reasoning, not hidden injection.
 */

const memoryType = z.enum(["semantic", "episodic", "procedural"]);

function formatMemory(m: Memory): string {
  const header = m.title ? `# ${m.title}` : `# (untitled)`;
  const meta = [
    `id: ${m.id}`,
    `agent: ${m.agent} · type: ${m.type} · importance: ${m.importance.toFixed(2)}`,
    `tags: ${m.tags.length ? m.tags.join(", ") : "—"}`,
    `source: ${m.source ?? "—"} · created: ${m.createdAt}`,
  ];
  if (m.links.length) meta.push(`links: ${m.links.join(", ")}`);
  if (m.expiresAt) meta.push(`expires: ${m.expiresAt}`);
  return [header, ...meta, "", m.content].join("\n");
}

function formatList(memories: Memory[]): string {
  if (memories.length === 0) return "No memories found.";
  return memories
    .map((m, i) => {
      const title = m.title ?? m.content.slice(0, 60).replace(/\s+/g, " ");
      const tags = m.tags.length ? ` [${m.tags.join(", ")}]` : "";
      return `${i + 1}. ${title}${tags}\n   id: ${m.id} · ${m.type} · ${m.createdAt}`;
    })
    .join("\n");
}

function formatBriefing(b: Briefing): string {
  const lines: string[] = [];
  lines.push(
    `Memory briefing${b.agent ? ` for agent "${b.agent}"` : ""}: ${b.total} memories ` +
      `(${b.byType.semantic} semantic, ${b.byType.episodic} episodic, ${b.byType.procedural} procedural).`,
  );
  if (b.staleCount) lines.push(`${b.staleCount} expired memory(ies) pending prune.`);
  if (b.topTags.length) {
    lines.push(
      `Top tags: ${b.topTags.map((t) => `${t.tag} (${t.count})`).join(", ")}.`,
    );
  }
  if (b.lastMemory) {
    lines.push("", "Most recent memory:", formatMemory(b.lastMemory));
  }
  if (b.importantMemories.length) {
    lines.push("", "Most important memories:", formatList(b.importantMemories));
  }
  return lines.join("\n");
}

export function createServer(store: MemoryStore): McpServer {
  const server = new McpServer(
    { name: "memosprite", version: "0.2.0" },
    {
      instructions:
        "MemoSprite gives you durable memory across sessions. At the start of a " +
        "session call `briefing` (or `recall_last`) to restore context. When you " +
        "learn a durable fact, preference, decision, or procedure, call `remember`. " +
        "Use `recall` to search before asking the user to repeat themselves.",
    },
  );

  server.tool(
    "remember",
    "Store a new memory so it can be recalled in a future session. Use this to " +
      "capture durable facts, user preferences, decisions, or procedures worth " +
      "remembering next time. Identical memories are de-duplicated automatically.",
    {
      content: z.string().min(1).describe("The memory body to store."),
      title: z.string().optional().describe("Optional short headline."),
      type: memoryType
        .optional()
        .describe(
          "Kind of knowledge: semantic (facts/prefs), episodic (events), or procedural (how-to). Default semantic.",
        ),
      tags: z
        .array(z.string())
        .optional()
        .describe("Tags for filtering, e.g. ['preference', 'project-x']."),
      importance: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe("0 (trivia) to 1 (critical). Default 0.5."),
      source: z
        .string()
        .optional()
        .describe("Where this came from, e.g. 'chat', a file path, or a URL."),
      agent: z
        .string()
        .optional()
        .describe("Namespace under an agent name. Default 'default'."),
      ttlSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Seconds until the memory expires. Omit for permanent."),
    },
    async (args) => {
      const { memory, deduped, redacted } = store.rememberDetailed(args);
      const notes = [
        deduped ? "(identical memory already existed — reused)" : `Stored memory ${memory.id}.`,
        redacted ? "Secrets were detected and redacted before storing." : "",
      ]
        .filter(Boolean)
        .join(" ");
      return {
        content: [{ type: "text", text: `${notes}\n\n${formatMemory(memory)}` }],
      };
    },
  );

  server.tool(
    "briefing",
    "Get a condensed session-start snapshot of memory: totals by type, top " +
      "tags, the most recent memory, and the most important memories. Call this " +
      "first to restore context cheaply.",
    {
      agent: z.string().optional().describe("Limit to this agent namespace."),
    },
    async (args) => {
      return {
        content: [{ type: "text", text: formatBriefing(store.briefing(args.agent)) }],
      };
    },
  );

  server.tool(
    "recall_last",
    "Recall the single most recent memory. Use to pick up where you left off.",
    { agent: z.string().optional().describe("Limit to this agent namespace.") },
    async (args) => {
      const memory = store.recallLast(args.agent);
      return {
        content: [
          { type: "text", text: memory ? formatMemory(memory) : "No memories stored yet." },
        ],
      };
    },
  );

  server.tool(
    "recall",
    "Search stored memories by free-text query, tags, and/or type. Returns the " +
      "most relevant memories ranked by importance and recency.",
    {
      query: z.string().optional().describe("Free-text query over title and content."),
      tags: z
        .array(z.string())
        .optional()
        .describe("Only memories carrying at least one of these tags."),
      type: memoryType.optional().describe("Restrict to one memory type."),
      agent: z.string().optional().describe("Limit to this agent namespace."),
      limit: z.number().int().positive().optional().describe("Max results. Default 10."),
    },
    async (args) => {
      const memories = store.recall(args);
      const body =
        memories.length === 0
          ? "No matching memories."
          : memories.map(formatMemory).join("\n\n---\n\n");
      return { content: [{ type: "text", text: body }] };
    },
  );

  server.tool(
    "get_memory",
    "Fetch a single memory by its id, including its linked memories.",
    { id: z.string().describe("The id of the memory to fetch.") },
    async (args) => {
      const memory = store.get(args.id);
      if (!memory) {
        return { content: [{ type: "text", text: `No memory found with id ${args.id}.` }] };
      }
      const related = store.related(args.id);
      const relatedText = related.length
        ? `\n\nLinked memories:\n${formatList(related)}`
        : "";
      return { content: [{ type: "text", text: `${formatMemory(memory)}${relatedText}` }] };
    },
  );

  server.tool(
    "list_memories",
    "List recent memories without a search query. Useful to browse what is stored.",
    {
      agent: z.string().optional().describe("Limit to this agent namespace."),
      limit: z.number().int().positive().optional().describe("Max results. Default 10."),
    },
    async (args) => {
      const memories = store.recall({ agent: args.agent, limit: args.limit });
      return { content: [{ type: "text", text: formatList(memories) }] };
    },
  );

  server.tool(
    "update_memory",
    "Update an existing memory by id. Only provided fields are changed.",
    {
      id: z.string().describe("The id of the memory to update."),
      title: z.string().nullable().optional(),
      content: z.string().optional(),
      type: memoryType.optional(),
      tags: z.array(z.string()).optional(),
      importance: z.number().min(0).max(1).optional(),
      source: z.string().nullable().optional(),
    },
    async (args) => {
      const { id, ...patch } = args;
      const updated = store.update(id, patch);
      return {
        content: [
          {
            type: "text",
            text: updated ? `Updated.\n\n${formatMemory(updated)}` : `No memory found with id ${id}.`,
          },
        ],
      };
    },
  );

  server.tool(
    "link_memories",
    "Create a bidirectional link between two memories so related context can be " +
      "retrieved together.",
    {
      id: z.string().describe("First memory id."),
      targetId: z.string().describe("Second memory id."),
    },
    async (args) => {
      const ok = store.link(args.id, args.targetId);
      return {
        content: [
          {
            type: "text",
            text: ok
              ? `Linked ${args.id} ↔ ${args.targetId}.`
              : "Could not link (check both ids exist and differ).",
          },
        ],
      };
    },
  );

  server.tool(
    "forget",
    "Permanently delete a memory by id. This cannot be undone.",
    { id: z.string().describe("The id of the memory to delete.") },
    async (args) => {
      const removed = store.forget(args.id);
      return {
        content: [
          {
            type: "text",
            text: removed ? `Forgot memory ${args.id}.` : `No memory found with id ${args.id}.`,
          },
        ],
      };
    },
  );

  server.tool(
    "memory_stats",
    "Summarise the store: totals by type and agent, plus tag frequencies. " +
      "Useful for understanding what is remembered.",
    { agent: z.string().optional().describe("Limit to this agent namespace.") },
    async (args) => {
      const s = store.stats(args.agent);
      const tags = s.tags.slice(0, 15).map((t) => `${t.tag} (${t.count})`).join(", ") || "—";
      const agents = Object.entries(s.byAgent)
        .map(([a, n]) => `${a} (${n})`)
        .join(", ") || "—";
      const text = [
        `Total: ${s.total} (expired: ${s.expired})`,
        `By type: semantic ${s.byType.semantic}, episodic ${s.byType.episodic}, procedural ${s.byType.procedural}`,
        `By agent: ${agents}`,
        `Tags: ${tags}`,
      ].join("\n");
      return { content: [{ type: "text", text }] };
    },
  );

  return server;
}

async function main(): Promise<void> {
  const store = new MemoryStore(resolveDbPath());
  const server = createServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Stderr is safe: stdout is reserved for the MCP protocol stream.
  process.stderr.write("memosprite MCP server running on stdio\n");
}

// Run only when invoked directly (not when imported by tests).
const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`memosprite MCP server failed: ${String(err)}\n`);
    process.exit(1);
  });
}
