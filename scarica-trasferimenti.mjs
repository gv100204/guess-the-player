// Rilegge da en.wikipedia la scheda dei giocatori in attività (solo lettura).
// È il primo passo dell'aggiornamento dei trasferimenti:
//   1. node scarica-trasferimenti.mjs <cartella>     (questo file)
//   2. node confronta-trasferimenti.mjs <cartella>   (elenco dei cambi)
//   3. node applica-trasferimenti.mjs <cartella>     (solo dopo l'ok)
// Riprende da dove era rimasto: i lotti già scaricati si saltano. Per un
// controllo nuovo serve una cartella nuova.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USER_AGENT = "football-quiz-data-check/1.0";
const PAUSE_MS = 1000;
const LOT = 50; // massimo di titoli per richiesta
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function wiki(params) {
  const url = "https://en.wikipedia.org/w/api.php?" + new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params });
  let why = "";
  for (let i = 0; i < 25; i++) {
    let res = null;
    try { res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(60000) }); } catch (e) { why = e.message; }
    if (res && res.ok) {
      const j = await res.json().catch(() => null);
      if (j && !j.error) return j;
      why = j?.error?.code || "risposta illeggibile";
    } else if (res) why = "HTTP " + res.status;
    // Wikipedia dice quanto aspettare: lo rispettiamo.
    const wait = Number(res?.headers.get("retry-after")) || Math.min(5 * (i + 1), 60);
    await sleep(wait * 1000 + 500);
  }
  throw new Error("Wikipedia non risponde: " + why);
}

export function loadCareers(file = "wikipedia-careers.jsonl") {
  const m = new Map();
  for (const l of fs.readFileSync(file, "utf8").split("\n")) if (l.trim()) { try { const r = JSON.parse(l); m.set(r.id, r); } catch { /* riga troncata */ } }
  return m;
}

// In attività: l'ultima tappa di Wikipedia è aperta (un anno solo) e non
// vecchissima, oppure ha giocato nelle ultime due stagioni.
export function activePlayers(players, careers, year = new Date().getFullYear()) {
  return players.filter((p) => {
    const w = careers.get(p.id);
    if (!p.careerBackfilled || !w?.wikipediaTitle) return false;
    const seen = Math.max(0, ...(p.seasonRecords || []).map((r) => r.blockToYear ?? r.season), ...w.entries.map((e) => e.to));
    const last = w.entries.at(-1);
    return seen >= year - 2 || (last && last.from === last.to && last.from >= year - 18);
  });
}

// titolo chiesto -> titolo finale (normalizzazioni e reindirizzamenti)
export const follower = (q) => {
  const m = new Map([...(q.normalized || []), ...(q.redirects || [])].map((r) => [r.from, r.to]));
  return (t) => { for (let i = 0; i < 4 && m.has(t); i++) t = m.get(t); return t; };
};

async function main() {
  const dir = process.argv[2];
  if (!dir) { console.error("Uso: node scarica-trasferimenti.mjs <cartella>"); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  const listFile = path.join(dir, "elenco.json");
  if (!fs.existsSync(listFile)) {
    const careers = loadCareers();
    const act = activePlayers(JSON.parse(fs.readFileSync("raw-players.json", "utf8")).players, careers);
    fs.writeFileSync(listFile, JSON.stringify(act.map((p) => [p.id, careers.get(p.id).wikipediaTitle])));
  }
  const list = JSON.parse(fs.readFileSync(listFile, "utf8"));
  const lots = Math.ceil(list.length / LOT);
  console.log(`${list.length} giocatori in attività, ${lots} richieste`);
  for (let n = 0; n < lots; n++) {
    const file = path.join(dir, `lotto-${String(n).padStart(3, "0")}.json`);
    if (fs.existsSync(file)) continue;
    const part = list.slice(n * LOT, n * LOT + LOT);
    // rvsection=0: solo l'inizio della pagina, dove sta la scheda.
    const { query: q } = await wiki({ action: "query", prop: "revisions", rvprop: "ids|timestamp|content", rvslots: "main", rvsection: "0", redirects: "1", titles: part.map((x) => x[1]).join("|") });
    const f = follower(q), by = new Map(q.pages.map((p) => [p.title, p]));
    const out = part.map(([id, t]) => {
      const p = by.get(f(t)), r = p?.revisions?.[0];
      return { id, chiesto: t, titolo: p?.title || t, rev: r?.revid || null, data: r?.timestamp || null, testo: r?.slots?.main?.content || null };
    });
    fs.writeFileSync(file + ".tmp", JSON.stringify(out));
    fs.renameSync(file + ".tmp", file);
    if (n % 10 === 9) console.log(`${n + 1}/${lots}`);
    await sleep(PAUSE_MS);
  }
  console.log("fatto");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
