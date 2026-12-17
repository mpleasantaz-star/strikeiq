"""Run with python -B tests/test_spare_sessions.py."""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import compute_spare_session_metrics, row_to_spare_session


class SpareSessionTests(unittest.TestCase):
    def test_bonus_strikes_and_spares_count_as_deliveries(self):
        perfect = {"rows": [{"frame": label, "strike": "X"} for label in [*range(1, 11), "10a", "10b"]]}
        marks = compute_spare_session_metrics([perfect] * 3)
        self.assertEqual(marks["frames_logged"], 30)
        self.assertEqual(marks["strikes"], 36)
        last = {"rows": [{"frame": "10", "strike": "X"}, {"frame": "10a", "strike": "7"},
                         {"frame": "10b", "spare": "/"}]}
        marks = compute_spare_session_metrics([last])
        self.assertEqual((marks["frames_logged"], marks["strikes"], marks["spares"]), (1, 1, 1))

    def test_only_distinct_numbered_frames_with_data_count(self):
        rows = [{"frame": "4", "notes": " "}, {"frame": "5", "board": None},
                {"frame": 0, "notes": "invalid"}, {"frame": 11, "notes": "invalid"},
                {"frame": 1, "split": True}, {"frame": "1", "board": 8},
                {"frame": "10a", "strike": "X"}]
        marks = compute_spare_session_metrics([{"rows": rows}])
        self.assertEqual((marks["frames_logged"], marks["strikes"], marks["splits"]), (1, 1, 1))

    def test_history_returns_corrected_counts_without_writing_saved_record(self):
        game = {"rows": [{"frame": "10", "spare": "/"}, {"frame": "10a", "strike": "X"}]}
        row = {"games_json": json.dumps([game]), "metrics_json": '{"frames_logged": 2, "strikes": 1, "spares": 1}'}
        session = row_to_spare_session(row)
        self.assertEqual(session["metrics"], {"frames_logged": 1, "strikes": 1, "spares": 1})
        self.assertEqual(json.loads(row["metrics_json"])["frames_logged"], 2)


if __name__ == "__main__":
    unittest.main()
