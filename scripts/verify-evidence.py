"""Verify the published CatchUp Pay recovery evidence against public RPCs."""

import json
import os
import re
import sys
from pathlib import Path
from urllib.request import Request, urlopen

from Crypto.Hash import keccak


def topic(signature):
    return "0x" + keccak.new(digest_bits=256, data=signature.encode()).hexdigest()


BASE = os.environ.get("BASE_RPC", "https://base-sepolia-rpc.publicnode.com")
LASNA = os.environ.get("LASNA_RPC", "https://lasna-rpc.rnk.dev")
TRANSFER = topic("Transfer(address,address,uint256)")
PAID = topic("SlotPaid(uint8,uint64,uint64,address,uint128,bool,uint128)")
CANCELLED = topic("PlanCancelled(uint8,uint64)")
PROXY = "0x476f44b11f5c942c58f4c8e3d0300e5710743585"
OMNI = "0x8888888888888888888888888888888888888888"
CRON_EMITTER = "0x0000000000000000000000000000000000ffffff"
CRON10 = "0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def rpc(endpoint, method, params):
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    request = Request(endpoint, data=payload.encode(), headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=20) as response:
        result = json.load(response)
    require("error" not in result and result.get("result") is not None, f"{method}: {result}")
    return result["result"]


def receipt(endpoint, tx_hash):
    require(re.fullmatch(r"0x[0-9a-fA-F]{64}", tx_hash), "Invalid transaction hash")
    record = rpc(endpoint, "eth_getTransactionReceipt", [tx_hash])
    require(record["status"] == "0x1", f"Transaction failed: {tx_hash}")
    return record


def matching_logs(record, address, signature):
    return [log for log in record["logs"]
            if log["address"].lower() == address and log["topics"] and log["topics"][0] == signature]


def padded(address):
    require(re.fullmatch(r"0x[0-9a-f]{40}", address), f"Invalid address: {address}")
    return address[2:].zfill(64)


def balance(token, holder, block):
    return int(rpc(BASE, "eth_call", [{"to": token, "data": "0x70a08231" + padded(holder)}, block]), 16)


def verify(evidence):
    require(int(rpc(BASE, "eth_chainId", []), 16) == 84532, "Expected Base Sepolia")
    require(int(rpc(LASNA, "eth_chainId", []), 16) == 5318007, "Expected Lasna")
    vault, token, family, service = (evidence[key].lower() for key in ("vault", "token", "family", "service"))
    require(len({vault, token, family, service}) == 4, "Use four distinct addresses")
    cancel = receipt(BASE, evidence["cancel"])
    cancellation = matching_logs(cancel, vault, CANCELLED)
    require(any(len(log["topics"]) == 3 and int(log["topics"][1], 16) == 1 for log in cancellation),
            "Expected cancellation of service plan")
    origin = receipt(LASNA, evidence["origin"])
    ticks = matching_logs(origin, CRON_EMITTER, CRON10)
    require(ticks, "Origin did not emit Cron10")
    reaction = receipt(LASNA, evidence["reaction"])
    require(any(log["address"].lower() == OMNI for log in reaction["logs"]), "Reaction has no Omni system logs")
    reaction_input = rpc(LASNA, "eth_getTransactionByHash", [evidence["reaction"]])["input"].lower()
    reaction_words = [reaction_input[offset:offset + 64] for offset in range(10, len(reaction_input), 64)]
    require(len(reaction_words) >= 14 and reaction_words[12] == evidence["origin"][2:].lower()
            and int(reaction_words[9], 16) == int(origin["blockNumber"], 16)
            and any(int(reaction_words[13], 16) == int(log["logIndex"], 16) for log in ticks),
            "Reaction calldata does not match the origin transaction and log")
    callback = receipt(BASE, evidence["callback"])
    require((callback.get("to") or "").lower() == PROXY, "Expected delivery through the official callback proxy")
    replay = receipt(BASE, evidence["repeatedCallback"]) if evidence.get("repeatedCallback") else None
    after = int(replay["blockNumber"], 16) if replay else int(evidence["afterBlock"])
    before = int(evidence["beforeBlock"])
    require(int(cancel["blockNumber"], 16) <= before < int(callback["blockNumber"], 16)
            < after, "Unexpected evidence block order")
    paid = matching_logs(callback, vault, PAID)
    require(len(paid) == 1 and int(paid[0]["topics"][1], 16) == 0, "Expected one payment for the family plan")
    slot = int(paid[0]["topics"][3], 16)
    require(slot == int(evidence["paidSlot"]), "Paid slot differs from the evidence index")
    reactive = "0x" + reaction_words[0][-40:]
    request_payload = (
        topic("reconcile(address,uint64,uint64,uint64,uint64)")[2:10]
        + padded("0x" + "0" * 40)
        + paid[0]["topics"][2][2:]
        + cancellation[0]["topics"][2][2:]
        + paid[0]["topics"][3][2:]
        + f"{2**64 - 1:064x}"
    )
    require(any(log["address"].lower() == OMNI and log["topics"][-1][2:] == padded(vault)
                and request_payload in log["data"].lower() for log in reaction["logs"] if log["topics"]),
            "Omni did not request this reconcile payload for the vault")
    delivered_input = rpc(BASE, "eth_getTransactionByHash", [evidence["callback"]])["input"].lower()
    delivered_payload = request_payload[:8] + padded(reactive) + request_payload[72:]
    require(delivered_payload in delivered_input, "Destination callback does not contain the requested reconcile payload")
    words = [paid[0]["data"][offset:offset + 64] for offset in range(2, len(paid[0]["data"]), 64)]
    require(len(words) == 4 and words[0] == padded(family) and int(words[1], 16) == 30 * 10**18
            and int(words[2], 16) == 1 and int(words[3], 16) == 0, "Incorrect catch-up payment")
    transfers = matching_logs(callback, token, TRANSFER)
    require(len(transfers) == 1 and transfers[0]["topics"][1:] == ["0x" + padded(vault), "0x" + padded(family)]
            and int(transfers[0]["data"], 16) == 30 * 10**18, "Incorrect Transfer")
    if replay:
        require((replay.get("to") or "").lower() == PROXY, "Expected replay through the official callback proxy")
        require(not matching_logs(replay, token, TRANSFER), "Repeated callback transferred tokens")
        require(not matching_logs(replay, vault, PAID), "Repeated callback emitted SlotPaid")
    for block, expected in [(hex(before), (100, 0, 0)), (callback["blockNumber"], (70, 30, 0)),
                            (hex(after), (70, 30, 0))]:
        actual = tuple(balance(token, holder, block) for holder in (vault, family, service))
        require(actual == tuple(x * 10**18 for x in expected), f"Incorrect balances at {block}: {actual}")
    print("Verified catch-up Transfer, canceled-service balance, and balances at a subsequent block.")
    print("Matched the Cron10 origin, Omni callback request and delivered payload.")


if __name__ == "__main__":
    try:
        verify(json.loads(Path(sys.argv[1]).read_text(encoding="utf8")))
    except (OSError, ValueError, KeyError, IndexError) as error:
        sys.exit(str(error))
