"""Export the creation bytecode from a fresh forge build for browser setup."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
contracts = {}
for name in ("CatchUpReactive", "CatchUpVault", "DemoToken"):
    artifact = root / "out" / f"{name}.sol" / f"{name}.json"
    contracts[name] = json.loads(artifact.read_text(encoding="utf-8"))["bytecode"]["object"]
(root / "web/src/creation-bytecode.json").write_text(
    json.dumps(contracts, indent=2) + "\n", encoding="utf-8"
)
