import {
  DesktopActInput,
  DesktopFrame,
  DesktopThumbnail,
  DesktopActResult,
  DesktopControlError,
  DesktopObserveInput,
  DesktopObserveResult,
  DesktopRememberInput,
  DesktopRememberResult,
  DesktopStepInput,
  DesktopStepResult,
  TandemShowInput,
  TandemShowResult,
  TandemListeningInput,
  TandemListeningResult,
  TandemSpeakReplyInput,
  TandemSpeakReplyResult,
  TandemTaskAddInput,
  TandemTaskAddResult,
  TandemTaskListInput,
  TandemTaskListResult,
  TandemTaskUpdateInput,
  TandemTaskUpdateResult,
  TandemPromoteInput,
  TandemPromoteResult,
  TandemUseThreadInput,
  TandemUseThreadResult,
} from "@t3tools/contracts/desktopControl";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TandemVoiceInput, TandemVoiceState } from "@t3tools/contracts/tandemVoice";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Prompt from "effect/ai/Prompt";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as Actor from "../../../desktopControl/Actor.ts";
import * as ClickFinder from "../../../desktopControl/ClickFinder.ts";
import * as DesktopControl from "../../../desktopControl/DesktopControl.ts";
import * as TandemMemory from "../../../desktopControl/TandemMemory.ts";
import * as TandemTaskLedger from "../../../desktopControl/TandemTaskLedger.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  DesktopControl.DesktopControl,
  TandemMemory.TandemMemory,
  ThreadManagementService.ThreadManagementService,
];

const failure = Schema.Union([DesktopControlError, OrchestratorMcpFailure]);

const { data: _data, ...frameMetadata } = DesktopFrame.fields;
const { data: _jpeg, ...thumbnailMetadata } = DesktopThumbnail.fields;
const frameInfo = Schema.Struct(frameMetadata);
const hasFrame = Schema.is(DesktopFrame);

export const DesktopObserveTool = Tool.make("desktop_observe", {
  description:
    "See the server desktop. Other display thumbnails come first, then the full screenshot under the pointer or on display N. Use full screenshot pixels for desktop_act. Select display N directly to switch.",
  parameters: DesktopObserveInput,
  success: Schema.Struct({
    ...DesktopObserveResult.fields,
    otherDisplayThumbnails: Schema.optional(Schema.Array(Schema.Struct(thumbnailMetadata))),
    media: Schema.optional(
      Schema.Array(
        Schema.Struct({
          type: Schema.Literal("image"),
          mimeType: Schema.Literal("image/jpeg"),
          data: Schema.String,
        }),
      ),
    ),
  }),
  failure,
  dependencies,
})
  .annotate(Tool.Title, "See the desktop")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const DesktopActTool = Tool.make("desktop_act", {
  description:
    "Control the server desktop or draw persistent ink. Checks all lines first and stops on failure. A user stop ends your turn. Returns execution state and a fresh screenshot after actions except clear. Use it for the next step without desktop_observe. Set observeAfter=false to skip or settleMs to adjust the delay (120 ms default).",
  parameters: DesktopActInput,
  // The toolkit encodes metadata for structuredContent and maps the original result to image blocks.
  success: Schema.Struct({ ...DesktopActResult.fields, screenshot: Schema.optional(frameInfo) }),
  toModelOutput: ({ screenshot, ...state }) => {
    if (!hasFrame(screenshot)) return [Prompt.textPart({ text: JSON.stringify(state) })];
    const { data, ...metadata } = screenshot;
    return [
      Prompt.textPart({ text: JSON.stringify({ ...state, screenshot: metadata }) }),
      Prompt.filePart({ mediaType: screenshot.mimeType, data }),
    ];
  },
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Use the desktop")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const DesktopRememberTool = Tool.make("desktop_remember", {
  description:
    'Write, replace or remove one entry of Tandem memory, the note on this Mac that later threads get with their first desktop call. Use about: "preference" for standing user preferences (such as which browser, app or tool to use). Write when the user states a preference or something works after a failure (an app\'s real name for open, where its window lives, a faster shortcut); fix or remove wrong entries; reuse keys, no near-duplicates. Preferences, apps, displays, shortcuts and techniques only: no people, message contents or credentials.',
  parameters: DesktopRememberInput,
  success: DesktopRememberResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Remember for Tandem")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemMemoryOn);

const TandemSpeakReplyTool = Tool.make("tandem_speak_reply", {
  description:
    "Show one short reply in the Tandem pill; chat text never appears there. Use it only when the user asked a question, something failed, you need a decision, or the result is not visible on screen, such as a sent message or a started thread. Do not call it after visible actions such as opening, clicking or scrolling: the action is the response.",
  parameters: TandemSpeakReplyInput,
  success: TandemSpeakReplyResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Speak or show a short Tandem reply")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const cardDependencies = [
  McpInvocationContext.McpInvocationContext,
  DesktopControl.DesktopControl,
  ThreadManagementService.ThreadManagementService,
];

const TandemClearCardsTool = Tool.make("tandem_clear_cards", {
  description: "Dismiss Tandem cards and desktop ink. Pending approvals stay open.",
  success: Schema.Struct({ cleared: Schema.Literal(true) }),
  failure,
  dependencies: cardDependencies,
})
  .annotate(Tool.Title, "Clear Tandem overlays")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemLiveSessionOn);

const TandemListeningTool = Tool.make("tandem_listening", {
  description:
    "Turn the Tandem pill's microphone off, back on, or let Tandem sleep until the user calls it back. Only when the user asks. The pill always shows when it listens.",
  parameters: TandemListeningInput,
  success: TandemListeningResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Mute or unmute Tandem")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const TandemVoiceTool = Tool.make("tandem_voice", {
  description:
    "Read or change how Tandem reads replies aloud when the user asks. set_enabled toggles reading every reply aloud; list_voices lists Kokoro (local) and Orpheus (cluster) voices; set_voice picks a voice or engine (apple, kokoro, orpheus) and speed.",
  parameters: TandemVoiceInput,
  success: TandemVoiceState,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Change Tandem's voice")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const TandemUseThreadTool = Tool.make("tandem_use_thread", {
  description:
    "Send the user's next Tandem pill requests to a thread, until the pill closes. Only when the user asks. The thread it leaves keeps working.",
  parameters: TandemUseThreadInput,
  success: TandemUseThreadResult,
  failure,
  dependencies,
})
  .annotate(Tool.Title, "Move the Tandem pill to a thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsOnly);

const TandemPromoteTool = Tool.make("tandem_promote", {
  description:
    "Turn a Tandem bubble into a normal thread that the user keeps and sees in their thread list. Use it when a bubble's work became lasting: a long task, something the user will come back to, or when they ask to keep or open it. Not for a quick answer or action. Changing code, opening a worktree, linking a pull request, delegating or sharing already does this. It can't be undone; work in progress carries on.",
  parameters: TandemPromoteInput,
  success: TandemPromoteResult,
  failure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Turn a Tandem bubble into a thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemLiveSessionOn);

const DesktopStepTool = Tool.make("desktop_step", {
  description:
    "Hand routine desktop steps to Tandem's actor, a fast vision model: for each step it finds the target on screen, clicks or types, and checks the expected result, without sending you screenshots. Use it for steps like opening an app, clicking a sidebar item or typing in a composer; describe targets in words, not pixels. It hands back with a reason when a target is missing or ambiguous, or when the screen doesn't show what you expected; then look with desktop_observe and decide. A user stop works as in desktop_act.",
  parameters: DesktopStepInput,
  success: DesktopStepResult,
  failure,
  dependencies: [...dependencies, Actor.Actor, ClickFinder.ClickFinder],
})
  .annotate(Tool.Title, "Hand steps to Tandem's actor")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWithTandemActor);

export const DesktopObserveToolkit = Toolkit.make(DesktopObserveTool);
export const DesktopStepToolkit = Toolkit.make(DesktopStepTool);
export const DesktopActToolkit = Toolkit.make(
  DesktopActTool,
  DesktopRememberTool,
  TandemSpeakReplyTool,
  TandemClearCardsTool,
  TandemListeningTool,
  TandemVoiceTool,
  TandemUseThreadTool,
  TandemPromoteTool,
);

const ledgerDependencies = [
  McpInvocationContext.McpInvocationContext,
  TandemTaskLedger.TandemTaskLedger,
  ThreadManagementService.ThreadManagementService,
];

const TandemListTasksTool = Tool.make("tandem_list_tasks", {
  description:
    "List the user's Tandem tasks, waiting ones first and oldest first; use it to check open work or to get a task's id and revision. Do not use it to list The Hub's threads; use t3_thread_list for that. Returns tasks with ids like 't-1', the total matching and whether the limit truncated them. It changes nothing.",
  parameters: TandemTaskListInput,
  success: TandemTaskListResult,
  failure,
  dependencies: ledgerDependencies,
})
  .annotate(Tool.Title, "List Tandem tasks")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemTaskLedgerOn);

const TandemCreateTaskTool = Tool.make("tandem_create_task", {
  description:
    "Add a task to the Tandem task ledger to track multi-step work, optionally linked to threads and pull requests that ping you when they change. Do not use it to change an existing task; use tandem_update_task. Returns the task with an id like 't-1' and revision 1, or the existing task with deduplicated true when idempotencyKey was used before. It saves to the ledger on this machine.",
  parameters: TandemTaskAddInput,
  success: TandemTaskAddResult,
  failure,
  dependencies: ledgerDependencies,
})
  .annotate(Tool.Title, "Create a Tandem task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemTaskLedgerOn);

const TandemUpdateTaskTool = Tool.make("tandem_update_task", {
  description:
    "Change a Tandem task's title, status, note or links, or remove it, when its work moves on. Do not use it to add new work; use tandem_create_task. Takes an id like 't-1' and returns the task with its new revision, or removed true. It overwrites the saved task, and removal is permanent; pass expectedRevision to avoid overwriting a newer change.",
  parameters: TandemTaskUpdateInput,
  success: TandemTaskUpdateResult,
  failure,
  dependencies: ledgerDependencies,
})
  .annotate(Tool.Title, "Update a Tandem task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemTaskLedgerOn);

const TandemShowAnswerTool = Tool.make("tandem_show_answer", {
  description:
    "Show a desktop card. For widgets/charts pass self-contained html (inline CSS/SVG/JS, HTTPS data); style for dark/light glass with var(--foreground), var(--muted-foreground), var(--secondary), var(--border), never hardcode dark text on transparent glass. Use data-tandem-send or window.tandem.send(msg), .dismiss(), .openUrl(url). Reuse id to update.",
  parameters: TandemShowInput,
  success: TandemShowResult,
  failure,
  dependencies: cardDependencies,
})
  .annotate(Tool.Title, "Show a Tandem answer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.ownerThreadsWhileTandemTaskLedgerOn);

export const TandemTaskToolkit = Toolkit.make(
  TandemListTasksTool,
  TandemCreateTaskTool,
  TandemUpdateTaskTool,
  TandemShowAnswerTool,
);
