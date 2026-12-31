import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const solc = require("solc");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_PATH = path.join(ROOT, "contracts", "EgoShieldPool.sol");
const STD_JSON_OUT = path.join(ROOT, "contracts", "EgoShieldPool.standard-input.json");

const CHAIN_ID = 97;
const CONTRACT_ADDRESS = "0xcf66f9f269f7489bc45046e620b71de8a7ee3de8";
const DEPLOY_TX_HASH = "0x058af3f98db4812162a95a98db1cada887c10486337121162f7fc57ce3eb51eb";

async function main() {
  const source = fs.readFileSync(CONTRACT_PATH, "utf8");
  const rawSolcVersion = solc.version(); // e.g. 0.9.0+commit.e1c1dafd.Emscripten.clang
  const compilerVersion = rawSolcVersion.replace(/\.Emscripten\.clang$/, "");

  const stdJsonInput = {
    language: "Solidity",
    sources: {
      "EgoShieldPool.sol": { content: source },
    },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris",
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode", "evm.deployedBytecode", "metadata"],
        },
      },
    },
  };

  fs.writeFileSync(STD_JSON_OUT, JSON.stringify(stdJsonInput, null, 2));
  console.log(`Saved Standard JSON Input to ${STD_JSON_OUT}`);
  console.log(`Local solc version: ${compilerVersion}`);

  // 1. Try Sourcify v2 API (decentralized, zero API key, Chain 97)
  console.log(`\nSubmitting to Sourcify v2 for Chain ${CHAIN_ID} (${CONTRACT_ADDRESS})...`);
  const verifyRes = await fetch(
    `https://sourcify.dev/server/v2/verify/${CHAIN_ID}/${CONTRACT_ADDRESS}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stdJsonInput,
        compilerVersion,
        contractIdentifier: "EgoShieldPool.sol:EgoShieldPool",
        creationTransactionHash: DEPLOY_TX_HASH,
      }),
    }
  );

  const verifyBody = await verifyRes.text();
  console.log(`Sourcify v2 HTTP ${verifyRes.status}:`, verifyBody);

  // If accepted asynchronously, poll verificationId
  if (verifyRes.ok) {
    try {
      const parsed = JSON.parse(verifyBody);
      if (parsed.verificationId) {
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const poll = await fetch(
            `https://sourcify.dev/server/v2/verify/${parsed.verificationId}`
          );
          const pollJson = await poll.json();
          console.log(`Poll ${i + 1}:`, JSON.stringify(pollJson));
          if (pollJson.isJobCompleted) break;
        }
      }
    } catch {
      // ignore
    }
  }

  // Check final contract verification status on Sourcify
  const checkRes = await fetch(
    `https://sourcify.dev/server/v2/contract/${CHAIN_ID}/${CONTRACT_ADDRESS}`
  );
  console.log(`Sourcify lookup HTTP ${checkRes.status}:`, await checkRes.text());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
