import type { PingFeatures } from "@t3tools/contracts/pingFeatures";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerSettings from "../../serverSettings.ts";
import * as TeamRelay from "../TeamRelay.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import * as PingState from "./PingState.ts";
import { type FakeRelay, memorySecrets, RELAY_URL } from "../../../testkit/TeamRelayFakeRelay.ts";

const ALL_ON = {
  sidebar: true,
  later: true,
  drafts: true,
  scheduledSend: true,
  threads: true,
  notifications: true,
  activity: true,
} satisfies Partial<PingFeatures>;

const ALL_OFF = Object.fromEntries(
  Object.keys(DEFAULT_SERVER_SETTINGS.pingFeatures).map((feature) => [feature, false]),
) as PingFeatures;

/** One of the person's computers: its own key, settings and saved files. */
export const openComputer = (
  fake: FakeRelay,
  key: Uint8Array,
  options: {
    readonly features?: Partial<PingFeatures>;
    readonly files?: Map<string, Uint8Array>;
    readonly isDiskFull?: () => boolean;
    readonly beforeWrite?: (name: string) => Effect.Effect<unknown>;
  } = {},
) => {
  const files = options.files ?? new Map<string, Uint8Array>();
  files.set("team-relay-nostr-key", key);
  const base = Layer.mergeAll(
    fake.http,
    fake.socket,
    ServerSettings.ServerSettingsService.layerTest({
      teamRelayUrl: RELAY_URL,
      pingFeatures: options.features ? { ...ALL_OFF, ...options.features } : ALL_ON,
    }),
    memorySecrets(files, options.isDiskFull, options.beforeWrite),
  );
  return PingState.layer.pipe(
    Layer.provideMerge(TeamRelayChat.layer),
    Layer.provide(TeamRelay.layer),
    Layer.provideMerge(base),
    Layer.fresh,
    Layer.build,
    Effect.map((context) => ({
      ping: Context.get(context, PingState.PingState),
      chat: Context.get(context, TeamRelayChat.TeamRelayChat),
      settings: Context.get(context, ServerSettings.ServerSettingsService),
    })),
  );
};
