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

import { areNativeTokenSymbolsEquivalentForChain, SUPPORTED_CHAINS, supportedChainById } from "../config/chains.js";
import { SweepDustError } from "../domain/errors.js";
import { containsUnsafeLogText } from "../security/redaction.js";

export const previewNaturalIntentArgument = "--intent";
export const maxPreviewNaturalIntentLength = 500;

export const LOCALIZED_EXPLICIT_TOKEN_ALIASES: ReadonlyMap<string, string> = new Map([
  ["linea", "LINEA"],
  ["линея", "LINEA"],
  ["линеа", "LINEA"],
  ["линею", "LINEA"],
  ["линее", "LINEA"],
  ["линеи", "LINEA"],
  ["линией", "LINEA"],
  ["лінея", "LINEA"],
  ["лінеа", "LINEA"],
  ["лінею", "LINEA"],
  ["лінеї", "LINEA"],
  ["リニア", "LINEA"],
  ["리네아", "LINEA"],
  ["利尼亚", "LINEA"],
  ["利尼亞", "LINEA"],
  ["eth", "ETH"],
  ["ether", "ETH"],
  ["ethereum", "ETH"],
  ["эфир", "ETH"],
  ["эфира", "ETH"],
  ["эфиру", "ETH"],
  ["эфире", "ETH"],
  ["эфиром", "ETH"],
  ["эфириум", "ETH"],
  ["эфириума", "ETH"],
  ["эфириуму", "ETH"],
  ["эфириуме", "ETH"],
  ["ефір", "ETH"],
  ["етеріум", "ETH"],
  ["イーサ", "ETH"],
  ["イーサリアム", "ETH"],
  ["이더", "ETH"],
  ["이더리움", "ETH"],
  ["以太", "ETH"],
  ["以太坊", "ETH"],
  ["以太币", "ETH"],
  ["以太幣", "ETH"],
  ["usdc", "USDC"],
  ["юсдс", "USDC"],
  ["юсдц", "USDC"],
  ["усдс", "USDC"],
  ["усдц", "USDC"],
  ["usdt", "USDT"],
  ["tether", "USDT"],
  ["юсдт", "USDT"],
  ["усдт", "USDT"],
  ["тезер", "USDT"],
  ["тетер", "USDT"],
  ["arb", "ARB"],
  ["arbitrum", "ARB"],
  ["арб", "ARB"],
  ["арбитрум", "ARB"],
  ["арбитрума", "ARB"],
  ["арбитруму", "ARB"],
  ["арбітрум", "ARB"],
  ["アービトラム", "ARB"],
  ["아비트럼", "ARB"],
  ["bnb", "BNB"],
  ["бнб", "BNB"],
  ["pol", "POL"],
  ["matic", "POL"],
  ["пол", "POL"],
  ["матик", "POL"],
  ["матика", "POL"],
  ["матику", "POL"],
  ["avax", "AVAX"],
  ["авакс", "AVAX"],
  ["авах", "AVAX"],
  ["аваланч", "AVAX"],
  ["celo", "CELO"],
  ["село", "CELO"],
  ["чело", "CELO"],
]);

const UNIQUE_SINGLE_CHAIN_NATIVE_CHAIN_BY_SYMBOL: ReadonlyMap<string, number> = new Map([
  ["BNB", 56],
  ["POL", 137],
  ["MATIC", 137],
  ["AVAX", 43114],
  ["CELO", 42220],
]);

const UNIQUE_SINGLE_CHAIN_ERC20_CHAIN_BY_SYMBOL: ReadonlyMap<string, number> = new Map([
  ["LINEA", 59144],
]);

const CHAIN_RESTRICTED_ERC20_CHAINS: ReadonlyMap<string, ReadonlySet<number>> = new Map([
  ["LINEA", new Set([59144])],
  ["ARB", new Set([42161])],
]);

const BARE_ERC20_NON_CHAIN_ALIASES: ReadonlyMap<string, string> = new Map([
  ["usdc", "USDC"],
  ["юсдс", "USDC"],
  ["юсдц", "USDC"],
  ["усдс", "USDC"],
  ["усдц", "USDC"],
  ["usdt", "USDT"],
  ["tether", "USDT"],
  ["юсдт", "USDT"],
  ["усдт", "USDT"],
  ["тезер", "USDT"],
  ["тетер", "USDT"],
]);

const BARE_NATIVE_SYMBOL_ALIASES: ReadonlyMap<string, string> = new Map([
  ["eth", "ETH"],
  ["ether", "ETH"],
  ["эфир", "ETH"],
  ["эфира", "ETH"],
  ["эфиру", "ETH"],
  ["эфире", "ETH"],
  ["ефір", "ETH"],
  ["bnb", "BNB"],
  ["бнб", "BNB"],
  ["pol", "POL"],
  ["matic", "POL"],
  ["пол", "POL"],
  ["матик", "POL"],
  ["матика", "POL"],
  ["матику", "POL"],
  ["avax", "AVAX"],
  ["авакс", "AVAX"],
  ["авах", "AVAX"],
  ["celo", "CELO"],
  ["село", "CELO"],
  ["чело", "CELO"],
]);

const EXPLICIT_ASSET_MARKER_WORDS =
  "актив|акив|токен|монет[уаы]|монетк[уаи]|валют[уаы]|asset|token|coin|actif|activo|ativo|jeton|monnaie|münze|valuta|moneta|varlık|waluta|aktywo|币|幣|代币|代幣|資産|トークン|コイン|자산|토큰|코인";
const CJK_ASSET_MARKER_WORDS = "币|幣|代币|代幣|資産|トークン|コイン|자산|토큰|코인";
const NON_TOKEN_MODIFIER_WORDS = new Set([
  "native",
  "gas",
  "натив",
  "нативный",
  "нативная",
  "нативное",
  "нативные",
  "нативную",
  "нативных",
  "газовый",
  "газовая",
  "газовые",
  "газовую",
  "газовых",
  "ефірний",
  "нативний",
  "нативні",
  "nativo",
  "nativa",
  "nativos",
  "nativas",
  "natif",
  "natifs",
  "nativi",
  "natywny",
  "natywne",
  "yerel",
  "原生",
  "ネイティブ",
  "네이티브",
  "dust",
  "all",
  "every",
  "any",
  "пыль",
  "мусор",
  "хлам",
  "все",
  "всю",
]);

const bip39MnemonicWordCounts = [12, 15, 18, 21, 24] as const;
const bip39Wordlists = [
  czechBip39Wordlist,
  englishBip39Wordlist,
  frenchBip39Wordlist,
  italianBip39Wordlist,
  japaneseBip39Wordlist,
  koreanBip39Wordlist,
  portugueseBip39Wordlist,
  simplifiedChineseBip39Wordlist,
  spanishBip39Wordlist,
  traditionalChineseBip39Wordlist,
] as const;
const bip39WordSets = bip39Wordlists.map(
  (wordlist) => new Set(wordlist.map((word) => word.normalize("NFKD").toLowerCase())),
);

const DUST_KEYWORD_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:dust|junk|trash|leftovers?|small\s+balances?|tokens?|coins?|assets?|balances?|holdings?|polvo|residuos?|sobras?|basura|chatarra|monedas?|activos?|saldos?|poussi[eè]re|restes?|miettes?|d[eé]chets?|jetons?|pi[eè]ces?|actifs?|soldes?|staub|kleinbetr[aä]ge?|m[üu]ll|schrott|m[üu]nzen?|vermögenswerte?|guthaben|poeira|p[oó]|res[ií]duos?|lixo|moedas?|ativos?|polvere|residui|avanzi|spazzatura|monete?|attivi|saldi|toz\p{L}*|art[ıi]k\p{L}*|[çc][öo]p\p{L}*|varl[ıi]k\p{L}*|bakiye\p{L}*|kurz\p{L}*|py[łl]\p{L}*|resztk\p{L}*|drobniak\p{L}*|[śs]mieci\p{L}*|monet\p{L}*|aktyw\p{L}*)(?=$|[^\p{L}\p{N}])|пыл\p{L}*|мусор\p{L}*|хлам\p{L}*|мелоч\p{L}*|остатк\p{L}*|токен\p{L}*|монетк?\p{L}*|актив\p{L}*|акив\p{L}*|баланс\p{L}*|пил\p{L}*|дрібниц\p{L}*|смітт\p{L}*|залишк\p{L}*|粉尘|粉塵|零钱|零錢|碎币|碎幣|小额|小額|代币|代幣|资产|資產|余额|餘額|垃圾币|垃圾幣|杂币|雜幣|ダスト|少額|端数|残高|トークン|コイン|資産|더스트|소액|잔액|잔여|토큰|코인|자산/u;

const FEE_KEYWORD_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:fees?|gas|commissions?|costs?|comisi[óo]n|comisiones|tarifas?|frais|geb[üu]hr(?:en)?|taxas?|commission[ie]?|komisyon\p{L}*|[üu]cret\p{L}*|op[łl]at\p{L}*|prowizj\p{L}*)(?=$|[^\p{L}\p{N}])|комисс\p{L}*|коміс\p{L}*|газ(?:\p{L}*)?|手续费|手續費|燃料费|燃料費|费用|費用|ガス代|手数料|수수료|가스비/u;

const TOTAL_FEE_QUALIFIER_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:total(?:es)?|overall|batch|combined|entire|in\s+total|en\s+total|au\s+total|no\s+total|in\s+totale|lote|lot|lotto|gesamt\w*|insgesamt|toplam|[łl][ąa]czn\w*|ca[łl]kowit\w*|w\s+sumie|razem|all\s+operations|all\s+swaps|todas\s+las\s+operaciones|toutes\s+les\s+op[eé]rations|alle\s+operationen|todas\s+as\s+opera[çc][õo]es|tutte\s+le\s+operazioni|b[üu]t[üu]n\s+i[şs]lemler)(?=$|[^\p{L}\p{N}])|общ\p{L}*|суммарн\p{L}*|всего|итого|за\s+весь\s+батч|за\s+все\s+операц\p{L}*|за\s+все\s+свап\p{L}*|загальн\p{L}*|всього|усього|сумарн\p{L}*|за\s+всі\s+операц\p{L}*|总计|總計|总共|總共|总费用|總費用|总手续费|總手續費|总燃料费|總燃料費|合计|合計|全部手续费|全部手續費|批量|合計|全体|総額|トータル|バッチ|총|전체|합계|배치/u;

const PER_OPERATION_FEE_QUALIFIER_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:per[-\s]?(?:operation|op|transaction|tx|swap|trade)|each\s+(?:operation|swap|tx)|single\s+(?:operation|swap)|por\s+(?:operaci[óo]n|transacci[óo]n|swap|op|opera[çc][ãa]o|transa[çc][ãa]o)|par\s+(?:op[eé]ration|transaction|swap)|pro\s+(?:operation|transaktion|vorgang|swap)|per\s+(?:operazione|transazione|swap)|i[şs]lem\s+ba[şs][ıi](?:na)?|za\s+(?:operacj\p{L}*|transakcj\p{L}*|swap\p{L}*))(?=$|[^\p{L}\p{N}])|за\s+(?:одну\s+)?(?:операц\p{L}*|транзакц\p{L}*|свап\p{L}*|обмен\p{L}*)|на\s+(?:операц\p{L}*|свап\p{L}*)|单笔|單筆|每笔|每筆|每次|1回あたり|一回あたり|ごと|毎|一件あたり|건당|회당|각\s*거래/u;

const SLIPPAGE_KEYWORD_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:slippage|price\s+impact|deslizamiento|glissement|kursabweichung|derrapagem|slittamento|kayma|po[śs]lizg\p{L}*)(?=$|[^\p{L}\p{N}])|слип\p{L}*|проскальз\p{L}*|сліп\p{L}*|проковзуван\p{L}*|滑点|滑點|价格影响|價格影響|スリッページ|슬리피지/u;

const ALL_SOURCE_CHAINS_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:all|all-supported|every)\s+(?:supported\s+)?(?:chains?|networks?)(?=$|[^\p{L}\p{N}])|во\s+всех\s+сет\p{L}*|со\s+всех\s+сет\p{L}*|из\s+всех\s+сет\p{L}*|всех\s+сет\p{L}*|все\s+сети|со\s+всех\s+чейн\p{L}*|з\s+усіх\s+мереж|в\s+усіх\s+мережах|зі\s+всіх\s+мереж|усіх\s+мереж|所有链|所有鏈|全部链|全部鏈|全部网络|全部網絡|所有网络|所有網絡|全链|全鏈|すべてのチェーン|全てのチェーン|全チェーン|すべてのネットワーク|全ネットワーク|모든\s*체인|전체\s*체인|모든\s*네트워크|전체\s*네트워크|todas\s+las\s+(?:redes|cadenas)|toutes\s+les\s+cha[iî]nes|tous\s+les\s+r[eé]seaux|alle[ns]?\s+(?:chains|netzwerke?n?)|todas\s+as\s+(?:redes|cadeias|chains)|tutte\s+le\s+(?:reti|catene|chain)|t[üu]m\s+(?:a[ğg]lar\p{L}*|zincirler\p{L}*)|b[üu]t[üu]n\s+(?:a[ğg]lar\p{L}*|zincirler\p{L}*)|wszystki(?:ch|e)\s+(?:sieci|[łl]a[ńn]cuch\p{L}*)/u;

const ANY_DESTINATION_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:any\s+(?:supported\s+)?(?:chain|network|destination)|anywhere|whichever\s+chain|wherever|cualquier\s+(?:red|cadena|destino)|n'importe\s+quelle?\s+(?:cha[iî]ne|r[eé]seau)|beliebige[rs]?\s+(?:chain|netzwerk|ziel)|qualquer\s+(?:rede|cadeia|destino)|qualsiasi\s+(?:rete|catena|destinazione)|herhangi\s+bir\s+(?:a[ğg]\p{L}*|zincir\p{L}*)|dowoln(?:ej|a|ą)\s+(?:sie[ćc]\p{L}*|[łl]a[ńn]cuch\p{L}*))(?=$|[^\p{L}\p{N}])|любу?ю\s+сет\p{L}*|любой\s+чейн|в\s+любую|на\s+любую|куда\s+угодно|будь-як[уаї]\s+мереж\p{L}*|в\s+будь-яку|任意链|任意鏈|任意网络|任意網絡|任何链|任何鏈|どこかのチェーン|任意のチェーン|아무\s*체인|임의의\s*체인/u;

const CURRENCY_PREFIX_PATTERN = "(?:\\$|usd\\s*)";
const CURRENCY_SUFFIX_PATTERN =
  "(?:\\s*(?:\\$|usd|us\\s*dollars?|dollars?|доллар\\p{L}*|бакс\\p{L}*|美元|美金|ドル|달러|d[oó]lar(?:es)?)(?=$|[^\\p{L}\\p{N}]))";
const LIMIT_PREFIX_PATTERN =
  "(?:not\\s+above|no\\s+more\\s+than|at\\s+most|under|below|less\\s+than|up\\s+to|max|maximum|<=|≤|<|до|не\\s+выше|не\\s+более|меньше|ниже|макс(?:имум)?|менше|нижче|не\\s+більше|不超过|不超過|以下|以内|以內|まで|이하|까지|menos\\s+de|hasta|m[áa]ximo|m[áa]x|moins\\s+de|jusqu'[àa]|unter|bis|maximal|at[eé]|abaixo\\s+de|fino\\s+a|meno\\s+di|sotto|en\\s+fazla|alt[ıi]nda|maksimum|poni[żz]ej|maksymalnie)";
const LIMIT_SUFFIX_PATTERN = "(?:\\s*(?:以下|以内|以內|まで|이하|까지|alt[ıi]nda))";
const NON_CURRENCY_UNIT_LOOKAHEAD =
  "(?!\\s*(?:%|percent|pct|процент\\p{L}*|відсотк\\p{L}*|百分比|パーセント|퍼센트|por\\s+ciento|pourcent|prozent|porcento|percento|y[üu]zde|procent|chains?|networks?|сет[иейь]\\p{L}*|чейн\\p{L}*|мереж\\p{L}*|条?链|條?鏈|网络|網絡|チェーン|체인|redes?|cadenas?|r[eé]seaux?|cha[iî]nes?|netzwerke?|reti|catene|a[ğg]\\p{L}*|zincir\\p{L}*|sieci|[łl]a[ńn]cuch\\p{L}*|tokens?|coins?|assets?|токен\\p{L}*|монетк?\\p{L}*|актив\\p{L}*|акив\\p{L}*|개|个|個|枚|種|종|swaps?|operations?|ops?|tx|transactions?|свап\\p{L}*|операц\\p{L}*|транзакц\\p{L}*|笔|筆|回|건)(?=$|[^\\p{L}\\p{N}]))";

const CLAUSE_SEPARATOR_RE = /(?:[;。\n、]|(?<!\d)[,.]|[,.](?!\d))/u;
const NON_DESTINATION_CLAUSE_HINT_RE =
  new RegExp(`${FEE_KEYWORD_PATTERN.source}|${SLIPPAGE_KEYWORD_PATTERN.source}|\\$|%|usd`, "u");

const CHAIN_LOCALIZED_ALIASES = new Map<number, string[]>([
  [1, ["эфириум", "эфириума", "эфириуму", "эфириуме", "етеріум", "етеріуму", "етеріумі", "以太坊", "イーサリアム", "이더리움"]],
  [137, ["полигон", "полигона", "полигону", "полигоне", "полігон", "полігону", "полігоні", "马蹄链", "馬蹄鏈", "多边形", "ポリゴン", "폴리곤"]],
  [56, ["бинанс", "бинанса", "бинансу", "бинансе", "бск", "бінанс", "币安链", "幣安鏈", "バイナンス", "바이낸스", "비엔비"]],
  [43114, ["аваланч", "аваланча", "аваланчу", "аваланче", "авах", "лавина", "雪崩", "アバランチ", "아발란체"]],
  [10, ["оптимизм", "оптимизма", "оптимизму", "оптимизме", "оптімізм", "оптімізму", "оптімізмі", "乐观", "樂觀", "オプティミズム", "옵티미즘"]],
  [42220, ["село", "сило", "чело", "赛罗", "セロ", "셀로"]],
  [42161, ["арбитрум", "арбитрума", "арбитруму", "арбитруме", "арбітрум", "арбітруму", "арбітрумі", "奥比", "仲裁链", "仲裁鏈", "アービトラム", "아비트럼"]],
  [8453, ["бейс", "бейса", "бейсу", "бейсе", "бейз", "бейза", "бейзе", "база", "базе", "базу", "базы", "基地链", "ベース", "베이스"]],
  [59144, ["линеа", "линея", "линею", "линее", "линеи", "линией", "лінеа", "лінея", "лінею", "лінеї", "利尼亚", "利尼亞", "リニア", "리네아"]],
]);

interface TextSpan {
  start: number;
  end: number;
  text: string;
}

interface DestinationParseResult {
  spans: TextSpan[];
  chainIds: number[];
  explicitTokens: string[];
  anyDestinationRequested: boolean;
  incompatibleTokenAndChain: boolean;
}

interface SourceChainSelectionResult {
  value: string;
  explicitNonAll: boolean;
}

export function previewArgumentsFromNaturalIntent(
  intent: string,
  explicitArguments: string[],
): string[] {
  if (containsUnsafeLogText(intent) || looksLikeMnemonicPhrase(intent)) {
    throw new SweepDustError("Natural Preview intent must not contain wallet credentials", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "credential_like_intent",
    });
  }
  const lower = normalizeNaturalIntent(intent);
  if (!lower) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "empty_intent",
    });
  }

  const nativeIntent = hasNativeIntent(lower);
  const leaveInPlaceIntent = hasLeaveInPlaceIntent(lower);
  const eachChainIntent = hasEachChainIntent(lower);
  const explicitNativeTokenConversionIntent = hasExplicitNativeTokenConversionIntent(lower);

  const destination = parseDestinationFromNaturalIntent(lower);
  const settingsArguments = settingsArgumentsFromNaturalIntent(lower);
  const sourceSelection = sourceChainSelectionFromNaturalIntent(lower, destination.spans);
  const preservedExtractedArguments = [
    ...(sourceSelection.explicitNonAll ? ["--source-chains", sourceSelection.value] : []),
    ...settingsArguments,
  ];

  const perChainNative = (eachChainIntent && nativeIntent)
    || (leaveInPlaceIntent && nativeIntent)
    || (
      destination.chainIds.length === 0
      && destination.explicitTokens.length === 0
      && !destination.anyDestinationRequested
      && nativeIntent
      && explicitNativeTokenConversionIntent
    );

  if (perChainNative && (destination.chainIds.length > 0 || destination.explicitTokens.length > 0)) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "per_chain_native_with_destination",
      extractedArguments: preservedExtractedArguments,
    });
  }

  const intentArguments = perChainNative
    ? ["--sweep-mode", "per-chain-native", "--source-chains", sourceSelection.value]
    : singleDestinationArguments(destination, sourceSelection.value, preservedExtractedArguments);
  intentArguments.push(...settingsArguments);
  return nonConflictingNaturalIntentArguments(intentArguments, explicitArguments);
}

function normalizeNaturalIntent(intent: string): string {
  const asciiFolded = intent
    .replace(/[\uFF10-\uFF19]/gu, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\uFF21-\uFF3A\uFF41-\uFF5A]/gu, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF04/gu, "$")
    .replace(/\uFF05/gu, "%")
    .replace(/\uFF0E/gu, ".")
    .replace(/\uFF0C/gu, ",")
    .replace(/\uFF1B/gu, ";")
    .replace(/\uFF1A/gu, ":")
    .replace(/\uFF1C/gu, "<")
    .replace(/\uFF1E/gu, ">")
    .replace(/\uFF1D/gu, "=")
    .replace(/\u3000/gu, " ");
  return asciiFolded.trim().toLowerCase().replace(/ё/gu, "е");
}

function hasNativeIntent(lower: string): boolean {
  return /(?:^|[^\p{L}\p{N}])(?:native|gas\s+tokens?|gas\s+coins?|nativ[oa]s?|natifs?|natives?|nativ\w*|nativi|natywn\w*|yerel|tokens?\s+de\s+gas|monedas?\s+de\s+gas|jetons?\s+de\s+gaz|pi[eè]ces?\s+de\s+gaz|gas-?tokens?|gas-?m[üu]nzen?|tokens?\s+de\s+g[áa]s|moedas?\s+de\s+g[áa]s|token\s+di\s+gas|monete?\s+di\s+gas|gaz\s+token\w*|token\w*\s+gaz\w*|monet\w*\s+gaz\w*)(?=$|[^\p{L}\p{N}])/u.test(lower)
    || /натив\p{L}*|газов\p{L}*\s+(?:монет\p{L}*|токен\p{L}*|актив\p{L}*)|нативна\p{L}*|原生|主网币|主網幣|燃料币|燃料幣|gas\s*(?:代币|代幣|币|幣)|ネイティブ|ガス(?:トークン|コイン|通貨)|네이티브|가스\s*(?:토큰|코인)/u.test(lower);
}

function hasEachChainIntent(lower: string): boolean {
  return /(?:^|[^\p{L}\p{N}])(?:per[-\s]?chain|each\s+chain|each\s+network|every\s+chain|every\s+network|on\s+each|source\s+chain|source\s+network|own\s+chain|respective\s+chains?|cada\s+(?:cadena|red|cadeia|chain)|por\s+(?:cadena|cadeia|chain)|chaque\s+(?:cha[iî]ne|r[eé]seau)|par\s+cha[iî]ne|jede[rs]?\s+(?:chain|netzwerk)|pro\s+(?:chain|netzwerk)|auf\s+jeder\s+chain|ogni\s+(?:catena|rete|chain)|per\s+(?:catena|chain)|her\s+(?:a[ğg](?:da)?|zincir(?:de)?)|każdej\s+sieci|każdym\s+[łl]a[ńn]cuchu|w\s+każdej\s+sieci)(?=$|[^\p{L}\p{N}])/u.test(lower)
    || /кажд\p{L}*|по\s+сет\p{L}*|кожн\p{L}*|по\s+мереж\p{L}*|每条链|每條鏈|各链|各鏈|各自链|各自鏈|本链|本鏈|各チェーン|チェーンごと|ネットワークごと|각\s*체인|체인별|네트워크별/u.test(lower);
}

function hasLeaveInPlaceIntent(lower: string): boolean {
  return /\b(?:leave|keep|stay)\b[\s\S]{0,24}?\b(?:place|source|network|chain)\b/u.test(lower)
    || /на\s+месте|остав\p{L}*|на\s+своих\s+сет\p{L}*|в\s+своих\s+сет\p{L}*|на\s+місці|залиш\p{L}*|на\s+своїх\s+мереж\p{L}*|留在原链|留在原鏈|保留在原链|保留在原鏈|そのまま|元のチェーン|그대로|원래\s*체인|dejar\s+en\s+su\s+lugar|laisser\s+sur\s+place|vor\s+ort\s+belassen|deixar\s+no\s+lugar|lasciare\s+sul\s+posto|yerinde\s+b[ıi]rak|na\s+miejscu|pozostaw\p{L}*/u.test(lower);
}

function hasExplicitNativeTokenConversionIntent(lower: string): boolean {
  return /(?:^|[^\p{L}\p{N}])(?:native\s+tokens?|native\s+coins?|gas\s+tokens?|tokens?\s+nativ[oa]s?|monedas?\s+nativas?|jetons?\s+natifs?|native[rn]?\s+(?:tokens?|m[üu]nzen?)|moedas?\s+nativas?|token\s+nativi|yerel\s+token\w*|natywn\w*\s+(?:token\w*|monet\w*)|gas\s+coins?)(?=$|[^\p{L}\p{N}])/u.test(lower)
    || /нативк\p{L}*|нативн\p{L}*\s+(?:монет\p{L}*|токен\p{L}*|актив\p{L}*)|газов\p{L}*\s+(?:монет\p{L}*|токен\p{L}*)|нативна\p{L}*\s+(?:монет\p{L}*|токен\p{L}*)|原生代币|原生代幣|原生币|原生幣|ネイティブ(?:トークン|コイン|通貨)|네이티브\s*(?:토큰|코인)/u.test(lower);
}

function looksLikeMnemonicPhrase(value: string): boolean {
  const words = value.normalize("NFKD").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  for (const wordSet of bip39WordSets) {
    for (const wordCount of bip39MnemonicWordCounts) {
      for (let start = 0; start + wordCount <= words.length; start += 1) {
        if (words.slice(start, start + wordCount).every((word) => wordSet.has(word))) {
          return true;
        }
      }
    }
  }
  return false;
}

function singleDestinationArguments(
  destination: DestinationParseResult,
  sourceChainSelection: string,
  extractedArguments: string[],
): string[] {
  if (destination.anyDestinationRequested && destination.chainIds.length === 0 && destination.explicitTokens.length === 0) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "ambiguous_any_destination",
      extractedArguments,
    });
  }
  if (destination.incompatibleTokenAndChain) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "incompatible_destination_token_and_chain",
      extractedArguments,
    });
  }
  if (destination.explicitTokens.length > 1) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "multiple_destination_tokens",
      extractedArguments,
    });
  }
  if (destination.chainIds.length !== 1) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: destination.chainIds.length === 0 ? "missing_destination_chain" : "multiple_destination_chains",
      extractedArguments,
    });
  }
  const chain = supportedChainById(destination.chainIds[0]!);
  if (!chain) {
    throw new SweepDustError("Natural Preview intent is ambiguous", "INVARIANT_FAILED", {
      field: previewNaturalIntentArgument,
      reasonCode: "unsupported_destination_chain",
      extractedArguments,
    });
  }
  const explicitToken = destination.explicitTokens[0];
  if (!explicitToken || areNativeTokenSymbolsEquivalentForChain(chain.chainId, explicitToken, chain.nativeTokenSymbol)) {
    return [
      "--sweep-mode", "single-destination",
      "--source-chains", sourceChainSelection,
      "--destination-chain", String(chain.chainId),
      "--destination-symbol", chain.nativeTokenSymbol,
    ];
  }
  return [
    "--sweep-mode", "single-destination",
    "--source-chains", sourceChainSelection,
    "--destination-chain", String(chain.chainId),
    "--destination-token", explicitToken,
    "--destination-symbol", explicitToken,
  ];
}

function nonConflictingNaturalIntentArguments(intentArguments: string[], explicitArguments: string[]): string[] {
  const merged: string[] = [];
  for (let index = 0; index < intentArguments.length; index += 2) {
    const flag = intentArguments[index]!;
    const value = intentArguments[index + 1]!;
    const explicitIndex = explicitArguments.indexOf(flag);
    if (explicitIndex < 0) {
      merged.push(flag, value);
      continue;
    }
    if (explicitArguments[explicitIndex + 1] !== value) {
      throw new SweepDustError("Skill intent conflicts with explicit Preview argument", "INVARIANT_FAILED", {
        field: flag,
      });
    }
  }
  return merged;
}

function settingsArgumentsFromNaturalIntent(lowerIntent: string): string[] {
  const settings: string[] = [];
  const maxDustUsd = naturalUsdAmountNear(lowerIntent, DUST_KEYWORD_PATTERN, "dust");
  if (maxDustUsd !== undefined) {
    settings.push("--max-dust-usd", maxDustUsd);
  }

  const { perOperationFeeUsd, totalFeesUsd } = feeCapsFromNaturalIntent(lowerIntent);
  if (perOperationFeeUsd !== undefined) {
    settings.push("--max-fee-per-operation-usd", perOperationFeeUsd);
  }
  if (totalFeesUsd !== undefined) {
    settings.push("--max-total-fees-usd", totalFeesUsd);
  }

  const maxSlippagePercent = naturalPercentNear(lowerIntent, SLIPPAGE_KEYWORD_PATTERN);
  if (maxSlippagePercent !== undefined) {
    settings.push("--max-slippage-percent", maxSlippagePercent);
  }
  if (allowsUneconomicSwaps(lowerIntent)) {
    settings.push("--allow-uneconomic-swaps", "true");
  }
  return settings;
}

function feeCapsFromNaturalIntent(lowerIntent: string): {
  perOperationFeeUsd?: string;
  totalFeesUsd?: string;
} {
  let perOperationFeeUsd: string | undefined;
  let totalFeesUsd: string | undefined;

  const clauses = splitIntentClauses(lowerIntent);
  for (const clause of clauses) {
    if (!FEE_KEYWORD_PATTERN.test(clause)) {
      continue;
    }
    const feeUsd = naturalUsdAmountNear(clause, FEE_KEYWORD_PATTERN, "fee");
    if (feeUsd === undefined) {
      continue;
    }
    const isTotal = TOTAL_FEE_QUALIFIER_PATTERN.test(clause) && !PER_OPERATION_FEE_QUALIFIER_PATTERN.test(clause);
    if (isTotal) {
      totalFeesUsd ??= feeUsd;
    } else {
      perOperationFeeUsd ??= feeUsd;
    }
  }
  return {
    ...(perOperationFeeUsd !== undefined ? { perOperationFeeUsd } : {}),
    ...(totalFeesUsd !== undefined ? { totalFeesUsd } : {}),
  };
}

function splitIntentClauses(lowerIntent: string): string[] {
  return lowerIntent
    .split(/(?:[;。\n、]+|(?<!\d)[,.]|[,.](?!\d))+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function allowsUneconomicSwaps(lowerIntent: string): boolean {
  const actionOrDust =
    /(?:^|[^\p{L}\p{N}])(?:swap|sweep|convert|clean|cleanup|dust|junk|trash)(?=$|[^\p{L}\p{N}])|свап\p{L}*|обмен\p{L}*|конверт\p{L}*|собер\p{L}*|поменя\p{L}*|пыл\p{L}*|мусор\p{L}*|хлам\p{L}*|пил\p{L}*|збер\p{L}*|粉尘|粉塵|兑换|兌換|归集|歸集|ダスト|スワップ|더스트|스왑|polvo|poussi[eè]re|staub|poeira|polvere|toz|kurz|py[łl]/u;
  const optInPhrase =
    /(?:^|[^\p{L}\p{N}])(?:anyway|even\s+if\s+(?:fees\s+exceed|unprofitable)|not\s+profitable|unprofitable|regardless\s+of\s+fees?|cleanup\s+over\s+profit|ignore\s+profitability|de\s+todos\s+modos|igualmente|quand\s+m[êe]me|malgr[eé]\s+les\s+frais|trotzdem|mesmo\s+assim|de\s+qualquer\s+forma|comunque|yine\s+de|mimo\s+wszystko)(?=$|[^\p{L}\p{N}])|все\s+равно|даже\s+если|невыгод\p{L}*|без\s+прибыли|в\s+убыток|несмотря\s+на\s+комисс\p{L}*|комисс\p{L}*[\s\S]{0,16}(?:больше|выше)|все\s+одно|навіть\s+якщо|невигід\p{L}*|без\s+прибутку|无论如何|無論如何|即使[\s\S]{0,16}(?:手续费|手續費|亏|虧|不划算)|不计成本|不計成本|亏损也|虧損也|不管手续费|不管手續費|とにかく|手数料[\s\S]{0,16}(?:上回|超え|高くても)|損しても|赤字でも|어쨌든|수수료가[\s\S]{0,16}(?:넘어도|초과|더\s*크더라도)|손해[\s\S]{0,12}라도|aunque[\s\S]{0,24}(?:comisi[óo]n|tarifa|rentable)|m[êe]me\s+si[\s\S]{0,24}(?:frais|rentable)|auch\s+wenn[\s\S]{0,24}(?:geb[üu]hr|unrentabel)|mesmo\s+que[\s\S]{0,24}(?:taxa|lucr)|anche\s+se[\s\S]{0,24}(?:commission|convien|perdita)|komisyon[\s\S]{0,24}(?:y[üu]ksek|a[şs]sa|fazla)|nawet\s+je[śs]li[\s\S]{0,24}(?:op[łl]at|nieop[łl]acaln)/u;

  return actionOrDust.test(lowerIntent) && optInPhrase.test(lowerIntent);
}

function naturalUsdAmountNear(
  lowerIntent: string,
  keywordPattern: RegExp,
  kind: "dust" | "fee",
): string | undefined {
  const currencyMarkedNumber = `(?:${CURRENCY_PREFIX_PATTERN}(\\d{1,6}(?:[.,]\\d{1,6})?)${CURRENCY_SUFFIX_PATTERN}?${NON_CURRENCY_UNIT_LOOKAHEAD}|(\\d{1,6}(?:[.,]\\d{1,6})?)${CURRENCY_SUFFIX_PATTERN}${NON_CURRENCY_UNIT_LOOKAHEAD})`;
  const limitMarkedNumber = `(?:${LIMIT_PREFIX_PATTERN}\\s*(\\d{1,6}(?:[.,]\\d{1,6})?)${NON_CURRENCY_UNIT_LOOKAHEAD}|(\\d{1,6}(?:[.,]\\d{1,6})?)${LIMIT_SUFFIX_PATTERN}${NON_CURRENCY_UNIT_LOOKAHEAD})`;

  const keyword = `(?:${keywordPattern.source})`;
  const currencyMatch = matchAmountNearKeyword(lowerIntent, keyword, currencyMarkedNumber, kind);
  if (currencyMatch !== undefined) {
    return normalizeNaturalDecimal(currencyMatch);
  }
  const limitMatch = matchAmountNearKeyword(lowerIntent, keyword, limitMarkedNumber, kind);
  if (limitMatch !== undefined) {
    return normalizeNaturalDecimal(limitMatch);
  }
  return undefined;
}

function matchAmountNearKeyword(
  lowerIntent: string,
  keyword: string,
  amountPattern: string,
  kind: "dust" | "fee",
): string | undefined {
  const beforeRe = new RegExp(`${keyword}([\\s\\S]{0,36}?)${amountPattern}`, "gu");
  for (const match of lowerIntent.matchAll(beforeRe)) {
    const gap = match[1] ?? "";
    if (naturalAmountGapBelongsToAnotherSetting(kind, gap)) {
      continue;
    }
    const raw = match[2] ?? match[3];
    if (raw !== undefined) {
      return raw;
    }
  }

  const afterRe = new RegExp(`${amountPattern}([\\s\\S]{0,36}?)${keyword}`, "gu");
  for (const match of lowerIntent.matchAll(afterRe)) {
    const gap = match[3] ?? "";
    if (naturalAmountGapBelongsToAnotherSetting(kind, gap)) {
      continue;
    }
    const raw = match[1] ?? match[2];
    if (raw !== undefined) {
      return raw;
    }
  }
  return undefined;
}

function naturalAmountGapBelongsToAnotherSetting(kind: "dust" | "fee", gap: string): boolean {
  if (CLAUSE_SEPARATOR_RE.test(gap)) {
    return true;
  }
  if (SLIPPAGE_KEYWORD_PATTERN.test(gap)) {
    return true;
  }
  if (kind === "dust") {
    return FEE_KEYWORD_PATTERN.test(gap);
  }
  return DUST_KEYWORD_PATTERN.test(gap);
}

function naturalPercentNear(lowerIntent: string, keywordPattern: RegExp): string | undefined {
  const keyword = `(?:${keywordPattern.source})`;
  const percentUnit =
    "(?:%|percent|pct|процент\\p{L}*|відсотк\\p{L}*|百分比|パーセント|퍼센트|por\\s+ciento|pourcent|prozent|porcento|percento|y[üu]zde|procent)";
  const percentNumber = `(?:%\\s*(\\d{1,3}(?:[.,]\\d{1,4})?)|(\\d{1,3}(?:[.,]\\d{1,4})?)\\s*${percentUnit})`;
  const softLimit = "(?:max|maximum|up to|<=|≤|до|не выше|не более|макс|максимум|이하|까지|以下|まで|en fazla|maksimum)?";

  const before = new RegExp(`${keyword}([\\s\\S]{0,32}?)${softLimit}\\s*${percentNumber}`, "u").exec(lowerIntent);
  const after = new RegExp(`${softLimit}\\s*${percentNumber}([\\s\\S]{0,32}?)${keyword}`, "u").exec(lowerIntent);

  const beforeGap = before?.[1] ?? "";
  const afterGap = after?.[3] ?? "";
  const beforeRaw = before && !CLAUSE_SEPARATOR_RE.test(beforeGap) ? (before[2] ?? before[3]) : undefined;
  const afterRaw = after && !CLAUSE_SEPARATOR_RE.test(afterGap) ? (after[1] ?? after[2]) : undefined;
  const raw = beforeRaw ?? afterRaw;
  return raw === undefined ? undefined : normalizeNaturalDecimal(raw);
}

function normalizeNaturalDecimal(raw: string): string {
  const normalized = raw.replace(",", ".");
  return normalized.includes(".")
    ? normalized.replace(/0+$/u, "").replace(/\.$/u, "")
    : normalized;
}

function parseDestinationFromNaturalIntent(lowerIntent: string): DestinationParseResult {
  const spans = destinationSpansFromNaturalIntent(lowerIntent);
  const chainIds = new Set<number>();
  const explicitTokens = new Set<string>();
  let anyDestinationRequested = false;
  let incompatibleTokenAndChain = false;

  for (const span of spans) {
    const parsed = parseSingleDestinationRegion(span.text);
    for (const chainId of parsed.chainIds) {
      chainIds.add(chainId);
    }
    for (const token of parsed.explicitTokens) {
      explicitTokens.add(token);
    }
    if (parsed.anyDestinationRequested) {
      anyDestinationRequested = true;
    }
    if (parsed.incompatibleTokenAndChain) {
      incompatibleTokenAndChain = true;
    }
  }

  if (chainIds.size === 0 && explicitTokens.size === 1) {
    const onlyToken = [...explicitTokens][0]!;
    const uniqueNativeChain = UNIQUE_SINGLE_CHAIN_NATIVE_CHAIN_BY_SYMBOL.get(onlyToken);
    const uniqueErc20Chain = UNIQUE_SINGLE_CHAIN_ERC20_CHAIN_BY_SYMBOL.get(onlyToken);
    if (uniqueNativeChain !== undefined) {
      chainIds.add(uniqueNativeChain);
    } else if (uniqueErc20Chain !== undefined) {
      chainIds.add(uniqueErc20Chain);
    }
  } else if (chainIds.size === 1 && explicitTokens.size === 1) {
    const chainId = [...chainIds][0]!;
    const onlyToken = [...explicitTokens][0]!;
    const chain = supportedChainById(chainId);
    if (chain && !isTokenCompatibleWithDestinationChain(chain.chainId, chain.nativeTokenSymbol, onlyToken)) {
      incompatibleTokenAndChain = true;
    }
  }

  return {
    spans,
    chainIds: [...chainIds],
    explicitTokens: [...explicitTokens],
    anyDestinationRequested,
    incompatibleTokenAndChain,
  };
}

function isTokenCompatibleWithDestinationChain(
  chainId: number,
  chainNativeSymbol: string,
  tokenSymbol: string,
): boolean {
  if (areNativeTokenSymbolsEquivalentForChain(chainId, tokenSymbol, chainNativeSymbol)) {
    return true;
  }
  const uniqueNativeChain = UNIQUE_SINGLE_CHAIN_NATIVE_CHAIN_BY_SYMBOL.get(tokenSymbol);
  if (uniqueNativeChain !== undefined) {
    return uniqueNativeChain === chainId;
  }
  if (tokenSymbol === "ETH") {
    return chainNativeSymbol.toUpperCase() === "ETH";
  }
  const restrictedChains = CHAIN_RESTRICTED_ERC20_CHAINS.get(tokenSymbol);
  if (restrictedChains !== undefined) {
    return restrictedChains.has(chainId);
  }
  return true;
}

function parseSingleDestinationRegion(region: string): {
  chainIds: number[];
  explicitTokens: string[];
  anyDestinationRequested: boolean;
  incompatibleTokenAndChain: boolean;
} {
  let working = region;
  const explicitTokens: string[] = [];

  // 1. Explicit prefix asset patterns: "актив линея", "asset linea", "token usdc", "代币 linea"
  const prefixRe = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])(?:${EXPLICIT_ASSET_MARKER_WORDS})\\s+([\\p{L}\\p{N}_-]+)(?=$|[^\\p{L}\\p{N}])`,
    "gu",
  );
  working = working.replace(prefixRe, (full, candidate: string) => {
    const resolved = resolveExplicitTokenAlias(candidate);
    if (resolved) {
      explicitTokens.push(resolved);
      return " ";
    }
    return full;
  });

  // CJK no-space prefix: "换成代币linea" / "币linea"
  const cjkPrefixRe = new RegExp(`(?:${CJK_ASSET_MARKER_WORDS})\\s*([a-z0-9]{2,10})`, "gu");
  working = working.replace(cjkPrefixRe, (full, candidate: string) => {
    const resolved = resolveExplicitTokenAlias(candidate);
    if (resolved) {
      explicitTokens.push(resolved);
      return " ";
    }
    return full;
  });

  // 2. Explicit suffix asset patterns: "linea token", "линея монета", "linea币"
  const suffixRe = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])([\\p{L}\\p{N}_-]+)\\s+(?:${EXPLICIT_ASSET_MARKER_WORDS})(?=$|[^\\p{L}\\p{N}])`,
    "gu",
  );
  working = working.replace(suffixRe, (full, candidate: string) => {
    const resolved = resolveExplicitTokenAlias(candidate);
    if (resolved) {
      explicitTokens.push(resolved);
      return " ";
    }
    return full;
  });

  const cjkSuffixRe = new RegExp(`([a-z0-9]{2,10})\\s*(?:${CJK_ASSET_MARKER_WORDS})`, "gu");
  working = working.replace(cjkSuffixRe, (full, candidate: string) => {
    const resolved = resolveExplicitTokenAlias(candidate);
    if (resolved) {
      explicitTokens.push(resolved);
      return " ";
    }
    return full;
  });

  // 3. Bare non-chain ERC-20 symbols (USDC, USDT, юсдс, юсдт)
  for (const [alias, symbol] of BARE_ERC20_NON_CHAIN_ALIASES.entries()) {
    const aliasRe = wordBoundedAliasRegExp(alias);
    if (aliasRe.test(working)) {
      explicitTokens.push(symbol);
      working = working.replace(aliasRe, " ");
    }
  }

  // 4. Bare native symbols (ETH, BNB, POL, MATIC, AVAX, CELO)
  // Note: if preceded by an explicit network/chain keyword (e.g. "сети эфир", "network eth"), treat as chain 1 instead.
  const explicitEthChainContext =
    /(?:^|[^\p{L}\p{N}])(?:chain|network|сеть|сети|сетью|мережа|мережі|r[eé]seau|red|netzwerk|rete|a[ğg]|sie[ćc])\s+(?:eth|эфир|ефір)(?=$|[^\p{L}\p{N}])/u;
  const allowEthAsChain = explicitEthChainContext.test(working);
  if (!allowEthAsChain) {
    for (const [alias, symbol] of BARE_NATIVE_SYMBOL_ALIASES.entries()) {
      const aliasRe = wordBoundedAliasRegExp(alias);
      if (aliasRe.test(working)) {
        explicitTokens.push(symbol);
        working = working.replace(aliasRe, " ");
      }
    }
  }

  // 5. Extract chains from remaining text
  const chainIds = chainIdsFromNaturalRegion(working, {
    allowTokenLikeNativeAliases: false,
    allowEthAlias: allowEthAsChain,
  });

  // 6. Bare ARB when an explicit chain is also present in the region (e.g. "Arbitrum ARB", "ARB on Arbitrum")
  if (chainIds.length > 0 && explicitTokens.length === 0) {
    for (const arbAlias of ["arb", "арб"]) {
      const arbRe = wordBoundedAliasRegExp(arbAlias);
      if (arbRe.test(working)) {
        explicitTokens.push("ARB");
        working = working.replace(arbRe, " ");
      }
    }
  }

  const anyDestinationRequested = ANY_DESTINATION_PATTERN.test(region);
  const uniqueTokens = [...new Set(explicitTokens)];
  let incompatibleTokenAndChain = false;
  if (chainIds.length === 1 && uniqueTokens.length === 1) {
    const chain = supportedChainById(chainIds[0]!);
    if (chain && !isTokenCompatibleWithDestinationChain(chain.chainId, chain.nativeTokenSymbol, uniqueTokens[0]!)) {
      incompatibleTokenAndChain = true;
    }
  }

  return {
    chainIds,
    explicitTokens: uniqueTokens,
    anyDestinationRequested,
    incompatibleTokenAndChain,
  };
}

function resolveExplicitTokenAlias(rawCandidate: string): string | undefined {
  const normalized = rawCandidate.trim().toLowerCase();
  if (!normalized || NON_TOKEN_MODIFIER_WORDS.has(normalized)) {
    return undefined;
  }
  return LOCALIZED_EXPLICIT_TOKEN_ALIASES.get(normalized);
}

function destinationSpansFromNaturalIntent(lowerIntent: string): TextSpan[] {
  const strongSpans: TextSpan[] = [];

  // 1. Space-separated prefix destination introducers (EN, RU, UK, ES, FR, DE, PT, IT, PL)
  const strongPrefixIntro =
    /(?:^|[\s,.;])(?:into|onto|destination|dest|target|(?<!up\s)to|в|у|на|к|назначение|цель|призначення|hacia|destino|vers|à|nach|zu|ziel|para|verso|destinazione|do|cel|hedef[:\s]*)\s+/gu;
  for (const match of lowerIntent.matchAll(strongPrefixIntro)) {
    const start = (match.index ?? 0) + match[0].length;
    collectDestinationSpanIfMeaningful(lowerIntent, start, findDestinationSpanEnd(lowerIntent, start), strongSpans);
  }

  // 2. Chinese no-space destination markers
  const zhDestinationIntro =
    /(?:归集到|歸集到|收集到|汇总到|匯總到|转移到|轉移到|转到|轉到|兑换成|兌換成|兑换为|兌換為|换成|換成|转为|轉為|变成|變成|目标[:：]?|目標[:：]?|到|至)\s*/gu;
  for (const match of lowerIntent.matchAll(zhDestinationIntro)) {
    const start = (match.index ?? 0) + match[0].length;
    collectDestinationSpanIfMeaningful(lowerIntent, start, findDestinationSpanEnd(lowerIntent, start), strongSpans);
  }

  // 3. Postposition languages (JA: に/へ, KO: 으로/로/에, TR: 'ye/'ya/'e/'a / ağına / zincirine)
  const postpositionRe =
    /(?:(?<=[\p{L}\p{N}])(?:に|へ|으로|로|에)|(?:'(?:ye|ya|e|a)|a[ğg][ıi]na|zincirine)(?=$|[^\p{L}\p{N}]))/gu;
  for (const match of lowerIntent.matchAll(postpositionRe)) {
    const end = match.index ?? 0;
    const start = findPostpositionSpanStart(lowerIntent, end);
    collectDestinationSpanIfMeaningful(lowerIntent, start, end, strongSpans);
  }

  // 4. Weak/ambiguous "in"/"en"/"a"/"na" (DE/IT/FR/ES/PL) only when no strong destination matched
  if (strongSpans.length === 0) {
    const weakPrefixIntro = /(?:^|[\s,.;])(?:in|en|a|na)\s+/gu;
    for (const match of lowerIntent.matchAll(weakPrefixIntro)) {
      const start = (match.index ?? 0) + match[0].length;
      collectDestinationSpanIfMeaningful(lowerIntent, start, findDestinationSpanEnd(lowerIntent, start), strongSpans);
    }
  }

  return coalesceOverlappingSpans(strongSpans);
}

function findDestinationSpanEnd(lowerIntent: string, start: number): number {
  const hardSeparators = [";", "。", "、"]
    .map((separator) => lowerIntent.indexOf(separator, start))
    .filter((index) => index >= 0);

  let dotIndex = lowerIntent.indexOf(".", start);
  while (dotIndex >= 0) {
    const before = dotIndex > 0 ? lowerIntent[dotIndex - 1] ?? "" : "";
    const after = dotIndex + 1 < lowerIntent.length ? lowerIntent[dotIndex + 1] ?? "" : "";
    if (!(/\d/u.test(before) && /\d/u.test(after))) {
      hardSeparators.push(dotIndex);
      break;
    }
    dotIndex = lowerIntent.indexOf(".", dotIndex + 1);
  }

  let end = hardSeparators.length > 0 ? Math.min(...hardSeparators) : lowerIntent.length;

  // Stop at commas that introduce a setting/source clause (while keeping "into Base, USDC" together)
  let commaIndex = lowerIntent.indexOf(",", start);
  while (commaIndex >= 0 && commaIndex < end) {
    const afterComma = lowerIntent.slice(commaIndex + 1, end).trimStart();
    if (
      NON_DESTINATION_CLAUSE_HINT_RE.test(afterComma)
      || /^(?:from|source|из|с|со|з|із|desde|depuis|von|aus|da|ze)\b/u.test(afterComma)
      || afterComma.length === 0
    ) {
      end = commaIndex;
      break;
    }
    commaIndex = lowerIntent.indexOf(",", commaIndex + 1);
  }

  // Stop before an explicit source-chain introducer following destination (e.g. "into Base ETH from Arbitrum")
  const trailingSourceIntro = /(?:^|[\s,])(?:from|source|из|с|со|з|із|从|從|desde|depuis|von|aus|ze)\s+/gu;
  trailingSourceIntro.lastIndex = start;
  const sourceMatch = trailingSourceIntro.exec(lowerIntent);
  if (sourceMatch && sourceMatch.index < end) {
    end = sourceMatch.index;
  }

  // Stop before trailing fee/slippage/cleanup clauses
  const trailingSettingIntro =
    /(?:^|[\s,])(?:with\s+(?:fee|max|slippage)|fee|fees|slippage|комисс|слип|проскальз|手数料|수수료|手续费|手續費|滑点|滑點|comisi[óo]n|frais|geb[üu]hr|taxa|commissione|komisyon|op[łl]at)/gu;
  trailingSettingIntro.lastIndex = start;
  const settingMatch = trailingSettingIntro.exec(lowerIntent);
  if (settingMatch && settingMatch.index > start && settingMatch.index < end) {
    end = settingMatch.index;
  }

  return end;
}

function findPostpositionSpanStart(lowerIntent: string, end: number): number {
  const slice = lowerIntent.slice(0, end);
  let start = 0;
  for (const boundary of [",", ";", ".", "。", "、", "を", "から", "을", "를", "에서", "deki", "daki", "den", "dan"]) {
    const idx = slice.lastIndexOf(boundary);
    if (idx >= 0) {
      start = Math.max(start, idx + boundary.length);
    }
  }
  return start;
}

function collectDestinationSpanIfMeaningful(
  lowerIntent: string,
  start: number,
  end: number,
  spans: TextSpan[],
): void {
  if (end <= start) {
    return;
  }
  const region = lowerIntent.slice(start, end);
  const parsed = parseSingleDestinationRegion(region);
  if (parsed.chainIds.length > 0 || parsed.explicitTokens.length > 0 || parsed.anyDestinationRequested) {
    spans.push({ start, end, text: region });
  }
}

function coalesceOverlappingSpans(spans: TextSpan[]): TextSpan[] {
  if (spans.length <= 1) {
    return spans;
  }
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: TextSpan[] = [];
  for (const span of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && span.start >= prev.start && span.end <= prev.end) {
      continue;
    }
    if (prev && span.start < prev.end) {
      prev.end = Math.max(prev.end, span.end);
      prev.text = prev.text + " " + span.text.slice(Math.max(0, prev.end - span.end));
      continue;
    }
    merged.push({ ...span });
  }
  return merged;
}

function maskDestinationSpans(lowerIntent: string, destinationSpans: TextSpan[]): string {
  if (destinationSpans.length === 0) {
    return lowerIntent;
  }
  const chars = [...lowerIntent];
  for (const span of destinationSpans) {
    for (let index = span.start; index < span.end && index < chars.length; index += 1) {
      chars[index] = " ";
    }
  }
  return chars.join("");
}

function sourceChainSelectionFromNaturalIntent(
  lowerIntent: string,
  destinationSpans: TextSpan[],
): SourceChainSelectionResult {
  const maskedIntent = maskDestinationSpans(lowerIntent, destinationSpans);
  if (ALL_SOURCE_CHAINS_PATTERN.test(maskedIntent)) {
    return { value: "all-supported", explicitNonAll: false };
  }

  const region = sourceRegionFromNaturalIntent(maskedIntent);
  if (!region || ALL_SOURCE_CHAINS_PATTERN.test(region)) {
    return { value: "all-supported", explicitNonAll: false };
  }
  const sourceChainIds = chainIdsFromNaturalRegion(region, {
    allowTokenLikeNativeAliases: true,
    allowEthAlias: true,
  });
  if (sourceChainIds.length === 0) {
    return { value: "all-supported", explicitNonAll: false };
  }
  return {
    value: sourceChainIds.join(","),
    explicitNonAll: true,
  };
}

function sourceRegionFromNaturalIntent(maskedIntent: string): string | undefined {
  const prefixSourceIntro =
    /(?:^|[\s,.;])(?:from|source|across|on|in|из|с|со|на|з|із|зі|desde|de|en|depuis|sur|von|aus|auf|da|do|su|z|ze)\s+|(?:从|從)\s*/u.exec(maskedIntent);
  if (prefixSourceIntro) {
    const start = prefixSourceIntro.index + prefixSourceIntro[0].length;
    const endCandidates = [";", ".", "。"]
      .map((separator) => maskedIntent.indexOf(separator, start))
      .filter((index) => index >= 0);
    const trailingSetting = new RegExp(
      `(?:${FEE_KEYWORD_PATTERN.source}|${SLIPPAGE_KEYWORD_PATTERN.source})`,
      "u",
    ).exec(maskedIntent.slice(start));
    if (trailingSetting) {
      endCandidates.push(start + trailingSetting.index);
    }
    const end = endCandidates.length > 0 ? Math.min(...endCandidates) : maskedIntent.length;
    return maskedIntent.slice(start, end);
  }

  // Postposition source markers (JA: から/の, KO: 에서/의, TR: 'den/'dan/daki/deki)
  const postpositionSource = /(.+?)(?:から|에서|으로부터|로부터|'?(?:den|dan|deki|daki)(?=$|[^\p{L}\p{N}]))/u.exec(maskedIntent);
  if (postpositionSource) {
    return postpositionSource[1];
  }
  return undefined;
}

function chainIdsFromNaturalRegion(
  region: string,
  options: { allowTokenLikeNativeAliases: boolean; allowEthAlias?: boolean },
): number[] {
  const matches = new Set<number>();
  const lowerRegion = region.toLowerCase();

  for (const chain of SUPPORTED_CHAINS) {
    const aliases = [
      chain.name.toLowerCase(),
      ...chain.aliases,
      ...(CHAIN_LOCALIZED_ALIASES.get(chain.chainId) ?? []),
    ];
    if (aliases.some((alias) => safeNaturalChainAliasMatch(alias, lowerRegion, options))) {
      matches.add(chain.chainId);
    }
  }
  return [...matches];
}

function safeNaturalChainAliasMatch(
  alias: string,
  lowerRegion: string,
  options: { allowTokenLikeNativeAliases: boolean; allowEthAlias?: boolean },
): boolean {
  const normalizedAlias = alias.trim().toLowerCase();
  if (!normalizedAlias) {
    return false;
  }
  const compactAlias = normalizedAlias.replace(/[\s_-]+/gu, "");
  const chainSpecificShortAliases = new Set(["bsc", "celo", "base", "linea", "бск", "село", "бейс"]);
  const tokenLikeNativeAliases = new Set(["eth", "bnb", "pol", "matic", "avax", "celo", "op", "arb"]);
  if (compactAlias === "eth" && options.allowEthAlias) {
    return wordBoundedAliasRegExp(normalizedAlias).test(lowerRegion);
  }
  if (!options.allowTokenLikeNativeAliases && tokenLikeNativeAliases.has(compactAlias)) {
    return false;
  }
  if (compactAlias.length < 4 && !chainSpecificShortAliases.has(compactAlias) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(compactAlias)) {
    return false;
  }
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(normalizedAlias)) {
    return lowerRegion.includes(normalizedAlias);
  }
  return wordBoundedAliasRegExp(normalizedAlias).test(lowerRegion);
}

function wordBoundedAliasRegExp(alias: string): RegExp {
  const escaped = alias
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    .replace(/[\s_-]+/gu, "[\\s_-]+");
  if (/^[a-z0-9\s_-]+$/u.test(alias)) {
    return new RegExp(`(^|[^a-z0-9\\u00c0-\\u024f\\u0400-\\u04ff])${escaped}(?=[^a-z0-9\\u00c0-\\u024f\\u0400-\\u04ff]|$)`, "gu");
  }
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=[^\\p{L}\\p{N}]|$)`, "gu");
}
