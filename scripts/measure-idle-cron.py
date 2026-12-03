"""Reproduce the historical Lasna Cron10 idle measurements using public RPC."""
import json
import runpy
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

here = Path(__file__).resolve().parent
shared = runpy.run_path(str(here / "verify-evidence.py"))
rpc, require = shared["rpc"], shared["require"]
lasna, omni = shared["LASNA"], shared["OMNI"]
scheduler = "0x33382eb637607a735b30885600839ab9af6aeb42"
word = shared["padded"](scheduler)
reserves = shared["topic"]("reserves(address)")[:10] + word


def measure(number):
    block = rpc(lasna, "eth_getBlockByNumber", [hex(number), True])
    reactions = [t for t in block["transactions"]
                 if t["to"] == omni and t["input"].startswith("0xcebbda8d" + word)]
    require(len(reactions) == 1, f"Expected one scheduler reaction at {number}")
    reaction = shared["receipt"](lasna, reactions[0]["hash"])
    require(not reaction["logs"], f"Reaction at {number} emitted logs")
    data = reactions[0]["input"][10:]
    words = [data[i:i + 64] for i in range(0, len(data), 64)]
    require(len(words) >= 14, "Missing origin reference")
    origin_tx = "0x" + words[12]
    origin = shared["receipt"](lasna, origin_tx)
    ticks = shared["matching_logs"](origin, shared["CRON_EMITTER"], shared["CRON10"])
    require(int(origin["blockNumber"], 16) == int(words[9], 16)
            and any(int(t["logIndex"], 16) == int(words[13], 16) for t in ticks), "Missing matching Cron10 log")
    before, after = (
        int(rpc(lasna, "eth_call", [{"to": omni, "data": reserves}, hex(height)]), 16)
        for height in (number - 1, number)
    )
    require(before > after, f"No reserve decrease at {number}")
    return {"block": number, "timestamp": int(block["timestamp"], 16), "origin": origin_tx,
            "reaction": reactions[0]["hash"], "beforeWei": str(before), "afterWei": str(after),
            "reserveDeltaWei": str(before - after)}


if __name__ == "__main__":
    require(int(rpc(lasna, "eth_chainId", []), 16) == 5318007, "Expected Lasna")
    with ThreadPoolExecutor(max_workers=3) as pool:
        samples = list(pool.map(measure, range(9481341, 9481382, 10)))
    print(json.dumps({"scheduler": scheduler,
                      "method": "Historical Cron10 reactions without emitted logs, reserve delta across each reaction block",
                      "samples": samples}, indent=2))
