/* Puck Clash web app. Copyright (c) 2026 c12n Apps. MIT licensed. */
(function () {
  "use strict";
  const G = window.PuckClash;
  const $ = sel => document.querySelector(sel);

  /* Dark and light mode toggle, saved on the device. */
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("puckclash-theme", theme); } catch (e) {}
    const btn = $("theme-toggle");
    if (btn) btn.textContent = theme === "light" ? "Dark mode" : "Light mode";
  }
  (function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem("puckclash-theme"); } catch (e) {}
    if (!saved && window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: light)").matches) {
      saved = "light";
    }
    applyTheme(saved === "light" ? "light" : "dark");
    const btn = $("theme-toggle");
    if (btn) btn.addEventListener("click", function () {
      const now = document.documentElement.getAttribute("data-theme");
      applyTheme(now === "light" ? "dark" : "light");
    });
  })();

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let snap = null;          // live NHL snapshot
  let cardById = {};
  let battle = null;
  let selectedAttackerSlot = "F0";
  let selectedTargetSlot = "G";
  let battleTier = "rookie";
  let battleRewardPaid = false;
  let packReveal = null;

  const API_BASES = [
    "", // same origin, when self-hosted
    "https://puckclash.07051969.xyz",
  ];
  let apiBase = "https://puckclash.07051969.xyz";
  let auth = null;
  try { auth = JSON.parse(localStorage.getItem("puckclash-auth") || "null"); }
  catch (e) { auth = null; }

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
  let saveUploadTimer = null;
  function persist() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) {}
    $("#pucks").textContent = save ? save.pucks : 0;
    if (auth && save) {
      clearTimeout(saveUploadTimer);
      saveUploadTimer = setTimeout(uploadSave, 1200);
    }
  }
  async function uploadSave() {
    if (!auth || !save) return;
    try {
      await fetch(apiBase + "/api/save", {
        method: "POST",
        headers: { "Content-Type": "application/json",
                   "X-Auth-Token": auth.token },
        body: JSON.stringify({ save: save }),
      });
    } catch (e) { /* offline: the local save is kept and retried later */ }
  }
  const PASSWORD_POLICY = "Password must be at least 8 characters and " +
    "include at least 1 uppercase letter, 1 lowercase letter, " +
    "1 number and 1 special character.";
  function passwordPolicyError(password) {
    if (!password || password.length < 8) return PASSWORD_POLICY;
    if (!/[A-Z]/.test(password)) return PASSWORD_POLICY;
    if (!/[a-z]/.test(password)) return PASSWORD_POLICY;
    if (!/[0-9]/.test(password)) return PASSWORD_POLICY;
    if (!/[^A-Za-z0-9]/.test(password)) return PASSWORD_POLICY;
    return null;
  }
  async function authRequest(path, payload) {
    const res = await fetch(apiBase + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Account request failed.");
    return data;
  }
  function setAuth(data) {
    auth = data ? { username: data.username, email: data.email || null, token: data.token } : null;
    try {
      if (auth) localStorage.setItem("puckclash-auth", JSON.stringify(auth));
      else localStorage.removeItem("puckclash-auth");
    } catch (e) {}
    renderAccount();
  }
  function showRecoveryCode(code) {
    toast("Save your recovery code: " + code);
    const el = $("#account");
    if (el) {
      el.innerHTML = '<div class="panel"><h3>Your recovery code</h3>' +
        "<p><strong>" + esc(code) + "</strong></p>" +
        "<p>Write this down somewhere safe. If you forget your " +
        "password, you recover your account with your username, " +
        "email and this code. It is shown only once.</p>" +
        '<button class="btn small" id="auth-code-done">I saved it</button></div>';
      $("#auth-code-done").onclick = () => renderAccount();
    }
  }
  async function handleAuthData(data, created) {
    setAuth(data);
    if (data.save) {
      save = data.save;
      persist();
      toast("Welcome back, " + data.username + ". Your saved game loaded.");
    } else {
      uploadSave();
      toast(created ? "Account created. Your game now saves to your account."
                    : "Signed in.");
    }
    renderAll();
    if (data.recoveryCode) showRecoveryCode(data.recoveryCode);
  }
  async function registerOrLogin(register) {
    const username = $("#auth-username").value.trim();
    const password = $("#auth-password").value;
    try {
      if (register) {
        const email = $("#auth-email").value.trim();
        const confirm = $("#auth-password2").value;
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
          throw new Error("Enter a valid email address.");
        const policy = passwordPolicyError(password);
        if (policy) throw new Error(policy);
        if (password !== confirm)
          throw new Error("Passwords do not match. Re-enter your password.");
        const data = await authRequest("/api/auth/register", {
          username: username, email: email, password: password,
          passwordConfirm: confirm });
        await handleAuthData(data, true);
      } else {
        const data = await authRequest("/api/auth/login", {
          username: username, password: password });
        await handleAuthData(data, false);
      }
    } catch (err) { toast(err.message); }
  }
  async function recoverAccount() {
    const username = $("#auth-username").value.trim();
    const email = $("#auth-email").value.trim();
    const code = $("#auth-recovery-code").value.trim();
    const password = $("#auth-password").value;
    const confirm = $("#auth-password2").value;
    try {
      const policy = passwordPolicyError(password);
      if (policy) throw new Error(policy);
      if (password !== confirm)
        throw new Error("Passwords do not match. Re-enter your password.");
      const data = await authRequest("/api/auth/recover", {
        username: username, email: email, recoveryCode: code,
        password: password, passwordConfirm: confirm });
      toast("Password reset. You are signed in.");
      await handleAuthData(data, false);
    } catch (err) { toast(err.message); }
  }

  /* Play as guest: hides sign-in/sign-up and remembers the choice
     across refresh, app restart and cache clears. The flag is kept
     in three places (localStorage, a one-year cookie, IndexedDB)
     because clearing the cache can wipe any one of them. Only
     clearing all site data brings the sign-in form back. */
  let guestMode = false;
  function guestFlagFromCookie() {
    return /(?:^|; )puckclash-guest=1(?:;|$)/.test(document.cookie || "");
  }
  function setGuestMode(on) {
    guestMode = on;
    try {
      if (on) localStorage.setItem("puckclash-guest", "1");
      else localStorage.removeItem("puckclash-guest");
    } catch (e) {}
    try {
      document.cookie = on
        ? "puckclash-guest=1; max-age=31536000; path=/; SameSite=Lax"
        : "puckclash-guest=; max-age=0; path=/; SameSite=Lax";
    } catch (e) {}
    try {
      const req = indexedDB.open("puckclash", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("prefs");
      req.onsuccess = () => {
        const tx = req.result.transaction("prefs", "readwrite");
        if (on) tx.objectStore("prefs").put("1", "guest");
        else tx.objectStore("prefs").delete("guest");
      };
    } catch (e) {}
  }
  function initGuestMode() {
    let stored = false;
    try { stored = localStorage.getItem("puckclash-guest") === "1"; } catch (e) {}
    guestMode = stored || guestFlagFromCookie();
    if (guestMode && !stored) setGuestMode(true);
    try {
      const req = indexedDB.open("puckclash", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("prefs");
      req.onsuccess = () => {
        const get = req.result.transaction("prefs").objectStore("prefs").get("guest");
        get.onsuccess = () => {
          if (get.result === "1" && !guestMode) {
            setGuestMode(true);
            renderAccount();
          }
        };
      };
    } catch (e) {}
  }
  let authMode = "login";
  function renderAccount() {
    const el = $("#account");
    if (!el) return;
    if (auth) {
      el.innerHTML = '<span class="badge">Signed in as ' + esc(auth.username) +
        '</span> <button class="btn small secondary" id="auth-logout">Sign out</button>' +
        (auth.email ? ""
          : '<div><input id="auth-email" type="email" placeholder="Email for account recovery" autocomplete="email">' +
            '<button class="btn small" id="auth-add-email">Add email</button>' +
            '<span class="muted">Add an email so you can recover your account if you forget your password.</span></div>');
      $("#auth-logout").onclick = async () => {
        try {
          await fetch(apiBase + "/api/auth/logout", {
            method: "POST",
            headers: { "X-Auth-Token": auth.token },
          });
        } catch (e) {}
        setAuth(null);
        toast("Signed out. You are playing as a guest on this device.");
      };
      const addEmail = $("#auth-add-email");
      if (addEmail) addEmail.onclick = async () => {
        try {
          const res = await fetch(apiBase + "/api/auth/email", {
            method: "POST",
            headers: { "Content-Type": "application/json",
                       "X-Auth-Token": auth.token },
            body: JSON.stringify({ email: $("#auth-email").value.trim() }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "Could not add email.");
          auth.email = data.email;
          try { localStorage.setItem("puckclash-auth", JSON.stringify(auth)); } catch (e) {}
          toast("Email added for account recovery.");
          if (data.recoveryCode) showRecoveryCode(data.recoveryCode);
          else renderAccount();
        } catch (err) { toast(err.message); }
      };
      return;
    }
    if (guestMode) {
      el.innerHTML = '<span class="badge">Playing as guest</span> ' +
        '<button class="btn small secondary" id="auth-show-form">Sign in or create account</button>';
      $("#auth-show-form").onclick = () => { setGuestMode(false); renderAccount(); };
      return;
    }
    const fields =
      '<input id="auth-username" placeholder="Username" autocomplete="username">' +
      (authMode === "login" ? ""
        : '<input id="auth-email" type="email" placeholder="Email" autocomplete="email">') +
      (authMode === "recover"
        ? '<input id="auth-recovery-code" placeholder="Recovery code" autocomplete="off">'
        : "") +
      '<input id="auth-password" type="password" placeholder="' +
        (authMode === "recover" ? "New password" : "Password") +
        '" autocomplete="' + (authMode === "login" ? "current-password" : "new-password") + '">' +
      (authMode === "login" ? ""
        : '<input id="auth-password2" type="password" placeholder="Re-enter password" autocomplete="new-password">' +
          '<span class="muted">' + PASSWORD_POLICY + "</span>");
    const actions =
      authMode === "login"
        ? '<button class="btn small" id="auth-login">Sign in</button>' +
          '<button class="btn small secondary" id="auth-show-register">Create account</button>' +
          '<button class="btn small secondary" id="auth-show-recover">Forgot password</button>' +
          '<button class="btn small" id="auth-guest">Play as guest</button>' +
          '<button class="btn small secondary" id="auth-google">Sign in with Google</button>'
        : authMode === "register"
          ? '<button class="btn small" id="auth-register">Create account</button>' +
            '<button class="btn small secondary" id="auth-show-login">Sign in</button>'
          : '<button class="btn small" id="auth-recover">Reset password</button>' +
            '<button class="btn small secondary" id="auth-show-login">Sign in</button>' +
            '<span class="muted">Enter your username, email and the recovery code you saved at sign-up.</span>';
    el.innerHTML = fields + actions +
      '<span class="muted">Accounts save your collection on every device. ' +
      "Guest play works without one.</span>";
    const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
    on("#auth-login", () => registerOrLogin(false));
    on("#auth-register", () => registerOrLogin(true));
    on("#auth-recover", () => recoverAccount());
    on("#auth-show-register", () => { authMode = "register"; renderAccount(); });
    on("#auth-show-recover", () => { authMode = "recover"; renderAccount(); });
    on("#auth-show-login", () => { authMode = "login"; renderAccount(); });
    on("#auth-google", () => {
      window.location.href = apiBase + "/api/auth/google/start";
    });
    on("#auth-guest", () => {
      setGuestMode(true);
      renderAccount();
      toast("Playing as guest. Your game saves on this device.");
    });
  }

  function handleGoogleReturn() {
    const hash = window.location.hash || "";
    try {
      if (hash.startsWith("#google-auth=")) {
        const data = JSON.parse(decodeURIComponent(hash.slice(13)));
        history.replaceState(null, "", window.location.pathname);
        setGuestMode(false);
        auth = { username: data.username, email: data.email || null,
                 token: data.token };
        try { localStorage.setItem("puckclash-auth", JSON.stringify(auth)); } catch (e) {}
        renderAccount();
        fetch(apiBase + "/api/me", {
          headers: { "X-Auth-Token": auth.token },
        }).then(r => r.json()).then(me => {
          if (me.save) { save = me.save; persist(); }
          else uploadSave();
          renderAll();
          toast("Signed in with Google as " + data.username + ".");
        }).catch(() => toast("Signed in with Google as " + data.username + "."));
      } else if (hash.startsWith("#google-error=")) {
        toast(decodeURIComponent(hash.slice(14)));
        history.replaceState(null, "", window.location.pathname);
      }
    } catch (e) {}
  }
  function newSave() {
    const rng = G.makeRng();
    const starter = G.buildAutoDeck(snap.cards, rng, 82000000, capCeiling());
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
        if (res.ok) { snap = await res.json(); apiBase = base; snap.source = base || "self-hosted server"; break; }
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
    renderAccount();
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
  function formBadge(card) {
    const form = card.form;
    if (!form || !form.games) return "";
    return '<span class="badge form-' + esc(form.label.toLowerCase()) + '">' +
      esc(form.label) + " form | " + esc(form.summary) + "</span>";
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
      statusBadge(card) + formBadge(card) +
      (owned ? '<span class="badge">Owned x' + owned + "</span>" : "") +
      '<div class="meta">HP ' + card.hp + " | " + esc(card.style) +
      " | Weak " + esc(card.weakness) + " | Resist " + esc(card.resistance) +
      " | Retreat " + card.retreat + "</div>" +
      '<div class="meta">Cap Hit ' + G.money(G.capHitOf(card)) +
      (card.capHitEstimated ? " (estimated)" : " (actual contract)") + "</div>" +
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
    migrateDeck();
    if (!snap) return;
    renderPlay(); renderPacks(); renderCollection();
    renderDeck(); renderFantasy(); renderLeaderboard(); renderLive(); renderHelp();
    persist();
  }

  /* ---------- Play / battle ----------
     Modes: cpu (against a CPU player), practice (training with hints),
     pass (two people on one device), online (two people, room code). */
  let battleMode = "cpu";
  let mySide = 0;           // online: which side is this player
  let autoPlay = false;
  let room = null;          // {code, token, side, version, pollTimer}
  let playerNames = ["You", "CPU"];

  function viewSide() {
    if (battleMode === "online") return mySide;
    if (battleMode === "pass") return battle.current;
    return 0;
  }
  function canAct() {
    if (!battle || battle.winner !== null) return false;
    if (battleMode === "online") return battle.current === mySide;
    return true; // cpu, practice and pass-and-play act for the current side
  }
  function actingSide() {
    return battleMode === "online" ? mySide : battle.current;
  }

  function renderPlay() {
    const el = $("#tab-play");
    if (room && !battle) { renderRoomLobby(); return; }
    if (!battle) {
      const today = new Date().toISOString().slice(0, 10);
      const dailyReady = save.lastDaily !== today;
      el.innerHTML =
        '<div class="panel"><h2>Play a match</h2>' +
        "<p>Score <strong>4 Goals</strong> by Knocking Out opposing players to win. " +
        "Legendary stars are worth 2 Goals. Win Pucks, then spend them on card packs.</p>" +
        '<p class="muted">Record: ' + save.wins + " wins, " + save.losses +
        " losses | Deck Cap Hit " + G.money(deckSalary()) + " of the actual NHL cap " +
        G.money(capCeiling()) + "</p>" +
        "<h3>Play against the CPU</h3>" +
        Object.keys(G.AI_TIERS).map(tier =>
          '<button class="btn" data-start="' + tier + '">Play ' + G.AI_TIERS[tier].label +
          " CPU | win " + G.BALANCE.rewards[tier] + " Pucks</button>").join("") +
        "<h3>Practice and training</h3>" +
        "<p>Learn the game against a gentle CPU player, with a hint on every turn " +
        "and a button that plays the best move for you. No Pucks are won or lost.</p>" +
        '<button class="btn secondary" id="start-practice">Start practice match</button>' +
        "<h3>Play against a person</h3>" +
        "<p>Pass and play: two people take turns on this device. " +
        "Online: create a room, share the code, and play from two devices.</p>" +
        '<button class="btn secondary" id="start-pass">Pass and play (2 players)</button>' +
        '<button class="btn secondary" id="room-create">Create online room</button>' +
        '<div><input id="room-code" placeholder="Room code" maxlength="6" ' +
        'style="text-transform:uppercase">' +
        '<button class="btn secondary" id="room-join">Join online room</button></div>' +
        "<h3>Auto play</h3>" +
        '<label><input type="checkbox" id="auto-play-toggle" ' +
        (autoPlay ? "checked" : "") +
        "> Auto play: the AI picks the best card and plays my turns for me</label>" +
        (dailyReady
          ? '<div><button class="btn secondary" id="daily">Claim daily ' +
            G.BALANCE.rewards.daily + " Pucks</button></div>"
          : '<div><span class="badge">Daily Pucks claimed</span></div>') +
        (save.collection["mult-puck"]
          ? '<label style="display:block;margin-top:10px"><input type="checkbox" id="arm-puck-mult" ' +
            (save.puckMultiplierArmed ? "checked" : "") +
            "> Attach Puck Multiplier (owned x" + save.collection["mult-puck"] +
            "): a win pays 1.5x Pucks</label>"
          : "") +
        "</div>" +
        '<div class="panel"><h2>Your starting lineup</h2><div class="grid">' +
        save.deck.playerIds.slice(0, 6).map(id => cardHtml(cardById[id])).join("") +
        "</div></div>";
      el.querySelectorAll("[data-start]").forEach(b =>
        b.onclick = () => startBattle(b.dataset.start, "cpu"));
      $("#start-practice").onclick = () => startBattle("rookie", "practice");
      $("#start-pass").onclick = () => startBattle("pro", "pass");
      $("#room-create").onclick = () => createRoom();
      $("#room-join").onclick = () =>
        joinRoom($("#room-code").value.trim().toUpperCase());
      $("#auto-play-toggle").onchange = e => { autoPlay = e.target.checked; };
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
  function capCeiling() {
    return (snap && snap.salaryCap && snap.salaryCap.ceiling) ||
      G.BALANCE.deckSalaryCap;
  }
  function migrateDeck() {
    if (!save || !save.deck || !snap) return;
    const check = G.validateDeck(save.deck.playerIds, save.deck.specialIds,
      cardById, capCeiling());
    if (check.ok) return;
    const owned = Object.keys(save.collection || {})
      .map(id => cardById[id]).filter(Boolean);
    const built = G.buildAutoDeck(owned.length >= 16 ? owned : snap.cards,
      G.makeRng(), 82000000, capCeiling());
    if (built.playerIds.length === 16) {
      save.deck = { playerIds: built.playerIds, specialIds: built.specialIds };
      for (const id of built.playerIds)
        if (!save.collection[id]) save.collection[id] = 1;
      persist();
    }
  }
  function deckSalary() {
    return G.deckSalary(save.deck.playerIds.map(id => cardById[id]).filter(Boolean));
  }
  function deckIsLegal() {
    const check = G.validateDeck(save.deck.playerIds, save.deck.specialIds, cardById, capCeiling());
    if (!check.ok) {
      toast("Fix your deck first: " + check.errors[0]);
      goTab("deck");
      return false;
    }
    return true;
  }
  function startBattle(tier, mode) {
    if (!deckIsLegal()) return;
    battleMode = mode;
    battleTier = tier;
    battleRewardPaid = false;
    mySide = 0;
    const rng = G.makeRng();
    let opponentDeck;
    if (mode === "pass") {
      opponentDeck = G.buildAutoDeck(snap.cards, rng, 82000000, capCeiling());
      playerNames = ["Player 1", "Player 2"];
    } else {
      opponentDeck = G.buildAutoDeck(snap.cards, rng, G.AI_TIERS[tier].salary, capCeiling(), G.AI_TIERS[tier].maxRating);
      playerNames = ["You", G.AI_TIERS[tier].label + " CPU"];
    }
    battle = G.newBattle(save.deck, opponentDeck, cardById, rng);
    battle.rng = rng;
    battle.log.push({ text: mode === "practice"
      ? "Practice match. Follow the hints, or tap Play Best Move. No Pucks at stake."
      : "Match started. Opening round: no attacking, set your lines first." });
    renderPlay();
    maybeAutoPlay();
  }

  /* ---------- Online rooms ---------- */
  async function roomApi(path, body, token) {
    const res = await fetch(apiBase + path, {
      method: body ? "POST" : "GET",
      headers: Object.assign({ "Content-Type": "application/json" },
        token ? { "X-Room-Token": token } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Room request failed.");
    return data;
  }
  function displayName() {
    return auth ? auth.username : "Guest";
  }
  async function createRoom() {
    if (!deckIsLegal()) return;
    try {
      const created = await roomApi("/api/rooms", { name: displayName() });
      room = { code: created.code, token: created.token, side: 0, version: 0 };
      mySide = 0;
      battleMode = "online";
      await roomApi("/api/rooms/" + room.code + "/deck",
        { deck: save.deck }, room.token);
      startRoomPolling();
      renderPlay();
    } catch (err) { toast(err.message); }
  }
  async function joinRoom(code) {
    if (!code) { toast("Enter the room code first."); return; }
    if (!deckIsLegal()) return;
    try {
      const joined = await roomApi("/api/rooms/" + code + "/join",
        { name: displayName() });
      room = { code: code, token: joined.token, side: 1, version: 0 };
      mySide = 1;
      battleMode = "online";
      await roomApi("/api/rooms/" + code + "/deck",
        { deck: save.deck }, room.token);
      startRoomPolling();
      renderPlay();
    } catch (err) { toast(err.message); }
  }
  function renderRoomLobby() {
    $("#tab-play").innerHTML =
      '<div class="panel"><h2>Online room ' + esc(room.code) + "</h2>" +
      "<p>Share this code with the other player: <strong>" + esc(room.code) +
      "</strong></p><p class=\"muted\">Waiting for the second player to join " +
      "and lock in a deck. The match starts automatically.</p>" +
      '<button class="btn secondary" id="room-leave">Leave room</button></div>';
    $("#room-leave").onclick = leaveRoom;
  }
  function leaveRoom() {
    if (room && room.pollTimer) clearInterval(room.pollTimer);
    room = null;
    battle = null;
    renderAll();
  }
  function startRoomPolling() {
    if (room.pollTimer) clearInterval(room.pollTimer);
    room.pollTimer = setInterval(pollRoom, 2000);
    pollRoom();
  }
  async function pollRoom() {
    if (!room) return;
    try {
      const view = await roomApi("/api/rooms/" + room.code, null, room.token);
      playerNames = view.players.map(p => p.name);
      if (view.version === room.version && battle) return;
      room.version = view.version;
      if (!view.started) {
        // Host creates the battle once both decks are in.
        if (room.side === 0 && view.decks && view.decks[0] && view.decks[1]) {
          const rng = G.makeRng();
          battle = G.newBattle(view.decks[0], view.decks[1], cardById, rng);
          battle.rng = rng;
          battleRewardPaid = false;
          battle.log.push({ text: "Online match started. Good luck, " +
            playerNames[0] + " and " + playerNames[1] + "." });
          await uploadRoomState();
        }
        renderPlay();
        return;
      }
      // Adopt the shared state when it is the other player's move.
      if (!battle || battle.current !== mySide || battle.winner !== null) {
        const rng = battle ? battle.rng : G.makeRng();
        battle = view.state;
        battle.rng = rng;
        renderBattle();
      }
    } catch (err) { /* keep polling; transient network errors are normal */ }
  }
  async function uploadRoomState() {
    if (!room || !battle) return;
    const state = JSON.parse(JSON.stringify(battle, (k, v) =>
      k === "rng" ? undefined : v));
    try {
      const view = await roomApi("/api/rooms/" + room.code + "/state",
        { state: state, baseVersion: room.version }, room.token);
      room.version = view.version;
    } catch (err) {
      toast("Online sync: " + err.message);
      pollRoom();
    }
  }

  function inPlayHtml(p, sideIdx, idx, isActive) {
    if (!p) return '<div class="card"><div class="name">Empty spot</div><div class="meta">No replacement on the Bench</div></div>';
    const pct = Math.max(0, Math.round(100 * p.hp / p.maxHp));
    const mine = sideIdx === viewSide() && canAct();
    return '<div class="card rarity-' + esc(p.card.rarity) + '">' +
      '<span class="rating">' + p.card.rating + "</span>" +
      (p.card.headshot ? '<img class="headshot" alt="" src="' + esc(p.card.headshot) + '">' : "") +
      '<div class="name">' + esc(p.card.name) + "</div>" +
      '<div class="meta">' + esc(p.card.team) + " | " + esc(p.card.position) +
      " | " + esc(p.card.style) + "</div>" + statusBadge(p.card) + formBadge(p.card) +
      (p.shaken ? '<span class="badge sick">Shaken</span>' : "") +
      (p.multiplier ? '<span class="badge">' + esc(p.multiplier.name) + " attached</span>" : "") +
      '<div>HP <strong>' + Math.max(0, p.hp) + " / " + p.maxHp + "</strong></div>" +
      '<div class="hpbar' + (pct <= 35 ? " low" : "") + '"><div style="width:' + pct + '%"></div></div>' +
      '<div class="energy-pips" aria-label="Shift Energy">' +
      "●".repeat(p.energy) + '<span class="muted">' + (p.energy ? "" : "no Energy") + "</span></div>" +
      (mine
        ? '<button class="btn small secondary" data-attach="' + idx + '">Attach Energy</button>' +
          (!isActive ? '<button class="btn small secondary" data-retreat="' + (idx - 1) + '">Retreat to here</button>' : "")
        : "") +
      "</div>";
  }
  function renderBattle() {
    const el = $("#tab-play");
    const vs = viewSide();
    const me = battle.sides[vs], foe = battle.sides[1 - vs];
    const myTurn = canAct();
    let html = '<div class="panel">';
    html += '<div class="score-line"><span>' + esc(playerNames[vs]) + " " +
      me.goals + " Goals</span><span>Round " + (battle.turn + 1) + "</span>" +
      "<span>" + foe.goals + " Goals " + esc(playerNames[1 - vs]) + "</span></div>";
    if (battle.winner !== null) {
      const won = battle.winner === vs;
      html += "<h2>" + (battleMode === "pass"
        ? esc(playerNames[battle.winner]) + " wins"
        : won ? "You win" : "You lose") + "</h2>";
      if (!battleRewardPaid) {
        battleRewardPaid = true;
        if (battleMode === "practice") {
          html += "<p>Practice complete. Play a CPU match to win Pucks, " +
            "or run practice again.</p>";
        } else if (battleMode === "pass") {
          html += "<p>Good game. No Pucks change hands in pass and play.</p>";
        } else {
          let reward = won
            ? (battleMode === "online" ? 120 : G.BALANCE.rewards[battleTier])
            : G.BALANCE.rewards.loss;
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
      }
      html += '<button class="btn" id="battle-done">Back</button>' +
        '<button class="btn secondary" id="battle-packs">Open packs</button>';
    } else {
      html += '<p class="muted">' + (myTurn
        ? (battleMode === "pass"
            ? esc(playerNames[battle.current]) + ", it is your turn. "
            : "Your turn. ") +
          "Bench players, attach 1 Energy, play 1 Play card, then attack or end your turn."
        : "Waiting for " + esc(playerNames[battle.current]) + "...") + "</p>";
      html += '<label><input type="checkbox" id="auto-play-battle" ' +
        (autoPlay ? "checked" : "") +
        "> Auto play: the AI picks the best card for me</label>";
    }
    if (battleMode === "practice" && battle.winner === null && myTurn) {
      const hint = G.bestMove(battle, 0);
      if (hint) {
        html += '<div class="panel hint"><h3>Training hint</h3><p>' +
          esc(hint.text) + '</p><button class="btn" id="practice-best">' +
          "Play best move</button></div>";
      }
    }
    const slotLabels = { F0: "Forward", F1: "Forward", D: "Defenseman", G: "Goalie" };
    function iceHtml(side, sideIdx) {
      return '<div class="ice-row">' + G.ICE_SLOTS.map((slot, i) =>
        '<div class="ice-slot"><div class="slot-label">' + slotLabels[slot] + "</div>" +
        inPlayHtml(side.ice[slot], sideIdx, i, true) + "</div>").join("") + "</div>";
    }
    html += "<h3>" + esc(playerNames[1 - vs]) + " on the ice (3 on 3)</h3>" +
      iceHtml(foe, 1 - vs);
    html += "<h3>" + esc(playerNames[1 - vs]) + " Bench</h3>" +
      '<div class="bench-row">' +
      foe.bench.map((p, i) => inPlayHtml(p, 1 - vs, 4 + i, false)).join("") + "</div>";
    html += "<h3>" + esc(playerNames[vs]) + " Bench</h3>" +
      '<div class="bench-row">' +
      me.bench.map((p, i) => inPlayHtml(p, vs, 4 + i, false)).join("") + "</div>";
    html += "<h3>" + esc(playerNames[vs]) + " on the ice (2 forwards, 1 defenseman, 1 goalie)</h3>" +
      iceHtml(me, vs);

    if (myTurn) {
      if (!me.ice[selectedAttackerSlot])
        selectedAttackerSlot = G.ICE_SLOTS.find(sl => me.ice[sl]) || "F0";
      if (!foe.ice[selectedTargetSlot])
        selectedTargetSlot = G.ICE_SLOTS.find(sl => foe.ice[sl]) || "G";
      const attacker = me.ice[selectedAttackerSlot];
      html += "<h3>Attacker</h3>" + G.ICE_SLOTS.filter(sl => me.ice[sl]).map(sl =>
        '<button class="btn small' + (sl === selectedAttackerSlot ? "" : " secondary") +
        '" data-attacker-slot="' + sl + '">' + esc(me.ice[sl].card.name) +
        " (" + slotLabels[sl] + ")</button>").join("");
      html += "<h3>Target</h3>" + G.ICE_SLOTS.filter(sl => foe.ice[sl]).map(sl =>
        '<button class="btn small' + (sl === selectedTargetSlot ? "" : " secondary") +
        '" data-target-slot="' + sl + '">' + esc(foe.ice[sl].card.name) +
        " (" + slotLabels[sl] + ")</button>").join("");
      if (attacker) {
        html += "<h3>Attacks</h3>" + attacker.card.attacks.map((a, i) =>
          '<button class="btn" data-attack="' + i + '"' +
          (attacker.energy < a.cost ? " disabled" : "") + ">" +
          esc(a.name) + " | " + a.cost + " Energy | " + a.damage + " damage</button>").join("");
      }
      html += '<button class="btn secondary" id="end-turn">End turn</button>';
    }
    if (battle.winner === null) {
      html += "<h3>" + esc(playerNames[vs]) + " hand (" + me.hand.length +
        ") | Deck " + me.deck.length + "</h3>";
      html += '<div class="hand-row">' + me.hand.map((c, i) => {
        if (c.kind === "energy")
          return '<div class="hand-card"><strong>Shift Energy</strong><br>' +
            '<span class="muted">Attach 1 per turn with the Attach Energy button on a player.</span></div>';
        if (c.kind === "player") {
          const card = cardById[c.id];
          return '<div class="hand-card"><strong>' + esc(card.name) + "</strong><br>" +
            esc(card.team) + " | " + esc(card.position) + " | " + card.rating + " OVR<br>" +
            (myTurn ? '<button class="btn small" data-bench="' + i + '">Move to Bench</button>' : "") + "</div>";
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

    const side = actingSide();
    el.querySelectorAll("[data-attacker-slot]").forEach(b => b.onclick = () => {
      selectedAttackerSlot = b.dataset.attackerSlot; renderBattle();
    });
    el.querySelectorAll("[data-target-slot]").forEach(b => b.onclick = () => {
      selectedTargetSlot = b.dataset.targetSlot; renderBattle();
    });
    el.querySelectorAll("[data-attack]").forEach(b => b.onclick = () => {
      G.attack(battle, side, Number(b.dataset.attack), battle.rng,
        selectedAttackerSlot, selectedTargetSlot);
      afterPlayerAction();
    });
    el.querySelectorAll("[data-attach]").forEach(b => b.onclick = () => {
      if (!G.attachEnergy(battle, side, Number(b.dataset.attach)))
        toast("No Energy in hand, or you have already attached Energy this turn.");
      afterMinorAction();
    });
    el.querySelectorAll("[data-bench]").forEach(b => b.onclick = () => {
      if (!G.benchFromHand(battle, side, Number(b.dataset.bench), cardById))
        toast("Your Bench is full (6 players).");
      afterMinorAction();
    });
    el.querySelectorAll("[data-retreat]").forEach(b => b.onclick = () => {
      if (!G.retreat(battle, side, Number(b.dataset.retreat)))
        toast("That line change needs more Energy on the player coming off.");
      afterMinorAction();
    });
    el.querySelectorAll("[data-special]").forEach(b => b.onclick = () => {
      if (!G.playSpecial(battle, side, Number(b.dataset.special), 0, cardById, battle.rng))
        toast("That card cannot be played right now.");
      afterMinorAction();
    });
    const end = $("#end-turn");
    if (end) end.onclick = () => { G.endTurn(battle, battle.rng); afterPlayerAction(); };
    const best = $("#practice-best");
    if (best) best.onclick = () => playBestMove();
    const auto = $("#auto-play-battle");
    if (auto) auto.onchange = e => { autoPlay = e.target.checked; maybeAutoPlay(); };
    const done = $("#battle-done");
    if (done) done.onclick = () => {
      if (battleMode === "online") leaveRoom();
      else { battle = null; renderAll(); }
    };
    const packs = $("#battle-packs");
    if (packs) packs.onclick = () => {
      if (battleMode === "online") leaveRoom();
      battle = null; renderAll(); goTab("packs");
    };
  }
  function afterMinorAction() {
    renderBattle();
    if (battleMode === "online") uploadRoomState();
  }
  function afterPlayerAction() {
    renderBattle();
    if (battleMode === "online") { uploadRoomState(); return; }
    if (battleMode === "pass") { renderBattle(); return; }
    if (battle.winner === null && battle.current === 1) {
      setTimeout(() => {
        G.aiTakeTurn(battle, 1, cardById, battle.rng, battleTier);
        if (battle.current === 1 && battle.winner === null)
          G.endTurn(battle, battle.rng);
        renderBattle();
        maybeAutoPlay();
      }, 650);
    } else {
      maybeAutoPlay();
    }
  }
  /* Auto play: the AI chooses and plays the best move for your side. */
  function maybeAutoPlay() {
    if (!autoPlay || !battle || battle.winner !== null) return;
    if (battleMode === "online" || battleMode === "pass") return;
    if (battle.current !== 0) return;
    setTimeout(() => {
      if (!autoPlay || !battle || battle.winner !== null ||
          battle.current !== 0) return;
      G.aiTakeTurn(battle, 0, cardById, battle.rng, "allstar");
      if (battle.current === 0 && battle.winner === null)
        G.endTurn(battle, battle.rng);
      afterPlayerAction();
    }, 700);
  }
  function playBestMove() {
    const hint = G.bestMove(battle, 0);
    if (!hint) return;
    if (hint.action === "bench")
      G.benchFromHand(battle, 0, hint.handIndex, cardById);
    else if (hint.action === "attach")
      G.attachEnergy(battle, 0, hint.targetIndex);
    else if (hint.action === "attack") {
      G.attack(battle, 0, hint.attackIndex, battle.rng, hint.attackerSlot, hint.targetSlot);
      afterPlayerAction();
      return;
    } else {
      G.endTurn(battle, battle.rng);
      afterPlayerAction();
      return;
    }
    renderBattle();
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
      snap.counts.ebugs + " emergency backup goalies. Tap a card for details. " +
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
    const check = G.validateDeck(save.deck.playerIds, save.deck.specialIds, cardById, capCeiling());
    const pct = Math.min(100, Math.round(100 * check.salary / capCeiling()));
    const owned = snap.cards.filter(c => save.collection[c.id])
      .sort((a, b) => b.rating - a.rating);
    el.innerHTML =
      '<div class="panel"><h2>Deck builder</h2>' +
      "<p>A legal deck is " + G.BALANCE.deckPlayers + " players (max " +
      G.BALANCE.maxGoalies + " goalies, one copy of each player), " +
      G.BALANCE.deckEnergy + " Shift Energy and up to " + G.BALANCE.deckPlays +
      " Play or Multiplier cards. Your 9 forwards, 5 defensemen and 2 goalies " +
      "must fit under the actual NHL salary cap of " + G.money(capCeiling()) +
      " for " + esc((snap.salaryCap && snap.salaryCap.season) || "this season") +
      ", using each player's real contract cap hit.</p>" +
      "<p><strong>Cap Hit " + G.money(check.salary) + " / " + G.money(capCeiling()) +
      " Pucks</strong> | " + save.deck.playerIds.length + " players | " +
      save.deck.specialIds.length + " special cards</p>" +
      '<div class="capbar' + (check.salary > capCeiling() ? " over" : "") +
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
      const built = G.buildAutoDeck(ownedCards, G.makeRng(), 98000000, capCeiling());
      // Only use special cards the player actually owns.
      built.specialIds = built.specialIds.filter(id => save.collection[id]);
      save.deck = built;
      persist(); renderDeck();
      toast("Deck auto-built. Cap Hit " + G.money(built.salary) + ".");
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
      name: name, points: 0, roster: draftFantasyRoster(rng, 38000000 + i * 1800000),
    }));
    save.fantasy = { roster: [], managers: managers, round: 1,
                     myPoints: 0, tradesUsed: 0, multiplierId: null };
    persist();
  }
  function draftFantasyRoster(rng, target) {
    const pick = (pool, ideal) => {
      const near = pool.filter(c => G.capHitOf(c) <= ideal * 1.8 && G.capHitOf(c) >= ideal * 0.3 &&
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
        "under a " + G.money(G.BALANCE.fantasyCap) + " cap (half the actual NHL ceiling), then score points from " +
        "real NHL stats. Goals, assists, shots and plus/minus for skaters; wins, saves, " +
        "goals against and shutouts for goalies. Injured players score 0, sick and " +
        "day-to-day players may be scratched, and trades update automatically when a " +
        "player changes NHL teams. You play in a league table against 7 CPU managers.</p>" +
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
      "<p>Cap Hit <strong>" + G.money(check.salary) + " / " + G.money(G.BALANCE.fantasyCap) +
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
      const cost = f.injurySwapPending ? 0 : fantasyTradeCost(null);
      if (cost > save.pucks) { toast("Trade costs " + cost + " Pucks."); return; }
      save.pucks -= cost;
      if (f.injurySwapPending) f.injurySwapPending = false;
      else f.tradesUsed++;
      f.roster.push(id);
      persist(); renderFantasy();
    });
    el.querySelectorAll("[data-fantasy-drop]").forEach(b => b.onclick = () => {
      const id = b.dataset.fantasyDrop;
      const dropped = cardById[id];
      if (dropped && dropped.status.state === "injured")
        f.injurySwapPending = true;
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
      f.roster = draftFantasyRoster(G.makeRng(), G.BALANCE.fantasyCap - 2000000);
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

  function gamesHtml() {
    const games = snap.games || [];
    if (!games.length) return "";
    const live = games.filter(g => g.state === "LIVE" || g.state === "CRIT");
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = games.filter(g =>
      (g.state === "FUT" || g.state === "PRE") && g.date <= today);
    const finals = games.filter(g => g.state === "OFF" || g.state === "FINAL")
      .slice(-12).reverse();
    const row = g => "<div><span class=\"badge\">" +
      (g.state === "LIVE" ? "LIVE P" + (g.period || "")
        : g.state === "OFF" || g.state === "FINAL" ? "Final"
        : esc(new Date(g.startTimeUTC).toLocaleTimeString([],
            { hour: "numeric", minute: "2-digit" }))) +
      "</span> <strong>" + esc(g.away) + " " +
      (g.awayScore == null ? "" : g.awayScore) + " at " + esc(g.home) + " " +
      (g.homeScore == null ? "" : g.homeScore) + "</strong> " +
      '<span class="muted">' + esc(g.date) + "</span></div>";
    return '<div class="panel"><h3>Real NHL games</h3>' +
      (live.length ? "<h4>Live now</h4>" + live.map(row).join("") : "") +
      (upcoming.length ? "<h4>Coming up today</h4>" + upcoming.map(row).join("") : "") +
      (finals.length ? "<h4>Recent finals</h4>" + finals.map(row).join("") : "") +
      '<p class="muted">Real results feed each player\'s form. A player on a ' +
      "hot streak crits and saves more often in Puck Clash; a cold player " +
      "does so less often. Form comes from each player\'s last five real games.</p></div>";
  }
  function hotHtml() {
    const hot = snap.cards.filter(c => c.form && c.form.label === "Hot")
      .sort((a, b) => b.rating - a.rating).slice(0, 12);
    if (!hot.length) return "";
    return '<div class="panel"><h3>Hottest players right now</h3>' +
      hot.map(c => "<div><strong>" + esc(c.name) + "</strong> " + esc(c.team) +
        " " + formBadge(c) + "</div>").join("") + "</div>";
  }

  /* ---------- Leaderboard ---------- */
  let leaderboardRows = null;
  async function renderLeaderboard() {
    const el = $("#tab-leaderboard");
    if (!el) return;
    if (!leaderboardRows) {
      el.innerHTML = '<div class="panel"><h2>Leaderboard</h2>' +
        '<p class="muted">Loading rankings...</p></div>';
      try {
        const resp = await fetch(apiBase + "/api/leaderboard");
        const data = await resp.json();
        leaderboardRows = data.players || [];
      } catch (e) {
        el.innerHTML = '<div class="panel"><h2>Leaderboard</h2>' +
          "<p>Could not load the leaderboard. Check your connection and " +
          'try again.</p><button class="btn" id="lb-retry">Retry</button></div>';
        const retry = $("#lb-retry");
        if (retry) retry.onclick = () => { leaderboardRows = null; renderLeaderboard(); };
        return;
      }
    }
    const me = auth && auth.username;
    const rows = leaderboardRows;
    el.innerHTML =
      '<div class="panel"><h2>Leaderboard</h2>' +
      "<p>Account players ranked by points: 25 per win, minus 5 per " +
      "loss, plus fantasy points, plus 1 per unique card owned. " +
      "Create an account and win matches to climb.</p>" +
      '<button class="btn secondary" id="lb-refresh">Refresh</button>' +
      (rows.length
        ? "<table><tr><th>Rank</th><th>Player</th><th>Points</th>" +
          "<th>Record</th><th>Win %</th><th>Fantasy</th><th>Cards</th>" +
          "<th>Pucks</th></tr>" +
          rows.map(r => "<tr" + (r.username === me ? ' class="lb-me"' : "") +
            "><td>" + (r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" :
              r.rank === 3 ? "🥉" : r.rank) + "</td><td>" +
            (r.username === me ? "<strong>" + esc(r.username) + " (you)</strong>"
                               : esc(r.username)) +
            "</td><td><strong>" + r.points + "</strong></td><td>" +
            r.wins + "W - " + r.losses + "L</td><td>" + r.winRate +
            "%</td><td>" + r.fantasyPoints + "</td><td>" + r.uniqueCards +
            "</td><td>" + r.pucks + "</td></tr>").join("") + "</table>"
        : "<p>No account players yet. Be the first on the board.</p>") +
      "</div>";
    const refresh = $("#lb-refresh");
    if (refresh) refresh.onclick = () => {
      leaderboardRows = null; renderLeaderboard();
    };
  }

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
      gamesHtml() + hotHtml() +
      '<div class="panel"><h3>Actual NHL salary cap</h3>' +
      "<p>The " + esc((snap.salaryCap && snap.salaryCap.season) || "") +
      " ceiling is <strong>" + G.money(capCeiling()) + "</strong> and the floor is " +
      G.money((snap.salaryCap && snap.salaryCap.floor) || 76900000) +
      ". Your deck must fit under the ceiling using each player's real " +
      "contract cap hit (" + ((snap.salaryCap && snap.salaryCap.actualCapHits) || 0) +
      " actual cap hits in the latest sync; the rest are labelled estimated). " +
      "Team totals below count each club's top 23 cap hits.</p><table>" +
      "<tr><th>Team</th><th>Cap Hit</th><th>Cap Space</th></tr>" +
      snap.teams.slice().sort((a, b) => (b.capHitTotal || 0) - (a.capHitTotal || 0)).map(t =>
        "<tr><td>" + esc(t.name) + "</td><td>" + G.money(t.capHitTotal || 0) +
        "</td><td>" + G.money(t.capSpace || 0) + "</td></tr>").join("") +
      "</table></div>" +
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
      "<h3>Your first match, step by step</h3>" +
      "<ol>" +
      "<li>Open the <strong>Play</strong> tab. New players start with 250 Pucks " +
      "and a ready-made deck.</li>" +
      "<li>Start with <strong>Practice</strong> if this is your first game. " +
      "It explains every turn and can play the best move for you.</li>" +
      "<li>Matches are <strong>3 on 3</strong>: each side ices <strong>2 forwards, 1 defenseman and 1 goalie</strong>, with reserves on the Bench. Nobody may attack in the opening round, so use it to set your lines.</li>" +
      "<li>On your turn, move players from your hand to the Bench, attach " +
      "<strong>1 Shift Energy</strong> to a player, and play up to " +
      "<strong>1 Play card</strong>.</li>" +
      "<li>Pick an attacker and a target, then attack when that skater has enough Energy. Damage lowers the target's HP. At 0 HP that player is " +
      "<strong>Knocked Out</strong> and you score a <strong>Goal</strong>.</li>" +
      "<li>First to <strong>4 Goals</strong> wins. A Legendary star is worth " +
      "2 Goals when Knocked Out, so protect yours and hunt theirs.</li>" +
      "<li>Win Pucks, open packs on the <strong>Packs</strong> tab, and build " +
      "a stronger deck under the salary cap.</li>" +
      "</ol>" +
      "<h3>Rules</h3>" +
      "<ul>" +
      "<li>Your deck has 40 cards: 16 players, 14 Shift Energy, and up to 10 " +
      "Play or Multiplier cards: 9 forwards, 5 defensemen and 2 goalies. " +
      "One copy of each player and at most 2 copies of each Play or " +
      "Multiplier card.</li>" +
      "<li>The combined cap hit of your 16 players must fit under the " +
      "<strong>actual NHL salary cap</strong> for the season, controlled " +
      "by the API sync. Card cap hits are the players' real contract " +
      "cap hits in dollars, so stars cost what they really cost.</li>" +
      "<li>You draw 9 cards to start, your 2 forwards, defenseman and " +
      "goalie take the ice, and you draw 1 card each turn.</li>" +
      "<li>Weakness adds 20 damage and resistance subtracts 20. The cycle is " +
      "Skill, Speed, Power, Defense, back to Skill. Goalies resist Power " +
      "and are weak to Skill.</li>" +
      "<li>Goalies take 20 less damage while fresh, with at least 10 always " +
      "getting through. After 3 straight turns on the ice, a " +
      "goalie is Fatigued and loses that protection until he rests.</li>" +
      "<li>A line change swaps an on-ice player with a Bench player from " +
      "the same position and discards Energy equal to the retreat cost. " +
      "The lone defenseman also blocks 10 damage from shots aimed at " +
      "the forwards.</li>" +
      "<li>If 24 rounds pass, the player with more Goals wins. If Goals are " +
      "tied, the player who dealt more damage wins.</li>" +
      "<li>Injured players stay playable with 10 less HP. Sick and " +
      "day-to-day players deal 10 less damage with their first attack.</li>" +
      "</ul>" +
      "<h3>Ways to play</h3>" +
      "<ul>" +
      "<li><strong>Against the CPU:</strong> Rookie, Pro and All-Star " +
      "opponents. Harder CPU players build stronger decks and make better " +
      "decisions. They follow the same rules and salary cap, with no " +
      "rigged draws.</li>" +
      "<li><strong>Practice and training:</strong> a gentle CPU opponent, a " +
      "hint on every turn, and a Play Best Move button. No Pucks are won " +
      "or lost.</li>" +
      "<li><strong>Pass and play:</strong> two people take turns on one " +
      "device.</li>" +
      "<li><strong>Online:</strong> create a room, share the six-character " +
      "code, and play from two devices. Each player uses their own deck.</li>" +
      "<li><strong>Auto play:</strong> turn it on and the AI picks the best " +
      "card and plays your turns for you. Turn it off at any time to take " +
      "over.</li>" +
      "</ul>" +
      "<h3>Packs, Pucks and Multipliers</h3>" +
      "<p>Pucks are the game's currency. They are earned only: Rookie win " +
      "70, Pro win 110, All-Star win 160, online win 120, any loss 25, and " +
      "50 free each day. Pucks cannot be bought with real money. Packs cost " +
      "60 Pucks for 3 cards, 100 for 5, and 140 for 7. Tap each card to " +
      "reveal it. The last card in a 5 or 7 card pack is Rare or better, " +
      "and an All-Star or Legendary card is guaranteed within 10 packs. " +
      "Duplicates sell back for Pucks based on their card value.</p>" +
      "<p>Multiplier cards attach to a player: Double Shift (1.5x next " +
      "attack), Hat Trick Multiplier (2x next attack on a 50% roll), Save " +
      "Multiplier (half the next damage taken), Fantasy Multiplier (1.25x " +
      "fantasy points for a round), and Puck Multiplier (1.5x Pucks if " +
      "you win). One Multiplier per player, and they never stack.</p>" +
      "<h3>Random chance, real stats and real games</h3>" +
      "<p>Pack rolls, shuffles and coin flips use a crypto-secure random " +
      "generator with unbiased integer rolls. Each pack opening commits a " +
      "hash of its roll seed before the reveal and shows the seed after, " +
      "so the rolls can be checked.</p>" +
      "<p>In battle, real NHL statistics set the odds. Critical-hit chance " +
      "comes from shooting percentage, goalie save chance from save " +
      "percentage, and faceoff draws from faceoff percentage. On top of " +
      "that, each player's <strong>form</strong> from his last five real " +
      "NHL games shifts the odds: a hot player crits and saves more " +
      "often, a cold player less often. Every roll is printed in the " +
      "battle log with the odds and the form behind it.</p>" +
      "<h3>Live NHL data</h3>" +
      "<p>There is a card for every player on all 32 NHL teams, plus all " +
      "33 emergency backup goalies wearing No. 00. The server re-syncs " +
      "every 30 minutes: statistics, the team a traded player now plays " +
      "for, injury and sickness status, real game scores, and recent " +
      "form. The Live NHL tab shows live games, recent finals, the " +
      "hottest players, standings, injuries and transactions.</p>" +
      "<h3>Fantasy hockey league</h3>" +
      "<p>Draft 3 forwards, 2 defensemen and 1 goalie under a $52.0M cap, " +
      "half the actual NHL ceiling, " +
      "cap, then play rounds against 7 CPU managers. Each round simulates " +
      "3 games from real per-game rates. Scoring: goal 4, assist 2.5, " +
      "shot 0.5, plus/minus 0.5; goalie win 4, save 0.2, goal against " +
      "-1.5, shutout +4. Injured players score 0. Sick and day-to-day " +
      "players may be scratched. The first trade each round is free, " +
      "injured swaps are always free, and later trades cost 35 Pucks.</p>" +
      "<h3>Accounts</h3>" +
      "<p>Tap Play as guest and the sign-in form disappears. The " +
      "choice is remembered when you refresh, restart the app or " +
      "clear the cache; only clearing all site data brings the " +
      "form back. Guest play saves on this device only. Create an account with a " +
      "username and password and your Pucks, collection, deck and fantasy " +
      "league save to the server, ready on every device where you sign " +
      "in. Accounts are stored encrypted on the server, never as " +
      "plaintext. If you forget your password, recover your account " +
      "with your username, email and the recovery code shown when " +
      "you created the account. Keep that code safe.</p>" +
      "</div>";
  }

  initGuestMode();
  handleGoogleReturn();
  loadData().catch(err => {
    $("#sync-line").textContent = "Could not load NHL data: " + err.message;
  });
})();
