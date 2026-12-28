import { expect, it } from "@effect/vitest";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import * as Context from "effect/Context";
import * as Tool from "effect/ai/Tool";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { DesignCatalogToolkit } from "./tools.ts";

const tools = Object.values(DesignCatalogToolkit.tools);

it("exports strict top-level object schemas with every property described", () => {
  expect(tools).toHaveLength(7);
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

it("keeps every description within the house budget", () => {
  for (const tool of tools) {
    const description = Tool.getDescription(tool) ?? "";
    expect(description.length, tool.name).toBeGreaterThan(40);
    expect(description.length, tool.name).toBeLessThanOrEqual(1_500);
  }
});

it("names, titles and annotates every tool (REVIEW-09 snapshot)", () => {
  const definitions = tools.map((tool) => {
    expect(tool.name).toMatch(/^designcatalog_[a-z]+_[a-z]+$/);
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
        "descriptionSha256": "5fa166e28ec6fdaf27b1827fb143a3964cd197004a076a9bc6798066fa70f67c",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_find_patterns",
        "openWorld": true,
        "readOnly": true,
        "title": "Find UI patterns for a task",
      },
      {
        "descriptionSha256": "d3f2ec9f971b95717fdfd6765c049500c91324218a8b419684b1cd4dbf3c2b23",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_search_interactions",
        "openWorld": true,
        "readOnly": true,
        "title": "Search recorded interactions",
      },
      {
        "descriptionSha256": "36eac195377aef4c7896df52cf41118707fa1cf1ad4cfdc0c4850aea7e72a2da",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_get_guide",
        "openWorld": true,
        "readOnly": true,
        "title": "Get an interaction or app guide",
      },
      {
        "descriptionSha256": "bf3de034656c6fe60cde22c62a5f1a108c58d89277326d417f0673d8301425f3",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_get_media",
        "openWorld": true,
        "readOnly": true,
        "title": "Get recording and screenshot links",
      },
      {
        "descriptionSha256": "577c539271b8bf412f253c6d03b123de971a621802caacc13ce37d6110ed69d9",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_list_apps",
        "openWorld": true,
        "readOnly": true,
        "title": "List apps in the catalog",
      },
      {
        "descriptionSha256": "41ab2f2676e0cc19d10711e7cf2fa625e6b52ab609f0e0485a9d31631bbedc20",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_list_tags",
        "openWorld": true,
        "readOnly": true,
        "title": "List tags or categories",
      },
      {
        "descriptionSha256": "2f18e73f212c9cd0216682438b0b2af613d55a3193079278e7bb60a6c714615e",
        "destructive": false,
        "idempotent": true,
        "name": "designcatalog_refresh_catalog",
        "openWorld": true,
        "readOnly": false,
        "title": "Refresh the Open UI catalog",
      },
    ]
  `);
});
