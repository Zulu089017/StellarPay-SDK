# StellarPay SDK

TypeScript client for the StellarPay protocol: supply, borrow, repay and
liquidate on Stellar (Soroban), read on-chain markets/positions/health factors,
and wrap/unwrap through the cross-chain bridge when one is deployed.

- Package name: `@stellarpay/sdk`
- Version: `0.3.0`
- License: Apache-2.0
- Status: **testnet, pre-audit, not published to npm**. Install from a packed
  tarball. The bridge is not deployed, so `wrap()` stays unavailable until it is
  configured.

This is the **only** dependency the frontend takes from another StellarPay
repository. It has no dependency on any other StellarPay repository or on the
original monorepo.

## Install

```bash
npm install @stellarpay/sdk @stellar/stellar-sdk ethers
```

Until the package is published to npm, install it from a packed tarball:

```bash
npm pack                      # produces stellarpay-sdk-0.3.0.tgz
npm install /path/to/stellarpay-sdk-0.3.0.tgz
```

## Build and test

```bash
npm ci
npm run build        # tsc -> dist/
npm run typecheck    # tsc --noEmit
npm test             # vitest (29 tests)
npm run lint
npm run format:check
npm audit --audit-level=high
```

## Quick start

### Browser wallet (Freighter)

```ts
import { StellarPay } from "@stellarpay/sdk";
import { manifest } from "@stellarpay/sdk/manifest";

const spg = new StellarPay({
  stellar: {
    rpc: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    contracts: manifest.stellar.contracts,
    address: walletPublicKey,
    signer: {
      publicKey: () => walletPublicKey,
      signTransaction: (xdr, opts) => freighter.signTransaction(xdr, opts),
    },
  },
  evm: {}, // add { ethereum|polygon: { rpc, bridgeAddress } } when a bridge exists
  api: "http://localhost:4000",
});

await spg.supplyCollateral("XLM", "1000000000"); // 100 XLM at 7 decimals
await spg.borrow({
  collateralAsset: "XLM",
  collateralAmount: "1000000000",
  debtAsset: "USDC",
  borrowAmount: "50000000",
});

const position = await spg.getOnchainPosition(walletPublicKey);
const hf = await spg.getOnchainHealthFactor(walletPublicKey);
const unsubscribe = spg.stream((evt) => console.log(evt.type, evt.data));
```

### Server (secret key)

```ts
const spg = new StellarPay({
  stellar: {
    rpc: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    contracts: manifest.stellar.contracts,
    secretKey: process.env.STELLAR_SECRET!, // never expose in a browser
  },
  evm: {},
  api: "http://localhost:4000",
});
```

`wrap()` additionally requires `evmSigner` and a deployed, non-zero EVM bridge
address. It throws `No bridge is deployed on <chain>` otherwise; the bridge is
not deployed on Testnet today.

## API

| Method                                                                   | Returns                         |
| ------------------------------------------------------------------------ | ------------------------------- |
| `wrap({ sourceChain, token, amount, stellarDest })`                      | `{ sourceTx, stellarTx, salt }` |
| `unwrap({ amount, sourceChain, sourceAddr })`                            | `{ stellarTx, nonce }`          |
| `supplyCollateral(asset, amount)`                                        | `{ hash, status }`              |
| `withdrawCollateral(asset, amount)`                                      | `{ hash, status, amount }`      |
| `supplyLiquidity(asset, amount)`                                         | `{ hash, status, shares }`      |
| `withdrawLiquidity(asset, shares)`                                       | `{ hash, status, amount }`      |
| `borrow({ collateralAsset, collateralAmount, debtAsset, borrowAmount })` | `{ hash, status }`              |
| `repay(asset, amount)`                                                   | `{ hash, status, repaid }`      |
| `liquidate({ borrower, debtAsset, collateralAsset, repayAmount })`       | `{ hash, status, seized }`      |
| `getOnchainAssets()`                                                     | `string[]`                      |
| `getOnchainMarkets(assets?)`                                             | `Market[]`                      |
| `getOnchainPosition(user)`                                               | `Position`                      |
| `getOnchainHealthFactor(user)`                                           | `{ healthFactor, status }`      |
| `markets()` / `positions(user)` / `healthFactor(user)`                   | API-backed fallbacks            |
| `stream(handler)`                                                        | `() => void`                    |

Amounts are strings in base units: 7 decimals on Stellar (e.g. `"1000000000"` =
100 XLM).

**Collateral vs pool liquidity.** `supplyCollateral` / `withdrawCollateral` post
and release collateral through the controller (the collateral vault is the
source of truth; these positions back borrows but do not earn supply interest).
`supplyLiquidity` / `withdrawLiquidity` call the lending pool directly and
mint/redeem interest-earning deposit shares. `supply()` and `withdraw()` are
deprecated aliases of the _collateral_ methods, kept so existing dashboard code
does not silently change meaning.

The SDK talks to Stellar through `@stellar/stellar-sdk` Soroban RPC and to the
API over HTTP/WebSocket. It never reads files from another repository.

## Contract addresses (manifest)

`src/manifest.json` holds the deployed Testnet contract IDs. It is written by
the **StellarPay-Contracts** deploy script, not by hand:

```bash
# in the StellarPay-Contracts checkout
STELLAR_SDK_MANIFEST_PATH=../StellarPay-SDK/src/manifest.json \
  bash scripts/deploy-testnet.sh
```

`src/manifest.schema.json` documents the shape. The manifest is copied into
`dist/` at build time (`resolveJsonModule`), so the published package carries
the addresses it was built with.

## Versioning and releases

The package follows [Semantic Versioning](https://semver.org/):

- **patch** — fixes that do not change a public signature;
- **minor** — new methods or optional fields;
- **major** — breaking changes to a public type or method.

Release steps (none of the publish steps have been performed):

1. `npm run clean && npm run build && npm test`
2. Update `CHANGELOG.md` and `package.json` `version`.
3. `npm pack --dry-run` and check the file list.
4. `npm publish --access public` (or attach the tarball to a GitHub release).
5. Tag the commit: `git tag v0.3.0 && git push origin v0.3.0`.

The frontend pins a version. A breaking SDK change therefore needs a new major
version, not a silent edit.

## CI and security

- CI runs typecheck, lint, format, tests, build and `npm pack` on every push and
  pull request; the dependency audit fails on high/critical advisories.
- CodeQL analyzes the TypeScript source and Dependabot tracks npm and GitHub
  Actions. `npm audit` reports 0 high/critical and 2 moderate dev-tool findings
  as of 2026-12-31.
- Root `overrides` pin `axios` to `^1.23.0` and `ws` (under `ethers`) to
  `^8.23.4` to clear the high advisories from transitive dependencies.
- Branch protection (`main`), secret scanning, push protection, Dependabot
  alerts and read-only default workflow permissions are enabled and verified.
  `CODEOWNERS` assigns review to `@ZuLu0890`; actions are pinned to commit SHAs.
  See the
  [2026-12-31 remediation record](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/security-remediation-2026-12-31.md).
- The `manifest.json` contract IDs are the 2026-11-04 Testnet deployment; the
  current contract source is newer. See the
  [verification status](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/verification-status.md)
  and
  [`release-checklist.md`](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/release-checklist.md).
- Report vulnerabilities through [`SECURITY.md`](SECURITY.md), not public
  issues. Community participation follows
  [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
