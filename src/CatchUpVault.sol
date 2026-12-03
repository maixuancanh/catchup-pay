// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Holds one payer's ERC-20 and reconciles at most one slot of each plan per callback.
contract CatchUpVault is AbstractCallback {
    using SafeERC20 for IERC20;

    uint8 public constant FAMILY = 0;
    uint8 public constant SERVICE = 1;
    uint64 public constant NO_SLOT = type(uint64).max;

    enum SlotState {
        Inactive,
        NotDue,
        OnTime,
        CatchUp,
        Expired,
        BudgetExceeded,
        Paid,
        Skipped,
        InsufficientFunds,
        PriorityBlocked
    }

    enum SkipReason {
        Superseded,
        Expired,
        BudgetExceeded
    }

    struct Plan {
        uint64 version;
        address recipient;
        uint128 amount;
        uint64 start;
        uint64 period;
        uint64 grace;
        uint64 catchUpWindow;
        uint128 catchUpRemaining;
        bool active;
        uint64 nextSlot;
        bool lastSettledPaid;
    }

    error InvalidAddress();
    error InvalidPlanId(uint8 planId);
    error InvalidPlan();
    error PlanInactive(uint8 planId);
    error OwnerOnly();

    event PlanChanged(
        uint8 indexed planId,
        uint64 indexed version,
        address recipient,
        uint128 amount,
        uint64 start,
        uint64 period,
        uint64 grace,
        uint64 catchUpWindow,
        uint128 catchUpRemaining,
        bool active
    );
    event PlanCancelled(uint8 indexed planId, uint64 indexed version);
    event SlotsSkipped(
        uint8 indexed planId, uint64 indexed version, uint64 firstSlot, uint64 lastSlot, SkipReason reason
    );
    event SlotPaid(
        uint8 indexed planId,
        uint64 indexed version,
        uint64 indexed slot,
        address recipient,
        uint128 amount,
        bool caughtUp,
        uint128 catchUpRemaining
    );
    event SlotDeferred(
        uint8 indexed planId, uint64 indexed version, uint64 indexed slot, uint128 amount, uint256 available
    );

    IERC20 public immutable token;
    address public immutable owner;
    Plan[2] private _plans;

    constructor(IERC20 paymentToken, address payer, address callbackProxy, address reactiveSender)
        payable
        AbstractCallback(IPayable(payable(callbackProxy)), reactiveSender)
    {
        if (
            address(paymentToken).code.length == 0 || payer == address(0) || callbackProxy == address(0)
                || reactiveSender == address(0)
        ) revert InvalidAddress();
        token = paymentToken;
        owner = payer;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OwnerOnly();
        _;
    }

    function setPlan(
        uint8 planId,
        address recipient,
        uint128 amount,
        uint64 start,
        uint64 period,
        uint64 grace,
        uint64 catchUpWindow,
        uint128 catchUpBudget
    ) external onlyOwner {
        Plan storage plan = _plan(planId);
        if (recipient == address(0) || recipient == address(this)) revert InvalidAddress();
        if (amount == 0 || start < block.timestamp || grace == 0 || grace >= period) revert InvalidPlan();
        // A replacement cannot recreate a due time that the current version could already have paid.
        if (plan.version != 0 && start == block.timestamp) revert InvalidPlan();
        if (catchUpWindow == 0 ? catchUpBudget != 0 : catchUpWindow <= grace) revert InvalidPlan();

        _plans[planId] = Plan({
            version: plan.version + 1,
            recipient: recipient,
            amount: amount,
            start: start,
            period: period,
            grace: grace,
            catchUpWindow: catchUpWindow,
            catchUpRemaining: catchUpBudget,
            active: true,
            nextSlot: 0,
            lastSettledPaid: false
        });
        _emitPlan(planId);
    }

    function cancelPlan(uint8 planId) external onlyOwner {
        Plan storage plan = _plan(planId);
        if (!plan.active) revert PlanInactive(planId);
        plan.active = false;
        ++plan.version;
        emit PlanCancelled(planId, plan.version);
        _emitPlan(planId);
    }

    function withdraw(address recipient, uint256 amount) external onlyOwner {
        if (recipient == address(0) || recipient == address(this)) revert InvalidAddress();
        token.safeTransfer(recipient, amount);
    }

    /// @notice Settles outstanding proxy debt from the vault's native callback fee balance.
    function coverDebt() external {
        _coverDebt();
    }

    function getPlan(uint8 planId) external view returns (Plan memory) {
        return _plan(planId);
    }

    /// @notice Re-emits both authoritative configurations without changing either plan.
    function requestSnapshot() external onlyOwner {
        _snapshot();
    }

    /// @notice Scheduler fallback when a configuration event may have been missed.
    function syncSnapshot(address reactiveSender) external onlyServiceProvider onlyCallbackSender(reactiveSender) {
        _snapshot();
    }

    function preview(uint8 planId) external view returns (uint64 slot, uint256 due, SlotState state) {
        Plan storage plan = _plan(planId);
        (slot, due, state) = _inspect(plan);
        if (!_isPayable(state)) return (slot, due, state);

        uint256 available = token.balanceOf(address(this));
        if (planId == SERVICE) {
            Plan storage family = _plans[FAMILY];
            (,, SlotState familyState) = _inspect(family);
            if (_isPayable(familyState)) {
                if (available < family.amount) return (slot, due, SlotState.PriorityBlocked);
                available -= family.amount;
            }
        }
        if (available < plan.amount) state = SlotState.InsufficientFunds;
    }

    /// @notice Rechecks an authenticated schedule prediction against the exact current Base slots.
    /// @dev An absent or stale family slot still blocks service if a family payment is due.
    function reconcile(
        address reactiveSender,
        uint64 expectedFamilyVersion,
        uint64 expectedServiceVersion,
        uint64 familySlot,
        uint64 serviceSlot
    ) external onlyServiceProvider onlyCallbackSender(reactiveSender) {
        if (_settle(FAMILY, expectedFamilyVersion, familySlot)) return;
        _settle(SERVICE, expectedServiceVersion, serviceSlot);
    }

    /// @dev Returns true when a currently payable slot is left outstanding.
    function _settle(uint8 planId, uint64 expectedVersion, uint64 expectedSlot) private returns (bool) {
        Plan storage plan = _plans[planId];
        (uint64 slot,, SlotState state) = _inspect(plan);
        bool payableSlot = _isPayable(state);
        if (expectedVersion != plan.version || expectedSlot == NO_SLOT || expectedSlot != slot) return payableSlot;
        if (!payableSlot && state != SlotState.Expired && state != SlotState.BudgetExceeded) return false;

        if (slot > plan.nextSlot) {
            emit SlotsSkipped(planId, plan.version, plan.nextSlot, slot - 1, SkipReason.Superseded);
            plan.nextSlot = slot;
            plan.lastSettledPaid = false;
        }

        if (!payableSlot) {
            SkipReason reason = state == SlotState.Expired ? SkipReason.Expired : SkipReason.BudgetExceeded;
            plan.nextSlot = slot + 1;
            plan.lastSettledPaid = false;
            emit SlotsSkipped(planId, plan.version, slot, slot, reason);
            return false;
        }

        uint256 available = token.balanceOf(address(this));
        if (available < plan.amount) {
            emit SlotDeferred(planId, plan.version, slot, plan.amount, available);
            return true;
        }

        bool caughtUp = state == SlotState.CatchUp;
        if (caughtUp) plan.catchUpRemaining -= plan.amount;
        plan.nextSlot = slot + 1;
        plan.lastSettledPaid = true;
        token.safeTransfer(plan.recipient, plan.amount);
        emit SlotPaid(planId, plan.version, slot, plan.recipient, plan.amount, caughtUp, plan.catchUpRemaining);
        return false;
    }

    function _inspect(Plan storage plan) private view returns (uint64 slot, uint256 due, SlotState state) {
        if (!plan.active) return (NO_SLOT, 0, SlotState.Inactive);
        if (block.timestamp < plan.start) return (NO_SLOT, plan.start, SlotState.NotDue);

        uint256 elapsed = block.timestamp - plan.start;
        uint256 age = elapsed % plan.period;
        // The Base header timestamp fits in uint64 and period is at least two seconds.
        slot = uint64(elapsed / plan.period);
        due = block.timestamp - age;
        if (slot < plan.nextSlot) return (slot, due, plan.lastSettledPaid ? SlotState.Paid : SlotState.Skipped);
        if (age < plan.grace) return (slot, due, SlotState.OnTime);
        if (age >= plan.catchUpWindow) return (slot, due, SlotState.Expired);
        if (plan.catchUpRemaining < plan.amount) return (slot, due, SlotState.BudgetExceeded);
        return (slot, due, SlotState.CatchUp);
    }

    function _isPayable(SlotState state) private pure returns (bool) {
        return state == SlotState.OnTime || state == SlotState.CatchUp;
    }

    function _plan(uint8 planId) private view returns (Plan storage) {
        if (planId > SERVICE) revert InvalidPlanId(planId);
        return _plans[planId];
    }

    function _snapshot() private {
        _emitPlan(FAMILY);
        _emitPlan(SERVICE);
    }

    function _emitPlan(uint8 planId) private {
        Plan storage plan = _plans[planId];
        emit PlanChanged(
            planId,
            plan.version,
            plan.recipient,
            plan.amount,
            plan.start,
            plan.period,
            plan.grace,
            plan.catchUpWindow,
            plan.catchUpRemaining,
            plan.active
        );
    }
}
