# Historical: Sweep Dust Agent Wallet v5 contract

> This document is retained only as historical v5 evidence. It is not an
> active contract and must not be used for CLI commands, release claims, or
> user guidance. Use [the active reviewed CLI contract](goal-v3-agent-wallet-v6.md).

## Итоговый результат

Довести Sweep Dust до готового пользовательского Skill, который по короткому запросу:

1. Находит dust на выбранных или всех поддерживаемых сетях.
2. Показывает понятный Preview с выбором и исключением токенов.
3. Группирует операции по исходной сети.
4. Использует подтверждённые возможности Agent Wallet v5: quote strategies, best quote и gasless routes, когда они реально доступны.
5. Собирает выбранные токены в native asset исходной сети и затем делает один bridge в целевую сеть, если этот маршрут дешевле прямых cross-chain операций.
6. Исполняет только после свежего точного согласия пользователя.
7. Показывает статус каждой группы: completed, failed, cancelled либо awaiting approval/MFA. Только confirmed terminal success считается завершённым; awaiting approval/MFA, pending и broadcasted не считаются успехом.

## Зафиксированные границы

- Основной execution provider: `metamask-agent-wallet`.
- Внешние Relay, LI.FI, 0x, Socket, Bungee и Jumper не входят в installable Skill как executors.
- `mm earn` не входит в Sweep Dust MVP: yield vaults не относятся к сбору пыли.
- Sweep Dust service fee остаётся отключённой, пока MetaMask не подтвердит официальный integrator/service-fee механизм.
- Никаких private keys, seed phrase, raw calldata, transaction requests, quote IDs, polling IDs и auth diagnostics в публичном UI, API и audit.
- Guard Mode и 2FA обязательны для controlled live canary.

## P0. Подтвердить фактический контракт Agent Wallet v5

Глобально установлен `@metamask/agentic-cli` 5.2.0. Version/help compatibility подтверждает публичные `swap quote`, `swap execute`, `swap status`, `wallet requests watch` и `transfer --gas-token` контракты. `npm.cmd run doctor` проходит authenticated/initialized CLI health в Guard Mode; controlled canary всё ещё требует свежий Preview hash, tokenRegistryHash и scenario binding.

Изолированный capability probe 5.2.0 подтвердил:

- `swap quote`: `--strategy <cost,speed,impact,output>` и `--all-quotes`;
- `swap execute`: strategy-aware re-quote и execute по quote ID;
- `transfer`: gasless fee token через `--gas-token`;
- `login browser`: новый paste-token flow и `--otp-pair`;
- `wallet trading-mode set` и `wallet policy set` с MFA-aware wait;
- `earn` через LI.FI.

Публичный CLI help 5.2.0 не показывает отдельную multi-token batch-команду, multi-quote execute или gasless-swap flag. Atomic batching и gasless swap пока считаются внутренними возможностями выбранного MetaMask quote, а не доступным Sweep Dust API.

Нужно:

1. Удерживать проверенную версию 5.2.0 как основной runtime и повторять compatibility tests перед дальнейшим обновлением.
2. Снять machine-readable capability snapshot:
   - version и doctor;
   - login flow и `--otp-pair`;
   - chains;
   - swap quote, strategies и gasless route metadata;
   - transfer gasless;
   - trading mode, policy edit и 2FA;
   - structured error codes.
3. Зафиксировать реальные request/response schemas и terminal states.
4. Проверить structured quote/execute output на признаки backend atomic execution и gasless fee payment, не предполагая отдельного batch API.
5. После compatibility tests перейти на точную проверенную версию v5; неподдерживаемые версии блокировать с понятной инструкцией обновления.

Критерий: проект не предполагает наличие функции по тексту объявления, а доказывает её через CLI capability probe и contract tests.

## P0. Переписать Agent Wallet adapter под v5

1. Добавить typed capability model вместо проверок по версии и текстовым сообщениям.
2. Обновить login:
   - paste-token flow как новый default;
   - `--otp-pair` только для явно выбранного старого code flow;
   - токены никогда не принимать через чат, URL, logs или публичные args проекта.
3. Использовать structured error code и hint; raw stderr оставить только локальной закрытой диагностикой.
4. Проверять активный wallet address непосредственно перед Preview и перед каждой submission.
5. Жёстко связывать Preview, выбранные assets, balances, caps, destination, quote strategy, gas payment asset, registry hash и consent.
6. Сохранить fail-closed поведение при неизвестной capability, схеме или terminal state.

## P0. Перестроить planner под v5 best-quote

1. Planner отвечает за пользовательский intent и группировку, MetaMask v5 — за выбор лучшего исполнимого quote внутри разрешённой стратегии.
2. Для каждой исходной сети сравнивать:
   - direct cross-chain для каждого токена;
   - tokens -> source native -> один bridge;
   - backend-atomic/gasless quote, если MetaMask вернул его как одну обычную quote;
   - последовательную source-chain группу как обязательный fallback.
3. Выбирать маршрут по ожидаемому net receive с учётом gas, bridge, MetaMask fees, price impact и риска partial failure.
4. Не создавать локальный multi-token batch из нескольких quote IDs: CLI 5.2.0 не предоставляет публичного контракта такого исполнения.
5. Сохранять batch-ready grouping для будущего публичного API, а сейчас исполнять последовательно, не меняя одобренные caps.
6. После каждой группы обновлять баланс и не планировать уже использованные активы повторно.

Критерий: MetaMask выбирает лучший quote по одобренной стратегии, а проект не заявляет atomic multi-token execution без подтверждённого публичного контракта.

## P0. Интегрировать gasless без скрытых расходов

1. Предпочитать gasless swap/transfer, если пользовательский net receive выше и fee asset явно известен.
2. В Preview показывать:
   - чем оплачивается gas;
   - сумму ERC-20 gas fee;
   - MetaMask fee;
   - bridge/route fee;
   - итог к получению.
3. `maxFeePerOperationUsd` применять к каждой фактической quote submission.
4. Считать и показывать суммарную оценку fees, но не требовать от пользователя отдельный общий fee cap.
5. Native gas top-up/refuel использовать только когда gasless недоступен или хуже.
6. Не запускать dependent swap до подтверждения достаточного gas/reserve.

## P0. Закрыть security findings и deterministic gate

1. Завершить текущий Codex Security scan и исправить все подтверждённые P0/P1 findings.
2. Gate возвращает только `ALLOW`, `BLOCK` или `UNCERTAIN`.
3. Execute вызывается только при `ALLOW`.
4. Проверять до каждой submission:
   - wallet и source inventory coverage;
   - выбранные tokens и raw balances;
   - destination chain/token только для `single-destination`;
   - max token value per asset;
   - fee per operation;
   - max slippage или quote strategy;
   - native reserve или gasless fee asset;
   - Preview/registry hashes;
   - quote expiry;
   - execution provider и disabled service fee;
   - token risk verdict;
   - idempotency и отсутствие повторной submission.
5. BLOCK/UNCERTAIN, stale Preview, cancellation race и wallet switch дают ноль execute calls.

## P1. Расширить сети по capability, а не по маркетинговому списку

1. Получать authoritative inventory из `mm chains list`.
2. Отдельно проверять для каждой сети: balances, prices, quote, swap, bridge, gasless route metadata и status.
3. Robinhood Chain, Monad, HyperEVM и MegaETH добавлять в пользовательский allowlist только после read-only smoke и подтверждения нужных capabilities.
4. Сеть без полного execution path показывать как diagnostic-only, а не supported.
5. Документация, API schema и tests должны получать список из одного источника истины.

## P1. Упростить UX

Обычный пользователь видит:

- источник: одна, несколько или все поддерживаемые сети;
- sweep mode и destination chain/native token только для `single-destination`;
- фильтр dust до `$X` на один токен;
- список найденных токенов с включением/исключением;
- максимальную комиссию за одну операцию;
- максимальный slippage/price impact;
- Preview и ожидаемый результат;
- отдельное подтверждение;
- progress по сетям и честный итог.

Скрыть из основного flow:

- quote strategy internals;
- backend route internals;
- registry governance;
- execution provider;
- service fee settings;
- технические recovery fields.

Не показывать и не требовать aggregate max total в обычном flow. Итоговую выбранную стоимость можно показывать как информационную сумму Preview, но она не является отдельным пользовательским cap.

## P1. Скорость и устойчивость

1. Не сканировать inventory повторно между выбором токенов и Preview.
2. Обновлять balances и executable quotes непосредственно перед execute.
3. Параллелить read-only scan с bounded concurrency.
4. Кэшировать metadata и prices с TTL; balances и quotes не использовать из stale cache.
5. Показывать progress в течение нескольких секунд.
6. Timeout одной сети не уничтожает результаты остальных.
7. Добавить cancellation, retry budget и partial results без бесконечных циклов.
8. Проверить 50+ токенов, одинаковые symbols, unknown/spam assets и частично недоступные сети.

## P1. Тесты v5

Добавить contract, integration и scenario tests:

- v4 -> v5 compatibility failure и upgrade hint;
- новый login и `--otp-pair`;
- best-quote strategy binding;
- gasless available/unavailable/fee drift;
- quote strategy success, drift, expiry и fallback;
- wallet switch перед submission;
- source coverage missing;
- unsafe token перед execute;
- per-transaction fee overshoot;
- quote replay;
- pending/MFA/broadcasted не являются completed;
- structured error sanitization;
- all supported networks capability matrix.

Для каждого негативного gate-сценария проверять `execute call count = 0`.

## P1. Controlled live canary

После нового Preview и точного consent:

1. Один маленький same-chain swap.
2. Один маленький gasless swap.
3. Одна source-chain группа минимум из двух dust-токенов с последовательным исполнением и проверкой лучшей стратегии.
4. Один cross-chain результат в выбранный native token.
5. Один multi-source запуск.
6. MFA/status polling до terminal state.
7. Повторный Preview подтверждает изменение balances и отсутствие повторного планирования.
8. Отдельно проверить fallback без batch/gasless.

Реальные операции выполняются только с отдельным свежим consent пользователя на конкретный Preview.

## P2. Монетизация

1. Проверить у MetaMask официальный integrator/service-fee механизм для v5 swaps.
2. Если механизм есть, добавить прозрачные `serviceFeeBps`, recipient, cap и tariff version в Preview/consent binding.
3. Показывать нашу комиссию отдельно от MetaMask, gas и bridge fees.
4. Начислять её только для terminal-success операций с idempotency и корректным partial-success accounting.
5. Стартовый тариф 0.625% остаётся гипотезой до UX-проверки и юридического/security review.
6. Если официального механизма нет, service fee остаётся disabled; скрытый перевод комиссии запрещён.

## Не входит в эту цель

- Использование `mm earn` и yield vaults.
- Собственный внешний DEX executor.
- Raw transaction/calldata execution.
- Добавление сетей без фактической capability-проверки.
- Автоматическое изменение trading mode или wallet policy без отдельного согласия.

## Финальная проверка

- capability snapshot для проверенной v5;
- build и полный test suite;
- local E2E;
- security audit;
- release check;
- Skill package и bundle verification;
- fresh read-only matrix;
- negative gate suite;
- same-chain, gasless route, grouped sequential, cross-chain и multi-source canaries;
- документация соответствует фактическому CLI.

## Definition of Done

- Installable Skill работает с проверенной Agent Wallet v5 без дополнительной локальной программы.
- Пользователь выбирает dust одной короткой командой и простым списком токенов.
- Quote strategy и gasless используются только при подтверждённой capability и выгоде; atomic multi-token execution не заявляется без публичного API.
- Все операции связаны с Preview и свежим consent.
- Никакой BLOCK/UNCERTAIN путь не вызывает execute.
- Terminal success доказан реальными controlled canaries.
- Новые сети появляются только после полной capability-проверки.
- Security scan и все подтверждённые критичные/высокие findings закрыты.
- Monetization либо реализована официальным прозрачным механизмом, либо остаётся отключённой.
