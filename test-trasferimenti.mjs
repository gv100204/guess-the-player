// Prove senza rete di trasferimenti.mjs. Uso: node test-trasferimenti.mjs
import assert from "node:assert/strict";
import { parseRows, updatePlayer, loadLeagueClubs, sameClub } from "./trasferimenti.mjs";

const clubs = loadLeagueClubs();
const box = (rows) => rows.map(([y, t, c, g], i) => `| years${i + 1} = ${y}\n| clubs${i + 1} = ${t}\n| caps${i + 1} = ${c}\n| goals${i + 1} = ${g}`).join("\n");
const W = (team, from, to, apps, x = {}) => ({ team, from, to, apps, goals: 0, isLoan: false, ...x });
const R = (club, from, to, apps) => Array.from({ length: to - from + 1 }, (_, i) => ({ season: from + i, club, league: "seriea", leagueRaw: null, country: null, apps, goals: 0 }));
const run = (recs, entries, rows, name = "Mario Rossi") => updatePlayer({ id: 1, name, displayName: name, seasonRecords: recs }, { entries }, parseRows(box(rows)), { season: 2026, clubs });
let n = 0;
const test = (t, f) => { f(); n++; console.log("  OK  " + t); };
const T = "[[Torino FC|Torino]]", G = "[[Genoa CFC|Genoa]]";

test("lettura: tappa aperta, chiusa, prestito, zero presenze, note", () => {
  const r = parseRows(box([["2020–2024", T, "90", "3"], ["2024–", G + "<ref>x|y=1</ref>", "0", "0"], ["2026", "→ " + T + " (loan)", "", ""]]));
  assert.deepEqual(r.map((x) => [x.team, x.from, x.to, x.open, x.apps, x.isLoan]), [["Torino", 2020, 2024, false, 90, false], ["Genoa", 2024, 2024, true, 0, false], ["Torino", 2026, 2026, false, null, true]]);
});
test("nomi: stesse squadre scritte in modo diverso, mai prima squadra e riserve", () => {
  assert.ok(sameClub("Inter", "Inter Milan")); assert.ok(sameClub("Al Sadd", "Al-Sadd SC"));
  assert.ok(!sameClub("Real Madrid", "Real Madrid B")); assert.ok(!sameClub("Manchester City", "Manchester United"));
});
test("cessione a gennaio: chiude la squadra di prima e aggiunge la nuova, con il campionato", () => {
  const r = run(R("Torino", 2023, 2025, 30), [W("Torino", 2023, 2023, 95)], [["2023–2027", T, "105", "0"], ["2027–", G, "0", "0"]]);
  assert.deepEqual(r.dopo, ["2023–2027 Torino (105)", "2027 Genoa (0) attuale"]);
  assert.equal(r.rec.seasonRecords.at(-1).league, "seriea"); assert.equal(r.eventi[0].da, "Torino"); assert.deepEqual(r.dubbi, []);
});
test("prestito a gennaio", () => {
  const r = run(R("Torino", 2023, 2025, 30), [W("Torino", 2023, 2023, 95)], [["2023–", T, "105", "0"], ["2027–", "→ " + G + " (loan)", "2", "0"]]);
  assert.deepEqual(r.dopo, ["2023–2027 Torino (105)", "2027 Genoa (2) attuale"]); assert.equal(r.eventi[0].tipo, "prestito");
});
test("fine prestito a gennaio: torna dal proprietario", () => {
  const r = run([...R("Torino", 2023, 2025, 30), { season: 2026, blockToYear: 2026, club: "Genoa", league: null, apps: 5, goals: 0, source: "wikipedia" }], [W("Torino", 2023, 2023, 90), W("Genoa", 2026, 2026, 5, { isLoan: true })], [["2023–", T, "90", "0"], ["2026–2027", "→ " + G + " (loan)", "9", "0"]]);
  assert.equal(r.eventi[0].tipo, "rientro"); assert.match(r.dopo.at(-1), /Torino.*attuale/); assert.match(r.dopo.at(-2), /Genoa/);
});
test("comprato e subito prestato: la squadra che compra non fa tappa", () => {
  const r = run(R("Torino", 2023, 2025, 30), [W("Torino", 2023, 2023, 90)], [["2023–2027", T, "95", "0"], ["2027–", "[[Juventus FC|Juventus]]", "0", "0"], ["2027–", "→ " + G + " (loan)", "0", "0"]]);
  assert.ok(!r.dopo.some((s) => /Juventus/.test(s))); assert.match(r.dopo.at(-1), /Genoa/);
});
test("nessun cambio: nessun evento, rilanciare non aggiunge nulla", () => {
  const rows = [["2023–2027", T, "105", "0"], ["2027–", G, "3", "0"]];
  const a = run(R("Torino", 2023, 2025, 30), [W("Torino", 2023, 2023, 95)], rows);
  const b = updatePlayer(a.rec, a.wiki, parseRows(box(rows)), { season: 2026, clubs });
  assert.deepEqual(b.eventi, []); assert.deepEqual(b.dopo, a.dopo);
});
test("squadra già vista dall'API con un altro nome: niente doppione", () => {
  const r = run([...R("Torino", 2023, 2025, 30), { season: 2026, club: "Ferencvarosi TC", league: null, apps: null, goals: null, source: "transfers" }], [W("Torino", 2023, 2026, 90)], [["2023–2026", T, "90", "0"], ["2026–", "[[Ferencvárosi TC|Ferencváros]]", "4", "1"]]);
  assert.deepEqual(r.eventi, []); assert.equal(r.dopo.length, 2); assert.match(r.dopo[1], /\(4\)/);
});
test("nome del giocatore al posto della squadra: tolto", () => {
  const r = run([...R("Torino", 2023, 2025, 30), { season: 2026, club: "Rossi Mario", league: null, apps: null, goals: null, source: "transfers" }], [W("Torino", 2023, 2026, 90)], [["2023–2026", T, "90", "0"]]);
  assert.equal(r.eventi[0].tipo, "nome-come-squadra"); assert.deepEqual(r.dopo, ["2023–2026 Torino (90)"]);
});
test("pagina di un omonimo: non si tocca niente", () => {
  const r = run(R("Torino", 2023, 2025, 30), [W("Torino", 2023, 2023, 90), W("Lecce", 2020, 2023, 50)], [["2015–2019", "[[Santos FC|Santos]]", "90", "0"], ["2027–", G, "1", "0"]]);
  assert.equal(r.eventi.length, 0); assert.match(r.dubbi[0], /non corrisponde/);
});
test("tappa aperta con il solo anno d'inizio: arriva a oggi e tiene le presenze", () => {
  const r = run([...R("Torino", 2020, 2023, 30), { season: 2024, blockToYear: 2024, club: "Genoa", league: null, apps: 60, goals: 0, source: "wikipedia" }], [W("Torino", 2020, 2024, 120), W("Genoa", 2024, 2024, 60)], [["2020–2024", T, "120", "0"], ["2024–", G, "85", "0"]]);
  assert.equal(r.dopo.at(-1), "2024–2027 Genoa (85) attuale");
});
console.log(`\nTutte le ${n} prove passate.`);
