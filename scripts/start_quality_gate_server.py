"""Start StrikeIQ locally for the Playwright quality gate.

Copies the seeded SQLite database into a temporary directory so the suite
never writes to the committed app database, then serves the existing
stdlib app with no external secrets.
"""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SOURCE_DB = ROOT / "data" / "bowling_oil_patterns.sqlite"


def main() -> None:
    if not SOURCE_DB.exists():
        raise SystemExit(f"Database not found: {SOURCE_DB}")

    workdir = Path(tempfile.mkdtemp(prefix="strikeiq-quality-"))
    db_path = workdir / "bowling_oil_patterns.sqlite"
    video_dir = workdir / "lane_videos"
    shutil.copy2(SOURCE_DB, db_path)
    video_dir.mkdir()

    os.environ["HOST"] = os.environ.get("HOST", "127.0.0.1")
    os.environ["PORT"] = os.environ.get("PORT", "8765")
    os.environ["DB_PATH"] = str(db_path)
    os.environ["LANE_VIDEO_DIR"] = str(video_dir)
    os.environ.pop("OPENAI_API_KEY", None)

    sys.path.insert(0, str(ROOT))
    import app

    app.DB_PATH = db_path
    app.LANE_VIDEO_DIR = video_dir
    app.main()


if __name__ == "__main__":
    main()
