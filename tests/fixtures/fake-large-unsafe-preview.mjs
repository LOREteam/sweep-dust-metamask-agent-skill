const assets = Array.from({ length: 60 }, (_, index) => ({
  status: index % 3 === 0 ? "executable" : "blocked",
  selected: index % 2 === 0,
  token: "0x" + String(index).padStart(40, "0"),
  quoteId: "quote-secret-" + index,
  reason: "raw diagnostics " + index,
}));

console.log(JSON.stringify({
  summary: {
    sweepMode: "per-chain-native",
    requestedChainCount: 9,
    completedChainCount: 9,
    executableStepCount: 20,
    blockedCount: 40,
    blockedDiagnosticDetails: {
      noQuote: {
        agentWalletNetworkFeeAmountValidationFailed: 2,
        "quote-id-0x00000000000000000000000000000000000000aa": 1,
      },
      agentWalletQuoteParseShape: {
        "quoteId.object.keys.quoteId_tokenAddress_calldata": 1,
        "networkFee.object.keys.amount_symbol": 2,
      },
      rawDiagnostics: {
        "0x00000000000000000000000000000000000000bb": 1,
      },
    },
    blockedReasonGroups: {
      noQuote: 40,
      rawDiagnostics: 1,
      unsupported: "not-a-count",
    },
  },
  assets: {
    totalCount: 60,
    defaultSelectedCount: 30,
    groups: [{ assets }],
  },
}));
