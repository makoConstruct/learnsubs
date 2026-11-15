"""Python-only credentials. Let `uv run --env-file .env` parse local dotenv files."""
import os
import sys
from pathlib import Path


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
    are both set, the relay's (the local debugger's) and its token."""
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
