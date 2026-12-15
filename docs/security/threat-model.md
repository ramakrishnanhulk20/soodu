# Threat model

Status: design review, written before any contract code (15 November 2026). Section C is the
definition of done: the build is complete only when every invariant in C is shown to hold by a
test or an attack script. This file changes first whenever the design changes.

How it was made. The system was described in plain functional terms, with security left out. Two
reviews were then written from that description independently, and merged here.

## 0. The system, in plain functional terms

A single-player treasure hunt on Ethereum Sepolia. The player pays an entry fee in cUSDT, a
confidential ERC-7984 token, and gets six shovels on a 16 by 16 island that hides one treasure.
Each dig returns a clue about how far the dig was from the treasure. Finding it earns a prize in
cUSDT, larger the earlier it is found.

Parts:

* `SoloHunt`, the game contract. Not upgradeable. Holds a bank of cUSDT. One record per hunt:
  player, encrypted treasure square, encrypted "paid" flag, digs used (public), encrypted "found"
  flag, encrypted winnings, each dig's encrypted square and clue, stage, block numbers, and after the
  reveal the clear treasure square.
* `Outfitter`, a helper for test tokens. It mints Zama's mock USDT, wraps it into cUSDT for the
  caller, and can add to the game's bank the same way. Fixed amounts per call.
* cUSDT and its underlying mock USDT, both Zama's. The wrapper is an upgradeable proxy owned by
  Zama's governance.
* The Zama Protocol host contracts on Sepolia (access list, executor, input verifier, key
  management verifier, compute limit) and Zama's off-chain services (coprocessors, gateway, key
  management network, relayer).
* A web app. It reads Sepolia through an RPC provider and talks to Zama's relayer through the Zama
  SDK in the browser.
* Accounts and wallets through Privy. A visitor starts as a guest (an embedded wallet in the
  browser, no login, kept on that device for 30 days) or logs in with Google or email, which keeps
  the same wallet. Confirmation windows are off. A player may instead connect their own wallet.
* Gas through Privy's sponsorship: Privy upgrades the embedded wallet in place with EIP-7702 and
  sends the player's calls through its bundler and paymaster. The wallet address does not change.
* A fallback server route, used only if Privy's sponsorship does not work with Zama: it sends a
  small amount of test ETH to a new Privy wallet.
* A scheduled job that plays one full hunt on Sepolia every day and reports failures.

Flows:

1. Outfit. The player calls `Outfitter.outfit()` and receives a fixed amount of cUSDT.
2. Start. The player calls `cUSDT.confidentialTransferAndCall(game, encryptedFee, proof, "")`. The
   token moves the fee and calls `SoloHunt.onConfidentialTransferReceived(operator, from,
   amount, data)`. The game draws the treasure with `FHE.randEuint8()`, sets
   `paid = (amount == ENTRY_FEE)` under encryption, creates the hunt for `from`, and returns `paid`.
   If `paid` is false the token refunds. A player may have one live hunt at a time.
3. Dig. The player calls `SoloHunt.dig(huntId, encryptedSquare, proof)` while the hunt is live,
   before its dig deadline, with fewer than six digs used. The game computes a clue level from the
   distance and allows only the player to open it. On the first hit of a paid hunt, the winnings
   become the prize for that dig number. An unpaid hunt gets a constant clue.
4. Open. The player's browser opens the clue through the relayer with one signed permit.
5. Finish. The player calls `finish(huntId)`; after the dig deadline anyone may. The game marks the
   hunt finished, then sends the encrypted winnings to the player, on every hunt, zero or not.
6. Reveal. A fixed number of blocks after the finish, anyone calls `requestReveal(huntId)`, which
   makes the treasure publicly decryptable. Anyone then fetches the clear square and Zama's signed
   proof and calls `confirmReveal(huntId, square, proof)`, which checks the signatures and records it.
7. Publish (optional). Once the reveal has been requested, the player may make their digs, clues, paid flag and
   winnings publicly decryptable.
8. Fund. Anyone may add to the bank through a public deposit of mock USDT that the game wraps.
9. Pause. The owner can stop new hunts from starting, and return a stray ERC-20 sent by mistake (never cUSDT). Nothing else.
10. "Check my hunt" rebuilds a finished hunt from storage and Zama's signed values in the browser.
    "Try to peek" tries to read live secrets from the live contract and shows each refusal.

Data stores: contract storage; browser storage (Privy session and wallet, the Zama SDK's transport
key pair and permits, a cache of opened clues); server environment (RPC key, Privy app secret, the
optional top-up key and its rate-limit store); the scheduled job's test wallet.

A second mode, a shared island where many players race for one treasure, is reviewed in part two at
the end of this document. That review was written before any of its code.

## A. App-class risk profile

In security terms the system is four things at once.

1. An immutable custodial contract holding pooled funds, run as a state machine. It holds the bank
   and pays it out by fixed rules, with no upgrade path. Its one rescue function returns stray ERC-20 tokens and cannot touch cUSDT.
2. A per-record secret store. Every hunt is a tenant whose secrets must be readable only by the
   right party at the right stage. Zama's access list enforces it; every grant is made by our code,
   and no grant can be taken back.
3. A consumer of outside callbacks and signed off-chain data. cUSDT calls us to start a hunt and
   acts on our answer. `confirmReveal` accepts a value signed by Zama's key network, delivered by
   any caller.
4. A web app that signs silently for its visitors' wallets and spends the operator's resources for
   them. With confirmations off, a script running on our site is a wallet takeover. Most on-chain
   games are not in this class, and it raises the stakes of ordinary web bugs.

Categories that typically bite this kind of system, each tied to the flow where it bites:

* A1. Access control on a record id. `dig`, `finish` and `publish` take a huntId any caller chooses.
  After the deadline a stranger may finish, so the payout always goes to the stored player.
* A2. State machine errors. A never-created hunt that looks live because its stage defaults to zero;
  a transition that runs twice; a timed check against the wrong block; digging after the finish.
* A3. A confused deputy on a token callback. Anything other than cUSDT calling the callback could
  create hunts with an invented amount. Inside a genuine callback, `operator`, `from` and `data`
  are shaped by the caller, and an approved operator could start hunts with someone else's money.
* A4. Accounting that drifts from the real balance. The public deposit counter is compared with an
  encrypted balance whose transfers never revert. If the counter runs ahead, the first sign is an
  honest winner receiving an encrypted zero, with no error anywhere.
* A5. Over-granting access to secrets: the core risk. During a live hunt the treasure and every
  value computed from it (distances, the hit flag, the found flag, the winnings) stay with the
  contract. The one exception is the clue, for the player. A transient grant is as dangerous as a
  permanent one, because the receiver can re-grant inside the same transaction.
* A6. Handle injection. With an empty proof, `fromExternal` accepts any handle the caller is
  already allowed on, and the player is allowed on clues that were computed from the treasure.
* A7. Oracle signature checks. Checking the proof against a caller-supplied handle, storing a
  different value from the one checked, or letting a second confirmation overwrite the first.
* A8. Weak or biased randomness. A byte maps exactly onto 256 squares, so there is no reduction
  bias today. Any change to the grid size would bring bias back.
* A9. Reorganisations. If the treasure is opened and the chain then reorganises to before the
  finish, the hunt is live again and its player knows the answer. The reveal delay is the only
  thing between those events.
* A10. Metadata. Digs used, the finish block and who finished are public. A player who hits usually
  stops digging, so the public trace tends to show that the hunt won and at which dig.
* A11. Encrypted arithmetic wraps silently. An 8-bit distance computed as a plain subtraction wraps
  to 256 minus k. On the money side a mistake shows as a silent zero, not a failed transaction.
* A12. Denial of service. The per-transaction compute limits on an immutable contract (a function
  over the limit is bricked forever); start capacity consumed for free; an encrypted field never
  initialised, so a hunt with zero digs cannot finish; a deny-listed player whose payout reverts.
* A13. Reentrancy. `finish` calls cUSDT, an upgradeable contract we do not control.
* A14. Front-running. Mostly not applicable: digs and fees are encrypted. Racing `requestReveal`,
  `confirmReveal` or a timed-out `finish` changes only who pays the gas. It applies to the shared
  island, which is out of scope.
* A15. Script and content injection. The site renders text it does not control: relayer and RPC
  errors, revert reasons, Google display names. Any script on our origin signs silently for every
  visitor, including an EIP-7702 delegation to attacker code, a takeover that outlives the bug.
* A16. Supply chain and deploys. A dependency or a tampered build on our origin gets the same
  signing power. Preview deployments of a public repo are a known way for secrets to leak.
* A17. Abuse of free resources. Guest accounts are unlimited and each gets sponsored gas. Limits
  keyed on addresses or IPs can be dodged with fresh addresses, rotated IPs or a change of case.
* A18. Secret handling. The Privy app secret reads user records including emails. Keys can leak
  through a public environment variable, an error message, a log line or a job report.
* A19. Trusting client storage. Permits, transport keys, the clue cache and the Privy session can be
  stale or tampered with, and a redeploy reuses hunt numbers in a new contract.
* A20. Spoofed events and mismatched parsers. Any contract can emit our event signatures. If the
  page's square decoding or thresholds differ from the contract's, honest hunts look unfair.
* Not applicable: server-side request forgery (no flow fetches a user-supplied URL); SQL or
  command injection (no SQL, no shell); cross-site request forgery (no cookie-based identity, as
  long as it stays that way); clickjacking is low because signing has no click, but framing is
  still blocked.

## B. Threat model

### Trust boundaries

1. Any address calling the game's public functions.
2. cUSDT calling the callback; trusted only when the caller is the cUSDT address fixed at deploy.
3. Encrypted inputs from the browser; trusted only through the input proof and the caller check.
4. Zama's key network to the game, through an untrusted caller; trusted only through
   `FHE.checkSignatures` over the stored handle.
5. The game calling contracts we do not control: cUSDT, mock USDT, Zama's host contracts.
6. Any address calling the Outfitter.
7. The internet calling our server routes, and our server calling Privy, the RPC and its store.
8. Upstream answers to the browser: RPC reads, relayer replies, Privy's user and wallet data.
9. Browser storage read back into the app.
10. Our origin's JavaScript calling the embedded wallet, with no person in the loop.
11. Privy's paymaster deciding who gets free gas.
12. The build and deploy pipeline: dependencies, the public repo, environment variables, previews.
13. URL parameters (hunt id, addresses) flowing into pages.
14. The scheduled job's inputs reaching a process that holds a wallet key.

### Attacker-controlled inputs

Direct, on-chain: `msg.sender` (any address, any number of fresh ones, including one delegated to
code of the attacker's choice); any huntId, including ones never created; the dig input and proof
(empty, made for another contract or user or chain, wrong type, several handles, a replay of one's
own input); the square and proof passed to `confirmReveal` (including a valid proof for another
hunt); the amount passed to `fund`; the fee sent to cUSDT (zero to the whole balance), the `data`
bytes and the operator on the start call; the timing and ordering of every call, including calls
batched atomically in one user operation and calls placed exactly on a deadline; direct cUSDT
transfers to the game that bypass `fund`.

Indirect, on-chain: every value the game stored earlier and reads back; events, which any contract
can emit with our signatures; cUSDT's behaviour, which Zama can change by upgrade; chain
reorganisations; values signed by Zama but delivered by anyone.

Direct, off-chain: request bodies and headers to our routes; request rate, concurrency and source
addresses; Privy accounts (unlimited guests, display names, emails); URL parameters; the visitor's
own wallet and its chain.

Indirect, off-chain: RPC, relayer and Privy responses and error text; browser storage; every
dependency and any third-party script; the scheduled job's inputs.

### Privileged position and assets

* The bank: every deposit plus every fee kept. Only `finish` and `claimPayout` move it.
* The sole access right to every live treasure, paid flag, found flag, winnings and dig square, and
  the power to grant any of them to anyone, irreversibly.
* The refund decision returned to cUSDT.
* The owner key: pause new hunts and return stray ERC-20 tokens (never cUSDT), nothing else.
* Our web origin: silent signing for every embedded wallet, and read access to each visitor's
  permit, transport key and clue cache.
* Privy's gas sponsorship for our app, the RPC quota, the Privy app secret, the optional top-up key.
* Deploy access to the repo, the host and the domain, and the contract addresses built into the site.

### Attacker goals, highest value first

* G1. Learn a live treasure early to win the first-dig prize, or to show the game is broken. Through
  a bad grant, handle injection, an early or mis-ordered reveal or publish, a reveal followed by a
  reorganisation, or predictable randomness.
* G2. Take more than a fair prize from the bank, or make an honest winner receive zero. Through a
  double finish, a payout to the caller, winnings set twice or on an unpaid hunt, a forged callback,
  or a deposit counter that runs ahead of the real balance.
* G3. Spend the operator's resources: sponsored gas for unlimited guests, the top-up route, the RPC
  key lifted from the page.
* G4. Take over visitors' wallets through our origin: rendered upstream text, a malicious
  dependency, a wildcard allowed origin in Privy, a preview deployment with secrets. One silent
  EIP-7702 delegation makes it permanent.
* G5. Shut the game down or discredit its fairness proof: exhaust start capacity, brick a function
  on a compute limit or an uninitialised value, block a finish with a deny-listed player, or make
  "Check my hunt" call an honest hunt unfair or a spoofed one fair.

## C. Defensive standards: the definition of done

Each line is an outcome the code must uphold, and names how it will be shown.

### C1. The treasure stays sealed

* C1.1 Until a hunt is finished and the reveal delay has passed, no address but the game can open,
  privately or publicly, the treasure or any value computed from it. The exceptions are the clue
  levels, for the hunt's player, and at finish the amount paid to the player, which cUSDT lets its
  receiver open and which the player's clues already told them. Shown by: after start and after each dig, a test asks Zama's
  access list about every handle the hunt touched, for the player, a stranger and cUSDT, and
  whether it is publicly decryptable; and live attempts are refused twice over: by the Zama SDK,
  which reads the access list on chain before it asks the relayer, and by Zama's relayer itself,
  which answers a raw request that skips the SDK with `not_allowed_on_host_acl` (`npm run prove-it`).
* C1.2 Apart from each dig's clue, which goes to the player for good (C1.1), no value derived from
  the treasure is ever lent, even for one transaction, to the player, to a contract the player
  controls, or to any address except cUSDT: the paid flag inside the start callback, the winnings
  inside `finish` and `claimPayout`. Shown by: a player contract that starts and digs in one
  transaction, then tries to grant, compute on and publish the treasure, paid flag and winnings
  (Hardhat, with its own clue as the working control), and one that starts on Sepolia's real ACL
  and executor and tries the same on those three plus the found flag (fork, with its own fee handle
  as the control). Every attempt must fail, while the control works.
  The paid flag belongs to the player. Zama's handles do not record who computed them, and cUSDT
  lets the player keep the amount it moved at start, so a player contract can rebuild
  eq(that amount, 5 cUSDT) in the start transaction, get the very same handle, and make it public or
  lend it. That reveals only the player's own fee status, which they know and could disclose
  through cUSDT anyway. Only third parties are kept out of it, and a stranger asking is refused.
  Two values reach the player by design and carry nothing new: Zama's input check lends each
  player's own dug square back to them for the transaction (they chose it), and at finish cUSDT
  grants the player the amount it paid them, which their clues already told them.
* C1.3 Every encrypted value entering the game is a fresh input bound to the game and to the direct
  caller, or the amount cUSDT passes in its callback. Every dig needs a non-empty proof. No function
  takes an existing handle as an argument except the cUSDT callback, whose caller is checked first. Shown by: an empty proof with a clue handle, a proof for
  another user, another contract and the wrong type, all reverting.
* C1.4 The treasure handle is written once, at start, and never reassigned.
* C1.5 The treasure becomes publicly decryptable only after the finish is final: the reveal delay
  is at least 96 blocks (three epochs, about 19 minutes) and the constructor refuses less. A block
  that opens its epoch is final 64 slots later, one in slot k = 1 to 31 after 96 - k (95 down to
  65), and blocks never outrun slots, so 96 blocks covers every slot. Zama's relayer serves a public value seconds after it is requested (3.4 s in
  the core slice) and does not wait for finality, so the delay must cover it. Shown by:
  `requestReveal` one block early reverts, on time succeeds; the constructor refuses 95.
* C1.6 The treasure is uniform over all 256 squares and fixed before the first dig. The grid stays
  a power of two, so no reduction step is needed.

### C2. One definition of a clue

* C2.1 For all 65,536 pairs of treasure and dig, the encrypted clue equals one written reference:
  distance 0 is a hit (level 5), 1 is level 4, 2 to 3 level 3, 4 to 6 level 2, 7 to 10 level 1,
  11 or more level 0. The browser's square encoder, the contract's decoder and "Check my hunt" all
  use that same reference; the page calls a pure function of the deployed contract instead of
  keeping its own copy. Shown by: an exhaustive test of the plain rule (`SoloHunt.clueOf`, all
  65,536 pairs). The encrypted path is sampled, not exhaustive: 323 pairs on the mock
  (`packages/contracts/test/clue-encrypted.ts`: at least 10 at every distance from 0 to 29, all 4
  that exist at distance 30, and every pair of the four corners and the centre) plus 256 fuzzed pairs
  per Foundry run, through the same library code.
* C2.2 No distance that is used can wrap: each axis distance is selected as the larger value minus
  the smaller. Both differences are computed so every input runs the same operations; the one that
  wraps is always the one the selection discards. Shown by: `test/clue-encrypted.ts` [C2.2], with each
  axis difference 15 in both directions, which also shows that a wrapping version would call two of
  its four pairs a hit.
* C2.3 Every possible encrypted byte is a valid square (column in the low 4 bits, row in the high
  4), so `dig` needs no range check. Shown by: column 3, row 10 encodes to 0xA3 on both sides.

### C3. Money

* C3.1 At every moment the bank's real cUSDT balance is at least the largest prize times the number
  of hunts not yet paid out. The rule that enforces it is stronger: a hunt may start only while
  (hunts ever started + 1) times 100 cUSDT is at most the total ever deposited. Shown by: a
  stateful fuzz test that decrypts the bank's balance after every step.
* C3.2 The deposit total rises only inside `fund`, only by the cUSDT the game itself received from
  wrapping mock USDT pulled from `msg.sender`. The constructor checks that cUSDT's underlying is the
  given mock USDT, that both have 6 decimals and that the wrap rate is 1. Deposits per call are
  capped far below the token's 64-bit ceiling.
* C3.3 A hunt pays out at most once, always to its stored player whoever calls `finish`, and only a
  prize-table value or zero. If the payout transfer reverts (a deny-listed player, a paused token),
  the hunt still closes and the winnings stay claimable by the player later. A caller cannot force
  that deferral by giving the call too little gas: finish hands the token a fixed gas budget
  (`PAYOUT_GAS`, about 2.7 times a real Sepolia transfer) and reverts when less than that is left.
  Checking the gas left after the call is not enough, because an out-of-gas several calls deep
  hands back each level's 1/64 share. Nor by using up Zama's compute meter first, which is shared
  by every call in a transaction (and every transaction in a block, if Zama sets a block cap): a
  payment the meter refuses reverts the finish with PayoutOutOfCompute. Every other failure inside
  the payment defers (the token's own refusal, running out of gas inside the fixed budget). A Zama
  ACL pause or deny of the game refuses earlier, at finish's own grant to cUSDT, so finish reverts
  and the hunt stays live until Zama lifts it; the
  budgets a caller controls, gas and the meter, are closed. Shown by: a second finish, a stranger's finish after the deadline, a mock token
  that reverts on payout, a stranger's finish tried at every gas limit from 30,000 to the estimate
  in steps of 1,000, none of which defers, and a contract that burns compute and then finishes in
  one transaction, on the mock and on Sepolia's real meter, which reverts instead of deferring. The
  meter's depth cap is a second route (a long dependent chain before finish), and it reverts the
  same way (`security/attacks/c3-3-payout.ts`: 3,428 gas limits, 41 compute burns and 243 depth-cap
  shapes on a fork of the live game, 0 deferrals).
* C3.4 Winnings are set at most once, on the first hit, and only on a paid hunt. Shown by: an
  unpaid hunt that hits on dig 1 is paid zero; a paid hunt that hits on dig 2 and digs the same
  square on dig 3 is paid 25 cUSDT.
* C3.5 The token keeps the fee if and only if the hunt is marked paid: the value returned to cUSDT
  is the same handle stored as `paid`. The game spends nothing inside the callback. Shown by:
  starts with 0, 4, 5 and 6 cUSDT and the whole balance, balances checked before and after.
* C3.6 A hunt starts only inside a genuine cUSDT callback: the caller is the cUSDT address fixed at
  deploy, `operator` equals `from`, `from` is neither zero nor the game, `data` is empty, starting
  is not paused, the player has no live hunt, and capacity allows it. Shown by: a direct call to the
  callback, a start through an operator, a second live hunt, all reverting.
* C3.7 The owner cannot touch a started hunt. Pause blocks only new starts; digs, finish, payout,
  reveal and publish all work while paused. There is no withdrawal function. The owner can return a
  plain ERC-20 token sent to the game by mistake, and that function refuses cUSDT by address, so
  the bank cannot move that way even if a Zama upgrade ever gave cUSDT an ERC-20 transfer.
* C3.8 Every function a stranger can call that calls out sets its final state first and cannot be
  re-entered (nonReentrant). Two writes or calls sit outside that pattern, both harmless: finish
  writes payoutPending after a failed payment, still behind the guard, and the owner-only
  rescueERC20 calls the stray token with no guard and holds no game state.
* C3.9 No contract uses `tx.origin` or treats "has code" as "is a contract": with Privy's sponsored
  gas every player's address has code and `tx.origin` is the bundler.

### C4. The state machine

* C4.1 The zero stage means "does not exist". Every function given a huntId never created reverts.
* C4.2 One table defines every allowed transition; everything else reverts.

| From | To | Who may call | When |
| --- | --- | --- | --- |
| live | finished | the player | any time |
| live | finished | anyone | from the dig deadline |
| finished | reveal requested | anyone | from finish plus the reveal delay |
| reveal requested | revealed | anyone | with a valid proof |

  `dig` changes no stage: only while live, before the dig deadline (start plus a fixed number of
  blocks), with fewer than six digs. `publish` changes no stage: only the player, once the reveal has been requested.
  Shown by: one test per cell.
* C4.3 Every encrypted field of a hunt is initialised at start and kept on the contract's access
  list, so finish, reveal and publish work on a hunt with zero digs.
* C4.4 `confirmReveal` checks the proof against the treasure handle read from storage, stores and
  emits exactly the value it checked, and succeeds once.
* C4.5 The reveal makes only the treasure public. The squares, clues, paid flag and winnings stay
  sealed until the player publishes, and found is never published. Shown by: the fork transition
  test and prove-reveal, which open nothing but the treasure before publish.
* C4.6 Every sealed value has at least one input only the game may use. The values without one
  are named, with who can reach them: the paid flag (the player, C1.2) and the pre-dig found and
  winnings constants (anyone, C9.4). Any new mode, the shared island included, is checked against
  this before it ships.

### C5. Liveness under fixed limits

* C5.1 Every function's worst-case encrypted compute (total and longest dependent chain), including
  cUSDT's own work in start and finish, is measured and under half of each limit (20,000,000 and
  5,000,000). The contract can never change, and a cUSDT upgrade could raise cUSDT's share.
* C5.2 No unbounded loop. `publish` covers at most six digs.
* C5.3 When capacity runs out, start reverts with a named error. The site shows remaining capacity
  and offers a one-click top-up of the bank. The daily job also tops it up. Spent capacity can
  always be replaced, short of a cUSDT-wide supply fill (a named non-goal): nothing caps the
  lifetime number of hunts or deposits, because every start,
  paid or not, uses up one largest prize of cover for good. Shown by: a game set to 100,000 hunts
  and 10,000,000 cUSDT of deposits refuses a start, takes a stranger's top-up, and starts again.
* C5.4 The site's heaviest single send stays well under the per-transaction compute limit (one dig,
  about 1.6M of 20M). The meter is shared by everything in the transaction, so if a bundler packs
  another app's heavy call ahead of ours, our dig or finish reverts rather than misbehaving (C3.3),
  and the site sends it again on its own.

### C6. The public shape of a transaction does not depend on any secret

* C6.1 For a given function and stage, whether it succeeds, which events it emits with which clear
  fields, which storage it writes, which calls it makes and how much gas it uses are the same for
  every treasure, dig, clue, paid flag and winnings. Shown by: a differential test that runs the
  same sequence against different secrets (hit and miss, paid and unpaid) and compares status,
  logs with handles masked, written storage slots and compute units. Gas is measured live: over 81
  starts, digs and finishes on Sepolia, gas was identical to the unit for every secret, except that
  the first metered encrypted transaction of a block pays 4 gas more for Zama's per-block counter.
  That step follows the block, with hits and misses on both sides (`security/attacks/c6-1-shape.ts`).
  On the chain Zama's executor computes only handles, never values, which is why. The mock's
  cleartext executor does vary by a few dozen gas, so the differential test leaves gas out.
* C6.2 So that a hunt's trace does not show whether it won, the site plays out every unused shovel
  before finishing, for every hunt that stops early, won or lost, so every hunt played on the site
  is six digs and a finish. Each padding dig is its own send, at the pace of played digs, and
  re-digs a square already dug, so it never changes the winnings. The site offers "stop" only after
  the first dig, so there is always a dug square to repeat. Finish always goes alone. A
  padding dig is an ordinary dig transaction, identical in shape (C6.1), and batching padding digs
  would mark where the player stopped. Each padding dig is encrypted afresh: the game accepts a
  replayed input of the player's own, but it would store the same handle twice, which marks the
  dig as padding. Outfit calls are public too, so the site tops a player up on a fixed rule, never
  only when a balance runs low. This covers players who use the site; someone scripting the
  contract directly can still stop early and reveal their own result.

### C7. The operator's resources

* C7.1 On Sepolia, Privy's sponsored gas is charged zero credits, so spend is not a risk on this
  network; Privy's own rate limits apply. A mainnet version would route sponsored calls through
  our server with an allow-list of target contracts and per-user caps. That is a named non-goal.
* C7.2 The fallback top-up route, if used, pays only the embedded wallet of a Privy-authenticated
  user (found through Privy's server-side token check, never read from the request body), only a
  wallet with nonce zero, once per user, at a fixed gas limit, under a global daily budget held in
  an atomic counter increased before sending. Any dependency error or timeout means no payment.
  Shown by: 100 parallel requests, the same address in different case, the store offline.
* C7.3 The browser's RPC key is treated as public: it is a free key with a hard cap, never a paid
  key without one. Server-only secrets never appear in a client bundle, a response, a log line or a
  job report. Shown by: a grep of the built pages and payloads, and an error path that returns a
  fixed message.
* C7.4 Secrets exist only in the production environment. Preview and pull-request builds get none.
* C7.5 The one scheduled job is a daily read-only check of the live game, run from the repository
  (`.github/workflows/watch.yml`, `npm run watch:live`). It holds no key, sends no transaction and
  never asks the relayer. A job that plays a hunt, if one is ever added, runs only on an authenticated
  trigger and holds testnet funds only.

### C8. The web origin as a signing authority

* C8.1 No text from outside our code is rendered as markup or run: relayer and RPC errors, revert
  reasons, Privy profiles, URLs. On every screen that loads the wallet (the game, the check page and the
  peek page) a strict content security policy backs this up: no inline script without a nonce, no
  third-party script origins except Privy's and Cloudflare's challenge, and `frame-ancestors 'none'`.
  The landing page and the docs load no wallet; they are sent `X-Frame-Options: DENY` like every other
  page, so no page of the site can be framed. Shown by: an injection payload in a display name and in a stubbed
  relayer error renders as plain text.
* C8.2 All signing goes through one module that signs only two kinds of thing: transactions on chain
  11155111 to the game, the Outfitter or cUSDT at addresses fixed at build time, one per explicit
  player action; and decryption permits naming only the game, plus cUSDT for a balance, valid for at
  most one day. The app never asks for an EIP-7702 authorization or a cUSDT operator grant itself.
  Shown by: a test that the module refuses everything else.
* C8.3 Privy's allowed origins and redirect URLs are exact production origins, with no wildcards.
* C8.4 Every write is refused when the wallet's chain is not Sepolia.
* C8.5 Dependencies are pinned by a lockfile, each has a stated reason to be there, and `npm audit`
  shows nothing critical. In the site's package it lists 17 high entries, and all 17 are one package
  and the packages that depend on it:
  * Still standing: decode-uri-component 0.2.2 (high, GHSA-qr28-fpjm-wq7f), which query-string 7.1.3
    loads inside WalletConnect's utils under wagmi's connectors, all pulled in by Privy. It cannot be
    patched today: the only fixed release, 0.5.1, is ESM-only, and query-string 7.1.3 loads it with
    require() and calls it as a function, so forcing it would break that package. Soodu never reaches
    it: the site offers no WalletConnect or external-wallet login, and the code is in none of the
    built client or server chunks.
* C8.6 Opened values are kept per chain, contract, player, hunt and handle, used only while the
  handle matches the one on chain, and dropped when the account or chain changes.
* C8.7 The app never treats a sponsored send as successful because its transaction succeeded: the
  bundle's receipt says success even when the player's call inside it reverted. Success is the
  game's own event for that player, or the user operation's own success flag. The same holds for the
  Zama SDK, which reports a mined revert as success. Shown by: a sponsored call that reverts inside
  the bundle is shown to the player as failed.

### C9. Honest verification

* C9.1 "Check my hunt" marks a value verified only when it comes from contract storage written
  after `checkSignatures`, or from a public decryption whose proof the page checks against the
  chain's own verifier. Cached or unchecked values are labelled unverified. A missing proof means
  unverified, never fair.
* C9.2 Events are read only from our contract on chain 11155111 and checked against storage.
* C9.3 The unpaid constant clue lies outside 0 to 5, and `publish` includes the paid flag and the
  winnings, so the page can prove an unpaid or a payout instead of inferring it.
* C9.4 "Try to peek" shows what it attempted and the refusal. If an attempt on a live hunt ever
  succeeds, the page shows a security failure, and the daily check (C7.5) fails if any sealed value of
  the newest 40 hunts is marked publicly decryptable on the access list, except on the paid
  flag, which the player may have made public themselves (C1.2). Until a hunt's first
  dig, its found flag and winnings are plain encryptions of false and zero. Their handles depend
  only on the value, the type, the chain and the block, so another contract that encrypts the same
  constant in the same block shares them and may make them public. They are public constants, not
  secrets, and "Try to peek" treats them as such until the first dig replaces them.

### C10. Outfitter

* C10.1 The Outfitter holds no tokens after any call, reaches only the two token addresses and the
  game fixed at deploy, and gives a fixed amount per call. Shown by: balance checks and a fork test against Zama's
  live tokens.

### The five general standards, as applied here

1. Primitives over lists. Each check and what it does not cover:
   * `msg.sender == cUSDT`, fixed at deploy: covers forged callbacks; not a malicious cUSDT upgrade.
   * `FHE.fromExternal` with a required non-empty proof: covers binding to the game, the caller and
     the type; not a replay of the player's own input, which is harmless here.
   * `FHE.checkSignatures` over the stored handle: covers "Zama's key network signed this value";
     the handle always comes from storage, never the caller.
   * Zama's access list, deny by default: every grant is explicit and listed per stage (C1.1).
   * One transition table (C4.2), not checks scattered through functions.
   * OpenZeppelin's reentrancy guard, two-step ownership, pausing and safe ERC-20 calls.
   * viem's `getAddress` as the only address parser; Privy's server token check as the only identity
     check; one atomic counter for budgets; the platform's own client IP, never a header the
     client sets.
   * React's text rendering plus the content security policy; `server-only` modules and no public
     prefix on secret variable names.
2. Normalize before you compare. The square encoding, the clue thresholds and the money units
   (fee 5,000,000 base units, prizes 100,000,000 down to 1,000,000) each have one definition used on
   both sides. `confirmReveal` stores the same variable it checked. The callback returns the same
   handle it stores as `paid`. Hunt identity is (chain, contract, huntId) everywhere. Addresses used
   as keys go through `getAddress` then lower case. Deadlines in the app use block numbers with the
   contract's exact comparison.
3. Validate outputs like inputs. Every access grant is reviewed as if it were an input check. The
   value returned to cUSDT decides a refund. The payout handle holds only a table value or zero.
   Events are emitted after the state change; `HuntStarted` means started, not paid, and the site
   says "hunts started". Responses, logs and job reports carry fixed messages, never keys or URLs
   with keys. Browser storage is versioned and checked against the chain.
4. Fail closed. Every clear check reverts. Encrypted conditions cannot revert, so the encrypted side
   selects the safe value: an unpaid hunt gets the constant clue and zero winnings. Server routes
   cap request size, time out every dependency, and send nothing on any error. The browser times
   out relayer and RPC calls, signs nothing on the wrong chain, and shows "unverified" for anything
   unproven.
5. Name the non-goals. Below.

### Non-goals: what this design does not defend against

* Zama's protocol itself: the key network (13 holders, two thirds needed to decrypt), the
  coprocessors (a majority must be honest; slashing is not implemented yet), the relayer's
  availability, and the randomness generator's correctness. Any single protocol operator can pause
  decryption and input checks. We rely on the protocol as given.
* Zama's control of the token: pause, deny-list, upgrade, and observers who can open every balance
  and transfer amount, prizes included. "Nobody can see your prize" means nobody outside that set.
* Public metadata: who plays, when, how many digs a hunt used, when it finished, whether it was
  published. C6.2 removes the dig count and the timing as tells for players who use the site.
* Test money. Mock USDT mints publicly and the Outfitter is free, so the bank and prizes are play
  money. The capacity rule keeps the bank solvent; it is not an economic defence, and anyone can
  top the bank up. Zero-fee starts cost an attacker only gas and use up cover; the top-up is free
  and has no lifetime cap (C5.3), so this delays players without locking them out. A start needs
  nothing at all: cUSDT accepts a zero handle with no proof, even from an address that never held
  cUSDT (live hunt 4). Burning one hunt of cover costs about 4.35M gas, and refilling 1,000 costs
  874,334, so at about 20 wei per gas emptying all 10,984 hunts of cover costs about 0.000001
  Sepolia ETH and roughly 240 full blocks, while one free top-up undoes 1,000 of them.
* Filling cUSDT's whole supply. Mock USDT mints publicly, so about 18.4 million mints (about 0.8
  trillion gas, about 0.00002 Sepolia ETH and some 15 hours of full blocks) could take cUSDT to its
  2^64 - 1 cap, including by sending mock USDT straight to the wrapper. From then on every wrap
  reverts, our fund and fundBank included, for every app on cUSDT, not just this one. It is
  permanent, and with the free zero-fee starts above it can leave this unchangeable game on
  BankFull for good.
* A short reorganisation that drops a dig after its clue was opened (clues open seconds after
  mining). The player keeps that knowledge and can re-dig. With test money this is accepted; the
  site waits two confirmations before opening a clue, so honest players do not see a clue vanish.
* A cUSDT upgrade that changes what `confidentialTransfer` returns would make every finish revert
  and leave players on HuntAlreadyLive. So would a cUSDT upgrade or a Zama cap change that pushed
  one payment past the per-transaction compute or depth cap (today it uses 586,032 of 20,000,000):
  every finish would then revert PayoutOutOfCompute, hunts would stay live, and nothing could be
  revealed. Zama's token and protocol upgrades are outside our control (above).
* An allowlist on Zama's compute meter. On 18 November 2026 Zama upgraded HCULimit on Sepolia (block
  12,160,240) to a version that can limit encrypted compute to listed contracts. The list is switched
  off and nobody is on it. Switched on without the game and cUSDT listed, it would make every start
  and dig revert until Zama listed them, and a game that cannot be upgraded has no way to adapt on its
  own. The daily check (C7.5) fails the day that happens. After that upgrade a dig uses 1,657,057
  execution gas, up from 1,648,630, still the same for a hit and a miss.
* Many wallets and bots. One person can play from many addresses and a script can play well. Over
  all 256 treasures a perfect player gets back exactly 94.69% of what it puts in (an exact solver
  over every adaptive strategy), so the house edge is at least 5.3% against any strategy; a greedy
  script gets 91.6%. The edge is published.
* Privy's side: custody of embedded keys, login security, a guest wallet lost after 30 days or a
  cleared browser, shared devices.
* Silent signing. With confirmations off, our site effectively holds custody of every embedded
  wallet it serves. A compromise of the site, its dependencies or its deploy accounts can sign for
  visitors. The defences are C8; the wallets hold test funds only.
* A chain reorganisation deeper than the reveal delay, which needs the network to stop finalizing.
* A lying RPC provider: the page trusts its provider for what it displays; the contract's record is
  still correct for anyone who checks another provider.
* Amounts a player reveals themselves by unwrapping cUSDT.
* Mainnet economics and mainnet gas sponsorship (C7.1).
* The shared-island mode: none of these invariants carry over to it automatically. Part two says
  which ones do, and what it adds.

### Assumptions to verify before relying on this model

1. That `FHE.randEuint8()` cannot be predicted from public data. Zama's engine source generates it
   obliviously from a public seed; that Sepolia runs that code is assumed.
2. Answered 15 Nov: Zama's relayer does not wait for finality before serving a public decryption
   (3.4 s after the request in the core slice). C1.5's delay therefore covers finality itself.
3. Answered 15 Nov: cUSDT's wrapper reverts near its 64-bit supply ceiling. The live token's
   maxTotalSupply is 2^64 - 1, and on a Sepolia fork a wrap past it reverts with
   ERC7984TotalSupplyOverflow. That check, not ours, is what stops the bank overflowing (C5.3).
4. That `msg.sender` at the game is the player's own address when Privy sponsors the call, and that
   the relayer accepts a permit signed by a delegated wallet.
5. Whether the Zama SDK checks the key network's signatures on public decryption replies in the
   browser, or the page must.
6. Whether the embedded wallet would sign an arbitrary EIP-7702 authorization silently if a script
   asked. That decides how serious G4 is.
7. That cUSDT never uses a handle a caller names without checking that caller is allowed on it.
   C1.2's "except cUSDT" rests on it. It holds today (`security/attacks/c1-2-no-lend.ts`: 1,464 calls
   into every cUSDT function with the lent handles gained nothing). A cUSDT upgrade could break it
   silently, so that script re-runs after any cUSDT upgrade.

# Part two: the shared island

Status: written as a design review before any island code (24 November 2026), then kept current as
the code landed. `SharedIsland` was deployed to Sepolia on 25 November 2026 and has not been audited
by anyone outside the team. Section C below is the definition of done for the island, on top of every
line of part one that it says carries over. Each line names the function that upholds it and where it
is shown. "Unit" is `packages/contracts/test/SharedIsland.unit.ts`, "fuzz", "invariant", "shape" and
"fork" are the `Island*.t.sol` files in `packages/contracts-forge/test`, and the scripts are in
`security/attacks` with their output in `security/results`.

It was made the same way as part one: the system described in plain functional terms with security
left out, then reviewed from that description.

## 0. The island, in plain functional terms

A second game on the same rules. One treasure is buried per round, for everybody. A player buys a
book of six shovels for 5 cUSDT and digs for clues that only they can read. Every counted fee goes
into a pot. The first player to dig the treasure square takes the whole pot, and the next round opens
with a new treasure.

Parts:

* `SharedIsland`, a new contract. Not upgradeable. It uses the same clue library as `SoloHunt`
  (`SooduClue`) and the same cUSDT. It holds the pots. `SoloHunt` is not changed and shares no
  storage and no funds with it.
* One record per round: the encrypted treasure, the encrypted pot, an encrypted marker that holds the
  number of the winning book (zero while the treasure is unfound), the stage, the winner, block
  numbers, and after the reveal the clear treasure.
* One value for the whole island, outside any round: the encrypted amount set aside for the next pot.
* One record per book: the player, the round, digs used (public), an encrypted "counted" flag, each
  dig's encrypted square and clue, and the marker as it stood after each dig. A player may hold any
  number of books.
* cUSDT, mock USDT, Zama's host contracts and services, Privy and the web app, as in part one.

Flows:

1. Open. A round opens with `FHE.randEuint8()` as its treasure, a marker of zero, and a pot equal to
   what earlier rounds set aside (zero for the first round). The constructor opens nothing: the
   deploy script calls `openRound()` for the first round. Later rounds open inside the settle of the
   round before, or when anyone calls `openRound()` while none is open.
2. Enter. The player calls `cUSDT.confidentialTransferAndCall(island, encryptedFee, proof, "")`. The
   token moves the fee and calls the island's callback. Under encryption the island sets
   `counted = (amount == ENTRY_FEE) and (marker == 0)`, creates a book of six shovels for `from` in
   the open round, adds 4.5 cUSDT to the pot and 0.5 cUSDT to the next pot when `counted` is true and
   nothing when it is false, makes the new pot publicly decryptable, and returns `counted`. The token
   refunds when it is false: a wrong amount, an empty balance, or a treasure that is already found.
3. Dig. The player calls `dig(bookId, encryptedSquare, proof)` while the book's round is open and the
   book has shovels left. The island computes the clue and whether the dig hit. A book that was not
   counted gets the constant clue. `win = hit and counted and (marker == 0)`. The marker becomes this
   book's number when `win` is true and stays as it was when not. The new marker is stored against
   the dig and made publicly decryptable. Only the player may open the clue.
4. Read. The player's browser opens the clue through the relayer. Anyone can read the pot and the
   marker through the relayer's public decryption.
5. Settle. Anyone calls `settle(bookId, digIndex, winningBook, proof)` with Zama's signed public
   decryption of the marker stored against that dig. When the signatures hold and the value is not
   zero, the round closes, the winner is the player of the book the marker names, the pot goes to
   that player as encrypted cUSDT, and the next round opens unless new rounds are paused. When cUSDT
   refuses the payment the round closes all the same and the pot waits for the winner: anyone can
   send it later with `claimPayout`.
6. Reveal. A fixed number of blocks after the settle, anyone may make that round's treasure public
   and record it against Zama's signatures, as in part one.
7. Publish (optional). Once a round's reveal has been requested, a player may make a book's squares,
   clues and counted flag public.
8. Sponsor. Anyone may add mock USDT to the open round's pot. The island wraps it. The amount is
   public.
9. Pause. The owner can stop new books and new rounds, and return a stray plain ERC-20 (never cUSDT).
   Nothing else.

Public on the island, where the solo hunt keeps it sealed: the pot after every book, whether a book
was counted (the pot moves or it does not), whether the treasure has been found and by which book,
and the finder. Sealed until a round is over: its treasure, every square, every clue.

## A. Risk profile: what the island adds

The island is everything part one says the solo hunt is, plus two things. It keeps a shared secret:
one treasure answers every player's digs for a whole round, so anything one player learns for free is
something every other player paid for. And it is a race with one prize: the order of transactions
decides who wins, and the settle acts on a value that is public before it is final.

* IA1. Leakage between players: the core risk. A rival's clue or square, or any value computed from
  them, reaching another player. On a public chain this is the whole game: the last to arrive reads
  everyone's clues and walks to the treasure. Flow: dig.
* IA2. A free look at the shared treasure. An uncounted book, a refunded entry, a dig that is replayed
  or dropped: any path that returns information about the treasure without a counted fee. Flows:
  enter, dig.
* IA3. Public values computed from the treasure. The marker is published after every dig. It must
  carry "won, and by which book" and nothing else, never a distance. Flow: dig.
* IA4. The wrong winner at settle: paying the caller, taking a marker from another round, checking a
  proof against a handle the caller names, accepting zero. Flow: settle.
* IA5. Starving the settle. If the settle needed the newest marker, any later dig would replace it,
  even one from a free uncounted book, and the pot could be held back for ever. Flows: dig against
  settle.
* IA6. A round that is won and not yet settled. Later players would pay into a pot that already
  belongs to someone else. Flows: enter, sponsor.
* IA7. Pot accounting. The pot is an encrypted sum, and cUSDT transfers never revert for lack of
  funds. A pot that runs ahead of the real balance pays a winner short with no error anywhere. A pot
  shown larger than it is draws players in. Flows: enter, sponsor, settle.
* IA8. Ordering. Two hits in one block, a block proposer that puts its own dig first, a pending dig
  copied by a rival. Flow: dig.
* IA9. Reorganisations, now with a treasure that outlives the transaction. A dropped dig or entry
  leaves its clue with the player while the treasure is still in play. A treasure revealed before the
  settle is final would reopen a round whose answer is public. Flows: dig, settle, reveal.
* IA10. Stuck money. A pot nobody can reach: entries paused with every book used up, a winner on
  cUSDT's deny list, a next round that cannot open. Flows: pause, settle.
* IA11. Scripts and many wallets in a race. A script digs faster than a person and can send several
  digs in one transaction.
* From part one: A1 to A3, A5 to A8, A11 to A13 and A15 to A20 apply as written. A4 changes shape
  (IA7: there is no bank, there is a pot). A9 applies to the settle (IA9). A10 changes: the island
  shows who won, so nothing hides a win. A14, front-running, now applies (IA8).

## B. Threat model: what the island adds

Trust boundaries: the same fourteen. Boundary 4 gains a second value signed by Zama's key network and
delivered by any caller: the marker.

Attacker-controlled inputs, new:

* Any bookId and dig index, including books of closed rounds and books of other players.
* The `winningBook` value and the proof passed to `settle`, including a valid proof for another dig,
  for another round, or for a marker that is zero.
* The amount passed to `sponsor`.
* The timing of entries, digs and settles against one another: an entry placed between a winning dig
  and its settle, digs sent after a win to change the marker's handle, several digs in one
  transaction.
* Uncounted books in any number. They cost only gas.

Assets, new:

* The open round's pot and the amount set aside for the next: every counted fee and every sponsor
  deposit. Only `settle` and `claimPayout` move a pot, and only to its winner.
* The sole right to compute on the round's treasure.
* Every player's clues, which are now worth money to every other player.

Attacker goals, new:

* IG1. Read a rival's clue or square, or the treasure, while the round is open. Through a bad grant,
  handle injection, a marker that says too much, an early reveal, or a publish during the round.
* IG2. Get clues without paying. Through an uncounted book that still returns real clues, a refunded
  entry that keeps working shovels, or a marker that answers "hit" for an uncounted dig.
* IG3. Take a pot one did not win. Through a settle with a forged, replayed or foreign marker, a
  payout to the caller, a second settle or a second payout.
* IG4. Hold a pot hostage or stop the island. Through starving the settle, leaving a won round
  unsettled, or keeping the next round from opening.
* IG5. Show a pot larger than the one paid, or pay less than the one shown.

G3, G4 and G5 of part one apply unchanged.

## C. Island standards: the definition of done

Carried over as written, reading "hunt" as "round" or "book": C1.3, C1.4 (one treasure per round,
written at open), C1.6, C2 whole (the same library), C3.6 without its one-live-hunt and capacity
rules, C3.8, C3.9, C4.1, C4.4, C5.1, C5.2, C5.4, C6.1, C7, C8 (the signing module adds the island's
address, fixed at build time) and C9.1 to C9.3. C1.5 carries over with the delay counted from the
settle (I2.5).

Not applicable: C3.1, C3.2 and C5.3 (the island has no bank and no capacity), and C6.2 (wins are
public, so there is nothing for padding digs to hide).

### I1. Clues stay with the player who paid for them

* I1.1 While a round is open, no address but the island can open, privately or publicly, the
  treasure, any square, or any value computed from them, with four exceptions: each clue, for its
  book's player; the marker; the pot; and the amounts cUSDT works out from an entry's counted flag,
  the refund and the balances after it, which cUSDT grants to the payer and to itself. Those amounts
  carry one bit that comes from the treasure, whether it was already found when the entry landed, and
  the marker and the pot show that bit in public. (At the very first open the amount set aside is the
  same public zero as the pot, one handle; from the first counted fee on it is sealed until it becomes
  a pot.) Upheld by the grants in `_open`, the callback and `dig`. Shown by: unit section 5, which
  asks Zama's access list about every handle the island stores, after the open, two entries, five
  digs, the settle, the reveal and a publish, for two players, a stranger, cUSDT and the island (it
  does not ask about the amounts inside cUSDT, the fourth exception); the fork test
  `test_roundOpensOnTheRealProtocol` on the real access list; and live, `i1-1-sealed.ts` (a rival
  holding a book is refused every other player's clue, square and counted flag, and the treasure) and
  `npm run prove-island` (the same through the SDK and then straight to Zama's relayer).
* I1.2 The marker holds zero or the number of the first counted book whose dig hit. It never encodes
  a distance, a square or a clue. Upheld by `_clueAndMarker`. Shown by: unit section 6, one
  treasure dug at every one of the 256 squares by counted books, with the marker zero after every miss
  at every distance; the invariant suite after every dig of 256 random runs; and live, every marker
  stored on the island so far, read with the key holders' signatures (`i1-1-sealed.ts`).
* I1.3 A book that was not counted learns nothing about the treasure. Every clue it gets is the
  constant 7, and its digs never change the marker, a dig on the treasure square included. Upheld by
  the two uses of `counted` in `_clueAndMarker`. Shown by: unit section 6 (books bought with 0, 4 and
  6 cUSDT dig the treasure square: clue 7, marker 0, then a counted book wins); the fuzz and invariant
  suites; and live, a free book's digs in `i1-1-sealed.ts` and four more after a win in
  `i2-settle.ts`, two of them on the treasure square.
* I1.4 No value derived from the treasure is lent, even for one transaction, to any address except
  cUSDT: the counted flag inside the callback, the pot inside `settle` and `claimPayout`. From a
  round's first dig on, a player cannot rebuild the counted flag, because one of its inputs is the
  marker, which only the island may compute on. Before that first dig the marker is a plain
  encryption of zero. Zama's executor salts every handle with the previous block's hash and the
  timestamp, so a player contract can make that same handle again, and build the counted flag from
  it, only inside the block that opened the round. The flag would say only whether the player's own
  fee was exact, which the pot shows anyway. Shown by: unit section 5, a player contract that buys a book
  and digs after another player's first dig, then makes 27 attempts in the same transaction; and the
  fork test `test_playerContractGetsNothingInsideItsEntryTransaction`, 15 attempts refused by Zama's
  real access list and executor with its own fee handle as the working control. The rebuild inside
  the opening block is described here and not demonstrated: it is something a player can do that
  tells nobody anything, not a defence.
* I1.5 Nothing of a round is published before that round's reveal has been requested. `publish`
  refuses a book whose round is open or still inside the delay. Shown by: unit section 11, and live
  by eth_call in `i1-1-sealed.ts`, `i4-1-transitions.ts` and `npm run prove-island`.

### I2. One winner, and the right one

* I2.1 At most one dig per round can set the marker: the first counted hit, in transaction order.
  Every later hit leaves it as it was. Upheld by `_clueAndMarker`. Shown by: unit section 7; the
  fuzz test, 256 random interleavings of three players; the invariant suite; and live in
  `i2-settle.ts`.
* I2.2 `settle` pays the player of the book the marker names. Never the caller, never a book of
  another round. The handle it checks is read from storage: the marker stored against a dig of a book
  in the open round. The caller supplies only where to look, the value and the proof. A zero value
  reverts. Upheld by `settle`. Shown by: unit section 8; the fuzz and invariant suites, where every
  settle is sent by a stranger and the payment is read from the token's own event; and live, forged
  settles refused by Zama's verifier in `i2-settle.ts` and `npm run prove-island`, which also show a
  stranger's settle with the true proof would pay the finder.
* I2.3 A round settles at most once and its pot is paid at most once. A payout that fails is kept for
  the winner to claim, under the gas and compute rules of C3.3. Shown by: unit section 8 (a blocked
  winner, every gas limit from 30,000 to the estimate in steps of 1,000, a compute burn, a token that
  calls back in); the invariant suite, with blocked winners and the claims that follow; and on a
  fork of Sepolia against Zama's real token, meter and signature check, with the proof of a round won
  on Sepolia replayed, 977 gas limits and 41 compute burns, none of which deferred a payout.
  A live settle needs a transaction gas limit of about 4.74M and uses about 2.6M of it. The key
  holders' signatures are checked and the next round is drawn first, and only then does the contract
  insist on holding the payout's whole fixed budget; what the payout does not use is returned.
  Measured three ways on 6 December 2026: 4,735,000 by replaying round 1's proof against the live
  island's state without sending (to the nearest 1,000); 4,710,000 handed to `settle` in the fork
  test `test_settleGasBoundaryWithARealProof`, to which a transaction adds its base cost and its
  calldata; and round 1's own settle, sent with a wallet's estimate of 4,770,023 and using 2,623,770.
  The site estimates, and never sends a settle with a fixed limit below 5,000,000; the fork test
  fails when the need comes within 100,000 of that. An earlier figure in this place, 4.06M, was too
  low by two things of about 0.32M each: the test replaced the signature check with a stand-in, and
  it settled in the block that opened the round, where the next round's plain zeros are handles that
  already exist and cost nothing new on the access list.
* I2.4 A later dig cannot cancel a winning proof. Every marker of the round that opens to a value
  other than zero settles it, not only the newest. Upheld by the marker stored per dig and read by
  `settle`. Shown by: unit section 8 (a win, then 54 digs from nine free books, then a settle with the
  first proof); and live in `i2-settle.ts`, four free digs after the win, then the settle with the
  first proof.
* I2.5 A round's treasure becomes public only after its settle is final: at least 96 blocks after the
  settle, the constructor refuses less. Shown by: unit sections 1 and 10, and live by
  `npm run prove-island-reveal`, which waits the delay out.

### I3. Money

* I3.1 Conservation. At every moment the island's real cUSDT balance equals the open round's pot,
  plus the amount set aside for the next pot, plus every pot won and not yet paid, plus anything sent
  to it outside the game, which nobody can take. Shown by: the invariant suite, which decrypts all of
  them after every one of 25,600 random calls, pause, blocked winners and the claims that pay them
  later included; unit sections 12
  and 15. On Sepolia nobody outside can open the island's own balance, so the live check is narrower:
  the pot paid is the pot shown (`i2-settle.ts`, `npm run prove-island`).
* I3.2 The token keeps a fee if and only if the book is counted, and the pot and the next pot rise by
  exactly 4.5 and 0.5 cUSDT if and only if the book is counted. One handle is stored as the flag,
  returned to cUSDT and used for both additions. Upheld by the callback. Shown by: unit sections 3
  and 4 (entries with 0, 4, 5 and 6 cUSDT and the whole balance); the fuzz and invariant suites; the
  fork test `test_entryOnTheRealToken`; and live, the balance and the pot read before and after.
* I3.3 An entry that lands after the winning dig and before the settle is refunded in full and does
  not move the pot. Shown by: unit section 9; the fuzz and invariant suites (78 to 91 such fees in
  each of three campaigns of 25,600 calls on 6 December 2026; the count moves from run to run, with
  a fixed seed too, because the mock stack draws each treasure outside the seed); and live, with a
  real fee, in `npm run prove-island` and `i2-settle.ts`.
* I3.4 The pot rises only in the callback and in `sponsor`, which credits only what the island itself
  wrapped from the caller's mock USDT, capped per call. It leaves only whole and only to the
  winner: at settle, or through `claimPayout` when the payment at settle was refused. Shown by: unit
  section 12 on the mock stack, where the amounts are opened; the invariant suite (about 1,300
  deposits and 12 to 14 claims after a refusal in a campaign); and the fork test
  `test_sponsorOnTheRealToken` on Zama's real cUSDT: the mock USDT ends in the wrapper, none stays on
  the island and no allowance is left, cUSDT mints once to the island, the pot moves to a new public
  handle, the largest amount a call may add goes through and one unit more is refused, and the
  sponsored pot is then paid. One deposit has been sent on Sepolia itself: 100 cUSDT into round 5 on
  6 December 2026, from the deployer, in transaction
  `0x68bfc7ae4d8c43a0389e37fd3a61fe9bdf1105322643445caafc6f2d9722a502`. The pot, opened by anyone with
  the key holders' signatures checked on chain, read 5 cUSDT before and 105 after.
* I3.5 The owner cannot move a pot. Pause blocks new books and new rounds only. Digs, settle, payout,
  reveal and publish work while paused. There is no withdrawal function, and cUSDT cannot be rescued.
  Shown by: unit section 13, and live by eth_call as the owner's address in `i3-5-owner.ts`.
* I3.6 There is no bank. The island pays out only sums of what it received, so it has nothing to
  drain and no capacity to use up.

### I4. The state machine

* I4.1 One table defines every allowed transition; everything else reverts.

| From | To | Who may call | When |
| --- | --- | --- | --- |
| none | open | `settle`, or anyone through `openRound()` | no round is open and new rounds are not paused |
| open | won | anyone | with a valid proof that a stored marker of this round is not zero |
| won | reveal requested | anyone | from the settle plus the reveal delay |
| reveal requested | revealed | anyone | with a valid proof |

* I4.2 At most one round is open. Books are created and digs are accepted only in the open round.
* I4.3 Every encrypted field of a round, and a book's counted flag, is initialised when it is created
  and kept on the island's access list. A book's squares, clues and markers stay empty until they are
  dug, and settle and publish reach only the digs a book has made, so settle, reveal and publish work
  whatever the number of digs.

  I4 is shown by: unit sections 2, 6, 8, 10 and 11, one test per cell of the table; the invariant
  suite, which compares every round's stage with its own record after every call; and live by eth_call
  in `i4-1-transitions.ts`.

### I5. Liveness

* I5.1 Anyone can settle a won round, and anyone can open the next round when a settle could not. A
  winner cUSDT refuses to pay still closes the round; the pot waits for them.
* I5.2 The marker is public, so any visitor's page can see "found, not yet settled" with one read and
  offer the settle.
* I5.3 No function loops over players, books or rounds.
* I5.4 Every action's encrypted compute is under half of both per-transaction limits (C5.1): an entry
  uses 2,013,224 of 20,000,000 and a depth of 739,000 of 5,000,000, a dig 1,662,224 and 698,032, a
  settle with its payout and the next round 609,096. Shown by: `npm run measure:island`, which fails
  above half.

### Non-goals: what the island does not defend against

Every non-goal of part one that names Zama, Privy, the token, the web origin or test money applies.
The island adds these.

* Scripts and many wallets. A script digs faster than a person, can send several digs in one
  transaction, and one person can hold many books. Colluding players can pool their clues outside the game. There
  is no bank for a script to drain, and a race lost to a script is still lost.
* Ordering inside a block. When two hits land in one block, the block's proposer decided which came
  first. It could not see which digs were hits.
* A reorganisation that drops a dig or an entry after its clue was read. The player keeps the clue
  and the treasure is still in play. Only a block proposer can cause one. The site waits two
  confirmations before opening a clue.
* A book bought moments before a rival's winning dig. Its fee is in the winner's pot and its unused
  shovels are void. Only entries that land after the winning dig are refunded.
* Pause can freeze a pot. If the owner pauses while every counted book is used up, nobody can enter
  to find the treasure until the owner unpauses. The owner still cannot take the pot.
* Public metadata: who entered and when, digs per book, whether a book was counted, the pot, who won.
* cUSDT sent straight to the island outside the game stays there. A `sponsor` deposit made after the
  winning dig and before the settle goes to that winner.
* The economics. The house takes nothing: nine tenths of each fee goes to the pot and one tenth to
  the next pot. On Sepolia a pot can also be topped up with free test money through `sponsor`.

### Island assumptions, checked in the first live slice (25 November 2026)

1. Holds: Zama's key network signs the public decryption of a 32-bit value as its ABI encoding, and
   the live settle accepted `abi.encode(winningBook)`.
2. Holds: the relayer served a marker made public in the dig's own transaction 2.8 seconds after it
   was mined, and a pot 5.8 seconds after its entry.
3. Holds: a publicly decryptable marker or pot still cannot be computed on, kept or re-granted by a
   contract that is not on its access list (the fork test for I1.4, on Zama's real access list).
