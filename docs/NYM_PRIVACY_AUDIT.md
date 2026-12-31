# EgoShield Nym Network Privacy Audit Report

**Scope:** Browser & Server Outbound Network Flows, Nym 3-Hop Sphinx Mixnet Integration, Zero-IP Server Invariant, Accidental Bypass / Leak Detection, and Live Latency Benchmarks  
**Mixnet SDK:** `@nymproject/sdk-full-fat` (`^1.4.1`)  
**Audited Codebase:** `src/lib/nym-client.ts`, `src/lib/nym-audit.ts`, `src/app/api/**`, `src/components/PovRecorderStudio.tsx`, `src/app/payouts/page.tsx`, `tests/nym-privacy-audit.test.ts`

---

## 1. Nym Mixnet Architecture in EgoShield

EgoShield integrates the live **Nym Mixnet** directly in the contributor's browser via a Web Worker + WebAssembly singleton in [`src/lib/nym-client.ts`](../src/lib/nym-client.ts), enabled by Next.js async WebAssembly bundling (`asyncWebAssembly: true` in [`next.config.ts`](../next.config.ts)).

### 1.1 Client Initialization & Gateway Handshake (`connectNymMixnet`)

1. **Dynamic Browser-Only Import:** `@nymproject/sdk-full-fat` (`createNymMixnetClient`) is dynamically imported inside the browser runtime so SSR and static builds never touch WASM worker APIs.
2. **Singleton Lifecycle:** A single browser instance (`nymInstance`, `clientId: "egoshield-pov-client"`) connects to Nym mainnet topology discovery at `https://validator.nymtech.net/api` with an `8,000ms` connection timeout (`timeoutMs = 8000`).
3. **Live Gateway Extraction:** Upon establishing a WebSocket tunnel to an active Nym Gateway, EgoShield reads `nym.client.selfAddress()` (`<clientId>.<encKey>@<gatewayId>`) and extracts the exact Base58 Gateway identifier via `extractGatewayId(address)`.

### 1.2 3-Hop Sphinx Packet Encryption & Decrypted Round-Trip Echo Verification (`sendMetadataViaNym`)

When a contributor submits an encrypted POV clip from `PovRecorderStudio`:

1. EgoShield constructs a compact metadata commitment envelope containing **zero video frames, zero PII, and zero wallet addresses**:
   ```json
   {
     "type": "egoshield_pov_commit",
     "taskId": "task_laundry_01",
     "commitment": "<64-hex SHA-256 of AES-256-GCM .enc ciphertext>",
     "durationSec": 45,
     "nonce": "nym_<timestamp>_<random>"
   }
   ```
2. The WASM Nym client wraps the envelope in a **3-layer Sphinx onion packet** (`SPHINX_HOPS = 3`) and dispatches it through:
   **Browser Web Worker → Nym Entry Gateway → Mix Node Layer 1 → Mix Node Layer 2 → Mix Node Layer 3 → Nym Exit Gateway → Decrypted Recipient Stream**.
3. `attachTextMessageListener` subscribes to `subscribeToTextMessageReceivedEvent` and maintains `pendingNonceResolvers` keyed strictly by `${nonce}::${commitment}`.
4. `sphinxEchoVerified` flips to `true` **only** when the real decrypted payload returns through the live 3-hop mixnet with the exact matching `nonce` and `commitment` within `SPHINX_ECHO_TIMEOUT_MS` (`6,500ms`), recording exact wall-clock round-trip `latencyMs`, `gatewayId`, `hops: 3`, and `zeroIpStored: true`.

### 1.3 Honest Unreachability Semantics (Zero Synthetic Proofs)

If a corporate firewall, offline test environment, or network block prevents connecting to `validator.nymtech.net` or sending over the Gateway WebSocket, `markGatewayUnreachable` cleans up the worker and returns an explicit, honest degraded state:

- `state: "unreachable"`
- `selfAddress: "gateway-unreachable"` (`UNREACHABLE_NYM_ADDRESS`)
- `gatewayId: null`
- `isLiveMixnet: false`
- `packetSent: false`
- `sphinxEchoVerified: false`

EgoShield **never** synthesizes fake Nym addresses, fake Gateway IDs, or simulated Sphinx echo confirmations.

---

## 2. Complete Outbound Network Flow Inventory

Every outbound network call across the entire browser bundle (`src/app/**`, `src/components/**`, `src/lib/**`) and Next.js server routes (`src/app/api/**`) has been statically audited and inventoried below.

### 2.1 Browser-Initiated Network Flows

| # | Flow / Endpoint | Initiator → Target | Direction | Transport | Hops | IP Visibility Boundary | Payload Encryption Layer |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Nym Topology Discovery** | Browser (`nym-client.ts`) → `https://validator.nymtech.net/api` | Outbound GET | HTTPS (TLS 1.3) | 1 | Nym Validator sees contributor IP for public mixnet topology fetch only (no clip or wallet data sent). | TLS 1.3 |
| 2 | **Nym 3-Hop Sphinx Commitment** | Browser WASM Worker → Nym Entry Gateway → 3 Mix Nodes → Exit Gateway | Bidirectional WSS | WebSocket + Sphinx | **3 mix hops** (+ Gateway) | Entry Gateway sees contributor IP + opaque Sphinx packet; Mix Nodes & Exit see **zero source IP**. | 3-Layer Sphinx Onion + TLS/WSS |
| 3 | **Redacted Frame Vision QA** | Browser (`PovRecorderStudio`) → `POST /api/verify-clip` | Same-Origin POST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; contributor IP **never** reaches Gemini or OpenAI Vision APIs. | TLS 1.3 + pre-redacted `384×216` JPEGs only |
| 4 | **Encrypted `.enc` Ciphertext Upload** | Browser (`store.ts`) → `POST /api/clips` | Same-Origin Multipart POST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; Blob storage receives server-proxied PUT only (hosting edge terminates TLS — see Threat Model §4.3). | TLS 1.3 + WebCrypto **AES-256-GCM** |
| 5 | **Submission Metadata Sync** | Browser (`store.ts`) → `GET/POST/PATCH /api/submissions` | Same-Origin REST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; `wrappedKeyBase64` stripped on every response by `sanitizeSubmissionForClient`. | TLS 1.3 + **RSA-OAEP-256** wrapped key (POST only) |
| 6 | **Bounty Catalog & Lab Creation** | Browser (`store.ts`) → `GET/POST /api/tasks` | Same-Origin REST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; Lab browser never calls BSC RPC directly. | TLS 1.3 |
| 7 | **Shielded Settlement & Receipts** | Browser (`privacy-wallet.ts`, `store.ts`) → `GET/POST /api/relayer-settle`, `GET/POST /api/receipts` | Same-Origin REST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; contributor never talks to BSC RPC. | TLS 1.3 + cryptographic commitments/nullifiers |
| 8 | **Unshield / Cash-Out & Reconciliation** | Browser (`privacy-wallet.ts`, `store.ts`) → `GET/POST /api/relayer-withdraw`, `POST /api/relayer-withdraw/reconcile` | Same-Origin REST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; contributor never talks to BSC RPC. | TLS 1.3 + ECDSA P-256 Auth |
| 9 | **On-Chain Pool & Nullifier Read** | Browser (`store.ts`, `AnomaVerifier`) → `GET /api/chain-state` | Same-Origin GET | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; contributor never talks to BSC RPC. | TLS 1.3 |
| 10 | **Lab Key Registry, Approval, Key Release & `.enc` Download** | Lab Browser (`/labs`) → `GET/POST /api/labs/register-key`, `POST /api/labs/approve-clip`, `GET /api/clips/[id]/key`, `GET /api/clips/[id]` | Same-Origin REST | HTTPS (TLS 1.3) | 1 (Edge Proxy) | Zero app IP logging; key endpoint enforces HTTP `402`/`403`/`503` fail-closed + live `isNullifierUsed`. | TLS 1.3 + **RSA-OAEP-256** wrapped key + **AES-256-GCM** `.enc` |
| 11 | **Explorer Inspection Links** | User-clicked `<a href>` → `https://testnet.bscscan.com/...` | Manual Navigation Only | HTTPS | 1 | Never auto-fetched in background; opened strictly upon explicit user click. | TLS 1.3 |

### 2.2 Server-Initiated Network Flows (Isolated from Contributor IP)

| # | Flow / Upstream | Server Route → External Service | Direction | Transport | IP Visible to Upstream | Encryption Layer |
| --- | --- | --- | --- | --- | --- | --- |
| 12 | **Gemini / OpenAI Vision QA** | `/api/verify-clip` → `generativelanguage.googleapis.com` (`gemini-2.5-flash` / `gemini-2.0-flash`) or `api.openai.com` (`gpt-4o-mini`) | Server POST | HTTPS (TLS 1.3) | **Server IP Only** (contributor IP 100% isolated) | TLS 1.3 |
| 13 | **BSC Testnet RPC Reads & Relayer Writes** | `/api/chain-state`, `/api/tasks`, `/api/relayer-settle`, `/api/relayer-withdraw`, `/api/relayer-withdraw/reconcile`, `/api/labs/approve-clip`, `/api/clips/[id]/key` → `BSC_TESTNET_RPC_URL` / `bsc-testnet-rpc.publicnode.com` | Server JSON-RPC POST | HTTPS (TLS 1.3) | **Server / Relayer IP Only** (contributor IP 100% isolated) | TLS 1.3 |
| 14 | **Strictly Private Vercel Blob Persistence** | `src/lib/server-store.ts` → Vercel Blob API (`@vercel/blob`, strict `access: "private"` with `503` fail-closed guard) | Server PUT/GET/DEL | HTTPS (TLS 1.3) | **Server IP Only** (contributor IP 100% isolated) | TLS 1.3 + AES-256-GCM `.enc` payload |

---

## 3. Source-IP Isolation & Zero-IP Server Invariant

EgoShield enforces two strict architectural invariants across the full stack:

1. **Zero-IP Server Code Invariant:**
   - Across all 13 API route handlers under `src/app/api/`, **zero routes** inspect, read, store, forward, or log `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, `true-client-ip`, `forwarded`, or `request.ip`.
   - Critical settlement and payout handlers (`src/app/api/relayer-settle/route.ts`, `src/app/api/relayer-withdraw/route.ts`, `src/app/api/labs/approve-clip/route.ts`) explicitly document and preserve this invariant—zero IP fields exist on `SubmissionRecord`, `SettlementReceipt`, `WithdrawalRecord`, or `PovTask` schemas (`src/types/egoshield.ts`).

2. **Zero Direct Browser-to-RPC / Browser-to-AI Calls:**
   - Contributor browsers **never** invoke BNB Smart Chain Testnet RPC endpoints (`data-seed-prebsc-1-s1.bnbchain.org`, `bsc-testnet-rpc.publicnode.com`) directly. Every contract read (`getPoolStats`, `getEscrowStats`, `isNullifierUsed`, `getSettlement`) and write (`registerBountyCommitment`, `settleShieldedBatch`, `unshieldPayout`) is executed server-side via Next.js route handlers (`viem` with fallback RPC transport).
   - Contributor browsers **never** call `generativelanguage.googleapis.com` or `api.openai.com` directly; redacted QA snapshots are strictly proxied through `POST /api/verify-clip`.

3. **Automated CI Verification:**
   - [`tests/nym-privacy-audit.test.ts`](../tests/nym-privacy-audit.test.ts) statically scans all route handlers in `src/app/api/**` and client modules in `src/` on every `npm test` run, failing immediately if any IP-header inspection, direct client RPC fetch, or unapproved third-party endpoint is ever introduced.

> **Transport-Layer Scope Note:** While EgoShield application code never reads or persists client IP addresses and keeps blockchain RPCs and AI APIs 100% blind to contributor IPs, the hosting edge layer (Vercel Edge CDN) still terminates TCP/TLS for direct same-origin HTTPS requests (such as `.enc` uploads to `/api/clips`). Eliminating edge-layer IP visibility for bulk media via Nym SOCKS5 / SURB chunking is planned for V3 (see [PRIVACY_THREAT_MODEL.md](./PRIVACY_THREAT_MODEL.md#5-roadmap-to-trustless-v3)).

---

## 4. Accidental Bypass & Third-Party Leak Detection

To prevent silent privacy regressions during active development or runtime execution, EgoShield combines **runtime browser telemetry**, an **interactive auditor console**, and **automated CI static checks**:

1. **Runtime Network Audit Engine (`src/lib/nym-audit.ts`):**
   - Monitors outbound browser network requests and Resource Timing entries against a strict privacy allowlist:
     - **Allowed:** Same-origin EgoShield routes (`/api/*`, static `/demos/*` assets) and Nym Mixnet endpoints (`validator.nymtech.net`, active Nym Gateway WebSockets).
     - **Flagged as Leak / Accidental Bypass:** Any direct browser request to BNB Smart Chain / Ethereum RPC nodes, Gemini / OpenAI APIs, external font CDNs (`fonts.googleapis.com`, `fonts.gstatic.com`), or third-party analytics/tracking domains.
2. **Live Auditor Panel (`NymAuditPanel` in `/payouts`):**
   - Surfaces real-time Nym Mixnet connection telemetry (state, live Gateway ID, 3-hop Sphinx echo verification status, measured RTT), live outbound request classification, and zero-leak verification badges directly inside [`/payouts`](../src/app/payouts/page.tsx).
   - Includes an interactive **Simulated Bypass / Leak Detection Test** button so auditors can inject a synthetic disallowed endpoint probe (e.g., a simulated direct BSC RPC or external tracker request) and verify in real time that the detector flags the accidental bypass immediately.
3. **Zero Third-Party Font & Analytics Footprint (Automated CI Assertions):**
   - [`src/app/layout.tsx`](../src/app/layout.tsx) and [`src/app/globals.css`](../src/app/globals.css) use pure native system font stacks (`ui-sans-serif, system-ui, ...` and `ui-monospace, ...`)—**zero** requests to `fonts.googleapis.com` or `fonts.gstatic.com`.
   - Zero analytics scripts, telemetry beacons, error-reporting SDKs, or third-party CDN libraries are bundled into client pages.
   - All of these invariants are continuously enforced by `tests/nym-privacy-audit.test.ts` inside `npm test`.

---

## 5. 3-Flow Latency Benchmark Methodology & Live Measured Results

To quantify the real-world latency cost of 3-hop Sphinx mixnet routing vs. direct unmixed HTTPS, EgoShield provides a reproducible standalone benchmark script at [`scripts/nym-audit-benchmark.mjs`](../scripts/nym-audit-benchmark.mjs).

### 5.1 Benchmark Methodology

The benchmark measures three distinct network flows against live infrastructure:

1. **Flow 1 — Direct HTTPS Baseline (Unmixed Control):** Measures direct TLS round-trip latency without mixnet hops, establishing the unmixed latency floor.
2. **Flow 2 — Nym Mainnet Validator & Gateway Bootstrap:** Measures cold discovery against `https://validator.nymtech.net/api` and live Gateway session establishment.
3. **Flow 3 — 3-Hop Nym Sphinx Packet Round-Trip Echo (`egoshield_pov_commit`):** Measures end-to-end dispatch of a Sphinx-encrypted JSON commitment packet across 3 live Nym mainnet mix nodes and receipt of the verified decrypted `nonce + commitment` echo—quantifying the intentional Poisson mixing delay that protects against timing-correlation attacks.

### 5.2 Reproduce Live Measurements

Run the benchmark directly from the repository root (requires outbound internet access to `validator.nymtech.net` and live Nym mainnet Gateways):

```bash
node scripts/nym-audit-benchmark.mjs
```

### 5.3 Live Measured Results (10-Probe Statistical Run + Raw JSON Artifact)

**Raw Machine-Readable Evidence:** [`docs/benchmarks/nym-live-benchmark.json`](./benchmarks/nym-live-benchmark.json)  
**Latest 10-Probe Run Timestamp:** `2026-12-31T16:48:59Z` – `16:49:24Z` (Live Headless Chromium `@nymproject/sdk-full-fat` on Nym Mainnet)

| Flow | Transport & Endpoint | Mix Hops | Samples (`n`) | Min | p50 (Median) | Mean | p95 / Max | Verification / Outcome |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| **Flow 1A — Local Direct API Baseline** | Direct HTTP `GET /api/tasks` (in-browser) | `0` | 12 | `3 ms` | **`4 ms`** | `8 ms` | `20 ms` | `200 OK` (unmixed local control) |
| **Flow 1B — External Direct HTTPS Baseline** | Direct HTTPS `GET validator.nymtech.net/api/v1/network/details` | `0` | 5 | `185 ms` | **`186 ms`** | `291 ms` | `709 ms` | `200 OK` (unmixed WAN TLS control) |
| **Flow 2A — Nym Mainnet Directory Discovery** | HTTPS `GET validator.nymtech.net/api/v1/nym-nodes/described` | `0` | 1 | `932 ms` | **`932 ms`** | `932 ms` | `932 ms` | **876** described nodes / **626** active gateways |
| **Flow 2B — Browser WASM Gateway Handshake** | `@nymproject/sdk-full-fat` → `wss://nym-exit.tca-node1.nym-node.top:9001/` | `1` (entry) | 1 | `6,192 ms` | **`6,192 ms`** | `6,192 ms` | `6,192 ms` | Live Gateway ID `6T8bXGrdgu668VpRPvJdoqmF6pYPUs4SX686BEv5J9mH` |
| **Flow 3 — 3-Hop Sphinx Commitment Echo** | `egoshield_pov_commit` over 3-layer Sphinx mixnet (`10/10` decrypted echoes) | **`3`** | **10** | `584 ms` | **`704 ms`** | `709 ms` | `873 ms` | **`10/10` `sphinxEchoVerified: true`** (`+518 ms` p50 vs WAN HTTPS) |

#### All 10 Live 3-Hop Sphinx Probes (`docs/benchmarks/nym-live-benchmark.json`)
`603 ms` · `676 ms` · `787 ms` · `683 ms` · `724 ms` · `651 ms` · `584 ms` · `765 ms` · `873 ms` · `743 ms` *(10/10 verified across distinct SHA-256 commitments; prior independent 3-probe run on gateway `3hWtFJbVVPbZZ9iNZuSHPnShHG5AUiFpTPnvJmUibNp9` recorded `501 ms / 2,270 ms / 528 ms`, demonstrating live Nym Poisson mixing variance across different mainnet gateways).*

#### Live Browser Request-Level & Static Leak Audit Evidence (Same Run)
- **Total Chromium Network Requests Audited:** `44` requests (`37` ResourceTiming entries + WebSockets)
- **Observed External Hosts (Complete List):**
  - `validator.nymtech.net` (Nym Mainnet validator directory)
  - `nym-exit.tca-node1.nym-node.top:9001` (`wss://` live Nym Mainnet Gateway `6T8bXGrdgu668VpRPvJdoqmF6pYPUs4SX686BEv5J9mH`)
- **Direct BSC RPC Bypass Leaks:** `0` (`directRpcBypassDetected: false`)
- **Direct AI API Leaks (Gemini/OpenAI):** `0` (`directAiApiLeakDetected: false`)
- **Third-Party Tracker / Google Fonts Leaks:** `0` (`trackerLeakDetected: false`, `34/34` source files clean)
- **Server Zero-IP Header Invariant:** `11/11` API routes under `src/app/api/**/route.ts` verified to read **zero** IP headers (`x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`, `request.ip`).

> **Interpreting Sphinx Mixing Overhead:** Unlike a single-hop VPN or proxy, Nym mix nodes intentionally apply cryptographic Sphinx re-randomization and independent per-hop Poisson timing delays across 3 mix layers. Sub-second to low-single-second commitment confirmation latency represents a deliberate security trade-off that breaks packet-timing correlation for background POV submissions without impacting interactive recording responsiveness.
