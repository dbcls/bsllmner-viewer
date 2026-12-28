import { type QueryClient, queryOptions, useMutation, useQuery } from "@tanstack/react-query"

import { api, unwrap } from "./client"
import type {
  Clause,
  ConditionResponse,
  CrosstabResponse,
  DatasetResponse,
  DistributionResponse,
  EntriesResponse,
  EntryResponse,
  ParseResponse,
  ProjectSort,
  ProjectsResponse,
  TermResponse,
  TermsResponse,
  TrendResponse,
  Unit,
} from "./types"

/**
 * Whether a query failed with nothing to show in its place. A request that fails while the result of the previous
 * request is shown drops that result, so the failure is shown instead of a result that no longer answers the screen.
 */
export const queryFailed = (query: { isError: boolean; data: unknown }): boolean => query.isError && query.data === undefined

const q = (value: string | null): string | undefined => (value ? value : undefined)

/** Query parameters without the undefined members, typed as if every remaining member were present. */
const defined = <T extends Record<string, unknown>>(params: T): { [K in keyof T]-?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]-?: Exclude<T[K], undefined>
  }

/** Where the last description of the dataset is kept between visits. */
export const DATASET_STORAGE_KEY = "bsllmner-viewer:dataset"

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const isStrings = (value: unknown): boolean => Array.isArray(value) && value.every((item) => typeof item === "string")
const isList = (value: unknown, isItem: (item: Record<string, unknown>) => boolean): boolean =>
  Array.isArray(value) && value.every((item) => isRecord(item) && isItem(item))

/**
 * Whether a stored description has the shape that the screens read, down to the members of its lists. A description kept
 * by an older version of the api, without the counts of the whole dataset or the names of the ontologies, is not used.
 */
const isDataset = (value: unknown): value is DatasetResponse =>
  isRecord(value) &&
  isRecord(value["datasetVersion"]) &&
  isRecord(value["totals"]) &&
  ["biosample", "experiment", "bioproject"].every((unit) => typeof (value["totals"] as Record<string, unknown>)[unit] === "number") &&
  isStrings(value["targetAssays"]) &&
  isList(value["assays"], (a) => typeof a["name"] === "string" && typeof a["biosampleCount"] === "number") &&
  isList(value["fields"], (f) => typeof f["name"] === "string" && isStrings(f["ontologies"]) && typeof f["mappedBiosampleCount"] === "number") &&
  isList(value["dslFields"], (f) => typeof f["name"] === "string" && typeof f["kind"] === "string") &&
  isList(
    value["organisms"],
    (o) => typeof o["identifier"] === "string" && (o["name"] === null || typeof o["name"] === "string") && typeof o["biosampleCount"] === "number",
  ) &&
  isList(value["ontologies"], (o) => typeof o["prefix"] === "string" && typeof o["name"] === "string")

/**
 * The description of the dataset from the last visit, or undefined when there is none or it cannot be read. The build
 * draws the HTML without a browser and has no last visit, so the storage is not read there.
 */
export const storedDataset = (): DatasetResponse | undefined => {
  if (typeof window === "undefined") return undefined
  try {
    const raw = globalThis.localStorage?.getItem(DATASET_STORAGE_KEY)
    if (!raw) return undefined
    const value: unknown = JSON.parse(raw)
    return isDataset(value) ? value : undefined
  } catch {
    return undefined
  }
}

const storeDataset = (dataset: DatasetResponse): void => {
  try {
    globalThis.localStorage?.setItem(DATASET_STORAGE_KEY, JSON.stringify(dataset))
  } catch {
    // A browser that refuses storage draws the fields once the description arrives.
  }
}

/**
 * The description of the dataset: its fields, target assays, and organisms. The description from the last visit is
 * shown while the current one loads, so that the views draw their cards and rows from the first paint; the current one
 * replaces it and is kept for the next visit.
 */
export const useDataset = () =>
  useQuery({
    queryKey: ["dataset"],
    queryFn: async (): Promise<DatasetResponse> => {
      const dataset = unwrap(await api.GET("/api/dataset"))
      storeDataset(dataset)
      return dataset
    },
    staleTime: Infinity,
    placeholderData: storedDataset,
  })

/** The parse of a condition. An operation that changes a condition fetches it with these options, so that it reads the AST of the condition it changes. */
export const parsedConditionOptions = (condition: string | null) =>
  queryOptions({
    queryKey: ["parse", condition],
    queryFn: async (): Promise<ParseResponse | null> =>
      condition ? unwrap(await api.GET("/api/dsl/parse", { params: { query: { q: condition } } })) : null,
    staleTime: Infinity,
  })

/**
 * Put the AST and the labels of a changed condition into the cache of its parse. The views then read the new condition as
 * soon as it is in the URL, and no render shows the condition without its AST.
 */
export const cacheParsedCondition = (queryClient: QueryClient, result: ConditionResponse): void => {
  if (result.dsl === null || result.ast === null) return
  const parsed: ParseResponse = {
    datasetVersion: result.datasetVersion,
    q: result.dsl,
    ast: result.ast,
    labels: result.labels,
    selected: result.selected,
    keyword: result.keyword,
  }
  queryClient.setQueryData(parsedConditionOptions(result.dsl).queryKey, parsed)
}

export const useParsedCondition = (condition: string | null) => useQuery(parsedConditionOptions(condition))

type SelectMode = "toggle" | "narrow"

/** Apply the clauses of an element to a condition: toggle them, or narrow the condition to the element. */
const selectElement = async (input: { q: string | null; clauses: Clause[]; mode?: SelectMode; signal?: AbortSignal }): Promise<ConditionResponse> =>
  unwrap(
    await api.POST("/api/dsl/select", {
      body: { q: input.q, clauses: input.clauses, mode: input.mode ?? "toggle" },
      ...(input.signal ? { signal: input.signal } : {}),
    }),
  )

export const useSelectElement = () => useMutation({ mutationFn: selectElement })

/**
 * The condition of the clauses alone, as selecting them from no condition gives it, so that an element can link to the
 * workspace before it is pressed. The answer never changes, so it is kept; a request for an element that leaves the
 * screen before the answer arrives is cancelled.
 */
export const useClausesCondition = (clauses: Clause[], enabled = true) =>
  useQuery({
    queryKey: ["select", clauses],
    queryFn: ({ signal }): Promise<ConditionResponse> => selectElement({ q: null, clauses, signal }),
    staleTime: Infinity,
    enabled,
  })

/** Replace the keywords of a condition with the keywords of text typed into a keyword box; empty text removes them. */
const setKeyword = async (input: { q: string | null; keyword: string }): Promise<ConditionResponse> =>
  unwrap(await api.POST("/api/dsl/keyword", { body: { q: input.q, keyword: input.keyword } }))

export const useSetKeyword = () => useMutation({ mutationFn: setKeyword })

export type DistributionParams = {
  field: string
  q: string | null
  unit: Unit
  selfExclusion: boolean
  elements?: string
  limit?: number
  /** The related term fields whose clauses every element has, by name and joined with commas. */
  related?: string
}

/** The query string parameters of the request that a distribution makes. */
export const distributionQuery = (params: DistributionParams) =>
  defined({
    field: params.field,
    q: q(params.q),
    unit: params.unit,
    facetSelfExclude: params.selfExclusion,
    elements: params.elements,
    limit: params.limit,
    related: params.related,
  })

export const useDistribution = (params: DistributionParams, enabled = true) =>
  useQuery({
    queryKey: ["distribution", params],
    queryFn: async (): Promise<DistributionResponse> =>
      unwrap(await api.GET("/api/distribution", { params: { query: distributionQuery(params) } })),
    enabled,
    placeholderData: (previous) => previous,
  })

export type CrosstabParams = {
  row: string
  col: string
  q: string | null
  unit: Unit
  selfExclusion: boolean
  rowElements?: string
  colElements?: string
  limit?: number
}

/** The query string parameters of the request that a crosstab makes. */
export const crosstabQuery = (params: CrosstabParams) =>
  defined({
    row: params.row,
    col: params.col,
    q: q(params.q),
    unit: params.unit,
    facetSelfExclude: params.selfExclusion,
    rowElements: params.rowElements,
    colElements: params.colElements,
    limit: params.limit,
  })

export const useCrosstab = (params: CrosstabParams, enabled = true) =>
  useQuery({
    queryKey: ["crosstab", params],
    queryFn: async (): Promise<CrosstabResponse> =>
      unwrap(await api.GET("/api/crosstab", { params: { query: crosstabQuery(params) } })),
    enabled,
    placeholderData: (previous) => previous,
  })

export type TrendParams = {
  field?: string
  q: string | null
  unit: Unit
  selfExclusion: boolean
  elements?: string
  limit?: number
  yearFrom?: number
  yearTo?: number
}

/** The query string parameters of the request that a trend makes. */
export const trendQuery = (params: TrendParams) =>
  defined({
    field: params.field,
    q: q(params.q),
    unit: params.unit,
    facetSelfExclude: params.selfExclusion,
    elements: params.elements,
    limit: params.limit,
    yearFrom: params.yearFrom,
    yearTo: params.yearTo,
  })

export const useTrend = (params: TrendParams, enabled = true) =>
  useQuery({
    queryKey: ["trend", params],
    queryFn: async (): Promise<TrendResponse> => unwrap(await api.GET("/api/trend", { params: { query: trendQuery(params) } })),
    enabled,
    placeholderData: (previous) => previous,
  })

export type ProjectsParams = {
  q: string | null
  selfExclusion: boolean
  sort: ProjectSort
  page: number
  perPage: number
}

/** The query string parameters of the request that a list of projects makes. */
export const projectsQuery = (params: ProjectsParams) =>
  defined({
    q: q(params.q),
    facetSelfExclude: params.selfExclusion,
    sort: params.sort,
    page: params.page,
    perPage: params.perPage,
  })

export const useProjects = (params: ProjectsParams, enabled = true) =>
  useQuery({
    queryKey: ["projects", params],
    queryFn: async (): Promise<ProjectsResponse> =>
      unwrap(await api.GET("/api/projects", { params: { query: projectsQuery(params) } })),
    enabled,
    placeholderData: (previous) => previous,
  })

export type EntriesParams = {
  q: string | null
  page: number
  perPage: number
}

/** The query string parameters of the request that a page of entries makes. */
export const entriesQuery = (params: EntriesParams) => defined({ q: q(params.q), page: params.page, perPage: params.perPage })

export const useEntries = (params: EntriesParams, enabled = true) =>
  useQuery({
    queryKey: ["entries", params],
    queryFn: async (): Promise<EntriesResponse> =>
      unwrap(await api.GET("/api/entries/{type}", { params: { path: { type: "biosample" }, query: entriesQuery(params) } })),
    enabled,
    placeholderData: (previous) => previous,
  })

/** The details of a term: its ontology, synonyms, parents, and page on the site of its ontology. They never change within a store. */
export const useTerm = (termId: string) =>
  useQuery({
    queryKey: ["term", termId],
    queryFn: async (): Promise<TermResponse> => unwrap(await api.GET("/api/terms/{termId}", { params: { path: { termId } } })),
    staleTime: Infinity,
    retry: false,
  })

export const useEntry = (accession: string) =>
  useQuery({
    queryKey: ["entry", accession],
    queryFn: async (): Promise<EntryResponse> =>
      unwrap(await api.GET("/api/entries/biosample/{accession}", { params: { path: { accession } } })),
  })

export type TermsParams = {
  field?: string
  query: string
  q: string | null
  unit?: Unit
  selfExclusion: boolean
  limit?: number
  /** The related term fields whose clauses every hit has, by name and joined with commas. */
  related?: string
}

/** The terms whose labels match a text, counted in the population of the condition. */
export const fetchTerms = async (params: TermsParams): Promise<TermsResponse> =>
  unwrap(
    await api.GET("/api/terms", {
      params: {
        query: defined({
          field: params.field,
          query: params.query,
          q: q(params.q),
          unit: params.unit,
          facetSelfExclude: params.selfExclusion,
          limit: params.limit,
          related: params.related,
        }),
      },
    }),
  )

export type TermChildrenParams = {
  field: string
  termId: string
  q: string | null
  unit: Unit
  selfExclusion: boolean
}

/** The child terms of a term of a field, counted in the population of the condition. */
export const fetchTermChildren = async (params: TermChildrenParams) =>
  unwrap(
    await api.GET("/api/terms/children", {
      params: {
        query: defined({
          field: params.field,
          termId: params.termId,
          q: q(params.q),
          unit: params.unit,
          facetSelfExclude: params.selfExclusion,
        }),
      },
    }),
  )

export const useTerms = (params: TermsParams, enabled = true) =>
  useQuery({
    queryKey: ["terms", params],
    queryFn: (): Promise<TermsResponse> => fetchTerms(params),
    enabled,
    placeholderData: (previous) => previous,
  })

