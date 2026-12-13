import manifest_ from "./manifest.json" with { type: "json" };
import type {
  ChainId,
  HealthFactor,
  LiquidationResult,
  Manifest,
  Market,
  Position,
  RepayResult,
  StellarPayConfig,
  StellarSigner,
  StreamEvent,
  TxResult,
  UnwrapRequest,
  UnwrapResult,
  WrapRequest,
  WrapResult,
  SupplyLiquidityResult,
  WithdrawLiquidityResult,
  WithdrawCollateralResult,
} from "./types.js";
import { ethers } from "ethers";
import {
  Account,
  Address as ScAddress,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

const BRIDGE_ABI = [
  "function lock(address token, uint256 amount, bytes32 stellarDest, bytes32 salt) returns (uint256)",
  "function burn(address token, uint256 amount, bytes32 stellarDest, bytes32 salt) returns (uint256)",
  "function release(address token, address recipient, uint256 amount, bytes32 stellarTxHash, uint256 nonce, bytes[] calldata signatures) external",
];

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const TX_FEE = "2000000";
const TX_TIMEOUT_SECONDS = 60;
const POLL_INTERVAL_MS = 2_000;
const POLL_ATTEMPTS = 30;
const STELLAR_BASE_UNITS = 10_000_000; // 7 decimals
const DEFAULT_RESERVE_FACTOR = 0.1;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeHexOrAscii(value: string): Uint8Array {
  const raw = value.startsWith("0x") ? value.slice(2) : value;
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0) {
    const out = new Uint8Array(raw.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  return new TextEncoder().encode(value);
}

/** Encode an EVM address / Stellar key / hex string as a 32-byte value. */
export function toBytes32(value: string): Uint8Array {
  let bytes: Uint8Array;
  if (StrKey.isValidEd25519PublicKey(value)) {
    bytes = StrKey.decodeEd25519PublicKey(value);
  } else {
    bytes = decodeHexOrAscii(value);
  }
  if (bytes.length > 32) throw new Error("source address exceeds 32 bytes");
  const out = new Uint8Array(32);
  out.set(bytes, 32 - bytes.length); // right-align (EVM addresses are left-padded)
  return out;
}

/** Map a supported source chain to the uint32 used by the controller. */
export function chainIdToU32(chain: ChainId | string): number {
  if (chain === "ethereum") return 1;
  if (chain === "polygon") return 137;
  throw new Error(`Unsupported source chain: ${chain}`);
}

function parseScVal(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  const scVal =
    typeof value === "string" ? xdr.ScVal.fromXDR(value, "base64") : (value as xdr.ScVal);
  return scValToNative(scVal);
}

function num(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return 0;
}

export class StellarPay {
  readonly config: StellarPayConfig;
  readonly manifest: Manifest = manifest_ as Manifest;
  readonly stellar: {
    keypair: Keypair | null;
    publicKey: string;
    server: rpc.Server;
  };
  readonly evm: Record<string, { provider: ethers.JsonRpcProvider; bridge: ethers.Contract }>;
  readonly contracts: Manifest["stellar"]["contracts"];

  private readonly externalSigner?: StellarSigner;

  constructor(config: StellarPayConfig) {
    this.config = {
      ...config,
      evm: config.evm ?? {},
      api: config.api ?? manifest_.api,
    };
    this.externalSigner = config.stellar.signer;

    const keypair = config.stellar.secretKey ? Keypair.fromSecret(config.stellar.secretKey) : null;
    if (!keypair && !config.stellar.signer) {
      throw new Error("Configure either stellar.secretKey (server) or stellar.signer (wallet)");
    }
    const publicKey = keypair?.publicKey() ?? config.stellar.address ?? "";

    this.stellar = {
      keypair,
      publicKey,
      server: new rpc.Server(config.stellar.rpc ?? manifest_.stellar.rpc),
    };

    this.contracts = {
      ...this.manifest.stellar.contracts,
      ...config.stellar.contracts,
      lending_controller:
        config.stellar.controllerContract ??
        config.stellar.contracts?.lending_controller ??
        this.manifest.stellar.contracts.lending_controller,
      liquidation:
        config.stellar.liquidationContract ??
        config.stellar.contracts?.liquidation ??
        this.manifest.stellar.contracts.liquidation,
    };

    this.evm = {};
    for (const [name, c] of Object.entries(this.config.evm ?? {})) {
      const provider = new ethers.JsonRpcProvider(c.rpc);
      const bridge = new ethers.Contract(c.bridgeAddress, BRIDGE_ABI, provider);
      this.evm[name] = { provider, bridge };
    }
  }

  /** Resolve the wallet public key (async for external signers). */
  async getPublicKey(): Promise<string> {
    if (this.stellar.publicKey) return this.stellar.publicKey;
    if (!this.externalSigner) throw new Error("No Stellar signer configured");
    const pk = await this.externalSigner.publicKey();
    if (!pk) throw new Error("Signer returned an empty public key");
    return pk;
  }

  // ──────────────────────── Wrap / Unwrap ────────────────────────

  async wrap(req: WrapRequest): Promise<WrapResult> {
    const chain = this.evm[req.sourceChain];
    if (!chain) throw new Error(`Unsupported source chain: ${req.sourceChain}`);
    if (!chain.bridge || chain.bridge.target === ZERO_ADDRESS) {
      throw new Error(`No bridge is deployed on ${req.sourceChain}`);
    }
    const signer = this.config.evmSigner;
    if (!signer) {
      throw new Error(
        "wrap requires an EVM signer: pass `evmSigner` in the SDK config (browser wallets) or a funded signer (server)",
      );
    }

    const pk = await this.getPublicKey();
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const destination = req.stellarDest || pk;
    const stellarDest = ethers.hexlify(toBytes32(destination));

    const bridge = chain.bridge.connect(signer) as ethers.Contract;
    const tx = await bridge.lock(req.token, BigInt(req.amount), stellarDest, salt);
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) {
      throw new Error(`source-chain lock failed (${receipt?.hash ?? "no receipt"})`);
    }

    return {
      sourceTx: receipt.hash,
      salt,
      stellarTx: this.awaitStellarMint(receipt.hash, salt),
    };
  }

  /** Polls the API until the source tx is reflected as a wrap event on Stellar. */
  private async awaitStellarMint(
    sourceTx: string,
    salt: string,
    timeoutMs = 300_000,
  ): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const events = await this.apiGet<Array<Record<string, unknown>>>("/v1/wrap-events");
        const hit = events.find((e) => String(e.salt) === salt || String(e.txHash) === sourceTx);
        if (hit?.txHash) return String(hit.txHash);
      } catch {
        // API may not be up yet; keep polling until the deadline.
      }
      await sleep(3_000);
    }
    throw new Error("stellar mint not observed within 5 minutes");
  }

  async unwrap(req: UnwrapRequest): Promise<UnwrapResult> {
    const chainId = chainIdToU32(req.sourceChain);
    const pk = await this.getPublicKey();
    const nonce = await this.submit(this.contracts.lending_controller, "unwrap", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(BigInt(req.amount), { type: "i128" }),
      nativeToScVal(chainId, { type: "u32" }),
      xdr.ScVal.scvBytes(Buffer.from(toBytes32(req.sourceAddr))),
    ]);
    return {
      stellarTx: nonce.hash,
      nonce:
        typeof nonce.returnValue === "string"
          ? nonce.returnValue
          : hex(nonce.returnValue as Uint8Array),
    };
  }

  // ──────────────────────── Lending: pool liquidity ────────────────────────

  /** Deposit liquidity into the pool and receive deposit shares (earns interest). */
  async supplyLiquidity(asset: string, amount: string): Promise<SupplyLiquidityResult> {
    const pk = await this.getPublicKey();
    const result = await this.submit(this.contracts.lending_pool, "supply", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(asset, { type: "symbol" }),
      nativeToScVal(BigInt(amount), { type: "i128" }),
    ]);
    return {
      hash: result.hash,
      status: "SUCCESS",
      shares: String(result.returnValue ?? "0"),
    };
  }

  /** Redeem deposit shares for the underlying asset. */
  async withdrawLiquidity(asset: string, shares: string): Promise<WithdrawLiquidityResult> {
    const pk = await this.getPublicKey();
    const result = await this.submit(this.contracts.lending_pool, "withdraw", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(asset, { type: "symbol" }),
      nativeToScVal(BigInt(shares), { type: "i128" }),
    ]);
    return {
      hash: result.hash,
      status: "SUCCESS",
      amount: String(result.returnValue ?? "0"),
    };
  }

  // ──────────────────────── Lending: collateral ────────────────────────

  /**
   * Post collateral through the controller, which routes the tokens into the
   * collateral vault. Collateral does not mint pool deposit shares and does
   * not earn supply interest.
   */
  async supplyCollateral(asset: string, amount: string): Promise<TxResult> {
    const pk = await this.getPublicKey();
    return this.submit(this.contracts.lending_controller, "supply_collateral", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(asset, { type: "symbol" }),
      nativeToScVal(BigInt(amount), { type: "i128" }),
    ]);
  }

  /**
   * @deprecated Use {@link supplyCollateral} (collateral) or
   * {@link supplyLiquidity} (pool shares). Kept as an alias of
   * `supplyCollateral` so existing dashboard code keeps its meaning.
   */
  async supply(asset: string, amount: string): Promise<TxResult> {
    return this.supplyCollateral(asset, amount);
  }

  /** Withdraw posted collateral through the controller (LTV-checked on-chain). */
  async withdrawCollateral(asset: string, amount: string): Promise<WithdrawCollateralResult> {
    const pk = await this.getPublicKey();
    const result = await this.submit(this.contracts.lending_controller, "withdraw_collateral", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(asset, { type: "symbol" }),
      nativeToScVal(BigInt(amount), { type: "i128" }),
    ]);
    return {
      hash: result.hash,
      status: "SUCCESS",
      amount: String(result.returnValue ?? "0"),
    };
  }

  /**
   * @deprecated Use {@link withdrawCollateral} (collateral) or
   * {@link withdrawLiquidity} (pool shares). Kept as an alias of
   * `withdrawCollateral` so existing dashboard code keeps its meaning.
   */
  async withdraw(asset: string, amount: string): Promise<WithdrawCollateralResult> {
    return this.withdrawCollateral(asset, amount);
  }

  async borrow(opts: {
    collateralAsset: string;
    collateralAmount: string;
    debtAsset: string;
    borrowAmount: string;
  }): Promise<TxResult> {
    const pk = await this.getPublicKey();
    return this.submit(this.contracts.lending_controller, "borrow", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(opts.collateralAsset, { type: "symbol" }),
      nativeToScVal(BigInt(opts.collateralAmount), { type: "i128" }),
      nativeToScVal(opts.debtAsset, { type: "symbol" }),
      nativeToScVal(BigInt(opts.borrowAmount), { type: "i128" }),
    ]);
  }

  async repay(asset: string, amount: string): Promise<RepayResult> {
    const pk = await this.getPublicKey();
    const result = await this.submit(this.contracts.lending_controller, "repay", [
      ScAddress.fromString(pk).toScVal(),
      nativeToScVal(asset, { type: "symbol" }),
      nativeToScVal(BigInt(amount), { type: "i128" }),
    ]);
    return {
      hash: result.hash,
      status: "SUCCESS",
      repaid: String(result.returnValue ?? "0"),
    };
  }

  /**
   * Liquidate a borrower through the dedicated `liquidation` contract.
   * Returns the collateral seized for the liquidator.
   */
  async liquidate(opts: {
    borrower: string;
    debtAsset: string;
    collateralAsset: string;
    repayAmount: string;
  }): Promise<LiquidationResult> {
    const pk = await this.getPublicKey();
    const result = await this.submit(this.contracts.liquidation, "liquidate", [
      ScAddress.fromString(pk).toScVal(),
      ScAddress.fromString(opts.borrower).toScVal(),
      nativeToScVal(opts.debtAsset, { type: "symbol" }),
      nativeToScVal(opts.collateralAsset, { type: "symbol" }),
      nativeToScVal(BigInt(opts.repayAmount), { type: "i128" }),
    ]);
    return {
      hash: result.hash,
      status: "SUCCESS",
      seized: String(result.returnValue ?? "0"),
    };
  }

  // ──────────────────────── On-chain reads ────────────────────────

  /**
   * Discover assets configured in the pool, falling back to
   * `stellar.marketAssets` when the deployed contract does not expose
   * `assets()`.
   */
  async getOnchainAssets(): Promise<string[]> {
    try {
      return (await this.view<string[]>(this.contracts.lending_pool, "assets", [])) as string[];
    } catch (err) {
      const fallback = this.config.stellar.marketAssets;
      if (fallback && fallback.length > 0) return [...fallback];
      throw err;
    }
  }

  /** Markets read directly from the lending pool (no API/database needed). */
  async getOnchainMarkets(assets?: string[]): Promise<Market[]> {
    const list = assets ?? (await this.getOnchainAssets());
    return Promise.all(
      list.map(async (asset) => {
        const [totalSupply, totalBorrow, borrowApyBps] = await Promise.all([
          this.view<bigint>(this.contracts.lending_pool, "total_deposit", [
            nativeToScVal(asset, { type: "symbol" }),
          ]),
          this.view<bigint>(this.contracts.lending_pool, "total_borrow", [
            nativeToScVal(asset, { type: "symbol" }),
          ]),
          this.view<number>(this.contracts.lending_pool, "borrow_apy_bps", [
            nativeToScVal(asset, { type: "symbol" }),
          ]),
        ]);
        const supply = BigInt(totalSupply);
        const debt = BigInt(totalBorrow);
        const utilization = supply === 0n ? 0 : Number((debt * 10_000n) / supply) / 10_000;
        const borrowApy = num(borrowApyBps) / 10_000;
        const supplyApy = borrowApy * utilization * (1 - DEFAULT_RESERVE_FACTOR);
        return {
          asset,
          totalSupply: supply.toString(),
          totalBorrow: debt.toString(),
          utilization,
          supplyApy,
          borrowApy,
        } satisfies Market;
      }),
    );
  }

  /** Collateral and debt per asset, read from the vault and pool. */
  async getOnchainPosition(user: string): Promise<Position> {
    const assets = await this.getOnchainAssets();
    const collateral: Record<string, string> = {};
    const debt: Record<string, string> = {};
    await Promise.all(
      assets.map(async (asset) => {
        const [position, borrowed] = await Promise.all([
          this.view<bigint>(this.contracts.collateral_vault, "position", [
            ScAddress.fromString(user).toScVal(),
            nativeToScVal(asset, { type: "symbol" }),
          ]),
          this.view<bigint>(this.contracts.lending_pool, "debt_of", [
            ScAddress.fromString(user).toScVal(),
            nativeToScVal(asset, { type: "symbol" }),
          ]),
        ]);
        collateral[asset] = BigInt(position).toString();
        debt[asset] = BigInt(borrowed).toString();
      }),
    );
    return { user, collateral, debt };
  }

  /**
   * HF = Σ(collateral_value * liq_threshold) / Σ(debt_value). Every value
   * comes from the same oracle scale, so the ratio is unit-free.
   */
  async getOnchainHealthFactor(user: string): Promise<HealthFactor> {
    const assets = await this.getOnchainAssets();
    let weightedCollateral = 0n;
    let debtValue = 0n;
    for (const asset of assets) {
      const [position, borrowed] = await Promise.all([
        this.view<bigint>(this.contracts.collateral_vault, "position", [
          ScAddress.fromString(user).toScVal(),
          nativeToScVal(asset, { type: "symbol" }),
        ]),
        this.view<bigint>(this.contracts.lending_pool, "debt_of", [
          ScAddress.fromString(user).toScVal(),
          nativeToScVal(asset, { type: "symbol" }),
        ]),
      ]);
      if (BigInt(position) > 0n) {
        const [value, threshold] = await Promise.all([
          this.view<bigint>(this.contracts.oracle, "value_of", [
            nativeToScVal(asset, { type: "symbol" }),
            nativeToScVal(BigInt(position), { type: "i128" }),
          ]),
          this.view<number>(this.contracts.collateral_vault, "liq_threshold_bps", [
            nativeToScVal(asset, { type: "symbol" }),
          ]),
        ]);
        weightedCollateral += BigInt(value) * BigInt(threshold);
      }
      if (BigInt(borrowed) > 0n) {
        debtValue += BigInt(
          await this.view<bigint>(this.contracts.oracle, "value_of", [
            nativeToScVal(asset, { type: "symbol" }),
            nativeToScVal(BigInt(borrowed), { type: "i128" }),
          ]),
        );
      }
    }
    if (debtValue === 0n) {
      return { user, healthFactor: Infinity, status: "ok" };
    }
    const scaled = (weightedCollateral * 1_000_000n) / (debtValue * 10_000n);
    const healthFactor = Number(scaled) / 1_000_000;
    return {
      user,
      healthFactor,
      status: healthFactor < 1 ? "liquidatable" : healthFactor < 1.2 ? "warn" : "ok",
    };
  }

  // ──────────────────────── API reads ────────────────────────

  async markets(): Promise<Market[]> {
    return this.apiGet<Market[]>("/v1/markets");
  }

  async positions(user: string): Promise<Position> {
    return this.apiGet<Position>(`/v1/positions/${encodeURIComponent(user)}`);
  }

  async healthFactor(user: string): Promise<number> {
    const d = await this.apiGet<{ healthFactor: number }>(
      `/v1/health-factor/${encodeURIComponent(user)}`,
    );
    return d.healthFactor;
  }

  // ──────────────────────── WebSocket stream ────────────────────────

  stream(handler: (evt: StreamEvent) => void): () => void {
    if (typeof WebSocket === "undefined") {
      throw new Error("WebSocket is not available in this runtime");
    }
    const ws = new WebSocket(
      `${(this.config.api ?? manifest_.api).replace(/^http/, "ws")}/v1/stream`,
    );
    ws.onmessage = (msg) => {
      try {
        handler(JSON.parse(msg.data as string) as StreamEvent);
      } catch {
        /* ignore malformed frames */
      }
    };
    return () => ws.close();
  }

  // ──────────────────────── Internals ────────────────────────

  private async submit(
    contractId: string,
    fn: string,
    args: xdr.ScVal[],
  ): Promise<TxResult & { returnValue?: unknown }> {
    const pk = await this.getPublicKey();
    const account = await this.stellar.server.getAccount(pk);
    const tx = new TransactionBuilder(account, {
      fee: TX_FEE,
      networkPassphrase:
        this.config.stellar.networkPassphrase ?? manifest_.stellar.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: contractId,
          function: fn,
          args,
        }) as never,
      )
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    const prepared = await this.stellar.server.prepareTransaction(tx);
    const signedXdr = await this.sign(prepared, pk);
    const signed = TransactionBuilder.fromXDR(
      signedXdr,
      this.config.stellar.networkPassphrase ?? manifest_.stellar.networkPassphrase,
    ) as Transaction;

    const sent = await this.stellar.server.sendTransaction(signed);
    if (sent.status === "ERROR") {
      throw new Error(`transaction rejected by Soroban RPC: ${fn}`);
    }
    if (sent.status === "TRY_AGAIN_LATER") {
      throw new Error(`Soroban RPC is busy; retry the ${fn} transaction later`);
    }

    for (let i = 0; i < POLL_ATTEMPTS; i++) {
      const result = await this.stellar.server.getTransaction(sent.hash);
      if (result.status === "SUCCESS") {
        return { hash: sent.hash, status: "SUCCESS", returnValue: parseScVal(result.returnValue) };
      }
      if (result.status === "FAILED") {
        throw new Error(`transaction failed on-chain: ${sent.hash}`);
      }
      await sleep(POLL_INTERVAL_MS);
    }
    throw new Error(
      `transaction not confirmed within ${(POLL_ATTEMPTS * POLL_INTERVAL_MS) / 1000}s`,
    );
  }

  private async view<T>(contractId: string, fn: string, args: xdr.ScVal[]): Promise<T> {
    const pk = await this.getPublicKey();
    let source: Account;
    try {
      source = await this.stellar.server.getAccount(pk);
    } catch {
      // Simulation does not submit anything; an unfunded source with sequence 0
      // is enough for a read-only call.
      source = new Account(pk, "0");
    }
    const tx = new TransactionBuilder(source, {
      fee: TX_FEE,
      networkPassphrase:
        this.config.stellar.networkPassphrase ?? manifest_.stellar.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: contractId,
          function: fn,
          args,
        }) as never,
      )
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();
    const sim = await this.stellar.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new Error(`view ${fn} failed: ${sim.error}`);
    }
    const retval = (sim as { result?: { retval?: unknown } }).result?.retval;
    if (retval === undefined) throw new Error(`view ${fn} returned no value`);
    return parseScVal(retval) as T;
  }

  private async sign(tx: Transaction, address: string): Promise<string> {
    if (this.stellar.keypair) {
      tx.sign(this.stellar.keypair);
      return tx.toXDR();
    }
    if (!this.externalSigner) throw new Error("No Stellar signer configured");
    return this.externalSigner.signTransaction(tx.toXDR(), {
      networkPassphrase:
        this.config.stellar.networkPassphrase ?? manifest_.stellar.networkPassphrase,
      address,
    });
  }

  private async apiGet<T>(path: string): Promise<T> {
    const res = await fetch(`${this.config.api ?? manifest_.api}${path}`);
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `${path} failed: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 200)}` : ""}`,
      );
    }
    return (await res.json()) as T;
  }
}

export const STELLAR_BASE_UNIT_SCALE = STELLAR_BASE_UNITS;
