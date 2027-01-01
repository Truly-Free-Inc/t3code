import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, MessageId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as KevBinding from "./bots/KevBinding.ts";
import { ServerConfig } from "./config.ts";
import { ownerTurnThreadsLayer } from "./mcp/McpToolAccess.testkit.ts";
import { TEAM_RELAY_KEY_SECRET } from "./teamRelay/nip98.ts";
import { ServerSettingsService } from "./serverSettings.ts";
import { VoiceStudio, layer, audioAttachments } from "./voiceStudio.ts";

import * as Schema from "effect/Schema";
import { VoiceCommand, VoiceAgentResult } from "@t3tools/contracts/voiceStudio";

it.effect(
  "uses the bound owner for human and agent requests and clears Tandem on account changes",
  () => {
    const owner = {
      sessionId: AuthSessionId.make("phone"),
      subject: "one-time-token",
      method: "bearer-access-token" as const,
      scopes: AuthStandardClientScopes,
    };
    const idToken = (sub: string) =>
      `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
    const status = { voice: "af_heart", voices: [], live: true, release: "test", version: 1 };
    let allowed = true;
    const signed: (string | undefined)[] = [];
    const http = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        const bind = request.url.endsWith("/api/v1/kev/bind");
        if (!bind) signed.push(request.headers.authorization);
        const data = bind ? { bindingToken: "binding", expiresIn: 2592000 } : status;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ success: true, data }, { status: bind || allowed ? 200 : 403 }),
          ),
        );
      }),
    );
    const services = layer.pipe(
      Layer.provideMerge(KevBinding.layer),
      Layer.provideMerge([
        ServerSecretStore.layer,
        http,
        ServerSettingsService.layerTest({
          teamRelayTruSphereUrl: "https://trusphere.example.test",
        }),
      ]),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-voice-studio-" })),
      Layer.provide([NodeServices.layer, NodeCrypto.layer]),
    );
    return Effect.gen(function* () {
      const studio = yield* VoiceStudio;
      const binding = yield* KevBinding.KevBinding;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const marker = secrets.get("voice-studio-tandem");
      yield* secrets.set(TEAM_RELAY_KEY_SECRET, new Uint8Array(32).fill(1));
      yield* binding.bind(idToken("first"));
      expect(studio.available(owner)).toBe(true);
      for (const session of [
        { ...owner, subject: "mcp-client" },
        { ...owner, scopes: [] },
      ]) {
        expect(studio.available(session)).toBe(false);
        yield* Effect.flip(studio.execute(session, { op: "status" }));
      }
      yield* studio.execute(owner, { op: "tandem", enabled: true });
      expect(studio.linked()).toBe(true);
      expect(Option.map(yield* marker, (bytes) => new TextDecoder().decode(bytes))).toEqual(
        yield* binding.account,
      );
      expect(yield* studio.agent("thread", { op: "status" })).toMatchObject({ tandem: true });
      yield* Effect.flip(studio.agent("thread", { op: "list", thread: "other" }));
      yield* binding.bind(idToken("second"));
      expect(studio.linked()).toBe(false);
      expect(Option.isNone(yield* marker)).toBe(true);
      yield* studio.execute(owner, { op: "tandem", enabled: true });
      allowed = false;
      yield* Effect.flip(studio.agent("thread", { op: "status" }));
      yield* binding.forget();
      expect(studio.available(owner)).toBe(false);
      expect(studio.linked()).toBe(false);
      expect(Option.isNone(yield* marker)).toBe(true);
      yield* Effect.flip(studio.execute(owner, { op: "status" }));
      yield* Effect.flip(studio.agent("thread", { op: "status" }));
      expect(signed).toHaveLength(4);
      for (const header of signed) expect(header).toMatch(/^Nostr /);
    }).pipe(Effect.provide([services, ownerTurnThreadsLayer(MessageId.make("owner"))]));
  },
);

const isAgentResult = Schema.is(VoiceAgentResult);
it("accepts natural language as supplied and requires permission for a private reference", () => {
  const decode = Schema.decodeUnknownSync(VoiceCommand);
  const design = {
    op: "design",
    thread: "t",
    key: "k",
    takes: 2,
    seed: 45,
    engine: "vox",
    description: "Warm…\n10% brisker",
    language: "English (US)",
    accent: "General American",
    text: "Read aloud",
  };
  expect(decode(design)).toEqual(design);
  expect(() => decode({ ...design, takes: 5 })).toThrow();
  expect(() =>
    decode({
      op: "lock",
      thread: "t",
      engine: "turbo",
      name: "Voice",
      source: { take: "11111111-1111-4111-8111-111111111111" },
      consent: false,
    }),
  ).toThrow();
  expect(isAgentResult({ description: "private", transcript: "private" })).toBe(false);
});
it("offers only audio files in the current thread for reference locking", () => {
  expect(
    audioAttachments([
      { type: "file", id: "a", name: "record.m4a", mimeType: "audio/mp4" },
      { type: "file", id: "b", name: "fake.wav", mimeType: "text/plain" },
    ]),
  ).toEqual([{ id: "a", name: "record.m4a" }]);
});
