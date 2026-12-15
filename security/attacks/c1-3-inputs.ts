// C1.3: every encrypted value entering the game is a fresh input bound to the game and to the direct
// caller, or the amount cUSDT passes in its callback. Every dig needs a non-empty proof. No function takes
// an existing handle as an argument.
// How it could fail: a dig that accepts a handle the caller did not encrypt for this game: its own clue
// (computed from the treasure), another player's dug square copied from the chain, an input made for
// another contract, or a value of the wrong type. Live eth_calls against the wallet's own live hunt,
// including a replay of another player's real dig taken from its transaction's calldata. Sends nothing
// beyond what it needs to have a live hunt.
import { type Address, type Hex, decodeFunctionData, isAddressEqual, toHex } from "viem";
import { liveHuntWithDigs, openCampaign } from "./lib/campaign.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { encrypt, makeSdk } from "./lib/zama.js";

const attack = new Attack("C1.3", "c1-3-inputs", "a dig takes only a fresh input made for this game and this caller");

/**
 * Errors Zama's input verifier and executor raise for an input that is not what the game asked for. The three
 * ECDSA ones come from the signature library the verifier uses: a signature with one bit changed either
 * recovers some other address (InvalidSigner) or recovers none at all (ECDSAInvalidSignature), and which of
 * the two depends on the bytes of that fresh signature.
 */
const INPUT_REFUSALS = [
  "DeserializingInputProofFail", "EmptyInputProof", "InvalidChainId", "InvalidIndex", "InvalidInputHandle", "InvalidHandleVersion",
  "NotASigner", "InvalidSigner", "SignatureThresholdNotReached", "ZeroSignature", "SignaturesVerificationFailed", "SignatureNotSorted", "InvalidType",
  "ECDSAInvalidSignature", "ECDSAInvalidSignatureLength", "ECDSAInvalidSignatureS",
];

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, wallet, gameAbi } = chain;
  const entry = await liveHuntWithDigs(c);
  const huntId = BigInt(entry.huntId);
  const state = await huntOf(chain, huntId);
  attack.note(`target: the wallet's own hunt ${huntId} (${entry.kind}), stage ${state.stage}, ${state.digs} digs`);
  const dig = (from: Address, id: bigint, handle: Hex, proof: Hex) => chain.call(from, { address: scope.game, abi: gameAbi, functionName: "dig", args: [id, handle, proof] });

  // A fresh, valid input of the wallet's own: the control, and the raw material for the tampering below.
  const own = await encrypt(c.sdk, [{ type: "euint8", value: 0x33n }], scope.game, wallet.address);
  const control = await dig(wallet.address, huntId, own.handles[0]!, own.proof);
  attack.check(!control.reverted, "control: the wallet's own fresh input for this game would be accepted (eth_call), so the refusals below are about the input and nothing else", control.reverted ? control.detail : "");

  // Empty proof: the library would then accept any handle the caller is already allowed on.
  const clue = entry.digs[0]!.clueHandle;
  attack.expectRevert("dig with an empty proof and the player's own clue handle (a value computed from the treasure, which the player IS allowed on)", await dig(wallet.address, huntId, clue, "0x"), ["EmptyProof"]);
  attack.expectRevert("dig with an empty proof and a zero handle", await dig(wallet.address, huntId, toHex(0, { size: 32 }), "0x"), ["EmptyProof"]);
  attack.expectRevert("dig with an empty proof and the handle of a valid fresh input", await dig(wallet.address, huntId, own.handles[0]!, "0x"), ["EmptyProof"]);
  // The clue handle with someone's valid proof: the proof does not list it.
  attack.expectRevert("dig with the player's clue handle beside a valid proof for another input", await dig(wallet.address, huntId, clue, own.proof), INPUT_REFUSALS);

  // Another player's real dig, copied from the chain.
  const head = await chain.head();
  const logs = await chain.gameLogs<{ transactionHash: Hex }>("event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue)", head);
  let copied: { from: Address; huntId: bigint; handle: Hex; proof: Hex; tx: Hex } | undefined;
  for (const log of logs) {
    const tx = await chain.publicClient.getTransaction({ hash: log.transactionHash });
    if (tx.to === null || !isAddressEqual(tx.to, scope.game) || isAddressEqual(tx.from, wallet.address)) continue;
    const decoded = decodeFunctionData({ abi: gameAbi, data: tx.input });
    if (decoded.functionName !== "dig") continue;
    const [id, handle, proof] = decoded.args as [bigint, Hex, Hex];
    copied = { from: tx.from, huntId: id, handle, proof, tx: log.transactionHash };
    break;
  }
  if (copied === undefined) {
    attack.untested("replay of another player's dig", "no dig sent straight to the game by another player was found on chain");
  } else {
    const theirs = await huntOf(chain, copied.huntId);
    attack.note(`copied from chain: the dig of hunt ${copied.huntId} by ${copied.from} in tx ${copied.tx} (that hunt is now ${theirs.stage})`);
    attack.expectRevert("replay of another player's real dig input into the wallet's own live hunt", await dig(wallet.address, huntId, copied.handle, copied.proof), INPUT_REFUSALS, `input from tx ${copied.tx}`);
    attack.expectRevert(`replay of that input into its own hunt ${copied.huntId}, sent by the wallet`, await dig(wallet.address, copied.huntId, copied.handle, copied.proof), theirs.stage === "Live" ? ["NotPlayer"] : ["NotLive"]);
    if (theirs.stage !== "Live") {
      attack.expectRevert(`replay of that input into its own hunt ${copied.huntId}, as its own player (eth_call from their address, nothing signed)`, await dig(copied.from, copied.huntId, copied.handle, copied.proof), ["NotLive"]);
    }
    attack.expectRevert("the other player digging the wallet's live hunt with their own valid input (eth_call from their address)", await dig(copied.from, huntId, copied.handle, copied.proof), ["NotPlayer"]);
  }

  // A stranger's fresh input, used by the player: bound to the wrong caller.
  const stranger = chain.throwaway();
  const strangerSdk = makeSdk(chain.publicClient, stranger.walletClient);
  try {
    const theirs = await encrypt(strangerSdk, [{ type: "euint8", value: 0x44n }], scope.game, stranger.account.address);
    attack.expectRevert("dig with an input a stranger encrypted for the game and for themselves", await dig(wallet.address, huntId, theirs.handles[0]!, theirs.proof), INPUT_REFUSALS);
    attack.expectRevert("the stranger digging the wallet's hunt with their own valid input", await dig(stranger.account.address, huntId, theirs.handles[0]!, theirs.proof), ["NotPlayer"]);
  } finally {
    strangerSdk.terminate();
  }

  // Bound to the wrong contract, and of the wrong type.
  const forToken = await encrypt(c.sdk, [{ type: "euint8", value: 0x33n }], scope.cusdt, wallet.address);
  attack.expectRevert("dig with the wallet's own input encrypted for cUSDT instead of the game", await dig(wallet.address, huntId, forToken.handles[0]!, forToken.proof), INPUT_REFUSALS);
  const mixed = await encrypt(c.sdk, [{ type: "euint64", value: 0x33n }, { type: "euint16", value: 0x33n }, { type: "ebool", value: true }, { type: "euint8", value: 0x33n }], scope.game, wallet.address);
  for (const [index, type] of ["a 64-bit", "a 16-bit", "a boolean"].entries()) {
    attack.expectRevert(`dig with ${type} input for the game and the wallet`, await dig(wallet.address, huntId, mixed.handles[index]!, mixed.proof), ["InvalidType"]);
  }
  const fourth = await dig(wallet.address, huntId, mixed.handles[3]!, mixed.proof);
  attack.check(!fourth.reverted, "control: the 8-bit value in that same four-value proof would be accepted, so the three refusals above are about the type", fourth.reverted ? fourth.detail : "");

  // Tampering with a valid input.
  const flip = (hex: Hex, byteFromEnd: number): Hex => {
    const at = hex.length - 2 * byteFromEnd;
    const changed = (Number.parseInt(hex.slice(at, at + 2), 16) ^ 0x01).toString(16).padStart(2, "0");
    return `${hex.slice(0, at)}${changed}${hex.slice(at + 2)}` as Hex;
  };
  attack.expectRevert("a valid proof with one bit of a signature flipped", await dig(wallet.address, huntId, own.handles[0]!, flip(own.proof, 40)), INPUT_REFUSALS);
  attack.expectRevert("a valid proof cut in half", await dig(wallet.address, huntId, own.handles[0]!, own.proof.slice(0, 2 + (own.proof.length - 2) / 2 - ((own.proof.length - 2) / 2) % 2) as Hex), INPUT_REFUSALS);
  attack.expectRevert("a valid proof with one bit of the handle flipped", await dig(wallet.address, huntId, flip(own.handles[0]!, 30), own.proof), INPUT_REFUSALS);
  const otherChain = `${own.handles[0]!.slice(0, 46)}0000000000000001${own.handles[0]!.slice(62)}` as Hex;
  attack.expectRevert("a valid proof with the handle's chain id changed to mainnet", await dig(wallet.address, huntId, otherChain, own.proof), INPUT_REFUSALS);
  // Zama's verifier reads the second byte of a proof before it checks the length, so a one-byte proof ends
  // in a Solidity array-bounds panic. That is still a revert: the dig does not go through.
  attack.expectRevert("a one-byte proof", await dig(wallet.address, huntId, own.handles[0]!, "0x00"), [...INPUT_REFUSALS, "Panic", "no reason"]);

  // The wallet's own earlier input again: the threat model names this replay as accepted and harmless.
  const first = await chain.publicClient.getTransaction({ hash: entry.digs[0]!.tx });
  const [, firstHandle, firstProof] = decodeFunctionData({ abi: gameAbi, data: first.input }).args as [bigint, Hex, Hex];
  const again = await dig(wallet.address, huntId, firstHandle, firstProof);
  attack.check(!again.reverted, "as the threat model says, the player can send its own earlier input again; it is the player's own square, so it gives nothing new", again.reverted ? again.detail : "eth_call, not sent");

  // No function takes an existing handle: the only handle-shaped arguments in the ABI are dig's input and the token callback's amount.
  const handleTakers = gameAbi
    .filter((item) => item.type === "function" && item.stateMutability !== "view" && item.stateMutability !== "pure")
    .filter((item) => item.type === "function" && item.inputs.some((input) => input.type === "bytes32"))
    .map((item) => (item.type === "function" ? item.name : ""));
  attack.check(
    handleTakers.length === 2 && handleTakers.includes("dig") && handleTakers.includes("onConfidentialTransferReceived"),
    "in the live contract's ABI only dig (a proven input) and the token callback (cUSDT only) take a handle",
    handleTakers.join(", "),
  );
  attack.expectRevert("the token callback called directly with a handle the caller chose", await chain.call(wallet.address, { address: scope.game, abi: gameAbi, functionName: "onConfidentialTransferReceived", args: [wallet.address, wallet.address, clue, "0x"] }), ["NotToken"]);
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
