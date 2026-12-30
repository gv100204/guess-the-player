/**
 * sync-players-data.mjs
 * ----------------------------------------------------------------------------
 * Script di sincronizzazione (da eseguire su un server / cron job, MAI sul
 * telefono): NON parte da una lista di nomi da cercare (fragile: omonimi,
 * apostrofi, giocatori non trovati). Parte invece dai CAMPIONATI: per ogni
 * campionato e stagione scelti, chiede ad API-Football "chi ha giocato qui",
 * pagina per pagina - ogni giocatore arriva già con un ID certo dell'API,
 * senza bisogno di indovinare chi sia.
 *
 * Produce, dentro ./output/:
 *   - players-data.json   tutti i giocatori sopra la soglia minima, file unico
 *   - <campionato>.json   uno shard per campionato (contiene la scheda
 *                         COMPLETA di ogni giocatore, non solo la parte
 *                         relativa a quel campionato)
 *   - manifest.json       elenco degli shard con versione e conteggio
 *
 * E, nella cartella principale (da COMMITTARE, non solo da pubblicare):
 *   - raw-players.json    tutti i dati grezzi accumulati finora (persistono
 *                         tra un run e l'altro)
 *   - sync-progress.json  quali coppie campionato/stagione sono già state
 *                         spazzolate, per non ripartire da zero ogni volta
 *
 * Uso:
 *   API_FOOTBALL_KEY=xxxxx node sync-players-data.mjs
 *
 * Richiede Node 18+ (usa il fetch nativo). Nessuna dipendenza esterna.
 *
 * IMPORTANTE - gestione della quota:
 * Con molti campionati/stagioni, un solo run NON basta a completare tutto:
 * lo script si ferma da solo quando finisce il budget di chiamate di questo
 * run (MAX_CALLS_PER_RUN) e salva il progresso, così il run successivo
 * riprende esattamente da dove si era fermato, senza sprecare nulla.
 *
 * IMPORTANTE - non testato con una chiave reale (questo ambiente non ha
 * accesso di rete): i nomi dei campi sono presi dalla documentazione e da
 * risposte reali viste nei log di chi lo esegue, ma vanno sempre confrontati
 * con l'output vero prima di fidarsi ciecamente.
 * ----------------------------------------------------------------------------
 */

import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { applyConceded } from "./goals-conceded.mjs";
import { createClubUnifier } from "./club-names.mjs";

// ---------------------------------------------------------------------------
// Configurazione
// ---------------------------------------------------------------------------

const BASE_URL = "https://v3.football.api-sports.io";
const OUTPUT_DIR = "output"; // cartella con i file pronti per l'hosting statico
const RAW_PLAYERS_FILE = "raw-players.json"; // da committare, persiste tra i run
const PROGRESS_FILE = "sync-progress.json"; // da committare, persiste tra i run
const BUILD_VERSION = new Date().toISOString(); // es. "2026-09-19T14:32:07.123Z" - include l'ora apposta: due run nello stesso giorno devono avere versioni diverse, altrimenti la cache del gioco non si accorge che i dati sono cambiati

// Finestra di stagioni da spazzolare. Con 6 campionati, tutta la finestra
// 1995-2025 (31 stagioni) richiede circa 2 ore e mezza per un giro completo -
// comodamente dentro sia il limite di 6 ore di GitHub Actions sia la quota
// giornaliera. Se in futuro riaggiungi altri campionati, valuta se restringerla.
const SEASON_RANGE = { from: 1995, to: 2026 };

// Quante chiamate usare al massimo IN QUESTO run, prima di fermarsi e salvare
// il progresso. Tienilo un po' sotto la quota giornaliera reale del tuo
// piano, per lasciare margine ad altre chiamate (es. test o debug manuale).
// ATTENZIONE: GitHub Actions termina forzatamente ogni job dopo 6 ore, SENZA
// salvare nulla (raw-players.json viene scritto una sola volta a fine run,
// più i checkpoint periodici sotto). Il tasso REALE osservato è di circa
// 1,37s/chiamata (non solo i 1200ms di pausa: ci va sommato anche il tempo
// vero di risposta dell'API) - un tetto calcolato solo sulla pausa teorica
// rischia comunque di sforare le 6 ore. Con 12000 chiamate a questo tasso
// reale, un run dura al massimo ~4h34m: margine sia per le 6 ore di GitHub
// sia per non arrivare a sovrapporsi col prossimo run schedulato 6 ore dopo.
const MAX_CALLS_PER_RUN = Number(process.env.MAX_CALLS_PER_RUN ?? 12000);

// Sotto questa soglia di presenze totali in carriera, un giocatore non vale
// una chiamata dedicata ai trofei (probabilmente non ne ha comunque).
const MIN_APPS_FOR_TROPHIES = 50;

// Sotto questa soglia di presenze totali in carriera, un giocatore non entra
// nel dataset finale del gioco (troppo marginale per essere un indizio utile).
const MIN_APPS_TO_INCLUDE = 20;

// I campionati da spazzolare. apiName + country servono a trovare l'ID
// numerico vero del campionato (lo scopriamo dall'API, non lo indoviniamo -
// serve perché più campionati nel mondo condividono lo stesso nome: la Serie
// A italiana e il Brasileirão si chiamano ENTRAMBI "Serie A" nell'API. Senza
// controllare anche il paese, un giocatore brasiliano finirebbe per errore
// nel campionato italiano).
const LEAGUES_TO_SYNC = [
  { id: "seriea", apiName: "Serie A", country: "Italy" },
  { id: "pl", apiName: "Premier League", country: "England" },
  { id: "laliga", apiName: "La Liga", country: "Spain" },
  { id: "bundesliga", apiName: "Bundesliga", country: "Germany" },
  { id: "ligue1", apiName: "Ligue 1", country: "France" },
  { id: "liga_pt", apiName: "Primeira Liga", country: "Portugal" }
  // Tolti per adesso: MLS, Super Lig (Turchia), Saudi Pro League, Qatar
  // Stars League, Brasileirão, Ekstraklasa (Polonia). Si possono
  // rimettere in futuro semplicemente aggiungendo di nuovo la riga qui.
];

const GK_POSITION = "Goalkeeper";

// Per i lanci di TEST: se imposti la variabile d'ambiente SYNC_LEAGUES (es.
// "seriea" o "seriea,pl"), lo script lavora solo su quei campionati invece
// che su tutto LEAGUES_TO_SYNC - comodo per verificare che tutto funzioni
// spendendo pochissime chiamate, senza modificare il codice. Il workflow
// GitHub passa questo valore dal form di "Run workflow" (vedi sync.yml).
function getActiveLeagues() {
  const filter = (process.env.SYNC_LEAGUES || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (filter.length === 0) return LEAGUES_TO_SYNC;
  return LEAGUES_TO_SYNC.filter((l) => filter.includes(l.id));
}

// Stesso principio per la finestra di stagioni: SYNC_SEASON_FROM / _TO.
function getSeasonRange() {
  const from = process.env.SYNC_SEASON_FROM ? Number(process.env.SYNC_SEASON_FROM) : SEASON_RANGE.from;
  const to = process.env.SYNC_SEASON_TO ? Number(process.env.SYNC_SEASON_TO) : SEASON_RANGE.to;
  return { from, to };
}

// Molti piani (incluso il Free) limitano le stagioni accessibili e lo dicono
// nel messaggio di errore ("... try from 2022 to 2024"). Lo scopriamo alla
// prima richiesta negata e lo riusiamo per tutte le chiamate successive.
let planSeasonRange = null; // { min, max } oppure null se non ancora scoperto
function resetPlanSeasonRangeForTests() { planSeasonRange = null; }

// ---------------------------------------------------------------------------
// Chiamate API di base
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ritorna la risposta COMPLETA (response + paging), non solo i dati, perché
 * lo sweep dei campionati ha bisogno dell'informazione di paginazione.
 */
async function apiGetFull(path, params, budget) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    throw new Error("Variabile d'ambiente API_FOOTBALL_KEY non impostata.");
  }
  const url = new URL(BASE_URL + path);
  Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { "x-apisports-key": API_KEY } });
  if (!res.ok) {
    throw new Error(`Richiesta fallita (${res.status}) per ${url}`);
  }
  const json = await res.json();
  if (json.errors && Object.keys(json.errors).length > 0) {
    const message = JSON.stringify(json.errors);
    // La quota giornaliera esaurita è un caso a parte da qualunque altro
    // errore: UNA VOLTA che succede, OGNI chiamata successiva fallirà
    // identica - continuare a riprovare stagione per stagione, giocatore per
    // giocatore, sprecherebbe ore (bug reale: un run è arrivato a 2h15m
    // stampando solo questo errore, migliaia di volte, e nel frattempo
    // segnava giocatori come "completati" senza aver recuperato nulla).
    // Appena la vediamo, azzeriamo il budget condiviso: ogni ciclo del
    // programma controlla già "budget.remaining <= 0" all'inizio di ogni
    // giro, quindi si ferma al prossimo controllo, non dopo ore.
    const isQuotaExceeded = /request limit for the day/i.test(message);
    const err = new Error(`API-Football ha risposto con errori: ${message}`);
    err.isQuotaExceeded = isQuotaExceeded;
    if (isQuotaExceeded && budget) {
      budget.remaining = 0;
      budget.quotaExceeded = true;
    }
    throw err;
  }
  await sleep(Number(process.env.SYNC_RATE_LIMIT_DELAY_MS ?? 1200));
  return json;
}

async function apiGet(path, params, budget) {
  const json = await apiGetFull(path, params, budget);
  return json.response;
}

// Convenzione europea delle stagioni: una stagione che inizia ad agosto
// dell'anno Y si chiama Y (es. 2026-27 = stagione 2026). Prima di luglio
// (mese 7, indice 6) consideriamo ancora in corso la stagione dell'anno
// precedente.
function currentSeasonYear(now = new Date()) {
  const month = now.getMonth() + 1; // 1-12
  return month >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

// Un trasferimento conta come "squadra attuale" solo se recente: dalla
// stagione precedente in poi. Altrimenti (es. Meggiorini, ritirato) la riga
// finirebbe per allungare la carriera fino a oggi.
function isRecentTransfer(date, curSeason) {
  const y = new Date(date).getFullYear();
  return Number.isFinite(y) && y >= curSeason - 1;
}

// L'API a volte restituisce il nome del giocatore al posto del club
// (es. "Dzeko Edin", "Dybala Paulo"): se tutte le parole del "club" sono
// parole del nome del giocatore, lo scartiamo.
function clubLooksLikePlayerName(club, playerName) {
  const norm = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const c = norm(club), n = new Set(norm(playerName));
  return c.length > 0 && c.every((w) => n.has(w));
}

/**
 * Recupera il club ATTUALE di un giocatore dall'endpoint /transfers,
 * prendendo il trasferimento più recente in ordine di DATA (non ci
 * fidiamo dell'ordine in cui l'API restituisce l'elenco). Usato solo per
 * chi non ha ancora nessuna presenza registrata nella stagione in corso
 * (es. appena tornato da un prestito, infortunato, o trasferito con zero
 * presenze finora) - le statistiche partita da sole non direbbero mai
 * "è qui" se non ha ancora giocato.
 *
 * Nota: la forma esatta della risposta non è stata verificata con una
 * chiamata vera (nessun accesso di rete in questo ambiente) - si basa
 * sullo schema documentato di api-football. Il controllo difensivo sotto
 * (ritorna null se i campi attesi non ci sono) evita che una sorpresa
 * nella forma della risposta rompa il resto del sync, ma vale la pena
 * controllare l'esito del primo lancio vero con attenzione.
 */
async function fetchCurrentClub(playerId, budget) {
  try {
    if (budget) budget.remaining--; // conta la chiamata anche se poi fallisce: prima non veniva contata e il passo poteva durare ore senza tetto
    const response = await apiGet("/transfers", { player: playerId }, budget);
    const transfers = response?.[0]?.transfers;
    if (!Array.isArray(transfers) || transfers.length === 0) return null;
    const withDates = transfers.filter((t) => t?.date && t?.teams?.in?.name);
    if (withDates.length === 0) return null;
    const sorted = withDates.slice().sort((a, b) => new Date(a.date) - new Date(b.date));
    const last = sorted[sorted.length - 1];
    return { club: last.teams.in.name, date: last.date };
  } catch (err) {
    console.warn(`  Trasferimenti non recuperati per il giocatore ${playerId}: ${err.message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Risoluzione degli ID numerici dei campionati (scoperti, non indovinati)
// ---------------------------------------------------------------------------

async function resolveLeagueApiIds(budget, leagueIds) {
  for (const league of getActiveLeagues()) {
    if (leagueIds && leagueIds[league.id]) { league.numericId = leagueIds[league.id]; continue; } // già risolto in un run precedente, salvato nel progresso
    if (league.numericId) continue;
    if (budget.remaining <= 0) return;
    try {
      const results = await apiGet("/leagues", { name: league.apiName, country: league.country }, budget);
      budget.remaining--;
      if (!results || results.length === 0) {
        console.warn(`  ! Campionato non trovato: "${league.apiName}" (${league.country}) - verrà saltato`);
        continue;
      }
      league.numericId = results[0].league.id;
      if (leagueIds) leagueIds[league.id] = league.numericId;
      console.log(`  -> ${league.apiName} (${league.country}) = id campionato ${league.numericId}`);
    } catch (err) {
      console.warn(`  ! Errore risolvendo "${league.apiName}" (${league.country}): ${err.message}`);
      if (err.isQuotaExceeded) return; // quota esaurita: inutile provare gli altri campionati
    }
  }
}

// ---------------------------------------------------------------------------
// Trova, tra i campionati configurati, quello che corrisponde a una riga di
// statistiche restituita dall'API (per nome E paese: vedi il commento sulla
// collisione Italia/Brasile "Serie A" più sopra).
// ---------------------------------------------------------------------------

// Alcuni campionati vengono riportati con piccole variazioni di spelling a
// seconda della stagione (es. "1. Bundesliga" invece di "Bundesliga" -
// prefisso burocratico usato per distinguerla dalla "2. Bundesliga", non
// sempre presente). Un confronto ESATTO farebbe sfuggire quelle stagioni,
// che finirebbero trattate come campionato "non tracciato" a sé - bug reale
// trovato dall'utente: la carriera al Werder Bremen usciva spezzata in più
// tappe che si sovrapponevano negli anni, invece di una sola tappa continua.
function normalizeLeagueName(name) {
  return (name || "").replace(/^1\.\s*/i, "").trim().toLowerCase();
}
function matchLeague(name, country) {
  const norm = normalizeLeagueName(name);
  return LEAGUES_TO_SYNC.find((l) => normalizeLeagueName(l.apiName) === norm && l.country === country);
}

// ---------------------------------------------------------------------------
// Fonde una riga di risposta di /players (un giocatore, con le sue statistiche
// per quella stagione/campionato) dentro la mappa accumulata di tutti i
// giocatori scoperti finora.
// ---------------------------------------------------------------------------

function mergePlayerEntry(playersMap, entry, season) {
  const p = entry.player;
  if (!p || !p.id) return;

  // Il campo "name" di API-Football è spesso abbreviato (es. "L. Messi"); il
  // nome per esteso, quando disponibile, si ricostruisce da firstname +
  // lastname. Ricalcolato a OGNI passaggio (non solo alla prima creazione)
  // così un giocatore già salvato con il nome abbreviato in una sincronizzazione
  // precedente si autocorregge al prossimo run, senza dover ripartire da zero.
  const fullName = [p.firstname, p.lastname].filter(Boolean).join(" ").trim();
  const bestName = fullName || p.name;
  const birthYear = p.birth?.date ? Number(p.birth.date.slice(0, 4)) : null;

  let rec = playersMap.get(p.id);
  if (!rec) {
    rec = {
      id: p.id,
      name: bestName,
      nationality: p.nationality || null,
      birthYear,
      isGK: false,
      // Non aggreghiamo più qui per club+campionato: salviamo ogni stagione
      // come riga a sé. Il raggruppamento in tappe di carriera avviene solo
      // in finalizeCareer(), in ordine cronologico vero - così un prestito
      // (stessa squadra, ma con un'interruzione nel mezzo) risulta in tappe
      // separate invece di un unico blocco che nasconde l'interruzione.
      seasonRecords: [], // { season, club, league, leagueRaw, country, apps, goals }
      trophies: null,
      trophiesFetched: false,
      // true solo dopo il recupero COMPLETO della carriera (tutte le stagioni,
      // non solo i campionati che spazzoliamo) - fatto una volta sola, mai più.
      careerBackfilled: false,
      // Stagione per cui abbiamo già controllato la squadra attuale via
      // /transfers (vedi fetchCurrentClub) - evita di richiamare l'API ogni
      // singolo run per chi non ha trasferimenti recenti da trovare.
      currentClubCheckedSeason: null
    };
    playersMap.set(p.id, rec);
  } else {
    if (fullName) rec.name = fullName; // aggiorna anche un record già esistente, se ora abbiamo il nome per esteso
    if (birthYear && !rec.birthYear) rec.birthYear = birthYear;
  }

  // Un giocatore già arricchito con la carriera COMPLETA (fetchFullCareer)
  // ha già tutte le stagioni FINO A QUEL MOMENTO, in qualunque campionato
  // tracciato - riaggiungerle da qui rischierebbe di contare due volte la
  // stessa stagione (dedupedSeasonRecords somma le righe con la stessa
  // chiave). MA bloccare ogni aggiornamento futuro per sempre è sbagliato:
  // una stagione NUOVA (es. un trasferimento avvenuto dopo l'arricchimento,
  // mai vista prima) deve comunque passare, altrimenti un giocatore
  // arricchito prima di cambiare squadra resta bloccato per sempre alla
  // squadra vecchia (bug reale trovato: Pietro Comuzzo, passato dalla
  // Fiorentina al Torino a luglio 2026, mai aggiornato nonostante due mesi
  // di sync successivi, perché arricchito con la carriera completa prima
  // del trasferimento). Il nome/anno di nascita sopra si aggiornano
  // comunque in ogni caso.
  const alreadyHasThisSeason = rec.careerBackfilled && (rec.seasonRecords || []).some((r) => r.season === season);
  if (alreadyHasThisSeason) return;

  const statsList = entry.statistics || [];
  statsList.forEach((s) => {
    const leagueMeta = matchLeague(s.league?.name, s.league?.country);
    if (!leagueMeta) return; // coppa, amichevole, nazionale, o campionato non tracciato: scartato di proposito

    const apps = s.games?.appearences || 0;
    if (apps === 0) return;

    const club = s.team?.name || "Squadra sconosciuta";
    // Bug reale trovato dall'audit: la fonte dati a volte etichetta una
    // partita di squadra giovanile come se fosse nel campionato vero (es.
    // "Cesena U19" segnato come Serie A) - il solo controllo sul nome del
    // campionato (sopra) non basta, serve controllare anche la squadra.
    if (YOUTH_OR_NATIONAL_TEAM_PATTERN.test(club) || NATION_NAMES.has(club.trim().toLowerCase())) return;

    const isGK = s.games?.position === GK_POSITION;
    if (isGK) rec.isGK = true;

    const goals = s.goals?.total || 0;
    // Per i portieri: se l'API non riporta i gol subiti, teniamo null
    // invece di forzare a zero - altrimenti "dato mancante" e "zero vero"
    // diventano indistinguibili per sempre una volta salvati (bug reale
    // trovato: un portiere mostrava "0 gol subiti" identico in OGNI tappa
    // di tutta la carriera, evidentemente il dato mancante travestito da
    // zero, non un vero record di imbattibilità).
    const concededRaw = s.goals?.conceded;
    const conceded = concededRaw === null || concededRaw === undefined ? null : concededRaw;

    rec.seasonRecords.push({ season, club, league: leagueMeta.id, leagueRaw: null, country: null, apps, goals: isGK ? conceded : goals });
  });
}

/**
 * Unisce eventuali righe duplicate (stessa stagione+club arrivata più di
 * una volta, di qualunque campionato) e ordina per stagione: passo
 * preliminare comune sia a totalApps() sia a finalizeCareer(), così
 * restano sempre coerenti tra loro.
 */
// Senza questa normalizzazione, lo stesso club scritto in due modi diversi
// (es. "Argentinos JRS" e "Argentinos Juniors", trovati entrambi per lo
// stesso giocatore nello stesso anno) non si fondono MAI in dedupedSeason
// Records, né vengono riconosciuti come continuazione l'uno dell'altro in
// finalizeCareer - risultando in tappe duplicate con anni sovrapposti.
// Stessa lista di alias già verificata in verify-against-wikipedia.mjs
// (lì serve per confrontare i nostri dati con Wikipedia; qui serve per
// unire i nostri dati CON SE STESSI).
const CLUB_ALIASES = new Map([
  ["qpr", "queens park rangers"],
  ["bayern munchen", "bayern munich"],
  ["wolves", "wolverhampton wanderers"],
  ["olympiakos piraeus", "olympiacos"],
  ["athletic club", "athletic bilbao"],
  ["vitoria sc", "vitoria guimaraes"],
  ["sheffield utd", "sheffield united"],
  ["atletico mg", "atletico mineiro"],
  ["tsv 1860 munchen", "1860 munich"],
  ["1899 hoffenheim", "tsg hoffenheim"],
  ["sparta praha", "sparta prague"],
  ["fk crvena zvezda", "red star belgrade"],
  ["cfr 1907 cluj", "cfr cluj"],
  ["uniao de leiria", "uniao leiria"],
  ["legia warszawa", "legia warsaw"],
  ["los angeles galaxy", "la galaxy"],
  ["athletic club ii", "bilbao athletic"],
  ["celta de vigo ii", "celta ii"],
  ["pacos ferreira", "pacos de ferreira"],
  ["bayern munchen ii", "bayern munich ii"],
  ["olympique lyonnais ii", "lyon ii"],
  ["gazelec fc ajaccio", "gazelec ajaccio"],
  ["st truiden", "sint truiden"],
  ["atletico paranaense", "athletico paranaense"],
  ["psg ii", "paris saint germain ii"],
  ["borussia mgladbach ii", "borussia monchengladbach ii"],
  ["sevilla atletico", "sevilla ii"],
  ["vitoria de guimaraes", "vitoria guimaraes"],
  ["slavia praha", "slavia prague"],
  ["austria vienna", "austria wien"],
  ["rapid vienna", "rapid wien"],
  ["u madeira", "uniao madeira"],
  ["uanl", "tigres uanl"],
  ["inter milan", "inter"],
  ["betis", "real betis"],
  ["roma", "as roma"],
  ["unam", "u n a m pumas"],
  ["el mokawloon", "al mokawloon"],
  ["universidad catolica", "u catolica"],
  ["club libertad", "libertad asuncion"],
  // Trovato oggi, sullo stesso giocatore nello stesso anno:
  ["argentinos jrs", "argentinos juniors"],
  // Lichtsteiner: la fonte dati dice "Grasshoppers", Wikipedia "Grasshopper"
  ["grasshopper", "grasshoppers"],
  ["grasshopper club zurich", "grasshoppers"],
  ["gc zurich", "grasshoppers"]
]);
const LETTER_FIXES = { "ø": "o", "æ": "ae", "œ": "oe", "ł": "l", "đ": "d", "ð": "d", "þ": "th", "ß": "ss" };
function normClub(s) {
  let base = (s || "")
    .toLowerCase()
    .replace(/[øæœłđðþß]/g, (c) => LETTER_FIXES[c])
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`´]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  base = base.replace(/ b$/, " ii");
  return CLUB_ALIASES.get(base) || base;
}

// Toglie le parentesi vuote lasciate dal markup di Wikipedia (es. "Milan
// Futuro ()") e gli spazi doppi.
function cleanClubName(name) {
  return String(name || "")
    // Resti di codice di Wikipedia: "{{ill|Fanna BK|sv" è Fanna BK, "Team Bury{{efn" è
    // Team Bury, "Tapatío[https://…" è Tapatío.
    .replace(/^\{\{(?:ill|interlanguage link)\|([^|}]+).*$/i, "$1")
    .replace(/\{\{.*$/, "").replace(/\[https?:.*$/, "")
    .replace(/\s*\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
}

// Due nomi di club (già normalizzati) sono "lo stesso" se, tolte le sigle
// generiche (fc, ac, sc...) e gli anni di fondazione (1893), restano le stesse
// parole: "FC Schalke 04" e "Schalke 04", "FC Basel 1893" e "FC Basel". Le
// squadre B restano distinte: "Nice II" non è "Nice".
const CLUB_GENERIC_TOKENS = new Set(["fc", "cf", "ac", "sc", "afc", "as", "ss", "sv", "fk", "vfb", "vfl", "tsg", "sk", "cd", "ud", "sd", "rc", "us", "ssc", "club", "de", "the"]);
function clubCore(n) {
  const toks = String(n || "").split(/\s+/).filter(Boolean);
  const kept = toks.filter((t) => !CLUB_GENERIC_TOKENS.has(t) && !/^(18|19)\d\d$/.test(t));
  return (kept.length > 0 ? kept : toks).join(" ");
}
function clubsMatchLoose(a, b) {
  if (!a || !b) return false;
  return a === b || clubCore(a) === clubCore(b);
}

const clubNames = createClubUnifier(normClub, clubsMatchLoose, (club, parent) => {
  const p = reserveParent(club);
  return p !== null && isParentClub(p, parent);
});

const UNKNOWN_CLUB = "Squadra sconosciuta";

function dedupedSeasonRecords(rec){
  const byKey = new Map();
  const allRecords = (rec.seasonRecords || []).map((r) => {
    const club = r.club && cleanClubName(r.club);
    return club === r.club ? r : { ...r, club: club || UNKNOWN_CLUB };
  });
  const namedRecords = allRecords.filter((r) => r.club !== UNKNOWN_CLUB);
  // Una tappa senza nome del club non serve a nessuno in un quiz: la
  // scartiamo, salvo se è l'unica cosa che abbiamo.
  (namedRecords.length > 0 ? namedRecords : allRecords).forEach((r) => {
    // Chiave semplice: solo stagione+club, senza il campionato. Le coppe/
    // nazionali sono già escluse a monte (isLikelyDomesticLeague), quindi
    // quello che resta per un club in una stagione è quasi sempre un'unica
    // vera competizione - separarle ulteriormente per campionato causava il
    // bug trovato con Tonali (due righe Newcastle 2023 non fuse perché una
    // fonte aveva l'id interno risolto e l'altra no, con leagueRaw diverso).
    const normalizedClub = normClub(r.club);
    const key = r.blockToYear != null
      ? "block|" + r.season + "-" + r.blockToYear + "|" + normalizedClub
      : r.season + "|" + normalizedClub;
    let existing = byKey.get(key);
    if (!existing) {
      existing = {
        season: r.season, club: cleanClubName(r.club), league: r.league || null,
        leagueRaw: r.leagueRaw || null, country: r.country || null,
        // Una tappa di Wikipedia senza presenze note resta "non disponibili", non 0.
        apps: r.blockToYear != null && r.apps == null ? null : 0,
        goals: r.blockToYear != null && r.apps == null ? null : 0,
        blockToYear: r.blockToYear ?? null, source: r.source || null,
        ...(r.afterLoan ? { afterLoan: r.afterLoan } : {}), ...(r.renamed ? { renamed: true } : {})
      };
      byKey.set(key, existing);
    }
    existing.apps = (existing.apps == null && r.apps == null) ? null : (existing.apps || 0) + (r.apps || 0);
    existing.goals = (existing.goals == null && r.goals == null) ? null : (existing.goals || 0) + (r.goals || 0);
    // Se questa riga ha l'id interno risolto e quella "capofila" no,
    // lo aggiorniamo - altrimenti il filtro per campionato nel gioco
    // perderebbe questa tappa anche se ora è correttamente unita.
    if (r.league && !existing.league) existing.league = r.league;
  });
  let records = Array.from(byKey.values());

  // Carriera di Wikipedia (se la conosciamo): serve per ordinare i club che
  // compaiono nello stesso anno e per allungare i blocchi storici.
  const wikiEntries = Array.isArray(rec.wikiEntries) ? rec.wikiEntries : [];
  // Posizione, nella carriera di Wikipedia, della tappa a cui appartiene la
  // riga. Conta solo la tappa dello STESSO club i cui anni comprendono la
  // stagione (un club può comparire più volte: es. Pescara prima come
  // prestito nel 2011 e poi di nuovo nel 2025 - la prima comparsa non vale
  // per la riga del 2025). Se nessuna tappa combacia, null: valgono le
  // euristiche di sempre.
  const wikiPlace = (r) => {
    if (wikiEntries.length === 0) return null;
    const n = normClub(r.club);
    let best = null;
    wikiEntries.forEach((e, i) => {
      if (!clubsMatchLoose(normClub(e.team), n)) return;
      if (!(e.from <= r.season + 1 && e.to >= r.season)) return;
      const dist = Math.abs(e.from - r.season);
      if (!best || dist < best.dist) best = { i, dist };
    });
    return best ? best.i : null;
  };
  const wikiIndex = (r) => {
    if (!r.afterLoan) return wikiPlace(r);
    // Rientro da un prestito: viene subito dopo la tappa del prestito.
    const loan = wikiPlace({ club: r.afterLoan, season: r.season });
    return loan == null ? wikiPlace(r) : loan + 0.5;
  };

  // Un blocco storico di Wikipedia che copre anni in cui abbiamo già righe
  // normali dello stesso club: i totali di Wikipedia comprendono quelle
  // presenze, quindi le righe normali vengono assorbite dal blocco (casi:
  // Lichtsteiner, "Grasshopper" con 79 presenze e "Grasshoppers" con 26;
  // Ballo-Touré, "Paris Saint-Germain B" e "PSG II"). Prima il blocco viene
  // allungato fino alla fine vera della tappa su Wikipedia, se nessun altro
  // club occupa quegli anni. Se invece le righe normali hanno più presenze
  // del blocco, è il blocco a essere ridondante e viene tolto.
  {
    const drop = new Set(), early = [];
    const rangeOf = (r) => [r.season, r.blockToYear ?? r.season];
    records.filter((r) => r.blockToYear != null).forEach((b) => {
      const nb = normClub(b.club);
      const insideOf = () => records.filter((r) => r.blockToYear == null && !drop.has(r) && normClub(r.club) === nb && r.season >= b.season && r.season <= b.blockToYear);
      if (insideOf().length === 0) return;
      const we = wikiEntries.find((e) => normClub(e.team) === nb && e.from <= b.season && e.to > b.blockToYear);
      if (we) {
        const conflict = records.some((r) => {
          if (r === b || drop.has(r) || normClub(r.club) === nb) return false;
          const [f, t] = rangeOf(r);
          return t >= b.blockToYear + 1 && f <= we.to - 1;
        });
        if (!conflict) b.blockToYear = we.to;
      }
      const inside = insideOf();
      const sumApps = inside.reduce((x, r) => x + (r.apps || 0), 0);
      if (b.apps != null && sumApps <= b.apps) {
        inside.forEach((r) => drop.add(r));
        b.stretch = inside.some((r) => r.renamed);
        const played = inside.find((r) => r.league);
        if (b.stretch && !b.league && played) { b.league = played.league; b.leagueRaw = played.leagueRaw; b.country = played.country; }
        b.keepTo = Math.max(...inside.map((r) => r.season)); // fin qui abbiamo righe nostre: non va accorciato prima
        // La nostra ultima stagione finisce l'anno dopo: 74 presenze in due stagioni sono possibili, in una no (Bunjaku, Erfurt);
        // e chi è rimasto nella squadra dopo l'ultimo mercato ci arriva all'anno dopo (Javi Martínez, Al Bidda).
        if (b.stretch && (b.apps > 70 * Math.max(1, b.blockToYear - b.season) || inside.some((r) => r.source === "transfers" && r.season === b.keepTo))) b.blockToYear = Math.max(b.blockToYear, b.keepTo + 1);
      }
      else {
        drop.add(b);
        // Il club l'aveva già prima delle nostre righe: quegli anni non spariscono (Oliver Christensen, OB dal 2016).
        const first = inside.reduce((x, r) => (r.season < x.season ? r : x));
        const busy = records.some((r) => r !== b && r.season < first.season && (r.blockToYear ?? r.season) >= b.season);
        if (first.renamed && first.season > b.season && !busy) early.push({ ...first, season: b.season, apps: 0, goals: 0 });
      }
    });
    if (drop.size > 0) records = records.filter((r) => !drop.has(r)).concat(early);
  }

  // Wikipedia scrive l'anno in cui finisce la tappa ("Milan Futuro 2024-2025",
  // "Le Havre 2025" = gennaio 2025), noi contiamo le stagioni dall'anno
  // d'inizio (Le Havre = 2024). Se, secondo l'ordine di Wikipedia, un club
  // SUCCESSIVO cade dentro gli anni di un blocco, il blocco viene accorciato
  // fino a quell'anno: niente "2024-2025 Milan Futuro" seguito da "2024 Le Havre".
  if (wikiEntries.length > 0) {
    records.filter((r) => r.blockToYear != null).forEach((b) => {
      const ib = wikiIndex(b);
      if (ib == null) return;
      const nb = normClub(b.club);
      let cut = null;
      records.forEach((r) => {
        if (r === b || normClub(r.club) === nb) return;
        if (r.season < b.season || r.season > b.blockToYear) return;
        const parentTeam = reserveParent(b.club) !== null && isParentClub(reserveParent(b.club), r.club);
        if (b.keepTo != null && !parentTeam && (r.blockToYear ?? r.season) < b.keepTo) return;
        const ir = wikiIndex(r);
        if (ir == null || ir <= ib) return;
        if (cut == null || r.season < cut) cut = r.season;
      });
      if (cut == null) return;
      // Se dopo il taglio nessun club copre gli anni tolti, resterebbe un vuoto:
      // meglio il blocco intero (Jota, Celta B 2010-2012 con 4 presenze in prima squadra nel 2010).
      let reach = Math.max(b.season, cut);
      const after = records.filter((r) => r !== b && r.season >= b.season).sort((x, y) => x.season - y.season);
      // Un club di una sola stagione, nello stesso anno del blocco, viene mostrato con un anno solo.
      const oneYear = (r) => r.season === b.season && !records.some((x) => x !== r && normClub(x.club) === normClub(r.club) && (x.season > r.season || x.season === r.season - 1));
      after.forEach((r) => { if (r.season <= reach + 1) reach = Math.max(reach, r.blockToYear ?? (oneYear(r) ? r.season : r.season + 1)); });
      // Prima squadra dello stesso club con una stagione senza presenze in mezzo:
      // è una permanenza sola, copre anche quella (Arribas, Real Madrid 2020 e 2022).
      const parent = reserveParent(b.club);
      if (parent !== null) {
        const first = after.filter((r) => isParentClub(parent, r.club));
        first.forEach((r, i) => {
          const next = first[i + 1];
          if (next && r.season <= reach + 1 && !after.some((o) => !first.includes(o) && o.season > r.season && o.season < next.season)) reach = Math.max(reach, next.season + 1);
        });
      }
      if (reach >= b.blockToYear) b.blockToYear = Math.max(b.season, cut);
    });
    // Il blocco comprende una nostra stagione, scritta con l'altro nome del club, che finisce l'anno dopo: se quell'anno è libero, arriva fin lì.
    records.filter((r) => r.stretch && r.keepTo === r.blockToYear).forEach((b) => {
      if (records.some((r) => r.season > b.season) && !records.some((r) => r !== b && r.season <= b.blockToYear + 1 && (r.blockToYear ?? r.season + 1) > b.blockToYear)) b.blockToYear++;
    });
    // un blocco ridotto a un solo anno resta un blocco, ma senza "fine" separata
    records.forEach((r) => { if (r.blockToYear != null && r.blockToYear === r.season) r.blockToYear = r.season; });
  }

  // Chi giocava già per quel club l'anno prima, per ogni stagione - serve
  // per ordinare bene i pareggi (vedi sotto).
  const clubsBySeason = new Map();
  records.forEach((r) => {
    if (!clubsBySeason.has(r.season)) clubsBySeason.set(r.season, new Set());
    clubsBySeason.get(r.season).add(normClub(r.club));
  });
  const wasContinuing = (r) => {
    const prev = clubsBySeason.get(r.season - 1);
    return !!(prev && prev.has(normClub(r.club)));
  };
  const willContinue = (r) => {
    const next = clubsBySeason.get(r.season + 1);
    return !!(next && next.has(normClub(r.club)));
  };

  // Marchiamo le tappe rimaste in un vero pareggio: stesso anno, più club,
  // e NESSUNO dei due indizi (proseguiva prima / prosegue dopo) le
  // distingue - un prestito a gennaio tra due club che non abbiamo mai
  // visto altrove nei nostri dati (caso reale: Simon Sohm, Fiorentina e
  // Bologna entrambi "solo 2025", senza nulla prima né dopo). In questi
  // casi non sappiamo chi viene prima con certezza, quindi la useremo per
  // mostrare l'anno nudo invece di un intervallo che finge una
  // precisione che non abbiamo.
  clubsBySeason.forEach((clubs, season) => {
    if (clubs.size < 2) return;
    const tied = records.filter((r) => r.season === season && clubs.has(normClub(r.club)));
    const anyDecisive = tied.some((r) => wasContinuing(r) || willContinue(r));
    if (!anyDecisive) tied.forEach((r) => { r.ambiguousYear = true; });
  });

  return records.sort((a, b) => {
    if (a.season !== b.season) return a.season - b.season;
    // Se conosciamo la carriera di Wikipedia, l'ordine dei club nello stesso
    // anno è quello di Wikipedia (caso Noa Lang: Napoli, poi Galatasaray in
    // prestito, poi di nuovo Napoli - le euristiche sotto li avrebbero
    // messi al contrario).
    const wa = wikiIndex(a), wb = wikiIndex(b);
    if (wa != null && wb != null && wa !== wb) return wa - wb;
    // Stesso anno, due club diversi (trasferimento a metà stagione, con
    // calendari di campionati diversi che si sovrappongono): il club che
    // proseguiva già dall'anno prima va mostrato per primo, quello nuovo
    // dopo - altrimenti sembra un pendolo tra due club che non è mai
    // successo, solo perché la fonte dati li restituisce in quell'ordine.
    const aCont = wasContinuing(a), bCont = wasContinuing(b);
    if (aCont && !bCont) return -1;
    if (bCont && !aCont) return 1;
    // Nessuno dei due proseguiva dall'anno prima (entrambi nuovi per il
    // giocatore): guardiamo avanti invece che indietro. Chi NON prosegue
    // anche l'anno dopo era di passaggio breve, quindi viene prima; chi
    // prosegue anche dopo è arrivato per restare, quindi viene dopo (caso
    // reale: Carmona, O'Higgins solo nel 2008 poi Reggina fino al 2009 -
    // l'ordine vero è O'Higgins poi Reggina).
    const aWill = willContinue(a), bWill = willContinue(b);
    if (!aWill && bWill) return -1;
    if (!bWill && aWill) return 1;
    return 0; // nessuna preferenza chiara: manteniamo l'ordine originale (sort stabile)
  });
}

function totalApps(rec) {
  return dedupedSeasonRecords(rec).reduce((sum, r) => sum + r.apps, 0);
}

// ---------------------------------------------------------------------------
// Squadre riserve (B, C, II, III, U21/U23, Jong, Castilla, Next Gen...).
// Restituisce il nome normalizzato della PRIMA squadra a cui appartiene la
// riserva, oppure null se il club non è una riserva.
// ---------------------------------------------------------------------------
const NOT_A_RESERVE = new Set([
  "willem ii",         // è il nome vero del club di Tilburg
  "cska 1948 sofia ii" // il CSKA 1948 è un club diverso dal CSKA Sofia
]);
const RESERVE_PARENTS = new Map([ // riserve con un nome tutto loro
  ["bilbao athletic", "athletic bilbao"],
  ["fabril", "deportivo la coruna"],
  ["valencia mestalla", "valencia"],
  ["deportivo aragon", "real zaragoza"],
  ["club nxt", "club brugge"],
  // riserve il cui nome abbrevia o cambia quello della prima squadra
  ["brest ii", "stade brestois 29"],
  ["eintracht braunschw ii", "eintracht braunschweig"],
  ["1860 munchen ii", "1860 munich"],
  ["karlsruhe ii", "karlsruher"],
  ["sporting kc ii", "sporting kansas city"],
  ["new york rb ii", "new york red bulls"]
]);
const RESERVE_SUFFIX = / (ii|iii|b|c|2|u ?(?:1[5-9]|2[0-3])|reserves?|amateure?|castilla|futuro|next gen(?: .*)?)$/;
function reserveParent(club) {
  const n = normClub(cleanClubName(String(club || "").replace(/\{\{.*$/, "")));
  if (NOT_A_RESERVE.has(n)) return null;
  if (RESERVE_PARENTS.has(n)) return RESERVE_PARENTS.get(n);
  const base = n.startsWith("jong ") ? n.slice(5) : n.replace(RESERVE_SUFFIX, "");
  return base && base !== n ? normClub(base) : null;
}
// "angers sco" (da "Angers SCO II") e "angers" sono lo stesso club: tolte le
// sigle generiche, le parole di un nome devono essere tutte nell'altro.
function isParentClub(parent, club) {
  if (reserveParent(club) !== null) return false;
  const n = normClub(club);
  if (n === parent) return true;
  // Non clubCore(): toglierebbe "1860", e il Monaco 1860 diventerebbe il Bayern.
  const words = (x) => x.split(" ").filter((t) => !CLUB_GENERIC_TOKENS.has(t) || x === t);
  const a = words(parent), b = words(n);
  if (!a.length || !b.length) return false;
  const [small, big] = a.length <= b.length ? [a, b] : [b, a];
  return small.every((t) => big.includes(t));
}

// Chi è già in prima squadra resta "della prima squadra": le tappe nella
// riserva dello STESSO club che vengono DOPO la prima tappa in prima squadra
// non si mostrano, MA SOLO se non lasciano anni vuoti (richieste dell'utente):
//   - prima squadra, riserva, prima squadra: la riserva sparisce e le due
//     parti tornano una tappa sola (Yamal, Barcellona);
//   - la riserva sparisce anche se in quelle stagioni il giocatore ha già
//     un'altra squadra (Fàbregas, Monaco: 2021 in entrambe);
//   - altrimenti resta (ritorno alla riserva dopo un'altra squadra).
// Resta sempre la riserva giocata PRIMA di arrivare in prima squadra, tagliata
// all'anno di arrivo (sempre senza lasciare vuoti), e quella di un club in cui il giocatore non è mai stato
// in prima squadra. Lavora sulle tappe, a ogni costruzione dei dati:
// raw-players.json non cambia.
function hideReserveAfterFirstTeam(stints) {
  // Ultima stagione occupata: il blocco ha l'anno finale mostrato.
  const lastSeason = (s) => (s.isBlock ? Math.max(s.minYear, s.maxYear - 1) : s.maxYear);
  const info = stints.map((s, i) => {
    const parent = reserveParent(s.club);
    const firstIdx = parent === null ? -1 : stints.findIndex((f) => isParentClub(parent, f.club));
    return { parent, firstIdx, late: firstIdx >= 0 && firstIdx < i };
  });
  // Una tappa in pareggio (ambiguousYear) o un blocco di un anno solo mostrano
  // un anno secco, non una stagione: non coprono quella della riserva.
  const isPoint = (s) => s.minYear === s.maxYear && (s.isBlock || s.ambiguousYear);
  const isCoveredSeason = (y, self) => stints.some((o, k) => k !== self && !info[k].late && !isPoint(o) && y >= o.minYear && y <= lastSeason(o));
  // Prima squadra dello stesso club sia prima sia dopo (con in mezzo solo
  // riserve): le due parti si uniranno, quindi nessun anno resta vuoto.
  const isBetweenFirstTeam = (i) => {
    let a = i - 1, b = i + 1;
    while (a >= 0 && info[a].late) a--;
    while (b < stints.length && info[b].late) b++;
    const prev = stints[a], next = stints[b];
    return !!prev && !!next && !prev.isBlock && !next.isBlock && normClub(prev.club) === normClub(next.club)
      && isParentClub(info[i].parent, prev.club) && next.minYear >= prev.maxYear;
  };
  const hide = stints.map((s, i) => {
    if (!info[i].late) return false;
    if (isBetweenFirstTeam(i)) return true;
    for (let y = s.minYear; y <= lastSeason(s); y++) if (!isCoveredSeason(y, i)) return false;
    return true;
  });

  const out = [];
  let hidden = []; // riserve tolte dopo l'ultima tappa tenuta
  stints.forEach((s, i) => {
    if (hide[i]) { hidden.push(s); return; }
    if (info[i].firstIdx > i) {
      // blocco: maxYear è già l'anno mostrato; tappa normale: si mostra maxYear + 1
      const from = stints[info[i].firstIdx].minYear;
      const lastYear = Math.max(s.minYear, s.isBlock ? from : from - 1);
      let canTrim = s.maxYear > lastYear;
      for (let y = Math.max(from, s.minYear + 1); canTrim && y <= lastSeason(s); y++) canTrim = isCoveredSeason(y, i);
      out.push(canTrim ? { ...s, maxYear: lastYear } : s);
      hidden = [];
      return;
    }
    const last = out[out.length - 1];
    if (hidden.length && last && !last.isBlock && !s.isBlock && normClub(last.club) === normClub(s.club) && s.minYear >= last.maxYear) {
      // Il campionato è quello della parte con più presenze, ma uno dei
      // campionati del gioco vince sempre: senza, il giocatore sparirebbe dal
      // mazzo (Heinz Müller, Mainz). Vale anche se la fonte l'ha segnato
      // sulla riserva (Naki, St. Pauli II in Bundesliga).
      const byApps = [last, s].sort((a, b) => b.apps - a.apps);
      const main = byApps.find((x) => x.league) || hidden.find((x) => x.league) || byApps[0];
      out[out.length - 1] = {
        ...byApps[0], league: main.league, leagueRaw: main.leagueRaw, country: main.country,
        minYear: last.minYear, maxYear: s.maxYear,
        apps: last.apps + s.apps, goals: last.goals + s.goals, ambiguousYear: false
      };
    } else out.push(s);
    hidden = [];
  });
  return out;
}

// Su Wikipedia una permanenza con un prestito in mezzo è UNA riga ("Milan
// 1995-2013, 344 presenze") seguita dal prestito, ma noi ne avevamo salvato
// solo la parte prima del prestito, con il totale intero: Ambrosini risultava
// al Milan nel 1995-1997 con 344 presenze, poi un vuoto fino al 2005. Qui la
// tappa dopo il prestito riparte da quando il prestito finisce e prende il
// totale; la parte prima, di cui non conosciamo le presenze, resta senza.
const CLUB_SUFFIXES = /^( (wanderers|city|town|county|united|utd|albion|rovers|hotspur|calcio|cf|fc|1[89]\d\d))+$/;
const CLUB_PREFIXES = /^((1|f c|fc|fsv|sc|sv|vfl|vfb|tsv|ac|as|cf|cd|ud|rc|ssc|us|afc) )+$/;
function isSameClubName(a, b) {
  const x = normClub(a), y = normClub(b);
  if (clubsMatchLoose(x, y) || clubNames.isSame(a, b)) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return (long.startsWith(short + " ") && CLUB_SUFFIXES.test(long.slice(short.length)))
    || (long.endsWith(" " + short) && CLUB_PREFIXES.test(long.slice(0, long.length - short.length)));
}

// La stessa permanenza, per Wikipedia una riga sola, spezzata in due tappe
// vicine senza altri club in mezzo (Fernandinho, Shakhtar 2005-2006 con il
// totale di 184 e poi 2009-2013): diventa una sola tappa.
function joinSplitSpells(stints, wikiEntries) {
  for (let i = 0; i < stints.length - 1; ) {
    const a = stints[i], b = stints[i + 1];
    const bEnd = b.isBlock ? b.maxYear : b.maxYear + 1;
    const own = a.isBlock && !b.isBlock ? wikiEntries.filter((e) => isSameClubName(e.team, b.club) && isSameClubName(a.club, b.club)) : [];
    const e = own.find((x) => x.from <= a.minYear + 1 && x.to >= bEnd - 1 && x.to > x.from);
    if (!e || e.apps == null || e.apps < (b.apps || 0)) { i++; continue; }
    // La prima parte può essere un prestito a sé, con le sue presenze (Eto'o, Mallorca 13 + 120).
    const loan = own.find((x) => x !== e && x.isLoan && a.apps != null && x.apps === a.apps);
    stints.splice(i, 2, { ...b, minYear: a.minYear, apps: e.apps + (loan ? a.apps : 0), goals: loan ? (a.goals || 0) + (e.goals || 0) : e.goals ?? b.goals, ambiguousYear: false });
  }
}

function fillReturnFromLoan(stints, wikiEntries) {
  if (wikiEntries.length === 0) return;
  for (let k = 2; k < stints.length; k++) {
    const back = stints[k];
    let i = k - 1;
    while (i >= 0 && !isSameClubName(stints[i].club, back.club)) i--;
    if (i < 0 || i === k - 1) continue;
    const before = stints[i];
    if (!(before.isBlock || before.ownPart) || back.isBlock) continue;
    const own = wikiEntries.filter((e) => isSameClubName(e.team, back.club));
    const line = own.find((e) => !e.isLoan && e.from <= before.maxYear && (e.from >= before.minYear - 1 || e.apps === before.apps));
    // Se il ritorno ha una riga sua, è un'altra permanenza: ognuna ha il suo totale.
    if (!line || own.some((e) => e !== line && e.from <= back.minYear + 1 && e.to >= back.minYear)) continue;
    const between = stints.slice(i + 1, k);
    const allLoans = between.every((s) => wikiEntries.some((e) => e.isLoan && clubsMatchLoose(normClub(e.team), normClub(s.club)) && e.from <= s.minYear + 1 && e.to >= s.minYear));
    if (!allLoans) continue;
    const loan = between[between.length - 1];
    const loanEnd = loan.isBlock ? loan.maxYear : loan.maxYear + 1;
    if (back.minYear > loanEnd) back.minYear = loanEnd;
    if (before.apps != null && line.apps === before.apps && before.apps >= (back.apps || 0)) {
      const part = { apps: back.apps, goals: back.goals };
      back.apps = before.apps;
      back.goals = before.goals;
      // Con più prestiti il totale passa all'ultima parte (Osman, Everton).
      before.apps = before.ownPart ? before.ownPart.apps : null;
      before.goals = before.ownPart ? before.ownPart.goals : null;
      back.ownPart = part;
    }
  }
}

// Come sopra, ma dopo il prestito non abbiamo nessuna riga del club: restava un
// vuoto (Rio Ferdinand: "West Ham 1995-1996, 127 presenze", Bournemouth, poi
// Leeds dal 2000). Se il totale non può stare negli anni prima del prestito, il
// giocatore è tornato: la tappa del ritorno copre il vuoto e prende il totale.
function addReturnSpell(stints, wikiEntries) {
  for (let i = 0; i < stints.length - 1; i++) {
    const before = stints[i];
    if (!before.isBlock || before.apps == null || before.apps <= 45 * Math.max(1, before.maxYear - before.minYear)) continue;
    const own = wikiEntries.filter((e) => !e.isLoan && e.apps === before.apps && isSameClubName(e.team, before.club));
    if (own.length !== 1) continue;
    let k = i + 1;
    while (k < stints.length && wikiEntries.some((e) => e.isLoan && isSameClubName(e.team, stints[k].club) && e.from <= stints[k].minYear + 1 && e.to >= stints[k].minYear)) k++;
    if (k === i + 1 || k >= stints.length || isSameClubName(stints[k].club, before.club)) continue;
    const loan = stints[k - 1];
    const loanEnd = loan.isBlock ? loan.maxYear : loan.maxYear + 1;
    if (stints[k].minYear <= loanEnd) continue;
    stints.splice(k, 0, { ...before, minYear: loanEnd, maxYear: stints[k].minYear });
    before.apps = null;
    before.goals = null;
    i = k;
  }
}

function finalizeCareer(rec) {
  rec = clubNames.unifyClubs(rec);
  const records = dedupedSeasonRecords(rec);
  let stints = [];
  const ambiguousSeenInSeason = new Map(); // quante tappe ambigue dello stesso anno abbiamo già aperto

  // Chi occupa ogni anno (qualunque club, blocchi storici compresi) - serve
  // per sapere se un salto di anni allo stesso club è un vero vuoto (nessun
  // altro club nel mezzo) o se in realtà un prestito ci stava in mezzo.
  const clubsBySeason = new Map();
  records.forEach((r) => {
    const from = r.season, to = r.blockToYear ?? r.season;
    for (let y = from; y <= to; y++) {
      if (!clubsBySeason.has(y)) clubsBySeason.set(y, new Set());
      clubsBySeason.get(y).add(normClub(r.club));
    }
  });

  records.forEach((r) => {
    if (r.blockToYear != null) {
      // Blocco storico già aggregato (es. da Wikipedia via
      // apply-wikipedia-fills.mjs): è SEMPRE una tappa a sé, non si fonde
      // mai con quella prima o dopo - i totali arrivano già pronti, non
      // c'è nulla da accumulare stagione per stagione. Chiudiamo anche la
      // catena di continuità: la riga successiva non può "continuare" un
      // blocco, deve sempre aprirne una nuova.
      stints.push({
        club: r.club, league: r.league, leagueRaw: r.leagueRaw, country: r.country,
        minYear: r.season, maxYear: r.blockToYear, apps: r.apps, goals: r.goals,
        repApps: r.apps, isBlock: true
      });
      return;
    }
    const last = stints[stints.length - 1];
    // Basta che sia lo STESSO CLUB in stagioni consecutive per continuare la
    // stessa tappa, anche se il campionato/competizione tracciata cambia
    // (es. retrocessione e poi promozione: Bologna in Serie A, poi Bologna
    // in Serie B - non tracciata di suo - poi di nuovo Bologna in Serie A:
    // è comunque un'unica permanenza al Bologna, non tre). Un prestito vero
    // resta separato lo stesso, perché il club "di mezzo" è diverso
    // (Atalanta, non Bologna) e quindi rompe comunque la continuità. Un
    // blocco storico (isBlock) non è mai un punto di partenza valido per
    // continuare: la tappa successiva deve sempre aprirne una nuova.
    // Un salto di anni allo STESSO club conta comunque come continuazione,
    // se nessun ALTRO club occupa gli anni saltati - rappresenta stagioni
    // senza presenze (es. un infortunio lungo: Koray Günter, Galatasaray,
    // zero presenze nel 2016-17 per la rottura del crociato, ma ancora
    // tesserato lì) in modo onesto, invece di spezzare la tappa in due
    // come se avesse lasciato il club e poi fosse tornato. Un prestito
    // vero resta comunque separato, perché il club "di mezzo" (es.
    // Atalanta) blocca comunque la continuità.
    const noOtherClubInGap = (() => {
      if (!last || r.season <= last.maxYear + 1) return true;
      for (let y = last.maxYear + 1; y < r.season; y++) {
        const clubs = clubsBySeason.get(y);
        if (clubs && clubs.size > 0) return false;
      }
      return true;
    })();
    const isContinuation = last && !last.isBlock && normClub(last.club) === normClub(r.club) && r.season > last.maxYear && noOtherClubInGap
      && !(r.source === "transfers" && r.season > last.maxYear + 1); // la riga "squadra attuale" non deve colmare anni vuoti: ritirato = nessun salto fino a oggi
    if (isContinuation) {
      last.maxYear = r.season;
      last.apps += r.apps;
      last.goals += r.goals;
      last.ambiguousYear = false; // la tappa ora copre più di un anno solo: il segnale di pareggio non ha più senso
      // Per mostrare un solo campionato/livello nella tappa fusa, teniamo
      // quello della stagione con più presenze - il più rappresentativo
      // del tempo passato lì, non necessariamente l'ultimo o il primo.
      if (r.apps > last.repApps) {
        last.repApps = r.apps;
        // Una tappa unita da due nomi non perde il campionato del gioco che aveva.
        if (r.league || !last.league || !rec.unified) {
          last.league = r.league;
          last.leagueRaw = r.leagueRaw;
          last.country = r.country;
        }
      }
    } else {
      // Squadra diversa, O la stessa squadra ma con un'interruzione nel
      // mezzo (es. un prestito e poi il ritorno, con un ALTRO club in
      // mezzo): in ogni caso si apre una NUOVA tappa, non si allunga
      // quella precedente.
      let ambiguousIndex = 0;
      if (r.ambiguousYear) {
        ambiguousIndex = ambiguousSeenInSeason.get(r.season) || 0;
        ambiguousSeenInSeason.set(r.season, ambiguousIndex + 1);
      }
      stints.push({ club: r.club, league: r.league, leagueRaw: r.leagueRaw, country: r.country, minYear: r.season, maxYear: r.season, apps: r.apps, goals: r.goals, repApps: r.apps, ambiguousYear: !!r.ambiguousYear, ambiguousIndex });
    }
  });

  stints = hideReserveAfterFirstTeam(stints);

  // Due tappe CONSECUTIVE dello stesso club, di cui una è un blocco di
  // Wikipedia, sono la stessa permanenza vista da due fonti (caso Tomori:
  // "Chelsea 2015-2016" dai nostri dati e "Chelsea 2016-2017" da Wikipedia,
  // una dopo l'altra). Le uniamo in una sola; le presenze sono quelle del
  // blocco, che è il totale di Wikipedia.
  for (let i = 0; i < stints.length - 1; ) {
    const a = stints[i], b = stints[i + 1];
    const aEnd = a.isBlock ? a.maxYear : a.maxYear + 1;
    if ((a.isBlock || b.isBlock) && normClub(a.club) === normClub(b.club) && b.minYear <= aEnd + (b.apps ? 0 : 1)) { // la stagione nuova, ancora senza presenze, continua la tappa
      const blk = a.isBlock ? a : b;
      const other = a.isBlock ? b : a;
      // Se il blocco ha più presenze della riga normale, le comprende già
      // (Tomori: 17 contro 1); se ne ha meno non può comprenderle e si somma
      // (Chiellini, Livorno: 8 del blocco + 47 della riga = 55).
      const blkIncludes = blk.apps != null && blk.apps >= (other.apps || 0);
      const endShown = Math.max(aEnd, b.isBlock ? b.maxYear : b.maxYear + 1);
      stints.splice(i, 2, {
        ...(a.isBlock ? b : a),
        minYear: Math.min(a.minYear, b.minYear),
        maxYear: Math.max(a.minYear, b.minYear, endShown - 1),
        apps: blkIncludes ? blk.apps : (a.apps || 0) + (b.apps || 0),
        goals: blkIncludes ? blk.goals : (a.goals || 0) + (b.goals || 0),
        isBlock: false, ambiguousYear: false
      });
    } else i++;
  }

  joinSplitSpells(stints, Array.isArray(rec.wikiEntries) ? rec.wikiEntries : []);
  fillReturnFromLoan(stints, Array.isArray(rec.wikiEntries) ? rec.wikiEntries : []);
  addReturnSpell(stints, Array.isArray(rec.wikiEntries) ? rec.wikiEntries : []);
  // Presenze impossibili per la durata (es. 302 in un anno): meglio "non disponibili".
  stints.forEach((s) => {
    if (s.isBlock && s.apps > 70 * Math.max(1, s.maxYear - s.minYear)) { s.apps = null; s.goals = null; }
  });

  clubNames.sameSpelling(stints);

  // Anno di inizio/fine "mostrati" per ogni tappa normale (non blocco):
  // di norma inizio=minYear, fine=maxYear+1 (il vero confine stagionale).
  // Una tappa rimasta in un vero pareggio (vedi sopra) è un caso a parte:
  // mostra solo un anno secco, quindi qui inizio e fine coincidono - non
  // può mai "sporgere" nella tappa successiva.
  const displayed = stints.map((s) => {
    if (s.isBlock) return { start: s.minYear, end: s.maxYear };
    if (s.ambiguousYear && s.minYear === s.maxYear) {
      const y = s.minYear + s.ambiguousIndex;
      return { start: y, end: y };
    }
    return { start: s.minYear, end: s.maxYear + 1 };
  });

  // Controllo generale su OGNI coppia di tappe adiacenti (qualunque sia la
  // causa a monte): se la fine mostrata della prima supera l'inizio
  // mostrato della seconda, tagliamo quella della prima - un giocatore non
  // può risultare in due squadre diverse nello stesso anno. Non tocchiamo
  // mai i blocchi storici (hanno già gli anni veri da Wikipedia) né le
  // tappe rimaste in un vero pareggio (già ridotte a un punto, non possono
  // sporgere). Caso reale trovato: Bandinelli, Empoli "2019–2023" e Spezia
  // "2022–2026" si sovrapponevano di un anno intero pur avendo già
  // l'ordine giusto - il problema non era l'ordine, era il confine.
  for (let i = 0; i < displayed.length - 1; i++) {
    const cur = displayed[i], next = displayed[i + 1];
    if (stints[i].isBlock || (stints[i].ambiguousYear && stints[i].minYear === stints[i].maxYear)) continue;
    if (cur.end > next.start) cur.end = next.start;
  }

  // Tappa ancora in corso secondo Wikipedia: nell'infobox una tappa aperta
  // ("2021–") ha un solo anno, una chiusa ("2025–2026") ne ha due. Vale solo
  // per l'ULTIMA tappa, se è lo stesso club dell'ultima riga di Wikipedia.
  // Serve a mostrare "attuale" (Tomori sì, Ballo-Touré svincolato no).
  // Si guarda l'ULTIMA riga di Wikipedia dello stesso club dell'ultima tappa
  // (non per forza l'ultima in assoluto: con un prestito, il club proprietario
  // sta PRIMA del prestito nell'infobox - caso Gatti, Juventus "2022-" e poi
  // Frosinone in prestito). Il nome può differire un po' tra le fonti
  // (Shaqiri: "FC Basel 1893" e "FC Basel"): basta che uno contenga l'altro.
  let lastIsCurrent = false;
  if (Array.isArray(rec.wikiEntries) && stints.length > 0 && displayed[stints.length - 1].end >= SEASON_RANGE.to - 1) { // chi ha smesso anni fa non ha una squadra attuale
    const b = normClub(stints[stints.length - 1].club);
    const same = rec.wikiEntries.filter((e) => clubsMatchLoose(normClub(e.team), b));
    const wl = same[same.length - 1];
    lastIsCurrent = !!wl && (typeof wl.open === "boolean" ? wl.open : wl.from === wl.to); // open: scritto da applica-trasferimenti.mjs
  }

  return stints.map((s, i) => {
    const out = {
      years: s.isBlock || (s.ambiguousYear && s.minYear === s.maxYear)
        ? (displayed[i].start === displayed[i].end ? String(displayed[i].start) : `${displayed[i].start}–${displayed[i].end}`)
        : `${displayed[i].start}–${displayed[i].end}`,
      club: s.club,
      league: s.league,
      leagueRaw: s.leagueRaw,
      country: s.country,
      apps: s.apps,
      goals: s.goals
    };
    if (s.apps > 90 * (displayed[i].end - displayed[i].start + 1)) { out.apps = null; out.goals = null; }
    if (i === stints.length - 1 && lastIsCurrent) out.current = true;
    return out;
  });
}

// ---------------------------------------------------------------------------
// Spazzola un campionato/stagione, pagina per pagina, fondendo ogni giocatore
// trovato nella mappa accumulata. Si ferma (senza completare) se il budget
// di chiamate del run finisce a metà: la coppia campionato/stagione NON
// viene segnata come completata, quindi il run successivo la rifà da capo
// (semplificazione voluta: niente ripresa a metà pagina, solo a metà stagione).
// ---------------------------------------------------------------------------

async function sweepLeagueSeason(league, season, playersMap, budget) {
  let page = 1;
  let totalPages = 1;

  do {
    if (budget.remaining <= 0) return { completed: false, reason: "budget" };

    let json;
    try {
      json = await apiGetFull("/players", { league: league.numericId, season, page }, budget);
    } catch (err) {
      const rangeMatch = err.message.match(/try from (\d+) to (\d+)/);
      if (rangeMatch) {
        planSeasonRange = { min: Number(rangeMatch[1]), max: Number(rangeMatch[2]) };
        console.warn(`  Il piano limita le stagioni a ${planSeasonRange.min}-${planSeasonRange.max}: salto questa stagione.`);
        return { completed: true, reason: "planRange" };
      }
      console.warn(`  Errore su ${league.id} ${season} pagina ${page}: ${err.message}`);
      if (err.isQuotaExceeded) return { completed: false, reason: "budget" }; // quota esaurita: come budget a zero, ferma tutto
      // Un errore isolato (rete, risposta imprevista...) NON deve fermare il
      // resto del run: si salta questa combinazione (riproverà un run futuro,
      // dato che non viene segnata come completata) e si continua con le altre.
      return { completed: false, reason: "error" };
    }
    budget.remaining--;

    (json.response || []).forEach((entry) => mergePlayerEntry(playersMap, entry, season));
    totalPages = json.paging?.total || 1;
    page++;
  } while (page <= totalPages);

  return { completed: true, reason: "ok" };
}

// ---------------------------------------------------------------------------
// Palmares: solo per chi supera la soglia minima di presenze totali, e solo
// se non già scaricato in un run precedente.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Carriera COMPLETA (fuori dai campionati che spazzoliamo): solo per chi ha
// già superato la soglia minima di presenze nella spazzolata normale, e solo
// una volta per sempre (vedi careerBackfilled). Interroga l'API per ID del
// giocatore, stagione per stagione - non più per campionato - quindi vede
// TUTTO quello che ha giocato, non solo i 6 campionati tracciati.
//
// Non abbiamo un catalogo di tutti i campionati del mondo per distinguere un
// vero campionato domestico da una coppa o dalla nazionale: usiamo un elenco
// di parole chiave da ESCLUDERE invece che un elenco da includere. È una
// euristica, non perfetta (un ipotetico campionato chiamato per davvero
// "... Cup" verrebbe scartato per errore), ma ragionevole nella pratica.
// ---------------------------------------------------------------------------

const NON_LEAGUE_KEYWORDS = [
  "cup", "copa", "coppa", "coupe", "pokal", "beker", "taça", "taca", "champions league", "europa league", "conference league",
  "friendl", "world cup", "euro championship", "european championship", "euro -", "qualif", "super cup",
  "shield", "trophy", "community", "confederations", "nations league",
  "intercontinental", "club world cup", "youth league", "playoff", "play-off", "play off",
  "africa cup", "copa américa", "copa america", "asian cup", "gold cup", "olympic",
  // Trovate scandagliando i dati reali con audit-raw-data.mjs, non solo ipotizzate:
  "primavera", "reserve", // squadre giovanili/riserve di club (l'utente ha chiesto di escluderle: solo prima squadra)
  "academy", "all-star", "all star",
  "canadian championship", "eaff e-1", "waff championship",
  "afc championship", "south american championship", "asean club championship"
];
// Le nazionali (comprese quelle giovanili: U17, U19, U21...) hanno come
// "squadra" il nome del paese seguito dalla categoria d'età - non un vero
// club - quindi non sono riconoscibili dal solo nome del campionato (es.
// "UEFA U17 Championship" non somiglia a nessuna delle parole scartate sopra).
// Bug reale: senza questo controllo, le presenze in under-17/19/21 finivano
// mescolate nella carriera come se fossero un club vero.
const YOUTH_OR_NATIONAL_TEAM_PATTERN = /\bu-?(1[5-9]|2[0-3])\b/i;

// Le nazionali MAGGIORI (non giovanili) non hanno un suffisso d'età nel nome
// della squadra - si chiamano semplicemente come il paese ("Italy", "Brazil"...).
// Nessun club vero al mondo si chiama così: se il nome squadra coincide con
// un paese, è quasi certamente una convocazione in nazionale, qualunque sia
// il nome del torneo (comprese amichevoli o tornei invitational mai visti
// prima, che nessun elenco di parole chiave potrebbe coprire in anticipo).
const NATION_NAMES = new Set([
  "afghanistan","albania","algeria","andorra","angola","argentina","armenia","australia",
  "austria","azerbaijan","bahrain","bangladesh","belarus","belgium","belize","benin",
  "bhutan","bolivia","bosnia and herzegovina","botswana","brazil","bulgaria","burkina faso",
  "burundi","cambodia","cameroon","canada","cape verde","chad","chile","china","colombia",
  "comoros","congo","costa rica","croatia","cuba","cyprus","czech republic","denmark",
  "djibouti","dominican republic","ecuador","egypt","el salvador","england","estonia",
  "eswatini","ethiopia","fiji","finland","france","gabon","gambia","georgia","germany",
  "ghana","greece","guatemala","guinea","guyana","haiti","honduras","hungary","iceland",
  "india","indonesia","iran","iraq","ireland","israel","italy","ivory coast","jamaica",
  "japan","jordan","kazakhstan","kenya","kosovo","kuwait","kyrgyzstan","laos","latvia",
  "lebanon","lesotho","liberia","libya","liechtenstein","lithuania","luxembourg",
  "madagascar","malawi","malaysia","maldives","mali","malta","mauritania","mauritius",
  "mexico","moldova","mongolia","montenegro","morocco","mozambique","myanmar",
  "namibia","nepal","netherlands","new zealand","nicaragua","niger","nigeria",
  "north macedonia","northern ireland","norway","oman","pakistan","panama",
  "papua new guinea","paraguay","peru","philippines","poland","portugal","qatar",
  "romania","russia","rwanda","san marino","saudi arabia","scotland","senegal","serbia",
  "sierra leone","singapore","slovakia","slovenia","somalia","south africa","south korea",
  "spain","sri lanka","sudan","suriname","sweden","switzerland","syria","taiwan",
  "tajikistan","tanzania","thailand","togo","trinidad and tobago","tunisia","turkey",
  "turkmenistan","uganda","ukraine","united arab emirates","united states","uruguay",
  "uzbekistan","venezuela","vietnam","wales","yemen","zambia","zimbabwe"
]);

function isLikelyDomesticLeague(name, teamName){
  if (!name) return false;
  if (teamName) {
    if (YOUTH_OR_NATIONAL_TEAM_PATTERN.test(teamName)) return false;
    if (NATION_NAMES.has(teamName.trim().toLowerCase())) return false;
  }
  const lower = name.toLowerCase();
  return !NON_LEAGUE_KEYWORDS.some((kw) => lower.includes(kw));
}

// Se non conosciamo l'anno di nascita del giocatore, da che anno iniziamo a
// cercare: un limite ragionevole per non sprecare chiamate su decenni in cui
// quasi certamente non giocava ancora.
// 2001: confermato sui dati reali che prima di questo anno il piano API non
// restituisce quasi mai nulla di utile (20 righe su oltre 61.000 in tutto
// l'archivio, in 3 stagioni). Risparmia chiamate quasi sempre a vuoto sui
// giocatori più anziani, senza perdere dati che comunque non arriverebbero.
const BACKFILL_FALLBACK_FROM_YEAR = 2001;

// Nel recupero della carriera completa: dopo aver trovato dati reali, quante
// stagioni consecutive vuote bastano per concludere che il giocatore si è
// ritirato e fermarsi, invece di controllare comunque fino all'ultima
// stagione configurata.
const EARLY_STOP_AFTER_EMPTY_SEASONS = 3;

async function fetchFullCareer(playerId, birthYear, budget) {
  const fromYear = birthYear ? Math.max(BACKFILL_FALLBACK_FROM_YEAR, birthYear + 15) : BACKFILL_FALLBACK_FROM_YEAR;
  const toYear = SEASON_RANGE.to;
  const records = [];

  // Dopo aver TROVATO dati reali, se per alcune stagioni consecutive non ne
  // troviamo più (andando avanti verso il presente), il giocatore si è
  // quasi certamente ritirato: ci fermiamo, non serve controllare fino al
  // 2025 per forza. ATTENZIONE: questo conteggio parte solo DOPO aver già
  // trovato la prima stagione vera - mai prima, altrimenti si ripete lo
  // stesso errore già preso con la vecchia euristica (fermarsi troppo presto
  // per chi ha debuttato tardi, prima ancora di trovare i suoi anni veri).
  let foundAnyData = false;
  let consecutiveEmpty = 0;

  for (let season = fromYear; season <= toYear; season++) {
    if (budget.remaining <= 0) return { completed: false, records };

    let json;
    try {
      json = await apiGetFull("/players", { id: playerId, season }, budget);
    } catch (err) {
      const rangeMatch = err.message.match(/try from (\d+) to (\d+)/);
      if (rangeMatch) continue; // stagione fuori dal range permesso dal piano: salta, non è un errore vero
      console.warn(`    carriera completa id ${playerId} stagione ${season}: errore (${err.message})`);
      if (err.isQuotaExceeded) return { completed: false, records }; // quota esaurita: fermarsi QUI, non su tutte le stagioni rimaste
      continue;
    }
    budget.remaining--;

    const statsList = (json.response && json.response[0] && json.response[0].statistics) || [];
    let seasonHadApps = false;
    statsList.forEach((s) => {
      const apps = s.games?.appearences || 0;
      if (apps === 0) return;
      if (!isLikelyDomesticLeague(s.league?.name, s.team?.name)) return; // coppe, nazionale (anche giovanile), amichevoli: fuori anche qui
      seasonHadApps = true;

      const isGK = s.games?.position === GK_POSITION;
      const goals = s.goals?.total || 0;
      const concededRaw = s.goals?.conceded;
      const conceded = concededRaw === null || concededRaw === undefined ? null : concededRaw;
      const club = s.team?.name || "Squadra sconosciuta";
      const matchedLeague = matchLeague(s.league?.name, s.league?.country);

      records.push({
        season,
        club,
        league: matchedLeague ? matchedLeague.id : null,
        leagueRaw: matchedLeague ? null : (s.league?.name || null),
        country: matchedLeague ? null : (s.league?.country || null),
        apps,
        goals: isGK ? conceded : goals
      });
    });

    if (seasonHadApps) {
      foundAnyData = true;
      consecutiveEmpty = 0;
    } else if (foundAnyData) {
      consecutiveEmpty++;
      if (consecutiveEmpty >= EARLY_STOP_AFTER_EMPTY_SEASONS) break; // probabile ritiro: non serve controllare fino in fondo
    }
  }

  return { completed: true, records };
}

async function fetchTrophies(playerId, budget) {
  let raw;
  try {
    raw = await apiGet("/trophies", { player: playerId }, budget);
    if (budget) budget.remaining--; // mancava: il conteggio "chiamate usate" era sottostimato
  } catch (err) {
    console.warn(`    trofei per id ${playerId}: errore (${err.message})`);
    return [];
  }
  if (!raw) return [];

  // Raggruppiamo per nome DELLA COMPETIZIONE + PAESE insieme, non solo per
  // nome: una "Super Cup" può esistere identica di nome in più paesi (Italia,
  // Spagna, Turchia...) - raggruppare solo per nome le confonderebbe tra loro.
  // Scartiamo le righe senza una stagione: nei dati reali si sono viste
  // righe duplicate della STESSA vittoria, una con la stagione e una senza -
  // contarle entrambe gonfia il conteggio (es. "2 volte" quando è successo
  // una volta sola). Una riga senza stagione non è comunque mostrabile bene
  // nel gioco, quindi scartarla non perde informazione utile.
  const wins = raw.filter((t) => /winner/i.test(t.place || "") && t.season);
  const grouped = {};
  wins.forEach((t) => {
    const key = t.league + "|" + (t.country || "");
    if (!grouped[key]) grouped[key] = { leagueName: t.league, country: t.country || null, count: 0, seasons: [] };
    grouped[key].count += 1;
    grouped[key].seasons.push(t.season);
  });

  return Object.values(grouped).map((g) => {
    // Stessa disambiguazione nome+paese già usata per la carriera (matchLeague):
    // se è uno dei nostri campionati domestici tracciati, "comp" diventa il
    // nostro id interno (es. "seriea"). Altrimenti (coppe, competizioni
    // internazionali) "comp" resta il nome grezzo dell'API, ma il paese
    // viene comunque salvato a parte: il gioco lo usa per non mostrare, per
    // esempio, "Super Cup" senza sapere di quale paese si tratta.
    //
    // NOTA: qui NON costruiamo più una frase già scritta in italiano - solo
    // i FATTI (competizione, paese, quante volte, quali stagioni). La frase
    // nella lingua giusta la costruisce il gioco al momento di mostrarla.
    const matchedLeague = matchLeague(g.leagueName, g.country);
    const comp = matchedLeague ? matchedLeague.id : g.leagueName;
    return { comp, country: matchedLeague ? null : g.country, count: g.count, seasons: g.seasons };
  });
}

// ---------------------------------------------------------------------------
// Persistenza tra un run e l'altro
// ---------------------------------------------------------------------------

async function loadJsonIfExists(path, fallback) {
  try {
    return JSON.parse(await fs.readFile(path, "utf-8"));
  } catch {
    return fallback;
  }
}

async function loadRawPlayers() {
  const raw = await loadJsonIfExists(RAW_PLAYERS_FILE, { players: [] });
  const map = new Map();
  raw.players.forEach((p) => {
    map.set(p.id, { ...p, seasonRecords: p.seasonRecords || [] });
  });
  return map;
}

async function saveRawPlayers(playersMap) {
  const players = Array.from(playersMap.values()).map((rec) => ({
    id: rec.id,
    name: rec.name,
    displayName: rec.displayName || null,
    nationality: rec.nationality,
    birthYear: rec.birthYear || null,
    isGK: rec.isGK,
    trophies: rec.trophies,
    trophiesFetched: rec.trophiesFetched,
    careerBackfilled: !!rec.careerBackfilled,
    seasonRecords: rec.seasonRecords
  }));
  await fs.writeFile(RAW_PLAYERS_FILE, JSON.stringify({ version: BUILD_VERSION, players }, null, 2), "utf-8");
}

async function loadProgress() {
  const raw = await loadJsonIfExists(PROGRESS_FILE, { completed: [], leagueIds: {} });
  return { completed: new Set(raw.completed), leagueIds: raw.leagueIds || {} };
}

async function saveProgress(progress) {
  await fs.writeFile(
    PROGRESS_FILE,
    JSON.stringify({ completed: Array.from(progress.completed), leagueIds: progress.leagueIds || {} }, null, 2),
    "utf-8"
  );
}

// ---------------------------------------------------------------------------
// Dataset finale per il gioco (filtrato, nella forma che il prototipo usa già)
// ---------------------------------------------------------------------------

const FAME_LANGS = ["it", "fr", "de", "es", "pt"];

function fameLangOf(entry) {
  if (!entry || typeof entry !== "object") return null;
  const out = {};
  let any = false;
  for (const l of FAME_LANGS) {
    const e = entry[l];
    if (e === undefined) continue;
    any = true;
    out[l] = e && typeof e.avgMonthlyViews === "number" && e.avgMonthlyViews > 0 ? e.avgMonthlyViews : 0;
  }
  return any ? out : null;
}

// Altri nomi con cui un giocatore è conosciuto: i titoli della sua pagina
// nelle altre lingue di Wikipedia ("Jonathan (football)", "Alisson",
// "Chicharito"), senza la parentesi finale. Il gioco li accetta come risposta
// intera, non li mostra. Si tolgono quelli uguali al nome già salvato.
function otherNamesOf(rec, langEntry) {
  if (!langEntry || typeof langEntry !== "object") return [];
  const key = (s) => normClub(s).replace(/ /g, "");
  const seen = new Set([rec.name, rec.displayName || rec.name].map(key));
  const out = [];
  for (const l of FAME_LANGS) {
    const title = langEntry[l] && langEntry[l].title;
    if (typeof title !== "string") continue;
    const name = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const k = key(name);
    if (k.length < 3 || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out;
}

// Nomi di battesimo che da soli non bastano per indovinare. Il gioco rifiuta
// già la prima parola del nome, ma accettava le altre: "Ciprian" valeva per
// "Anton Ciprian Tătărușanu". Qui si segnano le parole che vengono prima del
// cognome (quello del nome pubblico) o che nel mazzo sono soprattutto nomi di
// battesimo. Non si toccano mai gli altri nomi noti (otherNames: "Jonathan"),
// i nomi pubblici di una parola sola, né i cognomi.
const NAME_LETTERS = { "ø": "o", "ł": "l", "đ": "d", "ð": "d", "ß": "ss", "ı": "i", "æ": "ae", "œ": "oe", "þ": "th", "ə": "e" };
const NAME_PARTICLES = new Set(["dos", "das", "del", "della", "van", "von", "der", "den", "ter"]);
// Stessa normalizzazione di compact() nella pagina del gioco.
function nameKey(s) {
  return s.toLowerCase().replace(/[øłđðßıæœþə]/g, (c) => NAME_LETTERS[c]).normalize("NFD").replace(/[^a-z0-9]/g, "");
}
const nameWords = (s) => s.split(" ").map(nameKey).filter(Boolean);
// Un soprannome tra virgolette ("Moussé 'Thierry' Doubaï") vale come nome noto.
const quotedNames = (s) => (s.match(/(?<=^|\s)['"‘“][^'"’”\s]+['"’”](?=\s|$)/g) || []).map(nameKey);

function addGivenNames(players) {
  const asFirst = new Map();
  const asOther = new Map();
  const count = (map, k) => map.set(k, (map.get(k) || 0) + 1);
  for (const p of players) {
    const words = nameWords(p.displayName || p.name);
    if (words.length < 2) continue;
    const legalFirst = nameWords(p.name)[0];
    count(asFirst, words[0]);
    if (legalFirst && legalFirst !== words[0]) count(asFirst, legalFirst);
    words.slice(1).forEach((w) => count(asOther, w));
  }
  for (const p of players) {
    const shown = nameWords(p.displayName || p.name);
    const surname = shown.slice(1);
    const known = new Set([...(p.otherNames || []).map(nameKey), ...quotedNames(p.name), ...quotedNames(p.displayName || "")]);
    // Il cognome di un altro nome noto resta valido: Samu Aghehowa era "Samu Omorodion".
    for (const n of p.otherNames || []) {
      const words = nameWords(n);
      if (words.length > 1 && !NAME_PARTICLES.has(words[words.length - 1])) known.add(words[words.length - 1]);
    }
    if (shown.length === 1) known.add(shown[0]);
    const out = new Set();
    const check = (words, isLegal) => {
      const surnameAt = isLegal ? words.findIndex((w, i) => i > 0 && surname.includes(w)) : -1;
      words.forEach((w, i) => {
        // La prima parola è già rifiutata, l'ultima è un cognome.
        if (i === 0 || i === words.length - 1 || w.length < 3 || known.has(w)) return;
        if (NAME_PARTICLES.has(w)) { out.add(w); return; }
        const first = asFirst.get(w) || 0;
        const other = asOther.get(w) || 0;
        if (isLegal && surname.includes(w)) return;
        if (shown.length > 1 && w === shown[0] && isLegal) out.add(w);
        else if (first > 0 && (surnameAt > i ? first >= other : first > other)) out.add(w); // mai visto come nome: non si tocca ("Zambo" Anguissa)
      });
    };
    if (p.displayName) {
      check(nameWords(p.name), true);
      check(shown, false);
    } else {
      // Senza nome pubblico non sappiamo con quale è noto ("Walter Adrián
      // Samuel Luján"): si guarda solo la seconda parola.
      const w = nameWords(p.name)[1];
      if (nameWords(p.name).length > 2 && w.length > 2 && !known.has(w) && (NAME_PARTICLES.has(w) || (asFirst.get(w) || 0) > (asOther.get(w) || 0))) out.add(w);
    }
    if (out.size) p.givenNames = [...out];
  }
  return players;
}

function buildFinalDataset(playersMap, excludedIds, fameById, wikiEntriesById, fameLangById, roleById, concededById) {
  const result = [];
  playersMap.forEach((rec) => {
    if (totalApps(rec) < MIN_APPS_TO_INCLUDE) return;
    if (excludedIds && excludedIds.has(rec.id)) return; // bocciato dal controllo Wikipedia (wikipedia-check.json)
    // Fama = visite medie mensili della pagina Wikipedia (da
    // fetch-wikipedia-views.mjs). null = non la conosciamo: il gioco non
    // può assegnare a quel giocatore un livello di difficoltà.
    const fameRaw = fameById ? fameById.get(String(rec.id)) : null;
    const langEntry = fameLangById ? fameLangById.get(String(rec.id)) : null;
    const fameLang = fameLangOf(langEntry);
    const otherNames = otherNamesOf(rec, langEntry);
    const career = finalizeCareer(wikiEntriesById && wikiEntriesById.has(String(rec.id)) ? { ...rec, wikiEntries: wikiEntriesById.get(String(rec.id)) } : rec);
    const role = rec.isGK ? null : roleById && roleById[String(rec.id)];
    result.push({
      id: slugify(rec.name) + "-" + rec.id, // l'id numerico evita collisioni tra omonimi veri
      name: rec.name,
      displayName: rec.displayName || null,
      ...(otherNames.length ? { otherNames } : {}),
      nationality: rec.nationality,
      isGK: rec.isGK,
      ...(["D", "M", "A", "DM", "MA"].includes(role) ? { role } : {}), // difensore, centrocampista, attaccante, o due ruoli; senza dato il gioco non offre l'indizio
      career: rec.isGK && concededById ? applyConceded(career, concededById[String(rec.id)]?.spells, clubNames.namesOf) : career,
      careerComplete: !!rec.careerBackfilled, // false = carriera solo dai campionati tracciati, non ancora arricchita per intero
      trophies: rec.trophies || [],
      fame: typeof fameRaw === "number" && fameRaw > 0 ? fameRaw : null, // 0 visite = quasi certamente un reindirizzamento, non un giocatore ignoto: meglio "fama sconosciuta"
      ...(fameLang ? { fameLang } : {}) // visite mensili per lingua (0 = nessuna pagina in quella lingua)
    });
  });
  return addGivenNames(result);
}

function slugify(name) {
  return name
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ---------------------------------------------------------------------------
// Output per l'hosting statico (shard per campionato + manifest)
// ---------------------------------------------------------------------------

async function writeOutputFiles(players) {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  await fs.writeFile(
    `${OUTPUT_DIR}/players-data.json`,
    JSON.stringify({ version: BUILD_VERSION, players }, null, 2),
    "utf-8"
  );

  const shards = {};
  players.forEach((p) => {
    // Solo le tappe nei campionati che tracciamo davvero determinano lo shard:
    // una tappa "fuori catalogo" (league null, solo leagueRaw+country) non
    // deve creare uno shard "null.json".
    const leaguesForPlayer = new Set(p.career.filter((c) => c.league).map((c) => c.league));
    leaguesForPlayer.forEach((leagueId) => {
      if (!shards[leagueId]) shards[leagueId] = [];
      shards[leagueId].push(p);
    });
  });

  const manifest = { version: BUILD_VERSION, leagues: {} };
  for (const [leagueId, leaguePlayers] of Object.entries(shards)) {
    const fileName = `${leagueId}.json`;
    await fs.writeFile(
      `${OUTPUT_DIR}/${fileName}`,
      JSON.stringify({ version: BUILD_VERSION, players: leaguePlayers }, null, 2),
      "utf-8"
    );
    manifest.leagues[leagueId] = { file: fileName, version: BUILD_VERSION, count: leaguePlayers.length };
  }

  await fs.writeFile(`${OUTPUT_DIR}/manifest.json`, JSON.stringify(manifest, null, 2), "utf-8");

  console.log(`\nScritti in ./${OUTPUT_DIR}/: players-data.json (${players.length} giocatori) + ${Object.keys(shards).length} shard + manifest.json`);
}

// ---------------------------------------------------------------------------
// Checkpoint periodico: GitHub Actions termina forzatamente ogni job dopo 6
// ore, SENZA salvare nulla di quello che stava facendo. Salvare solo alla
// fine del run (come si faceva prima) significa rischiare di perdere ORE di
// lavoro vero se il run dura più del previsto. Qui invece salviamo su disco
// E pubblichiamo su Git ogni tot chiamate, non solo all'ultimo momento: se
// il job viene ucciso, si perde solo il lavoro dall'ultimo checkpoint in
// poi, non l'intero run.
// ---------------------------------------------------------------------------
const CHECKPOINT_INTERVAL_CALLS = 2000; // ogni ~40 minuti circa, con la pausa di sicurezza attuale

function runGit(cmd) {
  execSync(cmd, { stdio: "pipe" });
}

async function checkpointSave(playersMap, progress, label) {
  await saveRawPlayers(playersMap);
  await saveProgress(progress);
  try {
    runGit(`git config user.name "sync-bot"`);
    runGit(`git config user.email "sync-bot@users.noreply.github.com"`);
    runGit(`git add raw-players.json sync-progress.json`);

    let hasChanges = true;
    try {
      runGit(`git diff --staged --quiet`); // esce con codice 0 se NON ci sono differenze
      hasChanges = false;
    } catch {
      hasChanges = true; // esce con codice diverso da 0 se CI SONO differenze: caso normale
    }
    if (!hasChanges) return;

    runGit(`git commit -m "chore: salvataggio intermedio (${label}) [skip ci]"`);

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        runGit(`git fetch origin main`);
        runGit(`git rebase origin/main`);
        runGit(`git push`);
        console.log(`  [checkpoint] progresso salvato e pubblicato (${label}).`);
        return;
      } catch (err) {
        try { runGit(`git rebase --abort`); } catch {}
        if (attempt === 3) throw err;
        await sleep(5000);
      }
    }
  } catch (err) {
    // Un checkpoint fallito non deve far cadere tutto il run: si continua
    // a lavorare, si riprova al prossimo checkpoint. Nel peggiore dei casi
    // si torna al comportamento di prima (salvataggio solo a fine run).
    console.log(`  [checkpoint] salvataggio intermedio non riuscito, proseguo comunque: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const budget = { remaining: MAX_CALLS_PER_RUN };
  let callsAtLastCheckpoint = MAX_CALLS_PER_RUN;
  async function maybeCheckpoint(playersMap, progress, label) {
    const usedSinceLast = callsAtLastCheckpoint - budget.remaining;
    if (usedSinceLast >= CHECKPOINT_INTERVAL_CALLS) {
      await checkpointSave(playersMap, progress, label);
      callsAtLastCheckpoint = budget.remaining;
    }
  }

  // SYNC_BUILD_ONLY=1: nessuna chiamata ad API-Football. Si ricostruiscono
  // solo i file del gioco da raw-players.json, wikipedia-check.json e
  // wikipedia-views.json già nel repository. Serve a pubblicare le modifiche
  // fatte a mano (pulizie, verdetti, fama) senza consumare quota API e
  // senza bisogno dell'abbonamento. Mettere il budget a zero fa saltare da
  // sé tutti i passi che chiamano l'API.
  const buildOnly = process.env.SYNC_BUILD_ONLY === "1";
  if (buildOnly) {
    budget.remaining = 0;
    callsAtLastCheckpoint = 0;
    console.log("MODALITÀ SOLO RICOSTRUZIONE: nessuna chiamata ad API-Football, si rigenera il gioco dai dati già salvati.\n");
  }

  console.log("Carico progresso e dati grezzi salvati dai run precedenti...");
  const playersMap = await loadRawPlayers();
  const progress = await loadProgress();
  console.log(`  giocatori già in archivio: ${playersMap.size}`);
  console.log(`  combinazioni campionato/stagione già completate: ${progress.completed.size}`);

  console.log("\nRisolvo gli ID numerici dei campionati...");
  await resolveLeagueApiIds(budget, progress.leagueIds);

  console.log("\nSpazzolo campionati e stagioni ancora da fare...");
  var activeLeagues = getActiveLeagues();
  var activeSeasons = getSeasonRange();
  if (activeLeagues.length < LEAGUES_TO_SYNC.length || activeSeasons.from !== SEASON_RANGE.from || activeSeasons.to !== SEASON_RANGE.to) {
    console.log(`  (run con scope ridotto per test: campionati [${activeLeagues.map((l) => l.id).join(", ")}], stagioni ${activeSeasons.from}-${activeSeasons.to})`);
  }
  let stoppedForBudget = false;
  outer:
  for (const league of activeLeagues) {
    if (!league.numericId) continue; // non risolto (campionato non trovato o budget finito prima)
    for (let season = activeSeasons.from; season <= activeSeasons.to; season++) {
      const key = `${league.id}:${season}`;
      if (progress.completed.has(key)) continue;
      if (budget.remaining <= 0) { stoppedForBudget = true; break outer; }

      console.log(`  ${league.apiName} (${league.country}) ${season}...`);
      const result = await sweepLeagueSeason(league, season, playersMap, budget);
      if (result.completed) {
        progress.completed.add(key);
        await maybeCheckpoint(playersMap, progress, "spazzolata");
      } else if (result.reason === "budget") {
        // Budget davvero esaurito: qui ha senso fermare tutto il run, il
        // prossimo riprenderà esattamente da questa combinazione.
        stoppedForBudget = true;
        break outer;
      }
      // reason === "error": combinazione saltata (non segnata completata,
      // quindi un run futuro la riprova), ma si continua con le altre - un
      // singolo errore isolato non deve far perdere il resto del lavoro.
    }
  }

  console.log("\nRecupero la carriera COMPLETA (anche fuori dai nostri campionati) per chi supera la soglia...");
  for (const rec of playersMap.values()) {
    if (budget.remaining <= 0) { stoppedForBudget = true; break; }
    if (rec.careerBackfilled) continue;
    if (totalApps(rec) < MIN_APPS_TO_INCLUDE) continue;
    const result = await fetchFullCareer(rec.id, rec.birthYear, budget);
    if (result.completed) {
      rec.seasonRecords = result.records; // sostituisce del tutto: il recupero completo include già i campionati tracciati
      rec.careerBackfilled = true;
      await maybeCheckpoint(playersMap, progress, "recupero carriera");
    }
    // se non completato (budget finito a metà), NON segniamo backfilled: il
    // prossimo run riprova da capo per questo giocatore (nessun dato perso,
    // restano i seasonRecords della spazzolata normale nel frattempo).
  }

  console.log("\nControllo la squadra attuale per chi non ha ancora presenze nella stagione in corso...");
  const curSeason = currentSeasonYear();
  let currentClubFound = 0, currentClubChecked = 0;
  for (const rec of playersMap.values()) {
    if (budget.remaining <= 0) { stoppedForBudget = true; break; }
    if (!rec.careerBackfilled) continue;
    if (totalApps(rec) < MIN_APPS_TO_INCLUDE) continue;
    // Pulizia di righe "squadra attuale" sbagliate di un lancio precedente:
    // trasferimento troppo vecchio (giocatore ritirato, caso Meggiorini) o
    // "club" che in realtà è il nome del giocatore (casi Dzeko, Dybala).
    rec.seasonRecords = (rec.seasonRecords || []).filter((r) => r.source !== "transfers" || (isRecentTransfer(r.transferDate, curSeason) && !clubLooksLikePlayerName(r.club, rec.name)));
    const hasCurrentSeason = rec.seasonRecords.some((r) => r.season === curSeason);
    if (hasCurrentSeason) continue;
    if (rec.currentClubCheckedSeason === curSeason) continue; // già controllato per questa stagione, anche se non trovato nulla
    const result = await fetchCurrentClub(rec.id, budget);
    rec.currentClubCheckedSeason = curSeason;
    currentClubChecked++;
    if (result && isRecentTransfer(result.date, curSeason) && !clubLooksLikePlayerName(result.club, rec.name)) {
      rec.seasonRecords.push({
        season: curSeason,
        club: result.club,
        league: null,
        leagueRaw: null,
        country: null,
        apps: null, // sconosciute: nessuna statistica partita trovata, solo il trasferimento
        goals: null,
        source: "transfers",
        transferDate: result.date
      });
      currentClubFound++;
      await maybeCheckpoint(playersMap, progress, "squadra attuale");
    }
  }
  console.log(`  Controllati: ${currentClubChecked} | squadra attuale aggiunta per: ${currentClubFound}`);

  console.log("\nScarico il palmares per chi ha presenze sufficienti...");
  for (const rec of playersMap.values()) {
    if (budget.remaining <= 0) { stoppedForBudget = true; break; }
    if (rec.trophiesFetched) continue;
    if (totalApps(rec) < MIN_APPS_FOR_TROPHIES) continue;
    rec.trophies = await fetchTrophies(rec.id, budget);
    rec.trophiesFetched = true;
    await maybeCheckpoint(playersMap, progress, "trofei");
  }

  await saveRawPlayers(playersMap);
  await saveProgress(progress);

  // Se esiste wikipedia-check.json (prodotto a parte da
  // verify-against-wikipedia.mjs, mai qui automaticamente), escludiamo dal
  // gioco chi ha fallito il controllo - carriera con un buco a metà, o
  // mancante per più del 30%. Se il file non c'è (caso normale sui run
  // automatici), il comportamento resta identico a prima: nessuno escluso.
  let excludedIds = null;
  try {
    const checkRaw = await fs.readFile("./wikipedia-check.json", "utf-8");
    const checkData = JSON.parse(checkRaw);
    excludedIds = new Set(
      Object.entries(checkData.checked || {})
        .filter(([, v]) => v.verdict === "fail")
        .map(([id]) => Number(id))
    );
    console.log(`\nControllo Wikipedia trovato: ${excludedIds.size} giocatori esclusi dal gioco (carriera incompleta su Wikipedia).`);
  } catch {
    // Nessun file: comportamento normale, nessuno escluso.
  }

  // Se esiste wikipedia-views.json (prodotto a parte da
  // fetch-wikipedia-views.mjs), ogni giocatore con visite note riceve il
  // campo "fame", usato dal gioco per i livelli di difficoltà. Senza il
  // file, nessuno ha la fama e il gioco funziona come prima.
  let fameById = null;
  try {
    const viewsData = JSON.parse(await fs.readFile("./wikipedia-views.json", "utf-8"));
    fameById = new Map();
    for (const [id, v] of Object.entries(viewsData.views || {})) {
      if (v && typeof v.avgMonthlyViews === "number") fameById.set(String(id), v.avgMonthlyViews);
    }
    console.log(`\nVisite Wikipedia trovate per ${fameById.size} giocatori (misura di fama per la difficoltà).`);
  } catch {
    // Nessun file: nessun giocatore ha la fama, la difficoltà non è disponibile.
  }

  let fameLangById = null;
  try {
    const langsData = JSON.parse(await fs.readFile("./wikipedia-views-langs.json", "utf-8"));
    fameLangById = new Map(Object.entries(langsData.views || {}));
    console.log(`\nVisite Wikipedia per lingua trovate per ${fameLangById.size} giocatori.`);
  } catch {
  }

  // Ruoli letti da Wikipedia e Wikidata (wikipedia-roles.json): { roles: { id: "D"|"M"|"A"|"DM"|"MA" } }.
  const roleById = (await loadJsonIfExists("./wikipedia-roles.json", {})).roles || null;
  // Gol subiti dei portieri da it.wikipedia: { id: { title, revision, spells: [{ team, from, to, apps, conceded }] } }.
  const concededById = await loadJsonIfExists("./wikipedia-goals-conceded.json", null);
  if (roleById) console.log(`\nRuoli trovati per ${Object.keys(roleById).length} giocatori.`);

  // Carriere lette da Wikipedia (wikipedia-careers.jsonl): usate solo per
  // ordinare i club nello stesso anno e per allungare i blocchi storici.
  let wikiEntriesById = null;
  try {
    const text = await fs.readFile("./wikipedia-careers.jsonl", "utf-8");
    wikiEntriesById = new Map();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.id != null && Array.isArray(o.entries)) wikiEntriesById.set(String(o.id), o.entries);
      } catch { /* riga troncata: ignorata */ }
    }
    console.log(`\nCarriere Wikipedia lette per l'ordine delle tappe: ${wikiEntriesById.size}.`);
  } catch {
    // Nessun file: si usano solo le euristiche di prima.
  }

  const finalPlayers = buildFinalDataset(playersMap, excludedIds, fameById, wikiEntriesById, fameLangById, roleById, concededById);
  await writeOutputFiles(finalPlayers);

  const doneTotal = activeLeagues.length * (activeSeasons.to - activeSeasons.from + 1);
  console.log(`\nChiamate usate in questo run: ${buildOnly ? 0 : MAX_CALLS_PER_RUN - budget.remaining} di ${MAX_CALLS_PER_RUN}`);
  console.log(`Combinazioni campionato-stagione completate: ${progress.completed.size} di ${doneTotal}`);
  if (buildOnly) {
    console.log("Ricostruzione completata: nessun dato scaricato da API-Football.");
  } else if (progress.completed.size >= doneTotal) {
    console.log("Sincronizzazione completa per la finestra di stagioni configurata.");
  } else if (stoppedForBudget) {
    console.log("Budget di questo run esaurito prima di finire tutto: il prossimo lancio riprende da dove si è fermato.");
  } else {
    console.log("Il run è terminato senza completare tutto (controlla gli avvisi sopra: quota API, campionati non risolti, o errori isolati). Il prossimo lancio riproverà le combinazioni non ancora segnate come completate.");
  }
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  main().catch((err) => {
    console.error("Errore fatale:", err);
    process.exit(1);
  });
}

export {
  normClub,
  isSameClubName,
  slugify,
  matchLeague,
  isLikelyDomesticLeague,
  mergePlayerEntry,
  finalizeCareer,
  otherNamesOf,
  addGivenNames,
  reserveParent,
  isParentClub,
  totalApps,
  sweepLeagueSeason,
  fetchFullCareer,
  fetchCurrentClub,
  isRecentTransfer,
  clubLooksLikePlayerName,
  currentSeasonYear,
  fetchTrophies,
  buildFinalDataset,
  writeOutputFiles,
  resolveLeagueApiIds,
  getActiveLeagues,
  getSeasonRange,
  loadRawPlayers,
  saveRawPlayers,
  loadProgress,
  saveProgress,
  LEAGUES_TO_SYNC,
  resetPlanSeasonRangeForTests
};
