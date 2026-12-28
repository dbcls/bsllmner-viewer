import { useTerm } from "~/lib/api/queries"
import { termPanelDetails } from "~/lib/terms"
import { HoverPopover, type RelatedOrigin, RelatedOrigins, TermPanel } from "~/ui"

type RelatedTermHoverProps = {
  termId: string
  /** The label of the term, or its ID without a label. */
  label: string
  /** Where the BioSample gets the term from, one for each related term field and annotation term that gives the term. */
  origins: readonly RelatedOrigin[]
}

/**
 * A related term in a cell of the entry list, with a dotted underline that tells the term from the term of an
 * annotation. While the pointer rests on the term, a panel says where the term comes from and which terms of the
 * condition the term satisfies. A click on the term reaches the row. A term longer than the space around it ends with
 * an ellipsis.
 */
export const RelatedTermHover = ({ termId, label, origins }: RelatedTermHoverProps) => (
  <HoverPopover trigger={label} triggerClassName="min-w-0 truncate text-ink underline decoration-ink-soft decoration-dotted underline-offset-2" label={label}>
    <RelatedTermPanel termId={termId} label={label} origins={origins} />
  </HoverPopover>
)

/** The panel of a related term, with the link to the site of its ontology that the api gives, asked for when the panel opens. */
const RelatedTermPanel = ({ termId, label, origins }: RelatedTermHoverProps) => {
  const term = useTerm(termId)
  return (
    <TermPanel label={label} termId={termId} details={term.isError ? null : term.data && termPanelDetails(term.data)} brief>
      <RelatedOrigins origins={origins} />
    </TermPanel>
  )
}
