"use client";

import type { NymMixnetClient } from "@nymproject/sdk-full-fat";
import type { NymRoutingProof } from "@/types/egoshield";

export type NymConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "unreachable";

export interface NymConnectResult {
  state: NymConnectionState;
  selfAddress: string;
  gatewayId: string | null;
  isLiveMixnet: boolean;
  error?: string;
}

export type NymRoutingResult = NymRoutingProof;

export interface NymClientInfo {
  state: NymConnectionState;
  selfAddress: string | null;
  gatewayId: string | null;
  isLiveMixnet: boolean;
}

const NYM_API_URL = "https://validator.nymtech.net/api";
const NYM_CLIENT_ID = "egoshield-pov-client";
const UNREACHABLE_NYM_ADDRESS = "gateway-unreachable";
const SPHINX_HOPS = 3;
const SPHINX_ECHO_TIMEOUT_MS = 6500;

let nymInstance: NymMixnetClient | null = null;
let connectionState: NymConnectionState = "idle";
let currentSelfAddress: string | null = null;
let currentGatewayId: string | null = null;
let currentIsLiveMixnet = false;
let pendingConnectPromise: Promise<NymConnectResult> | null = null;
let textMessageUnsubscribe: (() => void) | null = null;

/**
 * Tracks pending Sphinx round-trip verifications keyed by exact nonce + commitment.
 * Entries resolve only when the real decrypted payload returns through the Nym Mixnet.
 */
const pendingNonceResolvers = new Map<string, (receivedAt: number) => void>();

/**
 * Extracts the Gateway ID from a Nym mixnet address (<clientId>.<encKey>@<gatewayId>).
 */
export function extractGatewayId(
  address: string | null | undefined
): string | null {
  if (!address || typeof address !== "string") {
    return null;
  }
  const atIdx = address.indexOf("@");
  if (atIdx === -1) {
    return null;
  }
  const gatewayId = address.slice(atIdx + 1).trim();
  return gatewayId.length > 0 ? gatewayId : null;
}

function buildEchoLookupKey(nonce: string, commitment?: string): string {
  return commitment ? `${nonce}::${commitment}` : nonce;
}

function decodeIncomingMixnetText(args: {
  payload?: string;
  payloadRaw?: Uint8Array;
}): string | null {
  if (typeof args.payload === "string" && args.payload.length > 0) {
    return args.payload;
  }
  if (args.payloadRaw instanceof Uint8Array && args.payloadRaw.byteLength > 0) {
    try {
      return new TextDecoder().decode(args.payloadRaw);
    } catch {
      return null;
    }
  }
  return null;
}

function attachTextMessageListener(nym: NymMixnetClient): () => void {
  return nym.events.subscribeToTextMessageReceivedEvent((e) => {
    const receivedAt = Date.now();
    const rawText = decodeIncomingMixnetText(e.args ?? {});
    if (!rawText) return;

    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      const nonce = typeof parsed?.nonce === "string" ? parsed.nonce : null;
      if (!nonce) return;

      const commitment =
        typeof parsed?.commitment === "string" ? parsed.commitment : undefined;
      const key = buildEchoLookupKey(nonce, commitment);

      const resolver = pendingNonceResolvers.get(key);
      if (resolver) {
        pendingNonceResolvers.delete(key);
        resolver(receivedAt);
      }
    } catch {
      // Ignore non-JSON or unrelated incoming mixnet packets
    }
  });
}

function resetLiveClientState(): void {
  if (textMessageUnsubscribe) {
    try {
      textMessageUnsubscribe();
    } catch {
      // Ignore unsubscribe errors during cleanup
    }
    textMessageUnsubscribe = null;
  }
  pendingNonceResolvers.clear();
  nymInstance = null;
  currentSelfAddress = null;
  currentGatewayId = null;
  currentIsLiveMixnet = false;
}

function markGatewayUnreachable(error?: string): NymConnectResult {
  resetLiveClientState();
  connectionState = "unreachable";
  return {
    state: "unreachable",
    selfAddress: UNREACHABLE_NYM_ADDRESS,
    gatewayId: null,
    isLiveMixnet: false,
    error,
  };
}

/**
 * Connects the browser singleton to the live Nym Mixnet via @nymproject/sdk-full-fat.
 * Dynamically imports the WASM/WebWorker SDK so SSR and production builds remain safe.
 * Reports gateway unreachability honestly without fabricating a mixnet address.
 */
export async function connectNymMixnet(
  timeoutMs = 8000
): Promise<NymConnectResult> {
  if (connectionState === "connected" && nymInstance && currentSelfAddress) {
    return {
      state: "connected",
      selfAddress: currentSelfAddress,
      gatewayId: currentGatewayId,
      isLiveMixnet: true,
    };
  }

  if (pendingConnectPromise) {
    return pendingConnectPromise;
  }

  if (typeof window === "undefined") {
    return markGatewayUnreachable(
      "Browser environment required for Nym WASM mixnet client."
    );
  }

  connectionState = "connecting";

  pendingConnectPromise = (async (): Promise<NymConnectResult> => {
    const session: {
      client: NymMixnetClient | null;
      connectedUnsubscribe: (() => void) | null;
      msgUnsubscribe: (() => void) | null;
      timedOut: boolean;
    } = {
      client: null,
      connectedUnsubscribe: null,
      msgUnsubscribe: null,
      timedOut: false,
    };
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanupCreatedClient = async (): Promise<void> => {
      if (session.msgUnsubscribe) {
        try {
          session.msgUnsubscribe();
        } catch {
          // Ignore unsubscribe errors
        }
        session.msgUnsubscribe = null;
      }
      if (session.client) {
        const clientToStop = session.client;
        session.client = null;
        try {
          await clientToStop.client.stop();
        } catch {
          // Ignore stop errors
        }
      }
    };

    try {
      const connectLive = async (): Promise<string> => {
        const { createNymMixnetClient } = await import(
          "@nymproject/sdk-full-fat"
        );
        const nym = await createNymMixnetClient({
          autoConvertStringMimeTypes: ["application/json", "text/plain"],
        });

        if (session.timedOut) {
          try {
            await nym.client.stop();
          } catch {
            // Ignore late cleanup errors
          }
          throw new Error("Nym gateway connection timed out.");
        }

        session.client = nym;
        session.msgUnsubscribe = attachTextMessageListener(nym);

        const addressFromEvent = new Promise<string>((resolve, reject) => {
          session.connectedUnsubscribe = nym.events.subscribeToConnected(
            (event) => {
              const addr = event.args?.address;
              if (typeof addr === "string" && addr.length > 0) {
                resolve(addr);
              } else {
                reject(
                  new Error(
                    "Nym gateway connected without returning an address."
                  )
                );
              }
            }
          );
        });
        // Prevent unhandled rejection if direct selfAddress() resolves first
        addressFromEvent.catch(() => {});

        await nym.client.start({
          nymApiUrl: NYM_API_URL,
          clientId: NYM_CLIENT_ID,
        });

        if (session.timedOut) {
          await cleanupCreatedClient();
          throw new Error("Nym gateway connection timed out.");
        }

        const directAddress = await nym.client.selfAddress();
        if (typeof directAddress === "string" && directAddress.length > 0) {
          return directAddress;
        }

        return await addressFromEvent;
      };

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          session.timedOut = true;
          reject(
            new Error(
              `Nym gateway connection timed out after ${timeoutMs}ms (network or firewall blocked validator.nymtech.net).`
            )
          );
        }, timeoutMs);
      });

      const resolvedAddress = await Promise.race([
        connectLive(),
        timeoutPromise,
      ]);

      const gatewayId = extractGatewayId(resolvedAddress);

      if (textMessageUnsubscribe) {
        try {
          textMessageUnsubscribe();
        } catch {
          // Ignore prior listener cleanup errors
        }
      }

      nymInstance = session.client;
      textMessageUnsubscribe = session.msgUnsubscribe;
      session.client = null;
      session.msgUnsubscribe = null;

      connectionState = "connected";
      currentSelfAddress = resolvedAddress;
      currentGatewayId = gatewayId;
      currentIsLiveMixnet = true;

      return {
        state: "connected",
        selfAddress: resolvedAddress,
        gatewayId,
        isLiveMixnet: true,
      };
    } catch (err) {
      await cleanupCreatedClient();
      const message =
        err instanceof Error
          ? err.message
          : "Unable to reach Nym Mixnet gateway (validator.nymtech.net blocked).";
      return markGatewayUnreachable(message);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (session.connectedUnsubscribe) {
        try {
          session.connectedUnsubscribe();
        } catch {
          // Ignore unsubscribe errors
        }
      }
      pendingConnectPromise = null;
    }
  })();

  return pendingConnectPromise;
}

/**
 * Dispatches a Sphinx-encrypted JSON metadata packet through the 3-hop Nym Mixnet
 * and awaits a real decrypted round-trip echo carrying the exact nonce + commitment.
 * Never fabricates a live mixnet address or false Sphinx echo verification.
 */
export async function sendMetadataViaNym(
  payload: Record<string, unknown>
): Promise<NymRoutingProof> {
  const attemptStartMs = Date.now();

  if (connectionState === "idle" || connectionState === "connecting") {
    await connectNymMixnet(SPHINX_ECHO_TIMEOUT_MS);
  }

  const nonce = `nym_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  if (nymInstance && currentIsLiveMixnet && currentSelfAddress) {
    const activeClient = nymInstance;
    const selfAddress = currentSelfAddress;
    const gatewayId =
      currentGatewayId ?? extractGatewayId(selfAddress) ?? undefined;
    const expectedCommitment =
      typeof payload.commitment === "string" ? payload.commitment : undefined;
    const echoKey = buildEchoLookupKey(nonce, expectedCommitment);

    const envelope: Record<string, unknown> = {
      ...payload,
      nonce,
    };

    const startMs = Date.now();
    let echoTimer: ReturnType<typeof setTimeout> | null = null;

    const echoPromise = new Promise<{ verified: boolean; receivedAt: number }>(
      (resolve) => {
        pendingNonceResolvers.set(echoKey, (receivedAt: number) => {
          if (echoTimer !== null) {
            clearTimeout(echoTimer);
            echoTimer = null;
          }
          resolve({ verified: true, receivedAt });
        });

        echoTimer = setTimeout(() => {
          echoTimer = null;
          pendingNonceResolvers.delete(echoKey);
          resolve({ verified: false, receivedAt: Date.now() });
        }, SPHINX_ECHO_TIMEOUT_MS);
      }
    );

    try {
      await activeClient.client.send({
        payload: {
          message: JSON.stringify(envelope),
          mimeType: "application/json",
        },
        recipient: selfAddress,
      });
    } catch (err) {
      if (echoTimer !== null) {
        clearTimeout(echoTimer);
        echoTimer = null;
      }
      pendingNonceResolvers.delete(echoKey);
      const message =
        err instanceof Error
          ? err.message
          : "Nym gateway socket send failed.";
      markGatewayUnreachable(message);

      return {
        mixnetAddress: UNREACHABLE_NYM_ADDRESS,
        packetSent: false,
        sphinxEchoVerified: false,
        hops: SPHINX_HOPS,
        latencyMs: Math.max(1, Date.now() - startMs),
        isLiveMixnet: false,
        zeroIpStored: true,
      };
    }

    const echoResult = await echoPromise;
    const latencyMs = Math.max(1, echoResult.receivedAt - startMs);

    return {
      mixnetAddress: selfAddress,
      gatewayId,
      packetSent: true,
      sphinxEchoVerified: echoResult.verified,
      hops: SPHINX_HOPS,
      latencyMs,
      isLiveMixnet: true,
      zeroIpStored: true,
    };
  }

  return {
    mixnetAddress: UNREACHABLE_NYM_ADDRESS,
    packetSent: false,
    sphinxEchoVerified: false,
    hops: SPHINX_HOPS,
    latencyMs: Math.max(1, Date.now() - attemptStartMs),
    isLiveMixnet: false,
    zeroIpStored: true,
  };
}

/**
 * Returns the current browser singleton connection state for UI telemetry badges.
 */
export function getNymClientInfo(): NymClientInfo {
  return {
    state: connectionState,
    selfAddress: currentSelfAddress,
    gatewayId: currentGatewayId,
    isLiveMixnet: currentIsLiveMixnet,
  };
}
