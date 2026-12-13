export type ChainId = "ethereum" | "polygon";

export interface Manifest {
  network: string;
  stellar: {
    /** Soroban RPC endpoint (not Horizon). */
    rpc: string;
    networkPassphrase: string;
    contracts: {
      wrapped_asset: string;
      wrapped_usdc?: string;
      oracle: string;
      collateral_vault: string;
      lending_pool: string;
      liquidation: string;
      lending_controller: string;
    };
  };
  evm: Record<string, { bridge: string }>;
  api: string;
}

/**
 * Minimal signing interface. A `Keypair` (via `secretKey`) is used directly;
 * browser wallets (Freighter, etc.) implement this by returning the signed
 * XDR from their own prompt. The SDK never sees a seed phrase.
 */
export interface StellarSigner {
  publicKey(): string | Promise<string>;
  /** Sign a base64 transaction envelope and return the signed envelope. */
  signTransaction(
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ): string | Promise<string>;
}

export interface StellarConfig {
  /** Soroban RPC URL. Defaults to the manifest's `stellar.rpc`. */
  rpc?: string;
  /** Defaults to the manifest's `stellar.networkPassphrase`. */
  networkPassphrase?: string;
  /** Optional override of the manifest contract addresses. */
  contracts?: Partial<Manifest["stellar"]["contracts"]>;
  /** Legacy alias for `contracts.lending_controller`. */
  controllerContract?: string;
  /** Legacy alias for `contracts.liquidation`. */
  liquidationContract?: string;
  /** Secret key for server-side use. Never use this in a browser. */
  secretKey?: string;
  /** External signer (browser wallet). Required when `secretKey` is absent. */
  signer?: StellarSigner;
  /** Public key of `signer`. Required for read calls before signing. */
  address?: string;
  /**
   * Assets used when the contract's `assets()` view is unavailable (older
   * deployments). Without this, read calls that discover assets will surface
   * the simulation error.
   */
  marketAssets?: string[];
}

export interface StellarPayConfig {
  stellar: StellarConfig;
  /** EVM chains with a deployed bridge. Omit when no bridge is live. */
  evm?: Record<string, { rpc: string; bridgeAddress: string }>;
  /** StellarPay API base URL. Defaults to the manifest's `api`. */
  api?: string;
  /** Optional EVM signer used by `wrap`. Never a private key in the browser. */
  evmSigner?: import("ethers").Signer;
}

export interface WrapRequest {
  sourceChain: ChainId;
  token: string;
  /** Base units (e.g. wei). */
  amount: string;
  stellarDest: string;
  slippageBps?: number;
}

export interface WrapResult {
  sourceTx: string;
  /** Resolves when the mint is observed by the indexer/API. */
  stellarTx: Promise<string>;
  salt: string;
}

export interface UnwrapRequest {
  /** Base units of the wrapped token (7 decimals on Stellar). */
  amount: string;
  sourceChain: ChainId;
  /** 20-byte EVM address (0x…) or 32-byte hex. */
  sourceAddr: string;
}

export interface UnwrapResult {
  stellarTx: string;
  /** The unwrap nonce emitted by the controller (32-byte hex). */
  nonce: string;
}

export interface Market {
  asset: string;
  totalSupply: string;
  totalBorrow: string;
  utilization: number;
  supplyApy: number;
  borrowApy: number;
}

export interface Position {
  user: string;
  collateral: Record<string, string>;
  debt: Record<string, string>;
}

export interface HealthFactor {
  user: string;
  /** Infinity when the account has no debt. */
  healthFactor: number;
  status: "ok" | "warn" | "liquidatable";
}

export interface TxResult {
  hash: string;
  status: "SUCCESS";
}

export interface LiquidationResult extends TxResult {
  seized: string;
}

export interface RepayResult extends TxResult {
  repaid: string;
}

export interface SupplyLiquidityResult extends TxResult {
  /** Deposit shares minted to the supplier. */
  shares: string;
}

export interface WithdrawLiquidityResult extends TxResult {
  /** Underlying tokens redeemed for the burned shares. */
  amount: string;
}

export interface WithdrawCollateralResult extends TxResult {
  /** Collateral released back to the user. */
  amount: string;
}

export type StreamEvent =
  | { type: "wrap"; data: unknown }
  | { type: "unwrap"; data: unknown }
  | { type: "lending"; data: unknown }
  | { type: "bridge"; data: unknown };
