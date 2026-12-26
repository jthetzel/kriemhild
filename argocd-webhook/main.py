"""Forwards GitHub webhooks to Argo CD through Envoy Gateway.

Runs as a public Cloud Run service (apps/argocd-webhook). Only requests signed with the
webhook secret are forwarded, with a Google ID token of the runtime service account, which
is the only identity the gateway admits on this path. Argo CD checks the signature again.
"""

import hashlib
import hmac
import logging
import os
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Also the ID token's audience, which apps/argocd-webhook/base/securitypolicy.yaml requires.
TARGET_URL = "https://home.daphnai.com/argocd/api/webhook"
METADATA_URL = (
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity"
)
ALLOWED_EVENTS = {"ping", "push"}
MAX_BODY_BYTES = 5 * 1024 * 1024
FORWARDED_HEADERS = (
    "Content-Type",
    "User-Agent",
    "X-GitHub-Delivery",
    "X-GitHub-Event",
    "X-GitHub-Hook-ID",
    "X-Hub-Signature",
    "X-Hub-Signature-256",
)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Following a redirect would send the token somewhere else."""

    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def fetch_id_token():
    query = urllib.parse.urlencode({"audience": TARGET_URL, "format": "full"})
    request = urllib.request.Request(f"{METADATA_URL}?{query}", headers={"Metadata-Flavor": "Google"})
    with urllib.request.urlopen(request, timeout=2) as response:
        return response.read().decode().strip()


def send(body, headers):
    """POSTs to Argo CD and returns the HTTP status."""
    request = urllib.request.Request(TARGET_URL, data=body, headers=headers, method="POST")
    try:
        # GitHub gives up after 10 seconds.
        with _opener.open(request, timeout=7) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def valid_signature(secret, body, signature):
    expected = "sha256=" + hmac.new(secret, body, hashlib.sha256).hexdigest()
    # compare_digest rejects non-ASCII str, so compare bytes.
    return hmac.compare_digest(expected.encode(), signature.encode())


def make_handler(secret, id_token=fetch_id_token, forward=send):
    if not secret:
        raise ValueError("the webhook secret is empty")

    class Handler(BaseHTTPRequestHandler):
        # Drop clients that stall instead of holding a thread.
        timeout = 10

        def do_POST(self):
            if self.path != "/":
                return self.reply(404)
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self.reply(411)
            if length < 0:
                return self.reply(400)
            if length > MAX_BODY_BYTES:
                return self.reply(413)
            body = self.rfile.read(length)
            if not valid_signature(secret, body, self.headers.get("X-Hub-Signature-256", "")):
                return self.reply(401)
            if self.headers.get("X-GitHub-Event") not in ALLOWED_EVENTS:
                return self.reply(400)

            headers = {name: self.headers[name] for name in FORWARDED_HEADERS if name in self.headers}
            try:
                headers["Authorization"] = f"Bearer {id_token()}"
                status = forward(body, headers)
            except OSError:
                logging.exception("forwarding failed")
                return self.reply(502)
            logging.info(
                "delivery %r: Argo CD returned %s", self.headers.get("X-GitHub-Delivery"), status
            )
            return self.reply(status)

        def reply(self, status):
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()

    return Handler


def main():
    logging.basicConfig(level=logging.INFO)
    secret = os.environ.get("GITHUB_WEBHOOK_SECRET", "").strip().encode()
    port = int(os.environ.get("PORT", "8080"))
    ThreadingHTTPServer(("", port), make_handler(secret)).serve_forever()


if __name__ == "__main__":
    main()
