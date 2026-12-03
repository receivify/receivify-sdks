# Changelog

All notable changes to the `receivify` npm package. The SDK follows [Semantic Versioning](https://semver.org/):
every release in 1.x is additive and backwards compatible.

## Unreleased

Nothing yet.

## 1.1.0 - 2026-12-03

### Added
- **Mass payouts:** `createPayoutBatch(params, { dryRun, idempotencyKey })`, `listPayoutBatches`,
  `payoutBatches()` (auto-paginating) and `listPayoutBatchChains`, with full `PayoutBatch` types
  (funding address and amounts, per-item status, leftover returns).
- `estimateNetworkFees({ chain, asset, ticker })` — public, advisory network fees.
- `getFeeTier()`, `getAccount()` and `getPayoutStatus()` (read-only by design).
- Invoice types: `return_url`, `cancel_url`, `customer_email` and `notify` on create; `return_url`
  and `cancel_url` on the invoice.
- `ERROR_CODES` and the `ErrorCode` type now list every code the API can return:
  `payout_address_mismatch`, `payout_address_missing`, `totp_required`, `totp_invalid`,
  `email_code_required`, `email_code_invalid`, `telegram_code_required`, `telegram_code_invalid`,
  `email_unverified`, `customer_emails_locked`, `not_available` and `totp_locked`. Each maps to the
  closest existing class (see the README table); `err.code` is unchanged.

### Changed
- `Provider` type lists `utxo` in place of `btcpay` (the type stays open, so no code breaks).
- README: install badges, a mass-payouts guide, and a note on CommonJS `require()` support.

### Fixed
- `package.json` `exports` no longer advertises a `require` condition pointing at the ESM entry.
  The package is ESM-only: `require('receivify')` works only on Node with native `require(esm)`
  (20.19+ / 22.12+); on older Node use `await import('receivify')`.

## 1.0.0 — 2026-10-10

- First public release: invoices, forwarding addresses, payment links, recurring billing, API keys,
  webhook endpoints/deliveries/secret rotation, payouts, settings, and offline webhook signature
  verification. Zero runtime dependencies.
