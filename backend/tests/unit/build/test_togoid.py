from __future__ import annotations

import socket
from collections.abc import Sequence

import pytest

from bsllmner_viewer.build import togoid
from bsllmner_viewer.build.errors import BuildError
from bsllmner_viewer.build.togoid import MAX_RESULTS, Pair, convert, convert_all
from tests.togoid_fake import FakeTogoId

ROUTE = "cellosaurus,ncit_disease,mondo"


def test_convert_sends_the_route_and_the_ids_and_returns_the_pair_of_each_result(togoid_api: FakeTogoId) -> None:
    togoid_api.relations[ROUTE] = {"CVCL:0031": ["MONDO:0004953", "MONDO:0007254"], "CVCL:0027": ["MONDO:0018666"]}
    pairs = convert(ROUTE, ["CVCL:0031", "CVCL:0030", "CVCL:0027"])
    assert pairs == [
        ("CVCL:0031", "MONDO:0004953"),
        ("CVCL:0031", "MONDO:0007254"),
        ("CVCL:0027", "MONDO:0018666"),
    ]
    assert togoid_api.requests == [
        {"route": ROUTE, "ids": "CVCL:0031,CVCL:0030,CVCL:0027", "report": "pair", "format": "json"}
    ]


def test_convert_with_ids_that_the_route_does_not_have_returns_no_pairs(togoid_api: FakeTogoId) -> None:
    togoid_api.relations[ROUTE] = {"CVCL:0031": ["MONDO:0004953"]}
    assert convert(ROUTE, ["CVCL:0030", "EFO:0000001"]) == []


def test_convert_with_a_route_that_the_api_does_not_have_fails_and_does_not_ask_again(togoid_api: FakeTogoId) -> None:
    with pytest.raises(BuildError, match=r"rejected the route cellosaurus,mondo: status 400.*no route"):
        convert("cellosaurus,mondo", ["CVCL:0031"])
    assert len(togoid_api.requests) == 1


@pytest.mark.parametrize("status", [429, 500, 503])
def test_convert_asks_again_after_a_response_that_tells_a_failure_of_the_server(
    togoid_api: FakeTogoId, status: int
) -> None:
    togoid_api.relations[ROUTE] = {"CVCL:0031": ["MONDO:0004953"]}
    togoid_api.failures = [status, status, status]
    assert convert(ROUTE, ["CVCL:0031"]) == [("CVCL:0031", "MONDO:0004953")]
    assert len(togoid_api.requests) == 4


def test_convert_stops_after_four_failed_attempts(togoid_api: FakeTogoId) -> None:
    togoid_api.relations[ROUTE] = {"CVCL:0031": ["MONDO:0004953"]}
    togoid_api.failures = [503] * 5
    with pytest.raises(BuildError, match=r"did not answer the route .* in 4 attempts: status 503"):
        convert(ROUTE, ["CVCL:0031"])
    assert len(togoid_api.requests) == 4


def test_convert_without_a_server_at_the_address_fails_with_a_build_error(monkeypatch: pytest.MonkeyPatch) -> None:
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]
    monkeypatch.setattr(togoid, "API_URL", f"http://127.0.0.1:{port}/convert")
    monkeypatch.setattr(togoid, "RETRY_WAIT_SECONDS", 0.0)
    with pytest.raises(BuildError, match="did not answer the route"):
        convert(ROUTE, ["CVCL:0031"])


@pytest.mark.parametrize(
    "body",
    [
        b"<html>Bad gateway</html>",
        b"[]",
        b'{"route": []}',
        b'{"results": {"CVCL:0031": "MONDO:0004953"}}',
        b'{"results": [["CVCL:0031"]]}',
        b'{"results": [["CVCL:0031", "NCIT:C4194", "MONDO:0004953"]]}',
        b'{"results": [["CVCL:0031", 4953]]}',
        b'{"results": ["CVCL:0031"]}',
    ],
)
def test_convert_with_a_response_that_is_not_a_list_of_pairs_fails_and_does_not_ask_again(
    togoid_api: FakeTogoId, body: bytes
) -> None:
    togoid_api.failures = [body]
    with pytest.raises(BuildError, match="TogoID API returned"):
        convert(ROUTE, ["CVCL:0031"])
    assert len(togoid_api.requests) == 1


def _with_results(count: int) -> tuple[list[str], set[Pair]]:
    """Two IDs that have `count` results together, and these results."""
    ids = ["X:1", "X:2"]
    pairs = {("X:1", f"Y:{n}") for n in range(count - 1)} | {("X:2", "Y:0")}
    return ids, pairs


@pytest.mark.parametrize(("count", "requests"), [(MAX_RESULTS - 1, 1), (MAX_RESULTS, 3)])
def test_convert_all_asks_again_in_halves_only_when_a_response_has_the_documented_maximum_of_results(
    count: int, requests: int
) -> None:
    ids, pairs = _with_results(count)
    asked: list[list[str]] = []

    def cut_convert(route: str, chunk: Sequence[str]) -> list[Pair]:
        asked.append(list(chunk))
        return sorted(pair for pair in pairs if pair[0] in chunk)[:MAX_RESULTS]

    assert convert_all(ROUTE, ids, cut_convert) == pairs
    assert len(asked) == requests


def test_convert_all_with_a_source_id_that_the_request_did_not_have_fails() -> None:
    def other_form(route: str, chunk: Sequence[str]) -> list[Pair]:
        return [(i.replace(":", "_"), "MONDO:0004953") for i in chunk]

    with pytest.raises(BuildError, match=r"source ID CVCL_0031 .* the request did not have that ID"):
        convert_all(ROUTE, ["CVCL:0031"], other_form)


def test_convert_all_without_ids_sends_no_request(togoid_api: FakeTogoId) -> None:
    assert convert_all(ROUTE, []) == set()
    assert togoid_api.requests == []


def test_convert_all_sends_at_most_200_ids_in_a_request_and_keeps_their_order(togoid_api: FakeTogoId) -> None:
    ids = [f"CVCL:{n:04d}" for n in range(450)]
    togoid_api.relations[ROUTE] = {i: [f"MONDO:{n:07d}"] for n, i in enumerate(ids)}
    assert convert_all(ROUTE, ids) == {(i, f"MONDO:{n:07d}") for n, i in enumerate(ids)}
    assert [len(request["ids"].split(",")) for request in togoid_api.requests] == [200, 200, 50]
    assert togoid_api.ids(ROUTE) == ids
