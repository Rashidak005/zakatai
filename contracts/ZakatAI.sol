// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// OpenZeppelin v5 contracts for access control (Ownable) and security (ReentrancyGuard)
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title ZakatAI
 * @notice Transparent Zakat & Sadaqah donation platform on Avalanche Fuji Testnet.
 *         Donors send native AVAX to verified causes in Pakistan, and every donation
 *         and beneficiary payout (with a proof hash) is permanently recorded on-chain.
 */
contract ZakatAI is Ownable, ReentrancyGuard {
    // -------------------------------------------------------------------------
    // Data Structures
    // -------------------------------------------------------------------------

    // Represents one verified charity cause in Pakistan
    struct Cause {
        uint256 id;              // Unique ID (matches its index in the causes array)
        string name;             // Name of the cause (e.g., "Edhi Orphan Care")
        string category;         // Category (e.g., "education", "medical", "food", "orphan")
        address payable beneficiary; // Wallet address that receives payouts for this cause
        uint256 totalReceived;   // Total AVAX (in wei) donated to this cause
        uint256 totalDisbursed;  // Total AVAX (in wei) already paid out to the beneficiary
        bool active;             // Whether this cause can currently accept donations
    }

    // -------------------------------------------------------------------------
    // State Variables
    // -------------------------------------------------------------------------

    // List of all registered causes
    Cause[] private causes;

    // Running total of all AVAX (in wei) donated across all causes
    uint256 private totalDonated;

    // Total number of individual donations made
    uint256 private donationCount;

    // -------------------------------------------------------------------------
    // Events (Public On-Chain Activity Feed)
    // -------------------------------------------------------------------------

    // Emitted whenever a new cause is added by the owner
    event CauseAdded(
        uint256 indexed causeId,
        string name,
        string category,
        address indexed beneficiary
    );

    // Emitted whenever a cause is enabled or disabled by the owner
    event CauseStatusUpdated(uint256 indexed causeId, bool active);

    // Emitted whenever a donor sends AVAX to a cause
    event Donated(
        address indexed donor,
        uint256 indexed causeId,
        uint256 amount,
        uint256 timestamp
    );

    // Emitted whenever the owner sends funds to a cause's beneficiary with proof
    event Disbursed(
        uint256 indexed causeId,
        address indexed beneficiary,
        uint256 amount,
        string proofHash,
        uint256 timestamp
    );

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    /**
     * @notice Sets the contract deployer as the initial owner (admin).
     *         OpenZeppelin v5 requires passing the initial owner to Ownable().
     */
    constructor() Ownable(msg.sender) {}

    // -------------------------------------------------------------------------
    // Owner (Admin) Functions
    // -------------------------------------------------------------------------

    /**
     * @notice Adds a new verified cause that donors can support.
     *         Only the contract owner can call this function.
     * @param name Human-readable name of the charity cause
     * @param category Category such as "education", "medical", "food", or "orphan"
     * @param beneficiary Wallet address that will receive disbursed funds
     * @return causeId The numeric ID assigned to the new cause
     */
    function addCause(
        string calldata name,
        string calldata category,
        address payable beneficiary
    ) external onlyOwner returns (uint256 causeId) {
        require(bytes(name).length > 0, "Cause name cannot be empty");
        require(bytes(category).length > 0, "Category cannot be empty");
        require(beneficiary != address(0), "Invalid beneficiary address");

        causeId = causes.length;

        causes.push(
            Cause({
                id: causeId,
                name: name,
                category: category,
                beneficiary: beneficiary,
                totalReceived: 0,
                totalDisbursed: 0,
                active: true
            })
        );

        emit CauseAdded(causeId, name, category, beneficiary);
    }

    /**
     * @notice Enables or pauses a cause from receiving new donations.
     *         Only the contract owner can call this function.
     * @param causeId ID of the cause to update
     * @param active True to allow donations, false to pause them
     */
    function setCauseActive(uint256 causeId, bool active) external onlyOwner {
        require(causeId < causes.length, "Cause does not exist");
        causes[causeId].active = active;
        emit CauseStatusUpdated(causeId, active);
    }

    /**
     * @notice Sends donated funds from the contract to a cause's beneficiary wallet,
     *         recording a proof hash (e.g., IPFS/SHA-256 hash of a receipt or report).
     *         Only the contract owner can call this function.
     *         Follows Checks-Effects-Interactions and uses ReentrancyGuard.
     * @param causeId ID of the cause whose funds are being disbursed
     * @param amount Amount in wei to send to the beneficiary
     * @param proofHash Reference hash of the payout receipt or impact report
     */
    function disburse(
        uint256 causeId,
        uint256 amount,
        string calldata proofHash
    ) external onlyOwner nonReentrant {
        // 1. CHECKS: Validate inputs and ensure the cause has enough unspent funds
        require(causeId < causes.length, "Cause does not exist");
        require(amount > 0, "Disbursement amount must be greater than zero");
        require(bytes(proofHash).length > 0, "Proof hash is required");

        Cause storage cause = causes[causeId];
        uint256 availableBalance = cause.totalReceived - cause.totalDisbursed;
        require(amount <= availableBalance, "Insufficient cause balance");

        // 2. EFFECTS: Update contract state BEFORE sending AVAX out
        cause.totalDisbursed += amount;

        emit Disbursed(
            causeId,
            cause.beneficiary,
            amount,
            proofHash,
            block.timestamp
        );

        // 3. INTERACTIONS: Transfer AVAX to the beneficiary wallet
        (bool success, ) = cause.beneficiary.call{value: amount}("");
        require(success, "Transfer to beneficiary failed");
    }

    // -------------------------------------------------------------------------
    // Public Donation Function
    // -------------------------------------------------------------------------

    /**
     * @notice Lets any donor send native test AVAX to a verified, active cause.
     * @param causeId ID of the cause to donate to
     */
    function donate(uint256 causeId) external payable nonReentrant {
        // Reject zero-value donations and invalid or inactive causes
        require(msg.value > 0, "Donation must be greater than zero");
        require(causeId < causes.length, "Cause does not exist");

        Cause storage cause = causes[causeId];
        require(cause.active, "Cause is not active");

        // Update cause and global donation totals
        cause.totalReceived += msg.value;
        totalDonated += msg.value;
        donationCount += 1;

        // Record the donation publicly on-chain
        emit Donated(msg.sender, causeId, msg.value, block.timestamp);
    }

    // -------------------------------------------------------------------------
    // Read-Only View Functions (Free to call, no gas needed)
    // -------------------------------------------------------------------------

    /**
     * @notice Returns all details for a single cause.
     * @param causeId ID of the cause to look up
     */
    function getCause(uint256 causeId) external view returns (Cause memory) {
        require(causeId < causes.length, "Cause does not exist");
        return causes[causeId];
    }

    /**
     * @notice Returns the full list of all causes registered on the platform.
     */
    function getAllCauses() external view returns (Cause[] memory) {
        return causes;
    }

    /**
     * @notice Returns the remaining undisbursed balance (in wei) for a cause.
     * @param causeId ID of the cause to check
     */
    function getCauseBalance(uint256 causeId) external view returns (uint256) {
        require(causeId < causes.length, "Cause does not exist");
        Cause storage cause = causes[causeId];
        return cause.totalReceived - cause.totalDisbursed;
    }

    /**
     * @notice Returns the total amount of AVAX (in wei) donated across all causes.
     */
    function getTotalDonated() external view returns (uint256) {
        return totalDonated;
    }

    /**
     * @notice Returns the total number of donations made on the platform.
     */
    function getDonationCount() external view returns (uint256) {
        return donationCount;
    }
}
