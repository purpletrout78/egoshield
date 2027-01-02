# EgoShield Formal Privacy Threat Model

**Protocol Version:** V2 Hardened (`EgoShieldPool.sol` Pooled Native Escrow, Cryptographic API Auth & Fail-Closed Fair-Exchange Architecture)  
**Target Chain:** BNB Smart Chain Testnet (Chain ID `97` / `0x61`)  
**Verified Contract:** [`0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6`](https://testnet.bscscan.com/address/0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6) (Sourcify Exact Match `matchId: 64518840`)

This document formally specifies EgoShield's security boundaries, actor-by-actor data visibility, implemented cryptographic, API authorization, and smart contract controls, the pooled-escrow unlinkability rationale, the exact boundary between AnomaPay SDK v2 and `EgoShieldPool.sol`, explicit current trust assumptions and face-detection limits, and the engineering roadmap to a trustless V3 release.

---

## 1. System Overview & Privacy Goals

EgoShield is a privacy-first marketplace for egocentric (first-person POV) household manipulation datasets used to train robotics and Vision-Language-Action (VLA) foundation models. Standard data-collection pipelines force household contributors to trade biometric, residential, network, and financial privacy for micro-payouts—while simultaneously forcing robotics laboratories to expose proprietary training priorities on public blockchains.

EgoShield is engineered to protect **three distinct privacy surfaces simultaneously**:

1. **Household Visual, Audio & Metadata Privacy**
   - Contributors record chores inside private residences. Unredacted human faces (bystanders, reflections, mirrors), spoken household audio, and camera EXIF/GPS/device serial numbers must **never leave the contributor's device**.
   - Every frame is redacted on an HTML5 `<canvas>` prior to encoding, captured with `audio: false`, and encrypted client-side with an ephemeral WebCrypto **AES-256-GCM** key before upload.

2. **Network & IP Metadata Privacy**
   - A contributor's home IP address must never be correlated with a blockchain transaction, an AI vision request, a stored clip record, or a robotics lab's download event.
   - Submission commitments are routed through the **3-hop Nym Sphinx Mixnet** (`@nymproject/sdk-full-fat`), all BNB Smart Chain RPC calls and Vision QA calls are strictly isolated to server-side proxies, and zero EgoShield API routes read, inspect, or persist client IP headers.

3. **Financial & R&D Procurement Privacy**
   - **Contributor earnings privacy:** Contributors operate **100% walletlessly** using a local 4-key **AnomaPay SDK v2** shielded keyring (`@anomaorg/anoma-app-sdk`) paired with a device-local WebCrypto **ECDSA P-256** authentication keypair bound to their 135-byte CRC32-checksummed `PayAddress`. On-chain settlements on `EgoShieldPool.sol` emit only `poolCommitment`, `nullifierHash`, `contentRoot`, `clipCount`, and the gasless protocol `relayer` address—never a contributor wallet or identity.
   - **Pooled-escrow cash-out unlinkability:** Native `tBNB` payouts are disbursed from `EgoShieldPool.sol`'s shared multi-bounty escrow pool via an independent `withdrawalNullifier`, severing any on-chain link between Step 1 clip settlements / lab deposits and Step 2 recipient `0x...` addresses.
   - **Robotics Lab R&D confidentiality:** Labs fund bounties on-chain using deterministic `keccak256` commitments and pseudonymous off-chain aliases (e.g., `Confidential Lab #04`), preventing competitors from linking public on-chain escrow activity to specific corporate R&D roadmaps.
   - **Fail-closed fair exchange:** Labs cannot obtain a clip's RSA-OAEP-256 wrapped decryption key until payment settlement is confirmed both in server state and via live on-chain `EgoShieldPool.isNullifierUsed(...)` verification (failing closed with HTTP `503` if BSC Testnet RPC is unreachable).

### Trust Boundaries & Data Flow

```text
+-----------------------------------------------------------------------------+
| TRUST ZONE 1: CONTRIBUTOR DEVICE (Browser / Mobile Camera)                  |
|  - Raw Camera (audio: false) -> CrossBrowserFaceShield (FaceDetector+YCbCr) |
|  - Redacted Canvas -> 4x 384x216 JPEG QA samples + WebM/MP4 Video           |
|  - WebCrypto AES-256-GCM (fresh 256-bit key + 12B IV) -> .enc Ciphertext    |
|  - WebCrypto RSA-OAEP-256 (Lab Public JWK) -> 256B Wrapped AES Key          |
|  - Local AnomaPay 4-Key Keyring (135B CRC32 PayAddress) + ECDSA P-256 Key   |
+-------------------+---------------------------+-----------------------------+
                    |                           |
   (3-Hop Sphinx)   |                           | (HTTPS TLS + ECDSA P-256 Sig,
                    v                           |  Zero App IP Logging)
+-----------------------------------+           v
| TRUST ZONE 2: NYM MIXNET          |   +-------------------------------------+
|  - Entry Gateway -> 3 Mix Nodes   |   | TRUST ZONE 3: HARDENED API / RELAYER|
|  - Decrypts Sphinx echo nonce +   |   |  - /api/verify-clip -> Gemini/OAI   |
|    SHA-256 commitment proof       |   |  - /api/clips -> Strict Private Blob|
|  - Zero payload visibility        |   |  - /api/submissions (ECDSA P-256,   |
+-----------------------------------+   |    server payout, PATCH -> 403)     |
                                        |  - /api/receipts (owner-scoped,     |
                                        |    POST -> 403)                     |
                                        |  - /api/clips/[id]/key (402/403/503)|
                                        |  - /api/labs/approve-clip (Lab ECDSA|
                                        |    + optional EGOSHIELD_LAB_API_KEY)|
                                        |  - /api/relayer-settle & -withdraw  |
                                        |    (ECDSA, 409 atomic lock, 429 cap,|
                                        |     503 fail-closed RPC & escrow)   |
                                        +------------------+------------------+
                                                           |
                               (Server-Only BSC RPC)       | (Settled Key Release)
                                                           v
+-----------------------------------+   +-------------------------------------+
| TRUST ZONE 4: BNB SMART CHAIN     |   | TRUST ZONE 5: ROBOTICS LAB CLIENT   |
|  - EgoShieldPool.sol (V2 Pooled   |   |  - Holds RSA-OAEP-256 Private Key + |
|    Native Escrow & Nullifiers)    |   |    Lab ECDSA P-256 Approval Key     |
|  - Stores commitments, dual       |   |  - Calls /api/labs/approve-clip     |
|    nullifiers & pooled tBNB only  |   |  - Fetches /api/clips/[id]/key      |
|  - relayer == operator (never     |   |  - Unwraps AES key + decrypts .enc  |
|    contributor address)           |   |    strictly client-side             |
+-----------------------------------+   +-------------------------------------+
```

### Adversary Model

| Adversary Class | Capabilities | Primary Threats Mitigated |
| --- | --- | --- |
| **Curious / Malicious Robotics Lab** | Full access to `/labs`, `/api/submissions`, `/api/clips/[id]`, `/api/clips/[id]/key`, and its own RSA-OAEP-256 private key. | Downloading or decrypting clips without paying (`402`/`403`/`503` fail-closed gate); forging client settlement (`PATCH /api/submissions` -> `403`, `POST /api/receipts` -> `403`); recovering contributor faces, voices, home IP, or cash-out wallet. |
| **Malicious Contributor / API Attacker** | Can craft arbitrary HTTP requests against all `/api/*` endpoints, attempt PayAddress key-hijacking, inflate payouts, steal another contributor's receipts, or spam withdrawals. | Forged payouts (server-authoritative recomputation); PayAddress hijacking (`403` ECDSA P-256 key binding); cross-account settlement/withdrawal theft (`401`/`403`); receipt replay (`409` atomic lock + on-chain `WithdrawalNullifierAlreadyUsed`); escrow draining (`429` 24h caps + strict pool solvency check). |
| **Passive Blockchain Analytics Firm** | Full historical archive of BNB Smart Chain transactions, logs, contract storage, and `EgoShieldPool` events. | Linking contributor payout graphs to clips, determining contributor identities from `ShieldedPayoutSettled`, linking pooled `unshieldPayout` disbursements to specific Step 1 `nullifierHash` settlements or bounties, or identifying corporate robotics labs from bounty commitments. |
| **Honest-but-Curious Storage Provider / Public URL Scraper** | Full read access to Private Vercel Blob objects (`egoshield/clips/*.enc` and JSON state files) or probing for public Blob URLs. | Viewing recorded household video footage (opaque AES-256-GCM `.enc` ciphertext only); reading raw `sourcePayAddress` linkage in `withdrawals.json` (only salted `SHA-256` hash persisted); public Blob leakage (strict `access: "private"` with `503` fail-closed guard). |
| **Passive Network / ISP Eavesdropper** | Observes traffic exiting contributor home networks or transit between mixnet relays. | Correlating submission commitments via mixnet packet timing/routing or identifying direct contributor calls to blockchain RPCs / AI APIs. |
| **Compromised / Replay Attacker** | Attempts to replay settlement nullifiers, withdrawal nullifiers, stale signed requests, or tamper with AnomaPay PayAddresses / selective-disclosure receipts. | Double-draining `EgoShieldPool` escrow (`NullifierAlreadyUsed`, `WithdrawalNullifierAlreadyUsed`), unauthorized operator calls (`Unauthorized`), stale signature replay (`> 5 min` window rejected), or forging tax/audit receipts. |

---

## 2. Complete Actor-by-Actor Visibility Matrix

The matrix below maps **every sensitive data artifact** across all **six system actors** in the currently deployed V2 Hardened architecture.

| Data Artifact | Contributor Device | Robotics Lab | Strictly Private Vercel Blob Storage | Gasless Relayer / Operator | Nym Mixnet Gateways & Mix Nodes | Public BNB Smart Chain Observer |
| --- | --- | --- | --- | --- | --- | --- |
| **Raw Face / Voice / EXIF** | **Visible** (transient in-memory camera buffer; redacted on `<canvas>`, `audio: false`, EXIF stripped) | **Never Exposed** | **Never Exposed** | **Never Exposed** | **Never Exposed** | **Never Exposed** |
| **Unencrypted Video Frames** | **Visible** (redacted `<canvas>` stream only; encrypted to `.enc` before upload) | **Visible Only After On-Chain Settlement** (redacted, audio-free frames decrypted client-side via Lab RSA private key) | **Never Exposed** (stores AES-256-GCM `.enc` ciphertext only) | **Never Exposed** | **Never Exposed** | **Never Exposed** |
| **Redacted Sample Frames (4×384×216)** | **Visible** (captured from already-redacted `<canvas>` at JPEG quality `0.76`) | **Never Exposed** | **Never Exposed** (not persisted to Blob storage) | **Redacted / Transient Proxy Only** (`POST /api/verify-clip` forwards redacted JPEGs to Gemini/OpenAI Vision without storing them) | **Never Exposed** | **Never Exposed** |
| **AES-256-GCM Ciphertext** | **Visible** (generated locally via WebCrypto `encryptVideoBlob`) | **Redacted / Encrypted Only** (retrievable via `/api/clips/[id]`; opaque without released RSA-wrapped key) | **Redacted / Encrypted Only** (`access: "private"` `egoshield/clips/<id>.enc` ciphertext bytes only; zero public Blob URLs) | **Redacted / Encrypted Only** (proxies opaque `.enc` stream via `/api/clips/[id]`) | **Commitment / Hash Only** (routes `SHA-256(ciphertext)` commitment inside Sphinx packet, not bulk video) | **Commitment / Hash Only** (`contentRoot` hash of sorted `SHA-256` commitments in `settleShieldedBatch`) |
| **Video Decryption Key (RSA-OAEP-256)** | **Visible** (generates raw 32B AES key, wraps with Lab RSA-OAEP-256 public JWK, strips `wrappedKeyBase64` locally post-submit) | **Visible Only After On-Chain Settlement** (released via `/api/clips/[id]/key` strictly after `status === "settled_privately"` + live `isNullifierUsed == true`; fails closed `503` on RPC outage) | **Redacted / Encrypted Only** (stores 256B RSA-OAEP-256 `wrappedKeyBase64` ciphertext only; never plaintext AES key) | **Redacted / Encrypted Only** (cannot unwrap RSA-OAEP-256 ciphertext without Lab private key; enforces HTTP `402`/`403`/`503` fair-exchange gate) | **Never Exposed** | **Never Exposed** |
| **Contributor Home IP** | **Visible** (device local network interface) | **Never Exposed** | **Never Exposed** (uploads proxied by Next.js server; storage sees server IP only) | **Never Exposed in Application Code** (zero API routes read/log `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, or `request.ip`; hosting edge terminates TLS for direct HTTPS calls — see Section 6.4) | **Entry Gateway Only** (Entry Gateway sees IP + encrypted Sphinx packet; 3 Mix Nodes & Exit see zero source IP) | **Never Exposed** (contributor browser never calls BSC RPC directly) |
| **Contributor Identity / Real Wallet** | **Visible** (local AnomaPay 4-key keyring + ECDSA P-256 private key in `localStorage` + optional user-pasted `0x...` cash-out address) | **Never Exposed** (`GET /api/receipts` redacts `recipientPayAddress` to `REDACTED_SHIELDED_PAYADDRESS`; `GET /api/relayer-withdraw` returns `[]` unauthenticated; never sees cash-out `0x...` wallet) | **Pseudonymous PayAddress / Salted Hash Only** (`submissions.json` & `receipts.json` hold shielded `PayAddress` + public ECDSA JWK; `withdrawals.json` strips raw `sourcePayAddress` and stores `SHA-256` `sourcePayAddressHash` only) | **Pseudonymous PayAddress Only** (observes user-chosen `0x...` destination transiently only if/when contributor executes Step 2 cash-out) | **Never Exposed** (sees ephemeral Nym client address only) | **Never Exposed at Settlement** (`SettlementRecord.relayer` is always the operator; Step 2 `unshieldPayout` emits user-chosen `recipient` `0x...` address unlinked from Step 1 `nullifierHash`) |
| **Lab Identity & R&D Roadmap** | **Pseudonymous Alias Only** (sees `labAlias` e.g. `Confidential Lab #04` and chore framing instructions, not corporate identity) | **Visible** (Lab owns its corporate identity and private bounty roadmap) | **Pseudonymous Alias Only** (stores `labAlias` and public chore spec; corporate identity remains off-chain) | **Pseudonymous Alias Only** (registers `keccak256` commitment + `ratePerMinCents` + `targetMinutes` via operator) | **Never Exposed** (sees `taskId` string only inside encrypted Sphinx packet) | **Commitment / Hash Only** (`bountyId`, `keccak256` `commitment`, `ratePerMinCents`, `targetMinutes` only — zero corporate name or task description) |
| **Bounty Escrow Amount (`tBNB`)** | **Visible** (read via `/api/chain-state` so contributors verify solvency before recording) | **Visible** (funded via `registerBountyCommitment` / `fundBounty` / `receive()`) | **Not Primary Source** (live escrow accounting is authoritative on-chain) | **Visible** (executes on-chain funding and queries `getEscrowStats()`) | **Never Exposed** | **Visible** (`escrowWei`, `totalEscrowedWei`, `totalReleasedWei`, `address(this).balance` are intentionally public for verifiable solvency) |
| **Payout & Cash-Out Destination** | **Visible** (owns local AnomaPay `PayAddress` for Step 1 and supplies destination `0x...` for Step 2) | **Never Exposed** (Lab approval settles to shielded pool commitment; Lab cannot read `GET /api/relayer-withdraw` or link cash-out `0x...` addresses) | **Hashed Withdrawal Ledger Only** (`withdrawals.json` stores `sourcePayAddressHash`, `recipientWalletAddress`, `txHash`, and `receiptIds` in `access: "private"` storage; never raw `sourcePayAddress`) | **Visible During Step 2 Unshield** (receives `recipientWalletAddress` in `POST /api/relayer-withdraw` to invoke `EgoShieldPool.unshieldPayout`) | **Never Exposed** | **Step 1: Never Exposed** (`settleShieldedBatch` emits commitment + nullifier only). **Step 2: Visible** (`ShieldedPayoutUnshielded` emits `withdrawalNullifier`, `recipient`, `amountWei`, `relayer` — unlinked on-chain from Step 1 `nullifierHash`) |

---

## 3. Cryptographic, API Hardening & Smart Contract Controls Implemented Today

Every control below is live in the repository and verified by **67 automated tests across 4 suites** (`npm test`, continuously verified by `.github/workflows/ci.yml`).

### 3.1 On-Device Visual, Audio & Metadata Redaction

Implemented in [`src/components/PovRecorderStudio.tsx`](../src/components/PovRecorderStudio.tsx) and [`src/lib/face-shield.ts`](../src/lib/face-shield.ts):

- **Hybrid Cross-Browser Face Shield (`CrossBrowserFaceShield`):**
  - Runs the native browser `FaceDetector` API (`fastMode: true`, up to `6` tracked faces at `140ms` intervals) when supported (Chromium).
  - Simultaneously runs a zero-dependency **ITU-R BT.601 YCbCr skin-chrominance cluster detector** (`96×54` downsampled grid across the upper `72%` of the frame on a `24×14` cell matrix, `75ms` interval, `Y > 60`, `77 <= Cb <= 127`, `133 <= Cr <= 173`) so Safari, iOS Safari, and Firefox perform live on-device face detection with **zero external CDN or ML model downloads**.
  - Applies ~25% bounding-box expansion (`padX: 16%`, `padTop: 22%`, `padBottom: 14%`), exponential moving-average (EMA) spatial smoothing, a `400ms` hold window (`HOLD_WINDOW_MS`) against momentary occlusion flicker, and an upper-frame privacy guard (`upper_guard`, top `14%`) when no faces are currently detected.
  - Burns a `14px` mosaic pixelation block directly onto the `960×540` HTML5 `<canvas>` *before* `MediaRecorder` captures frames.
- **Hard Audio Suppression:** Camera capture invokes `navigator.mediaDevices.getUserMedia({ video: ..., audio: false })`, ensuring zero microphone tracks are requested or encoded.
- **EXIF / GPS Stripping:** Re-encoding live camera frames exclusively through HTML5 `<canvas>` drops all native container EXIF, GPS coordinate, lens serial, and device fingerprint tags.
- **Redacted Vision QA Sampling:** Up to `4` JPEG frames (`384×216`, quality `0.76`) are captured strictly from the **already-redacted `<canvas>`** and submitted to `POST /api/verify-clip` (Gemini Vision primary, OpenAI Vision secondary, heuristic fallback). Submissions failing task match, PII safety (`piiSafe: false`), or confidence (`< 55`) are blocked client-side before upload.

### 3.2 WebCrypto AES-256-GCM Encryption & RSA-OAEP-256 Asymmetric Key Wrapping

Implemented in [`src/lib/crypto.ts`](../src/lib/crypto.ts) and [`src/lib/lab-keys.ts`](../src/lib/lab-keys.ts):

- **Per-Clip Authenticated Encryption (`encryptVideoBlob`):**
  - Generates a fresh `256`-bit `AES-GCM` session key and a `12`-byte (`96`-bit) CSPRNG IV per recorded clip via `crypto.subtle` and `crypto.getRandomValues`.
  - Produces a `16`-byte GCM authentication tag appended to the ciphertext; any 1-bit modification to either the ciphertext or IV causes `decryptVideoBlob` to throw.
  - Computes `contentCommitmentSha256 = SHA-256(ciphertextBytes)` and `encryptionKeyFingerprint = SHA-256(rawAesKey).slice(0, 16)` prior to network transmission.
- **Asymmetric Lab Key Wrapping (`wrapAesKeyWithLabPublicKey` / `unwrapAesKeyWithLabPrivateKey`):**
  - Wraps the raw `32`-byte AES-256-GCM key using WebCrypto **`RSA-OAEP`** with **`SHA-256`** and a **`2048`-bit** modulus (`LAB_KEY_ALGORITHM = "RSA-OAEP-256"`), outputting a `256`-byte base64 ciphertext (`wrappedKeyBase64`).
  - Tags each record with `labKeyFingerprint = SHA-256(canonical modulus n).slice(0, 16)`.
  - Unwrapping with any mismatched private key fails deterministically with WebCrypto `OperationError` (verified in `tests/crypto-fair-exchange.test.ts` Test #6).

### 3.3 Cryptographic API Authorization, Server Authority & Privacy-Scoped Reads

Implemented in [`src/lib/auth-signature.ts`](../src/lib/auth-signature.ts), [`src/app/api/submissions/route.ts`](../src/app/api/submissions/route.ts), [`src/app/api/receipts/route.ts`](../src/app/api/receipts/route.ts), [`src/app/api/labs/approve-clip/route.ts`](../src/app/api/labs/approve-clip/route.ts), [`src/app/api/relayer-settle/route.ts`](../src/app/api/relayer-settle/route.ts), and [`src/app/api/relayer-withdraw/route.ts`](../src/app/api/relayer-withdraw/route.ts):

- **Device-Bound ECDSA P-256 Signatures (`AUTH_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000`):**
  - Every contributor keyring binds a WebCrypto **ECDSA P-256** keypair (`authPublicKeyJwk` / `authPrivateKeyJwk`; private key never leaves the browser, `stripPrivateJwkFields` enforces public-only storage).
  - All state-changing and owner-scoped endpoints verify fresh (`<= 5 min`) SHA-256 ECDSA signatures over canonical versioned messages (`egoshield:submit:v1:...`, `egoshield:settle:v1:...`, `egoshield:withdraw:v1:...`, `egoshield:read-withdrawals:v1:...`).
- **Anti-Hijack PayAddress Key Binding (`POST /api/submissions`):**
  - Once a `contributorPayAddress` has been bound to an ECDSA P-256 public key in server state (`findAuthPublicKeyForPayAddress`), any submission carrying a different device public key under that `PayAddress` is rejected with **HTTP `403 Forbidden`**. Cross-contributor `submissionId` overwrites return `403`, and overwriting an already-settled clip returns `409`.
- **Disabled Direct Client Mutation Routes:**
  - `PATCH /api/submissions` unconditionally returns **HTTP `403 Forbidden`** (blocking client-side settlement forgery).
  - `POST /api/receipts` unconditionally returns **HTTP `403 Forbidden`** (blocking client-side receipt minting).
- **100% Server-Authoritative Pricing & Status:**
  - `POST /api/submissions` unconditionally forces `status: "pending_payout"`, clamps `durationSec` to `[1, task.maxDurationSec]`, and recomputes `payoutUsd` and `payoutBnbEstimate` strictly from the server task record—ignoring client-supplied `payoutUsd`, `status`, or `settlementReceiptId`.
  - `POST /api/relayer-settle`, `POST /api/labs/approve-clip`, and `POST /api/relayer-withdraw` recompute all USD and `tBNB` payout values strictly server-side from verified stored records.
- **Bilateral Fair-Exchange State Machine, Durable Settlement Locks & Deterministic Nullifiers (`POST /api/relayer-settle` & `POST /api/labs/approve-clip`):**
  - `POST /api/relayer-settle` verifies the contributor's ECDSA P-256 signature *first* (`401`), checks submission ownership (`403`) and settlement status (`409`), and strictly enforces `Boolean(sub.labApprovedAt)` (**HTTP `403 Forbidden`** `"Fair-Exchange Enforcement"` if unapproved).
  - Both settlement endpoints share a **durable cross-instance per-submission lock** (`egoshield/settlement-locks/<id>.json` via Private Vercel Blob `allowOverwrite: false` / POSIX `O_EXCL` `wx`, transitioning `approving -> broadcast_pending -> settled`) and compute a **deterministic, timestamp-free `nullifierHash`** from `SHA-256({ domain: "egoshield:settle:v2", submissionIds: sortedIds, recipientPayAddress })`. Two concurrent serverless instances can neither pass the distributed lock (`409`) nor mint distinct nullifiers on-chain (`NullifierAlreadyUsed`).
- **Zero Hardcoded Lab Private Keys, Multi-Lab Key Registration & Strict Production Flag (`POST /api/labs/register-key` & `POST /api/labs/approve-clip`):**
  - **Zero Lab ECDSA signing private keys (`d`) exist in the repository** (enforced statically in `tests/api-security.test.ts` Test #20).
  - Each Robotics Lab generates its own WebCrypto ECDSA P-256 keypair inside its own browser/vault and registers **only its public JWK** via `POST /api/labs/register-key` (strictly rejecting any JWK containing `"d"` with `400`, verifying ECDSA proof-of-possession with `401`, and preventing `labKeyId` hijacking with `403`).
  - Custom bounties created via `POST /api/tasks` bind to their owning Lab's `labKeyId` + `labAuthPublicKeyJwk`, preventing another Lab from approving clips submitted to that bounty (`403 Forbidden`).
  - When `EGOSHIELD_LAB_API_KEY` is configured on the server, **both** `POST /api/labs/register-key` and `POST /api/labs/approve-clip` require a matching `x-egoshield-lab-key` header checked via SHA-256 digest + `crypto.timingSafeEqual` (**HTTP `401`** on missing/wrong credential; enterable via the session-only **Operator Key** drawer in `/labs`).
  - When `EGOSHIELD_PRODUCTION_LAB_AUTH=true` is set and `EGOSHIELD_LAB_API_KEY` is missing, both endpoints strictly fail closed with **HTTP `503 Service Unavailable`**, eliminating any possibility of silently falling back to open sandbox enrollment in production.
- **Privacy-Scoped Receipt & Withdrawal Reads (Zero Cross-User Linkage):**
  - `GET /api/receipts` redacts every `recipientPayAddress` to `"REDACTED_SHIELDED_PAYADDRESS"` for unauthenticated callers and other contributors, revealing the real `recipientPayAddress` **only** when valid signed owner headers (`x-egoshield-pay-address`, `x-egoshield-auth-ts`, `x-egoshield-auth-sig`) are verified, and always strips `contributorAuthPublicKeyJwk`.
  - `GET /api/relayer-withdraw` returns `{ withdrawals: [], authenticated: false, aggregateCount }` for unauthenticated callers (zero wallet addresses, `txHash`, or `PayAddress` leaked). Authenticated callers receive **only** withdrawals matching their salted `sourcePayAddressHash = SHA-256("egoshield:payaddress:v1:" + payAddress)`, with raw `sourcePayAddress` never persisted or returned.
- **Distributed Cross-Instance Withdrawal Locks, Abandoned Lock Reconciliation, Atomic Daily Quota & Zero Relayer Auto-Drain (`POST /api/relayer-withdraw` & `POST /api/relayer-withdraw/reconcile`):**
  - Enforces ECDSA P-256 owner authentication (`401`), receipt existence (`404`), and receipt ownership (`403`), relying exclusively on durable cross-instance locks (zero reliance on in-process `Set` locks).
  - **Durable Atomic Per-Receipt Reservation State Machine (`reserved -> broadcast_pending -> confirmed`):** Before broadcasting `EgoShieldPool.unshieldPayout`, `reserveReceiptsForWithdrawal` acquires exclusive per-receipt lock objects (persisting `withdrawalNullifier`) in deterministic sorted order via Private Vercel Blob `allowOverwrite: false` (or POSIX `O_EXCL` `wx` locally), rolling back partial acquisitions on contention (**HTTP `409 Conflict`**). Locks advance to `"broadcast_pending"` immediately before `writeContract` (point of no return) and finalize to `"confirmed"` alongside `recordServerWithdrawalAtomic`.
  - **Fail-Closed Abandoned Lock Reconciliation (`POST /api/relayer-withdraw/reconcile`):** Authenticated contributors (ECDSA P-256 signature + receipt ownership) or operators (`x-egoshield-lab-key`) can reconcile crashed reservations via `reconcileAbandonedWithdrawalLock` (and `reconcileAbandonedSettlementLock`): checks live on-chain `isWithdrawalNullifierUsed` (failing closed on RPC outage), promotes already-mined locks to `"confirmed"`, releases stale pre-broadcast `"reserved"` locks (> 5 min) only when unused on-chain, and keeps indeterminate `"broadcast_pending"` locks closed unless an on-chain `"reverted"` receipt is confirmed.
  - **Atomic Cross-Instance Daily Withdrawal Quota (`HTTP 429 Too Many Requests`):** `reserveDailyWithdrawalQuota` acquires an exclusive distributed mutex (`egoshield/quota-locks/<YYYY-MM-DD>.lock.json`) to atomically check and increment per-account (`10` withdrawals/day, `0.01 tBNB`/day) and global (`0.025 tBNB`/day) caps across parallel serverless instances, preventing concurrent withdrawals from slipping past daily pool limits.
  - Explicitly checks `EgoShieldPool` escrow balance (`poolBalanceWei < valueWei`) and fails closed with **HTTP `503`** rather than auto-draining the relayer's personal gas wallet.

### 3.4 Strictly Fail-Closed Fair-Exchange Key Release & Withdrawal Entitlement

Implemented in [`src/lib/lab-keys.ts`](../src/lib/lab-keys.ts), [`src/app/api/submissions/route.ts`](../src/app/api/submissions/route.ts), [`src/app/api/clips/[id]/key/route.ts`](../src/app/api/clips/[id]/key/route.ts), and [`src/app/api/relayer-withdraw/route.ts`](../src/app/api/relayer-withdraw/route.ts):

- **Zero Key Leakage on Submission Endpoints:** `sanitizeSubmissionForClient` unconditionally deletes `wrappedKeyBase64` from every `GET /api/submissions` and `POST /api/submissions` response (`keyEscrowed: true`, `Cache-Control: no-store`).
- **Three-State Strictly Fail-Closed Gate (`GET /api/clips/[id]/key`):**
  1. **Unsettled Lock (`HTTP 402 Payment Required`):** If `sub.status !== "settled_privately"`, returns `{ ok: false, locked: true }` and never releases `wrappedKeyBase64`.
  2. **Receipt & On-Chain Nullifier Lock (`HTTP 403 Forbidden`):** Requires a matching settlement receipt with a valid `bytes32` `nullifierHash` and live `EgoShieldPool.isNullifierUsed(nullifierBytes32) === true` on BSC Testnet. Missing receipts, malformed nullifiers, or `isNullifierUsed === false` fail closed with `{ ok: false, locked: true, onChainVerified: false }`.
  3. **Strict RPC Outage Fail-Closed (`HTTP 503 Service Unavailable`):** If BSC Testnet RPC times out (`5,000ms`) or is unreachable, the route **strictly fails closed with HTTP `503`** (`{ ok: false, locked: true, onChainVerified: false }`). There is **zero** offline fallback to `receipt.isLiveTestnetTx`—a decryption key is **never** released without live on-chain confirmation.
- **Strict RPC Outage Fail-Closed on Escrow Withdrawals (`POST /api/relayer-withdraw`):** Before invoking `EgoShieldPool.unshieldPayout`, every requested receipt's `nullifierHash` is verified live on-chain via `EgoShieldPool.isNullifierUsed(...)` (`10,000ms` timeout). Unburned nullifiers return **HTTP `403`**; any RPC outage strictly fails closed with **HTTP `503`**.

### 3.5 Strict Private-Only Vercel Blob Storage, Fail-Closed Reads & Owner-Token / ETag State Mutex (`src/lib/server-store.ts`)

Implemented in [`src/lib/server-store.ts`](../src/lib/server-store.ts):

- **Zero Public Storage Downgrade:** Both `putPrivateBlob` and `getPrivateBlobResponse` exclusively pass `access: "private"`. There are zero `access: "public"` calls, zero adaptive downgrade helpers, and zero fallback-to-public branches in `server-store.ts` (enforced statically and dynamically in `tests/api-security.test.ts` Test #15).
- **Fail-Closed Configuration & Read Availability Guards (`PrivateBlobConfigurationError` & `PrivateBlobUnavailableError`):** If a deployment mistakenly links a public Vercel Blob store, `putPrivateBlob` / `getPrivateBlobResponse` detects the access mismatch and throws `PrivateBlobConfigurationError`. Likewise, `getPrivateBlobResponse` and `readJsonState` return `null` **only** for genuine missing blobs (`BlobNotFoundError` / 404 / `ENOENT`); on any network timeout, HTTP `500`/`429`, auth failure, I/O error, or corrupted JSON, they strictly throw `PrivateBlobUnavailableError`, causing all storage-backed API routes to fail closed with **HTTP `503 Service Unavailable`** rather than treating a storage outage as an empty collection and overwriting existing records (verified in `tests/api-security.test.ts` Test #29).
- **Owner-Token & Conditional ETag (`ifMatch`) Cross-Instance State Mutex (`withStateMutex` & `withDailyQuotaMutex`):** Every read-modify-write mutation against shared JSON collections (`tasks.json`, `submissions.json`, `receipts.json`, `withdrawals.json`, and `lab-keys.json` — covering `createServerTask`, `addServerSubmission`, `markServerSubmissionsSettled`, `addServerReceipt`, `recordServerWithdrawalAtomic`, `addServerWithdrawal`, and `registerServerLabKey`) as well as daily withdrawal quota ledgers acquires an exclusive per-collection lock object at `egoshield/state-locks/<collection>.lock.json` (or `egoshield/quota-locks/<YYYY-MM-DD>.lock.json`) via Private Vercel Blob `allowOverwrite: false` (or POSIX `O_EXCL` `wx` locally) with bounded jittered retries. Lock release (`releaseDistributedMutexIfOwner`) and 30-second stale-lock recovery (`maybeClearStaleMutex`) verify `ownerToken` and pass conditional ETag `{ ifMatch: current.etag }` to Vercel Blob `del()` (catching `BlobPreconditionFailedError`), guaranteeing that a stalled instance or concurrent stale cleaner can **never** delete a newer owner's lock (verified in `tests/api-security.test.ts` Test #28). Read helpers never acquire write mutexes and multi-collection updates acquire locks sequentially (never nested), eliminating lost updates without deadlock. *Testing scope note:* Test #27 verifies 6-way concurrent submission and receipt write serialization against the local POSIX filesystem lock backend; production Vercel Blob uses the same `allowOverwrite: false` + `ifMatch` ETag primitives (statically verified in Test #29), which are not exercised live against Vercel Blob in offline CI. For high-throughput production workloads, V3 migrates these JSON collections to a transactional SQL/KV database (Section 7).
- **Hashed Withdrawal Persistence:** `sanitizeWithdrawalForPersistence` unconditionally strips raw `sourcePayAddress` before writing `withdrawals.json`, storing only `sourcePayAddressHash = SHA-256("egoshield:payaddress:v1:" + payAddress)`.

### 3.6 Smart Contract Escrow & Nullifier Enforcement (`EgoShieldPool.sol` V2)

Implemented in [`contracts/EgoShieldPool.sol`](../contracts/EgoShieldPool.sol) and [`src/lib/egoshield-contract.ts`](../src/lib/egoshield-contract.ts):

- **Live Deployment:** `0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6` on BNB Smart Chain Testnet (Chain ID `97`), deployed in tx `0x3c4d0562a90ff991a0bbf450e34f7c28cfa0dd977b06652f23173dde9077643d` (Block `151632337`), **Exact Match verified** on Sourcify (`matchId: 64518840`) and BscScan Testnet (`solc 0.9.0`, optimizer `200` runs, EVM `paris`, `5,318` bytes).
- **Real `payable` Native `tBNB` Pooled Escrow Custody:**
  - `registerBountyCommitment(bountyId, commitment, ratePerMinCents, targetMinutes)` (`payable`, `onlyOperator`) locks initial native `tBNB` escrow (`0.006 tBNB` live genesis escrow locked across 3 bounties).
  - `fundBounty(bountyId)` (`payable`) allows any robotics lab or third party to top up an active bounty's escrow; `receive()` (`payable`) funds the shared escrow pool (rejecting `0` wei with `ZeroAmount()`).
- **Strict Access Control & Reentrancy Defense:**
  - Immutable `operator` set in constructor; `onlyOperator` guards `registerBountyCommitment`, `settleShieldedBatch`, and `unshieldPayout`, reverting unauthorized callers with `Unauthorized()`.
  - `nonReentrant` lock guard (`_lockStatus` `1 -> 2 -> 1`) wraps `unshieldPayout` and reverts nested re-entry with `ReentrancyBlocked()`.
- **On-Chain Privacy Invariant (`relayer` Field):**
  - `SettlementRecord` and `ShieldedPayoutSettled` record `relayer = msg.sender` (the gasless protocol operator)—never a contributor's wallet address, name, or PayAddress.
- **Dual Replay-Safe Nullifier Registries:**
  - `usedNullifiers[nullifierHash]` enforces single-use batch settlement (reverts duplicates with `NullifierAlreadyUsed()`).
  - `usedWithdrawalNullifiers[withdrawalNullifier]` enforces single-use escrow release in `unshieldPayout` (reverts duplicates with `WithdrawalNullifierAlreadyUsed()`).
- **Checks-Effects-Interactions Native Payout (`unshieldPayout`):**
  - Validates non-zero `withdrawalNullifier` (`ZeroNullifier()`), non-zero `recipient` (`InvalidRecipient()`), non-zero `amountWei` (`ZeroAmount()`), unused withdrawal nullifier (`WithdrawalNullifierAlreadyUsed()`), and contract balance solvency (`InsufficientEscrow()`), burns the nullifier and increments `totalReleasedWei` / `totalWithdrawals` *before* executing `recipient.call{value: amountWei}("")` (`TransferFailed()` on revert).
- **Automated EVM Proof:** `tests/egoshield-pool-evm.test.mjs` runs 16 deterministic EthereumJS VM tests verifying deployment, escrow accounting, access control, replay defense, solvency checks, and event emissions against the compiled `EgoShieldPool.artifact.json`.

---

## 4. Pooled Escrow Unlinkability Rationale

`EgoShieldPool.sol` intentionally commingles native `tBNB` deposits from all robotics lab bounties into a **single shared contract escrow balance** rather than paying contributors directly from Lab-owned wallets or per-clip escrow contracts:

1. **Breaking the Lab → Contributor On-Chain Graph:**
   - Robotics Labs (or the operator) deposit `tBNB` into `EgoShieldPool.sol` via `registerBountyCommitment`, `fundBounty`, or `receive()`.
   - When clips are approved or batch-settled (Step 1), `settleShieldedBatch` burns `nullifierHash = SHA-256({ submissionIds, recipientPayAddress, settledAt })` and records `poolCommitment` and `contentRoot` under the gasless `relayer` address—no contributor wallet or payout amount appears in Step 1.
   - When a contributor later cashes out (Step 2), `unshieldPayout` burns an **independent** `withdrawalNullifier = keccak256("egoshield:unshield:v1:" + sourcePayAddressHash + ":" + sortedReceiptIds.join(","))` and transfers native `tBNB` from the **shared pool balance** to any fresh `0x...` wallet or exchange deposit address.
2. **Zero On-Chain Foreign Key Between Settlement and Unshield:**
   - Because `withdrawalNullifier` is cryptographically domain-separated from Step 1 `nullifierHash` and does not reference any `bountyId` or `contentRoot`, a passive BNB Smart Chain observer cannot deterministically link a `ShieldedPayoutUnshielded` recipient address back to a specific clip settlement or robotics lab bounty.
3. **Exact Payment-Privacy Precision & Practical Anonymity-Set Caveats (Honest Engineering Bounds):**
   - **Step 2 Cash-Out Is Public On-Chain (Unlinkability, Not Hidden-Amount ZK Transfer):** `EgoShieldPool.ShieldedPayoutUnshielded` publicly records `recipient`, `amountWei`, `relayer`, and `withdrawalNullifier` on BNB Smart Chain. Consequently, Step 2 cash-out itself is **not** a hidden-amount private transfer on BSC; the concrete on-chain privacy guarantee is **breaking any deterministic link between a contributor's home video / chore / robotics lab bounty and their public `0x...` cash-out wallet**.
   - As with any pooled escrow system, on-chain unlinkability depends on the **anonymity set size** (concurrent funded bounties, settled clips, and independent withdrawals). In low-traffic periods, immediate back-to-back settle-then-withdraw timing or distinctive exact payout amounts can provide probabilistic side-channel hints. Contributors strengthen unlinkability by batching multiple receipts into a single withdrawal, delaying Step 2 cash-outs, and withdrawing to fresh exchange deposit or single-use `0x...` addresses.
   - In V2, the gasless relayer server still sees the linkage transiently during Step 2 `POST /api/relayer-withdraw` (eliminated in V3.1 via client-side ZK-SNARK withdrawal proofs).

---

## 5. Exact Boundary: AnomaPay SDK v2 vs. BNB Smart Chain (`EgoShieldPool.sol`)

To avoid any ambiguity between client-side cryptography and on-chain execution, the exact division of responsibilities in EgoShield V2 is:

| Layer | Component | What It Actually Performs in V2 | What It Does **NOT** Do in V2 |
| --- | --- | --- | --- |
| **Client-Side Shielded Identity & Keyring** | `@anomaorg/anoma-app-sdk` (`v2.0.1`, [`src/lib/privacy-wallet.ts`](../src/lib/privacy-wallet.ts)) | Generates real 4-key shielded keyrings (`createUserKeyring`: 33B Authority, 33B Discovery, 33B Encryption, 32B Nullifier Commitment) and 135-byte CRC32 Base58 `PayAddress` (`getPayAddressFromKeyring`); strictly throws if SDK initialization fails (never degrades to unverified fallback keys); validates/decodes `PayAddress` checksums (`isValidPayAddress`, `decodePayAddress`); serializes/reconstructs encrypted PBKDF2-SHA256 + AES-256-GCM backups (`toUserKeyringJson`, `fromUserKeyringJson`); powers client-side `AnomaVerifier`. | Does **not** submit transactions to an Anoma Shielded Resource Machine (ARM) rollup, and does **not** generate on-chain Groth16/Plonk ZK proofs verified by BNB Smart Chain. |
| **API Authorization & Key Binding** | WebCrypto ECDSA P-256 ([`src/lib/auth-signature.ts`](../src/lib/auth-signature.ts)) | Binds a device-local ECDSA P-256 keypair to each AnomaPay `PayAddress` to cryptographically authenticate `/api/submissions`, `/api/relayer-settle`, `/api/relayer-withdraw`, and owner-scoped reads on `/api/receipts` & `/api/relayer-withdraw` without MetaMask or browser extensions. | Does **not** replace trustless on-chain ZK ownership proofs for permissionless unshielding (V3.1). |
| **On-Chain Pooled Escrow & Settlement** | `EgoShieldPool.sol` V2 on BNB Smart Chain Testnet (Chain ID `97`, [`contracts/EgoShieldPool.sol`](../contracts/EgoShieldPool.sol)) | Holds real native `tBNB` pooled escrow (`registerBountyCommitment`, `fundBounty`, `receive()`), records confidential bounty & batch commitments, enforces single-use `usedNullifiers` and `usedWithdrawalNullifiers`, and executes reentrancy-guarded `unshieldPayout` native `tBNB` disbursements via the `onlyOperator` gasless relayer. | Does **not** run an on-chain ZK-SNARK/STARK verifier or decrypt AnomaPay shielded notes inside the EVM. |

---

## 6. Explicit Limitations & Current Trust Assumptions

Intellectual honesty is a core requirement of any security architecture. The following trust assumptions and limitations remain in EgoShield V2 Hardened and are explicitly documented alongside their active mitigations:

### 6.1 Gasless Relayer & Operator Trust (`onlyOperator`)

- **Current Limitation:** `EgoShieldPool.sol` authorizes a single immutable `operator` address (held by the gasless relayer server via `BSC_TESTNET_RELAYER_PRIVATE_KEY`) to invoke `registerBountyCommitment`, `settleShieldedBatch`, and `unshieldPayout`. During Step 2 cash-out (`POST /api/relayer-withdraw`), the relayer receives the contributor's chosen `recipientWalletAddress` (`0x...`) to authorize escrow disbursement, and therefore transiently observes the mapping between `sourcePayAddress` / `receiptIds` and the unshielded `0x...` destination during that request.
- **Active Mitigations (Hardened in V2):**
  - On-chain dual nullifier replay maps (`usedNullifiers`, `usedWithdrawalNullifiers`) and server-side atomic receipt locking (`recordServerWithdrawalAtomic`) prevent even a buggy or replaying operator from double-settling or double-withdrawing any receipt.
  - Both `GET /api/clips/[id]/key` and `POST /api/relayer-withdraw` **strictly fail closed with HTTP `503`** whenever BSC Testnet RPC is unreachable—zero offline fallback remains.
  - `POST /api/relayer-withdraw` refuses to auto-drain the relayer's personal gas balance (`503` if contract escrow is insufficient) and enforces rolling 24h caps (`10` txs/account, `0.01 tBNB`/account, `0.025 tBNB` global, `0.00005`–`0.005 tBNB` per withdrawal).
  - `withdrawals.json` never persists raw `sourcePayAddress` (only `SHA-256` `sourcePayAddressHash`), `GET /api/relayer-withdraw` leaks zero rows to unauthenticated callers, and zero API routes read or log client IP headers.

### 6.2 On-Device Face-Detection Limitations (Lighting, Angle & Occlusion False Negatives)

- **Current Limitation:** `CrossBrowserFaceShield` (`src/lib/face-shield.ts`) combines Chromium's native `FaceDetector` API (`fastMode: true`) with a zero-dependency **ITU-R BT.601 YCbCr skin-chrominance cluster detector** (`96×54` downsampled grid, upper `72%` of frame, `Y > 60`, `77 <= Cb <= 127`, `133 <= Cr <= 173`) plus an upper-`14%` guard strip. On **Safari, iOS Safari, and Firefox** (where native `FaceDetector` is unavailable), face detection relies exclusively on the heuristic YCbCr cluster detector.
- **Known Failure Modes:**
  - **Lighting & exposure false negatives:** Dim shadows (`Y <= 60`), strong backlighting/silhouettes, harsh warm tungsten or colored LED lighting shifting `Cb`/`Cr` outside `[77, 127] × [133, 173]`, or very dark / overexposed skin tones can cause a bystander face to miss YCbCr thresholds.
  - **Angle, scale & position false negatives:** Steep side profiles, partially occluded faces, small distant reflections in glossy appliances/mirrors (`areaRatio < 1.2%`), or a face leaning into the lower `28%` hand-manipulation region (intentionally excluded from YCbCr scanning so tabletop hands are not blurred) can evade client-side pixelation.
  - **False positives:** Warm wood cabinetry, cardboard, or tan wall surfaces in the upper `72%` of the frame can occasionally trigger harmless extra mosaic blocks.
- **Active Mitigations:**
  - Live on-canvas redaction preview lets contributors visually confirm coverage before and during recording; EMA smoothing and a `400ms` hold window prevent brief frame-to-frame flicker.
  - Post-capture **Vision QA (`POST /api/verify-clip`)** independently inspects up to `4` redacted canvas frames for unblurred faces (`piiSafe: false` blocks submission before upload).
  - Replacing YCbCr with a bundled same-origin ONNX/WebGPU neural face detector (e.g., BlazeFace / SCRFD with zero external CDN requests) is tracked for V3.

### 6.3 Open Multi-Lab Sandbox Mode & Interactive Demo Media Keys (`src/app/api/labs/register-key` & `src/lib/lab-keys.ts`)

- **Explicit Non-Production Sandbox Disclosure:** While **zero Lab ECDSA signing private keys exist in the repository**, deployments that leave `EGOSHIELD_LAB_API_KEY`, `EGOSHIELD_LAB_AUTH_PUBLIC_JWK`, and `EGOSHIELD_PRODUCTION_LAB_AUTH=true` unset intentionally allow **Open Multi-Lab Sandbox Enrollment** (`POST /api/labs/register-key`) so multiple independent Robotics Labs and evaluators can generate browser-local ECDSA P-256 keypairs and test clip approval against the 3 shared genesis bounties live. **Open Multi-Lab Sandbox mode is explicitly NOT production-ready** because any visitor can enroll a new sandbox Lab key for unowned genesis bounties. Additionally, to allow interactive video decryption testing without an external HSM, `src/lib/lab-keys.ts` embeds a sandbox RSA-2048 JWK pair (`DEMO_LAB_PUBLIC_JWK` / `DEMO_LAB_PRIVATE_JWK`) strictly for client-side AES media unwrapping (never used for payout authorization).
- **Active Production Mitigation:** Production deployments MUST set `EGOSHIELD_PRODUCTION_LAB_AUTH=true` alongside a server-only `EGOSHIELD_LAB_API_KEY` (and optionally a pre-provisioned public-only `EGOSHIELD_LAB_AUTH_PUBLIC_JWK`). This strictly disables open enrollment (failing closed with `503` if `EGOSHIELD_LAB_API_KEY` is omitted, and `401` on any missing/wrong `x-egoshield-lab-key` header) while enforcing per-bounty `labKeyId` isolation (`403` if Lab B attempts to approve a clip on Lab A's bounty). Furthermore, `wrapAesKeyWithLabPublicKey`, `unwrapAesKeyWithLabPrivateKey`, and `generateEphemeralLabKeypair` already support per-Lab HSM/vault RSA-OAEP-256 keypairs where production Labs publish **only their public JWK**.

### 6.4 Bulk `.enc` Media Upload vs. Nym Mixnet Commitment Routing

- **Current Limitation:** Submission commitments (`egoshield_pov_commit`, containing `taskId`, `SHA-256` ciphertext commitment, `durationSec`, and verification `nonce`) are routed over the **3-hop Nym Sphinx Mixnet**. However, bulk encrypted video blobs (`.enc`, up to `15 MB`) upload via standard HTTPS/TLS to `POST /api/clips` (persisted to strictly Private Vercel Blob), and the `4` redacted `384×216` JPEG QA sample frames transit `POST /api/verify-clip` over HTTPS/TLS. Although EgoShield application code never reads, logs, or stores client IP addresses, the hosting edge network (Vercel Edge CDN) still terminates the contributor's TCP/TLS connection during `.enc` blob upload.
- **Active Mitigations:** Bulk payloads are encrypted client-side with AES-256-GCM prior to upload (opaque ciphertext to edge and storage), stored strictly with `access: "private"`, zero IP headers are read or persisted by application routes (enforced in `tests/nym-privacy-audit.test.ts`), and full chunked `.enc` media transport via Nym SOCKS5 / SURBs is scheduled for V3.

### 6.5 Public On-Chain Bounty Pricing & Escrow Metadata

- **Current Limitation:** `EgoShieldPool.registerBountyCommitment` intentionally records `ratePerMinCents`, `targetMinutes`, and `escrowWei` in cleartext on BNB Smart Chain alongside the opaque `bountyId` and `keccak256` `commitment`. An external observer can see *how much* `tBNB` is escrowed and the per-minute payout rate of an anonymous bounty, even though the Lab's corporate name and dataset description are omitted from chain state.
- **Rationale & Mitigation:** Public escrow balances and rates allow contributors to cryptographically verify solvency (`getEscrowStats()`) before dedicating recording time, while real corporate identity and proprietary R&D objectives stay off-chain behind pseudonymous `labAlias` strings.

### 6.6 Server-Proxied Vision QA Providers

- **Current Limitation:** When `GEMINI_API_KEY` or `OPENAI_API_KEY` is configured on the server, `POST /api/verify-clip` forwards the `4` already-redacted `384×216` JPEG frames to Google Gemini (`gemini-2.5-flash` / `gemini-2.0-flash`) or OpenAI (`gpt-4o-mini`) to verify chore authenticity and confirm no unblurred faces escaped redaction.
- **Active Mitigations:** Raw unredacted frames and audio are never sent; only small pre-redacted canvas snapshots leave the device, and they are forwarded strictly from the EgoShield server IP—never from the contributor's browser IP. Contributors can also verify locally via heuristic QA when no external Vision API key is configured.

---

## 7. Roadmap to Trustless V3

| Milestone | Target Trust Assumption / Limitation Eliminated | Engineering Design |
| --- | --- | --- |
| **V3.1 — ZK-SNARK / STARK Settlement & Withdrawal Verifier** | Eliminates `onlyOperator` trust in `settleShieldedBatch` and `unshieldPayout`, bridging AnomaPay shielded notes directly to BNB Chain | Deploy an on-chain Groth16 / Plonk / RISC-0 verifier contract alongside `EgoShieldPool` V3. Contributors generate a client-side proof of AnomaPay note ownership, Merkle root inclusion, and fresh nullifier derivation so any permissionless relayer—or the contributor via a fresh address—can trigger `unshieldPayout` without an operator signature or server-side linkage. |
| **V3.2 — Nym SOCKS5 / SURB Chunked Media Transport** | Eliminates edge TLS IP visibility during `.enc` blob uploads & QA calls | Chunk `.enc` AES-256-GCM ciphertexts (`64 KB`–`256 KB` segments) and dispatch them over a Nym SOCKS5 Network Requester or Single-Use Reply Blocks (SURBs), decoupling contributor IP from the hosting edge across *every* byte of video traffic. |
| **V3.3 — Lab-Managed HSM Key Registry & Verifiable Fair Exchange** | Eliminates bundled demo Lab keys and adds cryptographic key-correctness proofs | Bind each Robotics Lab's HSM/KMS-backed RSA-OAEP or ECIES public key hash and Lab approval public key directly inside `registerBountyCommitment`. Pair with verifiable encryption (ZK-Decrypt / adaptor signatures) proving the escrowed key decrypts the committed `contentCommitmentSha256` ciphertext before escrow unlocks. |
| **V3.4 — Same-Origin Neural Face Shield, Transactional SQL/KV State & Decentralized Encrypted Storage** | Eliminates YCbCr lighting/angle false negatives, JSON-blob mutex write contention at high throughput, and centralized Blob hosting dependency | Bundle a lightweight quantized neural face detector (BlazeFace / SCRFD via ONNX Runtime Web / WebGPU) strictly as a same-origin static asset (zero external CDN requests) for robust multi-angle, multi-lighting redaction on Safari/Firefox/mobile; migrate shared JSON collections (`tasks`, `submissions`, `receipts`, `withdrawals`, `lab-keys`) from mutex-serialized Private Blob JSON documents to a transactional SQL/KV database (e.g., Postgres / Redis / DynamoDB) for high-throughput production concurrency; and migrate `.enc` ciphertext storage to content-addressed BNB Greenfield / IPFS encrypted buckets with deterministic `SHA-256` integrity pinning. |
