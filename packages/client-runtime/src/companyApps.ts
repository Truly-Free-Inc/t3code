export interface CompanyApp {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  /** One of the clients' own icon names; anything else shows the general app icon. */
  readonly icon?: string;
}

declare const __TRUCODE_COMPANY_APPS__: ReadonlyArray<CompanyApp> | undefined;

/** The company's web apps this build puts on the rail, from TRUCODE_COMPANY_APPS. */
export const COMPANY_APPS: ReadonlyArray<CompanyApp> =
  typeof __TRUCODE_COMPANY_APPS__ === "undefined" ? [] : __TRUCODE_COMPANY_APPS__;

/** The app id in an `/apps/<id>` page address, or null on any other page. */
export function companyAppIdForPath(pathname: string): string | null {
  return /^\/apps\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;
}
