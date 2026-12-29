"""Behavior tests for the OpenCode automatic advise and learn hooks."""

from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NODE_TEST = ROOT / "tests" / "unit" / "test_opencode_automation.mjs"


class OpenCodeAutomationTests(unittest.TestCase):
    """Run the native Node behavior tests for the plugin hooks."""

    @unittest.skipUnless(shutil.which("node"), "Automatic hook tests require Node.js")
    def test_automatic_opencode_plugin_behavior(self) -> None:
        result = subprocess.run(
            ["node", "--test", str(NODE_TEST)],
            cwd=ROOT,
            capture_output=True,
            check=False,
            text=True,
        )

        self.assertEqual(0, result.returncode, f"{result.stdout}\n{result.stderr}")


if __name__ == "__main__":
    unittest.main()
