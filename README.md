<p align="center">
  <img src="docs/assets/hero.png" width="100%" alt="The Soodu island at dusk: a 16 by 16 grid of sand, a toy chest burst open on the treasure square, and the headline Dig for treasure only you can see">
</p>

<h1 align="center">Soodu</h1>

<p align="center">
  <strong>A treasure hunt on Ethereum where the treasure, every square you dig and every clue you get stay encrypted.</strong><br>
  Soodu is Tamil for heat: the closer you dig, the hotter the clue.
</p>

<p align="center">
  <a href="https://soodu.vercel.app">Live app</a> ·
  <a href="https://youtu.be/mNcpFJ4_EkE">Demo video</a> ·
  <a href="https://soodu.vercel.app/docs">Docs</a> ·
  <a href="https://soodu.vercel.app/island">The shared island</a> ·
  <a href="https://soodu.vercel.app/hunt/23">Check a real hunt</a> ·
  <a href="https://soodu.vercel.app/round/4">Check a real round</a> ·
  <a href="https://soodu.vercel.app/peek">Try to peek</a>
</p>

<p align="center">
  <a href="https://github.com/ramakrishnanhulk20/soodu/actions/workflows/tests.yml"><img src="https://github.com/ramakrishnanhulk20/soodu/actions/workflows/tests.yml/badge.svg" alt="Tests: passing or failing on the latest push"></a>
  <a href="https://github.com/ramakrishnanhulk20/soodu/actions/workflows/watch.yml"><img src="https://github.com/ramakrishnanhulk20/soodu/actions/workflows/watch.yml/badge.svg" alt="Daily watch of the live game: passing or failing"></a>
</p>

> This project is not audited, endorsed or operated by Zama. Use at your own risk. It runs on Sepolia with a test token that has no value.

Built for the Zama Developer Program, Mainnet Season 5, Confidential Gaming bounty.

## Live deployments

| What | Where |
| --- | --- |
| The game | https://soodu.vercel.app |
| The shared island, its second game | https://soodu.vercel.app/island |
| Docs, inside the app | https://soodu.vercel.app/docs |
| Network | Ethereum Sepolia, chain id 11155111 |
| SoloHunt, the solo hunt's contract | [`0x99c4de5428523De28A268669B50BB8a431D7AD81`](https://sepolia.etherscan.io/address/0x99c4de5428523De28A268669B50BB8a431D7AD81#code), source verified |
| SharedIsland, the shared island's contract | [`0xFF32579cff9E2eC852b68722524f26b0017E12bD`](https://sepolia.etherscan.io/address/0xFF32579cff9E2eC852b68722524f26b0017E12bD#code), source verified |
| Outfitter, free test money | [`0xfc1087321B965EBD629771dAB8E69dD59787D96b`](https://sepolia.etherscan.io/address/0xfc1087321B965EBD629771dAB8E69dD59787D96b#code), source verified |

## Overview

One treasure is buried under a 16 by 16 island. You pay 5 cUSDT for six shovels. Each dig tells you how warm you are: Cold, Cool, Warm, Hot, Burning or Found. The sooner you find it, the more it pays: 100, 25, 10, 6, 3 or 1 cUSDT for a find on digs one to six.

That is the solo hunt. Soodu's second game, the shared island, is a race on the same grid: one treasure per round for everybody, a book of six shovels for 5 cUSDT, and one pot that the first counted dig on the treasure's square takes whole.

On a normal blockchain neither game can exist. The treasure would sit in public storage, and the first person to read it would win every hunt. On the island it would be worse: the last player to arrive would read every clue already given and walk to the treasure. Soodu runs on the [Zama Protocol](https://docs.zama.org/protocol), so the contract computes on encrypted numbers. It draws the treasure, compares your dig with it and works out your clue without anyone, the team included, ever seeing the values.

| | A hidden-treasure game on a transparent chain | Soodu |
| --- | --- | --- |
| Where the treasure lives | In contract storage anyone can read, or on the operator's server | On chain, as a ciphertext that was random and encrypted from the moment it existed |
| Who knows it during a hunt | Whoever reads the slot first, or the operator | Nobody. Not the player, not us |
| Who works out a clue | A server you have to trust | The contract, on two encrypted numbers |
| Who can read your clue | Everyone watching the chain | You alone |
| What a watcher learns | Your moves, your clues, your prize | That a dig happened. Every hunt shows six digs and one finish |
| How you check the result | You take the operator's word | Zama's key holders sign the reveal, the contract checks the signatures, and your own browser recomputes every clue |
| A race between players for one prize | The last to arrive reads everyone's clues | Each clue opens for the player who paid for it. A rival in the same round is refused it |

## What you get

### Play with one tap

- No wallet, no faucet and no fees. One tap makes you a guest with a built-in wallet, and the first start hands you 100 test cUSDT.
- From that tap to a live hunt took 72 seconds of waiting in our recorded run as a brand-new guest (hunt 22, 18 November 2026): 4 for the wallet, 68 to mint the test money, encrypt the fee and bury the treasure. The game measures this wait in each player's own browser and shows it the moment their hunt starts.
- Every wait says what is happening: sealing your square, digging, reading your clue. A dig takes about 40 seconds from press to clue.
- The island darkens the squares the treasure can no longer be under, so each clue visibly narrows the hunt.
- Each clue has its own note, rising with the heat, and a find gets a fanfare. The sounds are made in the browser, with a mute button that remembers your choice.
- Sign in with Google or email to keep your wallet on other devices.

### Private where it matters

- The treasure, each square you dig, each clue and your prize are encrypted on chain. The fee and the prize move in cUSDT, an ERC-7984 token whose amounts are encrypted too.
- Only you can open your clues. The treasure can be opened by nobody until the hunt is over.
- A hunt's shape gives nothing away. If you find the treasure early or stop, the site spends your remaining shovels on a square you already dug, each one encrypted afresh, so a win on the first dig and a loss on the sixth look the same from outside.
- A switch on the play screen shows the same hunt twice: what you see, and what the chain sees.

### Fair, and you can check it

- The treasure is drawn on chain, encrypted, inside the transaction that starts the hunt. It is written once and the contract has no function that writes it again.
- 96 blocks after a hunt ends, anyone can reveal its treasure. Zama's key holders sign the result and the contract verifies those signatures before it stores the square.
- The check page replays a published hunt in your browser and asks the game's own `clueOf` function about every dig. It holds no copy of the rule.
- The odds are published and can be re-run: a perfect player gets back 94.69% of the fee, so the bank keeps at least 5.3%. The solver is in [`tools/odds`](tools/odds/README.md).

### A second game: the shared island

- One treasure per round, for everybody. A book of six shovels costs 5 cUSDT: 4.5 goes into the round's pot and 0.5 starts the next one. The first counted dig on the treasure's square wins the whole pot.
- Every clue is worth money to every other player, so each one opens for the player who dug for it and for nobody else. A rival holding a book in the same round is refused that clue, its square and the treasure by Zama's access list. That refusal is tested on the live contract.
- A win is public as soon as it happens, and only the win: one number, the marker, goes from 0 to the winning book's number. It never holds a square, a distance or a clue.
- Anyone can close a won round with the marker and Zama's signatures on it. The pot goes to the finder whoever sends it, and the next round opens in the same transaction.
- There is no bank and no house cut. The island pays out only what it received.
- Round 5's pot holds 100 test cUSDT that the team put in, so there is a pot worth racing for. It went in through the contract's public `sponsor` function, in [one transaction](https://sepolia.etherscan.io/tx/0x68bfc7ae4d8c43a0389e37fd3a61fe9bdf1105322643445caafc6f2d9722a502) that names its sender and its amount.
- The round's page checks the winner, the pot, the treasure and every published clue in your browser.
- The landing page shows the open round live: the pot as the encrypted number Sepolia holds, which one press opens through Zama and checks in your browser, the books racing, and the rounds already won.

### Built to be attacked

- The peek page makes a throwaway wallet in your browser and tries to open a sealed hunt from the live contract. Every attempt is refused by Zama's access list, in front of you.
- One command plays a real hunt on Sepolia and attacks its privacy at every stage. A second plays a round of the shared island while a rival tries to read the player's clues.
- 37 attack scripts take the threat model's claims one by one against the live contracts.

## See it

| You see | The chain sees |
| --- | --- |
| <img src="docs/assets/play-you-see.webp" alt="The play screen: two dug squares marked Warm, and the squares that can still hold the treasure lit up"> | <img src="docs/assets/play-chain-sees.webp" alt="The same hunt as the chain holds it: a blank island and random-looking numbers for each dig"> |

| Check a hunt | Try to peek |
| --- | --- |
| <img src="docs/assets/check.webp" alt="The check page for hunt 23, ending in the word Fair, with every dig ticked against the contract's own rule"> | <img src="docs/assets/peek.webp" alt="The peek page for hunt 14, ending in the word Sealed, with each attempt to open the treasure refused"> |

| The shared island | Check a round |
| --- | --- |
| <img src="docs/assets/island.webp" alt="The shared island during round 4: three dug squares marked Cool, Warm and Cold, the four squares the treasure can still be under lit up, and the round's pot of 5 cUSDT"> | <img src="docs/assets/round.webp" alt="The check page for round 4, ending in the word Fair, with the winner, the pot, the treasure and the published book ticked"> |

<p align="center">
  <img src="docs/assets/verify.webp" width="80%" alt="The landing page's live hunt log: how many hunts were played, published and are still sealed, read from the chain, with Check and Peek links for each recent hunt">
</p>

## Testnet deployment

Everything is on Ethereum Sepolia. SoloHunt, SharedIsland and Outfitter are ours, are verified on Etherscan and cannot be upgraded. The rest is Zama's.

| Contract | Address | Whose |
| --- | --- | --- |
| SoloHunt, the solo hunt | [`0x99c4de5428523De28A268669B50BB8a431D7AD81`](https://sepolia.etherscan.io/address/0x99c4de5428523De28A268669B50BB8a431D7AD81#code) | Soodu, deployed in block 12,141,395 |
| SharedIsland, the shared island | [`0xFF32579cff9E2eC852b68722524f26b0017E12bD`](https://sepolia.etherscan.io/address/0xFF32579cff9E2eC852b68722524f26b0017E12bD#code) | Soodu, block 12,207,596 |
| Outfitter, free test money | [`0xfc1087321B965EBD629771dAB8E69dD59787D96b`](https://sepolia.etherscan.io/address/0xfc1087321B965EBD629771dAB8E69dD59787D96b#code) | Soodu, block 12,141,397 |
| cUSDT, confidential test dollar (ERC-7984) | [`0x4E7B06D78965594eB5EF5414c357ca21E1554491`](https://sepolia.etherscan.io/address/0x4E7B06D78965594eB5EF5414c357ca21E1554491) | Zama |
| Mock USDT, what cUSDT wraps | [`0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0`](https://sepolia.etherscan.io/address/0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0) | Zama |
| Access list (ACL) | [`0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D`](https://sepolia.etherscan.io/address/0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D) | Zama |
| KMSVerifier | [`0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A`](https://sepolia.etherscan.io/address/0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A) | Zama |
| FHEVMExecutor | [`0x92C920834Ec8941d2C77D188936E1f7A6f49c127`](https://sepolia.etherscan.io/address/0x92C920834Ec8941d2C77D188936E1f7A6f49c127) | Zama |
| InputVerifier | [`0xBBC1fFCdc7C316aAAd72E807D9b0272BE8F84DA0`](https://sepolia.etherscan.io/address/0xBBC1fFCdc7C316aAAd72E807D9b0272BE8F84DA0) | Zama |

All three are compiled with Solidity 0.8.27, 800 optimizer runs, for the Cancun EVM. The deployment record is `packages/contracts/deployments/sepolia.json`.

## Architecture

Soodu has no backend of its own. A browser, four contracts on Sepolia, Zama's services and Privy are the whole system. There is no database and no server holding game state. The full interface, with every read, write, event and error, is in [ARCHITECTURE.md](ARCHITECTURE.md).

### The system

```mermaid
flowchart TB
  subgraph Browser
    UI["Soodu site"]
    ZSDK["Zama SDK: encrypt, permit, decrypt"]
    PW["Privy embedded wallet"]
  end
  subgraph Sepolia
    EP["EntryPoint 0.7"]
    KER["Player address, smart account"]
    GAME["SoloHunt"]
    ISLE["SharedIsland"]
    OUT["Outfitter"]
    TOKEN["cUSDT, ERC-7984"]
    HOST["Zama host contracts: access list, executor, verifiers"]
  end
  UI --> ZSDK
  UI -->|"one call, sponsored"| PW
  PW -->|"user operation"| BUN["Privy bundler"]
  BUN --> EP
  EP --> KER
  KER -->|"dig, finish, reveal, publish"| GAME
  KER -->|"dig, settle, reveal, publish"| ISLE
  KER -->|"entry fee, transfer and call"| TOKEN
  KER -->|"outfit"| OUT
  TOKEN -->|"start callback"| GAME
  GAME -->|"prize"| TOKEN
  TOKEN -->|"book callback"| ISLE
  ISLE -->|"pot"| TOKEN
  OUT -->|"mint and wrap"| TOKEN
  GAME --> HOST
  ISLE --> HOST
  TOKEN --> HOST
  ZSDK -->|"input proofs, decryption"| REL["Zama relayer"]
  REL --> KMS["Zama key holders and coprocessors"]
  KMS -.->|"read the access list"| HOST
  UI -->|"reads and logs"| RPC["Sepolia RPC"]
```

### One hunt, message by message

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

Every move not on this diagram reverts. The owner can pause new starts and nothing else.

### One round of the shared island, message by message

```mermaid
sequenceDiagram
  autonumber
  actor P as A player's browser
  actor A as Anyone
  participant T as cUSDT
  participant I as SharedIsland
  participant Z as Zama (coprocessors, key holders)
  P->>T: encrypted 5 cUSDT, transfer and call
  T->>I: fee arrived
  I->>Z: counted = fee exact and treasure unfound
  Note over I: book created, pot public
  loop up to six digs
    P->>I: dig(book, encrypted square)
    I->>Z: clue and marker, computed on ciphertexts
    I-->>P: only the player may open this clue
    Note over I: marker public, 0 or the winning book
  end
  A->>Z: open the marker
  Z-->>A: the winning book and signatures
  A->>I: settle, signatures checked on chain
  I->>T: pay the whole pot to the finder
  Note over I: the next round opens with a new treasure
  Note over I,Z: 96 blocks later
  A->>I: request reveal, then confirm with signatures
```

### The life of a round

```mermaid
stateDiagram-v2
  [*] --> Open: openRound, or the settle of the round before
  Open --> Open: a book, a dig, a sponsor deposit
  Open --> Won: settle, by anyone, with the key holders' signed marker
  Won --> RevealRequested: requestReveal, by anyone, 96 blocks after the settle
  RevealRequested --> Revealed: confirmReveal, by anyone, with the key holders' signatures
  RevealRequested --> RevealRequested: publish a book, by its player only
  Revealed --> Revealed: publish a book, by its player only
  Revealed --> [*]
```

Every move not on this diagram reverts too. The island's owner can pause new books and new rounds. Digs, settles, payouts, reveals and publishing keep working while paused.

## The two-minute judge path

No wallet, no extension and no test ETH are needed for any of these steps.

1. Open [the game](https://soodu.vercel.app/play) and press **Play as guest**, then **Start a hunt**. The first start also gives you 100 test cUSDT, and takes about 70 seconds (68 in our recorded run as a brand-new guest): it mints the test money, seals your fee and sends it.
2. Tap a square, then press the button that names it, for example **Dig G5**. About 40 seconds later the clue appears and the squares the treasure can no longer be under go dark.
3. Under the Soodu logo, switch from **You see** to **Chain sees**. That is everything Sepolia holds about your hunt: random-looking numbers, each linked to its transaction.
4. In that view, follow **Try to peek** and press **Try everything**. Your browser attacks your own live hunt and every attempt is refused.
5. Open [hunt 23](https://soodu.vercel.app/hunt/23). It was played in a browser, found the treasure on dig 5 and won 3 cUSDT. The page reads it from Sepolia, checks Zama's signatures and ticks every clue against the contract's own rule, ending in **Fair.**
6. Open [round 4](https://soodu.vercel.app/round/4) of the shared island. One book played it and found the treasure at H5 on its sixth dig, for a pot of 5 cUSDT. Your browser opens the pot, the marker after every dig and the published book through Zama, checks the key holders' signatures and ends in **Fair.** In our run that took about 17 seconds.
7. Open [the shared island](https://soodu.vercel.app/island). It shows the open round and its pot, opened by Zama and checked in your browser. To race for it, press **Buy a book · 5 cUSDT**, which takes about 40 seconds, then dig as in step 2.
8. Open [the docs](https://soodu.vercel.app/docs). The first page maps the six judging criteria to the clicks you just made.

A whole hunt of your own takes four to five minutes, and its treasure can be revealed about 19 minutes after it ends. Hunt 23 and round 4 are there so you do not have to wait.

### Prove it from a terminal

One command plays a real hunt on the live game and attacks its privacy promise at every stage. It needs Node 26 and a Sepolia wallet that holds nothing of value.

```bash
cd packages/contracts
npm install
node -e "import('viem/accounts').then(({ generatePrivateKey, privateKeyToAccount }) => { const privateKey = generatePrivateKey(); require('node:fs').writeFileSync('player.json', JSON.stringify({ privateKey })); console.log('Send a little Sepolia ETH to', privateKeyToAccount(privateKey).address); })"
```

Send that address a little test ETH from any Sepolia faucet (0.001 is plenty; a whole hunt cost 0.0000002 ETH in our last run). `player.json` is git-ignored. Then:

```bash
npm run prove-it -- --player-key-file ./player.json
```

It takes free test cUSDT, starts a hunt and digs like a player. After each step a brand-new stranger wallet, and the player where the player must not see, try to open the treasure and everything computed from it, privately and publicly. It also tries every contract call it should not be allowed to make, and sends the same decryption requests straight to Zama's relayer, skipping Zama's SDK. Each line starts with `PASS`, `REFUSED` or `SURPRISE`, and the exit code is 0 only when nothing surprised it. Our last run, on 6 December 2026, played hunt 26:

```text
REFUSED the stranger user-decrypts the live hunt's treasure: NotEntitledError NOT_ENTITLED: User 0xfa30..B721 is not authorized to decrypt handle 0xede5..0200!
REFUSED anyone public-decrypts the live treasure: DecryptionFailedError DECRYPTION_FAILED: Handle 0xede5..0200 is not allowed for public decryption
REFUSED the stranger digs the player's hunt with its own valid input: reverted NotPlayer
REFUSED by Zama's network: the stranger's raw user-decrypt of the treasure: POST 202, GET 400 not_allowed_on_host_acl
...
13 checks passed, 30 attacks refused, 0 surprises. Hunt 26.
```

The last line also prints the command for the ending. Run it with the same wallet, because only a hunt's own player may publish it:

```bash
npm run prove-reveal -- 26 --wait --player-key-file ./player.json
```

Replace 26 with your hunt's number. It waits out the reveal delay, reveals the treasure with Zama's signatures, checks them with Zama's verifier before using any value, and compares every clue with the contract's rule. Ours ended:

```text
28 checks passed, 0 attacks refused, 0 surprises. Hunt 26 is revealed, published, and its clues and winnings follow the contract's own rules.
```

The shared island has the same pair of commands. The first buys a book in the open round and digs until it finds the treasure, buying up to three books. All the while a rival wallet, made fresh for the run, tries to open the treasure and the player's squares, clues and counted flag, and tries to dig with the player's book and to settle the round its own way:

```bash
npm run prove-island -- --player-key-file ./player.json
```

Our run, on 25 November 2026, played round 1:

```text
REFUSED the rival user-decrypts the player's first clue: NotEntitledError NOT_ENTITLED: User 0x0017..dd8b is not authorized to decrypt handle 0xf661..0200!
REFUSED the rival digs with the player's book and its own valid input: reverted NotPlayer
PASS dig 3 on 0x9d (column 13, row 9): the clue is Found, and the public marker names book 1
REFUSED the rival settles with the winning proof but another book's number: reverted KMSInvalidSigner(0x4De8EB20144AC9fE55c2453f1920A74e517FdA39)
PASS a fee sent after the winning dig came back by itself: the balance is still 516.5 cUSDT and the pot still 4.5 (book 2 was not counted)
PASS settle: the contract accepted the key holders' signed marker, closed round 1 and named the player as winner
REFUSED by Zama's network: the rival's raw user-decrypt of the player's first clue (the one the network just answered for the player): POST 202, GET 400 not_allowed_on_host_acl
...
13 checks passed, 33 attacks refused, 0 surprises. Round 1, book 1.
```

Then the ending, with the round number the first command printed:

```bash
npm run prove-island-reveal -- 1 --wait --player-key-file ./player.json
```

It waits out the reveal delay, reveals the round's treasure, publishes the player's books and checks that every clue follows the contract's rule and that the public marker named the winning book from its dig on the treasure, and not before. Ours ended:

```text
15 checks passed, 0 attacks refused, 0 surprises. Round 1 is revealed and its clues, marker and winner follow the contract's own rules.
```

## Quick start

You need Node 26. The fuzz tests and the attack scripts also need [Foundry](https://getfoundry.sh).

```bash
git clone https://github.com/ramakrishnanhulk20/soodu.git soodu
cd soodu
```

### Run the tests

```bash
cd packages/contracts
npm install
npm test
```

```bash
cd packages/web
npm install
npm run test
```

```bash
cd packages/contracts-forge
npm install
forge test
```

None of the three needs a key or a wallet. The Foundry suite includes fork tests that read Sepolia through a public endpoint.

### Run the site

```bash
cd packages/web
cp .env.example .env.local
npm run dev
```

Then open `http://localhost:3000`.

| Setting in `.env.local` | What to put |
| --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | An app id from [Privy's dashboard](https://dashboard.privy.io). It is public by design. The app needs guest accounts, email and Google sign-in, and gas sponsorship on Sepolia with "Allow transactions from the client" switched on. |
| `NEXT_PUBLIC_SEPOLIA_RPC_URL` | Optional. A Sepolia RPC URL, tried first when set. It ships to every visitor, so use a free, capped key. A free plan may cap how many blocks one log read covers (Alchemy's allows 10): the site then takes its log reads from the public endpoints and everything else from this one. Empty means two public endpoints, one behind the other. |

The two check pages, the peek page and the docs need no Privy app at all: `http://localhost:3000/hunt/23`, `http://localhost:3000/round/4`, `http://localhost:3000/peek` and `http://localhost:3000/docs` work against Sepolia as they are.

### Keys for the scripts that send transactions

The deploy, proof and attack scripts read their keys from one `.env` file at the repository root. Copy `.env.example` there to `.env`; it lists every name and what it is for. Nothing in this repository needs a key to be read, tested or checked.

## Read the game from your own code

The game is a public contract, so any client can read a hunt and check a clue. This runs as written with [viem](https://viem.sh):

```ts
import { createPublicClient, http, parseAbi } from "viem";
import { sepolia } from "viem/chains";

const game = "0x99c4de5428523De28A268669B50BB8a431D7AD81";
const abi = parseAbi([
  "function huntOf(uint256 huntId) view returns (address player, uint8 stage, uint8 digs, uint64 startBlock, uint64 finishBlock, bool payoutPending, bool published, uint8 clearTreasure)",
  "function clueOf(uint8 treasure, uint8 square) pure returns (uint8)",
  "function prizeForDig(uint256 digIndex) pure returns (uint64)",
]);
const client = createPublicClient({ chain: sepolia, transport: http("https://ethereum-sepolia-rpc.publicnode.com") });

// Stage 4 means revealed: the game stored this square only after Zama's signatures passed on chain.
const [player, stage, digs, , , , published, treasure] = await client.readContract({ address: game, abi, functionName: "huntOf", args: [23n] });

// Hunt 23's first dig was F11: column 5, row 10, so square 5 + 16 * 10 = 165. Its fifth was I16, square 248.
const first = await client.readContract({ address: game, abi, functionName: "clueOf", args: [treasure, 165] });
const fifth = await client.readContract({ address: game, abi, functionName: "clueOf", args: [treasure, 248] });
const prize = await client.readContract({ address: game, abi, functionName: "prizeForDig", args: [4n] });

console.log({ stage, digs, published, treasure, first, fifth, prize });
// { stage: 4, digs: 6, published: true, treasure: 248, first: 1, fifth: 5, prize: 3000000n }
```

Clue 1 is Cool, clue 5 is Found, and 3,000,000 base units is 3 cUSDT.

The shared island reads the same way. Added to the end of the script above, this prints round 4:

```ts
const island = "0xFF32579cff9E2eC852b68722524f26b0017E12bD";
const islandAbi = parseAbi([
  "function roundOf(uint256 roundId) view returns (uint8 stage, address winner, uint32 winningBook, uint32 books, uint64 openBlock, uint64 settleBlock, bool payoutPending, uint8 clearTreasure)",
  "function bookOf(uint32 bookId) view returns (address player, uint256 roundId, uint8 digs, bool published)",
  "function clueOf(uint8 treasure, uint8 square) pure returns (uint8)",
]);

// Stage 4 means revealed, as in a hunt. The winner is whoever holds the book the round's public marker named.
const [roundStage, winner, winningBook, books, , , , roundTreasure] = await client.readContract({ address: island, abi: islandAbi, functionName: "roundOf", args: [4n] });
const [bookPlayer, , bookDigs, bookPublished] = await client.readContract({ address: island, abi: islandAbi, functionName: "bookOf", args: [winningBook] });

// The winning book's fourth dig was H4: column 7, row 3, so square 7 + 16 * 3 = 55. Its sixth was H5, square 71.
const fourth = await client.readContract({ address: island, abi: islandAbi, functionName: "clueOf", args: [roundTreasure, 55] });
const sixth = await client.readContract({ address: island, abi: islandAbi, functionName: "clueOf", args: [roundTreasure, 71] });

console.log({ roundStage, winningBook, books, roundTreasure, winnerOwnsTheBook: winner === bookPlayer, bookDigs, bookPublished, fourth, sixth });
// { roundStage: 4, winningBook: 8, books: 1, roundTreasure: 71, winnerOwnsTheBook: true, bookDigs: 6, bookPublished: true, fourth: 4, sixth: 5 }
```

Clue 4 is Burning and clue 5 is Found. The full ABI files, with every error, are in `packages/contracts/deployments/abi/`. Playing from your own client (encrypting a dig, opening a clue) is described step by step in [ARCHITECTURE.md](ARCHITECTURE.md): section d for the solo hunt, section j for the shared island.

## Contract reference

SoloHunt comes first. SharedIsland follows; it shares no storage and no funds with SoloHunt, and uses the same clue rule.

### What a player calls

| Function | Who | What it does |
| --- | --- | --- |
| `cUSDT.confidentialTransferAndCall(game, fee, proof, "")` | Anyone | Starts a hunt. The game's callback draws the treasure and creates the hunt for the sender. Reverts if the sender already has a live hunt, the game is paused, or the bank cannot cover another hunt. |
| `dig(huntId, square, proof)` | The hunt's player | Takes an encrypted square and stores an encrypted clue only the player may open. Reverts after six digs or after the dig window. |
| `finish(huntId)` | The player, or anyone after the dig window | Closes the hunt and pays the encrypted winnings to the player. |
| `claimPayout(huntId)` | Anyone | Pays a payout that could not be made at the finish. It goes to the player whoever calls. |
| `requestReveal(huntId)` | Anyone, 96 blocks after the finish | Makes the treasure publicly decryptable. |
| `confirmReveal(huntId, square, proof)` | Anyone | Checks Zama's signatures on chain and stores the treasure's square. |
| `publish(huntId)` | The player | Makes the dug squares, clues, paid flag and winnings publicly decryptable. Cannot be undone. |
| `fund(amount)` | Anyone | Adds to the prize bank. |

### What anyone can read

| Function | Returns |
| --- | --- |
| `huntCount()` | How many hunts exist |
| `huntOf(huntId)` | Player, stage (1 live, 2 finished, 3 reveal requested, 4 revealed), digs used, start and finish blocks, payout pending, published, and the treasure once revealed |
| `handlesOf(huntId)` | The encrypted treasure, paid flag, winnings, and each dig's square and clue, as handles |
| `liveHuntOf(player)` | The player's live hunt, or 0 |
| `clueOf(treasure, square)` | The clue rule in the clear, for checking |
| `prizeForDig(index)` | The prize table |
| `capacityLeft()` | How many more hunts the bank can cover |

### Events

| Event | When |
| --- | --- |
| `HuntStarted(huntId, player)` | A hunt is created. It does not say whether the fee was paid. |
| `Dug(huntId, digIndex, clue)` | A dig landed. `clue` is the clue's handle, not its value. |
| `HuntFinished(huntId, player, payoutDeferred)` | The hunt closed. |
| `PayoutClaimed(huntId)` | A deferred payout was paid. |
| `RevealRequested(huntId, treasure)` | The treasure's handle is now publicly decryptable. |
| `TreasureRevealed(huntId, square)` | The signed treasure square was stored. |
| `HuntPublished(huntId)` | The player made the hunt public. |
| `Funded(funder, amount)` | The bank was topped up. |

### The owner

SoloHunt has an owner, and its powers are these in full: `pause` and `unpause`, which stop and resume new starts only; `rescueERC20`, which returns a token sent to the game by mistake and cannot move cUSDT; and a two-step ownership transfer. No function lets the owner read a value, change a hunt or withdraw the bank.

### The shared island: what a player calls

Round numbers start at 1. Book numbers start at 1 and run across all rounds, so book 7 may be the first book of round 3.

| Function | Who | What it does |
| --- | --- | --- |
| `cUSDT.confidentialTransferAndCall(island, fee, proof, "")` | Anyone | Buys a book in the open round. The island's callback creates the book and decides, under encryption, whether it is counted: the fee was exactly 5 cUSDT and the treasure was still unfound. The token refunds a fee that is not counted. Reverts if no round is open or new books are paused. |
| `dig(bookId, square, proof)` | The book's player | Takes an encrypted square, stores an encrypted clue only the player may open, and stores the round's marker as it stands after this dig, which anyone may open. Reverts after six digs or once the round is closed. |
| `settle(bookId, digIndex, winningBook, proof)` | Anyone | Closes a won round. `bookId` and `digIndex` say where a marker above 0 is stored. The island reads that handle from its own storage, checks Zama's signatures on the value, pays the pot to the player of the winning book and opens the next round. |
| `claimPayout(roundId)` | Anyone | Pays a pot that could not be paid at the settle. It goes to the winner whoever calls. |
| `requestReveal(roundId)` | Anyone, 96 blocks after the settle | Makes the round's treasure publicly decryptable. |
| `confirmReveal(roundId, square, proof)` | Anyone | Checks Zama's signatures on chain and stores the treasure's square. |
| `publish(bookId)` | The book's player, once its round's reveal has been requested | Makes the book's squares, clues and counted flag publicly decryptable. Cannot be undone. |
| `openRound()` | Anyone, when no round is open | Opens a round. Needed only after a settle made while new rounds were paused. |
| `sponsor(amount)` | Anyone | Adds mock USDT from the caller to the open round's pot, in public. No screen sends it; `npm run sponsor:island` does. |

### The shared island: what anyone can read

| Function | Returns |
| --- | --- |
| `openRoundId()` | The open round, or 0 |
| `roundCount()`, `bookCount()` | How many rounds and books exist |
| `roundOf(roundId)` | Stage (1 open, 2 won, 3 reveal requested, 4 revealed), winner, winning book, number of books, open and settle blocks, payout pending, and the treasure once revealed |
| `roundHandlesOf(roundId)` | The encrypted treasure, and the handles of the marker and the pot, which anyone may decrypt |
| `bookOf(bookId)` | Player, round, digs used, published |
| `bookHandlesOf(bookId)` | The counted flag, and each dig's square, clue and marker, as handles |
| `clueOf(treasure, square)` | The clue rule in the clear, the same as SoloHunt's |
| `paused()` | Whether new books and new rounds are paused |

### The shared island: events

| Event | When |
| --- | --- |
| `RoundOpened(roundId, pot)` | A round opened. `pot` is the handle of its starting pot. |
| `BookBought(roundId, bookId, player, pot)` | A book was created. `pot` is the pot's handle after it. It does not say whether the book was counted. |
| `Dug(roundId, bookId, digIndex, clue, marker)` | A dig landed. Both values are handles: the clue for its player, the marker for anyone. |
| `Sponsored(roundId, sponsor, amount, pot)` | A public deposit joined the pot. |
| `RoundWon(roundId, winningBook, winner, payoutDeferred)` | The round was settled. `payoutDeferred` is true when the pot has to be claimed. |
| `PayoutClaimed(roundId)` | A deferred pot was paid. |
| `RevealRequested(roundId, treasure)` | The treasure's handle is now publicly decryptable. |
| `TreasureRevealed(roundId, square)` | The signed treasure square was stored. |
| `BookPublished(bookId)` | The player made the book public. |

### The shared island: the owner

SharedIsland's owner has these powers in full: `pause` and `unpause`, which stop and resume new books and new rounds only; `rescueERC20`, which cannot move cUSDT; and a two-step ownership transfer. Digs, settles, payouts, reveals and publishing work while paused. No function lets the owner read a sealed value, change a round or move a pot.

## Tests

Three suites, all re-run on 6 and 7 December 2026. The output below is pasted from those runs. The first and the third also run on GitHub on every push (the first badge at the top).

Contracts, on Hardhat with Zama's mock of the encrypted operations (`packages/contracts`, `npm test`):

```text
  encrypted clue (ClueHarness on the mock)
    ✔ [C2.1] the encrypted clue equals clueOf for every distance from 0 to 30 (8312ms)
    ✔ [C2.2] no axis difference wraps: pairs where each axis difference is 15 in both directions (116ms)

  clue reference
    ✔ encodes column 3, row 10 as 0xA3 and the contract reads it the same way
    ✔ the plain rule is exhaustive: SoloHunt.clueOf matches the JS reference for all 65,536 (treasure, square) pairs (the encrypted path is sampled elsewhere) (5957ms)
  ...
  SharedIsland smoke
    ✔ (b) a counted book finds the treasure, a stranger settles, the finder gets the pot and round 2 opens on the set-aside tenth (325ms)
    ✔ (d) the first counted hit wins: a second hit changes nothing, a fee sent after the winning dig comes back, and a later marker settles for the first finder (335ms)
  ...
      ✔ [I1.4] in the same transaction, a player contract cannot use the treasure, the marker, the pots, its counted flag or a rival's square and clue (214ms)
      ✔ [I1.2, C2.1] one treasure dug at all 256 squares by counted books: every clue is the written rule and the marker is zero after every miss, at every distance (7524ms)
  ...
  141 passing (2m)
```

Fuzz, invariant, leak and Sepolia fork tests, on Foundry (`packages/contracts-forge`, `forge test`):

```text
[PASS] test_publicShapeIsTheSameForEverySecret() (gas: 91814125)
[PASS] test_publicShapeIsTheSameForEverySecret() (gas: 114172683)
[PASS] testFuzz_digAndFinish(uint64,uint8[6],uint8,uint8,bool,bool,uint32) (runs: 256, μ: 3971511, ~: 3602891)
[PASS] testFuzz_digClueMatchesPlainRule(uint8,uint8) (runs: 256, μ: 2364545, ~: 2364554)
[PASS] testFuzz_firstCountedHitWins(uint64[3],uint8[18],uint8[18],uint32,uint8,uint32) (runs: 256, μ: 23226098, ~: 22944796)
[PASS] invariant_bankPaymentsStagesDeposits() (runs: 256, calls: 25600, reverts: 0)
[PASS] invariant_potsWinnersStagesConservation() (runs: 256, calls: 25600, reverts: 0)
[PASS] test_settlePaysTheFinderOnTheRealToken() (gas: 7370524)
[PASS] test_strangerWhoUsesUpTheComputeMeterCannotForceADeferral() (gas: 70145617)
...
Ran 8 test suites in 128.28s (302.16s CPU time): 27 tests passed, 0 failed, 0 skipped (27 total tests)
```

The site's game logic (`packages/web`, `npm run test`):

```text
ℹ tests 188
ℹ pass 188
ℹ fail 0
```

What each suite covers, and what it does not:

| Suite | Covers | Does not cover |
| --- | --- | --- |
| Hardhat, 141 tests, 67 of them the island's | The clue rule (the plain rule for all 65,536 pairs, the encrypted path on 323 sampled pairs, and on the island one treasure dug at all 256 squares), every stage of a hunt and of a round, every revert, the money rules of both games, who may use each encrypted value, the owners' limits | Sepolia's real coprocessors and relayer |
| Foundry, 27 tests, 12 of them the island's | For each game: an invariant over 25,600 random calls and a test that a transaction looks the same from outside whatever the secret is. The solo invariant holds that the bank always covers what it owes, payments happen once and stages only move forward. The island's keeps its own record of every counted fee, pot, first counted hit, payout and stage, and holds the contract to it. Three fuzz tests, and 19 fork tests against Zama's real contracts and token on Sepolia | Decryption: a fork has no key holders |
| Site, 188 tests | The order of a player's actions in both games, padding, resume after a reload, payouts, the measured wait before a first dig, the island's counted check and the closing of a round, what the site refuses to send and how it judges a sponsored receipt, the rules of both check pages, the peek page, the hunt log and the island's public log | A real browser against Sepolia, which is done separately and by `prove-it` and `prove-island` |

Static analysis, also re-run on 6 December, over all three contracts: Slither reports 0 high-severity results (57 medium and 12 low, each read and judged a false positive for this code, 48 of them unused return values from Zama's library calls), and solhint reports 0 errors.

## What it costs

Measured from Sepolia receipts. Anyone can re-read them with `npm run measure:gas` in `packages/contracts`; it sends nothing and needs no key.

| Action | Gas | Share of Zama's per-transaction compute limit |
| --- | ---: | ---: |
| Get test money | 950,626 | 3% |
| Start a hunt | 3,473,009 | 7% |
| One dig | 1,674,206 to 1,674,230 | 8% |
| Finish and pay | 1,053,190 | 3% |
| Request the reveal | 178,828 | 0% |
| Confirm the reveal | 384,174 | 0% |
| Publish, six digs | 1,759,111 | 0% |

These figures are from hunt 2, on 16 November 2026. Zama upgraded its compute meter on Sepolia two days later, and the first four rows now cost 0.2% to 0.5% more for everyone: a dig in hunt 24 used 1,682,633 to 1,682,657 gas, still the same for a hit and a miss.

In plain terms: a whole hunt is nine transactions and about 15.5 million gas. That is roughly the gas of 740 plain ETH transfers, and most of it is the price of asking Zama's network to do arithmetic on encrypted numbers. Players pay none of it, because Privy sponsors every transaction. A hit and a miss cost the same, by design, so the gas of a dig says nothing about the square. Every number, with a link to its transaction, is in [docs/compute-costs.md](docs/compute-costs.md).

In a browser, encrypting one square takes about 12 seconds and opening a clue about 4. With the wait for a Sepolia block, a dig takes 35 to 45 seconds from press to clue.

### The shared island

Measured from Sepolia receipts between 25 November and 6 December 2026. `npm run measure:island-gas` re-reads them the same way.

| Action | Gas | Share of Zama's per-transaction compute limit |
| --- | ---: | ---: |
| Buy a book | 3,084,842 to 3,084,850 | 10% |
| One dig | 1,765,933 to 1,765,993 | 8% |
| Settle: pay the pot and open the next round | 2,623,770 to 2,623,782 | 3% |
| Request the reveal | 176,805 | 0% |
| Confirm the reveal | 384,152 | 0% |
| Publish, three digs | 908,475 | 0% |
| Sponsor a pot, one deposit | 1,112,839 | 4% |

A book played to its sixth dig is seven transactions and about 13.7 million gas, and each round adds one settle. These are plain-wallet figures. Sent through Privy, as the site sends them, each call costs about 161,000 gas more. A hit and a miss cost the same here too, and so do a counted and an uncounted book.

## Project structure

```text
packages/
  contracts/          SoloHunt, SharedIsland, Outfitter, the Hardhat tests, deploy and proof scripts
    contracts/        SoloHunt.sol, SharedIsland.sol, Outfitter.sol, lib/Clue.sol, interfaces
    test/             unit and smoke tests for each contract, the clue rule against a reference, the encrypted clue sweep
    scripts/          deploy, deploy-island, verify, prove-it, prove-reveal, prove-island, prove-island-reveal,
                      sponsor-island, seed, watch, measure-compute, measure-island, live-gas, live-gas-island, exports
    deployments/      sepolia.json, the ABI files, the replay snapshot the landing page plays
  contracts-forge/    Foundry, for both games: invariant, fuzz, the leak tests, Sepolia fork tests
  web/                the site (Next.js): landing page, both games, both check pages, peek and docs
    src/lib/game/     both games' browser logic and its tests
    src/components/   the island, the play, check, round and peek screens, the landing sections
    content/docs/     the 17 pages of the docs
security/             37 attack scripts against the live contracts, with their saved output
tools/odds/           the exact odds: a solver for best play, checked against brute force
docs/
  security/threat-model.md   the threat model and the standards the code is held to
  compute-costs.md           gas and compute for every action, with sources
ARCHITECTURE.md       every address, read, write, event and error a client needs
```

## Tech stack

| Layer | What | Version |
| --- | --- | --- |
| Confidential computing | Zama Protocol: `@fhevm/solidity` on chain, `@zama-fhe/sdk` in the browser | 0.13.4, 3.7.2 |
| Confidential token | cUSDT, an ERC-7984 wrapper built on OpenZeppelin Confidential Contracts | 0.5.3 |
| Contracts | Solidity, OpenZeppelin Contracts | 0.8.27, 5.6.1 |
| Contract tooling | Hardhat with Zama's plugin, Foundry with `@fhevm/forge`, Slither, solhint | 3.22.0, 1.8.6 |
| Wallet and fees | Privy: guest and social sign-in, embedded wallet, sponsored transactions | `@privy-io/react-auth` 3.51.4 |
| Site | Next.js, React, TypeScript, Tailwind CSS | 16.4.6, 19.3.1, 7.0.2, 4.3.5 |
| Chain access | viem | 2.57.19 |
| 3D | three.js with React Three Fiber | 0.187.0, 9.8.2 |
| Docs | Fumadocs, Mermaid | 16.19.7, 12.3.0 |

Every dependency is pinned to an exact version.

## Security

Soodu has not been audited by a third party. What it has:

- A written threat model, [docs/security/threat-model.md](docs/security/threat-model.md), with the standards the code is held to. They were written before any contract code existed.
- 37 attack scripts in [`security/`](security/README.md), five of them for the shared island, that take those standards one by one against the live contracts, and against a local fork of Sepolia where an attacker contract is needed. The last run of each ended with 322 attacks refused, 382 checks held and no successful attack. Six things are marked as not tested, each with its reason. 35 of the 37 were last run on 6 and 7 December 2026, in two sittings. The other two each win a real island round and take its pot, so they stand as they ran on 25 November 2026, against the same deployed contract. Every script's saved output is in `security/results/`.
- The `prove-it` and `prove-island` commands above, which anyone can run.
- A daily read-only check, `npm run watch:live` in `packages/contracts`, run by GitHub Actions (the second badge at the top). It fails if new hunts or new books are paused, the bank runs low, no round is open on the island, a won pot is still waiting for its winner, Zama's compute meter switches on an allowlist without the game, the island or cUSDT on it, or a value that must still be sealed becomes publicly decryptable.
- The peek page, which runs the central attack in a visitor's own browser.

This is a self-audit by the team that wrote the code. It is not an independent audit.

### Limits we know about

- Zama's protocol is trusted as it is: its key holders, its coprocessors, its relayer and its random number generator. Soodu inherits every assumption they carry.
- cUSDT is Zama's token. Its operators can pause it, block addresses, upgrade it, and open balances and transfer amounts.
- Zama's compute meter on Sepolia has an allowlist that is switched off today. Switched on without the game listed, it would stop starts and digs until Zama listed it; the game cannot be upgraded to adapt.
- Who plays and when is public. The six-dig padding hides how a hunt went, not that it happened. On the shared island, who bought a book, how many digs each book has made and the win itself are public by design.
- The shared island is a race. A script digs faster than a person, one person can hold many books, and players can share clues outside the game. When two hits land in the same block, the block's proposer decided which came first, without being able to see which digs were hits.
- With wallet popups off, the site signs for the embedded wallets it serves. The site limits what it will sign, and the wallets hold test money only.
- The game has never held real money.

The full list is in the threat model and on the [security page of the docs](https://soodu.vercel.app/docs/security).

## Licence

[MIT](LICENSE)

## Acknowledgments

- [Zama](https://www.zama.org) for the Zama Protocol and FHEVM: the encrypted types, the on-chain randomness, the access list, the signed public decryption, the relayer SDK and the Sepolia cUSDT that this game is built on.
- [OpenZeppelin](https://www.openzeppelin.com) for Confidential Contracts and the ERC-7984 token standard.
- [Privy](https://www.privy.io) for the embedded wallet and sponsored transactions that let a visitor play with nothing installed.
- [Bruno Simon](https://bruno-simon.com), whose portfolio was the reference for the island's toy-like look.
