/**
 * Do Not Disturb and Away follow the person: each of their computers keeps its own settings, and
 * this keeps those and the `dnd` and `away` entries of the `notifications` document the same.
 * Everything else goes on reading the settings. It works only while the `notifications` flag is on.
 */
import {
  pingStateValue,
  type PingDoNotDisturb,
  type PingStateChange,
} from "@t3tools/contracts/pingState";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import * as PingState from "./PingState.ts";

/** Do Not Disturb is off once its end has passed, whichever computer notices first. */
const current = (value: PingDoNotDisturb, now: number): PingDoNotDisturb =>
  !value.on || (value.fromStatus?.until != null && Date.parse(value.fromStatus.until) <= now)
    ? { on: false, fromStatus: null }
    : value;

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const state = yield* PingState.PingState;
  /**
   * What the settings were when they last matched the document, so a difference tells which of the
   * two the person changed. Null while the flag is off.
   */
  let agreed: { readonly dnd: PingDoNotDisturb; readonly away: boolean } | null = null;

  const save = (changes: ReadonlyArray<PingStateChange<"notifications">>, first: boolean) =>
    state.update({ doc: "notifications", changes, ...(first ? { import: true as const } : {}) });

  const match = Effect.fn("PingPresence.match")(function* () {
    const values = yield* settings.getSettings;
    if (!values.pingFeatures.notifications) {
      agreed = null;
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    const here = {
      dnd: current(
        { on: values.messagingDoNotDisturb, fromStatus: values.messagingDoNotDisturbFromStatus },
        now,
      ),
      away: values.messagingAway,
    };
    const dnd = { id: "dnd" as const, value: here.dnd };
    const away = { id: "away" as const, value: { away: here.away } };
    // An end that passed is no choice of the person's: another computer may have a later one.
    agreed = agreed ? { ...agreed, dnd: current(agreed.dnd, now) } : here;
    const chosen = [
      ...(Equal.equals(here.dnd, agreed.dnd) ? [] : [dnd]),
      ...(here.away === agreed.away ? [] : [away]),
    ];
    if (chosen.length > 0) {
      yield* save(chosen, false);
      agreed = here;
    }
    const entries = yield* state.held("notifications");
    if (!entries) return;
    const shared = {
      dnd: pingStateValue(entries, "dnd"),
      away: pingStateValue(entries, "away"),
    };
    const unsaid = [
      ...(!shared.dnd && here.dnd.on ? [dnd] : []),
      ...(!shared.away && here.away ? [away] : []),
    ];
    if (unsaid.length > 0) yield* save(unsaid, true);
    const there = {
      dnd: shared.dnd ? current(shared.dnd, now) : here.dnd,
      away: shared.away?.away ?? here.away,
    };
    if (Equal.equals(there, here)) return;
    yield* settings.updateSettings({
      messagingDoNotDisturb: there.dnd.on,
      messagingDoNotDisturbFromStatus: there.dnd.fromStatus,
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
