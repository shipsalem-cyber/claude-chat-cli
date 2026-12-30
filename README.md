# Claude Chat CLI — example LLM project

A small TypeScript chatbot for the terminal, built on the Claude API (`@anthropic-ai/sdk`).

## What it demonstrates

| Concept | Where |
|---|---|
| System prompt | `SYSTEM_PROMPT` in `src/chat.ts` |
| Multi-turn memory (resend the full history each turn) | `history` array |
| Streaming replies token by token | `client.beta.messages.stream(...)` + `stream.on("text")` |
| Prompt caching (repeat turns cost less) | `cache_control: { type: "ephemeral" }` |
| Effort control (speed vs. depth) | `output_config: { effort: "low" }` |
| Refusal handling + server-side fallback | `fallbacks: "default"` and the `stop_reason` checks |
| Typed error handling | `Anthropic.AuthenticationError`, `RateLimitError`, … |

## Setup

```bash
npm install
```

Authenticate in one of two ways:

```bash
ant auth login          # browser sign-in with a Claude Console account
```

Or put an API key in a local `.env` file, which `npm start` loads automatically (it is git-ignored):

```bash
cp .env.example .env    # then edit .env and paste your key
```

A key exported in your shell (`export ANTHROPIC_API_KEY=...`) takes priority over the one in `.env`.

## Run

```bash
npm start
```

In the chat, `/reset` clears the history and `/exit` quits (Ctrl+D also quits).
After each reply you'll see token usage, including how many input tokens came from the cache.

## MCP example

[src/mcp.ts](src/mcp.ts) connects Claude to a remote MCP server through the API's **MCP connector**
(beta `mcp-client-2025-11-20`). Anthropic's servers open the MCP connection and run the tools;
your code only lists the server in `mcp_servers` and enables it with an `mcp_toolset` entry.

```bash
npm run mcp -- "Give me an overview of the modelcontextprotocol/typescript-sdk repo"
```

By default it uses the public DeepWiki server (no sign-in needed). To use your own server, set these
in `.env`:

```
MCP_SERVER_URL=https://your-server.example.com/mcp
MCP_SERVER_NAME=my-server
MCP_AUTH_TOKEN=...        # only if the server needs an OAuth token
```

The server must be reachable from the internet over HTTP (Streamable HTTP or SSE).
A local stdio-only server won't work with the connector; see the next section for that.

## Local stdio MCP example

[src/mcp-stdio.ts](src/mcp-stdio.ts) uses an MCP server that runs **on your machine** and talks over
stdin/stdout. Here your code is the MCP client: it launches the server, lists its tools, converts them
with the SDK's `mcpTools()` helper and lets `toolRunner` handle the call-and-answer loop.

It comes with its own small server, [src/notes-server.ts](src/notes-server.ts), which saves notes to
`notes.json` (git-ignored) and offers `add_note`, `list_notes` and `search_notes`.

```bash
npm run mcp:stdio -- "Save a note: buy oat milk. Then list all my notes."
```

To use another stdio server, set its launch command in `.env`, for example the official filesystem server:

```
MCP_COMMAND=npx
MCP_ARGS=-y @modelcontextprotocol/server-filesystem /Users/you/Documents
```

The notes server works with other MCP clients too. In Claude Code, for example:

```bash
claude mcp add local-notes -- npx tsx /path/to/claude-chat-cli/src/notes-server.ts
```

| | Remote (`npm run mcp`) | Local stdio (`npm run mcp:stdio`) |
|---|---|---|
| Who connects to the server | Anthropic's API | your program |
| Server location | public HTTP URL | a process on your machine |
| Can use your local files | no | yes |
| Code you write | list the server in the request | launch it, list tools, run the loop (SDK helpers do most of it) |

## Google Sheets MCP example

[src/sheets-server.ts](src/sheets-server.ts) is a local stdio MCP server that gives Claude tools for
Google Sheets: `sheet_info`, `read_range`, `append_rows` and `update_range`. The same client
(`src/mcp-stdio.ts`) launches it.

```bash
npm run mcp:sheets -- "Summarize the Expenses tab and add a row: 2026-12-15, Coffee, 4.50"
```

### One-time Google setup

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project (or pick one)
   and enable the **Google Sheets API**.
2. Go to **IAM & Admin → Service accounts**, create a service account, then under **Keys** choose
   **Add key → Create new key → JSON**. Save the file in this folder as
   `google-service-account.json` (it is git-ignored).
3. Open the key file, copy the `client_email` value, and **share your Google Sheet with that email**
   (Editor for read/write, Viewer for read-only). The service account can only see sheets shared with it.
4. Add to `.env`:

   ```
   GOOGLE_APPLICATION_CREDENTIALS=./google-service-account.json
   GOOGLE_SHEET_ID=1AbC...        # from the sheet URL: docs.google.com/spreadsheets/d/<ID>/edit
   SHEETS_READ_ONLY=false         # true = only sheet_info and read_range
   ```

The server reads these from `.env` itself, so they must be in `.env`, not only exported in your
shell (the MCP client passes just a minimal set of environment variables to server processes).

To give Claude Code the same Sheets tools:

```bash
claude mcp add google-sheets -- npx tsx --env-file-if-exists=.env /path/to/claude-chat-cli/src/sheets-server.ts
```

Run that from the project folder, or use absolute paths in `.env`, since the paths are resolved from
the folder the server starts in.

## Orchestration example

[src/orchestrate.ts](src/orchestrate.ts) coordinates several Claude calls on one task, using the
**orchestrator-workers** pattern:

1. **Plan:** one call splits the task into 2 to 4 subtasks, returned as typed JSON (structured outputs)
2. **Work:** one call per subtask, all running in parallel
3. **Synthesize:** one call merges the findings into a single streamed answer

```bash
npm run orchestrate -- "Should a small bakery start selling online?"
```

If a worker fails, the others' results are still used and the answer says what is missing.
Each run makes 4 to 6 API calls, so it costs more than one chat message. Use this pattern when a task
splits into independent parts; for a simple question, a single call is cheaper and faster.

## Ideas to extend it

- Save and load `history` to a JSON file to keep conversations between runs
- Add tools (for example a calculator or weather lookup) with `client.beta.messages.toolRunner`
- Raise `effort` to `"high"` for harder questions
- Put a web UI on it (Express plus server-sent events)
