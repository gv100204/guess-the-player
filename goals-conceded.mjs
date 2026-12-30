// Gol subiti dai portieri. API-Football li dà solo per alcune stagioni, quindi
// i totali di molte tappe erano zero o troppo bassi (de Gea al Manchester
// United: 312 invece di 446). La Wikipedia italiana li scrive accanto alle
// presenze, "415 (-446)": wikipedia-goals-conceded.json contiene quelle tappe.
// Un numero si usa solo se anni e presenze coincidono con la nostra tappa.

const PLAIN = { "ø": "o", "ł": "l", "đ": "d", "ð": "d", "ß": "ss", "ı": "i", "æ": "ae", "œ": "oe", "þ": "th", "ə": "e" };
const COMMON = /^(calcio|football|club|futbol|sporting|sport|real|city|united|town|atletico|athletic|racing|deportivo|olympique|the|1899|nac|stade|union|dynamo|dinamo|lokomotiv)$/;
const RESERVES = /\b(ii|b|c|2|3|iii|castilla|u\d\d|jong)\b/i;
const wordsOf = (s) => s.toLowerCase().replace(/[øłđðßıæœþə]/g, (c) => PLAIN[c]).normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 2 && !COMMON.test(w));

const sameLevel = (a, b) => RESERVES.test(a) === RESERVES.test(b);
function sameWords(a, b) {
  const y = wordsOf(b);
  return wordsOf(a).some((w) => y.some((v) => v === w || (w.length >= 5 && v.length >= 5 && w.slice(0, 5) === v.slice(0, 5))));
}

const similarClub = (a, b) => sameLevel(a, b) && sameWords(a, b);

// Le somme possibili di più tappe; con le note "comprese le presenze nei
// play-off" ogni tappa può valere anche il totale più alto.
function totalsOf(spells) {
  let totals = [{ apps: 0, conceded: 0 }];
  for (const s of spells) totals = totals.flatMap((t) => [s, ...(s.alt || [])].map((v) => ({ apps: t.apps + v.apps, conceded: t.conceded + v.conceded })));
  return totals;
}

/** I gol subiti di una tappa, o null se nessuna tappa di Wikipedia combacia con sicurezza. */
export function concededIn(stint, career, spells) {
  const years = String(stint.years).match(/\d{4}/g);
  if (!(stint.apps > 0) || !years) return null;
  const from = Number(years[0]), to = Number(years[years.length - 1]);
  const byTeam = new Map();
  for (const s of spells) {
    if (s.apps > 0 && s.from <= to + 1 && s.to >= from - 1) byTeam.set(s.team, [...(byTeam.get(s.team) || []), s]);
  }
  const found = [];
  for (const [team, all] of byTeam) {
    const named = similarClub(team, stint.club);
    // Nome diverso ("Siviglia", "Stella Rossa"): vale solo se né quella squadra
    // né la nostra compaiono altrove, e se presenze e anni sono identici.
    if (!named && (sameWords(team, stint.club) || career.some((c) => similarClub(team, c.club)) || spells.some((s) => similarClub(s.team, stint.club)))) continue;
    for (const set of all.length > 1 ? [all, ...all.map((s) => [s])] : [all]) {
      if (!set.some((s) => s.from <= to && s.to >= from) && from !== to && set.some((s) => s.from !== s.to)) continue;
      const start = Math.min(...set.map((s) => s.from)), end = Math.max(...set.map((s) => s.to));
      for (const t of totalsOf(set)) {
        const gap = Math.abs(t.apps - stint.apps);
        if (t.apps >= 10 && (t.conceded / t.apps < 0.3 || t.conceded / t.apps > 3.5)) continue;
        const same = named
          ? gap <= Math.max(stint.apps >= 20 ? 1 : 0, Math.floor(stint.apps * 0.03))
          : gap === 0 && stint.apps >= 5 && Math.abs(start - from) <= 1 && (end === 9999 || Math.abs(end - to) <= 1);
        if (same) found.push({ conceded: t.conceded, rank: (named ? 0 : 1000) + gap });
      }
    }
  }
  const best = Math.min(...found.map((f) => f.rank));
  const values = new Set(found.filter((f) => f.rank === best).map((f) => f.conceded));
  return values.size === 1 ? [...values][0] : null;
}

// Il nostro totale è di sicuro incompleto se Wikipedia ne conta già di più in
// quella squadra con meno presenze (Remiro: 263 presenze e 276 gol subiti,
// quando dopo 248 presenze erano già 292).
function tooLow(stint, spells) {
  const [from, to = from] = (String(stint.years).match(/\d{4}/g) || []).map(Number);
  return stint.goals > 0 && spells.some((s) => similarClub(s.team, stint.club) && s.from >= from - 1 && s.from <= to
    && s.apps <= stint.apps && s.conceded > stint.goals);
}

/** Mette i gol subiti verificati nelle tappe di un portiere: gc = 1 vuol dire "numero sicuro, anche se è 0". */
export function applyConceded(career, spells, namesOf = (club) => [club]) {
  if (!spells || !spells.length) return career;
  return career.map((c) => {
    // Il nostro nome del club, poi gli altri modi di scriverlo (Athletic Bilbao B, Athletic Club II).
    let conceded = null;
    for (const club of namesOf(c.club)) {
      if (conceded != null) break;
      const as = { ...c, club };
      conceded = concededIn(as, career.map((x) => (x === c ? as : x)), spells);
    }
    if (conceded != null) return { ...c, goals: conceded, gc: 1 };
    return tooLow(c, spells) ? { ...c, goals: 0 } : c; // 0 senza gc = "- gol subiti"
  });
}
