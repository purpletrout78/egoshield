# EgoShield Formal Privacy Threat Model

**Protocol Version:** V2 (`EgoShieldPool.sol` Native Escrow & Fair-Exchange Architecture)  
**Target Chain:** BNB Smart Chain Testnet (Chain ID `97` / `0x61`)  
**Verified Contract:** [`0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6`](https://testnet.bscscan.com/address/0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6) (Sourcify Exact Match `matchId: 64518840`)

This document formally specifies EgoShield's security boundaries, actor-by-actor data visibility, implemented cryptographic and smart contract controls, explicit current trust assumptions, and the engineering roadmap to a trustless V3 release.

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
   - **Contributor earnings privacy:** Contributors operate **100% walletlessly** using a local 4-key **AnomaPay SDK v2** shielded keyring (`@anomaorg/anoma-app-sdk`) and a 135-byte CRC32-checksummed `PayAddress`. On-chain settlements on `EgoShieldPool.sol` emit only `poolCommitment`, `nullifierHash`, `contentRoot`, `clipCount`, and the gasless protocol `relayer` address—never a contributor wallet or identity.
   - **Robotics Lab R&D confidentiality:** Labs fund bounties on-chain using deterministic `keccak256` commitments and pseudonymous off-chain aliases (e.g., `Confidential Lab #04`), preventing competitors from linking public on-chain escrow activity to specific corporate R&D roadmaps.
   - **Atomic-style fair exchange:** Labs cannot obtain a clip's RSA-OAEP-256 wrapped decryption key until payment settlement is confirmed both in server state and via live on-chain `EgoShieldPool.isNullifierUsed(...)` verification.

### Trust Boundaries & Data Flow

```text
+-----------------------------------------------------------------------------+
| TRUST ZONE 1: CONTRIBUTOR DEVICE (Browser / Mobile Camera)                  |
|  - Raw Camera (audio: false) -> CrossBrowserFaceShield (FaceDetector+YCbCr) |
|  - Redacted Canvas -> 4x 384x216 JPEG QA samples + WebM/MP4 Video           |
|  - WebCrypto AES-256-GCM (fresh 256-bit key + 12B IV) -> .enc Ciphertext    |
|  - WebCrypto RSA-OAEP-256 (Lab Public JWK) -> 256B Wrapped AES Key          |
|  - Local AnomaPay 4-Key Shielded Keyring (135B CRC32 PayAddress)            |
+-------------------+---------------------------+-----------------------------+
                    |                           |
   (3-Hop Sphinx)   |                           | (HTTPS TLS, Zero App IP Log)
                    v                           v
+-----------------------------------+   +-------------------------------------+
| TRUST ZONE 2: NYM MIXNET          |   | TRUST ZONE 3: SERVER / RELAYER      |
|  - Entry Gateway -> 3 Mix Nodes   |   |  - /api/verify-clip -> Gemini/OAI   |
|  - Decrypts Sphinx echo nonce +   |   |  - /api/clips -> Private Blob (.enc)|
|    SHA-256 commitment proof       |   |  - /api/submissions (strips keys!)  |
|  - Zero payload visibility        |   |  - /api/clips/[id]/key (402/403)    |
+-----------------------------------+   |  - /api/relayer-settle & -withdraw  |
                                        +------------------+------------------+
                                                           |
                               (Server-Only BSC RPC)       | (Settled Key Release)
                                                           v
+-----------------------------------+   +-------------------------------------+
| TRUST ZONE 4: BNB SMART CHAIN     |   | TRUST ZONE 5: ROBOTICS LAB CLIENT   |
|  - EgoShieldPool.sol (V2 Escrow)  |   |  - Holds RSA-OAEP-256 Private Key   |
|  - Stores commitments, nullifiers |   |  - Calls /api/labs/approve-clip     |
|    & native tBNB escrow only      |   |  - Fetches /api/clips/[id]/key      |
|  - relayer == operator (never     |   |  - Unwraps AES key + decrypts .enc  |
|    contributor address)           |   |    strictly client-side             |
+-----------------------------------+   +-------------------------------------+
```

### Adversary Model

| Adversary Class | Capabilities | Primary Threats Mitigated |
| --- | --- | --- |
| **Curious / Malicious Robotics Lab** | Full access to `/labs`, `/api/submissions`, `/api/clips/[id]`, `/api/clips/[id]/key`, and its own RSA-OAEP-256 private key. | Downloading or decrypting clips without paying; recovering contributor faces, voices, home IP, or personal wallet identity. |
| **Passive Blockchain Analytics Firm** | Full historical archive of BNB Smart Chain transactions, logs, contract storage, and `EgoShieldPool` events. | Linking contributor payout graphs to clips, determining contributor identities from `ShieldedPayoutSettled`, or identifying corporate robotics labs from bounty commitments. |
| **Honest-but-Curious Storage Provider** | Full read access to Private Vercel Blob objects (`egoshield/clips/*.enc` and JSON state files). | Viewing recorded household video footage or decrypting `.enc` blobs without the Lab's RSA-OAEP-256 private key. |
| **Passive Network / ISP Eavesdropper** | Observes traffic exiting contributor home networks or transit between mixnet relays. | Correlating submission commitments via mixnet packet timing/routing or identifying direct contributor calls to blockchain RPCs / AI APIs. |
| **Compromised / Replay Attacker** | Attempts to replay settlement nullifiers, withdrawal nullifiers, or tamper with AnomaPay PayAddresses / selective-disclosure receipts. | Double-draining `EgoShieldPool` escrow (`NullifierAlreadyUsed`, `WithdrawalNullifierAlreadyUsed`), unauthorized operator calls (`Unauthorized`), or forging tax/audit receipts. |

---

## 2. Complete Actor-by-Actor Visibility Matrix

The matrix below maps **every sensitive data artifact** across all **six system actors** in the currently deployed V2 architecture.

| Data Artifact | Contributor Device | Robotics Lab | Private Vercel Blob Storage | Gasless Relayer / Operator | Nym Mixnet Gateways & Mix Nodes | Public BNB Smart Chain Observer |
| --- | --- | --- | --- | --- | --- | --- |
| **Raw Face / Voice / EXIF** | **Visible** (transient in-memory camera buffer; immediately redacted on `<canvas>`, `audio: false`, EXIF stripped) | **Never Exposed** | **Never Exposed** | **Never Exposed** | **Never Exposed** | **Never Exposed** |
| **Unencrypted Video Frames** | **Visible** (redacted `<canvas>` stream only; encrypted to `.enc` before upload) | **Visible Only After On-Chain Settlement** (redacted, audio-free frames decrypted client-side via Lab RSA private key) | **Never Exposed** (stores AES-256-GCM `.enc` ciphertext only) | **Never Exposed** | **Never Exposed** | **Never Exposed** |
| **Redacted Sample Frames (4×384×216)** | **Visible** (captured from already-redacted `<canvas>` at JPEG quality `0.76`) | **Never Exposed** | **Never Exposed** (not persisted to Blob storage) | **Redacted / Transient Proxy Only** (`POST /api/verify-clip` forwards redacted JPEGs to Gemini/OpenAI Vision without storing them) | **Never Exposed** | **Never Exposed** |
| **AES-256-GCM Ciphertext** | **Visible** (generated locally via WebCrypto `encryptVideoBlob`) | **Redacted / Encrypted Only** (retrievable via `/api/clips/[id]`; opaque without released RSA-wrapped key) | **Redacted / Encrypted Only** (`egoshield/clips/<id>.enc` ciphertext bytes only) | **Redacted / Encrypted Only** (proxies opaque `.enc` stream via `/api/clips/[id]`) | **Commitment / Hash Only** (routes `SHA-256(ciphertext)` commitment inside Sphinx packet, not bulk video) | **Commitment / Hash Only** (`contentRoot` hash of sorted `SHA-256` commitments in `settleShieldedBatch`) |
| **Video Decryption Key (RSA-OAEP-256)** | **Visible** (generates raw 32B AES key, wraps with Lab RSA-OAEP-256 public JWK, strips `wrappedKeyBase64` locally post-submit) | **Visible Only After On-Chain Settlement** (released via `/api/clips/[id]/key` after `status === "settled_privately"` + `isNullifierUsed == true`, then unwrapped with Lab private key) | **Redacted / Encrypted Only** (stores 256B RSA-OAEP-256 `wrappedKeyBase64` ciphertext only; never plaintext AES key) | **Redacted / Encrypted Only** (cannot unwrap RSA-OAEP-256 ciphertext without Lab private key; enforces HTTP `402`/`403` fair-exchange gate) | **Never Exposed** | **Never Exposed** |
| **Contributor Home IP** | **Visible** (device local network interface) | **Never Exposed** | **Never Exposed** (uploads proxied by Next.js server; storage sees server IP only) | **Never Exposed in Application Code** (zero API routes read/log `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, or `request.ip`; hosting edge terminates TLS for direct HTTPS calls — see Section 4.3) | **Entry Gateway Only** (Entry Gateway sees IP + encrypted Sphinx packet; 3 Mix Nodes & Exit see zero source IP) | **Never Exposed** (contributor browser never calls BSC RPC directly) |
| **Contributor Identity / Real Wallet** | **Visible** (local AnomaPay 4-key keyring in `localStorage` + optional user-pasted `0x...` cash-out address) | **Never Exposed** (sees only pseudonymous `submissionId` and shielded `contributorPayAddress` if present in record metadata, never real wallet/identity) | **Pseudonymous PayAddress Only** (stores shielded AnomaPay `PayAddress` on receipts/submissions; zero PII or wallet login) | **Pseudonymous PayAddress Only** (observes user-chosen `0x...` destination only if/when contributor executes Step 2 cash-out) | **Never Exposed** (sees ephemeral Nym client address only) | **Never Exposed at Settlement** (`SettlementRecord.relayer` is always the operator; Step 2 `unshieldPayout` emits user-chosen `recipient` `0x...` address unlinked from `nullifierHash`) |
| **Lab Identity & R&D Roadmap** | **Pseudonymous Alias Only** (sees `labAlias` e.g. `Confidential Lab #04` and chore framing instructions, not corporate identity) | **Visible** (Lab owns its corporate identity and private bounty roadmap) | **Pseudonymous Alias Only** (stores `labAlias` and public chore spec; corporate identity remains off-chain) | **Pseudonymous Alias Only** (registers `keccak256` commitment + `ratePerMinCents` + `targetMinutes` via operator) | **Never Exposed** (sees `taskId` string only inside encrypted Sphinx packet) | **Commitment / Hash Only** (`bountyId`, `keccak256` `commitment`, `ratePerMinCents`, `targetMinutes` only — zero corporate name or task description) |
| **Bounty Escrow Amount (`tBNB`)** | **Visible** (read via `/api/chain-state` so contributors verify solvency before recording) | **Visible** (funded via `registerBountyCommitment` / `fundBounty` / `receive()`) | **Not Primary Source** (live escrow accounting is authoritative on-chain) | **Visible** (executes on-chain funding and queries `getEscrowStats()`) | **Never Exposed** | **Visible** (`escrowWei`, `totalEscrowedWei`, `totalReleasedWei`, `address(this).balance` are intentionally public for verifiable solvency) |
| **Payout & Cash-Out Destination** | **Visible** (owns local AnomaPay `PayAddress` for Step 1 and supplies destination `0x...` for Step 2) | **Never Exposed** (Lab approval settles to shielded pool commitment; Lab never sees contributor cash-out `0x...` address) | **Step 1 PayAddress & Step 2 Withdrawal Log** (`receipts.json` holds shielded `PayAddress`; `withdrawals.json` logs Step 2 `recipientWalletAddress` and `txHash`) | **Visible During Step 2 Unshield** (receives `recipientWalletAddress` in `POST /api/relayer-withdraw` to invoke `EgoShieldPool.unshieldPayout`) | **Never Exposed** | **Step 1: Never Exposed** (`settleShieldedBatch` emits commitment + nullifier only). **Step 2: Visible** (`ShieldedPayoutUnshielded` emits `withdrawalNullifier`, `recipient`, `amountWei`, `relayer` — unlinked on-chain from Step 1 `nullifierHash`) |

---

## 3. Cryptographic & Smart Contract Controls Implemented Today

Every control below is live in the repository and covered by automated verification suites.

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

### 3.3 Server-Enforced Fair-Exchange Key Release

Implemented in [`src/lib/lab-keys.ts`](../src/lib/lab-keys.ts), [`src/app/api/submissions/route.ts`](../src/app/api/submissions/route.ts), and [`src/app/api/clips/[id]/key/route.ts`](../src/app/api/clips/[id]/key/route.ts):

- **Zero Key Leakage on List & Mutation Endpoints:** `sanitizeSubmissionForClient` unconditionally deletes `wrappedKeyBase64` from every response returned by `GET /api/submissions`, `POST /api/submissions`, and `PATCH /api/submissions`—in both `pending_payout` and `settled_privately` states—setting `keyEscrowed` and `Cache-Control: no-store`.
- **Two-Stage Settlement Gate (`GET /api/clips/[id]/key`):**
  1. **Lock #1 — Server Settlement State (`HTTP 402 Payment Required`):** If `sub.status !== "settled_privately"`, the endpoint returns HTTP `402` (`{ ok: false, locked: true }`) and refuses to release `wrappedKeyBase64`.
  2. **Lock #2 — Live On-Chain Nullifier Verification (`HTTP 403 Forbidden`):** Resolves the clip's settlement receipt, normalizes `receipt.nullifierHash` to strict `bytes32`, and executes a live `readContract` call against `EgoShieldPool.isNullifierUsed(nullifierBytes32)` on BSC Testnet (5-second timeout with primary + publicnode fallback). If `isNullifierUsed` returns `false` or the nullifier hash is malformed, the server **fails closed with HTTP `403`** (`{ ok: false, locked: true, onChainVerified: false }`).
  - Only after both locks pass does the endpoint return HTTP `200` (`Cache-Control: no-store`) containing `wrappedKeyBase64`, `keyWrapAlgorithm`, `labKeyFingerprint`, `encryptionIvHex`, and `onChainVerified: true`, allowing the Lab browser to unwrap the AES key locally and decrypt `/api/clips/[id]` in memory.

### 3.4 Smart Contract Escrow & Nullifier Enforcement (`EgoShieldPool.sol` V2)

Implemented in [`contracts/EgoShieldPool.sol`](../contracts/EgoShieldPool.sol) and [`src/lib/egoshield-contract.ts`](../src/lib/egoshield-contract.ts):

- **Live Deployment:** `0xD2ccE02ad04a9f47bd588935A2B976E90a8592E6` on BNB Smart Chain Testnet (Chain ID `97`), deployed in tx `0x3c4d0562a90ff991a0bbf450e34f7c28cfa0dd977b06652f23173dde9077643d` (Block `151632337`), **Exact Match verified** on Sourcify (`matchId: 64518840`) and BscScan Testnet (`solc 0.9.0`, optimizer `200` runs, EVM `paris`, `5,318` bytes).
- **Real `payable` Native `tBNB` Escrow Custody:**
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

### 3.5 AnomaPay SDK v2 Keyring, Encrypted Backup & Selective Disclosure

Implemented in [`src/lib/privacy-wallet.ts`](../src/lib/privacy-wallet.ts) and [`src/components/AnomaVerifier.tsx`](../src/components/AnomaVerifier.tsx):

- **4-Key Shielded Keyring (`@anomaorg/anoma-app-sdk`):** Generates independent Authority (`33B`), Discovery (`33B`), Encryption (`33B`), and Nullifier Commitment (`32B`) keys encoded with a `4B` CRC32 checksum into a **135-byte Base58 `PayAddress`** (`createUserKeyring`, `getPayAddressFromKeyring`, `decodePayAddress`, `isValidPayAddress`).
- **Encrypted Keyring Portability (`egoshield.anomapay-keyring-backup.v1`):** Exports and restores the full keyring client-side using **PBKDF2-SHA256** (`120,000` iterations, random `16`-byte salt) + **AES-256-GCM** (random `12`-byte IV). On restore, re-imports `sdkKeyringJson` via `fromUserKeyringJson` and cryptographically asserts that the reconstructed `PayAddress` matches the backup header.
- **Selective Disclosure Audit Proofs (`egoshield.selective-disclosure.v1`):** Contributors can export a signed-digest JSON receipt for tax or compliance disclosure without exposing other clips or home footage. `AnomaVerifier` independently validates both 135-byte CRC32 `PayAddress` integrity (detecting any 1-character flip) and canonical SHA-256 receipt digests (detecting any `$0.01` amount alteration) while querying live `EgoShieldPool.isNullifierUsed` status on BSC Testnet.

---

## 4. Explicit Limitations & Current Trust Assumptions

Intellectual honesty is a core requirement of any security architecture. The following trust assumptions and limitations exist in EgoShield V2 today and are explicitly documented alongside their active mitigations:

### 4.1 Gasless Relayer & Operator Trust (`onlyOperator`)

- **Current Limitation:** `EgoShieldPool.sol` authorizes a single immutable `operator` address (held by the gasless relayer server via `BSC_TESTNET_RELAYER_PRIVATE_KEY`) to invoke `registerBountyCommitment`, `settleShieldedBatch`, and `unshieldPayout`. During Step 2 cash-out (`POST /api/relayer-withdraw`), the relayer receives the contributor's chosen `recipientWalletAddress` (`0x...`) to authorize escrow disbursement, and therefore observes the mapping between `sourcePayAddress` / `receiptIds` and the unshielded `0x...` destination during that API request. Additionally, in `GET /api/clips/[id]/key`, if the BSC Testnet RPC is completely unreachable (timeout/network outage during offline local development), the handler falls back to `receipt.isLiveTestnetTx` rather than rejecting with HTTP `503` (whereas an explicit `false` from `isNullifierUsed` always fails closed with HTTP `403`).
- **Active Mitigations:**
  - On-chain nullifier replay maps (`usedNullifiers`, `usedWithdrawalNullifiers`) prevent even a buggy or replaying operator from double-settling or double-withdrawing any receipt.
  - Contributors retain non-custodial ownership of their local AnomaPay 4-key keyrings and encrypted backups.
  - Step 2 withdrawals are capped on testnet (`0.00005`–`0.005 tBNB`), and the UI encourages contributors to withdraw to fresh exchange deposit addresses (Binance, OKX, Coinbase) or single-use burner `0x...` wallets rather than reused personal addresses.
  - Zero API routes read or persist client IP headers.

### 4.2 Interactive Demo Robotics Lab Private Key (`src/lib/lab-keys.ts`)

- **Current Limitation:** To allow independent reviewers and protocol evaluators to test complete end-to-end **RSA-OAEP-256 key unwrapping + AES-256-GCM video decryption** live in `/labs` without provisioning an external Hardware Security Module (HSM), `src/lib/lab-keys.ts` currently embeds a dedicated demo Robotics Lab RSA-2048 JWK pair (`DEMO_LAB_PUBLIC_JWK` and `DEMO_LAB_PRIVATE_JWK`). Because the demo private JWK is bundled in the client codebase, any party with access to the demo repository could unwrap keys wrapped specifically for the demo Lab public key once released.
- **Production Isolation Model:** The cryptographic primitives (`wrapAesKeyWithLabPublicKey(rawKey, labPublicJwk)`, `unwrapAesKeyWithLabPrivateKey(wrappedKey, labPrivateJwk)`, and `generateEphemeralLabKeypair()`) already support arbitrary per-Lab RSA-OAEP-256 keypairs. In multi-tenant production, each Robotics Lab generates its keypair exclusively inside its own HSM or air-gapped local browser vault, registers **only its public JWK** on its bounties, and never ships or exposes its private key to EgoShield servers, repositories, or contributors.

### 4.3 Bulk `.enc` Media Upload vs. Nym Mixnet Commitment Routing

- **Current Limitation:** Submission commitments (`egoshield_pov_commit`, containing `taskId`, `SHA-256` ciphertext commitment, `durationSec`, and verification `nonce`) are routed over the **3-hop Nym Sphinx Mixnet**. However, bulk encrypted video blobs (`.enc`, up to `15 MB`) upload via standard HTTPS/TLS to `POST /api/clips` (persisted to Private Vercel Blob), and the `4` redacted `384×216` JPEG QA sample frames transit `POST /api/verify-clip` over HTTPS/TLS. Although EgoShield application code never reads, logs, or stores client IP addresses, the hosting edge network (Vercel Edge CDN) still terminates the contributor's TCP/TLS connection during `.enc` blob upload.
- **Active Mitigations:** Bulk payloads are encrypted client-side with AES-256-GCM prior to upload (opaque ciphertext to edge and storage), zero IP headers are read or persisted by application routes (enforced in `tests/nym-privacy-audit.test.ts`), and full chunked `.enc` media transport via Nym SOCKS5 / SURBs is scheduled for V3.

### 4.4 Public On-Chain Bounty Pricing & Escrow Metadata

- **Current Limitation:** `EgoShieldPool.registerBountyCommitment` intentionally records `ratePerMinCents`, `targetMinutes`, and `escrowWei` in cleartext on BNB Smart Chain alongside the opaque `bountyId` and `keccak256` `commitment`. An external observer can see *how much* `tBNB` is escrowed and the per-minute payout rate of an anonymous bounty, even though the Lab's corporate name and dataset description are omitted from chain state.
- **Rationale & Mitigation:** Public escrow balances and rates allow contributors to cryptographically verify solvency (`getEscrowStats()`) before dedicating recording time, while real corporate identity and proprietary R&D objectives stay off-chain behind pseudonymous `labAlias` strings.

### 4.5 Server-Proxied Vision QA Providers

- **Current Limitation:** When `GEMINI_API_KEY` or `OPENAI_API_KEY` is configured on the server, `POST /api/verify-clip` forwards the `4` already-redacted `384×216` JPEG frames to Google Gemini (`gemini-2.5-flash` / `gemini-2.0-flash`) or OpenAI (`gpt-4o-mini`) to verify chore authenticity and confirm no unblurred faces escaped redaction.
- **Active Mitigations:** Raw unredacted frames and audio are never sent; only small pre-redacted canvas snapshots leave the device, and they are forwarded strictly from the EgoShield server IP—never from the contributor's browser IP. Contributors can also verify locally via heuristic QA when no external Vision API key is configured.

---

## 5. Roadmap to Trustless V3

| Milestone | Target Trust Assumption Eliminated | Engineering Design |
| --- | --- | --- |
| **V3.1 — ZK-SNARK / STARK Settlement & Withdrawal Verifier** | Eliminates `onlyOperator` trust in `settleShieldedBatch` and `unshieldPayout` | Deploy an on-chain Groth16 / Plonk / RISC-0 verifier contract alongside `EgoShieldPool` V3. Contributors generate a client-side proof of AnomaPay note ownership, Merkle root inclusion, and fresh nullifier derivation so any permissionless relayer—or the contributor via a fresh address—can trigger `unshieldPayout` without an operator signature. |
| **V3.2 — Nym SOCKS5 / SURB Chunked Media Transport** | Eliminates edge TLS IP visibility during `.enc` blob uploads & QA calls | Chunk `.enc` AES-256-GCM ciphertexts (`64 KB`–`256 KB` segments) and dispatch them over a Nym SOCKS5 Network Requester or Single-Use Reply Blocks (SURBs), decoupling contributor IP from the hosting edge across *every* byte of video traffic. |
| **V3.3 — Lab-Managed HSM Key Registry & Verifiable Fair Exchange** | Eliminates bundled demo Lab private key and adds cryptographic key-correctness proofs | Bind each Robotics Lab's HSM/KMS-backed RSA-OAEP or ECIES public key hash directly inside `registerBountyCommitment`. Pair with verifiable encryption (ZK-Decrypt / adaptor signatures) proving the escrowed key decrypts the committed `contentCommitmentSha256` ciphertext before escrow unlocks. |
| **V3.4 — Strict Fail-Closed RPC & Decentralized Encrypted Storage** | Eliminates offline RPC fallback and centralized Blob hosting dependency | Enforce strict HTTP `503` fail-closed on RPC errors in `/api/clips/[id]/key` for production builds, and store `.enc` ciphertexts on content-addressed BNB Greenfield / IPFS encrypted buckets with deterministic `SHA-256` integrity pinning. |
