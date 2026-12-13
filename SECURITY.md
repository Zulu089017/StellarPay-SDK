# Security Policy

> **Testnet-stage and unaudited. Do not deposit real assets.**

## Reporting a vulnerability

Do **not** open a public issue or a pull request containing exploit details.

**Preferred:** GitHub private vulnerability reporting:

<https://github.com/Zulu089017/StellarPay-SDK/security/advisories/new>

**Fallback:** the central policy in
[`StellarPay-Documentation/SECURITY.md`](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/SECURITY.md).

Include the affected method, SDK version, reproduction steps, and impact. Redact
secret keys and signed transactions that spend real assets. We acknowledge
reports within **3 business days**, target a critical fix within **30 days**,
and follow a **90-day coordinated disclosure** window.

## Scope and status

- Testnet only. There is no mainnet deployment.
- The EVM bridge and attester set are not deployed; bridge helpers are not
  operational until configured with real addresses and attestations.
- No external security audit has been performed. Nothing in this repository is
  an audit result.
- Good-faith research against testnet deployments is authorized under a safe
  harbor. Do not disrupt other users, exfiltrate data, or destroy state.

See the central
[security policy](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/SECURITY.md)
and
[SDK reference](https://github.com/Zulu089017/StellarPay-Documentation/blob/main/sdk.md).
