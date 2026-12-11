import * as Schema from "effect/Schema";

/**
 * The focus a person picked at first run: it picks the first-run checklist and the startup
 * landing, revalidated against their server permissions. It grants nothing and never hides
 * a destination they are allowed to reach. Kept in client settings; null until confirmed.
 */
const WORKSPACE_PROFILES = [
  "engineer",
  "employee",
  "bot_builder",
  "org_admin",
  "compliance_officer",
] as const;
export const WorkspaceProfile = Schema.Literals(WORKSPACE_PROFILES);
export type WorkspaceProfile = typeof WorkspaceProfile.Type;
