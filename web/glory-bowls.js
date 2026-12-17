// This browser-only connection never gives the Python backend the scorebook's address.
const hostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const hostPattern = new RegExp("^" + hostLabel + "\\." + hostLabel + "\\.chatgpt\\.site$");
const draftSources = new WeakMap();
const inRange = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const validDate = s => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export function scorebookOrigin(value) {
  const raw = String(value).trim();
  if (/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(raw) && !/[\s\\]/.test(raw)) {
    const u = new URL(raw);
    if (!u.port && !u.username && !u.password && hostPattern.test(u.hostname)) return u.origin;
  }
  throw Error("Paste the HTTPS link to your public Glory Bowls site.");
}

function check(ok) {
  if (!ok) throw Error("Expected a Glory Bowls scorebook or StrikeIQ session with three games.");
}
function field(value, max = 200) {
  check(typeof value === "string" && value.length <= max);
  return value;
}

// Project only the fields native Scoring uses. Never copy arbitrary properties from a file or site.
export function readSession(s) {
  check(validDate(s?.session_date) && Array.isArray(s.games) && s.games.length === 3);
  return {
    session_date: s.session_date, alley: field(s.alley),
    games: s.games.map((g, index) => {
      check(g?.id === index + 1 && Array.isArray(g.rows) && g.rows.length === 12);
      const score = field(g.score, 3);
      check(score === "" || (/^\d+$/.test(score) && inRange(Number(score), 300)));
      return {
        id: g.id, score, ballUsed: field(g.ballUsed), spareBall: field(g.spareBall),
        rows: g.rows.map((row, i) => {
          check(row?.frame === (i < 10 ? String(i + 1) : i === 10 ? "10a" : "10b") && typeof row.split === "boolean");
          const r = { frame: row.frame, split: row.split };
          for (const key of ["board", "boardArrow", "firstSpeed", "spareSpeed", "ballChange", "notes"]) {
            r[key] = field(row[key], key === "notes" ? 4000 : 200);
          }
          for (const key of ["strike", "spare"]) {
            r[key] = field(row[key], 1);
            check(/^[0-9?XF/-]?$/i.test(r[key]));
          }
          return r;
        })
      };
    })
  };
}

export function readScorebook(data) {
  check(data?.format === "glory-bowls/v1" && Number.isSafeInteger(data.revision) && data.revision > 0 &&
    validDate(data.date) && typeof data.locked === "boolean" && Array.isArray(data.players) && data.players.length === 4);
  const players = data.players.map(p => {
    const name = field(p?.name).trim();
    check(name && Array.isArray(p.games) && p.games.length === 3);
    const session = readSession(p.session);
    check(session.session_date === data.date);
    const games = p.games.map((g, i) => {
      check(typeof g?.present === "boolean" && (g.score === null || (g.present && inRange(g.score, 300))) &&
        session.games[i].score === String(g.score ?? "") && (g.opens === null || inRange(g.opens, 10)));
      return { present: g.present, score: g.score, opens: g.opens };
    });
    return { name, games, session };
  });
  return { date: data.date, revision: data.revision, locked: data.locked, players };
}

export async function fetchScorebook(origin, signal) {
  const response = await fetch(scorebookOrigin(origin) + "/api/strikeiq", {
    method: "GET", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store", signal
  });
  if (!response.ok) throw Error("Scores unavailable.");
  const text = await response.text();
  check(text.length <= 256000);
  return readScorebook(JSON.parse(text));
}

// Map the 10a and 10b rows back to the tenth. An incomplete row permits a total only.
export function gameMarks(game) {
  if (!Array.isArray(game?.rows) || game.rows.length !== 12) return null;
  const marks = game.rows.map(row => {
    const first = String(row.strike ?? "").trim().toUpperCase().replace(/^0$/, "-");
    const second = String(row.spare ?? "").trim().toUpperCase().replace(/^0$/, "-");
    if (!/^[1-9XF?-]?$/.test(first) || !/^[1-9/F?-]?$/.test(second) || (row.split && !/^[1-8?]$/.test(first))) {
      throw Error("Check the marks in frame " + row.frame + ".");
    }
    return (row.split ? "(" + first + ")" : first) + second;
  });
  const tenth = marks.splice(9).join("");
  marks.push(tenth);
  if (marks.some(mark => !mark || mark.includes("?"))) return null;
  const pair = /^(?:\([1-8]\)|[1-9F-])[1-9/F-]$/;
  if (marks.slice(0, 9).some(mark => mark !== "X" && !pair.test(mark))) return null;
  const tokens = tenth.match(/\([1-8]\)|./g);
  if (tokens.length !== (tokens[0] === "X" || tokens[1] === "/" ? 3 : 2)) return null;
  if (tokens[0] === "/" || tokens[1] === "X" && tokens[0] !== "X") return null;
  return marks;
}

export function reviewUrl(origin, book, player, game, draft, openCount, loaded = draftSources.get(draft)) {
  origin = scorebookOrigin(origin);
  if (!book || !inRange(player, 3) || !inRange(game, 2)) throw Error("Choose a bowler and game.");
  const person = book.players[player];
  if (book.locked) throw Error("This scorebook is locked.");
  if (book.date !== draft?.session_date) throw Error("The session date must match the live series.");
  if (!person.games[game].present) throw Error("That bowler was absent for this game.");
  if (loaded?.origin && (loaded.origin !== origin || loaded.player !== player || loaded.name !== person.name ||
      loaded.revision !== book.revision || loaded.date !== book.date)) {
    throw Error("This draft belongs to another bowler or revision. Save your edits before reloading the correct bowler.");
  }
  const native = draft.games?.[game];
  const raw = String(native?.score ?? "").trim();
  if (!/^\d{1,3}$/.test(raw) || !inRange(Number(raw), 300)) throw Error("Enter a scratch score from 0 to 300 in Game " + (game + 1) + ".");
  const marks = gameMarks(native);
  const supplied = String(openCount ?? "").trim();
  if (!marks && supplied && !/^(?:[0-9]|10)$/.test(supplied)) throw Error("Enter 0 to 10 open frames or leave it blank.");
  const opens = marks || !supplied ? null : Number(supplied);
  const payload = { v: 1, revision: book.revision, date: book.date, player, game, score: Number(raw), opens, marks };
  return origin + "/#strikeiq-review=" + encodeURIComponent(JSON.stringify(payload));
}

// Connected drafts are private in memory until Save Session is explicitly chosen.
export function previousSession(draft) {
  const source = draftSources.get(draft);
  return source ? source.previous : draft;
}

export function mountGloryBowls(root, { account, getSession, setSession }) {
  if (!root || !account) return () => {};
  const controls = new AbortController();
  const on = (node, event, callback) => node.addEventListener(event, callback, { signal: controls.signal });
  const get = id => root.querySelector("#gb-" + id);
  const key = "strikeiq.glory.origin." + account.trim().toLowerCase();
  let origin = "", book = null, selected = -1, pending, timer, valid = false;
  try { origin = scorebookOrigin(localStorage.getItem(key)); } catch { /* First use or local storage unavailable. */ }
  root.innerHTML = [
    '<header><h3>Glory Bowls</h3><button type="button" id="gb-disconnect" class="gb-secondary" hidden>Disconnect</button></header>',
    '<form id="gb-connect"><label for="gb-url">Public scorebook link</label><div class="gb-pair">',
    '<input type="url" id="gb-url" placeholder="Paste your link" required autocomplete="off" autocapitalize="none" spellcheck="false">',
    '<button type="submit">Connect</button></div></form>',
    '<div id="gb-live" hidden><div class="gb-pair"><span id="gb-date"></span>',
    '<button type="button" id="gb-refresh" class="gb-secondary">Refresh</button></div>',
    '<table><thead><tr><th>Bowler</th><th>G1</th><th>G2</th><th>G3</th></tr></thead><tbody id="gb-roster"></tbody></table>',
    '<button type="button" id="gb-load" disabled>Load selected bowler</button>',
    '<details id="gb-return"><summary>Review a StrikeIQ score in Glory Bowls</summary>',
    '<p>Choose the bowler above. Only the scorekeeper can apply a change.</p>',
    '<div class="gb-pair"><label>Game<select id="gb-game"><option value="0">Game 1</option><option value="1">Game 2</option><option value="2">Game 3</option></select></label>',
    '<label>Opens if no marks<input id="gb-opens" inputmode="numeric" maxlength="2" placeholder="Optional"></label></div>',
    '<button type="button" id="gb-prepare">Check score</button>',
    '<a hidden id="gb-review" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"></a></details></div>',
    '<p id="gb-status" role="status"></p>',
    '<details><summary>Load a StrikeIQ session file</summary><input type="file" id="gb-file" aria-label="StrikeIQ session JSON" accept=".json,application/json"></details>'
  ].join("");
  const message = text => { get("status").textContent = text; };
  const clearReview = () => {
    const a = get("review");
    a.hidden = true;
    a.removeAttribute("href");
  };
  const update = () => {
    get("connect").hidden = Boolean(origin);
    get("disconnect").hidden = !origin;
    get("live").hidden = !origin;
    get("refresh").disabled = !!pending;
    get("load").disabled = !valid || selected < 0 || !book?.players[selected]?.games.some(g => g.present);
    get("prepare").disabled = !valid || !!pending || selected < 0 || book?.locked ||
      !book?.players[selected]?.games[Number(get("game").value)]?.present;
  };
  function renderBoard() {
    clearReview();
    get("date").textContent = book ? book.date + (book.locked ? " · Locked" : " · Scratch") : "Scratch scores";
    get("roster").replaceChildren();
    book?.players.forEach((player, i) => {
      const row = get("roster").insertRow();
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = player.name;
      button.dataset.index = String(i);
      button.setAttribute("aria-pressed", String(selected === i));
      row.insertCell().append(button);
      for (const g of player.games) row.insertCell().textContent = g.present ? String(g.score ?? "—") : "Out";
    });
    update();
  }

  function stop() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
    valid = false;
    clearReview();
    update();
  }
  async function refresh() {
    if (!origin || pending || document.hidden || controls.signal.aborted) return false;
    clearTimeout(timer);
    const request = pending = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    update();
    try {
      const next = await fetchScorebook(origin, request.signal);
      if (request !== pending) return false;
      if (book && next.revision < book.revision) throw Error("Older results");
      const changed = !book || book.revision !== next.revision || book.date !== next.date || book.locked !== next.locked;
      if (changed) {
        selected = -1;
        get("opens").value = "";
        book = next;
        renderBoard();
      }
      if (!valid || changed) {
        try { localStorage.setItem(key, origin); } catch { /* The current tab still works. */ }
        message(changed ? "Choose a bowler. Scores refresh every 15 seconds." : "Scores are current.");
      }
      valid = true;
      return !changed;
    } catch {
      if (pending !== request) return false;
      valid = false;
      clearReview();
      message("Live scores unavailable. Check the link and connection, or load a session file.");
      return false;
    } finally {
      clearTimeout(timeout);
      if (request === pending) {
        pending = null;
        update();
        timer = setTimeout(refresh, 15000);
      }
    }
  }
  function load(session, who, metadata = {}) {
    if (!window.confirm("Load " + who + " into Scoring? This replaces all three games in the editor. Save any unsaved work first.")) return;
    const copy = readSession(session);
    draftSources.set(copy, { ...metadata, previous: previousSession(getSession()) });
    setSession(copy);
    clearReview();
    message(who + " loaded. Use Save Session to keep a copy in StrikeIQ.");
  }

  on(get("connect"), "submit", event => {
    event.preventDefault();
    if (origin) return;
    try {
      origin = scorebookOrigin(get("url").value);
      get("url").value = "";
      message("Loading scores…");
      renderBoard();
      refresh();
    } catch (error) { message(error.message); }
  });
  on(get("disconnect"), "click", () => {
    stop();
    origin = "";
    book = null;
    selected = -1;
    get("opens").value = "";
    renderBoard();
    try { localStorage.removeItem(key); } catch { /* No persistent connection. */ }
    message("Disconnected. Your scoring editor is unchanged.");
    get("url").focus();
  });
  on(get("refresh"), "click", refresh);
  on(get("roster"), "click", event => {
    const button = event.target.closest("button[data-index]");
    if (!button || !book || !valid) return;
    selected = Number(button.dataset.index);
    get("roster").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    const player = book.players[selected];
    get("game").value = String(Math.max(0, player.games.findIndex(g => g.present)));
    get("opens").value = "";
    clearReview();
    update();
    message(player.name + " selected. Your editor is unchanged.");
  });
  on(get("load"), "click", () => {
    if (!valid || selected < 0) return;
    const person = book.players[selected];
    load(person.session, person.name, { origin, player: selected, name: person.name, revision: book.revision, date: book.date });
  });
  on(get("file"), "change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    try {
      check(file.size < 256000);
      const session = readSession(JSON.parse(await file.text()));
      if (!controls.signal.aborted) load(session, "Session " + session.session_date);
    } catch {
      if (!controls.signal.aborted) message("Choose a valid three-game StrikeIQ JSON export.");
    }
  });
  on(get("game"), "change", () => {
    get("opens").value = "";
    clearReview();
    update();
    if (selected >= 0 && book && !book.players[selected].games[Number(get("game").value)].present) {
      message("This bowler did not play that game.");
    } else message("");
  });
  on(get("opens"), "input", clearReview);
  const editor = document.querySelector(".spare-session-panel");
  if (editor) {
    on(editor, "input", clearReview);
    on(editor, "change", clearReview);
    on(editor, "click", e => { if (e.target.closest("#reset-spare-session")) clearReview(); });
  }
  function proposal() {
    const game = Number(get("game").value);
    return reviewUrl(origin, book, selected, game, getSession(), get("opens").value);
  }
  on(get("prepare"), "click", async () => {
    clearReview();
    const target = selected;
    if (!await refresh() || target !== selected) return;
    try {
      const game = Number(get("game").value);
      const link = get("review");
      link.href = proposal();
      const { score, marks } = JSON.parse(decodeURIComponent(link.hash.slice("#strikeiq-review=".length)));
      link.textContent = "Review " + book.players[selected].name + " · Game " + (game + 1) + " · " + score;
      link.hidden = false;
      message(marks ? "Check the bowler and ten frames before saving in Glory Bowls." : "Check the bowler. Only the total and optional open count will be sent.");
      link.focus();
    } catch (error) { message(error.message); }
  });
  on(get("review"), "click", event => {
    try {
      if (!valid || pending || get("review").href !== proposal()) throw Error();
    } catch {
      event.preventDefault();
      clearReview();
      message("Check the score again before opening Glory Bowls.");
    }
  });
  on(document, "visibilitychange", () => { if (document.hidden) stop(); else refresh(); });
  renderBoard();
  if (origin) {
    message("Loading scores…");
    refresh();
  }
  return () => {
    controls.abort();
    stop();
    root.replaceChildren();
  };
}
