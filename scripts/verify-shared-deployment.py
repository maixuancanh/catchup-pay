"""Verify the shared deployment and measure its first two hours without active payers."""

import argparse
import json
import runpy
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
shared = runpy.run_path(str(ROOT / "scripts/verify-evidence.py"))
BASE, LASNA, OMNI, PROXY = (shared[key] for key in ("BASE", "LASNA", "OMNI", "PROXY"))
rpc, receipt, topic, require, padded = (
    shared[key] for key in ("rpc", "receipt", "topic", "require", "padded")
)


def block(network, height="latest"):
    tag = hex(height) if isinstance(height, int) else height
    result = rpc(network, "eth_getBlockByNumber", [tag, False])
    return int(result["number"], 16), int(result["timestamp"], 16)


def query(network, address, signature, argument="", height="latest"):
    tag = hex(height) if isinstance(height, int) else height
    return int(rpc(network, "eth_call", [
        {"to": address, "data": topic(signature)[:10] + argument}, tag
    ]), 16)


def fees(network, system, address, height):
    return {key: query(network, system, f"{key}(address)", padded(address), height)
            for key in ("reserves", "debt")}


def first_block_at(network, timestamp, start, end):
    while start < end:
        middle = (start + end) // 2
        if block(network, middle)[1] < timestamp:
            start = middle + 1
        else:
            end = middle
    return start


def verify(journal):
    hub, scheduler = journal["hub"].lower(), journal["scheduler"].lower()
    require(int(rpc(BASE, "eth_chainId", []), 16) == 84532, "Expected Base Sepolia")
    require(int(rpc(LASNA, "eth_chainId", []), 16) == 5318007, "Expected Lasna")
    steps = ((LASNA, "schedulerDeploy"), (BASE, "hubDeploy"), (LASNA, "reactiveFunding"),
             (BASE, "callbackFunding"), (LASNA, "link"))
    with ThreadPoolExecutor(max_workers=5) as pool:
        records = dict(zip((key for _, key in steps),
                           pool.map(lambda pair: receipt(pair[0], journal[pair[1]]), steps)))
    require(records["schedulerDeploy"]["contractAddress"].lower() == scheduler, "Wrong scheduler")
    require(records["hubDeploy"]["contractAddress"].lower() == hub, "Wrong hub")
    require(query(LASNA, scheduler, "hub()") == int(hub, 16), "Scheduler link differs")
    require(query(BASE, hub, "_CALLBACK_SENDER()") == int(scheduler, 16), "Hub sender differs")
    require(rpc(BASE, "eth_getCode", [hub, "latest"]) != "0x", "Hub has no code")
    require(rpc(LASNA, "eth_getCode", [scheduler, "latest"]) != "0x", "Scheduler has no code")
    base_head, _ = block(BASE)
    head, now = block(LASNA)
    start, since = block(LASNA, int(records["link"]["blockNumber"], 16))
    report = {
        "release": journal["release"], "hub": hub, "scheduler": scheduler,
        "chainIds": {"base": 84532, "lasna": 5318007},
        "transactions": {key: {"hash": journal[key], "block": int(record["blockNumber"], 16)}
                         for key, record in records.items()},
        "latest": {
            "baseBlock": base_head, "lasnaBlock": head, "lasnaTimestamp": now,
            "activePayers": query(BASE, hub, "activePayerCount()", height=base_head),
            "base": fees(BASE, PROXY, hub, base_head), "lasna": fees(LASNA, OMNI, scheduler, head),
        },
    }
    if now < since + 7200:
        report["idle"] = {"status": "pending", "secondsRemaining": since + 7200 - now}
        return report

    end = first_block_at(LASNA, since + 7200, start, head)
    _, until = block(LASNA, end)
    hub_block = int(records["hubDeploy"]["blockNumber"], 16)
    require(block(BASE, base_head)[1] > until, "Base has yet to reach the end of the measurement")
    base_start = first_block_at(BASE, since, hub_block, base_head)
    base_end = first_block_at(BASE, until + 1, base_start, base_head) - 1
    require(query(BASE, hub, "activePayerCount()", height=base_start - 1) == 0,
            "The hub already had an active payer when the measurement started")
    for height in range(base_start, base_end + 1, 10_000):
        events = rpc(BASE, "eth_getLogs", [{
            "address": hub, "topics": [topic("ActivityChanged(bool)")],
            "fromBlock": hex(height), "toBlock": hex(min(height + 9_999, base_end)),
        }])
        require(not any(int(event["data"], 16) for event in events), "Idle window included an active payer")
    before, after = fees(LASNA, OMNI, scheduler, start), fees(LASNA, OMNI, scheduler, end)
    cost = before["reserves"] - after["reserves"] + after["debt"] - before["debt"]
    require(cost >= 0, "Idle reserve increased. Check for deposits before reporting cost")
    report["idle"] = {
        "status": "pass" if cost * 3600 < 84_000_000_000_000_000 * (until - since) else "above-target",
        "lasnaBlocks": [start, end], "timestamps": [since, until], "baseBlocksChecked": [base_start, base_end],
        "before": before, "after": after, "costWei": cost,
        "lreactPerHour": cost * 3600 / (until - since) / 10**18,
    }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--journal", type=Path, default=ROOT / "broadcast/shared-testnet-recovery-v2.json")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    result = verify(json.loads(args.journal.read_text(encoding="utf-8-sig")))
    serialized = json.dumps(result, indent=2)
    if args.output:
        args.output.write_text(serialized + "\n", encoding="utf-8")
    print(serialized)
