import { describe, it, expect } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import {
  ALICE_KEY,
  ALICE,
  BOB_KEY,
  HOST,
  CAROL_KEY,
  CAROL,
  NOW,
  RELAY_URL,
  makeFakeRelay,
  memorySecrets,
} from "../../../testkit/TeamRelayFakeRelay.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import { KIND, signEvent, tagValue, hasValidSignature, type NostrEvent } from "../nostr.ts";
import { botPostCard } from "./PingBotCommands.ts";
import { EMOJI_KIND, GROUP_ADMINS, setEmoji, readEmoji, emojiTags } from "./PingEmoji.ts";
import { PingWebhooks, layer } from "./PingWebhooks.ts";

const fixture = Effect.gen(function* () {
  const fake = yield* makeFakeRelay({ checkLevels: true });
  const files = new Map([["team-relay-nostr-key", ALICE_KEY]]);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    memorySecrets(files),
    ManagedPolicy.layerTest(),
    Layer.succeed(ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-env")),
    }),
    ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      teamRelayRemoteAccess: true,
      pingFeatures: {
        webhooks: true,
        channelAdmin: true,
        emoji: true,
        messageActions: true,
        slashCommands: true,
      },
    }),
  );
  const calls: unknown[] = [];
  const local = Layer.effect(
    TeamRelay.TeamRelay,
    Effect.gen(function* () {
      const relay = yield* TeamRelay.TeamRelay;
      return TeamRelay.TeamRelay.of({
        ...relay,
        call: (method, params, key) => {
          if (method === "teamrelay.minttunnelhook") {
            calls.push([method, ...params]);
            return Effect.succeed({ hookUrl: "https://relay.example.test/tunnel/hook/test" });
          }
          if (method === "teamrelay.restorechannel") {
            calls.push([method, ...params]);
            return Effect.succeed({ restored: true });
          }
          return relay.call(method, params, key);
        },
      });
    }),
  ).pipe(Layer.provide(TeamRelay.layer));
  const services = layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provideMerge(local),
    Layer.provideMerge(base),
  );
  yield* TestClock.setTime(NOW * 1000);
  const context = yield* Layer.build(services);
  const chat = Context.get(context, TeamRelayChat.TeamRelayChat);
  const webhooks = Context.get(context, PingWebhooks);
  const settings = Context.get(context, ServerSettingsService);
  const { groupId } = yield* chat.act({ _tag: "createChannel", name: "News", private: false });
  return {
    relay: Context.get(context, TeamRelay.TeamRelay),
    chat,
    webhooks,
    settings,
    groupId: groupId!,
    calls,
    fake,
    files,
  };
});
describe("Ping administration", () => {
  it.effect(
    "only the minted secret posts, never lists or persists it, and revocation takes effect immediately",
    () =>
      Effect.gen(function* () {
        const { webhooks, groupId, calls, fake, files, settings } = yield* fixture;
        const created = yield* webhooks.manage({ _tag: "create", groupId });
        const id = created.hooks[0]!.id;
        expect(created.hookUrl).toContain("/tunnel/hook/");
        expect(calls[0]).toEqual([
          "teamrelay.minttunnelhook",
          "test-env",
          expect.stringMatching(new RegExp("^/api/hooks/" + id + "/[0-9a-f]{64}$")),
        ]);
        const token = (calls[0] as string[])[2]!.split("/").at(-1)!;
        for (const bytes of files.values())
          expect(Buffer.from(bytes).toString()).not.toContain(token);
        const payload = JSON.stringify({
          text: "fallback",
          blocks: [
            { type: "header", text: { text: "Deploy" } },
            { type: "section", fields: [{ text: "Done" }] },
          ],
        });
        expect(yield* webhooks.deliver(id, "wrong", payload)).toBe("missing");
        expect(yield* webhooks.deliver(id, token, "{}")).toBe("invalid");
        expect(yield* webhooks.deliver(id, token, payload)).toBe("accepted");
        const messages = fake.events.filter((e) => e.kind === KIND.chat);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatchObject({ pubkey: ALICE, content: "**Webhook** · Deploy\nDone" });
        expect(tagValue(messages[0]!, "h")).toBe(groupId);
        expect(hasValidSignature(messages[0]!)).toBe(true);
        expect(yield* webhooks.manage({ _tag: "list", groupId })).toEqual({
          hooks: [{ id, createdAt: NOW * 1000, lastUsed: NOW * 1000 }],
        });
        yield* settings.updateSettings({ teamRelayRemoteAccess: false });
        expect((yield* Effect.flip(webhooks.deliver(id, token, payload))).reason).toBe("refused");
        yield* webhooks.manage({ _tag: "revoke", groupId, id });
        yield* settings.updateSettings({ teamRelayRemoteAccess: true });
        expect(yield* webhooks.deliver(id, token, payload)).toBe("missing");
      }),
  );
  it.effect(
    "reads relay channel state, catches ignored permission tags and refuses disabled calls",
    () =>
      Effect.gen(function* () {
        const { chat, groupId, calls, settings, fake, webhooks } = yield* fixture;
        const tags = [
          ["d", groupId],
          ["h", groupId],
        ];
        fake.events.push(
          signEvent(BOB_KEY, {
            kind: KIND.groupMetadata,
            created_at: NOW + 100,
            content: "",
            tags: [
              ...tags,
              ["private"],
              ["posting", "admins"],
              ["mention_all", "admins"],
              ["archived"],
            ],
          }),
          signEvent(BOB_KEY, {
            kind: GROUP_ADMINS,
            created_at: NOW,
            content: "",
            tags: [...tags, ["p", ALICE, "admin"]],
          }),
        );
        expect((yield* chat.overview).channels[0]).toMatchObject({
          admin: true,
          posting: "admins",
          mentionAll: "admins",
          archived: true,
        });
        yield* chat.act({ _tag: "restoreChannel", groupId });
        expect(calls).toContainEqual(["teamrelay.restorechannel", groupId]);
        const rules = {
          _tag: "channelRules",
          groupId,
          posting: "everyone",
          mentionAll: "everyone",
        } as const;
        expect((yield* Effect.flip(chat.act(rules))).reason).toBe("refused");
        yield* settings.updateSettings({
          pingFeatures: {
            webhooks: false,
            channelAdmin: false,
            emoji: false,
            messageActions: false,
            slashCommands: false,
          },
        });
        expect((yield* chat.overview).channels[0]).not.toHaveProperty("posting");
        for (const action of [
          rules,
          { _tag: "restoreChannel", groupId },
          { _tag: "setEmoji", name: "yay", image: null },
          { _tag: "botCommand", groupId, bot: CAROL, content: "/news" },
          { _tag: "botAction", groupId, eventId: CAROL, button: "go" },
        ] as const)
          expect((yield* Effect.flip(chat.act(action))).reason).toBe("disabled");
        expect((yield* Effect.flip(webhooks.manage({ _tag: "list", groupId }))).reason).toBe(
          "disabled",
        );
      }),
  );
  it.effect(
    "publishes versioned org emoji, emits a single NIP-30 tag and retires the shortcode",
    () =>
      Effect.gen(function* () {
        const { chat, relay } = yield* fixture;
        const session = yield* chat.personSession;
        const published: NostrEvent[] = [];
        const connection = {
          ...session.connection,
          query: () => Effect.succeed(published.slice(-1)),
          publish: (event: NostrEvent) =>
            Effect.sync(() => {
              published.push(event);
            }),
        };
        const sha256 = "a".repeat(64);
        const target = {
          ...relay,
          blossomUpload: (input: Parameters<typeof relay.blossomUpload>[0]) =>
            Effect.sync(() => {
              expect(input).toMatchObject({ emoji: "bravo", mime: "image/png" });
              expect(input).not.toHaveProperty("groupId");
              return { sha256, size: input.bytes.length };
            }),
        };
        const action = {
          _tag: "setEmoji",
          name: "bravo",
          image: {
            mime: "image/png",
            dataBase64:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9kAAAAASUVORK5CYII=",
          },
        } as const;
        yield* setEmoji(target, { ...session, connection }, action);
        expect(published[0]).toMatchObject({
          kind: EMOJI_KIND,
          content: "",
          tags: [
            ["d", "bravo"],
            ["x", sha256],
            ["m", "image/png"],
          ],
        });
        expect(hasValidSignature(published[0]!)).toBe(true);
        expect(yield* emojiTags(relay, connection, ":bravo: :bravo:")).toEqual([
          ["emoji", "bravo", "https://relay.example.test/" + sha256],
        ]);
        yield* setEmoji(target, { ...session, connection }, { ...action, image: null });
        expect(published[1]).toMatchObject({
          created_at: NOW + 1,
          tags: [["d", "bravo"], ["removed"]],
        });
        expect(yield* readEmoji(connection)).toEqual([]);
      }),
  );
  it.effect("only signed member bot cards register commands and receive signed clicks", () =>
    Effect.gen(function* () {
      const { chat, groupId, fake, settings } = yield* fixture;
      fake.bots.set(CAROL, {
        name: "News",
        ownerId: "p-alice",
        kind: "team",
        host: HOST,
        state: "live",
      });
      yield* fake.addMember(groupId, CAROL);
      const content =
        'Choose\nping:{"commands":[{"name":"news","args":"topic","help":"Show news"}],"buttons":[{"id":"go","label":"Go"}]}';
      const post = botPostCard(content, (yield* settings.getSettings).pingFeatures);
      expect(post.content).toBe("Choose");
      const card = signEvent(CAROL_KEY, {
        kind: KIND.chat,
        tags: [["h", groupId], ...post.tags],
        content: post.content,
        created_at: NOW,
      });
      fake.events.push(card);
      const impostor = signEvent(ALICE_KEY, {
        kind: KIND.chat,
        tags: card.tags.map((tag) => [...tag]),
        content: post.content,
        created_at: NOW,
      });
      fake.events.push(impostor);
      const page = yield* chat.history({ conversation: { _tag: "group", groupId } });
      expect(page.messages.find((m) => m.id === card.id)?.buttons).toEqual([
        { id: "go", label: "Go" },
      ]);
      const click = { _tag: "botAction", groupId, eventId: card.id, button: "go" } as const;
      expect((yield* Effect.flip(chat.act({ ...click, eventId: impostor.id }))).reason).toBe(
        "refused",
      );
      expect((yield* Effect.flip(chat.act({ ...click, button: "other" }))).reason).toBe("refused");
      const result = yield* chat.act(click);
      const reply = fake.events.find((e) => e.id === result.eventId)!;
      expect(reply.pubkey).toBe(ALICE);
      expect(hasValidSignature(reply)).toBe(true);
      expect(reply.tags).toContainEqual(["e", card.id, "", "root"]);
      expect(reply.tags).toContainEqual(["p", CAROL]);
      expect(reply.tags).toContainEqual(["ping_click", card.id, "go"]);
      const run = yield* chat.act({
        _tag: "botCommand",
        groupId,
        bot: CAROL,
        content: "/news bikes",
      });
      expect(fake.events.find((e) => e.id === run.eventId)?.tags).toContainEqual(["p", CAROL]);
      fake.bots.get(CAROL)!.state = "disabled";
      expect((yield* Effect.flip(chat.act(click))).reason).toBe("refused");
    }),
  );
});
