import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  keccak256,
  parseEther,
  toBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const require = createRequire(import.meta.url);
const solc = require("solc");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_PATH = path.join(ROOT, "contracts", "EgoShieldPool.sol");
const ENV_PATH = path.join(ROOT, ".env");
const OUTPUT_TS = path.join(ROOT, "src", "lib", "egoshield-contract.ts");
const ARTIFACT_JSON = path.join(ROOT, "contracts", "EgoShieldPool.artifact.json");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function compileContract() {
  const source = fs.readFileSync(CONTRACT_PATH, "utf8");
  const input = {
    language: "Solidity",
    sources: {
      "EgoShieldPool.sol": { content: source },
    },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris",
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object"],
        },
      },
    },
  };

  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  if (output.errors) {
    const fatal = output.errors.filter((e) => e.severity === "error");
    for (const e of output.errors) {
      console.error(e.formattedMessage);
    }
    if (fatal.length > 0) {
      throw new Error("Solidity compilation failed.");
    }
  }

  const compiled = output.contracts["EgoShieldPool.sol"]["EgoShieldPool"];
  const abi = compiled.abi;
  const bytecode = `0x${compiled.evm.bytecode.object}`;
  const bytecodeSizeBytes = compiled.evm.bytecode.object.length / 2;

  fs.writeFileSync(
    ARTIFACT_JSON,
    JSON.stringify(
      {
        contractName: "EgoShieldPool",
        compilerVersion: solc.version(),
        abi,
        bytecode,
        bytecodeSizeBytes,
      },
      null,
      2
    )
  );
  console.log(
    `Compiled EgoShieldPool.sol (${bytecodeSizeBytes} bytes bytecode, solc ${solc.version()}).`
  );
  return { abi, bytecode };
}

function pickGenesisEscrowWei(balanceWei) {
  if (balanceWei >= parseEther("0.025")) {
    return parseEther("0.002");
  }
  if (balanceWei >= parseEther("0.01")) {
    return parseEther("0.001");
  }
  if (balanceWei >= parseEther("0.005")) {
    return parseEther("0.0005");
  }
  return 0n;
}

async function main() {
  const compileOnly = process.argv.includes("--compile-only");
  const { abi, bytecode } = compileContract();
  if (compileOnly) {
    console.log("Compile-only mode complete.");
    return;
  }

  const envVars = loadEnvFile(ENV_PATH);
  const rawKey = (
    process.env.BSC_TESTNET_RELAYER_PRIVATE_KEY ||
    envVars.BSC_TESTNET_RELAYER_PRIVATE_KEY ||
    ""
  ).trim();
  const rpcUrl = (
    process.env.BSC_TESTNET_RPC_URL ||
    envVars.BSC_TESTNET_RPC_URL ||
    "https://data-seed-prebsc-1-s1.bnbchain.org:8545"
  ).trim();

  if (!rawKey) {
    throw new Error("BSC_TESTNET_RELAYER_PRIVATE_KEY is missing in .env");
  }

  const privateKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("BSC_TESTNET_RELAYER_PRIVATE_KEY is not a valid 32-byte hex key.");
  }

  const account = privateKeyToAccount(privateKey);
  const publicClient = createPublicClient({
    chain: bscTestnet,
    transport: http(rpcUrl, { timeout: 20000 }),
  });
  const walletClient = createWalletClient({
    account,
    chain: bscTestnet,
    transport: http(rpcUrl, { timeout: 20000 }),
  });

  const balance = await publicClient.getBalance({ address: account.address });
  console.log(`Deployer address: ${account.address}`);
  console.log(`BSC Testnet balance: ${formatEther(balance)} tBNB`);
  if (balance === 0n) {
    throw new Error("Deployer wallet has 0 tBNB on BSC Testnet.");
  }

  console.log("Deploying EgoShieldPool V2 to BNB Smart Chain Testnet (Chain ID 97)...");
  const deployHash = await walletClient.deployContract({
    abi,
    bytecode,
    args: [],
  });
  console.log(`Deployment tx submitted: ${deployHash}`);

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: deployHash,
    confirmations: 1,
  });
  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`Deployment failed with status ${receipt.status}`);
  }

  const contractAddress = receipt.contractAddress;
  console.log(`Deployed EgoShieldPool V2 at: ${contractAddress}`);
  console.log(`Explorer: https://testnet.bscscan.com/address/${contractAddress}`);

  const postDeployBalance = await publicClient.getBalance({
    address: account.address,
  });
  const escrowPerBountyWei = pickGenesisEscrowWei(postDeployBalance);
  console.log(
    `Funding each genesis bounty with ${formatEther(escrowPerBountyWei)} tBNB escrow (${formatEther(
      escrowPerBountyWei * 3n
    )} tBNB total across 3 bounties)...`
  );

  // Register 3 genesis confidential bounties on-chain with real tBNB escrow locked
  // in EgoShieldPool contract custody (0 fake completedMinutes!)
  const genesisBounties = [
    {
      id: "task_laundry_01",
      title: "Folding Mixed Laundry",
      category: "Laundry",
      labAlias: "Confidential Lab #04",
      ratePerMinUsd: 0.55,
      targetMinutes: 120,
    },
    {
      id: "task_dishwashing_02",
      title: "Dishwashing & Sink Prep",
      category: "Cleaning",
      labAlias: "Confidential Lab #09",
      ratePerMinUsd: 0.62,
      targetMinutes: 90,
    },
    {
      id: "task_workbench_04",
      title: "Hand-Tool Workbench Assembly",
      category: "Workshop",
      labAlias: "Confidential Lab #11",
      ratePerMinUsd: 0.75,
      targetMinutes: 80,
    },
  ];

  const registeredGenesis = [];
  for (const b of genesisBounties) {
    const bountyIdBytes32 = keccak256(toBytes(b.id));
    const commitmentBytes32 = keccak256(
      toBytes(`egoshield:bounty:v1:${b.id}:${b.labAlias}:${b.ratePerMinUsd}:${b.targetMinutes}`)
    );
    const rateCents = BigInt(Math.round(b.ratePerMinUsd * 100));

    const txHash = await walletClient.writeContract({
      address: contractAddress,
      abi,
      functionName: "registerBountyCommitment",
      args: [bountyIdBytes32, commitmentBytes32, rateCents, b.targetMinutes],
      value: escrowPerBountyWei,
    });
    const txReceipt = await publicClient.waitForTransactionReceipt({
      hash: txHash,
      confirmations: 1,
    });
    if (txReceipt.status !== "success") {
      throw new Error(`Failed registering genesis bounty ${b.id}`);
    }
    console.log(
      `Registered on-chain bounty ${b.id} (${formatEther(escrowPerBountyWei)} tBNB escrowed): ${txHash}`
    );
    registeredGenesis.push({
      id: b.id,
      bountyIdBytes32,
      commitment: commitmentBytes32,
      escrowTxHash: txHash,
      blockNumber: Number(txReceipt.blockNumber),
      escrowWei: escrowPerBountyWei.toString(),
    });
  }

  const [stats, escrowStats] = await Promise.all([
    publicClient.readContract({
      address: contractAddress,
      abi,
      functionName: "getPoolStats",
    }),
    publicClient.readContract({
      address: contractAddress,
      abi,
      functionName: "getEscrowStats",
    }),
  ]);
  console.log("Verified live on-chain getPoolStats():", stats.map(String));
  console.log("Verified live on-chain getEscrowStats():", {
    contractBalanceWei: escrowStats[0].toString(),
    contractBalanceBnb: formatEther(escrowStats[0]),
    escrowedWei: escrowStats[1].toString(),
    escrowedBnb: formatEther(escrowStats[1]),
    releasedWei: escrowStats[2].toString(),
    releasedBnb: formatEther(escrowStats[2]),
    withdrawalsCount: escrowStats[3].toString(),
  });

  const tsContent = `// Auto-generated by scripts/deploy-pool.mjs — deployed live on BNB Smart Chain Testnet (Chain ID 97)

export const EGOSHIELD_POOL_CHAIN_ID = 97 as const;

const DEFAULT_POOL_ADDRESS = "${contractAddress}" as \`0x\${string}\`;
const ENV_POOL_ADDRESS = process.env.NEXT_PUBLIC_EGOSHIELD_POOL_ADDRESS?.trim();

export const EGOSHIELD_POOL_ADDRESS: \`0x\${string}\` =
  ENV_POOL_ADDRESS && /^0x[0-9a-fA-F]{40}$/.test(ENV_POOL_ADDRESS)
    ? (ENV_POOL_ADDRESS as \`0x\${string}\`)
    : DEFAULT_POOL_ADDRESS;

export const EGOSHIELD_POOL_DEPLOY_TX = "${deployHash}" as \`0x\${string}\`;

export const EGOSHIELD_POOL_DEPLOY_BLOCK = ${Number(receipt.blockNumber)} as const;

export const EGOSHIELD_GENESIS_ONCHAIN_BOUNTIES: Record<
  string,
  {
    bountyIdBytes32: \`0x\${string}\`;
    commitment: \`0x\${string}\`;
    escrowTxHash: \`0x\${string}\`;
    blockNumber: number;
    escrowWei: string;
  }
> = ${JSON.stringify(
    Object.fromEntries(
      registeredGenesis.map((item) => [
        item.id,
        {
          bountyIdBytes32: item.bountyIdBytes32,
          commitment: item.commitment,
          escrowTxHash: item.escrowTxHash,
          blockNumber: item.blockNumber,
          escrowWei: item.escrowWei,
        },
      ])
    ),
    null,
    2
  )};

export const EGOSHIELD_POOL_ABI = ${JSON.stringify(abi, null, 2)} as const;
`;

  fs.writeFileSync(OUTPUT_TS, tsContent, "utf8");
  console.log(`Wrote deployed contract metadata & ABI to ${OUTPUT_TS}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
