import { expect, it } from "@effect/vitest";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as Context from "effect/Context";
import { Tool } from "effect/ai";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { StudioToolkit } from "./tools.ts";

const tools = Object.values(StudioToolkit.tools);

it("exports strict top-level object schemas with every property described", () => {
  expect(tools).toHaveLength(5);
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
        "descriptionSha256": "3970364c372a8791e62f2e013d6c15d57ea363147a4e2df9a3c69f2d4e250f83",
        "destructive": true,
        "idempotent": false,
        "name": "studio_open_app",
        "openWorld": false,
        "readOnly": false,
        "title": "Open Studio app",
      },
      {
        "descriptionSha256": "6d04a4a2f943f802b0fc38a08a2d1b9f1ba0833a65501b3a435aba30f5c2a204",
        "destructive": false,
        "idempotent": true,
        "name": "studio_get_status",
        "openWorld": false,
        "readOnly": true,
        "title": "Get Studio status",
      },
      {
        "descriptionSha256": "83823d7e7f3bde83f7c31019e1e1b4835324cef1af912c237a404ce4b7d8d419",
        "destructive": false,
        "idempotent": true,
        "name": "studio_list_commands",
        "openWorld": false,
        "readOnly": true,
        "title": "Find Studio commands",
      },
      {
        "descriptionSha256": "8ce16d999e2087f607d5774dbfb402922a9fd739558b03e6401f3778f561636f",
        "destructive": true,
        "idempotent": false,
        "name": "studio_run_command",
        "openWorld": false,
        "readOnly": false,
        "title": "Run Studio command",
      },
      {
        "descriptionSha256": "5cd7a9777ebf6fb00c903b359d7f16bf3516d88e0efe21a5687a0cd2bf1eb526",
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
