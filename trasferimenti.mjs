// Logica (senza rete) dell'aggiornamento dei trasferimenti: legge le righe
// della scheda di Wikipedia, le confronta con i nostri dati e aggiorna un
// giocatore. Le regole sono provate in test-trasferimenti.mjs.
import { finalizeCareer, normClub, isSameClubName, clubLooksLikePlayerName } from "./sync-players-data.mjs";

import fs from "node:fs";

const norm = (t) => t.replace(/_/g, " ").replace(/\./g, "").replace(/\s*\((?:football|association football)\)/i, "").replace(/\s+/g, " ").trim().toLowerCase();
export function loadLeagueClubs(file = new URL("./squadre-campionati.json", import.meta.url)) {
  const j = JSON.parse(fs.readFileSync(file, "utf8")), m = new Map();
  for (const [league, clubs] of Object.entries(j)) if (typeof clubs === "object") for (const [page, club] of Object.entries(clubs)) m.set(norm(page), { club, league });
  // Per esteso o con il nome vecchio, come capita nelle schede.
  for (const [a, b] of [["Paris Saint-Germain F.C.", "Paris Saint-Germain FC"], ["Stade Brest 29", "Stade Brestois 29"], ["Stade de Brest", "Stade Brestois 29"], ["AC ChievoVerona", null], ["1899 Hoffenheim", "TSG Hoffenheim"], ["TSG 1899 Hoffenheim", "TSG Hoffenheim"], ["FC Internazionale Milano", "Inter Milan"], ["Inter Milano", "Inter Milan"], ["Deportivo de La Coruña", "Deportivo de A Coruña"], ["SC Bastia", null], ["Troyes AC", "ES Troyes AC"], ["Atalanta B.C.", "Atalanta BC"], ["S.C. Braga", "S.C. Braga"], ["Vitória de Guimarães", "Vitória S.C."], ["Club Atlético de Madrid", "Atlético Madrid"], ["Venezia F.C.", "Venezia FC"], ["Parma Calcio", "Parma Calcio 1913"]]) if (b && m.has(norm(b))) m.set(norm(a), m.get(norm(b)));
  return m;
}
export const clubOfLink = (clubs, link) => (link && clubs?.get(norm(link))) || null;

const field = (name) => new RegExp(`\\|\\s*${name}(\\d+)\\s*=[ \\t]*((?:(?!\\n|\\|\\s*\\w+\\s*=).)*)`, "gi");
const grab = (re, text) => { const o = {}; let m; while ((m = re.exec(text))) if (!(m[1] in o)) o[m[1]] = m[2].trim(); return o; };

function cleanTeam(raw) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[^>]*\/>|<ref[^>]*>.*?(<\/ref>|$)/gi, "")
    .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2").replace(/\{\{[^}]*\}\}/g, "").replace(/<[^>]+>/g, "")
    .replace(/→/g, "").replace(/\(\s*(on loan|loan|dual registration|trial)\s*\)/gi, "").replace(/'{2,}/g, "")
    .replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
}

/** Righe della carriera da professionista. open = tappa ancora in corso ("2024–"). */
export function parseRows(text) {
  if (!text) return [];
  const t = text.replace(/&ndash;|&#8211;|\{\{(?:snd|ndash|spaced ndash|endash)\}\}/gi, "–").replace(/&nbsp;/g, " ");
  const years = grab(field("years"), t), teams = grab(field("(?:clubs|team)"), t), caps = grab(field("caps"), t), goals = grab(field("goals"), t);
  const rows = [];
  for (const i of Object.keys(years).sort((a, b) => a - b)) {
    if (!teams[i]) continue;
    const y = years[i].replace(/<!--[\s\S]*?-->/g, "").replace(/<ref[^>]*\/>|<ref[^>]*>.*?(<\/ref>|$)/gi, "").replace(/\{\{[^}]*\}\}/g, "");
    const n = y.match(/\d{4}/g);
    const team = cleanTeam(teams[i]);
    if (!n || !team) continue;
    const from = Number(n[0]), closed = n.length > 1;
    const open = !closed && /\d{4}\s*(?:[–—-]|to)\s*(?:present)?\s*$/i.test(y.trim());
    const num = (s) => { const m = (s || "").replace(/<!--[\s\S]*?-->/g, "").match(/\d+/); return m ? Number(m[0]) : null; };
    rows.push({ team, from, to: closed ? Number(n[n.length - 1]) : from, open, apps: num(caps[i]), goals: num(goals[i]), link: (teams[i].match(/\[\[([^\]|#]+)/) || [])[1]?.trim() || null, isLoan: /→|\(\s*(on loan|loan|dual registration)\s*\)/i.test(teams[i]) });
  }
  return rows;
}

const RESERVE = / (ii|iii|b|c|castilla|u ?\d\d|reserves?|next gen|futuro)$/;
const isReserve = (c) => RESERVE.test(normClub(c));
export function sameClub(a, b) {
  if (!a || !b) return false;
  if (isSameClubName(a, b)) return true;
  if (isReserve(a) !== isReserve(b)) return false;
  // "Al Sadd" / "Al-Sadd SC", "Inter" / "Inter Milan": tutte le parole dell'una nell'altra
  const w = (c) => normClub(c).split(" ").filter((x) => x.length > 2);
  const [s, l] = [w(a), w(b)].sort((x, y) => x.length - y.length);
  return s.length > 0 && s.every((x) => l.includes(x)) && !(s.length === 1 && /^(real|city|united|athletic|sporting|racing|club|deportivo|atletico|dynamo|dinamo|union|san|los|new)$/.test(s[0]));
}

// Nomi scritti in due lingue: una parola lunga con lo stesso inizio.
function alike(a, b) {
  if (isReserve(a) !== isReserve(b)) return false;
  const w = (c) => normClub(c).split(" ").filter((x) => x.length > 4);
  return w(a).some((x) => w(b).some((y) => x.slice(0, 5) === y.slice(0, 5)));
}

const show = (c) => c.map((s) => `${s.years} ${s.club}${s.apps == null ? "" : ` (${s.apps})`}${s.current ? " attuale" : ""}`);

// L'API a volte dava come "squadra attuale" il nome del giocatore ("Smalling
// Chris"): nel gioco svelerebbe la risposta. Toglie quelle righe da rec.
export function dropNameClubs(rec) {
  const bad = (rec.seasonRecords || []).filter((r) => r.source === "transfers" && r.club && (clubLooksLikePlayerName(r.club, rec.name) || clubLooksLikePlayerName(r.club, rec.displayName)));
  if (bad.length) rec.seasonRecords = rec.seasonRecords.filter((r) => !bad.includes(r));
  return bad.map((r) => r.club);
}

/**
 * Aggiorna un giocatore. season = stagione in corso (2026 = 2026/27).
 * Non cambia rec e wiki: restituisce { rec, wiki, eventi, dubbi, prima, dopo }.
 */
export function updatePlayer(rec, wiki, rows, { season, clubs = null }) {
  const R = structuredClone(rec), W = structuredClone(wiki);
  const eventi = [], dubbi = [];
  const before = finalizeCareer({ ...rec, wikiEntries: wiki.entries });

  // La pagina deve essere ancora della stessa persona, e la stessa carriera.
  const old = wiki.entries.filter((e) => e.to >= e.from);
  const kept = old.filter((e) => rows.some((r) => sameClub(r.team, e.team))).length;
  if (rows.length === 0) return { rec, wiki, eventi, dubbi: ["scheda non leggibile"], prima: show(before), dopo: show(before) };
  if (old.length > 0 && kept < old.length * 0.6) return { rec, wiki, eventi, dubbi: ["la pagina non corrisponde più alla carriera salvata"], prima: show(before), dopo: show(before) };

  dropNameClubs(R).forEach((c) => eventi.push({ tipo: "nome-come-squadra", da: c, a: null }));
  const gone = []; // righe "squadra attuale" dell'API sostituite da Wikipedia
  const used = new Set(), at = new Map(); // riga -> tappa salvata
  const known = (row) => clubOfLink(clubs, row.link);
  const touch = (club, row, delta) => {
    // Presenze della stagione in corso nella squadra di prima o attuale.
    const mine = R.seasonRecords.filter((r) => sameClub(r.club, club) && !r.afterLoan);
    if (mine.length === 0) return;
    const last = mine.reduce((a, b) => ((b.blockToYear ?? b.season) >= (a.blockToYear ?? a.season) ? b : a));
    if (last.blockToYear != null) {
      if (last.season < row.from - 1) return;
      // Tappa aperta scritta con il solo anno d'inizio ("2024"): dura fino a
      // oggi, se dopo non c'è nient'altro. Altrimenti il totale di più stagioni
      // finirebbe in un anno solo e verrebbe scartato come impossibile.
      const alone = !R.seasonRecords.some((r) => r !== last && (r.blockToYear ?? r.season) > last.season);
      if (row.open && last.season < season && last.blockToYear <= season && alone) last.blockToYear = season + 1;
      const years = Math.max(1, Math.max(last.blockToYear, row.open ? 0 : row.to) - last.season);
      if (row.apps != null && row.apps <= 70 * years) { last.apps = row.apps; last.goals = row.goals || 0; }
      if (!row.open && row.to > last.blockToYear) last.blockToYear = row.to;
      return;
    }
    if (last.season < season - 1) return;
    const earlier = mine.filter((r) => r.blockToYear == null && r.season < season && r.season >= row.from - 1);
    const sum = (k) => earlier.reduce((a, r) => a + (r[k] || 0), 0);
    let apps = row.apps == null ? null : row.apps - sum("apps"), goals = row.apps == null ? null : (row.goals || 0) - sum("goals");
    // Le fonti non contano sempre allo stesso modo: se il conto non torna,
    // valgono solo le presenze aggiunte da Wikipedia dall'ultima lettura.
    if (apps != null && (apps < delta.apps || apps > 40)) { apps = Math.max(0, Math.min(40, delta.apps)); goals = Math.max(0, delta.goals); }
    if (goals != null) goals = Math.max(0, goals);
    const cur = R.seasonRecords.find((r) => r.season === season && r.blockToYear == null && sameClub(r.club, club));
    if (cur) { if (apps != null && (cur.apps == null || cur.source === "wikipedia")) { cur.apps = apps; cur.goals = goals; } return; }
    R.seasonRecords.push({ season, club: last.club, league: known(row)?.league || null, leagueRaw: null, country: null, apps, goals, source: "wikipedia" });
  };

  // 1. Tappe che conoscevamo già: presenze nuove ed eventuale chiusura.
  for (const row of rows) {
    let i = W.entries.findIndex((e, k) => !used.has(k) && e.from === row.from && sameClub(e.team, row.team));
    if (i < 0) i = W.entries.findIndex((e, k) => !used.has(k) && sameClub(e.team, row.team) && e.from >= row.from - 1 && e.from <= row.to + 1 && !!e.isLoan === row.isLoan);
    if (i < 0) continue;
    used.add(i); row.known = true; at.set(row, W.entries[i]);
    const e = W.entries[i], wasOpen = typeof e.open === "boolean" ? e.open : e.from === e.to;
    if (!row.open && row.to < season) continue;
    const delta = { apps: Math.max(0, (row.apps || 0) - (e.apps || 0)), goals: Math.max(0, (row.goals || 0) - (e.goals || 0)) };
    const changed = delta.apps > 0 || (wasOpen && !row.open && row.to > e.to);
    if (row.open || row.to > season) { if (changed || !row.open) touch(row.team, row, delta); }
    if (wasOpen && !row.open && row.to > e.to) { row.justClosed = true; e.to = row.to; }
    else if (row.to === row.from && e.to === e.from && !row.open && wasOpen) row.justClosed = row.to >= season;
    if (row.apps != null) { e.apps = row.apps; e.goals = row.goals || 0; }
    e.open = row.open;
  }

  // 2. Tappe nuove, dalla stagione in corso in poi. Senza presenze contano
  // solo se è la squadra di adesso: chi compra e presta subito non fa tappa.
  const openLoan = rows.some((r) => r.isLoan && r.open);
  const fresh = rows.filter((r) => !r.known && r.from >= season && (r.apps > 0 || (r.open && (r.isLoan || !openLoan))));
  for (const row of fresh) {
    const entry = { team: row.team, from: row.from, to: row.to, apps: row.apps, goals: row.goals || 0, isLoan: row.isLoan, open: row.open };
    // Stesso ordine della scheda: prima della prima tappa nota che viene dopo.
    const next = rows.slice(rows.indexOf(row) + 1).find((r) => at.has(r));
    const pos = next ? W.entries.indexOf(at.get(next)) : W.entries.length;
    W.entries.splice(pos, 0, entry); at.set(row, entry);
    const name = known(row)?.club || row.team;
    const recent = R.seasonRecords.filter((r) => (r.blockToYear ?? r.season) >= season && r.season >= row.from - 1 && !r.afterLoan);
    let have = recent.find((r) => sameClub(r.club, name) || sameClub(r.club, row.team));
    // "Ferencvarosi TC" / "Ferencváros", "Neftchi Baku" / "Neftçi"
    if (!have) have = recent.find((r) => r.source === "transfers" && alike(r.club, row.team));
    if (have) { // l'API l'aveva già vista: aggiungiamo solo le presenze
      entry.team = have.club;
      if (have.apps == null && row.apps != null) { have.apps = row.apps; have.goals = row.goals || 0; }
      continue;
    }
    const orphan = recent.find((r) => r.source === "transfers" && !rows.some((x) => sameClub(x.team, r.club) || alike(x.team, r.club)));
    // Wikipedia elenca un'altra squadra per la stessa stagione: vale quella.
    if (orphan) { R.seasonRecords.splice(R.seasonRecords.indexOf(orphan), 1); gone.push(orphan.club); }
    R.seasonRecords.push({ season: row.from, blockToYear: row.to, club: name, league: known(row)?.league || null, leagueRaw: "Storico", country: null, apps: row.apps, goals: row.apps == null ? null : row.goals || 0, source: "wikipedia" });
    const before1 = rows.slice(0, rows.indexOf(row)).filter((r) => r.apps > 0 || r.known).at(-1);
    const host = row.isLoan ? rows.filter((r) => !r.isLoan && r.open).at(-1) : null;
    eventi.push({ tipo: row.isLoan ? "prestito" : "arrivo", da: (host || before1)?.team || null, a: name, anno: row.from, chiusa: !row.open });
  }
  if (fresh.length >= 3) dubbi.push(`${fresh.length} tappe nuove insieme`);

  // 3. Prestito finito e proprietario ancora aperto: è rientrato.
  const endedLoan = rows.filter((r) => r.isLoan && r.justClosed).at(-1);
  const host = rows.filter((r) => !r.isLoan && r.open).at(-1);
  if (endedLoan && host && !openLoan && !fresh.includes(host) && !sameClub(host.team, endedLoan.team)) {
    const cur = finalizeCareer({ ...R, wikiEntries: W.entries }).at(-1);
    if (!sameClub(cur.club, host.team) && !sameClub(cur.club, known(host)?.club)) {
      const mine = R.seasonRecords.filter((r) => sameClub(r.club, host.team)).at(-1);
      const club = mine?.club || known(host)?.club || host.team;
      R.seasonRecords.push({ season: endedLoan.to, blockToYear: endedLoan.to, club, league: known(host)?.league || null, leagueRaw: "Storico", country: null, apps: null, goals: null, source: "wikipedia", afterLoan: endedLoan.team });
      eventi.push({ tipo: "rientro", da: endedLoan.team, a: club, anno: endedLoan.to });
    }
  } else if (!rows.some((r) => r.open) && rows.some((r) => r.justClosed) && before.at(-1)?.current) {
    eventi.push({ tipo: "fine", da: rows.filter((r) => r.justClosed).at(-1).team, a: null, anno: rows.at(-1).to });
  }

  const career = finalizeCareer({ ...R, wikiEntries: W.entries });
  const after = show(career);
  // Controlli sul risultato
  const lost = before.filter((s) => !gone.includes(s.club) && !clubLooksLikePlayerName(s.club, rec.name) && !clubLooksLikePlayerName(s.club, rec.displayName) && !career.some((x) => sameClub(x.club, s.club)));
  if (lost.length) dubbi.push("sparirebbe " + lost.map((s) => s.club).join(", "));
  const move = eventi.findLast((e) => e.a && !e.chiusa);
  if (eventi.some((e) => e.a && e.da && sameClub(e.a, e.da))) dubbi.push("stessa squadra prima e dopo");
  if (move && !sameClub(career.at(-1).club, move.a)) dubbi.push(`l'ultima tappa resta ${career.at(-1).club}`);
  else if (move && !career.at(-1).current) dubbi.push("l'ultima tappa non risulta attuale");
  return { rec: R, wiki: W, eventi, dubbi, prima: show(before), dopo: after };
}
