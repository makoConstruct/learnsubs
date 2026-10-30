"""Generation on this machine, for debugging against the local Convex backend (web/scripts/local-generation): what the
pipeline's Modal endpoint does, and a folder in place of R2 (web/convex/localFiles.ts).

    POST /             a job, as serve.py's `submit` takes it; jobs run in turn, as serve.run mustn't overlap in a process
    PUT, GET /files/*  the objects the backend signs URLs for

Listens on 127.0.0.1 only. The files are unprotected there: anyone on this machine can read them."""
import argparse
import json
import os
import queue
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import serve

PREFIX = "/files/"


def object_path(root: Path, url: str) -> Path | None:
    """Where a /files/ URL's object lives under `root`; None if it isn't one, or would be outside."""
    path = unquote(urlsplit(url).path)
    if not path.startswith(PREFIX) or not path[len(PREFIX):]:
        return None
    target = (root / path[len(PREFIX):]).resolve()
    return target if target.is_relative_to(root.resolve()) else None


def make_server(root: Path, port: int, secret: str, run=None) -> ThreadingHTTPServer:
    """`run`: what's called with each job, in turn on one thread."""
    jobs = queue.Queue()

    def worker():
        while True:
            (run or serve.report_job)(jobs.get())

    threading.Thread(target=worker, daemon=True).start()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def respond(self, status, body=b"", kind="text/plain"):
            self.send_response(status)
            self.send_header("Access-Control-Allow-Origin", "*")  # the browser uploads from the dev server's origin
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def body(self) -> bytes:
            return self.rfile.read(int(self.headers.get("Content-Length") or 0))

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT")
            self.send_header("Access-Control-Allow-Headers", self.headers.get("Access-Control-Request-Headers", "*"))
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_PUT(self):
            data, target = self.body(), object_path(root, self.path)
            if target is None:
                return self.respond(404)
            target.parent.mkdir(parents=True, exist_ok=True)
            partial = target.with_name(target.name + ".partial")
            partial.write_bytes(data)
            partial.replace(target)
            self.respond(200)

        def do_GET(self):
            target = object_path(root, self.path)
            if target is None or not target.is_file():
                return self.respond(404)
            self.respond(200, target.read_bytes(), "application/octet-stream")

        def do_POST(self):
            data = self.body()
            if urlsplit(self.path).path != "/":
                return self.respond(404)
            if self.headers.get("Authorization") != f"Bearer {secret}":
                return self.respond(401)
            try:
                job = json.loads(data)
                accepted = job["job_id"]
            except (ValueError, KeyError, TypeError):
                return self.respond(400)
            jobs.put(job)
            self.respond(200, json.dumps({"accepted": accepted}).encode(), "application/json")

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=3299)
    parser.add_argument("--files", type=Path, default=Path("work/local-files"))
    args = parser.parse_args()
    args.files.mkdir(parents=True, exist_ok=True)
    sys.__stdout__.reconfigure(line_buffering=True)  # the pipeline's log, as it goes, when this is sent to a file
    server = make_server(args.files, args.port, os.environ["PIPELINE_SECRET"])
    print(f"local pipeline on http://127.0.0.1:{args.port}, files in {args.files}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
