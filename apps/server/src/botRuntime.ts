// How the server wires bots: one BotChannels registry, read by BotService and written by every
// channel adapter. server.ts uses these exact layers, so the composition test exercises them.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotBehaviourRunner from "./bots/BotBehaviourRunner.ts";
import * as BotChannel from "./bots/BotChannel.ts";
import * as BotGateway from "./bots/BotGateway.ts";
import * as BotRoutines from "./bots/BotRoutines.ts";
import * as BotService from "./bots/BotService.ts";
import * as BotThreads from "./bots/BotThreads.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as RoutineHooks from "./scheduledTasks/RoutineHooks.ts";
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

// The same BotChannels and routine-hooks slot as BotService and the scheduler: layers memoize.
const layerBotRoutines = BotRoutines.layer.pipe(
  Layer.provide(Layer.mergeAll(BotChannel.layer, ProjectionStoreV2.layer)),
);

/** BotService and its registry, and bots' routines, with their event subscriptions running. */
export const layerBots = Layer.mergeAll(
  layerBotService,
  layerBotRoutines,
  Layer.effectDiscard(BotService.BotService.pipe(Effect.flatMap((bots) => bots.start()))).pipe(
    Layer.provide(layerBotService),
  ),
  Layer.effectDiscard(
    BotRoutines.BotRoutines.pipe(Effect.flatMap((routines) => routines.start())),
  ).pipe(Layer.provide(Layer.merge(layerBotRoutines, RoutineHooks.layerSlot))),
);

/** Team Relay as a bot channel, registered with the BotChannels that BotService reads. */
export const layerTeamRelayBotChannel = Layer.effectDiscard(
  Effect.gen(function* () {
    const relayBots = yield* TeamRelayBots.TeamRelayBots;
    yield* (yield* BotChannel.BotChannels).register(relayBots.channel);
    yield* relayBots.start(yield* BotService.BotService);
  }),
);
