import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { Command, Flag } from "effect/cli";

import {
  planRoutineImport,
  summarizeRoutineImportPlan,
} from "../bots/routineImport/routineImportPlan.ts";
import { expandHomePath } from "../os-jank.ts";

const importPlanCommand = Command.make("import-plan", {
  inventory: Flag.String("inventory").pipe(
    Flag.withDescription("The routine inventory CSV from the other platform."),
    Flag.optional,
  ),
  selfExports: Flag.String("export").pipe(
    Flag.withDescription("A bot's self-export JSON. Repeat for each bot."),
    Flag.atLeast(0),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Print the whole plan as JSON."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Dry-run a routine import from a Grok Bot export: counts what would be created, skipped and held, by reason. Changes nothing; apply from Comms → Bots.",
  ),
  Command.withHandler(
    Effect.fnUntraced(function* ({ inventory, selfExports, json }) {
      const fs = yield* FileSystem.FileSystem;
      const read = (path: string) =>
        expandHomePath(path).pipe(Effect.flatMap((expanded) => fs.readFileString(expanded)));
      const inventoryCsv = Option.isSome(inventory) ? yield* read(inventory.value) : undefined;
      const exports = yield* Effect.forEach(selfExports, read);
      const plan = planRoutineImport(
        { ...(inventoryCsv === undefined ? {} : { inventoryCsv }), selfExports: exports },
        { mappings: [], knownBotIds: new Set(), existingTaskIds: new Set() },
      );
      yield* Console.log(JSON.stringify(json ? plan : summarizeRoutineImportPlan(plan), null, 2));
    }),
  ),
);

export const botsCommand = Command.make("bots").pipe(
  Command.withDescription("Bot administration."),
  Command.withSubcommands([importPlanCommand]),
);
