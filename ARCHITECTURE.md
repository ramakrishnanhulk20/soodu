# Soodu architecture

This is the interface the play screen is built against: how a browser talks to the live game on Ethereum
Sepolia. It lists every address, every chain read and write, every encryption and decryption, every event to
wait for, and every error with what the player is told. It is written for the team building the site and for
any outside developer who wants to build their own client. When this file was written, on 17 November 2026,
every address, function, event and error named in it was checked against the ABI files, the deployment record
and the live contracts on Sepolia.

Contents: a. the system, b. addresses and constants, c. sign-in and the wallet, d. each player action,
e. errors, f. limits and timing, g. privacy rules, h. browser setup, i. what the landing page reads.

## a. The system

A player opens the site and signs in through Privy, as a guest or with Google or email, which gives them an
embedded wallet whose key Privy keeps in secure hardware. Every write the site makes is one contract call that
the site encodes itself with viem and hands to Privy's sponsored send. Privy upgrades the wallet in place to a
ZeroDev Kernel smart account with EIP-7702 (the address does not change), wraps the call in an ERC-4337 user
operation, and its bundler submits it to EntryPoint 0.7 on Sepolia and pays the gas, so the player never holds
ETH and every contract sees the player's own address as the caller. The Zama SDK in the browser does the
cryptography and nothing else: it encrypts the entry fee and each dug square into inputs bound to the receiving
contract and the player, signs one decryption permit, and opens clues, the balance, the payout and public values
through Zama's relayer, which asks Zama's key management service (KMS) and refuses anything Zama's access list on
Sepolia does not allow. Three contracts make the game: SoloHunt holds the hunts and the bank, cUSDT (Zama's
confidential USDT, an ERC-7984 token with 6 decimals) carries the fee in and the prize out, and Outfitter mints
free test money. Reads and event logs come straight from a Sepolia RPC.

```mermaid
flowchart LR
  subgraph Browser
    UI["Soodu site"]
    ZSDK["Zama SDK: encrypt, permit, decrypt"]
    PW["Privy embedded wallet"]
  end
  subgraph Sepolia
    EP["EntryPoint 0.7"]
    KER["Player address, EIP-7702 Kernel account"]
    GAME["SoloHunt"]
    OUT["Outfitter"]
    TOKEN["cUSDT, ERC-7984"]
    HOST["Zama host contracts: ACL, FHEVMExecutor, InputVerifier, HCULimit, KMSVerifier"]
  end
  UI --> ZSDK
  UI -->|"encoded call, sponsored"| PW
  PW -->|"user operation"| BUN["Privy bundler"]
  BUN -->|"bundle transaction"| EP
  EP --> KER
  KER -->|"dig, finish, reveal, publish"| GAME
  KER -->|"entry fee by transfer and call"| TOKEN
  KER -->|"outfit, fundBank"| OUT
  TOKEN -->|"start callback"| GAME
  GAME -->|"prize transfer"| TOKEN
  OUT -->|"mint and wrap"| TOKEN
  GAME --> HOST
  TOKEN --> HOST
  ZSDK -->|"input proofs, decryption"| REL["Zama relayer"]
  REL --> KMS["Zama KMS and coprocessors"]
  KMS -.->|"reads the access list"| HOST
  UI -->|"reads, logs, eth_call"| RPC["Sepolia RPC"]
```

### One hunt, message by message

The same hunt as a sequence. Every arrow into SoloHunt or cUSDT is one transaction; the arrows to and from Zama
are the relayer, the coprocessors and the key holders.

```mermaid
sequenceDiagram
  autonumber
  actor P as Player's browser
  participant T as cUSDT
  participant G as SoloHunt
  participant Z as Zama (coprocessors, key holders)
  P->>T: encrypted 5 cUSDT, transfer and call
  T->>G: fee arrived
  G->>Z: draw a random square, encrypted
  Note over G: treasure stored as ciphertext
  loop up to six digs
    P->>G: dig(encrypted square)
    G->>Z: distance and clue, computed on ciphertexts
    G-->>P: only the player may open this clue
    P->>Z: open my clue (signed permit)
    Z-->>P: Warm
  end
  P->>G: finish
  G->>T: pay the encrypted winnings
  Note over G,Z: 96 blocks later
  P->>G: request reveal
  Z-->>P: treasure square and signatures
  P->>G: confirm reveal, signatures checked on chain
```

### The life of a hunt

The stage `huntOf` returns moves only along these arrows. Every other move reverts, and a hunt number that was
never created reverts on every function. The owner can pause new starts and nothing else: digs, finishes, payouts,
reveals and publishing keep working while paused.

```mermaid
stateDiagram-v2
  [*] --> Live: start, fee arrives and the treasure is drawn
  Live --> Live: dig, up to six
  Live --> Finished: finish, by the player or by anyone after the dig window
  Finished --> RevealRequested: requestReveal, by anyone, 96 blocks after the finish
  RevealRequested --> Revealed: confirmReveal, by anyone, with the key holders' signatures
  RevealRequested --> RevealRequested: publish, by the player only
  Revealed --> Revealed: publish, by the player only
  Revealed --> [*]
```

## b. Addresses, network and constants

| Contract | Address on Sepolia | Where the address comes from |
| --- | --- | --- |
| SoloHunt, the game | `0x99c4de5428523De28A268669B50BB8a431D7AD81` | `packages/contracts/deployments/sepolia.json`, deployed in block 12141395, verified on Etherscan |
| Outfitter, free test money | `0xfc1087321B965EBD629771dAB8E69dD59787D96b` | the same file, block 12141397 |
| cUSDT, Zama's confidential USDT (an ERC-7984 wrapper, 6 decimals) | `0x4E7B06D78965594eB5EF5414c357ca21E1554491` | the same file |
| Mock USDT, the plain token cUSDT wraps (public mint) | `0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0` | the same file |
| KMSVerifier, Zama's check of the key holders' signatures | `0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A` | ZamaConfig in `@fhevm/solidity` 0.13.4 and the `sepolia` preset of `@zama-fhe/sdk` 3.7.2, which agree |
| ACL, Zama's access list | `0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D` | the same two sources |
| FHEVMExecutor, Zama's encrypted-math entry point | `0x92C920834Ec8941d2C77D188936E1f7A6f49c127` | ZamaConfig |
| InputVerifier, Zama's check of encrypted inputs | `0xBBC1fFCdc7C316aAAd72E807D9b0272BE8F84DA0` | the `sepolia` preset |
| EntryPoint 0.7, where every sponsored bundle lands | `0x0000000071727De22E5E9d8BAf0edAc6f37da032` | viem's `entryPoint07Address` |

| Network setting | Value |
| --- | --- |
| Chain | Ethereum Sepolia, chain id 11155111, one block about every 12 seconds |
| Zama relayer | `https://relayer.testnet.zama.org`, the preset's `relayerUrl`; open on Sepolia, no API key |
| Zama gateway chain id | 10901, the preset's `gatewayChainId` |
| First block to read game logs from | 12141395, the SoloHunt deploy block |

The ABI files are in `packages/contracts/deployments/abi/`. Rebuild them with `npm run export:abi` in
`packages/contracts`; the script `packages/contracts/scripts/export-abi.ts` copies every entry from the build
artifacts and the installed packages, and refuses to write if two sources of an address disagree. Each file
holds `contractName`, `chainId`, the address, a `source` line saying where every entry came from, and `abi`.

| File | What it holds |
| --- | --- |
| `SoloHunt.json` | The game's whole ABI from its build artifact, without the constructor, with every error it can raise |
| `Outfitter.json` | The Outfitter's whole ABI, without the constructor |
| `cUSDT.json` | The cUSDT calls the site uses: `confidentialBalanceOf`, both forms of `confidentialTransferAndCall` and of `confidentialTransfer`, the `ConfidentialTransfer` event, and every error of OpenZeppelin's ERC-7984 wrapper; also `underlying`, the mock USDT address |
| `KMSVerifier.json` | `verifyDecryptionEIP712KMSSignatures` and every error Zama's KMSVerifier source declares |
| `ZamaHost.json` | The errors Zama's ACL, FHEVMExecutor, InputVerifier and HCULimit can raise inside a game or token call, plus their `addresses`, the `relayerUrl` and the `gatewayChainId` |
| `EntryPoint.json` | The two EntryPoint 0.7 events the site reads: `UserOperationEvent` and `UserOperationRevertReason` |
| `errors.json` | Every custom error of all the files above, once per selector, with `declaredIn` naming the files that carry it. Decode every revert with this one list |

Game constants, as the deployed contracts return them:

| Read | Value | Meaning |
| --- | ---: | --- |
| `SoloHunt.ENTRY_FEE` | 5,000,000 | the entry fee in cUSDT base units: 5 cUSDT |
| `SoloHunt.MAX_PRIZE` | 100,000,000 | the largest prize: 100 cUSDT |
| `SoloHunt.SHOVELS` | 6 | digs per hunt |
| `SoloHunt.UNPAID_CLUE` | 7 | the clue every dig of an unpaid hunt gets, outside 0 to 5 |
| `SoloHunt.digWindow` | 300 | blocks after the start during which the player may dig, about 60 minutes |
| `SoloHunt.revealDelay` | 96 | blocks after the finish before the treasure may be made public, about 19 minutes |
| `SoloHunt.PAYOUT_GAS` | 3,000,000 | gas the finish hands cUSDT for the payment |
| `SoloHunt.prizeForDig(0)` | 100,000,000 | prize for a first hit on the first dig (dig index 0) |
| `SoloHunt.prizeForDig(1)` | 25,000,000 | second dig |
| `SoloHunt.prizeForDig(2)` | 10,000,000 | third dig |
| `SoloHunt.prizeForDig(3)` | 6,000,000 | fourth dig |
| `SoloHunt.prizeForDig(4)` | 3,000,000 | fifth dig |
| `SoloHunt.prizeForDig(5)` | 1,000,000 | sixth dig |
| `Outfitter.OUTFIT_AMOUNT` | 100,000,000 | cUSDT one outfit gives: 100 cUSDT |
| `Outfitter.BANK_AMOUNT` | 100,000,000,000 | cUSDT one bank top-up adds: 100,000 cUSDT, cover for 1,000 hunts |

How values are written:

* Amounts are cUSDT base units with 6 decimals. 5 cUSDT is 5000000. Format with 6 decimals.
* A square is one byte: column in the low 4 bits, row in the high 4 bits, so square = column plus 16 times row,
  each from 0 to 15. Every byte from 0 to 255 is a valid square. Column 3, row 10 is square 163.
* The stage `huntOf` returns is a number: 1 live, 2 finished, 3 reveal requested, 4 revealed. Stage 0 means the
  hunt was never created, and `huntOf` and `handlesOf` revert `UnknownHunt` for it instead of returning.
* The clue is set by the distance between the dug square and the treasure, counted as the column gap plus the
  row gap:

| Distance | Clue |
| --- | --- |
| 0 | 5, a hit |
| 1 | 4 |
| 2 to 3 | 3 |
| 4 to 6 | 2 |
| 7 to 10 | 1 |
| 11 to 30 | 0 |

An unpaid hunt gets clue 7 on every dig, whatever the square.

## c. Sign-in and the wallet

### Signing in

* The site uses Privy's React SDK, `@privy-io/react-auth` 3.51.4, and wraps the app in `PrivyProvider`. Its
  config sets `loginMethods` to Google and email, `embeddedWallets.ethereum.createOnLogin` to
  `"users-without-wallets"`, and `embeddedWallets.showWalletUIs` to false, so no confirmation window opens for
  any signature or send. `supportedChains` and `defaultChain` are Sepolia only.
* A guest starts with `createGuestAccount` from `useGuestAccounts`. A guest wallet lives 30 days on one device
  and browser; clearing the site's data loses it for good. `isGuest` on the Privy user tells a guest apart.
* To keep the wallet, a guest signs in with Google or email through `login` from `usePrivy`; the user and the
  wallet stay the same. Signing in with a Google account or email that already has a Privy account fails with
  "Could not link existing account", and the only way past that is `logout`, which deletes the guest and the
  test money in its wallet. The site never offers that without saying so first.
* Privy's dashboard must have: TEE execution on (sponsored sends require it), gas sponsorship on with Sepolia
  added, "Allow transactions from the client" on under Fee sponsorship (without it only a server holding the app
  secret can sponsor, and the browser's sends fail with "App secret is required for gas sponsored transactions"),
  guest accounts on, Google and email login on, and allowed origins set to the exact production origin, with no
  wildcard.

### The wallet

* The player's wallet is the entry in `useWallets` whose `walletClientType` is `"privy"`. Its address is the
  player everywhere below.
* On its first sponsored send Privy delegates that address with EIP-7702 to a ZeroDev Kernel contract. On
  Privy's test wallet the code reads `0xef0100` followed by the delegate
  `0xd6CEDDe84be40893d153Be9d467CD6aD37875b28`. From then on the player's address has code, so nothing may treat
  "has code" as "is a contract". The address itself never changes.
* `msg.sender` at SoloHunt, cUSDT and Outfitter is the player's own address. Hunt 1 proves it on Sepolia: its
  `HuntStarted.player` is the Privy wallet that sent it. `tx.origin` is Privy's bundler; no contract and no
  screen uses it.
* A player who connects their own wallet instead (MetaMask, say) cannot be sponsored: Privy refuses, and that
  wallet pays its own Sepolia gas. The calls are the same; success is then the transaction receipt's status
  plus the event listed for each action.

### Sending a write

Every write takes the same five steps.

1. Encode the call with viem's `encodeFunctionData` and the ABI file of the target contract.
2. Check before signing: the wallet and the site are on chain 11155111, and the target is SoloHunt, Outfitter or
   cUSDT at the addresses above, fixed when the site is built. Anything else is refused (threat model C8.2 and
   C8.4).
3. Simulate with viem's `simulateContract`, an eth_call from the player's address at the latest block.
   Privy's sponsored send skips its own gas estimate, so a call that would revert is caught here and never
   sent. Decode the revert with `errors.json` and show the message from section e.
4. Send with `sendTransaction` from `useSendTransaction`: the transaction is `{ to, data, chainId: 11155111 }`
   and the options are `sponsor: true` and `uiOptions` with `showWalletUIs: false`. Give no gas limit: Privy's
   own estimate covers every call (section f). One contract call per send, never a batch.
5. Judge the result. The browser call resolves once the bundle transaction is mined, with its hash (Privy's
   client SDKs wait for on-chain confirmation before they return). Read the receipt with viem's
   `getTransactionReceipt` and apply the success rule below.

If the send throws, times out, or resolves with a hash that has no receipt, read the chain again before
anything else: `liveHuntOf`, `huntOf(huntId).digs`, the stage. The action may have landed. Send again only when
the state shows it did not. This is what stops a second start or a seventh dig.

### Judging success

The bundle transaction's receipt says success even when the player's call inside it reverted, so
`receipt.status` proves nothing about the player's call (threat model C8.7). A write succeeded only when both of
these hold in its receipt:

* the event listed for that action in section d is there, emitted by the expected contract address, for this
  player or this hunt; and
* the EntryPoint's `UserOperationEvent` whose `sender` is the player has `success` true.

When `success` is false, the reason is in the `UserOperationRevertReason` event with the same `userOpHash`:
decode its `revertReason` with `errors.json`. A bundle can carry other players' operations, so match on the
player's address and the hunt id, never on a log's position. Decode logs with viem's `decodeEventLog`, keeping
only logs whose address is the expected contract.

### Permits and the Zama SDK

* One `ZamaSDK` per signed-in player, built with `createConfig` from `@zama-fhe/sdk/viem`:
  * `chains`: the `sepolia` preset from `@zama-fhe/sdk/chains`, with `network` set to the site's RPC URL;
  * `relayers`: chain 11155111 mapped to `web()` from `@zama-fhe/sdk/web`;
  * `publicClient`: a viem public client on that RPC;
  * `walletClient`: a viem wallet client over the Privy wallet's EIP-1193 provider, from `getEthereumProvider`;
  * `ethereum`: that same provider, so the SDK clears the player's keys, permits and opened values when the
    account or the chain changes (threat model C8.6);
  * `storage`: the browser default, `indexedDBStorage`;
  * `permitTTL`: 1, so a permit lasts at most one day (C8.2).
* The wallet client is only ever used to sign the permit. The SDK never sends a transaction for the site: its
  sends would go out unsponsored, and it reports a mined revert as success.
* In React: `ZamaProvider` with that config, inside TanStack Query's provider. Every file that imports
  `@zama-fhe/react-sdk` is a client component. The hooks the screens use are `useEncrypt`, `useDecryptValues`,
  `useDecryptPublicValues`, `useHasPermit`, `useGrantPermit` and `useZamaSDK`.
* One permit covers the game and cUSDT: `sdk.permits.grantPermit([SoloHunt, cUSDT])`, run from a button the
  player presses ("Show my clues and balance"), never on page load. `sdk.permits.hasPermit` checks for it
  without any prompt. Gate every private decrypt on it, for example
  `useDecryptValues(inputs, { enabled: hasPermit })`.
* The permit is Privy's default typed-data signature: a plain 65-byte ECDSA signature by the wallet's key.
  Zama's relayer accepts it from a 7702-delegated wallet: hunt 1's first clue opened on the first try, in 3.9
  seconds, with exactly such a permit.
* On sign-out call `sdk.permits.clear`, which removes the transport key pair and every permit for that player.

```ts
const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const fheChain = { ...sepolia, network: rpcUrl } as const satisfies FheChain;
const zamaConfig = createConfig({
  chains: [fheChain],
  relayers: { [fheChain.id]: web() },
  publicClient,
  walletClient,
  ethereum: provider,
  storage: indexedDBStorage,
  permitTTL: 1,
});
```

### Known bundler addresses

Privy rotates the bundler that submits a bundle. These three sent hunt 1's nine bundles to EntryPoint 0.7:
`0xEA7D0CB03009f05d713F8c038e89dd5a5F1C454A`, `0x39eFD3A1A950ff3D6139D17ff438d9EfEdD4D742` and
`0x70d4f60BF0482CFf6E48cA7A31D272a2e375925b`. The list is for reading explorer pages only. No check depends on
it, a new bundler can appear at any time, and none of them is ever a player: count players by
`HuntStarted.player`.

## d. Player actions

`huntId` is a uint256 (a bigint in viem). "The player" is the embedded wallet's address. "Two confirmations"
means the RPC's latest block is at least the receipt's block plus 1. Times come from Sepolia runs on 15 and 16
November 2026: hunt 1, played through Privy's sponsored send from Node (the same Privy wallet API the browser
hook calls); hunt 3, played from a plain wallet; and, for the lower clue, decrypt, request and confirm times,
an earlier probe contract on 15 November. Gas and compute for each action are in section f.

### d1. Get test money

* What it does: mints 100 test cUSDT straight into the player's wallet.
* When: on a fixed rule only, never because a balance looks low (threat model C6.2). Before a start, when the
  number of hunts the player has started on this game is a multiple of 20 (0, 20, 40 and so on), the site sends
  the outfit first. The count is the number of `HuntStarted` logs from SoloHunt with this `player`, read from
  block 12141395 in windows of at most 5,000 blocks. 100 cUSDT pays exactly 20 entry fees, so a player who keeps
  their cUSDT always has the fee, whatever they won, and the top-ups follow the public start count only.
* A "Get 100 test cUSDT" button stays available for a player whose balance is short for some other reason (they
  sent cUSDT elsewhere). Pressing it is the player's own choice.
* Call: `Outfitter.outfit()`, no arguments.
* Wait for: `Outfitted` from the Outfitter with `player` equal to the player. cUSDT also logs a
  `ConfidentialTransfer` from the zero address to the player.
* States: pending "Minting 100 test cUSDT"; success "100 test cUSDT added"; failure from section e.
* Time: 17.7 s from send to mined through Privy.

### d2. Read and open the balance

* Read: `cUSDT.confidentialBalanceOf(account)` returns a 32-byte handle. All zeros means the wallet never held
  cUSDT: show 0 without asking the relayer (`isEncryptedValueZero`).
* Open: `sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: cUSDT }])`; the value is a
  bigint in base units. In React, `useDecryptValues` gated on `useHasPermit`.
* The handle changes with every movement: outfit, start, finish, `claimPayout`. Read it again after each one, at
  the receipt's block or later, since a load-balanced RPC can answer from a node a block behind. The SDK caches
  by handle, so an unchanged handle costs nothing.
* A freshly changed balance gets the same bounded retry as a clue (d5).
* States: before the permit "Balance sealed"; opening "Opening your balance"; opened "N cUSDT".
* Time: 3.9 to 4.6 s per fresh open.

### d3. Start a hunt

* Before sending, read:
  * `SoloHunt.paused()` is false; otherwise show "New hunts are paused" and no start button.
  * `SoloHunt.liveHuntOf(player)` is 0; otherwise resume that hunt (d4).
  * `SoloHunt.capacityLeft()` is above 0; otherwise offer the bank top-up below.
  * The opened balance is at least `ENTRY_FEE`; otherwise offer d1's button. Opening it needs the permit: when
    the player holds none yet, their press on Start grants it first.
  * Run d1 first when its rule says so.
* Encrypt the fee for the token, not the game:
  `sdk.encrypt({ values: [{ type: "euint64", value: 5000000n }], contractAddress: cUSDT, userAddress: player })`.
  It returns `encryptedValues`, holding one handle, and `inputProof`.
* Call: `cUSDT.confidentialTransferAndCall(to, encryptedAmount, inputProof, data)` with `to` the SoloHunt
  address, the handle, the proof, and `data` empty (`"0x"`; anything else reverts `DataNotEmpty`). This is the
  four-argument form. The three-argument form takes an existing handle and the site never uses it.
* What happens on chain: cUSDT moves the fee to the game, logged as a `ConfidentialTransfer` from the player to
  SoloHunt. It then calls `SoloHunt.onConfidentialTransferReceived`, which draws the treasure with Zama's
  encrypted random generator and returns the encrypted paid flag. cUSDT then refunds by that flag, logged as a
  second `ConfidentialTransfer`, from SoloHunt back to the player. The hunt is paid only if exactly 5 cUSDT
  moved. If the balance was short, cUSDT moves 0: the hunt still starts, unpaid, every clue is 7 and it can never
  win, and the player has lost nothing.
* Wait for: exactly one `HuntStarted` from SoloHunt with `player` equal to the player. Its `huntId` is the new
  hunt. `HuntStarted` says nothing about payment.
* Paid or not, at once: after two confirmations the player may open the `amount` of the first
  `ConfidentialTransfer` in the receipt (player to SoloHunt) with `decryptValues` and `contractAddress` cUSDT.
  cUSDT lets both sides of a transfer open its amount. 5000000 means paid.
* Top up the bank: when `capacityLeft` is 0 or a start reverts `BankFull`, a button "Top up the bank (free)"
  sends `Outfitter.fundBank()`. Wait for `BankFunded` with `funder` equal to the player (SoloHunt also logs
  `Funded`). It adds cover for 1,000 hunts. Then start again.
* States: encrypting "Sealing your entry fee"; pending "Starting your hunt"; success "Hunt N started" and the
  board opens; failure from section e.
* Time: encrypting the fee took 12.6 to 13.3 s in a browser (hunts 17 and 18, 17 November), including the first
  download of Zama's keys, 2.8 s; 7.0 to 8.2 s in Node. Send to mined took 4.3 to 15.6 s through Privy.

### d4. Resume a live hunt

* On load and after sign-in, read `SoloHunt.liveHuntOf(player)`. 0 means no live hunt.
* Otherwise read, at one block, `SoloHunt.huntOf(huntId)`, which returns `player`, `stage`, `digs`, `startBlock`,
  `finishBlock`, `payoutPending`, `published` and `clearTreasure`, and `SoloHunt.handlesOf(huntId)`, which
  returns `treasure`, `paid`, `winnings` and the six-long arrays `squares` and `clues` (zero past `digs`).
* Digging is allowed while the latest block is below `startBlock + digWindow`. From that block on anyone may
  finish the hunt. Show the deadline as a countdown in blocks and minutes.
* Clues: open `clues[0]` up to `clues[digs - 1]` with `decryptValues` and `contractAddress` SoloHunt.
* Squares: only the game may open a dug square, the player cannot. So the site keeps each dug square in the
  browser, keyed by chain, game address, player, hunt id and dig index, together with the input handle it sent.
  Zama's input check stores the very handle the browser sent, so `handlesOf(huntId).squares[digIndex]` equals
  it: use a kept square only while the two match (threat model C8.6). On another device the squares of earlier
  digs are unknown; show those clues by dig number, without a position on the board.
* The player's earlier hunts: their ids come from the player's `HuntStarted` logs. Any of them with
  `payoutPending` true gets `claimPayout` (d7).
* Then carry on: fewer than six digs before the deadline, dig (d5); a hit or a stop already made, padding (d6);
  six digs, or past the deadline, finish (d7).

### d5. Dig

* Before sending: `huntOf(huntId)` shows `stage` 1, `digs` below 6, the latest block below
  `startBlock + digWindow`, and `player` equal to the wallet. Keep a margin of 2 blocks: the dig lands in a later
  block than the one just read, so with fewer than 2 blocks of the window left, finish instead.
* Encrypt the square for the game and the player, with a fresh call for every dig, played or padding:
  `sdk.encrypt({ values: [{ type: "euint8", value: BigInt(square) }], contractAddress: SoloHunt, userAddress: player })`.
* Call: `SoloHunt.dig(huntId, square, proof)` with the handle from `encryptedValues` and the `inputProof`, which
  is never empty (`EmptyProof`).
* Wait for: exactly one `Dug` from SoloHunt with this `huntId` and `digIndex` equal to the `digs` read before the
  send. Its `clue` is the clue handle. Keep the square with its input handle (d4).
* Wait two confirmations, then check that `handlesOf(huntId).clues[digIndex]` still equals `Dug.clue`. If it
  does not, a reorganisation dropped the dig: read the hunt again and dig again. This is why an honest player
  never sees a clue vanish (threat model, non-goals).
* Open: `sdk.decryption.decryptValues([{ encryptedValue: clue, contractAddress: SoloHunt }])` gives 0 to 5, or 7
  on an unpaid hunt.
* Bounded retry for a fresh handle: the relayer can refuse a value mined seconds ago, with errors the SDK marks
  final (`NotEntitledError`, `DecryptionFailedError`). Retry every 2 s for up to 120 s on any error except a
  decoded contract revert; then stop, show "Your clue is sealed on chain. Try opening it again." and a button.
  Hunts 1 and 3 never needed a second try.
* Clue 5 is a hit: the player has found the treasure, and every remaining shovel becomes padding (d6).
* States: encrypting "Sealing your square"; pending "Digging"; mined "Waiting for the dig to settle"; opening
  "Reading your clue"; opened, the clue on the board.
* Time: encrypting took 11.6 to 12.0 s in a browser on one thread (3.2 to 4.6 s in Node); send to mined 5.8 to
  15.8 s through Privy; the second confirmation up to one more block, 12 s; opening 3.6 to 3.9 s. About 35 to
  45 s from press to clue in a browser, summed from those measured parts.

### d6. Stop early, and padding

* So that the chain cannot see whether or when a hunt was won, every hunt the site plays is six digs and a finish
  (threat model C6.2).
* "Stop digging" shows only while the hunt is live, 1 to 5 digs are made and no clue so far is a hit. Before the
  first dig there is no stop, so there is always a dug square to repeat.
* After a hit or a stop the site digs every remaining shovel itself. It re-digs the hit square after a hit, or
  the square of the last dig after a stop. Re-digging a dug square never changes the winnings.
* Each padding dig is d5 in full: its own fresh `sdk.encrypt`, its own send with one `dig` call, its own `Dug`,
  two confirmations and an opened clue, and only then the next one. Never two digs in one send, and never a
  reused input: the game would store the same handle twice, which marks the dig as padding.
* If the dig window closes first (`DigWindowClosed`), stop padding and finish.
* Pace: between padding digs the site waits a random 4 to 12 seconds (drawn fresh each time with
  `crypto.getRandomValues`) before encrypting the next one, so padding digs do not arrive at a machine-regular
  rhythm that played digs never have.
* States: "Sealing your hunt: shovel N of 6" for each padding dig.
* Time: as d5, per dig, plus the random wait.

### d7. Finish

* When: after the sixth dig, played or padding, or once the dig window has closed. Always alone: one `finish`
  call in its own send.
* Call: `SoloHunt.finish(huntId)`. Give no gas limit. The finish must have at least 3,057,619 gas left at its
  payment check (`PAYOUT_GAS` plus a 63rd of it plus 10,000), so it needs a limit of about 3.14M, and Privy's
  own estimate set a call gas limit of 4,187,212 for hunt 1.
* Wait for: `HuntFinished` from SoloHunt with this `huntId` and `player` equal to the player.
  `payoutDeferred` false: the prize, encrypted and possibly zero, went to the player in this transaction.
  `payoutDeferred` true: the payment failed (a deny-listed player or a paused cUSDT) and waits.
* A deferred payment: the site sends `SoloHunt.claimPayout(huntId)` for every deferred hunt, won or lost, so a
  claim says nothing about the result. Wait for `PayoutClaimed` with this `huntId`. `NoPayoutPending` means it
  was already paid: done. A cUSDT error leaves it waiting: show "Your payout is waiting on cUSDT" and send it
  again on the player's next visit.
* A finish that reverts `PayoutOutOfGas` or `PayoutOutOfCompute`: send `finish` again, on its own, once,
  automatically. A sponsored send cannot carry a gas limit: Privy's React SDK 3.51.4 passes on only `from`, `to`,
  `chain_id`, `data` and `value`, and the bundler sets the limit from its own estimate. That estimate already
  clears the payment check, because a call short of it reverts (hunt 1: 4,187,212). If the resend fails too, show
  "Closing your hunt did not go through. Try again in a minute." with a button. The hunt is safe meanwhile: once
  the dig window closes anyone may finish it, and the prize still goes to the player. A player on their own
  wallet sends that second resend with an explicit gas limit of 4,200,000.
* States: pending "Closing your hunt"; success, the result (d8).
* Time: 15.4 s from send to mined through Privy.

### d8. See the result

* The player already knows the outcome from their clues. The amount: on a paid hunt whose first clue 5 came on
  dig index k, the prize is `prizeForDig(k)`; otherwise 0.
* Open the payout: in the finish receipt, or the `claimPayout` receipt when it was deferred, take the
  `ConfidentialTransfer` from cUSDT with `from` SoloHunt and `to` the player, and open its `amount` with
  `decryptValues` and `contractAddress` cUSDT, after two confirmations. A paid hunt with no hit opens to 0.
* Then open the balance again (d2).
* States: "You found it: N cUSDT is in your wallet"; "No treasure this time"; on an unpaid hunt "This hunt was
  not paid, so it could not win".
* Time: about 4 s, as a balance open.

### d9. Reveal and publish

* Target block: `finishBlock + revealDelay`. Before it, show a countdown in blocks and minutes; a request sent
  earlier reverts `RevealTooEarly`. Turn the button on when the latest block is at or past the target.
* Request: `SoloHunt.requestReveal(huntId)`; anyone may call. Wait for `RevealRequested` with this `huntId`; its
  `treasure` is the handle anyone may now decrypt. If it reverts `NotFinished`, read `huntOf` again: stage 3 or
  4 means someone already asked, so carry on.
* Public decrypt, no permit needed: `sdk.decryption.decryptPublicValues([treasure])` returns `clearValues`,
  `decryptionProof` and `abiEncodedClearValues`; the treasure is `clearValues[treasure]`, 0 to 255. Use the
  bounded retry from d5.
* Check before using it (threat model C9.1): eth_call
  `KMSVerifier.verifyDecryptionEIP712KMSSignatures(handlesList, decryptedResult, decryptionProof)` with the list
  holding the treasure handle, the treasure encoded by the site itself as one uint256 word with viem's
  `encodeAbiParameters`, and the proof. It must return true. A revert or false means do not send, and show
  "unverified".
* Confirm: `SoloHunt.confirmReveal(huntId, square, proof)` with the treasure and `decryptionProof`; anyone may
  call. Wait for `TreasureRevealed` with this `huntId`; its `square` is the treasure. `huntOf` now shows stage 4
  and `clearTreasure`. `NotRevealRequested` means someone confirmed first: read again and carry on.
* Publish, the player only and optional: `SoloHunt.publish(huntId)`, once the stage is 3 or 4. Wait for
  `HuntPublished`. It makes every dug square and clue, the paid flag and the winnings decryptable by anyone, and
  cannot be undone. `AlreadyPublished` means it is done.
* The site sends the request and the confirm for the player's own hunts when the player opens the reveal.
  Anyone else may send them too.
* Time: the wait is 96 blocks after the finish (93 blocks took 19 minutes 2 seconds). Request 9.6 to 9.8 s,
  public decrypt 3.4 to 4.2 s, confirm 7.4 to 9.7 s and publish 12.1 s, each sent from a plain wallet; through
  Privy expect the 13 to 18 s of the other sponsored sends.

### d10. Verify any revealed hunt in the browser

* Input: a hunt id from the URL, accepted only as a whole number from 1 to `huntCount()`. A URL is input like
  any other (threat model C8).
* Read `huntOf(huntId)` and `handlesOf(huntId)` at one block. Stage 4: the treasure is `clearTreasure`, which
  only a transaction whose own signature check (`FHE.checkSignatures`) passed could store, so it is verified.
  Stage 3: decrypt
  the treasure publicly and check it with KMSVerifier as in d9. Stage 1 or 2: nothing is public yet, so show the
  countdown.
* Not published: only the treasure is public. Show the dig count and "The player has not published this hunt".
* Published: one `decryptPublicValues` call on the handles in this order: `treasure`, the squares of dig 0 up
  to `digs - 1`, the clues in the same order, `paid`, then `winnings`. That is at most 15 values, far under the
  2,048 cleartext bits one call may carry. Then one eth_call to `verifyDecryptionEIP712KMSSignatures` with that
  same handle list, the values encoded by the site as uint256 words in the same order (paid as 1 or 0), and the
  proof. True verifies every value; anything else leaves every value unverified.
* Fairness, on a paid hunt: for every dig, `SoloHunt.clueOf(treasure, square)` on chain must equal the public
  clue. The page keeps no copy of the rule (threat model C2.1). On an unpaid hunt every clue is `UNPAID_CLUE`
  and the winnings are 0. The winnings must equal `prizeForDig(k)` for the first dig k whose square is the
  treasure, or 0 when no dig hit or the hunt was unpaid.
* Events (C9.2): read `Dug` logs only from the SoloHunt address on chain 11155111, filtered by `huntId`, to show
  each dig's transaction and block. Each `Dug.clue` must equal `handlesOf(huntId).clues[digIndex]`. Logs from
  any other address are ignored: any contract can emit an event with the same signature.
* Labels: a value is verified only when it comes from contract storage that only a passing signature check could
  write, or from a KMSVerifier check that returned true. Cached or unchecked values say "unverified". A missing proof means
  unverified, never fair.
* Time: one public decrypt of 14 values took 5.4 s. The KMSVerifier call and each `clueOf` take well under a
  second.

## e. Errors

Decode every revert, from a simulation or from `UserOperationRevertReason`, with `errors.json`. viem's
`decodeErrorResult` also knows Solidity's built-in `Error(string)` and `Panic(uint256)`. Show only the fixed
messages below, never the raw text of a revert, an RPC reply or the relayer (threat model C8.1). Some errors
are declared in more than one place, and `declaredIn` in `errors.json` says where. One pair changes the message:
`EnforcedPause` and `ExpectedPause` exist both in SoloHunt and in Zama's ACL. On a start, read
`SoloHunt.paused()` to tell which one paused.

Sepolia runs newer versions of four Zama host contracts than the installed sources `ZamaHost.json` and
`KMSVerifier.json` are built from: ACL v0.5.0, FHEVMExecutor v0.6.0, HCULimit v0.5.0 and KMSVerifier v0.4.0 live
(read on 23 November 2026), against v0.4.0, v0.5.0, v0.3.0 and v0.3.0 in `@fhevm/host-contracts-cleartext` 0.13.1
(InputVerifier is v0.2.0 in both). So a revert can carry a selector `errors.json` does not know. Inside dig, start or finish, treat an
undecoded revert like the HCU row below: send it again on its own once, then stop with "Zama's network refused
this."

### The game

| Error | Comes from | What the player is told | Next step |
| --- | --- | --- | --- |
| `BankFull` | start | "The bank is full right now." | The button "Top up the bank (free)" sends `Outfitter.fundBank()`, then start again |
| `HuntAlreadyLive` | start | "You already have a hunt going." | Resume that hunt: `liveHuntOf(player)`, then d4 |
| `EnforcedPause` | start, while `paused()` is true | "New hunts are paused for now. Your cUSDT was not spent." | Hide the start button while paused. Live hunts carry on |
| `DataNotEmpty` | start | "Something went wrong starting the hunt." | A site bug: the start must send empty data |
| `NotToken`, `OperatorNotAllowed`, `BadPlayer` | the start callback | "Something went wrong starting the hunt." | Never met through the site, which starts from the player's own wallet |
| `NotLive` | dig, finish | "This hunt is already closed." | Read `huntOf` again and show its result |
| `NotPlayer` | dig, publish | "Only the player of this hunt can do that." | Check which wallet is signed in |
| `DigWindowClosed` | dig | "Digging time on this hunt is over." | Finish (d7) |
| `NoShovelsLeft` | dig | "All six shovels are used." | Finish (d7) |
| `EmptyProof`, `SenderNotAllowedToUseHandle` | dig | "That square did not seal properly. Trying again." | Bad input: encrypt the square afresh and send once more |
| `Panic(uint256)` | dig | "That square did not seal properly. Trying again." | Zama's input verifier panics on a malformed proof: treat it as bad input, as above |
| `NotYetFinishable` | finish from another wallet | "Only the player can finish before the dig time ends." | Show the deadline block |
| `PayoutOutOfGas`, `PayoutOutOfCompute` | finish | "Closing the hunt needs another try. Sending it again." | Send finish again on its own (d7) |
| `NoPayoutPending` | `claimPayout` | nothing | Already paid: treat as done |
| `NotFinished` | `requestReveal` | "This hunt is not finished yet." | Read the stage: live means finish first; 3 or 4 means carry on with the reveal |
| `RevealTooEarly` | `requestReveal` | "The treasure opens at block N, in about M minutes." | Count down to `finishBlock + revealDelay` |
| `NotRevealRequested` | `confirmReveal` | nothing | Stage 4 means someone confirmed it already: done |
| `InvalidKMSSignatures` | `confirmReveal` | "Zama's signature on the treasure did not check out." | Fetch a fresh public decryption and try again; show unverified meanwhile |
| `NotRevealed` | publish | "You can publish once the treasure is being revealed." | Count down, then `requestReveal` |
| `AlreadyPublished` | publish | nothing | Already public: show the hunt's verify page |
| `UnknownHunt` | `huntOf`, `handlesOf` | "There is no hunt with that number." | On the verify page, offer the list of hunts |
| `SafeERC20FailedOperation` | `fundBank` | "The bank top-up did not go through." | Try again later |
| `ReentrancyGuardReentrantCall` | any | "Something went wrong." | Never met by a call from a player's wallet |
| `ZamaProtocolUnsupported` | any | "This network is not supported." | Wrong chain: switch to Sepolia |

Never met through the site, because only the owner or the deploy can reach them: `BadAmount`,
`CusdtNotRescuable`, `ZeroRecipient`, `ExpectedPause`, `OwnableUnauthorizedAccount`, `OwnableInvalidOwner`,
`RenounceDisabled`, `BadDigWindow`, `RevealDelayTooShort`, `WrongDecimals`, `WrongRate`, `WrongUnderlying`.
Should one appear, say "Something went wrong" and stop.

### The Outfitter

| Error | Comes from | What the player is told | Next step |
| --- | --- | --- | --- |
| `SafeERC20FailedOperation`, `ReentrancyGuardReentrantCall` | outfit, `fundBank` | "Minting test money did not go through." | Try again once; then later |
| `WrongGame`, `WrongUnderlying` | the deploy only | never met | |

### cUSDT

| Error | Comes from | What the player is told | Next step |
| --- | --- | --- | --- |
| `ERC7984InvalidReceiver` | start | "The game did not accept the fee." | The game reverted with no reason: read the state again and try once more |
| `ERC7984TotalSupplyOverflow` | outfit, `fundBank` | "cUSDT cannot mint more test money right now." | A named non-goal of the threat model; nothing to do |
| `ERC7984UnauthorizedUseOfEncryptedAmount`, `ERC7984UtilsUnauthorizedUseOfEncryptedAmount` | start | "Your fee did not seal properly. Trying again." | Encrypt the fee afresh for cUSDT and this wallet |
| `ERC7984InvalidSender`, `ERC7984UnauthorizedCaller`, `ERC7984UnauthorizedSpender`, `InvalidUnwrapRequest`, `SafeCastOverflowedUintDowncast` | token paths the site does not use | "cUSDT refused this." | Stop |
| `InvalidKMSSignatures`, `SenderNotAllowedToUseHandle`, `SafeERC20FailedOperation` | declared by cUSDT too | as in the game table | as in the game table |

A selector `errors.json` does not know, such as a pause or deny-list error the live cUSDT adds on top of
OpenZeppelin's wrapper: "cUSDT refused this." and stop.

### KMSVerifier, during d9 and d10

`KMSInvalidSigner`, `KMSSignatureThresholdNotReached`, `KMSZeroSignature`, `EmptyDecryptionProof`,
`DeserializingDecryptionProofFail`, `DeserializingExtraDataFail`, `UnsupportedExtraDataVersion`,
`ECDSAInvalidSignature`, `ECDSAInvalidSignatureLength` and `ECDSAInvalidSignatureS`: "Unverified: Zama's
signatures do not match these values." Never send `confirmReveal` on them and never mark anything verified. An
undecoded revert, or a false return, means exactly the same.

### Zama's host contracts, inside any game or token call

| Error | Comes from | What the player is told | Next step |
| --- | --- | --- | --- |
| `HCUTransactionLimitExceeded`, `HCUTransactionDepthLimitExceeded`, `HCUBlockLimitExceeded` | dig, start, outfit | "Zama's network was busy. Sending it again." | Threat model C5.4: send it again on its own, once, a dig with a fresh encryption. A second time: "Try again in a minute." |
| `InvalidSigner`, `NotASigner`, `SignatureThresholdNotReached`, `ZeroSignature`, `SignaturesVerificationFailed`, `EmptyInputProof`, `DeserializingInputProofFail`, `InvalidChainId`, `InvalidIndex`, `InvalidInputHandle`, `InvalidHandleVersion` | Zama's input check, in dig and start | "That did not seal properly. Trying again." | Bad input: encrypt afresh for this contract and this wallet, and send once more |
| `ACLNotAllowed`, `SenderNotAllowed` | any | "Zama's access list refused this." | Read the state again; stop |
| `SenderDenied` | any | "Zama's network has blocked this wallet." | Nothing the site can do |
| `EnforcedPause` | any, while `paused()` is false | "Zama's network is paused for now." | Try again later; the pause is Zama's |
| any other error in `ZamaHost.json` | Zama's own admin paths | "Zama's network refused this." | Stop |

### Zama SDK errors, thrown in the browser rather than reverted

| Error | What the player is told | Next step |
| --- | --- | --- |
| `SigningRejectedError` | "The signature was cancelled." | A retry button; never retry on its own |
| `EncryptionFailedError`, `ConfigurationError` | "Encryption is blocked in this browser." | The content security policy is missing an entry (section h) |
| `RelayerRequestFailedError`, `RpcRateLimitError` | "Zama's relayer is slow right now." | The bounded retry |
| `NotEntitledError`, `DecryptionFailedError` | "Your clue is sealed on chain." | The bounded retry on a fresh handle (d5); on an old handle, a button |
| `InvalidTransportKeyPairError`, `TransportKeyPairExpiredError` | "Please open your clues again." | `sdk.permits.clear`, then grant the permit again |
| `AclPausedError` | "Zama's network has paused decryption." | Try again later |

Match them with `matchZamaError` or `instanceof`.

## f. Limits and timing

Gas comes from Sepolia receipts, compute from the Hardhat measurement; both are in `docs/compute-costs.md` with
every transaction linked.

| Action | Gas, plain wallet | Gas, as a Privy bundle | Call gas limit Privy set | Zama compute, of 20,000,000 | Longest chain, of 5,000,000 |
| --- | ---: | ---: | ---: | ---: | ---: |
| outfit | 950,626 | 1,111,363 | 1,369,738 | 586,096 | 531,032 |
| start | 3,473,009 | 3,732,197 | 5,020,828 | 1,495,160 | 738,000 |
| dig, each | 1,674,206 to 1,674,230 | 1,835,409 to 1,835,445 | 2,340,022 to 2,340,028 | 1,604,226 | 698,032 |
| finish | 1,053,190 | 1,213,980 | 4,187,212 | 586,032 | 369,000 |
| `claimPayout` | not run on Sepolia | | | 586,032 | 369,000 |
| `requestReveal` | 178,828 | | | 0 | 0 |
| `confirmReveal` | 384,174 | | | 0 | 0 |
| publish, 6 digs | 1,759,111 | | | 0 | 0 |
| `fundBank` | 874,330 to 874,334 | | | 586,064 | 531,032 |

* One sponsored send carries one contract call and stays under a 12,000,000 call gas limit. Privy accepted call
  gas limits up to 12.4M and refused 16.4M; the heaviest send the site makes, start, set 5.0M.
* No send gives a gas limit, and a sponsored send cannot (d7). The one exception is d7's second resend from a
  player's own wallet.
* Zama's HCULimit contract meters every transaction on Sepolia: 20,000,000 compute units in all, and 5,000,000
  along the longest chain of operations that must run in order. A dig, the heaviest, is 8% and 14% of those. A
  hit and a miss cost exactly the same.
* Threat model C5.4: the meter is shared by everything in one transaction. If Privy's bundler packs another
  app's heavy operation ahead of ours, our dig or start can revert with one of the HCU errors, and our finish
  with `PayoutOutOfCompute`. The site sends it again on its own, once, automatically (section e).
* Sepolia gas is test ETH, and Privy charges 0 credits for sponsored testnet sends.
* The gas columns were measured on 15 and 16 November 2026. Zama upgraded HCULimit on Sepolia on 18 November
  (block 12,160,240), and calls that ask for encrypted math have cost 0.2% to 0.5% more since: on 23 November a
  plain-wallet start used 3,479,519 gas, a dig 1,682,633 to 1,682,657 and a finish 1,056,414
  (`docs/compute-costs.md`). No send gives a gas limit, so nothing in the site depends on the exact figures.

| Step | Measured on Sepolia |
| --- | --- |
| Privy accepts a sponsored send | 1.0 to 2.0 s |
| Sponsored send, from send to mined | 12.7 to 17.7 s, over hunt 1's nine sends |
| Encrypt the fee, a euint64 | 12.6 to 13.3 s in a browser on one thread, with the first key download; 7.0 to 8.2 s in Node |
| Encrypt a square, a euint8 | 11.6 to 12.0 s in a browser on one thread; 3.2 to 4.6 s in Node |
| Open one clue | 3.6 to 3.9 s, first try |
| Open a balance | 3.9 to 4.6 s |
| Open six clues in one call | 5.6 s |
| Public decrypt of one value | 3.4 to 4.2 s |
| Public decrypt of 14 values | 5.4 s |
| Dig window | 300 blocks, about 60 minutes from the start |
| Reveal wait | 96 blocks after the finish, about 19 minutes |
| A whole hunt on the site: outfit, start, six digs, finish | about 4 to 5 minutes, summed from the parts above |
| The first download of Zama's keys: a 34 KB public key and a 4.6 MB CRS | 2.8 s in a browser |
| A guest's first sign-in, wallet made on login | 1.8 to 3.7 s |
| Privy's rate limit on quick sends from a browser | not measured yet |

## g. Privacy rules the screens must keep

These come from the threat model, `docs/security/threat-model.md`, section C.

1. Padding (C6.2). Every hunt that stops early, won or lost, is played out to six digs before the finish. Each
   padding dig is its own send, re-digs a square already dug, and follows the same steps as a played dig before
   the next one goes out. "Stop" appears only after the first dig.
2. Fresh encryption (C6.2). Every dig, played or padding, is a new `sdk.encrypt` call. An input is never sent
   twice: the game would store the same handle twice, which marks the dig as padding.
3. The finish always goes alone, one call in one send. Batching digs or the finish would mark where the player
   stopped.
4. Fixed-rule top-ups (C6.2). Outfit calls are public, so the site sends them on d1's start-count rule only,
   never when a balance runs low.
5. Two confirmations before opening a clue or a payout (threat model non-goals, short reorganisations).
6. Every deferred payout is claimed (C3.3). The site sends `claimPayout` for each deferred hunt, won or lost.
7. The peek page and the paid flag (C9.4). "Try to peek" tries to open a live hunt's `treasure`, `paid`,
   `winnings` and found flag with the visitor's own permit, and the treasure publicly, and shows each refusal.
   Any success on a live hunt is shown as a security failure, with two exceptions. The paid flag belongs to the
   player, who may have made it public themselves (C1.2). Before a hunt's first dig, its found flag and winnings
   are public constants that other contracts can share (C9.4). The found flag has no getter: its handle sits in
   the hunt's storage, at the slot keccak256 of (huntId, 2) as two uint256 words, plus 4, read with viem's
   `getStorageAt`. Trust that slot only when the slots at plus 2, plus 3 and plus 5 hold exactly the `treasure`,
   `paid` and `winnings` handles that `handlesOf` returns.
   How the page does it (`src/lib/game/peek.ts`): the visitor's browser makes a key that lives only in the page's
   memory and signs one decryption permit for the game. Each attempt goes through Zama's SDK, which reads the
   access list on chain (`isAllowedForDecryption`, `persistAllowed`) before it asks the relayer anything, so a
   refusal makes no relayer request (measured: 0). The page then asks the access list itself, in one multicall,
   about the public, that stranger, the hunt's player, the game's owner and the game contract. No sign-in and no
   Privy code load on this page. Hand-made requests to the relayer stay out of scope, as in the self-audit.
8. Players are counted by `HuntStarted.player`, never by a transaction's sender, which is Privy's bundler. A
   started hunt is called "started", never "paid": `HuntStarted` says nothing about payment.
9. Permits name only the game, plus cUSDT for the balance and payout, last at most one day, and are signed only
   after the player presses a button (C8.2).
10. The site signs only two kinds of thing: one transaction per player action, on chain 11155111, to SoloHunt,
    the Outfitter or cUSDT at the addresses fixed at build time; and the decryption permit. It never asks for an
    EIP-7702 authorization or a cUSDT operator grant itself (C8.2, C8.4).
11. No text from outside the site's own code is rendered as markup: reverts, relayer and RPC replies, Privy
    profile names, URLs. Every error shows a fixed message (C8.1).
12. Opened values are kept per chain, contract, player, hunt and handle, used only while the handle still
    matches the one on chain, and dropped when the account or the chain changes (C8.6).
13. A write succeeded only by the game's own event and the user operation's `success` flag, never by the bundle
    receipt (C8.7).
14. "Verified" only from storage that only a passing signature check could write, or from a KMSVerifier check
    that returned true (C9.1). Events only from SoloHunt on chain 11155111, checked against storage (C9.2).

## h. Browser setup

Environment variables, every one public by design:

| Name | What it is |
| --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | The Privy app id. Public: Privy's dashboard shows it under App settings |
| `NEXT_PUBLIC_SEPOLIA_RPC_URL` | The Sepolia RPC URL for reads, logs and the Zama SDK's `network`. Everything in a NEXT_PUBLIC_ name ships to every visitor, so this is a free key with a hard cap, never a paid key without one (threat model C7.3). Empty means `https://ethereum-sepolia-rpc.publicnode.com` |

The contract addresses are not environment variables: the site builds them in from the ABI files, so they are
fixed at build time (C8.2). No secret ever gets a NEXT_PUBLIC_ name.

Content security policy. The Zama SDK needs three entries: `'wasm-unsafe-eval'` in script-src to compile its
WASM (narrower than allowing eval), `'self' blob:` in worker-src because encryption runs in a Web Worker, and two
origins in connect-src: the relayer, and Zama's key bucket. The relayer's `/v2/keyurl` answer sends the SDK to
`https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com` for the public key and CRS, 34 KB and 4.6 MB. If
Zama ever moves the keys, that download fails under this policy until the new origin is added. connect-src also
allows `data:`: before it decodes its built-in WASM, the SDK fetches a tiny data: URL to test the browser, and a
data: URL carries its content inside itself, so allowing it lets nothing leave the page. The WASM ships
inside the npm package, so no outside script host is needed for it. Privy's entries come from Privy's own base policy. Next.js inline scripts
need a nonce per request (C8.1: no inline script without a nonce). The site's own styles, images and fonts are
not listed here.

```text
script-src 'self' 'nonce-<per request>' 'wasm-unsafe-eval' https://challenges.cloudflare.com
worker-src 'self' blob:
connect-src 'self' data: https://relayer.testnet.zama.org https://zama-mpc-testnet-public-efd88e2b.s3.eu-west-1.amazonaws.com <the Sepolia RPC origin> https://auth.privy.io https://*.rpc.privy.systems wss://relay.walletconnect.com wss://relay.walletconnect.org wss://www.walletlink.org https://explorer-api.walletconnect.com
frame-src https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com
child-src https://auth.privy.io https://verify.walletconnect.com https://verify.walletconnect.org
frame-ancestors 'none'
```

No cross-origin isolation. The headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy
would let the SDK encrypt on several threads; without them it runs on one thread and logs a console warning,
never an error. Tested on 17 November with `credentialless`: the page became isolated, but Privy's wallet frame
never loaded ("Privy iframe failed to load"), so a guest got no wallet. The most isolation could save is the
local proving part of an encryption, 4.5 s of a square's 7.7 s; the rest is the relayer. It stays off while the
site uses Privy's React SDK 3.51.4.

Next.js: the Zama SDK needs WASM, IndexedDB and a wallet, none of which exist while the server renders. So no
`ZamaProvider`, SDK hook or `web()` in a server component; build the Zama config inside the client provider
file, never in a module that server code imports.

Packages. Every direct dependency of `packages/web`, pinned exactly in `package.json` and the lockfile (threat
model C8.5). The `overrides` block in the same file lifts patched versions of ws, zod and uuid into Privy's and
wagmi's own dependency trees; the one advisory that still stands is explained under C8.5.

| Package | Version | Why it is there |
| --- | --- | --- |
| `@privy-io/react-auth` | 3.51.4 | Sign-in as a guest or with Google or email, the embedded wallet, and the sponsored sends |
| `@zama-fhe/sdk` | 3.7.2 | Encrypts the fee and each square, signs the permit, and opens values through Zama's relayer |
| `@zama-fhe/react-sdk` | 3.7.2 | `ZamaProvider` and `useZamaSDK`, the SDK mounted for the signed-in player |
| `@tanstack/react-query` | 5.107.1 | Required by the Zama React SDK, whose hooks are queries and mutations |
| `viem` | 2.57.19 | Encodes every call, reads the chain, and decodes events and reverts with the ABI files |
| `next` | 16.4.6 | The app framework: the pages, server rendering, and the proxy that sets the security headers |
| `react` | 19.3.1 | The UI library |
| `react-dom` | 19.3.1 | React's renderer for the browser |
| `three` | 0.187.0 | The 3D engine behind the island on the landing page |
| `@react-three/fiber` | 9.8.2 | Writes the island scene as React components on top of three |
| `@react-three/drei` | 10.7.9 | Ready-made scene parts the island uses: orbit controls, text, sparkles, shapes |
| `@react-three/postprocessing` | 3.2.2 | Bloom, tone mapping and vignette on the island scene |
| `postprocessing` | 6.39.6 | The effects library under `@react-three/postprocessing`; the scene imports its tone-mapping modes |
| `motion` | 14.14.0 | The step animations in the "How it works" section |
| `lenis` | 1.3.27 | Smooth scrolling on the landing page |
| `tailwindcss` | 4.3.5 | The site's styles |
| `@tailwindcss/postcss` | 4.3.5 | Tailwind's build step, run by `postcss.config.mjs` |
| `typescript` | 7.0.2 | Type checking (`npm run typecheck`) |
| `@types/node` | 26.6.6 | Node types for the scripts and the config |
| `@types/react` | 19.3.0 | React types |
| `@types/react-dom` | 19.3.0 | React DOM types |
| `@types/three` | 0.187.0 | three types for the island code |
| `troika-three-text` | 0.52.5 | The signpost's text; imported directly so its layout runs on the main thread, where the security policy allows it |
| `fumadocs-core` | 16.19.7 | The `/docs` route: the page tree, the search index and the content loader |
| `fumadocs-ui` | 16.19.7 | The `/docs` layout: sidebar, contents list, search box, callouts and cards |
| `fumadocs-mdx` | 15.6.4 | Turns the Markdown files in `content/docs` into the pages of `/docs` at build time |
| `@types/mdx` | 2.0.14 | Types for the docs' MDX components |
| `mermaid` | 12.3.0 | Draws the three diagrams on the docs pages, in the browser, only on pages that have one |

## i. What the landing page reads

The landing page replays real, finished hunts from a snapshot file, not from live reads:
`packages/contracts/deployments/sepolia-replays.json`. The live numbers on the page, such as hunts started
(`huntCount`) and the bank's room (`capacityLeft`), are read from the chain.

How the snapshot is made: `npm run export:replays` in `packages/contracts`, the script
`packages/contracts/scripts/export-replays.ts`. It sends nothing and needs no key. It:

1. takes a snapshot block two behind the head and reads every hunt at that block;
2. keeps every hunt that is revealed (stage 4) and published, by that rule alone, with no hand-picked list;
3. checks each hunt's events (`HuntStarted`, `Dug`, `HuntFinished`, `RevealRequested`, `TreasureRevealed`,
   `HuntPublished`) against the game's storage;
4. decrypts the treasure, squares, clues, paid flag and winnings publicly in one call, then asks KMSVerifier by
   one eth_call, pinned to a recorded block, whether Zama's key holders signed exactly those values;
5. checks that the treasure equals `clearTreasure`, every clue equals `clueOf` (or `UNPAID_CLUE` on an unpaid
   hunt) and the winnings equal `prizeForDig`;
6. writes the file only when every check of every hunt passed.

The file holds `chainId`, `game`, `exportedAt`, `exportedAtBlock` and `hunts`. Each hunt holds `id`, `player`,
`startBlock`, `finishBlock`, `treasure`, `treasureHandle`, `paid`, `paidHandle`, `winnings`, `winningsHandle`,
`firstHitIndex`, `digs` (each with `index`, `square`, `clue`, `squareHandle`, `clueHandle`, `txHash` and
`block`), `txs` (`start`, `finish`, `requestReveal`, `confirmReveal`, `publish`), `proofHandles`,
`decryptionProof`, and `proof` (`verifiedOnChain`, `kmsVerifier`, `atBlock`).

Anyone can check the file alone: an eth_call to `verifyDecryptionEIP712KMSSignatures` with `proofHandles`, the
values encoded as one uint256 word each in `proofHandles` order (the treasure, the squares, the clues, paid as 1
or 0, the winnings), and `decryptionProof` returns true. Change any value and KMSVerifier refuses with
`KMSInvalidSigner`.

Today's file was taken at block 12146898 and holds 8 hunts: 2, 3, 4, 7, 8, 9, 10 and 11. The hero replays the
paid ones: 2, 3, 8, 9, 10 and 11. The web app copies the file in with `npm run sync:replays` (in `packages/web`)
to `packages/web/src/data/replays.json`. Run `npm run export:replays` and then `npm run sync:replays` again
whenever more hunts are revealed and published.

## What this document does not cover

* The fallback server route that would send test ETH if Privy's sponsorship ever failed, and the scheduled job
  that plays a hunt every day (threat model C7.2 and C7.5). Neither is built.
* Privy's rate limit on quick sends from a browser is not measured yet. The browser times above come from two
  guest runs on 17 November (hunts 17 and 18: sign-in, outfit, start, one dig, three opens).
* Mainnet. Everything here is Sepolia and test money.
