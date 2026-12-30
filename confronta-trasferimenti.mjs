// Secondo passo: confronta le schede scaricate con i nostri dati e scrive
//   <cartella>/cambi.json   tutto quello che cambierebbe
//   <cartella>/elenco.md    l'elenco da leggere prima di pubblicare
// Non modifica i dati del gioco. Per ogni cambio di squadra rilegge la pagina
// com'era 48 ore fa: una notizia non ufficiale o uno scherzo di solito sparisce
// prima, quindi un cambio più recente resta fra i dubbi.
// Uso: node confronta-trasferimenti.mjs <cartella>
import fs from "node:fs";
import path from "node:path";
import { wiki, loadCareers } from "./scarica-trasferimenti.mjs";
import { parseRows, updatePlayer, loadLeagueClubs, sameClub, dropNameClubs } from "./trasferimenti.mjs";
import { currentSeasonYear, finalizeCareer, totalApps } from "./sync-players-data.mjs";

const dir = process.argv[2];
if (!dir) { console.error("Uso: node confronta-trasferimenti.mjs <cartella>"); process.exit(1); }
const season = currentSeasonYear(), clubs = loadLeagueClubs(), careers = loadCareers();
const raw = JSON.parse(fs.readFileSync("raw-players.json", "utf8")).players;
const byId = new Map(raw.map((p) => [p.id, p]));
const failed = new Set(Object.entries(JSON.parse(fs.readFileSync("wikipedia-check.json", "utf8")).checked).filter(([, v]) => v.verdict === "fail").map(([id]) => Number(id)));
const inGame = (p) => totalApps(p) >= 20 && !failed.has(p.id);
const nome = (p) => p.displayName || p.name;

const listed = JSON.parse(fs.readFileSync(path.join(dir, "elenco.json"), "utf8")).length;
const lots = fs.readdirSync(dir).filter((f) => /^lotto-\d+\.json$/.test(f)).sort();
if (lots.length < Math.ceil(listed / 50)) { console.error(`Scaricati ${lots.length} lotti su ${Math.ceil(listed / 50)}: finisci prima lo scarico.`); process.exit(1); }

const cambi = [], presenze = [], illeggibili = [], visti = new Set();
for (const f of lots) for (const x of JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))) {
  const p = byId.get(x.id), w = careers.get(x.id);
  if (!p || !w || !inGame(p)) continue;
  visti.add(p.id);
  const rows = parseRows(x.testo);
  const r = updatePlayer(p, w, rows, { season, clubs });
  const base = { id: p.id, nome: nome(p), titolo: x.titolo, rev: x.rev, data: x.data };
  if (r.dubbi[0] === "scheda non leggibile" || /non corrisponde/.test(r.dubbi[0] || "")) { illeggibili.push({ ...base, motivo: r.dubbi[0] }); continue; }
  const full = { ...base, eventi: r.eventi, dubbi: r.dubbi, prima: r.prima, dopo: r.dopo, rec: r.rec.seasonRecords, voci: r.wiki.entries };
  if (r.eventi.length) cambi.push(full);
  else if (r.dubbi.length) illeggibili.push({ ...base, motivo: r.dubbi.join("; ") });
  else if (r.prima.join() !== r.dopo.join()) presenze.push(full);
}
// Nome del giocatore al posto della squadra anche in chi non ha una scheda.
for (const p of raw) {
  if (visti.has(p.id) || !inGame(p)) continue;
  const c = structuredClone(p), bad = dropNameClubs(c), e = careers.get(p.id)?.entries;
  const show = (r) => finalizeCareer(e ? { ...r, wikiEntries: e } : r).map((s) => `${s.years} ${s.club}`);
  if (bad.length) cambi.push({ id: p.id, nome: nome(p), titolo: null, eventi: bad.map((b) => ({ tipo: "nome-come-squadra", da: b, a: null })), dubbi: [], prima: show(p), dopo: show(c), rec: c.seasonRecords, voci: null });
}

// Verifica dei cambi di squadra sulla pagina di 48 ore fa (con memoria).
const memo = path.join(dir, "verifiche.json");
const checks = fs.existsSync(memo) ? JSON.parse(fs.readFileSync(memo, "utf8")) : {};
const before = new Date(Date.now() - 48 * 3600e3).toISOString();
const moves = cambi.filter((c) => c.eventi.some((e) => e.a));
const digest = (text) => {
  const prose = text.slice(Math.max(0, text.search(/\n'''|\n\{\{[^\n]*\}\}\n'''/)));
  return { righe: parseRows(text).map(({ team, from, to, open }) => ({ team, from, to, open })), link: [...new Set([...prose.matchAll(/\[\[([^\]|#]+)(?:\|([^\]]+))?/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean))] };
};
const save = () => fs.writeFileSync(memo, JSON.stringify(checks));
// Pagina ferma da più di 48 ore: quella di oggi è già quella di allora, 20 per volta.
const calm = moves.filter((c) => !checks[c.rev] && c.data < before), recent = moves.filter((c) => !checks[c.rev] && c.data >= before);
console.log(`verifiche: ${calm.length} pagine ferme, ${recent.length} cambiate da poco`);
for (let i = 0; i < calm.length; i += 20) {
  const part = calm.slice(i, i + 20);
  const { query } = await wiki({ action: "query", prop: "revisions", rvprop: "content", rvslots: "main", titles: part.map((c) => c.titolo).join("|") });
  for (const p of query.pages) { const c = part.find((x) => x.titolo === p.title), t = p.revisions?.[0]?.slots?.main?.content; if (c && t) checks[c.rev] = digest(t); }
  save();
}
for (const [i, c] of recent.entries()) {
  const { query } = await wiki({ action: "query", prop: "revisions", rvprop: "content", rvslots: "main", rvlimit: "1", rvstart: before, titles: c.titolo });
  checks[c.rev] = digest(query.pages?.[0]?.revisions?.[0]?.slots?.main?.content || "");
  if (i % 10 === 9) { save(); console.log(`verifiche recenti: ${i + 1}/${recent.length}`); }
}
for (const c of moves) {
  const k = checks[c.rev] || { righe: [], link: [] };
  for (const e of c.eventi.filter((x) => x.a)) {
    const stable = e.tipo === "rientro" ? k.righe.some((r) => sameClub(r.team, e.da) && !r.open) : k.righe.some((r) => sameClub(r.team, e.a) && r.from >= season);
    if (!stable) c.dubbi.push(`${e.a}: scritto da meno di 48 ore`);
    else if (e.tipo !== "rientro" && !k.link.some((l) => sameClub(l, e.a))) c.dubbi.push(`${e.a}: compare solo nella scheda, non nel testo`);
  }
}
fs.writeFileSync(memo, JSON.stringify(checks));

const certi = cambi.filter((c) => !c.dubbi.length), dubbi = cambi.filter((c) => c.dubbi.length);
fs.writeFileSync(path.join(dir, "cambi.json"), JSON.stringify({ creato: new Date().toISOString(), season, certi, dubbi, presenze, illeggibili }, null, 1));
const inLeague = (c) => c.eventi.some((e) => e.a && c.rec.some((r) => r.league && r.club === e.a));
const line = (c) => `- **${c.nome}**: ` + c.eventi.map((e) => e.tipo === "fine" ? `ha lasciato ${e.da}, ora senza squadra o ritirato` : e.tipo === "nome-come-squadra" ? `tolta la finta squadra "${e.da}"` : `${e.da ? `da ${e.da} ` : ""}a ${e.a}${e.tipo === "prestito" ? ", prestito" : e.tipo === "rientro" ? ", fine prestito" : ""}`).join("; ") + (c.dubbi.length ? ` (${c.dubbi.join("; ")})` : "");
const tipo = (c, t) => c.eventi.some((e) => t(e));
const sez = (t, a) => a.length ? `## ${t} (${a.length})\n\n${a.sort((x, y) => x.nome.localeCompare(y.nome)).map(line).join("\n")}\n\n` : "";
const mov = certi.filter((c) => tipo(c, (e) => e.a));
fs.writeFileSync(path.join(dir, "elenco.md"), `# Trasferimenti, controllo del ${new Date().toISOString().slice(0, 10)}\n\n`
  + sez("Verso i sei campionati", mov.filter(inLeague)) + sez("Altrove", mov.filter((c) => !inLeague(c)))
  + sez("Senza squadra", certi.filter((c) => !tipo(c, (e) => e.a) && tipo(c, (e) => e.tipo === "fine")))
  + sez("Nome del giocatore al posto della squadra", certi.filter((c) => c.eventi.every((e) => e.tipo === "nome-come-squadra")))
  + sez("Da verificare, non pubblicati", dubbi)
  + `Solo presenze da aggiornare: ${presenze.length} giocatori. Schede non leggibili: ${illeggibili.length}.\n`);
console.log({ certi: certi.length, nei_campionati: mov.filter(inLeague).length, dubbi: dubbi.length, presenze: presenze.length, illeggibili: illeggibili.length });
