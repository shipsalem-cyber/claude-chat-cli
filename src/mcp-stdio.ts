/**
 * Example: give Claude the tools of a LOCAL MCP server that talks over stdio.
 *
 * The remote example (src/mcp.ts) lets Anthropic's servers connect to the MCP
 * server. A stdio server only exists on your machine, so here *your code* is
 * the MCP client:
 *
 *   1. launch the server as a child process (StdioClientTransport)
 *   2. ask it for its tools (listTools)
 *   3. turn them into Claude tools with the SDK's mcpTools() helper
 *   4. let the SDK's tool runner loop: Claude asks for a tool, the runner
 *      calls it on the MCP server, sends back the result, until Claude is done
 *
 * Run:
 *   npm run mcp:stdio -- "Save a note: buy oat milk. Then list all my notes."
 *
 * To use a different stdio server, set MCP_COMMAND and MCP_ARGS in .env, e.g.
 *   MCP_COMMAND=npx
 *   MCP_ARGS=-y @modelcontextprotocol/server-filesystem /Users/you/Documents
 */
import Anthropic from "@anthropic-ai/sdk";
import { mcpTools, type MCPClientLike, type MCPCallToolResultLike } from "@anthropic-ai/sdk/helpers/beta/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const MODEL = "claude-opus-5-5";

// Default: the bundled notes server in src/notes-server.ts.
const command = process.env.MCP_COMMAND ?? "npx";
const args = process.env.MCP_ARGS?.split(" ").filter(Boolean) ?? ["tsx", "src/notes-server.ts"];

const question =
  process.argv.slice(2).join(" ") || "What notes do I have? If there are none, add one saying hello.";

async function main(): Promise<void> {
  // 1. Launch the server and connect to it over stdin/stdout.
  const transport = new StdioClientTransport({ command, args, stderr: "inherit" });
  const mcpClient = new Client({ name: "claude-chat-cli", version: "0.1.0" });
  await mcpClient.connect(transport);

  try {
    // 2. Discover its tools.
    const { tools } = await mcpClient.listTools();
    console.log(`Connected to stdio MCP server: ${command} ${args.join(" ")}`);
    console.log(`Tools: ${tools.map((t) => t.name).join(", ")}\n`);

    // The MCP SDK's callTool() type also allows a legacy `{ toolResult }` shape;
    // this adapter turns that into the normal `{ content }` shape mcpTools() expects.
    const toolCaller: MCPClientLike = {
      async callTool(params) {
        const result = await mcpClient.callTool(params);
        if (Array.isArray(result.content)) return result as MCPCallToolResultLike;
        return { content: [{ type: "text", text: JSON.stringify(result.toolResult) }] };
      },
    };

    // 3 + 4. Hand them to Claude; the tool runner handles the call/answer loop.
    const anthropic = new Anthropic();
    const runner = anthropic.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      tools: mcpTools(tools, toolCaller),
      messages: [{ role: "user", content: question }],
      max_iterations: 10, // safety cap on tool-call rounds
    });

    // Each iteration is one Claude reply; print what it says and which tools it calls.
    for await (const message of runner) {
      for (const block of message.content) {
        if (block.type === "text") {
          process.stdout.write(block.text);
        } else if (block.type === "tool_use") {
          console.log(`\x1b[2m[calling ${block.name} ${JSON.stringify(block.input)}]\x1b[0m`);
        }
      }
      if (message.stop_reason === "refusal") {
        console.log("\n[Claude declined this request.]");
        break;
      }
    }
    console.log();
  } finally {
    await mcpClient.close(); // also stops the server process
  }
}

main().catch((err) => {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
    console.error("Not authenticated: run `ant auth login` or set ANTHROPIC_API_KEY (e.g. in .env).");
  } else if (err instanceof Anthropic.APIError) {
    console.error(`API error ${err.status}: ${err.message}`);
  } else {
    console.error(err); // e.g. the MCP server failed to start
  }
  process.exitCode = 1;
});
