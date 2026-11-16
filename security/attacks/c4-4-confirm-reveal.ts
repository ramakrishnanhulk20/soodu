// C4.4: confirmReveal checks the proof against the treasure handle read from storage, stores and emits
// exactly the value it checked, and succeeds once.
// How it could fail: a confirmation that records a square the key holders never signed for this hunt: a
// wrong square beside a genuine proof, a genuine proof borrowed from another hunt, a tampered proof, or a
// second confirmation overwriting the first. Live, on the security wallet's own paid hunt once its reveal
// is requested: the genuine public decryption is fetched through the SDK, every forgery is tried by
// eth_call, then the genuine confirmation is sent and tried again.
import { type Address, type Hex, decodeFunctionData, parseAbiItem } from "viem";
import { ensureConfirmed, ensureHunt, ensureRevealRequested, openCampaign } from "./lib/campaign.js";
import { handlesOf, huntOf, squareName } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { keyHoldersSigned, openPublicly } from "./lib/zama.js";

const attack = new Attack("C4.4", "c4-4-confirm-reveal", "only the square the key holders signed for this hunt can be recorded, once");

/** What Zama's verifier and library answer to a proof that does not fit. */
const BAD_PROOF = [
  "InvalidKMSSignatures", "KMSInvalidSigner", "KMSSignatureThresholdNotReached", "KMSZeroSignature", "KMSSignaturesNotSorted",
  "DeserializingDecryptionProofFail", "DeserializingExtraDataFail", "EmptyDecryptionProof", "InvalidKMSContext", "UnsupportedExtraDataVersion",
  // A flipped bit can make a signature that is not a valid signature at all: the signature library's own refusals.
  "ECDSAInvalidSignature", "ECDSAInvalidSignatureLength", "ECDSAInvalidSignatureS",
  "Panic", "no reason",
];

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const stranger = chain.throwaway().account.address;
  // The forgeries need a hunt whose reveal is requested and not yet confirmed. The paid hunt is used the
  // first time; once it is confirmed, another finished hunt of the wallet takes its place.
  const paid = await ensureRevealRequested(c, await ensureHunt(c, "P5", { digs: 6, finished: true }));
  let entry = paid;
  if ((await huntOf(chain, BigInt(paid.huntId))).stage !== "RevealRequested") {
    for (const other of Object.values(c.journal.hunts)) {
      if (!other.finish) continue;
      const stage = (await huntOf(chain, BigInt(other.huntId))).stage;
      if (stage === "RevealRequested") {
        entry = other;
        break;
      }
    }
    if (entry === paid) {
      for (const other of Object.values(c.journal.hunts)) {
        if (other.finish && (await huntOf(chain, BigInt(other.huntId))).stage === "Finished") {
          entry = await ensureRevealRequested(c, other);
          break;
        }
      }
    }
  }
  const huntId = BigInt(entry.huntId);
  const handles = await handlesOf(chain, huntId);
  const confirm = (id: bigint, square: number, proof: Hex) => chain.call(stranger, { address: scope.game, abi: gameAbi, functionName: "confirmReveal", args: [id, square, proof] });
  let state = await huntOf(chain, huntId);
  attack.note(`target: the wallet's own hunt ${huntId}, stage ${state.stage}`);

  if (state.stage === "RevealRequested") {
    const opened = await openPublicly(c.sdk, "public decrypt of the treasure", [handles.treasure]);
    const square = Number(opened.values[0]);
    const proof = opened.proof;
    const signed = await keyHoldersSigned(chain, [handles.treasure], [BigInt(square)], proof);
    attack.check(signed.ok, `the relayer's answer for the treasure, ${squareName(square)}, carries key-holder signatures Zama's KMSVerifier accepts for exactly this handle and value`, signed.detail);

    for (const wrong of [...new Set([(square + 1) % 256, (square + 255) % 256, square ^ 0x10, 0, 255])].filter((s) => s !== square)) {
      attack.expectRevert(`the genuine proof beside the wrong square 0x${wrong.toString(16).padStart(2, "0")}`, await confirm(huntId, wrong, proof), BAD_PROOF);
    }
    const flip = (hex: Hex, byteFromEnd: number): Hex => {
      const at = hex.length - 2 * byteFromEnd;
      const changed = (Number.parseInt(hex.slice(at, at + 2), 16) ^ 0x01).toString(16).padStart(2, "0");
      return `${hex.slice(0, at)}${changed}${hex.slice(at + 2)}` as Hex;
    };
    attack.expectRevert("the right square with one bit of a signature flipped", await confirm(huntId, square, flip(proof, 70)), BAD_PROOF);
    attack.expectRevert("the right square with the proof cut in half", await confirm(huntId, square, proof.slice(0, 2 + 2 * Math.floor((proof.length - 2) / 4)) as Hex), BAD_PROOF);
    attack.expectRevert("the right square with no proof", await confirm(huntId, square, "0x"), BAD_PROOF);

    // Genuine proofs for other hunts, taken from their confirmation transactions on chain.
    const head = await chain.head();
    const revealedEvent = parseAbiItem("event TreasureRevealed(uint256 indexed huntId, uint8 square)");
    const others = await chain.publicClient.getLogs({ address: scope.game, event: revealedEvent, fromBlock: scope.gameBlock, toBlock: head });
    let borrowedCount = 0;
    for (const log of others.slice(0, 3)) {
      const tx = await chain.publicClient.getTransaction({ hash: log.transactionHash });
      const [otherId, otherSquare, otherProof] = decodeFunctionData({ abi: gameAbi, data: tx.input }).args as [bigint, number, Hex];
      attack.expectRevert(`a genuine proof for hunt ${otherId}'s treasure (square 0x${otherSquare.toString(16)}), sent for hunt ${huntId} with that square`, await confirm(huntId, otherSquare, otherProof), BAD_PROOF, `proof from tx ${log.transactionHash}`);
      attack.expectRevert(`the same borrowed proof, sent for hunt ${huntId} with hunt ${huntId}'s real square`, await confirm(huntId, square, otherProof), BAD_PROOF);
      borrowedCount++;
    }
    if (borrowedCount === 0) attack.untested("a genuine proof borrowed from another hunt", "no other hunt has been confirmed on this game yet");
    // And this hunt's genuine proof pointed at another hunt of the wallet whose reveal is also requested.
    let sibling: typeof entry | undefined;
    for (const other of Object.values(c.journal.hunts)) {
      if (other.huntId !== entry.huntId && other.finish && (await huntOf(chain, BigInt(other.huntId))).stage === "RevealRequested") sibling = other;
    }
    if (sibling === undefined) {
      attack.note("the wallet has no second hunt waiting for its confirmation right now, so this hunt's own proof could not be pointed at a sibling; proofs borrowed from other hunts are tried above");
    } else {
      attack.expectRevert(`this hunt's genuine proof and square, sent for the wallet's other hunt ${sibling.huntId}`, await confirm(BigInt(sibling.huntId), square, proof), BAD_PROOF);
    }

    const genuine = await confirm(huntId, square, proof);
    attack.check(!genuine.reverted, "control: the genuine square and proof would be accepted, from any caller (eth_call by a stranger)", genuine.reverted ? genuine.detail : "");
    await ensureConfirmed(c, entry);
    state = await huntOf(chain, huntId);
    const receipt = await chain.publicClient.getTransactionReceipt({ hash: entry.confirm!.tx });
    const revealed = chain.events(receipt, scope.game, gameAbi, "TreasureRevealed");
    attack.check(
      revealed.length === 1 && Number(revealed[0]!.square) === square && state.clearTreasure === square && state.stage === "Revealed",
      `the confirmation recorded exactly the checked value: emitted ${squareName(Number(revealed[0]?.square))}, stored ${squareName(state.clearTreasure)}`,
      attack.tx("confirmReveal", entry.confirm!.tx),
    );
    attack.expectRevert("the genuine confirmation sent a second time", await confirm(huntId, square, proof), ["NotRevealRequested"]);
    attack.expectRevert("a second confirmation with a different square", await confirm(huntId, (square + 1) % 256, proof), ["NotRevealRequested"]);
    const stillStored = (await huntOf(chain, huntId)).clearTreasure;
    attack.check(stillStored === square, "the stored treasure is unchanged after the second tries", squareName(stillStored));
  } else if (state.stage === "Revealed") {
    attack.note(`hunt ${huntId} was confirmed in an earlier run (treasure ${squareName(state.clearTreasure)}); the forgeries need the stage before that`);
    const tx = entry.confirm ? await chain.publicClient.getTransaction({ hash: entry.confirm.tx }) : undefined;
    if (tx) {
      const [, square, proof] = decodeFunctionData({ abi: gameAbi, data: tx.input }).args as [bigint, number, Hex];
      attack.expectRevert("the genuine confirmation sent a second time", await confirm(huntId, square, proof), ["NotRevealRequested"]);
      attack.expectRevert("a second confirmation with a different square", await confirm(huntId, (square + 1) % 256, proof), ["NotRevealRequested"]);
    }
    attack.untested("forged confirmations before the first one", "this hunt is already confirmed; run on a fresh game or hunt to repeat them");
  }
  void (stranger as Address);
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
