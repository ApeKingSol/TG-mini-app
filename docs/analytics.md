# Аналитика (Mixpanel)

Код: [src/utils/analytics.ts](../src/utils/analytics.ts) (список событий — тип `AnalyticsEvent`), [src/utils/instrumentGameStore.ts](../src/utils/instrumentGameStore.ts) (события игровых действий в сторе).

## Как отправляются события

- **Только из Telegram.** Событие уходит, если задан `VITE_ANALYTICS_TOKEN` и есть Telegram-пользователь (`initDataUnsafe.user.id`). Локально и в обычном браузере событие только пишется в консоль (`[analytics] …`) и в Mixpanel не попадает. Поэтому проверять аналитику можно только в живом Telegram (см. «Как проверить» ниже).
- `distinct_id` — Telegram id игрока. Все события одного игрока сходятся на одном профиле на любых устройствах.
- События копятся в очереди и уходят пачкой раз в 5 секунд, а при сворачивании приложения — через `sendBeacon`. Задержка до 5 секунд нормальна.
- У каждого события есть `$insert_id`, так что повторно отправленная пачка не задваивается.
- Резидентность данных — EU (`api-eu.mixpanel.com`): открывайте проект в EU-регионе Mixpanel.

**Свойства на каждом событии (super properties)**

| Свойство | Значение |
|---|---|
| `build_id` | короткий хэш коммита сборки |
| `platform` | `ios`, `android`, `tdesktop`, `weba`… (из Telegram) |
| `tg_version` | версия Telegram WebApp API |
| `car_tier` | текущий уровень машины игрока |

**Профиль игрока (People):** `$name`, `username`, `language`, `tg_premium`, `platform`, `last_seen_build`, `car_tier`, `first_seen` (ставится один раз).

## События

### Сессия и обучение
| Событие | Когда | Свойства |
|---|---|---|
| `app_opened` | запуск приложения | `is_new_player` (не прошёл обучение), `start_param` (например `ref_123`) |
| `screen_viewed` | смена экрана | `screen`: `garage`, `junkyard`, `race` или открытый поверх экран: `profile`, `airdrop`, `referrals`, `leaderboard` (магазин отдельно — событие `shop_opened`) |
| `tutorial_completed` | конец обучения | `replay` (открыто повторно из профиля), `skipped` |
| `offline_earnings_collected` | игрок закрыл окно «Welcome back» | `scrap`, `hit_cap` (упёрся в лимит AFK) |

### Основной цикл
| Событие | Когда | Свойства |
|---|---|---|
| `scrap_tapped` | сводка тапов за ~5 с (не по одному тапу) | `taps`, `crits`, `scrap` |
| `upgrade_purchased` | покупка апгрейда на свалке | `upgrade_id`, `owned`, `cost` |
| `part_bought` | покупка детали | `cost` |
| `parts_merged` | слияние деталей | `level`, `crit` |
| `part_installed` | калибровка (установка детали) | `success` |
| `car_upgraded` | trade-in на следующую машину | `newTier` |

### Экономика NEON
| Событие | Когда | Свойства |
|---|---|---|
| `neon_earned` | любое начисление NEON | `amount`, `source` — подпись из истории NEON, например `Daily Reward — Day 7`, `Auto-Drag — Win (bot)`, `Purchased with Telegram Stars` |
| `neon_spent` | любое списание NEON | `amount`, `sink` — например `Auto-Drag — Bet (bot)`, `Smuggler's Run — Entry Fee`, `Exchange — 10 NEON → Scrap` |
| `neon_exchanged` | обмен NEON → Scrap | `neon`, `scrap` |

`neon_earned` и `neon_spent` строятся из новых записей истории NEON, которые приходят с сервера. NEON меняется только на сервере, поэтому это полный список движений. Записи, сделанные до начала сессии (например, покупка через webhook, пока приложение было закрыто), в аналитику не попадают.

### Удержание
| Событие | Когда | Свойства |
|---|---|---|
| `daily_reward_claimed` | ежедневная награда | `day`, `scrap`, `neon` |
| `syphon_claimed` | Neon Syphon | `neon` |

### Монетизация (Stars)
| Событие | Когда | Свойства |
|---|---|---|
| `shop_opened` | открыт магазин | — |
| `purchase_started` | нажата покупка, создаётся счёт | `item`: `buy_neon_50`, `buy_neon_200`, `buy_neon_1000`, `overclock_24h`, `mega_overclock_72h` |
| `purchase_completed` | Telegram вернул статус `paid` | `item` |
| `purchase_cancelled` | окно оплаты закрыто | `item` |
| `purchase_failed` | статус `failed` или ошибка создания счёта | `item`, `reason` |

`purchase_completed` шлёт клиент. Само начисление делает webhook на сервере. Сверять выручку нужно с Telegram (баланс Stars бота), а не с Mixpanel: событие теряется, если игрок закрыл приложение сразу после оплаты.

### Режимы
| Событие | Когда | Свойства |
|---|---|---|
| `race_started` | старт гонки | `bet`, `mode` (`pvp` или `ai`), `win_chance` |
| `race_played` | итог гонки | `result` (`win` или `loss`) |
| `smugglers_started` | старт Smuggler's Run | `fee` (ставка входа, 15 NEON) |
| `smugglers_sector_cleared` | пройден сектор | `sector` |
| `smugglers_cashed_out` | забрал выигрыш | `sector`, `payout` |
| `smugglers_busted` | проиграл | `sector` |

### Соцфункции и airdrop
| Событие | Когда | Свойства |
|---|---|---|
| `referral_link_shared` / `referral_link_copied` | поделился или скопировал ссылку | — |
| `referral_rewards_claimed` | забрал награды из Vault | `neon`, `scrap` |
| `syndicate_created` / `syndicate_joined` / `syndicate_left` | синдикат | — |
| `siege_raid_started` / `siege_reward_claimed` | Night Siege | — |
| `quest_claimed` | забрал награду квеста | `quest_id` |
| `channel_subscription_checked` | проверка подписки на канал | `verified` |
| `wallet_connected` | подключён или сменён TON-кошелёк | `walletAddress` |

`wallet_connected` отправляет адрес кошелька в Mixpanel. Если это нежелательно с точки зрения приватности, уберите свойство (стоит проверить вместе с правилами, см. [rules-draft.md](rules-draft.md)).

## Готовые отчёты

### 1. Воронка «открыл → прошёл обучение → первая гонка → покупка»
- Тип: **Funnels**, окно конверсии 7 дней, считать **Uniques**.
- Шаги:
  1. `app_opened`, фильтр `is_new_player = true`;
  2. `tutorial_completed`, фильтр `replay = false`;
  3. `race_started`;
  4. `purchase_completed`.
- Разбивка: `platform`, затем отдельно `start_param` (видно, приводят ли рефералы платящих).
- Вариант: шаг 3 заменить на `race_played`, чтобы видеть, кто досмотрел гонку до конца.

### 2. Retention D1 / D7
- Тип: **Retention**, тип «Return on», первое событие `app_opened` с `is_new_player = true`, возврат — `app_opened` (любой).
- Интервал — день; смотреть столбцы Day 1 и Day 7.
- Разбивка по `platform` и по неделе первого входа (когорты).
- Второй отчёт: возврат через `daily_reward_claimed` — насколько ежедневная награда держит игроков.

### 3. Источники NEON
- Тип: **Insights**, событие `neon_earned`, мера **Sum** по `amount`, разбивка по `source`, график по дням.
- Покажет, сколько NEON приходит из гонок, квестов, ежедневных наград, Syphon, рефералов и покупок.

### 4. Траты NEON
- Тип: **Insights**, событие `neon_spent`, **Sum** по `amount`, разбивка по `sink`.
- На одном дашборде с отчётом 3: разница «заработано минус потрачено» по дням показывает инфляцию NEON перед airdrop/TGE.
- Ставки и выигрыши видны отдельными подписями (`Auto-Drag — Bet …` против `Auto-Drag — Win …`).

### 5. Конверсия магазина
- Тип: **Funnels**, окно 30 минут:
  1. `shop_opened`;
  2. `purchase_started`;
  3. `purchase_completed`.
- Разбивка шагов 2–3 по `item`.
- Рядом — **Insights** по `purchase_cancelled` и `purchase_failed` с разбивкой по `item` и `reason`, чтобы видеть, где обрывается оплата.

Все пять отчётов стоит собрать на один дашборд «Launch» и добавить на него фильтр по `build_id`, чтобы сравнивать версии.

## Как проверить, что события доходят

1. Убедитесь, что в Netlify задан `VITE_ANALYTICS_TOKEN` и деплой был **после** этого: переменная вшивается в сборку, без пересборки её не будет.
2. Откройте игру **в Telegram** (не в браузере и не локально — там события не отправляются).
3. В Mixpanel откройте **Events** (Live view), фильтр по `distinct_id` = ваш Telegram id. В течение ~5 секунд должны появиться `app_opened` и `screen_viewed`.
4. Пройдите по экранам: тапы, гонка, магазин (можно открыть и отменить оплату). Проверьте, что пришли `scrap_tapped`, `race_started`, `race_played`, `shop_opened`, `purchase_started`, `purchase_cancelled`.
5. Сверните Telegram сразу после действия: событие всё равно должно дойти (отправка через `sendBeacon`).
6. В **Users** найдите свой профиль: заполнены `first_seen`, `car_tier`, `platform`.
7. Локально можно проверить только то, что события *вызываются*: в консоли браузера видны строки `[analytics] <event> {...}`.
