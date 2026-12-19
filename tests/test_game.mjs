/* Puck Clash logic tests + balance simulation.
   Run: node tests/test_game.mjs [simGames] */
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(import.meta.url);
const G = require("../web/game.js");
const snap = JSON.parse(fs.readFileSync(new URL("../web/cards-snapshot.json", import.meta.url)));
const cards = snap.cards;
const byId = Object.fromEntries(cards.map(c => [c.id, c]));

let failures = 0;
function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + " " + name + (extra ? " | " + extra : ""));
  if (!cond) failures++;
}

/* --- Data completeness --- */
check("32 teams", snap.counts.teams === 32);
check("33 EBUGs (Montreal has two)", snap.counts.ebugs === 33, String(snap.counts.ebugs));
check("every team has cards", snap.teams.every(t => cards.some(c => c.team === t.abbrev)));
check("every team has an EBUG", snap.teams.every(t => cards.some(c => c.team === t.abbrev && c.isEbug)));
check("EBUGs wear 00", cards.filter(c => c.isEbug).every(c => String(c.number) === "00"));
check("card pool is the full league", cards.length > 900, cards.length + " cards");
check("injury and sickness status present",
  snap.counts.injured > 0 && snap.counts.sick >= 0,
  JSON.stringify(snap.counts));

/* --- RNG --- */
{
  const a = G.makeRng(new G.SeededRNG(42));
  const b = G.makeRng(new G.SeededRNG(42));
  const seqA = Array.from({ length: 100 }, () => a.int(1000000));
  const seqB = Array.from({ length: 100 }, () => b.int(1000000));
  check("seeded RNG is reproducible", JSON.stringify(seqA) === JSON.stringify(seqB));
  const rng = G.makeRng(new G.SeededRNG(7));
  const buckets = new Array(10).fill(0);
  for (let i = 0; i < 100000; i++) buckets[rng.int(10)]++;
  const spread = Math.max(...buckets) - Math.min(...buckets);
  check("seeded RNG int(10) is uniform", spread < 900, buckets.join(","));
  const secure = G.makeRng();
  const seen = new Set(Array.from({ length: 1000 }, () => secure.int(1000000000)));
  check("secure RNG produces varied rolls", seen.size > 990);
  const sh = G.makeRng(new G.SeededRNG(3)).shuffle([1,2,3,4,5,6,7,8]);
  check("shuffle is a permutation", sh.slice().sort().join() === "1,2,3,4,5,6,7,8");
  const prng = G.makeRng(new G.SeededRNG(11));
  let sum = 0; const N = 20000;
  for (let i = 0; i < N; i++) sum += prng.poisson(2.5);
  check("poisson mean matches lambda", Math.abs(sum / N - 2.5) < 0.08, String(sum / N));
}

/* --- Stat RNG odds --- */
{
  const sniper = cards.filter(c => c.position !== "G")
    .sort((a, b) => G.critChance(b) - G.critChance(a))[0];
  const plug = cards.filter(c => c.position !== "G" && c.stats.shots > 50)
    .sort((a, b) => G.critChance(a) - G.critChance(b))[0];
  check("crit chance follows shooting %", G.critChance(sniper) > G.critChance(plug),
    sniper.name + " " + G.critChance(sniper).toFixed(2) + " vs " +
    plug.name + " " + G.critChance(plug).toFixed(2));
  const goalies = cards.filter(c => c.position === "G" && !c.isEbug && c.stats.gamesPlayed > 10)
    .sort((a, b) => G.saveChance(b) - G.saveChance(a));
  check("save chance follows save %",
    G.saveChance(goalies[0]) > G.saveChance(goalies[goalies.length - 1]));
}

/* --- Packs: sizes, odds, pity --- */
{
  const rng = G.makeRng(new G.SeededRNG(99));
  for (const size of [3, 5, 7]) {
    const pack = G.rollPack(cards, size, rng, 0);
    check(size + "-card pack has " + size + " cards", pack.cards.length === size);
  }
  let threw = false;
  try { G.rollPack(cards, 4, rng, 0); } catch { threw = true; }
  check("4-card pack is rejected", threw);

  const counts = {}; let total = 0; let pity = 0;
  const rng2 = G.makeRng(new G.SeededRNG(2026));
  for (let i = 0; i < 20000; i++) {
    const pack = G.rollPack(cards, 5, rng2, pity);
    pity = pack.nextPity;
    for (const r of pack.cards) { counts[r.rarity] = (counts[r.rarity] || 0) + 1; total++; }
  }
  const pct = r => (100 * (counts[r] || 0) / total).toFixed(1) + "%";
  console.log("  5-pack rarity mix over 20,000 packs:",
    Object.keys(counts).map(r => r + " " + pct(r)).join(", "));
  check("Legendary stays rare", counts.Legendary / total < 0.03, pct("Legendary"));
  check("Multiplier cards appear in packs", counts.Multiplier > 0, pct("Multiplier"));
  check("EBUG cards appear in packs", counts.EBUG > 0, pct("EBUG"));
  check("no Energy in packs", !counts.Energy);

  const pityPack = G.rollPack(cards, 5, G.makeRng(new G.SeededRNG(5)), G.BALANCE.pityPacks - 1);
  check("pity guarantees All-Star or better",
    pityPack.cards.some(r => r.rarity === "All-Star" || r.rarity === "Legendary"));
}

/* --- Deck legality --- */
{
  const rng = G.makeRng(new G.SeededRNG(1));
  for (const tier of ["rookie", "pro", "allstar"]) {
    const deck = G.buildAutoDeck(cards, rng, G.AI_TIERS[tier].salary, snap.salaryCap.ceiling, G.AI_TIERS[tier].maxRating);
    const v = G.validateDeck(deck.playerIds, deck.specialIds, byId);
    check(tier + " AI deck is legal", v.ok, v.errors.join("; ") + " salary " + v.salary);
  }
  const stars = cards.slice(0, 16).map(c => c.id);
  const v = G.validateDeck(stars, [], byId);
  check("star-stacked deck breaks the salary cap", !v.ok, "salary " + v.salary);
}

/* --- Battle simulation (balance) --- */
function simMatch(rng, salaryA, salaryB, tierA, tierB) {
  const deckA = G.buildAutoDeck(cards, rng, salaryA, snap.salaryCap.ceiling, G.AI_TIERS[tierA].maxRating);
  const deckB = G.buildAutoDeck(cards, rng, salaryB, snap.salaryCap.ceiling, G.AI_TIERS[tierB].maxRating);
  const state = G.newBattle(deckA, deckB, byId, rng);
  let guard = 0;
  while (state.winner === null && guard++ < 400) {
    const s = state.current;
    // Both sides use the AI driver; the human side in the app is manual.
    G.aiTakeTurn(state, s, byId, rng, s === 0 ? tierA : tierB);
    if (state.current === s && state.winner === null) G.endTurn(state, rng);
  }
  return { winner: state.winner, turns: state.turn };
}
{
  const games = Number(process.argv[2] || 300);
  for (const [label, a, b, ta, tb] of [
    ["Pro vs Pro (mirror)", G.AI_TIERS.pro.salary, G.AI_TIERS.pro.salary, "pro", "pro"],
    ["Rookie deck vs Pro deck", G.AI_TIERS.rookie.salary, G.AI_TIERS.pro.salary, "pro", "pro"],
    ["Pro vs All-Star", G.AI_TIERS.pro.salary, G.AI_TIERS.allstar.salary, "pro", "allstar"],
  ]) {
    const rng = G.makeRng(new G.SeededRNG(12345));
    let winsA = 0, turns = 0, unfinished = 0;
    for (let i = 0; i < games; i++) {
      const r = simMatch(rng, a, b, ta, tb);
      if (r.winner === 0) winsA++;
      if (r.winner === null) unfinished++;
      turns += r.turns;
    }
    console.log("  " + label + ": first player wins " +
      (100 * winsA / games).toFixed(1) + "% over " + games +
      " games, avg " + (turns / games).toFixed(1) + " rounds");
    check(label + " finishes", unfinished === 0);
    if (label.startsWith("Pro vs Pro"))
      check("mirror match is balanced (40-60% first player)",
        winsA / games > 0.40 && winsA / games < 0.60);
  }
}

/* --- Fantasy --- */
{
  const rng = G.makeRng(new G.SeededRNG(8));
  const injured = cards.find(c => c.status.state === "injured" && c.position !== "G");
  const sim = G.simulateFantasyRound(injured, rng, 3);
  check("injured fantasy player scores 0", sim.points === 0, injured.name);
  const ebug = cards.find(c => c.isEbug);
  check("EBUG fantasy score is 0", G.simulateFantasyRound(ebug, rng, 3).points === 0);
  const star = cards.find(c => c.position === "C");
  let sum = 0; const N = 2000;
  for (let i = 0; i < N; i++) sum += G.simulateFantasyRound(star, rng, 3).points;
  console.log("  " + star.name + " fantasy sim average: " + (sum / N).toFixed(1) +
    " pts per 3-game round");
  check("star fantasy average is sane", sum / N > 5 && sum / N < 60);
  const cheap = cards.filter(c => G.capHitOf(c) < 5000000);
  const f = cheap.filter(c => ["C","L","R"].includes(c.position)).slice(0, 3);
  const d = cheap.filter(c => c.position === "D").slice(0, 2);
  const g = cheap.filter(c => c.position === "G" && !c.isEbug).slice(0, 1);
  const v = G.validateFantasy([...f, ...d, ...g].map(c => c.id), byId);
  check("budget fantasy roster validates", v.ok, v.errors.join("; "));
}

// --- v1.1.0: form RNG and best-move hints ---
{
  const hot = { ...cards.find(c => c.position !== "G" && c.stats.shots > 50),
    form: { label: "Hot", games: 5, modifier: 0.08, summary: "10 pts in last 5 games" } };
  const cold = { ...hot, form: { label: "Cold", games: 5, modifier: -0.04,
    summary: "0 pts in last 5 games" } };
  check("hot form crits more often than cold form",
    G.critChance(hot) > G.critChance(cold));
  const hotGoalie = { ...cards.find(c => c.position === "G"),
    form: { label: "Hot", games: 5, modifier: 0.08, summary: "5W in last 5" } };
  const coldGoalie = { ...hotGoalie,
    form: { label: "Cold", games: 5, modifier: -0.05, summary: "0W in last 5" } };
  check("hot goalie form saves more often than cold form",
    G.saveChance(hotGoalie) > G.saveChance(coldGoalie));
  check("real NHL games in snapshot", snap.games && snap.games.length > 0);
  check("player form from real games in snapshot",
    cards.some(c => c.form && c.form.games > 0));
  const rng = G.makeRng(new G.SeededRNG(42));
  const deckA = G.buildAutoDeck(cards, rng, 82000000);
  const deckB = G.buildAutoDeck(cards, rng, 82000000);
  const state = G.newBattle(deckA, deckB, byId, rng);
  const hint = G.bestMove(state, 0);
  check("best move hint explains itself",
    hint && typeof hint.text === "string" && hint.text.length > 10);
}

// --- v1.2.0: 3 on 3 and actual salary cap ---
{
  check("actual NHL salary cap in snapshot",
    snap.salaryCap && snap.salaryCap.ceiling === 104000000,
    JSON.stringify(snap.salaryCap));
  check("actual contract cap hits on cards",
    cards.filter(c => c.capHit && !c.capHitEstimated).length > 700);
  const mcdavid = cards.find(c => c.name === "Connor McDavid");
  check("McDavid actual cap hit is $12.5M",
    mcdavid && mcdavid.capHit === 12500000 && !mcdavid.capHitEstimated);
  const rng = G.makeRng(new G.SeededRNG(7));
  const deck = G.buildAutoDeck(cards, rng, 82000000, snap.salaryCap.ceiling);
  const v = G.validateDeck(deck.playerIds, deck.specialIds, byId, snap.salaryCap.ceiling);
  check("3 on 3 deck composition 9F 5D 2G under actual cap",
    v.ok && v.counts.F === 9 && v.counts.D === 5 && v.counts.G === 2,
    v.errors.join("; ") + " " + JSON.stringify(v.counts) + " " + G.money(v.salary));
  const state = G.newBattle(deck, deck, byId, rng);
  for (const side of state.sides) {
    check("ice is 2 forwards, 1 defenseman, 1 goalie",
      G.positionGroup(side.ice.F0.card) === "F" &&
      G.positionGroup(side.ice.F1.card) === "F" &&
      G.positionGroup(side.ice.D.card) === "D" &&
      G.positionGroup(side.ice.G.card) === "G");
  }
}

console.log(failures ? "\n" + failures + " FAILURES" : "\nALL TESTS PASSED");
process.exit(failures ? 1 : 0);
