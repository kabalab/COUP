/* =============================================================================
   COUP — Firebase multiplayer
   ============================================================================= */

const firebaseConfig = {
  apiKey: "AIzaSyCJhQk0HFcjLMG72nO0mHzhx1QXdHEGFSg",
  authDomain: "coup-59a9d.firebaseapp.com",
  databaseURL: "https://coup-59a9d-default-rtdb.firebaseio.com",
  projectId: "coup-59a9d",
  storageBucket: "coup-59a9d.firebasestorage.app",
  messagingSenderId: "860418537347",
  appId: "1:860418537347:web:b8b8e861d7326b5717e8b6",
  measurementId: "G-HS3M6PLBGB"
};

let dataBase = null;
try {
  if (typeof firebase !== "undefined") {
    firebase.initializeApp(firebaseConfig);
    dataBase = firebase.database();
  }
} catch (err) {
  console.error("Firebase init failed", err);
}

const ROLES = ["duke", "assassin", "contessa", "captain", "ambassador"];
const ROLE_LABEL = {
  duke: "Duke",
  assassin: "Assassin",
  contessa: "Contessa",
  captain: "Captain",
  ambassador: "Ambassador"
};
const ROLE_IMAGE = {
  duke: "images/Duke.png",
  assassin: "images/Assassin.png",
  contessa: "images/Contessa.png",
  captain: "images/Captain.png",
  ambassador: "images/Ambassador.png"
};

const ACTIONS = {
  income: { label: "Income", coins: 0, claim: null, needsTarget: false },
  foreignAid: { label: "Foreign Aid", coins: 0, claim: null, needsTarget: false },
  tax: { label: "Tax (Duke)", coins: 0, claim: "duke", needsTarget: false },
  exchange: { label: "Exchange (Ambassador)", coins: 0, claim: "ambassador", needsTarget: false },
  coup: { label: "Coup", coins: 7, claim: null, needsTarget: true },
  assassinate: { label: "Assassinate", coins: 3, claim: "assassin", needsTarget: true },
  steal: { label: "Steal (Captain)", coins: 0, claim: "captain", needsTarget: true }
};

const SESSION_KEY = "coupSession";
const PREFS_KEY = "coupUserPrefs";
const MIN_PLAYERS = 2;
const HARD_MAX = 12;
const LOG_MAX = 50;
const CHAT_MAX = 80;
const DEFAULT_TIMER = 60;

const DEFAULT_SETTINGS = {
  allowLargeGame: false,
  spectatorsSeeCards: false,
  lockSpectatorsAfterStart: false,
  deadCanSeeCards: true,
  crazyMode: false,
  turnTimerSec: DEFAULT_TIMER,
  challengeTimerSec: DEFAULT_TIMER
};

let gamesData = {};
let chatData = {}; // separate from game state so turns don't wipe chat
let presenceData = {}; // gameKey -> { username: true }
let username = "";
let loggedIn = false;
let prevStarted = {};
let timerInterval = null;
let userPrefs = loadPrefs();
let pendingTargetAction = null; // local: action id waiting for target pick
let peekOthers = false; // local show/hide when allowed
let hideOwnLiveCards = false; // hide your unrevealed cards (dead/face-up stay visible)
/** Session-only auto-pass; cleared when leaving a room / game ends rematch start */
let sessionAuto = { noChallenge: {}, noBlock: { foreignAid: false, steal: false, assassinate: false } };
let lastRoomKey = null;
let autoPassBusy = false;
let chatDraft = "";
let autoPassOpen = false;
/** Firebase server skew so every client shares the same timer clock */
let serverTimeOffset = 0;
let presenceRef = null;
let presenceGameKey = null;
/** Players we've seen connected this session (used to detect tab-close drops) */
let seenPresent = {};
let disconnectTimers = {};
let leaveOnCloseBusy = false;
/** Only replay enter animations when game state actually changes (not local toggles). */
let uiMem = {
  roomKey: null,
  primed: false,
  phaseSig: "",
  turn: "",
  proofSig: "",
  revealedIds: new Set(),
  coinMap: {}
};

function resetUiMem(roomKey) {
  uiMem = {
    roomKey: roomKey || null,
    primed: false,
    phaseSig: "",
    turn: "",
    proofSig: "",
    revealedIds: new Set(),
    coinMap: {}
  };
}

function ensureUiMem(roomKey) {
  if (uiMem.roomKey !== roomKey) resetUiMem(roomKey);
}

// -----------------------------------------------------------------------------
// Prefs
// -----------------------------------------------------------------------------
function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const prefs = Object.assign(
      { lightMode: false, showCardArt: true, compactLog: false, logW: 0, logH: 0 },
      raw ? JSON.parse(raw) : {}
    );
    // Drop broken sizes from older resize bugs (too small / full-bleed width)
    if (prefs.logH > 0 && prefs.logH < 148) prefs.logH = 0;
    if (prefs.logW > 420) prefs.logW = 0;
    return prefs;
  } catch (e) {
    return { lightMode: false, showCardArt: true, compactLog: false, logW: 0, logH: 0 };
  }
}

function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify(userPrefs));
}

function applyTheme() {
  document.body.classList.toggle("theme-light", !!userPrefs.lightMode);
  document.body.classList.toggle("theme-dark", !userPrefs.lightMode);
  document.body.classList.toggle("cards-text-only", !userPrefs.showCardArt);
}

function resetSessionAuto() {
  sessionAuto = { noChallenge: {}, noBlock: { foreignAid: false, steal: false, assassinate: false } };
  peekOthers = false;
  hideOwnLiveCards = false;
  pendingTargetAction = null;
}

// -----------------------------------------------------------------------------
// Session (localStorage — cookies fail on file:// pages)
// -----------------------------------------------------------------------------
function sessionPayload(name) {
  return JSON.stringify({ user: name, loggedIn: true, savedAt: Date.now() });
}

function readSessionPayload(raw) {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (data && data.loggedIn && data.user) return String(data.user);
  } catch (e) {}
  return null;
}

function saveSession(name) {
  const payload = sessionPayload(name);
  try {
    localStorage.setItem(SESSION_KEY, payload);
  } catch (e) {
    console.error("Could not save login to localStorage", e);
  }
  try {
    sessionStorage.setItem(SESSION_KEY, payload);
  } catch (e) {}
  try {
    document.cookie = `coupUser=${encodeURIComponent(name)}; path=/; max-age=${30 * 86400}; SameSite=Lax`;
    document.cookie = `coupLoggedIn=1; path=/; max-age=${30 * 86400}; SameSite=Lax`;
  } catch (e) {}
}

function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch (e) {}
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch (e) {}
  try {
    document.cookie = "coupUser=; path=/; max-age=0; SameSite=Lax";
    document.cookie = "coupLoggedIn=; path=/; max-age=0; SameSite=Lax";
  } catch (e) {}
}

function restoreSession() {
  let user =
    readSessionPayload(safeGet(localStorage, SESSION_KEY)) ||
    readSessionPayload(safeGet(sessionStorage, SESSION_KEY));

  if (!user) {
    try {
      let cookieUser = null;
      let flag = null;
      for (const part of document.cookie.split(";")) {
        const p = part.trim();
        if (p.startsWith("coupUser=")) cookieUser = decodeURIComponent(p.slice("coupUser=".length));
        if (p.startsWith("coupLoggedIn=")) flag = p.slice("coupLoggedIn=".length);
      }
      if (cookieUser && flag === "1") user = cookieUser;
    } catch (e) {}
  }

  if (user) {
    username = user;
    loggedIn = true;
    saveSession(user);
  }
}

/** Safe Element lookup from an event (integrated browsers may hit text nodes). */
function eventElement(e) {
  const t = e && e.target;
  if (!t) return null;
  if (t.nodeType === 1) return t;
  return t.parentElement || null;
}

function closestEl(el, sel) {
  if (!el || typeof el.closest !== "function") return null;
  try {
    return el.closest(sel);
  } catch (err) {
    return null;
  }
}

function safeGet(store, key) {
  try {
    return store.getItem(key);
  } catch (e) {
    return null;
  }
}

function requireLogin() {
  if (!loggedIn || !username) {
    alert("Log in first.");
    return false;
  }
  return true;
}

function sanitizeUsername(raw) {
  return String(raw || "").trim().replace(/[.#$\[\]]/g, "");
}

async function createAccount() {
  const name = sanitizeUsername(document.getElementById("authUser").value);
  const password = document.getElementById("authPass").value;
  const msg = document.getElementById("authMessage");
  if (!name || !password) {
    msg.textContent = "Enter a username and password.";
    return;
  }
  if (name.length < 2) {
    msg.textContent = "Username must be at least 2 characters.";
    return;
  }
  try {
    const ref = dataBase.ref(`accounts/${name}`);
    if ((await ref.once("value")).exists()) {
      msg.textContent = "That username is taken.";
      return;
    }
    await ref.set({ password, hostDefaults: Object.assign({}, DEFAULT_SETTINGS) });
    username = name;
    loggedIn = true;
    saveSession(name);
    msg.textContent = "";
    renderAll();
  } catch (err) {
    console.error(err);
    msg.textContent = "Could not create account.";
  }
}

async function login() {
  const name = sanitizeUsername(document.getElementById("authUser").value);
  const password = document.getElementById("authPass").value;
  const msg = document.getElementById("authMessage");
  if (!name || !password) {
    msg.textContent = "Enter a username and password.";
    return;
  }
  try {
    const snap = await dataBase.ref(`accounts/${name}`).once("value");
    if (!snap.exists() || snap.val().password !== password) {
      msg.textContent = snap.exists() ? "Wrong password." : "No account with that username.";
      return;
    }
    username = name;
    loggedIn = true;
    saveSession(name);
    msg.textContent = "";
    renderAll();
  } catch (err) {
    console.error(err);
    msg.textContent = "Could not log in.";
  }
}

function logout() {
  loggedIn = false;
  username = "";
  clearSession();
  resetSessionAuto();
  closeSettings();
  renderAll();
}

async function loadHostDefaults() {
  if (!username) return Object.assign({}, DEFAULT_SETTINGS);
  try {
    const snap = await dataBase.ref(`accounts/${username}/hostDefaults`).once("value");
    if (snap.exists()) return Object.assign({}, DEFAULT_SETTINGS, snap.val());
  } catch (e) {}
  return Object.assign({}, DEFAULT_SETTINGS);
}

async function saveHostDefaultsToAccount(settings) {
  if (!username) return;
  await dataBase.ref(`accounts/${username}/hostDefaults`).set({
    allowLargeGame: !!settings.allowLargeGame,
    spectatorsSeeCards: !!settings.spectatorsSeeCards,
    lockSpectatorsAfterStart: !!settings.lockSpectatorsAfterStart,
    deadCanSeeCards: settings.deadCanSeeCards !== false,
    crazyMode: !!settings.crazyMode,
    turnTimerSec: Number(settings.turnTimerSec) || 0,
    challengeTimerSec: Number(settings.challengeTimerSec) || 0
  });
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function gameSettings(game) {
  return Object.assign({}, DEFAULT_SETTINGS, game && game.settings ? game.settings : {});
}

/** Host option: block brand-new spectators once play is underway. */
function spectatorsLockedAfterStart(game) {
  return !!(
    game &&
    game.started &&
    game.phase !== "gameOver" &&
    gameSettings(game).lockSpectatorsAfterStart
  );
}

function effectiveMax(game) {
  return gameSettings(game).allowLargeGame ? HARD_MAX : 6;
}

function buildCourtDeck(doubled) {
  const copies = doubled ? 6 : 3;
  const deck = [];
  for (const role of ROLES) for (let i = 0; i < copies; i++) deck.push(role);
  return shuffle(deck);
}

function isCrazyMode(game) {
  return !!gameSettings(game).crazyMode;
}

function randomRole() {
  return ROLES[Math.floor(Math.random() * ROLES.length)];
}

function deckCountLabel(game) {
  if (isCrazyMode(game)) return "∞";
  return String(normalizeDeck(game.deck).length);
}

function livingNames(game) {
  const order = Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {});
  return order.filter((n) => game.players[n] && game.players[n].status === "alive");
}

function normalizeCards(cards) {
  if (!cards) return [];
  if (Array.isArray(cards)) return cards.map((c) => ({ role: c.role, revealed: !!c.revealed }));
  return Object.keys(cards)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => ({ role: cards[k].role, revealed: !!cards[k].revealed }));
}

function hiddenCards(player) {
  return normalizeCards(player.cards).filter((c) => !c.revealed);
}

function normalizeDeck(deck) {
  if (!deck) return [];
  if (Array.isArray(deck)) return deck.slice();
  return Object.keys(deck)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => deck[k]);
}

function normalizeLog(log) {
  if (!log) return [];
  if (Array.isArray(log)) return log.slice();
  return Object.keys(log)
    .sort((a, b) => Number(a) - Number(b))
    .map((k) => log[k]);
}

function normalizeChat(chat) {
  if (!chat) return [];
  if (Array.isArray(chat)) return chat.filter((m) => m && m.text);
  // Firebase push ids sort chronologically as strings
  return Object.keys(chat)
    .sort()
    .map((k) => chat[k])
    .filter((m) => m && m.text);
}

function pushLog(game, line, important) {
  const log = normalizeLog(game.log);
  const imp = typeof important === "boolean" ? important : isImportantLogLine(line);
  log.push({ text: String(line), important: imp });
  while (log.length > LOG_MAX) log.shift();
  game.log = log;
}

/** Heuristic for older string logs + default importance. */
function isImportantLogLine(line) {
  const s = String(line || "");
  // Keep: actions, challenges, blocks, influence, wins, leaves, auto-timeouts
  if (
    /\btakes\b|\bsteals\b|\bchallenges\b|\bblocks with\b|\bloses influence\b|\bwins\b|\beliminated\b|\bproves\b|\bbluffing\b|\bAction blocked\b|\bBlock stands\b|\bAssassination\b|\bexchanges\b|\bCoup\b|\bCoups\b|\bGame started\b|\bleft\b|\bauto Income\b|\bauto Coup\b/i.test(
      s
    )
  ) {
    return true;
  }
  return false;
}

function logLineText(entry) {
  if (entry == null) return "";
  if (typeof entry === "string") return entry;
  return entry.text || "";
}

function logLineImportant(entry) {
  if (entry == null) return false;
  if (typeof entry === "string") return isImportantLogLine(entry);
  if (typeof entry.important === "boolean") return entry.important;
  return isImportantLogLine(entry.text);
}

function hasHiddenRole(player, role) {
  return hiddenCards(player).some((c) => c.role === role);
}

function seatedAlive(game) {
  if (!game.players) return [];
  // Join order from seatOrder (Firebase Object.keys is alphabetical)
  const order = Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {});
  const fromOrder = order.filter((n) => game.players[n] && game.players[n].status === "alive");
  const extras = Object.keys(game.players).filter(
    (n) => game.players[n].status === "alive" && !fromOrder.includes(n)
  );
  return fromOrder.concat(extras);
}

function spectators(game) {
  if (!game.players) return [];
  return Object.keys(game.players).filter((n) => game.players[n].status === "spectating");
}

/** Non-spectator, non-exited players — only these can be host. */
function eligibleHostNames(game) {
  if (!game.players) return [];
  return Object.keys(game.players).filter((n) => {
    const p = game.players[n];
    return p && !p.exited && p.status !== "spectating";
  });
}

function isEligibleHost(game, name) {
  return !!name && eligibleHostNames(game).includes(name);
}

/** Keep host on a seated/playing member whenever possible. */
function ensureValidHost(game) {
  if (isEligibleHost(game, game.host)) return;
  const eligible = eligibleHostNames(game);
  if (eligible.length) {
    const prev = game.host;
    game.host = eligible[0];
    if (prev !== game.host) pushLog(game, `Host transferred to ${game.host}.`);
    return;
  }
  // Nobody seated — last resort so the room isn't ownerless
  const any = Object.keys(game.players || {}).filter((n) => game.players[n] && !game.players[n].exited);
  game.host = any[0] || null;
}

function hasActiveMembers(game) {
  return Object.keys(game.players || {}).some((n) => game.players[n] && !game.players[n].exited);
}

async function cleanupGameChat(gameKey) {
  try {
    await dataBase.ref(`gameChat/${gameKey}`).remove();
  } catch (e) {}
}

function nextLivingAfter(game, name) {
  const living = livingNames(game);
  if (!living.length) return null;
  const order = Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {});
  const start = order.indexOf(name);
  for (let i = 1; i <= order.length; i++) {
    const cand = order[(start + i) % order.length];
    if (living.includes(cand)) return cand;
  }
  return living[0];
}

function myMembershipKey() {
  if (!loggedIn) return null;
  for (const key of Object.keys(gamesData || {})) {
    const g = gamesData[key];
    if (!g?.players?.[username]) continue;
    // After mid-game leave we keep a corpse but treat you as out of the room
    if (g.players[username].exited) continue;
    return key;
  }
  return null;
}

function isBanned(game, name) {
  return !!(game.banned && game.banned[name]);
}

function leftMidBlocked(game, name) {
  return !!(game.leftMidGame && game.leftMidGame[name] && game.started && game.phase !== "gameOver");
}

function nowMs() {
  return Date.now() + serverTimeOffset;
}

function actionShortLabel(actionId) {
  const def = ACTIONS[actionId];
  if (!def) return actionId || "action";
  return String(def.label).replace(/\s*\([^)]*\)\s*/g, "").trim() || def.label;
}

function playerCoins(game, name) {
  return Math.max(0, Number(game.players?.[name]?.coins) || 0);
}

function stealTargets(game, actor) {
  return livingNames(game).filter((n) => n !== actor && playerCoins(game, n) > 0);
}

function setDeadline(game, kind) {
  const s = gameSettings(game);
  const sec =
    kind === "challenge"
      ? Number(s.challengeTimerSec) || 0
      : Number(s.turnTimerSec) || 0;
  if (sec <= 0 || game.phase === "gameOver" || game.phase === "lobby" || game.paused) {
    game.deadline = null;
    game.deadlineKind = null;
    game.pauseRemainingMs = null;
    return;
  }
  game.deadline = nowMs() + sec * 1000;
  game.deadlineKind = kind;
  game.pauseRemainingMs = null;
}

function normalizeGameArrays(game) {
  game.deck = normalizeDeck(game.deck);
  game.seatOrder = Array.isArray(game.seatOrder)
    ? game.seatOrder.slice()
    : Object.values(game.seatOrder || {});
  game.log = normalizeLog(game.log);
  // Chat lives at gameChat/{key} — drop embedded chat so turn writes can't wipe it
  if (game.chat != null) delete game.chat;
  if (!game.phaseData) game.phaseData = {};
  if (!game.settings) game.settings = Object.assign({}, DEFAULT_SETTINGS);
  if (!game.banned) game.banned = {};
  if (!game.pendingBans) game.pendingBans = {};
  if (!game.leftMidGame) game.leftMidGame = {};
  for (const name of Object.keys(game.players || {})) {
    game.players[name].cards = normalizeCards(game.players[name].cards);
  }
  ensureValidHost(game);
}

/** Move pending bans into real bans after game ends. Players stay until rematch so host can Unban. */
function applyPendingBans(game) {
  if (!game.pendingBans) return;
  if (!game.banned) game.banned = {};
  for (const name of Object.keys(game.pendingBans)) {
    game.banned[name] = true;
    pushLog(game, `${name}'s ban takes effect (removed when a new game starts — host can still Unban).`);
  }
  game.pendingBans = {};
  ensureValidHost(game);
}

function checkWinner(game) {
  const living = livingNames(game);
  if (living.length === 1) {
    game.phase = "gameOver";
    game.phaseData = { winner: living[0] };
    game.turn = living[0];
    game.deadline = null;
    pushLog(game, `${living[0]} wins!`);
    applyPendingBans(game);
    return true;
  }
  if (living.length === 0) {
    game.phase = "gameOver";
    game.phaseData = { winner: null };
    game.deadline = null;
    pushLog(game, "No survivors.");
    applyPendingBans(game);
    return true;
  }
  return false;
}

function revealAllAndEliminate(game, name, reason) {
  const p = game.players[name];
  if (!p) return;
  const cards = normalizeCards(p.cards);
  for (const c of cards) c.revealed = true;
  p.cards = cards;
  p.status = "eliminated";
  pushLog(game, reason || `${name} is eliminated.`);
}

function beginLoseInfluence(game, loser, afterLose) {
  const player = game.players[loser];
  if (!player || player.status !== "alive") {
    game.phaseData.afterLose = afterLose;
    return resumeAfterLose(game);
  }
  const hidden = hiddenCards(player);
  if (hidden.length === 0) {
    player.status = "eliminated";
    pushLog(game, `${loser} is eliminated.`);
    game.phaseData.afterLose = afterLose;
    if (checkWinner(game)) return;
    return resumeAfterLose(game);
  }
  if (hidden.length === 1) {
    const cards = normalizeCards(player.cards);
    const idx = cards.findIndex((c) => !c.revealed);
    cards[idx].revealed = true;
    player.cards = cards;
    pushLog(game, `${loser} loses influence: ${ROLE_LABEL[cards[idx].role]}.`);
    if (hiddenCards(player).length === 0) {
      player.status = "eliminated";
      pushLog(game, `${loser} is eliminated.`);
    }
    game.phaseData.afterLose = afterLose;
    if (checkWinner(game)) return;
    return resumeAfterLose(game);
  }
  game.phase = "loseInfluence";
  game.phaseData.pendingLosePlayer = loser;
  game.phaseData.afterLose = afterLose;
  // Coup / assassinate influence loss uses the challenge/block timer
  setDeadline(game, "challenge");
}

function finishPendingProveReplace(game) {
  const pr = game.phaseData && game.phaseData.proofReveal;
  if (!pr || !pr.player || !pr.role) {
    if (game.phaseData) game.phaseData.proofReveal = null;
    return;
  }
  replaceProvenCard(game, pr.player, pr.role);
  game.phaseData.proofReveal = null;
}

function resumeAfterLose(game) {
  if (game.phase === "gameOver") return;
  const after = game.phaseData.afterLose;
  game.phaseData.pendingLosePlayer = null;
  if (after === "nextTurn") return advanceTurn(game);
  if (after === "resolveAction") return resolveSuccessfulAction(game);
  if (after === "resolveActionAfterFailedBlock") {
    game.phaseData.blocked = false;
    return resolveSuccessfulAction(game);
  }
  if (after === "actionFailedNextTurn") return advanceTurn(game);
  if (after === "continueChallengeAction") {
    // Only shuffle the proven card if the game continues — game-ending
    // challenges keep the proven card in hand (no silent swap).
    finishPendingProveReplace(game);
    return afterActionChallengePasses(game);
  }
  if (after === "continueChallengeBlock") {
    finishPendingProveReplace(game);
    return onBlockStands(game);
  }
  advanceTurn(game);
}

function advanceTurn(game) {
  if (checkWinner(game)) return;
  const next = nextLivingAfter(game, game.turn);
  game.turn = next;
  game.phase = "action";
  game.phaseData = {};
  setDeadline(game, "turn");
  pushLog(game, `— ${next}'s turn —`);
}

function drawFromDeck(game, n) {
  if (isCrazyMode(game)) {
    const drawn = [];
    for (let i = 0; i < n; i++) drawn.push(randomRole());
    return drawn;
  }
  game.deck = normalizeDeck(game.deck);
  const drawn = [];
  for (let i = 0; i < n; i++) {
    if (!game.deck.length) break;
    drawn.push(game.deck.shift());
  }
  return drawn;
}

function returnToDeck(game, roles) {
  if (isCrazyMode(game)) return;
  game.deck = normalizeDeck(game.deck);
  for (const r of roles) game.deck.push(r);
  game.deck = shuffle(game.deck);
}

function replaceProvenCard(game, playerName, role) {
  const player = game.players[playerName];
  const cards = normalizeCards(player.cards);
  const idx = cards.findIndex((c) => !c.revealed && c.role === role);
  if (idx === -1) return;
  cards.splice(idx, 1);
  returnToDeck(game, [role]);
  const [neu] = drawFromDeck(game, 1);
  if (neu) cards.push({ role: neu, revealed: false });
  player.cards = cards;
  if (isCrazyMode(game)) {
    pushLog(game, `${playerName} discards ${ROLE_LABEL[role]} and draws a random card.`);
  } else {
    pushLog(game, `${playerName} shuffles ${ROLE_LABEL[role]} back and draws a new card.`);
  }
}

function removePlayerFromGame(game, name, reason) {
  if (!game.players?.[name]) return game;
  delete game.players[name];
  game.seatOrder = (Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {})).filter(
    (n) => n !== name && game.players[n]
  );
  if (game.host === name) ensureValidHost(game);
  if (!hasActiveMembers(game)) return null;
  pushLog(game, reason || `${name} left.`, true);
  return game;
}

function forceSpectateDownToSix(game) {
  let seated = seatedAlive(game);
  if (seated.length <= 6) return;
  const host = game.host;
  const others = shuffle(seated.filter((n) => n !== host));
  while (seatedAlive(game).length > 6 && others.length) {
    const victim = others.pop();
    if (!victim || victim === host) continue;
    game.players[victim].status = "spectating";
    game.seatOrder = (Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {})).filter(
      (n) => n !== victim
    );
    pushLog(game, `${victim} was moved to spectate (6-player limit).`);
  }
}

function censorChatText(text) {
  // Card names are allowed in chat — no censoring
  return String(text || "");
}

// -----------------------------------------------------------------------------
// Lobby / room
// -----------------------------------------------------------------------------
async function createGame() {
  if (!requireLogin()) return;
  if (myMembershipKey()) {
    alert("Leave your current game first.");
    return;
  }
  const name = document.getElementById("gameTitle").value.trim() || "Game";
  const defaults = await loadHostDefaults();
  const ref = await dataBase.ref("game").push({
    name,
    host: username,
    started: false,
    players: { [username]: { status: "alive", coins: 0, cards: [] } },
    turn: username,
    deck: [],
    seatOrder: [username],
    phase: "lobby",
    phaseData: {},
    settings: defaults,
    banned: {},
    leftMidGame: {},
    deadline: null,
    log: [`${username} created the game.`]
  });
  if (ref && ref.key) await dataBase.ref(`gameChat/${ref.key}`).set({});
}

async function deleteGame(gameKey) {
  if (!requireLogin()) return;
  const game = gamesData[gameKey];
  if (!game || game.host !== username) return;
  if (game.started) {
    alert("Cannot delete after the game has started. Transfer host instead.");
    return;
  }
  await dataBase.ref(`game/${gameKey}`).remove();
  await cleanupGameChat(gameKey);
}

async function leaveGameEntirely(gameKey) {
  if (!requireLogin()) return;
  if (!gameKey || !gamesData[gameKey]) {
    alert("No game to leave.");
    return;
  }

  try {
    const result = await dataBase.ref(`game/${gameKey}`).transaction((g) => {
      if (!g || !g.players || !g.players[username]) return;
      normalizeGameArrays(g);

      const status = g.players[username].status;
      const inProgress = !!g.started && g.phase !== "gameOver";

      // Alive mid-game: forfeit, flip cards, mark exited (cards stay on the table)
      if (inProgress && status === "alive") {
        revealAllAndEliminate(g, username, `${username} left and is out.`);
        if (!g.leftMidGame) g.leftMidGame = {};
        g.leftMidGame[username] = true;
        g.players[username].exited = true;
        ensureValidHost(g);
        if (g.turn === username) {
          if (!checkWinner(g)) advanceTurn(g);
        } else {
          checkWinner(g);
        }
        if (!hasActiveMembers(g)) return null;
        return g;
      }

      // Eliminated mid-game: keep corpse + revealed cards on the table
      if (inProgress && status === "eliminated") {
        g.players[username].exited = true;
        if (!g.leftMidGame) g.leftMidGame = {};
        g.leftMidGame[username] = true;
        ensureValidHost(g);
        pushLog(g, `${username} left the table.`, true);
        if (!hasActiveMembers(g)) return null;
        return g;
      }

      if (inProgress && status === "spectating") {
        return removePlayerFromGame(g, username, `${username} left the game.`);
      }

      // Game over: leave the room but keep your cards visible for everyone else
      if (g.started && g.phase === "gameOver") {
        g.players[username].exited = true;
        ensureValidHost(g);
        pushLog(g, `${username} left the table.`, true);
        if (!hasActiveMembers(g)) return null;
        return g;
      }

      // Waiting room: fully remove
      return removePlayerFromGame(g, username, `${username} left the game.`);
    });

    if (result && result.committed && result.snapshot && !result.snapshot.exists()) {
      await cleanupGameChat(gameKey);
    }

    if (!result || !result.committed) {
      // Hard fallback — write exited or delete player directly
      const snap = await dataBase.ref(`game/${gameKey}/players/${username}`).once("value");
      if (snap.exists()) {
        const g = gamesData[gameKey];
        const inProgress = g && g.started && g.phase !== "gameOver";
        const status = snap.val().status;
        const gameOver = g && g.started && g.phase === "gameOver";
        if ((inProgress && (status === "alive" || status === "eliminated")) || gameOver) {
          await dataBase.ref(`game/${gameKey}/players/${username}/exited`).set(true);
          if (inProgress) await dataBase.ref(`game/${gameKey}/leftMidGame/${username}`).set(true);
          await dataBase.ref(`game/${gameKey}`).transaction((game) => {
            if (!game?.players?.[username]) return;
            normalizeGameArrays(game);
            game.players[username].exited = true;
            ensureValidHost(game);
            if (!hasActiveMembers(game)) return null;
            return game;
          });
        } else {
          await dataBase.ref(`game/${gameKey}/players/${username}`).remove();
          const cleanup = await dataBase.ref(`game/${gameKey}`).transaction((game) => {
            if (!game) return null;
            normalizeGameArrays(game);
            if (game.players) delete game.players[username];
            game.seatOrder = (game.seatOrder || []).filter((n) => n !== username && game.players[n]);
            if (game.host === username) ensureValidHost(game);
            if (!hasActiveMembers(game)) return null;
            pushLog(game, `${username} left the game.`, true);
            return game;
          });
          if (cleanup && cleanup.committed && cleanup.snapshot && !cleanup.snapshot.exists()) {
            await cleanupGameChat(gameKey);
          }
        }
      }
    }
  } catch (err) {
    console.error("Leave failed:", err);
    if (!leaveOnCloseBusy) alert("Could not leave the game. Try again.");
  }
  if (presenceGameKey === gameKey) detachPresence();
  chatDraft = "";
  resetSessionAuto();
  leaveOnCloseBusy = false;
}

function isExited(game, name) {
  return !!(game.players && game.players[name] && game.players[name].exited);
}

async function joinGame(gameKey) {
  if (!requireLogin()) return;
  if (myMembershipKey() && myMembershipKey() !== gameKey) {
    alert("Leave your current game first.");
    return;
  }
  const game = gamesData[gameKey];
  if (!game || game.started) {
    alert(game?.started ? "Game already started." : "Missing game.");
    return;
  }
  if (isBanned(game, username)) {
    alert("You are banned from this game.");
    return;
  }

  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.started) return;
    if (isBanned(g, username)) return;
    normalizeGameArrays(g);
    const max = effectiveMax(g);

    if (g.players?.[username]) {
      if (g.leftMidGame?.[username]) return;
      if (g.players[username].status === "spectating") {
        if (seatedAlive(g).length >= max) return;
        g.players[username].status = "alive";
        if (!g.seatOrder.includes(username)) g.seatOrder.push(username);
        pushLog(g, `${username} re-seated.`);
        return g;
      }
      return;
    }

    if (seatedAlive(g).length >= max) return;
    if (!g.players) g.players = {};
    g.players[username] = { status: "alive", coins: 0, cards: [] };
    if (!g.seatOrder.includes(username)) g.seatOrder.push(username);
    pushLog(g, `${username} joined.`);
    return g;
  });
}

async function spectateGame(gameKey) {
  if (!requireLogin()) return;
  if (myMembershipKey() && myMembershipKey() !== gameKey) {
    alert("Leave your current game first.");
    return;
  }
  const game = gamesData[gameKey];
  if (!game) return;
  if (isBanned(game, username)) {
    alert("You are banned from this game.");
    return;
  }
  // New joiners only — exited mid-game players may still return as spectators
  if (spectatorsLockedAfterStart(game) && !game.players?.[username]) {
    alert("Host locked spectating after the game started.");
    return;
  }

  const result = await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g) return;
    if (isBanned(g, username)) return;
    normalizeGameArrays(g);

    // Left mid-game: come back watching — keep revealed cards on the table
    if (g.players?.[username]?.exited) {
      g.players[username].exited = false;
      const hadSeat = (g.seatOrder || []).includes(username);
      const hasCards = normalizeCards(g.players[username].cards).length > 0;
      if (g.started && (hadSeat || hasCards || g.leftMidGame?.[username])) {
        // Stay eliminated / seated so the corpse stays visible (same as leave)
        if (g.players[username].status === "spectating") {
          g.players[username].status = "eliminated";
        }
        pushLog(g, `${username} is spectating.`);
        return g;
      }
      g.players[username].status = "spectating";
      g.players[username].coins = 0;
      g.seatOrder = (g.seatOrder || []).filter((n) => n !== username);
      pushLog(g, `${username} is spectating.`);
      return g;
    }

    if (!g.players[username]) {
      if (spectatorsLockedAfterStart(g)) return;
      g.players[username] = { status: "spectating", coins: 0, cards: [] };
      pushLog(g, `${username} is spectating.`);
      return g;
    }

    // Mid-game forfeit to watch: flip cards and keep them on the table (like leave)
    if (g.started && g.players[username].status === "alive") {
      revealAllAndEliminate(g, username, `${username} is spectating and is out.`);
      if (!g.leftMidGame) g.leftMidGame = {};
      g.leftMidGame[username] = true;
      ensureValidHost(g);
      if (g.turn === username) {
        if (!checkWinner(g)) advanceTurn(g);
      } else {
        checkWinner(g);
      }
      return g;
    }

    const otherActive = eligibleHostNames(g).filter((n) => n !== username);
    // Last seated player (incl. host) cannot spectate — host must stay seated
    if (!g.started && otherActive.length === 0 && g.players[username].status === "alive") {
      return;
    }

    g.players[username].status = "spectating";
    if (!g.started) g.seatOrder = g.seatOrder.filter((n) => n !== username);
    if (g.host === username) ensureValidHost(g);
    pushLog(g, `${username} is spectating.`);
    return g;
  });
  if (result && !result.committed && gamesData[gameKey]?.host === username) {
    const others = eligibleHostNames(gamesData[gameKey]).filter((n) => n !== username);
    if (!others.length) {
      alert("Host can't spectate while no other seated players — transfer host or wait for someone to sit.");
    }
  }
}

async function randomizeSeatOrder(gameKey) {
  if (!requireLogin()) return;
  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.started || g.host !== username) return;
    normalizeGameArrays(g);
    const seated = seatedAlive(g);
    if (seated.length < 2) return;
    g.seatOrder = shuffle(seated);
    pushLog(g, "Seat order randomized.");
    return g;
  });
}

async function kickPlayer(gameKey, target) {
  if (!requireLogin()) return;
  const result = await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.host !== username || target === username) return;
    if (g.started) return; // no kick mid-game
    normalizeGameArrays(g);
    return removePlayerFromGame(g, target, `${target} was kicked.`);
  });
  if (result && result.committed && result.snapshot && !result.snapshot.exists()) {
    await cleanupGameChat(gameKey);
  }
}

async function banPlayer(gameKey, target) {
  if (!requireLogin()) return;
  const result = await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.host !== username || target === username) return;
    normalizeGameArrays(g);

    // Mid-game: queue ban — they finish, then ban applies
    if (g.started && g.phase !== "gameOver") {
      if (!g.pendingBans) g.pendingBans = {};
      g.pendingBans[target] = true;
      pushLog(g, `${target} will be banned when this game ends.`);
      return g;
    }

    if (!g.banned) g.banned = {};
    g.banned[target] = true;
    if (g.pendingBans) delete g.pendingBans[target];
    pushLog(g, `${target} was banned.`);

    // Game over: keep them at the table so host can Unban before rematch
    if (g.started && g.phase === "gameOver") return g;

    return removePlayerFromGame(g, target, `${target} was banned and removed.`);
  });
  if (result && result.committed && result.snapshot && !result.snapshot.exists()) {
    await cleanupGameChat(gameKey);
  }
}

async function unbanPlayer(gameKey, target) {
  if (!requireLogin()) return;
  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.host !== username) return;
    normalizeGameArrays(g);
    if (g.banned) delete g.banned[target];
    if (g.pendingBans) delete g.pendingBans[target];
    pushLog(g, `${target} was unbanned.`);
    return g;
  });
}

async function forceSpectate(gameKey, target) {
  if (!requireLogin()) return;
  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.host !== username || !g.players?.[target]) return;
    if (target === username) return;
    if (g.started) return; // no force-spectate mid-game
    normalizeGameArrays(g);
    g.players[target].status = "spectating";
    g.seatOrder = g.seatOrder.filter((n) => n !== target);
    pushLog(g, `${target} was forced to spectate.`);
    return g;
  });
}

async function transferHost(gameKey, newHost) {
  if (!requireLogin()) return;
  if (!newHost || newHost === username) {
    alert("Pick another seated player to transfer host to.");
    return;
  }
  const game = gamesData[gameKey];
  if (!game || game.host !== username) {
    alert("Only the host can transfer ownership.");
    return;
  }
  if (!isEligibleHost(game, newHost)) {
    alert("Host can only be transferred to a seated player (not a spectator).");
    return;
  }

  try {
    const result = await dataBase.ref(`game/${gameKey}`).transaction((g) => {
      if (!g || g.host !== username) return;
      normalizeGameArrays(g);
      if (!isEligibleHost(g, newHost)) return;
      g.host = newHost;
      pushLog(g, `Host transferred to ${newHost}.`);
      return g;
    });
    if (!result.committed) {
      alert("Could not transfer host (pick a seated player).");
    }
  } catch (err) {
    console.error(err);
    alert("Could not transfer host.");
  }
}

async function autoSaveHostSettings(gameKey, patch) {
  if (!requireLogin()) return;
  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || g.host !== username) return;
    normalizeGameArrays(g);
    const next = Object.assign({}, gameSettings(g), patch);
    g.settings = next;

    // Turning off large game with >6 seated → random spectate down to 6
    if (!next.allowLargeGame) forceSpectateDownToSix(g);

    return g;
  });
  const g = gamesData[gameKey];
  if (g) await saveHostDefaultsToAccount(Object.assign({}, gameSettings(g), patch));
}

async function startGame(gameKey) {
  if (!requireLogin()) return;
  const result = await dataBase.ref(`game/${gameKey}`).transaction((game) => {
    if (!game || game.started || game.host !== username) return;
    normalizeGameArrays(game);
    const max = effectiveMax(game);
    const seated = seatedAlive(game); // already join-order via seatOrder
    if (seated.length < MIN_PLAYERS || seated.length > max) return;

    const seatOrder = seated.slice();
    const crazy = isCrazyMode(game);
    // Double deck whenever 7+ players are seated (ignored in crazy mode)
    const useDouble = !crazy && seatOrder.length >= 7;
    let deck = crazy ? [] : buildCourtDeck(useDouble);

    for (const name of seatOrder) {
      const c1 = crazy ? randomRole() : deck.shift();
      const c2 = crazy ? randomRole() : deck.shift();
      game.players[name] = {
        status: "alive",
        coins: 2,
        cards: [
          { role: c1, revealed: false },
          { role: c2, revealed: false }
        ]
      };
    }
    for (const name of Object.keys(game.players)) {
      if (!seatOrder.includes(name)) {
        game.players[name] = { status: "spectating", coins: 0, cards: [] };
      }
    }

    game.deck = deck;
    game.seatOrder = seatOrder;
    game.started = true;
    game.turn = seatOrder[0];
    game.phase = "action";
    game.phaseData = {};
    game.leftMidGame = {};
    game.paused = false;
    game.pauseRemainingMs = null;
    game.log = [];
    setDeadline(game, "turn");
    const modeNote = crazy
      ? " in Crazy mode (infinite random cards)"
      : useDouble
        ? " with a double deck"
        : "";
    pushLog(game, `Game started${modeNote}. ${seatOrder[0]} goes first.`);
    return game;
  });
  if (!result.committed) alert("Could not start (need 2–max seated players).");
  else resetSessionAuto();
}

async function hostNewGame(gameKey) {
  if (!requireLogin()) return;
  await dataBase.ref(`game/${gameKey}`).transaction((game) => {
    if (!game || game.host !== username) return;
    if (game.phase !== "gameOver") return;
    normalizeGameArrays(game);

    applyPendingBans(game);

    const prevOrder = Array.isArray(game.seatOrder)
      ? game.seatOrder.slice()
      : Object.values(game.seatOrder || []);

    // Rematch seats only people who were playing — not spectators.
    // Mid-game "Spectate" keeps status eliminated + leftMidGame (no exited);
    // pure spectators already have status "spectating".
    const keep = [];
    for (const name of prevOrder) {
      const p = game.players?.[name];
      if (!p) continue;
      if (game.banned && game.banned[name]) continue;
      if (p.status === "spectating") continue;
      if (game.leftMidGame?.[name] && !p.exited) continue;
      keep.push(name);
    }

    game.leftMidGame = {};
    for (const name of Object.keys(game.players || {})) {
      if (game.banned && game.banned[name]) {
        delete game.players[name];
        continue;
      }
      if (keep.includes(name)) {
        game.players[name] = { status: "alive", coins: 0, cards: [] };
      } else {
        game.players[name] = { status: "spectating", coins: 0, cards: [] };
      }
    }

    game.seatOrder = shuffle(
      keep.filter((n) => game.players[n] && !(game.banned && game.banned[n]))
    );
    if (!gameSettings(game).allowLargeGame) forceSpectateDownToSix(game);

    game.started = false;
    game.phase = "lobby";
    game.phaseData = {};
    game.deck = [];
    game.deadline = null;
    game.deadlineKind = null;
    game.paused = false;
    game.pauseRemainingMs = null;
    game.turn = game.seatOrder[0] || game.host;
    game.log = [];
    pushLog(game, "New game lobby opened (seats randomized, log cleared).");
    return game;
  });
  resetSessionAuto();
}

async function sendChat(gameKey, text) {
  if (!requireLogin()) return;
  const clean = censorChatText(text).trim();
  if (!clean) return;
  const game = gamesData[gameKey];
  if (!game?.players?.[username] || game.players[username].exited) {
    alert("You are not in this game.");
    return;
  }
  try {
    // Separate path so game turn transactions cannot overwrite chat
    const chatRef = dataBase.ref(`gameChat/${gameKey}`);
    await chatRef.push({
      from: username,
      text: clean,
      at: Date.now()
    });
    // Trim oldest if over cap
    const snap = await chatRef.once("value");
    const raw = snap.val();
    if (raw && typeof raw === "object") {
      const keys = Object.keys(raw).sort();
      if (keys.length > CHAT_MAX) {
        const updates = {};
        for (const k of keys.slice(0, keys.length - CHAT_MAX)) updates[k] = null;
        await chatRef.update(updates);
      }
    }
    chatDraft = "";
    const input = document.getElementById("chatInput");
    if (input) input.value = "";
  } catch (err) {
    console.error(err);
    alert("Could not send chat.");
  }
}

// -----------------------------------------------------------------------------
// Engine
// -----------------------------------------------------------------------------
async function updateGame(gameKey, mutator, opts = {}) {
  const result = await dataBase.ref(`game/${gameKey}`).transaction((game) => {
    if (!game || !game.started) return;
    normalizeGameArrays(game);
    if (game.paused && !opts.allowWhenPaused) return;
    if (mutator(game) === false) return;
    return game;
  });
  return result.committed;
}

async function togglePauseGame(gameKey) {
  if (!requireLogin()) return;
  await updateGame(
    gameKey,
    (game) => {
      if (game.host !== username) return false;
      if (game.phase === "gameOver") return false;
      if (game.paused) {
        const remaining = Number(game.pauseRemainingMs) || 0;
        game.paused = false;
        game.pauseRemainingMs = null;
        if (remaining > 0 && game.deadlineKind) {
          game.deadline = nowMs() + remaining;
        } else if (game.deadlineKind) {
          setDeadline(game, game.deadlineKind);
        } else {
          game.deadline = null;
        }
        pushLog(game, "Host resumed the game.");
      } else {
        if (game.deadline) {
          game.pauseRemainingMs = Math.max(0, game.deadline - nowMs());
        } else {
          game.pauseRemainingMs = null;
        }
        game.deadline = null;
        game.paused = true;
        pushLog(game, "Host paused the game.");
      }
      return true;
    },
    { allowWhenPaused: true }
  );
}

function initResponseMap(names) {
  // Firebase drops nulls — use "pending" as unanswered
  const map = {};
  for (const n of names) map[n] = "pending";
  return map;
}

function allPassed(responses) {
  const vals = Object.values(responses || {});
  return vals.length > 0 && vals.every((v) => v === "pass");
}

function pendingResponders(responses) {
  return Object.keys(responses || {}).filter((n) => responses[n] === "pending");
}

function hasAnswered(responses, name) {
  return !responses || !(name in responses) || responses[name] !== "pending";
}

async function declareAction(gameKey, actionId, target) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "action" || game.turn !== username) return false;
    const me = game.players[username];
    if (!me || me.status !== "alive") return false;
    const def = ACTIONS[actionId];
    if (!def) return false;
    if (me.coins >= 10 && actionId !== "coup") return false;
    if (actionId === "coup" && me.coins < 7) return false;
    if (actionId === "assassinate" && me.coins < 3) return false;
    if (def.needsTarget) {
      if (!target || !game.players[target] || game.players[target].status !== "alive" || target === username) {
        return false;
      }
    }
    if (actionId === "steal") {
      // Only players with at least 1 coin are valid steal targets
      if (!stealTargets(game, username).includes(target)) return false;
    }
    if (def.coins > 0) me.coins -= def.coins;

    game.phaseData = {
      action: actionId,
      actor: username,
      target: def.needsTarget ? target : null,
      claimedRole: def.claim,
      blocker: null,
      blockRole: null,
      blocked: false,
      responses: {}
    };

    // Bluffing allowed: claims never require owning the card up front
    if (def.claim) {
      const names = livingNames(game).filter((n) => n !== username);
      if (!names.length) afterActionChallengePasses(game);
      else {
        game.phase = "challengeAction";
        game.phaseData.responses = initResponseMap(names);
        setDeadline(game, "challenge");
      }
    } else if (actionId === "foreignAid") {
      enterBlockPhase(game);
    } else if (actionId === "coup") {
      pushLog(game, `${username} Coups ${target}.`, true);
      beginLoseInfluence(game, target, "nextTurn");
    } else if (actionId === "income") {
      me.coins += 1;
      pushLog(game, `${username} takes Income (+1).`, true);
      advanceTurn(game);
    }
    return true;
  });
  pendingTargetAction = null;
}

function enterBlockPhase(game) {
  const pd = game.phaseData;
  let names = [];
  if (pd.action === "foreignAid") names = livingNames(game).filter((n) => n !== pd.actor);
  else if (pd.action === "assassinate" || pd.action === "steal") {
    if (game.players[pd.target]?.status === "alive") names = [pd.target];
  } else {
    resolveSuccessfulAction(game);
    return;
  }
  if (!names.length) {
    resolveSuccessfulAction(game);
    return;
  }
  game.phase = "block";
  pd.responses = initResponseMap(names);
  setDeadline(game, "challenge"); // block uses challenge timer per 3B
}

function afterActionChallengePasses(game) {
  const pd = game.phaseData;
  const action = pd.action;
  // Wrong Assassin challenge by the target: they already paid; no Contessa block.
  if (action === "assassinate" && pd.challenger && pd.challenger === pd.target) {
    resolveSuccessfulAction(game);
    return;
  }
  if (action === "assassinate" || action === "steal" || action === "foreignAid") enterBlockPhase(game);
  else resolveSuccessfulAction(game);
}

function resolveSuccessfulAction(game) {
  if (game.phase === "gameOver") return;
  const pd = game.phaseData;
  if (pd.blocked) {
    pushLog(game, "Action blocked.", true);
    advanceTurn(game);
    return;
  }
  const actor = game.players[pd.actor];
  if (!actor || actor.status !== "alive") {
    advanceTurn(game);
    return;
  }
  switch (pd.action) {
    case "tax":
      actor.coins += 3;
      pushLog(game, `${pd.actor} takes Tax (+3).`, true);
      advanceTurn(game);
      break;
    case "foreignAid":
      actor.coins += 2;
      pushLog(game, `${pd.actor} takes Foreign Aid (+2).`, true);
      advanceTurn(game);
      break;
    case "steal": {
      const target = game.players[pd.target];
      if (!target || target.status !== "alive") {
        advanceTurn(game);
        break;
      }
      const take = Math.min(2, target.coins || 0);
      target.coins -= take;
      actor.coins += take;
      pushLog(game, `${pd.actor} steals ${take} from ${pd.target}.`, true);
      advanceTurn(game);
      break;
    }
    case "assassinate":
      if (!game.players[pd.target] || game.players[pd.target].status !== "alive") {
        advanceTurn(game);
        break;
      }
      pushLog(game, `Assassination hits ${pd.target}.`, true);
      beginLoseInfluence(game, pd.target, "nextTurn");
      break;
    case "exchange":
      startExchange(game);
      break;
    default:
      advanceTurn(game);
  }
}

function startExchange(game) {
  const pd = game.phaseData;
  const actor = game.players[pd.actor];
  const drawn = drawFromDeck(game, 2);
  const hand = hiddenCards(actor).map((c) => c.role);
  pd.exchangePool = hand.concat(drawn);
  pd.exchangeKeepCount = hand.length;
  game.phase = "exchange";
  setDeadline(game, "turn");
  pushLog(game, `${pd.actor} exchanges with the Court.`);
}

function onBlockStands(game) {
  game.phaseData.blocked = true;
  pushLog(game, "Block stands.", true);
  advanceTurn(game);
}

async function respondChallengeAction(gameKey, challenge) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "challengeAction") return false;
    const pd = game.phaseData;
    if (hasAnswered(pd.responses, username)) return false;

    if (!challenge) {
      pd.responses[username] = "pass";
      pushLog(game, `${username} passes (challenge).`, false);
      if (allPassed(pd.responses)) afterActionChallengePasses(game);
      return true;
    }

    // First challenge wins the race
    for (const n of Object.keys(pd.responses)) {
      if (pd.responses[n] === "challenge") return false;
    }
    pd.responses[username] = "challenge";
    pd.challenger = username;
    const actor = pd.actor;
    const role = pd.claimedRole;
    const actLabel = actionShortLabel(pd.action);
    pushLog(game, `${username} challenges ${actor}'s ${actLabel}!`, true);
    if (hasHiddenRole(game.players[actor], role)) {
      pushLog(game, `${actor} proves ${ROLE_LABEL[role]} (had ${actLabel}).`, true);
      // Defer shuffle until after the challenger loses — if that ends the
      // game, keep the proven card (no silent swap on the winner).
      pd.proofReveal = { player: actor, role };
      beginLoseInfluence(game, username, "continueChallengeAction");
    } else {
      pushLog(game, `${actor} was bluffing ${actLabel}!`, true);
      beginLoseInfluence(game, actor, "actionFailedNextTurn");
    }
    return true;
  });
}

async function respondBlock(gameKey, doBlock, blockRole) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "block") return false;
    const pd = game.phaseData;
    if (hasAnswered(pd.responses, username)) return false;

    if (!doBlock) {
      pd.responses[username] = "pass";
      pushLog(game, `${username} does not block.`, false);
      if (allPassed(pd.responses)) resolveSuccessfulAction(game);
      return true;
    }

    let allowed = [];
    if (pd.action === "foreignAid") allowed = ["duke"];
    if (pd.action === "assassinate") allowed = ["contessa"];
    if (pd.action === "steal") allowed = ["captain", "ambassador"];
    if (!allowed.includes(blockRole)) return false;

    // Someone already blocked?
    if (pd.blocker) return false;

    pd.responses[username] = "block:" + blockRole;
    pd.blocker = username;
    pd.blockRole = blockRole;
    pushLog(game, `${username} blocks with ${ROLE_LABEL[blockRole]}.`, true);

    const names = livingNames(game).filter((n) => n !== username);
    if (!names.length) onBlockStands(game);
    else {
      game.phase = "challengeBlock";
      pd.responses = initResponseMap(names);
      setDeadline(game, "challenge");
    }
    return true;
  });
}

async function respondChallengeBlock(gameKey, challenge) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "challengeBlock") return false;
    const pd = game.phaseData;
    if (hasAnswered(pd.responses, username)) return false;

    if (!challenge) {
      pd.responses[username] = "pass";
      pushLog(game, `${username} passes (block challenge).`, false);
      if (allPassed(pd.responses)) onBlockStands(game);
      return true;
    }

    for (const n of Object.keys(pd.responses)) {
      if (pd.responses[n] === "challenge") return false;
    }
    pd.responses[username] = "challenge";
    const blocker = pd.blocker;
    const role = pd.blockRole;
    const actLabel = actionShortLabel(pd.action);
    const roleLabel = ROLE_LABEL[role] || role;
    pushLog(game, `${username} challenges ${blocker}'s ${roleLabel} block of ${actLabel}!`, true);
    if (hasHiddenRole(game.players[blocker], role)) {
      pushLog(game, `${blocker} proves ${ROLE_LABEL[role]} (block stands).`, true);
      pd.proofReveal = { player: blocker, role };
      beginLoseInfluence(game, username, "continueChallengeBlock");
    } else {
      pushLog(game, `${blocker} was bluffing the block!`, true);
      beginLoseInfluence(game, blocker, "resolveActionAfterFailedBlock");
    }
    return true;
  });
}

async function chooseLoseCard(gameKey, cardIndex) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "loseInfluence") return false;
    if (game.phaseData.pendingLosePlayer !== username) return false;
    const player = game.players[username];
    const cards = normalizeCards(player.cards);
    if (!cards[cardIndex] || cards[cardIndex].revealed) return false;
    cards[cardIndex].revealed = true;
    player.cards = cards;
    pushLog(game, `${username} loses influence: ${ROLE_LABEL[cards[cardIndex].role]}.`);
    if (hiddenCards(player).length === 0) {
      player.status = "eliminated";
      pushLog(game, `${username} is eliminated.`);
    }
    if (checkWinner(game)) return true;
    resumeAfterLose(game);
    return true;
  });
}

async function confirmExchange(gameKey, keepIndexes) {
  if (!requireLogin()) return;
  await updateGame(gameKey, (game) => {
    if (game.phase !== "exchange" || game.phaseData.actor !== username) return false;
    const pd = game.phaseData;
    const pool = pd.exchangePool || [];
    const keepCount = pd.exchangeKeepCount || 0;
    if (!Array.isArray(keepIndexes) || keepIndexes.length !== keepCount) return false;
    const uniq = new Set(keepIndexes);
    if (uniq.size !== keepCount) return false;
    const keepRoles = keepIndexes.map((i) => pool[i]);
    const returnRoles = pool.filter((_, i) => !uniq.has(i));
    const player = game.players[username];
    const cards = normalizeCards(player.cards);
    const newCards = cards.filter((c) => c.revealed);
    for (const role of keepRoles) newCards.push({ role, revealed: false });
    player.cards = newCards;
    returnToDeck(game, returnRoles);
    pd.exchangePool = null;
    pushLog(game, `${username} finishes the exchange.`);
    advanceTurn(game);
    return true;
  });
}

// -----------------------------------------------------------------------------
// Timers
// -----------------------------------------------------------------------------
function applyTimeout(game) {
  const phase = game.phase;
  const pd = game.phaseData || {};

  if (phase === "action") {
    const actor = game.turn;
    const me = game.players[actor];
    if (!me || me.status !== "alive") return false;
    pushLog(game, `${actor} timed out.`);
    if (me.coins >= 10) {
      const living = livingNames(game).filter((n) => n !== actor);
      if (!living.length) return false;
      me.coins -= 7;
      game.phaseData = {
        action: "coup",
        actor,
        target: living[0],
        claimedRole: null,
        blocked: false,
        responses: {}
      };
      pushLog(game, `${actor} auto Coup on ${living[0]}.`, true);
      beginLoseInfluence(game, living[0], "nextTurn");
    } else {
      me.coins += 1;
      pushLog(game, `${actor} auto Income (+1).`, true);
      advanceTurn(game);
    }
    return true;
  }

  if (phase === "challengeAction" || phase === "challengeBlock" || phase === "block") {
    const pending = pendingResponders(pd.responses);
    for (const n of pending) {
      pd.responses[n] = "pass";
      pushLog(game, `${n} timed out — pass.`);
    }
    if (phase === "challengeAction" && allPassed(pd.responses)) afterActionChallengePasses(game);
    if (phase === "challengeBlock" && allPassed(pd.responses)) onBlockStands(game);
    if (phase === "block" && allPassed(pd.responses)) resolveSuccessfulAction(game);
    return true;
  }

  if (phase === "loseInfluence") {
    const loser = pd.pendingLosePlayer;
    const player = game.players[loser];
    if (!player) return false;
    const cards = normalizeCards(player.cards);
    const idx = cards.findIndex((c) => !c.revealed);
    if (idx === -1) return false;
    cards[idx].revealed = true;
    player.cards = cards;
    pushLog(game, `${loser} timed out — loses ${ROLE_LABEL[cards[idx].role]}.`);
    if (hiddenCards(player).length === 0) {
      player.status = "eliminated";
      pushLog(game, `${loser} is eliminated.`);
    }
    if (checkWinner(game)) return true;
    resumeAfterLose(game);
    return true;
  }

  if (phase === "exchange") {
    const actor = pd.actor;
    const pool = pd.exchangePool || [];
    const keepCount = pd.exchangeKeepCount || 0;
    const keepIndexes = [];
    for (let i = 0; i < keepCount && i < pool.length; i++) keepIndexes.push(i);
    const keepRoles = keepIndexes.map((i) => pool[i]);
    const returnRoles = pool.filter((_, i) => !keepIndexes.includes(i));
    const player = game.players[actor];
    const cards = normalizeCards(player.cards);
    const newCards = cards.filter((c) => c.revealed);
    for (const role of keepRoles) newCards.push({ role, revealed: false });
    player.cards = newCards;
    returnToDeck(game, returnRoles);
    pd.exchangePool = null;
    pushLog(game, `${actor} timed out on exchange.`);
    advanceTurn(game);
    return true;
  }
  return false;
}

async function handleTimeout(gameKey) {
  await updateGame(gameKey, (game) => {
    if (game.paused) return false;
    if (!game.deadline || nowMs() < game.deadline) return false;
    return applyTimeout(game);
  });
}

function tickTimers() {
  const key = myMembershipKey();
  if (!key) return;
  const game = gamesData[key];
  if (!game?.started) return;
  maybeForceLeaveDisconnected(key, game);
  const el = document.getElementById("turnTimerDisplay");
  if (game.paused) {
    if (el) {
      const left = Math.max(0, Math.ceil((Number(game.pauseRemainingMs) || 0) / 1000));
      el.textContent = left ? `Paused · ${left}s left when resumed` : "Paused";
      el.classList.add("warn");
    }
    return;
  }
  if (!game.deadline) {
    if (el) {
      el.textContent = "";
      el.classList.remove("warn");
    }
    maybeAutoPass(key, game);
    return;
  }
  const left = Math.max(0, Math.ceil((game.deadline - nowMs()) / 1000));
  if (el) {
    const label = game.deadlineKind === "challenge" ? "Challenge/block timer" : "Turn timer";
    el.textContent = `${label}: ${left}s`;
    el.classList.toggle("warn", left > 0 && left <= 10);
  }
  if (nowMs() >= game.deadline) handleTimeout(key);
  maybeAutoPass(key, game);
}

function maybeAutoPass(key, game) {
  if (autoPassBusy || !game?.started || game.paused) return;
  const me = game.players[username];
  if (!me || me.status !== "alive") return;
  const pd = game.phaseData || {};

  if (game.phase === "challengeAction" && pd.responses?.[username] === "pending") {
    const role = pd.claimedRole;
    const actor = pd.actor;
    if (sessionAuto.noChallenge[actor] && sessionAuto.noChallenge[actor][role]) {
      autoPassBusy = true;
      respondChallengeAction(key, false).finally(() => {
        autoPassBusy = false;
      });
    }
  }

  if (game.phase === "block" && pd.responses?.[username] === "pending") {
    if (pd.action === "foreignAid" && sessionAuto.noBlock.foreignAid) {
      autoPassBusy = true;
      respondBlock(key, false, null).finally(() => {
        autoPassBusy = false;
      });
    } else if (pd.action === "steal" && sessionAuto.noBlock.steal) {
      autoPassBusy = true;
      respondBlock(key, false, null).finally(() => {
        autoPassBusy = false;
      });
    } else if (pd.action === "assassinate" && sessionAuto.noBlock.assassinate) {
      autoPassBusy = true;
      respondBlock(key, false, null).finally(() => {
        autoPassBusy = false;
      });
    }
  }

  if (game.phase === "challengeBlock" && pd.responses?.[username] === "pending") {
    const role = pd.blockRole;
    const blocker = pd.blocker;
    if (sessionAuto.noChallenge[blocker] && sessionAuto.noChallenge[blocker][role]) {
      autoPassBusy = true;
      respondChallengeBlock(key, false).finally(() => {
        autoPassBusy = false;
      });
    }
  }
}

// -----------------------------------------------------------------------------
// UI
// -----------------------------------------------------------------------------
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cardVisual(role, showFace, isRevealed) {
  const label = ROLE_LABEL[role] || role;
  if (!showFace) return `<div class="card-hidden" title="Hidden">?</div>`;
  const fadeClass = isRevealed ? " revealed" : "";
  if (userPrefs.showCardArt && ROLE_IMAGE[role]) {
    return `<img class="card-art${fadeClass}" src="${ROLE_IMAGE[role]}" alt="${escapeHtml(label)}" title="${escapeHtml(label)}">`;
  }
  return `<div class="card-slot${fadeClass}">${escapeHtml(label)}</div>`;
}

function canPeekOthers(game) {
  const me = game.players[username];
  if (!me) return false;
  const s = gameSettings(game);
  if (me.status === "spectating") return !!s.spectatorsSeeCards;
  if (me.status === "eliminated") return s.deadCanSeeCards !== false;
  return false;
}

function showHiddenFace(game, ownerName) {
  if (ownerName === username) {
    const pd = game.phaseData || {};
    // Always show while you must pick a card to lose / exchange
    if (game.phase === "loseInfluence" && pd.pendingLosePlayer === username) return true;
    if (game.phase === "exchange" && pd.actor === username) return true;
    return !hideOwnLiveCards;
  }
  if (game.phase === "gameOver") return true;
  if (canPeekOthers(game) && peekOthers) return true;
  return false;
}

function phaseStatusText(game) {
  const pd = game.phaseData || {};
  if (game.paused) return "Game paused by host";
  if (game.phase === "action") return `${game.turn}'s turn — choosing an action`;
  if (game.phase === "challengeAction") {
    return `${pd.actor} claims ${actionShortLabel(pd.action)} — challenge or pass`;
  }
  if (game.phase === "block") {
    return `Block ${actionShortLabel(pd.action)} by ${pd.actor}?`;
  }
  if (game.phase === "challengeBlock") {
    const role = pd.blockRole ? ROLE_LABEL[pd.blockRole] || pd.blockRole : "a card";
    return `${pd.blocker} blocks with ${role} — challenge the block?`;
  }
  if (game.phase === "loseInfluence") {
    return `${pd.pendingLosePlayer} must lose an influence`;
  }
  if (game.phase === "exchange") {
    const n = (pd.exchangePool || []).length;
    return `${pd.actor} exchanging with the Court (${n} cards → keep ${pd.exchangeKeepCount || 2})`;
  }
  if (game.phase === "gameOver") return `${pd.winner || "Nobody"} wins`;
  return game.phase || "";
}

function detachPresence() {
  if (presenceRef) {
    try {
      presenceRef.onDisconnect().cancel();
    } catch (e) {}
    try {
      presenceRef.remove();
    } catch (e) {}
  }
  presenceRef = null;
  presenceGameKey = null;
}

function attachPresence(gameKey) {
  if (!dataBase || !username || !gameKey) return;
  if (presenceGameKey === gameKey && presenceRef) return;
  detachPresence();
  presenceGameKey = gameKey;
  presenceRef = dataBase.ref(`presence/${gameKey}/${username}`);
  presenceRef.set(true);
  presenceRef.onDisconnect().remove();
}

async function forceLeaveDisconnectedPlayer(gameKey, target) {
  if (!target || target === username) return;
  await dataBase.ref(`game/${gameKey}`).transaction((g) => {
    if (!g || !g.started || g.phase === "gameOver") return;
    if (!g.players?.[target] || g.players[target].exited) return;
    normalizeGameArrays(g);
    const status = g.players[target].status;
    if (status === "alive") {
      revealAllAndEliminate(g, target, `${target} disconnected and is out.`);
      if (!g.leftMidGame) g.leftMidGame = {};
      g.leftMidGame[target] = true;
      g.players[target].exited = true;
      ensureValidHost(g);
      if (g.turn === target) {
        if (!checkWinner(g)) advanceTurn(g);
      } else {
        checkWinner(g);
      }
      if (!hasActiveMembers(g)) return null;
      return g;
    }
    if (status === "eliminated") {
      g.players[target].exited = true;
      if (!g.leftMidGame) g.leftMidGame = {};
      g.leftMidGame[target] = true;
      ensureValidHost(g);
      pushLog(g, `${target} disconnected.`, true);
      if (!hasActiveMembers(g)) return null;
      return g;
    }
    if (status === "spectating") {
      return removePlayerFromGame(g, target, `${target} disconnected.`);
    }
    return;
  });
}

function maybeForceLeaveDisconnected(gameKey, game) {
  if (!game?.started || game.phase === "gameOver") return;
  const present = presenceData[gameKey] || {};
  if (!seenPresent[gameKey]) seenPresent[gameKey] = {};
  for (const name of Object.keys(present)) {
    if (present[name]) {
      seenPresent[gameKey][name] = true;
      const tid = `${gameKey}:${name}`;
      if (disconnectTimers[tid]) {
        clearTimeout(disconnectTimers[tid]);
        delete disconnectTimers[tid];
      }
    }
  }
  for (const name of Object.keys(game.players || {})) {
    const p = game.players[name];
    if (!p || p.exited) continue;
    if (!seenPresent[gameKey][name]) continue;
    if (present[name]) continue;
    const tid = `${gameKey}:${name}`;
    if (disconnectTimers[tid]) continue;
    // Grace period so a refresh can re-attach presence without a false leave
    disconnectTimers[tid] = setTimeout(() => {
      delete disconnectTimers[tid];
      const stillGone = !(presenceData[gameKey] || {})[name];
      const g = gamesData[gameKey];
      if (!stillGone || !g?.players?.[name] || g.players[name].exited) return;
      seenPresent[gameKey][name] = false;
      forceLeaveDisconnectedPlayer(gameKey, name);
    }, 4000);
  }
}

function leaveGameOnClose(ev) {
  if (ev && ev.type === "pagehide" && ev.persisted) return;
  if (leaveOnCloseBusy || !loggedIn) return;
  const key = myMembershipKey();
  if (!key) {
    detachPresence();
    return;
  }
  leaveOnCloseBusy = true;
  try {
    detachPresence();
    // Best-effort; Firebase may still complete the write on unload
    leaveGameEntirely(key);
  } catch (e) {}
}

function updateChatPanel(key, { keepFocus = false } = {}) {
  const panel = document.getElementById("chatPanel");
  const input = document.getElementById("chatInput");
  const box = document.getElementById("chatMessages");
  if (!panel) return;

  if (!key) {
    panel.classList.add("hidden");
    panel.removeAttribute("data-game-key");
    return;
  }

  panel.classList.remove("hidden");
  panel.setAttribute("data-game-key", key);

  const chat = normalizeChat(chatData[key]);
  const html = chat
    .map((m) => `<div><strong>${escapeHtml(m.from || "?")}:</strong> ${escapeHtml(m.text)}</div>`)
    .join("");
  if (box && box.innerHTML !== html) {
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = html;
    if (nearBottom) box.scrollTop = box.scrollHeight;
  }

  if (input && document.activeElement !== input) {
    input.value = chatDraft;
  }
  if (keepFocus && input) {
    input.focus();
    try {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    } catch (e) {}
  }
}

function updateShellVisibility(inRoom, started) {
  const auth = document.getElementById("authPanel");
  const lobby = document.getElementById("lobbyPanel");
  const waiting = document.getElementById("waitingPanel");
  const table = document.getElementById("tablePanel");
  const chat = document.getElementById("chatPanel");
  const topUser = document.getElementById("topUser");

  if (loggedIn) {
    topUser.classList.remove("hidden");
    topUser.textContent = username;
    auth.classList.add("hidden");
  } else {
    topUser.classList.add("hidden");
    auth.classList.remove("hidden");
  }

  if (inRoom) {
    lobby.classList.add("hidden");
    if (chat) {
      chat.classList.remove("hidden");
      chat.classList.toggle("in-game", !!started);
    }
    if (started) {
      waiting.classList.add("hidden");
      table.classList.remove("hidden");
    } else {
      waiting.classList.remove("hidden");
      table.classList.add("hidden");
    }
  } else {
    waiting.classList.add("hidden");
    table.classList.add("hidden");
    if (chat) {
      chat.classList.add("hidden");
      chat.classList.remove("in-game");
    }
    if (loggedIn) lobby.classList.remove("hidden");
    else lobby.classList.add("hidden");
  }
}

function renderAll(opts = {}) {
  applyTheme();
  const key = myMembershipKey();
  if (key !== lastRoomKey) {
    if (lastRoomKey) resetSessionAuto();
    lastRoomKey = key;
    resetUiMem(key);
    chatDraft = "";
    const input = document.getElementById("chatInput");
    if (input) input.value = "";
  }
  const game = key ? gamesData[key] : null;
  updateShellVisibility(!!game, !!(game && game.started));

  if (!game) {
    detachPresence();
    if (loggedIn) renderLobby();
    document.getElementById("waitingRoom").innerHTML = "";
    document.getElementById("table").innerHTML = "";
    updateChatPanel(null);
    return;
  }
  attachPresence(key);
  if (!game.started) renderWaitingRoom(key, game);
  else renderTable(key, game);
  updateChatPanel(key, { keepFocus: !!opts.keepChatFocus });
}

function renderLobby() {
  const list = document.getElementById("gameList");
  list.innerHTML = "";
  const keys = Object.keys(gamesData || {});
  if (!keys.length) {
    list.innerHTML = "<p class='msg'>No games yet.</p>";
    return;
  }
  for (const key of keys) {
    const game = gamesData[key];
    if (!game) continue;
    const s = gameSettings(game);
    const seated = seatedAlive(game);
    const max = effectiveMax(game);
    const full = !game.started && seated.length >= max;
    const banned = isBanned(game, username);
    const inNames = game.started
      ? (Array.isArray(game.seatOrder) ? game.seatOrder : []).filter(
          (n) => game.players[n] && game.players[n].status !== "spectating"
        )
      : seated;
    const specNames = spectators(game).filter((n) => game.players[n] && !game.players[n].exited);

    const canSpectate =
      !spectatorsLockedAfterStart(game) || !!game.players?.[username];
    let actions = "";
    if (!banned) {
      if (!game.started && !full) actions += `<button type="button" data-act="join">Join</button>`;
      if (!game.started && full) actions += `<span class="msg">Full</span>`;
      if (canSpectate) actions += `<button type="button" data-act="spectate">Spectate</button>`;
      else if (game.started) actions += `<span class="msg">Spectating locked</span>`;
    } else {
      actions = `<span class="msg">Banned</span>`;
    }

    const div = document.createElement("div");
    div.className = "game-card";
    div.innerHTML = `
      <h3>${escapeHtml(game.name || "Game")}</h3>
      <div>${game.started ? "In progress" : "Not started"} · Host: ${escapeHtml(game.host || "?")}</div>
      <div>${seated.length}/${max} seated${s.allowLargeGame ? " · large game / double deck at 7+" : ""}${s.crazyMode ? " · crazy mode" : ""} · Timers ${s.turnTimerSec || 0}/${s.challengeTimerSec || 0}s</div>
      <div>Seated: ${inNames.length ? escapeHtml(inNames.join(", ")) : "none"}</div>
      <div>Spectators: ${specNames.length ? escapeHtml(specNames.join(", ")) : "none"}</div>
      <div class="row">${actions}</div>
    `;
    div.querySelectorAll("button[data-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.getAttribute("data-act") === "join") joinGame(key);
        if (btn.getAttribute("data-act") === "spectate") spectateGame(key);
      });
    });
    list.appendChild(div);
  }
}

function hostSettingsHTML(game) {
  const s = gameSettings(game);
  return `
    <div class="host-settings">
      <h3>Host settings (auto-saves)</h3>
      <label class="check">
        <input type="checkbox" id="setAllowLarge" ${s.allowLargeGame ? "checked" : ""}>
        Allow more than 6 players (double deck when 7+ join)
      </label>
      <label class="check">
        <input type="checkbox" id="setSpecCards" ${s.spectatorsSeeCards ? "checked" : ""}>
        Spectators can view cards
      </label>
      <label class="check">
        <input type="checkbox" id="setLockSpec" ${s.lockSpectatorsAfterStart ? "checked" : ""}>
        No new spectators after the game starts
      </label>
      <label class="check">
        <input type="checkbox" id="setDeadCards" ${s.deadCanSeeCards !== false ? "checked" : ""}>
        Dead players can view cards
      </label>
      <label class="check">
        <input type="checkbox" id="setCrazyMode" ${s.crazyMode ? "checked" : ""}>
        Crazy mode (infinite random cards — no shared deck)
      </label>
      <label>Turn timer (sec, 0=off)
        <input type="number" id="setTurnTimer" min="0" max="300" value="${Number(s.turnTimerSec) || 0}">
      </label>
      <label>Challenge/block timer (sec, 0=off)
        <input type="number" id="setChalTimer" min="0" max="300" value="${Number(s.challengeTimerSec) || 0}">
      </label>
    </div>
  `;
}

function wireHostSettings(key) {
  const bind = (id, makePatch) => {
    const el = document.getElementById(id);
    if (!el) return;
    const ev = el.type === "checkbox" ? "change" : "change";
    el.addEventListener(ev, () => {
      autoSaveHostSettings(key, makePatch(el));
    });
  };
  bind("setAllowLarge", (el) => ({ allowLargeGame: el.checked }));
  bind("setSpecCards", (el) => ({ spectatorsSeeCards: el.checked }));
  bind("setLockSpec", (el) => ({ lockSpectatorsAfterStart: el.checked }));
  bind("setDeadCards", (el) => ({ deadCanSeeCards: el.checked }));
  bind("setCrazyMode", (el) => ({ crazyMode: el.checked }));
  bind("setTurnTimer", (el) => ({ turnTimerSec: Math.max(0, Math.min(300, Number(el.value) || 0)) }));
  bind("setChalTimer", (el) => ({ challengeTimerSec: Math.max(0, Math.min(300, Number(el.value) || 0)) }));
}

function playerAdminButtons(game, name, isHost) {
  if (!isHost || name === username) return "";
  // Mid-game: only queue-ban (takes effect when game ends). No kick / force spectate.
  if (game.started && game.phase !== "gameOver") {
    const pending = game.pendingBans && game.pendingBans[name];
    if (pending) {
      return ` <span class="msg">(ban after game)</span> <button type="button" data-unban="${escapeHtml(name)}">Undo ban</button>`;
    }
    return ` <button type="button" data-ban="${escapeHtml(name)}">Ban after game</button>`;
  }
  // Game over: ban stays undoable until rematch removes them
  if (game.started && game.phase === "gameOver") {
    if (game.banned && game.banned[name]) {
      return ` <span class="msg">(banned)</span> <button type="button" data-unban="${escapeHtml(name)}">Unban</button>`;
    }
    return ` <button type="button" data-ban="${escapeHtml(name)}">Ban</button>`;
  }
  const p = game.players[name];
  const alreadySpec = p && p.status === "spectating";
  return `
    <button type="button" data-kick="${escapeHtml(name)}">Kick</button>
    <button type="button" data-ban="${escapeHtml(name)}">Ban</button>
    ${alreadySpec ? "" : `<button type="button" data-force-spec="${escapeHtml(name)}">Force spectate</button>`}
  `;
}

function renderWaitingRoom(key, game) {
  const root = document.getElementById("waitingRoom");
  const seated = seatedAlive(game);
  const spec = spectators(game);
  const s = gameSettings(game);
  const isHost = game.host === username;
  const banned = Object.keys(game.banned || {});
  const pending = Object.keys(game.pendingBans || {});

  root.innerHTML = `
    <h2>${escapeHtml(game.name || "Game")}</h2>
    <p>Waiting room · Host: ${escapeHtml(game.host || "?")} · ${seated.length}/${effectiveMax(game)} seated${s.crazyMode ? " · crazy mode" : seated.length >= 7 ? " · double deck ready" : ""}</p>
    <p><strong>Seated</strong> <span class="msg">(join order = turn order)</span></p>
    ${seated.map((n, i) => `<div>${i + 1}. ${escapeHtml(n)}${n === username ? " (you)" : ""} ${playerAdminButtons(game, n, isHost)}</div>`).join("") || "<p class='msg'>None</p>"}
    <p><strong>Spectators</strong></p>
    ${spec.map((n) => `<div>${escapeHtml(n)} ${playerAdminButtons(game, n, isHost)}</div>`).join("") || "<p class='msg'>None</p>"}
    ${
      isHost
        ? `<div class="banned-list"><strong>Banned</strong>: ${
            banned.length
              ? banned
                  .map(
                    (n) =>
                      `${escapeHtml(n)} <button type="button" data-unban="${escapeHtml(n)}">Unban</button>`
                  )
                  .join(", ")
              : "none"
          }${
            pending.length
              ? ` · Pending: ${pending
                  .map(
                    (n) =>
                      `${escapeHtml(n)} <button type="button" data-unban="${escapeHtml(n)}">Undo</button>`
                  )
                  .join(", ")}`
              : ""
          }</div>`
        : ""
    }
    ${isHost ? hostSettingsHTML(game) : `<p class="msg">Large: ${s.allowLargeGame ? "yes" : "no"} · Spec cards: ${s.spectatorsSeeCards ? "yes" : "no"} · Lock specs after start: ${s.lockSpectatorsAfterStart ? "yes" : "no"} · Dead cards: ${s.deadCanSeeCards !== false ? "yes" : "no"} · Crazy: ${s.crazyMode ? "yes" : "no"} · Timers ${s.turnTimerSec}/${s.challengeTimerSec}s</p>`}
    ${
      isHost && eligibleHostNames(game).some((n) => n !== username)
        ? `<div class="row">Transfer host to
            <select id="transferHostSelect">${eligibleHostNames(game)
              .filter((n) => n !== username)
              .map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
              .join("")}</select>
            <button type="button" id="btnTransferHost" data-game-key="${escapeHtml(key)}">Transfer</button>
          </div>`
        : ""
    }
    <div class="row">
      ${isHost ? `<button type="button" id="btnStartGame">Start game</button>` : ""}
      ${isHost && seated.length >= 2 ? `<button type="button" id="btnRandomizeSeats">Randomize order</button>` : ""}
      ${game.players[username].status === "alive" ? `<button type="button" id="btnBecomeSpec">Spectate</button>` : `<button type="button" id="btnBecomePlay">Play (seat)</button>`}
      <button type="button" id="btnLeaveRoom" data-game-key="${escapeHtml(key)}">Leave game</button>
      ${isHost && !game.started ? `<button type="button" id="btnDeleteGame" data-game-key="${escapeHtml(key)}">Delete game</button>` : ""}
    </div>
  `;

  wireHostSettings(key);
  document.getElementById("btnStartGame")?.addEventListener("click", () => startGame(key));
  document.getElementById("btnRandomizeSeats")?.addEventListener("click", () => randomizeSeatOrder(key));
  document.getElementById("btnBecomeSpec")?.addEventListener("click", () => spectateGame(key));
  document.getElementById("btnBecomePlay")?.addEventListener("click", () => joinGame(key));
  document.getElementById("btnDeleteGame")?.addEventListener("click", () => deleteGame(key));
  root.querySelectorAll("[data-kick]").forEach((b) => b.addEventListener("click", () => kickPlayer(key, b.getAttribute("data-kick"))));
  root.querySelectorAll("[data-ban]").forEach((b) => b.addEventListener("click", () => banPlayer(key, b.getAttribute("data-ban"))));
  root.querySelectorAll("[data-unban]").forEach((b) => b.addEventListener("click", () => unbanPlayer(key, b.getAttribute("data-unban"))));
  root.querySelectorAll("[data-force-spec]").forEach((b) =>
    b.addEventListener("click", () => forceSpectate(key, b.getAttribute("data-force-spec")))
  );
}

function renderAutoPassBox(game) {
  const living = livingNames(game);
  let body = `<div class="row">`;
  body += `<label class="check"><input type="checkbox" id="apForeign" ${sessionAuto.noBlock.foreignAid ? "checked" : ""}> Never block Foreign Aid</label>`;
  body += `<label class="check"><input type="checkbox" id="apSteal" ${sessionAuto.noBlock.steal ? "checked" : ""}> Never block Steal</label>`;
  body += `<label class="check"><input type="checkbox" id="apAssass" ${sessionAuto.noBlock.assassinate ? "checked" : ""}> Never block Assassinate</label>`;
  body += `</div>`;
  for (const p of living.filter((n) => n !== username)) {
    body += `<div>${escapeHtml(p)} — never challenge: `;
    for (const role of ROLES) {
      const on = !!(sessionAuto.noChallenge[p] && sessionAuto.noChallenge[p][role]);
      body += `<label class="check" style="display:inline-flex;margin-right:8px"><input type="checkbox" data-ap-chal="${escapeHtml(p)}:${role}" ${on ? "checked" : ""}> ${ROLE_LABEL[role]}</label>`;
    }
    body += `</div>`;
  }
  return `
    <div class="auto-pass-box">
      <button type="button" id="btnToggleAutoPass">Auto-pass options…</button>
      <div id="autoPassPanel" class="${autoPassOpen ? "" : "hidden"}" style="margin-top:8px">
        <p class="msg">This game only — resets when you leave.</p>
        ${body}
      </div>
    </div>
  `;
}

function wireAutoPass() {
  document.getElementById("btnToggleAutoPass")?.addEventListener("click", () => {
    autoPassOpen = !autoPassOpen;
    document.getElementById("autoPassPanel")?.classList.toggle("hidden", !autoPassOpen);
  });
  document.getElementById("apForeign")?.addEventListener("change", (e) => {
    sessionAuto.noBlock.foreignAid = e.target.checked;
  });
  document.getElementById("apSteal")?.addEventListener("change", (e) => {
    sessionAuto.noBlock.steal = e.target.checked;
  });
  document.getElementById("apAssass")?.addEventListener("change", (e) => {
    sessionAuto.noBlock.assassinate = e.target.checked;
  });
  document.querySelectorAll("[data-ap-chal]").forEach((el) => {
    el.addEventListener("change", () => {
      const [p, role] = el.getAttribute("data-ap-chal").split(":");
      if (!sessionAuto.noChallenge[p]) sessionAuto.noChallenge[p] = {};
      sessionAuto.noChallenge[p][role] = el.checked;
    });
  });
}

function renderTable(key, game) {
  const table = document.getElementById("table");
  const me = game.players[username];
  const isSpectator = !me || me.status === "spectating" || !!(me && me.exited);
  const isDead = me && me.status === "eliminated";
  const pd = game.phaseData || {};
  const isHost = game.host === username;
  const s = gameSettings(game);
  const statusText = phaseStatusText(game);

  ensureUiMem(key);
  const firstPaint = !uiMem.primed;
  const phaseSig = [
    game.phase,
    game.paused ? 1 : 0,
    statusText,
    pd.actor || "",
    pd.action || "",
    pd.blocker || "",
    pd.pendingLosePlayer || "",
    pd.target || ""
  ].join("|");
  const phaseChanged = !firstPaint && phaseSig !== uiMem.phaseSig;
  const turnChanged = !firstPaint && game.turn && game.turn !== uiMem.turn;
  const proofSig = pd.proofReveal?.player
    ? `${pd.proofReveal.player}:${pd.proofReveal.role}`
    : "";
  const proofChanged = !firstPaint && proofSig && proofSig !== uiMem.proofSig;
  const showWinnerAnim = game.phase === "gameOver" && phaseChanged;

  if (firstPaint) {
    const orderSeed = Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {});
    for (const name of orderSeed) {
      const p = game.players[name];
      if (!p) continue;
      normalizeCards(p.cards).forEach((c, i) => {
        if (c.revealed) uiMem.revealedIds.add(`${name}:${i}:${c.role}`);
      });
      uiMem.coinMap[name] = Number(p.coins) || 0;
    }
    uiMem.primed = true;
  }

  let html = `<h2>${escapeHtml(game.name)}</h2>`;
  html += `<div class="phase-banner ${game.paused ? "is-paused" : ""}${phaseChanged ? " anim-banner-flash" : ""}">${escapeHtml(statusText)}</div>`;
  html += `<div class="turn-line${turnChanged ? " anim-turn-swap" : ""}">Turn: <strong>${escapeHtml(game.turn || "")}</strong></div>`;
  html += `<div class="deck-count">Court deck: <strong>${escapeHtml(deckCountLabel(game))}</strong>${isCrazyMode(game) ? " <span class=\"msg\">(crazy mode)</span>" : ""}</div>`;
  html += `<div id="turnTimerDisplay" class="timer"></div>`;
  if (isHost && game.phase !== "gameOver") {
    html += `<div class="row"><button type="button" id="btnTogglePause">${game.paused ? "Resume game" : "Pause game"}</button></div>`;
  }
  if (pd.proofReveal && pd.proofReveal.player) {
    const proofAnim = proofChanged ? " anim-banner-flash anim-pulse" : "";
    html += `<div class="proof-banner${proofAnim}">Proof: ${escapeHtml(pd.proofReveal.player)} shows ${escapeHtml(ROLE_LABEL[pd.proofReveal.role] || pd.proofReveal.role)}</div>`;
  }

  if (canPeekOthers(game)) {
    html += `<label class="check"><input type="checkbox" id="togglePeek" ${peekOthers ? "checked" : ""}> Show other players' cards</label>`;
  }

  if (game.phase === "gameOver") {
    html += `<p class="winner${showWinnerAnim || firstPaint ? " anim-fade-in" : ""}">${escapeHtml(pd.winner || "Nobody")} wins!</p>`;
    if (isHost) html += `<div class="row"><button type="button" id="btnHostNewGame">Start new game</button></div>`;
  }

  const phaseHtml = renderPhaseControls(key, game, isSpectator, isDead, { animate: phaseChanged });
  if (phaseHtml) html += `<div class="phase-box${phaseChanged ? " is-entering" : ""}">${phaseHtml}</div>`;
  if (!isSpectator && !isDead && !(me && me.exited)) html += renderAutoPassBox(game);

  let log = normalizeLog(game.log);
  if (userPrefs.compactLog) {
    log = log.filter((entry) => logLineImportant(entry));
  }
  const logW = clampLogWidth(userPrefs.logW);
  const logH = clampLogHeight(userPrefs.logH);
  const logStyleParts = [`--log-panel-w:${logW}px`, `height:${logH}px`];
  const logStyle = ` style="${logStyleParts.join(";")}"`;

  html += `<div class="table-board" style="--log-panel-w:${logW}px">`;
  html += `<aside class="log-panel${userPrefs.compactLog ? " compact" : ""}"${logStyle}>
    <div class="log-panel-body">
      <div class="log-panel-head">
        <strong>Event log</strong>
        <span class="deck-count-inline">Deck: ${escapeHtml(deckCountLabel(game))}</span>
      </div>
      <div class="log ${userPrefs.compactLog ? "compact" : ""}">${log
        .slice()
        .reverse()
        .map((entry) => `<div>${escapeHtml(logLineText(entry))}</div>`)
        .join("")}</div>
    </div>
    <div class="log-resize-handle" title="Drag to resize" role="separator" aria-orientation="horizontal" aria-label="Resize event log"></div>
  </aside>`;
  html += `<div class="table-players"><div class="player-row">`;
  const order = Array.isArray(game.seatOrder) ? game.seatOrder : Object.values(game.seatOrder || {});
  const exchangingNow = game.phase === "exchange" && Array.isArray(pd.exchangePool);
  const canToggleHideOwn = !!(me && me.status === "alive" && !me.exited);
  for (const name of order) {
    const p = game.players[name];
    if (!p || p.status === "spectating") continue;
    const cards = normalizeCards(p.cards);
    const isYou = name === username;
    const isTurn =
      game.phase !== "gameOver" &&
      !game.paused &&
      p.status === "alive" &&
      !p.exited &&
      name === game.turn;
    const exchanging = exchangingNow && pd.actor === name;
    const isTarget = !!(pd.target && pd.target === name && game.phase !== "action" && game.phase !== "gameOver");
    const prevCoins = uiMem.coinMap[name];
    const coins = Number(p.coins) || 0;
    const coinDelta = !firstPaint && prevCoins != null && prevCoins !== coins;
    const coinAnim = coinDelta ? (coins > prevCoins ? " anim-coin-up" : " anim-coin-down") : "";
    uiMem.coinMap[name] = coins;

    let cardHtml = "";
    if (exchanging) {
      // Show the full 4-card (or 3) court pool while exchanging
      cardHtml = pd.exchangePool
        .map((role, idx) => {
          const show = name === username || showHiddenFace(game, name) || (canPeekOthers(game) && peekOthers);
          return `<div class="exchange-card-wrap${phaseChanged ? " anim-deal" : ""}" style="animation-delay:${idx * 0.05}s">${cardVisual(role, show, false)}</div>`;
        })
        .join("");
    } else {
      let proofShown = false;
      const pieces = cards.map((c, i) => {
        const rid = `${name}:${i}:${c.role}`;
        if (c.revealed) {
          const isNewReveal = !uiMem.revealedIds.has(rid);
          uiMem.revealedIds.add(rid);
          return {
            toggle: false,
            html: `<div class="${isNewReveal ? "anim-reveal" : "card-revealed-static"}">${cardVisual(c.role, true, true)}</div>`
          };
        }
        const pr = pd.proofReveal;
        const isProof = !proofShown && pr && pr.player === name && c.role === pr.role;
        if (isProof) {
          proofShown = true;
          return {
            toggle: false,
            html: `<div class="proof-card${proofChanged ? " anim-pulse" : " is-proof"}">${cardVisual(c.role, true, false)}</div>`
          };
        }
        const face = cardVisual(c.role, showHiddenFace(game, name), false);
        // Own live cards: one shared click/hover group (gap stays selectable)
        if (isYou && canToggleHideOwn) {
          return { toggle: true, html: face };
        }
        return { toggle: false, html: face };
      });
      const tip = hideOwnLiveCards ? "Click to show your cards" : "Click to hide your cards";
      let buf = "";
      const flushToggle = (faces) => {
        if (!faces.length) return;
        buf += `<button type="button" class="card-toggle-hide" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${faces.join("")}</button>`;
      };
      let toggleFaces = [];
      for (const piece of pieces) {
        if (piece.toggle) {
          toggleFaces.push(piece.html);
        } else {
          flushToggle(toggleFaces);
          toggleFaces = [];
          buf += piece.html;
        }
      }
      flushToggle(toggleFaces);
      cardHtml = buf;
    }
    const leftTag = p.exited ? ' <span class="left-tag">left</span>' : "";
    const bannedTag = game.banned && game.banned[name] ? ' <span class="banned-tag">banned</span>' : "";
    html += `<div class="player-card ${isYou ? "you" : ""} ${isTurn ? "their-turn" : ""} ${turnChanged && isTurn ? "turn-arrived" : ""} ${p.status === "eliminated" ? "eliminated" : ""} ${p.exited ? "has-left" : ""} ${exchanging ? "is-exchanging" : ""} ${isTarget ? "is-target" : ""}">
      <div><strong>${escapeHtml(name)}</strong>${isYou ? " (you)" : ""}${leftTag}${bannedTag}${isTurn ? ' <span class="turn-tag">turn</span>' : ""}${exchanging ? ' <span class="turn-tag">exchange</span>' : ""}${isTarget ? ' <span class="target-tag">target</span>' : ""} ${isHost && name !== username ? playerAdminButtons(game, name, true) : ""}</div>
      <div class="coins-line"><span class="coin-count${coinAnim}">${coins}</span> coins · ${p.status}${exchanging ? ` · ${pd.exchangePool.length} cards` : ""}</div>
      <div class="cards-row">${cardHtml || "—"}</div>
    </div>`;
  }
  html += `</div></div></div>`;

  uiMem.phaseSig = phaseSig;
  uiMem.turn = game.turn || "";
  uiMem.proofSig = proofSig;

  const spec = spectators(game).filter((n) => !game.players[n].exited);
  if (spec.length) {
    html += `<p>Spectators: ${spec
      .map((n) => escapeHtml(n) + (isHost && n !== username ? " " + playerAdminButtons(game, n, true) : ""))
      .join(", ")}</p>`;
  }

  if (isHost) {
    const others = eligibleHostNames(game).filter((n) => n !== username);
    if (others.length) {
      html += `<div class="row">Transfer host
        <select id="transferHostSelect">${others.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("")}</select>
        <button type="button" id="btnTransferHost" data-game-key="${escapeHtml(key)}">Transfer</button>
      </div>`;
    }
    const banned = Object.keys(game.banned || {});
    const pending = Object.keys(game.pendingBans || {});
    if (banned.length || pending.length) {
      html += `<div class="banned-list">`;
      if (banned.length) {
        html += `Banned: ${banned
          .map((n) => `${escapeHtml(n)} <button type="button" data-unban="${escapeHtml(n)}">Unban</button>`)
          .join(", ")}`;
      }
      if (pending.length) {
        html += `${banned.length ? " · " : ""}Pending ban: ${pending
          .map((n) => `${escapeHtml(n)} <button type="button" data-unban="${escapeHtml(n)}">Undo</button>`)
          .join(", ")}`;
      }
      html += `</div>`;
    }
  }

  html += `<div class="row"><button type="button" id="btnLeaveRoom" data-game-key="${escapeHtml(key)}">Leave game</button></div>`;

  table.innerHTML = html;

  wireLogPanelResize(table);

  document.getElementById("togglePeek")?.addEventListener("change", (e) => {
    peekOthers = e.target.checked;
    renderTable(key, game);
  });
  table.querySelectorAll(".card-toggle-hide").forEach((btn) => {
    btn.addEventListener("click", () => {
      hideOwnLiveCards = !hideOwnLiveCards;
      renderTable(key, game);
    });
  });
  document.getElementById("btnHostNewGame")?.addEventListener("click", () => hostNewGame(key));
  document.getElementById("btnTogglePause")?.addEventListener("click", () => togglePauseGame(key));
  table.querySelectorAll("[data-kick]").forEach((b) => b.addEventListener("click", () => kickPlayer(key, b.getAttribute("data-kick"))));
  table.querySelectorAll("[data-ban]").forEach((b) => b.addEventListener("click", () => banPlayer(key, b.getAttribute("data-ban"))));
  table.querySelectorAll("[data-unban]").forEach((b) => b.addEventListener("click", () => unbanPlayer(key, b.getAttribute("data-unban"))));
  table.querySelectorAll("[data-force-spec]").forEach((b) =>
    b.addEventListener("click", () => forceSpectate(key, b.getAttribute("data-force-spec")))
  );

  wireAutoPass();
  wirePhaseButtons(key, game);
  tickTimers();
}

const LOG_MIN_W = 180;
const LOG_MAX_W = 420;
const LOG_MIN_H = 168;
const LOG_DEFAULT_W = 260;
const LOG_DEFAULT_H = 220;

function clampLogWidth(w) {
  const n = Number(w) || 0;
  if (n <= 0) return LOG_DEFAULT_W;
  return Math.min(LOG_MAX_W, Math.max(LOG_MIN_W, Math.round(n)));
}

function clampLogHeight(h) {
  const n = Number(h) || 0;
  const maxH = Math.max(LOG_MIN_H, Math.floor(window.innerHeight * 0.7));
  if (n <= 0) return LOG_DEFAULT_H;
  return Math.min(maxH, Math.max(LOG_MIN_H, Math.round(n)));
}

function logBoardIsStacked(board) {
  if (!board) return true;
  if (window.matchMedia && window.matchMedia("(max-width: 860px)").matches) return true;
  const players = board.querySelector(".table-players");
  const panel = board.querySelector(".log-panel");
  if (!players || !panel) return true;
  return players.offsetTop > panel.offsetTop + 8;
}

function syncLogBoardStackedClass(board) {
  if (!board) return false;
  const stacked = logBoardIsStacked(board);
  board.classList.toggle("is-log-stacked", stacked);
  return stacked;
}

function wireLogPanelResize(table) {
  const panel = table.querySelector(".log-panel");
  const handle = table.querySelector(".log-resize-handle");
  const board = table.querySelector(".table-board");
  if (!panel || !handle || !board) return;

  const applySize = (w, h) => {
    const cw = clampLogWidth(w);
    const ch = clampLogHeight(h);
    board.style.setProperty("--log-panel-w", `${cw}px`);
    panel.style.setProperty("--log-panel-w", `${cw}px`);
    panel.style.height = `${ch}px`;
    return { w: cw, h: ch };
  };

  applySize(userPrefs.logW, userPrefs.logH);
  syncLogBoardStackedClass(board);
  requestAnimationFrame(() => syncLogBoardStackedClass(board));

  const persist = (w, h) => {
    const nextW = clampLogWidth(w);
    const nextH = clampLogHeight(h);
    if (nextW === userPrefs.logW && nextH === userPrefs.logH) return;
    userPrefs.logW = nextW;
    userPrefs.logH = nextH;
    savePrefs();
  };

  const onPointerDown = (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add("is-dragging");
    const stacked = syncLogBoardStackedClass(board);
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = clampLogWidth(userPrefs.logW || panel.offsetWidth);
    const startH = clampLogHeight(panel.offsetHeight);
    let curW = startW;
    let curH = startH;

    const onMove = (ev) => {
      const dy = ev.clientY - startY;
      curH = clampLogHeight(startH + dy);
      if (!stacked) {
        curW = clampLogWidth(startW + (ev.clientX - startX));
      }
      applySize(curW, curH);
    };
    const onUp = () => {
      handle.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      syncLogBoardStackedClass(board);
      persist(curW, curH);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  handle.addEventListener("pointerdown", onPointerDown);
}

function renderPhaseControls(key, game, isSpectator, isDead, opts = {}) {
  const pd = game.phaseData || {};
  const phase = game.phase;
  const pClass = (extra) => {
    const parts = [];
    if (opts.animate) parts.push("anim-fade-in");
    if (extra) parts.push(extra);
    return parts.length ? ` class="${parts.join(" ")}"` : "";
  };
  if (phase === "gameOver") return "";
  if (game.paused) {
    return `<p${pClass()}><strong>Paused</strong> — waiting for host to resume.</p>`;
  }
  // Spectators / dead still see a clear status of what is happening
  if (isSpectator || isDead) {
    const waiting = pendingResponders(pd.responses);
    let html = `<p${pClass()}>${escapeHtml(phaseStatusText(game))}</p>`;
    if (waiting.length) html += `<p class="msg">Waiting on: ${escapeHtml(waiting.join(", "))}</p>`;
    return html;
  }

  if (phase === "action" && game.turn === username) {
    const me = game.players[username];
    const mustCoup = me.coins >= 10;
    const living = livingNames(game).filter((n) => n !== username);
    const canSteal = stealTargets(game, username).length > 0;
    let html = `<p${pClass()}>Choose a move${mustCoup ? " (you must Coup)" : ""}:</p><div class="row">`;

    for (const [id, def] of Object.entries(ACTIONS)) {
      let disabled = mustCoup && id !== "coup";
      if (id === "coup" && me.coins < 7) disabled = true;
      if (id === "assassinate" && me.coins < 3) disabled = true;
      if (id === "steal" && !canSteal) disabled = true;
      if (def.needsTarget) {
        html += `<button type="button" data-pick-action="${id}" ${disabled ? "disabled" : ""}>${escapeHtml(def.label)}</button>`;
      } else {
        html += `<button type="button" data-action="${id}" ${disabled ? "disabled" : ""}>${escapeHtml(def.label)}</button>`;
      }
    }
    html += `</div>`;
    if (!canSteal && !mustCoup) {
      html += `<p class="msg">Steal unavailable — no one has coins.</p>`;
    }

    if (pendingTargetAction && ACTIONS[pendingTargetAction]?.needsTarget) {
      html += `<div class="target-picker"><p>Choose target for ${escapeHtml(actionShortLabel(pendingTargetAction))}:</p><div class="row">`;
      if (pendingTargetAction === "steal") {
        for (const t of living) {
          const coins = playerCoins(game, t);
          if (coins > 0) {
            html += `<button type="button" data-action="steal" data-target="${escapeHtml(t)}">${escapeHtml(t)} (${coins})</button>`;
          } else {
            html += `<button type="button" disabled title="Can't steal from 0 coins">${escapeHtml(t)} (0)</button>`;
          }
        }
      } else {
        for (const t of living) {
          html += `<button type="button" data-action="${pendingTargetAction}" data-target="${escapeHtml(t)}">${escapeHtml(t)}</button>`;
        }
      }
      html += `<button type="button" id="btnCancelTarget">Cancel</button></div></div>`;
    }
    return html;
  }

  if (phase === "challengeAction") {
    const waiting = pendingResponders(pd.responses);
    const act = actionShortLabel(pd.action);
    let html = `<p${pClass()}>Challenge ${escapeHtml(pd.actor)}'s <strong>${escapeHtml(act)}</strong>? (everyone at once)</p>`;
    html += `<p class="msg">Waiting: ${waiting.length ? escapeHtml(waiting.join(", ")) : "done"}</p>`;
    if (pd.responses && username in pd.responses && pd.responses[username] === "pending") {
      html += `<div class="row"><button type="button" data-chal-action="1">Challenge ${escapeHtml(act)}</button><button type="button" data-chal-action="0">Pass</button></div>`;
    }
    return html;
  }

  if (phase === "block") {
    const waiting = pendingResponders(pd.responses);
    const act = actionShortLabel(pd.action);
    let html = `<p${pClass()}>Block <strong>${escapeHtml(act)}</strong> by ${escapeHtml(pd.actor)}?</p>`;
    html += `<p class="msg">Waiting: ${waiting.length ? escapeHtml(waiting.join(", ")) : "done"}</p>`;
    if (pd.responses && username in pd.responses && pd.responses[username] === "pending") {
      html += `<div class="row">`;
      if (pd.action === "foreignAid") html += `<button type="button" data-block="duke">Block (Duke)</button>`;
      if (pd.action === "assassinate") html += `<button type="button" data-block="contessa">Block (Contessa)</button>`;
      if (pd.action === "steal") {
        html += `<button type="button" data-block="captain">Block (Captain)</button>`;
        html += `<button type="button" data-block="ambassador">Block (Ambassador)</button>`;
      }
      html += `<button type="button" data-block="pass">Pass</button></div>`;
    }
    return html;
  }

  if (phase === "challengeBlock") {
    const waiting = pendingResponders(pd.responses);
    const act = actionShortLabel(pd.action);
    const role = pd.blockRole ? ROLE_LABEL[pd.blockRole] || pd.blockRole : "a card";
    let html = `<p${pClass()}>${escapeHtml(pd.blocker)} blocks with <strong>${escapeHtml(role)}</strong> (vs ${escapeHtml(act)}) — challenge?</p>`;
    html += `<p class="msg">Waiting: ${waiting.length ? escapeHtml(waiting.join(", ")) : "done"}</p>`;
    if (pd.responses && username in pd.responses && pd.responses[username] === "pending") {
      html += `<div class="row"><button type="button" data-chal-block="1">Challenge ${escapeHtml(role)}</button><button type="button" data-chal-block="0">Pass</button></div>`;
    }
    return html;
  }

  if (phase === "loseInfluence" && pd.pendingLosePlayer === username) {
    const cards = normalizeCards(game.players[username].cards);
    let html = `<p${pClass()}>Choose an influence to lose:</p><div class="row">`;
    cards.forEach((c, i) => {
      if (!c.revealed) html += `<button type="button" data-lose="${i}">Lose ${escapeHtml(ROLE_LABEL[c.role])}</button>`;
    });
    return html + `</div>`;
  }
  if (phase === "loseInfluence") {
    return `<p${pClass()}>${escapeHtml(pd.pendingLosePlayer || "Someone")} is choosing an influence to lose…</p>`;
  }

  if (phase === "exchange" && pd.actor === username) {
    const pool = pd.exchangePool || [];
    const keep = pd.exchangeKeepCount || 0;
    const handCount = keep;
    const deal = opts.animate ? " anim-deal" : "";
    let html = `<p${pClass()}>You drew up to <strong>${pool.length}</strong> cards — pick <strong>${keep}</strong> to keep (return the rest):</p>`;
    html += `<div id="exchangePool" class="exchange-pool">`;
    pool.forEach((role, i) => {
      const fromHand = i < handCount;
      html += `<button type="button" class="exchange-pick${deal}" data-ex-toggle="${i}" aria-pressed="false" style="${opts.animate ? `animation-delay:${i * 0.05}s` : ""}">
        <span class="ex-tag">${fromHand ? "hand" : "court"}</span>
        ${
          userPrefs.showCardArt && ROLE_IMAGE[role]
            ? `<img class="card-art" src="${ROLE_IMAGE[role]}" alt="${escapeHtml(ROLE_LABEL[role])}">`
            : `<span class="card-slot">${escapeHtml(ROLE_LABEL[role])}</span>`
        }
      </button>`;
    });
    html += `</div><p class="msg" id="exchangePickMsg">Selected 0 / ${keep}</p>`;
    html += `<div class="row"><button type="button" id="btnConfirmExchange">Confirm exchange</button></div>`;
    return html;
  }
  if (phase === "exchange") {
    return `<p${pClass()}>${escapeHtml(pd.actor)} is exchanging — holding ${(pd.exchangePool || []).length} cards, keeping ${pd.exchangeKeepCount || 2}.</p>`;
  }
  return "";
}

function wirePhaseButtons(key, game) {
  document.querySelectorAll("[data-pick-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      pendingTargetAction = btn.getAttribute("data-pick-action");
      renderTable(key, game);
    });
  });
  document.getElementById("btnCancelTarget")?.addEventListener("click", () => {
    pendingTargetAction = null;
    renderTable(key, game);
  });
  document.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      declareAction(key, btn.getAttribute("data-action"), btn.getAttribute("data-target") || null);
    });
  });
  document.querySelectorAll("[data-chal-action]").forEach((btn) => {
    btn.addEventListener("click", () => respondChallengeAction(key, btn.getAttribute("data-chal-action") === "1"));
  });
  document.querySelectorAll("[data-block]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.getAttribute("data-block");
      if (v === "pass") respondBlock(key, false, null);
      else respondBlock(key, true, v);
    });
  });
  document.querySelectorAll("[data-chal-block]").forEach((btn) => {
    btn.addEventListener("click", () => respondChallengeBlock(key, btn.getAttribute("data-chal-block") === "1"));
  });
  document.querySelectorAll("[data-lose]").forEach((btn) => {
    btn.addEventListener("click", () => chooseLoseCard(key, Number(btn.getAttribute("data-lose"))));
  });
  const exchangePicks = new Set();
  const keepNeeded = game.phaseData?.exchangeKeepCount || 0;
  const updateExchangeMsg = () => {
    const msg = document.getElementById("exchangePickMsg");
    if (msg) msg.textContent = `Selected ${exchangePicks.size} / ${keepNeeded}`;
    document.querySelectorAll("[data-ex-toggle]").forEach((btn) => {
      const i = Number(btn.getAttribute("data-ex-toggle"));
      const on = exchangePicks.has(i);
      btn.classList.toggle("is-selected", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };
  document.querySelectorAll("[data-ex-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.getAttribute("data-ex-toggle"));
      if (exchangePicks.has(i)) exchangePicks.delete(i);
      else if (exchangePicks.size < keepNeeded) exchangePicks.add(i);
      updateExchangeMsg();
    });
  });
  document.getElementById("btnConfirmExchange")?.addEventListener("click", () => {
    const indexes = [...exchangePicks];
    if (indexes.length !== keepNeeded) {
      alert(`Select exactly ${keepNeeded} card(s).`);
      return;
    }
    confirmExchange(key, indexes);
  });
}

// -----------------------------------------------------------------------------
// Settings / rules
// -----------------------------------------------------------------------------
function openRules() {
  document.getElementById("rulesPanel")?.classList.remove("hidden");
  document.getElementById("rulesPanel")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function closeRules() {
  document.getElementById("rulesPanel")?.classList.add("hidden");
}
function openSettings() {
  document.getElementById("prefLightMode").checked = !!userPrefs.lightMode;
  document.getElementById("prefShowCardArt").checked = !!userPrefs.showCardArt;
  document.getElementById("prefCompactLog").checked = !!userPrefs.compactLog;
  document.getElementById("settingsModal").classList.remove("hidden");
}
function closeSettings() {
  document.getElementById("settingsModal").classList.add("hidden");
}
function applySettingsFromForm() {
  userPrefs.lightMode = document.getElementById("prefLightMode").checked;
  userPrefs.showCardArt = document.getElementById("prefShowCardArt").checked;
  userPrefs.compactLog = document.getElementById("prefCompactLog").checked;
  savePrefs();
  applyTheme();
  renderAll();
}

function currentGameKeyFromEl(el) {
  if (!el) return myMembershipKey();
  const node = closestEl(el, "[data-game-key]") || el;
  if (node && typeof node.getAttribute === "function") {
    return node.getAttribute("data-game-key") || myMembershipKey();
  }
  return myMembershipKey();
}

function on(id, event, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(event, handler);
}

function bindUI() {
  on("btnCreateAccount", "click", createAccount);
  on("btnLogin", "click", login);
  on("btnLogoutSettings", "click", () => {
    closeSettings();
    logout();
  });
  on("btnCreateGame", "click", createGame);
  on("authPass", "keydown", (e) => {
    if (e.key === "Enter") login();
  });
  on("btnRules", "click", () => {
    const panel = document.getElementById("rulesPanel");
    if (!panel) return;
    if (panel.classList.contains("hidden")) openRules();
    else closeRules();
  });
  on("btnCloseRules", "click", closeRules);
  on("btnSettings", "click", openSettings);
  on("btnCloseSettings", "click", () => {
    applySettingsFromForm();
    closeSettings();
  });
  on("settingsModal", "click", (e) => {
    if (e.target && e.target.id === "settingsModal") {
      applySettingsFromForm();
      closeSettings();
    }
  });
  ["prefLightMode", "prefShowCardArt", "prefCompactLog"].forEach((id) => {
    on(id, "change", applySettingsFromForm);
  });

  // Persistent chat controls (outside table re-renders)
  on("btnSendChat", "click", (e) => {
    e.preventDefault();
    const input = document.getElementById("chatInput");
    const panel = document.getElementById("chatPanel");
    const key = currentGameKeyFromEl(panel) || myMembershipKey();
    if (input && key) sendChat(key, input.value);
  });
  on("chatInput", "keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const panel = document.getElementById("chatPanel");
    const key = currentGameKeyFromEl(panel) || myMembershipKey();
    if (key) sendChat(key, e.target.value);
  });
  on("chatInput", "input", (e) => {
    chatDraft = e.target.value;
  });

  // Stable delegated handlers — survive Firebase re-renders
  document.addEventListener("click", (e) => {
    try {
      const t = eventElement(e);
      if (!t) return;
      const leaveBtn = closestEl(t, "#btnLeaveRoom");
      if (leaveBtn) {
        e.preventDefault();
        leaveGameEntirely(currentGameKeyFromEl(leaveBtn));
        return;
      }
      const transferBtn = closestEl(t, "#btnTransferHost");
      if (transferBtn) {
        e.preventDefault();
        const sel = document.getElementById("transferHostSelect");
        const key = currentGameKeyFromEl(transferBtn);
        if (sel && sel.value) transferHost(key, sel.value);
        else alert("Pick a player to transfer host to.");
      }
    } catch (err) {
      console.error("click handler error", err);
    }
  });
}

try {
  if (location.protocol === "file:") {
    const warn = document.getElementById("fileProtocolWarn");
    if (warn) warn.classList.remove("hidden");
  }
  restoreSession();
  applyTheme();
  bindUI();
  timerInterval = setInterval(tickTimers, 500);
  window.addEventListener("pagehide", leaveGameOnClose);
  window.addEventListener("beforeunload", leaveGameOnClose);

  if (typeof firebase === "undefined" || !dataBase) {
    console.error("Firebase failed to load");
  } else {
    dataBase.ref(".info/serverTimeOffset").on("value", (snap) => {
      serverTimeOffset = Number(snap.val()) || 0;
    });

    const refreshFromFirebase = () => {
      try {
        const settingsEl = document.getElementById("settingsModal");
        const rulesEl = document.getElementById("rulesPanel");
        const settingsOpen = settingsEl && !settingsEl.classList.contains("hidden");
        const rulesOpen = rulesEl && !rulesEl.classList.contains("hidden");
        const chatFocused = document.activeElement && document.activeElement.id === "chatInput";
        renderAll({ keepChatFocus: chatFocused });
        if (settingsOpen && settingsEl) settingsEl.classList.remove("hidden");
        if (rulesOpen && rulesEl) rulesEl.classList.remove("hidden");
      } catch (err) {
        console.error("render error", err);
      }
    };

    dataBase.ref("game").on("value", (snapshot) => {
      gamesData = snapshot.exists() ? snapshot.val() : {};
      for (const key of Object.keys(gamesData)) {
        const g = gamesData[key];
        prevStarted[key] = !!(g && g.started);
      }
      refreshFromFirebase();
    });

    dataBase.ref("presence").on("value", (snapshot) => {
      presenceData = snapshot.exists() ? snapshot.val() : {};
      const key = myMembershipKey();
      if (key && gamesData[key]) maybeForceLeaveDisconnected(key, gamesData[key]);
    });

    // Chat-only updates: refresh messages without wiping the whole table
    dataBase.ref("gameChat").on("value", (snapshot) => {
      chatData = snapshot.exists() ? snapshot.val() : {};
      const key = myMembershipKey();
      const chatFocused = document.activeElement && document.activeElement.id === "chatInput";
      updateChatPanel(key, { keepFocus: chatFocused });
    });
  }
} catch (err) {
  console.error("Startup failed", err);
  alert("COUP failed to start: " + (err && err.message ? err.message : err));
}
