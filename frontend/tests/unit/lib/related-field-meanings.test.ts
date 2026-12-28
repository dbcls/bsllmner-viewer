// @vitest-environment node
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { RELATED_FIELD_MEANINGS } from "~/lib/related-terms"

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** The module of the build package that defines the related term fields: backend/ of the repository, or /backend in the container. */
const BUILD_MODULE = path.resolve(HERE, "../../../../backend/src/bsllmner_viewer/build/related_terms.py")

/** The names of the related term fields in the definitions of the build package: the first argument of each `RelatedTermField(`. */
const definedFields = (source: string): string[] => {
  const definitions = source.slice(source.indexOf("RELATED_TERM_FIELDS:"))
  return [...definitions.matchAll(/RelatedTermField\(\s*"([a-z_]+)"/g)].flatMap((match) => (match[1] ? [match[1]] : []))
}

describe("the meanings of the related term fields", () => {
  it("has a meaning for exactly the related term fields that the build package defines", () => {
    expect(existsSync(BUILD_MODULE), `${BUILD_MODULE} is not readable. Run the test in a container that mounts backend/.`).toBe(true)
    const defined = definedFields(readFileSync(BUILD_MODULE, "utf8"))
    // The build package defines at least the related term field of the example in docs/data-model.md.
    expect(defined).toContain("disease_from_cell_line")
    expect(Object.keys(RELATED_FIELD_MEANINGS).sort(), "RELATED_FIELD_MEANINGS of app/lib/related-terms.ts differs from RELATED_TERM_FIELDS of the build package").toEqual([...defined].sort())
  })

  it("reads the name of each definition, whether the definition is on one line or on several", () => {
    const source = 'RELATED_TERM_FIELDS: tuple = (\n    RelatedTermField(\n        "a_from_b",\n        "b",\n    ),\n    RelatedTermField("c_from_d", "d", "c", ("x",)),\n)\n'
    expect(definedFields(source)).toEqual(["a_from_b", "c_from_d"])
    expect(definedFields("class RelatedTermField(NamedTuple):\n    name: str\n")).toEqual([])
  })
})
