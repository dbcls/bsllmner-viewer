import type { Clause, DatasetResponse } from "./api/types"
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

/** What the switch of a related term field does, in one sentence for the help beside the switches. */
export const RELATED_SWITCH_MEANING = "A Related switch also matches the BioSamples that get the term from their annotation in another field."

/** An example of what the switch of a related term field does, for the same help. The example names the fields as the screen names them. */
export const relatedSwitchExample = (field: RelatedField): string =>
  `For example, ${relatedFieldLabel(field)} under a ${lowerFirst(fieldLabel(field.targetField))} term also matches the BioSamples that get the term from their ${lowerFirst(fieldLabel(field.sourceField))}.`

/** The name of a related term in a legend, and of the mark before a related term. */
export const RELATED_TERM_LABEL = "Related term"

/** What a related term is, in one sentence for the help of the screens that show one. */
export const RELATED_TERM_MEANING = "The BioSample gets the term from its annotation in another field."

/**
 * A related term of a BioSample as the api gives it. A related term of an entry list also has the clauses of the
 * condition that the term satisfies.
 */
type BioSampleRelatedTerm = {
  /** The related term field. */
  field: string
  termId: string
  label: string | null
  sourceTermId: string
  sourceLabel: string | null
  satisfiedClauses?: readonly Clause[]
}

/** One term that a BioSample has as a related term in a field, with every related term of the api that gives the term. */
export type RelatedTermGroup<T> = {
  termId: string
  label: string | null
  origins: T[]
}

/**
 * The related terms of a BioSample in a field, one for each term, in the order of the api. Two related term fields, or
 * two annotation terms, can give the same term. Such a term is listed once, with each of them as an origin.
 */
export const relatedTermsIn = <T extends BioSampleRelatedTerm>(terms: readonly T[], fields: readonly RelatedField[], targetField: string): RelatedTermGroup<T>[] => {
  const targets = relatedTargets(fields)
  const groups = new Map<string, RelatedTermGroup<T>>()
  for (const term of terms) {
    if (targets[term.field] !== targetField) continue
    const group = groups.get(term.termId)
    if (group) group.origins.push(term)
    else groups.set(term.termId, { termId: term.termId, label: term.label, origins: [term] })
  }
  return [...groups.values()]
}

const CELLOSAURUS = "Cellosaurus, through TogoID"
const CELL_ONTOLOGY = "Cell Ontology, through TogoID"
const MONDO = "Mondo, through TogoID"
const MONDO_AND_NCIT = "Mondo and NCI Thesaurus, through TogoID"

/**
 * What each related term field of the build package means: what the annotation term (`source`) is to the related term,
 * and the databases that state the relation. The api names the source field and the target field of a related term
 * field, and does not describe its meaning. A related term field that is not listed here is shown without these two
 * lines.
 */
export const RELATED_FIELD_MEANINGS: Record<string, { relation: (source: string) => string; source: string }> = {
  disease_from_cell_line: { relation: (source) => `${source} is a model of this disease`, source: CELLOSAURUS },
  tissue_from_cell_line_origin: { relation: (source) => `${source} was derived from this tissue`, source: CELLOSAURUS },
  tissue_from_cell_line_disease: { relation: (source) => `The disease of ${source} is observed in this tissue`, source: CELLOSAURUS },
  cell_type_from_cell_line: { relation: (source) => `${source} was derived from this cell type`, source: CELLOSAURUS },
  tissue_from_cell_type: { relation: (source) => `${source} is part of this tissue`, source: CELL_ONTOLOGY },
  tissue_from_disease: { relation: (source) => `${source} occurs in this tissue`, source: MONDO_AND_NCIT },
  cell_type_from_disease: { relation: (source) => `${source} occurs in this cell type`, source: MONDO },
}

/** What a term of the condition is to a related term that satisfies its clause: the same term, or an ancestor. */
const SAME_TERM = "is the same term"
const UPPER_TERM = "is an upper term"

/**
 * Where a related term of a BioSample comes from, as the rows of a term panel show it. `labels` gives the labels of the
 * terms of the condition, for the clauses that a related term of an entry list satisfies.
 */
export const relatedOrigin = (term: BioSampleRelatedTerm, fields: readonly RelatedField[], labels: Record<string, string> = {}) => {
  const field = fields.find((each) => each.name === term.field)
  const source = term.sourceLabel ?? term.sourceTermId
  const meaning = Object.hasOwn(RELATED_FIELD_MEANINGS, term.field) ? RELATED_FIELD_MEANINGS[term.field] : undefined
  return {
    fromName: field ? `From ${lowerFirst(fieldLabel(field.sourceField))}` : "From",
    sourceLabel: source,
    sourceId: term.sourceTermId,
    ...(meaning ? { relation: meaning.relation(source), source: meaning.source } : {}),
    conditions: (term.satisfiedClauses ?? []).flatMap((clause) =>
      clause.value === undefined ? [] : [{ term: labels[clause.value] ?? clause.value, note: clause.value === term.termId ? SAME_TERM : UPPER_TERM }],
    ),
  }
}

/** The mark beside a related term on the page of a BioSample: the annotation term that gives the related term. */
export const relatedFromText = (source: { sourceTermId: string; sourceLabel: string | null }): string => `From ${source.sourceLabel ?? source.sourceTermId}`

/**
 * The clauses of a related term that several related term fields give: the clause on the target field once, and then
 * the clause on each related term field, in the order of the api.
 */
export const relatedTermClauses = (origins: readonly { clauses: readonly Clause[] }[]): Clause[] => {
  const seen = new Set<string>()
  return origins
    .flatMap((origin) => origin.clauses)
    .filter((clause) => {
      const key = JSON.stringify([clause.field, clause.value])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}
