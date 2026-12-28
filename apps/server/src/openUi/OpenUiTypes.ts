import * as Schema from "effect/Schema";

export const OPEN_UI_REPOSITORY = "21ar/open-ui";
export const OPEN_UI_BRANCH = "main";

export const OpenUiKind = Schema.Literals(["shot", "appsite", "motion"]);
export type OpenUiKind = typeof OpenUiKind.Type;

const Groups = Schema.Struct({
  gestures: Schema.Array(Schema.String),
  patterns: Schema.Array(Schema.String),
  effects: Schema.Array(Schema.String),
  elements: Schema.Array(Schema.String),
});

/** One recorded interaction, app site or motion piece, reduced to what search and display need. */
export const OpenUiEntry = Schema.Struct({
  /** The ten-digit reference code; the canonical identifier. */
  code: Schema.String,
  kind: OpenUiKind,
  /** The source ID, kept as a string because it has leading zeros. */
  source: Schema.String,
  title: Schema.String,
  app: Schema.String,
  category: Schema.optionalKey(Schema.String),
  tags: Schema.Array(Schema.String),
  groups: Schema.optionalKey(Groups),
  summary: Schema.String,
  behavior: Schema.String,
  /** Repository path under `library/`. */
  poster: Schema.optionalKey(Schema.String),
  video: Schema.optionalKey(Schema.String),
  /** Where the recording was first published, when the index names it. */
  sourceVideo: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  seconds: Schema.optionalKey(Schema.Number),
  /** Repository path of this entry's DESIGN.md. */
  guide: Schema.String,
});
export type OpenUiEntry = typeof OpenUiEntry.Type;

export const OpenUiApp = Schema.Struct({
  name: Schema.String,
  code: Schema.optionalKey(Schema.String),
  category: Schema.optionalKey(Schema.String),
  intro: Schema.optionalKey(Schema.String),
  /** Repository path of the app's DESIGN.md. */
  guide: Schema.String,
});
export type OpenUiApp = typeof OpenUiApp.Type;

export const OpenUiCatalog = Schema.Struct({
  version: Schema.Literal(1),
  /** The commit every URL and guide of this catalog is pinned to. */
  revision: Schema.String,
  fetchedAt: Schema.Number,
  entries: Schema.Array(OpenUiEntry),
  apps: Schema.Array(OpenUiApp),
});
export type OpenUiCatalog = typeof OpenUiCatalog.Type;

/** Why a catalog read did not return what was asked; the message says what to do next. */
export class OpenUiError extends Schema.TaggedError<OpenUiError>()("OpenUiError", {
  reason: Schema.Literals([
    "off",
    "downloading",
    "offline",
    "not-found",
    "invalid-input",
    "unavailable",
  ]),
  message: Schema.String,
}) {}

export const KIND_LABEL: Readonly<Record<OpenUiKind, string>> = {
  shot: "shot",
  appsite: "app site",
  motion: "motion",
};
