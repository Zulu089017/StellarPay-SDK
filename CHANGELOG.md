# Changelog

All notable changes to `@stellarpay/sdk` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] — 2026-12-12

### Added

- Standalone repository split from the `DeFi-Lending-StellarPay` monorepo.
- `StellarPay` client: supply, withdraw, borrow, repay, liquidate, wrap, unwrap.
- REST read helpers (`markets`, `positions`, `healthFactor`) and a WebSocket
  `stream()` subscription.
- `manifest.json` with the 2026-11-04 Stellar testnet contract IDs.
- `stellar-env.ts` with testnet/mainnet network presets.

### Notes

- `supplyCollateral()` remains as a deprecated alias of `supply()`.
- The package was renamed from `@stellar-payment-gateway/sdk` to
  `@stellarpay/sdk`. The public API is unchanged.
