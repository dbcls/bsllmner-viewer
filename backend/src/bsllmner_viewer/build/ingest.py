"""Build operations: full build, append, and reference refresh.

Every operation writes a new store file. The input store of append and refresh is only read.
"""

from __future__ import annotations

import fcntl
import logging
import os
import tempfile
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from itertools import islice
from multiprocessing import Pool
from pathlib import Path
from typing import Any

import duckdb
import pyarrow as pa
from lxml import etree

from bsllmner_viewer.build.convert import ConvertResult, ConvertTask, convert_run, sha256_of, utc_now
from bsllmner_viewer.build.derive import derive
from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.build.manifest import Manifest, RunSpec
from bsllmner_viewer.build.ontology import read_ontology
from bsllmner_viewer.build.reference import (
    load_dblink,
    read_bioprojects,
    read_chip_atlas,
    read_experiments,
    sql_literal,
)
from bsllmner_viewer.build.related_terms import RELATED_TERM_FIELDS, read_related_terms
from bsllmner_viewer.build.rows import insert_rows
from bsllmner_viewer.build.selectresult import RunMetadata, load_select_config, read_run_metadata
from bsllmner_viewer.build.verify import Verification, verify
from bsllmner_viewer.store.schema import RAW_TABLES, create_raw_tables
from bsllmner_viewer.store.version import SchemaVersionError, read_meta, require_current_schema, write_meta

log = logging.getLogger(__name__)

_CHUNK_ROWS = 500_000
_RUN_TABLES = ("run", "field", "entry", "entry_annotation", "entry_evidence")


def build_full(manifest: Manifest, out: Path, *, workers: int = 4, threads: int | None = None) -> Verification:
    _check_reference_paths(manifest)
    _check_related_terms(manifest)
    _check_excluded_fields(manifest)
    with _new_store(out, threads) as con:
        _load_fields(con, manifest, manifest.runs)
        _ingest_runs(con, manifest, manifest.runs, first_index=0, workers=workers, existing_model=None)
        _load_reference(con, manifest)
        return _finish(con, manifest)


def build_append(
    manifest: Manifest, store: Path, out: Path, *, workers: int = 4, threads: int | None = None
) -> Verification:
    _check_reference_paths(manifest)
    _check_related_terms(manifest)
    with _new_store(out, threads) as con:
        existing = _copy_run_tables(con, store, _excluded_fields(manifest))
        new_runs = _new_runs(manifest, existing)
        if not new_runs:
            raise BuildError("the manifest has no runs that are not already in the store")
        _load_fields(con, manifest, new_runs)
        model = str(con.execute("SELECT model FROM run LIMIT 1").fetchone()[0])  # type: ignore[index]
        _ingest_runs(con, manifest, new_runs, first_index=len(existing), workers=workers, existing_model=model)
        _load_reference(con, manifest)
        return _finish(con, manifest)


def build_refresh(manifest: Manifest, store: Path, out: Path, *, threads: int | None = None) -> Verification:
    _check_reference_paths(manifest)
    _check_related_terms(manifest)
    with _new_store(out, threads) as con:
        existing = _copy_run_tables(con, store, _excluded_fields(manifest))
        if [_run_key(r) for r in manifest.runs] != existing:
            raise BuildError(
                "a reference refresh requires the manifest to list exactly the runs in the store, with the same "
                "reselect runs"
            )
        _load_reference(con, manifest)
        return _finish(con, manifest)


@contextmanager
def _new_store(out: Path, threads: int | None) -> Iterator[duckdb.DuckDBPyConnection]:
    """A connection to a new store that is written next to `out` and moved to `out` when the block completes.

    A file that already exists at `out` is never replaced: the build raises BuildError instead. If the block raises,
    the files that this build wrote are removed.
    """
    if out.exists():
        raise BuildError(f"{out} already exists; every build writes a new store file")
    out.parent.mkdir(parents=True, exist_ok=True)
    partial = out.with_name(out.name + ".partial")
    _require_unused(partial, out)
    _remove_store_files(partial)
    con = duckdb.connect(str(partial))
    try:
        if threads:
            con.execute(f"SET threads = {int(threads)}")
        con.execute("SET preserve_insertion_order = false")
        create_raw_tables(con)
        yield con
    except BaseException:
        con.close()
        _remove_store_files(partial)
        raise
    con.close()
    try:
        os.link(partial, out)
    except FileExistsError:
        _remove_store_files(partial)
        raise BuildError(f"{out} already exists; every build writes a new store file") from None
    _remove_store_files(partial)


def _require_unused(partial: Path, out: Path) -> None:
    """Stop when another build holds the partial file: DuckDB keeps an exclusive lock on a store file that it writes."""
    try:
        fd = os.open(partial, os.O_RDWR)
    except FileNotFoundError:
        return
    try:
        fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise BuildError(f"another build is writing {out}") from None
    finally:
        os.close(fd)


def _remove_store_files(path: Path) -> None:
    path.unlink(missing_ok=True)
    path.with_name(path.name + ".wal").unlink(missing_ok=True)


def _run_key(run: RunSpec) -> tuple[str, str | None]:
    """The name of the run and the name of its reselect run, which identify the run among the runs of a store."""
    return run.name, run.reselect.name if run.reselect is not None else None


def _copy_run_tables(con: duckdb.DuckDBPyConnection, store: Path, excluded: list[str]) -> list[tuple[str, str | None]]:
    """Copy run-derived raw tables from an existing store; returns the keys of its runs (`_run_key`) in manifest order.

    The store must have the current schema version, so the raw tables of both stores have the same columns. The store
    must also exclude the fields `excluded`, because the copied tables hold the fields that the store read.
    """
    if not store.exists():
        raise BuildError(f"store {store} does not exist")
    con.execute(f"ATTACH '{sql_literal(store)}' AS src (READ_ONLY)")
    try:
        try:
            require_current_schema(con, store, catalog="src")
        except SchemaVersionError as e:
            raise BuildError(str(e)) from e
        stored = sorted(read_meta(con, "excluded_fields", catalog="src") or [])
        if stored != excluded:
            raise BuildError(
                f"{store} has the excluded fields {_names(stored)}, and the manifest has the excluded fields "
                f"{_names(excluded)}; write a new store with a full build"
            )
        for table in _RUN_TABLES:
            con.execute(f"INSERT INTO {table} SELECT * FROM src.{table}")
        keys = [
            (str(name), None if reselect is None else str(reselect))
            for name, reselect in con.execute(
                "SELECT name, reselect_name FROM src.run ORDER BY manifest_index"
            ).fetchall()
        ]
    finally:
        con.execute("DETACH src")
    return keys


def _new_runs(manifest: Manifest, existing: list[tuple[str, str | None]]) -> list[RunSpec]:
    keys = [_run_key(r) for r in manifest.runs]
    if keys[: len(existing)] != existing:
        raise BuildError(
            "the manifest must list the runs already in the store first, in the same order and with the same "
            "reselect runs"
        )
    return list(manifest.runs[len(existing) :])


def _excluded_fields(manifest: Manifest) -> list[str]:
    """The excluded fields of the manifest, each once and in sorted order.

    Two manifests that exclude the same fields then give the same store.
    """
    return sorted(set(manifest.excluded_fields))


def _names(fields: list[str]) -> str:
    return ", ".join(repr(name) for name in fields) if fields else "(none)"


def _check_excluded_fields(manifest: Manifest) -> None:
    """Stop if the manifest excludes a field that no select configuration of its runs has, such as a misspelled name."""
    configs = {manifest.resolve(run.select_config) for run in manifest.runs}
    known = {name for path in configs for name in load_select_config(path).fields}
    unknown = [name for name in _excluded_fields(manifest) if name not in known]
    if unknown:
        raise BuildError(f"excluded fields that are not in the select configuration of any run: {_names(unknown)}")


def _load_fields(con: duckdb.DuckDBPyConnection, manifest: Manifest, runs: Iterable[RunSpec]) -> None:
    """Merge the select configurations of the runs into the field table, without the excluded fields."""
    excluded = set(manifest.excluded_fields)
    existing: dict[str, tuple[bool, list[str]]] = {
        name: (multi, list(files))
        for name, multi, files in con.execute("SELECT name, multi_valued, ontology_files FROM field").fetchall()
    }
    order = [str(r[0]) for r in con.execute("SELECT name FROM field ORDER BY position").fetchall()]
    for run in runs:
        config = load_select_config(manifest.resolve(run.select_config))
        for name, spec in config.fields.items():
            if name in excluded:
                continue
            multi = spec.value_type == "array"
            if name in existing:
                if existing[name][0] != multi:
                    raise BuildError(f"field {name!r} is single-valued in one run and multi-valued in another")
                if spec.ontology_file and spec.ontology_file not in existing[name][1]:
                    existing[name][1].append(spec.ontology_file)
            else:
                existing[name] = (multi, [spec.ontology_file] if spec.ontology_file else [])
                order.append(name)
    con.execute("DELETE FROM field")
    for position, name in enumerate(order):
        multi, files = existing[name]
        con.execute("INSERT INTO field VALUES (?, ?, ?, ?)", [name, position, multi, files])


def _ingest_runs(
    con: duckdb.DuckDBPyConnection,
    manifest: Manifest,
    runs: list[RunSpec],
    *,
    first_index: int,
    workers: int,
    existing_model: str | None,
) -> None:
    fields = tuple(str(r[0]) for r in con.execute("SELECT name FROM field ORDER BY position").fetchall())
    with tempfile.TemporaryDirectory(prefix="bsllmner-viewer-build-") as tmp:
        tasks = [
            ConvertTask(
                run_id=first_index + i + 1,
                name=run.name,
                result_file=manifest.resolve(run.result),
                input_file=manifest.resolve(run.input),
                fields=fields,
                out_dir=Path(tmp),
                reselect_name=run.reselect.name if run.reselect is not None else None,
                reselect_file=manifest.resolve(run.reselect.result) if run.reselect is not None else None,
            )
            for i, run in enumerate(runs)
        ]
        metadata = [(run.name, read_run_metadata(t.result_file)) for run, t in zip(runs, tasks, strict=True)]
        metadata += [
            (t.reselect_name, read_run_metadata(t.reselect_file))
            for t in tasks
            if t.reselect_name is not None and t.reselect_file is not None
        ]
        _validate_runs(metadata, existing_model)
        results = _convert_all(tasks, workers)
        for i, (run, result) in enumerate(zip(runs, results, strict=True)):
            config_path = manifest.resolve(run.select_config)
            reselect = run.reselect
            con.execute(
                "INSERT INTO run VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    result.run_id,
                    first_index + i,
                    run.name,
                    str(run.result),
                    str(run.input),
                    str(run.select_config),
                    sha256_of(config_path),
                    run.mk2_version,
                    result.metadata.model,
                    result.entry_count,
                    utc_now(),
                    reselect.name if reselect is not None else None,
                    str(reselect.result) if reselect is not None else None,
                    reselect.mk2_version if reselect is not None else None,
                    result.reselect_entry_count,
                ],
            )
            con.execute("INSERT INTO entry SELECT * FROM read_parquet(?)", [str(result.entries_parquet)])
            con.execute("INSERT INTO entry_annotation SELECT * FROM read_parquet(?)", [str(result.annotations_parquet)])
            con.execute("INSERT INTO entry_evidence SELECT * FROM read_parquet(?)", [str(result.evidence_parquet)])
            log.info(
                "ingested run %s: %d entries, %d annotations, %d pieces of evidence",
                run.name,
                result.entry_count,
                result.annotation_count,
                result.evidence_count,
            )


def _convert_all(tasks: list[ConvertTask], workers: int) -> list[ConvertResult]:
    if workers <= 1 or len(tasks) == 1:
        return [convert_run(t) for t in tasks]
    with Pool(processes=min(workers, len(tasks))) as pool:
        return list(pool.imap(convert_run, tasks))


def _validate_runs(runs: list[tuple[str, RunMetadata]], existing_model: str | None) -> None:
    models = {metadata.model for _, metadata in runs}
    if existing_model is not None:
        models.add(existing_model)
    if len(models) > 1:
        raise BuildError(f"runs use different models: {', '.join(sorted(models))}")
    for name, metadata in runs:
        if metadata.status != "completed":
            raise BuildError(f"run {name} has status {metadata.status!r}, expected 'completed'")


def _check_reference_paths(manifest: Manifest) -> None:
    """Stop before any run is read if a path of the reference data does not exist.

    A missing directory would otherwise read as no rows, and a missing file would stop the build only after every run
    was converted.
    """
    ref = manifest.reference
    sources = [ref.sra_experiments, ref.dblink, ref.bioprojects, ref.chip_atlas]
    if ref.related_terms is not None:
        sources.append(ref.related_terms)
    paths = [
        *(manifest.resolve(f) for ontology in ref.ontologies for f in ontology.files),
        *(manifest.resolve(s.path) for s in sources),
    ]
    missing = [str(path) for path in paths if not path.exists()]
    if missing:
        raise BuildError(f"reference data does not exist: {', '.join(missing)}")


def _check_related_terms(manifest: Manifest) -> None:
    """Stop before any run is read if a line of the related term data is not valid."""
    spec = manifest.reference.related_terms
    if spec is None:
        return
    path = manifest.resolve(spec.path)
    with _reading(path):
        for _ in read_related_terms(path):
            pass


@contextmanager
def _reading(path: Path) -> Iterator[None]:
    """Turn an error of reading a reference file into a BuildError that names the file."""
    try:
        yield
    except BuildError:
        raise
    except (OSError, UnicodeDecodeError, duckdb.Error, etree.LxmlError) as e:
        raise BuildError(f"reference data {path} cannot be read: {e}") from e


def _load_reference(con: duckdb.DuckDBPyConnection, manifest: Manifest) -> None:
    """Replace the reference data of the store with the files of the manifest."""
    for table in RAW_TABLES:
        if table.startswith("ref_"):
            con.execute(f"DELETE FROM {table}")
    ref = manifest.reference
    position = 0
    for ontology in ref.ontologies:
        files = [manifest.resolve(f) for f in ontology.files]
        checksums = []
        for file in files:
            with _reading(file):
                checksums.append(sha256_of(file))
        con.execute(
            "INSERT INTO ref_ontology VALUES (?, ?, ?, ?)",
            [ontology.name, [str(f) for f in ontology.files], checksums, ontology.snapshot_date],
        )
        for file in files:
            with _reading(file):
                _load_ontology_file(con, ontology.name, position, file)
            position += 1
        log.info("loaded ontology %s", ontology.name)
    path = manifest.resolve(ref.sra_experiments.path)
    with _reading(path):
        _insert_rows(
            con,
            "ref_experiment",
            pa.schema([("accession", pa.string()), ("library_strategy", pa.string())]),
            read_experiments(path),
        )
    log.info("loaded SRA experiments")
    path = manifest.resolve(ref.dblink.path)
    with _reading(path):
        counts = load_dblink(con, path)
    log.info("loaded DBLink edges: %s", counts)
    path = manifest.resolve(ref.bioprojects.path)
    with _reading(path):
        _insert_rows(
            con,
            "ref_bioproject",
            pa.schema([("accession", pa.string()), ("title", pa.string())]),
            read_bioprojects(path),
        )
    path = manifest.resolve(ref.chip_atlas.path)
    with _reading(path):
        _insert_rows(
            con,
            "ref_chip_atlas",
            pa.schema([("experiment", pa.string()), ("assembly", pa.string())]),
            read_chip_atlas(path),
        )
    _load_related_terms(con, manifest)
    write_meta(
        con,
        "reference_snapshots",
        {
            "sra_experiments": ref.sra_experiments.snapshot_date,
            "dblink": ref.dblink.snapshot_date,
            "bioprojects": ref.bioprojects.snapshot_date,
            "chip_atlas": ref.chip_atlas.snapshot_date,
        },
    )


def _load_related_terms(con: duckdb.DuckDBPyConnection, manifest: Manifest) -> None:
    """Load the related term fields of the dataset, and the lines of the related term data for these fields.

    A dataset has a related term field only if the manifest gives the related term data, and only if both the source
    field and the target field are fields of the dataset.
    """
    spec = manifest.reference.related_terms
    if spec is None:
        write_meta(con, "related_terms", None)
        return
    path = manifest.resolve(spec.path)
    fields = {str(name) for (name,) in con.execute("SELECT name FROM field").fetchall()}
    names: set[str] = set()
    for position, field in enumerate(RELATED_TERM_FIELDS):
        if field.source_field in fields and field.target_field in fields:
            con.execute(
                "INSERT INTO ref_related_term_field VALUES (?, ?, ?, ?)",
                [field.name, position, field.source_field, field.target_field],
            )
            names.add(field.name)
    with _reading(path):
        _insert_rows(
            con,
            "ref_related_term",
            pa.schema([("field", pa.string()), ("source_term", pa.string()), ("target_term", pa.string())]),
            (row for row in read_related_terms(path) if row[0] in names),
        )
        checksum = sha256_of(path)
    write_meta(con, "related_terms", {"sha256": checksum, "snapshot_date": spec.snapshot_date})
    log.info("loaded related terms")


def _load_ontology_file(con: duckdb.DuckDBPyConnection, name: str, index: int, file: Path) -> None:
    """Load one ontology file; `index` is its position among all ontology files of the manifest."""
    terms: list[tuple[str, str, int, str | None]] = []
    synonyms: list[tuple[str, str]] = []
    parents: list[tuple[str, str]] = []
    for term in read_ontology(file):
        terms.append((term.term_id, name, index, term.label))
        synonyms.extend((term.term_id, s) for s in term.synonyms)
        parents.extend((term.term_id, p) for p in term.parents)
    _insert_rows(
        con,
        "ref_term",
        pa.schema(
            [("term_id", pa.string()), ("ontology", pa.string()), ("source_index", pa.int32()), ("label", pa.string())]
        ),
        iter(terms),
    )
    _insert_rows(
        con, "ref_term_synonym", pa.schema([("term_id", pa.string()), ("synonym", pa.string())]), iter(synonyms)
    )
    _insert_rows(
        con, "ref_term_parent", pa.schema([("term_id", pa.string()), ("parent_id", pa.string())]), iter(parents)
    )


def _insert_rows(
    con: duckdb.DuckDBPyConnection, table: str, schema: pa.Schema, rows: Iterator[tuple[Any, ...]]
) -> None:
    while chunk := list(islice(rows, _CHUNK_ROWS)):
        insert_rows(con, table, schema, chunk)


def _finish(con: duckdb.DuckDBPyConnection, manifest: Manifest) -> Verification:
    model = str(con.execute("SELECT model FROM run LIMIT 1").fetchone()[0])  # type: ignore[index]
    write_meta(con, "name", manifest.name)
    write_meta(con, "created_at", utc_now().isoformat(timespec="seconds") + "Z")
    write_meta(con, "model", model)
    write_meta(con, "target_assays", manifest.target_assays)
    write_meta(con, "excluded_fields", _excluded_fields(manifest))
    derive(con, manifest.target_assays)
    log.info("derived query-ready tables")
    result = verify(con)
    write_meta(con, "verification", {"ok": result.ok, "problems": list(result.problems), "counts": result.counts})
    return result
