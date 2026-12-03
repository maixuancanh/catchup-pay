"""Verify payer inactivity and callback funding recovery against both testnets."""

import json
import runpy
import sys
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
common = runpy.run_path(str(ROOT / "scripts/verify-evidence.py"))
rpc, receipt, topic, padded, require, matching_logs = (
    common[key] for key in ("rpc", "receipt", "topic", "padded", "require", "matching_logs")
)
BASE, LASNA, PROXY, OMNI = (common[key] for key in ("BASE", "LASNA", "PROXY", "OMNI"))
late = sys.argv[1:] == ["after-expiry"]
if sys.argv[1:] and not late:
    raise SystemExit("Usage: verify-shared-outage.py [after-expiry]")
release = "shared-outage-late-v2" if late else "shared-outage-v2"
proof = json.loads((ROOT / f"evidence/{release}.json").read_text())
hub, scheduler, payer, vault, token = (proof[key].lower()
                                      for key in ("hub", "scheduler", "payer", "vault", "token"))
setup, repair, callback = (receipt(BASE, proof[key]) for key in ("payerSchedule", "repair", "callback"))
missed = hex(int(proof["missedBlock"]))
due = int(proof["due"])
amount = 30 * 10**18

require(setup["from"].lower() == payer and setup["to"].lower() == hub, "Unexpected payer setup")
require(repair["from"].lower() != payer and repair["to"].lower() == PROXY, "Unexpected operator repair")
require(callback["to"].lower() == PROXY, "The recovered callback did not use the official proxy")
require(int(setup["blockNumber"], 16) < int(missed, 16) < int(repair["blockNumber"], 16)
        <= int(callback["blockNumber"], 16), "The recovery timeline is out of order")
nonce_before = rpc(BASE, "eth_getTransactionCount", [payer, setup["blockNumber"]])
nonce_after = rpc(BASE, "eth_getTransactionCount", [payer, callback["blockNumber"]])
require(nonce_before == nonce_after, "The payer sent an intervening transaction")


def fee_debt(height):
    return int(rpc(BASE, "eth_call", [
        {"to": PROXY, "data": topic("debt(address)")[:10] + padded(hub)}, height
    ]), 16)


pre_repair_debt = fee_debt(missed)
require(pre_repair_debt > 0 and fee_debt(repair["blockNumber"]) == 0,
        "No positive-to-zero callback debt transition")
require(common["balance"](token, vault, missed) == 100 * 10**18, "Vault moved before repair")
require(common["balance"](token, vault, callback["blockNumber"]) == 70 * 10**18, "Wrong closing escrow")
require(common["balance"](token, payer, callback["blockNumber"]) == amount, "Wrong closing recipient balance")
payments = matching_logs(callback, vault, common["PAID"])
require(len(payments) == 1, "Expected one payout log")
payment = payments[0]
words = [int(payment["data"][i:i+64], 16) for i in range(2, len(payment["data"]), 64)]
require([int(word, 16) for word in payment["topics"][1:]] == [0, 1, int(late)]
        and words == [int(payer, 16), amount, int(not late), amount if late else 0], "Wrong payout fields")


def timestamp(tx):
    return int(rpc(BASE, "eth_getBlockByNumber", [tx["blockNumber"], False])["timestamp"], 16)


callback_time = timestamp(callback)
if late:
    expiry = receipt(BASE, proof["expiryCallback"])
    require(expiry["to"].lower() == PROXY and due + 480 <= timestamp(repair) <= timestamp(expiry) < due + 600
            <= callback_time < due + 660, "Wrong repair, expiry or next-period timing")
    skip = matching_logs(expiry, vault, topic("SlotsSkipped(uint8,uint64,uint64,uint64,uint8)"))
    require(len(skip) == 1 and [int(word, 16) for word in skip[0]["topics"][1:]] == [0, 1]
            and [int(skip[0]["data"][i:i+64], 16) for i in range(2, len(skip[0]["data"]), 64)] == [0, 0, 1],
            "Expected an explicit expiry of period zero")
    require(common["balance"](token, vault, expiry["blockNumber"]) == 100 * 10**18, "Expiry moved vault funds")
else:
    require(due + 60 <= callback_time < due + 480, "The marked payout did not land inside the catch-up window")

request_topic = "0xef94dbc611c4b95bf4b8ba34b413972180c2faf26fbb480befacedd83e07b133"
request_selector = topic("reconcileActive(address,uint256)")[2:10]
delivered = rpc(BASE, "eth_getTransactionByHash", [proof["callback"]])
relay = delivered["from"]
blocked_checks = []
expected_error = topic("InDebt(address,uint256)")[:10] + padded(hub) + f"{pre_repair_debt:064x}"
for attempt in proof["requestsDuringOutage"]:
    source = receipt(LASNA, attempt["hash"])
    for log in matching_logs(source, OMNI, request_topic):
        if log["topics"][2][2:] != padded(scheduler) or log["topics"][3][2:] != padded(hub):
            continue
        original_payload = request_selector + "0" * 64
        if original_payload not in log["data"]:
            continue
        call = {"from": relay, "to": PROXY, "data": "0x8d1f0fa1" +
                log["data"][2:].replace(original_payload, request_selector + padded(scheduler), 1)}
        request = Request(BASE, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_call",
                                                "params": [call, missed]}).encode(),
                          headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=20) as response:
            result = json.load(response)
        error = result.get("error")
        if error and error.get("data") == expected_error:
            blocked_checks.append({"lasnaReaction": attempt["hash"], "atBaseBlock": int(missed, 16),
                                   "historicalProxyCallError": error})
        if blocked_checks:
            break
require(blocked_checks, "Could not reproduce a requested callback being blocked at the pre-repair Base block")
payload_prefix = request_selector + padded(scheduler)
payload_start = delivered["input"].index(payload_prefix) + len(payload_prefix)
payload_time = delivered["input"][payload_start:payload_start + 64]
matching_requests = rpc(LASNA, "eth_getLogs", [{
    "address": OMNI, "fromBlock": proof["requestsDuringOutage"][0]["block"],
    "toBlock": hex(min(int(rpc(LASNA, "eth_blockNumber", []), 16),
                      int(proof["requestsDuringOutage"][-1]["block"], 16) + (1000 if late else 600))),
    "topics": [request_topic, f"0x{84532:064x}", "0x" + padded(scheduler), "0x" + padded(hub)],
}])
matching_requests = [log for log in matching_requests
                     if request_selector + "0" * 64 + payload_time in log["data"].lower()]
require(len(matching_requests) == 1, "Could not uniquely link the live callback to its Lasna request")
reaction_hash = matching_requests[0]["transactionHash"]
receipt(LASNA, reaction_hash)
reaction_input = rpc(LASNA, "eth_getTransactionByHash", [reaction_hash])["input"]
reaction_words = [reaction_input[i:i+64] for i in range(10, len(reaction_input), 64)]
origin_hash = "0x" + reaction_words[12]
origin = receipt(LASNA, origin_hash)
require(int(origin["blockNumber"], 16) == int(reaction_words[9], 16)
        and any(int(log["logIndex"], 16) == int(reaction_words[13], 16)
                for log in matching_logs(origin, common["CRON_EMITTER"], common["CRON10"])),
        "The recovered request does not reference a matching Cron10 event")
result = {"payerNonceAtSetupAndPayout": int(nonce_before, 16),
          "missedBlock": int(missed, 16), "proxyDebtWeiBefore": fee_debt(missed),
          "repair": proof["repair"], "callback": proof["callback"], "callbackTimestamp": callback_time,
          "paidTEST": 30, "blockedChecks": blocked_checks, "cronOrigin": origin_hash,
          "recoveryReaction": reaction_hash}
output = json.dumps(result, indent=2)
if late:
    result["expiryCallback"] = proof["expiryCallback"]
    result["paidSlot"] = 1
    output = json.dumps(result, indent=2)
(ROOT / f"evidence/{release}-verification.json").write_text(output + "\n", encoding="utf-8")
print(output)
