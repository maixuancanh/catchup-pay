// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {CatchUpHub} from "../src/CatchUpHub.sol";
import {CatchUpSharedReactive} from "../src/CatchUpSharedReactive.sol";
import {CatchUpVault} from "../src/CatchUpVault.sol";
import {OmniSystemRecording} from "./CatchUpReactive.t.sol";

contract CatchUpSharedTest is Test {
    address private constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address private constant CRON = 0x0000000000000000000000000000000000fffFfF;
    address private constant PROXY = address(0x1234);
    uint256 private constant FAST = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 private constant SLOW = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    address private payerA = makeAddr("payer A");
    address private payerB = makeAddr("payer B");
    address private family = makeAddr("family");
    address private service = makeAddr("service");
    address private other = makeAddr("other");
    CatchUpHub private hub;
    CatchUpSharedReactive private scheduler;
    OmniSystemRecording private omni = OmniSystemRecording(SYSTEM);
    uint256 private originBlock;

    function setUp() public {
        vm.warp(1000);
        vm.etch(SYSTEM, address(new OmniSystemRecording()).code);
        scheduler = new CatchUpSharedReactive(address(this));
        hub = new CatchUpHub(PROXY, address(scheduler));
        scheduler.configureHub(address(hub));
    }

    function testSharedSchedulerPaysIndependentWalletDuringPauseAndRecoversLatestSlot() public {
        vm.recordLogs();
        vm.startPrank(payerA);
        hub.claimTestCredit();
        hub.setPaused(true);
        _plan(0, family, 30 ether);
        _plan(1, service, 20 ether);
        vm.stopPrank();
        vm.startPrank(payerB);
        hub.claimTestCredit();
        _plan(0, other, 10 ether);
        vm.stopPrank();
        _relay(vm.getRecordedLogs());
        assertTrue(scheduler.active());

        vm.warp(1100);
        _tick(FAST);
        _deliver();
        assertEq(hub.token().balanceOf(family), 0);
        assertEq(hub.token().balanceOf(other), 10 ether);

        vm.startPrank(payerA);
        hub.cancelPlan(1);
        hub.setPaused(false);
        vm.stopPrank();
        vm.warp(1160);
        _tick(FAST);
        _deliver();
        _deliver();
        assertEq(hub.token().balanceOf(family), 30 ether);
        assertEq(hub.token().balanceOf(service), 0);
        assertEq(hub.token().balanceOf(other), 10 ether);
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerA))), 70 ether);
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerB))), 90 ether);
    }

    function testCreditAndWithdrawAreIsolated() public {
        vm.prank(payerA);
        hub.claimTestCredit();
        vm.expectRevert(CatchUpHub.AlreadyClaimed.selector);
        vm.prank(payerA);
        hub.claimTestCredit();
        vm.expectRevert(CatchUpHub.NoVault.selector);
        vm.prank(payerB);
        hub.withdraw(1 ether);
        vm.prank(payerB);
        hub.claimTestCredit();
        vm.prank(payerB);
        hub.withdraw(10 ether);
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerA))), 100 ether);
        assertEq(hub.token().balanceOf(payerB), 10 ether);
        CatchUpVault vaultA = hub.vaultOf(payerA);
        vm.expectRevert();
        vm.prank(payerB);
        vaultA.withdraw(payerB, 1 ether);
    }

    function testIdleFallbackRepairsMissedActivityAndStaleCallbackCannotSettle() public {
        vm.prank(payerA);
        hub.claimTestCredit();
        vm.prank(payerA);
        _plan(0, family, 30 ether);
        _tick(SLOW);
        vm.warp(1100);
        _deliver();
        assertEq(hub.token().balanceOf(family), 0);
        vm.recordLogs();
        _tick(SLOW);
        _deliver();
        _relay(vm.getRecordedLogs());
        assertTrue(scheduler.active());
        assertEq(hub.token().balanceOf(family), 30 ether);
    }

    function testWaitsForDueTimeAndRecoversWithoutPayerTransaction() public {
        vm.recordLogs();
        vm.startPrank(payerA);
        hub.claimTestCredit();
        _plan(0, family, 30 ether);
        _plan(1, service, 20 ether);
        hub.cancelPlan(1);
        vm.stopPrank();
        _relay(vm.getRecordedLogs());
        assertEq(scheduler.nextCheck(), 1100);
        _tick(FAST);
        assertEq(omni.requestCount(), 0);

        vm.warp(1100);
        _tick(FAST); // Delivery is interrupted. No acknowledgement reaches Lasna.
        vm.warp(1160);
        vm.recordLogs();
        _tick(FAST);
        _deliver();
        _relay(vm.getRecordedLogs());
        assertEq(hub.token().balanceOf(family), 30 ether);
        assertEq(hub.token().balanceOf(service), 0);
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerA))), 70 ether);
        assertEq(scheduler.nextCheck(), 1340);
        vm.warp(1170);
        _tick(FAST);
        assertEq(omni.requestCount(), 2);
    }

    function testExpiredPeriodIsRecordedWithoutPayment() public {
        vm.recordLogs();
        vm.startPrank(payerA);
        hub.claimTestCredit();
        _plan(0, family, 30 ether);
        vm.stopPrank();
        _relay(vm.getRecordedLogs());
        vm.warp(1280);
        vm.recordLogs();
        _tick(FAST);
        _deliver();
        _relay(vm.getRecordedLogs());
        CatchUpVault vault = hub.vaultOf(payerA);
        assertEq(uint256(vault.getPlan(0).nextSlot), 1);
        (, , CatchUpVault.SlotState outcome) = vault.preview(0);
        assertEq(uint256(outcome), uint256(CatchUpVault.SlotState.Skipped));
        assertEq(hub.token().balanceOf(family), 0);
        assertEq(hub.token().balanceOf(address(vault)), 100 ether);
        assertEq(scheduler.nextCheck(), 1340);

        vm.warp(1340);
        vm.recordLogs();
        _tick(FAST);
        _deliver();
        _relay(vm.getRecordedLogs());
        assertEq(uint256(vault.getPlan(0).nextSlot), 2);
        assertEq(hub.token().balanceOf(family), 30 ether);
        assertEq(hub.token().balanceOf(address(vault)), 70 ether);
    }

    function testThreeWalletsSettleOnTimeCatchUpAndExpiryIndependently() public {
        address payerC = makeAddr("payer C");
        vm.recordLogs();
        vm.startPrank(payerA);
        hub.claimTestCredit();
        hub.setPaused(true);
        _plan(0, family, 30 ether);
        _plan(1, service, 20 ether);
        hub.cancelPlan(1);
        vm.stopPrank();
        vm.startPrank(payerB);
        hub.claimTestCredit();
        hub.setPaused(true);
        _plan(0, service, 30 ether);
        vm.stopPrank();
        vm.startPrank(payerC);
        hub.claimTestCredit();
        _plan(0, other, 30 ether);
        vm.stopPrank();
        _relay(vm.getRecordedLogs());

        vm.warp(1100);
        vm.recordLogs();
        _tick(FAST);
        _deliver();
        _relay(vm.getRecordedLogs());
        assertEq(hub.token().balanceOf(other), 30 ether);
        assertEq(hub.token().balanceOf(family), 0);
        assertEq(hub.token().balanceOf(service), 0);

        vm.warp(1164);
        vm.recordLogs();
        vm.prank(payerA);
        hub.setPaused(false);
        _relay(vm.getRecordedLogs());
        _tick(FAST);
        _deliver();
        _deliver();
        assertEq(hub.token().balanceOf(family), 30 ether);
        assertEq(hub.token().balanceOf(service), 0);

        vm.warp(1282);
        vm.recordLogs();
        vm.prank(payerB);
        hub.setPaused(false);
        _relay(vm.getRecordedLogs());
        _tick(FAST);
        _deliver();
        CatchUpVault vaultB = hub.vaultOf(payerB);
        (, , CatchUpVault.SlotState outcome) = vaultB.preview(0);
        assertEq(uint256(outcome), uint256(CatchUpVault.SlotState.Skipped));
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerA))), 70 ether);
        assertEq(hub.token().balanceOf(address(vaultB)), 100 ether);
        assertEq(hub.token().balanceOf(address(hub.vaultOf(payerC))), 70 ether);
        assertEq(hub.token().balanceOf(other), 30 ether);
        assertEq(hub.token().balanceOf(service), 0);
    }

    function testEightPayersSettleWithinCallbackLimitAndNinthCanJoinAfterPause() public {
        vm.recordLogs();
        for (uint160 i = 1; i <= 8; ++i) {
            vm.startPrank(address(0x1000 + i));
            hub.claimTestCredit();
            _plan(0, family, 30 ether);
            _plan(1, service, 20 ether);
            vm.stopPrank();
        }
        vm.prank(payerA);
        hub.claimTestCredit();
        vm.expectRevert(CatchUpHub.CapacityReached.selector);
        vm.prank(payerA);
        _plan(0, other, 10 ether);
        _relay(vm.getRecordedLogs());
        vm.warp(1100);
        _tick(FAST);
        uint256 callbackGas = omni.gasLimit() - 150_000;
        vm.prank(PROXY);
        hub.reconcileActive{gas: callbackGas}(address(scheduler), block.timestamp);
        assertEq(hub.token().balanceOf(family), 240 ether);
        assertEq(hub.token().balanceOf(service), 160 ether);
        vm.prank(address(0x1001));
        hub.setPaused(true);
        assertEq(hub.activePayerCount(), 7);
        vm.prank(payerA);
        hub.setPlan(0, other, 10 ether, 1200, 240, 45, 0, 0);
        assertEq(hub.activePayerCount(), 8);
    }

    function _plan(uint8 id, address recipient, uint128 amount) private {
        hub.setPlan(id, recipient, amount, 1100, 240, 45, id == 0 ? 180 : 0, id == 0 ? amount : 0);
    }

    function _tick(uint256 topic) private {
        IReactive.LogRecord memory eventLog;
        eventLog.chainId = 5318007;
        eventLog.contractAddress = CRON;
        eventLog.topic0 = topic;
        vm.prank(SYSTEM);
        scheduler.react(eventLog);
    }

    function _deliver() private {
        bytes memory payload = omni.payload();
        uint256 tickTime;
        assembly { tickTime := mload(add(payload, 68)) }
        vm.prank(PROXY);
        hub.reconcileActive(address(scheduler), tickTime);
    }

    function _relay(Vm.Log[] memory logs) private {
        ++originBlock;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(hub) || logs[i].topics[0] != keccak256("NextCheck(uint256)")) continue;
            IReactive.LogRecord memory eventLog;
            eventLog.chainId = 84532;
            eventLog.contractAddress = address(hub);
            eventLog.topic0 = uint256(logs[i].topics[0]);
            eventLog.data = logs[i].data;
            eventLog.blockNumber = originBlock;
            eventLog.logIndex = i;
            vm.prank(SYSTEM);
            scheduler.react(eventLog);
        }
    }
}
