// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {CatchUpVault} from "../src/CatchUpVault.sol";
import {CatchUpReactive} from "../src/CatchUpReactive.sol";
import {DemoToken} from "../src/DemoToken.sol";
import {OmniSystemRecording} from "./CatchUpReactive.t.sol";

contract CatchUpRecoveryTest is Test {
    address private constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address private constant CRON = 0x0000000000000000000000000000000000fffFfF;
    address private constant PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;
    uint256 private constant CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 private constant LASNA = 5318007;
    uint256 private constant BASE = 84532;
    bytes32 private constant PLAN_CHANGED =
        keccak256("PlanChanged(uint8,uint64,address,uint128,uint64,uint64,uint64,uint64,uint128,bool)");
    bytes32 private constant SLOT_PAID = keccak256("SlotPaid(uint8,uint64,uint64,address,uint128,bool,uint128)");

    CatchUpReactive private scheduler;
    CatchUpVault private vault;
    DemoToken private token;
    OmniSystemRecording private omni = OmniSystemRecording(SYSTEM);
    address private family = makeAddr("family");
    address private service = makeAddr("service");
    uint256 private sourceBlock = 100;

    function testMissedPeriodsRecoverThroughOmniPayloadThenIgnoreReplay() public {
        _deploy();
        assertTrue(token.transfer(address(vault), 100 ether));

        vm.recordLogs();
        vault.setPlan(0, family, 30 ether, 1_040, 300, 30, 2 days, 30 ether);
        vault.setPlan(1, service, 20 ether, 1_040, 300, 30, 0, 0);
        _relayBaseLogs(vm.getRecordedLogs());

        vm.chainId(LASNA);
        scheduler.pause();
        vm.warp(1_345);
        vm.chainId(BASE);
        vault.cancelPlan(1);
        vm.warp(1_390);
        assertEq(token.balanceOf(address(vault)), 100 ether);

        vm.chainId(LASNA);
        scheduler.resume();
        _tick();
        assertEq(omni.recipient(), address(vault));
        vm.recordLogs();
        _deliver(omni.payload());
        _relayBaseLogs(vm.getRecordedLogs());

        _tick();
        bytes memory payload = omni.payload();
        assertEq(bytes4(payload), CatchUpVault.reconcile.selector);
        vm.recordLogs();
        _deliver(payload);
        _relayBaseLogs(vm.getRecordedLogs());
        _deliver(payload);
        uint256 callbackCount = omni.requestCount();
        vm.warp(1_415);
        _tick();
        assertEq(omni.requestCount(), callbackCount, "Acknowledged payment retries");

        assertEq(token.balanceOf(family), 30 ether);
        assertEq(token.balanceOf(service), 0);
        assertEq(token.balanceOf(address(vault)), 70 ether);
    }

    function testRefillBeforeDeadlineRetriesThroughOmniAndPaysOnce() public {
        _armAndDefer();
        vm.warp(1_100);
        token.transfer(address(vault), 30 ether);
        _tick();
        assertEq(omni.requestCount(), 3);
        bytes memory payload = omni.payload();
        _deliver(payload);
        _deliver(payload);
        assertEq(token.balanceOf(family), 30 ether);
        assertEq(token.balanceOf(address(vault)), 0);
    }

    function testRefillAfterDeadlineStaleOmniCallbackPaysNothing() public {
        _armAndDefer();
        vm.warp(1_161);
        token.transfer(address(vault), 30 ether);
        // Lasna tolerates slight clock skew. Base still enforces its precise deadline.
        _tick();
        assertEq(omni.requestCount(), 3);
        _deliver(omni.payload());
        assertEq(token.balanceOf(family), 0);
        assertEq(token.balanceOf(address(vault)), 30 ether);
        assertEq(uint8(vault.getPlan(0).nextSlot), 1);
    }

    function _deploy() private {
        vm.chainId(LASNA);
        vm.warp(1_000);
        vm.etch(SYSTEM, address(new OmniSystemRecording()).code);
        scheduler = new CatchUpReactive(address(this));
        vm.chainId(BASE);
        token = new DemoToken(address(this), 100 ether);
        vault = new CatchUpVault(token, address(this), PROXY, address(scheduler));
        vm.chainId(LASNA);
        scheduler.configureVault(address(vault));
        vm.chainId(BASE);
    }

    function _armAndDefer() private {
        _deploy();
        vm.recordLogs();
        vault.setPlan(0, family, 30 ether, 1_040, 300, 30, 120, 30 ether);
        _relayBaseLogs(vm.getRecordedLogs());
        vm.warp(1_080);
        _tick();
        vm.recordLogs();
        _deliver(omni.payload());
        _relayBaseLogs(vm.getRecordedLogs());
        _tick();
        assertEq(omni.requestCount(), 2);
        _deliver(omni.payload());
        (,, CatchUpVault.SlotState state) = vault.preview(0);
        assertEq(uint8(state), uint8(CatchUpVault.SlotState.InsufficientFunds));
    }

    function _deliver(bytes memory payload) private {
        bytes20 sender = bytes20(address(scheduler));
        for (uint256 index; index < sender.length; ++index) {
            payload[16 + index] = sender[index];
        }
        vm.chainId(BASE);
        vm.prank(PROXY);
        (bool success, bytes memory response) = address(vault).call(payload);
        assertTrue(success, string(response));
    }

    function _relayBaseLogs(Vm.Log[] memory logs) private {
        vm.chainId(LASNA);
        ++sourceBlock;
        for (uint256 index; index < logs.length; ++index) {
            Vm.Log memory entry = logs[index];
            if (entry.emitter != address(vault) || entry.topics.length == 0) continue;
            if (entry.topics[0] != PLAN_CHANGED && entry.topics[0] != SLOT_PAID) continue;
            IReactive.LogRecord memory record;
            record.chainId = BASE;
            record.contractAddress = entry.emitter;
            record.topic0 = uint256(entry.topics[0]);
            record.topic1 = uint256(entry.topics[1]);
            record.topic2 = uint256(entry.topics[2]);
            if (entry.topics.length > 3) record.topic3 = uint256(entry.topics[3]);
            record.blockNumber = sourceBlock;
            record.logIndex = index;
            record.opCode = entry.topics.length;
            record.data = entry.data;
            vm.prank(SYSTEM);
            scheduler.react(record);
        }
    }

    function _tick() private {
        vm.chainId(LASNA);
        IReactive.LogRecord memory record;
        record.chainId = LASNA;
        record.contractAddress = CRON;
        record.topic0 = CRON10;
        record.blockNumber = ++sourceBlock;
        record.opCode = 2;
        record.data = abi.encode(sourceBlock);
        vm.prank(SYSTEM);
        scheduler.react(record);
    }
}
