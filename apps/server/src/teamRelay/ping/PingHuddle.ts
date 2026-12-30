/**
 * Who is in a huddle, how clients connect, and the huddle's message. Media never comes here. Nothing
 * is kept on disk: after a restart clients come back with the huddle they were in.
 */
import {
  PING_HUDDLE_HEARTBEAT_MS,
  PING_HUDDLE_MAX_PEOPLE,
  PING_HUDDLE_RING_MS,
  type PingHuddleAction,
  type PingHuddleEvent,
  type PingHuddleJoinInput,
  type PingHuddleMedia,
  type PingHuddleParticipant,
  type PingHuddleRef,
  type PingHuddleRing,
  type PingHuddlesState,
} from "@t3tools/contracts/pingHuddle";
import { TeamRelayError } from "@t3tools/contracts/teamRelay";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSettings from "../../serverSettings.ts";
import { hasValidSignature, KIND, type NostrEvent } from "../nostr.ts";
import * as TeamRelayChat from "../TeamRelayChat.ts";
import {
  buildNotice,
  buildSignals,
  comesFirst,
  huddleSummary,
  makeHuddleRegistry,
  readSignal,
  type EndedHuddle,
  type HeardSignal,
  type HuddleNoticeType,
} from "./PingHuddleSignals.ts";

export class PingHuddle extends Context.Service<
  PingHuddle,
  {
    /** Every huddle and ring this person can see, whole again on each change. */
    readonly huddles: Stream.Stream<PingHuddlesState, TeamRelayError>;
    /** The client is in the huddle until this stream ends. */
    readonly join: (input: PingHuddleJoinInput) => Stream.Stream<PingHuddleEvent, TeamRelayError>;
    readonly act: (action: PingHuddleAction) => Effect.Effect<void, TeamRelayError>;
  }
>()("t3/teamRelay/ping/PingHuddle") {}

const refused = (detail: string) => new TeamRelayError({ reason: "refused", detail });
const turnedOff = new TeamRelayError({
  reason: "disabled",
  detail: "Turn this Ping feature on in Settings → Labs first.",
});
const unsupported = refused("Huddles aren't available on this relay yet.");
const full = refused(
  `This huddle is full. Everyone sends to everyone, so it holds ${PING_HUDDLE_MAX_PEOPLE} people; more needs a media server, which Ping doesn't have.`,
);

/** The relay's words for a kind it doesn't take. */
const isUnsupported = (error: TeamRelayError) =>
  error.reason === "refused" && /^kind \d+ is not accepted/.test(error.detail);

const RETRY_CAP_MS = 60_000;
/** A client whose connection dropped may come back this long without anyone noticing. */
const RETURN_WITHIN_MS = 15_000;
/** Whoever is in the conversation's huddle already answers a `join` well within this. */
const ANNOUNCE_AFTER = "1 second";

interface Session {
  readonly id: string;
  readonly groupId: string;
  huddle: PingHuddleRef;
  readonly joinedAt: number;
  media: PingHuddleMedia;
  events: Queue.Queue<PingHuddleEvent, TeamRelayError | Cause.Done>;
  /** Since when no client has the stream open. */
  detachedAt: number | null;
  /** What to send at `dueAt`: `join` makes everyone else say they are there. */
  due: "join" | "heartbeat";
  dueAt: number;
  /** Heartbeats in a row the relay refused. */
  refusals: number;
  /** The participants the client has. */
  told: ReadonlyArray<PingHuddleParticipant>;
}

interface Link {
  readonly person: TeamRelayChat.PersonSession;
  /** This person's computers. */
  readonly keys: ReadonlyArray<string>;
  readonly scope: Scope.Closeable;
  lost: boolean;
}

const make = Effect.gen(function* () {
  const chat = yield* TeamRelayChat.TeamRelayChat;
  const settings = yield* ServerSettings.ServerSettingsService;
  const layerScope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const wakes = yield* Queue.sliding<void>(1);
  const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);

  const registry = makeHuddleRegistry();
  const sessions = new Map<string, Session>();
  const rings = new Map<string, PingHuddleRing>();
  let link: Link | null = null;
  /** The last connection's key. */
  let me: string | null = null;
  let relayRefuses = false;
  let listenedOn: TeamRelayChat.PersonSession["connection"] | null = null;
  let watchers = 0;
  let failures = 0;
  let retryAt = 0;
  let lostAt = Number.NEGATIVE_INFINITY;

  const state = yield* SubscriptionRef.make<PingHuddlesState>({
    me,
    isUnsupported: false,
    huddles: [],
    rings: [],
  });
  /** Tells clients what changed; most heartbeats change nothing. */
  const publishState = Effect.suspend(() => {
    const next = {
      me,
      isUnsupported: relayRefuses,
      huddles: registry.list(),
      rings: [...rings.values()],
    };
    return SubscriptionRef.get(state).pipe(
      Effect.flatMap((held) =>
        Equal.equals(held, next) ? Effect.void : SubscriptionRef.set(state, next),
      ),
    );
  });

  const isOn = settings.getSettings.pipe(
    Effect.map((value) => value.pingFeatures.huddles),
    Effect.orElseSucceed(() => false),
  );
  const requireOn = isOn.pipe(Effect.flatMap((on) => (on ? Effect.void : Effect.fail(turnedOff))));
  const inBackground = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.ignore, Effect.forkIn(layerScope), Effect.asVoid);

  const closeLink = Effect.suspend(() => {
    const closing = link;
    link = null;
    return closing ? Scope.close(closing.scope, Exit.void) : Effect.void;
  }).pipe(Effect.uninterruptible);

  const backOff = Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      if (now >= retryAt) retryAt = now + Math.min(1_000 * 2 ** failures++, RETRY_CAP_MS);
    }),
  );

  // The huddle's message

  const namesOf = (people: ReadonlyArray<string>) =>
    chat.overview.pipe(
      Effect.map((overview) => {
        const known = new Map(overview.people.map((person) => [person.pubkey, person]));
        const ids = new Set(people.map((key) => known.get(key)?.sameAs ?? key));
        return [...ids].map((key) => known.get(key)?.displayName ?? "Someone");
      }),
    );

  /** Says in the conversation that it is over: in its message, or under it when that isn't ours. */
  const summarize = Effect.fn("PingHuddle.summarize")(function* ({
    groupId,
    huddle,
    people,
  }: EndedHuddle) {
    const { rootId, startedAt, startedBy } = huddle;
    if (!rootId) return;
    const now = yield* Clock.currentTimeMillis;
    const summary = huddleSummary(now - startedAt, yield* namesOf(people));
    if (startedBy !== me) {
      yield* chat.act({ _tag: "post", groupId, rootId, content: summary });
      return;
    }
    const [starter] = yield* namesOf([startedBy]);
    yield* chat.act({
      _tag: "edit",
      groupId,
      eventId: rootId,
      content: `${starter} started a huddle. ${summary}`,
    });
  });

  const onEnded = (ended: EndedHuddle) => {
    rings.delete(`${ended.groupId}/${ended.huddle.huddleId}`);
    // Nobody wrote the summary: they all vanished, or the last two left at the same moment.
    return !ended.isSummarized && ended.huddle.startedBy === me
      ? inBackground(summarize(ended))
      : Effect.void;
  };

  // Sending

  const address = (person: TeamRelayChat.PersonSession, groupId: string, huddleId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((nowMs) => ({ secretKey: person.secretKey, groupId, huddleId, nowMs })),
    );

  const noticeOf = (session: Session, isLast?: boolean) => ({
    huddle: session.huddle,
    session: session.id,
    joinedAt: session.joinedAt,
    media: session.media,
    people: [...(registry.find(session.groupId, session.huddle.huddleId)?.people ?? [])],
    ...(isLast ? { isLast } : {}),
  });

  const sendNotice = Effect.fnUntraced(function* (
    { person }: Link,
    session: Session,
    type: HuddleNoticeType,
    options: { readonly to?: string; readonly isLast?: boolean } = {},
  ) {
    const event = buildNotice(
      yield* address(person, session.groupId, session.huddle.huddleId),
      type,
      noticeOf(session, options.isLast),
      options.to ?? null,
    );
    yield* person.connection.publish(event).pipe(
      Effect.catchTags({
        TeamRelayError: (error) => {
          if (!isUnsupported(error)) return Effect.fail(error);
          relayRefuses = true;
          return publishState.pipe(Effect.andThen(Effect.fail(unsupported)));
        },
      }),
    );
  });

  /** Takes the session out here. `leave` tells the others. */
  const remove = Effect.fn("PingHuddle.remove")(function* (
    session: Session,
    exit: Exit.Exit<void, TeamRelayError>,
  ) {
    if (!sessions.delete(session.id)) return null;
    const now = yield* Clock.currentTimeMillis;
    const notice = { v: 1 as const, ...noticeOf(session, true) };
    const ended = registry.hear(
      { _tag: "notice", type: "leave", groupId: session.groupId, from: me ?? "", notice },
      now,
    );
    yield* Exit.isSuccess(exit)
      ? Queue.end(session.events)
      : Queue.failCause(session.events, exit.cause);
    yield* publishState;
    return ended;
  });

  const leave = Effect.fn("PingHuddle.leave")(function* (
    session: Session,
    exit: Exit.Exit<void, TeamRelayError> = Exit.void,
  ) {
    if (!sessions.has(session.id)) return;
    const ended = yield* remove(session, exit);
    if (link && !link.lost)
      yield* Effect.ignore(sendNotice(link, session, "leave", { isLast: ended !== null }));
    if (ended) yield* inBackground(summarize(ended));
  }, Effect.uninterruptible);

  // What a session's client is told

  const tellJoined = (session: Session) =>
    Queue.offer(session.events, {
      _tag: "joined",
      huddle: session.huddle,
      joinedAt: session.joinedAt,
    });

  /** Brings this conversation's sessions up to date with what was heard. */
  const settle = Effect.fnUntraced(function* (groupId: string) {
    const now = yield* Clock.currentTimeMillis;
    for (const session of [...sessions.values()].filter((item) => item.groupId === groupId)) {
      const first = registry.current(groupId);
      if (!first) continue;
      const isMoving =
        first.huddle.huddleId !== session.huddle.huddleId &&
        comesFirst(first.huddle, session.huddle);
      if (isMoving) {
        const { rootId, startedBy } = session.huddle;
        // Two started at once. This one's message has nothing under it that lasts.
        if (rootId && startedBy === me)
          yield* inBackground(chat.act({ _tag: "delete", groupId, eventId: rootId }));
        session.huddle = first.huddle;
        session.due = "join";
        session.dueAt = now;
        registry.hear(
          {
            _tag: "notice",
            type: "join",
            groupId,
            from: me ?? "",
            notice: { v: 1, ...noticeOf(session) },
          },
          now,
        );
        yield* tellJoined(session);
        yield* wake;
      }
      const participants =
        registry.list().find(({ huddle }) => huddle.huddleId === session.huddle.huddleId)
          ?.participants ?? [];
      const known = registry.find(groupId, session.huddle.huddleId);
      if (known?.huddle.rootId && known.huddle.rootId !== session.huddle.rootId) {
        session.huddle = known.huddle;
        yield* tellJoined(session);
      }
      if (
        participants.findIndex(({ sessionId }) => sessionId === session.id) >=
        PING_HUDDLE_MAX_PEOPLE
      ) {
        // Several came in for the last place.
        yield* inBackground(leave(session, Exit.fail(full)));
        continue;
      }
      if (Equal.equals(participants, session.told)) continue;
      session.told = participants;
      yield* Queue.offer(session.events, { _tag: "participants", participants });
    }
    yield* publishState;
  });

  /** Says this session is there, to this server first and then to everyone. */
  const announce = Effect.fnUntraced(function* (current: Link, session: Session) {
    const now = yield* Clock.currentTimeMillis;
    const type = session.due;
    registry.hear(
      {
        _tag: "notice",
        type,
        groupId: session.groupId,
        from: current.person.me,
        notice: { v: 1, ...noticeOf(session) },
      },
      now,
    );
    session.due = "heartbeat";
    session.dueAt = now + PING_HUDDLE_HEARTBEAT_MS;
    yield* settle(session.groupId);
    if (!sessions.has(session.id)) return;
    yield* sendNotice(current, session, type).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          session.due = type;
          session.dueAt = now;
        }),
      ),
    );
    session.refusals = 0;
  });

  // Listening. It runs on the connection's reader, so nothing here may wait for the relay.

  const hearNotice = Effect.fnUntraced(function* (
    signal: Extract<HeardSignal, { _tag: "notice" }>,
    keys: ReadonlyArray<string>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const { type, groupId, from, notice } = signal;
    const key = `${groupId}/${notice.huddle.huddleId}`;
    const isMine = keys.includes(from);
    const here = [...sessions.values()].filter((session) => session.groupId === groupId);
    if (type === "decline") {
      if (isMine) rings.delete(key);
      else
        for (const session of here)
          if (session.huddle.huddleId === notice.huddle.huddleId)
            yield* Queue.offer(session.events, { _tag: "declined", pubkey: from });
      return yield* publishState;
    }
    const ended = registry.hear(type === "ring" ? { ...signal, type: "heartbeat" } : signal, now);
    if (type === "ring" && !isMine) {
      const isIn = registry
        .find(groupId, notice.huddle.huddleId)
        ?.sessions.values()
        .some(({ pubkey }) => keys.includes(pubkey));
      if (!isIn) rings.set(key, { groupId, huddle: notice.huddle, from, at: now });
    } else if (isMine && type !== "leave") rings.delete(key);
    if (type === "join") for (const session of here) session.dueAt = now;
    if (ended) yield* onEnded(ended);
    yield* settle(groupId);
    yield* wake;
  });

  const receive = (current: Link) => (event: NostrEvent) =>
    Effect.gen(function* () {
      const { me: own, secretKey } = current.person;
      if (event.kind !== KIND.huddleSignal || !hasValidSignature(event)) return;
      const signal = readSignal(event, own, secretKey);
      if (!signal) return;
      if (signal._tag === "notice")
        // What this server sent itself comes back too.
        return signal.from === own ? undefined : yield* hearNotice(signal, current.keys);
      const { from, sealed, groupId } = signal;
      const session = sessions.get(sealed.to);
      if (session?.groupId !== groupId || registry.ownerOf(groupId, sealed.from) !== from) return;
      yield* Queue.offer(session.events, {
        _tag: "signal",
        from: { pubkey: from, sessionId: sealed.from },
        signal: sealed.signal,
      });
    });

  const failAll = Effect.fnUntraced(function* (error: TeamRelayError) {
    yield* Effect.forEach([...sessions.values()], (session) => leave(session, Exit.fail(error)), {
      discard: true,
    });
  });
  const forgetAll = Effect.suspend(() => {
    registry.clear();
    rings.clear();
    return publishState;
  });

  /** The person's relay connection with this listening on it, opened if need be. */
  const connected = Effect.gen(function* () {
    // First, so that nothing connects for a feature that is off.
    yield* requireOn;
    const person = yield* chat.personSession;
    if (link && !link.lost && link.person.connection === person.connection) return link;
    yield* closeLink;
    if (me !== null && me !== person.me) {
      yield* failAll(refused("This computer now uses another Ping account."));
      yield* forgetAll;
    }
    const keys = yield* person.keys.pipe(Effect.orElseSucceed(() => [person.me]));
    if (listenedOn !== person.connection) relayRefuses = false;
    listenedOn = person.connection;
    const opening: Link = { person, keys, scope: yield* Scope.fork(layerScope), lost: false };
    const lose = (reason?: TeamRelayError) =>
      Effect.suspend(() => {
        opening.lost = true;
        relayRefuses ||= reason !== undefined && isUnsupported(reason);
        return Clock.currentTimeMillis.pipe(
          Effect.tap((now) => Effect.sync(() => (lostAt = now))),
          Effect.andThen(backOff),
          Effect.andThen(publishState),
          Effect.andThen(wake),
        );
      });
    yield* person.connection
      .subscribe("ping-huddles", [{ kinds: [KIND.huddleSignal], limit: 0 }], receive(opening), lose)
      .pipe(
        Effect.andThen(
          person.connection.closed.pipe(Effect.andThen(lose()), Effect.forkIn(opening.scope)),
        ),
        Scope.provide(opening.scope),
      );
    link = opening;
    me = person.me;
    const now = yield* Clock.currentTimeMillis;
    if (now > lostAt + 2 * RETRY_CAP_MS) failures = 0;
    registry.restartClock(now);
    for (const session of sessions.values()) {
      session.due = "join";
      session.dueAt = now;
    }
    yield* publishState;
    yield* wake;
    return opening;
  }).pipe(lock.withPermits(1));

  // The loop

  const isOwn = (sessionId: string) => sessions.has(sessionId);

  /** Does what there is to do now, and answers when to look again if nothing wakes it before. */
  const tend = Effect.fn("PingHuddle.tend")(function* () {
    if (!(yield* isOn)) {
      yield* failAll(turnedOff);
      yield* closeLink.pipe(lock.withPermits(1));
      yield* forgetAll;
      return Number.POSITIVE_INFINITY;
    }
    const start = yield* Clock.currentTimeMillis;
    for (const session of sessions.values())
      if (session.detachedAt !== null && start >= session.detachedAt + RETURN_WITHIN_MS)
        yield* leave(session);
    if (watchers === 0 && sessions.size === 0) {
      yield* closeLink.pipe(lock.withPermits(1));
      yield* forgetAll;
      return Number.POSITIVE_INFINITY;
    }
    const returns = [...sessions.values()].flatMap(({ detachedAt }) =>
      detachedAt === null ? [] : [detachedAt + RETURN_WITHIN_MS],
    );
    if (start < retryAt) return Math.min(retryAt, ...returns);
    const current = yield* connected;
    for (const session of sessions.values()) {
      const now = yield* Clock.currentTimeMillis;
      if (now < session.dueAt) continue;
      yield* announce(current, session).pipe(
        Effect.catchIf(
          (error) => error.reason === "refused",
          (error) => {
            // Once may be a relay that is short of time; twice in a row it means it.
            if (error === unsupported || ++session.refusals >= 2)
              return leave(session, Exit.fail(error));
            session.dueAt = now + 2_000;
            return Effect.void;
          },
        ),
      );
    }
    const now = yield* Clock.currentTimeMillis;
    const ended = registry.expire(now, isOwn);
    yield* Effect.forEach(ended, onEnded, { discard: true });
    for (const [key, ring] of rings) if (now >= ring.at + PING_HUDDLE_RING_MS) rings.delete(key);
    yield* Effect.forEach(new Set([...sessions.values()].map((s) => s.groupId)), settle, {
      discard: true,
    });
    yield* publishState;
    return Math.min(
      registry.nextExpiry(isOwn),
      ...returns,
      ...[...sessions.values()].map((session) => session.dueAt),
      ...[...rings.values()].map((ring) => ring.at + PING_HUDDLE_RING_MS),
    );
  });

  yield* tend().pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        // An expected failure is the relay being away. Causes here never hold a signal.
        (Cause.hasDies(cause) ? Effect.logError("Ping huddles failed", cause) : Effect.void).pipe(
          Effect.andThen(backOff),
          Effect.map(() => retryAt),
        ),
    ),
    Effect.flatMap((at) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          at === Number.POSITIVE_INFINITY
            ? Queue.take(wakes)
            : Queue.take(wakes).pipe(Effect.timeoutOption(Math.max(0, at - now))),
        ),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );
  const settingsChanges = yield* settings.subscribeChanges;
  yield* settingsChanges.pipe(
    Stream.runForEach(() => wake),
    Effect.forkScoped,
  );

  // Calls

  const huddles: PingHuddle["Service"]["huddles"] = Stream.unwrap(
    Effect.gen(function* () {
      yield* connected;
      yield* Effect.acquireRelease(Effect.sync(() => watchers++).pipe(Effect.andThen(wake)), () =>
        Effect.sync(() => watchers--).pipe(Effect.andThen(wake)),
      );
      return SubscriptionRef.changes(state);
    }),
  );

  /** Posts the message whose thread is the huddle's chat, unless it joined an earlier huddle. */
  const postRoot = Effect.fn("PingHuddle.postRoot")(function* (session: Session) {
    const { groupId, huddle } = session;
    yield* Effect.sleep(ANNOUNCE_AFTER);
    const known = () => registry.find(groupId, huddle.huddleId);
    if (!known()) return;
    const [starter] = yield* namesOf([huddle.startedBy]);
    yield* Effect.gen(function* () {
      // In an announcement channel only admins may post; the huddle then has no thread.
      const { eventId } = yield* chat.act({
        _tag: "post",
        groupId,
        content: `${starter} started a huddle`,
      });
      if (!eventId) return;
      const held = known();
      if (!held) return yield* Effect.asVoid(chat.act({ _tag: "delete", groupId, eventId }));
      held.huddle = { ...held.huddle, rootId: eventId };
      session.dueAt = yield* Clock.currentTimeMillis;
      yield* settle(groupId);
      yield* wake;
    }).pipe(Effect.uninterruptible);
  });

  const attach = Effect.fnUntraced(function* (input: PingHuddleJoinInput) {
    const current = yield* connected;
    const now = yield* Clock.currentTimeMillis;
    const events = yield* Queue.unbounded<PingHuddleEvent, TeamRelayError | Cause.Done>();
    const held = sessions.get(input.sessionId);
    if (held) {
      if (held.groupId !== input.groupId) return yield* refused("That session is in use.");
      yield* Queue.end(held.events);
      Object.assign(held, { events, detachedAt: null, media: input.media, dueAt: now, told: [] });
      yield* tellJoined(held);
      yield* settle(held.groupId);
      yield* wake;
      return held;
    }
    const { groupId } = input;
    const isBack = input.joinedAt !== null && input.huddle !== null;
    const known =
      (input.huddle && registry.find(groupId, input.huddle.huddleId)) ?? registry.current(groupId);
    if (!isBack && known && known.sessions.size >= PING_HUDDLE_MAX_PEOPLE) return yield* full;
    const isNew = !known && !isBack;
    const session: Session = {
      id: input.sessionId,
      groupId,
      huddle: known?.huddle ??
        (isBack ? input.huddle : null) ?? {
          huddleId: input.sessionId,
          startedAt: now,
          startedBy: current.person.me,
        },
      joinedAt: input.joinedAt ?? now,
      media: input.media,
      events,
      detachedAt: null,
      due: "join",
      dueAt: now,
      refusals: 0,
      told: [],
    };
    sessions.set(session.id, session);
    rings.delete(`${groupId}/${session.huddle.huddleId}`);
    yield* tellJoined(session);
    // Here and not in the loop, so that whoever joins hears why it was refused.
    yield* announce(current, session).pipe(Effect.onError(() => remove(session, Exit.void)));
    // Meanwhile it may have joined one that started just before.
    if (isNew && session.huddle.huddleId === session.id) yield* inBackground(postRoot(session));
    yield* wake;
    return session;
  });

  const join: PingHuddle["Service"]["join"] = (input) =>
    Stream.unwrap(
      Effect.acquireRelease(
        attach(input).pipe(Effect.map((session) => [session, session.events] as const)),
        ([session, events]) =>
          Effect.gen(function* () {
            // It left, or the client is back already on another stream.
            if (sessions.get(session.id) !== session || session.events !== events) return;
            session.detachedAt = yield* Clock.currentTimeMillis;
            yield* wake;
          }),
      ).pipe(Effect.map(([, events]) => Stream.fromQueue(events))),
    );

  const act: PingHuddle["Service"]["act"] = Effect.fn("PingHuddle.act")(function* (action) {
    yield* requireOn;
    if (action._tag === "decline") {
      const key = `${action.groupId}/${action.huddleId}`;
      const ring = rings.get(key);
      rings.delete(key);
      yield* publishState;
      if (!ring) return;
      const { person } = yield* connected;
      const at = yield* address(person, action.groupId, action.huddleId);
      const notice = {
        huddle: ring.huddle,
        session: action.huddleId,
        joinedAt: at.nowMs,
        media: { audio: false, video: false, screenSince: null },
        people: [],
      };
      // The second one stops the ringing on this person's other computers.
      for (const to of [ring.from, person.me])
        yield* person.connection.publish(buildNotice(at, "decline", notice, to));
      return;
    }
    const session = sessions.get(action.sessionId);
    if (action._tag === "leave") return session ? yield* leave(session) : undefined;
    if (!session) return yield* refused("You aren't in this huddle any more.");
    const current = yield* connected;
    switch (action._tag) {
      case "media": {
        session.media = action.media;
        return yield* announce(current, session);
      }
      case "ring": {
        for (const to of new Set(action.people))
          yield* sendNotice(current, session, "ring", { to });
        return;
      }
      case "signal": {
        const { to, signal } = action;
        if (registry.ownerOf(session.groupId, to.sessionId) !== to.pubkey)
          return yield* refused("They left the huddle.");
        const local = sessions.get(to.sessionId);
        // Two clients of this server need no relay to find each other.
        if (local) {
          yield* Queue.offer(local.events, {
            _tag: "signal",
            from: { pubkey: current.person.me, sessionId: session.id },
            signal,
          });
          return;
        }
        const events = buildSignals(
          yield* address(current.person, session.groupId, session.huddle.huddleId),
          to.pubkey,
          { from: session.id, to: to.sessionId, signal },
        );
        if (!events)
          return yield* new TeamRelayError({
            reason: "too-large",
            detail: "This device's call setup is too big for the relay.",
          });
        yield* Effect.forEach(events, current.person.connection.publish, { discard: true });
      }
    }
  });

  return PingHuddle.of({ huddles, join, act });
});

export const layer = Layer.effect(PingHuddle, make);
