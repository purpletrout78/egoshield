// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * @title EgoShieldPool
 * @notice Minimal on-chain commitment & nullifier registry for EgoShield's
 *         privacy-first POV robotics data marketplace on BNB Smart Chain.
 *         Stores only cryptographic commitments and nullifiers—never contributor
 *         identities, home footage metadata, or lab identities.
 */
contract EgoShieldPool {
    error ZeroCommitment();
    error ZeroNullifier();
    error InvalidClipCount();
    error BountyAlreadyExists();
    error NullifierAlreadyUsed();

    struct BountyRecord {
        bytes32 commitment;
        uint64 ratePerMinCents;
        uint32 targetMinutes;
        uint64 createdAt;
        bool active;
    }

    struct SettlementRecord {
        bytes32 poolCommitment;
        bytes32 nullifierHash;
        bytes32 contentRoot;
        uint16 clipCount;
        uint64 settledAt;
        address submitter;
    }

    address public immutable operator;
    uint256 public totalBounties;
    uint256 public totalSettlements;
    uint256 public totalSettledClips;

    mapping(bytes32 => bool) public usedNullifiers;
    mapping(bytes32 => BountyRecord) public bounties;
    mapping(bytes32 => SettlementRecord) public settlements;

    bytes32[] private bountyIds;
    bytes32[] private settlementNullifiers;

    event ConfidentialBountyRegistered(
        bytes32 indexed bountyId,
        bytes32 indexed commitment,
        uint64 ratePerMinCents,
        uint32 targetMinutes,
        uint64 createdAt
    );

    event ShieldedPayoutSettled(
        bytes32 indexed nullifierHash,
        bytes32 indexed poolCommitment,
        bytes32 contentRoot,
        uint16 clipCount,
        address indexed submitter,
        uint64 settledAt
    );

    constructor() {
        operator = msg.sender;
    }

    /**
     * @notice Commits a confidential robotics lab POV bounty on-chain.
     */
    function registerBountyCommitment(
        bytes32 bountyId,
        bytes32 commitment,
        uint64 ratePerMinCents,
        uint32 targetMinutes
    ) external {
        if (bountyId == bytes32(0) || commitment == bytes32(0)) {
            revert ZeroCommitment();
        }
        if (bounties[bountyId].active) {
            revert BountyAlreadyExists();
        }

        uint64 ts = uint64(block.timestamp);
        bounties[bountyId] = BountyRecord({
            commitment: commitment,
            ratePerMinCents: ratePerMinCents,
            targetMinutes: targetMinutes,
            createdAt: ts,
            active: true
        });
        bountyIds.push(bountyId);
        unchecked {
            totalBounties += 1;
        }

        emit ConfidentialBountyRegistered(
            bountyId,
            commitment,
            ratePerMinCents,
            targetMinutes,
            ts
        );
    }

    /**
     * @notice Records a shielded AnomaPay batch settlement on-chain and burns
     *         its nullifier hash to prevent double-claiming.
     */
    function settleShieldedBatch(
        bytes32 poolCommitment,
        bytes32 nullifierHash,
        bytes32 contentRoot,
        uint16 clipCount
    ) external {
        if (poolCommitment == bytes32(0)) {
            revert ZeroCommitment();
        }
        if (nullifierHash == bytes32(0)) {
            revert ZeroNullifier();
        }
        if (clipCount == 0) {
            revert InvalidClipCount();
        }
        if (usedNullifiers[nullifierHash]) {
            revert NullifierAlreadyUsed();
        }

        usedNullifiers[nullifierHash] = true;
        uint64 ts = uint64(block.timestamp);

        settlements[nullifierHash] = SettlementRecord({
            poolCommitment: poolCommitment,
            nullifierHash: nullifierHash,
            contentRoot: contentRoot,
            clipCount: clipCount,
            settledAt: ts,
            submitter: msg.sender
        });
        settlementNullifiers.push(nullifierHash);

        unchecked {
            totalSettlements += 1;
            totalSettledClips += clipCount;
        }

        emit ShieldedPayoutSettled(
            nullifierHash,
            poolCommitment,
            contentRoot,
            clipCount,
            msg.sender,
            ts
        );
    }

    function isNullifierUsed(bytes32 nullifierHash) external view returns (bool) {
        return usedNullifiers[nullifierHash];
    }

    function getPoolStats()
        external
        view
        returns (
            uint256 bountiesCount,
            uint256 settlementsCount,
            uint256 clipsCount
        )
    {
        return (totalBounties, totalSettlements, totalSettledClips);
    }

    function getSettlement(
        bytes32 nullifierHash
    ) external view returns (SettlementRecord memory) {
        return settlements[nullifierHash];
    }

    function getRecentSettlementNullifiers(
        uint256 limit
    ) external view returns (bytes32[] memory) {
        uint256 len = settlementNullifiers.length;
        if (len == 0 || limit == 0) {
            return new bytes32[](0);
        }
        uint256 count = limit < len ? limit : len;
        bytes32[] memory out = new bytes32[](count);
        for (uint256 i = 0; i < count; i++) {
            out[i] = settlementNullifiers[len - 1 - i];
        }
        return out;
    }

    function getRecentBountyIds(
        uint256 limit
    ) external view returns (bytes32[] memory) {
        uint256 len = bountyIds.length;
        if (len == 0 || limit == 0) {
            return new bytes32[](0);
        }
        uint256 count = limit < len ? limit : len;
        bytes32[] memory out = new bytes32[](count);
        for (uint256 i = 0; i < count; i++) {
            out[i] = bountyIds[len - 1 - i];
        }
        return out;
    }
}
