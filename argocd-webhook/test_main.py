import hashlib
import hmac
import http.client
import threading
import unittest
from http.server import ThreadingHTTPServer

import main

SECRET = b"test-secret"
BODY = b'{"ref":"refs/heads/main"}'


def sign(body, secret=SECRET):
    return "sha256=" + hmac.new(secret, body, hashlib.sha256).hexdigest()


class ForwarderTest(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.upstream = 200

        def forward(body, headers):
            if isinstance(self.upstream, Exception):
                raise self.upstream
            self.sent.append((body, headers))
            return self.upstream

        handler = main.make_handler(SECRET, id_token=lambda: "token", forward=forward)
        handler.log_message = lambda *args: None
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method="POST", path="/", body=BODY, **headers):
        all_headers = {"X-GitHub-Event": "push", "X-Hub-Signature-256": sign(body)}
        all_headers.update({name.replace("_", "-"): value for name, value in headers.items()})
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        self.addCleanup(connection.close)
        connection.request(method, path, body=body, headers=all_headers)
        return connection.getresponse().status

    def test_forwards_signed_push(self):
        self.assertEqual(self.request(Content_Type="application/json", Cookie="a=b"), 200)
        ((body, headers),) = self.sent
        self.assertEqual(body, BODY)
        self.assertEqual(headers["Authorization"], "Bearer token")
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(headers["X-Hub-Signature-256"], sign(BODY))
        self.assertNotIn("Cookie", headers)

    def test_client_authorization_is_replaced(self):
        self.request(Authorization="Bearer attacker")
        self.assertEqual(self.sent[0][1]["Authorization"], "Bearer token")

    def test_rejects_bad_signatures(self):
        for signature in ("", "sha256=00", sign(BODY, b"other"), "sha256=\xff"):
            with self.subTest(signature=signature):
                self.assertEqual(self.request(X_Hub_Signature_256=signature), 401)
        self.assertEqual(self.sent, [])

    def test_rejects_other_requests(self):
        self.assertEqual(self.request(path="/other"), 404)
        self.assertEqual(self.request(method="GET"), 501)
        self.assertEqual(self.request(X_GitHub_Event="issues"), 400)
        self.assertEqual(self.sent, [])

    def test_rejects_oversized_body_without_reading_it(self):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        self.addCleanup(connection.close)
        connection.putrequest("POST", "/")
        connection.putheader("Content-Length", str(main.MAX_BODY_BYTES + 1))
        connection.endheaders()
        self.assertEqual(connection.getresponse().status, 413)
        self.assertEqual(self.sent, [])

    def test_returns_upstream_status(self):
        self.upstream = 403
        self.assertEqual(self.request(), 403)

    def test_unreachable_upstream_is_502(self):
        self.upstream = OSError("unreachable")
        with self.assertLogs(level="ERROR"):
            self.assertEqual(self.request(), 502)

    def test_empty_secret_is_refused(self):
        with self.assertRaises(ValueError):
            main.make_handler(b"")


if __name__ == "__main__":
    unittest.main()
