"""Offline API checks. Run with python -B tests/test_app_audit.py."""

from contextlib import closing
from http.client import HTTPResponse
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]


class AppAuditTests(unittest.TestCase):
    def setUp(self):
        # Load a private app instance without inheriting paths or service keys.
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        spec = importlib.util.spec_from_file_location("audit_app", ROOT / "app.py")
        self.app = app = importlib.util.module_from_spec(spec)
        with patch.dict(os.environ, {}, clear=True):
            spec.loader.exec_module(app)
        app.os = Mock(environ={})
        app.ROOT = root
        app.STATIC_DIR = root / "web"
        app.STATIC_DIR.mkdir()
        app.DB_PATH = root / "test.sqlite"
        app.LANE_VIDEO_DIR = root / "videos"
        app.BALL_IMPORT_PATH = root / "balls.csv"
        app.LANE_TRACKER_IMPORT_PATH = root / "sessions.csv"
        app.urlopen = Mock(side_effect=AssertionError("Network access disabled in audit"))
        with closing(app.get_connection()) as db:
            for script in ("schema.sql", "seed.sql"):
                db.executescript((ROOT / "db" / script).read_text(encoding="utf-8"))

    def request(self, path, method="GET", payload=None, headers=None,
                local="127.0.0.1", peer="127.0.0.1", expected=200):
        """Pass an in-memory HTTP request through the full handler, with no socket."""
        data = json.dumps(payload).encode() if payload is not None else b""
        fields = {"Host": f"{local}:8000", "Content-Length": str(len(data)), **(headers or {})}
        lines = [f"{method} {path} HTTP/1.1", *(f"{k}: {v}" for k, v in fields.items()), "", ""]
        client = Mock()
        client.getsockname.return_value = (local, 8000)
        client.makefile.return_value = BytesIO("\r\n".join(lines).encode() + data)
        output = BytesIO()
        client.sendall.side_effect = output.write
        with patch.object(self.app.AppHandler, "log_message"):
            self.app.AppHandler(client, (peer, 50000), Mock())
        client.makefile.return_value = BytesIO(output.getvalue())
        with HTTPResponse(client, method=method) as response:
            response.begin()
            self.assertEqual(response.status, expected, path)
            self.assertNotIn("Access-Control-Allow-Origin", response.headers)
            self.assertEqual(response.headers["Cross-Origin-Resource-Policy"], "same-origin")
            if expected == 200 and path.partition("?")[0].endswith(".js"):
                self.assertEqual(response.headers.get_content_type(), "text/javascript")
            return response.read()

    def api(self, path, payload=None, expected=200):
        method = "POST" if payload is not None else "GET"
        return json.loads(self.request("/api/" + path, method, payload, expected=expected))

    def test_static_files_are_confined_to_web(self):
        web = self.app.STATIC_DIR
        (web / "index.html").write_text("dashboard")
        (web / "assets").mkdir()
        (web / "assets" / "app.js").write_text("script")
        (self.app.ROOT / "outside.txt").write_text("outside")
        self.assertEqual(self.request("/"), b"dashboard")
        self.assertEqual(self.request("/assets/app.js?v=1"), b"script")
        self.assertEqual(self.request("/assets/app.js", "HEAD"), b"")
        for path in ("/assets/", "/assets", "/../outside.txt", "/%2e%2e/outside.txt",
                     "/%2e%2e%5coutside.txt", "/api/unknown", "/%00"):
            with self.subTest(path=path):
                self.request(path, expected=404)
                self.request(path, "HEAD", expected=404)

    def test_static_links_cannot_leave_web(self):
        outside = self.app.ROOT / "outside.txt"
        outside.write_text("outside")
        try:
            (self.app.STATIC_DIR / "shortcut").symlink_to(outside)
        except (NotImplementedError, OSError):
            self.skipTest("Symlink creation unavailable")
        self.request("/shortcut", expected=404)

    def test_browser_access_preserves_same_origin_and_lan_webview(self):
        settings = {"ui": {"view": "balls"}}
        for local, peer, name in (("127.0.0.1", "127.0.0.1", "localhost"),
                                  ("192.168.1.4", "192.168.1.5", "192.168.1.4")):
            with self.subTest(host=name):
                headers = {"Host": f"{name}:8000", "Origin": f"http://{name}:8000"}
                self.request("/api/app-settings", "POST", settings, headers, local, peer)
                body = self.request("/api/app-settings", local=local, peer=peer)
                self.assertEqual(json.loads(body)["payload"]["ui"], settings["ui"])

    def test_cross_origin_reads_and_writes_do_not_reach_api(self):
        before = self.api("app-settings")
        for headers in ({"Origin": "https://example.invalid"}, {"Origin": "null"},
                        {"Origin": "http://127.0.0.1:8001"}, {"Origin": "https://127.0.0.1:8000"},
                        {"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": "same-site"},
                        {"Host": "example.invalid:8000", "Origin": "http://example.invalid:8000"}):
            with self.subTest(headers=headers):
                for method in ("GET", "HEAD", "OPTIONS", "POST"):
                    self.request("/api/app-settings", method, {"ui": {"view": "changed"}}, headers, expected=403)
        self.assertEqual(self.api("app-settings"), before)

    def test_internet_clients_are_denied_even_without_an_origin(self):
        for path in ("/", "/api/app-settings"):
            self.request(path, local="192.168.1.4", peer="1.1.1.1", expected=403)

    def test_seeded_catalog_and_import_status(self):
        patterns = self.api("patterns")
        self.assertTrue(patterns)
        for key in ("tags", "sources", "pattern-types"):
            self.assertTrue(self.api(key), key)
        sample = patterns[0]
        self.assertEqual(self.api("patterns/" + sample["slug"])["name"], sample["name"])
        self.assertTrue(self.api("catalog/status")["sources"])
        self.assertGreater(self.api("sync/summary")["total_refs"], 0)
        self.assertEqual(self.api("imports")["pending"], 0)

    def test_custom_pattern_and_score_note(self):
        pattern = self.api("custom-patterns", {"name": "Audit Lane", "length_ft": 43}, 201)
        slug = pattern["slug"]
        matches = self.api("patterns?q=Audit&type=custom")
        self.assertEqual([item["slug"] for item in matches], [slug])
        self.assertEqual(matches[0]["length_ft"], 43)
        note = {"score": 186, "note": "Tenth frame spare and nine."}
        self.api(f"patterns/{slug}/notes", note, 201)
        saved = self.api(f"patterns/{slug}")["notes"][0]
        self.assertEqual((saved["score"], saved["note"]), (186, note["note"]))
        self.api("patterns/missing", expected=404)

    def test_session_preserves_bonus_ball_and_score(self):
        rows = [{"frame": "1", "strike": "X", "firstSpeed": 16},
                {"frame": "10", "strike": "7", "spare": "/", "firstSpeed": 14},
                {"frame": "10a", "strike": "9"}]
        games = [{"score": 186, "ballUsed": "Test Ball", "rows": rows}]
        payload = {"session_date": "2026-01-01", "games": games}
        self.api("spare-sessions", payload, 201)
        latest = self.api("spare-sessions")["latest"]
        self.assertEqual(latest["games"], games)
        metrics = latest["metrics"]
        self.assertEqual((metrics["frames_logged"], metrics["strikes"], metrics["spares"]), (2, 1, 1))
        self.assertEqual(metrics["average_speed"], 15)
        self.api("spare-sessions", dict(payload, games=[]), 400)
        self.assertEqual(len(self.api("spare-sessions")["sessions"]), 1)

    def test_spare_conversion_and_bad_attempt_count(self):
        self.api("spares", {"leave": "10", "attempts": 4, "makes": 3}, 201)
        self.api("spares", {"leave": "7", "attempts": 1, "makes": 2}, 400)
        totals = self.api("spares")
        self.assertEqual((totals["attempts"], totals["makes"], totals["rate"]), (4, 3, 75))

    def test_arsenal_shots_and_stats(self):
        ball = self.api("balls", {"name": "Test Ball", "colors": "Blue|White", "rg": "2.5"}, 201)
        self.assertEqual(self.api("balls"), [ball])
        self.assertEqual((ball["colors"], ball["rg"]), (["Blue", "White"], 2.5))
        slug = self.api("patterns")[0]["slug"]
        context = {"pattern_slug": slug, "ball": ball["name"], "game_number": 3}
        self.api("shots", dict(context, result="Strike", speed_mph=16), 201)
        self.api("shots", dict(context, result="Open", leave_pin="10", speed_mph=17), 201)
        shots = self.api("shots")
        self.assertTrue(all(shot["pattern_slug"] == slug and shot["ball"] == ball["name"] for shot in shots))
        stats = self.api("shots/stats")
        self.assertEqual((stats["total"], stats["strikes"], stats["average_speed"], stats["common_leave"]),
                         (2, 1, 16.5, "10"))

    def test_community_replies_and_reactions(self):
        post = self.api("chat/posts", {"title": "Test series", "post_type": "score", "score": "186"}, 201)[0]
        path = "chat/posts/" + str(post["id"])
        self.api(path + "/comments", {"body": "Nice spare"}, 201)
        self.api(path + "/reactions", {}, 201)
        saved = self.api("chat/posts")[0]
        self.assertEqual((saved["likes"], saved["comments_count"]), (1, 1))
        self.assertEqual(saved["comments"][0]["body"], "Nice spare")
        self.api("chat/posts/999/comments", {"body": "Missing post"}, 404)

    def test_settings_and_mobile_sync_round_trip(self):
        settings = self.api("app-settings")["payload"]
        settings["ui"] = {"view": "shots"}
        self.api("app-settings", {"settings": settings})
        self.assertEqual(self.api("app-settings")["payload"], settings)
        local = self.api("mobile-sync")["payload"]
        local["shots"] = [{"result": "Strike"}]
        self.api("mobile-sync", {"payload": local})
        self.api("mobile-sync", {"payload": {"shots": "invalid"}}, 400)
        self.assertEqual(self.api("mobile-sync")["payload"], local)

    def test_lane_video_preserves_review_status(self):
        self.assertTrue(self.api("lane-video/capabilities")["binary_upload"])
        upload = self.api("lane-video/upload", {"name": "test.mp4", "content_base64": "dGVzdA=="}, 201)
        self.assertEqual((self.app.LANE_VIDEO_DIR / upload["stored_name"]).read_bytes(), b"test")
        # No video codec or external tools are needed for the review path.
        self.app.analyze_lane_video_motion = Mock(return_value={"ok": False, "reason": "No motion"})
        analysis = self.api("lane-video/analyze", {"upload_id": upload["upload_id"]}, 201)
        self.assertEqual(analysis["status"], "needs_review")
        saved = self.api("lane-video/analyses")[0]
        self.assertEqual(saved["analysis_run_id"], analysis["analysis_run_id"])
        self.assertEqual(saved["status"], analysis["status"])
        with closing(self.app.get_connection()) as db:
            self.assertEqual(db.execute("SELECT status FROM lane_video_analyses").fetchone()[0],
                             "needs_review")

    def test_video_history_corrects_old_status_without_rewriting_it(self):
        self.api("lane-video/analyses")
        with closing(self.app.get_connection()) as db:
            db.executemany(
                "INSERT INTO lane_video_analyses (analysis_run_id, result_json, status) VALUES (?, ?, 'ready')",
                [("legacy", '{"status":"needs_review"}'), ("tracked", '{"status":"ready"}'), ("early", '{}')],
            )
            db.commit()
            statuses = {entry["analysis_run_id"]: entry["status"] for entry in self.api("lane-video/analyses")}
            self.assertEqual(statuses, {"legacy": "needs_review", "tracked": "ready", "early": "ready"})
            self.assertEqual(db.execute("SELECT COUNT(*) FROM lane_video_analyses WHERE status='ready'").fetchone()[0], 3)

    def test_offline_center_fallback(self):
        self.app.urlopen.side_effect = TimeoutError()
        centers = self.api("nearby-centers?lat=33&lon=-112")
        self.assertTrue(centers)
        self.assertTrue(all(item["source"] == "saved" for item in centers))
        distances = [item["distance"] for item in centers]
        self.assertEqual(distances, sorted(distances))

    def test_coach_unconfigured_and_simulated_reply(self):
        question = {"question": "How do I practice a ten pin?"}
        self.api("coach/chat", question, 503)
        self.app.urlopen.assert_not_called()
        self.app.os.environ["OPENAI_API_KEY"] = "offline-test"
        self.app.urlopen.side_effect = None
        self.app.urlopen.return_value = BytesIO(b'{"output_text":"Practice with a spare ball."}')
        self.assertEqual(self.api("coach/chat", question)["reply"], "Practice with a spare ball.")


if __name__ == "__main__":
    unittest.main()
