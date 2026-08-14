#!/usr/bin/env node
console.error(JSON.stringify({
  stage: "inventory",
  completedSourceChainCount: 1,
  totalSourceChainCount: 2,
}));
console.error(JSON.stringify({
  stage: "quoting",
  completedCandidateCount: 1,
  totalCandidateCount: 3,
}));
console.log(JSON.stringify({
  summary: {
    sweepMode: "per-chain-native",
    executableStepCount: 1,
    blockedCount: 1,
    recommendedAction: "Review selected assets.",
    topSkipReasons: [{ diagnosticCode: "no_quote_unavailable", count: 1 }],
    blockedDiagnosticDetails: { noQuote: { quoteUnavailable: 1 } },
    blockedReasonGroups: { noQuote: 1 },
  },
  assets: {
    totalCount: 2,
    defaultSelectedCount: 1,
    groups: [{
      assets: [
        { status: "executable", selected: true },
        { status: "blocked", selected: false },
      ],
    }],
  },
}));
