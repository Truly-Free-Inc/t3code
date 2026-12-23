import {
  isStudioWorkspaceRelativePath,
  type StudioAppId,
  StudioSaveToReply,
  type StudioSaveToOutcome,
  studioApp,
  studioAppForPath,
  studioAppImports,
  studioTabReachableFrom,
  StudioTabStatus,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  StudioAutomationBroker,
  type StudioAutomationError,
  type StudioAutomationInvokeInput,
} from "../../../studio/StudioAutomationBroker.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { callerAttachment, type ThreadAttachments, threadAttachments } from "./attachmentImport.ts";
import { extractMedia, mediaNote } from "./commandMedia.ts";
import {
  describeKeys,
  fitResults,
  jsonText,
  readPath,
  resolveReferences,
  UnresolvedReference,
} from "./commandResults.ts";
import {
  STUDIO_BATCH_MAX,
  STUDIO_COMMANDS_DEFAULT_LIMIT,
  STUDIO_RESULT_PAGE_DEFAULT,
  type StudioCommandSummary,
  StudioInspectToolkit,
  StudioRunCommandToolkit,
  type StudioInspectAppResult,
  type StudioRunCommandResult,
  StudioStandardToolkit,
  StudioToolError,
  StudioToolkit,
} from "./tools.ts";

type Broker = StudioAutomationBroker["Service"];

/** JSON text per result, with margin for the text mirror's escaping under the 10,000-token budget (CALL-05). */
export const MAX_RESULT_CHARS = 20_000;
const MAX_TABS = 20;
const MAX_FIELD_CHARS = 160;
// One command's hint, asked for by its exact id.
const MAX_PARAMS_CHARS = 4_000;
// A search this narrow is about to call one of them, so its hints come whole.
const WHOLE_HINTS_UP_TO = 10;
const MAX_APP_MESSAGE_CHARS = 500;

/** The broker waits this long for the window; the audit timeout is longer so this message wins. */
const READ_TIMEOUT_MS = 20_000;
// A first open can download and unpack the app's build.
const OPEN_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 60_000;
/** With `saveTo` the window waits for the user to answer its save prompt. */
const SAVE_TO_TIMEOUT_MS = 300_000;
const READ_AUDIT_TIMEOUT = Duration.seconds(30);
const WRITE_AUDIT_TIMEOUT = Duration.seconds(75);
const RUN_AUDIT_TIMEOUT = Duration.seconds(330);
/** A batch's items share one deadline, under RUN_AUDIT_TIMEOUT with room for the final screenshot. */
const BATCH_TIMEOUT_MS = 290_000;
const MIN_BATCH_ITEM_MS = 1_000;
/** Room in a batch's result for its counts, error and next step. */
const BATCH_ENVELOPE_CHARS = 2_000;

const cut = (text: string, max: number) =>
  text.length <= max ? text : text.slice(0, splitsSurrogatePair(text, max) ? max - 1 : max);

const studioError = (reason: StudioToolError["reason"], message: string) =>
  new StudioToolError({ reason, message });

/** Every broker failure as a sentence with the next step; `run` calls may have had an effect. */
const toStudioToolError = (
  error: StudioAutomationError,
  kind: "read" | "open" | "run",
): StudioToolError => {
  switch (error.reason) {
    case "no-host":
      return studioError(
        "no-host",
        "No Hub window with Studio on is connected. Ask the user to open The Hub (web or desktop), or to use a Studio window with this thread, then retry.",
      );
    case "not-open":
      return studioError(
        "not-open",
        "This thread has no Studio tab open. Call studio_open_app first.",
      );
    case "unsupported":
      return studioError(
        "unsupported",
        "The app open in Studio cannot do this. Call studio_get_status: `api` false means it takes no commands, `files` false means it cannot open or save workspace files.",
      );
    case "timeout":
      return studioError(
        "timeout",
        kind === "run"
          ? "Studio did not answer in time. The command may still have run: call studio_inspect_app before you retry."
          : "Studio did not answer in time. Call studio_get_status, then retry.",
      );
    case "busy":
      return studioError(
        "busy",
        "Studio has too many requests waiting in that window; nothing was sent. Wait a moment and retry.",
      );
    case "disconnected":
      return studioError(
        "disconnected",
        kind === "run"
          ? "The Studio window disconnected. The command may have run: call studio_get_status, then studio_inspect_app, before you retry."
          : "The Studio window disconnected. Call studio_get_status, then retry.",
      );
    case "wrong-app":
      return studioError("wrong-app", error.message);
    case "app-error":
      return studioError(
        "app-error",
        `The app refused: ${cut(error.message, MAX_APP_MESSAGE_CHARS)} ${
          kind === "run"
            ? "Check the command id and params with studio_list_commands."
            : "Call studio_get_status, then retry."
        }`,
      );
  }
};

const invoke = (
  broker: Broker,
  input: StudioAutomationInvokeInput,
  kind: "read" | "open" | "run",
) => broker.invoke(input).pipe(Effect.mapError((error) => toStudioToolError(error, kind)));

const decodeSaveToReply = Schema.decodeUnknownOption(StudioSaveToReply);

const nextAfterSaveTo = (outcome: StudioSaveToOutcome): string | undefined => {
  switch (outcome.status) {
    case "saved":
      return undefined;
    case "declined":
      return "The user declined the save; nothing was written. Ask them before you try again.";
    case "no-data":
      return "The command returned no file. Run the app's Save without a path and without saveTo (The Hub asks the user where it goes), or find an export command with studio_list_commands.";
    case "failed":
      return `Nothing was written: ${cut(outcome.reason, MAX_APP_MESSAGE_CHARS)}`;
  }
};

const decodeTabStatus = Schema.decodeUnknownOption(StudioTabStatus);

/** JSON as the result; past the budget, the start of its text and `truncated`. */
const boundJson = (value: unknown): { readonly value: unknown; readonly truncated: boolean } => {
  if (value === undefined) return { value: undefined, truncated: false };
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    return { value: String(value), truncated: false };
  }
  return text.length <= MAX_RESULT_CHARS
    ? { value, truncated: false }
    : { value: cut(text, MAX_RESULT_CHARS), truncated: true };
};

const textOf = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return value.join(" > ");
  return undefined;
};

const firstText = (record: Record<string, unknown>, keys: ReadonlyArray<string>) => {
  for (const key of keys) {
    const text = textOf(record[key]);
    if (text !== undefined && text !== "") return text;
  }
  return undefined;
};

/** `engine.commands` shapes differ by app; this takes an array or `{ commands }`, of ids or objects. */
const normalizeCommands = (raw: unknown): ReadonlyArray<StudioCommandSummary> => {
  const list = Array.isArray(raw)
    ? raw
    : Predicate.isObject(raw) && Array.isArray((raw as { commands?: unknown }).commands)
      ? (raw as { commands: ReadonlyArray<unknown> }).commands
      : Predicate.isObject(raw)
        ? Object.entries(raw).map(([id, value]) =>
            Predicate.isObject(value) ? { id, ...value } : { id },
          )
        : [];
  return list.flatMap((entry): ReadonlyArray<StudioCommandSummary> => {
    if (typeof entry === "string") return [{ id: entry }];
    if (!Predicate.isObject(entry)) return [];
    const record = entry as Record<string, unknown>;
    const id = firstText(record, ["id", "command", "name"]);
    if (id === undefined) return [];
    const label = firstText(record, ["label", "title", "name"]);
    const menu = firstText(record, ["menu", "menuPath", "category", "group"]);
    const paramsValue = record.params ?? record.args ?? record.parameters ?? record.schema;
    const params =
      paramsValue === undefined
        ? undefined
        : typeof paramsValue === "string"
          ? paramsValue
          : JSON.stringify(paramsValue);
    const enabled = typeof record.enabled === "boolean" ? record.enabled : undefined;
    return [
      {
        id,
        ...(label === undefined || label === id ? {} : { label: cut(label, MAX_FIELD_CHARS) }),
        ...(menu === undefined ? {} : { menu: cut(menu, MAX_FIELD_CHARS) }),
        ...(params === undefined ? {} : { params: cut(params, MAX_PARAMS_CHARS) }),
        ...(enabled === undefined ? {} : { enabled }),
      },
    ];
  });
};

const isEmptyList = (raw: unknown) =>
  (Array.isArray(raw) && raw.length === 0) ||
  (Predicate.isObject(raw) &&
    (Array.isArray((raw as { commands?: unknown }).commands)
      ? (raw as { commands: ReadonlyArray<unknown> }).commands.length === 0
      : Object.keys(raw).length === 0));

const filterCommands = (
  commands: ReadonlyArray<StudioCommandSummary>,
  query: string,
  limit: number,
) => {
  const needle = query.trim().toLowerCase();
  const matches = commands.filter((command) =>
    [command.id, command.label, command.menu].some(
      (text) => text !== undefined && text.toLowerCase().includes(needle),
    ),
  );
  const shown: Array<StudioCommandSummary> = [];
  let size = 0;
  let hintsCut = false;
  for (const found of matches.slice(0, limit)) {
    const whole =
      found.params === undefined ||
      found.params.length <= MAX_FIELD_CHARS ||
      matches.length <= WHOLE_HINTS_UP_TO ||
      found.id.toLowerCase() === needle;
    hintsCut ||= !whole;
    const command = whole ? found : { ...found, params: cut(found.params ?? "", MAX_FIELD_CHARS) };
    size += JSON.stringify(command).length + 1;
    if (size > MAX_RESULT_CHARS) break;
    shown.push(command);
  }
  const truncated = shown.length < matches.length;
  const next = [
    truncated
      ? `Showing ${shown.length} of ${matches.length}. Search with a more specific query${shown.length < limit ? "" : ", or raise limit"}.`
      : matches.length === 0
        ? "Nothing matched. Try a shorter or different word for the action."
        : undefined,
    hintsCut
      ? "Long params hints are cut; search a command's exact id for its whole hint."
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    matched: matches.length,
    commands: shown,
    truncated,
    ...(next === "" ? {} : { next }),
  };
};

const PNG_KEYS = ["base64", "pngBase64", "png_base64", "png", "data"] as const;

/** `ui.screenshot { data: true }` answers with base64 PNG under one of several keys. */
const screenshotOf = (
  raw: unknown,
): NonNullable<StudioInspectAppResult["screenshot"]> | undefined => {
  if (!Predicate.isObject(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const key = PNG_KEYS.find((candidate) => typeof record[candidate] === "string");
  if (key === undefined) return undefined;
  const data = (record[key] as string).replace(/^data:image\/png;base64,/, "");
  // The size is in the first 24 bytes; 32 base64 characters decode to exactly 24.
  const header = pngSize(Buffer.from(data.slice(0, 32), "base64"));
  const width = typeof record.width === "number" ? record.width : header.width;
  const height = typeof record.height === "number" ? record.height : header.height;
  return { mimeType: "image/png", data, width, height };
};

function pngSize(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24) return { width: 0, height: 0 };
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452
    ? { width: view.getUint32(16), height: view.getUint32(20) }
    : { width: 0, height: 0 };
}

const nextAfterOpen = (tab: StudioTabStatus): string =>
  tab.api
    ? "Find commands with studio_list_commands (search 'new' to start a document); look with studio_inspect_app."
    : "This app takes no commands from agents yet; look with studio_inspect_app or ask the user to edit.";

/** Sends an `open` and reads the tab status the window answers with. */
const openedTab = Effect.fn("StudioTools.openedTab")(function* (
  broker: Broker,
  request: Omit<StudioAutomationInvokeInput, "timeoutMs">,
  appId: StudioAppId,
) {
  const raw = yield* invoke(broker, { ...request, timeoutMs: OPEN_TIMEOUT_MS }, "open");
  const tab = Option.getOrUndefined(decodeTabStatus(raw));
  if (tab === undefined) {
    return yield* studioError(
      "app-error",
      `Studio opened ${studioApp(appId).name} but reported no status. Call studio_get_status.`,
    );
  }
  return tab;
});

const IMPORT_NEXT = (appId: StudioAppId) =>
  `${studioApp(appId).name} added it to the open document, as a dropped file would be: it may also place it on a new track. Find the new asset with the app's assets.list command (studio_run_command), then use it, e.g. sampler.load to put a sample in a Sampler, and mute or remove that track if you only need the sample.`;

const cannotImport = (appId: StudioAppId, name: string) => {
  const app = studioApp(appId);
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return studioError(
    "invalid-input",
    `${app.name} can't import .${cut(extension, MAX_FIELD_CHARS)} files into an open document. Leave import off to open it in place of the document.`,
  );
};

export const openApp = Effect.fn("StudioTools.openApp")(function* <R>(
  broker: Broker,
  threadId: string | null,
  input: {
    readonly appId?: StudioAppId | undefined;
    readonly path?: string | undefined;
    readonly import?: boolean | undefined;
    readonly attachment?: string | undefined;
  },
  attachments: ThreadAttachments<R>,
) {
  if (input.attachment !== undefined) {
    if (input.path !== undefined) {
      return yield* studioError("invalid-input", "Pass path or attachment, not both.");
    }
    if (input.import !== true) {
      return yield* studioError(
        "invalid-input",
        "attachment works only with import: true, adding it to the open document.",
      );
    }
    const attachment = yield* callerAttachment(threadId, input.attachment, attachments);
    const appId = input.appId ?? studioAppForPath(attachment.name)?.id;
    if (appId === undefined) {
      return yield* studioError(
        "invalid-input",
        `No Studio app imports ${cut(attachment.name, MAX_FIELD_CHARS)}. Pass appId to choose one.`,
      );
    }
    // The name decides the type here and in the window, and is the name the app receives.
    if (!studioAppImports(studioApp(appId), attachment.name)) {
      return yield* cannotImport(appId, attachment.name);
    }
    const tab = yield* openedTab(
      broker,
      { threadId, operation: "open", appId, import: true, attachment, expectAppId: appId },
      appId,
    );
    return { tab, imported: attachment.name, next: IMPORT_NEXT(appId) };
  }
  if (input.path !== undefined && !isStudioWorkspaceRelativePath(input.path)) {
    return yield* studioError(
      "invalid-input",
      "studio_open_app takes a path relative to the project, such as assets/logo.svg.",
    );
  }
  const appId =
    input.appId ?? (input.path === undefined ? undefined : studioAppForPath(input.path)?.id);
  if (appId === undefined) {
    return yield* studioError(
      "invalid-input",
      input.path === undefined
        ? "Pass appId, path, or both."
        : `No Studio app opens ${cut(input.path, MAX_FIELD_CHARS)}. Pass appId to choose one.`,
    );
  }
  const importing = input.import === true;
  if (importing) {
    if (input.path === undefined) {
      return yield* studioError("invalid-input", "import takes the path of the file to add.");
    }
    if (!studioAppImports(studioApp(appId), input.path)) {
      return yield* cannotImport(appId, input.path);
    }
  }
  const tab = yield* openedTab(
    broker,
    {
      threadId,
      operation: "open",
      appId,
      ...(input.path === undefined ? {} : { path: input.path }),
      // Only into a tab of the caller's already showing the app: never a new or replaced one.
      ...(importing ? { import: true, expectAppId: appId } : {}),
    },
    appId,
  );
  if (importing && input.path !== undefined) {
    return { tab, imported: input.path, next: IMPORT_NEXT(appId) };
  }
  return { tab, next: nextAfterOpen(tab) };
});

export const getStatus = Effect.fn("StudioTools.getStatus")(function* (
  broker: Broker,
  threadId: string | null,
  input: { readonly appId?: StudioAppId | undefined },
) {
  const hosts = yield* broker.hosts;
  const matching = hosts.flatMap((host) =>
    host.tabs.filter(
      (tab) =>
        threadId !== null &&
        studioTabReachableFrom(tab, threadId) &&
        (input.appId === undefined || tab.appId === input.appId),
    ),
  );
  const truncated = matching.length > MAX_TABS;
  return {
    tabs: matching.slice(0, MAX_TABS),
    truncated,
    // A Studio window can't add a tab, so alone it is no Hub window to open one in.
    ...(matching.length === 0 && hosts.every((host) => host.window === true)
      ? {
          next: "No main Hub window with Studio on is connected to open a tab. Ask the user to open The Hub, or to use a Studio window with this thread, then retry.",
        }
      : matching.length === 0
        ? { next: "This thread has no Studio tab. Call studio_open_app." }
        : truncated
          ? { next: `Showing ${MAX_TABS} of ${matching.length}; pass appId to narrow.` }
          : {}),
  };
});

export const listCommands = Effect.fn("StudioTools.listCommands")(function* (
  broker: Broker,
  threadId: string | null,
  input: {
    readonly appId?: StudioAppId | undefined;
    readonly query?: string | undefined;
    readonly limit?: number | undefined;
  },
) {
  const raw = yield* invoke(
    broker,
    {
      threadId,
      operation: "request",
      method: "engine.commands",
      params: {},
      ...(input.appId === undefined ? {} : { expectAppId: input.appId }),
      timeoutMs: READ_TIMEOUT_MS,
    },
    "read",
  );
  const commands = normalizeCommands(raw);
  if (commands.length === 0 && !isEmptyList(raw)) {
    return yield* studioError(
      "app-error",
      "The app listed its commands in a form this tool cannot read. Use studio_inspect_app with aspect ui to see its tools.",
    );
  }
  return filterCommands(commands, input.query ?? "", input.limit ?? STUDIO_COMMANDS_DEFAULT_LIMIT);
});

interface CommandStep {
  readonly command: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

export interface RunCommandInput {
  readonly command?: string | undefined;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly commands?: ReadonlyArray<CommandStep> | undefined;
  readonly appId?: StudioAppId | undefined;
  readonly look?: boolean | undefined;
  readonly audio?: boolean | undefined;
  readonly saveTo?: string | undefined;
  readonly resultPath?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

type RunCommandOutcome = Omit<StudioRunCommandResult, "screenshot">;

const execute = (
  broker: Broker,
  threadId: string | null,
  step: { readonly command: string; readonly params: unknown },
  options: {
    readonly saveTo: string | undefined;
    readonly appId: StudioAppId | undefined;
    readonly timeoutMs: number;
  },
) =>
  invoke(
    broker,
    {
      threadId,
      operation: "request",
      method: "engine.execute",
      params: { command: step.command, params: step.params },
      ...(options.saveTo === undefined ? {} : { saveTo: options.saveTo }),
      ...(options.appId === undefined ? {} : { expectAppId: options.appId }),
      timeoutMs: options.timeoutMs,
    },
    "run",
  );

/** The app's result and what became of `saveTo`; a window without saveTo answers plainly. */
const unwrapSaveTo = (raw: unknown, saveTo: string | undefined) => {
  const reply = saveTo === undefined ? Option.none() : decodeSaveToReply(raw);
  return Option.isSome(reply)
    ? {
        appResult: reply.value.result,
        saveTo: reply.value.saveTo,
        next: nextAfterSaveTo(reply.value.saveTo),
      }
    : {
        appResult: raw,
        saveTo: undefined,
        next:
          saveTo === undefined
            ? undefined
            : "This Hub window can't save a command's file yet, so nothing was written. Ask the user to update The Hub.",
      };
};

const joinNext = (...parts: ReadonlyArray<string | undefined>) => {
  const next = parts.filter(Boolean).join(" ");
  return next === "" ? {} : { next };
};

const PAGING_NOTE = "each page runs the command again";

const wholeResult = (appResult: unknown) => {
  const bounded = boundJson(appResult);
  return {
    ...(bounded.value === undefined ? {} : { result: bounded.value }),
    truncated: bounded.truncated,
    note: !bounded.truncated
      ? undefined
      : Array.isArray(appResult)
        ? `The result is a list of ${appResult.length}. Pass offset and limit to read it in pages; ${PAGING_NOTE}.`
        : `The result was long. Pass resultPath to read part of it (offset and limit page a list; ${PAGING_NOTE}).${describeKeys(appResult)}`,
  };
};

/** `resultPath` and paging apply after the command ran, so a bad path is a note, never a failure. */
const selectResult = (
  appResult: unknown,
  input: Pick<RunCommandInput, "resultPath" | "offset" | "limit">,
) => {
  const path = input.resultPath ?? "";
  const read = readPath(appResult, path);
  const where = path === "" ? "The result" : `The value at ${cut(path, MAX_FIELD_CHARS)}`;
  if (!read.found) {
    return {
      truncated: false,
      note: `The command ran, but its result has nothing at ${cut(path, MAX_FIELD_CHARS)}.${describeKeys(appResult)}`,
    };
  }
  if (!Array.isArray(read.value)) {
    const bounded = boundJson(read.value);
    return {
      ...(bounded.value === undefined ? {} : { result: bounded.value }),
      truncated: bounded.truncated,
      note: bounded.truncated
        ? `${where} was long. Pass a longer resultPath to read part of it.${describeKeys(read.value)}`
        : undefined,
    };
  }
  const total = read.value.length;
  const start = Math.min(input.offset ?? 0, total);
  const page = read.value.slice(start, start + (input.limit ?? STUDIO_RESULT_PAGE_DEFAULT));
  const shown: Array<unknown> = [];
  let size = 2;
  for (const item of page) {
    size += (jsonText(item)?.length ?? 4) + 1;
    if (size > MAX_RESULT_CHARS && shown.length > 0) break;
    shown.push(item);
  }
  const bounded = boundJson(shown);
  const end = start + shown.length;
  return {
    result: bounded.value,
    total,
    truncated: bounded.truncated || shown.length < page.length,
    note:
      end < total
        ? `Showing items ${start}-${end - 1} of ${total}. To read more, call again with offset ${end}; ${PAGING_NOTE}.`
        : total > 0 && start >= total
          ? `offset ${start} is past the end of the list, which has ${total} items.`
          : undefined,
  };
};

const runOne = Effect.fn("StudioTools.runOne")(function* (
  broker: Broker,
  threadId: string | null,
  input: RunCommandInput & { readonly command: string },
) {
  const raw = yield* execute(
    broker,
    threadId,
    { command: input.command, params: input.params ?? {} },
    {
      saveTo: input.saveTo,
      appId: input.appId,
      timeoutMs: input.saveTo === undefined ? RUN_TIMEOUT_MS : SAVE_TO_TIMEOUT_MS,
    },
  );
  const saved = unwrapSaveTo(raw, input.saveTo);
  // A file saveTo wrote is not attached as well.
  const media = extractMedia(saved.appResult, {
    skipDataBase64: input.saveTo !== undefined,
    audio: input.audio === true,
  });
  const { note, ...shown } =
    input.resultPath === undefined && input.offset === undefined && input.limit === undefined
      ? wholeResult(media.value)
      : selectResult(media.value, input);
  return {
    ...shown,
    ...(saved.saveTo === undefined ? {} : { saveTo: saved.saveTo }),
    ...(media.media.length === 0 ? {} : { media: media.media }),
    ...joinNext(note, mediaNote(media.omitted), saved.next),
  } satisfies RunCommandOutcome;
});

const describeIndexes = (indexes: ReadonlyArray<number>) =>
  indexes.length <= 10 ? `items ${indexes.join(", ")}` : `${indexes.length} items`;

const runBatch = Effect.fn("StudioTools.runBatch")(function* (
  broker: Broker,
  threadId: string | null,
  commands: ReadonlyArray<CommandStep>,
  input: Pick<RunCommandInput, "appId" | "saveTo" | "audio">,
) {
  const deadline = (yield* Clock.currentTimeMillis) + BATCH_TIMEOUT_MS;
  const results: Array<unknown> = [];
  let failure:
    | {
        readonly index: number;
        readonly ran: boolean;
        readonly reason?: StudioToolError["reason"];
        readonly error: string;
      }
    | undefined;
  let saved: ReturnType<typeof unwrapSaveTo> | undefined;
  for (const [index, step] of commands.entries()) {
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (remaining < MIN_BATCH_ITEM_MS) {
      failure = {
        index,
        ran: false,
        error: `The batch used its ${BATCH_TIMEOUT_MS / 1000} seconds, so item ${index} and the rest did not run.`,
      };
      break;
    }
    const params = resolveReferences(step.params ?? {}, results);
    if (params instanceof UnresolvedReference) {
      if (index === 0) {
        return yield* studioError("invalid-input", `Item 0: ${params.message} Nothing ran.`);
      }
      failure = { index, ran: false, error: `Item ${index} did not run: ${params.message}` };
      break;
    }
    const saveTo = index === commands.length - 1 ? input.saveTo : undefined;
    const ran = yield* execute(
      broker,
      threadId,
      { command: step.command, params },
      {
        saveTo,
        appId: input.appId,
        timeoutMs: Math.min(saveTo === undefined ? RUN_TIMEOUT_MS : SAVE_TO_TIMEOUT_MS, remaining),
      },
    ).pipe(Effect.result);
    if (ran._tag === "Failure") {
      // Nothing ran yet, so the call fails as one command would.
      if (index === 0) {
        return yield* studioError(
          ran.failure.reason,
          `${ran.failure.message} (Item 0 of ${commands.length}; no later item ran.)`,
        );
      }
      failure = { index, ran: true, reason: ran.failure.reason, error: ran.failure.message };
      break;
    }
    if (saveTo === undefined) {
      results.push(ran.success);
    } else {
      saved = unwrapSaveTo(ran.success, saveTo);
      results.push(saved.appResult);
    }
  }
  // Only the last item's media is attached, and only when it ran.
  const media =
    results.length === commands.length
      ? extractMedia(results[results.length - 1], {
          skipDataBase64: input.saveTo !== undefined,
          audio: input.audio === true,
        })
      : undefined;
  if (media !== undefined) results[results.length - 1] = media.value;
  const fitted = fitResults(results, MAX_RESULT_CHARS - BATCH_ENVELOPE_CHARS, cut);
  const notRun = commands.length - results.length - (failure?.ran === true ? 1 : 0);
  return {
    completed: results.length,
    total: commands.length,
    results: fitted.results,
    ...(failure === undefined
      ? {}
      : { failedIndex: failure.index, error: cut(failure.error, MAX_APP_MESSAGE_CHARS * 2) }),
    ...(saved?.saveTo === undefined ? {} : { saveTo: saved.saveTo }),
    ...(media === undefined || media.media.length === 0 ? {} : { media: media.media }),
    truncated: fitted.cut.length > 0,
    ...joinNext(
      failure === undefined
        ? undefined
        : `${results.length} ran${failure.ran ? `, item ${failure.index} failed` : ""}${notRun > 0 ? `, and ${notRun} did not run` : ""}. ${
            failure.reason === "timeout" || failure.reason === "disconnected"
              ? `Check with studio_inspect_app whether item ${failure.index} ran before you send the rest.`
              : `Send the items from ${failure.index} on in a new call once fixed.`
          }`,
      failure !== undefined && input.saveTo !== undefined
        ? failure.ran && failure.index === commands.length - 1
          ? "saveTo went with the last item, which failed."
          : "saveTo was not tried: the last item did not run."
        : undefined,
      fitted.cut.length > 0
        ? `The results of ${describeIndexes(fitted.cut)} were cut to fit. Run one command with resultPath to read a whole result.`
        : undefined,
      mediaNote(media?.omitted ?? []),
      saved?.next,
    ),
  } satisfies RunCommandOutcome;
});

export const runCommand = Effect.fn("StudioTools.runCommand")(function* (
  broker: Broker,
  threadId: string | null,
  input: RunCommandInput,
) {
  const { command, commands, saveTo } = input;
  const refuse = (message: string) => studioError("invalid-input", `${message} Nothing ran.`);
  if (command === undefined && commands === undefined) {
    return yield* refuse("Pass command, or commands for a batch.");
  }
  if (command !== undefined && commands !== undefined) {
    return yield* refuse("Pass command (with params) or commands, not both.");
  }
  if (commands !== undefined) {
    if (input.params !== undefined) {
      return yield* refuse("params goes with command; give each item in commands its own params.");
    }
    if (input.resultPath !== undefined || input.offset !== undefined || input.limit !== undefined) {
      return yield* refuse(
        "resultPath, offset and limit read one command's result; a batch returns each item's result.",
      );
    }
    if (commands.length === 0) return yield* refuse("commands is empty.");
    if (commands.length > STUDIO_BATCH_MAX) {
      return yield* refuse(
        `commands takes at most ${STUDIO_BATCH_MAX} items; split it into several calls.`,
      );
    }
  }
  if (saveTo !== undefined && !isStudioWorkspaceRelativePath(saveTo)) {
    return yield* refuse("saveTo takes a path relative to the project, such as assets/logo.svg.");
  }
  const result: StudioRunCommandResult =
    commands === undefined
      ? yield* runOne(broker, threadId, { ...input, command: command! })
      : yield* runBatch(broker, threadId, commands, input);
  if (input.look !== true) return result;
  // The commands already ran, so a missing picture is a note, never the call's failure.
  const look = yield* takeScreenshot(broker, threadId).pipe(Effect.result);
  if (look._tag === "Success") return { ...result, screenshot: look.success };
  return {
    ...result,
    next: [result.next, `No screenshot: ${look.failure.message}`].filter(Boolean).join(" "),
  };
});

const takeScreenshot = Effect.fn("StudioTools.takeScreenshot")(function* (
  broker: Broker,
  threadId: string | null,
) {
  const raw = yield* invoke(
    broker,
    {
      threadId,
      operation: "request",
      method: "ui.screenshot",
      params: { data: true },
      timeoutMs: READ_TIMEOUT_MS,
    },
    "read",
  );
  const screenshot = screenshotOf(raw);
  if (screenshot === undefined) {
    return yield* studioError(
      "unsupported",
      "The app returned no PNG. Use aspect document or ui instead.",
    );
  }
  // The Hub drops tool images past this size when it records or recovers a tool result.
  if (screenshot.data.length > MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH) {
    return yield* studioError(
      "too-large",
      `The screenshot (${screenshot.width}x${screenshot.height}) is too large to return. Zoom the app in on the part you need (find a zoom command with studio_list_commands), then retry, or use aspect document.`,
    );
  }
  return screenshot;
});

export const inspectApp = Effect.fn("StudioTools.inspectApp")(function* (
  broker: Broker,
  threadId: string | null,
  input: { readonly aspect: "document" | "ui" | "screenshot" },
) {
  if (input.aspect === "screenshot") {
    const screenshot = yield* takeScreenshot(broker, threadId);
    return { aspect: input.aspect, truncated: false, screenshot };
  }
  const method = input.aspect === "document" ? "document.inspect" : "ui.inspect";
  const raw = yield* broker
    .invoke({ threadId, operation: "request", method, params: {}, timeoutMs: READ_TIMEOUT_MS })
    .pipe(
      Effect.mapError((error) =>
        // Apps name their inspectors differently, e.g. FilmCraft's sequence.inspect command.
        error.reason === "app-error" && /unknown method/i.test(error.message)
          ? studioError(
              "unsupported",
              `This app has no ${input.aspect} inspector. Search studio_list_commands for 'inspect' and run the one it lists, or use aspect screenshot.`,
            )
          : toStudioToolError(error, "read"),
      ),
    );
  const bounded = boundJson(raw);
  return {
    aspect: input.aspect,
    ...(bounded.value === undefined ? {} : { data: bounded.value }),
    truncated: bounded.truncated,
    ...(bounded.truncated
      ? {
          next:
            input.aspect === "document"
              ? "The document is large. Use aspect screenshot to see it, or studio_list_commands to act on the selection."
              : "The interface state is large. Use aspect screenshot to see it.",
        }
      : {}),
  };
});

const studioOff = studioError(
  "studio-off",
  "Studio is turned off here. Ask the user to turn on Studio in Settings, then retry.",
);

const unavailable = studioError(
  "unavailable",
  "This server cannot reach Studio windows. Ask the user to update The Hub.",
);

/** The calling thread, once Studio is on and a broker is running. */
const studioCaller = Effect.fn("StudioTools.studioCaller")(function* (
  broker: Option.Option<Broker>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.studio !== true) return yield* studioOff;
  if (Option.isNone(broker)) return yield* unavailable;
  return { broker: broker.value, threadId: scope.thread?.threadId ?? null };
});

const handlersWith = (broker: Option.Option<Broker>) =>
  ({
    studio_open_app: McpToolAccess.audited(
      McpToolAccess.actsAsCaller((input) =>
        Effect.flatMap(studioCaller(broker), (caller) =>
          openApp(caller.broker, caller.threadId, input, threadAttachments),
        ),
      ),
      WRITE_AUDIT_TIMEOUT,
    ),
    studio_get_status: McpToolAccess.audited(
      McpToolAccess.readsAsCaller((input) =>
        Effect.flatMap(studioCaller(broker), (caller) =>
          getStatus(caller.broker, caller.threadId, input),
        ),
      ),
      READ_AUDIT_TIMEOUT,
    ),
    studio_list_commands: McpToolAccess.audited(
      McpToolAccess.readsAsCaller((input) =>
        Effect.flatMap(studioCaller(broker), (caller) =>
          listCommands(caller.broker, caller.threadId, input),
        ),
      ),
      READ_AUDIT_TIMEOUT,
    ),
    studio_run_command: McpToolAccess.audited(
      McpToolAccess.actsAsCaller((input) =>
        Effect.flatMap(studioCaller(broker), (caller) =>
          runCommand(caller.broker, caller.threadId, input),
        ),
      ),
      RUN_AUDIT_TIMEOUT,
    ),
    studio_inspect_app: McpToolAccess.audited(
      McpToolAccess.readsAsCaller((input) =>
        Effect.flatMap(studioCaller(broker), (caller) =>
          inspectApp(caller.broker, caller.threadId, input),
        ),
      ),
      READ_AUDIT_TIMEOUT,
    ),
  }) satisfies McpToolAccess.Handlers<typeof StudioToolkit.tools>;

// The broker is optional so the tools register, and say Studio is unavailable, in builds without it.
const brokerOption = Effect.serviceOption(StudioAutomationBroker);

export const layerStandard = McpToolAccess.toLayer(
  StudioStandardToolkit,
  Effect.map(brokerOption, (broker) => {
    const {
      studio_inspect_app: _inspect,
      studio_run_command: _run,
      ...standard
    } = handlersWith(broker);
    return standard;
  }),
);

export const layerRunCommand = McpToolAccess.toLayer(
  StudioRunCommandToolkit,
  Effect.map(brokerOption, (broker) => ({
    studio_run_command: handlersWith(broker).studio_run_command,
  })),
);

export const layerInspect = McpToolAccess.toLayer(
  StudioInspectToolkit,
  Effect.map(brokerOption, (broker) => ({
    studio_inspect_app: handlersWith(broker).studio_inspect_app,
  })),
);
