# Changelog

All notable changes to the `receivify` PyPI package. The SDK follows [Semantic Versioning](https://semver.org/):
every release in 1.x is additive and backwards compatible.

## Unreleased

Nothing yet.

## 1.1.0 - 2026-12-03

### Added
- **Mass payouts:** `create_payout_batch(..., dry_run=False, idempotency_key=None)`,
  `list_payout_batches` / `iter_payout_batches` and `list_payout_batch_chains`, with the new
  `PayoutBatch` and `PayoutBatchItem` resources. A float amount is refused before any request.
- `estimate_network_fees(chain=, asset=, ticker=)` — public, advisory network fees.
- `get_fee_tier()`, `get_account()` and `get_payout_status()` (read-only by design).
- `create_invoice` accepts `return_url`, `cancel_url`, `customer_email` and `notify`;
  `Invoice` exposes `return_url` and `cancel_url`.
- `ERROR_CODES` now lists every code the API can return: `payout_address_mismatch`
  (`BadDestinationError`), `payout_address_missing` (`NotAllowedError`), `totp_required`,
  `email_code_required`, `telegram_code_required` (`UnauthorizedError`), `totp_invalid`,
  `email_code_invalid`, `telegram_code_invalid` (`InvalidCodeError`), `totp_locked`
  (`RateLimitedError`), and `email_unverified`, `customer_emails_locked`, `not_available`
  (base `ReceivifyApiError`). `.code` always carries the exact string.

### Changed
- README: badges, a mass-payouts guide, and the updated surface table.

### Fixed
- Webhook verification signs over the RAW `t=` text from the header, not a re-formatted int, and
  accepts ASCII digits only (`+1`, `-1`, `1_0` and non-ASCII digits are rejected), matching the
  Node, Go and Rust SDKs.
- `tolerance_seconds=0` now disables the replay window (as `None` does), matching the other SDKs
  and the README. It previously meant a zero-second window.

## 1.0.0 — 2026-10-10

- First public release: invoices, forwarding addresses, payment links, recurring billing, API keys,
  webhooks (endpoints, deliveries, secret rotation), payouts, settings, and offline webhook
  signature verification. Standard library only.
