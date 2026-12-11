/** Build-time defines that turn Team Relay on with the org's relay; both unset leaves it off. */
export function teamRelayBuildDefines(env: Readonly<Record<string, string | undefined>>) {
  const url = env.TRUCODE_TEAM_RELAY_URL?.trim() ?? "";
  const truSphereUrl = env.TRUCODE_TEAM_RELAY_TRUSPHERE_URL?.trim() ?? "";
  if ((url === "") !== (truSphereUrl === "")) {
    throw new Error(
      "Set both TRUCODE_TEAM_RELAY_URL and TRUCODE_TEAM_RELAY_TRUSPHERE_URL, or neither.",
    );
  }
  if (url !== "" && !url.startsWith("wss://")) {
    throw new Error(`TRUCODE_TEAM_RELAY_URL must be a wss:// URL, got "${url}".`);
  }
  if (truSphereUrl !== "" && !truSphereUrl.startsWith("https://")) {
    throw new Error(
      `TRUCODE_TEAM_RELAY_TRUSPHERE_URL must be an https:// URL, got "${truSphereUrl}".`,
    );
  }
  return {
    __TRUCODE_TEAM_RELAY_URL__: JSON.stringify(url),
    __TRUCODE_TEAM_RELAY_TRUSPHERE_URL__: JSON.stringify(truSphereUrl),
  };
}
