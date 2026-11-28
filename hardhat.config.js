// Load environment variables from the .env file into process.env
require("dotenv").config();

// Load Hardhat Toolbox (includes ethers v6, testing tools, and verification plugins)
require("@nomicfoundation/hardhat-toolbox");

/**
 * Safely reads the wallet private key from .env.
 * Why do we validate it here?
 * If .env doesn't exist yet or still has placeholder text, returning an empty
 * array [] allows local commands like "npx hardhat compile" and "npx hardhat test"
 * to still work without crashing.
 */
function getFujiAccounts() {
  const rawKey = (process.env.PRIVATE_KEY || "").trim();
  if (!rawKey) {
    return [];
  }

  // Ensure the key starts with "0x" as expected by Hardhat
  const normalizedKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;

  // A valid Ethereum/Avalanche private key is "0x" followed by 64 hex characters
  const isValidHexKey = /^0x[0-9a-fA-F]{64}$/.test(normalizedKey);
  if (!isValidHexKey) {
    return [];
  }

  return [normalizedKey];
}

// Use the RPC URL from .env if provided, otherwise fall back to the public Fuji RPC
const FUJI_RPC_URL =
  process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  // Solidity compiler version matching our smart contract (^0.8.20)
  solidity: {
    version: "0.8.20",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },

  // Blockchain networks Hardhat can deploy to
  networks: {
    // Built-in local test network (used automatically when running tests)
    hardhat: {
      chainId: 31337,
    },

    // Avalanche Fuji C-Chain Testnet (free test AVAX, no real money)
    fuji: {
      url: FUJI_RPC_URL,
      chainId: 43113,
      accounts: getFujiAccounts(),
    },
  },
};
