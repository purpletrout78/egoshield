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

2. **Client-Side Encryption & Commitment (`src/lib/crypto.ts`)**
   - Encrypts recorded WebM clips in-browser using Web Crypto **AES-256-GCM** with a fresh 256-bit key and 12-byte IV.
   - Generates a **SHA-256** content commitment and key fingerprint before upload.

3. **Nym Mixnet Metadata Shielding (`@nymproject/sdk-full-fat`)**
   - Routes encrypted submission commitments and metadata through the **Nym Mixnet** via `@nymproject/sdk-full-fat` (`src/lib/nym-mixnet.ts`) to sever contributor IP addresses, upload timing, and device fingerprints from on-chain settlement.
   - Tracks live mixnet packet delivery (`isLiveMixnet`, mixnet address, and latency) with a graceful fallback if the browser environment restricts WebSocket mixnet access.

4. **AnomaPay Shielded Payouts & Selective Disclosure (`@anomaorg/anoma-app-sdk`)**
   - Integrates **`@anomaorg/anoma-app-sdk`** (`src/lib/privacy-wallet.ts`) to generate a 4-key shielded keyring (Authority, Nullifier, Discovery, Encryption keys) and a real **135-byte CRC32-checksummed AnomaPay `PayAddress`**.
   - Connects to **BNB Smart Chain Testnet (Chain ID `97` / `0x61`)** via EIP-1193 wallets (MetaMask) to broadcast real shielded commitment transactions, with a **Shielded Demo Mode** fallback.
   - Produces side-by-side **Public BscScan View** (pool commitment & nullifier hash only) vs. **Private Selective Disclosure Receipt** (downloadable JSON audit proof).

5. **Confidential Lab Bounty Portal (`/labs`)**
   - Robotics labs post confidential POV task bounties under anonymous lab aliases without revealing training priorities or budgets on-chain.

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
- `BSC_TESTNET_RELAYER_PRIVATE_KEY` — Enables **gasless live BSC Testnet transactions** via `/api/relayer-settle` so mobile contributors with zero wallet extensions still receive live on-chain BscScan Testnet receipts.
- `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` — Enables the **WalletConnect v2 (Reown)** QR & mobile wallet selector modal (free Project ID from [cloud.reown.com](https://cloud.reown.com)).
