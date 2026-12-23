/**
 * A local MCP server (stdio) that gives Claude tools for Google Sheets.
 *
 * Tools:
 *   sheet_info     spreadsheet title and its tabs (names and sizes)
 *   read_range     read cells, e.g. "Sheet1!A1:D20"
 *   append_rows    add rows after the last row of a table
 *   update_range   overwrite cells in a range
 * The two write tools are left out when SHEETS_READ_ONLY=true.
 *
 * Settings (put them in .env):
 *   GOOGLE_APPLICATION_CREDENTIALS  path to a service-account key JSON file
 *   GOOGLE_SHEET_ID                 default spreadsheet ID (the long part of the sheet's URL)
 *   SHEETS_READ_ONLY                "true" to offer only the read tools
 *
 * Launched by src/mcp-stdio.ts via `npm run mcp:sheets`, or by any MCP client
 * with:  npx tsx --env-file-if-exists=.env src/sheets-server.ts
 *
 * stdout carries the MCP protocol: log with console.error only.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { auth, sheets as sheetsApi } from "@googleapis/sheets";
import { z } from "zod";

const DEFAULT_SHEET_ID = process.env.GOOGLE_SHEET_ID;
const READ_ONLY = process.env.SHEETS_READ_ONLY === "true";

// GoogleAuth reads GOOGLE_APPLICATION_CREDENTIALS (or gcloud's application-default login).
const googleAuth = new auth.GoogleAuth({
  scopes: [
    READ_ONLY
      ? "https://www.googleapis.com/auth/spreadsheets.readonly"
      : "https://www.googleapis.com/auth/spreadsheets",
  ],
});
const sheets = sheetsApi({ version: "v4", auth: googleAuth });

// ---- helpers --------------------------------------------------------------

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function sheetId(given?: string): string {
  const id = given ?? DEFAULT_SHEET_ID;
  if (!id) throw new Error("No spreadsheet_id given and GOOGLE_SHEET_ID is not set.");
  return id;
}

/** Run a tool body; turn any thrown error into an MCP error result Claude can read. */
async function safely(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[sheets-server]", msg);
    return fail(`Google Sheets error: ${msg}`);
  }
}

/** Render rows as a simple tab-separated table with row numbers. */
function formatRows(rows: unknown[][] | null | undefined, startRow: number): string {
  if (!rows || rows.length === 0) return "(empty range)";
  return rows.map((r, i) => `${startRow + i}\t${r.join("\t")}`).join("\n");
}

const spreadsheetIdArg = z
  .string()
  .optional()
  .describe("Spreadsheet ID. Leave out to use the default sheet.");
const cellValues = z
  .array(z.array(z.union([z.string(), z.number(), z.boolean()])))
  .min(1)
  .describe('Rows of cell values, e.g. [["Name","Qty"],["Apples",3]]');

// ---- server and tools -----------------------------------------------------

const server = new McpServer({ name: "google-sheets", version: "0.1.0" });

server.registerTool(
  "sheet_info",
  {
    description: "Get a spreadsheet's title and its tabs with their row and column counts. Call this first to learn tab names.",
    inputSchema: { spreadsheet_id: spreadsheetIdArg },
  },
  ({ spreadsheet_id }) =>
    safely(async () => {
      const { data } = await sheets.spreadsheets.get({
        spreadsheetId: sheetId(spreadsheet_id),
        fields: "properties.title,sheets.properties(title,gridProperties)",
      });
      const tabs = (data.sheets ?? []).map((s) => {
        const p = s.properties;
        return `- ${p?.title} (${p?.gridProperties?.rowCount} rows x ${p?.gridProperties?.columnCount} cols)`;
      });
      return ok(`Title: ${data.properties?.title}\nTabs:\n${tabs.join("\n")}`);
    }),
);

server.registerTool(
  "read_range",
  {
    description: 'Read cell values in A1 notation, e.g. "Sheet1!A1:E50" or just "Sheet1" for the whole tab. Output starts each line with its row number.',
    inputSchema: {
      range: z.string().describe('A1 range, e.g. "Sheet1!A1:E50"'),
      spreadsheet_id: spreadsheetIdArg,
    },
  },
  ({ range, spreadsheet_id }) =>
    safely(async () => {
      const { data } = await sheets.spreadsheets.values.get({
        spreadsheetId: sheetId(spreadsheet_id),
        range,
      });
      // data.range is the resolved range, e.g. "Sheet1!A3:E10"; get its first row number.
      const startRow = Number(/!?[A-Z]*(\d+)/.exec(data.range?.split("!").pop() ?? "")?.[1] ?? 1);
      return ok(`${data.range}\n${formatRows(data.values, startRow)}`);
    }),
);

if (!READ_ONLY) {
  server.registerTool(
    "append_rows",
    {
      description: 'Append rows after the last row of the table in a range, e.g. range "Sheet1!A:E".',
      inputSchema: {
        range: z.string().describe('Table range, e.g. "Sheet1!A:E"'),
        values: cellValues,
        spreadsheet_id: spreadsheetIdArg,
      },
    },
    ({ range, values, spreadsheet_id }) =>
      safely(async () => {
        const { data } = await sheets.spreadsheets.values.append({
          spreadsheetId: sheetId(spreadsheet_id),
          range,
          valueInputOption: "USER_ENTERED", // "=SUM(A1:A3)" becomes a formula, "3" a number
          insertDataOption: "INSERT_ROWS",
          requestBody: { values },
        });
        return ok(`Appended ${data.updates?.updatedRows ?? 0} row(s) at ${data.updates?.updatedRange}.`);
      }),
  );

  server.registerTool(
    "update_range",
    {
      description: "Overwrite the cells in a range with new values. Read the range first so you don't erase data by mistake.",
      inputSchema: {
        range: z.string().describe('Top-left cell or full range, e.g. "Sheet1!B2" or "Sheet1!B2:C4"'),
        values: cellValues,
        spreadsheet_id: spreadsheetIdArg,
      },
    },
    ({ range, values, spreadsheet_id }) =>
      safely(async () => {
        const { data } = await sheets.spreadsheets.values.update({
          spreadsheetId: sheetId(spreadsheet_id),
          range,
          valueInputOption: "USER_ENTERED",
          requestBody: { values },
        });
        return ok(`Updated ${data.updatedCells ?? 0} cell(s) in ${data.updatedRange}.`);
      }),
  );
}

await server.connect(new StdioServerTransport());
console.error(
  `google-sheets MCP server running on stdio (${READ_ONLY ? "read-only" : "read/write"}, default sheet: ${DEFAULT_SHEET_ID ?? "none"})`,
);
