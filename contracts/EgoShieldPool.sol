// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * @title EgoShieldPool
 * @notice On-chain commitment, nullifier, and native BNB escrow custody contract
 *         for EgoShield's privacy-first POV robotics data marketplace on BNB Smart Chain.
 *         Stores only cryptographic commitments, replay-resistant nullifiers, and
 *         escrow accounting — never contributor identities, home footage metadata,
 *         or robotics lab identities.
 */
contract EgoShieldPool {
    error ZeroCommitment();
    error ZeroNullifier();
    error InvalidClipCount();
    error BountyAlreadyExists();
    error BountyNotFound();
    error NullifierAlreadyUsed();
    error WithdrawalNullifierAlreadyUsed();
    error InsufficientEscrow();
    error InvalidRecipient();
    error ZeroAmount();
    error TransferFailed();
    error Unauthorized();
    error ReentrancyBlocked();

    struct BountyRecord {
        bytes32 commitment;
        uint64 ratePerMinCents;
        uint32 targetMinutes;
        uint256 escrowWei;
        uint256 disbursedWei;
        uint64 createdAt;
        bool active;
    }

    /**
     * @dev Privacy invariant: `relayer` is ALWAYS the gasless protocol operator
     *      that broadcasts the settlement transaction — NEVER a contributor's
     *      identity, wallet address, or personal metadata.
     */
    struct SettlementRecord {
        bytes32 poolCommitment;
        bytes32 nullifierHash;
        bytes32 contentRoot;
        uint16 clipCount;
        uint64 settledAt;
        address relayer;
    }

    address public immutable operator;
    uint256 private _lockStatus = 1;

    uint256 public totalBounties;
    uint256 public totalSettlements;
    uint256 public totalSettledClips;
    uint256 public totalEscrowedWei;
    uint256 public totalReleasedWei;
    uint256 public totalWithdrawals;

    mapping(bytes32 => bool) public usedNullifiers;
    mapping(bytes32 => bool) public usedWithdrawalNullifiers;
    mapping(bytes32 => BountyRecord) public bounties;
    mapping(bytes32 => SettlementRecord) public settlements;

    bytes32[] private bountyIds;
    bytes32[] private settlementNullifiers;

    event PoolFunded(
        address indexed funder,
        uint256 amountWei,
        uint64 fundedAt
    );

    event ConfidentialBountyRegistered(
        bytes32 indexed bountyId,
        bytes32 indexed commitment,
        uint64 ratePerMinCents,
        uint32 targetMinutes,
        uint256 escrowWei,
        uint64 createdAt
    );

    event BountyFunded(
        bytes32 indexed bountyId,
        address indexed funder,
        uint256 amountWei,
        uint256 totalBountyEscrowWei,
        uint64 fundedAt
    );

    /**
     * @dev `relayer` is strictly the gasless protocol operator address,
     *      never the contributor's identity or payout wallet.
     */
    event ShieldedPayoutSettled(
        bytes32 indexed nullifierHash,
        bytes32 indexed poolCommitment,
        bytes32 contentRoot,
        uint16 clipCount,
        address indexed relayer,
        uint64 settledAt
    );

    /**
     * @dev Emitted when native BNB is released directly from EgoShieldPool escrow
     *      custody to a contributor's unshielded recipient address.
     *      `relayer` is the gasless protocol operator that authorized the release.
     */
    event ShieldedPayoutUnshielded(
        bytes32 indexed withdrawalNullifier,
        address indexed recipient,
        uint256 amountWei,
        address indexed relayer,
        uint64 unshieldedAt
    );

    modifier onlyOperator() {
        if (msg.sender != operator) {
            revert Unauthorized();
        }
        _;
    }

    modifier nonReentrant() {
        if (_lockStatus == 2) {
            revert ReentrancyBlocked();
        }
        _lockStatus = 2;
        _;
        _lockStatus = 1;
    }

    constructor() {
        operator = msg.sender;
    }

    /**
     * @notice Accepts direct native BNB deposits to fund the shared pool escrow.
     */
    receive() external payable {
        if (msg.value == 0) {
            revert ZeroAmount();
        }
        totalEscrowedWei += msg.value;
        emit PoolFunded(msg.sender, msg.value, uint64(block.timestamp));
    }

    /**
     * @notice Commits a confidential robotics lab POV bounty on-chain and optionally
     *         locks an initial native BNB escrow deposit in contract custody.
     */
    function registerBountyCommitment(
        bytes32 bountyId,
        bytes32 commitment,
        uint64 ratePerMinCents,
        uint32 targetMinutes
    ) external payable onlyOperator {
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
            escrowWei: msg.value,
            disbursedWei: 0,
            createdAt: ts,
            active: true
        });
        bountyIds.push(bountyId);
        unchecked {
            totalBounties += 1;
        }
        if (msg.value > 0) {
            totalEscrowedWei += msg.value;
        }

        emit ConfidentialBountyRegistered(
            bountyId,
            commitment,
            ratePerMinCents,
            targetMinutes,
            msg.value,
            ts
        );
    }

    /**
     * @notice Adds native BNB escrow funding to an existing active bounty.
     */
    function fundBounty(bytes32 bountyId) external payable {
        BountyRecord storage bounty = bounties[bountyId];
        if (!bounty.active) {
            revert BountyNotFound();
        }
        if (msg.value == 0) {
            revert ZeroAmount();
        }

        bounty.escrowWei += msg.value;
        totalEscrowedWei += msg.value;

        emit BountyFunded(
            bountyId,
            msg.sender,
            msg.value,
            bounty.escrowWei,
            uint64(block.timestamp)
        );
    }

    /**
     * @notice Records a shielded AnomaPay batch settlement on-chain and burns
     *         its nullifier hash to prevent double-claiming.
     * @dev Only callable by the gasless protocol operator (`relayer`); never
     *      associates a contributor address with the settled clips.
     */
    function settleShieldedBatch(
        bytes32 poolCommitment,
        bytes32 nullifierHash,
        bytes32 contentRoot,
        uint16 clipCount
    ) external onlyOperator {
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
            relayer: msg.sender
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

    /**
     * @notice Releases native BNB directly from EgoShieldPool escrow custody
     *         to a contributor's chosen recipient address while burning a
     *         replay-resistant withdrawal nullifier.
     */
    function unshieldPayout(
        bytes32 withdrawalNullifier,
        address payable recipient,
        uint256 amountWei
    ) external onlyOperator nonReentrant {
        if (withdrawalNullifier == bytes32(0)) {
            revert ZeroNullifier();
        }
        if (recipient == address(0)) {
            revert InvalidRecipient();
        }
        if (amountWei == 0) {
            revert ZeroAmount();
        }
        if (usedWithdrawalNullifiers[withdrawalNullifier]) {
            revert WithdrawalNullifierAlreadyUsed();
        }
        if (address(this).balance < amountWei) {
            revert InsufficientEscrow();
        }

        usedWithdrawalNullifiers[withdrawalNullifier] = true;
        totalReleasedWei += amountWei;
        unchecked {
            totalWithdrawals += 1;
        }

        (bool ok, ) = recipient.call{value: amountWei}("");
        if (!ok) {
            revert TransferFailed();
        }

        emit ShieldedPayoutUnshielded(
            withdrawalNullifier,
            recipient,
            amountWei,
            msg.sender,
            uint64(block.timestamp)
        );
    }

    function isNullifierUsed(bytes32 nullifierHash) external view returns (bool) {
        return usedNullifiers[nullifierHash];
    }

    function isWithdrawalNullifierUsed(
        bytes32 withdrawalNullifier
    ) external view returns (bool) {
        return usedWithdrawalNullifiers[withdrawalNullifier];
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

    function getEscrowStats()
        external
        view
        returns (
            uint256 contractBalanceWei,
            uint256 escrowedWei,
            uint256 releasedWei,
            uint256 withdrawalsCount
        )
    {
        return (
            address(this).balance,
            totalEscrowedWei,
            totalReleasedWei,
            totalWithdrawals
        );
    }

    function getBounty(
        bytes32 bountyId
    ) external view returns (BountyRecord memory) {
        return bounties[bountyId];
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
