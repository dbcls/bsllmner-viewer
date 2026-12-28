import type { DatasetResponse } from "./api/types"
import { fieldLabel } from "./labels"

/**
 * A related term field of the dataset: a field of the condition that matches a BioSample through an annotation of its
 * source field, with a term of its target field.
 */
export type RelatedField = {
  name: string
  sourceField: string
  targetField: string
}

/** The related term fields of the dataset, in the order of the dataset. Empty before the dataset is known. */
export const relatedFields = (dataset: Pick<DatasetResponse, "dslFields"> | undefined): RelatedField[] =>
  (dataset?.dslFields ?? []).flatMap((field) =>
    field.kind === "related_term" && field.sourceField && field.targetField ? [{ name: field.name, sourceField: field.sourceField, targetField: field.targetField }] : [],
  )

/** The related term fields that give terms of a field, in the order of the dataset. */
export const relatedFieldsOf = (fields: readonly RelatedField[], targetField: string): RelatedField[] => fields.filter((field) => field.targetField === targetField)

/** The target field of each related term field, by the name of the related term field. */
export const relatedTargets = (fields: readonly RelatedField[]): Record<string, string> => Object.fromEntries(fields.map((field) => [field.name, field.targetField]))

/**
 * The name of a related term field beside the term that it belongs to: the annotations that the field reads, in the
 * plural. The name of a related term field is `<target field>_from_<source field>`, with a suffix when two fields read the
 * same annotations for the same field. The suffix follows in parentheses, so that the two fields have different names.
 */
export const relatedFieldLabel = (field: RelatedField): string => {
  const source = `${fieldLabel(field.sourceField)}s`
  const stem = `${field.targetField}_from_${field.sourceField}_`
  return field.name.startsWith(stem) ? `${source} (${field.name.slice(stem.length).replaceAll("_", " ")})` : source
}

const lowerFirst = (text: string): string => text.replace(/^./, (c) => c.toLowerCase())

/** The mark on a term of the condition that names the related term fields that the term also matches through. */
export const relatedMarkText = (fields: readonly RelatedField[]): string => `Related: ${fields.map((field) => lowerFirst(relatedFieldLabel(field))).join(", ")}`
