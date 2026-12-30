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
  rpcUrls: [
    "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
    "https://bsc-testnet-rpc.publicnode.com",
  ],
  explorerUrl: "https://testnet.bscscan.com",
  nativeCurrency: {
    name: "tBNB",
    symbol: "tBNB",
    decimals: 18,
  },
} as const;

export interface Eip1193RequestArgs {
  method: string;
  params?: unknown[];
}

export interface Eip1193Provider {
  request: (args: Eip1193RequestArgs) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  isTrust?: boolean;
  isBraveWallet?: boolean;
  isPhantom?: boolean;
  providers?: Eip1193Provider[];
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  rdns: string;
  icon?: string;
  provider: Eip1193Provider;
}

interface Eip6963ProviderDetail {
  info: {
    uuid: string;
    name: string;
    icon: string;
    rdns: string;
  };
  provider: Eip1193Provider;
}

interface EthereumWindow extends Window {
  ethereum?: Eip1193Provider;
}

interface ProviderRpcError {
  code?: number;
  message?: string;
  data?: {
    originalError?: {
      code?: number;
      message?: string;
    };
  };
}

let activeProviderRef: Eip1193Provider | null = null;

function inferLegacyWalletName(provider: Eip1193Provider): string {
  if (provider.isRabby) return "Rabby Wallet";
  if (provider.isTrust) return "Trust Wallet";
  if (provider.isCoinbaseWallet) return "Coinbase Wallet";
  if (provider.isBraveWallet) return "Brave Wallet";
  if (provider.isPhantom) return "Phantom";
  if (provider.isMetaMask) return "MetaMask";
  return "Browser Wallet";
}

function inferLegacyRdns(provider: Eip1193Provider): string {
  if (provider.isRabby) return "io.rabby";
  if (provider.isTrust) return "com.trustwallet.app";
  if (provider.isCoinbaseWallet) return "com.coinbase.wallet";
  if (provider.isBraveWallet) return "com.brave.wallet";
  if (provider.isPhantom) return "app.phantom";
  if (provider.isMetaMask) return "io.metamask";
  return "injected.ethereum";
}

/**
 * Discovers installed EVM wallets via EIP-6963 (eliminating `window.ethereum`
 * collisions when multiple extensions like MetaMask, Rabby, Phantom, or Trust
 * are installed simultaneously) with fallback to legacy `window.ethereum`.
 */
export async function discoverInjectedWallets(
  timeoutMs = 250
): Promise<DiscoveredWallet[]> {
  if (typeof window === "undefined") {
    return [];
  }

  const found = new Map<string, DiscoveredWallet>();

  await new Promise<void>((resolve) => {
    const onAnnounce = (event: Event) => {
      const customEvent = event as CustomEvent<Eip6963ProviderDetail>;
      const detail = customEvent.detail;
      if (!detail?.provider || !detail?.info) return;
      const key = detail.info.rdns || detail.info.uuid || detail.info.name;
      if (!found.has(key)) {
        found.set(key, {
          id: detail.info.uuid || key,
          name: detail.info.name,
          rdns: detail.info.rdns || key,
          icon: detail.info.icon,
          provider: detail.provider,
        });
      }
    };

    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));

    window.setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      resolve();
    }, timeoutMs);
  });

  // Fallback / supplement with legacy window.ethereum.providers or window.ethereum
  const ethWindow = window as EthereumWindow;
  const legacyRoot = ethWindow.ethereum;
  if (legacyRoot) {
    const legacyList =
      Array.isArray(legacyRoot.providers) && legacyRoot.providers.length > 0
        ? legacyRoot.providers
        : [legacyRoot];

    for (const p of legacyList) {
      if (!p || typeof p.request !== "function") continue;
      const rdns = inferLegacyRdns(p);
      const alreadyExists = Array.from(found.values()).some(
        (w) => w.provider === p || w.rdns === rdns
      );
      if (!alreadyExists) {
        found.set(rdns, {
          id: rdns,
          name: inferLegacyWalletName(p),
          rdns,
          provider: p,
        });
      }
    }
  }

  // Sort MetaMask & dedicated EVM wallets first for clean default UX
  const priority = (rdns: string): number => {
    if (rdns.includes("metamask")) return 0;
    if (rdns.includes("rabby")) return 1;
    if (rdns.includes("trust")) return 2;
    if (rdns.includes("coinbase")) return 3;
    if (rdns.includes("okx")) return 4;
    if (rdns.includes("brave")) return 5;
    if (rdns.includes("phantom")) return 8;
    return 6;
  };

  return Array.from(found.values()).sort(
    (a, b) => priority(a.rdns) - priority(b.rdns)
  );
}

function getFallbackEthereumProvider(): Eip1193Provider | null {
  if (activeProviderRef) {
    return activeProviderRef;
  }
  if (typeof window === "undefined") {
    return null;
  }
  const ethWindow = window as EthereumWindow;
  const root = ethWindow.ethereum;
  if (!root) return null;
  if (Array.isArray(root.providers) && root.providers.length > 0) {
    const metamask = root.providers.find(
      (p) => p.isMetaMask && !p.isBraveWallet && !p.isPhantom
    );
    return metamask ?? root.providers[0];
  }
  return root;
}

export function getActiveWalletProvider(): Eip1193Provider | null {
  return getFallbackEthereumProvider();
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

function parseChainId(chainIdVal: unknown): number {
  if (typeof chainIdVal === "number") return chainIdVal;
  if (typeof chainIdVal === "string") {
    return chainIdVal.startsWith("0x")
      ? parseInt(chainIdVal, 16)
      : parseInt(chainIdVal, 10);
  }
  return 0;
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

function isUnrecognizedChainError(err: unknown): boolean {
  const rpcErr = err as ProviderRpcError;
  const code = rpcErr?.code ?? rpcErr?.data?.originalError?.code;
  if (code === 4902 || code === -32603) {
    return true;
  }
  const msg = `${rpcErr?.message ?? ""} ${rpcErr?.data?.originalError?.message ?? ""}`.toLowerCase();
  return (
    msg.includes("unrecognized chain") ||
    msg.includes("unknown chain") ||
    msg.includes("not added") ||
    msg.includes("try adding") ||
    msg.includes("4902")
  );
}

function formatFriendlyWalletError(err: unknown): string {
  const rpcErr = err as ProviderRpcError;
  const code = rpcErr?.code ?? rpcErr?.data?.originalError?.code;
  const raw = (rpcErr?.message ?? (err instanceof Error ? err.message : "")).trim();

  if (code === 4001) {
    return "Connection request was rejected in your wallet.";
  }
  if (code === -32002) {
    return "A wallet popup is already pending. Open your wallet extension to approve it.";
  }
  if (raw.toLowerCase().includes("not connected") || code === 4900) {
    return "Wallet extension is locked or conflicting with another wallet. Unlock your wallet (or pick it directly below) and try again.";
  }
  return raw || "Could not connect wallet. Ensure your Web3 wallet is unlocked.";
}

async function generateFallbackShieldedKeyring(): Promise<ShieldedKeyring> {
  const authorityKeyHex = randomHex(32);
  const nullifierKeyHex = randomHex(32);
  const discoveryKeyHex = randomHex(32);
  const encryptionKeyHex = randomHex(32);

  const payloadHashHex = await sha256Hex(
    `anoma1:payaddress:v1:${authorityKeyHex}:${discoveryKeyHex}:${encryptionKeyHex}`
  );
  const payloadBytes = hexToBytes(payloadHashHex);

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

export function isValidPayAddress(address: string): boolean {
  if (typeof address !== "string") {
    return false;
  }
  const trimmed = address.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (trimmed.startsWith("anoma1")) {
    if (trimmed.length < 40) {
      return false;
    }
    const body = trimmed.slice("anoma1".length);
    return body.length > 0 && BASE58_REGEX.test(body);
  }

  if (trimmed.length >= 170 && trimmed.length <= 195) {
    return BASE58_REGEX.test(trimmed) || BASE64URL_REGEX.test(trimmed);
  }

  return false;
}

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
          4;
        return {
          valid: true,
          byteLength,
          sdkVerified: true,
        };
      }
      return { valid: false, sdkVerified: true };
    } catch {
      // Fall back to synchronous check
    }
  }

  return {
    valid: isValidPayAddress(trimmed),
    sdkVerified: false,
  };
}

/**
 * Switches the given (or active) Web3 wallet to BNB Smart Chain Testnet (chainId 97 / 0x61),
 * automatically adding the network via `wallet_addEthereumChain` when missing (including
 * nested 4902 / -32603 errors across MetaMask, Rabby, Trust, and Coinbase wallets).
 */
export async function switchToBscTestnet(
  targetProvider?: Eip1193Provider | null
): Promise<{ switched: boolean; chainId: number; error?: string }> {
  const provider = targetProvider ?? getFallbackEthereumProvider();
  if (!provider) {
    return {
      switched: false,
      chainId: 0,
      error: "No Web3 wallet provider found.",
    };
  }

  try {
    const currentHex = await provider.request({ method: "eth_chainId" });
    const currentChain = parseChainId(currentHex);
    if (currentChain === BSC_TESTNET_CONFIG.chainId) {
      return { switched: true, chainId: currentChain };
    }
  } catch {
    // Proceed to switch request
  }

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET_CONFIG.chainIdHex }],
    });
  } catch (err: unknown) {
    if (isUnrecognizedChainError(err)) {
      try {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: BSC_TESTNET_CONFIG.chainIdHex,
              chainName: BSC_TESTNET_CONFIG.chainName,
              nativeCurrency: BSC_TESTNET_CONFIG.nativeCurrency,
              rpcUrls: [...BSC_TESTNET_CONFIG.rpcUrls],
              blockExplorerUrls: [BSC_TESTNET_CONFIG.explorerUrl],
            },
          ],
        });
        // Some wallets add without auto-switching; request switch again
        try {
          await provider.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: BSC_TESTNET_CONFIG.chainIdHex }],
          });
        } catch {
          // Ignore if already switched on add
        }
      } catch (addErr: unknown) {
        const currentHex = await provider
          .request({ method: "eth_chainId" })
          .catch(() => "0x0");
        return {
          switched: false,
          chainId: parseChainId(currentHex),
          error: formatFriendlyWalletError(addErr),
        };
      }
    } else {
      const currentHex = await provider
        .request({ method: "eth_chainId" })
        .catch(() => "0x0");
      return {
        switched: false,
        chainId: parseChainId(currentHex),
        error: formatFriendlyWalletError(err),
      };
    }
  }

  const finalHex = await provider
    .request({ method: "eth_chainId" })
    .catch(() => BSC_TESTNET_CONFIG.chainIdHex);
  const finalChainId = parseChainId(finalHex);

  return {
    switched: finalChainId === BSC_TESTNET_CONFIG.chainId,
    chainId: finalChainId,
    error:
      finalChainId === BSC_TESTNET_CONFIG.chainId
        ? undefined
        : `Wallet remained on Chain ID ${finalChainId}. Please switch to BNB Smart Chain Testnet (97).`,
  };
}

export interface ConnectedBscWallet {
  address: string;
  chainId: number;
  isCorrectChain: boolean;
  isInjected: boolean;
  balanceBnb: string;
  walletName: string;
  switchWarning?: string;
}

export async function readWalletBalance(
  address: string,
  targetProvider?: Eip1193Provider | null
): Promise<string> {
  const provider = targetProvider ?? getFallbackEthereumProvider();
  if (!provider) return "0.0000";
  try {
    const balanceHex = (await provider.request({
      method: "eth_getBalance",
      params: [address, "latest"],
    })) as string;
    if (typeof balanceHex === "string") {
      return formatWeiHexToBnb(balanceHex);
    }
  } catch {
    // Ignore RPC errors on balance read
  }
  return "0.0000";
}

/**
 * Connects to a chosen EIP-6963 wallet (or best detected EVM wallet),
 * switches automatically to BNB Smart Chain Testnet (0x61 / Chain ID 97),
 * and reads the account's tBNB balance.
 */
export async function connectBscTestnetWallet(
  selectedWallet?: DiscoveredWallet | null
): Promise<ConnectedBscWallet> {
  let wallet = selectedWallet ?? null;

  if (!wallet) {
    const discovered = await discoverInjectedWallets();
    if (discovered.length > 0) {
      wallet = discovered[0];
    }
  }

  const provider = wallet?.provider ?? getFallbackEthereumProvider();
  const walletName =
    wallet?.name ??
    (provider ? inferLegacyWalletName(provider) : "Browser Wallet");

  if (!provider) {
    throw new Error(
      "No Web3 wallet detected. Install MetaMask or Rabby, or keep Shielded Demo Mode ON."
    );
  }

  let accounts: string[] = [];
  try {
    const reqAccounts = (await provider.request({
      method: "eth_requestAccounts",
    })) as string[];
    if (Array.isArray(reqAccounts)) {
      accounts = reqAccounts;
    }
  } catch (err: unknown) {
    throw new Error(formatFriendlyWalletError(err));
  }

  if (accounts.length === 0) {
    throw new Error("Wallet connection returned no accounts.");
  }

  activeProviderRef = provider;
  const address = accounts[0];

  // Immediately prompt automatic switch/add to BNB Smart Chain Testnet (Chain ID 97)
  const switchResult = await switchToBscTestnet(provider);
  const balanceBnb = await readWalletBalance(address, provider);

  return {
    address,
    chainId: switchResult.chainId,
    isCorrectChain: switchResult.switched,
    isInjected: true,
    balanceBnb,
    walletName,
    switchWarning: switchResult.switched ? undefined : switchResult.error,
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
 * Executes a shielded batch settlement on BNB Smart Chain Testnet.
 * Always ensures the connected wallet is on Chain ID 97 before sending.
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

  const provider = getFallbackEthereumProvider();
  if (useLiveWallet && connectedAddress && provider) {
    try {
      const switched = await switchToBscTestnet(provider);
      if (switched.switched) {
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
      }
    } catch {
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
