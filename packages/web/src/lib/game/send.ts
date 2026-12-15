import type { useSendTransaction } from "@privy-io/react-auth";
import {
  type Abi,
  type Address,
  type ContractEventArgsFromTopics,
  type ContractEventName,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type EncodeFunctionDataParameters,
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  decodeEventLog,
  encodeFunctionData,
  isAddressEqual,
} from "viem";
import { CHAIN_ID, CUSDT, ENTRY_POINT, ERRORS_ABI, OUTFITTER, SHARED_ISLAND, SOLO_HUNT, isAllowedTarget } from "./contracts.ts";
import { measure } from "./timing.ts";

/** Privy's sponsored send, from `useSendTransaction`, handed in so this file stays free of React. */
export type SponsoredSend = ReturnType<typeof useSendTransaction>["sendTransaction"];

const TARGETS = { SoloHunt: SOLO_HUNT, Outfitter: OUTFITTER, cUSDT: CUSDT, SharedIsland: SHARED_ISLAND } as const;
type Targets = typeof TARGETS;
export type TargetName = keyof Targets;
export type WriteName<T extends TargetName> = ContractFunctionName<Targets[T]["abi"], "nonpayable" | "payable">;
export type WriteArgs<T extends TargetName, N extends WriteName<T>> = ContractFunctionArgs<Targets[T]["abi"], "nonpayable" | "payable", N>;

export type UserOpResult = { success: boolean; revertReason?: string };

const RECEIPT_POLL_MS = 2_000;
const RECEIPT_WAIT_MS = 120_000;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * Why a write did not go out or did not settle. `refused`: a check before signing said no, nothing was
 * signed. `simulate`: the read-only run failed, nothing was sent; `reverted` says whether the contract
 * refused (with `errorName` when errors.json knows the selector) or the RPC did not answer. `send`: Privy
 * threw. `receipt`: no receipt for the hash in time. After `send` or `receipt` the call may still have
 * landed, so the caller reads the chain before sending anything again.
 */
export class SendError extends Error {
  readonly stage: "refused" | "simulate" | "send" | "receipt";
  readonly reverted: boolean;
  readonly errorName: string | undefined;

  constructor(stage: SendError["stage"], options: { reverted?: boolean; errorName?: string; cause?: unknown } = {}) {
    super(options.errorName ? `${stage}: ${options.errorName}` : stage, { cause: options.cause });
    this.name = "SendError";
    this.stage = stage;
    this.reverted = options.reverted ?? false;
    this.errorName = options.errorName;
  }
}

/** The custom error's name for revert data, from errors.json (plus Solidity's Error and Panic), or undefined. */
export function decodeRevert(data: Hex | undefined): string | undefined {
  if (data === undefined || data.length < 10) return undefined;
  try {
    return decodeErrorResult({ abi: ERRORS_ABI, data }).errorName;
  } catch {
    return undefined;
  }
}

function simulateFailure(error: unknown): SendError {
  const reverted = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  if (reverted instanceof ContractFunctionRevertedError) {
    return new SendError("simulate", { reverted: true, errorName: decodeRevert(reverted.raw), cause: error });
  }
  return new SendError("simulate", { cause: error });
}

async function receiptOf(publicClient: PublicClient, hash: Hex): Promise<TransactionReceipt> {
  const startedAt = Date.now();
  for (;;) {
    try {
      return await publicClient.getTransactionReceipt({ hash });
    } catch (error) {
      // A load-balanced RPC can answer from a node a block behind, so a missing receipt is waited out.
      if (Date.now() - startedAt + RECEIPT_POLL_MS > RECEIPT_WAIT_MS) throw new SendError("receipt", { cause: error });
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_MS));
    }
  }
}

/**
 * One player action as one sponsored contract call, in the five steps of ARCHITECTURE c "Sending a write":
 * encode with the target's ABI; refuse unless the RPC is Sepolia and the target is SoloHunt, the Outfitter,
 * cUSDT or SharedIsland; simulate from the player's address; send through Privy with sponsorship and no wallet UI; read
 * the receipt and judge the user operation. The transaction names chain 11155111 itself, and Privy signs
 * for the chain the request names, so the wallet cannot sign this call for another chain.
 * Throws SendError; a call that reverted inside the bundle is returned with `userOp.success` false.
 */
export async function sendCall<T extends TargetName, N extends WriteName<T>>(input: {
  target: T;
  functionName: N;
  args: WriteArgs<T, N>;
  player: Address;
  send: SponsoredSend;
  publicClient: PublicClient;
}): Promise<{ hash: Hex; receipt: TransactionReceipt; userOp: UserOpResult }> {
  const contract = TARGETS[input.target] as { address: Address; abi: Abi };
  const call = { abi: contract.abi, functionName: input.functionName as string, args: input.args as readonly unknown[] };
  const data = encodeFunctionData(call as EncodeFunctionDataParameters);

  if (!isAllowedTarget(contract.address)) throw new SendError("refused", { errorName: "TargetNotAllowed" });
  if (input.publicClient.chain?.id !== CHAIN_ID) throw new SendError("refused", { errorName: "WrongChain" });
  let rpcChain: number;
  try {
    rpcChain = await input.publicClient.getChainId();
  } catch (error) {
    throw new SendError("simulate", { cause: error });
  }
  if (rpcChain !== CHAIN_ID) throw new SendError("refused", { errorName: "WrongChain" });

  try {
    await input.publicClient.simulateContract({ ...call, address: contract.address, account: input.player });
  } catch (error) {
    throw simulateFailure(error);
  }

  return measure(`${input.target}.${call.functionName}: send to mined`, async () => {
    let hash: Hex;
    try {
      // No gas limit: Privy's sponsored send does not pass one on, and its bundler's estimate covers every call.
      const sent = await input.send(
        { to: contract.address, data, chainId: CHAIN_ID },
        { sponsor: true, uiOptions: { showWalletUIs: false }, address: input.player },
      );
      hash = sent.hash;
    } catch (error) {
      throw new SendError("send", { cause: error });
    }
    if (typeof hash !== "string" || !TX_HASH.test(hash)) throw new SendError("receipt");
    const receipt = await receiptOf(input.publicClient, hash);
    return { hash, receipt, userOp: userOpResult(receipt, input.player) };
  });
}

/**
 * The one log in the receipt that is `eventName`, emitted by `contract`'s own address, and passes `where`.
 * Returns undefined when there is none or more than one, since every action expects exactly one. Logs
 * from any other address are skipped: any contract can emit an event with the same signature.
 */
export function findEvent<const TAbi extends Abi, TName extends ContractEventName<TAbi>>(
  receipt: TransactionReceipt,
  query: {
    contract: { address: Address; abi: TAbi };
    eventName: TName;
    where: (args: ContractEventArgsFromTopics<TAbi, TName, true>) => boolean;
  },
): { args: ContractEventArgsFromTopics<TAbi, TName, true>; log: Log } | undefined {
  const matches: { args: ContractEventArgsFromTopics<TAbi, TName, true>; log: Log }[] = [];
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, query.contract.address)) continue;
    let args: ContractEventArgsFromTopics<TAbi, TName, true>;
    try {
      const decoded = decodeEventLog({
        abi: query.contract.abi as Abi,
        eventName: query.eventName as string,
        data: log.data,
        topics: log.topics,
        strict: true,
      });
      // viem picks the event by the log's own signature and does not hold it to `eventName`, so the name is
      // checked here. Without this a failed operation's reason log counted as a second operation log.
      if (decoded.eventName !== query.eventName) continue;
      args = decoded.args as unknown as ContractEventArgsFromTopics<TAbi, TName, true>;
    } catch {
      continue;
    }
    if (query.where(args)) matches.push({ args, log });
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * The player's own user operation in a bundle receipt: EntryPoint 0.7's UserOperationEvent whose sender is
 * the player. The bundle's own status says nothing about the player's call (threat model C8.7). When
 * `success` is false, `revertReason` is the error name decoded from the matching UserOperationRevertReason,
 * or absent when errors.json does not know it. No event, or more than one, counts as a failure.
 */
export function userOpResult(receipt: TransactionReceipt, player: Address): UserOpResult {
  const op = findEvent(receipt, {
    contract: ENTRY_POINT,
    eventName: "UserOperationEvent",
    where: (args) => isAddressEqual(args.sender, player),
  });
  if (op === undefined) return { success: false };
  if (op.args.success) return { success: true };
  const reason = findEvent(receipt, {
    contract: ENTRY_POINT,
    eventName: "UserOperationRevertReason",
    where: (args) => args.userOpHash === op.args.userOpHash && isAddressEqual(args.sender, player),
  });
  const revertReason = decodeRevert(reason?.args.revertReason);
  return revertReason === undefined ? { success: false } : { success: false, revertReason };
}
