import {
  OrchestratorMcpFailure,
  StudioAppId,
  StudioPackFormat,
  StudioSaveToOutcome,
  StudioTabStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Why a Studio tool call did not run; the message says what to do next. */
export class StudioToolError extends Schema.TaggedError<StudioToolError>()("StudioToolError", {
  reason: Schema.Literals([
    "studio-off",
    "unavailable",
    "no-host",
    "not-open",
    "unsupported",
    "timeout",
    "busy",
    "disconnected",
    "app-error",
    "wrong-app",
    "invalid-input",
    "too-large",
    "installing",
  ]),
  message: Schema.String,
}) {}

const StudioToolFailure = Schema.Union([StudioToolError, OrchestratorMcpFailure]);

const dependencies = [McpInvocationContext.McpInvocationContext];
// Writes act as the calling thread, which checks it is still live.
const writeDependencies = [...dependencies, ThreadManagementService.ThreadManagementService];

const Truncated = Schema.Boolean.annotate({
  description: "True when the result was cut to fit; `next` says how to see the rest.",
});
const Next = Schema.optional(
  Schema.String.annotate({ description: "What to call next, when there is a useful next step." }),
);

const StudioOpenAppInput = Schema.Struct({
  appId: Schema.optional(
    StudioAppId.annotate({
      description:
        "photocraft (photos, raster art), vectorcraft (vector art, SVG), figcraft (interface mockups), filmcraft (video), soundcraft (audio). Defaults to the app that opens `path`.",
    }),
  ),
  path: Schema.optional(
    Schema.String.annotate({
      description:
        "A file to open, relative to the thread's workspace root, e.g. assets/logo.svg. Omit to show the app as it is: its current document, or a new one if none is open.",
    }),
  ),
  import: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "true to add the file at `path`, the chat `attachment` or the instrument `pack` to the document already open (e.g. a sample into a SoundCraft session) instead of replacing it. Only for file types the app imports (SoundCraft: audio and MIDI), and only into this thread's tab already showing that app.",
    }),
  ),
  attachment: Schema.optional(
    Schema.String.annotate({
      description:
        'With `import`, in place of `path`: a file attached in this thread\'s chat, named as its `[Attached file "…"]` line shows it (e.g. song.wav), or by its id.',
    }),
  ),
  pack: Schema.optional(
    Schema.String.annotate({
      description:
        "With `import`, in place of `path`: an instrument pack id from studio_list_packs, added to the open SoundCraft session. The server downloads a pack once; a large one takes minutes, and the call says when to retry.",
    }),
  ),
});

const StudioOpenAppResult = Schema.Struct({
  tab: StudioTabStatus.annotate({ description: "The Studio tab the app opened in." }),
  imported: Schema.optional(
    Schema.String.annotate({
      description: "With `import`: the file, attachment or pack asset added to the open document.",
    }),
  ),
  next: Next,
});

const StudioOpenAppTool = Tool.make("studio_open_app", {
  description:
    "Open an app in this thread's Studio tab, optionally on a workspace file, for design work the user watches live: images, vector art, interface mockups, video or audio. Not for UI built in code, or assets edited as code or text: that is ordinary file editing. Studio opens in this thread's own tab, never another thread's, and works while the user views another thread. A path, or a different app, replaces the tab's document; its unsaved changes (`dirty` in studio_get_status) are lost unless saved first. With `import`, a file, chat attachment or instrument pack is added to the open document instead. The app's Save writes to the file it opened; Save As, exports or a save under another name create a new file beside it. Returns the tab's status: app, document, and whether it can open and save files (`files`) and take commands (`api`).",
  parameters: StudioOpenAppInput,
  success: StudioOpenAppResult,
  failure: StudioToolFailure,
  dependencies: writeDependencies,
})
  .annotate(Tool.Title, "Open Studio app")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

const StudioGetStatusInput = Schema.Struct({
  appId: Schema.optional(
    StudioAppId.annotate({ description: "Only tabs showing this app. Defaults to all." }),
  ),
});

const StudioGetStatusResult = Schema.Struct({
  tabs: Schema.Array(StudioTabStatus).annotate({
    description: "This thread's Studio tabs, and tabs other threads share with it.",
  }),
  truncated: Truncated,
  next: Next,
});

const StudioGetStatusTool = Tool.make("studio_get_status", {
  description:
    "Read this thread's Studio tabs, and those shared with it: app, document path, unsaved changes (`dirty`), and whether the app can open and save files (`files`) and take commands (`api`). Reads the last reported state, so it is fast and changes nothing. Call it when a Studio call fails.",
  parameters: StudioGetStatusInput,
  success: StudioGetStatusResult,
  failure: StudioToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Get Studio status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

const StudioListPacksInput = Schema.Struct({
  kind: Schema.optional(
    Schema.String.annotate({
      description: "Only packs of this kind, e.g. gm, piano, orchestral, drums, synth.",
    }),
  ),
  format: Schema.optional(
    StudioPackFormat.annotate({
      description: "sf2: one SoundFont (soundfont.load). sfz: a zip of SFZ instruments (sfz.load).",
    }),
  ),
  query: Schema.optional(
    Schema.String.annotate({
      description: "Case-insensitive text to find in a pack's id or name, e.g. piano, strings.",
    }),
  ),
});

export const StudioPackSummary = Schema.Struct({
  id: Schema.String.annotate({ description: "Pass to studio_open_app as `pack`." }),
  name: Schema.String,
  format: StudioPackFormat,
  kind: Schema.String,
  sizeMiB: Schema.Number,
  licence: Schema.String,
  installed: Schema.Boolean.annotate({
    description: "Downloaded to this server, so an import starts at once.",
  }),
  downloadedMiB: Schema.optional(
    Schema.Number.annotate({ description: "While it downloads: how much has arrived." }),
  ),
  sfzPaths: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description: "sfz: the instruments in the zip, each an `instrument` for sfz.load.",
    }),
  ),
});
export type StudioPackSummary = typeof StudioPackSummary.Type;

const StudioListPacksResult = Schema.Struct({
  packs: Schema.Array(StudioPackSummary),
  truncated: Truncated,
  next: Next,
});

const StudioListPacksTool = Tool.make("studio_list_packs", {
  description:
    "List free instrument packs for SoundCraft: SoundFonts (sf2) and SFZ instruments, with each pack's kind, size, licence and whether this server has downloaded it. Changes nothing. Add one to the open session with studio_open_app's `pack`.",
  parameters: StudioListPacksInput,
  success: StudioListPacksResult,
  failure: StudioToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "List Studio instrument packs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

export const STUDIO_COMMANDS_DEFAULT_LIMIT = 40;
const STUDIO_COMMANDS_MAX_LIMIT = 100;

const ExpectedApp = (description: string) => Schema.optional(StudioAppId.annotate({ description }));

const StudioListCommandsInput = Schema.Struct({
  appId: ExpectedApp(
    "The app you expect open. If another app is open, the call fails instead of listing its commands.",
  ),
  query: Schema.optional(
    Schema.String.annotate({
      description:
        "Case-insensitive text to find in a command's id, label or menu path, e.g. rectangle, export, layer. Omit to list from the start.",
    }),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: STUDIO_COMMANDS_MAX_LIMIT })).annotate(
      {
        description: `Most commands to return, 1-${STUDIO_COMMANDS_MAX_LIMIT}. Default ${STUDIO_COMMANDS_DEFAULT_LIMIT}.`,
      },
    ),
  ),
});

export const StudioCommandSummary = Schema.Struct({
  id: Schema.String.annotate({ description: "Pass to studio_run_command as `command`." }),
  label: Schema.optional(Schema.String),
  menu: Schema.optional(Schema.String.annotate({ description: "Menu path, e.g. Edit > Paste." })),
  params: Schema.optional(
    Schema.String.annotate({ description: "The command's parameters, as the app describes them." }),
  ),
  enabled: Schema.optional(Schema.Boolean),
});
export type StudioCommandSummary = typeof StudioCommandSummary.Type;

const StudioListCommandsResult = Schema.Struct({
  matched: Schema.Int.annotate({ description: "How many commands matched `query`." }),
  commands: Schema.Array(StudioCommandSummary),
  truncated: Truncated,
  next: Next,
});

const StudioListCommandsTool = Tool.make("studio_list_commands", {
  description:
    "Find commands of the app in this thread's Studio tab whose id, label or menu path contains `query`. Apps have hundreds of commands, so search with a word for the action, e.g. ellipse, crop, fade. Returns each command's id, label, menu path, parameter hint and whether it is enabled now. Run one with studio_run_command.",
  parameters: StudioListCommandsInput,
  success: StudioListCommandsResult,
  failure: StudioToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Find Studio commands")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

const StudioScreenshotMetadata = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  width: Schema.Number,
  height: Schema.Number,
});

export const STUDIO_BATCH_MAX = 200;
export const STUDIO_RESULT_PAGE_DEFAULT = 50;
const STUDIO_RESULT_PAGE_MAX = 500;

const CommandParams = Schema.Record(Schema.String, Schema.Unknown);

const StudioRunCommandInput = Schema.Struct({
  command: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "A command id from studio_list_commands, e.g. shape.rectangle.",
    }),
  ),
  params: Schema.optional(
    CommandParams.annotate({
      description:
        'The command\'s parameters as a JSON object, per its `params` hint, e.g. {"x": 10, "y": 10}.',
    }),
  ),
  commands: Schema.optional(
    Schema.Array(
      Schema.Struct({
        command: Schema.String.check(Schema.isMinLength(1)).annotate({
          description: "A command id.",
        }),
        params: Schema.optional(CommandParams.annotate({ description: "Its parameters." })),
      }),
    )
      .check(Schema.isMaxLength(STUDIO_BATCH_MAX))
      .annotate({
        description: `Instead of command and params: up to ${STUDIO_BATCH_MAX} commands run in order, stopping at the first failure, e.g. [{"command": "track.add"}, {"command": "clip.add", "params": {"trackId": "$0.id"}}]. A string param "$<index>.<path>" becomes that value from an earlier item's result; such strings are always read this way.`,
      }),
  ),
  appId: ExpectedApp(
    "The app you expect open. If another app is open, nothing runs and the call fails.",
  ),
  look: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "True to also return a screenshot of the app after the command, or after a batch's last item. Default false.",
    }),
  ),
  audio: Schema.optional(
    Schema.Boolean.annotate({
      description: "True to attach audio a command returns. Default false.",
    }),
  ),
  saveTo: Schema.optional(
    Schema.String.annotate({
      description:
        "A path relative to the thread's workspace root, e.g. assets/logo.svg. After the command (a batch's last item) runs, writes the file it returns (dataBase64, as exports return) there, once the user confirms.",
    }),
  ),
  resultPath: Schema.optional(
    Schema.String.annotate({
      description:
        "One command only: a dot path into its result to return instead of all of it, e.g. plugins or clip.notes.0.",
    }),
  ),
  offset: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "When the result, or the value at resultPath, is a list: the first item to return, from 0. Each page runs the command again, so page only commands that read.",
    }),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: STUDIO_RESULT_PAGE_MAX })).annotate({
      description: `When paging a list: most items to return, 1-${STUDIO_RESULT_PAGE_MAX}. Default ${STUDIO_RESULT_PAGE_DEFAULT}.`,
    }),
  ),
});

const studioRunCommandFields = {
  result: Schema.optional(
    Schema.Unknown.annotate({
      description: "What the app returned. When `truncated`, the start of its JSON text.",
    }),
  ),
  saveTo: Schema.optional(
    StudioSaveToOutcome.annotate({
      description:
        "With `saveTo`: saved, declined by the user, no-data (the command returned no file) or failed.",
    }),
  ),
  completed: Schema.optional(Schema.Int.annotate({ description: "Batch: items that ran." })),
  total: Schema.optional(
    Schema.Int.annotate({
      description: "Batch: items given. With resultPath on a list: the list's length.",
    }),
  ),
  results: Schema.optional(
    Schema.Array(Schema.Unknown).annotate({
      description: "Batch: each item's result, in order. `next` names any that were cut.",
    }),
  ),
  failedIndex: Schema.optional(
    Schema.Int.annotate({ description: "Batch: the item that failed; later items did not run." }),
  ),
  error: Schema.optional(Schema.String.annotate({ description: "Batch: why that item failed." })),
  truncated: Truncated,
  next: Next,
};

const studioMediaFields = {
  type: Schema.Literals(["image", "audio"]),
  mimeType: Schema.Literals(["image/png", "audio/wav"]),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  seconds: Schema.optional(Schema.Number),
  bytes: Schema.optional(Schema.Number),
};

/** What studio_run_command's structured content holds: PNGs and WAVs go in media blocks. */
export const StudioRunCommandMetadata = Schema.Struct({
  ...studioRunCommandFields,
  media: Schema.optional(
    Schema.Array(Schema.Struct(studioMediaFields)).annotate({
      description:
        "Images and audio taken out of the result, in the order of the result's media content; the result holds a marker where each was.",
    }),
  ),
  screenshot: Schema.optional(
    StudioScreenshotMetadata.annotate({
      description: "The PNG's size; the image is the result's image content.",
    }),
  ),
});

const StudioRunCommandResult = Schema.Struct({
  ...studioRunCommandFields,
  media: Schema.optional(
    Schema.Array(Schema.Struct({ ...studioMediaFields, data: Schema.String })),
  ),
  screenshot: Schema.optional(
    Schema.Struct({ ...StudioScreenshotMetadata.fields, data: Schema.String }),
  ),
});
export type StudioRunCommandResult = typeof StudioRunCommandResult.Type;

export const StudioRunCommandTool = Tool.make("studio_run_command", {
  description:
    "Run a command, or a batch of them in order, in the app in this thread's Studio tab, as if the user chose it; the user sees each change live. Find ids and parameters with studio_list_commands. Commands can delete or replace content. Apps here have no file system: an app's Save run without a path saves through The Hub, which asks the user before writing a new file. To keep a file a command returns, such as an export, pass `saveTo`; the user is asked before it is written. Returns the app's result (a batch: each item's, and how many ran), and one screenshot after the last change when `look` is true. Images a command returns come back as media, and audio with `audio` true. A call that times out may still have run: check with studio_inspect_app before you retry.",
  parameters: StudioRunCommandInput,
  success: StudioRunCommandResult,
  failure: StudioToolFailure,
  dependencies: writeDependencies,
})
  .annotate(Tool.Title, "Run Studio command")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

const StudioInspectAppInput = Schema.Struct({
  aspect: Schema.Literals(["document", "ui", "screenshot"]).annotate({
    description:
      "document: the open document's structure (layers, objects, tracks). ui: the app's panels, tools and selection. screenshot: a PNG of the app.",
  }),
});

const studioInspectAppFields = {
  aspect: Schema.Literals(["document", "ui", "screenshot"]),
  data: Schema.optional(
    Schema.Unknown.annotate({
      description: "document or ui: the app's JSON. When `truncated`, the start of its JSON text.",
    }),
  ),
  truncated: Truncated,
  next: Next,
};

/** What studio_inspect_app's structured content holds: the PNG itself goes in an image block. */
export const StudioInspectAppMetadata = Schema.Struct({
  ...studioInspectAppFields,
  screenshot: Schema.optional(
    StudioScreenshotMetadata.annotate({
      description: "screenshot: the PNG's size; the image is the result's image content.",
    }),
  ),
});

const StudioInspectAppResult = Schema.Struct({
  ...studioInspectAppFields,
  screenshot: Schema.optional(
    Schema.Struct({ ...StudioScreenshotMetadata.fields, data: Schema.String }),
  ),
});
export type StudioInspectAppResult = typeof StudioInspectAppResult.Type;

export const StudioInspectAppTool = Tool.make("studio_inspect_app", {
  description:
    "Look at the app in this thread's Studio tab: the document's structure, the app's interface state, or a screenshot. Use it to check a command's effect or to find the objects a command should act on. Changes nothing. Long JSON is cut, with `truncated` set.",
  parameters: StudioInspectAppInput,
  success: StudioInspectAppResult,
  failure: StudioToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Inspect Studio app")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(Tool.Strict, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.threadsWhileStudioOn);

export const StudioStandardToolkit = Toolkit.make(
  StudioOpenAppTool,
  StudioGetStatusTool,
  StudioListCommandsTool,
  StudioListPacksTool,
);

export const StudioRunCommandToolkit = Toolkit.make(StudioRunCommandTool);

export const StudioInspectToolkit = Toolkit.make(StudioInspectAppTool);

export const StudioToolkit = Toolkit.make(
  StudioOpenAppTool,
  StudioGetStatusTool,
  StudioListCommandsTool,
  StudioListPacksTool,
  StudioRunCommandTool,
  StudioInspectAppTool,
);
