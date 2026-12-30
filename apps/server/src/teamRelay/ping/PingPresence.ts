/**
 * Do Not Disturb and Away follow the person: each of their computers keeps its own settings, and
 * this keeps those and the `availability` entry of the `notifications` document the same.
 * Everything else goes on reading the settings. It works only while the `notifications` flag is on.
 */
import { pingStateValue, type PingAvailability } from "@t3tools/contracts/pingState";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import * as PingState from "./PingState.ts";

/** Do Not Disturb is off once its end has passed, whichever computer notices first. */
const current = (value: PingAvailability, now: number): PingAvailability =>
  !value.dnd || (value.dndFromStatus?.until != null && Date.parse(value.dndFromStatus.until) <= now)
    ? { dnd: false, dndFromStatus: null, away: value.away }
    : value;

const settingOf = (settings: ServerSettingsValue): PingAvailability => ({
  dnd: settings.messagingDoNotDisturb,
  dndFromStatus: settings.messagingDoNotDisturbFromStatus,
  away: settings.messagingAway,
});

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const state = yield* PingState.PingState;
  /**
   * What the setting was when it last matched the document, so a difference tells which of the two
   * the person changed. Null while the flag is off.
   */
  let agreed: PingAvailability | null = null;

  const save = (value: PingAvailability, first: boolean) =>
    state.update({
      doc: "notifications",
      changes: [{ id: "availability", value }],
      ...(first ? { import: true as const } : {}),
    });

  const match = Effect.fn("PingPresence.match")(function* () {
    const values = yield* settings.getSettings;
    if (!values.pingFeatures.notifications) {
      agreed = null;
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const here = current(settingOf(values), now);
    agreed ??= here;
    if (!Equal.equals(here, agreed)) {
      yield* save(here, false);
      agreed = here;
      return;
    }
    const entries = yield* state.held("notifications");
    if (!entries) return;
    const shared = pingStateValue(entries, "availability");
    if (!shared) {
      if (here.dnd || here.away) yield* save(here, true);
      return;
    }
    const there = current(shared, now);
    if (Equal.equals(there, here)) return;
    yield* settings.updateSettings({
      messagingDoNotDisturb: there.dnd,
      messagingDoNotDisturbFromStatus: there.dndFromStatus,
      messagingAway: there.away,
    });
    agreed = there;
  });

  const changes = yield* settings.subscribeChanges;
  yield* settings.ready.pipe(
    Effect.ignore,
    Effect.andThen(
      Stream.succeed(undefined).pipe(
        Stream.merge(Stream.map(changes, () => undefined)),
        Stream.merge(state.heard),
        Stream.runForEach(() =>
          match().pipe(
            // The next connection tries again: until then the two still differ.
            Effect.catchTags({ TeamRelayError: () => Effect.void }),
            Effect.catch((error) =>
              Effect.logWarning("Couldn't match Do Not Disturb and Away between computers", {
                error,
              }),
            ),
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});

export const layer = Layer.effectDiscard(make);
