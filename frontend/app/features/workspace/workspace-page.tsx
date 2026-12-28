import { useState } from "react"
import { useLocation } from "react-router"

import { isInvalidCondition } from "~/lib/api/client"
import { useDataset, useEntries } from "~/lib/api/queries"
import type { Clause } from "~/lib/api/types"
import { copyText } from "~/lib/export"
import { relatedFields, relatedTargets } from "~/lib/related-terms"
import { ENTRIES_SECTION, pageTitle, SITE_DESCRIPTION } from "~/lib/site"
import { Alert, Card, PageMeta, useAlert } from "~/ui"

import { relatedClausesOf } from "./ast"
import { ConditionBar } from "./condition-bar"
import { ConditionPanel } from "./condition-panel"
import { DistributionTab } from "./distribution/distribution-tab"
import { HeatmapTab } from "./heatmap/heatmap-tab"
import { ApiModal, ExportMenu } from "./overlays"
import { ProjectsTab } from "./projects/projects-tab"
import { SamplesTab } from "./samples/samples-tab"
import { TAB_LABELS, useWorkspaceState } from "./state"
import { Tabs } from "./tabs"
import { TermPicker } from "./term-picker/term-picker"
import { TrendTab } from "./trend/trend-tab"
import { useCondition } from "./use-condition"
import { replaceIfCurrent } from "./use-past-end"

export const WorkspacePage = () => {
  const [state, update, latest] = useWorkspaceState()
  const location = useLocation()
  const [alert, showAlert] = useAlert()

  const condition = useCondition(state.q, update, latest, showAlert)
  // The views are not asked for while the condition cannot be read: the api would refuse every request the same way.
  const broken = Boolean(condition.parseError)
  const dataset = useDataset()
  const fields = dataset.data?.fields.map((f) => f.name) ?? []
  const related = relatedFields(dataset.data)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [apiOpen, setApiOpen] = useState(false)
  // True while the entries pasted into an axis are being resolved. The page holds this flag, not the view, so the flag
  // stays when the user leaves the view and opens it again.
  const [replacing, setReplacing] = useState(false)
  const entries = useEntries({ q: state.q, page: 1, perPage: 1 }, !broken)

  const pastEnd = replaceIfCurrent(latest, update)

  const onPick = (clauses: Clause[]) => {
    // A term that the condition has leaves with every clause on a related term field with the term, as its chip does.
    // The clauses of the picked term name only the related term fields that are on in the dialog.
    if (condition.isSelected(clauses)) {
      const targets = relatedTargets(related)
      void condition.remove(clauses.flatMap((clause) => [clause, ...relatedClausesOf(clause, condition.selected, targets)]))
    } else void condition.toggle(clauses)
    setPickerOpen(false)
  }

  const share = async () => {
    const ok = await copyText(window.location.href)
    if (!ok) showAlert("Copy failed.")
    return ok
  }

  return (
    <>
      {/* robots.txt keeps crawlers away from the workspace with parameters, so only the workspace without them names its canonical address. */}
      <PageMeta title={pageTitle(ENTRIES_SECTION)} description={SITE_DESCRIPTION} canonicalPath={location.search === "" ? "/entries" : undefined} />
      <ConditionBar
        q={state.q}
        condition={condition}
        onShare={share}
        onApi={() => setApiOpen(true)}
        // While the count of a new condition loads, the query keeps the count of the previous condition. That count
        // does not give the size of the new export, so the export menu gets no count and shows no size.
        exportMenu={<ExportMenu q={state.q} totalEntries={entries.isPlaceholderData ? undefined : entries.data?.pagination.total} />}
      />
      <div className="flex min-h-0 flex-1 items-stretch">
        <ConditionPanel q={state.q} condition={condition} onAddTerm={() => setPickerOpen(true)} />
        <main id="main" className="min-w-0 flex-1 pb-4">
          <h1 className="sr-only">{TAB_LABELS[state.tab]}</h1>
          <Tabs state={state} onTab={(tab) => update({ tab, page: 1 })} />
          <div className="px-workspace-gutter pt-4">
            {broken && (
              <Card padding="lg">
                <p className="text-fs-body-sm text-ink-soft">
                  {isInvalidCondition(condition.parseError) ? "Fix the condition to see results." : "The results are shown when the condition has loaded."}
                </p>
              </Card>
            )}
            {!broken && state.tab === "samples" && (
              <SamplesTab
                state={state}
                labels={condition.labels}
                onPage={(page) => update({ page })}
                onPastEnd={pastEnd}
                onPerPage={(perPage) => update({ perPage, page: 1 })}
                search={location.search}
              />
            )}
            {!broken && state.tab === "distribution" && (
              <DistributionTab
                state={state}
                condition={condition}
                onUnit={(unit) => update({ unit })}
                onTermIds={() => update({ termIds: !state.termIds })}
                onAlert={showAlert}
              />
            )}
            {!broken && state.tab === "heatmap" && (
              <HeatmapTab
                state={state}
                condition={condition}
                update={update}
                latest={latest}
                replacing={replacing}
                setReplacing={setReplacing}
                onAlert={showAlert}
              />
            )}
            {!broken && state.tab === "trend" && (
              <TrendTab
                state={state}
                condition={condition}
                update={update}
                latest={latest}
                replacing={replacing}
                setReplacing={setReplacing}
                onAlert={showAlert}
              />
            )}
            {!broken && state.tab === "projects" && (
              <ProjectsTab
                state={state}
                condition={condition}
                onPage={(page) => update({ page })}
                onPastEnd={pastEnd}
                onSort={(sort) => update({ sort, page: 1 })}
                onPerPage={(perPage) => update({ perPage, page: 1 })}
              />
            )}
          </div>
        </main>
      </div>
      <TermPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        fields={fields}
        related={related}
        q={state.q}
        isSelected={condition.isSelected}
        onPick={onPick}
      />
      <ApiModal
        open={apiOpen}
        onClose={() => setApiOpen(false)}
        state={state}
        onAlert={showAlert}
      />
      <Alert message={alert} />
    </>
  )
}
