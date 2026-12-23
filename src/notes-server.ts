/**
 * A tiny local MCP server that talks over stdio.
 *
 * It keeps notes in ./notes.json on your machine and exposes three tools:
 * add_note, list_notes and search_notes. Because it runs as a local process,
 * it can touch your files, which a remote MCP server can't.
 *
 * You don't normally start it yourself: src/mcp-stdio.ts launches it as a
 * child process. Any other MCP client (Claude Code, Claude Desktop, ...) can
 * launch it too, with the command:  npx tsx src/notes-server.ts
 *
 * Rule for stdio servers: stdout carries the protocol, so never console.log.
 * Use console.error for logs.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readFile, writeFile } from "node:fs/promises";

const NOTES_FILE = process.env.NOTES_FILE ?? "notes.json";

type Note = { id: number; text: string; created: string };

async function loadNotes(): Promise<Note[]> {
  try {
    return JSON.parse(await readFile(NOTES_FILE, "utf8")) as Note[];
  } catch {
    return []; // no file yet
  }
}

async function saveNotes(notes: Note[]): Promise<void> {
  await writeFile(NOTES_FILE, JSON.stringify(notes, null, 2));
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });

const server = new McpServer({ name: "local-notes", version: "0.1.0" });

server.registerTool(
  "add_note",
  {
    description: "Save a short note to the user's local notes file.",
    inputSchema: { text: z.string().min(1).describe("The note to save") },
  },
  async ({ text: noteText }) => {
    const notes = await loadNotes();
    const note: Note = {
      id: (notes.at(-1)?.id ?? 0) + 1,
      text: noteText,
      created: new Date().toISOString(),
    };
    notes.push(note);
    await saveNotes(notes);
    return text(`Saved note #${note.id}.`);
  },
);

server.registerTool(
  "list_notes",
  { description: "List every saved note, oldest first." },
  async () => {
    const notes = await loadNotes();
    if (notes.length === 0) return text("No notes yet.");
    return text(notes.map((n) => `#${n.id} (${n.created.slice(0, 10)}): ${n.text}`).join("\n"));
  },
);

server.registerTool(
  "search_notes",
  {
    description: "Find saved notes containing a word or phrase (case-insensitive).",
    inputSchema: { query: z.string().min(1).describe("Word or phrase to look for") },
  },
  async ({ query }) => {
    const q = query.toLowerCase();
    const hits = (await loadNotes()).filter((n) => n.text.toLowerCase().includes(q));
    if (hits.length === 0) return text(`No notes match "${query}".`);
    return text(hits.map((n) => `#${n.id}: ${n.text}`).join("\n"));
  },
);

await server.connect(new StdioServerTransport());
console.error(`local-notes MCP server running on stdio (file: ${NOTES_FILE})`);
