# EgoShield

**Privacy-First POV Robotics Data Marketplace on BNB Smart Chain**  
*Powered by `EgoShieldPool.sol` V2, AnomaPay SDK v2, Nym 3-Hop Mixnet, Gemini Vision & WebCrypto*

EgoShield is a standalone privacy protocol enabling household contributors to record first-person (POV) manipulation datasets for robotics and Vision-Language-Action (VLA) AI models while simultaneously protecting **household biometric/audio/EXIF privacy**, **network/IP metadata**, **contributor payout privacy**, and **robotics lab R&D confidentiality**.

- **On-Device Privacy Shield:** Real-time HTML5 `<canvas>` face mosaic (`FaceDetector` + cross-browser YCbCr fallback), hard `audio: false` capture, and EXIF/GPS stripping before encoding.
- **Fair-Exchange Asymmetric Key Custody:** Client-side WebCrypto **AES-256-GCM** clip encryption + **RSA-OAEP-256 (2048-bit)** Lab key wrapping, gated server-side by HTTP `402`/`403` and live on-chain `EgoShieldPool.isNullifierUsed(...)` verification.
- **3-Hop Nym Sphinx Mixnet:** Real browser WASM mixnet commitment routing with verified decrypted round-trip echo proofs, zero-IP server invariants, and live leak detection.
- **100% Walletless Shielded Payouts:** Local 4-key **AnomaPay SDK v2** keyring (`135`-byte CRC32 Base58 `PayAddress`), PBKDF2-SHA256 + AES-256-GCM encrypted backup/restore, gasless BNB Smart Chain settlement, and native `tBNB` escrow cash-out via `EgoShieldPool.unshieldPayout`.

---

## Live Verified Smart Contract (`EgoShieldPool.sol` V2)

`EgoShieldPool.sol` V2 is deployed and Exact-Match verified on **BNB Smart Chain Testnet (Chain ID `97` / `0x61`)**, holding real native `tBNB` escrow custody, confidential bounty commitments, replay-resistant settlement nullifiers, and reentrancy-guarded native payout unshielding.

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
- Combines native browser `FaceDetector` with a zero-dependency **ITU-R BT.601 YCbCr skin-chrominance cluster detector** (Safari/Firefox ready, zero external ML CDN downloads), EMA temporal smoothing, a `400ms` hold window, and an upper-frame privacy guard.
- Burns `14px` mosaic pixelation directly onto the `960×540` `<canvas>` *before* encoding, enforces `audio: false` at `getUserMedia` capture, strips camera EXIF/GPS metadata through canvas re-encoding, and provides both a **Demo POV Simulator** and **Desktop → Mobile QR Handoff** (`?mode=camera`).

### 2. Server-Proxied Gemini Vision AI Chore & PII QA
- Implemented in [`src/app/api/verify-clip/route.ts`](src/app/api/verify-clip/route.ts).
- Samples up to `4` small JPEG frames (`384×216`) strictly from the **already-redacted `<canvas>`** and proxies them server-side to **Gemini Vision** (`gemini-2.5-flash` / `gemini-2.0-flash`, optional **OpenAI** `gpt-4o-mini` fallback, or local heuristic QA).
- Verifies both task authenticity (`matchesTask`) and absence of unblurred faces (`piiSafe`) with a `55` confidence gate, blocking off-task or PII-unsafe clips before upload while keeping contributor IPs completely isolated from AI providers.

### 3. AES-256-GCM Encryption, RSA-OAEP-256 Lab Key Custody & Server-Gated Fair Exchange
- Implemented in [`src/lib/crypto.ts`](src/lib/crypto.ts), [`src/lib/lab-keys.ts`](src/lib/lab-keys.ts), [`src/app/api/submissions/route.ts`](src/app/api/submissions/route.ts), and [`src/app/api/clips/[id]/key/route.ts`](src/app/api/clips/[id]/key/route.ts).
- Encrypts each verified clip in-browser with a fresh **AES-256-GCM** key and `12`-byte CSPRNG IV, commits `SHA-256(ciphertext)`, and uploads the opaque `.enc` file to Private Vercel Blob via `POST /api/clips`.
- Wraps the raw `32`-byte AES key using **RSA-OAEP-256 (`2048`-bit)** under the Robotics Lab's public JWK.
- **Fair-Exchange Enforcement:** `sanitizeSubmissionForClient` unconditionally strips `wrappedKeyBase64` from all `/api/submissions` responses. `GET /api/clips/[id]/key` enforces **HTTP `402 Payment Required`** prior to settlement and queries live **`EgoShieldPool.isNullifierUsed(...)`** on BSC Testnet—failing closed with **HTTP `403 Forbidden`** if the settlement nullifier is not burned on-chain. Only settled clips unlock in [`/labs`](src/app/labs/page.tsx) for client-side RSA unwrapping and AES-256-GCM playback.

### 4. Nym 3-Hop Sphinx Mixnet Routing & Leak Detection
- Implemented in [`src/lib/nym-client.ts`](src/lib/nym-client.ts), `src/lib/nym-audit.ts`, and `NymAuditPanel` inside [`/payouts`](src/app/payouts/page.tsx).
- Connects a browser WASM singleton (`@nymproject/sdk-full-fat`) to the live Nym Mixnet, extracts the real Gateway ID, dispatches a 3-hop Sphinx-encrypted commitment packet (`egoshield_pov_commit`), and verifies a real decrypted round-trip echo (`sphinxEchoVerified`, exact `latencyMs`, `zeroIpStored: true`).
- Reports unreachable gateways honestly (`gateway-unreachable`, never synthetic addresses), enforces a zero-IP-header invariant across all 11 API routes, and exposes an interactive runtime leak detector + simulated bypass probe in `/payouts`.

### 5. Walletless AnomaPay 4-Key Keyring, `EgoShieldPool` V2 Escrow Unshield & Dual Cryptographic Verifiers
- Implemented in [`src/lib/privacy-wallet.ts`](src/lib/privacy-wallet.ts), [`src/components/AnomaVerifier.tsx`](src/components/AnomaVerifier.tsx), [`src/app/api/relayer-settle/route.ts`](src/app/api/relayer-settle/route.ts), and [`src/app/api/relayer-withdraw/route.ts`](src/app/api/relayer-withdraw/route.ts).
- Generates an `@anomaorg/anoma-app-sdk` 4-key shielded keyring (Authority, Discovery, Encryption, Nullifier Commitment) and **135-byte CRC32 Base58 `PayAddress`** with zero MetaMask or browser extension required.
- Supports client-side **PBKDF2-SHA256 (`120,000` iterations) + AES-256-GCM** encrypted keyring backup & verified restore (`egoshield.anomapay-keyring-backup.v1`).
- **Two-Step Shielded Payout & Unshield:**
  1. **Step 1 (Shielded Settlement):** `POST /api/relayer-settle` (or Lab approval via `POST /api/labs/approve-clip`) calls `EgoShieldPool.settleShieldedBatch(...)`, burning a replay-resistant `nullifierHash` under the gasless `relayer` without recording any contributor wallet on-chain.
  2. **Step 2 (Native Escrow Cash-Out):** `POST /api/relayer-withdraw` burns a deterministic `withdrawalNullifier` and calls `EgoShieldPool.unshieldPayout(...)`, releasing real native `tBNB` directly from contract escrow to any pasted `0x...` exchange or personal BNB wallet address.
- **Dual Cryptographic Verifiers (`AnomaVerifier`):** Independently validates 135-byte CRC32 `PayAddress` decoding (detecting 1-character edits) and Selective Disclosure Audit Proofs (`egoshield.selective-disclosure.v1`, detecting `$0.01` tampering) cross-checked live against `EgoShieldPool.isNullifierUsed`.

---

## 60-Second Independent Verification Guide

Clone the repository and run these five commands to independently verify the smart contract, cryptography, fair-exchange locks, privacy invariants, build integrity, and live Nym Mixnet routing:

```bash
# 1. Install dependencies
npm install

# 2. Run the full automated test suite
#    - tests/egoshield-pool-evm.test.mjs  (16 EthereumJS EVM tests: escrow custody, onlyOperator,
#                                          nonReentrant, nullifier replay defense, unshieldPayout)
#    - tests/crypto-fair-exchange.test.ts (12 WebCrypto + RSA-OAEP-256 + AnomaPay SDK v2 tests:
#                                          AES-256-GCM tamper checks, key redaction, CRC32 & receipt checks)
#    - tests/nym-privacy-audit.test.ts    (Static & runtime checks: zero IP headers in API routes,
#                                          zero direct browser BSC-RPC/VLM leaks, zero font/analytics leaks)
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

- **[`docs/PRIVACY_THREAT_MODEL.md`](docs/PRIVACY_THREAT_MODEL.md)** — Formal threat model covering all 3 privacy surfaces, the complete 6-actor × 10-artifact visibility matrix, implemented cryptographic & `EgoShieldPool.sol` V2 controls, transparent engineering disclosure of current trust assumptions, and the V3 trustless ZK + Nym SOCKS5 + HSM roadmap.
- **[`docs/NYM_PRIVACY_AUDIT.md`](docs/NYM_PRIVACY_AUDIT.md)** — Full Nym Mixnet architecture audit, complete 14-flow browser & server outbound network inventory, zero-IP server invariant proof, accidental bypass / leak detection (`src/lib/nym-audit.ts`, `NymAuditPanel`), and live 3-flow Sphinx latency benchmarks.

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
| `GEMINI_API_KEY` | Recommended | Heuristic QA fallback | Primary **Gemini Vision** API key (`gemini-2.5-flash` / `gemini-2.0-flash`) for server-proxied redacted clip verification at `/api/verify-clip`. |
| `OPENAI_API_KEY` | Optional | Unused if `GEMINI_API_KEY` is set | Secondary **OpenAI Vision** (`gpt-4o-mini`) fallback provider for `/api/verify-clip`. |
| `BLOB_READ_WRITE_TOKEN` | For Vercel deployment | Local `/tmp/egoshield-store` fallback | Authenticates Private **Vercel Blob** persistence for bounties, submissions, settlement receipts, withdrawals, and AES-256-GCM `.enc` ciphertexts. |
| `BLOB_STORE_ID` | Optional | Auto-injected by Vercel Blob | Vercel Blob store identifier enabling shared cross-device storage detection alongside `BLOB_READ_WRITE_TOKEN`. |
