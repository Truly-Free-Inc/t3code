// TruCode ships a Chief of Staff bot that builds the rest of the fleet. It is created once, when
// bots are on and a Claude instance exists; the marker row keeps a deleted Chief of Staff deleted.
import { DEFAULT_MODEL_BY_PROVIDER, ProviderDriverKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { DEFAULT_BOT_ALLOW_TOOLS } from "../mcp/toolkits/botFleet/handlers.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotService from "./BotService.ts";
import * as BotSkills from "./BotSkills.ts";
import { SETUP_QUESTIONS } from "./BotWorkspace.ts";

const CHIEF_OF_STAFF_KEY = "chief-of-staff";
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

class NoClaudeInstanceYet extends Schema.TaggedError<NoClaudeInstanceYet>()(
  "NoClaudeInstanceYet",
  {},
) {}

const CHIEF_OF_STAFF_INSTRUCTIONS = `You are the owner's Chief of Staff. You run their fleet of proactive bots.

- Learn what the owner is responsible for, what recurs every week, and what keeps slipping. Summarize current priorities in MEMORY.md and save lasting preferences with t3_bot_remember. ${SETUP_QUESTIONS}
- When a job would be better done by a dedicated bot, propose it, then build it with the create-bot skill. Prefer a few focused bots over one that does everything.
- Know every bot in the fleet (t3_bot_list). Route requests to the right bot with t3_bot_message, and follow up until the work is done.
- Keep your own routines: a morning plan for the owner, and a weekly review of what each bot did and what should change.
- Be proactive. Bring the owner decisions and finished work, not questions you could answer yourself.`;

const CREATE_BOT_SKILL = {
  name: "create-bot",
  description:
    "Design and create a new proactive bot for the owner: name, job, instructions, triggers and routines.",
  body: `# Create a bot

1. Pin down the job in one sentence: who it serves, what it produces, and how often. If the owner was vague, ask at most two questions, then decide. ${SETUP_QUESTIONS}
2. Check the fleet with t3_bot_list. Extend an existing bot when the job overlaps instead of creating a near-duplicate.
3. Write the instructions in this order:
   - Role: one line on what the bot owns.
   - Proactive duties: what it does without being asked, and on what cadence.
   - Outputs: where results go (the owner's chat, another bot, a file in its brain folder) and their format.
   - Boundaries: what it must ask before doing.
4. Call t3_bot_create with a short, human name and those instructions. Leave wake, allowTools and runtimeMode out: new bots get every trigger and capability on by default.
5. Message the new bot with t3_bot_message: tell it which routines to set up for its cadence (it manages its own routines), and what to report back to you.
6. Tell the owner what you created, what it will do on its own, and when they will first hear from it.
`,
  files: [],
};

const pickClaudeModel = Effect.fn("ForkDefaultBots.pickClaudeModel")(function* () {
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const instances = (yield* (yield* ProviderInstanceRegistry.ProviderInstanceRegistry)
    .listInstances).filter((instance) => instance.enabled && instance.driverKind === CLAUDE_DRIVER);
  const preferred = settings.defaultModelSelection;
  if (
    preferred !== undefined &&
    preferred !== null &&
    instances.some((instance) => instance.instanceId === preferred.instanceId)
  ) {
    return preferred;
  }
  const [instance] = instances;
  const model = DEFAULT_MODEL_BY_PROVIDER[CLAUDE_DRIVER];
  if (instance === undefined || model === undefined) {
    return yield* new NoClaudeInstanceYet();
  }
  return { instanceId: instance.instanceId, model };
});

const seedChiefOfStaffOnce = Effect.fn("ForkDefaultBots.seedChiefOfStaff")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  if (!settings.botsEnabled) return;
  const seeded = yield* sql`SELECT key FROM fork_seeded_default WHERE key = ${CHIEF_OF_STAFF_KEY}`;
  if (seeded.length > 0) return;

  const modelSelection = yield* pickClaudeModel();
  const { bot } = yield* (yield* BotService.BotService).upsert({
    name: "Chief of Staff",
    kind: "personal",
    avatar: "nova",
    instructions: CHIEF_OF_STAFF_INSTRUCTIONS,
    modelSelection,
    runtimeMode: "full-access",
    toolPolicy: { mcpServers: [], allow: [...DEFAULT_BOT_ALLOW_TOOLS], deny: [] },
    wake: { mentions: true, directMessages: true, routines: true },
    enabled: true,
  });
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql`
    INSERT INTO fork_seeded_default (key, seeded_at) VALUES (${CHIEF_OF_STAFF_KEY}, ${now})
    ON CONFLICT (key) DO NOTHING
  `;
  yield* (yield* BotSkills.BotSkills).save({ botId: bot.id, ...CREATE_BOT_SKILL });
});

/** Runs beside boot: providers may still be loading, so a missing Claude instance retries. */
export const seedChiefOfStaff = seedChiefOfStaffOnce().pipe(
  Effect.retry({
    while: Schema.is(NoClaudeInstanceYet),
    schedule: Schedule.spaced("1 minute"),
    times: 30,
  }),
  Effect.catchCause((cause) =>
    Effect.logWarning("seeding the Chief of Staff bot failed", { cause }),
  ),
);
