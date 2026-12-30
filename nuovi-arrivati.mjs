// Giocatori che non abbiamo ancora e che sono arrivati in uno dei sei
// campionati: li cerca nelle pagine di en.wikipedia sui trasferimenti.
//   node nuovi-arrivati.mjs <cartella> [summer|winter]     scrive nuovi.json e nuovi.md
//   node nuovi-arrivati.mjs <cartella> applica [id,id...]  li aggiunge ai dati, SOLO dopo l'ok
// Come per tutti gli altri servono almeno 20 presenze in carriera. Il numero
// di un giocatore nuovo è 900000000 + il numero della sua pagina: non può
// scontrarsi con quelli di API-Football.
import fs from "node:fs";
import path from "node:path";
import { wiki, loadCareers } from "./scarica-trasferimenti.mjs";
import { parseRows, loadLeagueClubs, clubOfLink } from "./trasferimenti.mjs";
import { currentSeasonYear, totalApps } from "./sync-players-data.mjs";

const [, , dir, mode = "winter", only] = process.argv;
if (!dir) { console.error("Uso: node nuovi-arrivati.mjs <cartella> [summer|winter|applica]"); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
const OUT = path.join(dir, "nuovi.json"), season = currentSeasonYear(), MIN_APPS = 20;
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

// "is a Brazilian professional footballer" -> nome della nazione nei nostri dati
const NATIONS = { Spanish: "Spain", French: "France", Brazilian: "Brazil", Portuguese: "Portugal", Italian: "Italy", German: "Germany", English: "England", Argentine: "Argentina", Argentinian: "Argentina", Dutch: "Netherlands", Senegalese: "Senegal", Belgian: "Belgium", Ivorian: "Côte d'Ivoire", Serbian: "Serbia", Uruguayan: "Uruguay", Moroccan: "Morocco", Danish: "Denmark", Croatian: "Croatia", Swiss: "Switzerland", Nigerian: "Nigeria", Colombian: "Colombia", Swedish: "Sweden", Ghanaian: "Ghana", Austrian: "Austria", Malian: "Mali", Cameroonian: "Cameroon", Algerian: "Algeria", Irish: "Republic of Ireland", Polish: "Poland", Norwegian: "Norway", Japanese: "Japan", American: "USA", Scottish: "Scotland", Greek: "Greece", Congolese: null, Turkish: "Türkiye", Welsh: "Wales", Guinean: "Guinea", Venezuelan: "Venezuela", Chilean: "Chile", Tunisian: "Tunisia", Romanian: "Romania", "Bissau-Guinean": "Guinea-Bissau", Czech: "Czechia", Slovenian: "Slovenia", Slovene: "Slovenia", Bosnian: "Bosnia and Herzegovina", "Cape Verdean": "Cape Verde", Albanian: "Albania", Slovak: "Slovakia", Paraguayan: "Paraguay", Angolan: "Angola", Mexican: "Mexico", Hungarian: "Hungary", Ukrainian: "Ukraine", "South Korean": "Korea Republic", Australian: "Australia", Georgian: "Georgia", Jamaican: "Jamaica", Canadian: "Canada", Icelandic: "Iceland", Kosovan: "Kosovo", Kosovar: "Kosovo", Peruvian: "Peru", Israeli: "Israel", "Burkinabé": "Burkina Faso", "Burkinabe": "Burkina Faso", "Northern Irish": "Northern Ireland", Montenegrin: "Montenegro", Egyptian: "Egypt", Togolese: "Togo", Gabonese: "Gabon", Ecuadorian: "Ecuador", "Costa Rican": "Costa Rica", Russian: "Russia", Bulgarian: "Bulgaria", Macedonian: "North Macedonia", Finnish: "Finland", Iranian: "Iran", "South African": "South Africa", Gambian: "Gambia", Beninese: "Benin", Honduran: "Honduras", "Curaçaoan": "Curaçao", Mozambican: "Mozambique", Comorian: "Comoros", Haitian: "Haiti", Uzbek: "Uzbekistan", Uzbekistani: "Uzbekistan", Zambian: "Zambia", Panamanian: "Panama", Luxembourgish: "Luxembourg", Armenian: "Armenia", Cypriot: "Cyprus", Estonian: "Estonia", Surinamese: "Suriname", Iraqi: "Iraq", Lithuanian: "Lithuania", Latvian: "Latvia", Indonesian: "Indonesia", Jordanian: "Jordan", Bolivian: "Bolivia", Belarusian: "Belarus", "New Zealand": "New Zealand", Malagasy: "Madagascar", Mauritanian: "Mauritania", "Sierra Leonean": "Sierra Leone", "Central African": "Central African Republic", "Equatoguinean": "Equatorial Guinea", Zimbabwean: "Zimbabwe", Libyan: "Libya", Kenyan: "Kenya" };
function nationOf(text) {
  // La nazionale maggiore, se c'è; altrimenti la frase iniziale.
  const nt = [...text.matchAll(/\|\s*national_?team\d*\s*=\s*\[\[([^\]|]+?) (?:men's )?national (?:football|soccer|under)/gi)].map((m) => m[1]).at(-1);
  const alt = { Turkey: "Türkiye", "Ivory Coast": "Côte d'Ivoire", "United States": "USA", "DR Congo": "Congo DR", "South Korea": "Korea Republic", "Czech Republic": "Czechia" };
  if (nt) return alt[nt] || nt;
  const lead = text.match(/\bis an? ([^.\n]{0,120}?)(?:professional |former )?(?:association )?(?:foot|soccer)/)?.[1]?.replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1") || "";
  const hit = Object.keys(NATIONS).filter((k) => lead.includes(k)).sort((a, b) => b.length - a.length)[0];
  return hit ? NATIONS[hit] : null;
}
function roleOf(text) {
  const pos = (text.match(/\|\s*position\s*=\s*([^\n]+)/i)?.[1] || "").replace(/\[\[[^\]|]*\|/g, "").toLowerCase();
  if (/goalkeeper/.test(pos)) return "GK";
  const d = /back|defender/.test(pos), m = /midfield/.test(pos), a = /winger|forward|striker/.test(pos);
  return d && m && !a ? "DM" : m && a && !d ? "MA" : d && !m && !a ? "D" : m && !d && !a ? "M" : a && !d && !m ? "A" : null;
}

async function cerca() {
  const y = mode === "winter" ? `${season}–${String(season + 1).slice(2)}` : season;
  const pages = ["Italian", "English", "Spanish", "French", "German", "Portuguese"].map((c) => `List of ${c} football transfers ${mode} ${y}`);
  const q = (await wiki({ action: "query", prop: "revisions", rvprop: "content", rvslots: "main", redirects: "1", titles: pages.join("|") })).query;
  const found = q.pages.filter((p) => p.revisions);
  console.log("pagine trovate:", found.map((p) => p.title).join("; ") || "nessuna");
  const clubs = loadLeagueClubs(), careers = loadCareers();
  const have = new Set([...careers.values()].map((c) => c.wikipediaTitle));
  const titles = [...new Set(found.flatMap((p) => [...p.revisions[0].slots.main.content.replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, "").matchAll(/\[\[([^\]|#:]+)/g)].map((m) => m[1].trim())))]
    .filter((t) => !have.has(t) && !clubOfLink(clubs, t) && !/\b(F\.?C\.?|A\.?C\.?|C\.?F\.?|S\.?C\.?|season|League|Serie|Liga|Bundesliga|List|FC|SV|United|City)\b/.test(t));
  console.log(`${titles.length} collegamenti da controllare`);
  const raw = JSON.parse(fs.readFileSync("raw-players.json", "utf8")).players;
  const byName = new Map();
  for (const p of raw) for (const k of new Set([plain(p.name), plain(p.displayName)])) if (k) byName.set(k, [...(byName.get(k) || []), p]);
  const out = [], seen = new Set();
  for (const [i, part] of chunks(titles, 50).entries()) {
    // Wikipedia dà le visite a gruppi: si continua finché ci sono tutte.
    const base = { action: "query", prop: "revisions|pageviews", pvipdays: "60", rvprop: "content|ids", rvslots: "main", rvsection: "0", redirects: "1", titles: part.join("|") };
    const got = new Map();
    for (let more = {}; more; ) {
      const j = await wiki({ ...base, ...more });
      for (const p of j.query?.pages || []) got.set(p.title, { ...got.get(p.title), ...p });
      more = j.continue || null;
    }
    const query = { pages: [...got.values()] };
    for (const p of query.pages) {
      const text = p.revisions?.[0]?.slots?.main?.content || "";
      if (!/\{\{\s*Infobox football biography/i.test(text) || seen.has(p.pageid) || have.has(p.title)) continue;
      seen.add(p.pageid);
      const rows = parseRows(text), now = rows.filter((r) => r.open && r.from >= season && clubOfLink(clubs, r.link)).at(-1);
      const apps = rows.reduce((s, r) => s + (r.apps || 0), 0);
      if (!now || apps < MIN_APPS || (!now.isLoan && rows.some((r) => r.isLoan && r.open))) continue;
      const nome = p.title.replace(/\s*\([^)]*\)$/, "");
      const birth = Number(text.match(/\{\{\s*birth[ -]date(?: and age)?\d*\s*\|[^}]*?((?:19|20)\d\d)/i)?.[1]) || null;
      const full = text.match(/\|\s*full_?name\s*=\s*([^\n|<{]+)/i)?.[1]?.replace(/\[\[|\]\]|'''?/g, "").trim() || nome;
      const same = [...new Set([...(byName.get(plain(nome)) || []), ...(byName.get(plain(full)) || [])])];
      const mine = same.filter((x) => x.birthYear && birth && Math.abs(x.birthYear - birth) <= 1);
      if (mine.some((x) => x.careerBackfilled && totalApps(x) >= MIN_APPS)) continue; // c'è già
      const views = Object.values(p.pageviews || {}).filter((v) => v != null);
      const n = { id: mine[0]?.id || 900000000 + p.pageid, esistente: !!mine[0], nome, name: full, titolo: p.title, birthYear: birth, nationality: nationOf(text), ruolo: roleOf(text), club: clubOfLink(clubs, now.link).club, presenze: apps, visite: views.length ? Math.round(views.reduce((a, b) => a + b, 0) / views.length * 30.4) : null,
        rows: rows.filter((r) => r.apps > 0 || r === now).map((r) => ({ ...r, club: r.from >= season ? clubOfLink(clubs, r.link)?.club || r.team : r.team, league: r.from >= season ? clubOfLink(clubs, r.link)?.league || null : null })) };
      n.dubbi = [!birth && "anno di nascita", !n.nationality && "nazionalità", !n.ruolo && "ruolo", n.visite == null && "visite"].filter(Boolean);
      out.push(n);
    }
    if (i % 5 === 4) console.log(`${(i + 1) * 50}/${titles.length}, trovati ${out.length}`);
    await pause(1000);
  }
  out.sort((a, b) => (b.visite || 0) - (a.visite || 0));
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(dir, "nuovi.md"), `# Nuovi arrivati (${out.length})\n\n` + out.map((n) => `- **${n.nome}**, ${n.nationality || "?"}, ${n.birthYear || "?"}: ${n.club}, ${n.presenze} presenze in carriera${n.dubbi.length ? ` (manca: ${n.dubbi.join(", ")})` : ""}`).join("\n") + "\n");
  console.log(`nuovi: ${out.length}, con dati mancanti: ${out.filter((n) => n.dubbi.length).length}`);
}

function applica() {
  const pick = only ? new Set(only.split(",").map(Number)) : null;
  const list = JSON.parse(fs.readFileSync(OUT, "utf8")).filter((n) => (pick ? pick.has(n.id) : !n.dubbi.length));
  const raw = JSON.parse(fs.readFileSync("raw-players.json", "utf8")), careers = loadCareers();
  const views = JSON.parse(fs.readFileSync("wikipedia-views.json", "utf8")), roles = JSON.parse(fs.readFileSync("wikipedia-roles.json", "utf8"));
  const now = new Date().toISOString();
  for (const n of list) {
    const rec = { id: n.id, name: n.name, displayName: n.nome, nationality: n.nationality, birthYear: n.birthYear, isGK: n.ruolo === "GK", trophies: [], trophiesFetched: false, careerBackfilled: true,
      seasonRecords: n.rows.map((r) => ({ season: r.from, blockToYear: r.to, club: r.club, league: r.league, leagueRaw: "Storico", country: null, apps: r.apps, goals: r.apps == null ? null : r.goals || 0, source: "wikipedia" })) };
    const at = raw.players.findIndex((p) => p.id === n.id);
    if (at < 0) raw.players.push(rec); else raw.players[at] = { ...raw.players[at], ...rec, trophies: raw.players[at].trophies || [], trophiesFetched: !!raw.players[at].trophiesFetched };
    careers.set(n.id, { id: n.id, name: n.name, birthYear: n.birthYear, wikipediaTitle: n.titolo, pageBirthYear: n.birthYear, pageFullName: n.name, entries: n.rows.map(({ team, from, to, apps, goals, isLoan, open }) => ({ team, from, to, apps, goals: goals || 0, isLoan, open })), fetchedAt: now });
    if (n.visite) views.views[n.id] = { title: n.titolo, avgMonthlyViews: n.visite, fetchedAt: now };
    if (n.ruolo && n.ruolo !== "GK") roles.roles[n.id] = n.ruolo;
  }
  const put = (f, t) => { fs.writeFileSync(f + ".tmp", t); fs.renameSync(f + ".tmp", f); };
  put("raw-players.json", JSON.stringify(raw, null, 2));
  put("wikipedia-careers.jsonl", [...careers.values()].map((r) => JSON.stringify(r)).join("\n") + "\n");
  put("wikipedia-views.json", JSON.stringify(views));
  put("wikipedia-roles.json", JSON.stringify(roles).replace(/,"(\d+)":/g, ',\n"$1":')); // una riga per giocatore, come prima
  console.log(`Aggiunti ${list.length} giocatori.`);
}
if (mode === "applica") applica(); else cerca().catch((e) => { console.error(e.message); process.exit(1); });
