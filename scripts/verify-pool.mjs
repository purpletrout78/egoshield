import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const solc = require("solc");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_PATH = path.join(ROOT, "contracts", "EgoShieldPool.sol");
const CONTRACT_TS_PATH = path.join(ROOT, "src", "lib", "egoshield-contract.ts");
const STD_JSON_OUT = path.join(ROOT, "contracts", "EgoShieldPool.standard-input.json");

function loadDeployedContractMetadata() {
  const tsSource = fs.readFileSync(CONTRACT_TS_PATH, "utf8");

  const chainMatch = tsSource.match(/EGOSHIELD_POOL_CHAIN_ID\s*=\s*(\d+)/);
  const addressMatch = tsSource.match(
    /DEFAULT_POOL_ADDRESS\s*=\s*["'`](0x[0-9a-fA-F]{40})["'`]/
  );
  const deployTxMatch = tsSource.match(
    /EGOSHIELD_POOL_DEPLOY_TX\s*=\s*["'`](0x[0-9a-fA-F]{64})["'`]/
  );

  if (!addressMatch) {
    throw new Error(
      `Could not parse DEFAULT_POOL_ADDRESS from ${CONTRACT_TS_PATH}`
    );
  }
  if (!deployTxMatch) {
    throw new Error(
      `Could not parse EGOSHIELD_POOL_DEPLOY_TX from ${CONTRACT_TS_PATH}`
    );
  }

  return {
    chainId: chainMatch ? Number(chainMatch[1]) : 97,
    contractAddress: addressMatch[1],
    deployTxHash: deployTxMatch[1],
  };
}

async function main() {
  const { chainId, contractAddress, deployTxHash } = loadDeployedContractMetadata();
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
  console.log(
    `Loaded metadata from src/lib/egoshield-contract.ts: chain=${chainId}, address=${contractAddress}, deployTx=${deployTxHash}`
  );

  // Submit to Sourcify v2 API (decentralized, zero API key, Chain 97)
  console.log(
    `\nSubmitting to Sourcify v2 for Chain ${chainId} (${contractAddress})...`
  );
  const verifyRes = await fetch(
    `https://sourcify.dev/server/v2/verify/${chainId}/${contractAddress}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stdJsonInput,
        compilerVersion,
        contractIdentifier: "EgoShieldPool.sol:EgoShieldPool",
        creationTransactionHash: deployTxHash,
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
    `https://sourcify.dev/server/v2/contract/${chainId}/${contractAddress}`
  );
  console.log(`Sourcify lookup HTTP ${checkRes.status}:`, await checkRes.text());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
