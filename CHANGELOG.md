# Changelog

All notable changes to `@stellarpay/sdk` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Tests

- Cover the `stream()` lifecycle: API WebSocket URL, valid frame delivery,
  malformed-frame ignoring, unsubscribe closing the socket, and the clear error
  when the runtime has no WebSocket implementation.

## [0.3.0] — 2026-12-13

### Added

- `supplyLiquidity(asset, amount)` → `pool.supply`, returning minted deposit
  shares; `withdrawLiquidity(asset, shares)` → `pool.withdraw`, returning the
  redeemed amount.
- `getOnchainAssets()` public helper (previously a private fallback used by the
  market/position reads).
- `@stellarpay/sdk/manifest` export path for consumers that only need the
  bundled Testnet addresses.
- Exported network presets from `stellar-env.ts` through the package root.
- `SupplyLiquidityResult`, `WithdrawLiquidityResult` and
  `WithdrawCollateralResult` types.

### Changed

- `supplyCollateral` is now the primary collateral method; `supply` remains a
  deprecated alias of it. `withdrawCollateral` is primary; `withdraw` remains a
  deprecated alias. Dashboard behaviour is unchanged.
- `stellar.rpc` / `stellar.networkPassphrase` and `api` default to the bundled
  manifest; `evm` is optional.
- `wrap()` honours the caller-provided `stellarDest` instead of always minting
  to the signer.
- `submit()` fails fast with a retry-specific message on `TRY_AGAIN_LATER`
  instead of hanging until the confirmation timeout.
- API errors include the response body (truncated) for diagnosis.

### Fixed

- Repository URL pointed at a non-existent GitHub org casing.
- SDK manifest generation in the contracts repo wrote the Horizon URL where
  Soroban RPC is expected.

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
