// Dalle schede di it.wikipedia scaricate (id, titolo, revisione, scheda) ricava le
// tappe dei portieri con presenze e gol subiti, "31 (-35)".
// Uso: node extract-goals-conceded.mjs pagine.json wikipedia-goals-conceded.json
import fs from "node:fs";
const [, , IN, OUT] = process.argv;
const clean = (s) => s.replace(/<!--.*?-->/gs, "").replace(/\{\{TA\|([^|}]*)[^}]*\}\}/gi, "$1").replace(/<\/?small>/gi, "").replace(/\{\{(?:Calcio|Naz\w*)\s+([^|}]*)(?:\|[^}]*)?\}\}/gi, "$1").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/'''?/g, "").trim();
function block(text) {
  const m = /\|\s*Squadre\s*=\s*\{\{\s*Carriera sportivo/i.exec(text);
  if (!m) return "";
  let depth = 0;
  const from = text.indexOf("{{", m.index);
  for (let i = from; i < text.length - 1; i++) {
    const two = text.slice(i, i + 2);
    if (two === "{{") { depth++; i++; } else if (two === "}}") { depth--; i++; if (!depth) return text.slice(from, i + 1); }
  }
  return text.slice(from);
}
const NUM = /(\d+)\s*\(\s*([-–−]?)\s*(\d+)\s*\)/;
export function spellsOf(scheda) {
  const out = [];
  // Una riga per tappa, ma a volte più tappe stanno sulla stessa riga.
  const body = block(scheda).replace(/<!--.*?-->/gs, "").replace(/\|\s*(\d{4})\s*(?=[-–|])/g, "\n|$1");
  for (const line of body.split("\n")) {
    const m = /^\s*\|\s*(\d{4})\s*([-–]?)\s*(\d{4})?\s*\|(.*)$/.exec(line);
    if (!m) continue;
    const refs = [...line.matchAll(/<ref[^>/]*>(.*?)<\/ref>/g)].map((r) => r[1]).join(" ");
    const rest = m[4].replace(/<ref[^>/]*>.*?<\/ref>|<ref[^>]*\/>/g, "");
    const n = NUM.exec(rest);
    if (!n) continue;
    const team = clean(rest.slice(0, n.index).replace(/\|\s*$/, "").replace(/^\s*(→|->|\{\{Prestito\}\})\s*/, "")).replace(/^→\s*/, "").replace(/\|.*$/, "").trim();
    const val = (x) => (x[2] === "" && Number(x[3]) > 0 ? null : { apps: Number(x[1]), conceded: Number(x[3]) });
    const v = val(n);
    if (!team || !v) continue;
    const alt = [...refs.matchAll(new RegExp(NUM, "g"))].map(val).filter((a) => a && a.apps > v.apps && a.conceded >= v.conceded);
    out.push({ team, from: Number(m[1]), to: m[3] ? Number(m[3]) : m[2] ? 9999 : Number(m[1]), ...v, ...(alt.length ? { alt } : {}) });
  }
  return out;
}
if (IN) {
  const res = {};
  for (const p of JSON.parse(fs.readFileSync(IN, "utf8"))) {
    const spells = spellsOf(p.scheda || "");
    if (spells.length) res[p.id] = { title: p.titolo, revision: p.revisione, spells };
  }
  fs.writeFileSync(OUT, "{\n" + Object.entries(res).map(([k, v]) => JSON.stringify(k) + ":" + JSON.stringify(v)).join(",\n") + "\n}\n");
  console.log(Object.keys(res).length, "portieri,", Object.values(res).reduce((s, r) => s + r.spells.length, 0), "tappe");
}
