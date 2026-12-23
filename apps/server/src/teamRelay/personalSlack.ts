import {
  PersonalSlackStatus,
  TeamRelayError,
  type PersonalSlackAction,
  type PersonalSlackResult,
  type TeamRelayStatus,
} from "@t3tools/contracts";
import type { SignedHttpClient } from "@t3tools/extension-api/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const root = "/api/v1/connectors/personal/slack";
const beginPath = "/api/v1/connectors/slack/oauth/begin";
// Relay attestations bind the web origin. OAuth tickets come from the paired API issuer.
const slackIssuers = new Map([
  ["https://trusphere.trulyfreehome.com", "https://api-trusphere.trulyfreehome.com"],
  ["https://trusphere-stage.trulyfreehome.com", "https://api-trusphere-stage.trulyfreehome.com"],
]);
const envelope = <S extends Schema.Top>(data: S) =>
  Schema.Struct({ success: Schema.Literal(true), data });
const invalid = () =>
  new TeamRelayError({ reason: "failed", detail: "TruSphere returned an invalid Slack response." });

export function makePersonalSlack(
  status: Effect.Effect<TeamRelayStatus, TeamRelayError>,
  client: SignedHttpClient | undefined,
) {
  const account = Effect.gen(function* () {
    const current = yield* status;
    if (
      !client ||
      current.state !== "connected" ||
      !current.identity?.personId.trim() ||
      !current.identity.email.trim() ||
      current.truSphereBinding?.state !== "bound"
    ) {
      return yield* new TeamRelayError({
        reason: "not-configured",
        detail: "Sign in to Messaging and connect TruSphere in Settings → Messaging first.",
      });
    }
    return client;
  });
  const failure = (error: { readonly status?: number; readonly reason: string }) =>
    new TeamRelayError({
      reason: "refused",
      detail:
        error.status === 404
          ? "Personal Slack access is unavailable on this TruSphere server."
          : error.reason === "sign-in-required" || error.reason === "not-configured"
            ? "Reconnect TruSphere in Settings → Messaging."
            : "TruSphere couldn't complete the Slack request. Try again.",
      ...(error.status === undefined ? {} : { status: error.status }),
    });
  const personalSlack = Effect.fn("TeamRelay.personalSlack")(function* ({
    action,
  }: PersonalSlackAction): Effect.fn.Return<PersonalSlackResult, TeamRelayError> {
    const http = yield* account;
    if (action === "connect") {
      const base = yield* http.baseUrl;
      const { data } = yield* http
        .json(
          { method: "POST", path: root + "/oauth", json: {} },
          envelope(Schema.Struct({ authorizeUrl: Schema.String })),
        )
        .pipe(Effect.mapError(failure));
      const url = URL.parse(data.authorizeUrl);
      if (Option.isNone(base)) return yield* invalid();
      const origin = new URL(base.value).origin;
      if (
        !url ||
        (url.origin !== origin && url.origin !== slackIssuers.get(origin)) ||
        url.pathname !== beginPath ||
        url.username ||
        url.password ||
        url.hash ||
        url.searchParams.size !== 1 ||
        !url.searchParams.get("ticket")
      )
        return yield* invalid();
      return data;
    }
    if (action === "disconnect") {
      const { data } = yield* http
        .json(
          { method: "DELETE", path: root },
          envelope(Schema.Struct({ view: PersonalSlackStatus })),
        )
        .pipe(Effect.mapError(failure));
      return data.view;
    }
    const { data } = yield* http
      .json({ method: "GET", path: root }, envelope(PersonalSlackStatus))
      .pipe(Effect.mapError(failure));
    return data;
  });
  return personalSlack;
}
