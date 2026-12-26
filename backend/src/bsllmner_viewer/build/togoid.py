"""Client of the TogoID API, which converts the identifiers of one database into the identifiers of another."""

from __future__ import annotations

import http.client
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence

import orjson

from bsllmner_viewer.build.errors import BuildError

log = logging.getLogger(__name__)

API_URL = "https://api.togoid.dbcls.jp/convert"

IDS_PER_REQUEST = 200
# The number that the API documents as the largest number of results of one request.
MAX_RESULTS = 10_000

RETRY_WAIT_SECONDS = 5.0
_ATTEMPTS = 4
_TIMEOUT_SECONDS = 180.0

type Pair = tuple[str, str]
type Convert = Callable[[str, Sequence[str]], list[Pair]]


def convert(route: str, ids: Sequence[str]) -> list[Pair]:
    """The (source ID, target ID) results of one request that converts `ids` along `route`.

    A route is a comma-separated list of TogoID datasets, from the dataset of `ids` to the target dataset. A source ID
    of a result has the form in which the request gave the ID. The API answers status 400 for a route that it does not
    have, and that request is not sent again. A request that fails for another reason is sent again after a wait.
    """
    body = urllib.parse.urlencode({"route": route, "ids": ",".join(ids), "report": "pair", "format": "json"}).encode()
    problem = ""
    for attempt in range(1, _ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(urllib.request.Request(API_URL, data=body), timeout=_TIMEOUT_SECONDS) as res:
                raw = res.read()
        except urllib.error.HTTPError as e:
            problem = f"status {e.code}: {e.read().decode(errors='replace').strip()}"
            if e.code < 500 and e.code != 429:
                raise BuildError(f"the TogoID API rejected the route {route}: {problem}") from e
        except (OSError, http.client.HTTPException) as e:
            problem = str(e) or type(e).__name__
        else:
            return _pairs(route, raw)
        if attempt < _ATTEMPTS:
            log.warning("TogoID API, route %s, attempt %d failed: %s", route, attempt, problem)
            time.sleep(RETRY_WAIT_SECONDS * attempt)
    raise BuildError(f"the TogoID API did not answer the route {route} in {_ATTEMPTS} attempts: {problem}")


def _pairs(route: str, raw: bytes) -> list[Pair]:
    try:
        doc = orjson.loads(raw)
    except orjson.JSONDecodeError as e:
        raise BuildError(f"the TogoID API returned invalid JSON for the route {route}: {e}") from e
    results = doc.get("results") if isinstance(doc, dict) else None
    if not isinstance(results, list):
        raise BuildError(f"the TogoID API returned no list of results for the route {route}")
    pairs: list[Pair] = []
    for row in results:
        if not (isinstance(row, list) and len(row) == 2 and isinstance(row[0], str) and isinstance(row[1], str)):
            raise BuildError(f"the TogoID API returned a result that is not a pair of IDs for the route {route}: {row}")
        pairs.append((row[0], row[1]))
    return pairs


def convert_all(
    route: str,
    ids: Sequence[str],
    convert: Convert = convert,
    *,
    ids_per_request: int = IDS_PER_REQUEST,
    max_results: int = MAX_RESULTS,
) -> set[Pair]:
    """Every (source ID, target ID) result of the conversion of `ids` along `route`, over several requests.

    A response does not tell whether it has every result of its request, and the API documents `max_results` as the
    largest number of results of one request. Therefore, a response with `max_results` results or more is not used, and
    its IDs are asked again in two halves. If one ID alone has that many results, then the results of the ID cannot be
    known to be complete, and the conversion stops with a BuildError.
    """
    pairs: set[Pair] = set()
    pending = [ids[i : i + ids_per_request] for i in range(0, len(ids), ids_per_request)]
    pending.reverse()
    while pending:
        chunk = pending.pop()
        results = convert(route, chunk)
        if len(results) >= max_results:
            if len(chunk) == 1:
                raise BuildError(
                    f"the TogoID API returned {len(results)} results for the ID {chunk[0]} on the route {route}; "
                    f"a response with {max_results} results or more can be incomplete"
                )
            half = len(chunk) // 2
            pending += [chunk[half:], chunk[:half]]
            continue
        asked = set(chunk)
        for source, _ in results:
            if source not in asked:
                raise BuildError(
                    f"the TogoID API returned the source ID {source} on the route {route}, and the request did not "
                    "have that ID"
                )
        pairs.update(results)
    return pairs
