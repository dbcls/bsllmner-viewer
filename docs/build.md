# Build

This document specifies what build reads, what build validates, and how build produces a store. [data-model.md](data-model.md) defines the meaning of the stored data. [operations.md](operations.md) gives the commands that run build.

## Inputs

The inputs of build are of three kinds: a manifest, runs, and reference data.

### Manifest

A manifest is a YAML file that defines a dataset. Every build operation ([Operations](#operations)) reads a manifest. A manifest contains these items:

- the name of the dataset
- the target assays, as a list of SRA `library_strategy` values
- the excluded fields, as a list of names of fields of the select configurations. This item is optional. The store has no data of an excluded field ([Reading annotations](#reading-annotations)).
- the list of runs, in order. For each run, the manifest gives a result file, an input file, a select configuration, and the version of bsllmner-mk2 that the run used. A run can also have a reselect run ([Runs](#runs)), for which the manifest gives a name, a result file, and the version of bsllmner-mk2.
- the location and the snapshot date of each source of reference data. For the ontologies, the manifest lists the files of each ontology.
- the location and the snapshot date of the related term data. This item is optional. Without this item, the dataset has no related term fields ([Related term data](#related-term-data)).

A path in a manifest is relative to the directory of the manifest. The manifest model in the build package defines the format. A manifest looks like this:

```yaml
name: bsllmner-qwen38
target_assays: [RNA-Seq, ChIP-Seq, ATAC-seq]
excluded_fields: [chip_antigen]
runs:
  - name: chipatlas_hg38_qwen38_part1
    result: ro-crate/run-results/select_chipatlas_hg38_qwen38_part1.json
    input: ro-crate/inputs/chipatlas_hg38/bs_entries_chipatlas_hg38_part1.jsonl
    select_config: ro-crate/config/select-config-hg38.json
    mk2_version: bed6d68
    reselect:
      name: chipatlas_hg38_qwen38_part1_gene_reselect
      result: ro-crate/run-results/select_chipatlas_hg38_qwen38_part1_gene_reselect.json
      mk2_version: 497cfc5
reference:
  ontologies:
    - name: MONDO
      files: [ro-crate/ontology/mondo_human_subset.owl, ontology/mondo.obo]
      snapshot_date: "2026-09-17"
  sra_experiments:
    path: converter/sra/jsonl/20260507
    snapshot_date: "2026-05-07"
  dblink:
    path: converter/dblink/dblink.duckdb
    snapshot_date: "2026-06-25"
  bioprojects:
    path: converter/bioproject/jsonl/20260423
    snapshot_date: "2026-04-23"
  chip_atlas:
    path: reference/experimentList.tab
    snapshot_date: "2026-09-17"
  related_terms:
    path: reference/related-terms.tsv
    snapshot_date: "2026-12-25"
```

### Runs

A run is one execution of `bsllmner2_select` of bsllmner-mk2. A run has three files:

| File | Format |
|---|---|
| Result | SelectResult JSON, as specified in the bsllmner-mk2 data format documentation |
| Input | The BioSample JSONL that the execution read. Each line is one NCBI BioSample entry, in the form of an export from BioSample XML (`Ids`, `Description`, `Attributes`, `submission_date`, `publication_date`, `last_update`). An entry is either wrapped as `{"BioSample": {...}, "accession": ...}`, or has the same members at the top level next to `accession` |
| Select configuration | The select configuration JSON that the execution read, which maps each field to an ontology file |

A run can have one reselect run. A reselect run is one execution of `bsllmner2_reselect` of bsllmner-mk2, which selects terms again for the values that a run left without a term. The result of a reselect run is a SelectResult that contains, in full, each entry that the reselect run processed. If the result of the reselect run has an entry for a BioSample, then build reads that entry instead of the entry of the run. The reselect run read the input file and the select configuration of the run, so a reselect run has no files of its own except the result.

From an input entry, build takes these items:

- the organism (`Description.Organism`)
- the title
- the publication date (`publication_date`, see [data-model.md](data-model.md#publication-date))
- the description (`Description.Comment.Paragraph`, `Description.SampleName`, and `Description.Synonym`)
- the attributes (`Attributes.Attribute`)
- the other members of the entry, as the record of the entry, without the contacts of the owner (`Owner.Contacts`)

A paragraph is a string or a list of strings. A synonym is an object or a list of objects, and each object holds the synonym in `content`.

From the record, build keeps each value that evidence points to, together with the path of the value in the entry, such as `Owner.Name`. While build ingests the run, build finds this evidence ([provenance.md](provenance.md#when-build-finds-evidence)).

The store keeps every attribute of an input entry that has a value, and keeps a number as text. An attribute without `content`, or with a null `content`, has no value.

When build computes the derived data ([Operations](#operations)), build removes from every BioSample some attributes that record how the BioSample was submitted and archived ([data-model.md](data-model.md#original-metadata)). The names of these attributes are the names that bsllmner-mk2 lists in its `filter_keys.json`, and the build package holds a copy of the list. However, build removes the attributes of a name only if no evidence of any BioSample points to an attribute of that name. Therefore, build removes no attribute that evidence points to. If evidence of one BioSample points to an attribute of a name, then build keeps the attributes of that name in every BioSample. The api does not return a removed attribute, and a keyword does not match the value of a removed attribute.

### Reference data

| Source | Used for |
|---|---|
| Ontology files: Web Ontology Language (OWL) files in RDF/XML, or OBO files. The manifest lists the files of each ontology | Term labels, synonyms, and parent–child relations |
| SRA Experiment JSONL (ddbj-search-converter) | `library_strategy` of experiments |
| DBLink DuckDB file (ddbj-search-converter, table `dbxref`) | BioSample–SRA Experiment, SRA Experiment–SRA Run, and BioSample–BioProject relations |
| BioProject JSONL (ddbj-search-converter) | BioProject titles |
| ChIP-Atlas experiment list | SRA Experiments that ChIP-Atlas processed, and their genome assemblies, for external links |
| Related term data: a TSV file that `bsllmner-viewer-build related-terms` writes from the TogoID API | Related terms ([Related term data](#related-term-data)) |

If the source of SRA Experiments or of BioProjects is a directory, then build reads every `*.jsonl` file under the directory. For SRA Experiments, build reads only the files whose names contain `experiment`. The ChIP-Atlas experiment list is the `experimentList.tab` file that ChIP-Atlas publishes.

Give build a complete export of each source. ddbj-search-converter also writes exports that contain only the records that changed since an earlier export, in the same format. build cannot tell such an export from a complete export. With such an export, build stops with no error, but an experiment that the export does not contain has no library strategy, and its BioSamples are not part of the population.

The runs use subsets of the ontologies, and the select configurations refer to these subsets. The subsets define the terms that an annotation can have, but the subsets do not contain the term hierarchy. Therefore, for each ontology, the manifest lists the subsets and also a complete release of the ontology, which contains the parent–child relations.

From every file of an ontology, build reads the terms and the relations. If two files define the same term, then build takes the label from the earlier file. The order of the files is the order of the ontologies in the manifest, and then the order of the files of each ontology. [data-model.md](data-model.md#term-hierarchy) specifies which relations build reads as parent relations, and which terms build skips.

Of the terms in an ontology file, build reads only the terms whose IDs are compact URIs (CURIEs) of the form `PREFIX:local`, after build converts each OBO address into a CURIE. For example, build converts `http://purl.obolibrary.org/obo/CL_0000000` into `CL:0000000`. If the address of a term or a parent gives no prefix, then build does not read the term or the parent. For example, MONDO refers to a gene as `http://identifiers.org/hgnc/5032`. This address gives no prefix, so build does not read that gene.

After the runs, build reads the reference data. In two cases, build stops with an error that names the file or the experiment:

- The reference data has a file that build cannot read.
- The SRA Experiment data gives more than one library strategy to an experiment of the dataset.

If the SRA Experiment data has the same row twice, then build treats the two rows as one row.

### Related term data

The related term data gives, for each related term field ([data-model.md](data-model.md#related-terms)), the terms of the target field that belong to each term of the source field. The data comes from [TogoID](https://togoid.dbcls.jp/), a service that links the identifiers of databases. The build package defines the related term fields, and gets the data of each field through one or more routes of the TogoID API:

| Related term field | Source field | Target field | Meaning | TogoID routes |
|---|---|---|---|---|
| `disease_from_cell_line` | `cell_line` | `disease` | The cell line is a model of the disease. | `cellosaurus,ncit_disease,mondo` and `cellosaurus,orphanet_phenotype,mondo` |
| `tissue_from_cell_line_origin` | `cell_line` | `tissue` | The cell line was derived from the tissue. | `cellosaurus,TIO_000150,uberon` |
| `tissue_from_cell_line_disease` | `cell_line` | `tissue` | The disease of the cell line is observed in the tissue. | `cellosaurus,ncit_disease,ncit_tissue,uberon` |
| `cell_type_from_cell_line` | `cell_line` | `cell_type` | The cell line was derived from the cell type. | `cellosaurus,cl` |
| `tissue_from_cell_type` | `cell_type` | `tissue` | The cell type is part of the tissue. | `cl,uberon` |
| `tissue_from_disease` | `disease` | `tissue` | The disease occurs in the tissue. | `mondo,uberon` and `mondo,ncit_disease,ncit_tissue,uberon` |
| `cell_type_from_disease` | `disease` | `cell_type` | The disease occurs in the cell type. | `mondo,cl` |

- The name of a related term field has the form `<target field>_from_<source field>`, with a suffix if several fields have the same source field and the same target field. The name is also the name of the field in the condition DSL ([api.md](api.md#fields)).
- If a related term field has several routes, then the data of the field is the union of the results of the routes. The rules of [data-model.md](data-model.md#related-terms) therefore apply to the terms of all the routes together. For example, if one route gives kidney for a disease and another route gives nephron tubule, then build keeps only nephron tubule.
- `tissue_from_cell_line_origin` uses only the tissues that Cellosaurus records as in situ, and not the tissues that Cellosaurus records as metastatic sites, because a metastatic site is not the tissue that the cell line belongs to. `tissue_from_cell_line_disease` gives the tissue of such a cell line through the disease of the cell line.
- `tissue_from_cell_type` uses only the TogoID table in which a cell type is part of a tissue. TogoID also has a table in which a tissue has a cell type as a part. That table links a cell type that occurs in many organs, such as fibroblast, to each of these organs. Therefore, that table cannot tell the tissue of a BioSample from its cell type.
- The TogoID tables between two ontologies already give the terms of a term to the descendants of the term. Therefore, build does not follow the term hierarchy of the source field. The route of `tissue_from_disease` through the NCI Thesaurus (NCIt) is an exception. This route gives tissues only to the diseases that NCIt links to a tissue, so a disease can lack a tissue that the route gives to an ancestor of the disease.

The related term data is one TSV file without a header line. Each line has three columns: the name of a related term field, a term ID of the source field, and a term ID of the target field, for example `disease_from_cell_line`, `CVCL:0031`, and `MONDO:0004953`. `bsllmner-viewer-build related-terms` writes the file for the annotation terms of a store ([operations.md](operations.md#getting-the-related-term-data)).

- If the source field or the target field of a related term field is not a field of the dataset, then build ignores the lines of that related term field.
- If the target term of a line is neither a term of the ontology files of the manifest nor a term of an annotation, then build ignores the line, because such a term has no label and no place in the term hierarchy. For example, TogoID can give a term that an ontology file marks as obsolete.
- If the file has no line for an annotation term of the dataset, then the BioSamples with that term get no related terms. Build cannot tell an annotation term that the file lacks from an annotation term without related terms.

## Validation

Before a build operation ingests anything, the operation validates its inputs, and stops at the first violation. The error names the file, the run, or the field that violates the rule, and also names the line if the file has lines. The later steps of build assume that the following rules are true:

- Every run and every reselect run of the dataset has the same `run_metadata.model`.
- Every run and every reselect run has `run_metadata.status` equal to `completed`.
- The names of the ontologies are unique.
- Every path of the reference data in the manifest exists.
- No run is ingested twice. The names of the runs and of the reselect runs are unique, and no two of them have the same result file.
- A field is multi-valued (`"value_type": "array"` in the select configuration) either in every run that has the field, or in no run.
- Every excluded field of the manifest is a field of the select configuration of at least one run.
- No `accession` occurs more than once in the result of a run.
- Every non-empty line of an input file is a JSON object with an `accession`.
- The `taxonomy_id` of an input entry is absent, null, empty, or an integer from 1 to 2147483647, written as a JSON number or as a string of ASCII digits.
- The `run_metadata` of a result has `run_name`, `model`, and `status`.
- The `accession` of every entry of a run result appears in the input file of the run.
- The result of a reselect run has `run_metadata.reselect`. Its `source_run_name` is the `run_metadata.run_name` of the run, and its `source_sha256` is the SHA-256 checksum of the result file of the run.
- No `accession` occurs more than once in the result of a reselect run. The `accession` of every entry of the result of a reselect run appears in the result of the run, and the entry has the same `extract` as the entry of the run.
- Every line of the related term data has three columns. The first column is the name of a related term field of the build package, and the other two columns are CURIEs.

## Reading annotations

For each annotation, build reads the status and the term from an entry of a SelectResult. [data-model.md](data-model.md#annotation-status) defines the statuses.

In the result of a run, build reads the fields of the select configuration of the run, except the excluded fields of the manifest. A select configuration can have a field whose only purpose is to keep the LLM from extracting a kind of value into the other fields. If the manifest excludes such a field, then the store has no annotations and no evidence of the field, the searchable text has no values of the field, and the api does not list the field among the fields of the dataset.

For each field, build reads the extracted values from `extract.extracted[field]`. If `extract.extracted[field]` is a string, then the string is the extracted value. If `extract.extracted[field]` is an array, then each string element of the array is an extracted value. An empty string is not a value. If an array holds the same string several times, then the string gives one value, at the position of its first occurrence. For example, an array with 400 copies of the string `GFP-TF or GFP only as control` and 3 other strings gives 4 values.

An extracted value is mapped if `results[field]` has an element that meets two conditions: the `value` of the element equals the extracted value, and the `term_id` of the element is not null. In that case, build takes the term from that element.

| Status | Condition |
|---|---|
| `extraction_failed` | `extract.extracted` is null or is not an object. This status applies to every field of the BioSample. |
| `not_stated` | `extract.extracted[field]` is null, absent, or contains no string. |
| `mapped_exact` | The value is mapped, and `select_timings[field][value]` does not exist. |
| `mapped_selected` | The value is mapped, and `select_timings[field][value]` exists. |
| `unmapped_rejected` | The value is not mapped, and `search_results[field][value]` or `text2term_results[field][value]` is non-empty. |
| `unmapped_no_candidate` | The value is not mapped, and both `search_results[field][value]` and `text2term_results[field][value]` are empty or absent. |

The values `exact_match` and `reasoning` in `results[field]` do not show how a term was determined. A term that the LLM selected has the `exact_match` value of the selected candidate. If the LLM returns no reasoning, then the term also has the `reasoning` of the candidate.

## BioSamples in multiple runs

A BioSample can appear in more than one run if the dataset combines sources of BioSamples that overlap. For example, assume that a BioSample has both ChIP-Seq experiments and RNA-Seq experiments. Then both a run of the ChIP-Atlas BioSamples and a run of the RNA-Seq BioSamples analyze the BioSample, so that the results of each source are complete without the other source.

The store keeps the annotations of exactly one run for each BioSample. Of the runs that have the BioSample, build uses the run that is first in the list of runs of the manifest. From that run, build takes all annotations, all attributes, and the date of the BioSample, and build never combines values from different runs. Here, a run and its reselect run count as one run. The choice of the run depends only on the order of the list of runs, not on the contents of the runs or on the order of ingestion. An append adds runs after every existing run, so an append never changes a BioSample that is already in the store.

## Operations

Every build operation writes a new store file, and does not change any store that the operation reads.

| Operation | Input | Effect |
|---|---|---|
| Full build | A manifest | Ingests all runs and all reference data, and computes the derived data |
| Append | A store with the current schema version, and a manifest that lists the runs of the store first, in the same order and with the same reselect runs, and then at least one more run | Ingests the runs that are not yet in the store, reads the reference data of the manifest, chooses the run of each BioSample again over all runs, and computes the derived data again |
| Reference refresh | A store with the current schema version, and a manifest that lists exactly the runs of the store, in the same order and with the same reselect runs, with updated reference data or updated target assays | Replaces the reference data, and computes the derived data again without ingesting the runs again |

The derived data consists of everything that build can compute from the runs and the reference data:

- the evidence that build finds with the names of terms ([provenance.md](provenance.md#ontology_synonym))
- the attributes that each BioSample shows
- the transitive closure of the term hierarchy
- the related terms of the BioSamples ([data-model.md](data-model.md#related-terms))
- the population
- the searchable text of the BioSamples
- auxiliary data for aggregations
- the counts of the whole population that the api returns from its dataset endpoint ([api.md](api.md#dataset))

Every operation computes the derived data again from the beginning, and does not update the derived data in place.

Compare two ways to build a store from the runs `R1..Rn`: a full build of `R1..Rn`, and a full build of `R1..Rk` with a later append of `Rk+1..Rn`. The two stores have identical contents, except for the time at which each store was created and the times at which the runs were ingested.

An append and a reference refresh accept only a store that has the current schema version. If the store has another schema version, then the operation stops, and the error asks you to run a full build.

An append and a reference refresh also require that the excluded fields of the manifest are the excluded fields of the store, because neither operation ingests the runs of the store again. If the excluded fields differ, then the operation stops, and the error asks you to run a full build.

If an operation stops with an error, then the operation removes the file that the operation was writing. If the build process is killed, then the file `<out>.partial` remains, where `<out>` is the output path. The next build with the same output path removes `<out>.partial`. If verification finds problems, then the operation still writes the store, and records the problems in the store.

## Verification

Before publication, build verifies the following in the new store:

- every table of the store schema exists,
- no BioSample is stored twice,
- the population is not empty, and
- the BioSample–BioProject relations and the SRA Experiment–SRA Run relations are not empty.

To publish a store, you switch the api to a verified store file ([architecture.md](architecture.md#a-published-store-is-never-modified)).

## Dataset version information

A store holds the following version information:

- the dataset name and the store creation time
- the model
- the bsllmner-mk2 version of each run and of each reselect run
- the checksums of the select configuration of each run, of every ontology file, and of the related term data
- the snapshot date of each source of reference data
- the target assays
- the excluded fields

The api returns all of this information from its dataset endpoint. The JSON responses of the api have an identifier of the version, which consists of the dataset name, the creation time, the model, and a digest of the complete version information. [api.md](api.md#conventions) lists the responses that do not have the identifier, and describes how the exports name the version.
