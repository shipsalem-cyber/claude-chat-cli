/**
 * Example LLM project: a streaming terminal chatbot on the Claude API.
 *
 * Shows the core building blocks most LLM apps need:
 *   - a system prompt
 *   - multi-turn history (the API is stateless, so we resend it each turn)
 *   - streaming output token by token
 *   - prompt caching, so long conversations stay cheap
 *   - refusal fallback and typed error handling
 *
 * Run:  npm start
 * Commands inside the chat:  /reset  clears history,  /exit  quits.
 */
import Anthropic from "@anthropic-ai/sdk";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const MODEL = "claude-opus-5-5";

const SYSTEM_PROMPT = `You are a friendly, concise assistant running in a terminal.
Answer in plain text (no Markdown tables). Keep replies short unless the user asks for detail.`;

// Credentials come from the environment: ANTHROPIC_API_KEY, or an `ant auth login` profile.
const client = new Anthropic();

// Full conversation history. We append each assistant reply's *full* content
// (not just its text) so thinking blocks are passed back unchanged.
let history: Anthropic.Beta.BetaMessageParam[] = [];

async function sendTurn(userText: string): Promise<void> {
  history.push({ role: "user", content: userText });

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 64000,
    system: SYSTEM_PROMPT,
    messages: history,
    // Opus 5.5 always thinks; effort controls how much. "low" keeps chat snappy.
    output_config: { effort: "low" },
    // Cache the conversation prefix so each new turn only pays for new tokens.
    cache_control: { type: "ephemeral" },
    // If a safety classifier declines, let the API retry on a suitable fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  // `text` fires with each new chunk of the visible reply.
  stream.on("text", (delta) => output.write(delta));

  const message = await stream.finalMessage();
  output.write("\n");

  if (message.stop_reason === "refusal") {
    // Don't keep a refused turn in history; drop the user message too.
    history.pop();
    console.log("\n[Claude declined this request. Try rephrasing.]");
    return;
  }
  if (message.stop_reason === "max_tokens") {
    console.log("\n[Reply was cut off at max_tokens.]");
  }

  history.push({ role: "assistant", content: message.content });

  const u = message.usage;
  console.log(
    `\x1b[2m[tokens in: ${u.input_tokens}, cached: ${u.cache_read_input_tokens ?? 0}, out: ${u.output_tokens}]\x1b[0m`,
  );
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input, output });
  console.log(`Chatting with ${MODEL}. Type /reset to start over, /exit to quit.\n`);

  try {
    while (true) {
      let line: string;
      try {
        line = (await rl.question("you › ")).trim();
      } catch {
        break; // stdin closed (Ctrl+D or end of piped input)
      }
      if (!line) continue;
      if (line === "/exit") break;
      if (line === "/reset") {
        history = [];
        console.log("[history cleared]\n");
        continue;
      }

      output.write("claude › ");
      try {
        await sendTurn(line);
      } catch (err) {
        history.pop(); // remove the user turn that failed
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
          console.error("\n[Not authenticated: run `ant auth login` or set ANTHROPIC_API_KEY.]");
          break;
        } else if (err instanceof Anthropic.RateLimitError) {
          console.error("\n[Rate limited. Wait a moment and try again.]");
        } else if (err instanceof Anthropic.BadRequestError) {
          console.error(`\n[Bad request: ${err.message}]`);
        } else if (err instanceof Anthropic.APIError) {
          console.error(`\n[API error ${err.status}: ${err.message}]`);
        } else {
          throw err;
        }
      }
      console.log();
    }
  } finally {
    rl.close();
  }
}

main();
