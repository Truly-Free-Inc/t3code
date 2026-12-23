import { expect, it } from "@effect/vitest";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as Context from "effect/Context";
import { Tool } from "effect/ai";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { StudioToolkit } from "./tools.ts";

const tools = Object.values(StudioToolkit.tools);

it("exports strict top-level object schemas with every property described", () => {
  expect(tools).toHaveLength(6);
  for (const tool of tools) {
    const schema = advertisedJsonSchema(tool) as {
      readonly type?: unknown;
      readonly properties?: Readonly<Record<string, { readonly description?: unknown }>>;
      readonly anyOf?: unknown;
      readonly oneOf?: unknown;
      readonly additionalProperties?: unknown;
    };
    expect(schema.type, `${tool.name} must export a top-level object schema`).toBe("object");
    expect(schema.anyOf, `${tool.name} must not export a root anyOf`).toBeUndefined();
    expect(schema.oneOf, `${tool.name} must not export a root oneOf`).toBeUndefined();
    expect(schema.additionalProperties, `${tool.name} must reject unknown keys`).toBe(false);
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      expect(typeof property.description, `${tool.name}.${name} needs a description`).toBe(
        "string",
      );
    }
  }
});

it("names, titles and annotates every tool (REVIEW-09 snapshot)", () => {
  const definitions = tools.map((tool) => {
    expect(tool.name).toMatch(/^studio_[a-z]+_[a-z]+$/);
    return {
      name: tool.name,
      title: Context.getOrUndefined(tool.annotations, Tool.Title),
      readOnly: Context.get(tool.annotations, Tool.Readonly),
      destructive: Context.get(tool.annotations, Tool.Destructive),
      idempotent: Context.get(tool.annotations, Tool.Idempotent),
      openWorld: Context.get(tool.annotations, Tool.OpenWorld),
      descriptionSha256: bytesToHex(
        sha256(new TextEncoder().encode(Tool.getDescription(tool) ?? "")),
      ),
    };
  });
  expect(definitions).toMatchInlineSnapshot(`
    [
      {
        "descriptionSha256": "71f0dca34cd5a971f03480a7c3fd77fd862fc51ad70d1c9383993907907d4209",
        "destructive": true,
        "idempotent": false,
        "name": "studio_open_app",
        "openWorld": false,
        "readOnly": false,
        "title": "Open Studio app",
      },
      {
        "descriptionSha256": "a63bae0af91afd3f806e8755b71c3863477b12c526959ae6f28b3eed0eec3f85",
        "destructive": false,
        "idempotent": true,
        "name": "studio_get_status",
        "openWorld": false,
        "readOnly": true,
        "title": "Get Studio status",
      },
      {
        "descriptionSha256": "fdc2ece896600ef08f8264672e4cd109ddc81e44d5137db70ce15c3d15aab376",
        "destructive": false,
        "idempotent": true,
        "name": "studio_list_commands",
        "openWorld": false,
        "readOnly": true,
        "title": "Find Studio commands",
      },
      {
        "descriptionSha256": "a31fdfdd715b8ae690370a0707d4681b05c531f0c389b2d707a7cd280e507041",
        "destructive": false,
        "idempotent": true,
        "name": "studio_list_packs",
        "openWorld": false,
        "readOnly": true,
        "title": "List Studio instrument packs",
      },
      {
        "descriptionSha256": "48cc13d9dbc35e2dcf7dbce662781ccdb63c6c91d1486b2b7546731b5eb356ea",
        "destructive": true,
        "idempotent": false,
        "name": "studio_run_command",
        "openWorld": false,
        "readOnly": false,
        "title": "Run Studio command",
      },
      {
        "descriptionSha256": "1cf28faf901bb714158cffbbd34568d32fd0f4e73b4a16bd2d299c2b9d03dbb3",
        "destructive": false,
        "idempotent": true,
        "name": "studio_inspect_app",
        "openWorld": false,
        "readOnly": true,
        "title": "Inspect Studio app",
      },
    ]
  `);
});
