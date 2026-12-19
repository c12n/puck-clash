/* Puck Clash game logic. Pure and testable: no DOM in this file.
   Copyright (c) 2026 c12n Apps. MIT licensed. */
(function (global) {
  "use strict";

  /* ---------------- Advanced RNG ----------------
     Play uses crypto.getRandomValues with rejection sampling, so
     integer rolls have no modulo bias. Tests and the balance
     simulator use a seeded xoshiro128** generator so results are
     reproducible. Pack openings derive every roll from one seed:
     the app shows a SHA-256 commitment of the seed before the reveal
     and the seed itself after, so a pack can be re-rolled and checked. */

  function splitmix32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x9e3779b9) >>> 0;
      let z = a;
      z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
      z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
      return (z ^ (z >>> 15)) >>> 0;
    };
  }

  function SeededRNG(seed) {
    const next = splitmix32(seed >>> 0 || 1);
    this.s = [next(), next(), next(), next()];
    this.seed = seed >>> 0;
  }
  SeededRNG.prototype.nextUint32 = function () {
    const s = this.s;
    const result = Math.imul(((s[1] * 5) << 7 | (s[1] * 5) >>> 25) >>> 0, 9) >>> 0;
    const t = (s[1] << 9) >>> 0;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3];
    s[2] ^= t;
    s[3] = ((s[3] << 11) | (s[3] >>> 21)) >>> 0;
    return result >>> 0;
  };

  function SecureRNG() {
    this.buf = new Uint32Array(64);
    this.i = this.buf.length;
  }
  SecureRNG.prototype.nextUint32 = function () {
    if (this.i >= this.buf.length) {
      const cryptoObj = global.crypto || require("crypto").webcrypto;
      cryptoObj.getRandomValues(this.buf);
      this.i = 0;
    }
    return this.buf[this.i++] >>> 0;
  };

  function makeRng(rng) {
    const source = rng || new SecureRNG();
    return {
      source: source,
      /* Unbiased integer in [0, n) by rejection sampling. */
      int: function (n) {
        if (n <= 0) throw new Error("int bound must be positive");
        const limit = Math.floor(4294967296 / n) * n;
        let x;
        do { x = source.nextUint32(); } while (x >= limit);
        return x % n;
      },
      /* Float in [0, 1) with 32 bits of entropy. */
      float: function () { return source.nextUint32() / 4294967296; },
      coin: function () { return this.int(2) === 0; },
      /* True with probability p (0..1). */
      chance: function (p) { return this.float() < p; },
      pick: function (arr) { return arr[this.int(arr.length)]; },
      shuffle: function (arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
          const j = this.int(i + 1);
          const t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
      },
      /* Weighted choice: entries are [value, weight]. */
      weighted: function (entries) {
        let total = 0;
        for (const e of entries) total += e[1];
        let roll = this.float() * total;
        for (const e of entries) {
          roll -= e[1];
          if (roll < 0) return e[0];
        }
        return entries[entries.length - 1][0];
      },
      /* Poisson draw, for stat-driven fantasy simulation.
         Knuth for small rates, normal approximation for large. */
      poisson: function (lambda) {
        if (lambda <= 0) return 0;
        if (lambda > 30) {
          const u1 = Math.max(this.float(), 1e-12);
          const u2 = this.float();
          const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
          return Math.max(0, Math.round(lambda + z * Math.sqrt(lambda)));
        }
        const L = Math.exp(-lambda);
        let k = 0, p = 1;
        do { k++; p *= this.float(); } while (p > L);
        return k - 1;
      },
    };
  }

  /* ---------------- Constants (balance) ---------------- */
  const BALANCE = {
    deckSize: 40,
    deckPlayers: 16,       // player cards in a legal deck
    deckEnergy: 14,        // Shift Energy
    deckPlays: 10,         // Play + Multiplier cards
    maxCopiesPlayer: 1,    // one copy of each unique player
    maxCopiesPlay: 2,
    maxGoalies: 2,
    benchMax: 6,
    openingHand: 9,
    goalsToWin: 4,         // Goals (knockouts) needed to win
    maxRounds: 24,         // match clock, then Goals, then damage
    deckSalaryCap: 104000000, // actual NHL ceiling, dollars
    deckForwards: 9, deckDefense: 5, deckGoalies: 2, // 3 on 3 deck
    fantasyCap: 52000000, // half the actual NHL ceiling
    packPrices: { 3: 60, 5: 100, 7: 140 },
    rewards: { rookie: 70, pro: 110, allstar: 160, loss: 25, daily: 50 },
    fantasyTradeCost: 35,
    sellRate: 0.1,         // duplicate sell-back, fraction of value
    pityPacks: 10,         // guaranteed All-Star or better by this pack
  };

  /* Pack slot odds. Disclosed in the app. A "slot" rolls a rarity,
     then a random card of that rarity. 5 and 7 packs guarantee the
     last slot is Rare or better; every pack can contain Multiplier
     and Play cards, never Energy. */
  const PACK_ODDS = [
    ["Common", 52], ["Uncommon", 26], ["Rare", 13],
    ["All-Star", 4.5], ["Legendary", 1.5], ["EBUG", 1],
    ["Multiplier", 1.2], ["Play", 0.8],
  ];
  const GUARANTEED_ODDS = [
    ["Rare", 70], ["All-Star", 20], ["Legendary", 6], ["EBUG", 4],
  ];

  const MULTIPLIERS = [
    { id: "mult-double-shift", kind: "multiplier", name: "Double Shift",
      rarity: "Multiplier", factor: 1.5, scope: "attack",
      text: "Attach to a player. Their next attack does 1.5x damage, then discard this card. One Multiplier per player." },
    { id: "mult-hat-trick", kind: "multiplier", name: "Hat Trick Multiplier",
      rarity: "Multiplier", factor: 2, scope: "attack",
      text: "Attach to a player. Their next attack does 2x damage if a Stat Roll succeeds (50%), then discard this card either way. One Multiplier per player." },
    { id: "mult-fantasy", kind: "multiplier", name: "Fantasy Multiplier",
      rarity: "Multiplier", factor: 1.25, scope: "fantasy",
      text: "Attach to a fantasy player. They score 1.25x fantasy points this round. One Multiplier per player." },
    { id: "mult-puck", kind: "multiplier", name: "Puck Multiplier",
      rarity: "Multiplier", factor: 1.5, scope: "pucks",
      text: "Attach before a match. If you win, earn 1.5x Pucks. Discarded after the match." },
    { id: "mult-save", kind: "multiplier", name: "Save Multiplier",
      rarity: "Multiplier", factor: 0.5, scope: "defense",
      text: "Attach to a player. The next damage they take is halved, then discard this card. One Multiplier per player." },
  ];

  const PLAYS = [
    { id: "play-power-play", kind: "play", name: "Power Play", rarity: "Play",
      effect: "attach2",
      text: "Attach up to 2 Shift Energy from your hand to your best skater on the ice." },
    { id: "play-line-change", kind: "play", name: "Line Change", rarity: "Play",
      effect: "switchFree",
      text: "Switch a hurt on-ice player with a Bench player from the same position for free." },
    { id: "play-trainers-room", kind: "play", name: "Trainer's Room", rarity: "Play",
      effect: "heal40",
      text: "Heal 40 damage from one of your players and clear Shaken." },
    { id: "play-coach-challenge", kind: "play", name: "Coach's Challenge", rarity: "Play",
      effect: "draw2",
      text: "Draw 2 cards." },
    { id: "play-trade-deadline", kind: "play", name: "Trade Deadline", rarity: "Play",
      effect: "searchPlayer",
      text: "Search your deck for a Player card, reveal it, and put it into your hand. Shuffle your deck." },
    { id: "play-icing", kind: "play", name: "Icing", rarity: "Play",
      effect: "gust",
      text: "Switch an opposing forward on the ice with one of their Bench forwards." },
  ];

  const SPECIAL_CARDS = MULTIPLIERS.concat(PLAYS);
  const SPECIAL_BY_ID = {};
  for (const c of SPECIAL_CARDS) SPECIAL_BY_ID[c.id] = c;

  function isSpecial(id) { return !!SPECIAL_BY_ID[id]; }

  /* ---------------- Pack opening ---------------- */
  function rollPack(cards, size, rng, pityCounter) {
    if (!BALANCE.packPrices[size]) throw new Error("pack size must be 3, 5 or 7");
    const byRarity = {};
    for (const c of cards) {
      (byRarity[c.rarity] = byRarity[c.rarity] || []).push(c);
    }
    const results = [];
    let pityUsed = false;
    for (let slot = 0; slot < size; slot++) {
      const guaranteed = size >= 5 && slot === size - 1;
      let rarity = rng.weighted(guaranteed ? GUARANTEED_ODDS : PACK_ODDS);
      if (slot === size - 1 && pityCounter >= BALANCE.pityPacks - 1 &&
          rarity !== "All-Star" && rarity !== "Legendary") {
        rarity = rng.chance(0.85) ? "All-Star" : "Legendary";
        pityUsed = true;
      }
      if (rarity === "Multiplier") {
        results.push({ card: rng.pick(MULTIPLIERS), rarity: "Multiplier" });
      } else if (rarity === "Play") {
        results.push({ card: rng.pick(PLAYS), rarity: "Play" });
      } else {
        const pool = byRarity[rarity] && byRarity[rarity].length
          ? byRarity[rarity] : byRarity.Common;
        results.push({ card: rng.pick(pool), rarity: rarity });
      }
    }
    const hit = results.some(r => r.rarity === "All-Star" || r.rarity === "Legendary");
    return { cards: results, pityUsed: pityUsed,
             nextPity: hit ? 0 : pityCounter + 1 };
  }

  /* ---------------- Stat-driven RNG ----------------
     Real NHL percentages set the odds; the RNG only rolls them.
     Every roll is returned so the battle log can show it. */
  function formModifier(card) {
    // Recent real-game form from the server sync (last five NHL games).
    return (card.form && card.form.modifier) || 0;
  }
  function critChance(card) {
    const s = card.stats || {};
    if (card.position === "G") return 0.05;
    const shooting = s.shots ? s.goals / s.shots : 0.09;
    return clamp(0.04 + shooting * 0.9 + formModifier(card), 0.03, 0.34);
  }
  function saveChance(card) {
    const s = card.stats || {};
    if (card.position !== "G") return 0;
    const sv = s.savePercentage || 0.900;
    return clamp((sv - 0.860) * 4.5 + formModifier(card), 0.03, 0.48);
  }
  function faceoffChance(card) {
    const s = card.stats || {};
    if (card.position !== "C" || !s.faceoffWinPctg) return 0.5;
    return clamp(s.faceoffWinPctg, 0.35, 0.68);
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* ---------------- Deck building ---------------- */
  function positionGroup(card) {
    if (card.position === "G") return "G";
    if (card.position === "D") return "D";
    return "F";
  }
  function capHitOf(card) {
    // Actual contract cap hit in dollars from the server sync.
    // Older snapshots fall back to a rating-based estimate.
    return card.capHit || Math.round((card.value || 25) * 40000);
  }
  function deckSalary(playerCards) {
    return playerCards.reduce((sum, c) => sum + capHitOf(c), 0);
  }
  function money(amount) {
    return "$" + (amount / 1000000).toFixed(1) + "M";
  }

  function validateDeck(playerIds, specialIds, cardById, capCeiling) {
    const cap = capCeiling || BALANCE.deckSalaryCap;
    const errors = [];
    const players = playerIds.map(id => cardById[id]).filter(Boolean);
    if (players.length !== playerIds.length) errors.push("Unknown player card in deck.");
    if (playerIds.length !== BALANCE.deckPlayers)
      errors.push("Deck needs exactly " + BALANCE.deckPlayers + " player cards.");
    if (new Set(playerIds).size !== playerIds.length)
      errors.push("Only one copy of each unique player.");
    const counts = { F: 0, D: 0, G: 0 };
    for (const c of players) counts[positionGroup(c)]++;
    if (counts.F !== BALANCE.deckForwards || counts.D !== BALANCE.deckDefense ||
        counts.G !== BALANCE.deckGoalies)
      errors.push("3 on 3 deck needs " + BALANCE.deckForwards + " forwards, " +
        BALANCE.deckDefense + " defensemen and " + BALANCE.deckGoalies +
        " goalies (you have " + counts.F + "F, " + counts.D + "D, " +
        counts.G + "G).");
    const salary = deckSalary(players);
    if (salary > cap)
      errors.push("Cap hit " + money(salary) + " is over the actual NHL salary cap of " +
        money(cap) + ".");
    if (specialIds.length > BALANCE.deckPlays)
      errors.push("At most " + BALANCE.deckPlays + " Play and Multiplier cards.");
    const specialCounts = {};
    for (const id of specialIds) {
      specialCounts[id] = (specialCounts[id] || 0) + 1;
      if (specialCounts[id] > BALANCE.maxCopiesPlay)
        errors.push("At most " + BALANCE.maxCopiesPlay + " copies of each Play or Multiplier.");
      if (!isSpecial(id)) errors.push("Unknown special card: " + id);
    }
    return { ok: errors.length === 0, errors: errors, salary: salary, counts: counts };
  }

  /* Build a legal AI / starter deck near a target cap hit.
     3 on 3 composition: 9 forwards, 5 defensemen, 2 goalies.
     Difficulty is deck quality only: same cap, same rules. */
  function buildAutoDeck(cards, rng, targetSalary, capCeiling, maxRating) {
    const cap = capCeiling || BALANCE.deckSalaryCap;
    const pool = cards.filter(c => !c.isEbug && c.rating <= (maxRating || 99));
    const groups = {
      F: pool.filter(c => positionGroup(c) === "F"),
      D: pool.filter(c => positionGroup(c) === "D"),
      G: pool.filter(c => positionGroup(c) === "G"),
    };
    const need = { F: BALANCE.deckForwards, D: BALANCE.deckDefense,
                   G: BALANCE.deckGoalies };
    const picked = [];
    const used = new Set();
    function pickNear(candidates, ideal) {
      const near = candidates.filter(c => !used.has(c.id) &&
        capHitOf(c) <= ideal * 1.7 && capHitOf(c) >= ideal * 0.3);
      const source = near.length ? near : candidates.filter(c => !used.has(c.id));
      if (!source.length) return null;
      const ranked = source.slice().sort((a, b) => b.rating - a.rating);
      return rng.pick(ranked.slice(0, Math.min(6, ranked.length)));
    }
    for (const group of ["G", "D", "F"]) {
      while (picked.filter(c => positionGroup(c) === group).length < need[group]) {
        const slotsLeft = BALANCE.deckPlayers - picked.length;
        const budgetLeft = Math.min(targetSalary, cap) - deckSalary(picked);
        const ideal = Math.max(850000, budgetLeft / slotsLeft);
        const reserve = (slotsLeft - 1) * 850000;
        const affordable = groups[group].filter(c => !used.has(c.id) &&
          deckSalary(picked) + capHitOf(c) + reserve <= cap);
        const choice = pickNear(affordable.length ? affordable : groups[group], ideal);
        if (!choice) break;
        picked.push(choice); used.add(choice.id);
      }
    }
    const specials = [];
    const specialPool = ["play-power-play", "play-line-change",
      "play-trainers-room", "play-coach-challenge", "play-trade-deadline",
      "play-icing", "mult-double-shift", "mult-save"];
    for (let i = 0; specials.length < BALANCE.deckPlays; i++) {
      specials.push(specialPool[i % specialPool.length]);
    }
    return { playerIds: picked.map(c => c.id), specialIds: specials,
             salary: deckSalary(picked) };
  }

  /* ---------------- Battle: 3 on 3 ----------------
     Each side ices 2 forwards, 1 defenseman and 1 goalie.
     Slots are "F0", "F1", "D" and "G". Reserves wait on the Bench
     and replace Knocked Out players by position group. */
  const ICE_SLOTS = ["F0", "F1", "D", "G"];
  function slotGroup(slot) { return slot === "G" ? "G" : slot === "D" ? "D" : "F"; }

  function newBattle(playerDeck, aiDeck, cardById, rng, opts) {
    opts = opts || {};
    function side(deck) {
      const pile = [];
      for (const id of deck.playerIds) pile.push({ kind: "player", id: id });
      for (const id of deck.specialIds) pile.push({ kind: "special", id: id });
      for (let i = 0; i < BALANCE.deckEnergy; i++) pile.push({ kind: "energy" });
      while (pile.length < BALANCE.deckSize) pile.push({ kind: "energy" });
      return {
        deck: rng.shuffle(pile.slice(0, BALANCE.deckSize)),
        hand: [], ice: { F0: null, F1: null, D: null, G: null },
        bench: [], discard: [],
        goals: 0, damageDealt: 0, energyAttachedThisTurn: false,
        playUsedThisTurn: false,
      };
    }
    const state = {
      sides: [side(playerDeck), side(aiDeck)],
      turn: 0, current: 0, winner: null, log: [],
      firstTurnNoAttack: true, format: "3on3",
    };
    for (let s = 0; s < 2; s++) {
      drawCards(state, s, BALANCE.openingHand, rng);
      setupIce(state, s, cardById, rng);
    }
    return state;
  }

  function inPlay(card, cardById) {
    const base = cardById[card.id];
    const injured = base.status && base.status.state === "injured";
    const sick = base.status && (base.status.state === "sick" ||
                                 base.status.state === "dayToDay");
    return {
      id: card.id, card: base,
      hp: base.hp - (injured ? 10 : 0),
      maxHp: base.hp - (injured ? 10 : 0),
      energy: 0, shaken: false, shield: 0, turnsActive: 0,
      multiplier: null, sickPenalty: sick, status: base.status,
    };
  }

  function takePlayer(state, s, group, cardById) {
    const side = state.sides[s];
    let idx = side.hand.findIndex(c => c.kind === "player" &&
      positionGroup(cardById[c.id]) === group);
    if (idx >= 0) return side.hand.splice(idx, 1)[0];
    idx = side.deck.findIndex(c => c.kind === "player" &&
      positionGroup(cardById[c.id]) === group);
    if (idx >= 0) return side.deck.splice(idx, 1)[0];
    return null;
  }

  function setupIce(state, s, cardById, rng) {
    const side = state.sides[s];
    for (const slot of ICE_SLOTS) {
      const entry = takePlayer(state, s, slotGroup(slot), cardById);
      if (entry) side.ice[slot] = inPlay(entry, cardById);
    }
    for (let i = side.hand.length - 1; i >= 0 && side.bench.length < BALANCE.benchMax; i--) {
      if (side.hand[i].kind === "player") {
        side.bench.push(inPlay(side.hand.splice(i, 1)[0], cardById));
      }
    }
    const names = ICE_SLOTS.map(slot => side.ice[slot]
      ? side.ice[slot].card.name : "empty").join(", ");
    state.log.push({ text: "3 on 3 lines set: " + names + "." });
  }

  function drawCards(state, s, n, rng) {
    const side = state.sides[s];
    for (let i = 0; i < n; i++) {
      if (!side.deck.length) {
        if (!state.winner) {
          state.winner = 1 - s;
          state.log.push({ text: "Deck out. " + (s === 0 ? "You" : "Opponent") +
                           " cannot draw and loses." });
        }
        return;
      }
      side.hand.push(side.deck.pop());
    }
  }

  function icePlayers(side) {
    return ICE_SLOTS.map(slot => side.ice[slot]).filter(Boolean);
  }
  function allInPlay(side) {
    return icePlayers(side).concat(side.bench);
  }

  function checkKnockout(state, defenderSide, rng) {
    const side = state.sides[defenderSide];
    const attacker = state.sides[1 - defenderSide];
    function scoreGoal(koCard) {
      const worth = koCard.rarity === "Legendary" ? 2 : 1;
      attacker.goals += worth;
      state.log.push({ text: "Goal" + (worth === 2 ? "s" : "") + " scored: " +
        koCard.name + " was worth " + worth + " (" + attacker.goals +
        " of " + BALANCE.goalsToWin + ")." });
      if (attacker.goals >= BALANCE.goalsToWin) state.winner = 1 - defenderSide;
    }
    for (const slot of ICE_SLOTS) {
      const p = side.ice[slot];
      if (p && p.hp <= 0) {
        state.log.push({ text: p.card.name + " is Knocked Out." });
        side.discard.push({ kind: "player", id: p.id });
        side.ice[slot] = null;
        scoreGoal(p.card);
        if (state.winner !== null) return;
        replaceFromBench(state, defenderSide, slot);
      }
    }
    for (let i = side.bench.length - 1; i >= 0; i--) {
      if (side.bench[i].hp <= 0) {
        const ko = side.bench[i];
        state.log.push({ text: ko.card.name + " is Knocked Out on the Bench." });
        side.discard.push({ kind: "player", id: ko.id });
        side.bench.splice(i, 1);
        scoreGoal(ko.card);
        if (state.winner !== null) return;
      }
    }
    if (!icePlayers(side).length && !side.bench.length) {
      state.winner = 1 - defenderSide;
      state.log.push({ text: "No players left in play." });
    }
  }

  function replaceFromBench(state, s, slot) {
    const side = state.sides[s];
    const group = slotGroup(slot);
    let idx = side.bench.findIndex(p => p.card.isEbug && group === "G");
    if (idx < 0) {
      const candidates = side.bench
        .map((p, i) => ({ p: p, i: i }))
        .filter(x => positionGroup(x.p.card) === group)
        .sort((a, b) => b.p.hp - a.p.hp);
      idx = candidates.length ? candidates[0].i : -1;
    }
    if (idx < 0) {
      state.log.push({ text: "No " +
        (group === "F" ? "forward" : group === "D" ? "defenseman" : "goalie") +
        " left on the Bench. That spot stays empty." });
      return;
    }
    side.ice[slot] = side.bench.splice(idx, 1)[0];
    if (side.ice[slot].card.isEbug) {
      side.ice[slot].energy += 1;
      state.log.push({ text: "Emergency Call-Up: " + side.ice[slot].card.name +
                       " (EBUG, No. 00) enters with 1 Shift Energy." });
    } else {
      state.log.push({ text: side.ice[slot].card.name + " jumps over the boards." });
    }
  }

  /* Attack with one on-ice skater (or the goalie) at one opposing
     on-ice player. Defaults: strongest skater at the goalie. */
  function attack(state, s, attackIndex, rng, attackerSlot, targetSlot) {
    const me = state.sides[s], foe = state.sides[1 - s];
    if (state.winner !== null) return;
    if (state.turn === 0 && state.firstTurnNoAttack) {
      state.log.push({ text: "No attacking in the opening round. Set your lines first." });
      return;
    }
    attackerSlot = attackerSlot || "F0";
    targetSlot = targetSlot || (foe.ice.G ? "G" : "F0");
    const attacker = me.ice[attackerSlot], defender = foe.ice[targetSlot];
    if (!attacker || !defender) return;
    if (attacker.shaken) {
      state.log.push({ text: attacker.card.name + " is Shaken and cannot attack." });
      attacker.shaken = false;
      endTurn(state, rng);
      return;
    }
    const move = attacker.card.attacks[attackIndex];
    if (!move || attacker.energy < move.cost) {
      state.log.push({ text: "Not enough Shift Energy for that attack." });
      return;
    }
    let damage = move.damage;
    const notes = [];

    if (attacker.multiplier && attacker.multiplier.scope === "attack") {
      const m = attacker.multiplier;
      if (m.id === "mult-hat-trick") {
        const roll = rng.float();
        if (roll < 0.5) {
          damage = Math.round(damage * m.factor);
          notes.push(m.name + " Stat Roll " + Math.round(roll * 100) +
                     " vs 50: success, damage x" + m.factor + ".");
        } else {
          notes.push(m.name + " Stat Roll " + Math.round(roll * 100) +
                     " vs 50: failed, no multiplier.");
        }
      } else {
        damage = Math.round(damage * m.factor);
        notes.push(m.name + " attached: damage x" + m.factor + ".");
      }
      attacker.multiplier = null;
    }

    if (move.effect === "coinBonus20") {
      const p = critChance(attacker.card);
      const roll = rng.float();
      if (roll < p) {
        damage += 20;
        notes.push("Crit Stat Roll " + Math.round(roll * 100) + " vs " +
                   Math.round(p * 100) + "% (shooting" +
                   (attacker.card.form ? ", " + attacker.card.form.label.toLowerCase() +
                    " form: " + attacker.card.form.summary : "") +
                   "): +20 damage.");
      } else {
        notes.push("Crit Stat Roll " + Math.round(roll * 100) + " vs " +
                   Math.round(p * 100) + "% (shooting): no crit.");
      }
    }
    if (attacker.sickPenalty) {
      damage = Math.max(0, damage - 10);
      attacker.sickPenalty = false;
      notes.push(attacker.card.name + " is " +
                 (attacker.status.label || "day-to-day").toLowerCase() +
                 ": first attack -10 damage.");
    }
    if (defender.card.weakness === attacker.card.style) {
      damage += 20; notes.push("Weakness (" + defender.card.weakness + "): +20.");
    }
    if (defender.card.resistance === attacker.card.style) {
      damage = Math.max(0, damage - 20);
      notes.push("Resistance (" + defender.card.resistance + "): -20.");
    }
    // The lone defenseman blocks shots aimed at the forwards.
    if (targetSlot !== "D" && targetSlot !== "G" && foe.ice.D && damage > 0) {
      damage = Math.max(0, damage - 10);
      notes.push(foe.ice.D.card.name + " blocked the lane: -10.");
    }
    if (defender.card.position === "G" && damage > 0) {
      const p = saveChance(defender.card);
      const roll = rng.float();
      if (roll < p) {
        damage = Math.max(10, damage - 30);
        notes.push("Save Stat Roll " + Math.round(roll * 100) + " vs " +
                   Math.round(p * 100) + "% (save %" +
                   (defender.card.form ? ", " + defender.card.form.label.toLowerCase() +
                    " form: " + defender.card.form.summary : "") +
                   "): damage reduced.");
      } else {
        notes.push("Save Stat Roll " + Math.round(roll * 100) + " vs " +
                   Math.round(p * 100) + "% (save %): no save.");
      }
      if ((defender.turnsActive || 0) < 3) {
        damage = Math.max(damage > 0 ? 10 : 0, damage - 20);
      } else {
        notes.push(defender.card.name + " is Fatigued: no Last Line reduction.");
      }
    }
    if (defender.shield > 0) {
      const blocked = Math.min(defender.shield, damage);
      damage -= blocked; defender.shield -= blocked;
      notes.push("Shield blocked " + blocked + ".");
    }
    if (defender.multiplier && defender.multiplier.scope === "defense") {
      damage = Math.round(damage * defender.multiplier.factor);
      notes.push(defender.multiplier.name + ": damage halved.");
      defender.multiplier = null;
    }

    defender.hp -= damage;
    me.damageDealt += damage;
    state.log.push({ text: attacker.card.name + " used " + move.name +
                     " on " + defender.card.name + " for " + damage +
                     " damage. " + notes.join(" ") });

    switch (move.effect) {
      case "draw1": {
        const p = faceoffChance(attacker.card);
        const roll = rng.float();
        if (roll < p) {
          drawCards(state, s, 1, rng);
          state.log.push({ text: "Faceoff Stat Roll " + Math.round(roll * 100) +
                           " vs " + Math.round(p * 100) + "%: draw a card." });
        } else {
          state.log.push({ text: "Faceoff Stat Roll " + Math.round(roll * 100) +
                           " vs " + Math.round(p * 100) + "%: lost the draw." });
        }
        break;
      }
      case "benchHeal20": {
        const hurt = allInPlay(me).filter(p => p.hp < p.maxHp)
          .sort((a, b) => a.hp - b.hp)[0];
        if (hurt) { hurt.hp = Math.min(hurt.maxHp, hurt.hp + 20);
          state.log.push({ text: hurt.card.name + " healed 20." }); }
        break;
      }
      case "coinStun":
        if (rng.chance(0.4)) {
          defender.shaken = true;
          state.log.push({ text: defender.card.name + " is Shaken." });
        }
        break;
      case "splash10": {
        const target = icePlayers(foe).filter(p => p !== defender)
          .sort((a, b) => a.hp - b.hp)[0];
        if (target) { target.hp -= 10;
          state.log.push({ text: target.card.name + " took 10 splash damage." }); }
        break;
      }
      case "recoil10":
        attacker.hp -= 10;
        state.log.push({ text: attacker.card.name + " took 10 recoil damage." });
        break;
      case "heal30":
        attacker.hp = Math.min(attacker.maxHp, attacker.hp + 30);
        break;
      case "shield20":
        attacker.shield += 20;
        break;
      case "discardEnergy1":
        attacker.energy = Math.max(0, attacker.energy - 1);
        break;
    }
    checkKnockout(state, 1 - s, rng);
    if (attacker.hp <= 0) checkKnockout(state, s, rng);
    if (state.winner === null) endTurn(state, rng);
  }

  function endTurn(state, rng) {
    const ending = state.sides[state.current];
    for (const p of icePlayers(ending)) p.turnsActive = (p.turnsActive || 0) + 1;
    for (const p of ending.bench) p.turnsActive = 0;
    state.current = 1 - state.current;
    if (state.current === 0) {
      state.turn++;
      if (state.turn >= BALANCE.maxRounds && state.winner === null) {
        const a = state.sides[0], b = state.sides[1];
        if (a.goals !== b.goals) state.winner = a.goals > b.goals ? 0 : 1;
        else if (a.damageDealt !== b.damageDealt)
          state.winner = a.damageDealt > b.damageDealt ? 0 : 1;
        else state.winner = rng.coin() ? 0 : 1;
        state.log.push({ text: "Time. " + a.goals + "-" + b.goals +
          " on Goals, damage " + a.damageDealt + "-" + b.damageDealt + "." });
        return;
      }
    }
    const side = state.sides[state.current];
    side.energyAttachedThisTurn = false;
    side.playUsedThisTurn = false;
    drawCards(state, state.current, 1, rng);
  }

  function attachEnergy(state, s, targetIndex) {
    const side = state.sides[s];
    if (side.energyAttachedThisTurn) return false;
    const idx = side.hand.findIndex(c => c.kind === "energy");
    if (idx < 0) return false;
    const targets = allInPlay(side);
    const target = targets[targetIndex || 0];
    if (!target) return false;
    side.hand.splice(idx, 1);
    target.energy++;
    side.energyAttachedThisTurn = true;
    state.log.push({ text: "Attached Shift Energy to " + target.card.name +
                     " (" + target.energy + " total)." });
    return true;
  }

  function benchFromHand(state, s, handIndex, cardById) {
    const side = state.sides[s];
    const card = side.hand[handIndex];
    if (!card || card.kind !== "player") return false;
    // Fill an empty ice spot first, otherwise the Bench.
    const group = positionGroup(cardById[card.id]);
    const emptySlot = ICE_SLOTS.find(slot =>
      slotGroup(slot) === group && !side.ice[slot]);
    side.hand.splice(handIndex, 1);
    if (emptySlot) {
      side.ice[emptySlot] = inPlay(card, cardById);
      state.log.push({ text: cardById[card.id].name + " jumps on the ice." });
      return true;
    }
    if (side.bench.length >= BALANCE.benchMax) {
      side.hand.splice(handIndex, 0, card);
      return false;
    }
    side.bench.push(inPlay(card, cardById));
    state.log.push({ text: cardById[card.id].name + " to the Bench." });
    return true;
  }

  /* Line change: swap an on-ice player with a Bench player from the
     same position group, paying the retreat Energy cost. */
  function retreat(state, s, benchIndex, slot) {
    const side = state.sides[s];
    const incoming = side.bench[benchIndex];
    if (!incoming) return false;
    slot = slot || ICE_SLOTS.find(sl => side.ice[sl] &&
      positionGroup(side.ice[sl].card) === positionGroup(incoming.card));
    if (!slot || !side.ice[slot]) return false;
    if (positionGroup(incoming.card) !== slotGroup(slot)) return false;
    const cost = side.ice[slot].card.retreat;
    if (side.ice[slot].energy < cost) return false;
    side.ice[slot].energy -= cost;
    const old = side.ice[slot];
    side.ice[slot] = incoming;
    side.bench[benchIndex] = old;
    state.log.push({ text: old.card.name + " came off. " +
                     incoming.card.name + " is on the ice." });
    return true;
  }

  function playSpecial(state, s, handIndex, targetIndex, cardById, rng) {
    const side = state.sides[s], foe = state.sides[1 - s];
    const entry = side.hand[handIndex];
    if (!entry || entry.kind !== "special") return false;
    const card = SPECIAL_BY_ID[entry.id];
    if (!card) return false;
    if (card.kind === "multiplier") {
      if (card.scope === "fantasy" || card.scope === "pucks") {
        state.log.push({ text: card.name + " is used outside battle." });
        return false;
      }
      const targets = allInPlay(side);
      const target = targets[targetIndex || 0];
      if (!target || target.multiplier) return false;
      side.hand.splice(handIndex, 1);
      target.multiplier = card;
      state.log.push({ text: "Attached " + card.name + " to " + target.card.name + "." });
      return true;
    }
    if (side.playUsedThisTurn) return false;
    side.hand.splice(handIndex, 1);
    side.playUsedThisTurn = true;
    switch (card.effect) {
      case "attach2": {
        const skater = ["F0", "F1", "D"].map(sl => side.ice[sl])
          .filter(Boolean).sort((a, b) => b.card.rating - a.card.rating)[0];
        let n = 0;
        while (n < 2 && skater) {
          const idx = side.hand.findIndex(c => c.kind === "energy");
          if (idx < 0) break;
          side.hand.splice(idx, 1); skater.energy++; n++;
        }
        state.log.push({ text: "Power Play: attached " + n + " Shift Energy" +
          (skater ? " to " + skater.card.name : "") + "." });
        break;
      }
      case "switchFree": {
        const hurt = ICE_SLOTS.filter(sl => side.ice[sl])
          .sort((a, b) => side.ice[a].hp - side.ice[b].hp)[0];
        if (hurt) {
          const idx = side.bench.findIndex(p =>
            positionGroup(p.card) === slotGroup(hurt) && p.hp > side.ice[hurt].hp);
          if (idx >= 0) {
            const old = side.ice[hurt];
            side.ice[hurt] = side.bench[idx];
            side.bench[idx] = old;
          }
        }
        state.log.push({ text: "Line Change: free switch." });
        break;
      }
      case "heal40": {
        const targets = allInPlay(side).filter(p => p.hp < p.maxHp)
          .sort((a, b) => a.hp - b.hp);
        if (targets[0]) {
          targets[0].hp = Math.min(targets[0].maxHp, targets[0].hp + 40);
          targets[0].shaken = false;
          state.log.push({ text: "Trainer's Room healed " + targets[0].card.name + " 40." });
        }
        break;
      }
      case "draw2":
        drawCards(state, s, 2, rng);
        state.log.push({ text: "Coach's Challenge: drew 2 cards." });
        break;
      case "searchPlayer": {
        const idx = side.deck.findIndex(c => c.kind === "player");
        if (idx >= 0) {
          side.hand.push(side.deck.splice(idx, 1)[0]);
          side.deck = rng.shuffle(side.deck);
        }
        state.log.push({ text: "Trade Deadline: searched a Player card." });
        break;
      }
      case "gust": {
        const slot = ["F0", "F1"].find(sl => foe.ice[sl]);
        if (slot) {
          const idx = foe.bench.findIndex(p => positionGroup(p.card) === "F");
          if (idx >= 0) {
            const old = foe.ice[slot];
            foe.ice[slot] = foe.bench[idx];
            foe.bench[idx] = old;
            state.log.push({ text: "Icing: " + foe.ice[slot].card.name +
                             " dragged on the ice." });
          }
        }
        break;
      }
    }
    return true;
  }

  /* ---------------- AI ----------------
     Same rules, same actual salary cap. Difficulty is deck cap-hit
     target and how often it picks the best move. */
  const AI_TIERS = {
    rookie: { salary: 42000000, maxRating: 78, bestMoveChance: 0.55, label: "Rookie" },
    pro: { salary: 78000000, maxRating: 90, bestMoveChance: 0.85, label: "Pro" },
    allstar: { salary: 101000000, maxRating: 99, bestMoveChance: 1.0, label: "All-Star" },
  };

  function attackOptions(state, s) {
    const me = state.sides[s], foe = state.sides[1 - s];
    const options = [];
    for (const slot of ICE_SLOTS) {
      const p = me.ice[slot];
      if (!p || p.shaken) continue;
      p.card.attacks.forEach((a, i) => {
        if (p.energy < a.cost) return;
        for (const targetSlot of ICE_SLOTS) {
          const target = foe.ice[targetSlot];
          if (!target) continue;
          let score = a.damage;
          if (a.damage >= target.hp) score += 120;
          if (target.card.rarity === "Legendary") score += 40;
          if (targetSlot === "G") score += 15;
          options.push({ slot: slot, attackIndex: i, targetSlot: targetSlot,
                         damage: a.damage, score: score, move: a,
                         attacker: p, target: target });
        }
      });
    }
    return options.sort((a, b) => b.score - a.score);
  }

  function aiTakeTurn(state, s, cardById, rng, tier) {
    const side = state.sides[s];
    if (state.winner !== null) return;
    for (let i = side.hand.length - 1; i >= 0; i--) {
      if (side.hand[i].kind === "player" && side.bench.length < BALANCE.benchMax) {
        benchFromHand(state, s, i, cardById);
      }
    }
    for (let i = 0; i < side.hand.length; i++) {
      const entry = side.hand[i];
      if (entry.kind !== "special") continue;
      const card = SPECIAL_BY_ID[entry.id];
      const skaters = icePlayers(side).filter(p => p.card.position !== "G");
      if (card.kind === "multiplier" && card.scope === "attack" &&
          skaters.some(p => !p.multiplier && p.energy >= 2)) {
        playSpecial(state, s, i, 0, cardById, rng);
        break;
      }
      if (card.effect === "heal40" &&
          allInPlay(side).some(p => p.hp <= p.maxHp - 40)) {
        playSpecial(state, s, i, 0, cardById, rng);
        break;
      }
      if (card.effect === "draw2" || card.effect === "attach2") {
        playSpecial(state, s, i, 0, cardById, rng);
        break;
      }
    }
    // Attach Energy to the skater closest to a big attack.
    const targets = allInPlay(side);
    let targetIdx = 0, bestScore = -1;
    targets.forEach((p, i) => {
      if (p.card.position === "G") return;
      const nextCost = Math.min.apply(null,
        p.card.attacks.filter(a => a.cost > p.energy).map(a => a.cost).concat([99]));
      const score = p.card.rating - (nextCost === 99 ? 40 : 0);
      if (score > bestScore) { bestScore = score; targetIdx = i; }
    });
    if (tier === "rookie" && rng.chance(0.35) && targets.length > 1) {
      targetIdx = rng.int(targets.length);
    }
    attachEnergy(state, s, targetIdx);
    // Line change for a nearly-dead skater.
    if (tier !== "rookie" && rng.chance(AI_TIERS[tier].bestMoveChance)) {
      for (const slot of ICE_SLOTS) {
        const p = side.ice[slot];
        if (p && p.hp <= 30 && p.energy >= p.card.retreat) {
          const idx = side.bench.findIndex(b =>
            positionGroup(b.card) === slotGroup(slot) && b.hp >= 80);
          if (idx >= 0) { retreat(state, s, idx, slot); break; }
        }
      }
    }
    const options = attackOptions(state, s);
    if (!options.length) { endTurn(state, rng); return; }
    const pickBest = rng.chance(AI_TIERS[tier].bestMoveChance);
    const choice = pickBest ? options[0] : rng.pick(options);
    attack(state, s, choice.attackIndex, rng, choice.slot, choice.targetSlot);
  }

  /* The best move the AI can see right now, for practice hints and
     for explaining auto play. Public information only. */
  function bestMove(state, s) {
    const side = state.sides[s];
    if (state.winner !== null || !icePlayers(side).length) return null;
    const benchable = side.hand.findIndex(c => c.kind === "player");
    if (benchable >= 0 && side.bench.length < BALANCE.benchMax) {
      return { action: "bench", handIndex: benchable,
               text: "Put a player from your hand on the Bench so you always have a replacement ready." };
    }
    const hasEnergy = side.hand.some(c => c.kind === "energy");
    if (hasEnergy && !side.energyAttachedThisTurn) {
      const targets = allInPlay(side);
      let best = 0, bestScore = -1;
      targets.forEach((p, i) => {
        if (p.card.position === "G") return;
        const nextCost = Math.min.apply(null,
          p.card.attacks.filter(a => a.cost > p.energy).map(a => a.cost).concat([99]));
        const score = p.card.rating - (nextCost === 99 ? 40 : 0);
        if (score > bestScore) { bestScore = score; best = i; }
      });
      return { action: "attach", targetIndex: best,
               text: "Attach Shift Energy to " + targets[best].card.name + "." };
    }
    const options = attackOptions(state, s);
    if (options.length && state.turn !== 0) {
      const best = options[0];
      const ko = best.damage >= best.target.hp;
      return { action: "attack", attackIndex: best.attackIndex,
               attackerSlot: best.slot, targetSlot: best.targetSlot,
               text: "Attack " + best.target.card.name + " with " +
                     best.attacker.card.name + " using " + best.move.name +
                     " for " + best.damage + " damage" +
                     (ko ? ". That scores a Goal." : ".") };
    }
    return { action: "endTurn",
             text: "End your turn. You draw a card at the start of your next turn." };
  }

  /* ---------------- Fantasy ---------------- */
  const FANTASY_SCORING = {
    goal: 4, assist: 2.5, shot: 0.5, plusMinus: 0.5,
    goalieWin: 4, save: 0.2, goalAgainst: -1.5, shutout: 4,
  };

  function fantasyPoints(card, delta) {
    const s = delta || card.stats;
    if (card.position === "G") {
      return round1((s.wins || 0) * FANTASY_SCORING.goalieWin +
        (s.saves || 0) * FANTASY_SCORING.save +
        (s.goalsAgainst || 0) * FANTASY_SCORING.goalAgainst +
        (s.shutouts || 0) * FANTASY_SCORING.shutout +
        (s.assists || 0) * FANTASY_SCORING.assist);
    }
    return round1((s.goals || 0) * FANTASY_SCORING.goal +
      (s.assists || 0) * FANTASY_SCORING.assist +
      (s.shots || 0) * FANTASY_SCORING.shot +
      (s.plusMinus || 0) * FANTASY_SCORING.plusMinus);
  }
  function round1(v) { return Math.round(v * 10) / 10; }

  /* Simulate one fantasy round from real per-game rates.
     Injured and EBUG players score 0. Sick/day-to-day players have a
     stat-roll chance to miss the round. */
  function simulateFantasyRound(card, rng, games) {
    games = games || 3;
    const s = card.stats;
    if (card.isEbug) return { points: 0, line: "EBUG: did not play" };
    if (card.status && card.status.state === "injured")
      return { points: 0, line: card.status.label + ": 0 points" };
    if (card.status && (card.status.state === "sick" ||
                        card.status.state === "dayToDay") && rng.chance(0.45)) {
      return { points: 0, line: card.status.label + ": scratched" };
    }
    const gp = Math.max(s.gamesPlayed || 0, 1);
    if (card.position === "G") {
      const starts = rng.poisson(games * clamp((s.wins + s.losses + s.overtimeLosses) / gp, 0.2, 1));
      const saves = rng.poisson((s.saves / gp) * starts);
      const ga = rng.poisson(((s.saves / Math.max(s.savePercentage || 0.9, 0.8)) - s.saves) / gp * starts);
      const wins = rng.poisson((s.wins / gp) * games);
      const shutouts = rng.chance(clamp(s.shutouts / gp, 0, 0.3)) ? 1 : 0;
      const pts = fantasyPoints(card, { wins: wins, saves: saves,
        goalsAgainst: ga, shutouts: shutouts, assists: 0 });
      return { points: pts,
               line: wins + "W, " + saves + " saves, " + ga + " GA" +
                     (shutouts ? ", shutout" : "") };
    }
    const goals = rng.poisson((s.goals / gp) * games);
    const assists = rng.poisson((s.assists / gp) * games);
    const shots = rng.poisson((s.shots / gp) * games);
    const pm = rng.poisson(Math.abs(s.plusMinus / gp) * games) *
               (s.plusMinus >= 0 ? 1 : -1);
    const pts = fantasyPoints(card, { goals: goals, assists: assists,
      shots: shots, plusMinus: pm });
    return { points: pts,
             line: goals + "G, " + assists + "A, " + shots + " shots" };
  }

  function validateFantasy(ids, cardById) {
    const cards = ids.map(id => cardById[id]).filter(Boolean);
    const errors = [];
    const f = cards.filter(c => ["C", "L", "R"].includes(c.position)).length;
    const d = cards.filter(c => c.position === "D").length;
    const g = cards.filter(c => c.position === "G").length;
    if (f !== 3 || d !== 2 || g !== 1)
      errors.push("Fantasy roster needs 3 forwards, 2 defensemen, 1 goalie.");
    const salary = deckSalary(cards);
    if (salary > BALANCE.fantasyCap)
      errors.push("Cap hit " + money(salary) + " is over the " + money(BALANCE.fantasyCap) + " fantasy cap.");
    if (new Set(ids).size !== ids.length) errors.push("Duplicate player.");
    return { ok: errors.length === 0, errors: errors, salary: salary };
  }

  const api = {
    BALANCE, PACK_ODDS, GUARANTEED_ODDS, MULTIPLIERS, PLAYS,
    SPECIAL_CARDS, SPECIAL_BY_ID, isSpecial, AI_TIERS, FANTASY_SCORING,
    SeededRNG, SecureRNG, makeRng, rollPack,
    critChance, saveChance, faceoffChance, formModifier, bestMove,
    deckSalary, validateDeck, buildAutoDeck, capHitOf, money, positionGroup, ICE_SLOTS, icePlayers, attackOptions,
    newBattle, attack, endTurn, attachEnergy, benchFromHand,
    retreat, playSpecial, aiTakeTurn, allInPlay,
    fantasyPoints, simulateFantasyRound, validateFantasy,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.PuckClash = api;
})(typeof window !== "undefined" ? window : globalThis);
