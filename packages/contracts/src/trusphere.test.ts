import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  TruSphereHostEnrollment,
  TruSpherePushDevice,
  TruSpherePushDispatch,
  TruSphereSignInResult,
  TruSphereSignInStart,
  TruSphereStepUpBinding,
} from "./trusphere.ts";

const decodeSignInStart = Schema.decodeUnknownSync(TruSphereSignInStart);
const KEY = "a".repeat(64);
const CLIENT_SESSION = "client-session-0001";
const roundTrips = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: unknown) => {
  const decoded = Schema.decodeUnknownSync(schema)(value);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(value);
};

describe("TruSphere contracts", () => {
  it("binds a sign-in to purpose, environment, key and client session", () => {
    const start = {
      purpose: "stepUp",
      transport: "https_code",
      envId: "env-1",
      pubkey: KEY,
      clientSessionId: CLIENT_SESSION,
      state: "s1",
    };
    roundTrips(TruSphereSignInStart, start);
    expect(() => decodeSignInStart({ ...start, clientSessionId: "short" })).toThrow();
    roundTrips(TruSphereSignInResult, {
      purpose: "bind",
      idToken: "token",
      claims: {
        personId: "p1",
        email: "ann@example.com",
        displayName: "Ann",
        department: null,
        roles: ["EMPLOYEE"],
        botMaker: false,
      },
    });
    roundTrips(TruSphereStepUpBinding, {
      sessionId: "s1",
      officerPersonId: "p1",
      relayPubkey: KEY,
      clientSessionId: CLIENT_SESSION,
      expiresAt: "2026-12-11T01:00:00Z",
    });
  });

  it("round-trips host enrollment and opaque push", () => {
    roundTrips(TruSphereHostEnrollment, {
      hostPubkey: KEY,
      kind: "trusphere_always_on",
      label: "TruSphere Always-On",
      ownerPersonId: "p1",
      enrollmentToken: "t1",
      proof: "b".repeat(128),
    });
    roundTrips(TruSpherePushDevice, {
      platform: "apns",
      token: "tok",
      deviceId: "d1",
      relayUrl: "wss://relay.example",
      pubkey: KEY,
      preferences: {
        previewMode: "sender_only",
        dnd: { enabled: true, start: "22:00", end: "07:00", tz: "America/Denver" },
        keywords: ["outage"],
      },
    });
    roundTrips(TruSpherePushDispatch, {
      relayUrl: "wss://relay.example",
      eventId: "c".repeat(64),
      recipientPubkeys: [KEY],
      conversationKey: `c:${KEY}`,
      reason: "dm",
      confidential: true,
    });
  });
});
