import { NO_TERM_LABEL } from "~/lib/labels"

export const DISTRIBUTION_HEADER = ["value", "label", "count"]

/**
 * The rows of the TSV of a distribution: the elements as the api counts them, then the part without a term when the
 * field has one, then the total. The rows after the elements have no value, as they are not elements.
 */
export const distributionRows = (
  elements: readonly { value: string; label: string; count: number }[],
  withoutTerm: number | null | undefined,
  total: number,
): (string | number)[][] => [
  ...elements.map((e) => [e.value, e.label, e.count]),
  ...(withoutTerm == null ? [] : [["", NO_TERM_LABEL, withoutTerm]]),
  ["", "Total", total],
]
