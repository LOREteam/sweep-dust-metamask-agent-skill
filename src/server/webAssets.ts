import { SUPPORTED_CHAINS } from "../config/chains.js";
import { DEFAULT_MAX_SLIPPAGE_PERCENT } from "../config/slippage.js";
import { maxPreviewNaturalIntentLength } from "../intent/naturalPreviewIntent.js";
function escapeAttribute(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}
function chainCheckboxesHtml(name: string): string {
    return SUPPORTED_CHAINS.map((chain) => `<label class="chain-option">
      <input name="${name}" type="checkbox" value="${chain.chainId}" data-balance-discovery="${chain.agentWalletBalanceDiscoverySafe ? "agent-wallet" : "external-required"}">
      <span>${escapeAttribute(chain.name)}</span>
    </label>`).join("");
}
const sourceChainCheckboxesHtml = chainCheckboxesHtml("sourceChainIds");
const nativeGasFundingChainCheckboxesHtml = chainCheckboxesHtml("nativeGasFundingChainIds");
const destinationChainOptionsHtml = [
    '<option value="" selected>Select destination chain</option>',
    ...SUPPORTED_CHAINS.map((chain) => `<option value="${chain.chainId}">${escapeAttribute(chain.name)}</option>`),
].join("");
const destinationSymbolOptionsHtml = [...new Set(SUPPORTED_CHAINS.map((chain) => chain.nativeTokenSymbol))]
    .map((symbol) => `<option value="${escapeAttribute(symbol)}">${escapeAttribute(symbol)}</option>`)
    .join("");
const nativeSymbolByChainJson = JSON.stringify(Object.fromEntries(SUPPORTED_CHAINS.map((chain) => [String(chain.chainId), chain.nativeTokenSymbol])));
const chainNamesByIdJson = JSON.stringify(Object.fromEntries(SUPPORTED_CHAINS.map((chain) => [String(chain.chainId), chain.name])));
const balanceDiscoveryByChainJson = JSON.stringify(Object.fromEntries(SUPPORTED_CHAINS.map((chain) => [String(chain.chainId), chain.agentWalletBalanceDiscoverySafe])));
export const frontendHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Sweep Dust</title>
    <link rel="stylesheet" href="/assets/styles.css">
  </head>
  <body>
    <main class="shell">
      <section class="workspace" aria-labelledby="title">
        <header class="topbar">
          <div class="brand-copy">
            <div class="brand-row" aria-label="Sweep Dust Agent Wallet">
              <span class="brand-mark" aria-hidden="true"></span>
              <div>
                <h1 id="title">Sweep Dust</h1>
                <span class="product-subtitle">Agent Wallet</span>
              </div>
            </div>
          </div>
          <div class="status-pill" id="healthStatus" role="status" aria-live="polite">Checking API</div>
        </header>

        <section class="wallet-strip" id="walletStatus" aria-label="Agent Wallet status">
          <div>
            <span>Agent Wallet</span>
            <strong id="walletConnection">Checking wallet</strong>
          </div>
          <div>
            <span>Auth</span>
            <strong id="walletAuth">unknown</strong>
          </div>
          <div>
            <span>Wallet mode</span>
            <strong id="walletMode">unknown</strong>
          </div>
          <div>
            <span>Active address</span>
            <strong id="walletAddressFingerprint">unknown</strong>
          </div>
          <div>
            <span>Mnemonic encryption</span>
            <strong id="walletMnemonicEncryption">unknown</strong>
          </div>
          <div>
            <span>Runtime unlock</span>
            <strong id="walletRuntimeUnlock">unknown</strong>
          </div>
          <div>
            <span>Trading mode</span>
            <strong id="tradingMode">unknown</strong>
          </div>
          <div>
            <span>Execution boundary</span>
            <strong id="executionBoundary">unknown</strong>
          </div>
          <div>
            <span>Readiness</span>
            <strong id="walletReadiness">unknown</strong>
          </div>
        </section>
        <div class="wallet-status-error" id="walletStatusError" aria-live="polite"></div>
        <div class="wallet-status-meta" id="walletStatusMeta" aria-live="polite">Wallet status not checked yet.</div>
        <div class="wallet-actions">
          <button id="refreshWalletButton" type="button" disabled>Refresh Wallet</button>
        </div>

        <section class="grid">
          <form id="sweepForm" class="panel control-panel">
            <div class="section-title">
              <h2>Sweep dust</h2>
              <span>Review before sweep</span>
            </div>
            <ol class="flow-steps" aria-label="Sweep flow">
              <li>Choose intent</li>
              <li>Preview</li>
              <li>Sweep</li>
            </ol>

            <fieldset class="chain-field intent-mode-field">
              <legend>How to set up this Preview</legend>
              <div class="mode-options" aria-label="Preview input mode">
                <label class="mode-option">
                  <input name="intentMode" type="radio" value="describe" checked>
                  <span>Describe</span>
                </label>
                <label class="mode-option">
                  <input name="intentMode" type="radio" value="manual">
                  <span>Manual controls</span>
                </label>
              </div>
              <p class="chain-coverage-note" id="intentModeStatus" aria-live="polite">Describe mode is active. Manual route controls are hidden and disabled.</p>
            </fieldset>

            <label class="intent-field" data-describe-control>
              Sweep intent
              <input name="intent" maxlength="${maxPreviewNaturalIntentLength}" placeholder="Swap dust to native tokens, or collect into a chosen chain">
            </label>

            <fieldset class="chain-field sweep-mode-field" data-manual-control>
              <legend>Sweep mode</legend>
              <div class="mode-options" aria-label="Sweep mode">
                <label class="mode-option">
                  <input name="sweepMode" type="radio" value="per-chain-native" checked>
                  <span>Keep on each chain</span>
                </label>
                <label class="mode-option">
                  <input name="sweepMode" type="radio" value="single-destination">
                  <span>Collect to one chain</span>
                </label>
              </div>
            </fieldset>

            <fieldset class="chain-field" data-manual-control>
              <legend>Source chains</legend>
              <div class="chain-options" aria-label="Source chains">
                <label class="chain-option chain-option-all">
                  <input id="allSourceChains" type="checkbox">
                  <span>All supported</span>
                </label>
                ${sourceChainCheckboxesHtml}
              </div>
            </fieldset>
            <div class="chain-coverage-note" id="sourceChainCoverageNote" aria-live="polite" data-manual-control>
              Some selected chains need an extra read-only token scan before all visible assets can enter Preview.
            </div>

            <label data-destination-field data-manual-control>
              Destination chain
              <select name="destinationChainId">
                ${destinationChainOptionsHtml}
              </select>
            </label>

            <label data-destination-field data-manual-control>
              Destination asset
              <select name="destinationSymbol">
                ${destinationSymbolOptionsHtml}
              </select>
            </label>

            <input name="minDustUsdPerToken" type="hidden" value="0">
            <input name="minNetProfitUsd" type="hidden" value="0">
            <input name="nativeGasReserveUsd" type="hidden" value="0.50">
            <input name="waitForMfa" type="hidden" value="on">
            <label class="cleanup-option">
              <input name="externalTokenEvidenceConsent" type="checkbox">
              <span>Check unknown tokens with external read-only services</span>
            </label>
            <p class="chain-coverage-note">Off keeps Preview in safe-only mode and sends no candidate token addresses to external token services. When enabled, the next Preview may send only the chain id and candidate token address to the built-in security, liquidity, and metadata services. This one-request permission resets after Preview starts and never authorizes a swap.</p>

            <div class="split primary-settings">
              <label>
                Max token value USD
                <input name="maxDustUsdPerToken" value="100" inputmode="decimal">
              </label>
              <label>
                Max slippage percent
                <input name="maxSlippagePercent" value="${DEFAULT_MAX_SLIPPAGE_PERCENT}" inputmode="decimal">
              </label>
              <label>
                Max fee per operation USD
                <input name="maxFeePerOperationUsd" value="1" inputmode="decimal">
              </label>
            </div>
            <label class="cleanup-option">
              <input name="allowUneconomicSwaps" type="checkbox" checked>
              <span>Clean up within fee limit</span>
            </label>
            <div class="actions">
              <button id="previewButton" type="button" disabled>Preview</button>
              <button id="cancelPreviewButton" type="button" hidden disabled>Cancel Preview</button>
              <button id="sweepButton" class="primary" type="button" disabled>Sweep dust</button>
            </div>

            <details class="advanced-options" data-manual-control>
              <summary>Advanced route controls</summary>

              <fieldset class="chain-field">
                <legend>Gas funding chains</legend>
                <div class="chain-options" aria-label="Gas funding chains">
                  ${nativeGasFundingChainCheckboxesHtml}
                </div>
              </fieldset>
              <div class="chain-coverage-note" id="fundingChainCoverageNote" aria-live="polite">
                Gas funding is executable only for chains covered by the reviewed immutable Preview batch.
              </div>

              <label>
                Destination native target USD
                <input name="destinationNativeTargetUsd" value="0" inputmode="decimal">
              </label>

              <label>
                Native bridge min USD
                <input name="nativeMinBridgeUsd" value="0" inputmode="decimal">
              </label>

              <label>
                Native sweep percent
                <input name="nativeSweepPercent" value="100" inputmode="decimal">
              </label>

            </details>
          </form>

          <section class="panel">
            <div class="section-title">
              <h2>Preview</h2>
              <span id="previewState" aria-live="polite">Not loaded</span>
            </div>
            <div id="previewOutput" class="empty-state" aria-live="polite">Run Preview to review tokens, estimated fees, and skipped routes.</div>
          </section>

          <section class="panel">
            <div class="section-title">
              <h2>Job Status</h2>
              <span id="jobState" aria-live="polite">Idle</span>
            </div>
            <div id="jobOutput" class="empty-state" aria-live="polite">No sweep started.</div>
          </section>

          <section class="panel recent-panel">
            <div class="section-title">
              <h2>Recent Sweeps</h2>
              <span id="recentSweepsState" aria-live="polite">Loading</span>
            </div>
            <div id="recentSweepsOutput" class="empty-state" aria-live="polite">Loading recent sweep jobs.</div>
          </section>
        </section>

        <details class="diagnostics">
          <summary>Advanced diagnostics</summary>
          <section class="diagnostics-grid" aria-label="Advanced diagnostics">
            <section class="panel doctor-panel" aria-label="Setup doctor status">
              <div class="section-title">
                <h2>Setup</h2>
                <span>Local readiness</span>
              </div>
              <div id="doctorOutput" class="empty-state" aria-live="polite">Checking local setup.</div>
            </section>

            <section class="panel ops-panel" aria-label="Operations snapshot">
              <div class="section-title">
                <h2>Operations</h2>
                <span>Safe snapshot</span>
              </div>
              <div id="opsOutput" class="empty-state" aria-live="polite">Checking operations snapshot.</div>
            </section>

            <section class="panel provider-panel" aria-label="Quote provider status">
              <div class="section-title">
                <h2>Quote providers</h2>
                <span>Execution visibility</span>
              </div>
              <div id="quoteProvidersOutput" class="empty-state" aria-live="polite">Checking quote providers.</div>
            </section>

            <section class="panel registry-panel" aria-label="Token registry status">
              <div class="section-title">
                <h2>Token safety</h2>
                <span>Execution allowlist</span>
              </div>
              <div id="registryOutput" class="empty-state" aria-live="polite">Checking token safety.</div>
            </section>
          </section>
        </details>
      </section>
    </main>
    <dialog id="sweepConsentDialog" class="consent-dialog" aria-labelledby="sweepConsentTitle" aria-describedby="sweepConsentDescription">
      <form method="dialog" class="consent-dialog-card">
        <h2 id="sweepConsentTitle">Confirm this exact Preview</h2>
        <p id="sweepConsentDescription">Review every binding below. This one confirmation applies only to the current immutable Preview. Any change or expiry closes this dialog and requires a fresh Preview.</p>
        <div id="sweepConsentBindings" class="consent-bindings"></div>
        <p class="safety-copy">Submission remains disabled unless an independently verified MetaMask Agent Wallet execution authority is ready. This dialog never displays wallet addresses, quote IDs, hashes, calldata, or credentials.</p>
        <div class="actions">
          <button id="cancelSweepConsentButton" type="button">Cancel</button>
          <button id="confirmSweepConsentButton" class="primary" type="button">Confirm exact Preview</button>
        </div>
      </form>
    </dialog>
    <script src="/assets/app.js" type="module"></script>
  </body>
</html>`;
export const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="7" fill="#f6851b"/>
  <path d="M9 10.5h14l-3.5 5.5L23 21.5H9l3.5-5.5L9 10.5Z" fill="#ffffff"/>
</svg>`;
export const frontendCss = `:root {
  color-scheme: light;
  --bg: #f4f6f8;
  --bg-2: #edf1f5;
  --panel: #ffffff;
  --panel-2: #f3f6fa;
  --text: #181b20;
  --muted: #626a73;
  --line: #d9dee5;
  --line-strong: #aeb7c2;
  --brand: #f6851b;
  --accent: #b54708;
  --accent-2: #8f3306;
  --accent-soft: rgba(181, 71, 8, 0.10);
  --danger: #b42318;
  --ok: #13795b;
  --shadow: 0 8px 24px rgba(24, 33, 45, 0.06);
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-x: hidden;
}

button,
input,
select,
textarea {
  font: inherit;
}

.shell {
  width: min(1240px, calc(100% - 32px));
  max-width: 100%;
  margin: 0 auto;
  padding: 24px 0 36px;
}

.workspace {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

.topbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: var(--shadow);
  padding: 22px;
}

.brand-copy {
  min-width: 0;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 0;
}

.brand-mark {
  width: 34px;
  height: 34px;
  border: 1px solid rgba(181, 71, 8, 0.35);
  border-radius: 8px;
  background: var(--brand);
  box-shadow: 0 6px 14px rgba(181, 71, 8, 0.18);
  position: relative;
  flex: 0 0 auto;
}

.brand-mark::before {
  content: "";
  position: absolute;
  inset: 9px 8px;
  border: 2px solid #ffffff;
  border-top: 0;
  transform: skewX(-12deg);
}

.product-subtitle {
  display: block;
  line-height: 1.05;
}

.product-subtitle {
  margin-top: 3px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 620;
}

h1,
h2,
p {
  margin: 0;
}

h1 {
  font-size: 32px;
  line-height: 1.1;
  font-weight: 780;
  letter-spacing: 0;
}

h2 {
  font-size: 18px;
  line-height: 1.2;
  font-weight: 740;
}

.topbar p,
.empty-state,
.section-title span,
label {
  color: var(--muted);
}

.status-pill {
  min-width: 136px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--panel-2);
  padding: 9px 13px;
  color: var(--muted);
  text-align: center;
  font-size: 13px;
  font-weight: 680;
}

.status-pill.ok {
  border-color: rgba(19, 121, 91, 0.35);
  background: rgba(19, 121, 91, 0.08);
  color: var(--ok);
}

.wallet-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: var(--shadow);
  overflow: hidden;
}

.wallet-strip div {
  min-width: 0;
  border-right: 1px solid var(--line);
  padding: 13px 14px;
}

.wallet-strip div:last-child {
  border-right: 0;
}

.wallet-strip span,
.wallet-strip strong {
  display: block;
}

.wallet-strip span {
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
  margin-bottom: 4px;
}

.wallet-strip strong {
  overflow-wrap: anywhere;
  color: var(--text);
  font-size: 14px;
  font-weight: 720;
  line-height: 1.35;
}

.wallet-status-error:empty {
  display: none;
}

.wallet-status-error,
.wallet-status-meta {
  margin-top: -12px;
  border-radius: 7px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.45;
  padding: 10px 12px;
}

.wallet-status-error {
  border-left: 3px solid var(--accent);
  background: var(--accent-soft);
}

.wallet-status-meta {
  margin-top: -20px;
  padding: 0 2px;
  font-size: 12px;
}

.wallet-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: -10px;
}

.wallet-actions button {
  min-height: 34px;
  padding: 7px 12px;
  font-size: 13px;
  font-weight: 700;
}

.grid {
  display: grid;
  grid-template-columns: minmax(400px, 420px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.panel {
  min-width: 0;
  max-width: 100%;
  min-height: 260px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  box-shadow: var(--shadow);
  padding: 18px;
}

.control-panel {
  grid-row: span 3;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.flow-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: -2px 0 4px;
  padding: 0;
  list-style: none;
}

.flow-steps li {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel-2);
  color: var(--muted);
  padding: 7px 6px;
  text-align: center;
  font-size: 11px;
  font-weight: 680;
  line-height: 1.2;
}

.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 14px;
  min-width: 0;
}

.section-title span {
  font-size: 12px;
}

label {
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 13px;
}

.chain-field {
  min-width: 0;
  border: 0;
  margin: 0;
  padding: 0;
}

.mode-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mode-option {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
}

[data-destination-field][hidden] {
  display: none;
}

.chain-field legend {
  margin: 0 0 7px;
  padding: 0;
  color: var(--muted);
  font-size: 13px;
}

.chain-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}

.chain-option {
  min-width: 0;
  min-height: 40px;
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #ffffff;
  color: var(--text);
  padding: 9px 10px;
  cursor: pointer;
}

.chain-option input {
  width: 15px;
  min-width: 15px;
  min-height: 15px;
  accent-color: var(--accent);
}

.chain-option span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 660;
}

.chain-option:has(input:checked) {
  border-color: rgba(181, 71, 8, 0.48);
  background: var(--panel-2);
  box-shadow: inset 3px 0 0 var(--accent);
}

.chain-coverage-note {
  margin-top: -6px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

input,
select,
textarea {
  width: 100%;
  min-height: 42px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #ffffff;
  color: var(--text);
  padding: 10px 11px;
  outline: none;
}

input:focus,
select:focus,
textarea:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16);
}

textarea {
  min-height: 76px;
  resize: vertical;
}

.split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.check {
  flex-direction: row;
  align-items: center;
}

.check input {
  width: 16px;
  min-height: 16px;
}

.actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 4px;
}

.advanced-options,
.preview-technical-details,
.diagnostics {
  min-width: 0;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}

.advanced-options summary,
.preview-technical-details summary,
.diagnostics summary {
  cursor: pointer;
  color: var(--text);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.4;
}

.advanced-options[open] summary,
.preview-technical-details[open] summary,
.diagnostics[open] summary {
  margin-bottom: 12px;
}

.advanced-options > label,
.advanced-options > .chain-coverage-note {
  margin-top: 12px;
}

.diagnostics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}

button {
  min-height: 42px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #ffffff;
  color: var(--text);
  cursor: pointer;
  font-weight: 720;
  transition: border-color 140ms ease, box-shadow 140ms ease, transform 140ms ease;
}

button.primary {
  border-color: var(--accent-2);
  background: var(--accent);
  color: #fff;
  box-shadow: 0 6px 14px rgba(181, 71, 8, 0.18);
}

button:not(:disabled):hover {
  border-color: var(--line-strong);
  box-shadow: 0 6px 16px rgba(24, 33, 45, 0.10);
}

button.primary:not(:disabled):hover {
  border-color: var(--accent-2);
  background: var(--accent-2);
  box-shadow: 0 8px 18px rgba(181, 71, 8, 0.22);
}

button:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}

.empty-state {
  border: 1px dashed var(--line);
  border-radius: 8px;
  background: var(--panel-2);
  padding: 18px;
  line-height: 1.45;
  min-width: 0;
  overflow-wrap: anywhere;
}

.kv {
  display: grid;
  grid-template-columns: minmax(110px, 180px) minmax(0, 1fr);
  gap: 8px 12px;
  font-size: 13px;
  line-height: 1.45;
}

.kv dt {
  color: var(--muted);
}

.kv dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.kv.compact {
  grid-template-columns: minmax(86px, 128px) minmax(0, 1fr);
  gap: 5px 9px;
  margin-top: 9px;
  color: var(--muted);
}

.steps {
  display: grid;
  gap: 8px;
  margin-top: 14px;
  min-width: 0;
}

.consent-dialog {
  width: min(620px, calc(100% - 24px));
  max-height: calc(100vh - 32px);
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
  padding: 0;
  box-shadow: 0 20px 60px rgba(24, 33, 45, 0.24);
}

.consent-dialog::backdrop {
  background: rgba(24, 27, 32, 0.58);
}

.consent-dialog-card {
  display: grid;
  gap: 14px;
  margin: 0;
  padding: 22px;
}

.consent-dialog-card h2,
.consent-dialog-card p {
  margin: 0;
}

.consent-bindings {
  min-width: 0;
  max-height: min(54vh, 520px);
  overflow-y: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
  padding: 14px;
}

button:focus-visible,
summary:focus-visible,
input:focus-visible,
select:focus-visible,
textarea:focus-visible {
  outline: 3px solid rgba(37, 99, 235, 0.55);
  outline-offset: 2px;
}

@media (forced-colors: active) {
  button,
  input,
  select,
  textarea,
  .panel,
  .row,
  .consent-dialog,
  .consent-bindings {
    border: 1px solid CanvasText;
    forced-color-adjust: auto;
  }

  button:focus-visible,
  summary:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 3px solid Highlight;
  }
}

.token-selection-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
}

.token-selection-summary {
  display: grid;
  gap: 2px;
}

.token-selection-summary span {
  color: var(--muted);
  font-size: 12px;
}

.token-selection-search {
  margin: 0;
}

.token-selection-list {
  display: grid;
  gap: 8px;
}

.token-selection-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}

.token-selection-copy {
  min-width: 0;
}

[hidden] {
  display: none !important;
}

.row {
  min-width: 0;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: 7px;
  padding: 11px;
  background: var(--panel-2);
  font-size: 13px;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.row.attention {
  border-color: rgba(181, 71, 8, 0.38);
  background: var(--accent-soft);
}

.row strong {
  color: var(--text);
  font-weight: 680;
}

.error {
  color: var(--danger);
}

.notice {
  color: var(--accent-2);
  font-weight: 650;
}

.inline-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
}

.inline-actions button {
  min-height: 34px;
  padding: 7px 11px;
  font-size: 13px;
}

.recent-panel {
  min-height: 360px;
}

.recent-layout {
  display: grid;
  grid-template-columns: minmax(190px, 0.65fr) minmax(0, 1fr);
  gap: 14px;
  min-width: 0;
}

.job-list {
  display: grid;
  gap: 8px;
  align-content: start;
  min-width: 0;
}

.recent-job {
  min-width: 0;
  min-height: 0;
  border-radius: 7px;
  padding: 10px;
  text-align: left;
}

.recent-job.selected {
  border-color: var(--accent);
  box-shadow: inset 3px 0 0 var(--accent);
  background: var(--panel-2);
}

.recent-job strong,
.recent-job span {
  display: block;
}

.recent-job strong {
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.35;
}

.recent-job span,
.muted {
  color: var(--muted);
}

.recent-job span {
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.35;
}

.recent-detail {
  min-width: 0;
  max-width: 100%;
}

.audit-timeline {
  display: grid;
  gap: 8px;
  margin-top: 14px;
  min-width: 0;
}

.audit-event {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel-2);
  padding: 11px;
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.audit-event header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

.audit-event time {
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
}

.audit-meta {
  margin: 8px 0 0;
  max-width: 100%;
  overflow-x: hidden;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}

.safety-copy {
  margin-top: 8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

@media (max-width: 860px) {
  .shell {
    width: min(100% - 20px, 720px);
    padding: 18px 0;
  }

  .topbar {
    flex-direction: column;
    padding: 18px;
  }

  .wallet-strip {
    grid-template-columns: 1fr;
  }

  .wallet-strip div {
    border-right: 0;
    border-bottom: 1px solid var(--line);
    padding: 0 0 10px;
  }

  .wallet-strip div:last-child {
    border-bottom: 0;
    padding-bottom: 0;
  }

  .grid,
  .diagnostics-grid,
  .recent-layout,
  .split,
  .actions,
  .token-selection-toolbar {
    grid-template-columns: 1fr;
  }

  .flow-steps {
    grid-template-columns: repeat(3, minmax(64px, 1fr));
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .control-panel {
    grid-row: auto;
  }
}`;
export const frontendJs = `const form = document.querySelector("#sweepForm");
const healthStatus = document.querySelector("#healthStatus");
const previewButton = document.querySelector("#previewButton");
const cancelPreviewButton = document.querySelector("#cancelPreviewButton");
const sweepButton = document.querySelector("#sweepButton");
const previewOutput = document.querySelector("#previewOutput");
const previewState = document.querySelector("#previewState");
const jobOutput = document.querySelector("#jobOutput");
const jobState = document.querySelector("#jobState");
const recentSweepsOutput = document.querySelector("#recentSweepsOutput");
const recentSweepsState = document.querySelector("#recentSweepsState");
const walletConnection = document.querySelector("#walletConnection");
const walletAuth = document.querySelector("#walletAuth");
const walletMode = document.querySelector("#walletMode");
const walletAddressFingerprint = document.querySelector("#walletAddressFingerprint");
const walletMnemonicEncryption = document.querySelector("#walletMnemonicEncryption");
const walletRuntimeUnlock = document.querySelector("#walletRuntimeUnlock");
const tradingMode = document.querySelector("#tradingMode");
const executionBoundary = document.querySelector("#executionBoundary");
const walletReadiness = document.querySelector("#walletReadiness");
const walletStatusError = document.querySelector("#walletStatusError");
const walletStatusMeta = document.querySelector("#walletStatusMeta");
const refreshWalletButton = document.querySelector("#refreshWalletButton");
const quoteProvidersOutput = document.querySelector("#quoteProvidersOutput");
const allSourceChainsInput = document.querySelector("#allSourceChains");
const intentModeInputs = Array.from(form.querySelectorAll('input[name="intentMode"]'));
const intentModeStatus = document.querySelector("#intentModeStatus");
const sweepModeInputs = Array.from(form.querySelectorAll('input[name="sweepMode"]'));
const destinationChainInput = form.querySelector('[name="destinationChainId"]');
const destinationSymbolInput = form.querySelector('[name="destinationSymbol"]');
const externalTokenEvidenceConsentInput = form.elements.namedItem("externalTokenEvidenceConsent");
const nativeSymbolByDestinationChain = ${nativeSymbolByChainJson};
const chainNamesById = ${chainNamesByIdJson};
const agentWalletBalanceDiscoveryByChain = ${balanceDiscoveryByChainJson};
const registryOutput = document.querySelector("#registryOutput");
const doctorOutput = document.querySelector("#doctorOutput");
const opsOutput = document.querySelector("#opsOutput");
const sweepConsentDialog = document.querySelector("#sweepConsentDialog");
const sweepConsentBindings = document.querySelector("#sweepConsentBindings");
const cancelSweepConsentButton = document.querySelector("#cancelSweepConsentButton");
const confirmSweepConsentButton = document.querySelector("#confirmSweepConsentButton");
const clientRequestTimeoutMs = 20000;
const tokenSelectionPageSize = 80;

let activeJobId = "";
let pollingTimer = 0;
let jobPollBusy = false;
let hasExecutablePreview = false;
let agentWalletExecutionReady = false;
let requestBusy = false;
let walletStatusBusy = false;
let previewIntentToken = "";
let previewIntentExpiresAtUnixSeconds = 0;
let previewIntentExpiryTimer = 0;
let activePreviewJobId = "";
let previewAttemptSequence = 0;
let previewRequestActive = false;
let currentAttemptKey = "";
let previewTokenSelection = null;
let previewTokenSelectionQuery = "";
let previewTokenSelectionPage = 0;
let selectedPreviewTokenIds = new Set();
let confirmedPreview = null;
let confirmedPreviewSettings = null;
let lastJobMarkup = "";
let recentJobs = [];
let selectedRecentJobId = "";
let recentDetailsMarkup = "";
let sweepConsentResolver = null;
void refreshHealth();
syncIntentModeControls();
syncSweepModeControls();
syncDestinationSymbol();
syncAllSourceChains();
void refreshAgentWalletStatus();
void refreshQuoteProvidersStatus();
void refreshTokenRegistryStatus();
void refreshDoctorStatus();
void refreshOpsSnapshot();
void refreshActiveJob();
void refreshRecentSweeps();
syncChainCoverageNotes();
previewButton.addEventListener("click", () => void previewSweep());
cancelPreviewButton.addEventListener("click", () => void cancelActivePreviewJobFromUi());
sweepButton.addEventListener("click", () => void submitJob());
refreshWalletButton.addEventListener("click", () => void refreshAgentWalletStatus());
cancelSweepConsentButton?.addEventListener("click", () => closeSweepConsentDialog(false));
confirmSweepConsentButton?.addEventListener("click", () => {
  if (!agentWalletExecutionReady || !hasExecutablePreview || previewIntentExpired()) {
    clearExecutablePreview("Expired");
    closeSweepConsentDialog(false);
    return;
  }
  closeSweepConsentDialog(true);
});
sweepConsentDialog?.addEventListener("cancel", (event) => {
  event.preventDefault();
  closeSweepConsentDialog(false);
});
sweepConsentDialog?.addEventListener("close", () => {
  if (sweepConsentResolver) {
    closeSweepConsentDialog(false);
  }
});
destinationChainInput?.addEventListener("change", () => {
  syncDestinationSymbol();
  previewTokenSelection = null;
  clearExecutablePreview("Stale");
});
sweepModeInputs.forEach((input) => {
  input.addEventListener("change", () => {
    syncSweepModeControls();
    previewTokenSelection = null;
    clearExecutablePreview("Mode changed");
  });
});
form.querySelectorAll('[name="sourceChainIds"], [name="nativeGasFundingChainIds"]').forEach((input) => {
  input.addEventListener("change", () => {
    syncChainCoverageNotes();
    previewTokenSelection = null;
    clearExecutablePreview("Stale");
  });
});

function handlePreviewTokenSelectionChange(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return;
  }
  if (target.matches("[data-preview-token-filter]")) {
    applyPreviewTokenFilter(target.value);
    return;
  }
  if (event.type === "input") {
    return;
  }
  if (target.matches("[data-preview-token-selection-all]")) {
    const visibleInputs = previewTokenSelectionInputs()
      .filter((input) => !input.closest("[data-preview-token-row]")?.hidden);
    for (const input of visibleInputs) {
      input.checked = target.checked;
      const id = input.getAttribute("data-preview-token-selection");
      if (id) {
        if (target.checked) {
          selectedPreviewTokenIds.add(id);
        } else {
          selectedPreviewTokenIds.delete(id);
        }
      }
    }
    syncPreviewTokenSelectionControls();
    clearExecutablePreview("Selection changed - update Preview");
    return;
  }
  if (target.matches("[data-preview-token-selection-batch]")) {
    for (const token of previewTokenSelection?.tokens || []) {
      if (target.checked) {
        selectedPreviewTokenIds.add(token.id);
      } else {
        selectedPreviewTokenIds.delete(token.id);
      }
    }
    rerenderPreviewTokenSelection();
    clearExecutablePreview("Selection changed - update Preview");
    return;
  }
  if (target.matches("[data-preview-token-selection]")) {
    const id = target.getAttribute("data-preview-token-selection");
    if (id) {
      if (target.checked) {
        selectedPreviewTokenIds.add(id);
      } else {
        selectedPreviewTokenIds.delete(id);
      }
    }
    syncPreviewTokenSelectionControls();
    clearExecutablePreview("Selection changed - update Preview");
  }
}
previewOutput.addEventListener("input", handlePreviewTokenSelectionChange);
previewOutput.addEventListener("change", handlePreviewTokenSelectionChange);
previewOutput.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const pageButton = target.closest("[data-preview-token-page]");
  if (!(pageButton instanceof HTMLButtonElement)) return;
  const direction = pageButton.getAttribute("data-preview-token-page");
  previewTokenSelectionPage += direction === "next" ? 1 : -1;
  rerenderPreviewTokenSelection();
});
jobOutput.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const button = target.closest("[data-recover-id]");
  if (!(button instanceof HTMLElement)) return;
  void recoverJob(button.dataset.recoverId || "");
});
recentSweepsOutput.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  const jobButton = target.closest("[data-job-id]");
  if (jobButton instanceof HTMLElement) {
    void selectRecentJob(jobButton.dataset.jobId || "");
    return;
  }

  const recoverButton = target.closest("[data-recover-id]");
  if (recoverButton instanceof HTMLElement) {
    void recoverJob(recoverButton.dataset.recoverId || "");
    return;
  }

  const cancelButton = target.closest("[data-cancel-stale-id]");
  if (cancelButton instanceof HTMLElement) {
    void cancelStaleJob(cancelButton.dataset.cancelStaleId || "");
  }
});
if (externalTokenEvidenceConsentInput instanceof HTMLInputElement) {
  externalTokenEvidenceConsentInput.checked = false;
}
window.addEventListener("pagehide", () => {
  cancelActivePreviewJobOnPageHide();
  clearExecutablePreview("Closed");
});
form.addEventListener("input", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.name === "intentMode") {
    previewTokenSelection = null;
    syncIntentModeControls();
    clearExecutablePreview("Input mode changed");
    return;
  }
  if (target === allSourceChainsInput) {
    return;
  }
  if (target instanceof HTMLInputElement && target.matches("[data-preview-token-selection]")) {
    clearExecutablePreview("Selection changed - update Preview");
    return;
  }
  previewTokenSelection = null;
  syncAllSourceChains();
  syncDestinationSymbol();
  clearExecutablePreview("Stale");
});

allSourceChainsInput?.addEventListener("change", () => {
  const checked = allSourceChainsInput instanceof HTMLInputElement && allSourceChainsInput.checked;
  form.querySelectorAll('input[name="sourceChainIds"]').forEach((input) => {
    if (input instanceof HTMLInputElement) {
      input.checked = checked;
    }
  });
  previewTokenSelection = null;
  syncAllSourceChains();
  syncChainCoverageNotes();
  clearExecutablePreview("Source chains changed");
});

function syncAllSourceChains() {
  if (!(allSourceChainsInput instanceof HTMLInputElement)) {
    return;
  }
  const sourceInputs = Array.from(form.querySelectorAll('input[name="sourceChainIds"]'))
    .filter((input) => input instanceof HTMLInputElement);
  const selectedCount = sourceInputs.filter((input) => input.checked).length;
  allSourceChainsInput.checked = sourceInputs.length > 0 && selectedCount === sourceInputs.length;
  allSourceChainsInput.indeterminate = selectedCount > 0 && selectedCount < sourceInputs.length;
}

function selectedSweepMode() {
  const checked = form.querySelector('input[name="sweepMode"]:checked');
  return checked instanceof HTMLInputElement && checked.value === "single-destination"
    ? "single-destination"
    : "per-chain-native";
}

function selectedIntentMode() {
  const checked = form.querySelector('input[name="intentMode"]:checked');
  return checked instanceof HTMLInputElement && checked.value === "manual" ? "manual" : "describe";
}

function syncIntentModeControls() {
  const describeMode = selectedIntentMode() === "describe";
  form.querySelectorAll("[data-describe-control]").forEach((field) => {
    if (!(field instanceof HTMLElement)) return;
    field.hidden = !describeMode;
    field.querySelectorAll("input, select, textarea").forEach((control) => {
      if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
        control.disabled = requestBusy || !describeMode;
      }
    });
  });
  form.querySelectorAll("[data-manual-control]").forEach((field) => {
    if (!(field instanceof HTMLElement)) return;
    field.hidden = describeMode;
    field.querySelectorAll("input, select, textarea").forEach((control) => {
      if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
        control.disabled = requestBusy || describeMode;
      }
    });
  });
  for (const input of intentModeInputs) {
    if (input instanceof HTMLInputElement) {
      input.disabled = requestBusy;
    }
  }
  if (intentModeStatus) {
    intentModeStatus.textContent = describeMode
      ? "Describe mode is active. Manual route controls are hidden and disabled."
      : "Manual controls are active. The description field is hidden and disabled.";
  }
  syncSweepModeControls();
}

function isPerChainNativeMode() {
  return selectedSweepMode() === "per-chain-native";
}

function syncSweepModeControls() {
  const perChainNative = isPerChainNativeMode();
  const manualMode = selectedIntentMode() === "manual";
  form.querySelectorAll("[data-destination-field]").forEach((field) => {
    if (field instanceof HTMLElement) {
      field.hidden = !manualMode || perChainNative;
    }
  });
  if (destinationChainInput instanceof HTMLSelectElement) {
    destinationChainInput.disabled = requestBusy || !manualMode || perChainNative;
  }
  if (destinationSymbolInput instanceof HTMLSelectElement) {
    destinationSymbolInput.disabled = requestBusy || !manualMode || perChainNative;
  }
  syncDestinationSymbol();
  syncActionButtons();
}

function syncDestinationSymbol() {
  if (isPerChainNativeMode()) {
    return;
  }
  if (!(destinationChainInput instanceof HTMLSelectElement) || !(destinationSymbolInput instanceof HTMLSelectElement)) {
    return;
  }
  const symbol = nativeSymbolByDestinationChain[destinationChainInput.value];
  if (!symbol) {
    Array.from(destinationSymbolInput.options).forEach((option) => {
      option.disabled = false;
    });
    return;
  }
  destinationSymbolInput.value = symbol;
  Array.from(destinationSymbolInput.options).forEach((option) => {
    option.disabled = option.value !== symbol;
  });
}

function syncChainCoverageNotes() {
  renderChainCoverageNote("sourceChainIds", "#sourceChainCoverageNote", "source chain");
  renderChainCoverageNote("nativeGasFundingChainIds", "#fundingChainCoverageNote", "gas funding chain");
}

function renderChainCoverageNote(inputName, noteSelector, label) {
  const note = document.querySelector(noteSelector);
  if (!(note instanceof HTMLElement)) {
    return;
  }
  const selected = Array.from(form.querySelectorAll(\`input[name="\${inputName}"]:checked\`))
    .map((input) => input instanceof HTMLInputElement ? input.value : "")
    .filter(Boolean);
  const externalRequired = selected.filter((chainId) => agentWalletBalanceDiscoveryByChain[chainId] === false);
  if (externalRequired.length === 0) {
    note.textContent = \`Selected \${label}s are covered by Agent Wallet balance discovery.\`;
    return;
  }
  const chains = externalRequired.map((chainId) => chainLabel(Number(chainId))).join(", ");
  note.textContent = \`\${externalRequired.length} selected \${label}\${externalRequired.length === 1 ? "" : "s"} need an extra read-only token scan before all visible assets can enter Preview: \${chains}.\`;
}

async function refreshHealth() {
  try {
    const health = await getJson("/health");
    healthStatus.textContent = health.ok ? "API online" : "API issue";
    healthStatus.classList.toggle("ok", Boolean(health.ok));
  } catch (error) {
    healthStatus.textContent = "API offline";
    healthStatus.classList.remove("ok");
  }
}

function formatOptionalBooleanStatus(value, trueLabel, falseLabel) {
  if (value === true) return trueLabel;
  if (value === false) return falseLabel;
  return "unknown";
}

function formatWalletMode(value) {
  if (value === "byok") return "BYOK";
  if (value === "server-wallet" || value === "server") return "Server wallet";
  if (value === "eoa") return "EOA";
  return "unknown";
}

async function refreshAgentWalletStatus() {
  walletStatusBusy = true;
  walletConnection.textContent = "Checking wallet";
  walletAuth.textContent = "unknown";
  walletMode.textContent = "unknown";
  walletAddressFingerprint.textContent = "unknown";
  walletMnemonicEncryption.textContent = "unknown";
  walletRuntimeUnlock.textContent = "unknown";
  tradingMode.textContent = "unknown";
  executionBoundary.textContent = "unknown";
  walletReadiness.textContent = "checking";
  walletStatusError.textContent = "Checking MetaMask Agent Wallet connection.";
  walletStatusMeta.textContent = "Checking now.";
  syncActionButtons();
  try {
    const status = await getJson("/agent-wallet/status");
    walletConnection.textContent = status.walletConnected ? "connected" : "unavailable";
    walletAuth.textContent = status.authenticated ? "authenticated" : "not authenticated";
    walletMode.textContent = formatWalletMode(status.walletMode);
    walletAddressFingerprint.textContent = status.activeAddressFingerprint || "unavailable";
    walletMnemonicEncryption.textContent = formatOptionalBooleanStatus(
      status.mnemonicEncrypted,
      "encrypted",
      "not encrypted",
    );
    walletRuntimeUnlock.textContent = formatOptionalBooleanStatus(
      status.runtimeUnlockConfigured,
      "configured",
      "missing",
    );
    tradingMode.textContent = status.tradingMode;
    executionBoundary.textContent = status.executionBoundary || "unknown";
    walletReadiness.textContent = status.executionReady ? "ready" : "blocked";
    agentWalletExecutionReady = Boolean(status.executionReady);
    walletStatusError.textContent = status.executionReady
      ? ""
      : formatAgentWalletBlockers(status.blockers);
    walletStatusMeta.textContent = renderAgentWalletStatusMeta(status);
  } catch (error) {
    walletConnection.textContent = "unavailable";
    walletAuth.textContent = "not authenticated";
    walletMode.textContent = "unknown";
    walletAddressFingerprint.textContent = "unavailable";
    walletMnemonicEncryption.textContent = "unknown";
    walletRuntimeUnlock.textContent = "unknown";
    tradingMode.textContent = "unknown";
    executionBoundary.textContent = "unknown";
    walletReadiness.textContent = "blocked";
    agentWalletExecutionReady = false;
    walletStatusError.textContent = formatAgentWalletStatusError(error);
    walletStatusMeta.textContent = "Last check failed.";
  } finally {
    walletStatusBusy = false;
    syncActionButtons();
  }
}

async function refreshQuoteProvidersStatus() {
  try {
    const result = await getJson("/quote-providers/status");
    const providers = Array.isArray(result.providers) ? result.providers : [];
    quoteProvidersOutput.innerHTML = renderQuoteProviderStatus(providers);
  } catch (error) {
    quoteProvidersOutput.innerHTML = \`<div class="error">Quote provider status error: \${escapeHtml(errorMessage(error))}</div>\`;
  }
}

function renderQuoteProviderStatus(providers) {
  if (!providers.length) {
    return \`<div class="empty-state">No quote providers reported.</div>\`;
  }
  return \`<div class="steps">\${providers.map((provider) => {
    const enabled = provider.enabled ? "enabled" : "disabled";
    const configured = provider.configured ? "configured" : "not configured";
    const executionMode = provider.executionMode === "quote-only" ? "quote-only" : "unavailable";
    return \`<div class="row">
      <strong>\${escapeHtml(provider.provider)}</strong> · \${escapeHtml(executionMode)} · \${escapeHtml(enabled)} · \${escapeHtml(configured)}<br>
      \${escapeHtml(provider.description || "")}
    </div>\`;
  }).join("")}</div>\`;
}

async function refreshTokenRegistryStatus() {
  try {
    const result = await getJson("/registry");
    registryOutput.innerHTML = renderTokenRegistryStatus(result);
  } catch (error) {
    registryOutput.innerHTML = \`<div class="error">Token registry status error: \${escapeHtml(errorMessage(error))}</div>\`;
  }
}

async function refreshDoctorStatus() {
  try {
    const result = await getJson("/doctor");
    doctorOutput.innerHTML = renderDoctorStatus(result);
  } catch (error) {
    doctorOutput.innerHTML = \`<div class="error">Setup doctor error: \${escapeHtml(errorMessage(error))}</div>\`;
  }
}

async function refreshOpsSnapshot() {
  try {
    const result = await getJson("/ops/snapshot");
    opsOutput.innerHTML = renderOpsSnapshot(result);
  } catch (error) {
    opsOutput.innerHTML = \`<div class="error">Operations snapshot error: \${escapeHtml(errorMessage(error))}</div>\`;
  }
}

function renderOpsSnapshot(result) {
  const active = result?.activeJob || { present: false };
  const metrics = result?.metrics || {};
  const jobs = metrics.jobs || {};
  const providers = metrics.quoteProviders || {};
  const rows = [
    ["Active job", active.present ? active.status || "active" : "none"],
    ["Recovery action", active.present ? active.recoveryAction || "wait" : "none"],
    ["Needs attention", active.present ? String(Boolean(active.needsAttention)) : "false"],
    ["Has quote IDs", active.present ? String(Boolean(active.hasQuoteIds)) : "false"],
    ["Has polling IDs", active.present ? String(Boolean(active.hasPollingIds)) : "false"],
    ["Error count", active.present ? String(Number(active.errorCount || 0)) : "0"],
    ["Total jobs", String(Number(jobs.total || 0))],
    ["Active jobs", String(Number(jobs.active || 0))],
    ["MetaMask provider enabled", String(Number(providers.enabled || 0))],
  ];
  const className = active.present && active.needsAttention ? "row attention" : "row notice";
  const heading = active.present ? "Active sweep state detected" : "No active sweep";
  return \`<div class="\${className}"><strong>\${escapeHtml(heading)}</strong></div>\${definitionList(rows)}\`;
}

function renderDoctorStatus(result) {
  const checks = Array.isArray(result?.checks) ? result.checks : [];
  if (!checks.length) {
    return \`<div class="empty-state">No setup checks reported.</div>\`;
  }
  const headingClass = result?.ok ? "notice" : "error";
  const heading = result?.ok ? "Setup checks passed" : "Setup needs attention";
  return \`<div class="row \${headingClass}"><strong>\${heading}</strong></div>
  <details class="preview-technical-details"><summary>Operator diagnostics</summary>
  \${renderDoctorLiveSummary(result?.live)}
  <div class="steps">\${checks.map((check) => renderDoctorCheck(check)).join("")}</div></details>\`;
}

function renderDoctorLiveSummary(live) {
  if (!live || typeof live !== "object") {
    return "";
  }
  const status = typeof live.status === "string" ? live.status : "unknown";
  const className = live.ready ? "notice" : status === "warn" ? "attention" : "error";
  const rows = [
    ["Ready", Boolean(live.ready) ? "yes" : "no"],
    ["Status", status],
    ["Next action", safeDoctorScalar(live.nextAction)],
    ["Mode", safeDoctorScalar(live.sourceWalletExecutionMode)],
    ["Missing guards", safeDoctorEnvNameList(live.missing)],
    ["Empty guards", safeDoctorEnvNameList(live.empty)],
    ["Invalid guards", safeDoctorEnvNameList(live.invalid)],
    ["Storage blockers", Number.isFinite(Number(live.storageBlockerCount)) ? String(Number(live.storageBlockerCount)) : "unknown"],
    ["Hint", typeof live.safeHint === "string" ? live.safeHint : "none"],
  ];
  return \`<div class="row \${className}">
    <strong>Operator canary readiness</strong><br>
    Canary checks use local operator guards. Regular Preview does not request a wallet address or operator .env values.<br>
    \${definitionList(rows)}
  </div>\`;
}

function safeDoctorEnvNameList(values) {
  if (!Array.isArray(values)) {
    return "none";
  }
  const safeItems = values.filter((item) => typeof item === "string" && /^[A-Z0-9_]+$/.test(item));
  return safeItems.length ? safeItems.join(", ") : "none";
}

function safeDoctorScalar(value) {
  return value === null || ["string", "number", "boolean"].includes(typeof value)
    ? String(value)
    : "unknown";
}

function renderDoctorCheck(check) {
  const status = typeof check?.status === "string" ? check.status : "unknown";
  const className = status === "pass" ? "notice" : status === "warn" ? "attention" : "error";
  const details = renderSafeDoctorDetails(check?.details);
  return \`<div class="row \${className}">
    <strong>\${escapeHtml(check?.id || "setup-check")}</strong> - \${escapeHtml(status)}<br>
    \${escapeHtml(check?.message || "")}
    \${details}
  </div>\`;
}

function renderSafeDoctorDetails(details) {
  if (!details || typeof details !== "object") {
    return "";
  }
  const entries = Object.entries(details)
    .map(([key, value]) => [key, safeDoctorDetailValue(key, value)])
    .filter(([, value]) => value !== undefined);
  const hardening = renderDoctorStorageHardening(details.hardening);
  if (!entries.length && !hardening) {
    return "";
  }
  const scalarDetails = entries.length ? \`<dl class="kv compact">\${entries.map(([key, value]) => \`
    <dt>\${escapeHtml(key)}</dt><dd>\${escapeHtml(String(value))}</dd>
  \`).join("")}</dl>\` : "";
  return \`\${scalarDetails}\${hardening}\`;
}

function safeDoctorDetailValue(key, value) {
  if (key === "hardening") {
    return undefined;
  }
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
    return String(value);
  }
  if (["missing", "invalid", "requiredGuards"].includes(key) && Array.isArray(value)) {
    const safeItems = value.filter((item) =>
      typeof item === "string" && /^[A-Z0-9_]+$/.test(item)
    );
    return safeItems.length ? safeItems.join(", ") : "none";
  }
  return undefined;
}

function renderDoctorStorageHardening(hardening) {
  if (!hardening || typeof hardening !== "object") {
    return "";
  }
  const warningText = Array.isArray(hardening.warnings) && hardening.warnings.length
    ? hardening.warnings.filter((item) => typeof item === "string").join("; ")
    : "none";
  const rows = [
    ["Backup", hardening.atomicBackup],
    ["Lock", hardening.atomicLockPresent ? "present" : "absent"],
    ["Corrupt artifacts", hardening.atomicCorruptArtifactCount],
    ["SQLite WAL", hardening.sqliteWalPresent ? "present" : "absent"],
    ["SQLite SHM", hardening.sqliteShmPresent ? "present" : "absent"],
    ["SQLite rollback journal", hardening.sqliteJournalPresent ? "present" : "absent"],
    ["SQLite master journal", hardening.sqliteMasterJournalPresent ? "present" : "absent"],
    ["SQLite lock", hardening.sqliteLockPresent ? "present" : "absent"],
    ["SQLite index artifacts", hardening.sqliteIndexArtifactCount ?? 0],
    ["SQLite corrupt artifacts", hardening.sqliteCorruptArtifactCount ?? 0],
    ["Legacy jobs", hardening.legacyJobLog],
    ["Legacy audit", hardening.legacyAuditLog],
    ["Warnings", warningText],
  ].filter(([, value]) => value !== undefined && value !== null);

  if (!rows.length) {
    return "";
  }
  return \`<dl class="kv compact">
    <dt>Storage hardening</dt><dd>Safe artifact states only; file contents are not read or shown.</dd>
    \${rows.map(([key, value]) => \`<dt>\${escapeHtml(key)}</dt><dd>\${escapeHtml(String(value))}</dd>\`).join("")}
  </dl>\`;
}

function renderTokenRegistryStatus(result) {
  const metadata = result && typeof result === "object" ? result.metadata || {} : {};
  const signature = metadata.signature && typeof metadata.signature === "object" ? metadata.signature : {};
  const riskSummary = result && typeof result === "object" && result.riskSummary && typeof result.riskSummary === "object"
    ? result.riskSummary
    : {};
  const tokens = Array.isArray(result?.tokens) ? result.tokens : [];
  const visibleTokens = tokens.slice(0, 6);
  const hiddenCount = Math.max(0, tokens.length - visibleTokens.length);
  const signedByteLength = typeof signature.registryByteLength === "number"
    ? String(signature.registryByteLength)
    : "none";
  const signedAt = typeof signature.signedAtUnixSeconds === "number"
    ? new Date(signature.signedAtUnixSeconds * 1000).toISOString()
    : "none";
  const signatureNotice = signature.verified
    ? ""
    : '<div class="row notice">Registry signature is not configured. Only local reviewed registry entries are used.</div>';
  const riskSummaryText = [
    \`safe \${riskSummary.safe ?? 0}\`,
    \`unknown \${riskSummary.unknown ?? 0}\`,
    \`suspicious \${riskSummary.suspicious ?? 0}\`,
    \`spam \${riskSummary.spam ?? 0}\`,
    \`unsellable \${riskSummary.unsellable ?? 0}\`,
    \`executable \${riskSummary.executableByDefault ?? 0}\`,
    \`blocked \${riskSummary.blockedByDefault ?? 0}\`,
  ].join(", ");
  return \`<div class="kv">
    <dt>Source</dt><dd>\${escapeHtml(metadata.source || "unknown")}</dd>
    <dt>Token count</dt><dd>\${escapeHtml(String(metadata.tokenCount ?? tokens.length))}</dd>
    <dt>Risk summary</dt><dd>\${escapeHtml(riskSummaryText)}</dd>
    <dt>Signature</dt><dd>\${escapeHtml(signature.verified ? "verified" : "not configured")}</dd>
    <dt>Signature alg</dt><dd>\${escapeHtml(signature.alg || "none")}</dd>
    <dt>Signed bytes</dt><dd>\${escapeHtml(signedByteLength)}</dd>
    <dt>Signed at</dt><dd>\${escapeHtml(signedAt)}</dd>
  </div>
  <div class="steps">\${signatureNotice}\${visibleTokens.map((token) => \`<div class="row">
    \${registryTokenRiskBadge(token)}
    <strong>\${escapeHtml(token.symbol || "TOKEN")}</strong> - chain \${escapeHtml(String(token.chainId || "unknown"))}<br>
    \${escapeHtml(String(token.decimals ?? "unknown"))} decimals<br>
    \${escapeHtml(formatRegistryTokenRisk(token))}<br>
    \${escapeHtml(formatRegistryTokenGovernance(token))}
  </div>\`).join("") || '<div class="row notice">No safe tokens loaded.</div>'}
  \${hiddenCount > 0 ? \`<div class="row notice">\${hiddenCount} more registry entries hidden.</div>\` : ""}
  </div>\`;
}

function registryTokenRiskBadge(token) {
  const level = token.riskLevel || "safe";
  const executable = token.executableByDefault !== false && level === "safe";
  const className = executable ? "badge ok" : "badge warn";
  return \`<span class="\${className}">\${escapeHtml(level)} / \${escapeHtml(executable ? "executable" : "blocked")}</span><br>\`;
}

function formatRegistryTokenRisk(token) {
  const level = token.riskLevel || "safe";
  const executable = token.executableByDefault !== false && level === "safe";
  const reasonCount = Number.isSafeInteger(token.riskReasonCount) ? token.riskReasonCount : 0;
  return \`risk \${level}; default execution \${executable ? "yes" : "no"}; reviewed reasons \${reasonCount}\`;
}

function formatRegistryTokenGovernance(token) {
  const governance = token.governance && typeof token.governance === "object" ? token.governance : null;
  if (!governance) {
    return "governance missing";
  }
  const evidenceCount = Number.isSafeInteger(governance.evidenceCount) ? governance.evidenceCount : 0;
  return \`governance reviewed \${governance.reviewedAt || "unknown"}; reviewer \${governance.reviewerPresent ? "recorded" : "missing"}; evidence \${evidenceCount}; rollback \${governance.rollbackTriggerPresent ? "recorded" : "missing"}\`;
}

async function refreshActiveJob() {
  try {
    const result = await getJson("/jobs/active");
    if (!result.job) {
      activeJobId = "";
      jobState.textContent = "No active job";
      jobOutput.innerHTML = "No active sweep job found. You can preview or start a new sweep.";
      void refreshOpsSnapshot();
      return;
    }
    activeJobId = result.job.sweepId;
    renderJob(result.job, result.diagnostics, { notice: "Continuing previous sweep." });
    void refreshOpsSnapshot();
    void refreshRecentSweeps({ selectId: activeJobId });
    startPolling();
  } catch (error) {
    jobState.textContent = "Resume error";
    jobOutput.innerHTML = errorBlock(error);
  }
}

async function previewSweep() {
  const previewAttempt = ++previewAttemptSequence;
  previewRequestActive = true;
  activePreviewJobId = "";
  previewState.textContent = "Loading";
  try {
    const previewPayload = formPayload("preview", true, true);
    setBusy(true);
    const started = await postJson("/skills/sweep-dust/preview-jobs", previewPayload);
    const previewJobId = started.previewJob?.id || "";
    if (previewAttempt !== previewAttemptSequence) {
      await cancelPreviewJob(previewJobId);
      return;
    }
    activePreviewJobId = previewJobId;
    syncPreviewCancellationControl();
    const result = await pollPreviewJob(previewJobId, previewAttempt);
    if (previewAttempt !== previewAttemptSequence) {
      return;
    }
    const executableStepCount = result.preview.steps.length;
    previewState.textContent = executableStepCount ? "Routes ready" : "No executable routes";
    previewIntentToken = result.previewIntent?.token || "";
    previewIntentExpiresAtUnixSeconds = Number(result.previewIntent?.expiresAtUnixSeconds || 0);
    currentAttemptKey = "";
    previewTokenSelection = result.tokenSelection && Array.isArray(result.tokenSelection.tokens)
      ? result.tokenSelection
      : null;
    previewTokenSelectionQuery = "";
    previewTokenSelectionPage = 0;
    selectedPreviewTokenIds = new Set((previewTokenSelection?.tokens || []).map((token) => token.id));
    confirmedPreview = result.preview;
    confirmedPreviewSettings = result.settings;
    applyAutomaticPreviewSettings(result.settings);
    previewOutput.innerHTML = renderPreview(
      result.preview,
      result.previewIntent,
      result.settings,
      result.inventoryParity,
      previewTokenSelection,
      result.automaticSweepBounds,
    );
    syncPreviewTokenSelectionControls();
    hasExecutablePreview = executableStepCount > 0 && Boolean(previewIntentToken) && !previewIntentExpired();
    schedulePreviewIntentExpiry();
    syncActionButtons();
  } catch (error) {
    if (previewAttempt !== previewAttemptSequence) {
      return;
    }
    previewState.textContent = "Error";
    previewOutput.innerHTML = errorBlock(error);
    clearExecutablePreview("Error");
  } finally {
    if (previewAttempt === previewAttemptSequence) {
      activePreviewJobId = "";
      previewRequestActive = false;
      setBusy(false);
    }
  }
}

async function pollPreviewJob(previewJobId, previewAttempt) {
  if (typeof previewJobId !== "string" || !previewJobId) {
    throw new Error("Preview job did not start");
  }
  const deadline = Date.now() + 305000;
  let consecutivePollFailures = 0;
  while (Date.now() < deadline) {
    if (previewAttempt !== previewAttemptSequence) {
      throw new Error("Preview was cancelled. Retry a fresh Preview.");
    }
    let result;
    try {
      result = await getJson("/skills/sweep-dust/preview-jobs/" + encodeURIComponent(previewJobId));
      consecutivePollFailures = 0;
    } catch {
      consecutivePollFailures += 1;
      if (consecutivePollFailures >= 3) {
        await cancelPreviewJob(previewJobId);
        throw new Error("Preview connection was interrupted. Retry a fresh Preview.");
      }
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      continue;
    }
    if (previewAttempt !== previewAttemptSequence) {
      throw new Error("Preview was cancelled. Retry a fresh Preview.");
    }
    renderPreviewProgress(result.previewJob);
    if (result.previewJob?.status === "completed") {
      return result;
    }
    if (result.previewJob?.status === "failed") {
      const failure = result.previewJob?.failure || {};
      const message = typeof failure.error === "string" && failure.error
        ? failure.error
        : "Preview did not complete. Retry a fresh Preview.";
      const error = new Error(message);
      error.details = failure;
      throw error;
    }
    if (result.previewJob?.status === "cancelled") {
      throw new Error("Preview was cancelled. Retry a fresh Preview.");
    }
    await new Promise((resolve) => window.setTimeout(resolve, 700));
  }
  await cancelPreviewJob(previewJobId);

  throw new Error("Preview is still running. Retry a fresh Preview after checking Agent Wallet readiness.");
}

async function cancelPreviewJob(previewJobId) {
  if (typeof previewJobId !== "string" || !previewJobId) {
    return;
  }
  try {
    await postJson("/skills/sweep-dust/preview-jobs/" + encodeURIComponent(previewJobId) + "/cancel", {});
  } catch {
    // The job may already be terminal; the bounded client error remains safe.
  }
}

async function cancelActivePreviewJobFromUi() {
  if (!previewRequestActive) {
    return;
  }
  const previewJobId = activePreviewJobId;
  previewAttemptSequence += 1;
  previewRequestActive = false;
  activePreviewJobId = "";
  clearExecutablePreview("Cancelled");
  previewState.textContent = "Cancelled";
  previewOutput.innerHTML = '<div class="steps"><div class="row notice">Preview cancelled. Run a fresh Preview when ready.</div></div>';
  setBusy(false);
  await cancelPreviewJob(previewJobId);
}

function cancelActivePreviewJobOnPageHide() {
  const previewJobId = activePreviewJobId;
  previewAttemptSequence += 1;
  previewRequestActive = false;
  activePreviewJobId = "";
  if (!previewJobId) {
    return;
  }
  void fetch("/skills/sweep-dust/preview-jobs/" + encodeURIComponent(previewJobId) + "/cancel", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: "{}",
    keepalive: true,
  }).catch(() => undefined);
}
function renderPreviewProgress(previewJob) {
  const progress = previewJob?.progress || {};
  const stage = String(progress.stage || "inventory").replaceAll("_", " ");
  const completedChains = Number(progress.completedSourceChainCount || 0);
  const totalChains = Number(progress.totalSourceChainCount || 0);
  const failedChains = Array.isArray(progress.failedSourceChainIds) ? progress.failedSourceChainIds.length : 0;
  const uncoveredChains = Array.isArray(progress.uncoveredSourceChainIds) ? progress.uncoveredSourceChainIds.length : 0;
  const processedChains = Math.min(totalChains, completedChains + failedChains + uncoveredChains);
  const completedCandidates = Number(progress.completedCandidateCount || 0);
  const totalCandidates = Number(progress.totalCandidateCount || 0);
  previewState.textContent = stage;
  const routes = totalCandidates ? "<br>Routes: " + escapeHtml(String(completedCandidates) + " of " + String(totalCandidates)) : "";
  const scanFailures = failedChains || uncoveredChains
    ? "<br>Ready: " + escapeHtml(String(completedChains)) +
      " | Failed: " + escapeHtml(String(failedChains)) +
      " | Unsupported: " + escapeHtml(String(uncoveredChains))
    : "";
  previewOutput.innerHTML = "<div class=\\\"steps\\\"><div class=\\\"row notice\\\"><strong>" + escapeHtml(stage) + "</strong><br>Processed: " + escapeHtml(String(processedChains) + " of " + String(totalChains)) + scanFailures + routes + "</div></div>";
}
async function submitJob() {
  if (previewIntentExpired()) {
    clearExecutablePreview("Expired");
    jobState.textContent = "Preview required";
    jobOutput.innerHTML = '<div class="steps"><div class="row notice">Run Preview again before starting a sweep. The previous preview intent expired.</div></div>';
    return;
  }

  jobState.textContent = "Checking preflight";
  try {
    const preflightBody = formPayload("preflight", false, false);
    preflightBody.previewIntentToken = previewIntentToken;
    const executeBody = formPayload("execute", false, false);
    setBusy(true);
    const preflight = await postJson("/sweeps/preflight", preflightBody);
    if (!preflight.ready) {
      jobState.textContent = "Preflight blocked";
      jobOutput.innerHTML = renderPreflight(preflight);
      handleAgentWalletPreflightBlock(preflight);
      return;
    }
    if (!await confirmSweepSubmission()) {
      jobState.textContent = "Not submitted";
      jobOutput.innerHTML = '<div class="steps"><div class="row notice">No swaps were submitted. This Preview remains available until it expires.</div></div>';
      return;
    }
    jobOutput.innerHTML = renderPreflight(preflight);
    jobState.textContent = "Submitting job";
    const result = await postJson("/jobs", executeBody);
    activeJobId = result.job.sweepId;
    renderJob(result.job);
    void refreshOpsSnapshot();
    void refreshRecentSweeps({ selectId: activeJobId });
    startPolling();
  } catch (error) {
    const code = error.details?.code;
    if (["PREVIEW_INTENT_REPLAYED", "PREVIEW_INTENT_EXPIRED", "PREVIEW_INTENT_INVALID"].includes(code)) {
      clearExecutablePreview("Run Preview again");
      jobState.textContent = "Preview required";
      jobOutput.innerHTML = \`\${errorBlock(error)}<div class="steps"><div class="row notice">Run Preview again before starting a different sweep.</div></div>\`;
      return;
    }
    if (error.details?.code === "ACTIVE_JOB_EXISTS" && error.details.activeJob) {
      activeJobId = error.details.activeJob.sweepId;
      renderJobSummary(error.details.activeJob, {
        notice: "Another sweep is already active. Resuming its status polling.",
      });
      void refreshOpsSnapshot();
      void refreshRecentSweeps({ selectId: activeJobId });
      startPolling();
      return;
    }
    jobState.textContent = "Error";
    jobOutput.innerHTML = errorBlock(error);
  } finally {
    setBusy(false);
  }
}

function handleAgentWalletPreflightBlock(preflight) {
  const checks = Array.isArray(preflight.checks) ? preflight.checks : [];
  const agentWalletCheck = checks.find((check) => check.id === "agent-wallet");
  if (!agentWalletCheck || agentWalletCheck.status !== "block") {
    return;
  }
  agentWalletExecutionReady = false;
  walletReadiness.textContent = "blocked";
  walletStatusError.textContent = \`\${agentWalletUnavailableMessage()} \${agentWalletRecoveryHint()}\`;
  clearExecutablePreview("Blocked");
}

function startPolling() {
  window.clearInterval(pollingTimer);
  pollingTimer = window.setInterval(() => void pollJob(), 2500);
  void pollJob();
}

function formPayload(surface, deriveAutomaticBounds = false, includeTokenSelection = false) {
  const forPreview = surface === "preview";
  const forExecute = surface === "execute";
  const data = sweepFormData();
  const describeMode = selectedIntentMode() === "describe";
  const naturalIntent = describeMode ? String(data.get("intent") || "").trim() : "";
  const externalTokenEvidenceConsent = forPreview && externalTokenEvidenceConsentGranted();
  const riskMode = forPreview
    ? externalTokenEvidenceConsent ? "include-unknown" : "safe-only"
    : confirmedPreviewSettings?.riskMode === "include-unknown" ? "include-unknown" : "safe-only";
  if (forPreview && externalTokenEvidenceConsentInput instanceof HTMLInputElement) {
    externalTokenEvidenceConsentInput.checked = false;
  }
  if (forPreview && describeMode) {
    if (!naturalIntent) {
      throw new Error("Describe the sweep intent before preview.");
    }
    const payload = {
      intent: naturalIntent,
      riskMode,
      externalTokenEvidenceConsent,
      ...(deriveAutomaticBounds
        ? { autoNativeGasReserveUsd: true }
        : {}),
    };
    applyChangedOrdinaryIntentSettings(payload, data);
    if (includeTokenSelection && previewTokenSelection) {
      const selectedTokenIds = [...selectedPreviewTokenIds];
      if (!selectedTokenIds.length) {
        throw new Error("Select at least one token before updating the Preview.");
      }
      payload.previewTokenSelectionContextId = previewTokenSelection.selectionContextId;
      payload.selectedPreviewTokenIds = selectedTokenIds;
    }
    return payload;
  }
  const sourceChainIds = data.getAll("sourceChainIds")
    .map(String)
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isSafeInteger(item) && item > 0);
  const nativeGasFundingChainIds = data.getAll("nativeGasFundingChainIds")
    .map(String)
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isSafeInteger(item) && item > 0);
  if (!sourceChainIds.length) {
    throw new Error("Select at least one source chain before preview.");
  }
  const sweepMode = selectedSweepMode();
  const destinationChainId = Number(data.get("destinationChainId"));
  if (sweepMode === "single-destination" && (!Number.isSafeInteger(destinationChainId) || destinationChainId <= 0)) {
    throw new Error("Select a destination chain before preview.");
  }
  const payload = {
    sweepMode,
    ...(!forExecute && naturalIntent ? { intent: naturalIntent } : {}),
    ...(forPreview ? { externalTokenEvidenceConsent } : {}),
    sourceChainIds,
    ...(nativeGasFundingChainIds.length > 0 ? { nativeGasFundingChainIds } : {}),
    ...(sweepMode === "single-destination"
      ? {
          destinationChainId,
          destinationSymbol: String(data.get("destinationSymbol")),
        }
      : {}),
    minDustUsdPerToken: String(data.get("minDustUsdPerToken")),
    maxDustUsdPerToken: String(data.get("maxDustUsdPerToken")),
    minNetProfitUsd: String(data.get("minNetProfitUsd")),
    maxFeePerOperationUsd: String(data.get("maxFeePerOperationUsd")),
    allowUneconomicSwaps: data.get("allowUneconomicSwaps") === "on",
    nativeGasReserveUsd: String(data.get("nativeGasReserveUsd")),
    ...(sweepMode === "single-destination"
      ? {
          nativeMinBridgeUsd: String(data.get("nativeMinBridgeUsd")),
          destinationNativeTargetUsd: String(data.get("destinationNativeTargetUsd")),
          nativeSweepPercent: String(data.get("nativeSweepPercent")),
        }
      : {}),
    maxSlippagePercent: String(data.get("maxSlippagePercent")),
    riskMode,
    ...(deriveAutomaticBounds
      ? { autoNativeGasReserveUsd: true }
      : {}),
  };

  if (includeTokenSelection && previewTokenSelection) {
    const selectedTokenIds = [...selectedPreviewTokenIds];
    if (!selectedTokenIds.length) {
      throw new Error("Select at least one token before updating the Preview.");
    }
    payload.previewTokenSelectionContextId = previewTokenSelection.selectionContextId;
    payload.selectedPreviewTokenIds = selectedTokenIds;
  }

  if (forExecute) {
    currentAttemptKey = currentAttemptKey || newAttemptIdempotencyKey(payload);
    payload.idempotencyKey = currentAttemptKey;
    payload.previewIntentToken = previewIntentToken;
    payload.consent = "EXECUTE_REAL_SWAPS";
    payload.waitForMfa = data.get("waitForMfa") === "on";
  }

  return payload;
}

function sweepFormData() {
  const data = new FormData(form);
  for (const control of form.querySelectorAll("[data-manual-control] input[name], [data-manual-control] select[name]")) {
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement) || !control.disabled) continue;
    if (control instanceof HTMLInputElement) {
      if ((control.type === "checkbox" || control.type === "radio") && !control.checked) continue;
      data.append(control.name, control.value);
      continue;
    }
    if (control instanceof HTMLSelectElement) {
      for (const option of Array.from(control.selectedOptions)) {
        data.append(control.name, option.value);
      }
    }
  }
  return data;
}

function externalTokenEvidenceConsentGranted() {
  return externalTokenEvidenceConsentInput instanceof HTMLInputElement && externalTokenEvidenceConsentInput.checked;
}

function applyChangedOrdinaryIntentSettings(payload, data) {
  const defaults = {
    maxDustUsdPerToken: "100",
    maxFeePerOperationUsd: "1",
    maxSlippagePercent: "${DEFAULT_MAX_SLIPPAGE_PERCENT}",
  };
  const fields = Object.keys(defaults);
  for (const field of fields) {
    const value = String(data.get(field) || "").trim();
    if (value && value !== defaults[field]) {
      payload[field] = value;
    }
  }
}

function applyAutomaticPreviewSettings(settings) {
  if (!settings || typeof settings !== "object") {
    return;
  }
  if (typeof settings.sweepMode === "string") {
    const modeInput = form.querySelector(\`input[name="sweepMode"][value="\${settings.sweepMode}"]\`);
    if (modeInput instanceof HTMLInputElement) {
      modeInput.checked = true;
    }
  }
  if (Array.isArray(settings.sourceChainIds)) {
    const selected = new Set(settings.sourceChainIds.map((chainId) => String(chainId)));
    form.querySelectorAll('input[name="sourceChainIds"]').forEach((input) => {
      if (input instanceof HTMLInputElement) {
        input.checked = selected.has(input.value);
      }
    });
  }
  if (Array.isArray(settings.nativeGasFundingChainIds)) {
    const selected = new Set(settings.nativeGasFundingChainIds.map((chainId) => String(chainId)));
    form.querySelectorAll('input[name="nativeGasFundingChainIds"]').forEach((input) => {
      if (input instanceof HTMLInputElement) {
        input.checked = selected.has(input.value);
      }
    });
  }
  if (destinationChainInput instanceof HTMLSelectElement && settings.destinationChainId !== undefined) {
    destinationChainInput.value = String(settings.destinationChainId);
  }
  if (destinationSymbolInput instanceof HTMLSelectElement && typeof settings.destinationSymbol === "string") {
    destinationSymbolInput.value = settings.destinationSymbol;
  }
  const fields = [
    "minDustUsdPerToken",
    "maxDustUsdPerToken",
    "minNetProfitUsd",
    "nativeGasReserveUsd",
    "maxSlippagePercent",
  ];
  for (const field of fields) {
    const input = form.elements.namedItem(field);
    const value = settings && settings[field];
    if (input instanceof HTMLInputElement && typeof value === "string" && value) {
      input.value = value;
    }
  }
  const feeInput = form.elements.namedItem("maxFeePerOperationUsd");
  const feeValue = settings.maxFeePerOperationUsd || settings.maxGasAndFeesUsd;
  if (feeInput instanceof HTMLInputElement && typeof feeValue === "string" && feeValue) {
    feeInput.value = feeValue;
  }
  const cleanupInput = form.elements.namedItem("allowUneconomicSwaps");
  if (cleanupInput instanceof HTMLInputElement) {
    cleanupInput.checked = settings.allowUneconomicSwaps === true;
  }
  syncSweepModeControls();
  syncAllSourceChains();
  syncChainCoverageNotes();
  syncDestinationSymbol();
}

function tokenFilterLines(value) {
  return value
    .split(/[\\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function clearExecutablePreview(stateLabel) {
  closeSweepConsentDialog(false);
  hasExecutablePreview = false;
  previewIntentToken = "";
  previewIntentExpiresAtUnixSeconds = 0;
  confirmedPreview = null;
  confirmedPreviewSettings = null;
  window.clearTimeout(previewIntentExpiryTimer);
  currentAttemptKey = "";
  previewState.textContent = stateLabel;
  syncActionButtons();
}

function schedulePreviewIntentExpiry() {
  window.clearTimeout(previewIntentExpiryTimer);
  if (!previewIntentExpiresAtUnixSeconds) {
    return;
  }
  const delayMilliseconds = Math.max(0, previewIntentExpiresAtUnixSeconds * 1000 - Date.now());
  previewIntentExpiryTimer = window.setTimeout(() => {
    if (previewIntentExpired()) {
      clearExecutablePreview("Expired");
    }
  }, delayMilliseconds + 250);
}

function previewIntentExpired() {
  return Boolean(previewIntentExpiresAtUnixSeconds) &&
    Date.now() >= previewIntentExpiresAtUnixSeconds * 1000;
}

function newAttemptIdempotencyKey(payload) {
  const base = [
    payload.sweepMode,
    payload.sourceChainIds.join("-"),
    payload.destinationChainId || "",
    payload.destinationSymbol || "",
    payload.minDustUsdPerToken,
    payload.maxDustUsdPerToken,
    payload.minNetProfitUsd,
    payload.maxFeePerOperationUsd,
    payload.nativeGasReserveUsd,
    payload.nativeMinBridgeUsd || "",
    payload.destinationNativeTargetUsd || "",
    payload.nativeSweepPercent || "",
    payload.slippagePercent,
    payload.maxSlippagePercent,
  ].join(":");
  return \`sweep-ui:\${Date.now()}:\${hashText(base)}:\${randomSuffix()}\`;
}

function randomSuffix() {
  const bytes = new Uint32Array(1);
  globalThis.crypto?.getRandomValues?.(bytes);
  return (bytes[0] || Math.floor(Math.random() * 0xffffffff)).toString(16);
}

function hashText(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function renderTokenSelection(selection) {
  if (!selection || !Array.isArray(selection.tokens) || !selection.tokens.length) {
    return "";
  }
  const filteredTokens = selection.tokens.filter((token) => tokenSelectionSearchText(token).includes(previewTokenSelectionQuery));
  const pageCount = Math.max(1, Math.ceil(filteredTokens.length / tokenSelectionPageSize));
  previewTokenSelectionPage = Math.min(Math.max(0, previewTokenSelectionPage), pageCount - 1);
  const pageStart = previewTokenSelectionPage * tokenSelectionPageSize;
  const pageTokens = filteredTokens.slice(pageStart, pageStart + tokenSelectionPageSize);
  const tokenRows = pageTokens.map((token) => {
    const symbol = String(token.symbol || "unknown");
    const chain = chainLabel(token.chainId);
    const amount = String(token.amountHuman || "0");
    const valueUsd = String(token.valueUsd || "0");
    const status = tokenAdmissionStatus(token);
    const assetKind = token?.assetKind === "native" ? "native route" : "ERC-20";
    const searchText = tokenSelectionSearchText(token);
    return '<label class="row check token-selection-row" data-preview-token-row data-preview-token-search="' + escapeHtml(searchText) + '">' +
      '<input type="checkbox" data-preview-token-selection="' + escapeHtml(token.id) + '"' +
      (selectedPreviewTokenIds.has(token.id) ? ' checked' : '') + '>' +
      '<span class="token-selection-copy"><strong>' + escapeHtml(symbol) + '</strong> on ' + escapeHtml(chain) +
      ' - ' + escapeHtml(assetKind) + ' - ' + escapeHtml(status) +
      ' · #' + escapeHtml(token.tokenFingerprint || "unavailable") +
      ' · ' + escapeHtml(amount) + ' · ' + escapeHtml(valueUsd) + ' USD</span></label>';
  });
  return '<section class="steps" data-preview-token-section aria-labelledby="tokenSelectionHeading">' +
    '<div class="row token-selection-toolbar"><span class="token-selection-summary"><strong id="tokenSelectionHeading">Tokens</strong>' +
    '<span data-preview-token-count>' + selectedPreviewTokenIds.size + ' of ' + selection.tokens.length + ' selected</span></span>' +
    '<label class="check"><input type="checkbox" data-preview-token-selection-all> Select visible</label>' +
    '<label class="check"><input type="checkbox" data-preview-token-selection-batch> Select all batch</label></div>' +
    '<label class="token-selection-search">Search<input type="search" data-preview-token-filter placeholder="Token, chain, or fingerprint" autocomplete="off" value="' + escapeHtml(previewTokenSelectionQuery) + '"></label>' +
    '<div class="row token-selection-summary">Showing ' + (filteredTokens.length ? pageStart + 1 : 0) + '-' +
    Math.min(pageStart + tokenSelectionPageSize, filteredTokens.length) + ' of ' + filteredTokens.length +
    ' matching · page ' + (previewTokenSelectionPage + 1) + ' of ' + pageCount +
    '<button type="button" data-preview-token-page="previous"' + (previewTokenSelectionPage === 0 ? ' disabled' : '') + '>Previous</button>' +
    '<button type="button" data-preview-token-page="next"' + (previewTokenSelectionPage + 1 >= pageCount ? ' disabled' : '') + '>Next</button></div>' +
    '<div class="token-selection-list" data-preview-token-list>' + tokenRows.join("") + '</div></section>';
}

function tokenSelectionSearchText(token) {
  return [
    token.symbol || "unknown",
    chainLabel(token.chainId),
    token.amountHuman || "0",
    token.valueUsd || "0",
    tokenAdmissionStatus(token),
    token.assetKind === "native" ? "native route" : "ERC-20",
    token.tokenFingerprint || "",
  ].join(" ").toLocaleLowerCase();
}

function tokenAdmissionStatus(token) {
  if (token?.admission === "AUTO_ELIGIBLE") {
    return "ready";
  }
  if (token?.admission === "HARD_BLOCKED") {
    return "blocked";
  }
  return "unavailable";
}

function previewSweepMode(preview, settings) {
  const value = preview?.policyScope?.sweepMode || settings?.sweepMode;
  if (value === "single-destination" || value === "per-chain-native") {
    return value;
  }
  return "unknown";
}

function formatSweepMode(value) {
  if (value === "unknown") {
    return "Unknown mode";
  }
  return value === "per-chain-native" ? "Keep on each chain" : "Collect to one chain";
}

function formatPreviewDestination(preview, sweepMode) {
  if (sweepMode === "per-chain-native") {
    return "Native token on each selected source chain";
  }
  return preview?.destination
    ? \`\${preview.destination.symbol} on \${chainLabel(preview.destination.chainId)}\`
    : "unknown";
}

function formatEvmNativeAmountFromRaw(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,77})$/.test(value)) {
    return "unknown";
  }
  try {
    const raw = BigInt(value);
    const scale = 10n ** 18n;
    const whole = raw / scale;
    const fraction = (raw % scale).toString().padStart(18, "0").replace(/0+$/, "");
    return fraction ? \`\${whole}.\${fraction}\` : whole.toString();
  } catch {
    return "unknown";
  }
}

function formatPreviewExpectedReceive(step) {
  const symbol = typeof step?.buySymbol === "string" && step.buySymbol ? step.buySymbol : "asset";
  const expected = formatEvmNativeAmountFromRaw(step?.expectedBuyAmountRaw);
  const minimum = formatEvmNativeAmountFromRaw(step?.minBuyAmountRaw);
  if (expected === "unknown" || minimum === "unknown") {
    return "Unavailable";
  }
  return \`\${expected} \${symbol} expected · \${minimum} \${symbol} minimum\`;
}

function formatApprovalDestinationScope(policyScope, sweepMode) {
  if (sweepMode === "per-chain-native") {
    return "source-chain native tokens only";
  }
  if (sweepMode === "unknown") {
    return "unknown";
  }
  return policyScope
    ? \`\${policyScope.destinationSymbol} on \${chainLabel(policyScope.destinationChainId)}\`
    : "unknown";
}

function formatMaxFeePerOperation(settings) {
  return settings?.maxFeePerOperationUsd || settings?.maxGasAndFeesUsd || "unknown";
}

function formatPreviewMaximumTotalOutflow(preview) {
  const amount = preview?.guardModePolicy?.recommendedOutflowLimitUsd;
  return typeof amount === "string" && amount ? \`\${amount} USD\` : "Unavailable";
}

function formatSweepDustServiceFee(preview) {
  const serviceFee = preview?.guardModePolicy?.serviceFee;
  return serviceFee?.enabled === false && serviceFee.bps === "0" && serviceFee.capUsd === "0"
    ? "Disabled (0 bps; 0 USD cap)"
    : "Not safely disabled - do not execute";
}

function consentBindingRows(preview, settings) {
  const sweepMode = previewSweepMode(preview, settings);
  const routeFees = preview.totals?.feeBreakdown?.aggregateRouteFeesUsd || preview.totals?.estimatedFeesUsd || "unavailable";
  return [
    ["Source wallet fingerprint", preview.sourceAddressFingerprint || "unavailable"],
    ["Source chains", formatChainList(preview.policyScope?.sourceChainIds)],
    ["Destination", formatPreviewDestination(preview, sweepMode)],
    ["Operations", safeCount(preview.steps?.length)],
    ["Skipped", safeCount(preview.skipped?.length)],
    ["Selected assets value", (preview.totals?.grossUsd || "unavailable") + " USD"],
    ["Max total sweep", settings.maxTotalSweepUsd ? settings.maxTotalSweepUsd + " USD" : "Unavailable"],
    ["Maximum total outflow", formatPreviewMaximumTotalOutflow(preview)],
    ["Estimated route fees", routeFees + " USD"],
    ["Max fee per operation", formatMaxFeePerOperation(settings) + " USD"],
    ["Sweep Dust service fee", formatSweepDustServiceFee(preview)],
    ["Cleanup loss", formatPreviewCleanupLoss(preview)],
    ["Max slippage", (settings.maxSlippagePercent || settings.slippagePercent || "unknown") + "%"],
    ["Allow uneconomic cleanup", settings.allowUneconomicSwaps === true ? "Yes" : "No"],
    ["Preview expires", previewIntentExpiresAtUnixSeconds ? formatUnixDateTime(previewIntentExpiresAtUnixSeconds) : "missing"],
  ];
}

function consentAssetAlias(item) {
  if (typeof item?.tokenFingerprint === "string" && /^[a-f0-9]{16}$/.test(item.tokenFingerprint)) {
    return \`asset \${item.tokenFingerprint}\`;
  }
  const chainId = Number.isSafeInteger(Number(item?.chainId)) && Number(item.chainId) > 0
    ? Number(item.chainId)
    : Number(item?.sourceChainId);
  return Number.isSafeInteger(chainId) && chainId > 0
    ? \`native asset on \${chainLabel(chainId)}\`
    : "native asset";
}

function consentReviewHtml(preview, settings) {
  const steps = Array.isArray(preview?.steps) ? preview.steps : [];
  const skipped = Array.isArray(preview?.skipped) ? preview.skipped : [];
  if (steps.length + skipped.length > 512) {
    return "";
  }
  const operationRows = steps.map((step, index) => {
    const sourceChainId = Number.isSafeInteger(step.sourceChainId) ? step.sourceChainId : step.chainId;
    const destinationChainId = Number.isSafeInteger(step.destinationChainId) ? step.destinationChainId : step.chainId;
    const route = \`\${chainLabel(sourceChainId)} -> \${chainLabel(destinationChainId)}\`;
    const approval = step.requiresApproval === true ? "Provider-managed approval required" : "No approval reported";
    const slippage = typeof step.slippagePercent === "string"
      ? \`\${step.slippagePercent}%\`
      : \`\${settings?.maxSlippagePercent || settings?.slippagePercent || "unknown"}% maximum\`;
    return \`<div class="row">
      <strong>Operation \${escapeHtml(index + 1)} · \${escapeHtml(step.sellSymbol)} (\${escapeHtml(consentAssetAlias(step))}) -> \${escapeHtml(step.buySymbol)}</strong><br>
      \${escapeHtml(route)} · \${escapeHtml(step.sellAmountHuman)} \${escapeHtml(step.sellSymbol)} · \${escapeHtml(step.estimatedUsdValue)} USD<br>
      Expected receive: \${escapeHtml(formatPreviewExpectedReceive(step))}<br>
      Fees: \${escapeHtml(step.estimatedFeesUsd)} USD · Slippage: \${escapeHtml(slippage)} · \${escapeHtml(approval)}
    </div>\`;
  });
  const skippedRows = skipped.map((item, index) => \`<div class="row">
    <strong>Skipped \${escapeHtml(index + 1)} · \${escapeHtml(item.symbol)} (\${escapeHtml(consentAssetAlias(item))}) on \${escapeHtml(chainLabel(item.chainId))}</strong><br>
    \${escapeHtml(skippedAssetStatusLabel(item))}: \${escapeHtml(blockedReasonLabel(item.diagnosticCode))}
  </div>\`);
  return \`\${definitionList(consentBindingRows(preview, settings))}
    <div class="row notice"><strong>Sequential, non-atomic batch</strong><br>Operations run one at a time. A later failure does not roll back an earlier confirmed operation.</div>
    \${renderExecutionGroups(preview.executionGroups)}
    <section aria-label="Reviewed operations"><h3>Operations (\${escapeHtml(steps.length)})</h3><div class="steps">\${operationRows.join("") || '<div class="row">None</div>'}</div></section>
    <section aria-label="Reviewed skipped assets"><h3>Skipped assets (\${escapeHtml(skipped.length)})</h3><div class="steps">\${skippedRows.join("") || '<div class="row">None</div>'}</div></section>\`;
}

function formatPreviewCleanupLoss(preview) {
  const cleanupCostUsd = preview?.totals?.expectedCleanupCostUsd ?? preview?.totals?.cleanupCostUsd;
  return typeof cleanupCostUsd === "string" && cleanupCostUsd ? cleanupCostUsd + " USD" : "Not separately reported";
}

function confirmSweepSubmission() {
  if (
    !confirmedPreview ||
    !confirmedPreviewSettings ||
    !hasExecutablePreview ||
    !agentWalletExecutionReady ||
    previewIntentExpired() ||
    !(sweepConsentDialog instanceof HTMLDialogElement) ||
    !(sweepConsentBindings instanceof HTMLElement) ||
    !(confirmSweepConsentButton instanceof HTMLButtonElement)
  ) {
    return Promise.resolve(false);
  }
  closeSweepConsentDialog(false);
  const reviewHtml = consentReviewHtml(confirmedPreview, confirmedPreviewSettings);
  if (!reviewHtml) {
    return Promise.resolve(false);
  }
  sweepConsentBindings.innerHTML = reviewHtml;
  confirmSweepConsentButton.disabled = !agentWalletExecutionReady;
  return new Promise((resolve) => {
    sweepConsentResolver = resolve;
    sweepConsentDialog.showModal();
    cancelSweepConsentButton?.focus();
  });
}

function closeSweepConsentDialog(confirmed) {
  const resolver = sweepConsentResolver;
  sweepConsentResolver = null;
  if (sweepConsentDialog instanceof HTMLDialogElement && sweepConsentDialog.open) {
    sweepConsentDialog.close(confirmed ? "confirmed" : "cancelled");
  }
  if (resolver) {
    resolver(confirmed === true);
  }
}

function renderPreview(preview, previewIntent, settings, inventoryParity, tokenSelection, automaticSweepBounds) {
  const sweepMode = previewSweepMode(preview, settings);
  const notices = [
    renderFreshApprovalNotice(preview, previewIntent, settings),
  ];
  const feeBreakdown = preview.totals.feeBreakdown;
  const feeRows = feeBreakdown?.reportingMode === "agent_wallet_components"
    ? [
        ["MetaMask fee", \`\${feeBreakdown.metamaskServiceFeeUsd} USD\`],
        ["Gas / bridge fees", \`\${feeBreakdown.networkAndBridgeFeesUsd} USD\`],
      ]
    : [
        ["Fee components", "MetaMask service fee and network / bridge fees are not separately reported by Agent Wallet"],
      ];
  const rows = [
    ["Mode", formatSweepMode(sweepMode)],
    ["Source wallet", preview.sourceAddressFingerprint || "unavailable"],
    ["Destination", formatPreviewDestination(preview, sweepMode)],
    ["Source chains", formatChainList(preview.policyScope?.sourceChainIds)],
    ["Selected assets value", \`\${preview.totals.grossUsd || "unknown"} USD\`],
    ["Operations ready", String(preview.steps.length)],
    ["Skipped", String(preview.skipped.length)],
    ["Maximum total outflow", formatPreviewMaximumTotalOutflow(preview)],
    ["Sweep Dust service fee", formatSweepDustServiceFee(preview)],
    ["Max fee per operation", \`\${formatMaxFeePerOperation(settings)} USD\`],
    ["Estimated route fees", \`\${preview.totals.feeBreakdown?.aggregateRouteFeesUsd || preview.totals.estimatedFeesUsd} USD (Agent Wallet aggregate)\`],
    ["Expected net", \`\${preview.totals.expectedNetUsd} USD\`],
  ];
  const technicalRows = [
    ["Dust max", \`\${settings?.maxDustUsdPerToken || "unknown"} USD\`],
    ...feeRows,
    ["Max slippage", \`\${settings?.maxSlippagePercent || settings?.slippagePercent || "unknown"}%\`],
    ["Gas kept on each chain", \`\${settings?.nativeGasReserveUsd || "unknown"} USD per source chain\`],
    ["Gas funding chains", formatChainList(preview.policyScope?.nativeGasFundingChainIds || settings?.nativeGasFundingChainIds)],
    ["Reviewed route scope", formatApprovalDestinationScope(preview.policyScope, sweepMode)],
    ["Token scope", formatPolicyTokenScope(preview.policyScope?.allowedTokens)],
    ["Dust min", \`\${settings?.minDustUsdPerToken || "unknown"} USD\`],
    ["Min native bridge", \`\${settings?.nativeMinBridgeUsd || "unknown"} USD\`],
    ["Destination native target", \`\${settings?.destinationNativeTargetUsd || "unknown"} USD\`],
    ["Native sweep percent", \`\${settings?.nativeSweepPercent || "unknown"}%\`],
    ["Source network groups", String(Array.isArray(preview.executionGroups) ? preview.executionGroups.length : 0)],
    ["Preview expires", previewIntent ? formatUnixTime(previewIntent.expiresAtUnixSeconds) : "missing"],
  ];
  const stepRows = preview.steps.map((step) => {
    const stepLabel = step.type === "gas_top_up"
      ? "Gas top-up"
      : step.type === "native_bridge"
        ? "Native bridge"
        : step.type === "bridge"
          ? "Bridge"
          : "Swap";
    const route = Number.isSafeInteger(step.sourceChainId) && Number.isSafeInteger(step.destinationChainId)
      ? \`route \${chainLabel(step.sourceChainId)} -> \${chainLabel(step.destinationChainId)}\`
      : \`on \${chainLabel(step.chainId)}\`;
    return \`<div class="row">
      <strong>\${escapeHtml(stepLabel)}: \${escapeHtml(step.sellSymbol)} -> \${escapeHtml(step.buySymbol)}</strong> \${escapeHtml(route)}<br>
      Amount: \${escapeHtml(step.sellAmountHuman)} \${escapeHtml(step.sellSymbol)} · value \${escapeHtml(step.estimatedUsdValue)} USD · fees \${escapeHtml(step.estimatedFeesUsd)} USD<br>
      Expected receive: \${escapeHtml(formatPreviewExpectedReceive(step))}<br>
      \${renderStepExplanation(step, settings)}
    </div>\`;
  });
  const skippedRows = preview.skipped.map((item) =>
    \`<div class="row">
      <strong>\${escapeHtml(item.symbol)} \${escapeHtml(skippedAssetStatusLabel(item))}</strong>: \${escapeHtml(blockedReasonLabel(item.diagnosticCode))}
      <div class="skip-explanation"><strong>Action:</strong> \${escapeHtml(renderSkippedOperatorAction(item))}</div>
      <div class="skip-explanation">\${escapeHtml(renderSkippedReasonHint(item))}</div>
      <div class="skip-explanation">\${escapeHtml(renderSkippedDiagnosticHint(item))}</div>
    </div>\`,
  );
  const routeDetails = stepRows.length || skippedRows.length
    ? \`<details class="preview-technical-details"><summary>Route details</summary>\${renderExecutionGroups(preview.executionGroups)}<div class="steps">\${[...stepRows, ...skippedRows].join("")}</div></details>\`
    : "";
  return \`\${notices.join("")}\${renderScanCoverage(preview.scanCoverage)}\${definitionList(rows)}\${renderTokenSelection(tokenSelection)}\${renderBlockedReasonSummary(preview.skipped)}\${routeDetails}<details class="preview-technical-details"><summary>Technical details</summary>\${renderInventoryParity(inventoryParity)}\${definitionList(technicalRows)}</details>\`;
}

function skippedAssetStatusLabel(item) {
  return item?.admission === "HARD_BLOCKED" ? "blocked" : "unavailable";
}

function renderScanCoverage(coverage) {
  if (!coverage || !Array.isArray(coverage.requestedChainIds)) {
    return "";
  }
  if (coverage.complete === true) {
    return "";
  }
  const completed = Array.isArray(coverage.completedChainIds) ? coverage.completedChainIds : [];
  const failed = Array.isArray(coverage.failedChainIds) ? coverage.failedChainIds : [];
  const uncovered = Array.isArray(coverage.uncoveredChainIds) ? coverage.uncoveredChainIds : [];
  const rows = [
    ["Scanned networks", \`\${completed.length} / \${coverage.requestedChainIds.length}\`],
    ["Failed networks", failed.length ? formatChainList(failed) : "None"],
    ["Not covered", uncovered.length ? formatChainList(uncovered) : "None"],
  ];
  const title = "Source network scan incomplete";
  const action = "Execution is blocked. Networks marked Not covered could not provide a complete ERC-20 inventory, so no tokens from them are assumed to be absent. Remove those networks from the source selection to continue with the covered networks, or configure a supported read-only discovery path and create a fresh Preview.";
  return \`<div class="row notice"><strong>\${escapeHtml(title)}</strong><br>\${escapeHtml(action)}\${definitionList(rows)}</div>\`;
}

function renderExecutionGroups(groups) {
  if (!Array.isArray(groups) || groups.length === 0) {
    return "";
  }
  const rows = groups.map((group) => {
    const batchMessage = group.batchStatus === "ready_when_supported"
      ? \`\${safeCount(group.batchCandidateStepCount)} token swaps are queued on this network.\`
      : group.batchStatus === "single_candidate"
        ? "One same-network token swap is queued."
        : "Routes are queued on this network.";
    const dependencyMessage = Number(group.gasTopUpStepCount) > 0
      ? \` Gas top-up runs first for \${safeCount(group.gasTopUpStepCount)} dependency.\`
      : "";
    return \`<div class="row">
      <strong>\${escapeHtml(chainLabel(group.sourceChainId))}</strong><br>
      \${escapeHtml(safeCount(group.tokenStepCount))} token route(s), \${escapeHtml(safeCount(group.stepCount))} total operation(s). \${escapeHtml(batchMessage + dependencyMessage)}
    </div>\`;
  });
  return \`<div class="steps"><div class="row notice"><strong>Grouped by source network</strong><br>Each network keeps its own ordered queue. A failed network does not hide the status of the others.</div>\${rows.join("")}</div>\`;
}

function renderInventoryParity(inventoryParity) {
  if (!inventoryParity || inventoryParity.redacted !== true) {
    return "";
  }
  const rows = [
    ["Assets from Agent Wallet", safeCount(inventoryParity.agentWalletInventoryCount)],
    ["ERC-20 assets", safeCount(inventoryParity.agentWalletErc20Count)],
    ["Native balances", safeCount(inventoryParity.agentWalletNativeCount)],
    ["Preview balances", safeCount(inventoryParity.previewBalanceCount)],
    ["Executable routes", safeCount(inventoryParity.previewExecutableStepCount)],
    ["Skipped items", safeCount(inventoryParity.previewBlockedCount)],
    ["Inventory gap", safeCount(inventoryParity.inventoryCoverageDelta)],
  ];
  const groups = inventoryParity.blockedReasonGroups && typeof inventoryParity.blockedReasonGroups === "object"
    ? inventoryParity.blockedReasonGroups
    : {};
  const groupRows = [
    ["Unsafe token risk", groups.unsafeGoPlus],
    ["Liquidity evidence missing", groups.noLiquidityEvidence],
    ["Exact amount unavailable", groups.rawBalanceUnavailable],
    ["No executable quote", groups.noQuote],
    ["Route or limit blocked", groups.policyOrCaps],
    ["Gas kept on chain", groups.gasReserveProtected],
    ["Not profitable", groups.notProfitable],
    ["Execution validation", groups.execution],
    ["Unsupported", groups.unsupported],
  ].filter(([, value]) => Number(value) > 0);
  const groupList = groupRows.length
    ? '<ul class="preflight-hints">' + groupRows.map(([label, value]) => '<li>' + escapeHtml(label) + ': ' + escapeHtml(safeCount(value)) + '</li>').join("") + '</ul>'
    : '<div class="muted">No grouped skipped routes reported.</div>';
  const detailList = renderInventoryParityDiagnosticDetails(inventoryParity.blockedDiagnosticDetails);
  return '<div class="row notice">' +
    '<strong>Inventory coverage</strong><br>' +
    definitionList(rows) +
    groupList +
    detailList +
    '<div class="muted">Aggregate counts only; token addresses, symbols, raw reasons, quote handles, provider payloads, and wallet secrets are not shown here.</div>' +
  '</div>';
}

function renderInventoryParityDiagnosticDetails(details) {
  if (!details || typeof details !== "object") {
    return "";
  }
  const rows = [];
  for (const [group, buckets] of Object.entries(details)) {
    if (!buckets || typeof buckets !== "object") {
      continue;
    }
    for (const [bucket, value] of Object.entries(buckets)) {
      if (Number(value) <= 0) {
        continue;
      }
      rows.push([inventoryParityDetailLabel(group, bucket), value]);
    }
  }
  if (!rows.length) {
    return "";
  }
  return '<div class="muted">Bounded diagnostic details</div><ul class="preflight-hints">' +
    rows.map(([label, value]) => '<li>' + escapeHtml(label) + ': ' + escapeHtml(safeCount(value)) + '</li>').join("") +
    '</ul>';
}

function inventoryParityDetailLabel(group, bucket) {
  const key = String(group) + "." + String(bucket);
  if (key === "rawBalanceUnavailable.readOnlyRawBalanceUnavailable") return "Exact amount not verified";
  if (key === "rawBalanceUnavailable.resolvedZeroRawBalance") return "Verified amount is zero";
  if (key === "rawBalanceUnavailable.decimalsUnavailable") return "Token unit data unavailable";
  if (key === "rawBalanceUnavailable.decimalsAndBalanceOfUnavailable") return "Token unit and amount data unavailable";
  if (key === "rawBalanceUnavailable.balanceOfUnavailable") return "Exact amount check unavailable";
  if (key === "rawBalanceUnavailable.deferredUntilQuote") return "Verified in quote Preview";
  if (key === "rawBalanceUnavailable.metadataResolverUnavailable") return "Token metadata check unavailable";
  if (key === "rawBalanceUnavailable.displayedAmountRoundsToZero") return "Displayed amount rounds to zero";
  if (key === "noQuote.insufficientNativeGas") return "Insufficient native gas";
  if (key === "noQuote.quoteUnavailable") return "Quote unavailable";
  if (key === "noQuote.agentWalletUnavailable") return "Agent Wallet unavailable";
  if (key === "noQuote.agentWalletTimeout") return "Agent Wallet quote timeout";
  if (key === "noQuote.agentWalletRateLimited") return "Agent Wallet rate limited";
  if (key === "noQuote.agentWalletCannotSell") return "Cannot sell right now";
  if (key === "noQuote.routeUnsupported") return "Route unsupported";
  if (key === "noQuote.liquidityUnavailable") return "Liquidity unavailable";
  if (key === "noQuote.agentWalletIdentityUnverified") return "Exact token identity not verified";
  if (key === "noQuote.agentWalletValidationFailed") return "Agent Wallet quote validation failed";
  if (key === "noQuote.agentWalletQuoteHandleMissing") return "Agent Wallet quote handle missing";
  if (key === "noQuote.agentWalletQuoteFailed") return "Agent Wallet quote failed";
  return String(bucket);
}

function safeCount(value) {
  return Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? String(Number(value)) : "0";
}
function renderFreshApprovalNotice(preview, previewIntent, settings) {
  return \`<div class="row notice">
    <strong>Preview ready</strong><br>
    Preview is read-only and never moves funds. Submit only after reviewing this immutable batch. One application confirmation covers this exact batch; Sweep Dust does not request separate per-operation confirmations.
  </div>\`;
}

function renderBlockedReasonSummary(skipped) {
  if (!Array.isArray(skipped) || skipped.length === 0) {
    return "";
  }
  const counts = new Map();
  for (const item of skipped) {
    const diagnostic = String(item?.diagnosticCode || "unknown");
    const label = blockedReasonLabel(diagnostic);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const rows = Array.from(counts.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, count]) =>
      \`<div class="row notice"><strong>\${escapeHtml(label)}</strong>: \${escapeHtml(String(count))} skipped item(s)<br>\${escapeHtml(blockedReasonCategorySummaryText(label))}</div>\`,
    )
    .join("");
  return \`<div class="steps skipped-summary"><div class="row notice"><strong>Skipped reason summary</strong><br>Grouped skipped categories show what is unavailable, uneconomical, or hard-blocked before the application batch confirmation.</div>\${rows}</div>\`;
}

function blockedReasonLabel(diagnostic) {
  const value = String(diagnostic || "").toLowerCase();
  if (value.includes("risk")) return "Token safety blocked";
  if (value.includes("liquidity")) return "Liquidity evidence missing";
  if (value.includes("balance") || value.includes("metadata")) return "Balance evidence missing";
  if (value.includes("native_gas")) return "Native gas blocked";
  if (value.includes("fee")) return "Fee limit blocked";
  if (value.includes("sweep_cap")) return "Selected value changed";
  if (value.includes("scope") || value.includes("route_quality")) return "Route safety blocked";
  if (value.includes("quote")) return "Executable quote unavailable";
  if (value.includes("profitable")) return "Not economical";
  if (value.includes("execution")) return "Execution readiness blocked";
  if (value.includes("unsupported")) return "Unsupported route";
  return "Other skipped reason";
}

function blockedReasonCategorySummaryText(label) {
  if (label === "Token safety blocked") return "Token registry or safety checks blocked one or more assets before batch confirmation.";
  if (label === "Liquidity evidence missing") return "Liquidity evidence was missing, so these assets stay untouched.";
  if (label === "Balance evidence missing") return "Exact balance or metadata evidence was missing, so these assets stay untouched.";
  if (label === "Native gas blocked") return "Native gas reserve or bounded top-up readiness blocked one or more source chains.";
  if (label === "Fee limit blocked") return "Estimated route fees exceeded the reviewed maximum fee per operation.";
  if (label === "Selected value changed") return "Selected assets changed after Preview; run a fresh Preview before confirmation.";
  if (label === "Route safety blocked") return "The route, destination, or allowlist was outside the reviewed Preview scope.";
  if (label === "Executable quote unavailable") return "No executable MetaMask Agent Wallet quote was accepted for these assets.";
  if (label === "Not economical") return "Estimated fees or minimum net output made these assets uneconomic under current settings.";
  if (label === "Execution readiness blocked") return "Execution validation or readiness checks blocked these assets before batch confirmation.";
  if (label === "Unsupported route") return "This reference build does not support these routes.";
  return "These assets were skipped before execution and remain untouched.";
}

function skippedDiagnosticSummaryText(diagnostic) {
  const value = String(diagnostic || "").toLowerCase();
  if (value === "policy_native_gas_top_up" || value === "no_quote_insufficient_native_gas") {
    return "Gas kept on chain or bounded top-up readiness blocks execution on at least one selected source chain.";
  }
  if (value === "policy_native_gas_top_up_quote_unavailable") {
    return "MetaMask executable native gas top-up quote is unavailable; execution remains blocked until a validated quote exists.";
  }
  if (value === "policy_native_gas_top_up_funding_reserve") {
    return "The selected funding chain cannot keep enough native gas after the buffered top-up and fees.";
  }
  if (value === "policy_native_gas_top_up_sweep_cap") {
    return "The gas top-up would exceed the value selected in this Preview.";
  }
  if (value === "policy_native_gas_top_up_fee_cap") {
    return "The native gas top-up route would exceed the maximum fee per operation.";
  }
  if (value === "policy_native_gas_top_up_route_quality") {
    return "The executable top-up route is outside the reviewed route-quality tolerance.";
  }
  if (value === "policy_native_gas_top_up_scope") {
    return "No safe native gas top-up route is inside the selected chain, token, and safety scope.";
  }
  if (value === "policy_fee_cap") {
    return "The route would exceed the maximum fee per operation. Increase that limit only after running a fresh Preview.";
  }
  if (value === "policy_native_reserve_protected") {
    return "Native balance is kept on the source chain because it is at or below the gas kept on that chain.";
  }
  if (value === "policy_sweep_cap") {
    return "The selected assets changed after this Preview. Run Preview again before confirming swaps.";
  }
  if (value === "policy_scope") {
    return "The chain, token, destination, or recipient no longer matches the reviewed Preview.";
  }
  if (value === "balance_raw_unavailable") {
    return "Agent Wallet found this asset, but the exact spendable amount could not be verified.";
  }
  if (value === "balance_zero_raw") {
    return "Agent Wallet found this asset, but the verified spendable amount is zero.";
  }
  if (value === "unsupported_destination_native") {
    return "Destination-chain native balance is already on the target network and is not swept.";
  }
  if (value === "policy_route_quality") {
    return "MetaMask executable quote is outside the reviewed route-quality tolerance.";
  }
  if (value === "no_quote_unavailable") {
    return "MetaMask executable quote is unavailable for this route.";
  }
  if (value === "quote_not_requested") {
    return "Inventory-only live scan did not request executable quotes because no single destination chain was selected.";
  }
  if (value === "no_quote_agent_wallet_unavailable") {
    return "MetaMask Agent Wallet quote service is unavailable or unauthenticated for this route.";
  }
  if (value === "no_quote_agent_wallet_timeout") {
    return "MetaMask Agent Wallet quote request timed out before a bounded quote handle was accepted.";
  }
  if (value === "no_quote_agent_wallet_rate_limited") {
    return "MetaMask Agent Wallet quote service rate-limited the read-only quote request.";
  }
  if (value === "no_quote_agent_wallet_cannot_sell") {
    return "MetaMask Agent Wallet reports this asset cannot be sold right now.";
  }
  if (value === "no_quote_route_unsupported") {
    return "MetaMask Agent Wallet does not currently expose an executable route for this token/chain pair.";
  }
  if (value === "no_quote_liquidity_unavailable") {
    return "MetaMask Agent Wallet could not find executable liquidity for this token and selected destination.";
  }
  if (value === "no_quote_agent_wallet_identity_unverified") {
    return "MetaMask Agent Wallet did not verify the exact token identity for this quote.";
  }
  if (value === "no_quote_agent_wallet_validation_failed") {
    return "MetaMask Agent Wallet rejected the quote parameters before returning an executable quote.";
  }
  if (value === "no_quote_agent_wallet_amount_validation_failed") {
    return "MetaMask Agent Wallet rejected the amount before returning an executable quote.";
  }
  if (value === "no_quote_agent_wallet_source_amount_validation_failed") {
    return "MetaMask Agent Wallet returned a source amount that failed Sweep Dust balance checks.";
  }
  if (value === "no_quote_agent_wallet_destination_amount_validation_failed") {
    return "MetaMask Agent Wallet returned destination/minimum output that failed Sweep Dust checks.";
  }
  if (value === "no_quote_agent_wallet_token_validation_failed") {
    return "MetaMask Agent Wallet could not validate the exact token for this quote.";
  }
  if (value === "no_quote_agent_wallet_option_validation_failed") {
    return "MetaMask Agent Wallet rejected one of the quote command options.";
  }
  if (value === "no_quote_agent_wallet_route_validation_failed") {
    return "MetaMask Agent Wallet returned a route that failed Sweep Dust binding checks.";
  }
  if (value === "no_quote_agent_wallet_fee_validation_failed") {
    return "MetaMask Agent Wallet returned fee data that failed Sweep Dust fee checks.";
  }
  if (value === "no_quote_agent_wallet_fee_usd_validation_failed") {
    return "MetaMask Agent Wallet returned fee data without bounded USD evidence.";
  }
  if (value === "no_quote_agent_wallet_network_fee_validation_failed") {
    return "MetaMask Agent Wallet returned network fee data that failed Sweep Dust fee checks.";
  }
  if (value === "no_quote_agent_wallet_network_fee_amount_validation_failed") {
    return "MetaMask Agent Wallet returned a network fee that Sweep Dust could not price safely.";
  }
  if (value === "no_quote_agent_wallet_network_fee_symbol_validation_failed") {
    return "MetaMask Agent Wallet returned a network fee symbol that failed Sweep Dust fee checks.";
  }
  if (value === "no_quote_agent_wallet_network_fee_shape_validation_failed") {
    return "MetaMask Agent Wallet returned network fee data in an unsupported shape.";
  }
  if (value === "no_quote_agent_wallet_gas_breakdown_validation_failed") {
    return "MetaMask Agent Wallet returned gas-included breakdown data that failed Sweep Dust checks.";
  }
  if (value === "no_quote_agent_wallet_fee_token_validation_failed") {
    return "MetaMask Agent Wallet returned fee-token data that failed Sweep Dust checks.";
  }
  if (value === "no_quote_agent_wallet_slippage_validation_failed") {
    return "MetaMask Agent Wallet returned slippage data that failed Sweep Dust binding checks.";
  }
  if (value === "no_quote_agent_wallet_candidate_set_validation_failed") {
    return "MetaMask Agent Wallet returned a quote candidate set that failed Sweep Dust checks.";
  }
  if (value === "no_quote_agent_wallet_output_validation_failed") {
    return "MetaMask Agent Wallet returned a quote shape that failed Sweep Dust binding checks.";
  }
  if (value === "no_quote_agent_wallet_security_warning") {
    return "MetaMask Agent Wallet returned a critical security warning, so this route stays non-executable.";
  }
  if (value === "no_quote_agent_wallet_quote_expired") {
    return "MetaMask Agent Wallet quote expired before it could become an executable Preview route.";
  }
  if (value === "no_quote_agent_wallet_quote_handle_missing") {
    return "MetaMask Agent Wallet quote output did not include an executable quote handle.";
  }
  if (value === "no_quote_agent_wallet_command_exception") {
    return "MetaMask Agent Wallet quote command hit a bounded exception category.";
  }
  if (value === "no_quote_agent_wallet_command_failed") {
    return "MetaMask Agent Wallet quote command failed without a safe service subreason.";
  }
  if (value === "no_quote_agent_wallet_failed") {
    return "MetaMask Agent Wallet quote command failed without a more specific safe diagnostic.";
  }
  if (value === "risk_not_executable") {
    return "Token registry or simulation risk blocks execution until reviewed safety evidence and a signed registry update exist.";
  }
  if (value === "not_profitable") {
    return "Fees or minimum net output make this dust uneconomic under reviewed settings.";
  }
  if (value === "execution") {
    return "Execution readiness or validation blocked this route inside the Agent Wallet boundary.";
  }
  if (value === "unsupported") {
    return "This reference build does not support the token, chain, or route shape.";
  }
  return "Review the bounded diagnostic and rerun Preview after intentional changes.";
}

function renderStepExplanation(step, settings) {
  const text = step.type === "gas_top_up"
    ? renderGasTopUpExplanation(step, settings)
    : step.type === "native_bridge"
      ? "Native bridge collects only verified surplus after keeping enough gas on the source chain."
      : step.type === "bridge"
        ? "Bridge execution stays inside the MetaMask Agent Wallet quote handle boundary; route changes require a fresh Preview and application batch confirmation."
        : "Swap execution stays inside the MetaMask Agent Wallet quote handle boundary; route changes require a fresh Preview and application batch confirmation.";
  return \`<div class="step-explanation">\${escapeHtml(text)}</div>\`;
}

function renderGasTopUpExplanation(step, settings) {
  const breakdown = step?.nativeGasTopUp;
  if (breakdown &&
    typeof breakdown.currentUsdValue === "string" &&
    typeof breakdown.reserveUsd === "string" &&
    typeof breakdown.reserveShortfallUsd === "string" &&
    typeof breakdown.bufferedTopUpUsd === "string" &&
    Number.isSafeInteger(breakdown.safetyBufferBps)) {
    const bufferPercent = breakdown.safetyBufferBps / 100;
    const postExecutionReserveUsd = typeof breakdown.postExecutionReserveUsd === "string"
      ? breakdown.postExecutionReserveUsd
      : breakdown.reserveUsd;
    const dependentFeesUsd = typeof breakdown.dependentFeesUsd === "string"
      ? breakdown.dependentFeesUsd
      : "0";
    const totalCap = breakdown.countsTowardTotalUsd === true
      ? "is included in the reviewed operation economics"
      : "does not change the selected dust value";
    const feeCap = breakdown.countsTowardFeeUsd === true
      ? "its route fee must stay within the maximum fee per operation"
      : "its route fee is not checked against that limit";
    return \`Gas top-up funds \${chainLabel(step.destinationChainId)} from \${chainLabel(step.sourceChainId)} before dust execution. Current native balance \${breakdown.currentUsdValue} USD; pre-execution target \${breakdown.reserveUsd} USD, including \${dependentFeesUsd} USD dependent fees; protected post-execution reserve \${postExecutionReserveUsd} USD; shortfall \${breakdown.reserveShortfallUsd} USD; buffer \${bufferPercent}%; buffered top-up \${breakdown.bufferedTopUpUsd} USD. The top-up \${totalCap}, and \${feeCap}.\`;
  }
  return \`Gas top-up funds \${chainLabel(step.destinationChainId)} from \${chainLabel(step.sourceChainId)} before dust execution; gas kept target \${settings?.nativeGasReserveUsd || "reviewed"} USD. The top-up value \${step.estimatedUsdValue} USD is bound to this Preview, and its \${step.estimatedFeesUsd} USD route fee must stay within the maximum fee per operation. It does not increase dust gross value or expected destination dust output.\`;
}
function renderSkippedReasonHint(item) {
  const code = String(item.code || "").toLowerCase();
  if (code === "risk") {
    return "Skipped by token registry or safety rules. It is not executable until deliberately reviewed and still passing safety checks.";
  }
  if (code === "policy") {
    return "Skipped by the reviewed route, limits, route-quality checks, or allowlist. Changing this requires a fresh Preview and application batch confirmation.";
  }
  if (code === "no_quote") {
    return "No executable MetaMask Agent Wallet quote was accepted for this route.";
  }
  if (code === "not_profitable") {
    return "Skipped because estimated fees or minimum net output make this dust uneconomic under the reviewed settings.";
  }
  if (code === "execution") {
    return "Skipped because the executable route did not satisfy validation or readiness checks inside the Agent Wallet boundary.";
  }
  return "Skipped before execution. Review the reason above, then rerun Preview if you intentionally change route, limit, or token settings.";
}

function renderSkippedOperatorAction(item) {
  const diagnostic = String(item.diagnosticCode || "").toLowerCase();
  if (diagnostic === "risk_not_executable") {
    return "Review token safety";
  }
  if (diagnostic === "balance_raw_unavailable" || diagnostic === "balance_zero_raw") {
    return "Refresh balances or RPC raw balance discovery";
  }
  if (
    diagnostic === "no_quote_insufficient_native_gas" ||
    diagnostic === "policy_native_gas_top_up" ||
    diagnostic === "policy_native_gas_top_up_scope" ||
    diagnostic === "policy_native_gas_top_up_quote_unavailable"
  ) {
    return "Plan bounded native gas top-up inside selected route";
  }
  if (diagnostic === "policy_fee_cap" || diagnostic === "policy_native_gas_top_up_fee_cap") {
    return "Adjust maximum fee";
  }
  if (diagnostic === "policy_native_reserve_protected" || diagnostic === "unsupported_destination_native") {
    return "Leave native balance untouched";
  }
  if (diagnostic === "policy_sweep_cap" || diagnostic === "policy_native_gas_top_up_sweep_cap") {
    return "Review selected assets";
  }
  if (diagnostic === "policy_scope" || diagnostic === "policy_native_gas_top_up_funding_reserve") {
    return "Run fresh Preview for selected chains and allowlists";
  }
  if (
    diagnostic === "policy_route_quality" ||
    diagnostic === "policy_native_gas_top_up_route_quality" ||
    diagnostic === "no_quote_unavailable" ||
    diagnostic === "quote_not_requested" ||
    diagnostic === "no_quote_agent_wallet_timeout" ||
    diagnostic === "no_quote_agent_wallet_rate_limited"
  ) {
    return "Wait or retry quote";
  }
  if (
    diagnostic === "no_quote_agent_wallet_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_option_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_output_validation_failed"
  ) {
    return "Inspect quote parameters";
  }
  if (diagnostic === "no_quote_agent_wallet_security_warning") {
    return "Leave asset untouched";
  }
  if (diagnostic === "no_quote_agent_wallet_candidate_set_validation_failed") {
    return "Retry quote";
  }
  if (diagnostic === "no_quote_agent_wallet_route_validation_failed") {
    return "Try another route";
  }
  if (diagnostic === "no_quote_agent_wallet_fee_validation_failed") {
    return "Inspect fee shape";
  }
  if (diagnostic === "no_quote_agent_wallet_network_fee_amount_validation_failed") {
    return "Wait for a priceable fee quote";
  }
  if (
    diagnostic === "no_quote_agent_wallet_fee_usd_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_network_fee_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_network_fee_symbol_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_network_fee_shape_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_gas_breakdown_validation_failed" ||
    diagnostic === "no_quote_agent_wallet_fee_token_validation_failed"
  ) {
    return "Inspect fee shape";
  }
  if (diagnostic === "no_quote_agent_wallet_slippage_validation_failed") {
    return "Review slippage";
  }
  if (diagnostic === "no_quote_agent_wallet_amount_validation_failed") {
    return "Raise dust threshold";
  }
  if (diagnostic === "no_quote_agent_wallet_source_amount_validation_failed") {
    return "Raise dust threshold";
  }
  if (diagnostic === "no_quote_agent_wallet_destination_amount_validation_failed") {
    return "Try another route";
  }
  if (diagnostic === "no_quote_agent_wallet_token_validation_failed") {
    return "Try another route";
  }
  if (diagnostic === "no_quote_agent_wallet_quote_handle_missing" || diagnostic === "no_quote_agent_wallet_command_exception" || diagnostic === "no_quote_agent_wallet_command_failed") {
    return "Inspect Agent Wallet quote surface";
  }
  if (diagnostic === "no_quote_agent_wallet_unavailable" || diagnostic === "no_quote_agent_wallet_failed") {
    return "Refresh Agent Wallet status";
  }
  if (
    diagnostic === "no_quote_agent_wallet_cannot_sell" ||
    diagnostic === "no_quote_route_unsupported" ||
    diagnostic === "no_quote_liquidity_unavailable" ||
    diagnostic === "no_quote_agent_wallet_identity_unverified"
  ) {
    return diagnostic === "no_quote_liquidity_unavailable"
      ? "Try another destination in Preview or leave dust untouched"
      : "Leave dust untouched until MetaMask supports the route";
  }
  if (diagnostic === "not_profitable") {
    return "Leave dust untouched";
  }
  if (diagnostic === "execution") {
    return "Inspect execution state";
  }
  if (diagnostic === "unsupported") {
    return "Keep unsupported";
  }
  return "Rerun Preview after changes";
}

function renderSkippedDiagnosticHint(item) {
  const diagnostic = String(item.diagnosticCode || "").toLowerCase();
  if (diagnostic === "policy_native_gas_top_up") {
    return "Fund native gas or allow the bounded top-up route on the affected source chain, then run Preview again before batch confirmation.";
  }
  if (diagnostic === "policy_native_gas_top_up_quote_unavailable") {
    return "MetaMask could not return an executable top-up quote. Retry Preview later.";
  }
  if (diagnostic === "policy_native_gas_top_up_funding_reserve") {
    return "Choose a funding chain with enough surplus to keep gas after the buffered top-up and fees, then rerun Preview.";
  }
  if (diagnostic === "policy_native_gas_top_up_sweep_cap") {
    return "Review selected assets and fee settings, then rerun Preview before batch confirmation.";
  }
  if (diagnostic === "policy_native_gas_top_up_fee_cap") {
    return "Increase the maximum fee only if the top-up cost still makes sense, then run Preview again.";
  }
  if (diagnostic === "policy_native_gas_top_up_route_quality") {
    return "The executable top-up route is outside the reviewed route-quality tolerance. Wait for a better MetaMask-validated route.";
  }
  if (diagnostic === "policy_native_gas_top_up_scope") {
    return "No native gas funding route is inside the reviewed source/destination scope. Select a safe funding chain and rerun Preview for fresh batch confirmation.";
  }
  if (diagnostic === "policy_fee_cap") {
    return "Increase the maximum fee only if the economics still make sense, then run Preview again for a fresh batch confirmation.";
  }
  if (diagnostic === "policy_native_reserve_protected") {
    return "This native balance is protected for source-chain gas. Lowering the reserve requires a fresh Preview and may make later transactions fail.";
  }
  if (diagnostic === "policy_sweep_cap") {
    return "Review selected assets, then rerun Preview before batch confirmation.";
  }
  if (diagnostic === "policy_route_quality") {
    return "The executable route is outside the reviewed route-quality tolerance. Wait for a better MetaMask quote.";
  }
  if (diagnostic === "policy_scope") {
    return "The token, chain, destination, or recipient is outside the reviewed safety scope. Change scope only through a fresh Preview and application batch confirmation.";
  }
  if (diagnostic === "balance_raw_unavailable") {
    return "The displayed Agent Wallet balance did not resolve to a reliable raw ERC-20 amount. Refresh balances or improve read-only RPC discovery; do not approve a route until a fresh Preview shows a positive raw amount.";
  }
  if (diagnostic === "balance_zero_raw") {
    return "The displayed Agent Wallet balance did not resolve to a positive raw ERC-20 amount. Refresh balances or RPC discovery; do not approve a route until a fresh Preview shows a positive raw amount.";
  }
  if (diagnostic === "policy_other") {
    return "A reviewed safety rule blocked this route. Review limits, allowlists, and route settings before requesting a fresh Preview.";
  }
  if (diagnostic === "not_profitable") {
    return "Fees exceed the reviewed dust economics. Lower fees, raise the minimum net expectation, or leave this dust untouched.";
  }
  if (diagnostic === "no_quote_insufficient_native_gas") {
    return "Native gas is missing on the source chain. Preview can plan a bounded top-up only when a safe funding route is available.";
  }
  if (diagnostic === "no_quote_unavailable") {
    return "MetaMask executable quote is unavailable for this token/chain right now. Retry Preview later or leave the dust untouched.";
  }
  if (diagnostic === "quote_not_requested") {
    return "This is an inventory-only all-supported destination scan. Select one destination chain to request executable MetaMask quotes.";
  }
  if (diagnostic === "no_quote_agent_wallet_unavailable") {
    return "Agent Wallet quote service is unavailable or not authenticated. Refresh Agent Wallet status and rerun Preview before changing route settings.";
  }
  if (diagnostic === "no_quote_agent_wallet_timeout") {
    return "The read-only quote timed out. Retry Preview later; do not use an external provider as an executable fallback.";
  }
  if (diagnostic === "no_quote_agent_wallet_rate_limited") {
    return "The quote service rate-limited this route. Retry after the provider window resets; execution stays bounded to MetaMask executable quote handles.";
  }
  if (diagnostic === "no_quote_route_unsupported") {
    return "MetaMask Agent Wallet has no executable route for this token/chain pair. Keep the dust untouched unless a future Preview returns a MetaMask quote handle.";
  }
  if (diagnostic === "no_quote_agent_wallet_cannot_sell") {
    return "MetaMask Agent Wallet reports this asset cannot be sold right now. Keep it skipped unless a fresh Preview later returns a valid quote.";
  }
  if (diagnostic === "no_quote_liquidity_unavailable") {
    return "MetaMask Agent Wallet could not find executable liquidity for the selected destination. Try a different destination in a fresh Preview or leave the dust untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_identity_unverified") {
    return "MetaMask Agent Wallet did not verify the exact token identity for this quote. Keep this asset skipped unless a fresh Preview returns exact identity evidence.";
  }
  if (diagnostic === "no_quote_agent_wallet_validation_failed") {
    return "MetaMask Agent Wallet rejected the executable quote parameters. Inspect source/destination chain, token symbol, amount, and destination asset, then rerun Preview without using external executable fallback.";
  }
  if (diagnostic === "no_quote_agent_wallet_amount_validation_failed") {
    return "MetaMask Agent Wallet rejected the executable quote amount. Raise the minimum dust threshold or leave this asset untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_source_amount_validation_failed") {
    return "MetaMask Agent Wallet returned a source amount that does not match bounded Sweep Dust balance checks. Raise the minimum dust threshold or leave this asset untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_destination_amount_validation_failed") {
    return "MetaMask Agent Wallet returned destination or minimum output that failed Sweep Dust checks. Try a different route in a fresh Preview or leave the dust untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_token_validation_failed") {
    return "MetaMask Agent Wallet could not validate the exact token for this quote. Try a different destination in a fresh Preview or leave the dust untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_option_validation_failed") {
    return "MetaMask Agent Wallet rejected a quote command option. Inspect the quote settings and rerun Preview.";
  }
  if (diagnostic === "no_quote_agent_wallet_route_validation_failed") {
    return "MetaMask Agent Wallet returned a route that failed Sweep Dust binding checks. Try a different destination in a fresh Preview or leave the dust untouched.";
  }
  if (diagnostic === "no_quote_agent_wallet_fee_validation_failed") {
    return "MetaMask Agent Wallet returned fee data that failed Sweep Dust fee checks. Rerun Preview and keep the asset skipped until fee evidence is bounded.";
  }
  if (diagnostic === "no_quote_agent_wallet_fee_usd_validation_failed") {
    return "MetaMask Agent Wallet returned fee data without bounded USD evidence. Rerun Preview and keep the asset skipped until fee evidence is priced.";
  }
  if (diagnostic === "no_quote_agent_wallet_network_fee_validation_failed") {
    return "MetaMask Agent Wallet returned network fee data that failed Sweep Dust checks. Rerun Preview and keep the asset skipped until network fee evidence is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_network_fee_amount_validation_failed") {
    return "MetaMask Agent Wallet could not prove a safe price for this route fee. The asset stays skipped; run a fresh Preview later.";
  }
  if (diagnostic === "no_quote_agent_wallet_network_fee_symbol_validation_failed") {
    return "MetaMask Agent Wallet returned a native network fee symbol that Sweep Dust could not validate. Rerun Preview and keep the asset skipped until fee evidence is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_network_fee_shape_validation_failed") {
    return "MetaMask Agent Wallet returned network fee data in a shape Sweep Dust cannot safely bind. Rerun Preview and keep the asset skipped until fee evidence is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_gas_breakdown_validation_failed") {
    return "MetaMask Agent Wallet returned gas-included breakdown data that failed Sweep Dust checks. Rerun Preview and keep the asset skipped until gas breakdown evidence is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_fee_token_validation_failed") {
    return "MetaMask Agent Wallet returned fee-token data that failed Sweep Dust checks. Rerun Preview and keep the asset skipped until fee-token evidence is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_slippage_validation_failed") {
    return "MetaMask Agent Wallet returned slippage data that failed Sweep Dust binding checks. Rerun Preview with reviewed slippage settings.";
  }
  if (diagnostic === "no_quote_agent_wallet_candidate_set_validation_failed") {
    return "MetaMask Agent Wallet returned a quote candidate set that failed Sweep Dust checks. Rerun Preview and keep this asset skipped until a valid candidate set is available.";
  }
  if (diagnostic === "no_quote_agent_wallet_output_validation_failed") {
    return "MetaMask Agent Wallet returned a quote shape that failed Sweep Dust binding checks. Rerun Preview and keep this asset skipped until the quote shape is valid.";
  }
  if (diagnostic === "no_quote_agent_wallet_security_warning") {
    return "MetaMask Agent Wallet returned a critical security warning for this route. Keep this asset skipped unless the token is deliberately reviewed and a fresh Preview clears the warning.";
  }
  if (diagnostic === "no_quote_agent_wallet_quote_expired") {
    return "MetaMask Agent Wallet quote expired before it could become executable. Rerun Preview to get a fresh quote and consent binding.";
  }
  if (diagnostic === "no_quote_agent_wallet_quote_handle_missing") {
    return "MetaMask Agent Wallet returned quote output without an executable quote handle. Refresh Agent Wallet status, rerun Preview, and do not treat the route as executable until a bounded quote handle is present.";
  }
  if (diagnostic === "no_quote_agent_wallet_command_exception") {
    return "MetaMask Agent Wallet quote command hit a bounded exception. Inspect the Agent Wallet quote surface, refresh status, and retry Preview.";
  }
  if (diagnostic === "no_quote_agent_wallet_command_failed") {
    return "MetaMask Agent Wallet command failed without a safe service subreason. Inspect the Agent Wallet quote surface, refresh status, and retry Preview.";
  }
  if (diagnostic === "no_quote_agent_wallet_failed") {
    return "MetaMask Agent Wallet failed the executable quote request without a safe subreason. Refresh status and retry Preview.";
  }
  if (diagnostic === "risk_not_executable") {
    return renderRiskNotExecutableHint(item);
  }
  if (diagnostic === "execution") {
    return "The operation failed or expired inside the execution boundary. Inspect safe audit state, rerun Preview, and start a new bounded job.";
  }
  if (diagnostic === "unsupported_destination_native") {
    return "Destination native balance is already on the selected destination chain, so this build leaves it in place.";
  }
  if (diagnostic === "unsupported") {
    return "This token, chain, or route shape is unsupported by this reference build and cannot be made executable by UI settings alone.";
  }
  return "Use the bounded diagnostic summaries to decide whether this needs native gas, reviewed token safety evidence, or a fresh Preview.";
}

function renderRiskNotExecutableHint(item) {
  const reason = String(item.reason || "").toLowerCase();
  if (
    reason.includes("mutable token supply") ||
    reason.includes("owner can mint") ||
    reason.includes("rebasing")
  ) {
    if (reason.includes("owner can mint")) {
      return "Safety feed detected owner can mint or mutate supply. Treat this as supply-changing token behavior; add reviewed safety evidence, safety simulation, changelog, and a signed registry update before execution.";
    }
    if (reason.includes("rebasing")) {
      return "Safety feed detected rebasing balances can change after Preview. Treat this as supply-changing token behavior; add reviewed safety evidence, safety simulation, changelog, and a signed registry update before execution.";
    }
    return "Safety feed detected supply-changing token behavior. Add reviewed safety evidence, safety simulation, changelog, and a signed registry update before execution.";
  }
  return "Do not bypass this with a manual registry edit; add reviewed safety evidence, safety simulation, changelog, and a signed registry update first.";
}

function formatChainList(chainIds) {
  return Array.isArray(chainIds) && chainIds.length
    ? chainIds.map(chainLabel).join(", ")
    : "none";
}

function chainLabel(chainId) {
  const id = String(chainId || "");
  const name = chainNamesById[id];
  return name ? \`\${name} (\${id})\` : id || "unknown";
}

function formatPolicyTokenScope(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return "none";
  }
  const visible = tokens.slice(0, 5).map((token) =>
    \`\${token.symbol || "token"} on \${chainLabel(token.chainId)} <= \${token.maxUsdValue || "unknown"} USD\`
  );
  const hiddenCount = Math.max(0, tokens.length - visible.length);
  return hiddenCount > 0
    ? \`\${visible.join(", ")} +\${hiddenCount} more\`
    : visible.join(", ");
}

function renderPreflight(preflight) {
  const checks = Array.isArray(preflight.checks) ? preflight.checks : [];
  const blockers = Array.isArray(preflight.blockers) ? preflight.blockers : [];
  const warnings = Array.isArray(preflight.warnings) ? preflight.warnings : [];
  const rows = checks.map((check) => {
    const className = check.status === "pass"
      ? "row"
      : check.status === "warn"
        ? "row notice"
        : "row attention";
    const details = [
      check.expiresAtUnixSeconds ? \`expires \${formatUnixTime(check.expiresAtUnixSeconds)}\` : "",
      check.activeSweepId ? \`active \${check.activeSweepId}\` : "",
      check.recoveryAction ? \`action \${check.recoveryAction}\` : "",
      check.recoveryHint || "",
      Array.isArray(check.blockers) && check.blockers.length ? check.blockers.join("; ") : "",
    ].filter(Boolean).join(" · ");
    const blockerHints = Array.isArray(check.blockers) && check.blockers.length
      ? renderPreflightBlockerHints(check.blockers)
      : "";
    return \`<div class="\${className}">
      <strong>\${escapeHtml(check.id)}: \${escapeHtml(check.status)}</strong><br>
      \${escapeHtml(check.message || "")}
      \${details ? \`<br>\${escapeHtml(details)}\` : ""}
      \${blockerHints}
    </div>\`;
  });
  const blockerRows = blockers.map((item) => \`<div class="row attention">\${escapeHtml(item)}\${renderPreflightBlockerHints([item])}</div>\`);
  const warningRows = warnings.map((item) => \`<div class="row notice">\${escapeHtml(item)}</div>\`);
  const providerRows = Array.isArray(preflight.quoteProviders)
    ? preflight.quoteProviders.map((provider) => {
      const capabilitySummary = providerCapabilitySummary(provider);
      return \`<div class="row">
        <strong>\${escapeHtml(provider.provider)}: \${escapeHtml(provider.executionMode)}</strong><br>
        enabled \${escapeHtml(String(provider.enabled))} - configured \${escapeHtml(String(provider.configured))}
        \${capabilitySummary ? \`<br>\${escapeHtml(capabilitySummary)}\` : ""}
      </div>\`;
    })
    : [];
  const heading = preflight.ready ? "Preflight passed" : "Preflight blocked";
  const meta = [
    preflight.generatedAtUnixSeconds ? \`checked \${formatUnixDateTime(preflight.generatedAtUnixSeconds)}\` : "",
    Number.isFinite(Number(preflight.durationMs)) ? \`\${Number(preflight.durationMs)} ms\` : "",
  ].filter(Boolean).join(" - ");
  const activeDiagnostics = preflight.activeJobDiagnostics
    ? \`<div class="row attention"><strong>Active job recovery</strong><br>\${escapeHtml(preflight.activeJobDiagnostics.recoveryHint || "")}</div>\`
    : "";
  return \`<div class="steps">
    <div class="\${preflight.ready ? "row notice" : "row attention"}"><strong>\${heading}</strong></div>
    \${meta ? \`<div class="row">\${escapeHtml(meta)}</div>\` : ""}
    \${[...rows, ...providerRows, activeDiagnostics, ...blockerRows, ...warningRows].join("")}
  </div>\`;
}

function providerCapabilitySummary(provider) {
  const summary = provider?.capabilitySummary;
  if (!summary || typeof summary !== "object") {
    return "";
  }
  const ready = [
    summary.quoteHandlesReady ? "quote handles ready" : "",
    summary.statusPollingReady ? "status polling ready" : "",
    summary.sequentialFallback ? "sequential fallback" : "",
    summary.experimentalExecutionDisabled ? "experimental execution disabled" : "",
    summary.experimentalCapabilitiesAdvertised ? "experimental capabilities advertised" : "",
  ].filter(Boolean).join(", ");
  return [
    summary.reviewedCliMajor ? \`CLI v\${summary.reviewedCliMajor}\` : "",
    ready,
  ].filter(Boolean).join(" - ");
}

function renderPreflightBlockerHints(blockers) {
  const hints = Array.from(new Set(blockers
    .map((item) => renderPreflightBlockerHint(item))
    .filter(Boolean)));
  if (!hints.length) {
    return "";
  }
  return \`<ul class="preflight-hints">\${hints.map((hint) => \`<li>\${escapeHtml(hint)}</li>\`).join("")}</ul>\`;
}

function renderPreflightBlockerHint(blocker) {
  const text = String(blocker || "").toLowerCase();
  if (text.includes("journal") || text.includes("sqlite") || text.includes("lock") || text.includes("corrupt") || text.includes("unreadable")) {
    if (text.includes("storage_kind") || text.includes("storage kind")) {
      return "Use SQLite storage with local encryption enabled before real execution.";
    }
    if (text.includes("journal") || text.includes("lock") || text.includes("corrupt") || text.includes("unreadable")) {
      return "Review local storage artifacts manually; do not delete locks, corrupt files, or SQLite journals while the backend may be active.";
    }
  }
  if (text.includes("storage")) {
    if (text.includes("sqlite")) {
      return "Use SQLite storage with local encryption enabled before real execution.";
    }
    if (text.includes("plaintext") || text.includes("migrating")) {
      return "Run storage:migrate as a dry run, review the safe action list, then apply migration before execution.";
    }
    if (text.includes("journal") || text.includes("lock") || text.includes("corrupt") || text.includes("unreadable")) {
      return "Review local storage artifacts manually; do not delete locks, corrupt files, or SQLite journals while the backend may be active.";
    }
    return "Run storage:migrate and Setup Doctor before trying real execution again.";
  }
  if (text.includes("agent wallet") || text.includes("wallet mode") || text.includes("trading mode")) {
    return "Check encrypted BYOK Agent Wallet readiness, authentication, active account, and runtime unlock before execution.";
  }
  if (text.includes("preview") || text.includes("registry") || text.includes("token")) {
    return "Run Preview again to bind the current policy, registry, route economics, token filters, and expiry before batch confirmation.";
  }
  if (text.includes("active") || text.includes("job") || text.includes("recovery")) {
    return "Recover or audit the active job before starting another sweep.";
  }
  if (text.includes("quote provider") || text.includes("relay") || text.includes("jumper") || text.includes("bungee")) {
    return "Refresh MetaMask Agent Wallet status, then run Preview again.";
  }
  if (text.includes("fee") || text.includes("cap") || text.includes("slippage")) {
    return "Adjust fee, sweep, or slippage limits only after rerunning Preview and reviewing the new application batch confirmation.";
  }
  return "Fix this blocker, rerun Preflight, and start execution only after the checklist passes.";
}

function formatUnixTime(seconds) {
  return new Date(Number(seconds) * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatUnixDateTime(seconds) {
  return new Date(Number(seconds) * 1000).toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

async function pollJob() {
  if (!activeJobId || jobPollBusy) return;
  const polledJobId = activeJobId;
  jobPollBusy = true;
  try {
    const result = await getJson(\`/jobs/\${encodeURIComponent(polledJobId)}/diagnostics\`);
    if (activeJobId !== polledJobId) {
      return;
    }
    renderJob(result.job, result.diagnostics);
    void refreshOpsSnapshot();
    if (["completed", "failed", "cancelled"].includes(result.job.status)) {
      window.clearInterval(pollingTimer);
      void refreshRecentSweeps({ selectId: activeJobId });
    } else if (selectedRecentJobId === activeJobId) {
      void refreshSelectedRecentJob({ silent: true });
    }
  } catch (error) {
    jobState.textContent = "Polling error";
    jobOutput.innerHTML = \`\${lastJobMarkup || ""}<div class="steps"><div class="row">\${errorBlock(error)}</div></div>\`;
  } finally {
    jobPollBusy = false;
  }
}

async function recoverJob(sweepId) {
  if (!sweepId) return;
  jobState.textContent = "Recovering";
  try {
    const result = await postJson(\`/jobs/\${encodeURIComponent(sweepId)}/recover\`, {});
    activeJobId = result.job.sweepId;
    renderJob(result.job, result.diagnostics, {
      notice: result.scheduled ? "Recovery check scheduled." : "Recovery check did not need scheduling.",
    });
    void refreshOpsSnapshot();
    void refreshRecentSweeps({ selectId: activeJobId });
    if (!result.diagnostics?.isTerminal) {
      startPolling();
    }
  } catch (error) {
    jobState.textContent = "Recovery error";
    jobOutput.innerHTML = \`\${lastJobMarkup || ""}<div class="steps"><div class="row">\${errorBlock(error)}</div></div>\`;
  }
}

async function cancelStaleJob(sweepId) {
  if (!sweepId) return;
  recentSweepsState.textContent = "Cancelling";
  try {
    const result = await postJson(\`/jobs/\${encodeURIComponent(sweepId)}/cancel-stale\`, {
      reason: "operator_unblocked_stale_job_after_audit",
    });
    if (activeJobId === result.job.sweepId) {
      activeJobId = "";
      window.clearInterval(pollingTimer);
    }
    renderJob(result.job, result.diagnostics, {
      notice: "Local stale job cancelled after audit inspection.",
    });
    void refreshOpsSnapshot();
    await refreshRecentSweeps({ selectId: sweepId });
  } catch (error) {
    recentSweepsState.textContent = "Cancel error";
    recentDetailsMarkup = \`\${recentDetailsMarkup}<div class="steps"><div class="row">\${errorBlock(error)}</div></div>\`;
    renderRecentSweeps();
  }
}

async function refreshRecentSweeps(options = {}) {
  recentSweepsState.textContent = "Loading";
  try {
    const result = await getJson("/jobs");
    recentJobs = Array.isArray(result.jobs) ? result.jobs : [];
    selectedRecentJobId = options.selectId || selectedRecentJobId || activeJobId || recentJobs[0]?.sweepId || "";
    if (selectedRecentJobId && !recentJobs.some((job) => job.sweepId === selectedRecentJobId)) {
      selectedRecentJobId = recentJobs[0]?.sweepId || "";
    }
    recentDetailsMarkup = selectedRecentJobId
      ? \`<div class="empty-state">Loading diagnostics and audit timeline.</div>\`
      : \`<div class="empty-state">No sweep jobs found yet.</div>\`;
    renderRecentSweeps();
    if (selectedRecentJobId) {
      await refreshSelectedRecentJob();
    } else {
      recentSweepsState.textContent = "No jobs";
    }
  } catch (error) {
    recentSweepsState.textContent = "Error";
    recentSweepsOutput.innerHTML = errorBlock(error);
  }
}

async function selectRecentJob(sweepId) {
  if (!sweepId || sweepId === selectedRecentJobId) return;
  selectedRecentJobId = sweepId;
  recentDetailsMarkup = \`<div class="empty-state">Loading diagnostics and audit timeline.</div>\`;
  renderRecentSweeps();
  await refreshSelectedRecentJob();
}

async function refreshSelectedRecentJob(options = {}) {
  if (!selectedRecentJobId) return;
  if (!options.silent) {
    recentSweepsState.textContent = "Loading details";
  }
  try {
    const [diagnosticsResult, auditResult] = await Promise.all([
      getJson(\`/jobs/\${encodeURIComponent(selectedRecentJobId)}/diagnostics\`),
      getJson(\`/sweeps/\${encodeURIComponent(selectedRecentJobId)}/audit\`),
    ]);
    const audit = Array.isArray(auditResult.audit) ? auditResult.audit : [];
    recentDetailsMarkup = renderRecentJobDetails(
      diagnosticsResult.job,
      diagnosticsResult.diagnostics,
      audit,
    );
    recentSweepsState.textContent = diagnosticsResult.job?.status || "Loaded";
    renderRecentSweeps();
  } catch (error) {
    recentSweepsState.textContent = "Detail error";
    recentDetailsMarkup = errorBlock(error);
    renderRecentSweeps();
  }
}

function renderRecentSweeps() {
  if (!recentJobs.length) {
    recentSweepsOutput.innerHTML = \`<div class="empty-state">No sweep jobs found yet.</div>\`;
    return;
  }
  recentSweepsOutput.innerHTML = \`<div class="recent-layout">
    <div class="job-list">\${recentJobs.map(renderRecentJobButton).join("")}</div>
    <div class="recent-detail">\${recentDetailsMarkup}</div>
  </div>\`;
}

function renderRecentJobButton(job) {
  const selected = job.sweepId === selectedRecentJobId ? " selected" : "";
  const current = selected ? ' aria-current="true"' : "";
  return \`<button type="button" class="recent-job\${selected}" data-job-id="\${escapeHtml(job.sweepId)}"\${current}>
    <strong>\${escapeHtml(job.sweepId)}</strong>
    <span>\${escapeHtml(job.status)} - updated \${escapeHtml(formatUnixDateTime(job.updatedAtUnixSeconds))}</span>
  </button>\`;
}

function renderRecentJobDetails(job, diagnostics, audit) {
  if (!job) {
    return \`<div class="empty-state">Selected job was not found.</div>\`;
  }
  const rows = [
    ["Sweep id", job.sweepId],
    ["Status", job.status],
    ["Mode", job.mode],
    ["Completion evidence", formatCompletionEvidence(job.completionEvidence)],
    ["Independent finality", job.independentFinalityVerified ? "verified" : "not verified"],
    ["Transactions", formatCount(job.transactionHashCount)],
    ["Errors", formatCount(job.errorCount)],
    ["Created", formatUnixDateTime(job.createdAtUnixSeconds)],
    ["Updated", formatUnixDateTime(job.updatedAtUnixSeconds)],
  ];
  const cancelAction = diagnostics?.recoveryAction === "inspect_audit" && diagnostics.isActive
    ? \`<div class="inline-actions"><button type="button" data-cancel-stale-id="\${escapeHtml(job.sweepId)}">Cancel Local Stale Job</button></div>
      <div class="safety-copy">Only cancels local stale job state after audit inspection. It does not cancel external wallet requests.</div>\`
    : "";
  return \`\${definitionList(rows)}
    \${renderExecutionOutcomeSummary(job.outcomeSummary)}
    \${diagnostics ? renderDiagnostics(diagnostics) : ""}
    \${renderAuditTimeline(audit)}
    \${cancelAction}\`;
}

function renderAuditTimeline(audit) {
  if (!audit.length) {
    return \`<div class="audit-timeline"><div class="empty-state">No audit events recorded for this sweep.</div></div>\`;
  }
  const rows = audit.map((event) => {
    const metadata = event.metadata && Object.keys(event.metadata).length
      ? renderAuditMetadata(event.metadata)
      : "";
    return \`<article class="audit-event">
      <header>
        <strong>\${escapeHtml(event.type || "event")}</strong>
        <time>\${escapeHtml(formatUnixDateTime(event.timestampUnixSeconds))}</time>
      </header>
      <div>\${escapeHtml(event.userVisibleMessage || "")}</div>
      \${metadata}
    </article>\`;
  });
  return \`<div class="audit-timeline">\${rows.join("")}</div>\`;
}

function renderAuditMetadata(metadata) {
  const knownKeys = new Set([
    "sourceChainId",
    "targetChainId",
    "attempt",
    "maxAttempts",
    "delayMs",
    "requiredUsdValue",
    "currentUsdValue",
  ]);
  const rows = [];
  if (metadata.sourceChainId !== undefined) rows.push(["Source chain", metadata.sourceChainId]);
  if (metadata.targetChainId !== undefined) rows.push(["Target chain", metadata.targetChainId]);
  if (metadata.attempt !== undefined && metadata.maxAttempts !== undefined) {
    rows.push(["Attempt", \`\${metadata.attempt} of \${metadata.maxAttempts}\`]);
  } else if (metadata.attempt !== undefined) {
    rows.push(["Attempt", metadata.attempt]);
  }
  if (metadata.delayMs !== undefined) rows.push(["Delay", \`\${metadata.delayMs} ms\`]);
  if (metadata.requiredUsdValue !== undefined) rows.push(["Required reserve", \`\${metadata.requiredUsdValue} USD\`]);
  if (metadata.currentUsdValue !== undefined) rows.push(["Current reserve", \`\${metadata.currentUsdValue} USD\`]);

  const remainingEntries = Object.entries(metadata).filter(([key]) => !knownKeys.has(key));
  const redactedEntryCount = remainingEntries.filter(([, value]) => value === "[redacted]").length;
  const remaining = Object.fromEntries(remainingEntries.filter(([, value]) => value !== "[redacted]"));
  const knownMarkup = rows.length ? definitionList(rows) : "";
  const remainingMarkup = Object.keys(remaining).length
    ? \`<pre class="audit-meta">\${escapeHtml(JSON.stringify(remaining, null, 2))}</pre>\`
    : "";
  const redactionNote = redactedEntryCount
    ? \`<div class="safety-copy">\${redactedEntryCount} sensitive request detail\${redactedEntryCount === 1 ? " was" : "s were"} redacted.</div>\`
    : "";
  return \`\${knownMarkup}\${remainingMarkup}\${redactionNote}\`;
}

function renderJob(job, diagnostics, options = {}) {
  jobState.textContent = job.status;
  const rows = [
    ["Sweep id", job.sweepId],
    ["Status", job.status],
    ["Completion evidence", formatCompletionEvidence(job.completionEvidence)],
    ["Independent finality", job.independentFinalityVerified ? "verified" : "not verified"],
    ["Transactions", formatCount(job.transactionHashCount)],
    ["Errors", formatCount(job.errorCount)],
  ];
  const notice = options.notice ? \`<div class="steps"><div class="row notice">\${escapeHtml(options.notice)}</div></div>\` : "";
  lastJobMarkup = \`\${definitionList(rows)}\${renderExecutionOutcomeSummary(job.outcomeSummary)}\${notice}\${diagnostics ? renderDiagnostics(diagnostics) : ""}\`;
  jobOutput.innerHTML = lastJobMarkup;
}

function renderJobSummary(job, options = {}) {
  jobState.textContent = job.status;
  const rows = [
    ["Sweep id", job.sweepId],
    ["Status", job.status],
    ["Updated", formatUnixDateTime(job.updatedAtUnixSeconds)],
  ];
  const notice = options.notice ? \`<div class="steps"><div class="row notice">\${escapeHtml(options.notice)}</div></div>\` : "";
  lastJobMarkup = \`\${definitionList(rows)}\${renderExecutionOutcomeSummary(job.outcomeSummary)}\${notice}\`;
  jobOutput.innerHTML = lastJobMarkup;
}

function formatList(values) {
  return Array.isArray(values) && values.length ? values.join(", ") : "none";
}

function formatCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? String(value) : "none";
}

function formatCompletionEvidence(value) {
  if (value === "transaction_hash_observed") return "Transaction hash observed";
  if (value === "user_operation_hash_observed") return "User operation hash observed";
  if (value === "agent_wallet_terminal") return "Agent Wallet terminal status";
  return "none";
}

function renderExecutionOutcomeSummary(summary) {
  if (!summary || typeof summary !== "object") {
    return "";
  }
  const rows = [
    ["Completed assets", formatOutcomeCount(summary.completedAssetCount)],
    ["Submitted, not completed assets", formatOutcomeCount(summary.submittedAssetCount)],
    ["Failed assets", formatOutcomeCount(summary.failedAssetCount)],
    ["Skipped assets", formatOutcomeCount(summary.skippedAssetCount)],
  ];
  const received = Array.isArray(summary.receivedAssets)
    ? limitedOutcomeLines(summary.receivedAssets, (asset) =>
        \`\${asset.symbol || "native"} on chain \${asset.chainId}: \${formatOutcomeCount(asset.completedOperationCount)} operation(s)\`)
    : [];
  const fees = Array.isArray(summary.estimatedFeeUsdByChain)
    ? limitedOutcomeLines(summary.estimatedFeeUsdByChain, (fee) =>
        \`chain \${fee.chainId}: \${fee.estimatedFeesUsd || "0"} USD\`)
    : [];
  const chains = Array.isArray(summary.outcomeCountsByChain)
    ? limitedOutcomeLines(summary.outcomeCountsByChain, (chain) =>
        \`chain \${chain.chainId}: \${formatOutcomeCount(chain.completedAssetCount)} completed, \${formatOutcomeCount(chain.submittedAssetCount)} submitted/not completed, \${formatOutcomeCount(chain.failedAssetCount)} failed, \${formatOutcomeCount(chain.skippedAssetCount)} skipped\`)
    : [];
  const failed = Array.isArray(summary.failedAssets)
    ? limitedOutcomeLines(summary.failedAssets, (asset) =>
        \`\${asset.symbol || "asset"} on chain \${asset.chainId}: \${formatOutcomeReason(asset, "failed")}\`)
    : [];
  const submitted = Array.isArray(summary.submittedAssets)
    ? limitedOutcomeLines(summary.submittedAssets, (asset) =>
        \`\${asset.symbol || "asset"} on chain \${asset.chainId}: \${formatOutcomeReason(asset, "submitted, not completed")}\`)
    : [];
  const skipped = Array.isArray(summary.skippedAssets)
    ? limitedOutcomeLines(summary.skippedAssets, (asset) =>
        \`\${asset.symbol || "asset"} on chain \${asset.chainId}: \${formatOutcomeReason(asset, "skipped")}\`)
    : [];
  const details = [
    received.length ? \`<div class="skip-explanation"><strong>Received:</strong> \${escapeHtml(received.join("; "))}</div>\` : "",
    fees.length ? \`<div class="skip-explanation"><strong>Estimated fees:</strong> \${escapeHtml(fees.join("; "))}</div>\` : "",
    chains.length ? \`<div class="skip-explanation"><strong>Chains:</strong> \${escapeHtml(chains.join("; "))}</div>\` : "",
    submitted.length ? \`<div class="skip-explanation"><strong>Submitted, not completed:</strong> \${escapeHtml(submitted.join("; "))}</div>\` : "",
    failed.length ? \`<div class="skip-explanation"><strong>Failed:</strong> \${escapeHtml(failed.join("; "))}</div>\` : "",
    skipped.length ? \`<div class="skip-explanation"><strong>Skipped:</strong> \${escapeHtml(skipped.join("; "))}</div>\` : "",
  ].join("");
  return \`<div class="steps"><div class="row notice"><strong>Execution outcome</strong>\${definitionList(rows)}\${details}</div></div>\`;
}

function formatOutcomeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : "0";
}

function limitedOutcomeLines(items, formatter) {
  const visible = items.slice(0, 8).map(formatter);
  const hiddenCount = Math.max(0, items.length - visible.length);
  return hiddenCount > 0 ? [...visible, \`\${hiddenCount} more hidden\`] : visible;
}

function formatOutcomeReason(asset, fallback) {
  const reasonCode = typeof asset.reasonCode === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(asset.reasonCode)
    ? asset.reasonCode
    : "";
  if (reasonCode) {
    return reasonCode;
  }
  const reason = typeof asset.reason === "string" && isSafeOutcomeReasonText(asset.reason)
    ? asset.reason
    : "";
  return reason || fallback;
}

function isSafeOutcomeReasonText(value) {
  return value.length > 0 &&
    value.length <= 120 &&
    !/(?:quoteId|pollingId|private\\s*key|seed\\s*phrase|mnemonic|calldata|raw\\s+diagnostic|0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64})/u.test(value);
}

function renderDiagnostics(diagnostics) {
  const className = diagnostics.needsAttention ? "row attention" : "row";
  const actionLabel = recoveryActionLabel(diagnostics.recoveryAction);
  const canRecover = diagnostics.isActive &&
    diagnostics.hasPollingIds &&
    ["approve_mfa", "wait"].includes(diagnostics.recoveryAction);
  const actionButton = canRecover
    ? \`<div class="inline-actions"><button type="button" data-recover-id="\${escapeHtml(diagnostics.sweepId)}">Recover Status</button></div>
      <div class="safety-copy">Checks saved MetaMask polling IDs only. This does not request quotes, submit swaps, or execute new swaps.</div>\`
    : "";
  return \`<div class="steps"><div class="\${className}">
    <strong>\${escapeHtml(actionLabel)}</strong><br>
    \${escapeHtml(diagnostics.recoveryHint)}<br>
    Age: \${escapeHtml(String(diagnostics.ageSeconds))}s; updated \${escapeHtml(String(diagnostics.secondsSinceUpdate))}s ago.
    \${actionButton}
  </div></div>\`;
}

function recoveryActionLabel(action) {
  if (action === "approve_mfa") return "Complete pending Agent Wallet request";
  if (action === "inspect_audit") return "Inspect Audit";
  if (action === "wait") return "Keep waiting";
  return "Terminal state";
}

function definitionList(rows) {
  return \`<dl class="kv">\${rows
    .map(([key, value]) => \`<dt>\${escapeHtml(key)}</dt><dd>\${escapeHtml(String(value))}</dd>\`)
    .join("")}</dl>\`;
}

function errorBlock(error) {
  return \`<div class="error">\${escapeHtml(userFacingErrorMessage(error))}</div>\`;
}

function formatAgentWalletBlockers(blockers) {
  if (!Array.isArray(blockers) || blockers.length === 0) {
    return "Agent Wallet is not ready";
  }
  if (blockers.some((blocker) => isAgentWalletUnavailableText(String(blocker)))) {
    return \`\${agentWalletUnavailableMessage()} \${agentWalletRecoveryHint()}\`;
  }
  return blockers.map((blocker) => agentWalletBlockerRecovery(String(blocker))).join(" ");
}

function agentWalletBlockerRecovery(blocker) {
  const normalized = blocker.toLowerCase();
  if (normalized.includes("independently signed full-package manifest")) {
    return "Execution authority: install the independently signed reviewed Agent Wallet bundle, then click Refresh Wallet.";
  }
  if (normalized.includes("not authenticated")) {
    return "Authentication: run the isolated BYOK login locally, then click Refresh Wallet.";
  }
  if (normalized.includes("requires the existing byok wallet") || normalized.includes("wallet mode must be byok")) {
    return "Wallet mode: select the isolated existing-wallet BYOK profile locally, then click Refresh Wallet.";
  }
  if (normalized.includes("encrypted byok mnemonic")) {
    return "Encryption: protect the BYOK mnemonic locally with Agent Wallet encryption, then click Refresh Wallet.";
  }
  if (normalized.includes("runtime unlock")) {
    return "Runtime unlock: configure the encrypted BYOK unlock locally; never enter it in this browser. Then click Refresh Wallet.";
  }
  if (normalized.includes("risk acknowledgment")) {
    return "Local boundary: set the documented BYOK risk acknowledgment locally; it is not swap consent. Then click Refresh Wallet.";
  }
  if (normalized.includes("active agent wallet address") || normalized.includes("expected byok address")) {
    return "Account binding: select the expected existing wallet locally and verify its shortened fingerprint, then click Refresh Wallet.";
  }
  return "Setup: open Setup Doctor for the next safe local remediation, then click Refresh Wallet.";
}

function formatAgentWalletStatusError(_error) {
  return \`\${agentWalletUnavailableMessage()} \${agentWalletRecoveryHint()}\`;
}

function renderAgentWalletStatusMeta(status) {
  const parts = [
    status.generatedAtUnixSeconds ? \`Last checked \${formatUnixDateTime(status.generatedAtUnixSeconds)}\` : "",
    Number.isFinite(Number(status.durationMs)) ? \`\${Number(status.durationMs)} ms\` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" - ") : "Wallet status checked.";
}

function userFacingErrorMessage(error) {
  const message = errorMessage(error);
  if (isAgentWalletUnavailableText(message)) {
    return \`\${agentWalletUnavailableMessage()} \${agentWalletRecoveryHint()}\`;
  }
  return message;
}

function isAgentWalletUnavailableText(value) {
  const normalized = value.toLowerCase();
  return normalized.includes("agent wallet status is unavailable") ||
    normalized.includes("metamask agent wallet command failed") ||
    normalized.includes("agent_wallet_unavailable") ||
    normalized.includes("agent_wallet_command_failed") ||
    normalized.includes("agent_wallet_status_unavailable");
}

function agentWalletUnavailableMessage() {
  return "MetaMask Agent Wallet is unavailable.";
}

function agentWalletRecoveryHint() {
  return "Open Setup Doctor for the single next safe local remediation, then click Refresh Wallet.";
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function getJson(path) {
  const response = await boundedJsonFetch(path, {
    credentials: "same-origin",
  });
  return parseJsonResponse(response);
}

async function postJson(path, body) {
  const response = await boundedJsonFetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  return parseJsonResponse(response);
}

async function boundedJsonFetch(path, init) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), clientRequestTimeoutMs);
  try {
    return await fetch(path, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Local request timed out. Check Sweep Dust and retry.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function parseJsonResponse(response) {
  const json = await response.json();
  if (!response.ok) {
    const error = new Error(json.error || \`HTTP \${response.status}\`);
    error.details = json;
    throw error;
  }
  return json;
}

function setBusy(isBusy) {
  requestBusy = isBusy;
  setSweepControlsDisabled(isBusy);
  syncActionButtons();
}

function setSweepControlsDisabled(isBusy) {
  form.setAttribute("aria-busy", isBusy ? "true" : "false");
  const controls = document.querySelectorAll(
    "#sweepForm input, #sweepForm select, [data-preview-token-selection], [data-preview-token-selection-all], [data-preview-token-selection-batch], [data-preview-token-filter], [data-preview-token-page]",
  );
  for (const control of controls) {
    if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLButtonElement) {
      control.disabled = isBusy;
    }
  }
  if (!isBusy) {
    syncIntentModeControls();
  }
}

function previewTokenSelectionInputs() {
  return Array.from(previewOutput.querySelectorAll("[data-preview-token-selection]"));
}

function applyPreviewTokenFilter(value) {
  previewTokenSelectionQuery = String(value || "").trim().toLocaleLowerCase();
  previewTokenSelectionPage = 0;
  rerenderPreviewTokenSelection();
  const filter = previewOutput.querySelector("[data-preview-token-filter]");
  if (filter instanceof HTMLInputElement) {
    filter.focus();
    filter.setSelectionRange(filter.value.length, filter.value.length);
  }
}

function rerenderPreviewTokenSelection() {
  const current = previewOutput.querySelector("[data-preview-token-section]");
  if (current && previewTokenSelection) {
    current.outerHTML = renderTokenSelection(previewTokenSelection);
    syncPreviewTokenSelectionControls();
  }
}

function syncPreviewTokenSelectionControls() {
  const inputs = previewTokenSelectionInputs();
  const selectedCount = selectedPreviewTokenIds.size;
  const visibleInputs = inputs.filter((input) => !input.closest("[data-preview-token-row]")?.hidden);
  const selectedVisibleCount = visibleInputs.filter((input) => input.checked).length;
  const count = previewOutput.querySelector("[data-preview-token-count]");
  if (count) {
    count.textContent = selectedCount + " of " + inputs.length + " selected";
  }
  const selectAll = previewOutput.querySelector("[data-preview-token-selection-all]");
  if (selectAll instanceof HTMLInputElement) {
    selectAll.disabled = visibleInputs.length === 0;
    selectAll.checked = visibleInputs.length > 0 && selectedVisibleCount === visibleInputs.length;
    selectAll.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleInputs.length;
  }
  const selectBatch = previewOutput.querySelector("[data-preview-token-selection-batch]");
  if (selectBatch instanceof HTMLInputElement) {
    selectBatch.checked = selectedCount === (previewTokenSelection?.tokens?.length || 0);
    selectBatch.indeterminate = selectedCount > 0 && selectedCount < (previewTokenSelection?.tokens?.length || 0);
  }
  syncActionButtons();
}

function syncActionButtons() {
  const formReady = hasRequiredSweepSelections();
  previewButton.disabled = requestBusy || !formReady;
  previewButton.textContent = previewTokenSelection ? "Update Preview" : "Preview";
  syncPreviewCancellationControl();
  sweepButton.disabled = requestBusy || !agentWalletExecutionReady || !hasExecutablePreview || !formReady;
  refreshWalletButton.disabled = requestBusy || walletStatusBusy;
}

function syncPreviewCancellationControl() {
  cancelPreviewButton.hidden = !previewRequestActive;
  cancelPreviewButton.disabled = !previewRequestActive;
}

function hasRequiredSweepSelections() {
  const describeMode = selectedIntentMode() === "describe";
  const hasNaturalIntent = describeMode && hasNaturalPreviewIntent();
  const hasSourceChain = describeMode
    ? hasNaturalIntent
    : form.querySelector('input[name="sourceChainIds"]:checked') instanceof HTMLInputElement;
  const hasSelectedToken = !previewTokenSelection || selectedPreviewTokenIds.size > 0;
  const hasDestination = describeMode
    ? hasNaturalIntent
    : isPerChainNativeMode() || (destinationChainInput instanceof HTMLSelectElement && destinationChainInput.value !== "");
  return hasDestination && hasSourceChain && hasSelectedToken;
}

function hasNaturalPreviewIntent() {
  const input = form.elements.namedItem("intent");
  return input instanceof HTMLInputElement && input.value.trim().length > 0;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}`;
