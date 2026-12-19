/* Puck Clash web app. Copyright (c) 2026 c12n Apps. MIT licensed. */
(function () {
  "use strict";
  const G = window.PuckClash;
  const $ = sel => document.querySelector(sel);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let snap = null;          // live NHL snapshot
  let cardById = {};
  let battle = null;
  let battleTier = "rookie";
  let battleRewardPaid = false;
  let packReveal = null;

  const API_BASES = [
    "", // same origin, when self-hosted
    "https://puckclash.07051969.xyz",
  ];

  /* ---------- saved state ---------- */
  const SAVE_KEY = "puckclash-save-v1";
  let save = loadSave();
  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* fresh save below */ }
    return null;
  }
  function persist() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) {}
    $("#pucks").textContent = save ? save.pucks : 0;
  }
  function newSave() {
    const rng = G.makeRng();
    const starter = G.buildAutoDeck(snap.cards, rng, 2050);
    const collection = {};
    for (const id of starter.playerIds) collection[id] = 1;
    for (const id of starter.specialIds) collection[id] = (collection[id] || 0) + 1;
    return {
      pucks: 250, collection: collection,
      deck: starter, pity: 0, packsOpened: 0,
      wins: 0, losses: 0, lastDaily: "",
      fantasy: null, puckMultiplierArmed: false,
    };
  }

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(() => t.classList.remove("show"), 2600);
  }

  /* ---------- data loading ---------- */
  async function loadData() {
    for (const base of API_BASES) {
      try {
        const res = await fetch(base + "/api/cards", { cache: "no-store" });
        if (res.ok) { snap = await res.json(); snap.source = base || "self-hosted server"; break; }
      } catch (e) { /* try next */ }
    }
    if (!snap) {
      const res = await fetch("cards-snapshot.json");
      snap = await res.json();
      snap.source = "bundled snapshot";
    }
    cardById = {};
    for (const c of snap.cards) cardById[c.id] = c;
    if (!save) { save = newSave(); }
    persist();
    renderSyncLine();
    renderAll();
  }
  function renderSyncLine() {
    const when = new Date(snap.generatedAt);
    $("#sync-line").textContent =
      snap.counts.cards + " cards | " + snap.counts.teams + " teams | " +
      snap.counts.ebugs + " EBUGs | live " +
      when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  /* ---------- card rendering ---------- */
  function statusBadge(card) {
    const st = card.status || { state: "healthy", label: "Healthy" };
    if (st.state === "healthy") return "";
    const detail = st.detail ? " | " + esc(st.detail) : "";
    return '<span class="badge ' + esc(st.state) + '">' + esc(st.label) + detail + "</span>";
  }
  function statsLine(card) {
    const s = card.stats;
    if (card.isEbug) return "Emergency backup goalie | No. 00";
    if (card.position === "G") {
      return s.gamesPlayed + " GP | " + s.wins + "W | SV% " +
        (s.savePercentage ? s.savePercentage.toFixed(3) : "-") +
        " | GAA " + (s.goalsAgainstAverage || "-") + " | " + s.shutouts + " SO";
    }
    return s.gamesPlayed + " GP | " + s.goals + "G " + s.assists + "A " +
      s.points + " PTS | " + (s.plusMinus >= 0 ? "+" : "") + s.plusMinus;
  }
  function cardHtml(card, opts) {
    opts = opts || {};
    if (card.kind === "multiplier" || card.kind === "play") {
      return '<div class="card rarity-' + esc(card.rarity) + '">' +
        '<div class="name">' + esc(card.name) + "</div>" +
        '<div class="meta">' + esc(card.rarity) + " card</div>" +
        "<p>" + esc(card.text) + "</p>" +
        (opts.footer || "") + "</div>";
    }
    const owned = save && save.collection[card.id];
    return '<div class="card rarity-' + esc(card.rarity) + '" data-card="' + esc(card.id) + '">' +
      (opts.isNew ? '<span class="new-badge">NEW</span>' : "") +
      '<span class="rating">' + card.rating + "</span>" +
      (card.headshot ? '<img class="headshot" loading="lazy" alt="" src="' + esc(card.headshot) + '">' : "") +
      '<div class="name">' + esc(card.name) + "</div>" +
      '<div class="meta">' + esc(card.team) + " | " + esc(card.position) +
      (card.number != null ? " | #" + esc(card.number) : "") + " | " + esc(card.rarity) + "</div>" +
      statusBadge(card) +
      (owned ? '<span class="badge">Owned x' + owned + "</span>" : "") +
      '<div class="meta">HP ' + card.hp + " | " + esc(card.style) +
      " | Weak " + esc(card.weakness) + " | Resist " + esc(card.resistance) +
      " | Retreat " + card.retreat + "</div>" +
      '<div class="meta">Cap Hit ' + card.value + " Pucks</div>" +
      '<div class="meta">' + esc(statsLine(card)) + "</div>" +
      '<div class="attacks">' + card.attacks.map(a =>
        "<div><strong>" + esc(a.name) + "</strong> (" + a.cost + " Energy) " +
        a.damage + " dmg<br><span class=\"muted\">" + esc(a.text) + "</span></div>").join("") +
      (card.ability ? "<div><strong>" + esc(card.ability.name) + "</strong><br>" +
        '<span class="muted">' + esc(card.ability.text) + "</span></div>" : "") +
      "</div>" + (opts.footer || "") + "</div>";
  }
  function showCard(id) {
    const card = cardById[id] || G.SPECIAL_BY_ID[id];
    if (!card) return;
    const owned = save.collection[id] || 0;
    let footer = '<button class="btn secondary" onclick="document.getElementById(\'modal\').hidden=true">Close</button>';
    if (owned > 1 && card.value) {
      const price = Math.max(5, Math.round(card.value * G.BALANCE.sellRate));
      footer += '<button class="btn" id="sell-dupe">Sell 1 duplicate for ' + price + " Pucks</button>";
    }
    $("#modal-card").innerHTML = cardHtml(card, { footer: footer });
    $("#modal").hidden = false;
    const sell = $("#sell-dupe");
    if (sell) sell.onclick = () => {
      const price = Math.max(5, Math.round(card.value * G.BALANCE.sellRate));
      save.collection[id]--;
      save.pucks += price;
      persist(); $("#modal").hidden = true;
      toast("Sold duplicate for " + price + " Pucks");
      renderAll();
    };
  }
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-card]");
    if (el && !e.target.closest("button")) showCard(el.dataset.card);
    if (e.target.id === "modal") $("#modal").hidden = true;
  });

  /* ---------- tabs ---------- */
  document.querySelectorAll("#tabs button").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab").forEach(t =>
        t.classList.toggle("active", t.id === "tab-" + btn.dataset.tab));
    };
  });
  function goTab(name) {
    document.querySelector('#tabs button[data-tab="' + name + '"]').click();
  }

  function renderAll() {
    if (!snap) return;
    renderPlay(); renderPacks(); renderCollection();
    renderDeck(); renderFantasy(); renderLive(); renderHelp();
    persist();
  }

  /* ---------- Play / battle ---------- */
  function renderPlay() {
    const el = $("#tab-play");
    if (!battle) {
      const today = new Date().toISOString().slice(0, 10);
      const dailyReady = save.lastDaily !== today;
      el.innerHTML =
        '<div class="panel"><h2>Play a match</h2>' +
        "<p>First to score <strong>4 Goals</strong> by Knocking Out opposing players wins. " +
        "Legendary stars are worth 2 Goals. Win Pucks, then spend them on card packs.</p>" +
        "<p class=\"muted\">Record: " + save.wins + "W - " + save.losses + "L | " +
        "Deck Cap Hit " + deckSalary() + " of " + G.BALANCE.deckSalaryCap + " Pucks</p>" +
        Object.keys(G.AI_TIERS).map(tier =>
          '<button class="btn" data-start="' + tier + '">Play ' + G.AI_TIERS[tier].label +
          " | win " + G.BALANCE.rewards[tier] + " Pucks</button>").join("") +
        (dailyReady
          ? '<button class="btn secondary" id="daily">Claim daily ' + G.BALANCE.rewards.daily + " Pucks</button>"
          : '<span class="badge">Daily Pucks claimed</span>') +
        (save.collection["mult-puck"]
          ? '<label style="display:block;margin-top:10px"><input type="checkbox" id="arm-puck-mult" ' +
            (save.puckMultiplierArmed ? "checked" : "") +
            "> Attach Puck Multiplier (owned x" + save.collection["mult-puck"] +
            "): win pays 1.5x Pucks</label>"
          : "") +
        "</div>" +
        '<div class="panel"><h2>Your Active lineup preview</h2><div class="grid">' +
        save.deck.playerIds.slice(0, 6).map(id => cardHtml(cardById[id])).join("") +
        "</div></div>";
      el.querySelectorAll("[data-start]").forEach(b =>
        b.onclick = () => startBattle(b.dataset.start));
      const daily = $("#daily");
      if (daily) daily.onclick = () => {
        save.lastDaily = today;
        save.pucks += G.BALANCE.rewards.daily;
        persist(); toast("+" + G.BALANCE.rewards.daily + " Pucks");
        renderPlay();
      };
      const arm = $("#arm-puck-mult");
      if (arm) arm.onchange = () => { save.puckMultiplierArmed = arm.checked; persist(); };
      return;
    }
    renderBattle();
  }
  function deckSalary() {
    return G.deckSalary(save.deck.playerIds.map(id => cardById[id]).filter(Boolean));
  }
  function startBattle(tier) {
    const check = G.validateDeck(save.deck.playerIds, save.deck.specialIds, cardById);
    if (!check.ok) {
      toast("Fix your deck first: " + check.errors[0]);
      goTab("deck");
      return;
    }
    battleTier = tier;
    battleRewardPaid = false;
    const rng = G.makeRng();
    const aiDeck = G.buildAutoDeck(snap.cards, rng, G.AI_TIERS[tier].salary);
    battle = G.newBattle(save.deck, aiDeck, cardById, rng);
    battle.rng = rng;
    battle.log.push({ text: "Match start vs " + G.AI_TIERS[tier].label +
      " AI. Opening round: no attacking, set your lines." });
    renderPlay();
  }
  function inPlayHtml(p, sideIdx, idx, isActive) {
    if (!p) return '<div class="card"><div class="name">No Active player</div></div>';
    const pct = Math.max(0, Math.round(100 * p.hp / p.maxHp));
    return '<div class="card rarity-' + esc(p.card.rarity) + '">' +
      '<span class="rating">' + p.card.rating + "</span>" +
      (p.card.headshot ? '<img class="headshot" alt="" src="' + esc(p.card.headshot) + '">' : "") +
      '<div class="name">' + esc(p.card.name) + "</div>" +
      '<div class="meta">' + esc(p.card.team) + " | " + esc(p.card.position) +
      " | " + esc(p.card.style) + "</div>" + statusBadge(p.card) +
      (p.shaken ? '<span class="badge sick">Shaken</span>' : "") +
      (p.multiplier ? '<span class="badge">' + esc(p.multiplier.name) + " attached</span>" : "") +
      '<div>HP <strong>' + Math.max(0, p.hp) + " / " + p.maxHp + "</strong></div>" +
      '<div class="hpbar' + (pct <= 35 ? " low" : "") + '"><div style="width:' + pct + '%"></div></div>' +
      '<div class="energy-pips" aria-label="Shift Energy">' +
      "●".repeat(p.energy) + '<span class="muted">' + (p.energy ? "" : "no Energy") + "</span></div>" +
      (sideIdx === 0 && battle.current === 0 && battle.winner === null
        ? '<button class="btn small secondary" data-attach="' + idx + '">Attach Energy</button>' +
          (!isActive ? '<button class="btn small secondary" data-retreat="' + (idx - 1) + '">Retreat to here</button>' : "")
        : "") +
      "</div>";
  }
  function renderBattle() {
    const el = $("#tab-play");
    const me = battle.sides[0], foe = battle.sides[1];
    const myTurn = battle.current === 0 && battle.winner === null;
    let html = '<div class="panel">';
    html += '<div class="score-line"><span>You ' + me.goals + " Goals</span>" +
      "<span>Round " + (battle.turn + 1) + "</span>" +
      "<span>" + foe.goals + " Goals " + G.AI_TIERS[battleTier].label + " AI</span></div>";
    if (battle.winner !== null) {
      const won = battle.winner === 0;
      html += "<h2>" + (won ? "You win" : "You lose") + "</h2>";
      if (!battleRewardPaid) {
        battleRewardPaid = true;
        let reward = won ? G.BALANCE.rewards[battleTier] : G.BALANCE.rewards.loss;
        let note = "";
        if (won && save.puckMultiplierArmed && save.collection["mult-puck"] > 0) {
          save.collection["mult-puck"]--;
          save.puckMultiplierArmed = false;
          reward = Math.round(reward * 1.5);
          note = " Puck Multiplier applied: 1.5x.";
        }
        save.pucks += reward;
        if (won) save.wins++; else save.losses++;
        persist();
        html += "<p>+" + reward + " Pucks." + note + " Spend them on packs.</p>";
      }
      html += '<button class="btn" id="battle-done">Back</button>' +
        '<button class="btn secondary" id="battle-packs">Open packs</button>';
    } else {
      html += '<p class="muted">' + (myTurn
        ? "Your turn. Bench players, attach 1 Energy, play a card, then attack or end turn."
        : "Opponent is playing...") + "</p>";
    }
    html += '<h3>Opponent Active</h3><div class="active-card">' +
      inPlayHtml(foe.active, 1, 0, true) + "</div>";
    html += '<h3>Opponent Bench</h3><div class="bench-row">' +
      foe.bench.map((p, i) => inPlayHtml(p, 1, i + 1, false)).join("") + "</div>";
    html += '<h3>Your Bench</h3><div class="bench-row">' +
      me.bench.map((p, i) => inPlayHtml(p, 0, i + 1, false)).join("") + "</div>";
    html += '<h3>Your Active</h3><div class="active-card">' +
      inPlayHtml(me.active, 0, 0, true) + "</div>";

    if (myTurn && me.active) {
      html += "<h3>Attacks</h3>" + me.active.card.attacks.map((a, i) =>
        '<button class="btn" data-attack="' + i + '"' +
        (me.active.energy < a.cost ? " disabled" : "") + ">" +
        esc(a.name) + " | " + a.cost + " Energy | " + a.damage + " dmg</button>").join("");
      html += '<button class="btn secondary" id="end-turn">End turn</button>';
    }
    if (battle.winner === null) {
      html += "<h3>Your hand (" + me.hand.length + ") | Deck " + me.deck.length + "</h3>";
      html += '<div class="hand-row">' + me.hand.map((c, i) => {
        if (c.kind === "energy")
          return '<div class="hand-card"><strong>Shift Energy</strong><br>' +
            '<span class="muted">Attach 1 per turn using Attach Energy on a player.</span></div>';
        if (c.kind === "player") {
          const card = cardById[c.id];
          return '<div class="hand-card"><strong>' + esc(card.name) + "</strong><br>" +
            esc(card.team) + " | " + esc(card.position) + " | " + card.rating + " OVR<br>" +
            (myTurn ? '<button class="btn small" data-bench="' + i + '">To Bench</button>' : "") + "</div>";
        }
        const card = G.SPECIAL_BY_ID[c.id];
        return '<div class="hand-card"><strong>' + esc(card.name) + "</strong><br>" +
          '<span class="muted">' + esc(card.text) + "</span><br>" +
          (myTurn ? '<button class="btn small" data-special="' + i + '">Play</button>' : "") + "</div>";
      }).join("") + "</div>";
    }
    html += '<h3>Battle log</h3><div class="log" id="battle-log">' +
      battle.log.slice(-60).map(l => "<div>" + esc(l.text) + "</div>").join("") + "</div>";
    html += "</div>";
    el.innerHTML = html;
    const log = $("#battle-log");
    if (log) log.scrollTop = log.scrollHeight;

    el.querySelectorAll("[data-attack]").forEach(b => b.onclick = () => {
      G.attack(battle, 0, Number(b.dataset.attack), battle.rng);
      afterPlayerAction();
    });
    el.querySelectorAll("[data-attach]").forEach(b => b.onclick = () => {
      if (!G.attachEnergy(battle, 0, Number(b.dataset.attach)))
        toast("No Energy in hand, or already attached this turn.");
      renderBattle();
    });
    el.querySelectorAll("[data-bench]").forEach(b => b.onclick = () => {
      if (!G.benchFromHand(battle, 0, Number(b.dataset.bench), cardById))
        toast("Bench is full (5).");
      renderBattle();
    });
    el.querySelectorAll("[data-retreat]").forEach(b => b.onclick = () => {
      if (!G.retreat(battle, 0, Number(b.dataset.retreat)))
        toast("Active player needs " + battle.sides[0].active.card.retreat + " Energy to retreat.");
      renderBattle();
    });
    el.querySelectorAll("[data-special]").forEach(b => b.onclick = () => {
      if (!G.playSpecial(battle, 0, Number(b.dataset.special), 0, cardById, battle.rng))
        toast("That card cannot be played right now.");
      renderBattle();
    });
    const end = $("#end-turn");
    if (end) end.onclick = () => { G.endTurn(battle, battle.rng); afterPlayerAction(); };
    const done = $("#battle-done");
    if (done) done.onclick = () => { battle = null; renderAll(); };
    const packs = $("#battle-packs");
    if (packs) packs.onclick = () => { battle = null; renderAll(); goTab("packs"); };
  }
  function afterPlayerAction() {
    renderBattle();
    if (battle.winner === null && battle.current === 1) {
      setTimeout(() => {
        G.aiTakeTurn(battle, 1, cardById, battle.rng, battleTier);
        if (battle.current === 1 && battle.winner === null)
          G.endTurn(battle, battle.rng);
        renderBattle();
      }, 650);
    }
  }

  /* ---------- Packs ---------- */
  async function sha256Hex(text) {
    if (crypto && crypto.subtle) {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }
  function renderPacks() {
    const el = $("#tab-packs");
    if (packReveal) { renderPackReveal(); return; }
    const odds = G.PACK_ODDS.map(([r, w]) => r + " " + w + "%").join(" | ");
    el.innerHTML =
      '<div class="panel"><h2>Open card packs</h2>' +
      "<p>Win matches to earn Pucks, then buy packs. Every pack is random: " +
      "players from all 32 NHL teams, emergency backup goalies, Play cards and " +
      "Multiplier cards that attach to players. No Energy cards in packs, and " +
      "Pucks cannot be bought with real money.</p>" +
      '<p class="muted">Slot odds: ' + esc(odds) + ". In 5 and 7 card packs the " +
      "last slot is guaranteed Rare or better. Pity: an All-Star or Legendary is " +
      "guaranteed within " + G.BALANCE.pityPacks + " packs (currently " +
      save.pity + " packs since your last one). Packs opened: " + save.packsOpened + ".</p>" +
      '<div class="pack-row">' +
      [3, 5, 7].map(size =>
        '<div class="pack"><div class="big">' + size + "</div>" +
        "<p>cards per pack</p><p><strong>" + G.BALANCE.packPrices[size] + " Pucks</strong></p>" +
        '<button class="btn" data-pack="' + size + '"' +
        (save.pucks < G.BALANCE.packPrices[size] ? " disabled" : "") +
        ">Open " + size + "-card pack</button></div>").join("") +
      "</div>" +
      (save.pucks < G.BALANCE.packPrices[3]
        ? '<p class="muted">Not enough Pucks for a pack. Win a match: even a loss pays ' +
          G.BALANCE.rewards.loss + " Pucks.</p>" : "") +
      "</div>";
    el.querySelectorAll("[data-pack]").forEach(b =>
      b.onclick = () => openPack(Number(b.dataset.pack)));
  }
  async function openPack(size) {
    const price = G.BALANCE.packPrices[size];
    if (save.pucks < price) { toast("Not enough Pucks."); return; }
    save.pucks -= price;
    // Advanced RNG: one crypto-secure seed drives the whole pack.
    // Its hash is committed before the reveal and the seed is shown
    // after, so the rolls can be reproduced and checked.
    const seedBytes = new Uint32Array(1);
    crypto.getRandomValues(seedBytes);
    const seed = seedBytes[0] >>> 0;
    const commitment = await sha256Hex("puckclash-pack-" + seed + "-" + size);
    const rng = G.makeRng(new G.SeededRNG(seed));
    const result = G.rollPack(snap.cards, size, rng, save.pity);
    save.pity = result.nextPity;
    save.packsOpened++;
    const isNew = result.cards.map(r => !save.collection[r.card.id]);
    for (const r of result.cards)
      save.collection[r.card.id] = (save.collection[r.card.id] || 0) + 1;
    packReveal = { size: size, seed: seed, commitment: commitment,
                   cards: result.cards, isNew: isNew,
                   revealed: result.cards.map(() => false) };
    persist();
    renderPacks();
  }
  function renderPackReveal() {
    const el = $("#tab-packs");
    const allRevealed = packReveal.revealed.every(Boolean);
    el.innerHTML =
      '<div class="panel"><h2>Your ' + packReveal.size + "-card pack</h2>" +
      '<p class="muted">Tap each card to reveal what you got. Roll commitment: ' +
      esc(packReveal.commitment.slice(0, 16)) + "...</p>" +
      '<div class="reveal-row">' +
      packReveal.cards.map((r, i) =>
        '<div class="flip' + (packReveal.revealed[i] ? " revealed" : "") +
        '" data-flip="' + i + '" role="button" aria-label="Reveal card ' + (i + 1) + '">' +
        '<div class="flip-inner">' +
        '<div class="flip-face flip-back">PUCK<br>CLASH<br><span class="muted">tap to reveal</span></div>' +
        '<div class="flip-face flip-front">' +
        cardHtml(r.card, { isNew: packReveal.isNew[i] }) + "</div>" +
        "</div></div>").join("") +
      "</div>" +
      (allRevealed
        ? '<p class="muted">Pack seed: ' + packReveal.seed +
          ". Re-rolling this seed reproduces these exact cards.</p>" +
          '<button class="btn" id="pack-again">Open another pack</button>' +
          '<button class="btn secondary" id="pack-collection">See collection</button>'
        : '<button class="btn" id="reveal-all">Reveal all</button>') +
      "</div>";
    el.querySelectorAll("[data-flip]").forEach(f => f.onclick = () => {
      packReveal.revealed[Number(f.dataset.flip)] = true;
      renderPackReveal();
    });
    const all = $("#reveal-all");
    if (all) all.onclick = () => {
      packReveal.revealed = packReveal.revealed.map(() => true);
      renderPackReveal();
    };
    const again = $("#pack-again");
    if (again) again.onclick = () => { packReveal = null; renderPacks(); };
    const coll = $("#pack-collection");
    if (coll) coll.onclick = () => { packReveal = null; renderAll(); goTab("collection"); };
  }

  /* ---------- Collection ---------- */
  let collectionFilter = { q: "", team: "", rarity: "", ownedOnly: true };
  function renderCollection() {
    const el = $("#tab-collection");
    const ownedCount = Object.keys(save.collection).length;
    let list = snap.cards.slice();
    if (collectionFilter.ownedOnly) list = list.filter(c => save.collection[c.id]);
    if (collectionFilter.team) list = list.filter(c => c.team === collectionFilter.team);
    if (collectionFilter.rarity) list = list.filter(c => c.rarity === collectionFilter.rarity);
    if (collectionFilter.q) {
      const q = collectionFilter.q.toLowerCase();
      list = list.filter(c => c.name.toLowerCase().includes(q));
    }
    const specials = G.SPECIAL_CARDS.filter(c => save.collection[c.id]);
    el.innerHTML =
      '<div class="panel"><h2>Collection</h2>' +
      "<p>You own <strong>" + ownedCount + "</strong> different cards of " +
      (snap.cards.length + G.SPECIAL_CARDS.length) + " in the game, including " +
      snap.counts.ebugs + " emergency backup goalies. Tap a card for detail. " +
      "Duplicates can be sold back for Pucks.</p>" +
      '<input id="coll-q" type="search" placeholder="Search player" value="' + esc(collectionFilter.q) + '">' +
      '<select id="coll-team"><option value="">All 32 teams</option>' +
      snap.teams.map(t => '<option value="' + t.abbrev + '"' +
        (collectionFilter.team === t.abbrev ? " selected" : "") + ">" +
        esc(t.name) + "</option>").join("") + "</select>" +
      '<select id="coll-rarity"><option value="">All rarities</option>' +
      ["Common", "Uncommon", "Rare", "All-Star", "Legendary", "EBUG"].map(r =>
        '<option' + (collectionFilter.rarity === r ? " selected" : "") + ">" + r + "</option>").join("") +
      "</select>" +
      '<label><input type="checkbox" id="coll-owned" ' +
      (collectionFilter.ownedOnly ? "checked" : "") + "> Owned only</label>" +
      "</div>" +
      (specials.length
        ? '<div class="panel"><h3>Play and Multiplier cards</h3><div class="grid">' +
          specials.map(c => cardHtml(c, { footer: '<span class="badge">Owned x' +
            save.collection[c.id] + "</span>" })).join("") + "</div></div>"
        : "") +
      '<div class="panel"><div class="grid">' +
      list.slice(0, 240).map(c => cardHtml(c)).join("") +
      "</div>" + (list.length > 240
        ? '<p class="muted">Showing first 240 of ' + list.length + ". Narrow the filter to see more.</p>"
        : "") + "</div>";
    $("#coll-q").oninput = e => { collectionFilter.q = e.target.value; renderCollection(); restoreFocus("#coll-q"); };
    $("#coll-team").onchange = e => { collectionFilter.team = e.target.value; renderCollection(); };
    $("#coll-rarity").onchange = e => { collectionFilter.rarity = e.target.value; renderCollection(); };
    $("#coll-owned").onchange = e => { collectionFilter.ownedOnly = e.target.checked; renderCollection(); };
  }
  function restoreFocus(sel) {
    const el = $(sel);
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }

  /* ---------- Deck builder ---------- */
  function renderDeck() {
    const el = $("#tab-deck");
    const check = G.validateDeck(save.deck.playerIds, save.deck.specialIds, cardById);
    const pct = Math.min(100, Math.round(100 * check.salary / G.BALANCE.deckSalaryCap));
    const owned = snap.cards.filter(c => save.collection[c.id])
      .sort((a, b) => b.rating - a.rating);
    el.innerHTML =
      '<div class="panel"><h2>Deck builder</h2>' +
      "<p>A legal deck is " + G.BALANCE.deckPlayers + " players (max " +
      G.BALANCE.maxGoalies + " goalies, one copy of each player), " +
      G.BALANCE.deckEnergy + " Shift Energy and up to " + G.BALANCE.deckPlays +
      " Play or Multiplier cards, under a Cap Hit of " + G.BALANCE.deckSalaryCap +
      " Pucks. The cap is what keeps star-stacked decks balanced.</p>" +
      "<p><strong>Cap Hit " + check.salary + " / " + G.BALANCE.deckSalaryCap +
      " Pucks</strong> | " + save.deck.playerIds.length + " players | " +
      save.deck.specialIds.length + " special cards</p>" +
      '<div class="capbar' + (check.salary > G.BALANCE.deckSalaryCap ? " over" : "") +
      '"><div style="width:' + pct + '%"></div></div>' +
      (check.ok ? '<p><span class="badge healthy">Deck is legal</span></p>'
                : "<p>" + check.errors.map(e => '<span class="badge injured">' + esc(e) + "</span>").join(" ") + "</p>") +
      '<button class="btn" id="deck-auto">Auto-build best deck from my collection</button>' +
      "</div>" +
      '<div class="panel"><h3>Players you own</h3><div class="grid">' +
      owned.map(c => {
        const inDeck = save.deck.playerIds.includes(c.id);
        return cardHtml(c, { footer: '<button class="btn small ' +
          (inDeck ? "danger" : "") + '" data-deck-player="' + esc(c.id) + '">' +
          (inDeck ? "Remove from deck" : "Add to deck") + "</button>" });
      }).join("") + "</div></div>" +
      '<div class="panel"><h3>Play and Multiplier cards you own</h3><div class="grid">' +
      G.SPECIAL_CARDS.filter(c => save.collection[c.id]).map(c => {
        const count = save.deck.specialIds.filter(id => id === c.id).length;
        return cardHtml(c, { footer: '<span class="badge">In deck x' + count + "</span> " +
          '<button class="btn small" data-deck-special="' + c.id + '">Add</button>' +
          '<button class="btn small secondary" data-deck-special-remove="' + c.id + '">Remove</button>' });
      }).join("") + "</div></div>";
    $("#deck-auto").onclick = () => {
      const ownedCards = snap.cards.filter(c => save.collection[c.id]);
      const built = G.buildAutoDeck(ownedCards, G.makeRng(), 2400);
      // Only use special cards the player actually owns.
      built.specialIds = built.specialIds.filter(id => save.collection[id]);
      save.deck = built;
      persist(); renderDeck();
      toast("Deck auto-built. Cap Hit " + built.salary + " Pucks.");
    };
    el.querySelectorAll("[data-deck-player]").forEach(b => b.onclick = () => {
      const id = b.dataset.deckPlayer;
      const i = save.deck.playerIds.indexOf(id);
      if (i >= 0) save.deck.playerIds.splice(i, 1);
      else save.deck.playerIds.push(id);
      persist(); renderDeck();
    });
    el.querySelectorAll("[data-deck-special]").forEach(b => b.onclick = () => {
      save.deck.specialIds.push(b.dataset.deckSpecial);
      persist(); renderDeck();
    });
    el.querySelectorAll("[data-deck-special-remove]").forEach(b => b.onclick = () => {
      const i = save.deck.specialIds.indexOf(b.dataset.deckSpecialRemove);
      if (i >= 0) save.deck.specialIds.splice(i, 1);
      persist(); renderDeck();
    });
  }

  /* ---------- Fantasy hockey league ---------- */
  const AI_MANAGERS = ["Rink Rats", "Puck Dynasty", "Hat Trick Heroes",
    "Blue Line Bandits", "Goalie Graveyard", "Five Hole Club", "Zamboni Drivers"];
  function fantasyRosterCards() {
    return (save.fantasy.roster || []).map(id => cardById[id]).filter(Boolean);
  }
  function newFantasyLeague() {
    const rng = G.makeRng();
    const managers = AI_MANAGERS.map((name, i) => ({
      name: name, points: 0, roster: draftFantasyRoster(rng, 1150 + i * 55),
    }));
    save.fantasy = { roster: [], managers: managers, round: 1,
                     myPoints: 0, tradesUsed: 0, multiplierId: null };
    persist();
  }
  function draftFantasyRoster(rng, target) {
    const pick = (pool, ideal) => {
      const near = pool.filter(c => c.value <= ideal * 1.8 && c.value >= ideal * 0.3 &&
        c.status.state === "healthy");
      const source = (near.length ? near : pool).slice().sort((a, b) => b.rating - a.rating);
      return rng.pick(source.slice(0, Math.min(8, source.length)));
    };
    const forwards = snap.cards.filter(c => ["C", "L", "R"].includes(c.position));
    const defense = snap.cards.filter(c => c.position === "D");
    const goalies = snap.cards.filter(c => c.position === "G" && !c.isEbug);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(pick(forwards, target / 6).id);
    for (let i = 0; i < 2; i++) ids.push(pick(defense, target / 6).id);
    ids.push(pick(goalies, target / 6).id);
    return Array.from(new Set(ids));
  }
  let fantasySearch = "";
  function renderFantasy() {
    const el = $("#tab-fantasy");
    if (!save.fantasy) {
      el.innerHTML = '<div class="panel"><h2>Fantasy hockey league</h2>' +
        "<p>Like a fantasy hockey league: draft 3 forwards, 2 defensemen and 1 goalie " +
        "under a " + G.BALANCE.fantasyCap + " Puck salary cap, then score points from " +
        "real NHL stats. Goals, assists, shots and plus/minus for skaters; wins, saves, " +
        "goals against and shutouts for goalies. Injured players score 0, sick and " +
        "day-to-day players may be scratched, and trades update automatically when a " +
        "player changes NHL teams. You play in a league table against 7 AI managers.</p>" +
        '<button class="btn" id="fantasy-start">Start my fantasy league</button></div>';
      $("#fantasy-start").onclick = () => { newFantasyLeague(); renderFantasy(); };
      return;
    }
    const f = save.fantasy;
    const roster = fantasyRosterCards();
    const check = G.validateFantasy(f.roster, cardById);
    const table = [{ name: "You", points: f.myPoints }]
      .concat(f.managers.map(m => ({ name: m.name, points: m.points })))
      .sort((a, b) => b.points - a.points);
    let candidates = snap.cards.filter(c => !c.isEbug);
    if (fantasySearch) {
      const q = fantasySearch.toLowerCase();
      candidates = candidates.filter(c => c.name.toLowerCase().includes(q) ||
        c.team.toLowerCase() === q);
    }
    candidates = candidates.slice(0, 60);
    el.innerHTML =
      '<div class="panel"><h2>Fantasy league | Round ' + f.round + "</h2>" +
      "<p>Salary <strong>" + check.salary + " / " + G.BALANCE.fantasyCap +
      " Pucks</strong> | Trades used this round: " + f.tradesUsed +
      " (first trade free, then " + G.BALANCE.fantasyTradeCost +
      " Pucks, injured swaps always free)</p>" +
      (check.ok ? '<span class="badge healthy">Roster is legal</span>'
                : check.errors.map(e => '<span class="badge injured">' + esc(e) + "</span>").join(" ")) +
      "<h3>Your roster</h3>" +
      (roster.length ? '<div class="grid">' + roster.map(c =>
        cardHtml(c, { footer:
          '<div class="meta">Fantasy form: ' +
          G.fantasyPoints(c).toFixed(1) + " pts this season</div>" +
          '<button class="btn small danger" data-fantasy-drop="' + esc(c.id) + '">Drop</button>' +
          (save.collection["mult-fantasy"] && f.multiplierId !== c.id
            ? '<button class="btn small" data-fantasy-mult="' + esc(c.id) +
              '">Attach Fantasy Multiplier x1.25</button>' : "") +
          (f.multiplierId === c.id
            ? '<span class="badge">Fantasy Multiplier attached</span>' : ""),
        })).join("") + "</div>"
        : '<p class="muted">No players yet. Add 3 forwards, 2 defensemen and 1 goalie below.</p>') +
      '<button class="btn" id="fantasy-sim" ' + (check.ok ? "" : "disabled") +
      ">Play round " + f.round + " (3 NHL games each)</button>" +
      '<button class="btn secondary" id="fantasy-auto">Auto-draft under cap</button>' +
      '<div id="fantasy-results"></div></div>' +
      '<div class="panel"><h3>League table</h3><table><tr><th>#</th><th>Manager</th><th>Points</th></tr>' +
      table.map((row, i) => "<tr><td>" + (i + 1) + "</td><td>" +
        (row.name === "You" ? "<strong>You</strong>" : esc(row.name)) +
        "</td><td>" + row.points.toFixed(1) + "</td></tr>").join("") +
      "</table></div>" +
      '<div class="panel"><h3>Add players</h3>' +
      '<input id="fantasy-q" type="search" placeholder="Search name or team code" value="' +
      esc(fantasySearch) + '">' +
      '<div class="grid">' + candidates.map(c =>
        cardHtml(c, { footer: f.roster.includes(c.id)
          ? '<span class="badge healthy">On your roster</span>'
          : '<button class="btn small" data-fantasy-add="' + esc(c.id) + '">Add</button>' })
      ).join("") + "</div></div>";
    $("#fantasy-q").oninput = e => {
      fantasySearch = e.target.value; renderFantasy(); restoreFocus("#fantasy-q");
    };
    el.querySelectorAll("[data-fantasy-add]").forEach(b => b.onclick = () => {
      const id = b.dataset.fantasyAdd;
      if (f.roster.length >= 6) { toast("Roster is full. Drop a player first."); return; }
      const cost = fantasyTradeCost(null);
      if (cost > save.pucks) { toast("Trade costs " + cost + " Pucks."); return; }
      save.pucks -= cost;
      f.tradesUsed++;
      f.roster.push(id);
      persist(); renderFantasy();
    });
    el.querySelectorAll("[data-fantasy-drop]").forEach(b => b.onclick = () => {
      const id = b.dataset.fantasyDrop;
      f.roster = f.roster.filter(x => x !== id);
      if (f.multiplierId === id) f.multiplierId = null;
      persist(); renderFantasy();
    });
    el.querySelectorAll("[data-fantasy-mult]").forEach(b => b.onclick = () => {
      f.multiplierId = b.dataset.fantasyMult;
      persist(); renderFantasy();
      toast("Fantasy Multiplier attached for this round.");
    });
    $("#fantasy-auto").onclick = () => {
      f.roster = draftFantasyRoster(G.makeRng(), G.BALANCE.fantasyCap - 60);
      persist(); renderFantasy();
    };
    $("#fantasy-sim").onclick = () => simulateRound();
  }
  function fantasyTradeCost(droppedCard) {
    if (droppedCard && droppedCard.status.state === "injured") return 0;
    if (save.fantasy.round === 1 && save.fantasy.roster.length < 6) return 0;
    return save.fantasy.tradesUsed === 0 ? 0 : G.BALANCE.fantasyTradeCost;
  }
  function simulateRound() {
    const f = save.fantasy;
    const rng = G.makeRng();
    const lines = [];
    let myTotal = 0;
    for (const card of fantasyRosterCards()) {
      const r = G.simulateFantasyRound(card, rng, 3);
      let pts = r.points;
      let note = "";
      if (f.multiplierId === card.id && save.collection["mult-fantasy"] > 0) {
        save.collection["mult-fantasy"]--;
        pts = Math.round(pts * 1.25 * 10) / 10;
        note = " | Fantasy Multiplier x1.25 applied";
        f.multiplierId = null;
      }
      myTotal += pts;
      lines.push(card.name + ": " + pts.toFixed(1) + " pts (" + r.line + ")" + note);
    }
    f.myPoints = Math.round((f.myPoints + myTotal) * 10) / 10;
    const results = [{ name: "You", pts: myTotal }];
    for (const m of f.managers) {
      let total = 0;
      for (const id of m.roster) {
        const card = cardById[id];
        if (card) total += G.simulateFantasyRound(card, rng, 3).points;
      }
      m.points = Math.round((m.points + total) * 10) / 10;
      results.push({ name: m.name, pts: total });
    }
    results.sort((a, b) => b.pts - a.pts);
    const place = results.findIndex(r => r.name === "You") + 1;
    const reward = place === 1 ? 200 : place <= 3 ? 125 : place <= 6 ? 75 : 35;
    save.pucks += reward;
    const finishedRound = f.round;
    f.round++;
    f.tradesUsed = 0;
    persist();
    renderFantasy();
    $("#fantasy-results").innerHTML =
      "<h3>Round " + finishedRound + " results</h3>" +
      lines.map(l => "<div>" + esc(l) + "</div>").join("") +
      "<p><strong>You scored " + myTotal.toFixed(1) + " pts, finished " +
      place + " of 8, and won " + reward + " Pucks.</strong></p>" +
      '<p class="muted">Round scores are drawn from each player\'s real per-game ' +
      "NHL rates. As real games are played and the server syncs, those rates, " +
      "teams, injuries and sickness update automatically.</p>";
    toast("Fantasy round done: +" + reward + " Pucks");
  }

  /* ---------- Live NHL ---------- */
  function renderLive() {
    const el = $("#tab-live");
    const hurt = snap.cards.filter(c => c.status.state !== "healthy")
      .sort((a, b) => b.rating - a.rating);
    el.innerHTML =
      '<div class="panel"><h2>Live NHL data</h2>' +
      "<p>Auto-updated from the NHL API: player stats, rosters for all 32 teams, " +
      "trades, injury and sickness status. Last sync " +
      esc(new Date(snap.generatedAt).toLocaleString()) + " from " + esc(snap.source) + ".</p>" +
      '<button class="btn" id="live-refresh">Refresh now</button>' +
      "<p>" + snap.counts.cards + " cards | " + snap.counts.injured + " injured | " +
      snap.counts.sick + " sick | " + snap.counts.dayToDay + " day-to-day | " +
      snap.counts.ebugs + " emergency backup goalies</p></div>" +
      '<div class="panel"><h3>Standings</h3><table>' +
      "<tr><th>Team</th><th>Division</th><th>W</th><th>L</th><th>OTL</th><th>PTS</th></tr>" +
      snap.teams.slice().sort((a, b) => b.points - a.points).map(t =>
        "<tr><td>" + esc(t.name) + "</td><td>" + esc(t.division) + "</td><td>" +
        t.wins + "</td><td>" + t.losses + "</td><td>" + t.otLosses +
        "</td><td><strong>" + t.points + "</strong></td></tr>").join("") +
      "</table></div>" +
      '<div class="panel"><h3>Injury and sickness report</h3>' +
      (hurt.length ? "<table><tr><th>Player</th><th>Team</th><th>Status</th><th>Detail</th><th>Return</th></tr>" +
        hurt.slice(0, 80).map(c => "<tr><td>" + esc(c.name) + "</td><td>" + esc(c.team) +
          "</td><td>" + statusBadge(c) + "</td><td>" + esc(c.status.detail || "") +
          "</td><td>" + esc(c.status.returnDate || "") + "</td></tr>").join("") + "</table>"
        : "<p>No reported injuries.</p>") + "</div>" +
      '<div class="panel"><h3>Transactions, trades and moves</h3>' +
      (snap.transactions && snap.transactions.length
        ? snap.transactions.slice(0, 40).map(t =>
            "<div><span class=\"badge\">" + esc(t.kind) + "</span> <strong>" +
            esc(t.team) + "</strong> " + esc(t.description) +
            ' <span class="muted">' + esc((t.date || "").slice(0, 10)) + "</span></div>").join("")
        : "<p>No transactions in the latest sync.</p>") + "</div>";
    $("#live-refresh").onclick = async () => {
      toast("Refreshing live NHL data...");
      await loadData();
      toast("Live data updated.");
    };
  }

  /* ---------- Help ---------- */
  function renderHelp() {
    $("#tab-help").innerHTML =
      '<div class="panel"><h2>How to play</h2>' +
      "<h3>The loop</h3><p>Win matches to earn <strong>Pucks</strong>. Spend Pucks on " +
      "random <strong>3, 5 and 7 card packs</strong>. Open packs to see what you got, " +
      "build a stronger deck under the salary cap, and win harder matches for more Pucks.</p>" +
      "<h3>Matches</h3><p>40-card deck: 16 players, 14 Shift Energy, 10 Play or " +
      "Multiplier cards. Start with 7 cards, 1 Active player and up to 5 on the Bench. " +
      "Each turn: bench players, attach 1 Energy, play 1 Play card, then attack. " +
      "Knock Out opposing players to score Goals. First to <strong>4 Goals</strong> wins; " +
      "a Legendary star is worth 2 Goals. No attacking in the opening round. " +
      "Weakness and resistance are a flat +20 and -20 damage. Goalies take 20 less " +
      "damage while fresh, but get Fatigued after 3 straight turns Active. " +
      "After 24 rounds, most Goals wins, then most damage dealt.</p>" +
      "<h3>Random chance and NHL stat rolls</h3><p>Pack rolls, shuffles and coin flips " +
      "use a crypto-secure random generator with unbiased integer rolls. Pack openings " +
      "commit a hash of the roll seed before the reveal and show the seed after, so " +
      "rolls can be checked. In battle, real NHL stats set the odds: crit chance comes " +
      "from shooting percentage, goalie save chance from save percentage, and faceoff " +
      "draws from faceoff percentage. Every Stat Roll is shown in the battle log.</p>" +
      "<h3>Multiplier cards</h3><p>Multiplier cards attach to a player: Double Shift " +
      "(1.5x next attack), Hat Trick Multiplier (2x next attack on a 50% Stat Roll), " +
      "Save Multiplier (halve next damage taken), Fantasy Multiplier (1.25x fantasy " +
      "points for a round) and Puck Multiplier (1.5x Pucks if you win). One Multiplier " +
      "per player, and they never stack.</p>" +
      "<h3>Live NHL updates</h3><p>Cards are built from live NHL data for every player " +
      "on all 32 teams, plus all 33 emergency backup goalies wearing No. 00. Stats, " +
      "team after a trade, injury and sickness status auto-update on every server sync. " +
      "Injured players stay playable with -10 HP and score 0 in fantasy. Sick and " +
      "day-to-day players take a first-attack penalty and may be scratched in fantasy.</p>" +
      "<h3>Fantasy hockey league</h3><p>Draft 3 forwards, 2 defensemen and 1 goalie " +
      "under the salary cap and play rounds against 7 AI managers. Scoring: goal 4, " +
      "assist 2.5, shot 0.5, plus/minus 0.5; goalie win 4, save 0.2, goal against -1.5, " +
      "shutout +4. First trade each round is free, injured swaps are always free.</p>" +
      "<h3>Balance</h3><p>Card power is capped by Energy cost, deck Cap Hit is capped, " +
      "and AI opponents use the same rules and cap with no rigged draws. Difficulty " +
      "comes from deck quality and decisions only.</p></div>";
  }

  loadData().catch(err => {
    $("#sync-line").textContent = "Could not load NHL data: " + err.message;
  });
})();
