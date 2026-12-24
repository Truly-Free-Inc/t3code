/**
 * Build-time define for the company's web apps on The Hub's rail. This repository is public, so the
 * apps' names and addresses come from the release build; unset, the build has none.
 */
export function companyAppsBuildDefines(env: Readonly<Record<string, string | undefined>>) {
  const raw = env.TRUCODE_COMPANY_APPS?.trim() ?? "";
  const apps: unknown = raw === "" ? [] : JSON.parse(raw);
  if (!Array.isArray(apps)) {
    throw new Error("TRUCODE_COMPANY_APPS must be a JSON array of { id, name, url, icon? }.");
  }
  const ids = new Set<unknown>();
  for (const { id, name, url } of apps) {
    if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id) || ids.has(id)) {
      throw new Error(`TRUCODE_COMPANY_APPS needs a unique lower-case id, got ${String(id)}.`);
    }
    ids.add(id);
    if (typeof name !== "string" || name.trim() === "") {
      throw new Error(`TRUCODE_COMPANY_APPS app "${id}" needs a name.`);
    }
    if (
      typeof url !== "string" ||
      !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(url)
    ) {
      throw new Error(`TRUCODE_COMPANY_APPS app "${id}" needs an https:// address.`);
    }
  }
  return { __TRUCODE_COMPANY_APPS__: JSON.stringify(apps) };
}
