# EgoShield

**Privacy-First POV Robotics Data Marketplace on BNB Chain**  
*Powered by AnomaPay & Nym Mixnet*

Record first-person (POV) household chores for robotics & VLA (Vision-Language-Action) AI training while keeping your **home, face, voice, IP metadata, and wallet earnings private**.

---

## Privacy Architecture

1. **On-Device Visual & Audio Redaction (`PovRecorderStudio`)**
   - Live HTML5 `<canvas>` pipeline applies real-time face/upper-frame mosaic redaction (native `FaceDetector` API + upper-zone guard) *before* encoding.
   - Records video-only streams (`audio: false` / zero audio tracks) so household voices are never captured.
   - Re-encoding through canvas automatically strips EXIF/GPS camera metadata.
   - Includes a **Demo POV Simulator** mode so reviewers without a webcam/head-mount can test the full recording → redaction → encryption → mixnet → payout flow end-to-end.

2. **Client-Side Encryption, AI Chore Verification & Commitment (`src/lib/crypto.ts`, `/api/verify-clip`)**
   - Encrypts recorded WebM clips in-browser using Web Crypto **AES-256-GCM** with a fresh 256-bit key and 12-byte IV, generating a **SHA-256** content commitment and key fingerprint before upload.
   - Samples up to 4 small JPEG frames (`384×216`) from the **already-redacted `<canvas>`** (zero raw faces ever leave the device) and verifies chore completion and PII safety via `POST /api/verify-clip` (powered by **Gemini Vision**, optional **OpenAI Vision**, or an automatic local heuristic QA fallback).
   - Blocks payroll submission when AI verification rejects an off-task or unsafe clip.

3. **Nym Mixnet Metadata Shielding (`@nymproject/sdk-full-fat`)**
   - Routes encrypted submission commitments and metadata through the **Nym Mixnet** via `@nymproject/sdk-full-fat` (`src/lib/nym-mixnet.ts`) to sever contributor IP addresses, upload timing, and device fingerprints from on-chain settlement.
   - Tracks live mixnet packet delivery (`isLiveMixnet`, mixnet address, and latency) with a graceful fallback if the browser environment restricts WebSocket mixnet access.

4. **AnomaPay Shielded Payouts & Selective Disclosure (`@anomaorg/anoma-app-sdk`)**
   - Integrates **`@anomaorg/anoma-app-sdk`** (`src/lib/privacy-wallet.ts`) to generate a 4-key shielded keyring (Authority, Nullifier, Discovery, Encryption keys) and a real **135-byte CRC32-checksummed AnomaPay `PayAddress`**.
   - Connects to **BNB Smart Chain Testnet (Chain ID `97` / `0x61`)** via EIP-1193 wallets (MetaMask), WalletConnect v2, or the gasless relayer to broadcast real shielded commitment transactions, with a **Shielded Demo Mode** fallback.
   - Produces side-by-side **Public BscScan View** (pool commitment & nullifier hash only) vs. **Private Selective Disclosure Receipt** (downloadable JSON audit proof), syncing settled status back to the shared backend.

5. **Shared Backend, Encrypted `.enc` Storage & Confidential Lab Console (`/labs`)**
   - Persists lab bounties, submission records, and raw AES-256-GCM `.enc` ciphertexts to **Vercel Blob** (with automatic local ephemeral fallback when `BLOB_READ_WRITE_TOKEN` is unset) so bounties created in `/labs` appear immediately on contributor phones in `/tasks`.
   - Robotics labs can inspect AI verification verdicts, download raw `.enc` ciphertext bytes, and unwrap the session key in-browser (`decryptVideoBlob`) to preview the decrypted, face-redacted, audio-free POV video directly in `/labs`.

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

### Optional Environment Variables (see `.env.example`)
- `GEMINI_API_KEY` — Primary **AI Vision Chore Verifier** for `/api/verify-clip` (inspects redacted POV frame samples to verify chore accuracy and PII safety).
- `OPENAI_API_KEY` — Optional secondary AI vision provider fallback if `GEMINI_API_KEY` is unset (otherwise falls back gracefully to local heuristic QA).
- `BLOB_READ_WRITE_TOKEN` — Enables **Vercel Blob** shared storage for cross-device bounties, submissions, and encrypted `.enc` clip hosting (falls back to local ephemeral store if unset).
- `BSC_TESTNET_RELAYER_PRIVATE_KEY` — Enables **gasless live BSC Testnet transactions** via `/api/relayer-settle` so mobile contributors with zero wallet extensions still receive live on-chain BscScan Testnet receipts.
- `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` — Enables the **WalletConnect v2 (Reown)** QR & mobile wallet selector modal (free Project ID from [cloud.reown.com](https://cloud.reown.com)).
