import { describe, it, expect, vi } from "vitest";
import {
  Account,
  Address as ScAddress,
  Keypair,
  nativeToScVal,
  Transaction,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { StellarPay, chainIdToU32, toBytes32 } from "../src/index.js";

const SECRET = "SDR4C2CKNCVK4DWMTNI2IXFJ6BE3A6J3WVNCGR6Q3SCMJDTSVHMJGC6U";
const PK = Keypair.fromSecret(SECRET).publicKey();
const CONTROLLER = "CDEVH2BOD4SMPNEORPO33A47PWN6A2IBAUETSF6U4XJ6FZ7IMMVMYZUI";
const LIQUIDATION = "CDG34DGA3GSYVGDIEAUJVLTX2XOD2UDAEPFBH2FGG3VUEFEQVFQR5RX7";

const TEST_CONFIG = {
  stellar: {
    rpc: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
    controllerContract: CONTROLLER,
    secretKey: SECRET,
  },
  evm: {
    ethereum: {
      rpc: "https://eth.llamarpc.com",
      bridgeAddress: "0x0000000000000000000000000000000000000000",
    },
  },
  api: "http://localhost:4000",
} as const;

function opInfo(tx: Transaction) {
  const op = tx.operations[0] as unknown as {
    func: {
      invokeContract(): { functionName(): { toString(): string }; contractAddress(): unknown };
    };
  };
  const invoke = op.func.invokeContract();
  return {
    fn: invoke.functionName().toString(),
    contract: ScAddress.fromScAddress(invoke.contractAddress() as never).toString(),
  };
}

function mockSubmit(o: StellarPay, returnValue?: unknown) {
  vi.spyOn(o.stellar.server, "getAccount").mockResolvedValue(new Account(PK, "1"));
  vi.spyOn(o.stellar.server, "prepareTransaction").mockImplementation(
    async (tx: Transaction) => tx,
  );
  const send = vi
    .spyOn(o.stellar.server, "sendTransaction")
    .mockResolvedValue({ status: "PENDING", hash: "deadbeef" } as never);
  vi.spyOn(o.stellar.server, "getTransaction").mockResolvedValue({
    status: "SUCCESS",
    returnValue,
  } as never);
  return send;
}

describe("StellarPay SDK", () => {
  it("constructs with a keypair and exposes the public key", () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    expect(o.stellar.publicKey).toBe(PK);
    expect(o.config.stellar.rpc).toMatch(/soroban-testnet/);
  });

  it("supports an external wallet signer without a secret key", () => {
    const signer = {
      publicKey: () => PK,
      signTransaction: (xdr: string) => xdr,
    };
    const o = new StellarPay({
      ...TEST_CONFIG,
      stellar: {
        rpc: TEST_CONFIG.stellar.rpc,
        networkPassphrase: TEST_CONFIG.stellar.networkPassphrase,
        controllerContract: CONTROLLER,
        signer,
        address: PK,
      },
    });
    expect(o.stellar.publicKey).toBe(PK);
    expect(o.stellar.keypair).toBeNull();
  });

  it("throws when neither a secret key nor a signer is provided", () => {
    expect(
      () =>
        new StellarPay({
          ...TEST_CONFIG,
          stellar: {
            rpc: TEST_CONFIG.stellar.rpc,
            networkPassphrase: TEST_CONFIG.stellar.networkPassphrase,
          },
        }),
    ).toThrow(/secretKey.*signer/);
  });

  it("throws on an invalid Stellar secret key", () => {
    expect(
      () =>
        new StellarPay({
          ...TEST_CONFIG,
          stellar: { ...TEST_CONFIG.stellar, secretKey: "not-a-secret" },
        }),
    ).toThrow();
  });

  it("exposes the manifest as a static export", async () => {
    const mod = await import("../src/index.js");
    expect(mod.manifest.network).toBe("testnet");
    expect(mod.manifest.stellar.rpc).toMatch(/soroban/);
  });
});

describe("helpers", () => {
  it("maps supported chains and rejects unsupported ones", () => {
    expect(chainIdToU32("ethereum")).toBe(1);
    expect(chainIdToU32("polygon")).toBe(137);
    expect(() => chainIdToU32("solana")).toThrow(/Unsupported source chain/);
  });

  it("left-pads an EVM address to 32 bytes", () => {
    const bytes = toBytes32("0x000000000000000000000000000000000000dEaD");
    expect(bytes).toHaveLength(32);
    expect(bytes.slice(0, 12).every((b) => b === 0)).toBe(true);
    expect(bytes[31]).toBe(0xad);
  });

  it("decodes a Stellar public key to the raw 32-byte key", () => {
    const bytes = toBytes32(PK);
    expect(bytes).toHaveLength(32);
    expect(bytes.every((b) => b === 0)).toBe(false);
  });
});

describe("transaction entrypoints", () => {
  it("supply calls controller.supply_collateral", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o);
    const r = await o.supply("XLM", "1000");
    expect(r).toEqual({ hash: "deadbeef", status: "SUCCESS", returnValue: undefined });
    expect(opInfo(send.mock.calls[0][0] as Transaction)).toEqual({
      fn: "supply_collateral",
      contract: CONTROLLER,
    });
  });

  it("withdraw calls controller.withdraw_collateral", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o);
    await o.withdraw("XLM", "1000");
    expect(opInfo(send.mock.calls[0][0] as Transaction)).toEqual({
      fn: "withdraw_collateral",
      contract: CONTROLLER,
    });
  });

  it("liquidate targets the liquidation contract", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o, nativeToScVal(5_200n, { type: "i128" }));
    const r = await o.liquidate({
      borrower: PK,
      debtAsset: "USDC",
      collateralAsset: "XLM",
      repayAmount: "5000",
    });
    expect(r.seized).toBe("5200");
    expect(opInfo(send.mock.calls[0][0] as Transaction)).toEqual({
      fn: "liquidate",
      contract: LIQUIDATION,
    });
  });

  it("unwrap returns the nonce and targets the controller", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const nonce = new Uint8Array(32).fill(7);
    const send = mockSubmit(o, nativeToScVal(Buffer.from(nonce), { type: "bytes" }) as unknown);
    const r = await o.unwrap({
      amount: "100",
      sourceChain: "ethereum",
      sourceAddr: "0x000000000000000000000000000000000000dEaD",
    });
    expect(r.stellarTx).toBe("deadbeef");
    expect(r.nonce).toBe("07".repeat(32));
    expect(opInfo(send.mock.calls[0][0] as Transaction).fn).toBe("unwrap");
  });

  it("throws when wrap is used without a deployed bridge", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    await expect(
      o.wrap({
        sourceChain: "ethereum",
        token: "0x0",
        amount: "1",
        stellarDest: PK,
      }),
    ).rejects.toThrow(/No bridge is deployed/);
  });

  it("rejects unsupported source chains with a clear message", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    await expect(
      o.wrap({
        sourceChain: "solana" as never,
        token: "0x0",
        amount: "0",
        stellarDest: PK,
      }),
    ).rejects.toThrow(/Unsupported source chain/);
  });

  it("supplyCollateral is a deprecated alias of supply", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const spy = vi.spyOn(o, "supply");
    spy.mockResolvedValue({ hash: "h", status: "SUCCESS" });
    const r = await o.supplyCollateral("XLM", "100");
    expect(r).toEqual({ hash: "h", status: "SUCCESS" });
    expect(spy).toHaveBeenCalledWith("XLM", "100");
  });
});

describe("on-chain reads", () => {
  it("parses market totals and utilization from simulated views", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    vi.spyOn(o.stellar.server, "getAccount").mockResolvedValue(new Account(PK, "1"));
    vi.spyOn(o.stellar.server, "simulateTransaction").mockImplementation(async (tx) => {
      const fn = opInfo(tx as Transaction).fn;
      const retval =
        fn === "assets"
          ? xdr.ScVal.scvVec([
              nativeToScVal("XLM", { type: "symbol" }),
              nativeToScVal("USDC", { type: "symbol" }),
            ])
          : fn === "total_deposit"
            ? nativeToScVal(1_000_000_000n, { type: "i128" })
            : fn === "total_borrow"
              ? nativeToScVal(500_000_000n, { type: "i128" })
              : nativeToScVal(600, { type: "u32" });
      return { result: { retval } } as unknown as rpc.Api.SimulateTransactionResponse;
    });
    const markets = await o.getOnchainMarkets();
    expect(markets).toHaveLength(2);
    expect(markets[0]).toMatchObject({
      asset: "XLM",
      totalSupply: "1000000000",
      totalBorrow: "500000000",
      utilization: 0.5,
      borrowApy: 0.06,
    });
  });

  it("computes a health factor from vault/oracle/pool views", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    vi.spyOn(o.stellar.server, "getAccount").mockResolvedValue(new Account(PK, "1"));
    vi.spyOn(o.stellar.server, "simulateTransaction").mockImplementation(async (tx) => {
      const fn = opInfo(tx as Transaction).fn;
      let retval;
      switch (fn) {
        case "assets":
          retval = xdr.ScVal.scvVec([nativeToScVal("XLM", { type: "symbol" })]);
          break;
        case "position":
          retval = nativeToScVal(1_000n, { type: "i128" });
          break;
        case "debt_of":
          retval = nativeToScVal(500n, { type: "i128" });
          break;
        case "value_of":
          retval = nativeToScVal(500n, { type: "i128" });
          break;
        case "liq_threshold_bps":
          retval = nativeToScVal(8_500, { type: "u32" });
          break;
        default:
          retval = nativeToScVal(0n, { type: "i128" });
      }
      return { result: { retval } } as unknown as rpc.Api.SimulateTransactionResponse;
    });
    const hf = await o.getOnchainHealthFactor(PK);
    // collateral 500 = debt 500, threshold 85% => HF 0.85
    expect(hf.healthFactor).toBeCloseTo(0.85, 5);
    expect(hf.status).toBe("liquidatable");
  });

  it("surfaces API HTTP errors instead of inventing data", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 503 })) as unknown as typeof fetch,
    );
    await expect(o.markets()).rejects.toThrow(/HTTP 503/);
    vi.unstubAllGlobals();
  });
});
