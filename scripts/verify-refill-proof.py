"""Check the signed refill comparison against Base Sepolia, independently of the runner."""
import json
import runpy
import sys
from pathlib import Path

shared = runpy.run_path(str(Path(__file__).with_name("verify-evidence.py")))
BASE, PROXY = shared["BASE"], shared["PROXY"]
rpc, receipt, require = shared["rpc"], shared["receipt"], shared["require"]
topic, balance = shared["topic"], shared["balance"]
matching_logs, padded = shared["matching_logs"], shared["padded"]
PAID, TRANSFER = shared["PAID"], shared["TRANSFER"]
CHANGED = topic("PlanChanged(uint8,uint64,address,uint128,uint64,uint64,uint64,uint64,uint128,bool)")
DEFERRED = topic("SlotDeferred(uint8,uint64,uint64,uint128,uint256)")
AMOUNT = 30 * 10**18
ZERO = "0x" + "0" * 64


def timestamp(block):
    return int(rpc(BASE, "eth_getBlockByNumber", [block, False])["timestamp"], 16)


def words(data):
    return [int(data[i:i + 64], 16) for i in range(2, len(data), 64)]


def slot_logs(vault, event, version, first, last):
    for block in range(int(first, 16), int(last, 16) + 1, 500):
        yield from rpc(BASE, "eth_getLogs", [{
            "address": vault, "topics": [event, ZERO, version, ZERO],
            "fromBlock": hex(block), "toBlock": hex(min(block + 499, int(last, 16))),
        }])


def verify(journal):
    require(int(rpc(BASE, "eth_chainId", []), 16) == 84532, "Expected Base Sepolia")
    vault, token, owner, recipient = (journal[key].lower() for key in ("vault", "token", "owner", "recipient"))
    require(len({vault, token, owner, recipient}) == 4, "Expected distinct addresses")
    require([case["timing"] for case in journal["cases"]] == ["inside", "after"], "Expected both refill cases")
    versions = []
    for case in journal["cases"]:
        timing = case["timing"]
        arm = receipt(BASE, case["arm"])
        plan = matching_logs(arm, vault, CHANGED)
        require(arm["from"].lower() == owner and len(plan) == 1 and plan[0]["topics"][1] == ZERO,
                "Expected the owner's family schedule")
        version = plan[0]["topics"][2]
        versions.append(int(version, 16))
        start, period, grace, window = (case[key] for key in ("start", "period", "grace", "window"))
        require(words(plan[0]["data"]) == [int(recipient, 16), AMOUNT, start, period, grace, window, AMOUNT, 1],
                "Schedule differs from journal")
        require(0 < grace < window < period, "Expected separate grace, deadline and next due date")

        refill = receipt(BASE, case["refill"])
        refill_block = refill["blockNumber"]
        age = timestamp(refill_block) - start
        require(grace <= age < window if timing == "inside" else window < age < period, "Refill timing failed")
        observed = case["observedThrough"]
        before = case["before"]
        require(int(arm["blockNumber"], 16) <= int(before, 16) < int(refill_block, 16) <= int(observed, 16),
                "Incorrect observation blocks")
        require(start + window + 60 <= timestamp(observed) < start + period, "Observation crosses the next slot or ends too early")
        require(balance(token, vault, before) == 0, "Vault was not empty before refill")
        deposits = matching_logs(refill, token, TRANSFER)
        require(any(log["topics"][1:] == ["0x" + padded(owner), "0x" + padded(vault)]
                    and int(log["data"], 16) == AMOUNT for log in deposits), "Refill transfer missing")

        deferred = list(slot_logs(vault, DEFERRED, version, arm["blockNumber"], before))
        require(any(words(log["data"]) == [AMOUNT, 0] for log in deferred), "No callback observed the empty vault")
        payments = list(slot_logs(vault, PAID, version, arm["blockNumber"], observed))
        if timing == "inside":
            require(len(payments) == 1, "Expected exactly one SlotPaid")
            payment = payments[0]
            require(words(payment["data"]) == [int(recipient, 16), AMOUNT, 1, 0], "Payment was not the capped catch-up")
            callback = receipt(BASE, payment["transactionHash"])
            require((callback.get("to") or "").lower() == PROXY, "Expected a network callback")
            require(int(refill_block, 16) <= int(payment["blockNumber"], 16)
                    and timestamp(payment["blockNumber"]) < start + window, "Callback landed outside the catch-up window")
            print(f"Inside window: one 30-token callback {payment['transactionHash']}")
        else:
            require(not payments, "Expired slot paid unexpectedly")
            print(f"After window: no payment for slot 0 through block {int(observed, 16)}")
        expected = AMOUNT if timing == "inside" else 0
        require(balance(token, recipient, observed) - balance(token, recipient, before) == expected, "Incorrect recipient balance delta")
        require(balance(token, vault, observed) == AMOUNT - expected, "Incorrect vault balance")
    require(versions[1] > versions[0], "Expected different schedule versions")


if __name__ == "__main__":
    verify(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig")))
