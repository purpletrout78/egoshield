import type {
  PrivacyProtocol,
  SettlementReceipt,
  ShieldedKeyring,
  SubmissionRecord,
} from "@/types/egoshield";
import { encodeBase58, randomHex, sha256Hex } from "@/lib/crypto";

export const BSC_TESTNET_CONFIG = {
  chainId: 97,
  chainIdHex: "0x61",
  chainName: "BNB Smart Chain Testnet",
  rpcUrl: "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  explorerUrl: "https://testnet.bscscan.com",
  nativeCurrency: {
    name: "tBNB",
    symbol: "tBNB",
    decimals: 18,
  },
} as const;

interface Eip1193RequestArgs {
  method: string;
  params?: unknown[];
}

interface Eip1193Provider {
  request: (args: Eip1193RequestArgs) => Promise<unknown>;
}

interface EthereumWindow extends Window {
  ethereum?: Eip1193Provider;
}

interface ProviderRpcError {
  code?: number;
  message?: string;
}

function getEthereumProvider(): Eip1193Provider | null {
  if (typeof window === "undefined") {
    return null;
  }
  const ethWindow = window as EthereumWindow;
  return ethWindow.ethereum ?? null;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function stripHexPrefix(hex: string): string {
  return hex.startsWith("0x") ? hex.slice(2) : hex;
}

function formatWeiHexToBnb(weiHex: string): string {
  try {
    const wei = BigInt(weiHex);
    const divisor = BigInt("1000000000000000000"); // 10^18
    const whole = wei / divisor;
    const remainder = wei % divisor;
    const fracStr = remainder.toString().padStart(18, "0").slice(0, 4);
    return `${whole.toString()}.${fracStr}`;
  } catch {
    return "0.0000";
  }
}

async function generateFallbackShieldedKeyring(): Promise<ShieldedKeyring> {
  const authorityKeyHex = randomHex(32);
  const nullifierKeyHex = randomHex(32);
  const discoveryKeyHex = randomHex(32);
  const encryptionKeyHex = randomHex(32);

  // Derive 32-byte address payload from public-facing key material
  const payloadHashHex = await sha256Hex(
    `anoma1:payaddress:v1:${authorityKeyHex}:${discoveryKeyHex}:${encryptionKeyHex}`
  );
  const payloadBytes = hexToBytes(payloadHashHex);

  // Prefix version byte (0x01) + 32-byte payload, then append 4-byte SHA-256 checksum
  const versionedPayload = new Uint8Array(1 + payloadBytes.length);
  versionedPayload[0] = 0x01;
  versionedPayload.set(payloadBytes, 1);

  const checksumHex = await sha256Hex(versionedPayload);
  const checksumBytes = hexToBytes(checksumHex).slice(0, 4);

  const addressBytes = new Uint8Array(
    versionedPayload.length + checksumBytes.length
  );
  addressBytes.set(versionedPayload, 0);
  addressBytes.set(checksumBytes, versionedPayload.length);

  const payAddress = `anoma1${encodeBase58(addressBytes)}`;

  return {
    payAddress,
    authorityKeyHex,
    nullifierKeyHex,
    discoveryKeyHex,
    encryptionKeyHex,
    sdkBacked: false,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Generates an AnomaPay shielded keyring using `@anomaorg/anoma-app-sdk` on the client
 * (135-byte CRC32-checksummed PayAddress + 4 independent keys), with a Web Crypto fallback
 * if WASM/SDK initialization is unavailable in a restricted environment.
 */
export async function generateShieldedKeyring(): Promise<ShieldedKeyring> {
  if (typeof window !== "undefined") {
    try {
      const sdk = await import("@anomaorg/anoma-app-sdk");
      const keyring = sdk.createUserKeyring();
      const payAddress = sdk.getPayAddressFromKeyring(keyring);
      const decoded = sdk.decodePayAddress(payAddress);
      const serialized = sdk.toUserKeyringJson(keyring);

      const authorityKeyHex =
        bytesToHex(decoded.authorityPublicKey) ||
        stripHexPrefix(serialized.authorityKeyPair.publicKey ?? "");
      const nullifierKeyHex =
        bytesToHex(decoded.nullifierKeyCommitment) ||
        stripHexPrefix(serialized.nullifierKeyPair.cnk ?? "");
      const discoveryKeyHex =
        bytesToHex(decoded.discoveryPublicKey) ||
        stripHexPrefix(serialized.discoveryKeyPair.publicKey ?? "");
      const encryptionKeyHex =
        bytesToHex(decoded.encryptionPublicKey) ||
        stripHexPrefix(serialized.encryptionKeyPair.publicKey ?? "");

      return {
        payAddress,
        authorityKeyHex,
        nullifierKeyHex,
        discoveryKeyHex,
        encryptionKeyHex,
        sdkBacked: true,
        createdAt: new Date().toISOString(),
      };
    } catch {
      // Fall back to deterministic Web Crypto derivation if WASM fails in a restricted browser
    }
  }

  return generateFallbackShieldedKeyring();
}

const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

/**
 * Synchronous validation for AnomaPay addresses:
 * - Real 135-byte CRC32-checksummed AnomaPay PayAddress (Base58 ~180-186 chars or Base64URL ~180 chars)
 * - Fallback `anoma1...` Base58 shielded addresses (>= 40 chars)
 */
export function isValidPayAddress(address: string): boolean {
  if (typeof address !== "string") {
    return false;
  }
  const trimmed = address.trim();
  if (trimmed.length === 0) {
    return false;
  }

  // Fallback `anoma1...` Base58 address
  if (trimmed.startsWith("anoma1")) {
    if (trimmed.length < 40) {
      return false;
    }
    const body = trimmed.slice("anoma1".length);
    return body.length > 0 && BASE58_REGEX.test(body);
  }

  // Real 135-byte AnomaPay PayAddress (Base58 encoded by @anomaorg/anoma-app-sdk is ~182-186 chars;
  // Base64URL encoding of 135 bytes is 180 chars)
  if (trimmed.length >= 170 && trimmed.length <= 195) {
    return BASE58_REGEX.test(trimmed) || BASE64URL_REGEX.test(trimmed);
  }

  return false;
}

/**
 * Verifies an AnomaPay PayAddress cryptographically (135-byte length + CRC32 checksum)
 * using `@anomaorg/anoma-app-sdk` on the client.
 */
export async function verifyAnomaPayAddress(
  address: string
): Promise<{ valid: boolean; byteLength?: number; sdkVerified: boolean }> {
  if (typeof address !== "string" || address.trim().length === 0) {
    return { valid: false, sdkVerified: false };
  }

  const trimmed = address.trim();

  if (typeof window !== "undefined") {
    try {
      const sdk = await import("@anomaorg/anoma-app-sdk");
      if (sdk.isValidPayAddress(trimmed)) {
        const decoded = sdk.decodePayAddress(trimmed);
        const byteLength =
          decoded.authorityPublicKey.length +
          decoded.discoveryPublicKey.length +
          decoded.encryptionPublicKey.length +
          decoded.nullifierKeyCommitment.length +
          4; // 4-byte CRC32 checksum
        return {
          valid: true,
          byteLength,
          sdkVerified: true,
        };
      }
      return { valid: false, sdkVerified: true };
    } catch {
      // Fall back to synchronous format check if SDK/WASM cannot be loaded
    }
  }

  return {
    valid: isValidPayAddress(trimmed),
    sdkVerified: false,
  };
}

/**
 * Switches the injected Web3 wallet to BNB Smart Chain Testnet (chainId 97 / 0x61),
 * falling back to `wallet_addEthereumChain` if the network is not yet configured.
 */
export async function switchToBscTestnet(): Promise<boolean> {
  const provider = getEthereumProvider();
  if (!provider) {
    return false;
  }

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET_CONFIG.chainIdHex }],
    });
    return true;
  } catch (err: unknown) {
    const rpcErr = err as ProviderRpcError;
    if (rpcErr?.code === 4902) {
      try {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: BSC_TESTNET_CONFIG.chainIdHex,
              chainName: BSC_TESTNET_CONFIG.chainName,
              nativeCurrency: BSC_TESTNET_CONFIG.nativeCurrency,
              rpcUrls: [BSC_TESTNET_CONFIG.rpcUrl],
              blockExplorerUrls: [BSC_TESTNET_CONFIG.explorerUrl],
            },
          ],
        });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

export interface ConnectedBscWallet {
  address: string;
  chainId: number;
  isInjected: boolean;
  balanceBnb: string;
}

/**
 * Connects to an injected Web3 wallet, switches to BNB Smart Chain Testnet (0x61),
 * and reads the account's tBNB balance.
 */
export async function connectBscTestnetWallet(): Promise<ConnectedBscWallet> {
  const provider = getEthereumProvider();
  if (!provider) {
    throw new Error(
      "No injected Web3 wallet detected. Install MetaMask or use Shielded Demo Mode."
    );
  }

  const accounts = (await provider.request({
    method: "eth_requestAccounts",
  })) as string[];

  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error("Wallet connection was cancelled or returned no accounts.");
  }

  const address = accounts[0];

  await switchToBscTestnet();

  const chainIdHex = (await provider.request({
    method: "eth_chainId",
  })) as string;
  const chainId =
    typeof chainIdHex === "string" ? parseInt(chainIdHex, 16) : BSC_TESTNET_CONFIG.chainId;

  let balanceBnb = "0.0000";
  try {
    const balanceHex = (await provider.request({
      method: "eth_getBalance",
      params: [address, "latest"],
    })) as string;
    if (typeof balanceHex === "string") {
      balanceBnb = formatWeiHexToBnb(balanceHex);
    }
  } catch {
    balanceBnb = "0.0000";
  }

  return {
    address,
    chainId,
    isInjected: true,
    balanceBnb,
  };
}

export interface ShieldedSettlementParams {
  submissions: SubmissionRecord[];
  recipientPayAddress: string;
  protocol: PrivacyProtocol;
  useLiveWallet: boolean;
  connectedAddress?: string | null;
}

/**
 * Executes a shielded batch settlement. When a live injected wallet is connected and enabled,
 * broadcasts a 0-value self-commitment transaction on BSC Testnet containing the shielded
 * pool commitment hash; otherwise produces a deterministic simulated commitment receipt.
 */
export async function executeShieldedSettlement(
  params: ShieldedSettlementParams
): Promise<SettlementReceipt> {
  const {
    submissions,
    recipientPayAddress,
    protocol,
    useLiveWallet,
    connectedAddress,
  } = params;

  const normalizedRecipient = recipientPayAddress.trim();
  if (!isValidPayAddress(normalizedRecipient)) {
    throw new Error(
      "Invalid AnomaPay shielded recipient address. Generate or enter a valid PayAddress before settling."
    );
  }

  const settledAt = new Date().toISOString();
  const submissionIds = submissions.map((s) => s.id);

  const totalAmountUsd = Number(
    submissions.reduce((sum, s) => sum + s.payoutUsd, 0).toFixed(2)
  );
  const totalAmountBnb = Number(
    submissions.reduce((sum, s) => sum + s.payoutBnbEstimate, 0).toFixed(6)
  );

  const nullifierHash = await sha256Hex(
    JSON.stringify({
      submissionIds,
      recipientPayAddress: normalizedRecipient,
      settledAt,
    })
  );

  const poolCommitment = await sha256Hex(
    JSON.stringify({
      protocol,
      chainId: BSC_TESTNET_CONFIG.chainId,
      contentCommitments: submissions.map((s) => s.contentCommitmentSha256),
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
    })
  );

  const selectiveDisclosureProof = await sha256Hex(
    JSON.stringify({
      schema: "egoshield.selective-disclosure.v1",
      protocol,
      chainId: BSC_TESTNET_CONFIG.chainId,
      recipientPayAddress: normalizedRecipient,
      submissionIds,
      totalAmountUsd,
      totalAmountBnb,
      nullifierHash,
      poolCommitment,
      settledAt,
    })
  );

  let txHash = `0x${await sha256Hex(`simulated-bsc-tx:${poolCommitment}:${nullifierHash}`)}`;
  let isLiveTestnetTx = false;

  const provider = getEthereumProvider();
  if (useLiveWallet && connectedAddress && provider) {
    try {
      await switchToBscTestnet();
      const liveHash = await provider.request({
        method: "eth_sendTransaction",
        params: [
          {
            from: connectedAddress,
            to: connectedAddress,
            value: "0x0",
            data: `0x${poolCommitment}`,
          },
        ],
      });
      if (typeof liveHash === "string" && liveHash.startsWith("0x")) {
        txHash = liveHash;
        isLiveTestnetTx = true;
      }
    } catch {
      // User rejected or RPC error: fall back cleanly to deterministic simulated commitment txHash
      isLiveTestnetTx = false;
    }
  }

  return {
    id: `rcpt_${randomHex(8)}`,
    settledAt,
    chainId: BSC_TESTNET_CONFIG.chainId,
    chainName: BSC_TESTNET_CONFIG.chainName,
    protocol,
    txHash,
    isLiveTestnetTx,
    nullifierHash,
    poolCommitment,
    recipientPayAddress: normalizedRecipient,
    submissionIds,
    totalAmountUsd,
    totalAmountBnb,
    selectiveDisclosureProof,
  };
}
