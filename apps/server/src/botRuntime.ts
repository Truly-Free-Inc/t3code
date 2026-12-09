// How the server wires bots: one BotChannels registry, read by BotService and written by every
// channel adapter. server.ts uses these exact layers, so the composition test exercises them.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotBehaviourRunner from "./bots/BotBehaviourRunner.ts";
import * as BotChannel from "./bots/BotChannel.ts";
import * as BotGateway from "./bots/BotGateway.ts";
import * as BotService from "./bots/BotService.ts";
import * as BotThreads from "./bots/BotThreads.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as TeamRelayBots from "./teamRelay/TeamRelayBots.ts";

// BotChannels comes out with BotService so adapters register with the registry it reads.
const layerBotService = BotService.layer.pipe(
  Layer.provideMerge(BotChannel.layer),
  Layer.provide(
    Layer.mergeAll(
      // Intros, check-ins and proactive work, run once for every bot.
      BotBehaviourRunner.layer,
      BotThreads.layerWithProjections,
      BotGateway.layerLive,
      ProjectionStoreV2.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
    ),
  ),
);

/** BotService and its registry, with its event subscription running. */
export const layerBots = Layer.mergeAll(
  layerBotService,
  Layer.effectDiscard(BotService.BotService.pipe(Effect.flatMap((bots) => bots.start()))).pipe(
    Layer.provide(layerBotService),
  ),
);

/** Team Relay as a bot channel, registered with the BotChannels that BotService reads. */
export const layerTeamRelayBotChannel = Layer.effectDiscard(
  Effect.gen(function* () {
    const relayBots = yield* TeamRelayBots.TeamRelayBots;
    yield* (yield* BotChannel.BotChannels).register(relayBots.channel);
    yield* relayBots.start(yield* BotService.BotService);
  }),
);
