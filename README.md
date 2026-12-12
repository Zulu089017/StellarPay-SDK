# StellarPay SDK

TypeScript client for the StellarPay protocol: supply, borrow, repay and
liquidate on Stellar (Soroban), and wrap/unwrap tokens through the cross-chain
bridge.

- Package name: `@stellarpay/sdk`
- Version: `0.1.0`
- License: Apache-2.0

This is the **only** dependency the frontend takes from another StellarPay
repository. It has no dependency on any other StellarPay repository or on the
original monorepo.

## Install

```bash
npm install @stellarpay/sdk @stellar/stellar-sdk ethers
```

Until the package is published to npm, install it from a packed tarball:

```bash
npm pack                      # produces stellarpay-sdk-0.1.0.tgz
npm install /path/to/stellarpay-sdk-0.1.0.tgz
```

## Build and test

```bash
npm ci
npm run build        # tsc -> dist/
npm run typecheck    # tsc --noEmit
npm test             # vitest
npm run lint
```

## Quick start

```ts
import { StellarPay } from "@stellarpay/sdk";

const spg = new StellarPay({
  stellar: {
    rpc: "https://horizon-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    controllerContract:
      "CDEVH2BOD4SMPNEORPO33A47PWN6A2IBAUETSF6U4XJ6FZ7IMMVMYZUI",
    secretKey: process.env.STELLAR_SECRET!,
  },
  evm: {
    ethereum: {
      rpc: process.env.ETH_RPC!,
      bridgeAddress: process.env.ETH_BRIDGE!,
    },
  },
  api: "http://localhost:4000",
});

await spg.supply("XLM", "1000000000"); // 100 XLM
await spg.borrow({
  collateralAsset: "XLM",
  collateralAmount: "1000000000",
  debtAsset: "USDC",
  borrowAmount: "50000000",
});

const unsub = spg.stream((evt) => console.log(evt.type, evt.data));
```

## API

| Method                                                                   | Returns              |
| ------------------------------------------------------------------------ | -------------------- |
| `wrap({ sourceChain, token, amount, stellarDest })`                      | `{ sourceTx, salt }` |
| `unwrap({ amount, sourceChain, sourceAddr })`                            | `{ stellarTx }`      |
| `supply(asset, amount)`                                                  | `{ hash }`           |
| `withdraw(asset, amount)`                                                | `{ hash }`           |
| `borrow({ collateralAsset, collateralAmount, debtAsset, borrowAmount })` | `{ hash }`           |
| `repay(asset, amount)`                                                   | `{ hash }`           |
| `liquidate({ borrower, debtAsset, collateralAsset, repayAmount })`       | `{ hash }`           |
| `markets()`                                                              | `Market[]`           |
| `positions(user)`                                                        | `Position`           |
| `healthFactor(user)`                                                     | `number`             |
| `stream(handler)`                                                        | `() => void`         |

`supplyCollateral(asset, amount)` is a deprecated alias of `supply`.

The SDK talks to Stellar through `@stellar/stellar-sdk` and to the API over
HTTP/WebSocket. It never reads files from another repository.

## Contract addresses (manifest)

`src/manifest.json` holds the deployed testnet contract IDs. It is written by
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

Release steps:

1. `npm run clean && npm run build && npm test`
2. Update `CHANGELOG.md` and `package.json` `version`.
3. `npm pack --dry-run` and check the file list.
4. `npm publish --access public` (or attach the tarball to a GitHub release).
5. Tag the commit: `git tag v0.1.0 && git push origin v0.1.0`.

The frontend pins a version. A breaking SDK change therefore needs a new major
version, not a silent edit.

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
