import { useState } from "react"

import { loadFailureProps } from "~/lib/api/client"
import { queryFailed, useDistribution, useTerms } from "~/lib/api/queries"
import type { Clause, TermHit, Unit } from "~/lib/api/types"
import { formatCount } from "~/lib/format"
import { fieldLabel, NO_TERM_LABEL } from "~/lib/labels"
import { ALL_FIELDS, SKELETON_TERMS, TERM_SEARCH_DEBOUNCE_MS, termFieldOptions, termHitRowProps, useResultListRef } from "~/lib/terms"
import { useDebounced } from "~/lib/use-debounced"
import { ACTION_ICON, busyClass, Clickable, cn, ErrorNotice, Modal, Select, Skeleton, TermRow, TermRowSkeleton, TextInput } from "~/ui"

import { IN_CONDITION } from "../use-condition"

type PickerSearchProps = {
  /** The choices of the field Select, which may include `ALL_FIELDS`. */
  fieldOptions: { value: string; label: string }[]
  field: string
  /** The counting unit of the counts. */
  unit: Unit
  onField: (field: string) => void
  /** The annotation fields; a field outside them has no terms to search. */
  fields: string[]
  q: string | null
  isSelected: (hit: TermHit) => boolean
  /** The mark after a term that `isSelected` holds, such as "✓ in condition". */
  selectedNote: string
  onPick: (hit: TermHit) => void
  /** The list always has its full height, so the dialog keeps the same height when another pane replaces the list. */
  fullHeight?: boolean
}

/**
 * Searches terms by label, synonym, or ID, in one field or in every annotation field. The counts use the current
 * condition and the given unit, and they exclude the condition on the term's own field, as in the condition panel. The
 * term picker that builds the condition counts BioSamples, whichever unit the views use. The caller renders
 * `PickerSearch` in a dialog, and `PickerSearch` searches while the dialog shows it.
 */
export const PickerSearch = ({ fieldOptions, field, unit, onField, fields, q, isSelected, selectedNote, onPick, fullHeight }: PickerSearchProps) => {
  const [query, setQuery] = useState("")
  const everyField = field === ALL_FIELDS
  const searchable = everyField || fields.includes(field)
  // An emptied search shows at once, as it does when the field changes.
  const delayed = useDebounced(query.trim(), TERM_SEARCH_DEBOUNCE_MS)
  const debounced = query.trim() === "" ? "" : delayed
  const terms = useTerms({ ...(everyField ? {} : { field }), query: debounced, q, unit, selfExclusion: true, limit: 30 }, searchable)
  const list = useResultListRef(terms.data?.query, terms.data?.field)
  const failed = searchable && queryFailed(terms)
  return (
    <>
      <div className="flex items-center gap-2 border-b border-border-soft px-6 pb-3">
        <Select
          options={fieldOptions}
          value={field}
          onChange={(value) => {
            setQuery("")
            onField(value)
          }}
          aria-label="Field"
        />
        <TextInput
          value={query}
          onChange={setQuery}
          icon={ACTION_ICON.search}
          placeholder="Search label, synonym, or ID…"
          aria-label="Search terms by label, synonym, or ID"
          data-autofocus
          block
        />
      </div>
      <div
        ref={list}
        aria-busy={(searchable && !terms.data && !failed) || terms.isPlaceholderData || undefined}
        className={cn(fullHeight ? "h-picker-list" : "max-h-picker-list", "overflow-auto", busyClass(terms.isPlaceholderData))}
      >
        {!searchable && (
          <div className="px-6 py-6 text-center text-fs-body-sm text-ink-soft">
            {fieldLabel(field)} has no terms to pick; its elements are chosen automatically.
          </div>
        )}
        {failed && (
          <div className="px-6 py-4">
            <ErrorNotice {...loadFailureProps(terms.error, "search terms", () => void terms.refetch())} />
          </div>
        )}
        {searchable && !terms.data && !failed && Array.from({ length: SKELETON_TERMS }, (_, index) => <TermRowSkeleton key={index} padding="lg" />)}
        {searchable &&
          (terms.data?.terms ?? []).map((hit) => {
            const selected = isSelected(hit)
            return (
              <TermRow
                key={`${hit.field}:${hit.termId}`}
                {...termHitRowProps(hit, everyField, terms.data?.query)}
                {...(selected ? { note: selectedNote } : {})}
                selected={selected}
                onClick={() => onPick(hit)}
                padding="lg"
              />
            )
          })}
        {searchable && terms.data && terms.data.terms.length === 0 && (
          <div className="px-6 py-6 text-center text-fs-body-sm text-ink-soft">
            No matching term. Try a synonym, or search the word as a keyword instead.
          </div>
        )}
      </div>
    </>
  )
}

type NoTermRowProps = {
  field: string
  q: string | null
  isSelected: (clauses: Clause[]) => boolean
  onPick: (clauses: Clause[]) => void
}

/**
 * The row for the BioSamples without a term of the field, which stays below the list while the list scrolls. The count
 * uses the condition in the same way as the counts of the terms.
 */
const NoTermRow = ({ field, q, isSelected, onPick }: NoTermRowProps) => {
  // The request sets `limit` to 1, because the elements are not used.
  const distribution = useDistribution({ field, q, unit: "biosample", selfExclusion: true, limit: 1 })
  // While another field loads, the query keeps the response of the previous field, whose clauses select that field.
  const data = distribution.data?.field === field ? distribution.data : undefined
  if (queryFailed(distribution)) {
    return (
      <div className="border-t border-border-soft px-6 py-2.5">
        <ErrorNotice {...loadFailureProps(distribution.error, "count the BioSamples without a term", () => void distribution.refetch())} />
      </div>
    )
  }
  const selected = data !== undefined && isSelected(data.withoutTermClauses)
  const content = (
    <>
      <span className="shrink-0 font-medium text-ink">{NO_TERM_LABEL}</span>
      <span className="min-w-0 truncate text-fs-label text-ink-soft">BioSamples without a {fieldLabel(field).toLowerCase()} term</span>
      {selected && <span className="shrink-0 text-fs-micro font-semibold text-brand">{IN_CONDITION}</span>}
      <span className="ml-auto shrink-0 pl-2 text-right font-mono text-fs-label text-ink-mid">
        {data ? formatCount(data.withoutTerm ?? 0) : <Skeleton className="w-12" />}
      </span>
    </>
  )
  return (
    <div className={cn("border-t border-border-soft", busyClass(data !== undefined && distribution.isPlaceholderData))}>
      {data ? (
        <Clickable onClick={() => onPick(data.withoutTermClauses)} className={cn(NO_TERM_ROW, "cursor-pointer hover:bg-brand-soft", selected && "bg-brand-soft")}>
          {content}
        </Clickable>
      ) : (
        <div aria-busy="true" className={NO_TERM_ROW}>
          {content}
        </div>
      )}
    </div>
  )
}

const NO_TERM_ROW = "flex w-full items-baseline gap-2 px-6 py-2.5 text-left"

type TermPickerProps = {
  open: boolean
  onClose: () => void
  fields: string[]
  q: string | null
  isSelected: (clauses: Clause[]) => boolean
  onPick: (clauses: Clause[]) => void
}

/**
 * The dialog that adds an annotation term to the condition, searching every field until a field is chosen. For a chosen
 * field, the dialog also offers the BioSamples without a term of the field.
 */
export const TermPicker = ({ open, onClose, fields, q, isSelected, onPick }: TermPickerProps) => {
  const [field, setField] = useState(ALL_FIELDS)
  // Each opening of the dialog searches every field again.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) setField(ALL_FIELDS)
  }
  return (
    <Modal open={open} onClose={onClose} title="Add a term">
      <PickerSearch
        fieldOptions={termFieldOptions(fields)}
        field={field}
        unit="biosample"
        onField={setField}
        fields={fields}
        q={q}
        isSelected={(hit) => isSelected(hit.clauses)}
        selectedNote={IN_CONDITION}
        onPick={(hit) => onPick(hit.clauses)}
      />
      {field !== ALL_FIELDS && <NoTermRow field={field} q={q} isSelected={isSelected} onPick={onPick} />}
    </Modal>
  )
}
