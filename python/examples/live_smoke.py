"""Live smoke test for the Receivify Python SDK.

Talks to a REAL server and creates ONE real invoice (USDT on Polygon, 1.00 USD), then
cancels it::

    RECEIVIFY_URL=https://receivify.io RECEIVIFY_API_KEY=rcv_live_... python examples/live_smoke.py

Config comes ONLY from the environment. The API key is never printed, logged or written.
Exit code 0 = every step passed; 1 = a step failed (the failing step is printed).
"""

import hashlib
import hmac
import json
import os
import secrets
import sys
import time
from datetime import datetime, timezone

# Make the in-repo SDK importable when run as `python examples/live_smoke.py`.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir))

from receivify import Receivify, SIGNATURE_HEADER, parse_webhook, verify_webhook  # noqa: E402
from receivify.errors import ReceivifyApiError  # noqa: E402
from receivify.webhooks import compute_signature  # noqa: E402

LANG = "python"
ASSET = "usdt"
CHAIN = "polygon"
AMOUNT_FIAT = "1.00"
CURRENCY = "USD"
BTCPAY_COINS = ("btc", "ltc", "doge", "xmr", "bch", "zec")


def log(msg):
    print("[{}] {}".format(LANG, msg), flush=True)


def check(cond, what):
    if not cond:
        raise AssertionError("assertion failed: {}".format(what))


def describe_error(err):
    if isinstance(err, ReceivifyApiError):
        return "API error {} (HTTP {}): {}".format(err.code or "(no code)", err.status, err.detail)
    return "{}: {}".format(type(err).__name__, err)


def iso(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def main():
    url = os.environ.get("RECEIVIFY_URL", "")
    api_key = os.environ.get("RECEIVIFY_API_KEY", "")
    if not url or not api_key:
        print("[{}] RECEIVIFY_URL and RECEIVIFY_API_KEY must both be set".format(LANG), file=sys.stderr)
        return 2
    if ASSET in BTCPAY_COINS:
        raise SystemExit("refusing to use a BTCPay coin")

    client = Receivify(url, api_key, timeout=30)
    log("target {}".format(client.api_url))

    step = "setup"
    invoice = None
    cancelled = False
    try:
        # 1. read-only
        step = "1 read-only (list_tickers)"
        tickers = client.list_tickers()
        check(isinstance(tickers.has_more, bool), "tickers.has_more is a bool")
        listed = any(
            t.ticker == "{}_{}".format(ASSET, CHAIN) or (t.ticker.startswith(ASSET) and t.chain == CHAIN)
            for t in tickers
        )
        log("step 1 ok: GET /api/v1/tickers -> {} tickers ({} on {} listed: {})".format(
            len(tickers), ASSET, CHAIN, "yes" if listed else "no"))

        # 2. create one invoice
        step = "2 create invoice"
        reference = "sdk-smoke-{}-{}".format(LANG, int(time.time()))
        invoice = client.create_invoice(
            asset=ASSET,
            chain=CHAIN,
            amount_fiat=AMOUNT_FIAT,
            currency=CURRENCY,
            reference=reference,
            metadata={"sdk_smoke": LANG},
            idempotency_key=reference + "-create",
        )
        check(bool(invoice.id), "invoice.id present")
        check(invoice.asset not in BTCPAY_COINS, "invoice is not a BTCPay coin")
        check(invoice.asset == ASSET, "invoice.asset == {} (got {})".format(ASSET, invoice.asset))
        check(invoice.chain == CHAIN, "invoice.chain == {} (got {})".format(CHAIN, invoice.chain))
        check(invoice.reference == reference, "invoice.reference == {} (got {})".format(reference, invoice.reference))
        check(invoice.fiat_currency == CURRENCY, "fiat_currency == {} (got {})".format(CURRENCY, invoice.fiat_currency))
        check(invoice.amount_fiat == AMOUNT_FIAT, "amount_fiat == {} (got {})".format(AMOUNT_FIAT, invoice.amount_fiat))
        check(invoice.amount_expected.isdigit() and int(invoice.amount_expected) > 0,
              "amount_expected is a positive base-unit string")
        check(invoice.status == "pending", "status == pending (got {})".format(invoice.status))
        check(bool(invoice.address), "address present")
        check(bool(invoice.checkout_url), "checkout_url present")
        log("step 2 ok: created invoice reference={}".format(reference))
        log("  id={}".format(invoice.id))
        log("  address={}".format(invoice.address))
        log("  amount={} {} on {} ({} base units, {} {})".format(
            invoice.amount_decimal, invoice.asset, invoice.chain, invoice.amount_expected,
            invoice.amount_fiat, invoice.fiat_currency))
        log("  checkout_url={}".format(invoice.checkout_url))

        # 3. fetch + list
        step = "3 get + list invoice"
        fetched = client.get_invoice(invoice.id)
        for k in ("id", "reference", "asset", "chain", "address", "amount_expected", "amount_fiat",
                  "fiat_currency", "checkout_url", "status"):
            a, b = getattr(fetched, k), getattr(invoice, k)
            check(a == b, "get_invoice().{} matches create ({} vs {})".format(k, a, b))
        found = False
        scanned = 0
        for inv in client.iter_invoices(limit=50):
            scanned += 1
            if inv.id == invoice.id:
                found = True
                break
            if scanned >= 500:
                break
        check(found, "invoice {} appears in list_invoices (scanned {})".format(invoice.id, scanned))
        log("step 3 ok: get_invoice fields match; found in list_invoices after {} item(s)".format(scanned))

        # 4. webhook signature (local throwaway secret, nothing sent anywhere)
        step = "4 webhook verify"
        secret = "whsec_smoke_" + secrets.token_hex(16)
        now = int(time.time())
        body = json.dumps({
            "event": "invoice.paid",
            "sequence": 1,
            "created_at": iso(now),
            "data": {
                "id": invoice.id,
                "reference": invoice.reference,
                "status": "paid",
                "amount_expected": invoice.amount_expected,
                "amount_received": invoice.amount_expected,
                "address": invoice.address,
                "paid_at": iso(now),
            },
        }, separators=(",", ":")).encode("utf-8")

        def sign(raw, t, s):
            # Independent implementation of the documented scheme: HMAC-SHA256(secret, "<t>.<rawBody>").
            mac = hmac.new(s.encode("utf-8"), "{}.".format(t).encode("utf-8") + raw, hashlib.sha256)
            return "t={},v1={}".format(t, mac.hexdigest())

        header = sign(body, now, secret)
        check("t={},v1={}".format(now, compute_signature(body, now, secret)) == header,
              "SDK compute_signature matches independent HMAC")
        check(verify_webhook(body, header, [secret]) is True, "genuine body verifies")
        check(client.verify_webhook(body, header, [secret]) is True, "client.verify_webhook accepts genuine body")
        event = parse_webhook(body, header, [secret])
        check(event.event == "invoice.paid", "parse_webhook returns the envelope")
        tampered = body.replace(
            '"amount_received":"{}"'.format(invoice.amount_expected).encode(),
            b'"amount_received":"999999999999"')
        check(tampered != body, "tampered body differs")
        check(verify_webhook(tampered, header, [secret]) is False, "tampered body is rejected")
        check(verify_webhook(body, header, [secret + "x"]) is False, "wrong secret is rejected")
        check(verify_webhook(body, sign(body, now - 3600, secret), [secret]) is False,
              "hour-old timestamp is rejected as stale")
        log("step 4 ok: {} verified; tampered body, wrong secret and stale timestamp rejected".format(SIGNATURE_HEADER))

        # 5. cancel
        step = "5 cancel invoice"
        c = client.cancel_invoice(invoice.id)
        cancelled = True
        check(c.id == invoice.id, "cancel returns the same invoice")
        check(c.status == "cancelled", "cancelled status (got {})".format(c.status))
        after = client.get_invoice(invoice.id)
        check(after.status == "cancelled", "get_invoice after cancel shows cancelled (got {})".format(after.status))
        log("step 5 ok: POST /api/v1/invoices/{id}/cancel -> cancelled")

        log("PASS")
        return 0
    except Exception as err:  # noqa: BLE001 - report any failure with its step
        print("[{}] FAIL at step {}: {}".format(LANG, step, describe_error(err)), file=sys.stderr)
        if invoice is not None and not cancelled:
            try:
                client.cancel_invoice(invoice.id)
                print("[{}] cleanup: cancelled invoice {}".format(LANG, invoice.id), file=sys.stderr)
            except Exception as e:  # noqa: BLE001
                print("[{}] cleanup: could not cancel {}: {} (it will expire on its own)".format(
                    LANG, invoice.id, describe_error(e)), file=sys.stderr)
        return 1
    finally:
        client.close()


if __name__ == "__main__":
    sys.exit(main())
