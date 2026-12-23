/**
 * Example: connect Claude to a remote MCP server with the API's MCP connector.
 *
 * Anthropic's servers open the MCP connection, list the server's tools and run
 * them for Claude. Your code never has to speak MCP itself: you just name the
 * server in `mcp_servers` and enable its tools with an `mcp_toolset` entry.
 *
 * Default server: DeepWiki (public, no auth), which answers questions about
 * GitHub repositories. Point it at your own server with the env vars below.
 *
 * Run:
 *   npm run mcp -- "How does the anthropics/anthropic-sdk-typescript repo handle retries?"
 *
 * Optional env vars (can go in .env):
 *   MCP_SERVER_URL    remote MCP server URL (Streamable HTTP or SSE)
 *   MCP_SERVER_NAME   a short name for it
 *   MCP_AUTH_TOKEN    OAuth bearer token, if the server needs one
 */
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-5";
const SERVER_URL = process.env.MCP_SERVER_URL ?? "https://mcp.deepwiki.com/mcp";
const SERVER_NAME = process.env.MCP_SERVER_NAME ?? "deepwiki";
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN;

const question =
  process.argv.slice(2).join(" ") ||
  "Using DeepWiki, give me a short overview of the modelcontextprotocol/typescript-sdk repository.";

const client = new Anthropic();

async function main(): Promise<void> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: question }];
  console.log(`MCP server: ${SERVER_NAME} (${SERVER_URL})\n`);

  // A long server-side tool run can return stop_reason "pause_turn";
  // sending the conversation back lets Claude carry on where it stopped.
  for (let turn = 0; turn < 5; turn++) {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 64000,
      output_config: { effort: "medium" },
      betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
      fallbacks: "default",
      mcp_servers: [
        {
          type: "url",
          url: SERVER_URL,
          name: SERVER_NAME,
          ...(AUTH_TOKEN ? { authorization_token: AUTH_TOKEN } : {}),
        },
      ],
      // Every server in mcp_servers must be enabled by exactly one mcp_toolset.
      tools: [{ type: "mcp_toolset", mcp_server_name: SERVER_NAME }],
      messages,
    });

    stream.on("text", (delta) => process.stdout.write(delta));

    const message = await stream.finalMessage();

    // Show which MCP tools Claude called and whether they worked.
    for (const block of message.content) {
      if (block.type === "mcp_tool_use") {
        console.log(`\n\x1b[2m[called ${block.server_name}.${block.name} ${JSON.stringify(block.input)}]\x1b[0m`);
      } else if (block.type === "mcp_tool_result" && block.is_error) {
        console.log(`\n\x1b[2m[tool returned an error]\x1b[0m`);
      }
    }

    if (message.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: message.content });
      continue;
    }
    if (message.stop_reason === "refusal") {
      console.log("\n[Claude declined this request.]");
    }
    console.log(
      `\n\n\x1b[2m[tokens in: ${message.usage.input_tokens}, out: ${message.usage.output_tokens}]\x1b[0m`,
    );
    return;
  }
  console.log("\n[Stopped after 5 paused turns.]");
}

main().catch((err) => {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
    console.error("Not authenticated: run `ant auth login` or set ANTHROPIC_API_KEY (e.g. in .env).");
  } else if (err instanceof Anthropic.BadRequestError) {
    // Unreachable MCP servers and bad tokens usually surface here.
    console.error(`Bad request: ${err.message}`);
  } else if (err instanceof Anthropic.APIError) {
    console.error(`API error ${err.status}: ${err.message}`);
  } else {
    throw err;
  }
  process.exitCode = 1;
});
