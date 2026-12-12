# Contributing to the StellarPay SDK

## Setup

```bash
git clone https://github.com/ZuLu0890/StellarPay-SDK.git
cd StellarPay-SDK
npm ci
npm test
```

## Before you open a pull request

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

All four must pass. Do not weaken a test or delete an assertion to get a green
run.

## Rules

- Keep the public API stable. A breaking change needs a major version bump and a
  `CHANGELOG.md` entry.
- No secret keys, seed phrases or credentials in code, tests or fixtures. Use
  publicly known throw-away testnet keys only.
- Do not add a dependency on another StellarPay repository. The SDK must stay
  installable on its own.
- Format with `npm run format` before committing.

## Commit messages

Conventional Commits, for example `feat: add withdrawAll helper` or
`fix: correct i128 encoding for repay`.
