import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createVM, runTx } from "@ethereumjs/vm";
import { Common, Hardfork, Mainnet } from "@ethereumjs/common";
import { createLegacyTx } from "@ethereumjs/tx";
import {
  bytesToHex,
  createAccount,
  createAddressFromPrivateKey,
  hexToBytes,
} from "@ethereumjs/util";
import {
  decodeErrorResult,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseEther,
  toBytes,
  zeroAddress,
  zeroHash,
} from "viem";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACT_PATH = path.resolve(
  __dirname,
  "..",
  "contracts",
  "EgoShieldPool.artifact.json"
);
const ARTIFACT = JSON.parse(fs.readFileSync(ARTIFACT_PATH, "utf8"));
const ABI = ARTIFACT.abi;
const BYTECODE = ARTIFACT.bytecode;

const GAS_PRICE = 1_000_000_000n;
const GAS_LIMIT = 5_000_000n;

function makeSigner(seedByte) {
  const privateKeyHex = `0x${seedByte.toString(16).padStart(2, "0").repeat(32)}`;
  const privateKey = hexToBytes(privateKeyHex);
  const address = createAddressFromPrivateKey(privateKey);
  return {
    privateKey,
    address,
    checksumAddress: getAddress(address.toString()),
  };
}

async function getBalance(vm, address) {
  const account = await vm.stateManager.getAccount(address);
  return account?.balance ?? 0n;
}

async function deployFreshPool() {
  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Paris });
  const vm = await createVM({ common });

  const operator = makeSigner(0x11);
  const roboticsLab = makeSigner(0x22);
  const stranger = makeSigner(0x33);
  const freshRecipient = makeSigner(0x44);

  await vm.stateManager.putAccount(
    operator.address,
    createAccount({ balance: parseEther("100") })
  );
  await vm.stateManager.putAccount(
    roboticsLab.address,
    createAccount({ balance: parseEther("50") })
  );
  await vm.stateManager.putAccount(
    stranger.address,
    createAccount({ balance: parseEther("10") })
  );
  // freshRecipient intentionally left unfunded (0 wei balance) to prove exact escrow payout

  const deployTx = createLegacyTx(
    {
      nonce: 0n,
      gasPrice: GAS_PRICE,
      gasLimit: GAS_LIMIT,
      data: hexToBytes(BYTECODE),
    },
    { common }
  ).sign(operator.privateKey);

  const deployResult = await runTx(vm, { tx: deployTx });
  assert.equal(
    deployResult.execResult.exceptionError,
    undefined,
    "EgoShieldPool deployment should succeed without EVM exception"
  );
  assert.ok(deployResult.createdAddress, "Contract address should be created");

  return {
    vm,
    common,
    poolAddress: deployResult.createdAddress,
    operator,
    roboticsLab,
    stranger,
    freshRecipient,
  };
}

function decodeLogs(rawLogs) {
  if (!rawLogs || rawLogs.length === 0) {
    return [];
  }
  return rawLogs.map((entry) => {
    const [emitterBytes, topicBytesList, dataBytes] = entry;
    const topics = topicBytesList.map((t) => bytesToHex(t));
    const data = bytesToHex(dataBytes);
    const decoded = decodeEventLog({
      abi: ABI,
      topics,
      data,
    });
    return {
      address: getAddress(bytesToHex(emitterBytes)),
      eventName: decoded.eventName,
      args: decoded.args,
    };
  });
}

async function sendRawTx(vm, common, from, to, dataHex, value = 0n) {
  const account = await vm.stateManager.getAccount(from.address);
  const nonce = account?.nonce ?? 0n;

  const tx = createLegacyTx(
    {
      nonce,
      gasPrice: GAS_PRICE,
      gasLimit: GAS_LIMIT,
      to,
      value,
      data: dataHex ? hexToBytes(dataHex) : new Uint8Array(),
    },
    { common }
  ).sign(from.privateKey);

  const result = await runTx(vm, { tx });
  const { exceptionError, returnValue, logs } = result.execResult;

  if (exceptionError) {
    let errorName = exceptionError.error;
    let errorArgs;
    if (returnValue && returnValue.length > 0) {
      const decodedError = decodeErrorResult({
        abi: ABI,
        data: bytesToHex(returnValue),
      });
      errorName = decodedError.errorName;
      errorArgs = decodedError.args;
    }
    return {
      ok: false,
      errorName,
      errorArgs,
      exceptionError,
      gasUsed: result.totalGasSpent,
      logs: [],
    };
  }

  return {
    ok: true,
    gasUsed: result.totalGasSpent,
    returnValue,
    logs: decodeLogs(logs),
  };
}

async function callWrite(vm, common, from, to, fn, args = [], value = 0n) {
  const dataHex = encodeFunctionData({
    abi: ABI,
    functionName: fn,
    args,
  });
  return sendRawTx(vm, common, from, to, dataHex, value);
}

async function callRead(vm, to, fn, args = []) {
  const dataHex = encodeFunctionData({
    abi: ABI,
    functionName: fn,
    args,
  });
  const res = await vm.evm.runCall({
    to,
    data: hexToBytes(dataHex),
    isStatic: true,
  });
  if (res.execResult.exceptionError) {
    throw new Error(
      `Read call ${fn} reverted: ${res.execResult.exceptionError.error}`
    );
  }
  return decodeFunctionResult({
    abi: ABI,
    functionName: fn,
    data: bytesToHex(res.execResult.returnValue),
  });
}

function assertRevert(result, expectedErrorName) {
  assert.equal(
    result.ok,
    false,
    `Expected revert with ${expectedErrorName}, but call succeeded`
  );
  assert.equal(result.errorName, expectedErrorName);
}

test("1. Deployment sets immutable operator and initializes zero pool & escrow stats", async () => {
  const { vm, poolAddress, operator } = await deployFreshPool();

  const onChainOperator = await callRead(vm, poolAddress, "operator");
  assert.equal(getAddress(onChainOperator), operator.checksumAddress);

  const poolStats = await callRead(vm, poolAddress, "getPoolStats");
  assert.deepEqual(poolStats, [0n, 0n, 0n]);

  const escrowStats = await callRead(vm, poolAddress, "getEscrowStats");
  assert.deepEqual(escrowStats, [0n, 0n, 0n, 0n]);

  assert.equal(await getBalance(vm, poolAddress), 0n);
});

test("2. registerBountyCommitment stores bounty, locks 0.002 ETH escrow, updates stats, and emits ConfidentialBountyRegistered", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  const bountyId = keccak256(toBytes("task_laundry_01"));
  const commitment = keccak256(toBytes("egoshield:bounty:v1:task_laundry_01"));
  const ratePerMinCents = 55n;
  const targetMinutes = 120;
  const escrowWei = parseEther("0.002");

  const res = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, commitment, ratePerMinCents, targetMinutes],
    escrowWei
  );
  assert.equal(res.ok, true);

  const bounty = await callRead(vm, poolAddress, "getBounty", [bountyId]);
  assert.equal(bounty.commitment, commitment);
  assert.equal(bounty.ratePerMinCents, ratePerMinCents);
  assert.equal(bounty.targetMinutes, targetMinutes);
  assert.equal(bounty.escrowWei, escrowWei);
  assert.equal(bounty.disbursedWei, 0n);
  assert.equal(bounty.active, true);

  assert.equal(await callRead(vm, poolAddress, "totalBounties"), 1n);
  assert.equal(await callRead(vm, poolAddress, "totalEscrowedWei"), escrowWei);
  assert.deepEqual(await callRead(vm, poolAddress, "getPoolStats"), [
    1n,
    0n,
    0n,
  ]);
  assert.deepEqual(await callRead(vm, poolAddress, "getEscrowStats"), [
    escrowWei,
    escrowWei,
    0n,
    0n,
  ]);
  assert.equal(await getBalance(vm, poolAddress), escrowWei);

  assert.equal(res.logs.length, 1);
  assert.equal(res.logs[0].eventName, "ConfidentialBountyRegistered");
  assert.equal(res.logs[0].args.bountyId, bountyId);
  assert.equal(res.logs[0].args.commitment, commitment);
  assert.equal(res.logs[0].args.ratePerMinCents, ratePerMinCents);
  assert.equal(res.logs[0].args.targetMinutes, targetMinutes);
  assert.equal(res.logs[0].args.escrowWei, escrowWei);
});

test("3. Access Control: non-operator calling registerBountyCommitment reverts with Unauthorized", async () => {
  const { vm, common, poolAddress, stranger, roboticsLab } =
    await deployFreshPool();

  const bountyId = keccak256(toBytes("task_unauthorized"));
  const commitment = keccak256(toBytes("commitment_unauthorized"));

  const resStranger = await callWrite(
    vm,
    common,
    stranger,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, commitment, 60n, 90],
    parseEther("0.001")
  );
  assertRevert(resStranger, "Unauthorized");

  const resLab = await callWrite(
    vm,
    common,
    roboticsLab,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, commitment, 60n, 90],
    parseEther("0.001")
  );
  assertRevert(resLab, "Unauthorized");

  assert.deepEqual(await callRead(vm, poolAddress, "getPoolStats"), [
    0n,
    0n,
    0n,
  ]);
  assert.equal(await getBalance(vm, poolAddress), 0n);
});

test("4. registerBountyCommitment reverts on duplicate bountyId and zero bountyId or zero commitment", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  const bountyId = keccak256(toBytes("task_unique_01"));
  const commitment = keccak256(toBytes("commitment_unique_01"));

  const zeroIdRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [zeroHash, commitment, 50n, 60]
  );
  assertRevert(zeroIdRes, "ZeroCommitment");

  const zeroCommitmentRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, zeroHash, 50n, 60]
  );
  assertRevert(zeroCommitmentRes, "ZeroCommitment");

  const firstRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, commitment, 50n, 60],
    parseEther("0.001")
  );
  assert.equal(firstRes.ok, true);

  const dupRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, keccak256(toBytes("different_commitment")), 75n, 30],
    parseEther("0.001")
  );
  assertRevert(dupRes, "BountyAlreadyExists");
});

test("5. fundBounty lets any third-party robotics lab add native escrow and emits BountyFunded", async () => {
  const { vm, common, poolAddress, operator, roboticsLab } =
    await deployFreshPool();

  const bountyId = keccak256(toBytes("task_kitchen_02"));
  const commitment = keccak256(toBytes("commitment_kitchen_02"));
  const initialEscrow = parseEther("0.001");
  const labTopUp = parseEther("0.0035");

  const regRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [bountyId, commitment, 62n, 90],
    initialEscrow
  );
  assert.equal(regRes.ok, true);

  const fundRes = await callWrite(
    vm,
    common,
    roboticsLab,
    poolAddress,
    "fundBounty",
    [bountyId],
    labTopUp
  );
  assert.equal(fundRes.ok, true);

  const expectedTotal = initialEscrow + labTopUp;
  const bounty = await callRead(vm, poolAddress, "getBounty", [bountyId]);
  assert.equal(bounty.escrowWei, expectedTotal);
  assert.equal(
    await callRead(vm, poolAddress, "totalEscrowedWei"),
    expectedTotal
  );
  assert.equal(await getBalance(vm, poolAddress), expectedTotal);
  assert.deepEqual(await callRead(vm, poolAddress, "getEscrowStats"), [
    expectedTotal,
    expectedTotal,
    0n,
    0n,
  ]);

  assert.equal(fundRes.logs.length, 1);
  assert.equal(fundRes.logs[0].eventName, "BountyFunded");
  assert.equal(fundRes.logs[0].args.bountyId, bountyId);
  assert.equal(
    getAddress(fundRes.logs[0].args.funder),
    roboticsLab.checksumAddress
  );
  assert.equal(fundRes.logs[0].args.amountWei, labTopUp);
  assert.equal(fundRes.logs[0].args.totalBountyEscrowWei, expectedTotal);
});

test("6. fundBounty reverts with BountyNotFound on unregistered bounty and ZeroAmount when msg.value == 0", async () => {
  const { vm, common, poolAddress, operator, roboticsLab } =
    await deployFreshPool();

  const missingId = keccak256(toBytes("missing_bounty"));
  const missingRes = await callWrite(
    vm,
    common,
    roboticsLab,
    poolAddress,
    "fundBounty",
    [missingId],
    parseEther("0.001")
  );
  assertRevert(missingRes, "BountyNotFound");

  const activeId = keccak256(toBytes("active_bounty"));
  const regRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "registerBountyCommitment",
    [activeId, keccak256(toBytes("active_commitment")), 55n, 60]
  );
  assert.equal(regRes.ok, true);

  const zeroAmtRes = await callWrite(
    vm,
    common,
    roboticsLab,
    poolAddress,
    "fundBounty",
    [activeId],
    0n
  );
  assertRevert(zeroAmtRes, "ZeroAmount");
});

test("7. Direct receive() native transfer funds contract escrow and emits PoolFunded (and rejects 0 value)", async () => {
  const { vm, common, poolAddress, roboticsLab } = await deployFreshPool();

  const zeroTransfer = await sendRawTx(
    vm,
    common,
    roboticsLab,
    poolAddress,
    null,
    0n
  );
  assertRevert(zeroTransfer, "ZeroAmount");

  const depositWei = parseEther("0.005");
  const transferRes = await sendRawTx(
    vm,
    common,
    roboticsLab,
    poolAddress,
    null,
    depositWei
  );
  assert.equal(transferRes.ok, true);

  assert.equal(await getBalance(vm, poolAddress), depositWei);
  assert.equal(await callRead(vm, poolAddress, "totalEscrowedWei"), depositWei);
  assert.deepEqual(await callRead(vm, poolAddress, "getEscrowStats"), [
    depositWei,
    depositWei,
    0n,
    0n,
  ]);

  assert.equal(transferRes.logs.length, 1);
  assert.equal(transferRes.logs[0].eventName, "PoolFunded");
  assert.equal(
    getAddress(transferRes.logs[0].args.funder),
    roboticsLab.checksumAddress
  );
  assert.equal(transferRes.logs[0].args.amountWei, depositWei);
});

test("8. settleShieldedBatch marks nullifier used, stores SettlementRecord with relayer == operator, updates counters, and emits ShieldedPayoutSettled", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  const poolCommitment = keccak256(toBytes("pool_commitment_batch_1"));
  const nullifierHash = keccak256(toBytes("nullifier_batch_1"));
  const contentRoot = keccak256(toBytes("content_root_batch_1"));
  const clipCount = 4;

  assert.equal(
    await callRead(vm, poolAddress, "isNullifierUsed", [nullifierHash]),
    false
  );

  const settleRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [poolCommitment, nullifierHash, contentRoot, clipCount]
  );
  assert.equal(settleRes.ok, true);

  assert.equal(
    await callRead(vm, poolAddress, "isNullifierUsed", [nullifierHash]),
    true
  );

  const record = await callRead(vm, poolAddress, "getSettlement", [
    nullifierHash,
  ]);
  assert.equal(record.poolCommitment, poolCommitment);
  assert.equal(record.nullifierHash, nullifierHash);
  assert.equal(record.contentRoot, contentRoot);
  assert.equal(record.clipCount, clipCount);
  assert.equal(getAddress(record.relayer), operator.checksumAddress);

  assert.equal(await callRead(vm, poolAddress, "totalSettlements"), 1n);
  assert.equal(await callRead(vm, poolAddress, "totalSettledClips"), 4n);
  assert.deepEqual(await callRead(vm, poolAddress, "getPoolStats"), [
    0n,
    1n,
    4n,
  ]);

  assert.equal(settleRes.logs.length, 1);
  assert.equal(settleRes.logs[0].eventName, "ShieldedPayoutSettled");
  assert.equal(settleRes.logs[0].args.nullifierHash, nullifierHash);
  assert.equal(settleRes.logs[0].args.poolCommitment, poolCommitment);
  assert.equal(settleRes.logs[0].args.contentRoot, contentRoot);
  assert.equal(settleRes.logs[0].args.clipCount, clipCount);
  assert.equal(
    getAddress(settleRes.logs[0].args.relayer),
    operator.checksumAddress
  );
});

test("9. Access Control: non-operator calling settleShieldedBatch reverts with Unauthorized", async () => {
  const { vm, common, poolAddress, stranger } = await deployFreshPool();

  const poolCommitment = keccak256(toBytes("pool_unauth"));
  const nullifierHash = keccak256(toBytes("nullifier_unauth"));
  const contentRoot = keccak256(toBytes("root_unauth"));

  const res = await callWrite(
    vm,
    common,
    stranger,
    poolAddress,
    "settleShieldedBatch",
    [poolCommitment, nullifierHash, contentRoot, 2]
  );
  assertRevert(res, "Unauthorized");

  assert.equal(
    await callRead(vm, poolAddress, "isNullifierUsed", [nullifierHash]),
    false
  );
  assert.equal(await callRead(vm, poolAddress, "totalSettlements"), 0n);
});

test("10. Replay Protection: calling settleShieldedBatch twice with the same nullifierHash reverts with NullifierAlreadyUsed", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  const poolCommitment = keccak256(toBytes("pool_replay"));
  const nullifierHash = keccak256(toBytes("nullifier_replay"));
  const contentRoot = keccak256(toBytes("root_replay"));

  const first = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [poolCommitment, nullifierHash, contentRoot, 3]
  );
  assert.equal(first.ok, true);

  const replay = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [keccak256(toBytes("pool_replay_2")), nullifierHash, contentRoot, 1]
  );
  assertRevert(replay, "NullifierAlreadyUsed");

  assert.equal(await callRead(vm, poolAddress, "totalSettlements"), 1n);
  assert.equal(await callRead(vm, poolAddress, "totalSettledClips"), 3n);
});

test("11. Input Validation: settleShieldedBatch reverts on ZeroCommitment, ZeroNullifier, and InvalidClipCount", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  const validCommitment = keccak256(toBytes("valid_commitment"));
  const validNullifier = keccak256(toBytes("valid_nullifier"));
  const validRoot = keccak256(toBytes("valid_root"));

  const zeroCommitRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [zeroHash, validNullifier, validRoot, 2]
  );
  assertRevert(zeroCommitRes, "ZeroCommitment");

  const zeroNullRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [validCommitment, zeroHash, validRoot, 2]
  );
  assertRevert(zeroNullRes, "ZeroNullifier");

  const zeroClipsRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "settleShieldedBatch",
    [validCommitment, validNullifier, validRoot, 0]
  );
  assertRevert(zeroClipsRes, "InvalidClipCount");

  assert.deepEqual(await callRead(vm, poolAddress, "getPoolStats"), [
    0n,
    0n,
    0n,
  ]);
});

test("12. Real Native Escrow Payout (unshieldPayout) transfers exact 0.0015 ETH, burns withdrawal nullifier, updates escrow stats, and emits ShieldedPayoutUnshielded", async () => {
  const { vm, common, poolAddress, operator, roboticsLab, freshRecipient } =
    await deployFreshPool();

  const initialEscrow = parseEther("0.005");
  const payoutWei = parseEther("0.0015");
  const withdrawalNullifier = keccak256(toBytes("withdrawal_nullifier_01"));

  const depositRes = await sendRawTx(
    vm,
    common,
    roboticsLab,
    poolAddress,
    null,
    initialEscrow
  );
  assert.equal(depositRes.ok, true);

  const recipientBalanceBefore = await getBalance(vm, freshRecipient.address);
  const contractBalanceBefore = await getBalance(vm, poolAddress);
  assert.equal(recipientBalanceBefore, 0n);
  assert.equal(contractBalanceBefore, initialEscrow);
  assert.equal(
    await callRead(vm, poolAddress, "isWithdrawalNullifierUsed", [
      withdrawalNullifier,
    ]),
    false
  );

  const unshieldRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [withdrawalNullifier, freshRecipient.checksumAddress, payoutWei]
  );
  assert.equal(unshieldRes.ok, true);

  const recipientBalanceAfter = await getBalance(vm, freshRecipient.address);
  const contractBalanceAfter = await getBalance(vm, poolAddress);

  assert.equal(recipientBalanceAfter - recipientBalanceBefore, payoutWei);
  assert.equal(contractBalanceBefore - contractBalanceAfter, payoutWei);
  assert.equal(contractBalanceAfter, initialEscrow - payoutWei);

  assert.equal(
    await callRead(vm, poolAddress, "isWithdrawalNullifierUsed", [
      withdrawalNullifier,
    ]),
    true
  );

  const escrowStats = await callRead(vm, poolAddress, "getEscrowStats");
  assert.deepEqual(escrowStats, [
    initialEscrow - payoutWei,
    initialEscrow,
    payoutWei,
    1n,
  ]);

  assert.equal(unshieldRes.logs.length, 1);
  assert.equal(unshieldRes.logs[0].eventName, "ShieldedPayoutUnshielded");
  assert.equal(
    unshieldRes.logs[0].args.withdrawalNullifier,
    withdrawalNullifier
  );
  assert.equal(
    getAddress(unshieldRes.logs[0].args.recipient),
    freshRecipient.checksumAddress
  );
  assert.equal(unshieldRes.logs[0].args.amountWei, payoutWei);
  assert.equal(
    getAddress(unshieldRes.logs[0].args.relayer),
    operator.checksumAddress
  );
});

test("13. Access Control: non-operator calling unshieldPayout reverts with Unauthorized", async () => {
  const { vm, common, poolAddress, roboticsLab, stranger, freshRecipient } =
    await deployFreshPool();

  const initialEscrow = parseEther("0.005");
  await sendRawTx(vm, common, roboticsLab, poolAddress, null, initialEscrow);

  const withdrawalNullifier = keccak256(toBytes("withdrawal_unauth"));
  const res = await callWrite(
    vm,
    common,
    stranger,
    poolAddress,
    "unshieldPayout",
    [withdrawalNullifier, freshRecipient.checksumAddress, parseEther("0.001")]
  );
  assertRevert(res, "Unauthorized");

  assert.equal(await getBalance(vm, freshRecipient.address), 0n);
  assert.equal(await getBalance(vm, poolAddress), initialEscrow);
  assert.equal(
    await callRead(vm, poolAddress, "isWithdrawalNullifierUsed", [
      withdrawalNullifier,
    ]),
    false
  );
});

test("14. Withdrawal Replay Protection: reusing the same withdrawalNullifier reverts with WithdrawalNullifierAlreadyUsed", async () => {
  const { vm, common, poolAddress, operator, roboticsLab, freshRecipient } =
    await deployFreshPool();

  await sendRawTx(
    vm,
    common,
    roboticsLab,
    poolAddress,
    null,
    parseEther("0.01")
  );

  const withdrawalNullifier = keccak256(toBytes("withdrawal_replay_01"));
  const payoutWei = parseEther("0.0015");

  const first = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [withdrawalNullifier, freshRecipient.checksumAddress, payoutWei]
  );
  assert.equal(first.ok, true);

  const second = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [withdrawalNullifier, freshRecipient.checksumAddress, payoutWei]
  );
  assertRevert(second, "WithdrawalNullifierAlreadyUsed");

  assert.equal(await getBalance(vm, freshRecipient.address), payoutWei);
  const escrowStats = await callRead(vm, poolAddress, "getEscrowStats");
  assert.equal(escrowStats[2], payoutWei);
  assert.equal(escrowStats[3], 1n);
});

test("15. Escrow Solvency & Input Validation: unshieldPayout enforces InsufficientEscrow, ZeroNullifier, InvalidRecipient, and ZeroAmount", async () => {
  const { vm, common, poolAddress, operator, roboticsLab, freshRecipient } =
    await deployFreshPool();

  const deposited = parseEther("0.002");
  await sendRawTx(vm, common, roboticsLab, poolAddress, null, deposited);

  const validNullifier = keccak256(toBytes("withdrawal_validation_01"));

  const overdrawRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [validNullifier, freshRecipient.checksumAddress, parseEther("0.0021")]
  );
  assertRevert(overdrawRes, "InsufficientEscrow");

  const zeroNullRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [zeroHash, freshRecipient.checksumAddress, parseEther("0.001")]
  );
  assertRevert(zeroNullRes, "ZeroNullifier");

  const zeroRecipientRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [validNullifier, zeroAddress, parseEther("0.001")]
  );
  assertRevert(zeroRecipientRes, "InvalidRecipient");

  const zeroAmountRes = await callWrite(
    vm,
    common,
    operator,
    poolAddress,
    "unshieldPayout",
    [validNullifier, freshRecipient.checksumAddress, 0n]
  );
  assertRevert(zeroAmountRes, "ZeroAmount");

  assert.equal(await getBalance(vm, poolAddress), deposited);
  assert.equal(await getBalance(vm, freshRecipient.address), 0n);
});

test("16. getRecentBountyIds and getRecentSettlementNullifiers return newest-first order and respect limit", async () => {
  const { vm, common, poolAddress, operator } = await deployFreshPool();

  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentBountyIds", [5n]),
    []
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentSettlementNullifiers", [5n]),
    []
  );

  const b1 = keccak256(toBytes("bounty_1"));
  const b2 = keccak256(toBytes("bounty_2"));
  const b3 = keccak256(toBytes("bounty_3"));

  for (const [idx, bid] of [b1, b2, b3].entries()) {
    const res = await callWrite(
      vm,
      common,
      operator,
      poolAddress,
      "registerBountyCommitment",
      [bid, keccak256(toBytes(`commit_${idx}`)), 50n, 60]
    );
    assert.equal(res.ok, true);
  }

  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentBountyIds", [10n]),
    [b3, b2, b1]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentBountyIds", [2n]),
    [b3, b2]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentBountyIds", [1n]),
    [b3]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentBountyIds", [0n]),
    []
  );

  const n1 = keccak256(toBytes("nullifier_1"));
  const n2 = keccak256(toBytes("nullifier_2"));
  const n3 = keccak256(toBytes("nullifier_3"));

  for (const [idx, nullifier] of [n1, n2, n3].entries()) {
    const res = await callWrite(
      vm,
      common,
      operator,
      poolAddress,
      "settleShieldedBatch",
      [
        keccak256(toBytes(`pool_${idx}`)),
        nullifier,
        keccak256(toBytes(`root_${idx}`)),
        idx + 1,
      ]
    );
    assert.equal(res.ok, true);
  }

  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentSettlementNullifiers", [10n]),
    [n3, n2, n1]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentSettlementNullifiers", [2n]),
    [n3, n2]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentSettlementNullifiers", [1n]),
    [n3]
  );
  assert.deepEqual(
    await callRead(vm, poolAddress, "getRecentSettlementNullifiers", [0n]),
    []
  );
});
