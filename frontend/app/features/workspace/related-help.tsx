import { RELATED_SWITCH_MEANING, type RelatedField, relatedSwitchExample } from "~/lib/related-terms"
import { HelpHint } from "~/ui"

type RelatedHelpProps = {
  /** The related term field of the example. */
  example: RelatedField
  /** A sentence about the place of the switches, before what a switch does. */
  lead?: string
  /** What the numbers beside the switches of this place count, after the example. */
  note: string
  /** `end` for a button at the right edge of a dialog. */
  align?: "center" | "end"
}

/** The "?" beside the switches of the related term fields: what a switch does, an example, and what the numbers count. */
export const RelatedHelp = ({ example, lead, note, align = "center" }: RelatedHelpProps) => (
  <HelpHint label="About related terms" align={align}>
    <span className="block">{lead ? `${lead} ${RELATED_SWITCH_MEANING}` : RELATED_SWITCH_MEANING}</span>
    <span className="mt-1.5 block">{relatedSwitchExample(example)}</span>
    <span className="mt-1.5 block">{note}</span>
  </HelpHint>
)
