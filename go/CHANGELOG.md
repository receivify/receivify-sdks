# Changelog

All notable changes. The SDK follows [Semantic Versioning](https://semver.org/).

## 1.1.0 - 2026-12-03

### Added
- `GetAccount(ctx)` (`GET /api/v1/account`): what the account has unlocked plus live account health, as a `map[string]any`.
- Error-code and model updates matching the frozen v1 contract (see `errors.go`, `types.go`).
