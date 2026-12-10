import { type BotId, CommandId, ProjectId } from "@t3tools/contracts";
import { foldLatinDiacritics } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";

export class BotWorkspaceError extends Schema.TaggedError<BotWorkspaceError>()(
  "BotWorkspaceError",
  {
    folder: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to prepare the bot's brain folder.";
  }
}

/** Where every bot's brain folder lives, one directory per bot. */
export const botsFolderRoot = (baseDir: string, path: Path.Path) => path.resolve(baseDir, "bots");

/** A bot's brain is a direct child of the bots root; anything else is a folder the person chose. */
export const isBrainPath = (candidate: string, baseDir: string, path: Path.Path) =>
  path.dirname(path.resolve(candidate)) === botsFolderRoot(baseDir, path);

const slug = (name: string) =>
  foldLatinDiacritics(name)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 40)
    .replace(/-+$/, "");

const brainFolderName = (botId: BotId, name: string) =>
  [
    slug(name),
    botId
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(-8),
  ]
    .filter(Boolean)
    .join("-");

const BRAIN_SEED: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
  [
    ["BRAIN.md"],
    [
      "# Brain",
      "",
      "This folder is your own workspace, not a code repository. It persists between conversations.",
      "",
      "- `MEMORY.md`: durable facts, your owner's preferences, and standing learnings. Read it when prior context matters; keep it short and link to `notes/` for detail.",
      "- `notes/`: working notes, research, and drafts.",
      "- `journal/`: dated logs (`YYYY-MM-DD.md`) of what happened and what you'd do differently.",
      "",
      "Never write secrets, tokens, or credentials into brain files.",
      "",
    ].join("\n"),
  ],
  [
    ["MEMORY.md"],
    "# Memory\n\n## Owner & preferences\n\n## Key facts & context\n\n## Standing learnings\n",
  ],
  [
    ["notes", "README.md"],
    "# Notes\n\nWorking notes, research, scratchpads, and drafts.\nOne file per topic; promote anything durable to `MEMORY.md`.\n",
  ],
  [
    ["journal", "README.md"],
    "# Journal\n\nOne dated file per day: `YYYY-MM-DD.md`.\nLog what happened, what worked, and what to improve next time.\n",
  ],
];

export class BotWorkspace extends Context.Service<
  BotWorkspace,
  {
    readonly botsRoot: string;
    readonly ensureBotsProject: Effect.Effect<{ readonly projectId: ProjectId }, BotWorkspaceError>;
    /** Creates the bot's brain folder and seeds missing files; existing files are never touched. */
    readonly ensureBrainFolder: (input: {
      readonly botId: BotId;
      readonly name: string;
      readonly existingPath?: string;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly brainPath: string },
      BotWorkspaceError
    >;
  }
>()("t3/bots/BotWorkspace") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  // Unlike scratch, dev worktrees keep baseDir inside the checkout and bots must still work there.
  const botsRoot = botsFolderRoot(config.baseDir, path);

  const makeFolder = (folder: string) =>
    fileSystem
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError((cause) => new BotWorkspaceError({ folder, cause })));

  const ensureBotsProject: BotWorkspace["Service"]["ensureBotsProject"] = Effect.gen(function* () {
    yield* makeFolder(botsRoot);
    const fail = (cause: unknown) => new BotWorkspaceError({ folder: botsRoot, cause });
    const id = yield* random.uuidV4().pipe(Effect.mapError(fail));
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`bots-project:${id}`),
        projectId: ProjectId.make(id),
        title: "Bots",
        workspaceRoot: botsRoot,
      })
      .pipe(
        // bootstrap reads before locking; racing creates return the winner in a conflict.
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId },
              created: false,
            }),
        }),
        Effect.mapError(fail),
      );
    if (bootstrapped.created) {
      // Set once at create, so a person's own icon choice is never overwritten.
      yield* projects
        .update({
          commandId: CommandId.make(`bots-project-icon:${id}`),
          projectId: bootstrapped.project.id,
          projectIcon: { kind: "lucide", name: "bot", color: "gray" },
        })
        .pipe(Effect.mapError(fail));
    }
    return { projectId: bootstrapped.project.id };
  });

  const seedFile = (file: string, contents: string) =>
    fileSystem.exists(file).pipe(
      Effect.flatMap((exists) =>
        exists ? Effect.void : fileSystem.writeFileString(file, contents),
      ),
      Effect.mapError((cause) => new BotWorkspaceError({ folder: file, cause })),
    );

  const ensureBrainFolder: BotWorkspace["Service"]["ensureBrainFolder"] = Effect.fn(
    "BotWorkspace.ensureBrainFolder",
  )(function* (input) {
    const { projectId } = yield* ensureBotsProject;
    // A rename keeps the folder it already has, so its notes stay where the bot left them.
    const brainPath =
      input.existingPath !== undefined && isBrainPath(input.existingPath, config.baseDir, path)
        ? path.resolve(input.existingPath)
        : path.join(botsRoot, brainFolderName(input.botId, input.name));
    yield* makeFolder(path.join(brainPath, "notes"));
    yield* makeFolder(path.join(brainPath, "journal"));
    yield* Effect.forEach(
      BRAIN_SEED,
      ([segments, contents]) => seedFile(path.join(brainPath, ...segments), contents),
      { discard: true },
    );
    return { projectId, brainPath };
  });

  return BotWorkspace.of({ botsRoot, ensureBotsProject, ensureBrainFolder });
});

export const layer = Layer.effect(BotWorkspace, make);
