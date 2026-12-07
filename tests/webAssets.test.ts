import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { frontendHtml, frontendJs } from "../src/server/webAssets.js";
import { maxPreviewNaturalIntentLength } from "../src/intent/naturalPreviewIntent.js";

const rootDir = process.cwd();

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = source.indexOf("\nfunction ", start + 1);
  return source.slice(start, next > start ? next : undefined);
}

function renderPreviewRows(
  guardModePolicy: Record<string, unknown>,
  previewOverrides: Record<string, unknown> = {},
): string {
  const renderPreviewSource = functionBody(frontendJs, "renderPreview");
  const maximumOutflowFormatter = new Function(
    `${functionBody(frontendJs, "formatPreviewMaximumTotalOutflow")}; return formatPreviewMaximumTotalOutflow;`,
  )() as (preview: Record<string, unknown>) => string;
  const serviceFeeFormatter = new Function(
    `${functionBody(frontendJs, "formatSweepDustServiceFee")}; return formatSweepDustServiceFee;`,
  )() as (preview: Record<string, unknown>) => string;
  const dependencies = {
    previewSweepMode: () => "single-destination",
    renderFreshApprovalNotice: () => "",
    formatSweepMode: (value: string) => value,
    formatPreviewDestination: () => "destination",
    chainLabel: (chainId: number) => String(chainId),
    formatChainList: () => "None",
    formatMaxFeePerOperation: () => "1",
    formatPreviewMaximumTotalOutflow: maximumOutflowFormatter,
    formatSweepDustServiceFee: serviceFeeFormatter,
    formatApprovalDestinationScope: () => "scope",
    formatPolicyTokenScope: () => "tokens",
    formatUnixTime: () => "time",
    formatPreviewExpectedReceive: (step: Record<string, unknown>) =>
      `${String(step.expectedBuyAmountRaw)} expected · ${String(step.minBuyAmountRaw)} minimum`,
    renderStepExplanation: () => "",
    escapeHtml: (value: unknown) => String(value),
    skippedAssetStatusLabel: () => "blocked",
    blockedReasonLabel: () => "blocked",
    renderSkippedOperatorAction: () => "action",
    renderSkippedReasonHint: () => "reason",
    renderSkippedDiagnosticHint: () => "diagnostic",
    renderExecutionGroups: () => "",
    renderScanCoverage: () => "",
    definitionList: (rows: unknown) => JSON.stringify(rows),
    renderTokenSelection: () => "",
    renderBlockedReasonSummary: () => "",
    renderInventoryParity: () => "",
  };
  const names = Object.keys(dependencies);
  const factory = new Function(...names, `${renderPreviewSource}; return renderPreview;`);
  const renderPreview = factory(...Object.values(dependencies)) as (...args: unknown[]) => string;
  return renderPreview({
    guardModePolicy,
    policyScope: { sourceChainIds: [], nativeGasFundingChainIds: [], allowedTokens: [] },
    totals: {
      grossUsd: "20",
      estimatedFeesUsd: "0.5",
      expectedNetUsd: "19.5",
      feeBreakdown: { reportingMode: "agent_wallet_aggregate_only", aggregateRouteFeesUsd: "0.5" },
    },
    steps: [],
    skipped: [],
    executionGroups: [],
    ...previewOverrides,
  }, undefined, {}, undefined, undefined, undefined);
}

describe("web assets ordinary UX", () => {
  it("keeps quote and polling internals out of ordinary job summaries", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const ordinaryJob = functionBody(source, "renderJob");
    const recentJob = functionBody(source, "renderRecentJobDetails");

    for (const body of [ordinaryJob, recentJob]) {
      expect(body).not.toContain('["Quotes"');
      expect(body).not.toContain('["Polling"');
      expect(body).not.toContain("quoteIdCount");
      expect(body).not.toContain("pollingIdCount");
    }

    expect(source).toContain("hasQuoteIds");
    expect(source).toContain("hasPollingIds");
  });

  it("keeps Preview session internals out of the ordinary Preview renderer", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const previewRenderer = functionBody(source, "renderPreview");

    expect(previewRenderer).toContain("Preview expires");
    expect(previewRenderer).not.toContain("previewIntentToken");
    expect(previewRenderer).not.toContain("previewHash");
    expect(previewRenderer).not.toContain("tokenRegistryHash");
    expect(previewRenderer).not.toContain("quoteId");
    expect(previewRenderer).not.toContain("pollingId");
    expect(previewRenderer).not.toContain("calldata");
    expect(previewRenderer).toContain('["Source wallet", preview.sourceAddressFingerprint || "unavailable"]');
  });

  it("renders the public maximum outflow and disabled Sweep Dust fee in ordinary Preview", () => {
    const rendered = renderPreviewRows({
      recommendedOutflowLimitUsd: "21",
      serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
    });

    expect(rendered).toContain('["Maximum total outflow","21 USD"]');
    expect(rendered).toContain('["Sweep Dust service fee","Disabled (0 bps; 0 USD cap)"]');
    expect(rendered).not.toContain("recipient");
  });

  it("shows exact expected and minimum receive amounts for each Preview operation", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const previewRenderer = functionBody(source, "renderPreview");
    const formatter = new Function(
      `${functionBody(frontendJs, "formatEvmNativeAmountFromRaw")};` +
      `${functionBody(frontendJs, "formatPreviewExpectedReceive")};` +
      "return formatPreviewExpectedReceive;",
    )() as (step: Record<string, unknown>) => string;

    expect(previewRenderer).toContain("Expected receive:");
    expect(previewRenderer).toContain("formatPreviewExpectedReceive(step)");
    expect(formatter({
      buySymbol: "ETH",
      expectedBuyAmountRaw: "1234500000000000000",
      minBuyAmountRaw: "1200000000000000000",
    })).toBe("1.2345 ETH expected · 1.2 ETH minimum");
    expect(formatter({ buySymbol: "ETH", expectedBuyAmountRaw: "invalid", minBuyAmountRaw: "1" }))
      .toBe("Unavailable");
  });

  it("does not label a drifted service-fee policy as disabled", () => {
    const rendered = renderPreviewRows({
      recommendedOutflowLimitUsd: "21",
      serviceFee: { enabled: true, bps: "25", recipient: "hidden", capUsd: "1" },
    });

    expect(rendered).toContain('["Sweep Dust service fee","Not safely disabled - do not execute"]');
    expect(rendered).not.toContain("Disabled (0 bps; 0 USD cap)");
    expect(rendered).not.toContain("hidden");
  });

  it("reads only public guard policy fee fields in the ordinary Preview rows", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const previewRenderer = functionBody(source, "renderPreview");
    const outflowFormatter = functionBody(source, "formatPreviewMaximumTotalOutflow");
    const feeFormatter = functionBody(source, "formatSweepDustServiceFee");

    expect(previewRenderer).toContain('["Maximum total outflow", formatPreviewMaximumTotalOutflow(preview)]');
    expect(previewRenderer).toContain('["Sweep Dust service fee", formatSweepDustServiceFee(preview)]');
    expect(outflowFormatter).toContain("preview?.guardModePolicy?.recommendedOutflowLimitUsd");
    expect(feeFormatter).toContain("preview?.guardModePolicy?.serviceFee");
    expect(`${outflowFormatter}${feeFormatter}`).not.toContain("tokenRecipientAllowlistAddress");
    expect(`${outflowFormatter}${feeFormatter}`).not.toContain("recipient");
    expect(`${outflowFormatter}${feeFormatter}`).not.toContain("previewHash");
  });

  it("uses one accessible immutable Preview modal without native browser confirmation", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const confirm = functionBody(source, "confirmSweepSubmission");
    const clearPreview = functionBody(source, "clearExecutablePreview");
    const submitJob = functionBody(source, "submitJob");
    const approvalNotice = functionBody(source, "renderFreshApprovalNotice");
    const previewRenderer = functionBody(source, "renderPreview");

    expect(source).toContain('id="sweepConsentDialog"');
    expect(source).toContain('aria-labelledby="sweepConsentTitle"');
    expect(source).toContain('aria-describedby="sweepConsentDescription"');
    expect(source).toContain('id="cancelSweepConsentButton"');
    expect(source).toContain('id="confirmSweepConsentButton"');
    expect(source).toContain('sweepConsentDialog?.addEventListener("cancel"');
    expect(source).toContain("event.preventDefault()");
    expect(source).toContain("closeSweepConsentDialog(false)");
    expect(source).toContain("@media (forced-colors: active)");
    expect(source).toContain("outline: 3px solid Highlight");
    expect(confirm).toContain("agentWalletExecutionReady");
    expect(confirm).toContain("hasExecutablePreview");
    expect(confirm).toContain("previewIntentExpired()");
    expect(confirm).toContain("consentReviewHtml(confirmedPreview, confirmedPreviewSettings)");
    expect(confirm).toContain("sweepConsentDialog.showModal()");
    expect(clearPreview).toContain("closeSweepConsentDialog(false)");
    expect(submitJob).toContain("if (!await confirmSweepSubmission())");
    expect(submitJob.indexOf("if (!await confirmSweepSubmission())")).toBeLessThan(submitJob.indexOf('postJson("/jobs"'));
    expect(source).not.toContain("window.confirm(");
    expect(approvalNotice).toContain("One application confirmation covers this exact batch");
    expect(source).not.toContain("MetaMask will ask for a separate confirmation");
    expect(source).not.toContain("one separate MetaMask confirmation");
    expect(source).not.toContain("Guard Mode");
    expect(previewRenderer).not.toContain("Wallet confirmation limit");
    expect(previewRenderer).not.toContain("Wallet confirmation window");
    expect(previewRenderer).not.toContain("Wallet confirmation valid until");
  });

  it("renders every bounded operation and skipped asset in the exact consent review", () => {
    const review = functionBody(frontendJs, "consentReviewHtml");
    expect(review).toContain("steps.length + skipped.length > 512");
    expect(review).toContain("Sequential, non-atomic batch");
    expect(review).toContain("A later failure does not roll back an earlier confirmed operation");
    expect(review).toContain("steps.map((step, index)");
    expect(review).toContain("skipped.map((item, index)");
    expect(review).toContain("consentAssetAlias(step)");
    expect(review).toContain("consentAssetAlias(item)");
    expect(frontendJs).toContain('["Source chains", formatChainList(preview.policyScope?.sourceChainIds)]');
    expect(frontendJs).toContain('["Selected assets value", (preview.totals?.grossUsd || "unavailable") + " USD"]');
    expect(review).toContain('aria-label="Reviewed operations"');
    expect(review).toContain('aria-label="Reviewed skipped assets"');
    expect(review).not.toContain("quoteId");
    expect(review).not.toContain("pollingId");
    expect(review).not.toContain("calldata");
    expect(review).not.toContain("tokenAddress");
    expect(review).not.toContain("walletAddress");
    expect(review).not.toContain("previewHash");
  });

  it("pages a 512-asset selection with at most 80 mounted rows and keeps batch selection outside the DOM", () => {
    const renderer = functionBody(frontendJs, "renderTokenSelection");
    const filter = functionBody(frontendJs, "applyPreviewTokenFilter");
    const payload = functionBody(frontendJs, "formPayload");
    const controls = functionBody(frontendJs, "syncPreviewTokenSelectionControls");

    expect(frontendJs).toContain("const tokenSelectionPageSize = 80");
    expect(frontendJs).toContain("let selectedPreviewTokenIds = new Set()");
    expect(renderer).toContain("filteredTokens.slice(pageStart, pageStart + tokenSelectionPageSize)");
    expect(renderer).toContain('data-preview-token-selection-batch');
    expect(renderer).toContain('data-preview-token-page="previous"');
    expect(renderer).toContain('data-preview-token-page="next"');
    expect(renderer).toContain("token.tokenFingerprint");
    expect(filter).toContain("previewTokenSelectionPage = 0");
    expect(filter).toContain("rerenderPreviewTokenSelection()");
    expect(filter).toContain("filter.focus()");
    expect(filter).toContain("filter.setSelectionRange(filter.value.length, filter.value.length)");
    expect(payload).toContain("const selectedTokenIds = [...selectedPreviewTokenIds]");
    expect(payload).not.toContain('querySelectorAll("[data-preview-token-selection]:checked")');
    expect(controls).toContain("selectedPreviewTokenIds.size");
  });

  it("makes Describe and Manual controls mutually exclusive instead of silently mixing precedence", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const syncMode = functionBody(source, "syncIntentModeControls");
    const payload = functionBody(source, "formPayload");
    const readiness = functionBody(source, "hasRequiredSweepSelections");

    expect(source).toContain('name="intentMode" type="radio" value="describe" checked');
    expect(source).toContain('name="intentMode" type="radio" value="manual"');
    expect(source).toContain("Describe mode is active. Manual route controls are hidden and disabled.");
    expect(source).toContain("Manual controls are active. The description field is hidden and disabled.");
    expect(syncMode).toContain('form.querySelectorAll("[data-describe-control]")');
    expect(syncMode).toContain('form.querySelectorAll("[data-manual-control]")');
    expect(syncMode).toContain("control.disabled = requestBusy || !describeMode");
    expect(syncMode).toContain("control.disabled = requestBusy || describeMode");
    expect(payload).toContain('const describeMode = selectedIntentMode() === "describe"');
    expect(payload).toContain('const naturalIntent = describeMode ? String(data.get("intent") || "").trim() : ""');
    expect(payload).toContain("if (forPreview && describeMode)");
    expect(readiness).toContain("const describeMode = selectedIntentMode() === \"describe\"");
    expect(readiness).not.toContain("hasNaturalIntent || form.querySelector");
  });

  it("lets the user cancel Preview and fences every late stale result", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const preview = functionBody(source, "previewSweep");
    const poll = functionBody(source, "pollPreviewJob");
    const cancel = functionBody(source, "cancelActivePreviewJobFromUi");
    const pageHide = functionBody(source, "cancelActivePreviewJobOnPageHide");
    const syncControl = functionBody(source, "syncPreviewCancellationControl");

    expect(source).toContain('id="cancelPreviewButton" type="button" hidden disabled');
    expect(source).toContain('cancelPreviewButton.addEventListener("click"');
    expect(preview).toContain("const previewAttempt = ++previewAttemptSequence");
    expect(preview).toContain("previewRequestActive = true");
    expect(preview).toContain("const result = await pollPreviewJob(previewJobId, previewAttempt)");
    expect(preview).toContain("if (previewAttempt !== previewAttemptSequence)");
    expect(preview).toContain("await cancelPreviewJob(previewJobId)");
    expect(poll).toContain("previewAttempt !== previewAttemptSequence");
    expect(cancel).toContain("previewAttemptSequence += 1");
    expect(cancel).toContain('clearExecutablePreview("Cancelled")');
    expect(cancel).toContain('previewState.textContent = "Cancelled"');
    expect(cancel.indexOf("setBusy(false)")).toBeLessThan(cancel.indexOf("await cancelPreviewJob(previewJobId)"));
    expect(cancel).not.toContain('postJson("/jobs"');
    expect(pageHide).toContain("previewAttemptSequence += 1");
    expect(syncControl).toContain("cancelPreviewButton.hidden = !previewRequestActive");
    expect(syncControl).toContain("cancelPreviewButton.disabled = !previewRequestActive");
  });

  it("renders only safe exact Preview bindings in the consent modal", () => {
    const bindingsSource = functionBody(frontendJs, "consentBindingRows");
    const dependencies = {
      previewSweepMode: () => "single-destination",
      formatPreviewDestination: () => "ETH on Linea",
      formatChainList: () => "Linea, Base",
      safeCount: (value: unknown) => String(value),
      formatPreviewMaximumTotalOutflow: () => "25 USD",
      formatMaxFeePerOperation: () => "1",
      formatSweepDustServiceFee: () => "Disabled (0 bps; 0 USD cap)",
      formatPreviewCleanupLoss: () => "Not separately reported",
      previewIntentExpiresAtUnixSeconds: 1_900,
      formatUnixDateTime: () => "expiry-time",
    };
    const names = Object.keys(dependencies);
    const factory = new Function(...names, `${bindingsSource}; return consentBindingRows;`);
    const bindings = factory(...Object.values(dependencies)) as (
      preview: Record<string, unknown>,
      settings: Record<string, unknown>,
    ) => unknown;
    const rendered = JSON.stringify(bindings({
      sourceAddressFingerprint: "0x1234…5678",
      totals: { grossUsd: "12.5", feeBreakdown: { aggregateRouteFeesUsd: "0.75" } },
      policyScope: { sourceChainIds: [59144, 8453] },
      steps: [{ quoteId: "private-quote", calldata: "private-calldata" }],
      skipped: [],
      walletAddress: "private-wallet-address",
      previewHash: "private-preview-hash",
    }, {
      maxTotalSweepUsd: "20",
      maxSlippagePercent: "0.5",
      allowUneconomicSwaps: true,
    }));

    expect(rendered).toContain("Source wallet fingerprint");
    expect(rendered).toContain("0x1234…5678");
    expect(rendered).toContain("ETH on Linea");
    expect(rendered).toContain("Source chains");
    expect(rendered).toContain("Linea, Base");
    expect(rendered).toContain("Selected assets value");
    expect(rendered).toContain("12.5 USD");
    expect(rendered).toContain("Max total sweep");
    expect(rendered).toContain("Maximum total outflow");
    expect(rendered).toContain("Estimated route fees");
    expect(rendered).toContain("Max fee per operation");
    expect(rendered).toContain("Sweep Dust service fee");
    expect(rendered).toContain("Cleanup loss");
    expect(rendered).toContain("Max slippage");
    expect(rendered).toContain("Allow uneconomic cleanup");
    expect(rendered).toContain("expiry-time");
    expect(rendered).not.toContain("private-quote");
    expect(rendered).not.toContain("private-calldata");
    expect(rendered).not.toContain("private-wallet-address");
    expect(rendered).not.toContain("private-preview-hash");
  });

  it("renders the Preview-bound cleanup cost instead of hiding a cleanup loss", () => {
    const formatterSource = functionBody(frontendJs, "formatPreviewCleanupLoss");
    const factory = new Function(`${formatterSource}; return formatPreviewCleanupLoss;`);
    const formatter = factory() as (preview: Record<string, unknown>) => string;

    expect(formatter({ totals: { cleanupCostUsd: "2" } })).toBe("2 USD");
    expect(formatter({ totals: { cleanupCostUsd: "0" } })).toBe("0 USD");
    expect(formatter({ totals: {} })).toBe("Not separately reported");
    expect(formatter({ totals: { cleanupLossUsd: "9" } })).toBe("Not separately reported");
  });

  it("keeps registry and internal hashes out of the ordinary UI", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const registryRenderer = functionBody(source, "renderTokenRegistryStatus");

    expect(registryRenderer).not.toContain("metadata.sha256");
    expect(registryRenderer).not.toContain("registrySha256");
    expect(registryRenderer).not.toContain("publicKeyFingerprint");
    expect(registryRenderer).not.toContain("SHA-256");
    expect(registryRenderer).not.toContain("Signed registry");
    expect(registryRenderer).not.toContain("Public key fingerprint");
  });

  it("renders the complete bounded Preview batch and avoids private route data", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const previewRenderer = functionBody(source, "renderPreview");
    const selected = Array.from({ length: 256 }, (_, index) => ({
      type: "swap",
      chainId: 8453,
      sellSymbol: `SAFE${index}`,
      buySymbol: "ETH",
      sellAmountHuman: String(index + 1),
      estimatedUsdValue: "1",
      estimatedFeesUsd: "0.01",
      expectedBuyAmountRaw: "1000000000000000",
      minBuyAmountRaw: "900000000000000",
      quoteId: `private-quote-${index}`,
      calldata: `private-calldata-${index}`,
      previewHash: `private-preview-hash-${index}`,
      tokenAddress: `private-token-address-${index}`,
      walletAddress: `private-wallet-address-${index}`,
    }));
    const blocked = Array.from({ length: 256 }, (_, index) => ({
      chainId: 8453,
      symbol: `BLOCKED${index}`,
      diagnosticCode: "risk.unsafe",
      admission: "HARD_BLOCKED",
      reason: `private-raw-reason-${index}`,
      pollingId: `private-polling-${index}`,
    }));
    const rendered = renderPreviewRows(
      {
        recommendedOutflowLimitUsd: "512",
        serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
      },
      { steps: selected, skipped: blocked },
    );

    expect(previewRenderer).toContain("preview.steps.map((step)");
    expect(previewRenderer).toContain("preview.skipped.map((item)");
    expect(previewRenderer).not.toContain(".slice(");
    expect(previewRenderer).not.toContain("more route detail(s) hidden");
    for (let index = 0; index < 256; index += 1) {
      expect(rendered).toContain(`SAFE${index}`);
      expect(rendered).toContain(`BLOCKED${index}`);
    }
    expect(previewRenderer).toContain("blockedReasonLabel(item.diagnosticCode)");
    expect(previewRenderer).not.toContain("escapeHtml(item.reason)");
    expect(previewRenderer).not.toContain("diagnosticDetails");
    expect(previewRenderer).not.toContain("rawDiagnostics");
    expect(rendered).not.toContain("private-quote");
    expect(rendered).not.toContain("private-polling");
    expect(rendered).not.toContain("private-calldata");
    expect(rendered).not.toContain("private-preview-hash");
    expect(rendered).not.toContain("private-token-address");
    expect(rendered).not.toContain("private-wallet-address");
    expect(rendered).not.toContain("private-raw-reason");
  });

  it("groups ordinary skipped summaries by safe category labels", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    const blockedSummary = functionBody(source, "renderBlockedReasonSummary");

    expect(blockedSummary).toContain("const label = blockedReasonLabel(diagnostic)");
    expect(blockedSummary).toContain("counts.set(label");
    expect(blockedSummary).toContain("blockedReasonCategorySummaryText(label)");
    expect(blockedSummary).not.toContain("counts.set(diagnostic");
    expect(blockedSummary).not.toContain("skippedDiagnosticSummaryText(diagnostic)");
  });

  it("contains no browser Extension account-selection product flow", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");
    expect(source).not.toContain("browser-wallet");
    expect(source).not.toContain("wallet_requestPermissions");
    expect(source).not.toContain("eip6963");
    expect(source).not.toContain("External EOA");
    expect(source).not.toContain("external-wallet-status");
  });

  it("shows only safe BYOK readiness metadata", () => {
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");

    expect(source).toContain('id="walletAddressFingerprint"');
    expect(source).toContain('id="walletMnemonicEncryption"');
    expect(source).toContain('id="walletRuntimeUnlock"');
    expect(source).toContain("status.activeAddressFingerprint || \"unavailable\"");
    expect(source).not.toContain("MM_PASSWORD");
    expect(source).not.toContain("MM_MNEMONIC");
  });

  it("renders quote-only provider truth and blocker-specific local recovery without browser secrets", () => {
    const providerRenderer = functionBody(frontendJs, "renderQuoteProviderStatus");
    const blockerFormatter = functionBody(frontendJs, "agentWalletBlockerRecovery");

    expect(providerRenderer).toContain('provider.executionMode === "quote-only" ? "quote-only" : "unavailable"');
    expect(providerRenderer).not.toContain("· executable ·");
    expect(blockerFormatter).toContain("Execution authority: install the independently signed reviewed Agent Wallet bundle");
    expect(blockerFormatter).toContain("Authentication: run the isolated BYOK login locally");
    expect(blockerFormatter).toContain("Wallet mode: select the isolated existing-wallet BYOK profile locally");
    expect(blockerFormatter).toContain("never enter it in this browser");
    expect(blockerFormatter).toContain("it is not swap consent");
    expect(blockerFormatter).not.toContain("MM_PASSWORD");
    expect(blockerFormatter).not.toContain("MM_MNEMONIC");
  });

  it("renders the BYOK wallet mode through a safe frontend formatter", () => {
    const formatter = new Function(
      `${functionBody(frontendJs, "formatWalletMode")}; return formatWalletMode;`,
    )() as (value: unknown) => string;
    const source = readFileSync(join(rootDir, "src/server/webAssets.ts"), "utf8");

    expect(formatter("byok")).toBe("BYOK");
    expect(formatter("server-wallet")).toBe("Server wallet");
    expect(formatter("eoa")).toBe("EOA");
    expect(formatter("<img src=x onerror=alert(1)>")).toBe("unknown");
    expect(source).toContain("walletMode.textContent = formatWalletMode(status.walletMode)");
    expect(source).toContain(
      "sweepButton.disabled = requestBusy || !agentWalletExecutionReady || !hasExecutablePreview || !formReady",
    );
  });

  it("keeps unavailable BYOK encryption and runtime-unlock status unknown", () => {
    const formatter = new Function(
      `${functionBody(frontendJs, "formatOptionalBooleanStatus")}; return formatOptionalBooleanStatus;`,
    )() as (value: unknown, trueLabel: string, falseLabel: string) => string;

    expect(formatter(true, "encrypted", "not encrypted")).toBe("encrypted");
    expect(formatter(false, "encrypted", "not encrypted")).toBe("not encrypted");
    expect(formatter(undefined, "encrypted", "not encrypted")).toBe("unknown");
    expect(formatter(null, "configured", "missing")).toBe("unknown");
  });

  it("syncs the Web UI intent maxlength attribute with maxPreviewNaturalIntentLength", () => {
    expect(maxPreviewNaturalIntentLength).toBe(500);
    expect(frontendHtml).toContain(`input name="intent" maxlength="${maxPreviewNaturalIntentLength}"`);
  });
});
