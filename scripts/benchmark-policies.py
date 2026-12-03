"""Compare three recovery policies on the same synthetic two-period interruption."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Installment:
    plan: str
    slot: int
    amount: int


MISSED = tuple(Installment(plan, slot, amount) for plan, amount in (("Family", 30), ("Service", 20))
               for slot in (0, 1))
EXPECTED = {Installment("Family", 1, 30)}


def recover(policy):
    eligible = [item for item in MISSED if item.plan != "Service"]
    if policy == "skip":
        return set()
    if policy == "all":
        return set(eligible)
    if policy == "catchup":
        newest = max(eligible, key=lambda item: item.slot)
        return {newest} if newest.amount <= 30 else set()
    raise ValueError(policy)


if __name__ == "__main__":
    print("Policy,Family TEST,Service TEST,Vault TEST,Shortfall TEST,Excess TEST")
    for policy in ("skip", "all", "catchup"):
        paid = recover(policy)
        family = sum(item.amount for item in paid if item.plan == "Family")
        service = sum(item.amount for item in paid if item.plan == "Service")
        shortfall = sum(item.amount for item in EXPECTED - paid)
        excess = sum(item.amount for item in paid - EXPECTED)
        print(f"{policy},{family},{service},{100-family-service},{shortfall},{excess}")
    assert recover("catchup") == EXPECTED
