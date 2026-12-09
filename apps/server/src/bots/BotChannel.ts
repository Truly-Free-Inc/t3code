import {
  BOT_T3_CHANNEL,
  type BotAsker,
  type BotChannelId,
  type BotId,
  type EnvironmentId,
  type OrchestrationV2RuntimeRequest,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

export class BotChannelError extends Schema.TaggedError<BotChannelError>()("BotChannelError", {
  channel: Schema.String,
  operation: Schema.Literals(["reply", "askApproval"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Bot channel ${this.channel} failed to ${this.operation === "reply" ? "post a reply" : "ask for approval"}.`;
  }
}

/**
 * One place people talk to bots. An adapter verifies who is asking before it calls
 * `BotService.wake`, and carries the bot's reply and Yes/No question back to that person. Answers
 * come back through `BotService.answerApproval`, which counts only the turn's asker.
 */
export interface BotChannel {
  readonly id: BotChannelId;
  readonly reply: (input: {
    readonly botId: BotId;
    readonly conversationKey: string;
    readonly threadId: ThreadId;
    readonly text: string;
  }) => Effect.Effect<void, BotChannelError>;
  readonly askApproval: (input: {
    readonly botId: BotId;
    readonly asker: BotAsker;
    readonly threadId: ThreadId;
    readonly request: OrchestrationV2RuntimeRequest;
  }) => Effect.Effect<void, BotChannelError>;
  /** Where the asker opens the bot's thread in T3 Code. */
  readonly linkToThread: (threadId: ThreadId) => string;
}

export class BotChannels extends Context.Service<
  BotChannels,
  { readonly get: (channel: BotChannelId) => BotChannel | undefined }
>()("t3/bots/BotChannel/BotChannels") {}

/** T3 Code's own UI: the thread is the conversation, and its approval card is the question. */
const makeT3Channel = (environmentId: EnvironmentId): BotChannel => ({
  id: BOT_T3_CHANNEL,
  reply: () => Effect.void,
  askApproval: () => Effect.void,
  linkToThread: (threadId) =>
    `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`,
});

export const layerT3Only = Layer.effect(
  BotChannels,
  Effect.gen(function* () {
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    const t3 = makeT3Channel(environmentId);
    return BotChannels.of({ get: (channel) => (channel === BOT_T3_CHANNEL ? t3 : undefined) });
  }),
);
