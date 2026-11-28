/**
 * ZakatAI Frontend Application (ethers.js v6)
 * ------------------------------------------
 * Connects to the deployed ZakatAI smart contract on Avalanche Fuji Testnet,
 * requests AI cause recommendations from the local Flask backend, lets donors
 * send test AVAX, displays a live transparency dashboard, and exposes an
 * owner-only disbursement panel.
 */

// ============================================================================
// EDITABLE DEMO CONSTANTS
// ============================================================================
const USD_TO_PKR = 278; // Demo exchange rate: 1 USD = 278 PKR
const AVAX_TO_USD = 25; // Demo AVAX price: 1 AVAX = 25 USD

const BACKEND_URL = "http://127.0.0.1:5000";
// Primary read RPC first (avoids 429 rate-limits on api.avax-test.network),
// with official Fuji RPC as backup.
const READ_RPC_URLS = [
  "https://avalanche-fuji-c-chain-rpc.publicnode.com",
  "https://api.avax-test.network/ext/bc/C/rpc",
];
const FUJI_NETWORK_ADD_RPC_URL = "https://api.avax-test.network/ext/bc/C/rpc";
const FUJI_CHAIN_ID_DEC = 43113;
const FUJI_CHAIN_ID_HEX = "0xa869";
const SNOWTRACE_BASE = "https://testnet.snowtrace.io";

// Event scanning settings: 100 blocks per request, 400 ms pause between chunks
const EVENT_CHUNK_SIZE = 100;
const EVENT_REQUEST_PAUSE_MS = 400;
const RPC_RETRY_WAIT_MS = 2000;

// ============================================================================
// APPLICATION STATE
// ============================================================================
let contractConfig = null;
let activeRpcIndex = 0;
let readOnlyProvider = null;
let readOnlyContract = null;
let browserProvider = null;
let signer = null;
let connectedAddress = null;
let contractOwner = null;
let cachedCauses = [];
let cachedEvents = [];
const seenEventKeys = new Set();
let lastScannedBlock = null;
let isScanningEvents = false;

// ============================================================================
// DOM ELEMENTS
// ============================================================================
const connectWalletBtn = document.getElementById("connectWalletBtn");
const networkBadge = document.getElementById("networkBadge");
const walletAddressEl = document.getElementById("walletAddress");

const alertBox = document.getElementById("alertBox");
const alertMessage = document.getElementById("alertMessage");
const alertCloseBtn = document.getElementById("alertCloseBtn");

const statTotalAvax = document.getElementById("statTotalAvax");
const statTotalPkr = document.getElementById("statTotalPkr");
const statDonationCount = document.getElementById("statDonationCount");
const statCausesCount = document.getElementById("statCausesCount");
const contractExplorerLink = document.getElementById("contractExplorerLink");
const contractAddressShort = document.getElementById("contractAddressShort");

const amountPkrInput = document.getElementById("amountPkrInput");
const conversionDisplay = document.getElementById("conversionDisplay");
const categorySelect = document.getElementById("categorySelect");
const aiSuggestBtn = document.getElementById("aiSuggestBtn");
const aiResultBox = document.getElementById("aiResultBox");
const aiCauseTitle = document.getElementById("aiCauseTitle");
const aiSourceBadge = document.getElementById("aiSourceBadge");
const aiReasonText = document.getElementById("aiReasonText");

const causeSelect = document.getElementById("causeSelect");
const donateBtn = document.getElementById("donateBtn");
const txResultBox = document.getElementById("txResultBox");
const txExplorerLink = document.getElementById("txExplorerLink");

const refreshBtn = document.getElementById("refreshBtn");
const causesList = document.getElementById("causesList");

const adminSection = document.getElementById("adminSection");
const adminCauseSelect = document.getElementById("adminCauseSelect");
const adminCauseBalance = document.getElementById("adminCauseBalance");
const adminAmountInput = document.getElementById("adminAmountInput");
const adminMaxBtn = document.getElementById("adminMaxBtn");
const adminProofInput = document.getElementById("adminProofInput");
const disburseBtn = document.getElementById("disburseBtn");
const adminTxResultBox = document.getElementById("adminTxResultBox");
const adminTxExplorerLink = document.getElementById("adminTxExplorerLink");

const feedBlockInfo = document.getElementById("feedBlockInfo");
const eventsFeed = document.getElementById("eventsFeed");

// ============================================================================
// UTILITY & FORMATTING HELPERS
// ============================================================================
function showAlert(message, type = "info") {
  alertBox.className = `alert alert-${type}`;
  alertMessage.textContent = message;
  alertBox.classList.remove("hidden");
}

function hideAlert() {
  alertBox.classList.add("hidden");
}

function shortenAddress(address) {
  if (!address || address.length < 10) return address || "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pkrToAvax(pkrAmount) {
  const usd = pkrAmount / USD_TO_PKR;
  return usd / AVAX_TO_USD;
}

function avaxToPkr(avaxAmount) {
  return avaxAmount * AVAX_TO_USD * USD_TO_PKR;
}

function formatAvax(weiValue, decimals = 4) {
  const avaxNum = Number(ethers.formatEther(weiValue));
  return avaxNum.toFixed(decimals);
}

function formatPkr(num) {
  return `Rs ${Math.round(num).toLocaleString("en-PK")}`;
}

function setButtonLoading(button, isLoading, loadingText, defaultText) {
  button.disabled = isLoading;
  button.classList.toggle("is-loading", isLoading);
  button.textContent = isLoading ? loadingText : defaultText;
}

/**
 * Counts up a stat element smoothly from its previous value (or 0 on first load).
 */
function animateCountUp(el, targetValue, formatFn, duration = 350) {
  const startValue = Number(el.dataset.numericValue || 0);
  el.dataset.numericValue = String(targetValue);

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (prefersReducedMotion || startValue === targetValue) {
    el.textContent = formatFn(targetValue);
    return;
  }

  const startTime = performance.now();
  function step(now) {
    const elapsed = now - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = startValue + (targetValue - startValue) * eased;
    el.textContent = formatFn(current);
    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      el.textContent = formatFn(targetValue);
    }
  }
  requestAnimationFrame(step);
}

/**
 * Restarts a CSS animation class on an element when revealing a result box.
 */
function triggerBoxAnimation(el, className) {
  el.classList.remove(className);
  void el.offsetWidth; // Force reflow so the animation replays cleanly
  el.classList.add(className);
}

/**
 * Translates raw wallet / ethers / RPC errors into beginner-friendly messages.
 */
function friendlyErrorMessage(err) {
  if (!err) return "Something went wrong. Please try again.";
  if (err.code === 4001 || err.code === "ACTION_REJECTED") {
    return "Transaction cancelled in your wallet.";
  }
  if (err.code === "INSUFFICIENT_FUNDS") {
    return "Not enough test AVAX in your wallet for this donation + gas fee. Get free test AVAX from the Fuji faucet.";
  }
  if (err.reason) {
    return `Smart contract rejected request: ${err.reason}`;
  }
  if (err.shortMessage) {
    return err.shortMessage;
  }
  return err.message || "Unexpected error occurred.";
}

// ============================================================================
// CONVERSION DISPLAY
// ============================================================================
function updateConversionDisplay() {
  const pkr = Number(amountPkrInput.value);
  if (!Number.isFinite(pkr) || pkr <= 0) {
    conversionDisplay.textContent = "Enter a valid amount in Rs to see AVAX equivalent.";
    return;
  }
  const avax = pkrToAvax(pkr);
  conversionDisplay.textContent = `Rs ${pkr.toLocaleString("en-PK")} = about ${avax.toFixed(4)} AVAX`;
}

// ============================================================================
// CONTRACT INITIALIZATION & BLOCKCHAIN READS
// ============================================================================
async function loadContractConfig() {
  const response = await fetch("./contract-config.json", { cache: "no-store" });
  if (!response.ok) {
    throw new Error(
      "Could not load contract-config.json. Please deploy the contract first (Step 4)."
    );
  }
  const config = await response.json();
  if (!config.contractAddress || !Array.isArray(config.abi)) {
    throw new Error("contract-config.json is missing contractAddress or abi.");
  }
  return config;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitOrTimeoutError(err) {
  const text = `${err?.code || ""} ${err?.status || ""} ${err?.shortMessage || ""} ${err?.message || ""}`.toLowerCase();
  return (
    text.includes("429") ||
    text.includes("1015") ||
    text.includes("too many requests") ||
    text.includes("timeout") ||
    text.includes("exceeded maximum retry limit") ||
    text.includes("failed to fetch") ||
    text.includes("network")
  );
}

/**
 * Sets or switches the ONE shared read-only Fuji provider and contract instance.
 * staticNetwork + batchMaxCount: 1 guarantees one JSON-RPC request per HTTP call.
 */
function setSharedReadProvider(rpcIndex) {
  activeRpcIndex = rpcIndex;
  const fujiNetwork = ethers.Network.from(FUJI_CHAIN_ID_DEC);
  readOnlyProvider = new ethers.JsonRpcProvider(
    READ_RPC_URLS[activeRpcIndex],
    fujiNetwork,
    {
      staticNetwork: fujiNetwork,
      batchMaxCount: 1,
    }
  );
  if (contractConfig) {
    readOnlyContract = new ethers.Contract(
      contractConfig.contractAddress,
      contractConfig.abi,
      readOnlyProvider
    );
  }
}

/**
 * Runs a single sequential RPC read on the shared read-only provider.
 * On a 429 or timeout: waits 2 seconds and retries once, then switches to the other RPC.
 * If both public RPCs fail and a Fuji wallet is connected, tries the wallet provider last.
 */
async function executeRead(label, operationFn) {
  let lastError = null;
  const startIndex = activeRpcIndex;

  for (let attemptIdx = 0; attemptIdx < READ_RPC_URLS.length; attemptIdx++) {
    const rpcIdx = (startIndex + attemptIdx) % READ_RPC_URLS.length;
    if (rpcIdx !== activeRpcIndex || !readOnlyProvider) {
      setSharedReadProvider(rpcIdx);
    }

    try {
      return await operationFn(readOnlyProvider, readOnlyContract);
    } catch (err) {
      lastError = err;
      if (isRateLimitOrTimeoutError(err)) {
        console.warn(
          `[${label}] RPC ${READ_RPC_URLS[rpcIdx]} returned rate limit/timeout (${err?.message || err}). Waiting 2s and retrying once...`
        );
        await sleep(RPC_RETRY_WAIT_MS);
        try {
          return await operationFn(readOnlyProvider, readOnlyContract);
        } catch (retryErr) {
          lastError = retryErr;
          console.warn(
            `[${label}] Retry failed on ${READ_RPC_URLS[rpcIdx]}; switching RPC...`,
            retryErr?.message || retryErr
          );
        }
      } else {
        console.warn(
          `[${label}] RPC ${READ_RPC_URLS[rpcIdx]} failed; switching RPC...`,
          err?.message || err
        );
      }
    }
  }

  // Last-resort fallback: use connected wallet provider if on Avalanche Fuji
  if (browserProvider && signer) {
    try {
      const walletNetwork = await browserProvider.getNetwork();
      if (Number(walletNetwork.chainId) === FUJI_CHAIN_ID_DEC) {
        const walletReadContract = new ethers.Contract(
          contractConfig.contractAddress,
          contractConfig.abi,
          browserProvider
        );
        return await operationFn(browserProvider, walletReadContract);
      }
    } catch (walletErr) {
      lastError = walletErr;
    }
  }

  console.error(`[${label}] All RPC providers failed:`, lastError?.message || lastError, lastError);
  throw lastError;
}

async function refreshDashboard() {
  if (!readOnlyContract || !readOnlyProvider) return;

  setButtonLoading(refreshBtn, true, "Refreshing...", "Refresh");

  try {
    // 1. Load and render causes FIRST before any event scanning starts
    const causesRaw = await executeRead("getAllCauses", (_, contract) =>
      contract.getAllCauses()
    );

    cachedCauses = causesRaw.map((c) => ({
      id: Number(c.id),
      name: c.name,
      category: c.category,
      beneficiary: c.beneficiary,
      totalReceivedWei: c.totalReceived,
      totalDisbursedWei: c.totalDisbursed,
      totalReceived: ethers.formatEther(c.totalReceived),
      totalDisbursed: ethers.formatEther(c.totalDisbursed),
      availableWei: c.totalReceived - c.totalDisbursed,
      active: c.active,
    }));

    const activeCausesCount = cachedCauses.filter((c) => c.active).length;
    animateCountUp(statCausesCount, activeCausesCount, (v) =>
      Math.round(v).toString()
    );
    renderCauses();
    populateCauseDropdowns();
    updateAdminVisibility();

    // 2. Read summary stats ONE AT A TIME (never Promise.all against the RPC)
    const totalDonatedWei = await executeRead("getTotalDonated", (_, contract) =>
      contract.getTotalDonated()
    );
    const donationCount = await executeRead("getDonationCount", (_, contract) =>
      contract.getDonationCount()
    );
    if (!contractOwner) {
      contractOwner = await executeRead("owner", (_, contract) => contract.owner());
      updateAdminVisibility();
    }

    const totalAvaxNum = Number(ethers.formatEther(totalDonatedWei));
    const totalPkrNum = avaxToPkr(totalAvaxNum);
    animateCountUp(statTotalAvax, totalAvaxNum, (v) => `${v.toFixed(4)} AVAX`);
    animateCountUp(statTotalPkr, totalPkrNum, (v) => `≈ ${formatPkr(v)}`);
    animateCountUp(statDonationCount, Number(donationCount), (v) =>
      Math.round(v).toString()
    );
  } catch (err) {
    console.error("Dashboard refresh error:", err?.message || err, err);
    showAlert(
      "Could not load dashboard data from Avalanche Fuji RPC. Please click Refresh in a moment.",
      "error"
    );
    setButtonLoading(refreshBtn, false, "Refreshing...", "Refresh");
    return;
  }

  setButtonLoading(refreshBtn, false, "Refreshing...", "Refresh");

  // 3. Scan new events in the background after causes are rendered
  scanEventsInBackground();
}

function renderCauses() {
  if (cachedCauses.length === 0) {
    causesList.innerHTML = `<p class="muted-text">No causes registered yet.</p>`;
    return;
  }

  const selectedId = Number(causeSelect.value);
  causesList.innerHTML = "";

  cachedCauses.forEach((cause) => {
    const card = document.createElement("div");
    card.className = `cause-item ${cause.id === selectedId ? "selected" : ""}`;

    const receivedAvax = formatAvax(cause.totalReceivedWei);
    const disbursedAvax = formatAvax(cause.totalDisbursedWei);
    const availableAvax = formatAvax(cause.availableWei);

    card.innerHTML = `
      <div class="cause-top">
        <span class="cause-title">#${cause.id} ${escapeHtml(cause.name)}</span>
        <span class="badge badge-emerald">${escapeHtml(cause.category.toUpperCase())}</span>
      </div>
      <div class="cause-metrics">
        <div class="metric-box">
          <span>Total Received</span>
          <strong>${receivedAvax} AVAX</strong>
        </div>
        <div class="metric-box">
          <span>Total Disbursed</span>
          <strong>${disbursedAvax} AVAX</strong>
        </div>
        <div class="metric-box">
          <span>Remaining Balance</span>
          <strong>${availableAvax} AVAX</strong>
        </div>
      </div>
      <div class="cause-bottom">
        <span>
          Beneficiary:
          <a href="${SNOWTRACE_BASE}/address/${cause.beneficiary}" target="_blank" rel="noopener noreferrer">
            ${shortenAddress(cause.beneficiary)}
          </a>
        </span>
        <button class="btn btn-ghost btn-sm select-cause-btn" type="button" data-cause-id="${cause.id}">
          ${cause.active ? "Select to Donate" : "Inactive"}
        </button>
      </div>
    `;

    const selectBtn = card.querySelector(".select-cause-btn");
    selectBtn.disabled = !cause.active;
    selectBtn.addEventListener("click", () => {
      causeSelect.value = String(cause.id);
      renderCauses();
    });

    causesList.appendChild(card);
  });
}

function populateCauseDropdowns() {
  const prevDonorSelection = causeSelect.value;
  const prevAdminSelection = adminCauseSelect.value;

  causeSelect.innerHTML = "";
  adminCauseSelect.innerHTML = "";

  cachedCauses.forEach((cause) => {
    if (cause.active) {
      const opt = document.createElement("option");
      opt.value = String(cause.id);
      opt.textContent = `#${cause.id} ${cause.name} (${cause.category})`;
      causeSelect.appendChild(opt);
    }

    const adminOpt = document.createElement("option");
    adminOpt.value = String(cause.id);
    adminOpt.textContent = `#${cause.id} ${cause.name} — Avail: ${formatAvax(cause.availableWei)} AVAX`;
    adminCauseSelect.appendChild(adminOpt);
  });

  if (prevDonorSelection && causeSelect.querySelector(`option[value="${prevDonorSelection}"]`)) {
    causeSelect.value = prevDonorSelection;
  }
  if (prevAdminSelection && adminCauseSelect.querySelector(`option[value="${prevAdminSelection}"]`)) {
    adminCauseSelect.value = prevAdminSelection;
  }

  updateAdminSelectedBalance();
}

const renderedEventKeys = new Set();

function renderEventsFeed(scanFinished = false) {
  if (cachedEvents.length === 0) {
    if (scanFinished) {
      eventsFeed.innerHTML = `<p class="muted-text">No donations or disbursements recorded yet. Make the first test donation above!</p>`;
    }
    return;
  }

  const sorted = [...cachedEvents].sort(
    (a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex
  );

  eventsFeed.innerHTML = "";
  sorted.forEach((item) => {
    const key = `${item.txHash}-${item.logIndex}`;
    const isNew = !renderedEventKeys.has(key);
    renderedEventKeys.add(key);

    const div = document.createElement("div");
    div.className = `event-item${isNew ? " event-item-enter" : ""}`;

    const avaxNum = Number(ethers.formatEther(item.amountWei));
    const timeStr = new Date(item.timestamp * 1000).toLocaleString();
    const badgeClass = item.type === "Donated" ? "badge-teal" : "badge-warning";
    const proofHtml = item.proofHash
      ? ` | Proof: <code>${escapeHtml(item.proofHash)}</code>`
      : "";

    div.innerHTML = `
      <div class="event-main">
        <div>
          <span class="badge ${badgeClass}">${item.type}</span>
          <strong>${avaxNum.toFixed(4)} AVAX</strong>
          <span class="muted-text">(≈ ${formatPkr(avaxToPkr(avaxNum))})</span>
          &rarr; <strong>${escapeHtml(item.causeName)}</strong>
        </div>
        <div class="event-meta">
          ${item.actorLine} | ${timeStr}${proofHtml}
        </div>
      </div>
      <a href="${SNOWTRACE_BASE}/tx/${item.txHash}" target="_blank" rel="noopener noreferrer">
        View Tx &nearr;
      </a>
    `;

    eventsFeed.appendChild(div);
  });
}

function appendParsedLogs(rawLogs, iface) {
  const causeMap = new Map(cachedCauses.map((c) => [c.id, c.name]));
  const ownerDisplay = contractOwner || contractConfig.ownerAddress || "";
  let added = 0;

  for (const log of rawLogs) {
    const uniqueKey = `${log.transactionHash}-${log.index ?? 0}`;
    if (seenEventKeys.has(uniqueKey)) continue;

    let parsed;
    try {
      parsed = iface.parseLog(log);
    } catch {
      continue;
    }
    if (!parsed) continue;

    if (parsed.name === "Donated") {
      const [donor, causeIdBig, amountWei, timestampBig] = parsed.args;
      const causeId = Number(causeIdBig);
      seenEventKeys.add(uniqueKey);
      cachedEvents.push({
        type: "Donated",
        blockNumber: log.blockNumber,
        logIndex: log.index ?? 0,
        txHash: log.transactionHash,
        causeName: causeMap.get(causeId) || `Cause #${causeId}`,
        actorLine: `Donor: ${shortenAddress(donor)}`,
        amountWei,
        proofHash: null,
        timestamp: Number(timestampBig),
      });
      added++;
    } else if (parsed.name === "Disbursed") {
      const [causeIdBig, beneficiary, amountWei, proofHash, timestampBig] =
        parsed.args;
      const causeId = Number(causeIdBig);
      seenEventKeys.add(uniqueKey);
      cachedEvents.push({
        type: "Disbursed",
        blockNumber: log.blockNumber,
        logIndex: log.index ?? 0,
        txHash: log.transactionHash,
        causeName: causeMap.get(causeId) || `Cause #${causeId}`,
        actorLine: `Owner: ${shortenAddress(ownerDisplay)} &rarr; Beneficiary: ${shortenAddress(beneficiary)}`,
        amountWei,
        proofHash,
        timestamp: Number(timestampBig),
      });
      added++;
    }
  }

  return added;
}

/**
 * Background event scanner:
 * - Scans only from (lastScannedBlock + 1) up to latestBlock using in-memory cache.
 * - Queries 100 blocks per request with a 400 ms pause between requests.
 * - Renders newly found events incrementally as chunks complete.
 */
async function scanEventsInBackground() {
  if (!readOnlyContract || !readOnlyProvider || !contractConfig || isScanningEvents) {
    return;
  }

  isScanningEvents = true;

  try {
    const deployBlock = Number(contractConfig.deployBlock) || 0;
    const startBlock =
      lastScannedBlock !== null ? lastScannedBlock + 1 : deployBlock;

    const latestBlock = await executeRead("getBlockNumber", (provider) =>
      provider.getBlockNumber()
    );

    if (startBlock > latestBlock) {
      feedBlockInfo.textContent = `Scanned up to block ${lastScannedBlock ?? latestBlock}`;
      renderEventsFeed(true);
      return;
    }

    const iface = readOnlyContract.interface;
    const donatedTopic = iface.getEvent("Donated").topicHash;
    const disbursedTopic = iface.getEvent("Disbursed").topicHash;

    if (cachedEvents.length === 0) {
      eventsFeed.innerHTML = `
        <div class="skeleton-event" aria-hidden="true">
          <div class="skeleton-line skeleton-wide"></div>
          <div class="skeleton-line skeleton-short"></div>
        </div>
        <div class="skeleton-event" aria-hidden="true">
          <div class="skeleton-line skeleton-wide"></div>
          <div class="skeleton-line skeleton-short"></div>
        </div>
      `;
    }

    for (let s = startBlock; s <= latestBlock; s += EVENT_CHUNK_SIZE) {
      const e = Math.min(s + EVENT_CHUNK_SIZE - 1, latestBlock);
      feedBlockInfo.textContent = `Scanning ${s}–${e} / ${latestBlock}`;

      const chunkLogs = await executeRead(`getLogs(${s}-${e})`, (provider) =>
        provider.getLogs({
          address: contractConfig.contractAddress,
          fromBlock: s,
          toBlock: e,
          topics: [[donatedTopic, disbursedTopic]],
        })
      );

      lastScannedBlock = e;
      const addedCount = appendParsedLogs(chunkLogs, iface);
      if (addedCount > 0) {
        renderEventsFeed(false);
      }

      if (e < latestBlock) {
        await sleep(EVENT_REQUEST_PAUSE_MS);
      }
    }

    feedBlockInfo.textContent = `Scanned up to block ${lastScannedBlock}`;
    renderEventsFeed(true);
  } catch (err) {
    console.error("Failed to fetch events:", err?.message || err, err);
    if (cachedEvents.length === 0) {
      eventsFeed.innerHTML = `<p class="muted-text">Unable to load live event logs right now. Try refreshing.</p>`;
    } else {
      showAlert(
        "Some newer event blocks could not be scanned yet. Click Refresh to resume.",
        "error"
      );
    }
  } finally {
    isScanningEvents = false;
  }
}

// ============================================================================
// WALLET CONNECTION & FUJI NETWORK SWITCHING
// ============================================================================
async function ensureFujiNetwork() {
  if (!window.ethereum) {
    throw new Error("No browser wallet found. Please install MetaMask or Core Wallet.");
  }

  const currentChainId = await window.ethereum.request({ method: "eth_chainId" });
  if (currentChainId.toLowerCase() === FUJI_CHAIN_ID_HEX) {
    return;
  }

  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: FUJI_CHAIN_ID_HEX }],
    });
  } catch (switchError) {
    // Error 4902 means Avalanche Fuji has not been added to the wallet yet
    if (switchError.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: FUJI_CHAIN_ID_HEX,
            chainName: "Avalanche Fuji C-Chain",
            nativeCurrency: {
              name: "Avalanche",
              symbol: "AVAX",
              decimals: 18,
            },
            rpcUrls: [FUJI_NETWORK_ADD_RPC_URL],
            blockExplorerUrls: [SNOWTRACE_BASE],
          },
        ],
      });
    } else {
      throw switchError;
    }
  }
}

async function connectWallet() {
  hideAlert();
  if (!window.ethereum) {
    showAlert(
      "No browser wallet detected. Please install Core Wallet or MetaMask, then reload this page.",
      "error"
    );
    return;
  }

  setButtonLoading(connectWalletBtn, true, "Connecting...", "Connect Wallet");

  try {
    await ensureFujiNetwork();

    browserProvider = new ethers.BrowserProvider(window.ethereum);
    await browserProvider.send("eth_requestAccounts", []);
    signer = await browserProvider.getSigner();
    connectedAddress = await signer.getAddress();

    const network = await browserProvider.getNetwork();
    if (Number(network.chainId) !== FUJI_CHAIN_ID_DEC) {
      throw new Error("Please switch your wallet to Avalanche Fuji Testnet (43113).");
    }

    walletAddressEl.textContent = shortenAddress(connectedAddress);
    walletAddressEl.classList.remove("hidden");
    networkBadge.textContent = "Avalanche Fuji";
    networkBadge.className = "badge badge-emerald";
    connectWalletBtn.textContent = "Connected";

    updateAdminVisibility();
    showAlert("Wallet connected to Avalanche Fuji Testnet!", "success");
  } catch (err) {
    console.error("Wallet connection error:", err);
    showAlert(friendlyErrorMessage(err), "error");
    connectWalletBtn.textContent = "Connect Wallet";
  } finally {
    connectWalletBtn.disabled = false;
  }
}

// ============================================================================
// AI SUGGESTION (FLASK + GROQ BACKEND)
// ============================================================================
async function requestAiSuggestion() {
  hideAlert();

  const amountPkr = Number(amountPkrInput.value);
  if (!Number.isFinite(amountPkr) || amountPkr <= 0) {
    showAlert("Please enter a valid donation amount greater than 0 Rs.", "error");
    return;
  }

  if (cachedCauses.length === 0) {
    showAlert("Causes are still loading from the blockchain. Please wait.", "error");
    return;
  }

  setButtonLoading(aiSuggestBtn, true, "Asking ZakatAI...", "Get AI Suggestion");

  try {
    const payload = {
      amountPkr,
      category: categorySelect.value,
      causes: cachedCauses.map((c) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        totalReceived: c.totalReceived,
        totalDisbursed: c.totalDisbursed,
        active: c.active,
      })),
    };

    const response = await fetch(`${BACKEND_URL}/recommend`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "AI backend returned an error.");
    }

    const recommended = cachedCauses.find((c) => c.id === Number(data.causeId));
    if (!recommended) {
      throw new Error("Recommended cause was not found in the active list.");
    }

    // Select the recommended cause in the donation dropdown and highlight its card
    causeSelect.value = String(recommended.id);
    renderCauses();

    aiCauseTitle.textContent = `Recommended: #${recommended.id} ${recommended.name}`;
    aiSourceBadge.textContent =
      data.source === "ai" ? "Groq AI Suggestion" : "Smart Fallback";
    aiReasonText.textContent = data.reason;
    aiResultBox.classList.remove("hidden");
    triggerBoxAnimation(aiResultBox, "anim-fade-in");
  } catch (err) {
    console.error("AI suggestion error:", err);
    showAlert(
      `Could not reach the AI backend (${BACKEND_URL}). Make sure "python backend/app.py" is running, or pick a cause manually below.`,
      "error"
    );
  } finally {
    setButtonLoading(aiSuggestBtn, false, "Asking ZakatAI...", "Get AI Suggestion");
  }
}

// ============================================================================
// DONATE TRANSACTION
// ============================================================================
async function handleDonate() {
  hideAlert();
  txResultBox.classList.add("hidden");

  if (!signer || !connectedAddress) {
    showAlert("Please click 'Connect Wallet' first.", "error");
    return;
  }

  const pkr = Number(amountPkrInput.value);
  if (!Number.isFinite(pkr) || pkr <= 0) {
    showAlert("Please enter a valid donation amount in Rs.", "error");
    return;
  }

  const causeIdStr = causeSelect.value;
  if (causeIdStr === "") {
    showAlert("Please select a cause to donate to.", "error");
    return;
  }

  const avaxStr = pkrToAvax(pkr).toFixed(6);
  const valueWei = ethers.parseEther(avaxStr);

  setButtonLoading(donateBtn, true, "Confirm in Wallet...", "Donate with Wallet");

  try {
    await ensureFujiNetwork();
    const writeContract = new ethers.Contract(
      contractConfig.contractAddress,
      contractConfig.abi,
      signer
    );

    const tx = await writeContract.donate(Number(causeIdStr), { value: valueWei });
    setButtonLoading(
      donateBtn,
      true,
      "Waiting for Fuji Confirmation...",
      "Donate with Wallet"
    );

    const receipt = await tx.wait();
    const txHash = receipt.hash;

    txExplorerLink.href = `${SNOWTRACE_BASE}/tx/${txHash}`;
    txExplorerLink.textContent = txHash;
    txResultBox.classList.remove("hidden");
    triggerBoxAnimation(txResultBox, "anim-success-pulse");

    showAlert("JazakAllah Khair! Your test donation is confirmed on Fuji.", "success");
    await refreshDashboard();
  } catch (err) {
    console.error("Donation failed:", err);
    showAlert(friendlyErrorMessage(err), "error");
  } finally {
    setButtonLoading(donateBtn, false, "Confirm in Wallet...", "Donate with Wallet");
  }
}

// ============================================================================
// OWNER ADMIN PANEL (DISBURSE WITH PROOF)
// ============================================================================
function updateAdminVisibility() {
  if (
    connectedAddress &&
    contractOwner &&
    connectedAddress.toLowerCase() === contractOwner.toLowerCase()
  ) {
    adminSection.classList.remove("hidden");
  } else {
    adminSection.classList.add("hidden");
  }
}

function updateAdminSelectedBalance() {
  const causeId = Number(adminCauseSelect.value);
  const cause = cachedCauses.find((c) => c.id === causeId);
  if (!cause) {
    adminCauseBalance.textContent = "Available: 0 AVAX";
    return;
  }
  adminCauseBalance.textContent = `Available to disburse: ${ethers.formatEther(
    cause.availableWei
  )} AVAX`;
}

async function handleDisburse() {
  hideAlert();
  adminTxResultBox.classList.add("hidden");

  if (!signer || !connectedAddress) {
    showAlert("Please connect the owner wallet first.", "error");
    return;
  }

  const causeId = Number(adminCauseSelect.value);
  const amountStr = (adminAmountInput.value || "").trim();
  const proofHash = (adminProofInput.value || "").trim();

  if (!amountStr || Number(amountStr) <= 0) {
    showAlert("Please enter a disbursement amount greater than 0 AVAX.", "error");
    return;
  }
  if (!proofHash) {
    showAlert("Please enter a proof hash (e.g., ipfs://QmReceipt...).", "error");
    return;
  }

  setButtonLoading(
    disburseBtn,
    true,
    "Confirming Disbursement...",
    "Disburse Funds On-Chain"
  );

  try {
    await ensureFujiNetwork();
    const writeContract = new ethers.Contract(
      contractConfig.contractAddress,
      contractConfig.abi,
      signer
    );

    const amountWei = ethers.parseEther(amountStr);
    const tx = await writeContract.disburse(causeId, amountWei, proofHash);
    const receipt = await tx.wait();

    adminTxExplorerLink.href = `${SNOWTRACE_BASE}/tx/${receipt.hash}`;
    adminTxExplorerLink.textContent = receipt.hash;
    adminTxResultBox.classList.remove("hidden");
    triggerBoxAnimation(adminTxResultBox, "anim-success-pulse");

    adminAmountInput.value = "";
    adminProofInput.value = "";
    showAlert("Funds disbursed and proof hash recorded on-chain!", "success");
    await refreshDashboard();
  } catch (err) {
    console.error("Disbursement failed:", err);
    showAlert(friendlyErrorMessage(err), "error");
  } finally {
    setButtonLoading(
      disburseBtn,
      false,
      "Confirming Disbursement...",
      "Disburse Funds On-Chain"
    );
  }
}

// ============================================================================
// STARTUP & EVENT LISTENERS
// ============================================================================
/**
 * Silently checks eth_accounts on page load (no wallet popup).
 * If the user previously authorized this site, restores the connected UI.
 */
async function restoreExistingWalletConnection() {
  if (!window.ethereum) return;

  try {
    const accounts = await window.ethereum.request({ method: "eth_accounts" });
    if (!accounts || accounts.length === 0) {
      connectedAddress = null;
      signer = null;
      browserProvider = null;
      walletAddressEl.classList.add("hidden");
      networkBadge.textContent = "Not Connected";
      networkBadge.className = "badge badge-muted";
      connectWalletBtn.textContent = "Connect Wallet";
      updateAdminVisibility();
      return;
    }

    const chainIdHex = await window.ethereum.request({ method: "eth_chainId" });
    const checksummed = ethers.getAddress(accounts[0]);
    connectedAddress = checksummed;
    walletAddressEl.textContent = shortenAddress(connectedAddress);
    walletAddressEl.classList.remove("hidden");

    if (chainIdHex.toLowerCase() === FUJI_CHAIN_ID_HEX) {
      browserProvider = new ethers.BrowserProvider(window.ethereum);
      signer = await browserProvider.getSigner();
      networkBadge.textContent = "Avalanche Fuji";
      networkBadge.className = "badge badge-emerald";
      connectWalletBtn.textContent = "Connected";
    } else {
      browserProvider = null;
      signer = null;
      networkBadge.textContent = "Wrong Network";
      networkBadge.className = "badge badge-warning";
      connectWalletBtn.textContent = "Switch to Fuji";
    }

    updateAdminVisibility();
  } catch (err) {
    console.error("Silent eth_accounts check failed:", err?.message || err, err);
  }
}

async function initApp() {
  updateConversionDisplay();

  if (typeof ethers === "undefined") {
    showAlert(
      "Could not load ethers.js from CDN. Please check your internet connection and reload.",
      "error"
    );
    return;
  }

  try {
    contractConfig = await loadContractConfig();
    setSharedReadProvider(0);

    contractExplorerLink.href = `${SNOWTRACE_BASE}/address/${contractConfig.contractAddress}`;
    contractAddressShort.textContent = shortenAddress(contractConfig.contractAddress);

    await restoreExistingWalletConnection();
    await refreshDashboard();
  } catch (err) {
    console.error("Initialization error:", err?.message || err, err);
    showAlert(err.message || "Failed to initialize ZakatAI frontend.", "error");
  }

  // Listen for wallet account or network changes
  if (window.ethereum) {
    window.ethereum.on("accountsChanged", () => {
      restoreExistingWalletConnection();
    });
    window.ethereum.on("chainChanged", () => {
      window.location.reload();
    });
  }
}

alertCloseBtn.addEventListener("click", hideAlert);
amountPkrInput.addEventListener("input", updateConversionDisplay);
connectWalletBtn.addEventListener("click", connectWallet);
aiSuggestBtn.addEventListener("click", requestAiSuggestion);
donateBtn.addEventListener("click", handleDonate);
refreshBtn.addEventListener("click", refreshDashboard);
causeSelect.addEventListener("change", renderCauses);

adminCauseSelect.addEventListener("change", updateAdminSelectedBalance);
adminMaxBtn.addEventListener("click", () => {
  const cause = cachedCauses.find((c) => c.id === Number(adminCauseSelect.value));
  if (cause) {
    adminAmountInput.value = ethers.formatEther(cause.availableWei);
  }
});
disburseBtn.addEventListener("click", handleDisburse);

initApp();
