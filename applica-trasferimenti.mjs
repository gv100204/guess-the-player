// Terzo passo, SOLO dopo l'ok all'elenco: scrive i cambi certi in
// raw-players.json e wikipedia-careers.jsonl. Non pubblica: per quello serve
// il push su main, che fa ripartire sync.yml.
// Uso: node applica-trasferimenti.mjs <cartella> [--presenze] [--anche id,id] [--tranne id,id]
//   --presenze  aggiorna anche le presenze di chi non ha cambiato squadra
//   --anche     aggiunge casi dubbi verificati a mano
//   --tranne    lascia fuori dei casi certi
import fs from "node:fs";
import path from "node:path";
import { loadCareers } from "./scarica-trasferimenti.mjs";

const dir = process.argv[2];
const ids = (flag) => { const i = process.argv.indexOf(flag); return new Set(i < 0 ? [] : process.argv[i + 1].split(",").map(Number)); };
const { certi, dubbi, presenze, creato } = JSON.parse(fs.readFileSync(path.join(dir, "cambi.json"), "utf8"));
const anche = ids("--anche"), tranne = ids("--tranne");
const todo = [...certi, ...dubbi.filter((c) => anche.has(c.id)), ...(process.argv.includes("--presenze") ? presenze : [])].filter((c) => !tranne.has(c.id));

const raw = JSON.parse(fs.readFileSync("raw-players.json", "utf8")), byId = new Map(raw.players.map((p) => [p.id, p]));
const careers = loadCareers();
for (const c of todo) {
  const p = byId.get(c.id);
  if (!p) throw new Error("giocatore sparito: " + c.id);
  p.seasonRecords = c.rec;
  if (c.voci) careers.set(c.id, { ...careers.get(c.id), entries: c.voci, fetchedAt: creato });
}
const write = (f, t) => { fs.writeFileSync(f + ".tmp", t); fs.renameSync(f + ".tmp", f); };
write("raw-players.json", JSON.stringify(raw, null, 2));
write("wikipedia-careers.jsonl", [...careers.values()].map((r) => JSON.stringify(r)).join("\n") + "\n");
console.log(`Aggiornati ${todo.length} giocatori. Ora: SYNC_BUILD_ONLY=1 node sync-players-data.mjs && node check-data-quality.mjs`);
