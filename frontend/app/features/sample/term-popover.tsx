import { useTerm } from "~/lib/api/queries"
import type { Clause } from "~/lib/api/types"
import { termPanelDetails } from "~/lib/terms"
import { Popover, type RelatedOrigin, RelatedOrigins, TermPanel } from "~/ui"

import { BioSamplesLink } from "./biosamples-link"

type TermPopoverProps = {
  /** The label of the term, as the annotation shows it. */
  label: string
  termId: string
  /** The clauses that select the term, as the annotation or the related term gives them. */
  clauses: Clause[]
  /** Where the BioSample gets the term from, for a related term. The panel shows them before the details of the term. */
  origins?: readonly RelatedOrigin[]
}

/**
 * A term of an annotation, or a related term: its label in the brand color, followed by its ID. A click on the label or
 * the ID opens the panel of the details and pins the panel. The pointer resting on the ID also opens the panel.
 */
export const TermPopover = ({ label, termId, clauses, origins }: TermPopoverProps) => (
  <Popover
    trigger={<span className="text-brand group-hover:text-brand-deep">{label}</span>}
    hoverTrigger={<span className="font-mono text-fs-micro text-ink-soft">{termId}</span>}
    triggerClassName="group inline-flex flex-wrap items-center gap-x-1.5"
    label={label}
  >
    <TermPanelLoader label={label} termId={termId} clauses={clauses} {...(origins ? { origins } : {})} />
  </Popover>
)

/** The panel of a term with what the api gives for it, asked for when the panel opens, and the link to its BioSamples. */
const TermPanelLoader = ({ label, termId, clauses, origins }: TermPopoverProps) => {
  const term = useTerm(termId)
  return (
    <TermPanel
      label={label}
      termId={termId}
      details={term.isError ? null : term.data && termPanelDetails(term.data)}
      action={<BioSamplesLink clauses={clauses}>Show BioSamples with this term</BioSamplesLink>}
    >
      {origins && <RelatedOrigins origins={origins} />}
    </TermPanel>
  )
}
