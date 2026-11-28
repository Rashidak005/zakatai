const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

/**
 * Deploys the ZakatAI smart contract, adds 5 demo causes for Pakistan
 * using test wallet addresses controlled by the deployer, and saves the
 * contract address, deployment block, and ABI for the frontend.
 */
async function main() {
  const { ethers, artifacts, network } = hre;

  // 1. Get the deployer signer from hardhat.config.js (loaded from .env)
  const signers = await ethers.getSigners();
  if (!signers || signers.length === 0) {
    throw new Error(
      "No deployer account found. Please check that PRIVATE_KEY is set properly in your .env file."
    );
  }

  const deployer = signers[0];
  const balanceWei = await ethers.provider.getBalance(deployer.address);
  const balanceAvax = ethers.formatEther(balanceWei);

  console.log("====================================================");
  console.log("Deploying ZakatAI Smart Contract");
  console.log("Network :", network.name, `(Chain ID: ${network.config.chainId})`);
  console.log("Deployer:", deployer.address);
  console.log("Balance :", balanceAvax, "AVAX");
  console.log("====================================================");

  if (balanceWei === 0n) {
    throw new Error(
      "Deployer wallet has 0 AVAX. Please get free test AVAX from https://core.app/tools/testnet-faucet first."
    );
  }

  // 2. Deploy the ZakatAI contract
  console.log("\n1. Deploying ZakatAI...");
  const ZakatAI = await ethers.getContractFactory("ZakatAI");
  const zakatAI = await ZakatAI.deploy();
  await zakatAI.waitForDeployment();

  const contractAddress = await zakatAI.getAddress();
  const deployTx = zakatAI.deploymentTransaction();
  const deployReceipt = await deployTx.wait();
  const deployBlock = deployReceipt.blockNumber;

  console.log("   ZakatAI deployed to:", contractAddress);
  console.log("   Deployment tx hash :", deployTx.hash);
  console.log("   Deployment block   :", deployBlock);

  // 3. Pre-load 5 sample verified causes for Pakistan.
  //    IMPORTANT: All beneficiary addresses use the deployer's own test wallet
  //    (or optional test addresses from .env), never real charity or real people's addresses.
  const testBeneficiary = deployer.address;

  const sampleCauses = [
    {
      name: "Rural School Scholarships (Demo)",
      category: "education",
      beneficiary: process.env.BENEFICIARY_1 || testBeneficiary,
    },
    {
      name: "Mobile Medical Clinic (Demo)",
      category: "medical",
      beneficiary: process.env.BENEFICIARY_2 || testBeneficiary,
    },
    {
      name: "Daily Ration Drive (Demo)",
      category: "food",
      beneficiary: process.env.BENEFICIARY_3 || testBeneficiary,
    },
    {
      name: "Orphan Care Home (Demo)",
      category: "orphan",
      beneficiary: process.env.BENEFICIARY_4 || testBeneficiary,
    },
    {
      name: "Clean Water Well (Demo)",
      category: "water",
      beneficiary: process.env.BENEFICIARY_5 || testBeneficiary,
    },
  ];

  console.log("\n2. Adding 5 sample causes...");
  for (let i = 0; i < sampleCauses.length; i++) {
    const cause = sampleCauses[i];
    const tx = await zakatAI.addCause(
      cause.name,
      cause.category,
      cause.beneficiary
    );
    await tx.wait();
    console.log(
      `   [${i}] Added "${cause.name}" (${cause.category}) -> ${cause.beneficiary}`
    );
  }

  // 4. Save contract address, deployment block, and ABI for the frontend
  const artifact = await artifacts.readArtifact("ZakatAI");
  const frontendConfig = {
    network: network.name,
    chainId: network.config.chainId,
    contractAddress: contractAddress,
    deployBlock: deployBlock,
    ownerAddress: deployer.address,
    abi: artifact.abi,
  };

  const outputPath = path.join(__dirname, "..", "frontend", "contract-config.json");
  fs.writeFileSync(outputPath, JSON.stringify(frontendConfig, null, 2));

  console.log("\n3. Saved frontend contract config to:", outputPath);
  console.log("====================================================");
  console.log("Deployment Complete!");
  console.log("Contract Address:", contractAddress);
  console.log("Deployment Block:", deployBlock);
  if (network.name === "fuji") {
    console.log(
      "Snowtrace URL   :",
      `https://testnet.snowtrace.io/address/${contractAddress}`
    );
  }
  console.log("====================================================");
}

// Run main() and handle errors cleanly
main().catch((error) => {
  console.error("\nDeployment failed:", error.message || error);
  process.exitCode = 1;
});
