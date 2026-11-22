"""Python-only credentials. Let `uv run --env-file .env` parse local dotenv files.

And the one switch that keeps a run from paying (offline(), the local debugger's --offline): while it is on, no
paid module sends a request. Each of them (jev, gloss, readings, vocab, wordgloss, transcribe) looks for an answer in
its cache and calls sending() before it asks a provider for one that isn't there; offline, sending() counts the
request and raises Offline in place of it, and provider() hands out no key and no provider's address, so that a
request some code sent without asking could reach nothing and pay for nothing. A production job never turns it on."""
import contextlib
import os
import sys
from pathlib import Path

# While a job runs offline: how many requests of each kind it has not sent ({kind: count}); None otherwise.
_unsent: dict | None = None
OFFLINE_PROVIDER = ("http://offline.invalid", "offline")  # what provider() gives offline: no host, no key


class Offline(RuntimeError):
    """A request an offline run did not send, because its answer isn't in the run's cache. Its text says how many
    requests of its kind the job has not sent, counted when it is read: requests asked together each raise one, the
    first raised is the one a stage fails with, and by the time it is reported the others have been counted."""

    def __init__(self, kind: str, unsent: dict):
        super().__init__(kind)
        self.kind, self.unsent = kind, unsent

    @property
    def count(self) -> int:
        return self.unsent.get(self.kind, 0)

    def __str__(self) -> str:
        n = self.count
        return (f"the run is offline, and {n} {self.kind} request{'s are' if n != 1 else ' is'} not in its cache: "
                "nothing was sent or paid for")


@contextlib.contextmanager
def offline():
    """Nothing is sent to a provider until it ends (the debugger's runner, around one job). Yields the count of the
    requests not sent, by kind."""
    global _unsent
    outer, _unsent = _unsent, {}
    try:
        yield _unsent
    finally:
        _unsent = outer


def is_offline() -> bool:
    return _unsent is not None


def sending(kind: str) -> None:
    """Called by a paid module where an answer isn't in its cache, before it asks a provider for it (kind: the
    module's, as job.job_caches names its cache). Nothing, but in an offline run: the request is counted and Offline
    raised, so it is never made."""
    if _unsent is not None:
        _unsent[kind] = _unsent.get(kind, 0) + 1
        raise Offline(kind, _unsent)


def api_key() -> str:
    key = os.environ.get("OPENROUTER_API_KEY")
    if key is None:
        # Compatibility for existing CLI setups. An explicitly empty environment value must
        # never silently select credentials from another account's legacy configuration.
        try:
            lines = Path("env").read_text().splitlines()
        except FileNotFoundError:
            lines = []
        for line in lines:
            if line.startswith("OPENROUTER_API_KEY="):
                key = line.split("=", 1)[1]
    if not key or not key.strip():
        raise RuntimeError("OPENROUTER_API_KEY is not configured. Set it in your private .env file and run "
                           "with uv run --env-file .env, or set it in the process environment.")
    return key.strip()


def provider() -> tuple[str, str]:
    """(base URL, with no trailing slash; bearer token) for provider calls, read together so that a client never pairs
    one's URL with the other's token: OpenRouter's and the key, or, when LEARNSUBS_RELAY_URL and LEARNSUBS_RELAY_TOKEN
    are both set, the relay's (the local debugger's) and its token. In an offline run (offline()), neither: a host
    that doesn't exist and no key (OFFLINE_PROVIDER), whatever the environment holds."""
    if _unsent is not None:
        return OFFLINE_PROVIDER
    url, token = os.environ.get("LEARNSUBS_RELAY_URL"), os.environ.get("LEARNSUBS_RELAY_TOKEN")
    if url and token:
        return f"{url.rstrip('/')}/relay", token
    return "https://openrouter.ai/api/v1", api_key()


def endpoint(path: str) -> str:
    """The provider's URL for `path` ("chat/completions")."""
    return f"{provider()[0]}/{path}"


def bearer() -> str:
    """The bearer token for endpoint()."""
    return provider()[1]


def main() -> int:
    """Check configuration presence only: no network request and no key output."""
    try:
        api_key()
    except (RuntimeError, OSError):
        print("OPENROUTER_API_KEY is missing, empty, or its legacy file cannot be read. "
              "Use uv run --env-file .env python -m learnsubs.credentials.", file=sys.stderr)
        return 1
    print("OpenRouter key configured. No key was displayed or sent; provider access has not been tested.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
