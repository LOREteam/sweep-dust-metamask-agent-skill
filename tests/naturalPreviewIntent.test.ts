import { entropyToMnemonic } from "@scure/bip39";
import { wordlist as czechBip39Wordlist } from "@scure/bip39/wordlists/czech";
import { wordlist as englishBip39Wordlist } from "@scure/bip39/wordlists/english";
import { wordlist as frenchBip39Wordlist } from "@scure/bip39/wordlists/french";
import { wordlist as italianBip39Wordlist } from "@scure/bip39/wordlists/italian";
import { wordlist as japaneseBip39Wordlist } from "@scure/bip39/wordlists/japanese";
import { wordlist as koreanBip39Wordlist } from "@scure/bip39/wordlists/korean";
import { wordlist as portugueseBip39Wordlist } from "@scure/bip39/wordlists/portuguese";
import { wordlist as simplifiedChineseBip39Wordlist } from "@scure/bip39/wordlists/simplified-chinese";
import { wordlist as spanishBip39Wordlist } from "@scure/bip39/wordlists/spanish";
import { wordlist as traditionalChineseBip39Wordlist } from "@scure/bip39/wordlists/traditional-chinese";
import { describe, expect, it } from "vitest";

import { SUPPORTED_CHAINS } from "../src/config/chains.js";
import { previewArgumentsFromNaturalIntent } from "../src/intent/naturalPreviewIntent.js";

const syntheticValidEnglishMnemonics = [
  [12, entropyToMnemonic(new Uint8Array(16), englishBip39Wordlist)],
  [15, entropyToMnemonic(new Uint8Array(20), englishBip39Wordlist)],
  [18, entropyToMnemonic(new Uint8Array(24), englishBip39Wordlist)],
  [21, entropyToMnemonic(new Uint8Array(28), englishBip39Wordlist)],
  [24, entropyToMnemonic(new Uint8Array(32), englishBip39Wordlist)],
] as const;
const syntheticTwelveWordEnglishMnemonic = syntheticValidEnglishMnemonics[0][1];
const syntheticValidBip39MnemonicsByLanguage = [
  ["Czech", entropyToMnemonic(new Uint8Array(16), czechBip39Wordlist)],
  ["English", syntheticTwelveWordEnglishMnemonic],
  ["French", entropyToMnemonic(new Uint8Array(16), frenchBip39Wordlist)],
  ["Italian", entropyToMnemonic(new Uint8Array(16), italianBip39Wordlist)],
  ["Japanese", entropyToMnemonic(new Uint8Array(16), japaneseBip39Wordlist)],
  ["Korean", entropyToMnemonic(new Uint8Array(16), koreanBip39Wordlist)],
  ["Portuguese", entropyToMnemonic(new Uint8Array(16), portugueseBip39Wordlist)],
  ["Simplified Chinese", entropyToMnemonic(new Uint8Array(16), simplifiedChineseBip39Wordlist)],
  ["Spanish", entropyToMnemonic(new Uint8Array(16), spanishBip39Wordlist)],
  ["Traditional Chinese", entropyToMnemonic(new Uint8Array(16), traditionalChineseBip39Wordlist)],
] as const;

function argsToRecord(args: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    record[args[index]!] = args[index + 1]!;
  }
  return record;
}

function expectCredentialLikeIntentRejectedWithoutEcho(unsafeIntent: string): void {
  let thrown: unknown;
  try {
    previewArgumentsFromNaturalIntent(unsafeIntent, []);
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toMatchObject({
    name: "SweepDustError",
    message: "Natural Preview intent must not contain wallet credentials",
    code: "INVARIANT_FAILED",
    details: {
      field: "--intent",
      reasonCode: "credential_like_intent",
    },
  });
  expect(String(thrown)).not.toContain(unsafeIntent);
  expect(JSON.stringify(thrown)).not.toContain(unsafeIntent);
}

describe("previewArgumentsFromNaturalIntent", () => {
  it.each([
    ["password assignment", "collect dust into Base ETH with password=do-not-store-this"],
    ["private key", "collect dust into Base ETH with private key 0x" + "1".repeat(64)],
    ["valid English BIP39 phrase", syntheticTwelveWordEnglishMnemonic],
  ])("rejects credential-like intent without echoing it: %s", (_label, unsafeIntent) => {
    expectCredentialLikeIntentRejectedWithoutEcho(unsafeIntent);
  });

  it.each(syntheticValidEnglishMnemonics.flatMap(([wordCount, mnemonic]) => [
    [`${wordCount}-word before ordinary sweep text`, `${mnemonic}, then collect dust from all chains into Base ETH`],
    [`${wordCount}-word after ordinary sweep text`, `collect dust from all chains into Base ETH using: ${mnemonic}.`],
  ]))("rejects an embedded valid English BIP39 phrase %s", (_position, unsafeIntent) => {
    expectCredentialLikeIntentRejectedWithoutEcho(unsafeIntent);
  });

  it.each(syntheticValidBip39MnemonicsByLanguage)(
    "rejects an embedded valid %s BIP39 phrase",
    (_language, mnemonic) => {
      expectCredentialLikeIntentRejectedWithoutEcho(
        `collect dust from all chains into Base ETH using: ${mnemonic}.`,
      );
    },
  );

  it("does not reject an ordinary twelve-word intent that is not a valid BIP39 mnemonic", () => {
    expect(() => previewArgumentsFromNaturalIntent(
      "please collect dust assets from every supported chain into base eth now",
      [],
    )).not.toThrow();
  });

  it("rejects an invalid-checksum BIP39 candidate because it may still be a mistyped secret", () => {
    const invalidChecksumCandidate = Array(12).fill("abandon").join(" ");

    expectCredentialLikeIntentRejectedWithoutEcho(
      `please collect dust assets from every supported chain into Base ETH ${invalidChecksumCandidate}`,
    );
  });

  it("understands junk and trash as dust threshold words", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect junk under $100 from all chains into Base ETH, fee under $1 per operation, max slippage 10%",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-symbol": "ETH",
      "--max-dust-usd": "100",
      "--max-fee-per-operation-usd": "1",
      "--max-slippage-percent": "10",
    });
    expect(args["--allow-uneconomic-swaps"]).toBeUndefined();
  });

  it("understands Russian мусор as a dust threshold word", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери мусор до $100 со всех сетей в Linea ETH, комиссия до $1 за операцию, слиппейдж до 10%",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "59144",
      "--destination-symbol": "ETH",
      "--max-dust-usd": "100",
      "--max-fee-per-operation-usd": "1",
      "--max-slippage-percent": "10",
    });
  });

  it("normalizes the Russian single-destination phrase from the v3 goal", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери всю пыль со всех сетей в Linea ETH",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "59144",
      "--destination-symbol": "ETH",
    });
    expect(args["--allow-uneconomic-swaps"]).toBeUndefined();
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it.each(SUPPORTED_CHAINS.filter((chain) => chain.nativeTokenSymbol !== "CELO").map((chain) => [
    chain.name,
    chain.aliases[0],
    String(chain.chainId),
    chain.nativeTokenSymbol,
  ] as const))("normalizes explicit single-destination intent for %s", (_name, alias, chainId, nativeSymbol) => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      `collect dust from all chains into ${alias}`,
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": chainId,
      "--destination-symbol": nativeSymbol,
    });
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it("keeps Celo as an explicit source chain while CELO alone is ambiguous as a destination", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from Celo into Linea ETH",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "42220",
      "--destination-chain": "59144",
      "--destination-symbol": "ETH",
    });
  });

  it.each(["ETH", "BNB", "POL", "AVAX", "CELO", "ARB", "OP"] as const)(
    "does not infer a destination chain from native symbol %s alone",
    (symbol) => {
      expect(() => previewArgumentsFromNaturalIntent(
        `collect dust from all chains into ${symbol}`,
        [],
      )).toThrow(/Natural Preview intent is ambiguous/);
    },
  );

  it("does not treat a fee amount as the dust cap", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from Base into Base ETH, fee not above $0.1 per operation, slippage up to 5%",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "8453",
      "--destination-chain": "8453",
      "--destination-symbol": "ETH",
      "--max-fee-per-operation-usd": "0.1",
      "--max-slippage-percent": "5",
    });
    expect(args["--max-dust-usd"]).toBeUndefined();
  });

  it("does not treat a Russian fee amount as the dust cap", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери пыль из Бейс в Линея ETH, комиссия не выше $1 за операцию",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "8453",
      "--destination-chain": "59144",
      "--destination-symbol": "ETH",
      "--max-fee-per-operation-usd": "1",
    });
    expect(args["--max-dust-usd"]).toBeUndefined();
  });

  it("treats Russian native-token conversion without a destination chain as per-chain native", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери пыль со всех сетей в нативки",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
  });

  it("normalizes the Russian per-chain-native phrase from the v3 goal", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "свапни всю пыль в нативные монеты каждой сети",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
    });
    expect(args["--allow-uneconomic-swaps"]).toBeUndefined();
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it("keeps explicit English cleanup-over-profit separate from all-dust scope", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "swap all dust into native tokens on each chain even if fees exceed value",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
      "--allow-uneconomic-swaps": "true",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
  });

  it("does not confuse all-supported source chains with all-dust cleanup", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from all chains into Base ETH",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-symbol": "ETH",
    });
    expect(args["--allow-uneconomic-swaps"]).toBeUndefined();
  });

  it("keeps Russian per-chain-native settings simple and per-operation scoped", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "свапни пыль до $200 со всех сетей в нативные монеты каждой сети, комиссия не выше $1 за свап",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
      "--max-dust-usd": "200",
      "--max-fee-per-operation-usd": "1",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it("keeps English per-chain-native settings simple and per-transaction scoped", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "convert dust under $200 into native tokens on each chain, fee not above $1 per transaction",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
      "--max-dust-usd": "200",
      "--max-fee-per-operation-usd": "1",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it("treats gas-token conversion without a destination chain as per-chain native", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from all chains into gas tokens",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
  });

  it("treats Russian gas-token conversion without a destination chain as per-chain native", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери пыль со всех сетей в газовые монеты",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
    });
    expect(args["--destination-chain"]).toBeUndefined();
    expect(args["--destination-symbol"]).toBeUndefined();
  });

  it("requires explicit cleanup language before allowing uneconomic swaps", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from all chains into Base ETH, swap anyway even if fees exceed value",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-symbol": "ETH",
      "--allow-uneconomic-swaps": "true",
    });
  });

  it("requires explicit Russian cleanup-over-profit language before allowing uneconomic swaps", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "собери мусор со всех сетей в Base ETH, свапай всё равно даже если комиссия выше стоимости",
      [],
    ));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-symbol": "ETH",
      "--allow-uneconomic-swaps": "true",
    });
  });
});
