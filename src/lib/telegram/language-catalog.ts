// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.

export type TelegramLanguage = "en" | "ru";

type LocalizedString = Readonly<Record<TelegramLanguage, string>>;

const text = (en: string, ru: string): LocalizedString => ({ en, ru });

/**
 * Telegram-only copy foundation, checked against main 8eb8da1. It covers the
 * Telegram navigation and the Home, Market (including its coin sheets) and
 * More roots, including embedded root sections, aria labels, placeholders,
 * toasts and dynamic templates. Opened subpages and protected signer,
 * recovery, approval, TON Connect and trading panels are inventoried in
 * docs/telegram-language-inventory.md, not half-translated here.
 *
 * No screen consumes this catalog yet and Russian stays disabled. English is
 * the current wording; {value}-style placeholders stand for dynamic values
 * (names, addresses, tickers, amounts, prices and counts) that wiring must
 * pass through unchanged. Dates are not catalog copy: wiring must pass the
 * chosen language as the date locale.
 */
export const TELEGRAM_LANGUAGE_CATALOG = {
  navigation: {
    home: text("Home", "Главная"),
    market: text("Market", "Рынок"),
    more: text("More", "Ещё"),
    solanaSwap: text("Solana swap", "Обмен в Solana"),
    back: text("Back", "Назад"),
  },
  home: {
    tonWallet: text("TON wallet", "Кошелёк TON"),
    tonBadge: text("TON", "TON"),
    makingTonAddress: text(
      "Making your TON address on this device…",
      "Создаём ваш адрес TON на этом устройстве…",
    ),
    tonUnavailable: text("TON unavailable for this wallet", "TON недоступен для этого кошелька"),
    tonNoPhraseNote: text(
      "TON needs a wallet made from a recovery phrase. This wallet was imported from a private key, so it has no TON address. Create or import a recovery-phrase wallet to use TON.",
      "Для TON нужен кошелёк, созданный из фразы восстановления. Этот кошелёк импортирован по приватному ключу, поэтому адреса TON у него нет. Чтобы пользоваться TON, создайте или импортируйте кошелёк с фразой восстановления.",
    ),
    switchWallet: text("Switch wallet", "Сменить кошелёк"),
    createOrImportPhraseWallet: text(
      "Create or import a phrase wallet",
      "Создать или импортировать кошелёк с фразой",
    ),
    solanaBalanceInAssets: text(
      "This wallet's Solana balance and tools are under Assets in More.",
      "Баланс Solana и инструменты этого кошелька находятся в инструментах Solana в разделе «Ещё».",
    ),
    unlockToShowTon: text(
      "Unlock your wallet to show its TON address and balance.",
      "Разблокируйте кошелёк, чтобы увидеть его адрес TON и баланс.",
    ),
    unlockPurposeShowTonWallet: text("show your TON wallet", "увидеть ваш кошелёк TON"),
    balance: text("Balance", "Баланс"),
    cardStyle: text("Card style", "Стиль карты"),
    addressPlaceholder: text("—", "—"),
    tonRealGramFinal: text(
      "TON · real GRAM · sends are final",
      "TON · реальный GRAM · переводы нельзя отменить",
    ),
    copyTonAddress: text("Copy TON address", "Скопировать адрес TON"),
    mainnetWalletFallback: text("Mainnet Wallet", "Основной кошелёк"),
    walletV4R2: text("Wallet v4R2", "Кошелёк v4R2"),
    refresh: text("Refresh", "Обновить"),
    tonAddressCopied: text("TON address copied", "Адрес TON скопирован"),
    couldNotCopyAddress: text("Couldn't copy the address", "Не удалось скопировать адрес"),
    balanceLoading: text("…", "…"),
    balanceUnavailableGram: text("— GRAM", "— GRAM"),
    balanceGram: text("{value} GRAM", "{value} GRAM"),
    send: text("Send", "Отправить"),
    receive: text("Receive", "Получить"),
    solToGram: text("SOL → GRAM", "SOL → GRAM"),
    tradeGramUsdt: text("Trade GRAM ↔ USDT", "Обмен GRAM ↔ USDT"),
    tonActivity: text("TON activity", "Активность TON"),
    explorer: text("Explorer", "Обозреватель"),
    loading: text("Loading…", "Загрузка…"),
    couldNotLoadTonActivity: text(
      "Couldn't load TON activity. Tap refresh to try again.",
      "Не удалось загрузить активность TON. Нажмите «Обновить» и попробуйте ещё раз.",
    ),
    noTonActivityYet: text("No TON activity yet.", "Активности TON пока нет."),
    tradeGramAndUsdtOverlay: text("Trade GRAM and USDT", "Обмен GRAM и USDT"),
    receiveGram: text("Receive GRAM", "Получить GRAM"),
    txReceivedGram: text("Received GRAM", "Получено GRAM"),
    txSentGram: text("Sent GRAM", "Отправлено GRAM"),
    txOtherTonActivity: text("Other TON activity", "Другая активность TON"),
    contactNameSuffix: text(" · {name}", " · {name}"),
    txFeeSuffix: text(" · fee {value} GRAM", " · комиссия {value} GRAM"),
    txMultipleOrUnknownRecipientsSuffix: text(
      " · multiple or unknown recipients",
      " · несколько получателей или получатель неизвестен",
    ),
    txSignedGramAmount: text("{sign}{value} GRAM", "{sign}{value} GRAM"),
    counterpartyAddress: text("counterparty address", "адрес второй стороны"),
    copy: text("Copy", "Копировать"),
    copied: text("Copied", "Скопировано"),
    tryAgain: text("Try again", "Ещё раз"),
    copyLabel: text("Copy {label}", "Скопировать {label}"),
    jettonsUnavailable: text(
      "Couldn't load other tokens or USDT activity. Tap refresh to try again.",
      "Не удалось загрузить другие токены или активность USDT. Нажмите «Обновить» и попробуйте ещё раз.",
    ),
    tokenActivity: text("Token activity", "Активность токенов"),
    fromToncenterIndexer: text("from the Toncenter indexer", "из индексатора Toncenter"),
    tokenReceived: text("Received", "Получено"),
    tokenSent: text("Sent", "Отправлено"),
    tokenSelfTransfer: text("Self transfer", "Перевод себе"),
    tokenActivityLabel: text("{label} {symbol}", "{label} {symbol}"),
    tokenSignedAmount: text("{sign}{value} {symbol}", "{sign}{value} {symbol}"),
    otherTokensUnverified: text("Other tokens — unverified", "Другие токены — не проверены"),
    otherTokensWarning: text(
      "Anyone can create a token with any name, including a fake USDT. These are view-only: no sending, no price. The contract address is the only identity, and amounts are raw units.",
      "Любой может создать токен с любым названием, в том числе поддельный USDT. Эти токены можно только просматривать: отправки и цены нет. Единственное, что их определяет, — адрес контракта, а суммы указаны в сырых единицах.",
    ),
    unknownToken: text("Unknown token", "Неизвестный токен"),
    flaggedAsScamByIndexer: text(
      "flagged as scam by the indexer",
      "индексатор пометил как мошеннический",
    ),
    rawUnits: text("{value} raw units", "{value} сырых единиц"),
    tokenContract: text("token contract", "контракт токена"),
    otherTokensUnavailable: text(
      "Couldn't load other tokens. Tap refresh to try again.",
      "Не удалось загрузить другие токены. Нажмите «Обновить» и попробуйте ещё раз.",
    ),
    bannerGramKicker: text("GRAM", "GRAM"),
    bannerGramTitle: text("Your GRAM wallet, inside Telegram", "Ваш кошелёк GRAM прямо в Telegram"),
    bannerGramBody: text("Send, receive and history.", "Отправка, получение и история."),
    bannerSolToGramTitle: text("Turn SOL into GRAM", "Обменяйте SOL на GRAM"),
    bannerSolToGramBody: text(
      "In the app. No bridge site.",
      "В приложении. Без отдельного сайта моста.",
    ),
    bannerSolToGramCta: text("Open SOL to GRAM", "Открыть обмен SOL на GRAM"),
    bannerMarketKicker: text("Market", "Рынок"),
    bannerMarketTitle: text("GRAM Market", "Рынок GRAM"),
    bannerMarketBody: text("Live GRAM prices, one tap.", "Актуальные цены GRAM в одно касание."),
    bannerMarketCta: text("Open GRAM Market", "Открыть рынок GRAM"),
    highlights: text("Highlights", "Интересное"),
    carousel: text("carousel", "карусель"),
    slide: text("slide", "слайд"),
    slidePosition: text("{index} of {total}", "{index} из {total}"),
    bannerButton: text("{title}. {body} {cta}", "{title}. {body} {cta}"),
    showHighlight: text("Show highlight {index} of {total}", "Показать слайд {index} из {total}"),
    hideHighlights: text("Hide highlights", "Скрыть «Интересное»"),
    connectedTonApps: text("Connected TON apps", "Подключённые приложения TON"),
    disconnect: text("Disconnect", "Отключить"),
    appDisconnected: text("{name} disconnected", "Приложение {name} отключено"),
    unverifiedAppIdentity: text(
      "{host} · unverified (claims {claimedHost})",
      "{host} · не проверено (указывает {claimedHost})",
    ),
    connectedAppsNote: text(
      "Apps can ask for transactions; each one still needs your approval. Beta caps: 75 GRAM and 50 USDT per transaction.",
      "Приложения могут запрашивать транзакции, но каждая всё равно требует вашего подтверждения. Лимиты беты: 75 GRAM и 50 USDT на транзакцию.",
    ),
  },
  market: {
    title: text("MARKET", "РЫНОК"),
    headerSub: text("TON COINS · CHARTS · BUY/SELL", "МОНЕТЫ TON · ГРАФИКИ · ПОКУПКА/ПРОДАЖА"),
    yourGram: text("YOUR GRAM", "ВАШ GRAM"),
    highlights: text("Market highlights", "Главное на рынке"),
    bannerOf: text("Banner {index} of {total}", "Баннер {index} из {total}"),
    topGainer: text("TOP GAINER · 24H", "ЛИДЕР РОСТА · 24Ч"),
    change24h: text("{change}% 24h", "{change}% 24ч"),
    jettonCheckKicker: text("JETTON CHECK", "JETTON CHECK"),
    jettonCheckTitle: text("Check before you buy", "Проверьте перед покупкой"),
    jettonCheckBody: text(
      "Traps and copycats, in plain English",
      "Ловушки и подделки — простым языком",
    ),
    tonXrayKicker: text("TON X-RAY", "TON X-RAY"),
    tonXrayTitle: text("X-ray any TON wallet", "Проверьте любой кошелёк TON"),
    tonXrayBody: text(
      "Coins, spam and activity, read-only",
      "Монеты, спам и активность, только просмотр",
    ),
    solToGramKicker: text("SOL → GRAM", "SOL → GRAM"),
    solToGramTitle: text("Bring SOL into GRAM", "Переведите SOL в GRAM"),
    solToGramBody: text("In the app. No bridge site.", "Прямо в приложении. Без сайтов-мостов."),
    tonMarketDivider: text("TON MARKET", "РЫНОК TON"),
    searchTonPlaceholder: text(
      "Search coins, or paste a contract",
      "Поиск монет или вставьте контракт",
    ),
    searchTokens: text("Search tokens", "Поиск токенов"),
    searchTonTokens: text("Search TON tokens", "Поиск токенов TON"),
    clearSearch: text("Clear search", "Очистить поиск"),
    paste: text("Paste", "Вставить"),
    pasting: text("Pasting…", "Вставляем…"),
    pasteAddressFromClipboard: text(
      "Paste address from clipboard",
      "Вставить адрес из буфера обмена",
    ),
    pasteErrorRead: text(
      "Couldn't read the clipboard. Long-press the box and tap Paste.",
      "Не удалось прочитать буфер обмена. Нажмите и удерживайте поле, затем выберите «Вставить».",
    ),
    pasteErrorTooLong: text(
      "That clipboard text is too long for an address.",
      "Текст в буфере обмена слишком длинный для адреса.",
    ),
    pasteErrorEmpty: text(
      "Clipboard is empty. Copy an address first.",
      "Буфер обмена пуст. Сначала скопируйте адрес.",
    ),
    pasteErrorOneOnly: text(
      "Copy one public address only, then tap Paste.",
      "Скопируйте только один публичный адрес, затем нажмите «Вставить».",
    ),
    loadingMarkets: text("Loading markets", "Загрузка рынков"),
    tonTokens: text("TON tokens", "Токены TON"),
    native: text("Native", "Нативная"),
    contractNotTradable: text(
      "That contract isn't in SolPortal's tradable list.",
      "Этого контракта нет в списке торгуемых в SolPortal.",
    ),
    noTokensMatch: text('No tokens match "{query}".', "Нет токенов по запросу «{query}»."),
    noTonTokensMatch: text(
      'No TON tokens match "{query}".',
      "Нет токенов TON по запросу «{query}».",
    ),
    checkThisContract: text("Check this contract", "Проверить этот контракт"),
    tryAgain: text("Try again", "Попробовать снова"),
    chartUp24h: text("Up over 24 hours", "Рост за 24 часа"),
    chartDown24h: text("Down over 24 hours", "Снижение за 24 часа"),
    chartLoading: text("Loading 24 hour chart", "Загрузка графика за 24 часа"),
    chartUnavailable: text("24 hour chart unavailable", "График за 24 часа недоступен"),
    statusUnavailable: text(
      "Market prices are unavailable right now. Try again in a moment.",
      "Рыночные цены сейчас недоступны. Попробуйте чуть позже.",
    ),
    statusPricesFrom: text("Prices from {sources}.", "Цены: {sources}."),
    statusSourcesJoiner: text(" and ", " и "),
    statusPricesFromFeed: text("Prices from the market feed.", "Цены из рыночного источника."),
    statusStale: text(
      "Showing the last prices we could load. They may be out of date. {credit}",
      "Показаны последние цены, которые удалось загрузить. Они могут устареть. {credit}",
    ),
    notFinancialAdvice: text("Not financial advice.", "Не финансовая рекомендация."),
    homeSection: text("TON market", "Рынок TON"),
    homeMarketLabel: text("Market", "Рынок"),
    seeAll: text("See all", "Смотреть всё"),
    youHold: text("You hold {amount} {symbol}", "У вас {amount} {symbol}"),
    yourOtherAssets: text("Your other assets", "Ваши другие активы"),
    solRowSub: text("Solana · {balance}", "Solana · {balance}"),
    solBalance: text("{amount} SOL", "{amount} SOL"),
    loadingBalance: text("Loading balance…", "Загрузка баланса…"),
    balanceUnavailable: text("Balance unavailable", "Баланс недоступен"),
    loadingPrice: text("Loading price…", "Загрузка цены…"),
    priceUnavailable: text("Price unavailable", "Цена недоступна"),
    solanaMarketTitle: text("Solana Market", "Рынок Solana"),
    marketList: text("Market list", "Список рынка"),
    tabTrending: text("Trending", "В тренде"),
    tabTop: text("Top", "Топ"),
    tabSurge: text("Surge", "Резкий рост"),
    sortPopularity: text("Popularity", "Популярность"),
    sortVolume: text("Volume", "Объём"),
    sortChange: text("Change", "Изменение"),
    searchSolanaPlaceholder: text("Search Solana tokens", "Поиск токенов Solana"),
    solanaTokens: text("Solana tokens", "Токены Solana"),
    sheetClose: text("Close", "Закрыть"),
    sheetBackToCoin: text("Back to coin", "Назад к монете"),
    sheetCopyCoinContract: text("Copy coin contract", "Скопировать контракт монеты"),
    sheetCopy: text("Copy", "Копировать"),
    sheetCopied: text("Copied", "Скопировано"),
    sheetChangeUnknown24h: text("— 24h", "— 24ч"),
    sheetChangeUp24h: text("↗ +{change}% 24h", "↗ +{change}% 24ч"),
    sheetChangeDown24h: text("↘ {change}% 24h", "↘ {change}% 24ч"),
    sheetBalance: text("Balance", "Баланс"),
    sheetCheckedAtQuote: text("Checked at quote", "Проверяется при котировке"),
    sheetGram: text("GRAM", "GRAM"),
    sheetPoolLiquidity: text("Pool liquidity", "Ликвидность пула"),
    sheetVolume24h: text("Volume 24h", "Объём за 24ч"),
    sheetPinnedPoolNote: text(
      "Price, chart, liquidity and volume are the pinned {venue} pool SolPortal trades. Balances Home already proved show here; anything else is checked at quote, never guessed.",
      "Цена, график, ликвидность и объём — из закреплённого пула {venue}, в котором торгует SolPortal. Здесь показаны балансы, уже подтверждённые на главном экране; всё остальное проверяется при котировке и никогда не угадывается.",
    ),
    sheetThinPool: text(
      "Thin pool — the price can move fast and {symbol} can lose value. A pin is the contract, not a safe or audited token. Beta caps apply.",
      "Малоликвидный пул — цена может быстро меняться, а {symbol} может потерять стоимость. Закрепление подтверждает контракт, а не безопасность или аудит токена. Действуют бета-лимиты.",
    ),
    sheetReadOnly: text(
      "This token isn't in SolPortal's tradable list, so there's no buy or sell for it here. Run Jetton Check before trusting it anywhere.",
      "Этого токена нет в списке торгуемых в SolPortal, поэтому купить или продать его здесь нельзя. Запустите Jetton Check, прежде чем доверять ему где-либо.",
    ),
    sheetSendUsdt: text("Send USDT", "Отправить USDT"),
    sheetJettonCheck: text("Jetton Check", "Jetton Check"),
    sheetCopyCoinLink: text("Copy coin link", "Скопировать ссылку на монету"),
    sheetLinkCopied: text("Link copied", "Ссылка скопирована"),
    sheetCopyFailed: text("Copy failed — try again", "Не удалось скопировать — попробуйте снова"),
    sheetSell: text("Sell", "Продать"),
    sheetBuy: text("Buy", "Купить"),
    sheetLoadingWallet: text("Loading your wallet…", "Загрузка кошелька…"),
    gramNativeCoinTon: text("Native coin · TON network", "Нативная монета · сеть TON"),
    gramUnknownHere: text("Unknown here", "Здесь неизвестно"),
    gramNetwork: text("Network", "Сеть"),
    gramNote: text(
      "GRAM is Toncoin under its new name — same coin, same TON address. The price above is the market feed's native GRAM price; the chart is GRAM in the pinned DeDust GRAM/USDT pool SolPortal trades, so a quote can differ. A balance Home already proved shows here; anything else stays unknown, never guessed.",
      "GRAM — это Toncoin под новым названием: та же монета, тот же адрес TON. Цена выше — цена нативного GRAM из рыночного источника; график — GRAM в закреплённом пуле DeDust GRAM/USDT, в котором торгует SolPortal, поэтому котировка может отличаться. Здесь показан баланс, уже подтверждённый на главном экране; всё остальное остаётся неизвестным и никогда не угадывается.",
    ),
    gramCheckingWallet: text("Checking your wallet…", "Проверяем кошелёк…"),
  },
  more: {
    title: text("More", "Ещё"),
    mainnetBadge: text("Mainnet", "Основная сеть"),
    mainnetWalletFallbackName: text("Mainnet Wallet", "Основной кошелёк"),
    solanaAddressLabel: text("Solana", "Solana"),
    tonWalletInTelegram: text("TON wallet in Telegram", "Кошелёк TON в Telegram"),
    privateKeyWalletNoTon: text(
      "Private-key wallet · no TON address",
      "Кошелёк с приватным ключом · без адреса TON",
    ),
    openWallet: text("Open", "Открыть"),
    kindLabelKeysStay: text(
      "{kindLabel} · keys stay on this device",
      "{kindLabel} · ключи остаются на этом устройстве",
    ),
    copyLabelledAddress: text("Copy {addressLabel} address", "Скопировать адрес {addressLabel}"),
    watchedWalletName: text("Watched wallet", "Наблюдаемый кошелёк"),
    mainWalletName: text("Main Wallet", "Главный кошелёк"),
    demoWalletPracticeFunds: text(
      "Demo wallet · practice funds",
      "Демо-кошелёк · учебные средства",
    ),
    watchOnlyBadge: text("Watch-only", "Только просмотр"),
    watchedWalletNote: text(
      "View balances only. This app can't sign or send from a watched wallet.",
      "Только просмотр балансов. Это приложение не может подписывать или отправлять с наблюдаемого кошелька.",
    ),
    switchWallet: text("Switch", "Сменить"),
    copyAddress: text("Copy address", "Скопировать адрес"),
    noAddress: text("No address", "Нет адреса"),
    copied: text("Copied", "Скопировано"),
    addressCopied: text("Address copied", "Адрес скопирован"),
    couldNotCopyAddress: text("Couldn't copy the address", "Не удалось скопировать адрес"),
    tonTools: text("TON tools", "Инструменты TON"),
    tonXrayTitle: text("TON X-ray", "TON X-ray"),
    tonXraySubtitle: text("Any TON address, read-only", "Любой адрес TON, только просмотр"),
    jettonCheckTitle: text("Jetton Check", "Jetton Check"),
    jettonCheckSubtitle: text(
      "Check a TON token before you trust it",
      "Проверьте токен TON, прежде чем ему доверять",
    ),
    tonCollectiblesTitle: text("TON Collectibles", "Коллекции TON"),
    tonCollectiblesSubtitle: text(
      "Your NFTs, or check one gift",
      "Ваши NFT или проверка одного подарка",
    ),
    tonContactsTitle: text("TON contacts", "Контакты TON"),
    tonContactsSubtitle: text(
      "Saved names, only on this device",
      "Сохранённые имена, только на этом устройстве",
    ),
    alsoInYourWallet: text("Also in your wallet", "Также в вашем кошельке"),
    toolsForSolanaTitle: text("Tools for Solana", "Инструменты Solana"),
    toolsForSolanaSubtitle: text(
      "Your Solana wallet and tools, inside the app",
      "Ваш кошелёк Solana и инструменты прямо в приложении",
    ),
    help: text("Help", "Помощь"),
    supportChatTitle: text("Support chat", "Чат поддержки"),
    supportChatSubtitle: text("Help bot and contact the team", "Бот помощи и связь с командой"),
    reportProblemTitle: text("Report a problem", "Сообщить о проблеме"),
    reportProblemSubtitle: text(
      "Copy a safe report to share. Nothing is sent",
      "Скопировать безопасный отчёт, чтобы поделиться. Ничего не отправляется",
    ),
    aboutSolPortalTitle: text("About SolPortal", "О SolPortal"),
    settingsSecurity: text("Settings & security", "Настройки и безопасность"),
    recoverySecurityTitle: text("Recovery & security", "Восстановление и безопасность"),
    recoverySecuritySubtitleMainnet: text(
      "Password, Face ID, drainer protection",
      "Пароль, Face ID, защита от вредоносных подписей",
    ),
    recoverySecuritySubtitlePhrase: text(
      "Recovery phrase, drainer preview",
      "Фраза восстановления, пример вредоносного запроса",
    ),
    recoverySecuritySubtitlePasskey: text(
      "Passkey recovery, drainer preview",
      "Восстановление по ключу доступа, пример вредоносного запроса",
    ),
    manageWalletsTitle: text("Manage wallets", "Управление кошельками"),
    manageWalletsSubtitle: text("Switch or add a wallet", "Сменить или добавить кошелёк"),
    cardStyleTitle: text("Card style", "Стиль карты"),
    cardStyleSubtitle: text(
      "Artwork behind your Home balance",
      "Рисунок за балансом на главном экране",
    ),
    cardSkinCathedralGuard: text("Cathedral Guard", "Cathedral Guard"),
    cardSkinMountainFlight: text("Mountain Flight", "Mountain Flight"),
    cardSkinTempleCoin: text("Temple Coin", "Temple Coin"),
    cardSkinRooftopMoon: text("Rooftop Moon", "Rooftop Moon"),
    socialLinks: text("SolPortal social links", "Ссылки SolPortal в соцсетях"),
    socialX: text("SolPortal on X", "SolPortal в X"),
    socialTelegramChannel: text("SolPortal Telegram channel", "Канал SolPortal в Telegram"),
    socialOpenInTelegram: text("Open SolPortal in Telegram", "Открыть SolPortal в Telegram"),
    terms: text("Terms", "Условия"),
    privacy: text("Privacy", "Конфиденциальность"),
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, LocalizedString>>>>;

/** Derived from the catalog itself, so every section key is compile-time checked. */
export type TelegramLanguageCatalog = typeof TELEGRAM_LANGUAGE_CATALOG;
export type TelegramCatalogSection = keyof TelegramLanguageCatalog;
export type TelegramCatalogKey<S extends TelegramCatalogSection> = keyof TelegramLanguageCatalog[S];

export function telegramCopy<S extends TelegramCatalogSection>(
  section: S,
  key: TelegramCatalogKey<S>,
  language: TelegramLanguage,
): string {
  const entries = Object.hasOwn(TELEGRAM_LANGUAGE_CATALOG, section)
    ? TELEGRAM_LANGUAGE_CATALOG[section]
    : undefined;
  const value =
    entries && Object.hasOwn(entries, key) ? (entries[key as never] as LocalizedString) : undefined;
  if (!value || (language !== "en" && language !== "ru")) {
    throw new Error(`Missing Telegram language key: ${String(section)}.${String(key)}`);
  }
  return value[language];
}
