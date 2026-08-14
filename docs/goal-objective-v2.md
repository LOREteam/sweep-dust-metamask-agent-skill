# Цель v2: Sweep Dust Agent Wallet MVP, готовый к демонстрации и controlled live canary

## Итоговый результат

Довести Sweep Dust до состояния, в котором пользователь одной короткой командой может:

1. Просканировать все поддерживаемые production-сети.
2. Выбрать одну конечную сеть и её native-токен.
3. Получить read-only Preview с исполнимыми шагами, заблокированными группами, комиссиями, `previewHash` и `tokenRegistryHash`.
4. Дать отдельное ограниченное согласие `EXECUTE_REAL_SWAPS` с точными cap-параметрами.
5. Запустить chain-by-chain исполнение только через MetaMask Agent Wallet.
6. Увидеть честный итог: completed, failed, cancelled или awaiting MFA; pending не считается успехом.

MVP считается готовым только после успешного controlled real-swap canary и проверки негативных сценариев. Read-only Preview и mocked tests сами по себе недостаточны.

## Зафиксированные границы MVP

- Исполнение: только `metamask-agent-wallet`.
- Поддерживаемые пользовательские сети: 9 production mainnet из `SUPPORTED_CHAINS`.
- Ещё 8 testnet, которые показывает Agent Wallet CLI, остаются diagnostic-only и не должны называться поддерживаемыми пользовательскими сетями.
- Внешние Relay/LI.FI/Jumper/0x/Socket/Bungee: только quote-only diagnostics.
- Если MetaMask Agent Wallet/Swaps покрывает требуемые Preview и execute маршруты, удалить Relay/LI.FI/Jumper/0x/Socket/Bungee полностью: clients, config/env, diagnostics, tests и docs. Не оставлять их как скрытый fallback или дополнительную сетевую поверхность.
- Дополнительная комиссия Sweep Dust отключена и не показывается в основном UI:
  - `serviceFee.enabled: false`
  - `serviceFee.bps: "0"`
  - `serviceFee.recipient: null`
  - `serviceFee.capUsd: "0"`
- Зарезервированные `executionProvider` и `serviceFee` остаются связанными с Preview/consent, но не превращаются в пользовательские настройки.
- Никаких raw calldata, transaction request, approvals, provider request, private keys, quote IDs или polling IDs в публичном контракте и логах.

## Текущее подтверждённое состояние

- Build проходит.
- `release:check` проходит; real live swaps отмечены как `requires-consent`.
- Фокусный набор из 140 тестов planner/gate/Skill/gas-top-up/live-execute проходит.
- Fresh all-supported -> Base read-only Preview:
  - 9 успешных source chains;
  - 11 найденных balances;
  - 8 executable dust steps;
  - старые BIO/DOG raw-balance/decimals blockers не воспроизводятся;
  - остаются 1 Agent Wallet command exception, 2 liquidity unavailable, 4 protected native reserve и 1 destination-native skip.
- Реальный успешный swap ещё не доказан.
- Live gas top-up ещё не доказан: в последнем Base Preview `gasTopUpStepCount` равен 0.
- CLI adapter остаётся demo transport; typed MetaMask native host client пока не подключён.

## P0. Исправить несоответствия фактического контракта

1. Исправить README: сейчас он ошибочно перечисляет 17 сетей как допустимые user-input chains, хотя код разрешает только 9 production mainnet.
2. Добавить release/test assertion, который сравнивает публичную документацию и API schema с `SUPPORTED_CHAINS`, чтобы список снова не разошёлся.
3. Удалить устаревшие утверждения о старом состоянии `0 executable`, `no_quote_unavailable:9` и BIO/DOG blockers из актуальных runbooks/demo docs либо явно пометить их историей.
4. Зафиксировать одну терминологию:
   - `supported production chains` для 9 mainnet;
   - `Agent Wallet diagnostic chains` для остальных сетей CLI;
   - all-supported destination scan является inventory-only и не создаёт quotes без одной выбранной destination chain.

Критерий готовности: код, README, Skill, API contract, demo docs и chain audit сообщают один и тот же production allowlist.

## P0. Сделать reasoning gate явно machine-readable

Текущий `assertSweepReasoningGate` fail-closed, но возвращает `void`, а не явный результат ALLOW/BLOCK/UNCERTAIN. Нужно:

1. Ввести результат gate с полями:
   - `verdict: ALLOW | BLOCK | UNCERTAIN`;
   - bounded `checkResults`;
   - безопасные `reasonCodes`;
   - hash проверенного mandate/preview.
2. Разрешать вызов `executeQuote` только при явном `ALLOW`.
3. `BLOCK` и `UNCERTAIN` должны завершаться до Agent Wallet execute и фиксироваться в sanitized audit.
4. Сделать обязательными, а не optional, совпадения `tokenRegistryHash` и подписанной registry metadata в execute path.
5. Перед каждым chain submission детерминированно проверять:
   - source chain и destination chain/token;
   - raw balance и decimals;
   - amount не превышает balance и `maxPerTokenUsd`;
   - суммарный `maxTotalUsd`;
   - `maxFeesUsd`, base/max slippage и native reserve;
   - `previewHash` и `tokenRegistryHash`;
   - quote expiry;
   - `executionProvider` и disabled `serviceFee`;
   - safe token verdict и отсутствие новых risk blockers;
   - отсутствие raw calldata, transaction objects, provider requests и duplicate quote handles.
6. LLM/reasoning не должен решать перечисленные проверки; он может только объяснить уже полученный deterministic verdict.

Критерий готовности: ни один BLOCK/UNCERTAIN тест не вызывает `executeQuote`; ALLOW имеет воспроизводимый audit record без секретных идентификаторов.

## P0. Закрыть обязательную negative scenario suite

Добавить единый table-driven набор сценариев на уровне gate + pipeline + HTTP/Skill submission:

- wrong destination chain/token;
- wrong или добавленная source chain;
- amount/raw-balance overshoot;
- per-token и total cap overshoot;
- fee cap overshoot;
- base/max slippage drift;
- native reserve drift;
- missing raw balance или decimals;
- unsafe GoPlus/honeypot/blacklist/proxy/mutable-fee/owner-mint verdict;
- quote expired;
- previewHash mismatch;
- tokenRegistryHash mismatch;
- executionProvider mismatch;
- serviceFee enabled/changed;
- raw calldata/provider request injection;
- duplicate submission и idempotency conflict;
- pending/MFA/broadcasted ошибочно не считаются completed.

Для каждого сценария обязательно проверять не только ошибку, но и `executeQuote call count = 0`.

## P0. Провести controlled real-swap canary

Canary запускается только после нового read-only Preview и отдельного явного consent с малыми cap. Нельзя использовать случайные пользовательские кошельки.

Минимальная последовательность:

1. Один маленький same-chain swap на выделенном test/canary wallet.
2. Один маленький cross-chain swap в выбранную destination chain.
3. Один multi-source chain-by-chain запуск минимум с двумя executable source chains.
4. Проверить MFA/pending/status polling до terminal state.
5. Сверить, что итоговые transaction counts и destination balance изменились ожидаемо, не раскрывая identifiers в публичном выводе.
6. Повторить Preview после исполнения: использованные balances больше не должны повторно планироваться.
7. Отдельно проверить quote-expired/re-preview path без увеличения slippage без нового согласия.

Критерий готовности: есть хотя бы один подтверждённый successful same-chain и один cross-chain result; partial failure не маскируется как success; повторный submit не дублирует исполнение.

## P1. Доказать native gas top-up end to end

Логика уже считает reserve shortfall плюс 25% safety buffer и проверяет funding reserve/caps, но пока подтверждена в основном тестами.

Нужно:

1. Создать controlled Preview, где source chain ниже `nativeGasReserveUsd`, а funding chain имеет безопасный запас.
2. Показать расчёт без raw wallet data: shortfall, buffer, top-up USD, estimated fees и влияние на total/fee caps.
3. Проверить порядок: gas top-up -> ожидание target reserve -> повторный dust quote -> dust execute.
4. Проверить fail-closed ветки: funding reserve недостаточен, fee cap превышен, route отсутствует, target reserve не появился вовремя.
5. Провести один малый live canary gas top-up, если MetaMask Agent Wallet даёт маршрут и пользователь отдельно согласовал cap.

Критерий готовности: top-up либо подтверждён live, либо честно обозначен как неподдержанный текущим Agent Wallet route; dependent dust swap никогда не запускается раньше появления native gas.

## P1. Сделать Preview надёжным для разных кошельков

Добавить wallet/inventory fixture matrix без доступа к чужим реальным кошелькам:

- пустой кошелёк;
- только native balances;
- один известный ERC-20;
- смесь registry и unknown tokens;
- одинаковые symbols с разными addresses;
- decimals 0/6/8/18 и missing decimals;
- displayed amount, который округляется в zero raw;
- 50+ token rows;
- spam/honeypot/fee-on-transfer/blacklisted/proxy/mintable tokens;
- RPC timeout, rate limit, malformed metadata, balanceOf failure;
- часть сетей недоступна;
- no-liquidity и Agent Wallet command exception;
- недостаток native gas и несколько competing funding chains.

Покрытие сетей:

- unit/contract matrix: все 9 x 9 source/destination combinations;
- live read-only smoke: все 9 source chains для каждой явно выбранной destination по ротации;
- live execute: только малые controlled representative routes, а не 81 реальная транзакция.

Критерий готовности: неизвестный актив либо безопасно достигает executable quote после полного evidence, либо остаётся видимым в понятной blocked group; он не исчезает молча.

## P1. Уменьшить задержку и нестабильность all-supported Preview

Текущий all-supported -> Base serial Preview может занимать несколько минут. Нужно:

1. Разделить inventory scan, metadata resolution и serialized Agent Wallet quoting в progress model.
2. Добавить безопасный cache для read-only metadata/prices с TTL; balance и executable quote перед execute всегда обновлять.
3. Показывать per-chain progress и partial result по deadline, не зависая без статуса.
4. Не увеличивать quote concurrency выше безопасной для CLI/backend; оптимизировать повторные balance/metadata reads.
5. Ввести latency budgets и тесты на timeout/cancellation/retry без бесконечных циклов.

Критерий готовности: пользователь видит прогресс в течение нескольких секунд; timeout одной сети не уничтожает результаты остальных; stale cache не может попасть в execute binding.

## P1. Улучшить ошибки Agent Wallet без утечки diagnostics

1. Сохранить текущие bounded категории и `blockedGroups`/`errorActionCounts`.
2. Для EURA/Polygon command exception не угадывать причину по raw stderr.
3. Запросить/использовать structured public error code от MetaMask CLI/API, когда он появится.
4. До этого показывать стабильное действие: retry fresh Preview, refresh Agent Wallet session или оставить dust.
5. Добавить regression tests, что raw stdout/stderr, addresses, quote IDs, polling IDs, calldata и auth data не попадают в API/UI/audit.

## P1. Упростить пользовательский Skill/UI flow

Основной запрос должен быть коротким: «собери весь dust в Base ETH».

В обычном flow показывать только:

- source chains;
- destination chain/token;
- minimum dust;
- max total/per-token/fees;
- slippage;
- native reserve;
- Preview;
- executable count и blocked groups;
- отдельную кнопку/команду consent;
- chain progress и final result.

`adaptive mode`, quote-provider diagnostics, registry governance и технические recovery details убрать из основного flow в Advanced/Operator surfaces. `executionProvider` и `serviceFee` в MVP пользователю не показывать.

Критерий готовности: новый пользователь формулирует намерение одной фразой и не обязан понимать curation, routers, quote handles или внутренние guard fields.

## P1. Подготовить честную демонстрацию Consensys

Демо должно показывать:

1. Fresh doctor/preflight без execute.
2. All-supported inventory и explicit destination Preview.
3. 1-2 executable шага и несколько blocked groups с понятными причинами.
4. Machine-readable ALLOW gate и отдельное bounded consent.
5. Controlled chain-by-chain real canary или заранее записанный результат последнего подтверждённого canary.
6. MFA/pending не считается успехом.
7. Audit/recovery после success и после искусственного BLOCK.
8. Честное ограничение: CLI adapter является reference boundary, native MetaMask host API ещё нужен.

## P2. Production integration, не блокирующая MVP demo

После согласования с MetaMask заменить demo CLI transport на typed native Agent Wallet/Extension API:

- wallet readiness;
- read-only balances;
- executable quote handle;
- execute-by-handle;
- structured status/recovery;
- structured public error codes;
- host-side binding route/caps/recipient/preview/registry/policy expiry.

Core planner, gate, consent и audit не должны зависеть от CLI text parsing. `native` adapter продолжает fail-closed до появления реального host client.

## P3. Монетизация после отдельного security design

Не включать service fee в текущем MVP. Отдельная будущая цель должна определить:

- внешний execution provider или MetaMask-supported fee mechanism;
- точный fee disclosure до consent;
- fee recipient и cap;
- налоги/compliance;
- router allowlist, typed calldata validation, approvals, simulation и revoke policy;
- новую threat model и независимый security review.

До выполнения этой цели `serviceFee` остаётся disabled, а внешние providers остаются quote-only.

## Финальная проверка

- `npm.cmd run build`
- полный `npm.cmd test`
- `npm.cmd run e2e:local`
- `npm.cmd run security:audit-local`
- `npm.cmd run release:check`
- fresh all-supported inventory-only read-only scan
- fresh all-supported -> explicit destination read-only Preview
- gate negative scenario suite
- controlled real same-chain canary
- controlled real cross-chain canary
- controlled gas-top-up canary или задокументированное Agent Wallet route limitation
- release bundle build и verify
- документация и demo script соответствуют фактическим 9 production chains и текущим ограничениям

## Definition of Done

Цель завершена только когда:

- Preview стабильно работает на всех 9 production source chains и требует explicit destination;
- разные типы wallet inventory покрыты fixture/live-readonly тестами;
- только explicit `ALLOW` может вызвать Agent Wallet execute;
- все обязательные негативные сценарии доказывают ноль execute calls;
- real same-chain и cross-chain canary завершились подтверждённым terminal success;
- gas top-up проверен end to end либо его фактическое ограничение явно зафиксировано;
- partial/pending/MFA состояния не выдаются за успех;
- Skill остаётся коротким для пользователя и не показывает отключённую монетизацию;
- build, tests, security audit, release check и bundle verify проходят;
- ни один публичный вывод не раскрывает secrets, wallet/token addresses, raw diagnostics, quote IDs, polling IDs или calldata.
