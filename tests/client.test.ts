import { afterEach, describe, it, expect, vi } from "vitest";
import { ethers } from "ethers";
import type { Signer } from "ethers";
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

function opArgs(tx: Transaction): xdr.ScVal[] {
  const op = tx.operations[0] as unknown as {
    func: {
      invokeContract(): {
        args(): xdr.ScVal[];
      };
    };
  };
  return op.func.invokeContract().args();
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

  it("supplyLiquidity deposits into the lending pool and returns shares", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o, nativeToScVal(990n, { type: "i128" }));
    const r = await o.supplyLiquidity("XLM", "1000");
    expect(r).toEqual({ hash: "deadbeef", status: "SUCCESS", shares: "990" });
    expect(opInfo(send.mock.calls[0][0] as Transaction)).toEqual({
      fn: "supply",
      contract: o.contracts.lending_pool,
    });
  });

  it("withdrawLiquidity redeems shares from the lending pool", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o, nativeToScVal(1000n, { type: "i128" }));
    const r = await o.withdrawLiquidity("XLM", "990");
    expect(r).toEqual({ hash: "deadbeef", status: "SUCCESS", amount: "1000" });
    expect(opInfo(send.mock.calls[0][0] as Transaction)).toEqual({
      fn: "withdraw",
      contract: o.contracts.lending_pool,
    });
  });

  it("withdrawCollateral returns the released amount", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    mockSubmit(o, nativeToScVal(400n, { type: "i128" }));
    const r = await o.withdrawCollateral("XLM", "400");
    expect(r).toEqual({ hash: "deadbeef", status: "SUCCESS", amount: "400" });
  });

  it("supplyCollateral targets the controller directly", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const send = mockSubmit(o);
    await o.supplyCollateral("XLM", "100");
    expect(opInfo(send.mock.calls[0][0] as Transaction).fn).toBe("supply_collateral");
  });

  it("throws when Soroban RPC asks the client to retry", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    vi.spyOn(o.stellar.server, "getAccount").mockResolvedValue(new Account(PK, "1"));
    vi.spyOn(o.stellar.server, "prepareTransaction").mockImplementation(
      async (tx: Transaction) => tx,
    );
    vi.spyOn(o.stellar.server, "sendTransaction").mockResolvedValue({
      status: "TRY_AGAIN_LATER",
      hash: "deadbeef",
    } as never);
    await expect(o.supplyCollateral("XLM", "1")).rejects.toThrow(/retry/i);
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

  it("unwrap encodes a 32-byte scvBytes payload for a hex EVM address", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const nonce = new Uint8Array(32).fill(7);
    const send = mockSubmit(o, nativeToScVal(Buffer.from(nonce), { type: "bytes" }) as unknown);
    const sourceAddr = "0x000000000000000000000000000000000000dEaD";
    const r = await o.unwrap({ amount: "100", sourceChain: "ethereum", sourceAddr });
    expect(r.stellarTx).toBe("deadbeef");
    expect(r.nonce).toBe("07".repeat(32));
    const tx = send.mock.calls[0][0] as Transaction;
    expect(opInfo(tx).fn).toBe("unwrap");
    const args = opArgs(tx);
    expect(args).toHaveLength(4);
    expect(args[3].switch().name).toBe("scvBytes");
    expect(args[3].bytes()).toHaveLength(32);
    expect(Buffer.from(args[3].bytes())).toEqual(Buffer.from(toBytes32(sourceAddr)));
  });

  it("unwrap encodes a 32-byte scvBytes payload for a Stellar address", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const nonce = new Uint8Array(32).fill(9);
    const send = mockSubmit(o, nativeToScVal(Buffer.from(nonce), { type: "bytes" }) as unknown);
    const r = await o.unwrap({ amount: "250", sourceChain: "polygon", sourceAddr: PK });
    expect(r.stellarTx).toBe("deadbeef");
    expect(r.nonce).toBe("09".repeat(32));
    const args = opArgs(send.mock.calls[0][0] as Transaction);
    expect(args[3].switch().name).toBe("scvBytes");
    expect(args[3].bytes()).toHaveLength(32);
    expect(Buffer.from(args[3].bytes())).toEqual(Buffer.from(toBytes32(PK)));
  });

  it("wrap calls lock with token, amount, destination bytes and a fresh salt", async () => {
    const bridgeAddress = "0x1111111111111111111111111111111111111111";
    const sourceHash = "0x" + "ab".repeat(32);
    const signer = {} as Signer;
    const lock = vi.fn(async () => ({
      wait: async () => ({ status: 1, hash: sourceHash }),
    }));
    const connect = vi.fn(() => ({ lock }));

    const o = new StellarPay({
      ...TEST_CONFIG,
      evm: {
        ethereum: { rpc: TEST_CONFIG.evm.ethereum.rpc, bridgeAddress },
      },
      evmSigner: signer,
    });
    o.evm.ethereum.bridge = { connect } as unknown as typeof o.evm.ethereum.bridge;
    const mintSpy = vi
      .spyOn(
        o as unknown as {
          awaitStellarMint(sourceTx: string, salt: string): Promise<string>;
        },
        "awaitStellarMint",
      )
      .mockResolvedValue("stellar-mint-hash");

    const token = "0x00000000000000000000000000000000000000AA";
    const amount = "1234567890123456789";
    const first = await o.wrap({
      sourceChain: "ethereum",
      token,
      amount,
      stellarDest: PK,
    });
    const second = await o.wrap({
      sourceChain: "ethereum",
      token,
      amount,
      stellarDest: PK,
    });

    expect(first.sourceTx).toBe(sourceHash);
    await expect(first.stellarTx).resolves.toBe("stellar-mint-hash");
    expect(connect).toHaveBeenCalledWith(signer);
    expect(lock).toHaveBeenCalledTimes(2);

    const expectedDest = ethers.hexlify(toBytes32(PK));
    const firstArgs = lock.mock.calls[0];
    expect(firstArgs[0]).toBe(token);
    expect(firstArgs[1]).toBe(1234567890123456789n);
    expect(firstArgs[2]).toBe(expectedDest);
    expect(firstArgs[3]).toMatch(/^0x[0-9a-f]{64}$/);
    expect(firstArgs[3]).toBe(first.salt);
    expect(mintSpy).toHaveBeenCalledWith(sourceHash, first.salt);

    const secondSalt = lock.mock.calls[1][3];
    expect(secondSalt).toMatch(/^0x[0-9a-f]{64}$/);
    expect(secondSalt).not.toBe(first.salt);
    expect(secondSalt).toBe(second.salt);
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

  it("supplyCollateral is a deprecated alias of supplyCollateral, and supply matches it", async () => {
    const o = new StellarPay({ ...TEST_CONFIG });
    const spy = vi.spyOn(o, "supplyCollateral");
    spy.mockResolvedValue({ hash: "h", status: "SUCCESS" });
    const r = await o.supply("XLM", "100");
    expect(r).toEqual({ hash: "h", status: "SUCCESS" });
    expect(spy).toHaveBeenCalledWith("XLM", "100");
  });

  it("defaults api/evm and uses the bundled manifest contracts", () => {
    const o = new StellarPay({ stellar: { secretKey: SECRET } });
    expect(o.config.api).toBe("http://localhost:4000");
    expect(o.config.evm).toEqual({});
    expect(o.contracts.lending_controller).toBe(CONTROLLER);
    expect(o.contracts.lending_pool).toBe(
      "CCPTC2QKVXFA25CJRRQD7NZZ5WSA27EBWWJH4MFFKSM27SKNKB3H5JQL",
    );
  });

  it("falls back to the manifest passphrase when building transactions", async () => {
    const o = new StellarPay({ stellar: { secretKey: SECRET } });
    mockSubmit(o);
    const r = await o.supplyCollateral("XLM", "1");
    expect(r.status).toBe("SUCCESS");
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

describe("stream", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("connects to /v1/stream, delivers frames, and ignores malformed ones", () => {
    class FakeWebSocket {
      static instances: FakeWebSocket[] = [];
      onmessage: ((ev: { data: string }) => void) | null = null;
      closed = false;
      readonly url: string;

      constructor(url: string) {
        this.url = url;
        FakeWebSocket.instances.push(this);
      }

      close() {
        this.closed = true;
      }
    }

    vi.stubGlobal("WebSocket", FakeWebSocket);
    const o = new StellarPay({ ...TEST_CONFIG });
    const received: unknown[] = [];

    const unsubscribe = o.stream((evt) => received.push(evt));
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe("ws://localhost:4000/v1/stream");

    ws.onmessage?.({ data: JSON.stringify({ type: "price", channel: "prices:XLM" }) });
    ws.onmessage?.({ data: "this is not json" });

    expect(received).toEqual([{ type: "price", channel: "prices:XLM" }]);
    unsubscribe();
    expect(ws.closed).toBe(true);
  });

  it("throws clearly when the runtime has no WebSocket", () => {
    vi.stubGlobal("WebSocket", undefined);
    const o = new StellarPay({ ...TEST_CONFIG });
    expect(() => o.stream(() => {})).toThrow(/WebSocket is not available/);
  });
});
