import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { fetchScorebook, gameMarks, mountGloryBowls, previousSession, readScorebook, readSession, reviewUrl, scorebookOrigin } from "../web/glory-bowls.js";

const host = "https://score-test.demo-only.chatgpt.site";
const date = "2026-01-15";
const row = n => ({
  frame: n < 10 ? String(n + 1) : n === 10 ? "10a" : "10b", board: "", boardArrow: "",
  strike: "", spare: "", firstSpeed: "", spareSpeed: "", split: false, notes: "", ballChange: ""
});
const session = () => ({
  session_date: date, alley: "",
  games: [1, 2, 3].map(id => ({ id, score: "", ballUsed: "", spareBall: "", rows: Array.from({length: 12}, (_, n) => row(n)) }))
});
const fixture = () => ({
  format: "glory-bowls/v1", revision: 2, date, locked: false,
  players: Array.from({length: 4}, (_, n) => ({
    name: "Player " + (n + 1), session: session(),
    games: [1, 2, 3].map(() => ({present: true, score: null, opens: null}))
  }))
});

test("accepts only a public two-label site origin and discards paths and fragments", () => {
  assert.equal(scorebookOrigin(host + "/?foo=0#game1"), host);
  for (const url of [host.replace("https:", "http:"), host + ":8080", host + ".invalid", host.replace("//", "//guest@"),
    "https://one.chatgpt.site", "https://one.two.three.chatgpt.site", "https://127.0.0.1", "file:///tmp/sample"]) {
    assert.throws(() => scorebookOrigin(url));
  }
});

test("fetch is credential-free, read-only, and strictly projects the response", async t => {
  const data = fixture();
  data.players[0].session.extra = "omit";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, host + "/api/strikeiq");
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.headers, undefined);
    return Response.json(data);
  });
  const book = await fetchScorebook(host);
  assert.equal(book.players.length, 4);
  assert.equal(book.players[0].session.extra, undefined);
  assert.equal(book.players[2].games[1].score, null);
  for (const bad of [{revision: 0}, {date: "2026-02-30"}, {players: []}, {format: "other"}, {locked: 1}]) {
    assert.throws(() => readScorebook({...data, ...bad}));
  }
  data.players[2].games[0].score = 1;
  assert.throws(() => readScorebook(data), /three games/);
  const s = session();
  s.games[0].rows[11].frame = "10";
  assert.throws(() => readSession(s));
});

test("tenth-frame spare, strike fills, split marks and score-only review never include private fields", () => {
  const book = readScorebook(fixture()), s = session(), game = s.games[1];
  game.score = "100";
  game.rows[0].notes = "private";
  const payload = () => {
    const url = new URL(reviewUrl(host, book, 2, 1, s, "4"));
    assert.equal(url.origin, host);
    assert.equal(url.search, "");
    assert.match(url.hash, /^#strikeiq-review=/);
    return JSON.parse(decodeURIComponent(url.hash.split("=")[1]));
  };
  assert.deepEqual(payload(), {v: 1, revision: 2, date, player: 2, game: 1, score: 100, opens: 4, marks: null});
  for (const r of game.rows.slice(0, 10)) { r.strike = "7"; r.spare = "/"; }
  game.rows[0].split = true;
  game.rows[10].strike = "9";
  assert.deepEqual(payload().marks, ["(7)/", ...Array(8).fill("7/"), "7/9"]);
  assert.equal(payload().opens, null);
  game.rows[9].strike = "X"; game.rows[9].spare = "";
  game.rows[11].spare = "/";
  assert.equal(gameMarks(game)[9], "X9/");
  game.rows[10].strike = "X"; game.rows[11].strike = "X"; game.rows[11].spare = "";
  assert.equal(gameMarks(game)[9], "XXX");
  game.rows[11].strike = "?";
  assert.equal(gameMarks(game), null);
});

test("return guards block stale, wrong player, locked, absent, wrong date, and empty proposals", () => {
  const book = readScorebook(fixture()), s = session();
  const go = source => reviewUrl(host, book, 0, 0, s, "", source);
  assert.throws(() => go(), /scratch/);
  s.games[0].score = "0";
  const source = {origin: host, player: 0, name: book.players[0].name, date, revision: 2};
  assert.ok(go(source));
  for (const changed of [{player: 1}, {name: "Different"}, {revision: 1}, {origin: host+"-other"}]) {
    assert.throws(() => go({...source,...changed}), /draft/);
  }
  assert.throws(() => reviewUrl(host, book, 0, 0, s, "11"), /open frames/);
  s.session_date = "2026-02-16";
  assert.throws(() => go(), /date/);
  s.session_date = date;
  book.players[0].games[0].present = false;
  assert.throws(() => go(), /absent/);
  book.locked = true;
  assert.throws(() => go(), /locked/);
});

test("Scoring mounts a separate connection, and stops on navigation and logout", async () => {
  const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  const js = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
  assert.match(html, /href="\/glory-bowls\.css"/);
  assert.match(js, /id="glory-bowls"/);
  assert.match(js, /closeGloryBowls = mountGloryBowls/);
  assert.match(js, /function showLoginScreen\(\) \{\s*leaveScoring\(\);/);
  assert.match(js, /function setProject\([^)]*\) \{\s*leaveScoring\(\);/);
  assert.match(js, /spareSession: previousSession\(state\.spareSession\)/);
  assert.equal(typeof mountGloryBowls(null, {}), "function");
  const ordinary = session();
  assert.equal(previousSession(ordinary), ordinary);
});
