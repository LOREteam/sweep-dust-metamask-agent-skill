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
import {
  LOCALIZED_EXPLICIT_TOKEN_ALIASES,
  maxPreviewNaturalIntentLength,
  previewArgumentsFromNaturalIntent,
} from "../src/intent/naturalPreviewIntent.js";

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

  it.each(SUPPORTED_CHAINS.map((chain) => [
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
    expect(args["--destination-token"]).toBeUndefined();
    expect(args["--max-total-usd"]).toBeUndefined();
  });

  it("keeps Celo as an explicit source chain and unique single-chain native destination", () => {
    const fromCelo = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from Celo into Linea ETH",
      [],
    ));
    expect(fromCelo).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "42220",
      "--destination-chain": "59144",
      "--destination-symbol": "ETH",
    });

    const intoCelo = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from all chains into CELO",
      [],
    ));
    expect(intoCelo).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "42220",
      "--destination-symbol": "CELO",
    });
    expect(intoCelo["--destination-token"]).toBeUndefined();
  });

  it.each([
    ["BNB", "56", "BNB"],
    ["POL", "137", "POL"],
    ["MATIC", "137", "POL"],
    ["AVAX", "43114", "AVAX"],
    ["CELO", "42220", "CELO"],
  ] as const)(
    "resolves unique single-chain native symbol %s to chain %s (%s)",
    (symbol, chainId, expectedSymbol) => {
      const args = argsToRecord(previewArgumentsFromNaturalIntent(
        `collect dust from all chains into ${symbol}`,
        [],
      ));

      expect(args).toMatchObject({
        "--sweep-mode": "single-destination",
        "--source-chains": "all-supported",
        "--destination-chain": chainId,
        "--destination-symbol": expectedSymbol,
      });
      expect(args["--destination-token"]).toBeUndefined();
    },
  );

  it.each(["ETH", "ARB", "OP", "USDC", "USDT"] as const)(
    "does not infer a destination chain from multi-chain or ambiguous symbol %s alone",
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

  it("sets maxPreviewNaturalIntentLength to 500 and exports localized explicit token aliases", () => {
    expect(maxPreviewNaturalIntentLength).toBe(500);
    expect(LOCALIZED_EXPLICIT_TOKEN_ALIASES.get("линея")).toBe("LINEA");
    expect(LOCALIZED_EXPLICIT_TOKEN_ALIASES.get("лінея")).toBe("LINEA");
    expect(LOCALIZED_EXPLICIT_TOKEN_ALIASES.get("эфир")).toBe("ETH");
    expect(LOCALIZED_EXPLICIT_TOKEN_ALIASES.get("юсдс")).toBe("USDC");
    expect(LOCALIZED_EXPLICIT_TOKEN_ALIASES.get("юсдт")).toBe("USDT");
  });

  it("extracts ERC-20 destination tokens without requiring the literal word token", () => {
    const usdcOnBase = argsToRecord(previewArgumentsFromNaturalIntent(
      "swap all dust into USDC on Base",
      [],
    ));
    expect(usdcOnBase).toEqual({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
    });

    const baseUsdc = argsToRecord(previewArgumentsFromNaturalIntent(
      "collect dust from Arbitrum and Optimism into Base USDC",
      [],
    ));
    expect(baseUsdc).toEqual({
      "--sweep-mode": "single-destination",
      "--source-chains": "10,42161",
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
    });

    const arbOnArbitrum = argsToRecord(previewArgumentsFromNaturalIntent(
      "swap dust into ARB on Arbitrum",
      [],
    ));
    expect(arbOnArbitrum).toEqual({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "42161",
      "--destination-token": "ARB",
      "--destination-symbol": "ARB",
    });
  });

  it("resolves localized chain-named ERC-20 targets and Russian asset/typo variants", () => {
    expect(previewArgumentsFromNaturalIntent(
      "Свапни все акивы во всех сетях в актив линея в сети линея",
      [],
    )).toEqual([
      "--sweep-mode", "single-destination",
      "--source-chains", "all-supported",
      "--destination-chain", "59144",
      "--destination-token", "LINEA",
      "--destination-symbol", "LINEA",
    ]);

    expect(previewArgumentsFromNaturalIntent(
      "поменяй всю пыль в актив линея",
      [],
    )).toEqual([
      "--sweep-mode", "single-destination",
      "--source-chains", "all-supported",
      "--destination-chain", "59144",
      "--destination-token", "LINEA",
      "--destination-symbol", "LINEA",
    ]);

    expect(previewArgumentsFromNaturalIntent(
      "переведи всю пыль в актив эфир в сети линея",
      [],
    )).toEqual([
      "--sweep-mode", "single-destination",
      "--source-chains", "all-supported",
      "--destination-chain", "59144",
      "--destination-symbol", "ETH",
    ]);

    expect(previewArgumentsFromNaturalIntent(
      "swap all dust into asset linea on linea",
      [],
    )).toEqual([
      "--sweep-mode", "single-destination",
      "--source-chains", "all-supported",
      "--destination-chain", "59144",
      "--destination-token", "LINEA",
      "--destination-symbol", "LINEA",
    ]);

    expect(argsToRecord(previewArgumentsFromNaturalIntent(
      "поменяй все монетки и акивы до $15 в актив юсдс в сети бейс",
      [],
    ))).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
      "--max-dust-usd": "15",
    });
  });

  it("keeps chain counts and token counts separate from USD caps", () => {
    const noUsd = argsToRecord(previewArgumentsFromNaturalIntent(
      "swap 4 tokens across 3 chains into Base USDC",
      [],
    ));
    expect(noUsd["--max-dust-usd"]).toBeUndefined();
    expect(noUsd).toMatchObject({
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
    });

    const withUsd = argsToRecord(previewArgumentsFromNaturalIntent(
      "свапни токены из 3 сетей до $12 в актив линея",
      [],
    ));
    expect(withUsd["--max-dust-usd"]).toBe("12");
    expect(withUsd["--destination-chain"]).toBe("59144");
    expect(withUsd["--destination-token"]).toBe("LINEA");
  });

  it("normalizes full-width CJK digits and symbols", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "把所有链上不超过＄１０．５０的粉尘归集到Base USDC，单笔手续费不超过＄１．２５，总手续费不超过＄６，滑点３．５％",
      [],
    ));

    expect(args).toEqual({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
      "--max-dust-usd": "10.5",
      "--max-fee-per-operation-usd": "1.25",
      "--max-total-fees-usd": "6",
      "--max-slippage-percent": "3.5",
    });
  });

  it("extracts batch total fees separately from per-operation fees", () => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(
      "swap dust under $25 into Base ETH, fee not above $0.75 per operation, total fees under $4.50",
      [],
    ));

    expect(args).toMatchObject({
      "--max-dust-usd": "25",
      "--max-fee-per-operation-usd": "0.75",
      "--max-total-fees-usd": "4.5",
    });
  });

  it("preserves extractedArguments on ambiguous_any_destination", () => {
    let thrown: unknown;
    try {
      previewArgumentsFromNaturalIntent("собери пыль до $10 в любую сеть", []);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({
      name: "SweepDustError",
      code: "INVARIANT_FAILED",
      message: "Natural Preview intent is ambiguous",
      details: {
        field: "--intent",
        reasonCode: "ambiguous_any_destination",
        extractedArguments: ["--max-dust-usd", "10"],
      },
    });
  });

  it("rejects incompatible destination token and chain combinations", () => {
    expect(() => previewArgumentsFromNaturalIntent(
      "swap all dust into asset linea on base",
      [],
    )).toThrow(/Natural Preview intent is ambiguous/);
    expect(() => previewArgumentsFromNaturalIntent(
      "swap all dust into BNB on Base",
      [],
    )).toThrow(/Natural Preview intent is ambiguous/);
  });

  it.each([
    ["ZH-CN", "把所有链上不超过10美元的粉尘归集到Base USDC，单笔手续费不超过1美元，滑点5%"],
    ["ZH-TW", "將所有鏈上不超過$10的粉塵歸集到Base的USDC，單筆手續費不超過$1，滑點5%"],
    ["ES", "recoge todo el polvo debajo de $10 de todas las redes a Base USDC, comisión máxima $1 por operación, deslizamiento 5%"],
    ["FR", "collecte la poussière sous $10 de toutes les chaînes vers Base USDC, frais max $1 par opération, glissement 5%"],
    ["DE", "tausche staub unter $10 von allen chains in Base USDC, gebühr maximal $1 pro operation, slippage 5%"],
    ["PT", "converta toda a poeira abaixo de $10 de todas as redes para Base USDC, taxa máxima $1 por operação, derrapagem 5%"],
    ["IT", "converti tutta la polvere sotto $10 da tutte le reti in Base USDC, commissione max $1 per operazione, slittamento 5%"],
    ["UK", "збери весь пил до $10 з усіх мереж у Base USDC, комісія до $1 за операцію, сліппейдж 5%"],
    ["TR", "tüm ağlardaki $10 altındaki tozu Base USDC'ye çevir, işlem başı komisyon en fazla $1, kayma %5"],
    ["PL", "zamień cały kurz poniżej $10 ze wszystkich sieci na Base USDC, opłata max $1 za operację, poślizg 5%"],
    ["JA", "すべてのチェーンの$10以下のダストをBaseのUSDCにスワップ、手数料は1回あたり$1まで、スリッページ5%"],
    ["KO", "모든 체인의 $10 이하 더스트를 Base USDC로 스왑, 수수료 건당 $1 이하, 슬리피지 5%"],
  ] as const)("parses %s single-destination USDC intent with settings", (_lang, intentText) => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(intentText, []));

    expect(args).toMatchObject({
      "--sweep-mode": "single-destination",
      "--source-chains": "all-supported",
      "--destination-chain": "8453",
      "--destination-token": "USDC",
      "--destination-symbol": "USDC",
      "--max-dust-usd": "10",
      "--max-fee-per-operation-usd": "1",
      "--max-slippage-percent": "5",
    });
  });

  it.each([
    ["ZH-CN", "将粉尘保留在原链并兑换为原生代币"],
    ["ZH-TW", "將粉塵保留在原鏈並兌換為原生代幣"],
    ["ES", "convierte todo el polvo en monedas nativas por cadena"],
    ["FR", "convertis la poussière en jetons natifs sur chaque chaîne"],
    ["DE", "tausche staub auf jeder chain in native tokens"],
    ["PT", "converta poeira em moedas nativas em cada cadeia"],
    ["IT", "converti la polvere in token nativi su ogni catena"],
    ["UK", "обміняй весь пил у нативні монети кожної мережі"],
    ["TR", "her zincirdeki tozu yerel tokenlara çevir"],
    ["PL", "zamień kurz na natywne tokeny w każdej sieci"],
    ["JA", "各チェーンのダストをネイティブトークンにスワップ"],
    ["KO", "각 체인의 더스트를 네이티브 토큰으로 스왑"],
  ] as const)("parses %s per-chain-native intent", (_lang, intentText) => {
    const args = argsToRecord(previewArgumentsFromNaturalIntent(intentText, []));

    expect(args).toEqual({
      "--sweep-mode": "per-chain-native",
      "--source-chains": "all-supported",
    });
  });
});
