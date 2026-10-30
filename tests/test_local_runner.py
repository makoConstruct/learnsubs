"""The local stand-in for the Modal endpoint and R2 (learnsubs/local_runner.py), over real HTTP on loopback."""
import queue
import tempfile
import threading
import unittest
from pathlib import Path

import httpx

from learnsubs.local_runner import make_server, object_path


class LocalRunnerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.ran = queue.Queue()
        server = make_server(self.root, 0, "fixture", run=self.ran.put)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        self.base = f"http://127.0.0.1:{server.server_address[1]}"

    def test_an_object_put_is_got_back_under_its_key(self):
        url = f"{self.base}/files/jobs/abc/audio"
        self.assertEqual(httpx.put(url, content=b"\x00bytes").status_code, 200)
        got = httpx.get(url)
        self.assertEqual((got.status_code, got.content), (200, b"\x00bytes"))
        self.assertEqual(httpx.get(f"{self.base}/files/jobs/abc/other").status_code, 404)

    def test_the_browser_may_upload_from_another_origin(self):
        asked = httpx.options(f"{self.base}/files/x", headers={"Access-Control-Request-Headers": "content-type"})
        self.assertEqual(asked.status_code, 204)
        self.assertEqual(asked.headers["access-control-allow-origin"], "*")
        self.assertIn("PUT", asked.headers["access-control-allow-methods"])
        self.assertEqual(asked.headers["access-control-allow-headers"], "content-type")
        self.assertEqual(httpx.put(f"{self.base}/files/x", content=b"1").headers["access-control-allow-origin"], "*")

    def test_a_key_stays_inside_the_folder(self):
        for url in ("/files/../secret", "/files/a/../../secret", "/files/%2e%2e/secret", "/files/", "/other"):
            with self.subTest(url):
                self.assertIsNone(object_path(self.root, url))
        self.assertEqual(object_path(self.root, "/files/a/b"), (self.root / "a" / "b").resolve())
        self.assertEqual(httpx.put(f"{self.base}/files/%2e%2e/secret", content=b"1").status_code, 404)
        self.assertFalse((self.root.parent / "secret").exists())

    def test_a_job_needs_the_secret_and_runs_after_it_is_answered(self):
        job = {"job_id": "j1", "lang": "ja"}
        self.assertEqual(httpx.post(self.base, json=job).status_code, 401)
        self.assertEqual(httpx.post(self.base, json=job, headers={"Authorization": "Bearer wrong"}).status_code, 401)
        self.assertTrue(self.ran.empty())
        answer = httpx.post(self.base, json=job, headers={"Authorization": "Bearer fixture"})
        self.assertEqual((answer.status_code, answer.json()), (200, {"accepted": "j1"}))
        self.assertEqual(self.ran.get(timeout=5), job)
        self.assertEqual(httpx.post(self.base, content=b"not json", headers={"Authorization": "Bearer fixture"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
