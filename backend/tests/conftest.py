"""Shared test setup: an isolated cache and key file, so tests never touch real user data."""
import os
import sys
import tempfile
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="voxlate-test-"))
os.environ["YTT_CACHE_DIR"] = str(_TMP / "cache")
os.environ["YTT_ENV_FILE"] = str(_TMP / ".env")
os.environ.pop("ANTHROPIC_API_KEY", None)
os.environ.pop("ELEVENLABS_API_KEY", None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
