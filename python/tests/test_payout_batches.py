"""Mass payouts, fee estimates, account and payout-status reads."""

from __future__ import annotations

import unittest
import urllib.parse
from decimal import Decimal

from receivify import PayoutBatch, PayoutBatchItem

from .support import json_response, make_client

BATCH = {
    "id": "acfb218e-04fa-4633-9b3e-d12e16f46037",
    "asset": "usdc",
    "reference": "payroll-2026-10",
    "status": "pending",
    "status_reason": None,
    "funding_address": "0xF72cD53c4511eCD4d508fA8a2a439BA86A8a4283",
    "funding_required": "5000000",
    "funding_required_decimal": "5",
    "funding_gas_required": "120000000000000",
    "funded_at": None,
    "funding_expires_at": "2026-11-05T12:00:00.000Z",
    "chain": "base",
    "txid": None,
    "leftover": {"status": "returned", "returns": [{"asset": "usdc", "amount": "1", "txid": "0xab", "destination": "0xcd"}]},
    "count": 2,
    "total": "5000000",
    "total_decimal": "5",
    "tally": {"pending": 2},
    "items": [
        {"id": "i1", "address": "0xC4A7", "chain": "base", "amount": "2000000", "amount_decimal": "2",
         "reference": "alice", "status": "pending", "txid": None, "error": None},
        {"id": "i2", "address": "0x103F", "chain": "base", "amount": "3000000", "amount_decimal": "3",
         "reference": "bob", "status": "pending", "txid": None, "error": None},
    ],
    "created_at": "2026-10-22T12:00:00.000Z",
    "updated_at": None,
}

ITEMS = [
    {"address": "0xC4A7", "amount": "2", "reference": "alice"},
    {"address": "0x103F", "amount": Decimal("3"), "reference": "bob"},
]


def query_of(url: str) -> dict:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))


class PayoutBatchTests(unittest.TestCase):
    def test_create_posts_body_and_parses_the_batch(self):
        client, transport = make_client([json_response(BATCH, status=201)])
        batch = client.create_payout_batch(
            asset="usdc", chain="base", reference="payroll-2026-10", items=ITEMS,
            idempotency_key="payroll-try-1",
        )
        request = transport.last_request
        self.assertEqual("POST", request.method)
        self.assertEqual("https://receivify.io/api/v1/payouts/batch", request.url)
        self.assertEqual("payroll-try-1", request.headers["Idempotency-Key"])
        body = transport.body_of()
        self.assertEqual("usdc", body["asset"])
        self.assertEqual("base", body["chain"])
        self.assertEqual(["2", "3"], [i["amount"] for i in body["items"]], "Decimal is sent as a string")
        self.assertIsInstance(batch, PayoutBatch)
        self.assertIsInstance(batch.items[0], PayoutBatchItem)
        self.assertEqual("0xF72cD53c4511eCD4d508fA8a2a439BA86A8a4283", batch.funding_address)
        self.assertEqual("5", batch.funding_required_decimal)
        self.assertEqual("120000000000000", batch.funding_gas_required)
        self.assertEqual({"pending": 2}, batch.tally)
        self.assertEqual("returned", batch.leftover["status"])

    def test_dry_run_sets_the_query_flag(self):
        client, transport = make_client([json_response(BATCH)])
        client.create_payout_batch(asset="usdc", items=ITEMS, dry_run=True)
        self.assertEqual({"dry_run": "1"}, query_of(transport.last_request.url))
        self.assertNotIn("dry_run", transport.body_of())

    def test_a_float_amount_is_refused_before_any_request(self):
        client, transport = make_client([])
        for bad in (0.1, 1, True, None):
            with self.assertRaises(TypeError):
                client.create_payout_batch(asset="eth", items=[{"address": "0x1", "amount": bad}])
        self.assertEqual([], transport.requests)

    def test_list_and_iterate_batches(self):
        page1 = {"data": [BATCH], "has_more": True, "next_cursor": "p2"}
        page2 = {"data": [dict(BATCH, id="second")], "has_more": False, "next_cursor": None}
        client, transport = make_client([json_response(page1), json_response(page2)])
        ids = [b.id for b in client.iter_payout_batches(limit=1)]
        self.assertEqual([BATCH["id"], "second"], ids)
        self.assertEqual("p2", query_of(transport.requests[1].url)["cursor"])

    def test_chains_returns_plain_dicts(self):
        client, _ = make_client([json_response({"data": [{"chain": "base", "assets": ["eth", "usdc"]}],
                                                 "has_more": False, "next_cursor": None})])
        self.assertEqual([{"chain": "base", "assets": ["eth", "usdc"]}], client.list_payout_batch_chains())


class ReadOnlyEndpointTests(unittest.TestCase):
    def test_fee_estimate_is_public_and_filtered(self):
        client, transport = make_client([json_response({"data": [], "has_more": False, "next_cursor": None})])
        client.estimate_network_fees(chain="base")
        request = transport.last_request
        self.assertNotIn("Authorization", request.headers)
        self.assertEqual({"chain": "base"}, query_of(request.url))

    def test_account_fee_tier_and_payout_status(self):
        client, transport = make_client([json_response({"ok": 1})] * 3)
        self.assertEqual({"ok": 1}, client.get_payout_status())
        client.get_account()
        client.get_fee_tier()
        paths = [urllib.parse.urlsplit(r.url).path for r in transport.requests]
        self.assertEqual(["/api/v1/payout-status", "/api/v1/account", "/api/v1/fees/tier"], paths)
        for r in transport.requests:
            self.assertEqual("Bearer rcv_live_secretkey", r.headers["Authorization"])


if __name__ == "__main__":
    unittest.main()
