"""Store schema.

Raw tables persist what build read (runs, entries, reference data). Derived tables are recomputed from
the raw tables by every build operation. The api queries the derived tables, and reads only the raw tables
`store_meta`, `run`, `field`, `ref_ontology`, and `ref_related_term_field`. `omitted_attribute` is the one derived
table that the api does not read: it records the attribute names that derivation omitted, so that a store can be
checked against them.
"""

from __future__ import annotations

import duckdb

SCHEMA_VERSION = 11

RAW_TABLES: tuple[str, ...] = (
    "store_meta",
    "run",
    "field",
    "entry",
    "entry_annotation",
    "entry_evidence",
    "ref_ontology",
    "ref_term",
    "ref_term_synonym",
    "ref_term_parent",
    "ref_experiment",
    "ref_biosample_experiment",
    "ref_experiment_run",
    "ref_biosample_bioproject",
    "ref_bioproject",
    "ref_chip_atlas",
    "ref_related_term_field",
    "ref_related_term",
)

DERIVED_TABLES: tuple[str, ...] = (
    "biosample",
    "annotation",
    "evidence",
    "omitted_attribute",
    "term",
    "term_synonym",
    "term_parent",
    "term_closure",
    "annotation_closure",
    "related_term",
    "experiment",
    "biosample_experiment",
    "sra_run",
    "bioproject",
    "biosample_bioproject",
    "chip_atlas",
    "population",
    "searchable_text",
    "field_term_count",
    "term_search",
    "population_count",
    "assay_count",
    "organism_count",
    "field_mapped_count",
)

_RAW_DDL = """
CREATE TABLE store_meta (key VARCHAR PRIMARY KEY, value JSON NOT NULL);

CREATE TABLE run (
    run_id INTEGER PRIMARY KEY,
    manifest_index INTEGER NOT NULL,
    name VARCHAR NOT NULL UNIQUE,
    result_file VARCHAR NOT NULL,
    input_file VARCHAR NOT NULL,
    select_config_file VARCHAR NOT NULL,
    select_config_sha256 VARCHAR NOT NULL,
    mk2_version VARCHAR NOT NULL,
    model VARCHAR NOT NULL,
    entry_count INTEGER NOT NULL,
    ingested_at TIMESTAMP NOT NULL,
    reselect_name VARCHAR UNIQUE,
    reselect_result_file VARCHAR,
    reselect_mk2_version VARCHAR,
    reselect_entry_count INTEGER
);

CREATE TABLE field (
    name VARCHAR PRIMARY KEY,
    position INTEGER NOT NULL,
    multi_valued BOOLEAN NOT NULL,
    ontology_files VARCHAR[] NOT NULL
);

CREATE TABLE entry (
    run_id INTEGER NOT NULL,
    accession VARCHAR NOT NULL,
    organism_id INTEGER,
    organism_name VARCHAR,
    title VARCHAR,
    date_published DATE,
    attributes JSON NOT NULL,
    description JSON NOT NULL,
    record JSON NOT NULL
);

CREATE TABLE entry_annotation (
    run_id INTEGER NOT NULL,
    accession VARCHAR NOT NULL,
    field VARCHAR NOT NULL,
    value_index INTEGER NOT NULL,
    extracted_value VARCHAR,
    status VARCHAR NOT NULL,
    term_id VARCHAR,
    term_label VARCHAR
);

-- Evidence that build finds when it ingests a run. `item` is the position of the item in the description (title
-- first), in the record as the entry stores it, or in the attributes as the input entry gives them.
CREATE TABLE entry_evidence (
    run_id INTEGER NOT NULL,
    accession VARCHAR NOT NULL,
    field VARCHAR NOT NULL,
    value_index INTEGER NOT NULL,
    kind VARCHAR NOT NULL,
    item INTEGER NOT NULL,
    in_name BOOLEAN NOT NULL,
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    strategy VARCHAR NOT NULL
);

CREATE TABLE ref_ontology (
    name VARCHAR PRIMARY KEY,
    files VARCHAR[] NOT NULL,
    checksums VARCHAR[] NOT NULL,
    snapshot_date VARCHAR
);

CREATE TABLE ref_term (
    term_id VARCHAR NOT NULL,
    ontology VARCHAR NOT NULL,
    source_index INTEGER NOT NULL,
    label VARCHAR
);

CREATE TABLE ref_term_synonym (term_id VARCHAR NOT NULL, synonym VARCHAR NOT NULL);
CREATE TABLE ref_term_parent (term_id VARCHAR NOT NULL, parent_id VARCHAR NOT NULL);

CREATE TABLE ref_experiment (accession VARCHAR NOT NULL, library_strategy VARCHAR);
CREATE TABLE ref_biosample_experiment (biosample VARCHAR NOT NULL, experiment VARCHAR NOT NULL);
CREATE TABLE ref_experiment_run (experiment VARCHAR NOT NULL, run VARCHAR NOT NULL);
CREATE TABLE ref_biosample_bioproject (biosample VARCHAR NOT NULL, bioproject VARCHAR NOT NULL);
CREATE TABLE ref_bioproject (accession VARCHAR NOT NULL, title VARCHAR);
CREATE TABLE ref_chip_atlas (experiment VARCHAR NOT NULL, assembly VARCHAR NOT NULL);

-- The related term fields of the dataset, and the lines of the related term data for these fields.
CREATE TABLE ref_related_term_field (
    name VARCHAR PRIMARY KEY,
    position INTEGER NOT NULL,
    source_field VARCHAR NOT NULL,
    target_field VARCHAR NOT NULL
);
CREATE TABLE ref_related_term (field VARCHAR NOT NULL, source_term VARCHAR NOT NULL, target_term VARCHAR NOT NULL);
"""


def create_raw_tables(con: duckdb.DuckDBPyConnection) -> None:
    con.execute(_RAW_DDL)
    con.execute("INSERT INTO store_meta VALUES ('schema_version', ?)", [str(SCHEMA_VERSION)])


def drop_derived_tables(con: duckdb.DuckDBPyConnection) -> None:
    for table in DERIVED_TABLES:
        con.execute(f"DROP TABLE IF EXISTS {table}")
