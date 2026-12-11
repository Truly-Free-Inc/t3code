import * as Schema from "effect/Schema";

/** `off` wakes proactive bots on their interval as always; `kev` asks a Kev server first. */
export const BotsProactiveGate = Schema.Literals(["off", "kev"]);
export type BotsProactiveGate = typeof BotsProactiveGate.Type;

export const KevEngageThreshold = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
