import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { gmailSecretName } from "../routineTriggers/BotMailbox.ts";
import { slackSecretName } from "../slack/SlackBots.ts";
import { storeBotConnection } from "./botConnect.ts";

it.effect("stores a bot's Slack app or mailbox only when its config is valid", () => {
  const files = new Map<string, Uint8Array>();
  return Effect.gen(function* () {
    yield* storeBotConnection(
      "slack",
      "bot-1",
      '{"botToken":"xoxb-1","appToken":"xapp-1","linkBaseUrl":"https://t3.acme.test"}',
    );
    assert.isTrue(files.has(slackSecretName("bot-1")));
    const invalid = yield* storeBotConnection("gmail", "bot-1", '{"mailbox":"x"}').pipe(
      Effect.flip,
    );
    assert.include(invalid.message, "gmail");
    assert.isFalse(files.has(gmailSecretName("bot-1")));
    yield* storeBotConnection("slack", "bot-1", null);
    assert.isFalse(files.has(slackSecretName("bot-1")));
  }).pipe(
    Effect.provide(
      Layer.mock(ServerSecretStore.ServerSecretStore)({
        get: (name) => Effect.sync(() => Option.fromNullishOr(files.get(name))),
        set: (name, value) => Effect.sync(() => void files.set(name, value)),
        remove: (name) => Effect.sync(() => void files.delete(name)),
      }),
    ),
  );
});
