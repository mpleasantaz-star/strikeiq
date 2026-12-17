import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
function extract(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, "Expected spare session functions");
  return source.slice(a, b);
}

test("fill balls add marks but no regulation frames in the live preview", () => {
  const metrics = runInNewContext(extract("function computeSpareMetrics", "function renderSpareSessionSummary") + "\ncomputeSpareMetrics");
  const rows = Array.from({length: 10}, (_, i) => ({frame: i + 1, strike: "X"}));
  rows.push({frame: "10a", strike: "X"}, {frame: "10b", strike: "X"});
  const perfect = metrics({games: [{rows}, {rows}, {rows}]});
  assert.equal(perfect.framesLogged, 30);
  assert.equal(perfect.strikes, 36);
  const mixed = metrics({games: [{rows: [
    {frame: "1", notes: " "}, {frame: 11, notes: "invalid"}, {frame: "10", strike: "X"},
    {frame: 10, board: 8}, {frame: "10a", strike: "7"}, {frame: "10b", spare: "/"}
  ]}]});
  assert.equal(mixed.framesLogged, 1);
  assert.equal(mixed.strikes, 1);
  assert.equal(mixed.spares, 1);
});

test("saving stays single-flight through rebinds and a failed save remains retryable", async () => {
  const nodes = new Map();
  const querySelector = key => {
    if (!nodes.has(key)) nodes.set(key, new EventTarget());
    return nodes.get(key);
  };
  const state = {spareSession: {alley: "Practice"}};
  const requests = [];
  let settingsSaves = 0;
  const noop = () => {};
  const controls = runInNewContext(
    extract("let spareSessionControls;", "function renderSpareSessionList") +
      "\n({bind: bindSpareSessionControls, save: saveSpareSession})",
    {
      document: {querySelector}, state, AbortController,
      api: (path, options) => new Promise((resolve, reject) => requests.push({path, options, resolve, reject})),
      defaultSpareSession: () => ({alley: ""}),
      queueAppSettingsSave: () => settingsSaves++,
      renderSpareSessionWorkspace: noop, renderSpareSessionList: noop, renderHomeDashboard: noop
    }
  );
  const button = querySelector("#save-spare-session");
  const status = querySelector("#spare-session-status");
  controls.bind();
  controls.bind();
  controls.bind();
  querySelector("#reset-spare-session").dispatchEvent(new Event("click"));
  assert.equal(settingsSaves, 1);
  const alley = querySelector("#spare-session-alley");
  alley.value = "Practice";
  alley.dispatchEvent(new Event("input"));
  assert.equal(settingsSaves, 2);
  button.dispatchEvent(new Event("click"));
  controls.bind();
  button.dispatchEvent(new Event("click"));
  assert.equal(button.disabled, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/api/spare-sessions");
  assert.equal(requests[0].options.method, "POST");
  requests[0].reject(new Error("Offline"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /Offline/);
  const saved = controls.save();
  assert.equal(requests.length, 2);
  state.spareSession.alley = "New edit";
  requests[1].resolve({sessions: [{id: 7}], latest: {alley: "Another date"}});
  await saved;
  assert.equal(button.disabled, false);
  assert.equal(state.spareSession.alley, "New edit");
  assert.equal(state.spareSessions[0].id, 7);
  assert.match(status.textContent, /unsaved/);
});
