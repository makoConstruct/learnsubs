"""Local key configuration checks use fake keys and never contact a provider."""
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learnsubs.credentials import api_key, bearer, endpoint, main, provider


class CredentialsTest(unittest.TestCase):
    def test_environment_wins_without_reading_legacy_file(self):
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "  fake-local-key  "}, clear=True), \
                patch.object(Path, "read_text", side_effect=AssertionError("must not read a file")):
            self.assertEqual(api_key(), "fake-local-key")

    def test_empty_explicit_key_never_falls_back_to_another_account(self):
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": " "}, clear=True), \
                patch.object(Path, "read_text", side_effect=AssertionError("must not read a file")):
            with self.assertRaisesRegex(RuntimeError, "OPENROUTER_API_KEY"):
                api_key()

    def test_existing_legacy_file_remains_supported_without_mutating_environment(self):
        with patch.dict(os.environ, {}, clear=True), \
                patch.object(Path, "read_text", return_value="OTHER=value\nOPENROUTER_API_KEY=fake-legacy-key\n"):
            self.assertEqual(api_key(), "fake-legacy-key")
            self.assertNotIn("OPENROUTER_API_KEY", os.environ)

    def test_missing_configuration_has_actionable_error(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(Path, "read_text", side_effect=FileNotFoundError):
            with self.assertRaisesRegex(RuntimeError, "--env-file .env"):
                api_key()

    def test_check_reports_presence_only(self):
        output = io.StringIO()
        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "fake-secret-do-not-print"}, clear=True), contextlib.redirect_stdout(output):
            self.assertEqual(main(), 0)
        self.assertIn("configured", output.getvalue())
        self.assertNotIn("fake-secret", output.getvalue())

    def test_uv_loads_dotenv_quotes_without_shell_execution_or_secret_output(self):
        with tempfile.TemporaryDirectory() as temp:
            dotenv = Path(temp) / ".env"
            dotenv.write_text("OPENROUTER_API_KEY='fake-$(touch leaked)-key'\n")
            env = {k: v for k, v in os.environ.items() if k != "OPENROUTER_API_KEY"}
            env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
            result = subprocess.run(["uv", "run", "--no-project", "--env-file", str(dotenv), sys.executable,
                                     "-m", "learnsubs.credentials"], cwd=temp, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("configured", result.stdout)
            self.assertNotIn("fake-", result.stdout + result.stderr)
            self.assertFalse((Path(temp) / "leaked").exists())
            env["OPENROUTER_API_KEY"] = "fake-process-key"
            result = subprocess.run(["uv", "run", "--no-project", "--env-file", str(dotenv), sys.executable,
                                     "-c", "from learnsubs.credentials import api_key; assert api_key() == 'fake-process-key'"],
                                    cwd=temp, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            del env["OPENROUTER_API_KEY"]
            dotenv.write_text("OPENROUTER_API_KEY=\n")
            result = subprocess.run(["uv", "run", "--no-project", "--env-file", str(dotenv), sys.executable,
                                     "-m", "learnsubs.credentials"], cwd=temp, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("OPENROUTER_API_KEY", result.stderr)

    def test_provider_calls_go_to_openrouter_or_through_a_relay_with_both_its_variables(self):
        key = {"OPENROUTER_API_KEY": "fake-local-key"}
        relay = {"LEARNSUBS_RELAY_URL": "http://127.0.0.1:8787", "LEARNSUBS_RELAY_TOKEN": "fake-relay-token"}
        with patch.dict(os.environ, key, clear=True):
            self.assertEqual(endpoint("systemone"), "https://openrouter.ai/api/v1/systemone")
            self.assertEqual(bearer(), "fake-local-key")
        for half in relay:
            with self.subTest(only=half), patch.dict(os.environ, {**key, half: relay[half]}, clear=True):
                self.assertEqual(endpoint("systemone"), "https://openrouter.ai/api/v1/systemone")
                self.assertEqual(bearer(), "fake-local-key")
        with patch.dict(os.environ, key, clear=True):
            self.assertEqual(provider(), ("https://openrouter.ai/api/v1", "fake-local-key"))
        with patch.dict(os.environ, {**relay, "LEARNSUBS_RELAY_URL": "http://127.0.0.1:8787/"}, clear=True), \
                patch.object(Path, "read_text", side_effect=AssertionError("no key")):
            self.assertEqual(provider(), ("http://127.0.0.1:8787/relay", "fake-relay-token"))
            self.assertEqual(endpoint("systemone"), "http://127.0.0.1:8787/relay/systemone")
            self.assertEqual(endpoint("audio/transcriptions"), "http://127.0.0.1:8787/relay/audio/transcriptions")
            self.assertEqual(bearer(), "fake-relay-token")


if __name__ == "__main__":
    unittest.main()
