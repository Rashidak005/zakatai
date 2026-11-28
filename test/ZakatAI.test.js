const { expect } = require("chai");
const { ethers } = require("hardhat");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");

describe("ZakatAI Smart Contract", function () {
  let zakatAI;
  let owner;
  let donor1;
  let donor2;
  let beneficiary1;
  let beneficiary2;

  // Deploy a fresh ZakatAI contract before each test so tests stay isolated
  beforeEach(async function () {
    [owner, donor1, donor2, beneficiary1, beneficiary2] =
      await ethers.getSigners();

    const ZakatAI = await ethers.getContractFactory("ZakatAI");
    zakatAI = await ZakatAI.deploy();
    await zakatAI.waitForDeployment();
  });

  // ---------------------------------------------------------------------------
  // Cause Management (Owner Only)
  // ---------------------------------------------------------------------------
  describe("Adding Causes", function () {
    it("allows the owner to add a verified cause", async function () {
      await expect(
        zakatAI.addCause("Edhi Orphan Care", "orphan", beneficiary1.address)
      )
        .to.emit(zakatAI, "CauseAdded")
        .withArgs(0, "Edhi Orphan Care", "orphan", beneficiary1.address);

      const cause = await zakatAI.getCause(0);
      expect(cause.id).to.equal(0);
      expect(cause.name).to.equal("Edhi Orphan Care");
      expect(cause.category).to.equal("orphan");
      expect(cause.beneficiary).to.equal(beneficiary1.address);
      expect(cause.totalReceived).to.equal(0);
      expect(cause.totalDisbursed).to.equal(0);
      expect(cause.active).to.equal(true);

      const allCauses = await zakatAI.getAllCauses();
      expect(allCauses.length).to.equal(1);
    });

    it("rejects non-owners trying to add a cause", async function () {
      await expect(
        zakatAI
          .connect(donor1)
          .addCause("Unauthorized Cause", "food", beneficiary1.address)
      )
        .to.be.revertedWithCustomError(zakatAI, "OwnableUnauthorizedAccount")
        .withArgs(donor1.address);
    });

    it("rejects invalid inputs when adding a cause", async function () {
      await expect(
        zakatAI.addCause("", "food", beneficiary1.address)
      ).to.be.revertedWith("Cause name cannot be empty");

      await expect(
        zakatAI.addCause("Saylani Food", "", beneficiary1.address)
      ).to.be.revertedWith("Category cannot be empty");

      await expect(
        zakatAI.addCause("Saylani Food", "food", ethers.ZeroAddress)
      ).to.be.revertedWith("Invalid beneficiary address");
    });
  });

  // ---------------------------------------------------------------------------
  // Donations
  // ---------------------------------------------------------------------------
  describe("Donating", function () {
    beforeEach(async function () {
      await zakatAI.addCause("TCF School Fund", "education", beneficiary1.address);
    });

    it("accepts AVAX donations, updates totals, and emits Donated event", async function () {
      const amount1 = ethers.parseEther("1.5");
      const amount2 = ethers.parseEther("0.5");

      // First donation from donor1
      await expect(zakatAI.connect(donor1).donate(0, { value: amount1 }))
        .to.emit(zakatAI, "Donated")
        .withArgs(donor1.address, 0, amount1, anyValue);

      // Second donation from donor2
      await expect(zakatAI.connect(donor2).donate(0, { value: amount2 }))
        .to.emit(zakatAI, "Donated")
        .withArgs(donor2.address, 0, amount2, anyValue);

      const cause = await zakatAI.getCause(0);
      expect(cause.totalReceived).to.equal(ethers.parseEther("2.0"));
      expect(await zakatAI.getCauseBalance(0)).to.equal(ethers.parseEther("2.0"));
      expect(await zakatAI.getTotalDonated()).to.equal(ethers.parseEther("2.0"));
      expect(await zakatAI.getDonationCount()).to.equal(2);
    });

    it("rejects zero-value donations", async function () {
      await expect(
        zakatAI.connect(donor1).donate(0, { value: 0 })
      ).to.be.revertedWith("Donation must be greater than zero");
    });

    it("rejects donations to non-existent causes", async function () {
      await expect(
        zakatAI.connect(donor1).donate(99, { value: ethers.parseEther("1.0") })
      ).to.be.revertedWith("Cause does not exist");
    });

    it("rejects donations to inactive causes", async function () {
      await zakatAI.setCauseActive(0, false);

      await expect(
        zakatAI.connect(donor1).donate(0, { value: ethers.parseEther("1.0") })
      ).to.be.revertedWith("Cause is not active");
    });
  });

  // ---------------------------------------------------------------------------
  // Disbursements (Owner Only)
  // ---------------------------------------------------------------------------
  describe("Disbursing Funds", function () {
    beforeEach(async function () {
      await zakatAI.addCause("Indus Hospital", "medical", beneficiary1.address);
      await zakatAI.addCause("Akhuwat Food Drive", "food", beneficiary2.address);

      // Donate 2 AVAX to Cause 0 and 3 AVAX to Cause 1
      await zakatAI
        .connect(donor1)
        .donate(0, { value: ethers.parseEther("2.0") });
      await zakatAI
        .connect(donor2)
        .donate(1, { value: ethers.parseEther("3.0") });
    });

    it("allows the owner to disburse funds to the beneficiary with a proof hash", async function () {
      const disburseAmount = ethers.parseEther("1.25");
      const proofHash = "ipfs://QmReceiptProofExample123456";

      await expect(
        zakatAI.disburse(0, disburseAmount, proofHash)
      ).to.changeEtherBalances(
        [zakatAI, beneficiary1],
        [-disburseAmount, disburseAmount]
      );

      const cause = await zakatAI.getCause(0);
      expect(cause.totalDisbursed).to.equal(disburseAmount);
      expect(await zakatAI.getCauseBalance(0)).to.equal(
        ethers.parseEther("0.75")
      );
    });

    it("emits Disbursed event with the proof hash", async function () {
      const disburseAmount = ethers.parseEther("1.0");
      const proofHash = "sha256:abc123receipt";

      await expect(zakatAI.disburse(0, disburseAmount, proofHash))
        .to.emit(zakatAI, "Disbursed")
        .withArgs(0, beneficiary1.address, disburseAmount, proofHash, anyValue);
    });

    it("rejects over-disbursement beyond a cause's own balance", async function () {
      // Cause 0 has 2 AVAX, even though the contract holds 5 AVAX total.
      // Trying to disburse 2.1 AVAX from Cause 0 must fail!
      await expect(
        zakatAI.disburse(0, ethers.parseEther("2.1"), "ipfs://proof")
      ).to.be.revertedWith("Insufficient cause balance");

      // Disbursing 1.5 AVAX succeeds, leaving 0.5 AVAX
      await zakatAI.disburse(0, ethers.parseEther("1.5"), "ipfs://proof-1");

      // Trying to disburse another 0.6 AVAX must fail
      await expect(
        zakatAI.disburse(0, ethers.parseEther("0.6"), "ipfs://proof-2")
      ).to.be.revertedWith("Insufficient cause balance");
    });

    it("rejects non-owner disbursement attempts", async function () {
      await expect(
        zakatAI
          .connect(donor1)
          .disburse(0, ethers.parseEther("1.0"), "ipfs://proof")
      )
        .to.be.revertedWithCustomError(zakatAI, "OwnableUnauthorizedAccount")
        .withArgs(donor1.address);
    });

    it("rejects disbursement with zero amount or empty proof hash", async function () {
      await expect(
        zakatAI.disburse(0, 0, "ipfs://proof")
      ).to.be.revertedWith("Disbursement amount must be greater than zero");

      await expect(
        zakatAI.disburse(0, ethers.parseEther("0.5"), "")
      ).to.be.revertedWith("Proof hash is required");
    });
  });
});
