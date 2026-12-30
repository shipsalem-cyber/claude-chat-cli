# CLAUDE.md

Example LLM project: small TypeScript command-line scripts that show how to use the Claude API,
alone and with MCP servers. Keep the code short and readable; it is meant to be learned from.

## Commands

```bash
npm install
npm run typecheck                  # the only automated check; run it after every change
npm start                          # interactive chat
npm run mcp -- "question"          # remote MCP server through the API's MCP connector
npm run mcp:stdio -- "question"    # local stdio MCP server (notes by default)
npm run mcp:sheets -- "question"   # local Google Sheets MCP server
npm run orchestrate -- "task"      # planner, parallel workers, synthesizer (4 to 6 API calls)
```

There are no tests or linter. The chat, `mcp*` and `orchestrate` commands call the Claude API, which costs money.
`mcp:sheets` can also change a real spreadsheet unless `SHEETS_READ_ONLY=true`.

## Layout

- `src/chat.ts`: streaming chat with history, prompt caching and refusal fallback
- `src/mcp.ts`: remote MCP; Anthropic's servers connect to the MCP server
- `src/mcp-stdio.ts`: local MCP client; launches `MCP_COMMAND` + `MCP_ARGS` and runs the tool loop
- `src/notes-server.ts`: stdio MCP server that stores notes in `notes.json`
- `src/sheets-server.ts`: stdio MCP server for Google Sheets
- `src/orchestrate.ts`: orchestrator-workers pattern with structured outputs

## Things to know

- **MCP servers must never write to stdout.** It carries the protocol, so log with `console.error`.
- **Server processes don't inherit your environment.** The stdio client passes only a few basic
  variables, so a server that needs settings must load `.env` itself (see the `mcp:sheets` script).
- **`MCP_ARGS` is split on spaces**, so arguments containing spaces don't work.
- **Keep full assistant content in history.** Append `message.content`, not just its text; thinking
  blocks must go back to the API unchanged.
- **Claude Opus 5.5 rejects** `temperature`, `budget_tokens`, disabled thinking and forced
  `tool_choice`. Use `output_config.effort` to control depth.
- The model ID is a `MODEL` constant in each of `chat.ts`, `mcp.ts`, `mcp-stdio.ts`
  and `orchestrate.ts`; change all four.
- The project uses ES modules (`"type": "module"`), so `__dirname` is not available.

## Secrets

Never commit or print `.env` or `google-service-account.json`. Both are git-ignored. When adding a
setting, put a placeholder in `.env.example` and describe it in `README.md`.
