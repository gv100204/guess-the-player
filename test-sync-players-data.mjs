/**
 * test-sync-players-data.mjs
 * ----------------------------------------------------------------------------
 * Test della LOGICA di sync-players-data.mjs, senza rete: sostituisce
 * global.fetch con risposte finte modellate sulla forma reale delle
 * risposte di API-Football (v3.football.api-sports.io).
 *
 * NON verifica: che i nomi dei campi finti coincidano al 100% con quelli
 * reali dell'API. Verifica che, DATI quei campi, la nostra logica di
 * aggregazione, disambiguazione campionati e gestione del budget di
 * chiamate funzioni correttamente.
 *
 * Uso: node test-sync-players-data.mjs
 * ----------------------------------------------------------------------------
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { applyConceded } from "./goals-conceded.mjs";

process.env.SYNC_RATE_LIMIT_DELAY_MS = "0"; // nei test non serve rispettare i rate limit reali
process.env.API_FOOTBALL_KEY = "fake-key-for-tests";

import {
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
} from "./sync-players-data.mjs";

let failures = 0;

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  OK  ${name}`))
    .catch((err) => {
      failures++;
      console.error(`  FAIL  ${name}`);
      console.error(`        ${err.message}`);
    });
}

function jsonResponse(body, paging) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ response: body, errors: {}, paging: paging || { current: 1, total: 1 } })
  };
}

function newPlayersMap() {
  return new Map();
}

async function main() {
  console.log("slugify()");
  await test("accenti e apostrofi diventano trattini", () => {
    assert.equal(slugify("N'Golo Kanté"), "n-golo-kante");
  });

  console.log("\ngetActiveLeagues() / getSeasonRange() - scope ridotto per i lanci di test");
  await test("senza variabili d'ambiente, restituisce tutto il catalogo", () => {
    delete process.env.SYNC_LEAGUES;
    assert.equal(getActiveLeagues().length, LEAGUES_TO_SYNC.length);
  });
  await test("con SYNC_LEAGUES impostata, restringe ai soli campionati indicati", () => {
    process.env.SYNC_LEAGUES = "seriea, laliga";
    const active = getActiveLeagues();
    assert.deepEqual(active.map((l) => l.id), ["seriea", "laliga"]);
    delete process.env.SYNC_LEAGUES;
  });
  await test("con SYNC_SEASON_FROM/TO impostate, restringe la finestra di stagioni", () => {
    process.env.SYNC_SEASON_FROM = "2015";
    process.env.SYNC_SEASON_TO = "2016";
    const range = getSeasonRange();
    assert.deepEqual(range, { from: 2015, to: 2016 });
    delete process.env.SYNC_SEASON_FROM;
    delete process.env.SYNC_SEASON_TO;
  });

  console.log("\nmatchLeague() - disambiguazione per nome + paese");
  await test("la Serie A italiana si risolve correttamente; un omonimo di un campionato non tracciato (Brasileirão, tolto per adesso) no", () => {
    var it = matchLeague("Serie A", "Italy");
    var br = matchLeague("Serie A", "Brazil");
    assert.ok(it, "la Serie A italiana deve essere trovata");
    assert.equal(it.id, "seriea");
    assert.equal(br, undefined, "il Brasileirão non è nel catalogo attuale: non deve risolversi, e soprattutto non deve confondersi con la Serie A italiana");
  });
  await test("un nome che non corrisponde a nessun campionato tracciato restituisce undefined", () => {
    assert.equal(matchLeague("Coppa Italia", "Italy"), undefined);
  });
  await test("riconosce il campionato anche con il prefisso '1.' che l'API usa solo in alcune stagioni (bug reale segnalato dall'utente: la Bundesliga usciva spezzata in più tappe sovrapposte perché 'Bundesliga' e '1. Bundesliga' non si consideravano lo stesso campionato)", () => {
    var conPrefisso = matchLeague("1. Bundesliga", "Germany");
    var senzaPrefisso = matchLeague("Bundesliga", "Germany");
    assert.ok(conPrefisso, "'1. Bundesliga' deve risolversi");
    assert.ok(senzaPrefisso, "'Bundesliga' deve risolversi");
    assert.equal(conPrefisso.id, "bundesliga");
    assert.equal(senzaPrefisso.id, "bundesliga");
    assert.equal(conPrefisso.id, senzaPrefisso.id, "devono risolversi allo STESSO campionato, non a due diversi");
  });

  console.log("\nmergePlayerEntry() - aggregazione carriera");
  await test("il nome per esteso si ricostruisce da firstname+lastname, non dalla forma abbreviata 'name' (bug reale: usciva 'L. Messi')", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 10, name: "L. Messi", firstname: "Lionel", lastname: "Messi", nationality: "Argentina" },
      statistics: [{ team: { name: "Barcellona" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 30, position: "Attacker" }, goals: { total: 20 } }]
    };
    mergePlayerEntry(players, entry, 2020);
    assert.equal(players.get(10).name, "Lionel Messi");
  });

  await test("senza firstname/lastname, ripiega sul campo 'name' così com'è", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 11, name: "Solo Nome", nationality: "Italy" },
      statistics: [{ team: { name: "Team" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 10, position: "Attacker" }, goals: { total: 1 } }]
    };
    mergePlayerEntry(players, entry, 2020);
    assert.equal(players.get(11).name, "Solo Nome");
  });

  await test("un giocatore già salvato con nome abbreviato si autocorregge se un passaggio successivo porta il nome per esteso", () => {
    const players = newPlayersMap();
    // prima "passata": solo il nome abbreviato (come nei dati già salvati prima del fix)
    mergePlayerEntry(players, {
      player: { id: 12, name: "L. Messi", nationality: "Argentina" },
      statistics: [{ team: { name: "Barcellona" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 10, position: "Attacker" }, goals: { total: 2 } }]
    }, 2015);
    assert.equal(players.get(12).name, "L. Messi");
    // seconda "passata" (run successivo): stavolta arriva anche il nome per esteso
    mergePlayerEntry(players, {
      player: { id: 12, name: "L. Messi", firstname: "Lionel", lastname: "Messi", nationality: "Argentina" },
      statistics: [{ team: { name: "Barcellona" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 20, position: "Attacker" }, goals: { total: 5 } }]
    }, 2016);
    assert.equal(players.get(12).name, "Lionel Messi", "il nome esistente deve autocorreggersi, non restare abbreviato");
  });

  await test("un prestito (stessa squadra, ma con un'interruzione nel mezzo) produce tappe separate, non un unico blocco che nasconde l'interruzione (bug reale segnalato dall'utente: Bologna 2015, Atalanta 2016, Bologna 2017 mostrato come 'Bologna 2015-2017')", () => {
    const players = newPlayersMap();
    const bologna = (season, apps, goals) => ({
      player: { id: 20, name: "Test Player" },
      statistics: [{ team: { name: "Bologna" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: apps, position: "Attacker" }, goals: { total: goals } }]
    });
    const atalanta = (season, apps, goals) => ({
      player: { id: 20, name: "Test Player" },
      statistics: [{ team: { name: "Atalanta" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: apps, position: "Attacker" }, goals: { total: goals } }]
    });
    mergePlayerEntry(players, bologna(2015, 20, 2), 2015);
    mergePlayerEntry(players, atalanta(2016, 5, 0), 2016);
    mergePlayerEntry(players, bologna(2017, 16, 2), 2017);

    const career = finalizeCareer(players.get(20));
    assert.equal(career.length, 3, "devono risultare TRE tappe distinte, non due (Bologna unito) o una sola");
    assert.equal(career[0].club, "Bologna"); assert.equal(career[0].years, "2015–2016");
    assert.equal(career[1].club, "Atalanta"); assert.equal(career[1].years, "2016–2017");
    assert.equal(career[2].club, "Bologna"); assert.equal(career[2].years, "2017–2018");
    assert.notEqual(career[0].years, "2015–2018", "non deve fondere le due tappe al Bologna in un unico intervallo che nasconde il prestito");
  });

  await test("un salto di anni allo STESSO club, senza nessun ALTRO club nel mezzo, SI fonde in un'unica tappa - rappresenta stagioni senza presenze (es. un infortunio lungo), non va spezzato come se avesse lasciato il club (caso reale: Koray Günter, Galatasaray 2013-2015 poi di nuovo 2017, zero presenze nel 2016 per la rottura del crociato - verificato che Galatasaray non ha mai avuto un'interruzione vera)", () => {
    const players = newPlayersMap();
    const galatasaray = (season, apps, goals) => ({
      player: { id: 22, name: "Test Player Infortunato" },
      statistics: [{ team: { name: "Galatasaray" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: apps, position: "Defender" }, goals: { total: goals } }]
    });
    mergePlayerEntry(players, galatasaray(2013, 7, 0), 2013);
    mergePlayerEntry(players, galatasaray(2014, 19, 0), 2014);
    mergePlayerEntry(players, galatasaray(2015, 16, 0), 2015);
    // 2016 mancante del tutto: nessuna riga, nessun altro club - un vero
    // vuoto nei dati, non un trasferimento altrove
    mergePlayerEntry(players, galatasaray(2017, 8, 0), 2017);

    const career = finalizeCareer(players.get(22));
    assert.equal(career.length, 1, "deve risultare UNA sola tappa, non due separate dal buco");
    assert.equal(career[0].years, "2013–2018");
    assert.equal(career[0].apps, 50, "le presenze devono sommarsi tutte insieme (7+19+16+8)");
  });

  await test("stesso club ma competizione tracciata diversa (es. retrocessione in Serie B, non tracciata, poi promozione) SI fonde in un'unica tappa - a differenza del prestito, qui il club 'di mezzo' è sempre lo stesso, quindi non c'è nulla da nascondere", () => {
    const players = newPlayersMap();
    const bolognaSerieA = (apps, goals) => ({
      player: { id: 21, name: "Test Player Retrocesso" },
      statistics: [{ team: { name: "Bologna" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: apps, position: "Attacker" }, goals: { total: goals } }]
    });
    mergePlayerEntry(players, bolognaSerieA(30, 3), 2015);
    // la stagione in Serie B non passa dallo sweep (non è un campionato
    // tracciato): simuliamo l'arrivo di quella riga come farebbe il
    // recupero completo, con league=null e leagueRaw valorizzato.
    const rec = players.get(21);
    rec.seasonRecords.push({ season: 2016, club: "Bologna", league: null, leagueRaw: "Serie B", country: "Italy", apps: 15, goals: 5 });
    mergePlayerEntry(players, bolognaSerieA(28, 4), 2017);

    const career = finalizeCareer(players.get(21));
    assert.equal(career.length, 1, "deve risultare UNA sola tappa: è sempre stato al Bologna, cambia solo il livello");
    assert.equal(career[0].years, "2015–2018");
    assert.equal(career[0].apps, 30 + 15 + 28, "le presenze si sommano comunque, a prescindere dal livello");
    assert.equal(career[0].league, "seriea", "mostra il campionato della stagione con più presenze (2015, 30 presenze in Serie A batte le 15 della Serie B in mezzo)");
  });

  await test("nessuna interruzione reale: stagioni consecutive nello stesso club restano un'unica tappa con l'intervallo giusto", () => {
    const players = newPlayersMap();
    const entryFor = (apps, goals) => ({
      player: { id: 21, name: "Test Player 2" },
      statistics: [{ team: { name: "Milan" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: apps, position: "Attacker" }, goals: { total: goals } }]
    });
    mergePlayerEntry(players, entryFor(20, 3), 2018);
    mergePlayerEntry(players, entryFor(25, 5), 2019);
    mergePlayerEntry(players, entryFor(18, 2), 2020);
    const career = finalizeCareer(players.get(21));
    assert.equal(career.length, 1);
    assert.equal(career[0].years, "2018–2021");
    assert.equal(career[0].apps, 63);
  });

  await test("un giocatore già arricchito con la carriera completa non viene più toccato dallo sweep (bug reale previsto dall'utente: rischiava di contare due volte la stessa stagione)", () => {
    const players = newPlayersMap();
    // simuliamo un giocatore già arricchito (come dopo fetchFullCareer)
    players.set(40, {
      id: 40, name: "Già Arricchito", nationality: "England", isGK: false,
      seasonRecords: [{ season: 2015, club: "Arsenal", league: "pl", leagueRaw: null, country: null, apps: 30, goals: 5 }],
      trophies: null, trophiesFetched: false, careerBackfilled: true
    });
    // lo sweep della Premier League lo ritrova nella stessa stagione
    mergePlayerEntry(players, {
      player: { id: 40, name: "Già Arricchito" },
      statistics: [{ team: { name: "Arsenal" }, league: { name: "Premier League", country: "England" }, games: { appearences: 30, position: "Attacker" }, goals: { total: 5 } }]
    }, 2015);
    const career = finalizeCareer(players.get(40));
    assert.equal(career.length, 1);
    assert.equal(career[0].apps, 30, "deve restare 30, non 60: lo sweep non deve aggiungere righe a un giocatore già arricchito");
  });

  await test("un giocatore già arricchito RICEVE comunque una stagione NUOVA mai vista prima (es. un trasferimento avvenuto dopo l'arricchimento) - solo la stagione già presente viene saltata, non tutte quelle future (bug reale trovato: Pietro Comuzzo, passato dalla Fiorentina al Torino a luglio 2026, mai aggiornato nonostante due mesi di sync successivi)", () => {
    const players = newPlayersMap();
    players.set(41, {
      id: 41, name: "Comuzzo Di Prova", nationality: "Italy", isGK: false,
      seasonRecords: [
        { season: 2023, club: "Fiorentina", league: "seriea", leagueRaw: null, country: null, apps: 4, goals: 0 },
        { season: 2024, club: "Fiorentina", league: "seriea", leagueRaw: null, country: null, apps: 37, goals: 1 },
        { season: 2025, club: "Fiorentina", league: "seriea", leagueRaw: null, country: null, apps: 27, goals: 1 }
      ],
      trophies: null, trophiesFetched: false, careerBackfilled: true
    });
    // Lo sweep del 2026 lo trova al Torino - una stagione mai vista prima
    mergePlayerEntry(players, {
      player: { id: 41, name: "Comuzzo Di Prova" },
      statistics: [{ team: { name: "Torino" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 6, position: "Defender" }, goals: { total: 0 } }]
    }, 2026);
    const career = finalizeCareer(players.get(41));
    assert.equal(career.length, 2, "devono risultare DUE tappe: Fiorentina (dalla carriera già arricchita) e Torino (la stagione nuova)");
    assert.equal(career[0].club, "Fiorentina");
    assert.equal(career[1].club, "Torino");
    assert.equal(career[1].apps, 6);

    // Controprova: se lo stesso sweep ritrova ANCHE una stagione già
    // presente (es. un doppio controllo sul 2025), quella va comunque
    // saltata come prima - non deve raddoppiare le presenze.
    mergePlayerEntry(players, {
      player: { id: 41, name: "Comuzzo Di Prova" },
      statistics: [{ team: { name: "Fiorentina" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 27, position: "Defender" }, goals: { total: 1 } }]
    }, 2025);
    const careerDopo = finalizeCareer(players.get(41));
    const fiorentina = careerDopo.find((c) => c.club === "Fiorentina");
    assert.equal(fiorentina.apps, 68, "deve restare 4+37+27=68, non raddoppiare il 2025 già presente");
  });

  await test("un blocco storico (da Wikipedia) è sempre una tappa a sé, con l'anno vero senza +1 (bug reale a cui fare attenzione: un blocco 2003-2008 non deve diventare '2003-2009')", () => {
    const players = newPlayersMap();
    players.set(50, {
      id: 50, name: "Test Blocco", nationality: "Argentina", isGK: false,
      seasonRecords: [
        { season: 2003, blockToYear: 2008, club: "Boca Juniors", league: null, leagueRaw: "Storico", country: null, apps: 63, goals: 6, source: "wikipedia" },
        { season: 2008, club: "Catania", league: "seriea", leagueRaw: null, country: null, apps: 11, goals: 0 }
      ],
      trophies: null, trophiesFetched: false, careerBackfilled: true
    });
    const career = finalizeCareer(players.get(50));
    assert.equal(career.length, 2, "il blocco e la stagione normale restano tappe separate");
    assert.equal(career[0].years, "2003–2008", "l'anno del blocco è già quello vero, NON deve avere +1");
    assert.equal(career[0].apps, 63);
    assert.equal(career[1].years, "2008–2009", "la stagione normale successiva usa comunque la sua formattazione abituale (intervallo vero, non solo l'anno nudo)");
  });
  await test("un blocco storico non si fonde MAI con una tappa normale adiacente dello stesso club, anche se gli anni sembrerebbero consecutivi", () => {
    const players = newPlayersMap();
    players.set(51, {
      id: 51, name: "Test Blocco Stesso Club", nationality: "Italy", isGK: false,
      seasonRecords: [
        { season: 2000, blockToYear: 2004, club: "Bologna", league: null, leagueRaw: "Storico", country: null, apps: 80, goals: 3, source: "wikipedia" },
        { season: 2005, club: "Bologna", league: "seriea", leagueRaw: null, country: null, apps: 25, goals: 2 }
      ],
      trophies: null, trophiesFetched: false, careerBackfilled: true
    });
    const career = finalizeCareer(players.get(51));
    assert.equal(career.length, 2, "blocco e tappa normale restano SEMPRE separati, mai fusi, anche con lo stesso club");
  });

  await test("due stagioni nello stesso club/campionato si aggregano in un solo stint", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 1, name: "Test Player", nationality: "Italy" },
      statistics: [{ team: { name: "Juventus" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 30, position: "Attacker" }, goals: { total: 10 } }]
    };
    mergePlayerEntry(players, entry, 2020);
    mergePlayerEntry(players, entry, 2021);
    const rec = players.get(1);
    const career = finalizeCareer(rec);
    assert.equal(career.length, 1);
    assert.equal(career[0].apps, 60);
    assert.equal(career[0].goals, 20);
    assert.equal(career[0].league, "seriea");
  });

  await test("una riga di un campionato non tracciato (Brasileirão) non finisce per errore nella Serie A italiana", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 2, name: "Giocatore Brasiliano", nationality: "Brazil" },
      statistics: [{ team: { name: "Flamengo" }, league: { name: "Serie A", country: "Brazil" }, games: { appearences: 20, position: "Attacker" }, goals: { total: 5 } }]
    };
    mergePlayerEntry(players, entry, 2020);
    const career = finalizeCareer(players.get(2));
    assert.equal(career.length, 0, "il Brasileirão non è nel catalogo attuale: la riga va scartata, non confusa con la Serie A italiana");
  });

  await test("un portiere: 'goals' nello stint è gol subiti, non fatti", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 3, name: "Portiere Test", nationality: "Spain" },
      statistics: [{ team: { name: "Real Sociedad" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 34, position: "Goalkeeper" }, goals: { total: 0, conceded: 41 } }]
    };
    mergePlayerEntry(players, entry, 2021);
    const rec = players.get(3);
    assert.equal(rec.isGK, true);
    assert.equal(finalizeCareer(rec)[0].goals, 41);
  });

  await test("una competizione non tracciata (coppa, amichevole) viene scartata silenziosamente", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 4, name: "Test Player 2", nationality: "England" },
      statistics: [
        { team: { name: "Arsenal" }, league: { name: "Premier League", country: "England" }, games: { appearences: 25, position: "Midfielder" }, goals: { total: 3 } },
        { team: { name: "Arsenal" }, league: { name: "FA Cup", country: "England" }, games: { appearences: 4, position: "Midfielder" }, goals: { total: 1 } }
      ]
    };
    mergePlayerEntry(players, entry, 2022);
    assert.equal(finalizeCareer(players.get(4)).length, 1, "solo la Premier League deve comparire, non la FA Cup");
  });
  await test("una squadra giovanile etichettata dalla fonte dati come campionato TRACCIATO vero viene comunque scartata (bug reale trovato dall'audit: 'Cesena U19' segnato come Serie A vera dall'API stessa)", () => {
    const players = newPlayersMap();
    const entry = {
      player: { id: 5, name: "Test Player Giovanile", nationality: "Italy" },
      statistics: [
        { team: { name: "Cesena U19" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 3, position: "Midfielder" }, goals: { total: 0 } }
      ]
    };
    mergePlayerEntry(players, entry, 2011);
    assert.equal(players.get(5).seasonRecords.length, 0, "non deve comparire nemmeno se il campionato dichiarato è uno di quelli tracciati");
  });

  console.log("\nsweepLeagueSeason() - paginazione e budget di chiamate");
  await test("segue la paginazione finché non arriva all'ultima pagina", async () => {
    resetPlanSeasonRangeForTests();
    let callCount = 0;
    global.fetch = async (url) => {
      callCount++;
      const page = Number(new URL(url).searchParams.get("page"));
      const body = [{
        player: { id: 100 + page, name: "Player " + page, nationality: "Italy" },
        statistics: [{ team: { name: "Team" + page }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 15, position: "Attacker" }, goals: { total: 2 } }]
      }];
      return jsonResponse(body, { current: page, total: 3 });
    };
    const players = newPlayersMap();
    const league = { id: "seriea", apiName: "Serie A", country: "Italy", numericId: 135 };
    const budget = { remaining: 100 };
    const result = await sweepLeagueSeason(league, 2023, players, budget);
    assert.equal(result.completed, true);
    assert.equal(callCount, 3, "deve chiamare tutte e 3 le pagine");
    assert.equal(players.size, 3, "deve aver trovato un giocatore per pagina");
  });

  await test("si ferma a metà (senza segnare completato) se il budget finisce durante la paginazione, con reason 'budget'", async () => {
    let callCount = 0;
    global.fetch = async (url) => {
      callCount++;
      const page = Number(new URL(url).searchParams.get("page"));
      return jsonResponse([], { current: page, total: 5 });
    };
    const players = newPlayersMap();
    const league = { id: "seriea", apiName: "Serie A", country: "Italy", numericId: 135 };
    const budget = { remaining: 2 }; // basta solo per 2 delle 5 pagine
    const result = await sweepLeagueSeason(league, 2023, players, budget);
    assert.equal(result.completed, false, "non deve segnarsi come completata se si ferma a metà");
    assert.equal(result.reason, "budget", "il motivo deve essere 'budget', non un errore generico");
    assert.equal(callCount, 2, "non deve fare più chiamate di quelle nel budget");
  });

  await test("un errore isolato (non di budget, non di limite stagioni) restituisce reason 'error', non 'budget' (bug reale: fermava tutto il run per un solo errore)", async () => {
    global.fetch = async () => { throw new Error("Connessione di rete interrotta"); };
    const players = newPlayersMap();
    const league = { id: "seriea", apiName: "Serie A", country: "Italy", numericId: 135 };
    const budget = { remaining: 100 };
    const result = await sweepLeagueSeason(league, 2023, players, budget);
    assert.equal(result.completed, false);
    assert.equal(result.reason, "error", "un errore isolato deve poter essere distinto da un budget esaurito, così chi chiama sa che può continuare con le altre combinazioni invece di fermare tutto");
  });

  console.log("\nfetchTrophies() - raggruppamento vittorie (dati puri, non più frasi in italiano)");
  await test("più vittorie nello stesso campionato si raggruppano con conteggio e stagioni, senza costruire frasi", async () => {
    global.fetch = async () =>
      jsonResponse([
        { league: "Serie A", country: "Italy", season: "2018/2019", place: "Winner" },
        { league: "Serie A", country: "Italy", season: "2019/2020", place: "Winner" },
        { league: "Serie A", country: "Italy", season: "2020/2021", place: "2nd Place" },
        { league: "Coppa Italia", country: "Italy", season: "2020/2021", place: "Winner" }
      ]);
    const trophies = await fetchTrophies(999);
    const seriea = trophies.find((t) => t.comp === "seriea");
    const coppa = trophies.find((t) => t.comp === "Coppa Italia"); // non nel catalogo LEAGUES_TO_SYNC: resta il nome grezzo
    assert.ok(seriea, "deve esserci una riga per la Serie A");
    assert.equal(seriea.count, 2, "due vittorie -> count 2, non una frase");
    assert.deepEqual(seriea.seasons, ["2018/2019", "2019/2020"]);
    assert.equal(typeof seriea.text, "undefined", "non deve più esserci un campo 'text' pre-scritto in italiano");
    assert.equal(seriea.country, null, "un campionato riconosciuto (seriea) non ha bisogno del paese per essere chiaro");
    assert.ok(coppa, "deve esserci una riga per la Coppa Italia");
    assert.equal(coppa.country, "Italy", "una competizione non riconosciuta deve portarsi dietro il paese, altrimenti resta ambigua");
  });

  await test("una 'Super Cup' vinta in due paesi diversi non si mescola in un'unica riga (bug reale segnalato dall'utente)", async () => {
    global.fetch = async () =>
      jsonResponse([
        { league: "Super Cup", country: "Italy", season: "2020", place: "Winner" },
        { league: "Super Cup", country: "Spain", season: "2021", place: "Winner" }
      ]);
    const trophies = await fetchTrophies(999);
    assert.equal(trophies.length, 2, "devono restare due righe distinte, non una sola fusa insieme");
    const it = trophies.find((t) => t.country === "Italy");
    const es = trophies.find((t) => t.country === "Spain");
    assert.ok(it && es, "una riga per l'Italia e una per la Spagna, ciascuna con il proprio paese");
    assert.equal(it.count, 1);
    assert.equal(es.count, 1);
  });

  await test("una vittoria duplicata senza stagione (bug reale: gonfiava il conteggio, es. Francesco Acerbi) non viene contata due volte", async () => {
    global.fetch = async () =>
      jsonResponse([
        { league: "Serie A", country: "Italy", season: "2023/2024", place: "Winner" },
        { league: "Serie A", country: "Italy", season: null, place: "Winner" }, // doppione della riga sopra, senza stagione
        { league: "Super Cup", country: "Italy", season: "2024", place: "Winner" },
        { league: "Super Cup", country: "Italy", season: "2023", place: "Winner" },
        { league: "Super Cup", country: "Italy", season: "2019", place: "Winner" },
        { league: "Super Cup", country: "Italy", season: null, place: "Winner" } // doppione di una delle tre sopra
      ]);
    const trophies = await fetchTrophies(999);
    const seriea = trophies.find((t) => t.comp === "seriea");
    const superCup = trophies.find((t) => t.comp === "Super Cup");
    assert.equal(seriea.count, 1, "una sola stagione vera (2023/2024): il duplicato senza stagione non deve contare");
    assert.equal(superCup.count, 3, "tre stagioni vere (2024, 2023, 2019): il duplicato senza stagione non deve portarlo a 4");
  });


  console.log("\nresolveLeagueApiIds() - risparmio con gli id già salvati");
  await test("non richiama l'API per un campionato il cui id è già salvato nel progresso (bug reale: si ricalcolava a ogni run)", async () => {
    process.env.SYNC_LEAGUES = "seriea";
    let callCount = 0;
    global.fetch = async () => { callCount++; return jsonResponse([]); };
    const budget = { remaining: 100 };
    const cachedIds = { seriea: 135 };
    await resolveLeagueApiIds(budget, cachedIds);
    assert.equal(callCount, 0, "non deve fare nessuna chiamata: l'id era già in cache");
    const seriea = getActiveLeagues().find((l) => l.id === "seriea");
    assert.equal(seriea.numericId, 135);
    delete process.env.SYNC_LEAGUES;
  });

  console.log("\nisLikelyDomesticLeague() - euristica coppe/nazionali vs campionato vero");
  await test("riconosce nomi di coppe e competizioni internazionali da escludere", () => {
    assert.equal(isLikelyDomesticLeague("FA Cup"), false);
    assert.equal(isLikelyDomesticLeague("Copa del Rey"), false);
    assert.equal(isLikelyDomesticLeague("UEFA Champions League"), false);
    assert.equal(isLikelyDomesticLeague("World Cup"), false);
    assert.equal(isLikelyDomesticLeague("Friendlies"), false);
    assert.equal(isLikelyDomesticLeague(null), false);
    assert.equal(isLikelyDomesticLeague("Coupe de France"), false, "bug reale segnalato dall'utente: lo spelling francese di 'coppa' non era mai stato escluso, passava sempre");
    assert.equal(isLikelyDomesticLeague("Coupe de la Ligue"), false, "stesso bug, altra coppa francese");
    assert.equal(isLikelyDomesticLeague("DFB Pokal"), false, "bug reale segnalato dall'utente: lo spelling tedesco di 'coppa' non era mai stato escluso, passava sempre");
    assert.equal(isLikelyDomesticLeague("KNVB Beker"), false, "bug reale trovato scandagliando i dati di Arnautovic: lo spelling olandese di 'coppa' non era mai stato escluso");
    assert.equal(isLikelyDomesticLeague("Taça de Portugal"), false, "stesso pattern, coppa portoghese - trovata prima che causasse un bug visibile, non dopo");
    assert.equal(isLikelyDomesticLeague("Taça da Liga"), false, "altra coppa portoghese");
    assert.equal(isLikelyDomesticLeague("Reserve League"), false, "squadre riserve di club: stessa scelta fatta per le giovanili, solo prima squadra");
  });
  await test("riconosce nomi di campionati veri come da includere", () => {
    assert.equal(isLikelyDomesticLeague("Primera División"), true);
    assert.equal(isLikelyDomesticLeague("Süper Lig"), true);
    assert.equal(isLikelyDomesticLeague("Serie A"), true);
  });
  await test("scarta le nazionali (anche giovanili) in base al nome della squadra, non del campionato (bug reale segnalato dall'utente: 'UEFA U17 Championship' passava perché non somiglia a nessuna coppa)", () => {
    assert.equal(isLikelyDomesticLeague("UEFA U17 Championship", "Slovenia U17"), false);
    assert.equal(isLikelyDomesticLeague("UEFA U19 Championship", "Slovenia U19"), false);
    assert.equal(isLikelyDomesticLeague("UEFA U21 Championship", "Slovenia U21"), false);
    assert.equal(isLikelyDomesticLeague("1. SNL", "Maribor"), true, "un vero club non deve essere scartato per errore");
  });
  await test("scarta anche le nazionali MAGGIORI (senza suffisso d'età) quando il nome squadra è esattamente un paese, qualunque sia il nome del torneo - copre amichevoli/tornei invitational mai visti prima, impossibili da elencare in anticipo per nome", () => {
    assert.equal(isLikelyDomesticLeague("Kirin Cup", "Italy"), false, "già coperto dalla parola 'cup', ma verifichiamo comunque");
    assert.equal(isLikelyDomesticLeague("Some Obscure Invitational Tournament", "Brazil"), false, "nessuna parola chiave lo coprirebbe: deve scattare dal nome squadra");
    assert.equal(isLikelyDomesticLeague("Serie A", "Independiente"), true, "un vero club non deve essere scartato");
    assert.equal(isLikelyDomesticLeague("Serie A", "America de Cali"), true, "un club che CONTIENE il nome di un paese ma non coincide con esso non va scartato: usiamo corrispondenza esatta, non una sottostringa");
    assert.equal(isLikelyDomesticLeague("Ligue 1", "Monaco"), true, "bug reale trovato testando clean-raw-data.mjs: il Monaco è sia un paese sia un club vero (AS Monaco, Ligue 1) - non è nemmeno membro FIFA, quindi non c'è nessuna vera nazionale del Monaco da perdere escludendolo dall'elenco");
  });
  await test("scarta le competizioni trovate scandagliando i dati reali con audit-raw-data.mjs (non ipotizzate a tavolino)", () => {
    assert.equal(isLikelyDomesticLeague("Campionato Primavera - 1"), false, "squadre giovanili di club: l'utente ha chiesto di escluderle, solo prima squadra");
    assert.equal(isLikelyDomesticLeague("MLS All-Star"), false);
    assert.equal(isLikelyDomesticLeague("Canadian Championship"), false);
    assert.equal(isLikelyDomesticLeague("EAFF E-1 Football Championship"), false);
    assert.equal(isLikelyDomesticLeague("WAFF Championship"), false);
    assert.equal(isLikelyDomesticLeague("AFC Championship U23"), false);
    assert.equal(isLikelyDomesticLeague("South American Championship U20"), false);
    assert.equal(isLikelyDomesticLeague("ASEAN Club Championship"), false);
    assert.equal(isLikelyDomesticLeague("Championship"), true, "il vero campionato inglese di Serie B non va scartato - trovato dall'audit come falso sospetto, confermato innocuo");
    assert.equal(isLikelyDomesticLeague("Regionalliga"), true, "vero campionato tedesco minore, non va scartato");
  });
  await test("riconosce anche i nomi per esteso delle nazionali maggiori che le sole parole chiave non coprivano ('European Championship', non 'Euro Championship')", () => {
    assert.equal(isLikelyDomesticLeague("UEFA European Championship"), false);
  });

  console.log("\nfetchFullCareer() - recupero della carriera completa, fuori dai campionati tracciati");
  await test("scarta le presenze in nazionale giovanile anche dentro il recupero completo (bug reale: comparivano mescolate nella carriera come se fossero un club)", async () => {
    global.fetch = async (url) => {
      const season = Number(new URL(url).searchParams.get("season"));
      if (season === 2011) {
        return jsonResponse([{
          player: { id: 35, name: "Test Player" },
          statistics: [
            { team: { name: "Maribor" }, league: { name: "1. SNL", country: "Slovenia" }, games: { appearences: 1, position: "Attacker" }, goals: { total: 0 } },
            { team: { name: "Slovenia U17" }, league: { name: "UEFA U17 Championship", country: "World" }, games: { appearences: 3, position: "Attacker" }, goals: { total: 0 } }
          ]
        }]);
      }
      return jsonResponse([]);
    };
    const budget = { remaining: 100 };
    const result = await fetchFullCareer(35, 1994, budget);
    assert.equal(result.records.length, 1, "solo il club vero deve comparire, non la nazionale U17");
    assert.equal(result.records[0].club, "Maribor");
  });
  await test("cattura anche un campionato estero non tracciato, con nome grezzo e paese (non lo scarta come farebbe la spazzolata normale)", async () => {
    global.fetch = async (url) => {
      const season = Number(new URL(url).searchParams.get("season"));
      if (season === 2010) {
        return jsonResponse([{
          player: { id: 30, name: "Test Player" },
          statistics: [{ team: { name: "Boca Juniors" }, league: { name: "Primera División", country: "Argentina" }, games: { appearences: 25, position: "Attacker" }, goals: { total: 8 } }]
        }]);
      }
      return jsonResponse([]);
    };

    const budget = { remaining: 100 };
    const result = await fetchFullCareer(30, 1990, budget); // birthYear 1990 -> parte dal 2005, arriva a copertura ampia
    assert.equal(result.completed, true);
    const argentina = result.records.find((r) => r.club === "Boca Juniors");
    assert.ok(argentina, "deve trovare la tappa argentina, che la spazzolata per campionato non vedrebbe mai");
    assert.equal(argentina.league, null, "non è nel nostro catalogo, quindi league resta null...");
    assert.equal(argentina.leagueRaw, "Primera División");
    assert.equal(argentina.country, "Argentina", "...ma il nome grezzo e il paese devono esserci, per poterlo mostrare comunque");
  });
  await test("scarta le righe di coppe/nazionali anche nel recupero completo", async () => {
    global.fetch = async (url) => {
      const season = Number(new URL(url).searchParams.get("season"));
      if (season === 2015) {
        return jsonResponse([{
          player: { id: 31, name: "Test Player 2" },
          statistics: [
            { team: { name: "Real Madrid" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 30, position: "Attacker" }, goals: { total: 10 } },
            { team: { name: "Real Madrid" }, league: { name: "Copa del Rey", country: "Spain" }, games: { appearences: 4, position: "Attacker" }, goals: { total: 1 } }
          ]
        }]);
      }
      return jsonResponse([]);
    };
    const budget = { remaining: 100 };
    const result = await fetchFullCareer(31, 1995, budget);
    assert.equal(result.records.length, 1, "solo la Liga deve comparire, non la Copa del Rey");
    assert.equal(result.records[0].league, "laliga", "questa invece È nel nostro catalogo, quindi league deve avere l'id interno");
  });
  await test("si ferma (senza completare) se il budget finisce a metà del recupero", async () => {
    let callCount = 0;
    global.fetch = async () => { callCount++; return jsonResponse([]); };
    const budget = { remaining: 3 };
    const result = await fetchFullCareer(32, 2000, budget); // dal 2015 al 2025 farebbe 11 chiamate, ma il budget ne concede solo 3
    assert.equal(result.completed, false);
    assert.equal(callCount, 3);
  });

  await test("si ferma dopo alcune stagioni vuote consecutive UNA VOLTA TROVATI dati reali (probabile ritiro), invece di controllare fino alla fine", async () => {
    let callCount = 0;
    global.fetch = async (url) => {
      callCount++;
      const season = Number(new URL(url).searchParams.get("season"));
      if (season === 2015) {
        return jsonResponse([{
          player: { id: 33, name: "Giocatore Ritirato" },
          statistics: [{ team: { name: "Milan" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 20, position: "Attacker" }, goals: { total: 3 } }]
        }]);
      }
      return jsonResponse([{ player: { id: 33, name: "Giocatore Ritirato" }, statistics: [] }]); // ritirato dal 2016 in poi
    };
    const budget = { remaining: 100 };
    // birthYear 2000 -> si parte proprio dal 2015 (2000+15): la prima stagione
    // controllata ha già i dati veri, così isoliamo l'effetto dell'arresto
    // anticipato senza mescolarlo alla fase "ancora non ha debuttato" (che è
    // giusto che costi chiamate, non è quello che stiamo misurando qui).
    // Senza l'arresto anticipato, andare dal 2015 al 2025 costerebbe 11 chiamate.
    const result = await fetchFullCareer(33, 2000, budget);
    assert.equal(result.completed, true);
    assert.ok(callCount < 11, `deve fermarsi prima del 2025 (ha fatto ${callCount} chiamate, senza il fix sarebbero state 11)`);
    assert.equal(result.records.length, 1, "la stagione vera trovata prima del ritiro deve comunque esserci");
  });

  await test("NON si ferma anticipatamente prima di aver trovato la prima stagione vera (stesso bug della vecchia euristica, da non ripetere)", async () => {
    let callCount = 0;
    global.fetch = async (url) => {
      callCount++;
      const season = Number(new URL(url).searchParams.get("season"));
      // debutta tardi: le prime 5 stagioni controllate sono vuote, la sesta ha dati veri
      if (season < 2020) return jsonResponse([{ player: { id: 34, name: "Debutto Tardivo" }, statistics: [] }]);
      return jsonResponse([{
        player: { id: 34, name: "Debutto Tardivo" },
        statistics: [{ team: { name: "Torino" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 15, position: "Attacker" }, goals: { total: 1 } }]
      }]);
    };
    const budget = { remaining: 100 };
    const result = await fetchFullCareer(34, 2000, budget); // parte dal 2015 (2000+15)
    const found = result.records.find((r) => r.club === "Torino");
    assert.ok(found, "deve arrivare comunque alla stagione vera del 2020, senza fermarsi prima per errore");
  });

  console.log("\ncurrentSeasonYear() - convenzione europea delle stagioni (agosto = inizio stagione nuova)");
  await test("prima di luglio, considera ancora in corso la stagione dell'anno precedente", () => {
    assert.equal(currentSeasonYear(new Date("2026-03-15")), 2025);
    assert.equal(currentSeasonYear(new Date("2026-06-30")), 2025);
  });
  await test("da luglio in poi, la stagione nuova è già iniziata", () => {
    assert.equal(currentSeasonYear(new Date("2026-07-01")), 2026);
    assert.equal(currentSeasonYear(new Date("2026-10-03")), 2026);
    assert.equal(currentSeasonYear(new Date("2026-12-31")), 2026);
  });

  console.log("\nfetchCurrentClub() - squadra attuale dall'endpoint transfers, per chi non ha ancora presenze nella stagione in corso");
  await test("prende il trasferimento più RECENTE in ordine di data, non il primo o l'ultimo dell'elenco restituito dall'API (non ci fidiamo del loro ordine)", async () => {
    global.fetch = async () =>
      jsonResponse([{
        player: { id: 55 },
        transfers: [
          { date: "2025-02-03", teams: { in: { name: "AC Milan" }, out: { name: "Fiorentina" } } },
          { date: "2026-07-02", teams: { in: { name: "Fiorentina" }, out: { name: "Lecce" } } }, // il più recente, ma scritto per PRIMO nell'elenco
          { date: "2025-08-10", teams: { in: { name: "Lecce" }, out: { name: "Fiorentina" } } }
        ]
      }]);
    const budget = { remaining: 100 };
    const result = await fetchCurrentClub(55, budget);
    assert.equal(result.club, "Fiorentina", "deve prendere il trasferimento del 2026-07-02 (il più recente), non quello scritto per primo");
    assert.equal(result.date, "2026-07-02");
  });
  await test("nessun trasferimento trovato: restituisce null invece di rompersi", async () => {
    global.fetch = async () => jsonResponse([{ player: { id: 56 }, transfers: [] }]);
    const budget = { remaining: 100 };
    const result = await fetchCurrentClub(56, budget);
    assert.equal(result, null);
  });
  await test("risposta vuota o malformata: restituisce null invece di rompere il resto del sync", async () => {
    global.fetch = async () => jsonResponse([]);
    const budget = { remaining: 100 };
    const result = await fetchCurrentClub(57, budget);
    assert.equal(result, null);
  });
  await test("un errore di rete isolato restituisce null (il giocatore viene riprovato in un run successivo), non interrompe tutto il sync", async () => {
    global.fetch = async () => { throw new Error("Connessione di rete interrotta"); };
    const budget = { remaining: 100 };
    const result = await fetchCurrentClub(58, budget);
    assert.equal(result, null);
  });

  await test("un giocatore sotto la soglia minima viene escluso dal dataset finale", () => {
    const players = newPlayersMap();
    mergePlayerEntry(players, {
      player: { id: 5, name: "Comparsa", nationality: "Italy" },
      statistics: [{ team: { name: "Team X" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 2, position: "Attacker" }, goals: { total: 0 } }]
    }, 2020);
    mergePlayerEntry(players, {
      player: { id: 6, name: "Titolare", nationality: "Italy" },
      statistics: [{ team: { name: "Team Y" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 150, position: "Attacker" }, goals: { total: 20 } }]
    }, 2020);
    const final = buildFinalDataset(players);
    assert.equal(final.length, 1, "solo il titolare deve superare la soglia MIN_APPS_TO_INCLUDE");
    assert.equal(final[0].name, "Titolare");
  });
  await test("la fama (visite Wikipedia) arriva ai giocatori che la hanno; chi non ce l'ha riceve null, mai zero (zero vorrebbe dire 'poco famoso', null vuol dire 'non lo sappiamo')", () => {
    const players = newPlayersMap();
    [[7, "Famoso"], [8, "Sconosciuto"]].forEach(([id, name]) => {
      mergePlayerEntry(players, {
        player: { id, name, nationality: "Italy" },
        statistics: [{ team: { name: "Team Z" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position: "Midfielder" }, goals: { total: 5 } }]
      }, 2020);
    });
    const fameById = new Map([["7", 52000]]); // id come stringa, come nel file wikipedia-views.json
    const final = buildFinalDataset(players, null, fameById);
    assert.equal(final.find((p) => p.name === "Famoso").fame, 52000);
    assert.equal(final.find((p) => p.name === "Sconosciuto").fame, null);
    // senza il file delle visite, nessuno ha la fama e non si rompe nulla
    const senza = buildFinalDataset(players, null, null);
    assert.ok(senza.every((p) => p.fame === null));
  });
  await test("la fama per lingua arriva ai giocatori che la hanno: pagina assente = 0, lingua non scaricata = chiave assente, giocatore mai elaborato = nessun campo fameLang", () => {
    const players = newPlayersMap();
    [[7, "Elaborato"], [8, "Mai elaborato"]].forEach(([id, name]) => {
      mergePlayerEntry(players, {
        player: { id, name, nationality: "Italy" },
        statistics: [{ team: { name: "Team Z" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position: "Midfielder" }, goals: { total: 5 } }]
      }, 2020);
    });
    const langs = new Map([["7", { it: { title: "X", avgMonthlyViews: 300 }, de: { title: null }, fr: { title: "Y", avgMonthlyViews: null } }]]);
    const final = buildFinalDataset(players, null, null, null, langs);
    const a = final.find((p) => p.name === "Elaborato");
    assert.deepEqual(a.fameLang, { it: 300, de: 0, fr: 0 });
    assert.ok(!("fameLang" in final.find((p) => p.name === "Mai elaborato")));
  });
  await test("il ruolo arriva nel gioco solo se è valido, e mai per i portieri (per loro vale isGK)", () => {
    const players = newPlayersMap();
    [[1, "Terzino", "Defender"], [2, "Senza Dato", "Attacker"], [3, "Valore Strano", "Attacker"], [4, "Portiere", "Goalkeeper"]].forEach(([id, name, position]) => {
      mergePlayerEntry(players, {
        player: { id, name, nationality: "Italy" },
        statistics: [{ team: { name: "Team Z" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position }, goals: { total: 5 } }]
      }, 2020);
    });
    const roleOf = (list, name) => list.find((p) => p.name === name).role;
    const final = buildFinalDataset(players, null, null, null, null, { 1: "DM", 3: "X", 4: "A" });
    assert.equal(roleOf(final, "Terzino"), "DM");
    ["Senza Dato", "Valore Strano", "Portiere"].forEach((name) => assert.equal(roleOf(final, name), undefined));
    assert.ok(buildFinalDataset(players).every((p) => !("role" in p)));
  });
  await test("le tappe senza nome del club ('Squadra sconosciuta') non compaiono nella carriera finale, salvo se sono l'unica cosa nota", () => {
    const rec = {
      id: 47516, name: "Aleix Garcia Serrano", nationality: "Spain",
      seasonRecords: [
        { season: 2014, club: "Villarreal II", league: "laliga", apps: 7, goals: 0 },
        { season: 2014, club: "Squadra sconosciuta", league: "laliga", apps: 5, goals: 0 },
        { season: 2017, club: "Girona", league: "laliga", apps: 20, goals: 0 }
      ]
    };
    const career = finalizeCareer(rec);
    assert.ok(!career.some((c) => /sconosciuta/i.test(c.club)), "nessuna tappa senza nome");
    assert.equal(career.length, 2);
    const solo = finalizeCareer({ id: 1, name: "Solo", nationality: "Spain", seasonRecords: [{ season: 2015, club: "Squadra sconosciuta", league: "laliga", apps: 30, goals: 1 }] });
    assert.equal(solo.length, 1, "se e' l'unica tappa nota la teniamo");
  });
  await test("un giocatore bocciato dal controllo Wikipedia (excludedIds) non compare nel dataset finale, anche se sopra la soglia presenze", () => {
    const players = newPlayersMap();
    mergePlayerEntry(players, {
      player: { id: 7, name: "Bocciato", nationality: "Italy" },
      statistics: [{ team: { name: "Team Z" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position: "Attacker" }, goals: { total: 5 } }]
    }, 2020);
    mergePlayerEntry(players, {
      player: { id: 8, name: "Promosso", nationality: "Italy" },
      statistics: [{ team: { name: "Team W" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position: "Attacker" }, goals: { total: 5 } }]
    }, 2020);
    const final = buildFinalDataset(players, new Set([7]));
    assert.equal(final.length, 1, "il bocciato deve sparire, il promosso restare");
    assert.equal(final[0].name, "Promosso");
  });
  await test("senza excludedIds (nessun file wikipedia-check.json), il comportamento resta identico a prima - nessuno escluso", () => {
    const players = newPlayersMap();
    mergePlayerEntry(players, {
      player: { id: 9, name: "Qualunque", nationality: "Italy" },
      statistics: [{ team: { name: "Team V" }, league: { name: "Serie A", country: "Italy" }, games: { appearences: 100, position: "Attacker" }, goals: { total: 5 } }]
    }, 2020);
    const final = buildFinalDataset(players); // nessun secondo argomento, come nei run senza il file
    assert.equal(final.length, 1, "senza excludedIds nessuno deve essere escluso");
  });

  console.log("\nBlocchi storici, alias e ordine di Wikipedia (casi reali segnalati dall'utente)");
  await test("Lichtsteiner: 'Grasshopper' (blocco Wikipedia, 79 presenze) assorbe le righe 'Grasshoppers' (1+25) e si allunga fino alla fine vera della tappa", () => {
    const rec = {
      id: 1444, name: "Stephan Lichtsteiner",
      seasonRecords: [
        { season: 2001, club: "Grasshoppers", apps: 1, goals: 0 },
        { season: 2001, blockToYear: 2002, club: "Grasshopper", apps: 79, goals: 4, source: "wikipedia" },
        { season: 2002, club: "Grasshoppers", apps: 25, goals: 0 },
        { season: 2005, club: "Lille", apps: 31, goals: 1 }
      ],
      wikiEntries: [
        { team: "Grasshopper", from: 2001, to: 2005, apps: 79, goals: 4 },
        { team: "Lille", from: 2005, to: 2008, apps: 89, goals: 5 }
      ]
    };
    const career = finalizeCareer(rec);
    assert.equal(career.filter((c) => /grasshopper/i.test(c.club)).length, 1, "una sola tappa Grasshoppers, non tre");
    assert.equal(career[0].apps, 79);
    assert.equal(career[0].years, "2001\u20132005");
  });
  await test("Ballo-Tour\u00e9: 'PSG II' e 'Paris Saint-Germain B' sono lo stesso club, il blocco assorbe le tre stagioni", () => {
    const rec = {
      id: 105, name: "Fod\u00e9 Ballo-Tour\u00e9",
      seasonRecords: [
        { season: 2014, club: "PSG II", apps: 17, goals: 0 },
        { season: 2014, blockToYear: 2015, club: "Paris Saint-Germain B", apps: 53, goals: 1, source: "wikipedia" },
        { season: 2015, club: "PSG II", apps: 21, goals: 0 },
        { season: 2016, club: "PSG II", apps: 15, goals: 1 },
        { season: 2017, club: "Lille", apps: 27, goals: 0 }
      ],
      wikiEntries: [{ team: "Paris Saint-Germain B", from: 2014, to: 2017, apps: 53, goals: 1 }, { team: "Lille", from: 2017, to: 2019 }]
    };
    const career = finalizeCareer(rec);
    assert.equal(career.length, 2);
    assert.equal(career[0].apps, 53);
  });
  await test("un blocco con meno presenze delle righe normali dello stesso club \u00e8 ridondante e viene tolto (le righe normali restano)", () => {
    const rec = {
      id: 9, name: "Ridondante",
      seasonRecords: [
        { season: 2011, club: "Juventus", league: "seriea", apps: 30, goals: 2 },
        { season: 2012, club: "Juventus", league: "seriea", apps: 28, goals: 4 },
        { season: 2011, blockToYear: 2012, club: "Juventus", apps: 6, goals: 0, source: "wikipedia" }
      ]
    };
    const career = finalizeCareer(rec);
    assert.equal(career.length, 1);
    assert.equal(career[0].apps, 58);
  });
  await test("Ballo-Touré: il blocco Milan Futuro 2024-2025 viene accorciato perché Le Havre (2024) viene dopo", () => {
    const career = finalizeCareer({
      id: 105, name: "Fodé Ballo-Touré",
      seasonRecords: [
        { season: 2023, club: "Fulham", apps: 6, goals: 0 },
        { season: 2024, blockToYear: 2025, club: "Milan Futuro ()", apps: 3, goals: 0, source: "wikipedia" },
        { season: 2024, club: "Le Havre", apps: 10, goals: 0 },
        { season: 2025, club: "Metz", apps: 13, goals: 0 }
      ],
      wikiEntries: [
        { team: "Fulham", from: 2023, to: 2024 }, { team: "Milan Futuro", from: 2024, to: 2025 },
        { team: "Le Havre", from: 2025, to: 2025 }, { team: "Metz", from: 2025, to: 2026 }
      ]
    });
    const clubs = career.map((c) => c.club + " " + c.years);
    assert.ok(clubs.some((s) => s === "Milan Futuro 2024"), clubs.join(" | "));
    assert.ok(clubs.some((s) => /^Le Havre 2024/.test(s)), clubs.join(" | "));
    assert.ok(clubs.findIndex((s) => /^Milan/.test(s)) < clubs.findIndex((s) => /^Le Havre/.test(s)));
  });
  await test("Tomori: tappa Chelsea dei nostri dati e blocco Chelsea di Wikipedia consecutivi diventano una sola tappa", () => {
    const career = finalizeCareer({
      id: 19209, name: "Tomori",
      seasonRecords: [
        { season: 2015, club: "Chelsea", apps: 1, goals: 0 },
        { season: 2016, club: "Brighton", apps: 9, goals: 0 },
        { season: 2016, blockToYear: 2017, club: "Chelsea", apps: 17, goals: 1, source: "wikipedia" }
      ],
      wikiEntries: [{ team: "Chelsea", from: 2016, to: 2017 }, { team: "Brighton", from: 2017, to: 2017 }]
    });
    assert.equal(career.filter((c) => /chelsea/i.test(c.club)).length, 1, career.map((c) => c.years + " " + c.club).join(" | "));
    assert.equal(career[0].apps, 17);
  });
  await test("riga normale seguita da un blocco dello stesso club con MENO presenze: le presenze si sommano, non si perdono", () => {
    const career = finalizeCareer({
      id: 1, name: "X",
      seasonRecords: [
        { season: 2015, club: "Livorno", apps: 47, goals: 1 },
        { season: 2016, blockToYear: 2017, club: "Livorno", apps: 8, goals: 0, source: "wikipedia" }
      ]
    });
    assert.equal(career.length, 1);
    assert.equal(career[0].apps, 55);
  });
  await test("la tappa aperta su Wikipedia ('2021-') segna current; quella chiusa ('2025-2026') no", () => {
    const open = finalizeCareer({ id: 2, name: "A", seasonRecords: [{ season: 2025, club: "AC Milan", apps: 33, goals: 1 }], wikiEntries: [{ team: "AC Milan", from: 2021, to: 2021 }] });
    const closed = finalizeCareer({ id: 3, name: "B", seasonRecords: [{ season: 2025, club: "Metz", apps: 13, goals: 0 }], wikiEntries: [{ team: "Metz", from: 2025, to: 2026 }] });
    assert.equal(open[open.length - 1].current, true);
    assert.equal(closed[closed.length - 1].current, undefined);
  });
  await test("tappa aperta riconosciuta anche se il nome del club differisce un po' (Shaqiri: 'FC Basel 1893' e 'FC Basel')", () => {
    const c = finalizeCareer({ id: 307, name: "S", seasonRecords: [{ season: 2024, club: "FC Basel 1893", apps: 34, goals: 10 }, { season: 2025, club: "FC Basel 1893", apps: 34, goals: 10 }], wikiEntries: [{ team: "FC Basel", from: 2024, to: 2024 }] });
    assert.equal(c[c.length - 1].current, true);
  });
  await test("tappa aperta del club proprietario con un prestito scritto dopo su Wikipedia (Gatti: Juventus '2022-', poi Frosinone)", () => {
    const c = finalizeCareer({ id: 4, name: "G", seasonRecords: [{ season: 2025, club: "Juventus", apps: 20, goals: 1 }], wikiEntries: [{ team: "Juventus", from: 2022, to: 2022 }, { team: "Frosinone", from: 2022, to: 2022 }] });
    assert.equal(c[c.length - 1].current, true);
  });
  await test("Dzeko: 'FC Schalke 04' (nostri dati) e 'Schalke 04' (Wikipedia) sono lo stesso club: Schalke e' l'ultima tappa ed e' attuale", () => {
    const c = finalizeCareer({ id: 790, name: "D", seasonRecords: [
      { season: 2024, club: "Fenerbahce", apps: 35, goals: 17 },
      { season: 2025, club: "FC Schalke 04", apps: 11, goals: 5 },
      { season: 2025, club: "Fiorentina", apps: 11, goals: 0 }
    ], wikiEntries: [{ team: "Fenerbah\u00e7e", from: 2023, to: 2025 }, { team: "Fiorentina", from: 2025, to: 2026 }, { team: "Schalke 04", from: 2026, to: 2026 }] });
    assert.equal(c[c.length - 1].club, "FC Schalke 04");
    assert.equal(c[c.length - 1].current, true);
  });
  await test("le squadre B restano distinte dalla prima squadra nel confronto con Wikipedia ('Nice II' non e' 'Nice')", () => {
    const c = finalizeCareer({ id: 5, name: "H", seasonRecords: [
      { season: 2013, club: "Nice II", apps: 15, goals: 0 }, { season: 2014, club: "Nice", apps: 8, goals: 0 }
    ], wikiEntries: [{ team: "Nice", from: 2013, to: 2014 }] });
    assert.equal(c.length, 2);
  });
  const row = (season, club, apps) => ({ season, club, apps, goals: 0 });
  const clubsOf = (seasonRecords) => finalizeCareer({ id: 6, name: "R", seasonRecords }).map((s) => `${s.years} ${s.club} ${s.apps}`);
  await test("riserva DOPO la prima squadra: sparisce, e le due parti di prima squadra tornano una sola", () => {
    assert.deepEqual(clubsOf([row(2022, "Barcelona", 4), row(2023, "Barcelona II", 1), row(2024, "Barcelona", 100)]), ["2022–2025 Barcelona 104"]);
  });
  await test("riserva DOPO la prima squadra: resta se toglierla lascerebbe anni vuoti, sparisce se quella stagione è già coperta", () => {
    assert.deepEqual(clubsOf([row(2018, "Monaco", 54), row(2019, "Monaco II", 1), row(2020, "Como", 17)]), ["2018–2019 Monaco 54", "2019–2020 Monaco II 1", "2020–2021 Como 17"]);
    assert.deepEqual(clubsOf([row(2018, "Monaco", 54), row(2019, "Como", 17), row(2020, "Monaco II", 1)]), ["2018–2019 Monaco 54", "2019–2020 Como 17", "2020–2021 Monaco II 1"]);
    const c = finalizeCareer({ id: 7, name: "F", seasonRecords: [row(2020, "Monaco", 54), row(2021, "Monaco", 3), row(2021, "Monaco II", 1), row(2022, "Como", 17)], wikiEntries: [{ team: "Monaco", from: 2018, to: 2021 }, { team: "Monaco B", from: 2021, to: 2022 }, { team: "Como", from: 2022, to: 2023 }] });
    assert.deepEqual(c.map((s) => `${s.years} ${s.club}`), ["2020–2022 Monaco", "2022–2023 Como"]);
  });
  await test("unendo due parti di prima squadra resta il campionato del gioco, anche se ha meno presenze (Heinz Müller, Naki)", () => {
    const at = (season, club, apps, league, leagueRaw) => ({ season, club, apps, goals: 0, league, leagueRaw });
    const muller = finalizeCareer({ id: 8, name: "M", seasonRecords: [at(2009, "FSV Mainz 05", 40, null, "Bundesliga"), at(2010, "FSV Mainz 05 II", 2, null, "Regionalliga"), at(2011, "FSV Mainz 05", 15, "bundesliga", null)] });
    assert.deepEqual(muller.map((s) => [s.apps, s.league]), [[55, "bundesliga"]]);
    const naki = finalizeCareer({ id: 9, name: "N", seasonRecords: [at(2009, "FC St. Pauli", 50, null, "2. Bundesliga"), at(2010, "St. Pauli II", 20, "bundesliga", null), at(2011, "FC St. Pauli", 21, null, "2. Bundesliga")] });
    assert.deepEqual(naki.map((s) => [s.apps, s.league]), [[71, "bundesliga"]]);
  });
  await test("riserva PRIMA della prima squadra, o di un club mai frequentato in prima squadra: resta", () => {
    assert.deepEqual(clubsOf([row(2010, "Le Havre II", 57), row(2011, "Le Havre", 9)]), ["2010–2011 Le Havre II 57", "2011–2012 Le Havre 9"]);
    assert.deepEqual(clubsOf([row(2010, "Lille", 9), row(2011, "Lens II", 20)]), ["2010–2011 Lille 9", "2011–2012 Lens II 20"]);
  });
  await test("altri nomi: dai titoli Wikipedia nelle altre lingue, senza parentesi, doppioni o nomi già noti", () => {
    const rec = { name: "Jonathan Cícero Moreira", displayName: "Jonathan Moreira" };
    assert.deepEqual(otherNamesOf(rec, { it: { title: "Jonathan Cícero Moreira" }, fr: { title: "Jonathan (football)" }, de: { title: "Jonathan" } }), ["Jonathan"]);
    assert.deepEqual(otherNamesOf(rec, null), []);
  });
  await test("nomi di battesimo: 'Ciprian' da solo non basta, cognomi e nomi d'arte sì", () => {
    const of = (name, displayName, otherNames) => ({ name, displayName, otherNames });
    const [tata, jonathan, sandro, samuel, vini, son, samu, zambo] = addGivenNames([
      of("Anton Ciprian Tătărușanu", "Ciprian Tătărușanu"),
      of("Moreira Jonathan Cícero", "Jonathan Moreira", ["Jonathan"]),
      of("Alex Sandro Lobo Silva", "Alex Sandro"),
      of("Walter Adrián Samuel Luján", null),
      of("Vinícius José Oliveira Júnior", "Vinícius Júnior"),
      of("Heung-Min Son", "Son Heung-min"),
      of("Samuel Omorodion Aghehowa", "Samu Aghehowa", ["Samu Omorodion"]),
      of("André-Frank Zambo Anguissa", "Frank Anguissa"),
      of("Omorodion Rossi", null),
      of("José Rossi", null), of("Adrián Bianchi", null), of("Adrián Neri", null), of("Samuel Verdi", null), of("Marco Oliveira", null)
    ]);
    assert.deepEqual(tata.givenNames, ["ciprian"]);
    assert.equal(jonathan.givenNames, undefined);
    assert.equal(sandro.givenNames, undefined);
    assert.deepEqual(samuel.givenNames, ["adrian"]);
    assert.deepEqual(vini.givenNames, ["jose"]);
    assert.equal(son.givenNames, undefined);
    assert.equal(samu.givenNames, undefined); // nel mazzo di prova c'è anche un Omorodion di nome
    assert.equal(zambo.givenNames, undefined);
  });
  await test("prestito in mezzo a una permanenza: niente anni vuoti e totale nella parte giusta", () => {
    const block = (season, blockToYear, club, apps, more) => ({ season, blockToYear, club, league: null, leagueRaw: "Storico", apps, goals: apps == null ? null : 1, source: "wikipedia", ...more });
    const rows = (club, from, to, apps) => Array.from({ length: to - from + 1 }, (_, i) => ({ season: from + i, club, league: "seriea", apps, goals: 0 }));
    const show = (c) => c.map((s) => `${s.years} ${s.club} ${s.apps}`);
    // Ambrosini
    assert.deepEqual(show(finalizeCareer({ id: 1, name: "A", seasonRecords: [block(1995, 1997, "AC Milan", 344), block(1997, 1998, "Vicenza", 27), ...rows("AC Milan", 2005, 2012, 20)],
      wikiEntries: [{ team: "AC Milan", from: 1995, to: 1997, apps: 344, goals: 1 }, { team: "Vicenza", from: 1997, to: 1998, apps: 27, isLoan: true }] })),
      ["1995–1997 AC Milan null", "1997–1998 Vicenza 27", "1998–2013 AC Milan 344"]);
    // Fernandinho
    assert.deepEqual(show(finalizeCareer({ id: 2, name: "F", seasonRecords: [block(2005, 2006, "Shakhtar Donetsk", 184), ...rows("Shakhtar Donetsk", 2009, 2012, 20)],
      wikiEntries: [{ team: "Shakhtar Donetsk", from: 2005, to: 2013, apps: 184, goals: 31 }] })), ["2005–2013 Shakhtar Donetsk 184"]);
    // Rio Ferdinand: dopo il prestito non c'era nessuna riga del West Ham
    assert.deepEqual(show(finalizeCareer({ id: 4, name: "R", seasonRecords: [block(1995, 1996, "West Ham United", 127), block(1996, 1997, "Bournemouth", 10), ...rows("Leeds", 2000, 2001, 20)],
      wikiEntries: [{ team: "West Ham United", from: 1995, to: 1996, apps: 127 }, { team: "Bournemouth", from: 1996, to: 1997, apps: 10, isLoan: true }, { team: "Leeds United", from: 2000, to: 2002, apps: 54 }] })),
      ["1995–1996 West Ham United null", "1996–1997 Bournemouth 10", "1997–2000 West Ham United 127", "2000–2002 Leeds 40"]);
    // Resti di codice nei nomi dei club
    assert.deepEqual(show(finalizeCareer({ id: 5, name: "T", seasonRecords: [block(2009, 2010, "Team Bury{{efn", 5), block(2010, 2011, "{{ill|Fanna BK|sv", 6), block(2011, 2012, "Tapatío[https://x.y/z Nome]", 7)] })),
      ["2009–2010 Team Bury 5", "2010–2011 Fanna BK 6", "2011–2012 Tapatío 7"]);
    // Pirlo: il rientro dal prestito resta dopo il prestito, con presenze non note
    assert.deepEqual(show(finalizeCareer({ id: 3, name: "P", seasonRecords: [block(1998, 1999, "Inter Milan", 22), block(1999, 2000, "Reggina", 28), block(2000, 2001, "Inter Milan", null, { afterLoan: "Reggina" }), ...rows("AC Milan", 2001, 2002, 30)],
      wikiEntries: [{ team: "Inter Milan", from: 1998, to: 1999, apps: 22 }, { team: "Reggina", from: 1999, to: 2000, apps: 28, isLoan: true }, { team: "AC Milan", from: 2001, to: 2011, apps: 284 }] })).slice(0, 3),
      ["1998–1999 Inter Milan 22", "1999–2000 Reggina 28", "2000–2001 Inter Milan null"]);
  });
  await test("riconosce le riserve con nomi diversi e non confonde club diversi", () => {
    assert.equal(reserveParent("Willem II"), null);
    assert.equal(reserveParent("Barcelona"), null);
    for (const [r, first] of [["Jong Ajax", "Ajax"], ["Milan Futuro", "AC Milan"], ["Bilbao Athletic", "Athletic Club"], ["Brest II", "Stade Brestois 29"], ["1860 München II", "TSV 1860 München"], ["Juventus Next Gen", "Juventus"], ["Real Madrid Castilla", "Real Madrid"]])
      assert.ok(isParentClub(reserveParent(r), first), `${r} -> ${first}`);
    for (const [r, other] of [["1860 München II", "Bayern München"], ["Real Madrid II", "Atletico Madrid"], ["Sporting Gijón II", "Sporting CP"]])
      assert.ok(!isParentClub(reserveParent(r), other), `${r} -/-> ${other}`);
  });
  await test("le parentesi vuote lasciate da Wikipedia non finiscono nel nome del club ('Milan Futuro ()')", () => {
    const career = finalizeCareer({ id: 3, name: "X", seasonRecords: [{ season: 2024, club: "Milan Futuro ()", apps: 3, goals: 0 }] });
    assert.equal(career[0].club, "Milan Futuro");
  });
  await test("Noa Lang: nello stesso anno l'ordine \u00e8 quello di Wikipedia (Napoli, Galatasaray in prestito, poi di nuovo Napoli) e le due tappe Napoli non si fondono", () => {
    const rec = {
      id: 544, name: "Noa Lang",
      seasonRecords: [
        { season: 2024, club: "PSV Eindhoven", apps: 29, goals: 11 },
        { season: 2025, club: "Galatasaray", apps: 15, goals: 0 },
        { season: 2025, club: "Napoli", league: "seriea", apps: 18, goals: 1 },
        { season: 2026, club: "Napoli", league: "seriea", apps: 4, goals: 0 }
      ],
      wikiEntries: [
        { team: "PSV", from: 2023, to: 2025 },
        { team: "Napoli", from: 2025, to: 2025 },
        { team: "Galatasaray", from: 2026, to: 2026 }
      ]
    };
    const clubs = finalizeCareer(rec).map((c) => c.club);
    assert.deepEqual(clubs, ["PSV Eindhoven", "Napoli", "Galatasaray", "Napoli"]);
  });
  await test("un club che compare pi\u00f9 volte su Wikipedia conta per la tappa giusta, non per la prima comparsa (Insigne: Pescara 2011 e 2025)", () => {
    const rec = {
      id: 5, name: "Insigne",
      seasonRecords: [
        { season: 2024, club: "Toronto FC", apps: 20, goals: 1 },
        { season: 2025, club: "Toronto FC", apps: 12, goals: 0 },
        { season: 2025, club: "Pescara", apps: 13, goals: 1 }
      ],
      wikiEntries: [
        { team: "Pescara", from: 2011, to: 2012 },
        { team: "Toronto FC", from: 2022, to: 2025 },
        { team: "Pescara", from: 2025, to: 2026 }
      ]
    };
    assert.deepEqual(finalizeCareer(rec).map((c) => c.club), ["Toronto FC", "Pescara"]);
  });

  console.log("\nPersistenza tra run (raw-players.json, sync-progress.json)");
  await test("i giocatori grezzi salvati si ricaricano identici (round-trip)", async () => {
    const tmpDir = "persist-test-tmp";
    await fs.mkdir(tmpDir, { recursive: true });
    const originalCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const players = newPlayersMap();
      mergePlayerEntry(players, {
        player: { id: 7, name: "Da Salvare", nationality: "Spain" },
        statistics: [{ team: { name: "Club Salvato" }, league: { name: "La Liga", country: "Spain" }, games: { appearences: 40, position: "Defender" }, goals: { total: 1 } }]
      }, 2021);

      await saveRawPlayers(players);
      const reloaded = await loadRawPlayers();
      const rec = reloaded.get(7);
      assert.ok(rec, "il giocatore deve essere ricaricato");
      assert.equal(finalizeCareer(rec)[0].apps, 40);

      const progress = await loadProgress();
      progress.completed.add("laliga:2021");
      progress.leagueIds.seriea = 135; // simula un id campionato già risolto in un run precedente
      await saveProgress(progress);
      const reloadedProgress = await loadProgress();
      assert.ok(reloadedProgress.completed.has("laliga:2021"));
      assert.equal(reloadedProgress.leagueIds.seriea, 135, "anche gli id dei campionati devono persistere tra un run e l'altro (bug reale: si ricalcolavano ogni volta)");
    } finally {
      process.chdir(originalCwd);
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  await test("gol subiti dei portieri presi da Wikipedia solo se anni e presenze combaciano", () => {
    const c = (years, club, apps, goals) => ({ years, club, apps, goals });
    const w = (from, to, team, apps, conceded, alt) => ({ from, to, team, apps, conceded, ...(alt ? { alt } : {}) });
    const show = (career, spells) => applyConceded(career, spells).map((x) => (x.gc ? x.goals : "-"));
    // Sepe: play-off nella nota, zero gol subiti veri, Salernitana in due tappe
    assert.deepEqual(show([c("2011–2013", "Pisa", 39, 0), c("2017–2018", "Napoli", 1, 0), c("2021–2025", "Salernitana", 51, 72)],
      [w(2011, 2013, "Pisa", 35, 39, [{ apps: 39, conceded: 43 }]), w(2009, 2011, "Napoli", 1, 2), w(2016, 2018, "Napoli", 1, 0), w(2022, 2023, "Salernitana", 33, 51), w(2024, 2025, "Salernitana", 18, 22)]), [43, 0, 73]);
    // Nome italiano della squadra: presenze identiche; presenze diverse: niente numero
    assert.deepEqual(show([c("2012–2012", "Sevilla", 8, 0), c("2000–2003", "Real Madrid C", 62, 0)],
      [w(2012, 2013, "Siviglia", 8, 11), w(2002, 2003, "Real Madrid C", 31, 30)]), [11, "-"]);
    // Remiro: il nostro totale è più basso di quello già contato da Wikipedia
    assert.deepEqual(applyConceded([c("2019–2027", "Real Sociedad", 263, 276)], [w(2019, 9999, "Real Sociedad", 248, 292)]).map((x) => x.goals), [0]);
    // Squadra B e prima squadra non si confondono
    assert.deepEqual(show([c("2003–2005", "Real Madrid B", 41, 0)], [w(2003, 2005, "Real Madrid", 41, 29)]), ["-"]);
  });

  console.log(`\n${failures === 0 ? "Tutti i test passati." : failures + " test falliti."}`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
  {
    const S = (rec) => finalizeCareer({ id: 1, name: "X", ...rec }).map((c) => `${c.years} ${c.club} ${c.apps}/${c.goals}`);
    const w = (season, blockToYear, club, apps, goals) => ({ season, blockToYear, club, apps, goals, source: "wikipedia" });
    assert.deepEqual(S({ seasonRecords: [{ season: 2019, club: "Johor Darul Takzim FC", apps: 46, goals: 1 }, w(2019, 2020, "Johor Darul Ta'zim", 46, 1)] }), ["2019–2020 Johor Darul Ta'zim 46/1"]);
    assert.deepEqual(S({ seasonRecords: [{ season: 2009, club: "Penarol", apps: 16, goals: 1 }, w(2006, 2007, "Peñarol", 29, 6), w(2007, 2008, "Monterrey", 32, 3)] }).map((x) => x.split(" ")[1]), ["Peñarol", "Monterrey", "Peñarol"]);
    assert.equal(S({ seasonRecords: [w(2010, 2011, "Lazio", 20, 1), { season: 2011, club: "Torino", apps: 20, goals: 1 }] }).length, 2, "club diversi con gli stessi numeri restano due tappe");
    assert.equal(S({ seasonRecords: [w(2010, 2012, "Aris", 20, 1), { season: 2014, club: "Aris Limassol", apps: 20, goals: 1 }] }).length, 2, "Aris Salonicco e Aris Limassol restano distinti");
    const jota = S({ seasonRecords: [w(2010, 2012, "Celta B", 68, 22), { season: 2010, club: "Celta Vigo", apps: 4, goals: 0 }], wikiEntries: [{ team: "Celta B", from: 2010, to: 2012, apps: 68, goals: 22 }, { team: "Celta", from: 2011, to: 2012, apps: 4, goals: 0 }] });
    assert.ok(jota.includes("2010–2012 Celta B 68/22"), "il taglio di un blocco non lascia anni vuoti");
    const row = (season, club, apps, goals) => ({ season, club, apps, goals });
    assert.deepEqual(S({ seasonRecords: [row(2014, "Carpi", 30, 5), row(2014, "Athletic Carpi", 30, 5), row(2015, "Carpi", 36, 5), row(2015, "Athletic Carpi", 36, 5), row(2016, "Carpi", 47, 14), row(2016, "Athletic Carpi", 47, 14)] }), ["2014–2017 Carpi 113/24"], "Lasagna: la stessa stagione con due nomi non si somma");
    assert.deepEqual(S({ seasonRecords: [row(2020, "Troyes", 10, 1), row(2020, "Estac Troyes", 12, 2)] }), ["2020–2021 Troyes 22/3"], "due nomi con numeri diversi si sommano");
    assert.deepEqual(S({ seasonRecords: [row(2015, "Baniyas SC", 23, 11), w(2015, 2016, "Baniyas Club", 23, 11)] }).length, 1, "Belfodil: una sola tappa al Baniyas");
    assert.deepEqual(S({ seasonRecords: [row(2005, "Pergolettese", 33, 0), w(2005, 2006, "Pizzighettone", 33, 0)], wikiEntries: [{ team: "Pizzighettone", from: 2005, to: 2006, apps: 33, goals: 0 }] }), ["2005–2006 Pizzighettone 33/0"], "Padelli: resta il nome dell'epoca");
    assert.ok(S({ seasonRecords: [w(2016, 2018, "OB", 61, 0), row(2018, "Odense", 1, 0), row(2019, "Odense", 34, 0), row(2020, "Odense", 31, 0)], wikiEntries: [{ team: "OB", from: 2016, to: 2021, apps: 61, goals: 0 }] })[0].startsWith("2016–2021 OB"), "Christensen: all'OB dal 2016");
    const erf = S({ seasonRecords: [row(2006, "FC Rot-Weiß Erfurt", 28, 9), row(2007, "FC Rot-Weiß Erfurt", 28, 16), w(2006, 2007, "Rot-Weiß Erfurt", 74, 34), row(2008, "1. FC Nürnberg", 14, 3)], wikiEntries: [{ team: "Rot-Weiß Erfurt", from: 2006, to: 2009, apps: 74, goals: 34 }] });
    assert.ok(erf.length === 2 && erf[0].startsWith("2006–2008") && erf[0].endsWith("74/34"), "Bunjaku: le presenze e il 2008 restano");
    assert.equal(S({ seasonRecords: [row(2021, "UD Logroñés", 31, 0), w(2023, 2024, "SD Logroñés", 32, 0)] }).filter((x) => x.includes("SD Logroñés")).length, 1, "SD e UD Logroñés sono due club diversi");
    assert.ok(S({ seasonRecords: [row(2016, "1. FC Köln", 13, 0), w(2016, 2017, "1. Köln", 13, 0)] })[0].includes("1. FC Köln"), "resta il nome delle nostre stagioni");
    const pin = S({ seasonRecords: [{ season: 2003, club: "Celta Vigo", apps: 6, goals: 0 }, w(2003, 2004, "Chievo", 6, 0), { season: 2005, club: "Sporting CP", apps: 4, goals: 0 }], wikiEntries: [{ team: "Chievo", from: 2003, to: 2004, apps: 6, goals: 0 }, { team: "Celta", from: 2004, to: 2004, apps: 6, goals: 0 }] });
    assert.ok(pin.includes("2003–2004 Chievo 6/0"), "Pinilla: il 2004 non resta vuoto");
    const old = finalizeCareer({ id: 1, name: "X", seasonRecords: [{ season: 2020, club: "Cagliari", apps: 9, goals: 0 }], wikiEntries: [{ team: "Cagliari", from: 2021, to: 2021, apps: 9, goals: 0 }] });
    assert.ok(!old.at(-1).current, "chi ha smesso anni fa non ha una squadra attuale");
    console.log("  OK  lo stesso club scritto in due modi compare una volta sola");
  }

