# EgoShield

**Privacy-First POV Robotics Data Marketplace on BNB Chain**  
*Powered by `EgoShieldPool.sol`, AnomaPay & Nym Mixnet*

Record first-person (POV) household chores for robotics & VLA (Vision-Language-Action) AI training while keeping your **home, face, voice, IP metadata, and wallet earnings private**.

---

## Live Smart Contract (`EgoShieldPool.sol`)

`EgoShieldPool.sol` is deployed live on **BNB Smart Chain Testnet (Chain ID `97` / `0x61`)** to anchor confidential bounty escrow commitments and enforce on-chain nullifier anti-double-spend protection for shielded batch settlements.

| Parameter | Value |
| --- | --- |
| **Network** | BNB Smart Chain Testnet (`Chain ID 97`) |
| **Contract Address** | [`0xcf66f9f269f7489bc45046e620b71de8a7ee3de8`](https://testnet.bscscan.com/address/0xcf66f9f269f7489bc45046e620b71de8a7ee3de8) |
| **Source Verification** | **Exact Match Verified** on [Sourcify (Chain 97)](https://repo.sourcify.dev/97/0xCf66F9f269F7489bc45046e620b71de8A7eE3De8) & forwarded to [BscScan Testnet](https://testnet.bscscan.com/address/0xCf66F9f269F7489bc45046e620b71de8A7eE3De8#code) |
| **Deployment Tx** | [`0x058af3f98db4812162a95a98db1cada887c10486337121162f7fc57ce3eb51eb`](https://testnet.bscscan.com/tx/0x058af3f98db4812162a95a98db1cada887c10486337121162f7fc57ce3eb51eb) |
| **Core On-Chain Functions** | `registerBountyCommitment(...)`, `settleShieldedBatch(...)`, `getPoolStats()`, `isNullifierUsed(...)` |

Live network metrics on `/`, bounty escrow links on `/tasks` & `/labs`, and nullifier verification on `/payouts` read directly from `EgoShieldPool` via `/api/chain-state`.

---

## Privacy & Verification Architecture

1. **On-Device Visual & Audio Redaction (`PovRecorderStudio`)**
   - Live HTML5 `<canvas>` pipeline applies real-time face/upper-frame mosaic redaction (native `FaceDetector` API + upper-zone guard) *before* encoding.
   - Records video-only streams (`audio: false` / zero audio tracks) so household voices are never captured.
   - Re-encoding through canvas automatically strips EXIF/GPS camera metadata.
   - Includes a **Demo POV Simulator** mode so reviewers without a webcam/head-mount can run the full recording → redaction → encryption → Nym Mixnet → on-chain payout flow end-to-end.

2. **Gemini Vision AI Chore QA & AES-256-GCM Encryption (`src/lib/crypto.ts`, `/api/verify-clip`)**
   - Samples up to 4 small JPEG frames (`384×216`) from the **already-redacted `<canvas>`** (zero raw faces ever leave the device) and verifies chore accuracy and PII safety via `POST /api/verify-clip` (**Gemini Vision** primary, optional **OpenAI Vision**, or local heuristic QA fallback).
   - Blocks submission when AI verification rejects an off-task or PII-unsafe clip.
   - Encrypts verified WebM clips in-browser using Web Crypto **AES-256-GCM** with a fresh 256-bit key and 12-byte IV, committing a **SHA-256** content hash and wrapped key fingerprint before upload.

3. **Nym Mixnet 3-Hop Sphinx Round-Trip Verification (`@nymproject/sdk-full-fat`)**
   - Routes encrypted submission commitments through the **Nym Mixnet** with **real 3-hop Sphinx round-trip echo verification**, recording mixnet latency, assigned Gateway ID, and Zero-IP-Logged status (`sphinxEchoVerified`, `gatewayId`, `zeroIpStored`).
   - Every clip displays its Nym Mixnet Proof badge (`Sphinx Verified · XXms · Zero IP`) across contributor payouts and the robotics lab console (`/labs`).

4. **AnomaPay SDK, Encrypted Keyring Backup/Restore & 135-Byte CRC32 Verifier (`@anomaorg/anoma-app-sdk`)**
   - Generates a real 4-key shielded keyring (Authority, Nullifier, Discovery, Encryption keys) and **135-byte CRC32-checksummed AnomaPay `PayAddress`**.
   - Supports **client-side Encrypted Keyring Export & Restore** (`egoshield-anomapay-keyring-backup.json`) protected with **PBKDF2-SHA256 + AES-256-GCM** so contributors can safely back up and restore their exact AnomaPay `PayAddress` and 4 keys across devices.
   - **100% Walletless AnomaPay UX (No MetaMask Required):** Contributors earn privately into their local AnomaPay Shielded Balance (`EgoShieldPool.settleShieldedBatch` on **BNB Smart Chain Testnet, Chain ID `97`**) via the **Gasless Shielded Relayer**, and unshield/cash out tBNB straight to any pasted `0x...` exchange (Binance, OKX, Coinbase) or personal BNB wallet address via `/api/relayer-withdraw`.
   - **Desktop → Mobile QR Handoff:** Opening camera capture on desktop displays a locally generated QR code that launches the task directly in mobile camera mode (`?mode=camera`) on the contributor’s phone.
   - Includes an interactive **AnomaPay 135-Byte CRC32 & Selective Disclosure Audit Verifier** (`AnomaVerifier`) that decodes all 4 embedded keys, recomputes canonical SHA-256 receipt digests, detects 1-character or `$0.01` tampering, and queries live `isNullifierUsed` status directly on `EgoShieldPool`.

5. **Vercel Blob Encrypted `.enc` Storage & Isolated Lab Console (`/labs`)**
   - Persists confidential lab bounties, submission records, settlement receipts, and raw AES-256-GCM `.enc` ciphertexts to **Vercel Blob** (with automatic local fallback when `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` is unset).
   - Robotics labs publish bounties with real on-chain `registerBountyCommitment` BscScan tx links, inspect AI + Nym Sphinx proofs, download raw `.enc` ciphertext files, and unwrap session keys client-side (`decryptVideoBlob`) to preview face-redacted, audio-free POV footage directly in-browser.

---

## Local Development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Deploy to Vercel

Push this directory to GitHub and import into Vercel, or run:

```bash
npx vercel
```

### Environment Variables (see `.env.example`)
- `BSC_TESTNET_RELAYER_PRIVATE_KEY` — Enables **gasless live BSC Testnet transactions** on `EgoShieldPool` via `/api/relayer-settle` and on-chain bounty escrow registration in `/api/tasks`.
- `BSC_TESTNET_RPC_URL` — Optional custom BNB Smart Chain Testnet RPC endpoint (defaults to `https://data-seed-prebsc-1-s1.bnbchain.org:8545`).
- `GEMINI_API_KEY` — Primary **Gemini Vision AI Chore Verifier** for `/api/verify-clip` (evaluates redacted POV frame samples for task match and PII safety).
- `OPENAI_API_KEY` — Optional secondary AI vision provider fallback if `GEMINI_API_KEY` is unset.
- `BLOB_READ_WRITE_TOKEN` / `BLOB_STORE_ID` — Enables **Vercel Blob** shared storage for cross-device bounties, submissions, settlement receipts, and AES-256-GCM `.enc` clip hosting.
