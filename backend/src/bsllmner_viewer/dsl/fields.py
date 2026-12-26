"""Fields of the condition DSL and the operators each accepts."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Final, Literal

type FieldKind = Literal["term", "related_term", "status", "assay", "organism", "date", "bioproject"]
type Operator = Literal["eq", "between"]

type Status = Literal[
    "mapped_exact",
    "mapped_selected",
    "unmapped_no_candidate",
    "unmapped_rejected",
    "not_stated",
    "extraction_failed",
]
type GroupName = Literal["mapped", "unmapped", "no_value"]

STATUS_GROUPS: dict[GroupName, tuple[Status, ...]] = {
    "mapped": ("mapped_exact", "mapped_selected"),
    "unmapped": ("unmapped_no_candidate", "unmapped_rejected"),
    "no_value": ("not_stated", "extraction_failed"),
}
STATUSES: tuple[Status, ...] = tuple(s for group in STATUS_GROUPS.values() for s in group)

MAPPED_EXACT: Final[Status] = "mapped_exact"
MAPPED_SELECTED: Final[Status] = "mapped_selected"
MAPPED: Final[GroupName] = "mapped"

STATUS_SUFFIX = "_status"

# The value of a term field that matches the BioSamples without a term in the field. It has no colon, so it is never a
# term ID.
NO_TERM: Final = "no_term"


def expand_status(value: str) -> tuple[Status, ...]:
    """The statuses under a status group, or an empty tuple when the value is not a group name."""
    for group, statuses in STATUS_GROUPS.items():
        if value == group:
            return statuses
    return ()


@dataclass(frozen=True, slots=True)
class FieldDef:
    """A field of the condition DSL.

    `annotation_field` is the annotation field of a term field and of a status field. A related term field has
    `source_field`, the annotation field whose terms give the related terms, and `target_field`, the annotation field
    that the related terms belong to.
    """

    name: str
    kind: FieldKind
    annotation_field: str | None = None
    source_field: str | None = None
    target_field: str | None = None

    @property
    def operators(self) -> tuple[Operator, ...]:
        if self.kind == "date":
            return ("eq", "between")
        return ("eq",)


@dataclass(frozen=True, slots=True)
class RelatedTermFieldSpec:
    """The name of a related term field of a dataset, with its source field and its target field."""

    name: str
    source_field: str
    target_field: str


_FIXED: tuple[FieldDef, ...] = (
    FieldDef("library_strategy", "assay"),
    FieldDef("organism_id", "organism"),
    FieldDef("date_published", "date"),
    FieldDef("bioproject", "bioproject"),
)


class FieldSet:
    """The DSL fields of one dataset: the fixed fields, two per annotation field, and the related term fields.

    `related_term_fields` are in the order of the dataset. The source field and the target field of each of them are
    annotation fields, and its name is not the name of another field.
    """

    def __init__(
        self,
        annotation_fields: tuple[str, ...] | list[str],
        target_assays: tuple[str, ...] | None = None,
        related_term_fields: Iterable[RelatedTermFieldSpec] = (),
    ) -> None:
        self.annotation_fields: tuple[str, ...] = tuple(annotation_fields)
        # The values of `library_strategy` that a condition may name; None accepts any value.
        self.target_assays = target_assays
        defs: dict[str, FieldDef] = {}
        for name in self.annotation_fields:
            defs[name] = FieldDef(name, "term", name)
            defs[name + STATUS_SUFFIX] = FieldDef(name + STATUS_SUFFIX, "status", name)
        related: list[FieldDef] = []
        for spec in related_term_fields:
            if spec.name in defs or any(spec.name == fixed.name for fixed in _FIXED):
                raise ValueError(f"the related term field {spec.name!r} has the name of another field")
            for annotation_field in (spec.source_field, spec.target_field):
                if annotation_field not in self.annotation_fields:
                    raise ValueError(f"{annotation_field!r} of {spec.name!r} is not an annotation field")
            related.append(
                FieldDef(spec.name, "related_term", source_field=spec.source_field, target_field=spec.target_field)
            )
            defs[spec.name] = related[-1]
        for fixed in _FIXED:
            defs[fixed.name] = fixed
        self._defs = defs
        self._related = tuple(related)
        # A clause on a related term field counts as a clause on the target field of the related term field.
        self.targets: Mapping[str, str] = {f.name: f.target_field for f in related if f.target_field is not None}

    def get(self, name: str) -> FieldDef | None:
        return self._defs.get(name)

    def __contains__(self, name: str) -> bool:
        return name in self._defs

    def names(self) -> tuple[str, ...]:
        return tuple(self._defs)

    def related_term_fields(self, target_field: str | None = None) -> tuple[FieldDef, ...]:
        """The related term fields in the order of the dataset: all of them, or those of one target field."""
        if target_field is None:
            return self._related
        return tuple(f for f in self._related if f.target_field == target_field)
