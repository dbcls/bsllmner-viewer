"""A stand-in for the TogoID API on the loopback address, for the tests of the client and of `related-terms`."""

from __future__ import annotations

import json
import threading
import urllib.parse
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


@dataclass(slots=True)
class FakeTogoId:
    """What the stand-in answers, and the requests that it received.

    `relations` maps a route to the target IDs of each source ID. As the API does, the stand-in answers status 400 for
    a route that it does not have and for a request without IDs, and ignores an ID that the route does not have.
    Before the stand-in answers from `relations`, it answers each of `failures` once: a status, or the body of a
    response with status 200.
    """

    relations: dict[str, dict[str, list[str]]] = field(default_factory=dict)
    failures: list[int | bytes] = field(default_factory=list)
    requests: list[dict[str, str]] = field(default_factory=list)

    def routes(self) -> set[str]:
        return {request["route"] for request in self.requests}

    def ids(self, route: str) -> list[str]:
        """The IDs of every request on the route, in the order of the requests."""
        return [i for request in self.requests if request["route"] == route for i in request["ids"].split(",")]

    def answer(self, form: dict[str, str]) -> tuple[int, bytes]:
        self.requests.append(form)
        if self.failures:
            failure = self.failures.pop(0)
            if isinstance(failure, bytes):
                return 200, failure
            return failure, json.dumps({"message": f"failure {failure}"}).encode()
        route = form.get("route", "")
        ids = [i for i in form.get("ids", "").split(",") if i]
        if not ids:
            return 400, b'{"message":"no ids"}'
        if route not in self.relations:
            return 400, json.dumps({"message": f"no route: {route.replace(',', ' <> ')}"}).encode()
        results = [[i, target] for i in ids for target in self.relations[route].get(i, [])]
        return 200, json.dumps({"ids": ids, "results": results, "route": route.split(",")}).encode()


@contextmanager
def serve(fake: FakeTogoId) -> Iterator[str]:
    """Serve the stand-in on a free port of the loopback address, and give the URL of its convert operation."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers.get("Content-Length", "0"))).decode()
            form = {name: values[0] for name, values in urllib.parse.parse_qs(body, keep_blank_values=True).items()}
            status, payload = fake.answer(form)
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}/convert"
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
