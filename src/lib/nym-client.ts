"use client";

import type { NymMixnetClient } from "@nymproject/sdk-full-fat";

export type NymConnectionState = "idle" | "connecting" | "connected" | "fallback";

export interface NymConnectResult {
  state: NymConnectionState;
  selfAddress: string;
  isLiveMixnet: boolean;
  error?: string;
}

export interface NymRoutingResult {
  mixnetAddress: string;
  packetSent: boolean;
  latencyMs: number;
  isLiveMixnet: boolean;
}

export interface NymClientInfo {
  state: NymConnectionState;
  selfAddress: string | null;
  isLiveMixnet: boolean;
}

const NYM_API_URL = "https://validator.nymtech.net/api";
const NYM_CLIENT_ID = "egoshield-pov-client";
const FALLBACK_NYM_ADDRESS =
  "egoshieldSim11111111111111111111111111111111.fallbackEnc1111111111111111111111111111111@local-fallback-gateway";

let nymInstance: NymMixnetClient | null = null;
let connectionState: NymConnectionState = "idle";
let currentSelfAddress: string | null = null;
let currentIsLiveMixnet = false;
let pendingConnectPromise: Promise<NymConnectResult> | null = null;

function activateFallback(error?: string): NymConnectResult {
  nymInstance = null;
  connectionState = "fallback";
  currentSelfAddress = FALLBACK_NYM_ADDRESS;
  currentIsLiveMixnet = false;
  return {
    state: "fallback",
    selfAddress: FALLBACK_NYM_ADDRESS,
    isLiveMixnet: false,
    error,
  };
}

/**
 * Connects the browser singleton to the Nym Mixnet via @nymproject/sdk-full-fat.
 * Dynamically imports the WASM/WebWorker SDK so SSR and production builds remain safe.
 * Falls back cleanly to a deterministic local mixnet-simulation address if gateways are unreachable.
 */
export async function connectNymMixnet(
  timeoutMs = 8000
): Promise<NymConnectResult> {
  if (connectionState === "connected" && nymInstance && currentSelfAddress) {
    return {
      state: "connected",
      selfAddress: currentSelfAddress,
      isLiveMixnet: true,
    };
  }

  if (pendingConnectPromise) {
    return pendingConnectPromise;
  }

  if (typeof window === "undefined") {
    return activateFallback("Browser environment required for Nym WASM client.");
  }

  connectionState = "connecting";

  pendingConnectPromise = (async (): Promise<NymConnectResult> => {
    let createdClient: NymMixnetClient | null = null;
    const cleanup: { unsubscribe: (() => void) | null } = { unsubscribe: null };
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    try {
      const connectLive = async (): Promise<string> => {
        const { createNymMixnetClient } = await import(
          "@nymproject/sdk-full-fat"
        );
        const nym = await createNymMixnetClient();
        createdClient = nym;

        const addressFromEvent = new Promise<string>((resolve, reject) => {
          cleanup.unsubscribe = nym.events.subscribeToConnected((event) => {
            const addr = event.args?.address;
            if (typeof addr === "string" && addr.length > 0) {
              resolve(addr);
            } else {
              reject(new Error("Nym gateway connected without returning an address."));
            }
          });
        });

        await nym.client.start({
          nymApiUrl: NYM_API_URL,
          clientId: NYM_CLIENT_ID,
        });

        const directAddress = await nym.client.selfAddress();
        if (typeof directAddress === "string" && directAddress.length > 0) {
          return directAddress;
        }

        return await addressFromEvent;
      };

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(
            new Error(
              `Nym gateway connection timed out after ${timeoutMs}ms (firewall or sandbox may block mixnet sockets).`
            )
          );
        }, timeoutMs);
      });

      const resolvedAddress = await Promise.race([
        connectLive(),
        timeoutPromise,
      ]);

      nymInstance = createdClient;
      connectionState = "connected";
      currentSelfAddress = resolvedAddress;
      currentIsLiveMixnet = true;

      return {
        state: "connected",
        selfAddress: resolvedAddress,
        isLiveMixnet: true,
      };
    } catch (err) {
      if (createdClient) {
        try {
          await (createdClient as NymMixnetClient).client.stop();
        } catch {
          // Ignore cleanup errors when falling back
        }
      }
      const message =
        err instanceof Error
          ? err.message
          : "Unable to reach Nym Mixnet gateway; using local fallback.";
      return activateFallback(message);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (cleanup.unsubscribe) {
        try {
          cleanup.unsubscribe();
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
 * Sends a Sphinx-encrypted JSON metadata payload through the Nym Mixnet.
 * If the live gateway client is unavailable, simulates 3-hop Sphinx routing latency cleanly.
 */
export async function sendMetadataViaNym(
  payload: Record<string, unknown>
): Promise<NymRoutingResult> {
  if (connectionState === "idle" || connectionState === "connecting") {
    await connectNymMixnet(6000);
  }

  const startMs =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  if (nymInstance && currentIsLiveMixnet && currentSelfAddress) {
    try {
      await nymInstance.client.send({
        payload: {
          message: JSON.stringify(payload),
          mimeType: "application/json",
        },
        recipient: currentSelfAddress,
      });

      const endMs =
        typeof performance !== "undefined" ? performance.now() : Date.now();

      return {
        mixnetAddress: currentSelfAddress,
        packetSent: true,
        latencyMs: Math.max(1, Math.round(endMs - startMs)),
        isLiveMixnet: true,
      };
    } catch {
      // Fall through cleanly to local simulation if the gateway socket dropped
      activateFallback("Live Nym packet send failed; fell back to local simulation.");
    }
  }

  // Deterministic 3-hop Sphinx latency simulation when in fallback mode
  const simulatedHopDelayMs = 240;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, simulatedHopDelayMs);
  });

  const endMs =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  return {
    mixnetAddress: currentSelfAddress ?? FALLBACK_NYM_ADDRESS,
    packetSent: true,
    latencyMs: Math.max(simulatedHopDelayMs, Math.round(endMs - startMs)),
    isLiveMixnet: false,
  };
}

/**
 * Returns the current browser singleton connection state for UI badges.
 */
export function getNymClientInfo(): NymClientInfo {
  return {
    state: connectionState,
    selfAddress: currentSelfAddress,
    isLiveMixnet: currentIsLiveMixnet,
  };
}
