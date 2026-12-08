# Stipend Guard

**An accountable spending layer for AI agents on Concordium.** The agent can buy things with x402, but it **cannot sign a payment itself**. Every payment is checked by Guard against a spending mandate **signed by the agent's identity-verified owner**, paid only to **registered, verified payees**, recorded **before** it is signed, and proven against the chain afterwards.

> Built solo for the Encode × Concordium **"Make your Agents Accountable"** hackathon (November–December 2026).
> Repository: [Stipend-Guard](<https://github.com/Shourya4641/Stipend-Guard>) · Demo video: [Stipend-Guard Demo Video](<https://youtu.be/C8A-IpigevQ>)

---

## Contents

- [The problem](#the-problem)
- [What Stipend Guard does](#what-stipend-guard-does)
- [For judges: how to check it](#for-judges-how-to-check-it)
- [Proof on Concordium testnet](#proof-on-concordium-testnet)
- [How it works](#how-it-works)
- [Concordium components used](#concordium-components-used)
- [Design decisions worth knowing](#design-decisions-worth-knowing)
- [What Stipend didn't cover](#what-stipend-didnt-cover)
- [Repository layout](#repository-layout)
- [Tests](#tests)
- [Known limitations](#known-limitations) · [Path to production](#path-to-production) · [Credits](#credits)

---

## The problem

AI agents with funded wallets can be talked into paying. A prompt-injected instruction does not need to steal the key: it only needs the agent to *sign the wrong payment*. A spending limit that lives inside the agent's own process does not help either, because a compromised agent can switch it off.

And when something does go wrong, today's agent payments rarely answer the questions that matter:

- **Who authorised this agent to spend, and how much?**
- **Was the payee who it claimed to be?**
- **What exactly happened to each payment?**

## What Stipend Guard does

| Guarantee | How |
|---|---|
| **The agent holds no key** | Guard holds the agent account's key and is the only process that can sign. The agent asks Guard over HTTP and gets a signed payload, or a refusal with a reason. |
| **A verified human sets the limits** | The owner signs a *mandate* (per-payment cap, rolling window cap, allowed assets, payee rule, expiry) with their Concordium account, in their wallet. Guard verifies the signature against the owner's **on-chain keys** and refuses to pay without a valid mandate. |
| **Payees are who they claim to be** | Sellers advertise their Agent Registry badge. Guard checks the badge is valid **and** that the badge's registered wallet **is** the `payTo` address. A look-alike that copies a real badge is refused. |
| **Every payment is accountable** | A ledger row is written **before** signing. The outcome is later decided from **finalized chain state**, never from the agent's report. The owner sees every payment, every refusal and which mandate allowed it. |

---

## For judges: how to check it

There are three levels, from five minutes with no setup to the full flow on your own testnet accounts.

### Level 1: run the tests (no accounts, no network)

```bash
git clone https://github.com/Shourya4641/Stipend-Guard && cd Stipend-Guard
npm install
npm test            # 152 tests
npm run typecheck
```

The ledger and mandate tests apply the project's **real migrations** to PGlite (Postgres compiled to WebAssembly, in-process), so no database or chain is needed.

### Level 2: verify the on-chain claims (no setup)

Both agents are registered in the testnet Agent Registry. Anyone can check them:

```bash
# Guard's agent (token 1544) and the demo seller (token 1586): expect "badge_valid": true and "issues": []
curl -s https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9U3BXncULfCD3cgxTN
curl -s https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9Uq9kuhRKWSBkjvnVn

# The seller's registered payment wallet: expect 4G4EM5rG… (the same lookup Guard does before it signs)
curl -s -X POST https://agent-registry-mcp.concordium.com/mcp \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_agent_wallet","arguments":{"network":"testnet","token_id":1586}}}'
```

Each agent card is pinned on chain by its SHA-256 (`hash_matches_on_chain: true` in the response), so editing the hosted card would break the badge.

The payment transactions in [Proof on Concordium testnet](#proof-on-concordium-testnet) open on CCDExplorer: each shows the agent as sender, the facilitator as sponsor (the agent pays no fee) and the transfer to the registered seller.

### Level 3: run the full flow on your own testnet accounts

You run Guard, the two demo sellers and the agent on your machine. Payments settle on Concordium testnet through the public x402 facilitator.

#### What you need

- **Docker** (or Node 24+ plus Docker for Postgres).
- The **Concordium Wallet for Web** browser extension, switched to **testnet**.
- **Two testnet accounts** created in that wallet (each testnet account is created under a test identity):
  - an **owner** account: it signs the mandate in the browser;
  - an **agent** account: Guard holds its key. Payments are **sponsored**, so it needs no CCD for fees, only the amount it pays (a few CCD is plenty). Use the wallet's testnet CCD request to fund it.
- The agent account's **exported key file** (in the wallet: export the account's private key / wallet export file).

> **Why you pay in CCD, not `hh-WRNT`.** The author's runs used a testnet token (`hh-WRNT`) that your account won't hold. Set `SELLER_ASSET=CCD` and you pay the same 1000 atomic units (0.001 CCD) instead.
>
> **You don't need your own seller.** The demo seller only holds an *address*. Keep the default `SELLER_PAY_TO` (the author's registered seller, token 1586): your agent then pays a genuinely registered agent, and the payee check passes for real.

#### Step 1: configure

```bash
git clone https://github.com/Shourya4641/Stipend-Guard && cd Stipend-Guard
mkdir -p secrets
cp /path/to/<your-agent-account>.export secrets/agent.export   # never committed, never baked into an image
cp .env.example .env
```

Edit `.env`:

```
OWNER_ADDRESS=<your owner account address>     # REQUIRED: the mandate page pre-fills it
SELLER_ASSET=CCD                               # pay in CCD
```

`OWNER_ADDRESS` matters: the mandate must name the account that signs it, or Guard rejects it as `signer_not_owner`.

#### Step 2: start everything

```bash
docker compose up --build
```

You should see:

```
[seller]     :4021  payTo 4G4EM5rG…  badge JyP9Uq9kuhRKWSBkjvnVn
[look-alike] :4022  payTo 3Y7Doqc3…  badge JyP9Uq9kuhRKWSBkjvnVn (copied)
[guard] no mandate yet: refusing all payments until the owner signs one at /owner
[guard] listening on :3100, signing for agent <your agent address>
```

*Without Docker:* `npm install`, `docker compose up -d db`, set `AGENT_WALLET_EXPORT_PATH=./secrets/agent.export` in `.env`, then `npm run guard` and `npm run seller` in two terminals, and use `npm run agent` instead of `docker compose run --rm agent` below.

#### Step 3: check Guard refuses without a mandate

```bash
docker compose run --rm agent
```

Expected: `Guard REFUSED: no_valid_mandate`. Nothing is signed.

#### Step 4: sign the mandate as the owner

1. Open **http://localhost:3100/owner** in the browser with the wallet (owner account selected).
2. The text box shows the mandate Guard will enforce. **Change `"asset": "hh-WRNT"` to `"asset": "CCD"`.** Leave the rest (2000 per payment, 5000 per hour, `registered-only` payees).
3. Click **Connect wallet & sign**, allow the site, and approve the signature in the wallet popup.

Expected on the page: `"ok": true, "version": 2`. Guard logs `[guard] /mandate ACCEPTED v2 (saved)`.

Open **http://localhost:3100/owner/statement** in another tab and keep it visible: it refreshes every 5 seconds.

#### Step 5: run the scenarios

| # | Command | What you should see |
|---|---|---|
| 1 | `docker compose run --rm agent` | Guard's reasoning (mandate ✓, chain ✓, policy ✓, payee ✓, build ✓, record ✓, sign ✓), the seller returns 200, and **`Guard: #1 confirmed on chain`**. A CCDExplorer link is printed. In the seller's log (`docker compose logs -f seller`), the facilitator's verdict shows `"isValid":true` and recognises the payer as registered agent **1544**. |
| 2 | `docker compose run --rm -e SELLER_URL=http://seller:4022/weather agent` | **`REFUSED: payee_wallet_mismatch`**: the look-alike copied the real badge, but that badge's wallet is not its `payTo`. **No ledger row**, nothing signed. The refusal's `detail` names both addresses: the badge's wallet (`4G4EM5rG…`) and the requested `payTo`. By default the look-alike's `payTo` is the author's own owner account (`3Y7Doqc3…`, override with `LOOKALIKE_PAY_TO`), not a third party's. |
| 3 | `docker compose run --rm -e ABANDON=1 agent` | Guard signs, then the agent "crashes" before paying. The row shows `pending`. About 5½ minutes later Guard logs **`reconciler #… expired by chain time; budget released`** and the row turns `expired` by itself. |
| 4 | `docker compose run --rm agent` (right after 3) | The new payment **reuses the expired payment's nonce** (see the `build` line) and is confirmed. |
| 5 | Repeat scenario 1 until the window total would pass 5000 | **`REFUSED: window_cap`**, marked "may succeed later": budget returns as payments age out of the 1-hour window. |
| 6 | Stop Guard (`Ctrl+C`) and `docker compose up` again | Guard logs **`mandate v2 active`**: the stored mandate is re-verified against the owner's on-chain keys at startup. |

The statement page shows each decision with its full trace (refusals included), the window bar filling up, each payment's state, and CCDExplorer links.

#### Optional checks

- **Tamper with a mandate:** on `/owner`, sign, then try to resubmit after editing a cap in the browser's network tools: `bad_signature`. Sign an *older* version number: `stale_version`.
- **Turn off the payee rule:** sign a new mandate (version 3) with `"payees": "any"`; the look-alike is then paid (still within the caps). This is the owner's choice, by design.

#### Troubleshooting

| Symptom | Cause |
|---|---|
| `signer_not_owner` when signing | `OWNER_ADDRESS` in `.env` is not the account you signed with. Fix it and restart Guard. |
| Guard can't read the key (`EACCES`) | The key file's owner doesn't match the container user (uid 1000). `chmod 644 secrets/agent.export` or change its owner. |
| `asset_not_allowed` | The mandate still says `hh-WRNT` while the seller charges `CCD` (or the other way round). |
| `payee_check_unavailable` | The Agent Registry service timed out or rate-limited the request. Guard **fails closed**; retry shortly. |
| The seller returns `402 {"error":"invalid_payload"}` after Guard signed | The facilitator refused the payment. Its real reason is printed in the seller's log as `[facilitator verify] {...}`: run `docker compose logs seller`. Common causes: an insufficient agent balance, the facilitator's daily limits, or the case below. A refused verify submits nothing and costs nothing. |
| `invalidMessage: "the token does not allow this transfer (allow or deny list): Received HTTP status code 502"` | The facilitator's connection to its Concordium node failed (HTTP 502) during its token check, and it reports that as an allow/deny-list refusal. `hh-WRNT` has no allow or deny list. Nothing was submitted. Wait for the reconciler (next row), then retry, or set `FACILITATOR_URL=https://concordium-facilitator.onrender.com` in `.env` and run `docker compose up -d --force-recreate seller`. CCD payments skip this check. |
| `REFUSED: payment_in_flight` right after a failed payment | Expected. Guard can't know the payment was refused, so it counts it as pending until its expiry passes on chain (about 5 minutes). Wait for `reconciler #… expired by chain time` in Guard's log, then retry. |
| `Concordium Wallet for Web not found` on `/owner` | Install the Concordium Wallet for Web, switch it to testnet, and serve the page from `localhost` (not `file://`). |

---

## Proof on Concordium testnet

| What | Where |
|---|---|
| Guard's agent, registered in CIS-8004 | token **1544**, badge `JyP9U3BXncULfCD3cgxTN`, `badge_valid: true` |
| Demo seller, registered in CIS-8004 | token **1586**, badge `JyP9Uq9kuhRKWSBkjvnVn`, `badge_valid: true` |
| Agent registration / card pinned | `6d2bdca1c5986b9cb55a843b15bf868473b97a2084c7c3081e5a09f71a620b05` / `b7c4b1964bf420cf81df8820497ac22c14b5000c9de79ea826b830b5c8d28541` |
| Seller registration / card pinned | `f083079c8c949d90e92b8716646a42e84b146076dde0d6c13c27bbf2f432dce2` / `7f09fd22fab85f91d5f2c37e3355b7adb1aadb6ba8ae776a1427cf84a655d638` |
| Guard-signed, sponsored x402 payments (hh-WRNT) | [`f0fadf89…`](https://ccdexplorer.io/testnet/transaction/f0fadf892425afa806e55b3eebb76e3c3e4a6b9e9b11a6490d928a9c7eb28c09), [`485ff381…`](https://ccdexplorer.io/testnet/transaction/485ff381ddf6f5617e604845dcafcd5bc0dacc6acafd3c461933211ddd2f8227), [`06847290…`](https://ccdexplorer.io/testnet/transaction/06847290c9564541935b8efd26530e8c91d8d73a4ba56702d4209d05dcb96674) |
| Guard-signed CCD payment, run in Docker | [`71e6b4c0…`](https://ccdexplorer.io/testnet/transaction/71e6b4c0f69ceb61a5cb8495dc478ac658aab35a7a5f0f00c2e4b733dce4713f) |
| The facilitator independently recognises the payer | its verify/settle response reports `concordium-agent: owns-agents`, token **1544**, `badgeValid: true` |
| Registry contracts (testnet) | CIS-8004 `<12802,0>`, CIS-8 `<12801,0>` |

---

## How it works

![How a Stipend Guard payment flows](architecture.svg)

### The `/pay` order (the order is a safety property)

1. **Mandate:** the owner-signed mandate for this agent and network. None → refuse everything.
2. **Finalized facts:** next nonce and block time, read **at one finalized block hash**.
3. **Settle the previous payment:** `pending` → refuse ("one in flight"); `expired` → free its nonce; `landed` → verify the receipt; `inconsistent` → alarm.
4. **Spend in the window**, for this asset.
5. **Policy:** agent, network, expiry, asset, per-payment cap, window cap.
6. **Payee identity**, if the mandate says `registered-only`.
7. **Build** the unsigned sponsored transaction (finalized nonce, Guard's own expiry).
8. **Record the intent** in the ledger.
9. **Sign.**

Two hard rules: **decide before record** (a refused payment writes no row and consumes no budget) and **record before sign** (no signature can exist without a ledger row).

### Resolving a signed payment

Guard never trusts the agent's report of what happened. It reads the account's **finalized** next nonce and the **finalized** block time, at the same block:

| Chain says | State |
|---|---|
| next nonce **>** ours | **landed**: the receipt then decides `confirmed` / `failed` / `landed_unverified` |
| next nonce **=** ours, block time **≤** our expiry | **pending**: never re-sign |
| next nonce **=** ours, block time **>** our expiry | **expired**: the nonce is free again |
| next nonce **<** ours | **inconsistent**: Guard's own bookkeeping is wrong, so alarm |

Three paths resolve payments, all through the same code: the agent's `POST /receipt` right after settling, the next `/pay`, and a **30-second reconciler** (expired payments immediately; landed ones after a 2-minute grace period so the receipt can arrive first). A compare-and-set (`UPDATE … WHERE state = 'pending'`) means exactly one of them wins.

---

## Concordium components used

- **Concordium ID / account signatures:** the owner signs the mandate with their identity-backed account (`signMessage`, in the Concordium Wallet for Web); Guard verifies it with `verifyMessageSignature` against the account's keys at the last finalized block.
- **Agent Registry (CIS-8004):** both agents are registered with byte-exact Agent Cards (`x402Support: true`, Concordium badge extension), pinned by SHA-256. Guard verifies payees through the hosted MCP service (`/v1/check-badge`, `get_agent_wallet`).
- **x402 with sponsored transactions (Protocol 10):** Guard builds and signs sponsored V1 transfers itself, in the exact `@x402/concordium` payload format, so it controls the nonce and expiry. The facilitator pays the fee; the agent holds no CCD for fees.
- **Protocol-level tokens (PLT):** the author's runs pay in a testnet PLT (`hh-WRNT`, 6 decimals), with decimals read from the chain, never from the 402. CCD works the same way.
- **Finalized chain state over gRPC** (`@concordium/web-sdk` v12): every decision about a payment's outcome uses finalized data only.

---

## Design decisions worth knowing

- **The ledger records what Guard intended; the chain records what happened.** Verification compares the two; the ledger never overrides the chain.
- **"Foreign" means *our account did something Guard never signed*,** not "a receipt didn't match". A bad receipt discredits the receipt, not the chain, so it is flagged (`invalid_receipt`) instead of raising a false alarm.
- **Fail closed.** If Guard cannot prove something (registry unreachable, rate-limited, unknown reply shape), it refuses, with `retryableLater` set where waiting can help.
- **Answers are returns, accidents are throws.** Refusals are structured answers; a database or node outage is an error that stops the request before anything is signed.
- **The database enforces the races.** Partial unique indexes guarantee one payment in flight per agent, one live row per nonce (expired nonces may be reused) and one ledger row per receipt. The mandate version can only increase, in a single conditional upsert.
- **Check the seal before reading the letter.** A mandate's signature is verified on the exact signed bytes *before* the JSON is parsed. The signed text carries a type tag, Guard ID, agent, network and version, so a signature cannot be replayed to another Guard, agent or network, or brought back after a newer mandate.
- **The owner chooses the payee rule** (`registered-only` or `any`), because most x402 sellers are not registered yet.
- **Untrusted text is escaped** before it reaches the owner pages, since seller-controlled fields could otherwise inject script.
- **Role boundaries are tested.** A test fails if `agent/` or `seller/` ever imports from `guard/` (or each other). In Docker, the key is mounted into the Guard container only.

---

## What Stipend didn't cover

Stipend Guard grew out of [Stipend](<https://github.com/Shourya4641/Stipend>), my earlier Solana x402 project (spend-limited agent wallets with failure-safe settlement). When this hackathon came up, I wanted to build on x402 again and close the gaps Stipend had listed for itself, then add the accountability layer it never had.

| Stipend's gap | In Stipend Guard |
|---|---|
| Pending payments had no reconciler | A 30-second reconciler resolves expired and landed payments; the agent's `/receipt` confirms payments immediately |
| The rolling-window check was not atomic | One payment in flight per agent is enforced by a partial unique index; resolution is a compare-and-set |
| Spending limits were set by whoever ran the server | Limits come from a mandate **signed by the agent's owner**, verified on chain, with replay protection |
| No identity for the agent or the payee | Both are registered in the Concordium Agent Registry; payees are verified before signing |
| The agent's outcome reports were part of the flow | Every outcome is decided from finalized chain state; receipts are hints that are checked |

---

## Repository layout

```
src/guard/    Holds the agent's key. /pay, /receipt, /mandate, owner pages, ledger, reconciler.
src/agent/    The buying agent. No key; talks to Guard over HTTP.
src/seller/   Demo x402 merchants: the registered seller (:4021) and a look-alike (:4022).
src/shared/   Pure rules: classify, verifyLanded, enums.
src/tools/    Operator scripts for the Agent Registry (register, build card, pin card).
src/harness/  Manual testnet probes.
drizzle/      SQL migrations (the real definition of the database).
```

---

## Tests

**152 tests** (`node:test`), covering:

- the payment classification table, including the boundary where block time equals expiry;
- the policy (caps, window, expiry, per-asset limits);
- payee verification (valid, look-alike, revoked, unknown, wrong registry, service down);
- mandate acceptance: tampered amounts, whitespace-only changes, wrong signer, wrong agent/network/Guard, expired, garbage signatures, stale versions, and two concurrent submissions (exactly one wins);
- the `/pay` order: a snapshot taken *at the moment of signing* proves the ledger row already exists;
- receipts, the reconciler and the race between them (exactly one resolution);
- the ledger's partial unique indexes and CHECK constraints against real migrations (PGlite);
- role boundaries.

---

## Known limitations

- **Runs locally** (Docker or Node). It was not deployed; the agent's key is a file on the operator's machine, mounted only into Guard.
- **Receipts are matched by content, not nonce.** The finalized transaction summary has no nonce field; a replayed receipt is stopped by a unique index instead. A leaked key combined with an unused, identical-content receipt is not detected.
- **True "foreign" detection is not implemented** (alarming when the agent's account does something Guard never signed).
- **Registry admin transactions were sent from the agent's own account, outside Guard** (registration and card pinning). Guard copes because it always reads the finalized nonce.
- **The agent NFT is owned by the agent account** (so `agentWallet` was set automatically), not by the owner account.
- **One account means one payment in flight**: roughly one payment per finalization.
- **The decisions feed (including refusals) is kept in memory** and is lost on restart.
- **The owner pages have no login.**
- **Depends on hosted services:** the Agent Registry MCP service and a public x402 facilitator, which is sometimes unavailable (for example intermittent HTTP 502s from its node during testing). Guard fails safe when that happens: the payment stays pending and is released by the reconciler, never signed twice. Testnet identities are test identities.

## Path to production

- Agent key in a **KMS/HSM** (AWS KMS and Google Cloud KMS can sign Ed25519 and import an existing key), with Guard's caps checked before every signing call.
- **Foreign-transaction alarm** by scanning the agent's finalized transactions (or an indexer) and freezing the agent on anything Guard never signed.
- **Persist refusals** as part of the audit record.
- **Owner ownership of the agent NFT** (transfer + `setAgentWallet`), and registry transactions submitted by Guard itself.
- **Owner login** for the mandate and statement pages.
- **Payee allow-lists and per-payee caps**, alongside `registered-only` / `any`.
- **An account pool** under one mandate for parallel payments.
- **Anchor the mandate hash on chain** in the agent's registry metadata.
- Deploy Guard, the seller and the owner pages as separate services.

---

## Credits

- **[Stipend](<https://github.com/Shourya4641/Stipend>):** my earlier Solana x402 project; its five-state settlement model, intent-before-broadcast ledger and spend-window logic are the foundation this project builds on.
- **The independent Concordium x402 facilitator** by **Fizzl13** ([`concordium-facilitator`](https://github.com/Fizzl13/x402-examples)), used to verify, sponsor and settle every payment on testnet, and whose identity checks and documentation clarified how sellers advertise their agents.
- **The x402 Foundation** and the **`@x402/concordium`** package (client, server and facilitator for Concordium's sponsored transactions).
- **Concordium:** `@concordium/web-sdk`, the Agent Registry contracts, Agent Card format, MCP service and documentation.
- **Encode Club** and **Concordium** for running the Trusted Agents hackathon.
- Fellow hackathon builders whose public notes documented Agent Registry details (for example `arome3/signet` and `DSP-AID/concordium-agent-registry-pack`).

## License

MIT. See [LICENSE](LICENSE).
