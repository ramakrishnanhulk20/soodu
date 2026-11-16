// The bank's public history, rebuilt from the game's own events and the receipts of every deposit.
import { type Address, type Hex, decodeEventLog, isAddressEqual, parseAbi, parseAbiItem, toEventSelector } from "viem";
import { type Chain, cusdtAbi } from "./chain.js";

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const TRIVIAL_ENCRYPT = toEventSelector("TrivialEncrypt(address,uint256,uint8,bytes32)").toLowerCase();

export type Deposit = {
  tx: Hex;
  block: bigint;
  logIndex: number;
  funder: Address;
  amount: bigint;
  /** Mock USDT that moved from the game into cUSDT in the same transaction. */
  wrapped: bigint;
  /** The clear amount cUSDT encrypted for the mint to the game, read from Zama's executor log. */
  minted: bigint;
  /** cUSDT minted to the game, as a count of confidential transfers from zero to the game. */
  mints: number;
};

export type Start = { tx: Hex; block: bigint; logIndex: number; huntId: bigint; player: Address };

export type BankHistory = { deposits: Deposit[]; starts: Start[]; finished: number };

export async function bankHistory(chain: Chain): Promise<BankHistory> {
  const { scope } = chain;
  const head = await chain.head();
  type Log = { transactionHash: Hex; blockNumber: bigint; logIndex: number; args: Record<string, unknown> };
  const logs = (event: string) =>
    chain.publicClient.getLogs({ address: scope.game, event: parseAbiItem(event) as never, fromBlock: scope.gameBlock, toBlock: head }) as unknown as Promise<Log[]>;
  const [funded, started, finished] = await Promise.all([
    logs("event Funded(address indexed funder, uint256 amount)"),
    logs("event HuntStarted(uint256 indexed huntId, address indexed player)"),
    logs("event HuntFinished(uint256 indexed huntId, address indexed player, bool payoutDeferred)"),
  ]);
  const deposits: Deposit[] = [];
  for (const log of funded) {
    const receipt = await chain.publicClient.getTransactionReceipt({ hash: log.transactionHash });
    let wrapped = 0n;
    let minted = 0n;
    let mints = 0;
    for (const entry of receipt.logs) {
      if (isAddressEqual(entry.address, scope.usdt)) {
        try {
          const decoded = decodeEventLog({ abi: transferAbi, data: entry.data, topics: entry.topics });
          const args = decoded.args as { from: Address; to: Address; value: bigint };
          if (isAddressEqual(args.from, scope.game) && isAddressEqual(args.to, scope.cusdt)) wrapped += args.value;
        } catch {
          continue;
        }
      } else if (isAddressEqual(entry.address, scope.cusdt)) {
        try {
          const decoded = decodeEventLog({ abi: cusdtAbi, data: entry.data, topics: entry.topics });
          const args = decoded.args as { from: Address; to: Address };
          if (decoded.eventName === "ConfidentialTransfer" && BigInt(args.from) === 0n && isAddressEqual(args.to, scope.game)) mints++;
        } catch {
          continue;
        }
      } else if (isAddressEqual(entry.address, scope.hosts.executor) && entry.topics[0]?.toLowerCase() === TRIVIAL_ENCRYPT) {
        const caller = `0x${(entry.topics[1] ?? "").slice(-40)}`;
        if (caller.toLowerCase() === scope.cusdt.toLowerCase()) minted += BigInt(`0x${entry.data.slice(2, 66)}`);
      }
    }
    deposits.push({
      tx: log.transactionHash,
      block: log.blockNumber,
      logIndex: log.logIndex,
      funder: log.args.funder as Address,
      amount: log.args.amount as bigint,
      wrapped,
      minted,
      mints,
    });
  }
  const starts = started.map((log) => ({
    tx: log.transactionHash,
    block: log.blockNumber,
    logIndex: log.logIndex,
    huntId: log.args.huntId as bigint,
    player: log.args.player as Address,
  }));
  return { deposits, starts, finished: finished.length };
}
