import { describe, expect, it } from "@effect/vitest";

import {
  FORK_ATTRIBUTION,
  FORK_LINKS,
  brandText,
  findUpstreamBrandLeaks,
} from "./installIdentity.ts";

const UPSTREAM = ["T3", "Code"].join(" ");
const UPSTREAM_CONNECT = ["T3", "Connect"].join(" ");
const SITE = ["https://t3", "codes"].join(".");

describe("brandText", () => {
  it("renames the product and its remote-access feature", () => {
    expect(brandText(`${UPSTREAM} settings. Sign in to ${UPSTREAM_CONNECT}.`)).toBe(
      "TruCode settings. Sign in to TruConnect.",
    );
  });

  it("keeps every name the same length so build source maps still line up", () => {
    expect(brandText(UPSTREAM)).toHaveLength(UPSTREAM.length);
    expect(brandText(UPSTREAM_CONNECT)).toHaveLength(UPSTREAM_CONNECT.length);
  });

  it("sends official download, install and docs links to this fork", () => {
    expect(brandText(`curl -fsSL ${SITE}/install.sh | sh`)).toBe(
      `curl -fsSL ${FORK_LINKS.installSh} | sh`,
    );
    expect(brandText(`irm ${SITE}/install.ps1 | iex`)).toBe(`irm ${FORK_LINKS.installPs1} | iex`);
    expect(brandText(`"${SITE}/download"`)).toBe(`"${FORK_LINKS.download}"`);
    expect(brandText(`${SITE}/docs/custom-frontends`)).toBe(
      `${FORK_LINKS.repository}/blob/main/docs/user/custom-frontends.md`,
    );
    expect(brandText(`${SITE}/terms-of-service#liability`)).toBe(FORK_LINKS.license);
    expect(brandText(`Created in [${UPSTREAM}](${SITE}).`)).toBe(
      `Created in [TruCode](${FORK_LINKS.repository}).`,
    );
  });

  it("leaves the hosted app and unrelated hosts alone", () => {
    const hosted = `${["https://app", "t3", "codes"].join(".")}/pair`;
    expect(brandText(hosted)).toBe(hosted);
    expect(brandText("https://t3.codesign.example")).toBe("https://t3.codesign.example");
  });

  it("keeps the attribution line factual", () => {
    expect(FORK_ATTRIBUTION).toContain(UPSTREAM);
    expect(brandText(`About: ${FORK_ATTRIBUTION} ${UPSTREAM}`)).toBe(
      `About: ${FORK_ATTRIBUTION} TruCode`,
    );
  });
});

describe("findUpstreamBrandLeaks", () => {
  it("reports upstream names and official site links", () => {
    const leaks = findUpstreamBrandLeaks(
      `a("${UPSTREAM} updates.");b("${SITE}/privacy-policy");c("${UPSTREAM_CONNECT} devices")`,
    );
    expect(leaks.map((leak) => leak.match)).toEqual([
      UPSTREAM,
      `${SITE}/privacy-policy`,
      UPSTREAM_CONNECT,
    ]);
  });

  it("allows the attribution line and functional endpoints", () => {
    const hosted = ["https://app", "t3", "codes"].join(".");
    expect(
      findUpstreamBrandLeaks(
        `x="${FORK_ATTRIBUTION}";y="${hosted}/pair";z="${SITE}/schema/t3.json"`,
      ),
    ).toEqual([]);
  });

  it("finds nothing in branded text", () => {
    expect(findUpstreamBrandLeaks(brandText(`${UPSTREAM} ${SITE}/download`))).toEqual([]);
  });
});
