/**
 * Example: LLM orchestration with the orchestrator-workers pattern.
 *
 *                    ┌─> worker 1 ─┐
 *   task ─> planner ─┼─> worker 2 ─┼─> synthesizer ─> answer
 *                    └─> worker 3 ─┘
 *
 *   1. Plan        one call splits the task into subtasks, returned as typed JSON
 *   2. Work        one call per subtask, all running in parallel
 *   3. Synthesize  one call merges the results into a single streamed answer
 *
 * Claude decides *what* the subtasks are; this code decides *how* they run.
 * That keeps the number of calls predictable: at most MAX_SUBTASKS + 2.
 *
 * Run:
 *   npm run orchestrate -- "Should a small bakery start selling online?"
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

const MODEL = "claude-opus-5-5";
const MAX_SUBTASKS = 4;

const task = process.argv.slice(2).join(" ") || "Should a small bakery start selling online?";

const client = new Anthropic();

// Settings shared by all three steps.
const base = {
  model: MODEL,
  max_tokens: 16000,
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default" as const,
};

const Plan = z.object({
  subtasks: z.array(
    z.object({
      title: z.string().describe("A few words naming the subtask"),
      instructions: z.string().describe("Everything the worker needs to know to do it"),
    }),
  ),
});
type Subtask = z.infer<typeof Plan>["subtasks"][number];

/** Step 1: split the task. The schema guarantees JSON we can loop over. */
async function plan(): Promise<Subtask[]> {
  const message = await client.beta.messages.parse({
    ...base,
    system: `Split the user's task into 2 to ${MAX_SUBTASKS} subtasks for separate workers.
Workers run at the same time and can't see each other's work, so subtasks must not overlap or depend on one another.`,
    messages: [{ role: "user", content: task }],
    output_config: { effort: "medium", format: betaZodOutputFormat(Plan) },
  });
  const subtasks = message.parsed_output?.subtasks ?? [];
  if (subtasks.length === 0) throw new Error(`No plan was produced (${message.stop_reason}).`);
  return subtasks.slice(0, MAX_SUBTASKS);
}

/** Step 2: do one subtask. Each worker starts fresh and sees only its own part. */
async function work(subtask: Subtask): Promise<string> {
  const message = await client.beta.messages.create({
    ...base,
    system: "Complete the assigned subtask only. Reply with your findings in under 200 words.",
    messages: [
      { role: "user", content: `Overall task: ${task}\n\nYour subtask: ${subtask.title}\n${subtask.instructions}` },
    ],
    output_config: { effort: "low" },
  });
  if (message.stop_reason !== "end_turn") throw new Error(`Worker stopped early (${message.stop_reason}).`);
  console.log(`  done: ${subtask.title}`);
  return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/** Step 3: merge the workers' results into one answer, streamed as it's written. */
async function synthesize(results: string): Promise<void> {
  const stream = client.beta.messages.stream({
    ...base,
    system: `Answer the user's task using the workers' findings. Resolve contradictions and don't mention the workers.
If a part is marked FAILED, say what is missing. Use plain text, not Markdown.`,
    messages: [{ role: "user", content: `Task: ${task}\n\nFindings:\n\n${results}` }],
    output_config: { effort: "medium" },
  });
  stream.on("text", (delta) => process.stdout.write(delta));
  const message = await stream.finalMessage();
  if (message.stop_reason !== "end_turn") console.log(`\n[Answer stopped early: ${message.stop_reason}]`);
}

async function main(): Promise<void> {
  console.log(`Task: ${task}\n\n1. Planning...`);
  const subtasks = await plan();
  for (const s of subtasks) console.log(`  - ${s.title}`);

  console.log(`\n2. Running ${subtasks.length} workers in parallel...`);
  // allSettled, not all: one failed worker shouldn't throw away the others' results.
  const outcomes = await Promise.allSettled(subtasks.map(work));
  const failed = outcomes.filter((o) => o.status === "rejected");
  if (failed.length === outcomes.length) throw failed[0].reason;

  const results = outcomes.map((outcome, i) => {
    const { title } = subtasks[i];
    if (outcome.status === "fulfilled") return `## ${title}\n${outcome.value}`;
    console.log(`  failed: ${title} (${outcome.reason instanceof Error ? outcome.reason.message : outcome.reason})`);
    return `## ${title}\nFAILED`;
  });

  console.log("\n3. Combining the results...\n");
  await synthesize(results.join("\n\n"));
  console.log();
}

main().catch((err) => {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.CredentialsError) {
    console.error("Not authenticated: run `ant auth login` or set ANTHROPIC_API_KEY (e.g. in .env).");
  } else if (err instanceof Anthropic.APIError) {
    console.error(`API error ${err.status}: ${err.message}`);
  } else {
    console.error(err instanceof Error ? err.message : err);
  }
  process.exitCode = 1;
});
