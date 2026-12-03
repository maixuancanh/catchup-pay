// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {CatchUpVault} from "../src/CatchUpVault.sol";
import {DemoToken} from "../src/DemoToken.sol";

contract CatchUpVaultTest is Test {
    uint8 internal constant FAMILY = 0;
    uint8 internal constant SERVICE = 1;
    uint64 internal constant NO_SLOT = type(uint64).max;
    uint64 internal constant START = 1_000;
    uint64 internal constant PERIOD = 100;
    uint64 internal constant GRACE = 10;
    uint64 internal constant WINDOW = 70;

    address internal constant PROXY = address(0x1234);
    address internal constant REACTIVE = address(0x2345);
    address internal constant FAMILY_RECIPIENT = address(0x3456);
    address internal constant SERVICE_RECIPIENT = address(0x4567);
    address internal constant NEW_RECIPIENT = address(0x5678);

    DemoToken internal token;
    CatchUpVault internal vault;

    function setUp() public {
        vm.warp(START - 1);
        token = new DemoToken(address(this), 1_000 ether);
        vault = new CatchUpVault(token, address(this), PROXY, REACTIVE);
        _setPlans(vault, 30 ether);
    }

    function testOnTimeBothPayAndBudgetIsUnchanged() public {
        token.transfer(address(vault), 100 ether);
        vm.warp(START);
        _reconcile(1, 1, 0, 0);

        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 20 ether);
        assertEq(token.balanceOf(address(vault)), 50 ether);
        assertEq(vault.getPlan(FAMILY).catchUpRemaining, 30 ether);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.Paid);
    }

    function testRecoveryPaysLatestOnlyAndRejectsDuplicate() public {
        token.transfer(address(vault), 100 ether);
        vm.warp(START + 40 * PERIOD + GRACE);
        vm.expectEmit(address(vault));
        emit CatchUpVault.SlotsSkipped(FAMILY, 1, 0, 39, CatchUpVault.SkipReason.Superseded);
        vm.expectEmit(address(vault));
        emit CatchUpVault.SlotPaid(FAMILY, 1, 40, FAMILY_RECIPIENT, 30 ether, true, 0);
        vm.expectEmit(address(vault));
        emit CatchUpVault.SlotsSkipped(SERVICE, 1, 0, 39, CatchUpVault.SkipReason.Superseded);
        vm.expectEmit(address(vault));
        emit CatchUpVault.SlotsSkipped(SERVICE, 1, 40, 40, CatchUpVault.SkipReason.Expired);
        _reconcile(1, 1, 40, 40);
        _reconcile(1, 1, 2, 2);
        _reconcile(1, 1, 40, 40);

        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
        assertEq(token.balanceOf(address(vault)), 70 ether);
        assertEq(vault.getPlan(FAMILY).catchUpRemaining, 0);
        assertEq(vault.getPlan(FAMILY).nextSlot, 41);
        assertEq(vault.getPlan(SERVICE).nextSlot, 41);
    }

    function testOldSlotCannotPayEvenWithOverlappingCatchUpWindow() public {
        vault.setPlan(FAMILY, FAMILY_RECIPIENT, 30 ether, START, PERIOD, GRACE, 150, 30 ether);
        token.transfer(address(vault), 100 ether);
        vm.warp(START + PERIOD + GRACE);
        _reconcile(2, 1, 0, NO_SLOT);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 0);

        _reconcile(2, 1, 1, NO_SLOT);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(vault.getPlan(FAMILY).nextSlot, 2);
    }

    function testDeadlineBoundaries() public {
        token.transfer(address(vault), 100 ether);
        _assertState(FAMILY, NO_SLOT, START, CatchUpVault.SlotState.NotDue);
        vm.warp(START);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.OnTime);
        vm.warp(START + GRACE - 1);
        _assertState(SERVICE, 0, START, CatchUpVault.SlotState.OnTime);
        vm.warp(START + GRACE);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.CatchUp);
        _assertState(SERVICE, 0, START, CatchUpVault.SlotState.Expired);
        vm.warp(START + WINDOW - 1);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.CatchUp);
        vm.warp(START + WINDOW);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.Expired);
        _reconcile(1, 1, 0, 0);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.Skipped);
        assertEq(token.balanceOf(address(vault)), 100 ether);
    }

    function testInsufficientCatchUpBudgetPreservesBudgetAndSkipsSlot() public {
        token.transfer(address(vault), 100 ether);
        vault.setPlan(FAMILY, FAMILY_RECIPIENT, 30 ether, START, PERIOD, GRACE, WINDOW, 29 ether);
        vm.warp(START + GRACE);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.BudgetExceeded);
        _reconcile(2, 1, 0, 0);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.Skipped);
        assertEq(vault.getPlan(FAMILY).catchUpRemaining, 29 ether);
        assertEq(token.balanceOf(address(vault)), 100 ether);
    }

    function testFamilyShortfallDefersServiceAndRetryUsesNewFunds() public {
        token.transfer(address(vault), 20 ether);
        vm.warp(START);
        _reconcile(1, 1, 0, 0);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.InsufficientFunds);
        _assertState(SERVICE, 0, START, CatchUpVault.SlotState.PriorityBlocked);
        assertEq(vault.getPlan(FAMILY).nextSlot, 0);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);

        token.transfer(address(vault), 30 ether);
        _reconcile(1, 1, 0, 0);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 20 ether);
    }

    function testServiceOnlyPayloadCannotBypassFamilyPriority() public {
        token.transfer(address(vault), 40 ether);
        vm.warp(START);
        _reconcile(1, 1, NO_SLOT, 0);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);

        _reconcile(1, 1, 0, 0);
        _assertState(SERVICE, 0, START, CatchUpVault.SlotState.InsufficientFunds);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
    }

    function testRefillOneSecondBeforeDeadlinePaysOnce() public {
        vault.cancelPlan(SERVICE);
        vm.warp(START + GRACE);
        _reconcile(1, 2, 0, NO_SLOT);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.InsufficientFunds);

        vm.warp(START + WINDOW - 1);
        token.transfer(address(vault), 100 ether);
        _reconcile(1, 2, 0, NO_SLOT);
        _reconcile(1, 2, 0, NO_SLOT);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
        assertEq(token.balanceOf(address(vault)), 70 ether);
    }

    function testRefillAtDeadlineDoesNotPayExpiredSlot() public {
        vault.cancelPlan(SERVICE);
        vm.warp(START + GRACE);
        _reconcile(1, 2, 0, NO_SLOT);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.InsufficientFunds);

        vm.warp(START + WINDOW);
        token.transfer(address(vault), 100 ether);
        _reconcile(1, 2, 0, NO_SLOT);
        _assertState(FAMILY, 0, START, CatchUpVault.SlotState.Skipped);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 0);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
        assertEq(token.balanceOf(address(vault)), 100 ether);
        assertEq(vault.getPlan(FAMILY).catchUpRemaining, 30 ether);
    }

    function testStaleVersionCannotPayNewRecipientOrBypassPriority() public {
        token.transfer(address(vault), 100 ether);
        vault.setPlan(FAMILY, NEW_RECIPIENT, 30 ether, START + 1, PERIOD, GRACE, WINDOW, 30 ether);
        vm.warp(START + 1);
        _reconcile(1, 1, 0, 0);
        assertEq(token.balanceOf(FAMILY_RECIPIENT), 0);
        assertEq(token.balanceOf(NEW_RECIPIENT), 0);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);

        _reconcile(2, 1, 0, 0);
        assertEq(token.balanceOf(NEW_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 20 ether);
    }

    function testCancelledServiceStaysUnpaidWithOldCallback() public {
        token.transfer(address(vault), 100 ether);
        vm.warp(START + PERIOD);
        vault.cancelPlan(SERVICE);
        _reconcile(1, 1, 1, 1);

        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
        assertEq(vault.getPlan(SERVICE).version, 2);
        _assertState(SERVICE, NO_SLOT, 0, CatchUpVault.SlotState.Inactive);
    }

    function testWrongActorCannotPayCancelConfigureWithdrawOrSync() public {
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), PROXY));
        vault.reconcile(REACTIVE, 1, 1, 0, 0);
        vm.expectRevert(
            abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, address(this), REACTIVE)
        );
        vm.prank(PROXY);
        vault.reconcile(address(this), 1, 1, 0, 0);

        vm.startPrank(FAMILY_RECIPIENT);
        vm.expectRevert(CatchUpVault.OwnerOnly.selector);
        vault.cancelPlan(SERVICE);
        vm.expectRevert(CatchUpVault.OwnerOnly.selector);
        vault.withdraw(FAMILY_RECIPIENT, 10 ether);
        vm.expectRevert(CatchUpVault.OwnerOnly.selector);
        vault.setPlan(SERVICE, FAMILY_RECIPIENT, 10 ether, START, PERIOD, GRACE, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, FAMILY_RECIPIENT, PROXY));
        vault.syncSnapshot(REACTIVE);
        vm.expectRevert(CatchUpVault.OwnerOnly.selector);
        vault.requestSnapshot();
        vm.stopPrank();
    }

    function testSnapshotContainsCurrentBudgetAndCancellation() public {
        token.transfer(address(vault), 100 ether);
        vm.warp(START + GRACE);
        vault.cancelPlan(SERVICE);
        _reconcile(1, 1, 0, 0);

        _expectSnapshot();
        vault.requestSnapshot();
        _expectSnapshot();
        vm.prank(PROXY);
        vault.syncSnapshot(REACTIVE);

        assertEq(token.balanceOf(FAMILY_RECIPIENT), 30 ether);
        assertEq(token.balanceOf(SERVICE_RECIPIENT), 0);
        assertEq(vault.getPlan(FAMILY).catchUpRemaining, 0);
    }

    function testProxyFeePaymentAndVaultDisbursementsUseSeparateBalances() public {
        vm.deal(address(vault), 1 ether);
        token.transfer(address(vault), 100 ether);
        vm.warp(START);
        _reconcile(1, 1, 0, 0);
        vault.withdraw(NEW_RECIPIENT, 10 ether);
        assertEq(address(vault).balance, 1 ether);
        assertEq(token.balanceOf(address(vault)), 40 ether);

        vm.prank(PROXY);
        vault.pay(0.5 ether);
        assertEq(address(vault).balance, 0.5 ether);
        assertEq(token.balanceOf(address(vault)), 40 ether);
    }

    function testOwnerCannotRecreateJustPaidSlotAtSameDueTimestamp() public {
        token.transfer(address(vault), 100 ether);
        vm.warp(START);
        _reconcile(1, 1, 0, NO_SLOT);
        vm.expectRevert(CatchUpVault.InvalidPlan.selector);
        vault.setPlan(FAMILY, NEW_RECIPIENT, 30 ether, START, PERIOD, GRACE, WINDOW, 30 ether);
        vault.setPlan(FAMILY, NEW_RECIPIENT, 30 ether, START + 1, PERIOD, GRACE, WINDOW, 30 ether);
        _assertState(FAMILY, NO_SLOT, START + 1, CatchUpVault.SlotState.NotDue);
    }

    function testTokenFailureRollsBackCursorAndBudget() public {
        FailingToken failingToken = new FailingToken();
        CatchUpVault guardedVault = new CatchUpVault(failingToken, address(this), PROXY, REACTIVE);
        _setPlans(guardedVault, 30 ether);
        failingToken.transfer(address(guardedVault), 100 ether);
        failingToken.refuseTransfers();
        vm.warp(START + PERIOD + GRACE);

        vm.expectRevert();
        vm.prank(PROXY);
        guardedVault.reconcile(REACTIVE, 1, 1, 1, 1);
        assertEq(guardedVault.getPlan(FAMILY).nextSlot, 0);
        assertEq(guardedVault.getPlan(FAMILY).catchUpRemaining, 30 ether);
    }

    function testFuzzDisbursementsRespectFundsAndCatchUpBudget(uint128 funds, uint128 budget, uint128 withdrawn)
        public
    {
        uint256 funded = bound(uint256(funds), 0, 1_000 ether);
        uint256 pulled = bound(uint256(withdrawn), 0, funded);
        uint128 allowed = uint128(bound(uint256(budget), 0, 180 ether));
        token.transfer(address(vault), funded);
        vault.withdraw(address(this), pulled);
        vault.setPlan(FAMILY, FAMILY_RECIPIENT, 30 ether, START, PERIOD, GRACE, WINDOW, allowed);

        for (uint64 slot; slot < 8; ++slot) {
            vm.warp(START + slot * PERIOD + GRACE);
            uint256 beforePayment = token.balanceOf(FAMILY_RECIPIENT);
            _reconcile(2, 1, slot, slot);
            uint256 afterPayment = token.balanceOf(FAMILY_RECIPIENT);
            assertLe(afterPayment - beforePayment, 30 ether);
            _reconcile(2, 1, slot, slot);
            assertEq(token.balanceOf(FAMILY_RECIPIENT), afterPayment);
        }

        uint256 familyPaid = token.balanceOf(FAMILY_RECIPIENT);
        uint256 servicePaid = token.balanceOf(SERVICE_RECIPIENT);
        assertLe(familyPaid, allowed);
        assertLe(familyPaid + servicePaid, funded - pulled);
        assertEq(familyPaid + servicePaid + token.balanceOf(address(vault)), funded - pulled);
        assertEq(familyPaid + vault.getPlan(FAMILY).catchUpRemaining, allowed);
    }

    function _setPlans(CatchUpVault target, uint128 budget) internal {
        target.setPlan(FAMILY, FAMILY_RECIPIENT, 30 ether, START, PERIOD, GRACE, WINDOW, budget);
        target.setPlan(SERVICE, SERVICE_RECIPIENT, 20 ether, START, PERIOD, GRACE, 0, 0);
    }

    function _expectSnapshot() internal {
        vm.expectEmit(address(vault));
        emit CatchUpVault.PlanChanged(FAMILY, 1, FAMILY_RECIPIENT, 30 ether, START, PERIOD, GRACE, WINDOW, 0, true);
        vm.expectEmit(address(vault));
        emit CatchUpVault.PlanChanged(SERVICE, 2, SERVICE_RECIPIENT, 20 ether, START, PERIOD, GRACE, 0, 0, false);
    }

    function _reconcile(uint64 familyVersion, uint64 serviceVersion, uint64 familySlot, uint64 serviceSlot) internal {
        vm.prank(PROXY);
        vault.reconcile(REACTIVE, familyVersion, serviceVersion, familySlot, serviceSlot);
    }

    function _assertState(uint8 planId, uint64 expectedSlot, uint256 expectedDue, CatchUpVault.SlotState expected)
        internal
        view
    {
        (uint64 slot, uint256 due, CatchUpVault.SlotState state) = vault.preview(planId);
        assertEq(slot, expectedSlot);
        assertEq(due, expectedDue);
        assertEq(uint8(state), uint8(expected));
    }
}

contract FailingToken is ERC20 {
    bool internal refusing;

    constructor() ERC20("Failing Token", "FAIL") {
        _mint(msg.sender, 100 ether);
    }

    function refuseTransfers() external {
        refusing = true;
    }

    function transfer(address recipient, uint256 amount) public override returns (bool) {
        if (refusing) return false;
        return super.transfer(recipient, amount);
    }
}
