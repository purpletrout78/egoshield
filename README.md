# EgoShield

**Privacy-First POV Robotics Data Marketplace on BNB Smart Chain**  
*Powered by `EgoShieldPool.sol` V2, AnomaPay SDK v2, Nym 3-Hop Mixnet, Gemini Vision & WebCrypto*

EgoShield is a standalone privacy protocol enabling household contributors to record first-person (POV) manipulation datasets for robotics and Vision-Language-Action (VLA) AI models while simultaneously protecting **household biometric/audio/EXIF privacy**, **network/IP metadata**, **contributor payout privacy**, and **robotics lab R&D confidentiality**.

- **On-Device Privacy Shield:** Real-time HTML5 `<canvas>` face mosaic (`FaceDetector` + cross-browser YCbCr fallback), hard `audio: false` capture, and EXIF/GPS stripping before encoding.
- **Fair-Exchange Asymmetric Key Custody & Fail-Closed RPC Gate:** Client-side WebCrypto **AES-256-GCM** clip encryption + **RSA-OAEP-256 (2048-bit)** Lab key wrapping, gated server-side by HTTP `402`/`403` and live on-chain `EgoShieldPool.isNullifierUsed(...)` verification that **strictly fails closed (`503`)** on RPC outages.
- **Cryptographic API Hardening & Strict Private-Only Storage:** **Zero hardcoded Lab signing private keys in the repository**; multi-Lab browser-local **ECDSA P-256** key registration (`POST /api/labs/register-key`) with per-bounty key isolation (`403` cross-Lab approval block); device-bound **ECDSA P-256** signed contributor requests; disabled client-side mutation routes (`PATCH /api/submissions` & `POST /api/receipts` -> `403`); mandatory **Lab-approval-first Bilateral Fair Exchange** (`POST /api/relayer-settle` -> `403` without `labApprovedAt`); **durable cross-instance per-submission settlement locks** (`approving -> broadcast_pending -> settled`) + **deterministic non-timestamp settlement nullifiers**; **durable cross-instance per-receipt withdrawal locks** (`reserved -> broadcast_pending -> confirmed`) + **fail-closed abandoned lock reconciliation** (`POST /api/relayer-withdraw/reconcile`); **atomic cross-instance daily withdrawal quota accounting** (`429`); and strict private-only Vercel Blob storage with zero public downgrade.
- **3-Hop Nym Sphinx Mixnet:** Real browser WASM mixnet commitment routing with verified decrypted round-trip echo proofs, zero-IP server invariants, and live leak detection.
- **100% Walletless Shielded Payouts & Pooled Native Escrow:** Local 4-key **AnomaPay SDK v2** keyring (`135`-byte CRC32 Base58 `PayAddress`), PBKDF2-SHA256 + AES-256-GCM encrypted backup/restore, gasless BNB Smart Chain pooled settlement, and native `tBNB` escrow cash-out via `EgoShieldPool.unshieldPayout`.

---

## Live Verified Smart Contract (`EgoShieldPool.sol` V2)

`EgoShieldPool.sol` V2 is deployed and Exact-Match verified on **BNB Smart Chain Testnet (Chain ID `97` / `0x61`)**, holding real native `tBNB` pooled escrow custody, confidential bounty commitments, replay-resistant settlement nullifiers, and reentrancy-guarded native payout unshielding.

| Parameter | Value |
| --- | --- |
| **Network** | BNB Smart Chain Testnet (`Chain ID 97` / `0x61`) |
| **Contract Address** | [`0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6`](https://testnet.bscscan.com/address/0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6) |
| **Deployment Tx** | [`0x3c4d0562a90ff991a0bbf450e34f7c28cfa0dd977b06652f23173dde9077643d`](https://testnet.bscscan.com/tx/0x3c4d0562a90ff991a0bbf450e34f7c28cfa0dd977b06652f23173dde9077643d) (Block `151632337`) |
| **Source Verification** | **Exact Match Verified** on [Sourcify (`matchId: 64518840`)](https://repo.sourcify.dev/97/0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6) & [BscScan Testnet](https://testnet.bscscan.com/address/0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6#code) |
| **Compiler** | Solidity `0.9.0+commit.e1c1dafd` (`optimizer: 200`, `evmVersion: paris`, `5,318` bytes) |
| **Live Genesis Escrow** | **`0.006 tBNB`** locked directly in contract custody (`0.002 tBNB` across each of 3 genesis bounties) |
| **Write / Payable Functions** | `receive()`, `registerBountyCommitment(bytes32,bytes32,uint64,uint32)`, `fundBounty(bytes32)`, `settleShieldedBatch(bytes32,bytes32,bytes32,uint16)`, `unshieldPayout(bytes32,address,uint256)` |
| **View / Audit Functions** | `isNullifierUsed(bytes32)`, `isWithdrawalNullifierUsed(bytes32)`, `getPoolStats()`, `getEscrowStats()`, `getBounty(bytes32)`, `getSettlement(bytes32)`, `getRecentSettlementNullifiers(uint256)`, `getRecentBountyIds(uint256)`, `operator()` |
| **Security Guards** | `onlyOperator` (`Unauthorized`), `nonReentrant` (`ReentrancyBlocked`), dual nullifier maps (`NullifierAlreadyUsed`, `WithdrawalNullifierAlreadyUsed`), solvency check (`InsufficientEscrow`), strict `relayer`-only settlement invariant |

### Live Funded Genesis Bounties (`0.006 tBNB` Escrowed)

| Bounty ID | Task & Pseudonymous Lab | Rate / Target | Escrowed | On-Chain Registration Tx |
| --- | --- | --- | --- | --- |
| `task_laundry_01` | Folding Mixed Laundry (`Confidential Lab #04`) | `$0.55/min` · `120 min` | `0.002 tBNB` | [`0x1c22da9d...f84367`](https://testnet.bscscan.com/tx/0x1c22da9d3a5f68a00c6757434aee8d41dfaab1198694b8534494f24fe4f84367) (Block `151632347`) |
| `task_dishwashing_02` | Dishwashing & Sink Prep (`Confidential Lab #09`) | `$0.62/min` · `90 min` | `0.002 tBNB` | [`0xc77c4ad7...0a2816`](https://testnet.bscscan.com/tx/0xc77c4ad7e33bc707c42b5202630d6efd24d00e0caceb799607673713670a2816) (Block `151632358`) |
| `task_workbench_04` | Hand-Tool Workbench Assembly (`Confidential Lab #11`) | `$0.75/min` · `80 min` | `0.002 tBNB` | [`0xaff89b0a...eca178`](https://testnet.bscscan.com/tx/0xaff89b0a86403596d3b44e86f0aea836d6b214ed64eed7e6466f97b5bfeca178) (Block `151632368`) |

---

## 5-Stage Privacy & Fair-Exchange Pipeline

### 1. On-Device Visual, Audio & Metadata Redaction
- Implemented in [`src/components/PovRecorderStudio.tsx`](src/components/PovRecorderStudio.tsx) and [`src/lib/face-shield.ts`](src/lib/face-shield.ts).
- Combines native browser `FaceDetector` with a zero-dependency **ITU-R BT.601 YCbCr skin-chrominance cluster detector** (Safari/Firefox ready, zero external ML CDN downloads), EMA temporal smoothing, a `400ms` hold window, and an upper-frame privacy guard (`upper_guard`, top `14%`).
- Burns `14px` mosaic pixelation directly onto the `960×540` `<canvas>` *before* encoding, enforces `audio: false` at `getUserMedia` capture, strips camera EXIF/GPS metadata through canvas re-encoding, and provides both a **Demo POV Simulator** and **Desktop → Mobile QR Handoff** (`?mode=camera`).
- **Honest Face-Shield Limits:** On browsers without native `FaceDetector` (Safari, iOS Safari, Firefox), redaction relies on heuristic BT.601 YCbCr skin-chrominance clustering in the upper `72%` of the frame. Harsh backlighting, dim shadows (`Y <= 60`), strong warm/colored lighting shifts, steep profile angles, small reflective mirrors, or faces entering the lower `28%` hand-manipulation zone can cause **false negatives** (while warm tan background surfaces may trigger occasional false positives). Vision QA (`piiSafe`) provides a second check before upload, and a same-origin neural detector (ONNX/WebGPU BlazeFace/SCRFD) is planned for V3.

### 2. Server-Proxied Gemini Vision AI Chore & PII QA
- Implemented in [`src/app/api/verify-clip/route.ts`](src/app/api/verify-clip/route.ts).
- Samples up to `4` small JPEG frames (`384×216`) strictly from the **already-redacted `<canvas>`** and proxies them server-side to **Gemini Vision** (`gemini-2.5-flash` / `gemini-2.0-flash`, optional **OpenAI** `gpt-4o-mini` fallback, or local heuristic QA).
- Verifies both task authenticity (`matchesTask`) and absence of unblurred faces (`piiSafe`) with a `55` confidence gate, blocking off-task or PII-unsafe clips before upload while keeping contributor IPs completely isolated from AI providers.

### 3. AES-256-GCM Encryption, RSA-OAEP-256 Lab Key Custody & Fail-Closed Fair Exchange
- Implemented in [`src/lib/crypto.ts`](src/lib/crypto.ts), [`src/lib/lab-keys.ts`](src/lib/lab-keys.ts), [`src/app/api/submissions/route.ts`](src/app/api/submissions/route.ts), [`src/app/api/clips/[id]/key/route.ts`](src/app/api/clips/[id]/key/route.ts), and [`src/lib/server-store.ts`](src/lib/server-store.ts).
- Encrypts each verified clip in-browser with a fresh **AES-256-GCM** key and `12`-byte CSPRNG IV, commits `SHA-256(ciphertext)`, and uploads the opaque `.enc` file via `POST /api/clips` to **strictly private-only Vercel Blob** (`access: "private"`, refusing public-store downgrade with HTTP `503`).
- Wraps the raw `32`-byte AES key using **RSA-OAEP-256 (`2048`-bit)** under the Robotics Lab's public JWK.
- **Fair-Exchange Enforcement:** `sanitizeSubmissionForClient` unconditionally strips `wrappedKeyBase64` from all `/api/submissions` responses (`keyEscrowed: true`). `GET /api/clips/[id]/key` enforces **HTTP `402 Payment Required`** prior to settlement, **HTTP `403 Forbidden`** if no matching settlement receipt or burned on-chain nullifier exists, and **strictly fails closed with HTTP `503 Service Unavailable`** (`locked: true`) if BSC Testnet RPC is unreachable—never releasing a key without live `EgoShieldPool.isNullifierUsed(...)` confirmation.

### 4. Nym 3-Hop Sphinx Mixnet Routing & Leak Detection
- Implemented in [`src/lib/nym-client.ts`](src/lib/nym-client.ts), `src/lib/nym-audit.ts`, and `NymAuditPanel` inside [`/payouts`](src/app/payouts/page.tsx).
- Connects a browser WASM singleton (`@nymproject/sdk-full-fat`) to the live Nym Mixnet, extracts the real Gateway ID, dispatches a 3-hop Sphinx-encrypted commitment packet (`egoshield_pov_commit`), and verifies a real decrypted round-trip echo (`sphinxEchoVerified`, exact `latencyMs`, `zeroIpStored: true`).
- Reports unreachable gateways honestly (`gateway-unreachable`, never synthetic addresses), enforces a zero-IP-header invariant across all 13 API routes, and exposes an interactive runtime leak detector + simulated bypass probe in `/payouts`.

### 5. Walletless AnomaPay SDK v2 Keyring, Pooled `EgoShieldPool` V2 Escrow & Exact Architecture Boundary
- Implemented in [`src/lib/privacy-wallet.ts`](src/lib/privacy-wallet.ts), [`src/lib/auth-signature.ts`](src/lib/auth-signature.ts), [`src/components/AnomaVerifier.tsx`](src/components/AnomaVerifier.tsx), [`src/app/api/relayer-settle/route.ts`](src/app/api/relayer-settle/route.ts), and [`src/app/api/relayer-withdraw/route.ts`](src/app/api/relayer-withdraw/route.ts).
- **Exact AnomaPay SDK v2 vs. BNB Smart Chain Boundary:**
  - **`@anomaorg/anoma-app-sdk` (Client-Side Shielded Identity & Key Custody):** Generates the real 4-key shielded keyring (33B Authority, 33B Discovery, 33B Encryption, 32B Nullifier Commitment) and **135-byte CRC32 Base58 `PayAddress`** with zero MetaMask or browser extension required (strictly SDK-backed, never falling back to synthetic keys), powers PBKDF2-SHA256 (`120,000` iterations) + AES-256-GCM encrypted backup/restore verification (`egoshield.anomapay-keyring-backup.v1`), and verifies `PayAddress` integrity inside `AnomaVerifier`.
  - **`EgoShieldPool.sol` on BNB Smart Chain Testnet (On-Chain Pooled Escrow & Settlement Execution):** EgoShield V2 does **not** run an Anoma Shielded Resource Machine (ARM) or on-chain ZK verifier on BNB Chain. Instead, `EgoShieldPool.sol` holds pooled native `tBNB` escrow custody and executes replay-resistant `settleShieldedBatch` and `unshieldPayout` transactions authorized by the gasless protocol operator after verifying ECDSA P-256 API signatures.
- **Pooled Escrow Unlinkability Rationale (Two-Step Fair-Exchange Flow):**
  1. **Step 1 (Lab-Approved Shielded Settlement):** Bilateral Fair Exchange requires the Robotics Lab to approve the clip first via `POST /api/labs/approve-clip` (Lab ECDSA P-256 + `EGOSHIELD_LAB_API_KEY` when enabled), which calls `EgoShieldPool.settleShieldedBatch(...)`, burns a single-use `nullifierHash` under the gasless `relayer` with zero contributor wallet on-chain, and unlocks the RSA-OAEP-256 key. Contributor `POST /api/relayer-settle` strictly rejects any unapproved clip missing `labApprovedAt` (`403 Forbidden`), preventing unilateral self-settlement.
  2. **Step 2 (Pooled Native Escrow Cash-Out — Exact On-Chain Privacy Scope):** `POST /api/relayer-withdraw` verifies the contributor's ECDSA P-256 signature, live on-chain settlement nullifier (`503` fail-closed on RPC outage), 24-hour caps (`429`), and acquires **durable cross-instance per-receipt locks** (`allowOverwrite: false` in Private Vercel Blob / POSIX `O_EXCL` locally, `reserved -> broadcast_pending -> confirmed`) *before* broadcasting `EgoShieldPool.unshieldPayout(...)` to release native `tBNB` from the **shared multi-bounty contract escrow** to any fresh `0x...` wallet or exchange deposit address (zero relayer personal-wallet auto-drain).
  - **Exact Privacy Precision:** `ShieldedPayoutUnshielded` **publicly records `recipient`, `amountWei`, `relayer`, and `withdrawalNullifier` on BNB Smart Chain**, so the Step 2 cash-out itself is **not** a hidden-amount ZK transfer on BSC. Its concrete privacy guarantee is **unlinkability between a contributor's home video / chore / robotics lab and their public cash-out wallet**—because Step 1 `nullifierHash`, `bountyId` deposits, and Step 2 `withdrawalNullifier` share a pooled escrow balance with no on-chain foreign key connecting them (stronger as pool volume, batched receipts, and fresh-address withdrawals increase).

---

## API Security Hardening Guarantees

Every state-mutating and privacy-sensitive API route enforces cryptographic authorization and fail-closed server authority:

- **Disabled Client Forgery Routes:** `PATCH /api/submissions` and `POST /api/receipts` unconditionally return **HTTP `403 Forbidden`**; submissions and receipts settle exclusively server-side after live `EgoShieldPool.sol` confirmation.
- **Device-Bound ECDSA P-256 Authentication & Anti-Hijacking:** `POST /api/submissions`, `POST /api/relayer-settle`, `POST /api/relayer-withdraw`, `GET /api/receipts`, and `GET /api/relayer-withdraw` verify fresh (`<= 5 min`) WebCrypto ECDSA P-256 signatures bound to each contributor's `PayAddress`. Second-device key hijacking against an already-bound `PayAddress` is rejected with **HTTP `403`**.
- **Server-Authoritative Pricing & Status:** `POST /api/submissions` forces `status: "pending_payout"` and recomputes `payoutUsd` / `payoutBnbEstimate` strictly from the authoritative task rate and clamped duration, ignoring client-forged values.
- **Bilateral Fair-Exchange State Machine & Durable Settlement Locks:** `POST /api/relayer-settle` authenticates the contributor's ECDSA P-256 signature first (`401`), verifies clip ownership (`403`), and rejects any clip lacking server-recorded Robotics Lab approval (`labApprovedAt`) with **HTTP `403 Forbidden`**. Both `POST /api/labs/approve-clip` and `POST /api/relayer-settle` acquire **shared durable cross-instance per-submission locks** (`egoshield/settlement-locks/<id>.json` via Private Vercel Blob `allowOverwrite: false` / POSIX `O_EXCL`, transitioning `approving -> broadcast_pending -> settled`) and derive **deterministic, timestamp-free settlement nullifiers** from `(sortedSubmissionIds, recipientPayAddress)` so concurrent serverless instances can never settle the same clip twice.
- **Zero Hardcoded Lab Private Keys & Multi-Lab Public-Key Registration:** No Lab ECDSA signing private key (`d`) exists anywhere in the repository. Each Robotics Lab generates its own ECDSA P-256 keypair locally in-browser and registers **only its public JWK** via `POST /api/labs/register-key` (strictly rejecting private JWKs with `400`, verifying proof-of-possession with `401`, and blocking `labKeyId` hijacking with `403`). Custom bounties created via `POST /api/tasks` bind to their creator's `labKeyId` + public JWK so other Labs cannot approve clips on another Lab's bounty (`403`).
  - **Explicit Pre-Production Sandbox Disclosure:** When `EGOSHIELD_LAB_API_KEY`, `EGOSHIELD_LAB_AUTH_PUBLIC_JWK`, and `EGOSHIELD_PRODUCTION_LAB_AUTH=true` are unset, EgoShield operates in **Open Multi-Lab Sandbox Mode** so multiple independent Labs and evaluators can self-enroll browser-generated public keys and test end-to-end approval live. **This open sandbox enrollment is explicitly NOT production-ready:** production deployments MUST set `EGOSHIELD_PRODUCTION_LAB_AUTH=true` + `EGOSHIELD_LAB_API_KEY` (and/or pre-provision `EGOSHIELD_LAB_AUTH_PUBLIC_JWK`), causing both `POST /api/labs/register-key` and `POST /api/labs/approve-clip` to fail closed (`503` if misconfigured, `401` without constant-time `x-egoshield-lab-key`).
- **Privacy-Scoped Reads & Hashed Withdrawal Ledger:** `GET /api/receipts` redacts `recipientPayAddress` to `"REDACTED_SHIELDED_PAYADDRESS"` unless authenticated as the owner. `GET /api/relayer-withdraw` returns `withdrawals: []` when unauthenticated (zero wallet/`txHash`/`PayAddress` linkage leaked) and never stores raw `sourcePayAddress` on disk (`sourcePayAddressHash` only).
- **Distributed Cross-Instance Withdrawal Locks, Abandoned Lock Reconciliation & Atomic Daily Quota:** Before broadcasting `unshieldPayout`, `POST /api/relayer-withdraw` acquires sorted exclusive per-receipt reservations (`egoshield/withdrawal-locks/<id>.json`, storing `withdrawalNullifier`, `reserved -> broadcast_pending -> confirmed`) AND atomically reserves daily per-account (`10` txs, `0.01 tBNB`) and global (`0.025 tBNB`) pool quota inside an exclusive distributed mutex (`egoshield/quota-locks/<YYYY-MM-DD>.lock.json` -> **HTTP `429`**) so parallel serverless instances cannot bypass daily caps or double-withdraw overlapping batches (`[R1, R2]` vs `[R1]`, **HTTP `409`**). Abandoned reservations left by server crashes can be safely resolved via authenticated `POST /api/relayer-withdraw/reconcile`, which checks live on-chain `isWithdrawalNullifierUsed` (strictly failing closed on RPC outage, promoting mined locks to `"confirmed"`, releasing stale pre-broadcast locks only when unused on-chain, and keeping indeterminate `"broadcast_pending"` locks closed unless an on-chain `"reverted"` receipt is confirmed).
- **Strict Private-Only Blob Storage, Fail-Closed Reads & Owner-Token / ETag Cross-Instance State Mutex:** `src/lib/server-store.ts` exclusively uses `access: "private"` and fails closed with `PrivateBlobConfigurationError` / `PrivateBlobUnavailableError` (**HTTP `503`**) rather than downgrading to a public Blob store or mistaking transient read/storage/JSON errors for empty collections (preventing mutations from overwriting existing records during outages). All read-modify-write mutations across shared JSON collections (`tasks.json`, `submissions.json`, `receipts.json`, `withdrawals.json`, `lab-keys.json`) and daily quota ledgers are serialized through a cross-instance distributed mutex (`egoshield/state-locks/<collection>.lock.json` via Private Vercel Blob `allowOverwrite: false` / POSIX `O_EXCL` `wx` with bounded jittered retries, owner-token + conditional ETag `ifMatch` `del()` release via `releaseDistributedMutexIfOwner`, and ETag-guarded 30-second stale-lock recovery via `maybeClearStaleMutex`), preventing lost updates and ensuring stalled instances can never delete a newer owner's lock (offline CI tests exercise local POSIX filesystem locks; production Vercel Blob uses the same `allowOverwrite: false` + `ifMatch` ETag primitives, which are not exercised live in offline CI, and V3 migrates shared JSON collections to a transactional SQL/KV database for high-throughput production).

---

## 60-Second Independent Verification Guide

Clone the repository and run these five commands to independently verify the smart contract, cryptography, fair-exchange locks, API security controls, privacy invariants, build integrity, and live Nym Mixnet routing:

```bash
# 1. Install dependencies
npm install

# 2. Run the full automated test suite (67 tests across 4 suites — also verified in GitHub Actions CI)
#    - tests/egoshield-pool-evm.test.mjs  (16 EthereumJS EVM tests: escrow custody, onlyOperator,
#                                          nonReentrant, nullifier replay defense, unshieldPayout)
#    - tests/crypto-fair-exchange.test.ts (12 WebCrypto + RSA-OAEP-256 + AnomaPay SDK v2 tests:
#                                          AES-256-GCM tamper checks, key redaction, CRC32 & receipt checks)
#    - tests/nym-privacy-audit.test.ts    (10 static & runtime checks: zero IP headers in API routes,
#                                          zero direct browser BSC-RPC/VLM leaks, zero font/analytics leaks)
#    - tests/api-security.test.ts         (29 adversarial authorization, HTTP concurrency & recovery tests:
#                                          zero hardcoded Lab private keys in git, multi-Lab registration & bounty isolation,
#                                          ECDSA P-256 auth, 403 mutation locks, 402/403/503 key gates, bilateral Fair-Exchange 403,
#                                          HTTP-level concurrent POST /api/labs/approve-clip & /api/relayer-withdraw lock races,
#                                          local filesystem concurrent multi-contributor write serialization via state mutex,
#                                          owner-token + ETag ifMatch stale-lock release safety, fail-closed storage reads (503),
#                                          deterministic nullifiers, abandoned lock reconciliation, atomic daily quota & private Blob guards)
npm test

# 3. Verify strict TypeScript types, Next.js 15 App Router build & WASM bundling
npm run build

# 4. Recompile EgoShieldPool.sol Standard JSON Input & verify Exact Match on Sourcify (Chain 97)
node scripts/verify-pool.mjs

# 5. Run live 3-flow Nym Mixnet latency & Sphinx round-trip verification benchmark
node scripts/nym-audit-benchmark.mjs
```

---

## Security & Privacy Documentation

- **[`docs/PRIVACY_THREAT_MODEL.md`](docs/PRIVACY_THREAT_MODEL.md)** — Formal threat model covering all 3 privacy surfaces, the complete 6-actor × 10-artifact visibility matrix, implemented cryptographic, API hardening & `EgoShieldPool.sol` V2 controls, pooled-escrow unlinkability rationale, exact AnomaPay vs. BNB contract boundary, transparent engineering disclosure of current trust assumptions & face-shield limits, and the V3 trustless ZK + Nym SOCKS5 + HSM roadmap.
- **[`docs/NYM_PRIVACY_AUDIT.md`](docs/NYM_PRIVACY_AUDIT.md)** — Full Nym Mixnet architecture audit, complete browser & server outbound network inventory (13 first-party API routes + 3 Nym Mixnet flows + 3 server-isolated upstreams), zero-IP server invariant proof, accidental bypass / leak detection (`src/lib/nym-audit.ts`, `NymAuditPanel`), and live 3-flow Sphinx latency benchmarks.

---

## Local Development & Vercel Deployment

### Run Locally

```bash
cp .env.example .env
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Deploy to Vercel

Push the repository to GitHub and import into Vercel, or deploy directly with the CLI:

```bash
npx vercel
```

### Environment Variables (see [`.env.example`](.env.example))

| Variable | Required | Default / Behavior | Purpose |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_EGOSHIELD_POOL_ADDRESS` | Optional | `0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6` | Overrides the deployed `EgoShieldPool.sol` V2 contract address on BNB Smart Chain Testnet (Chain ID `97`). |
| `BSC_TESTNET_RELAYER_PRIVATE_KEY` | For live on-chain tx | Unset (read-only chain mode) | Operator private key enabling gasless `registerBountyCommitment`, `settleShieldedBatch`, and `unshieldPayout` transactions on BSC Testnet. Fund with testnet faucet `tBNB` only. |
| `BSC_TESTNET_RPC_URL` | Optional | `https://data-seed-prebsc-1-s1.bnbchain.org:8545` (fallback: `bsc-testnet-rpc.publicnode.com`) | Custom BNB Smart Chain Testnet JSON-RPC endpoint used strictly server-side. |
| `EGOSHIELD_LAB_API_KEY` | Required in production | Unset (Open Multi-Lab Sandbox mode) | Server-side secret enforcing constant-time `x-egoshield-lab-key` verification on both `POST /api/labs/register-key` and `POST /api/labs/approve-clip` (enterable via the session-only Operator Key drawer in `/labs`). |
| `EGOSHIELD_LAB_AUTH_PUBLIC_JWK` | Optional in production | Unset (uses registered per-Lab public JWKs) | Optional pre-provisioned public-only ECDSA P-256 JWK JSON (strictly rejects private `'d'`) for verifying Lab approvals without open enrollment. |
| `EGOSHIELD_PRODUCTION_LAB_AUTH` | Required in production | `false` | When set to `"true"`, both `POST /api/labs/register-key` and `POST /api/labs/approve-clip` strictly fail closed with HTTP `503` if `EGOSHIELD_LAB_API_KEY` is missing, disabling Open Multi-Lab Sandbox enrollment. |
| `GEMINI_API_KEY` | Recommended | Heuristic QA fallback | Primary **Gemini Vision** API key (`gemini-2.5-flash` / `gemini-2.0-flash`) for server-proxied redacted clip verification at `/api/verify-clip`. |
| `OPENAI_API_KEY` | Optional | Unused if `GEMINI_API_KEY` is set | Secondary **OpenAI Vision** (`gpt-4o-mini`) fallback provider for `/api/verify-clip`. |
| `BLOB_READ_WRITE_TOKEN` | For Vercel deployment | Local `/tmp/egoshield-store` fallback | Authenticates **strictly Private Vercel Blob** (`access: "private"`) persistence for bounties, submissions, settlement receipts, hashed withdrawals, and AES-256-GCM `.enc` ciphertexts. |
| `BLOB_STORE_ID` | Optional | Auto-injected by Vercel Blob | Vercel Blob store identifier enabling shared cross-device storage detection alongside `BLOB_READ_WRITE_TOKEN`. |
