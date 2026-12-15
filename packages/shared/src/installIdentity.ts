// This fork runs beside the official T3 Code install on one machine, so every name the two
// would otherwise share (home, app identity, URL scheme, service, CLI, port, releases) lives here.
export const INSTALL_IDENTITY = {
  productName: "TruCode",
  /** Upstream's remote-access service name; same length as upstream's so build maps stay valid. */
  connectProductName: "TruConnect",
  homeDirName: ".trucode",
  cliBinName: "trucode",
  appId: "com.trulyfree.trucode",
  urlScheme: "trucode",
  devUrlScheme: "trucode-dev",
  userDataDirName: "trucode",
  devUserDataDirName: "trucode-dev",
  serviceName: "trucode",
  launchdLabel: "com.trulyfree.trucode.service",
  defaultPort: 4773,
  releaseRepository: "Truly-Free-Inc/t3code",
  /**
   * The phone app ships to the stores as TruHub. Store IDs are permanent, so it got the platform
   * name before its first upload. Desktop, CLI and server keep the TruCode names above until their
   * rename ships with a migration for app IDs and data folders.
   */
  mobileProductName: "TruHub",
  mobileAppId: "com.trulyfree.truhub",
  /** TruCode isn't on npm, so servers update with the app from releaseRepository, never npm's `t3`. */
  npmPackage: null as string | null,
  /** Telemetry needs T3CODE_TELEMETRY_KEY, which TruCode builds don't ship, so its notices stay hidden. */
  collectsUsageData: false,
} as const;

/** Where this fork's users go instead of upstream's site. */
export const FORK_LINKS = {
  repository: `https://github.com/${INSTALL_IDENTITY.releaseRepository}`,
  download: `https://github.com/${INSTALL_IDENTITY.releaseRepository}/releases/latest`,
  installSh: `https://raw.githubusercontent.com/${INSTALL_IDENTITY.releaseRepository}/main/scripts/install.sh`,
  installPs1: `https://raw.githubusercontent.com/${INSTALL_IDENTITY.releaseRepository}/main/scripts/install.ps1`,
  // The MIT license holds the fork's warranty and liability terms.
  license: `https://github.com/${INSTALL_IDENTITY.releaseRepository}/blob/main/LICENSE`,
  // TruHub has no public store listing and TruCode, which sends no telemetry, has no privacy
  // policy page, so the app hides the links that would lead to upstream's.
  mobileApp: null as string | null,
  privacyPolicy: null as string | null,
} as const;

/**
 * The one place the fork names upstream on purpose (TRADEMARK.md allows a factual, plain-text
 * attribution). `brandText` leaves it as written and the brand check allows it.
 */
export const FORK_ATTRIBUTION =
  "TruCode is an unofficial fork of T3 Code. Not affiliated with T3 Tools, Inc.";

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type SiteLink = readonly [RegExp, string | ((...groups: string[]) => string)];
let brandPatterns:
  | {
      readonly product: string;
      readonly connect: string;
      readonly site: string;
      readonly siteLinks: ReadonlyArray<SiteLink>;
      readonly leak: RegExp;
      readonly allowedLeaks: ReadonlySet<string>;
    }
  | undefined;

/**
 * Built on first use, inside a function, so a bundle that never brands text drops them: a
 * minifier folds the joins back into the very names the brand check looks for. Joined, not
 * written out, so this module carries nothing for the build transform to rewrite.
 */
function patterns() {
  if (brandPatterns) return brandPatterns;
  const product = ["T3", "Code"].join(" ");
  const connect = ["T3", "Connect"].join(" ");
  const site = ["t3", "codes"].join(".");
  // Only the bare site: app., nightly.app. and ingest. are functional endpoints, not pages.
  const siteUrl = `https?://(?:www\\.)?${escapeRegExp(site)}(?![\\w.-]*\\w)`;
  brandPatterns = {
    product,
    connect,
    site,
    siteLinks: [
      [new RegExp(`${siteUrl}/install\\.sh`, "g"), FORK_LINKS.installSh],
      [new RegExp(`${siteUrl}/install\\.ps1`, "g"), FORK_LINKS.installPs1],
      [new RegExp(`${siteUrl}/download(?![\\w-])`, "g"), FORK_LINKS.download],
      [
        new RegExp(`${siteUrl}/docs/([\\w-]+)`, "g"),
        (_match, slug) => `${FORK_LINKS.repository}/blob/main/docs/user/${slug}.md`,
      ],
      [new RegExp(`${siteUrl}/terms-of-service(?:#[\\w-]*)?`, "g"), FORK_LINKS.license],
      [new RegExp(`${siteUrl}(?![/\\w])`, "g"), FORK_LINKS.repository],
    ],
    leak: new RegExp(
      [escapeRegExp(product), escapeRegExp(connect), `${siteUrl}[^\\s"'\`)<>\\\\]*`].join("|"),
      "g",
    ),
    // t3.json is shared with upstream on purpose, and its JSON Schema $id names upstream's copy.
    allowedLeaks: new Set([`https://${site}/schema/t3.json`]),
  };
  return brandPatterns;
}

function brandSegment(text: string): string {
  const { product, connect, site, siteLinks } = patterns();
  let branded = text
    .replaceAll(product, INSTALL_IDENTITY.productName)
    .replaceAll(connect, INSTALL_IDENTITY.connectProductName);
  if (!branded.includes(site)) return branded;
  for (const [pattern, replacement] of siteLinks) {
    branded =
      typeof replacement === "string"
        ? branded.replace(pattern, () => replacement)
        : branded.replace(pattern, replacement);
  }
  return branded;
}

/**
 * Upstream's copy names T3 Code and links to its site; builds and the desktop's message resolver
 * swap in this fork's names and links. Product names keep their length, so a build transform
 * that only renames leaves source-map columns in place.
 */
export function brandText(text: string): string {
  return text.split(FORK_ATTRIBUTION).map(brandSegment).join(FORK_ATTRIBUTION);
}

export interface UpstreamBrandLeak {
  readonly match: string;
  readonly index: number;
}

/** Upstream names and site links left in shipped text, for the brand check. */
export function findUpstreamBrandLeaks(text: string): UpstreamBrandLeak[] {
  const { leak, allowedLeaks } = patterns();
  const leaks: UpstreamBrandLeak[] = [];
  let offset = 0;
  for (const segment of text.split(FORK_ATTRIBUTION)) {
    for (const found of segment.matchAll(leak)) {
      if (!allowedLeaks.has(found[0])) {
        leaks.push({ match: found[0], index: offset + found.index });
      }
    }
    offset += segment.length + FORK_ATTRIBUTION.length;
  }
  return leaks;
}
