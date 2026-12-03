// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {CatchUpReactive} from "../src/CatchUpReactive.sol";

contract OmniSystemRecording {
    mapping(bytes32 => bool) public subscriptions;
    uint256 public requestCount;
    uint256 public chainId;
    address public recipient;
    uint64 public gasLimit;
    bytes public payload;

    function subscribe(uint256 chain, address source, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external
    {
        subscriptions[keccak256(abi.encode(msg.sender, chain, source, topic0, topic1, topic2, topic3))] = true;
    }

    function unsubscribe(uint256 chain, address source, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external
    {
        delete subscriptions[keccak256(abi.encode(msg.sender, chain, source, topic0, topic1, topic2, topic3))];
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 calldata config) external {
        ++requestCount;
        chainId = config.chainId;
        recipient = config.recipient;
        gasLimit = config.gasLimit;
        payload = config.payload;
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }
}

contract CatchUpReactiveTest is Test {
    address private constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address private constant CRON_EMITTER = 0x0000000000000000000000000000000000fffFfF;
    address private constant VAULT = address(0xBA5E);
    uint256 private constant BASE = 84532;
    uint256 private constant LASNA = 5318007;
    uint256 private constant IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 private constant CRON = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 private constant IDLE_CRON = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
    uint256 private constant PLAN_CHANGED =
        uint256(keccak256("PlanChanged(uint8,uint64,address,uint128,uint64,uint64,uint64,uint64,uint128,bool)"));
    uint256 private constant SLOT_PAID =
        uint256(keccak256("SlotPaid(uint8,uint64,uint64,address,uint128,bool,uint128)"));
    uint64 private constant NO_SLOT = type(uint64).max;
    bytes4 private constant RECONCILE = bytes4(keccak256("reconcile(address,uint64,uint64,uint64,uint64)"));
    bytes4 private constant SYNC = bytes4(keccak256("syncSnapshot(address)"));

    CatchUpReactive private scheduler;
    OmniSystemRecording private omni = OmniSystemRecording(SYSTEM);

    function setUp() public {
        vm.chainId(LASNA);
        vm.warp(1_000);
        vm.etch(SYSTEM, address(new OmniSystemRecording()).code);
        scheduler = new CatchUpReactive(address(this));
        scheduler.configureVault(VAULT);
    }

    function testRegistersExactOmniFiltersAndPauseRemovesEveryFilter() public {
        assertTrue(_subscribed(BASE, VAULT, PLAN_CHANGED));
        assertTrue(_subscribed(BASE, VAULT, SLOT_PAID));
        assertTrue(_subscribed(LASNA, CRON_EMITTER, CRON));
        scheduler.pause();
        assertFalse(_subscribed(BASE, VAULT, PLAN_CHANGED));
        assertFalse(_subscribed(BASE, VAULT, SLOT_PAID));
        assertFalse(_subscribed(LASNA, CRON_EMITTER, CRON));
        _tick();
        assertEq(omni.requestCount(), 0);

        scheduler.resume();
        assertTrue(_subscribed(BASE, VAULT, PLAN_CHANGED));
        assertTrue(_subscribed(BASE, VAULT, SLOT_PAID));
        assertTrue(_subscribed(LASNA, CRON_EMITTER, CRON));
        _expectSnapshot();
    }

    function testRejectsAnUntrustedReactCaller() public {
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM));
        scheduler.react(_cron());
    }

    function testIdleCronKeepsSnapshotRepairAndActivePlanRestoresFastCron() public {
        _expectSnapshot();
        _react(_plan(0, 0, 10, 0, false));
        assertFalse(scheduler.idleCron());
        _react(_plan(1, 0, 10, 1, false));
        assertTrue(scheduler.idleCron());
        assertFalse(_subscribed(LASNA, CRON_EMITTER, CRON));
        assertTrue(_subscribed(LASNA, CRON_EMITTER, IDLE_CRON));
        assertTrue(_subscribed(BASE, VAULT, PLAN_CHANGED));

        vm.warp(1_401);
        _tick();
        assertEq(omni.requestCount(), 1);
        IReactive.LogRecord memory slowTick = _cron();
        slowTick.topic0 = IDLE_CRON;
        _react(slowTick);
        assertEq(omni.requestCount(), 2);
        assertEq(bytes4(omni.payload()), SYNC);

        _react(_plan(0, 1, 11, 0, true));
        assertFalse(scheduler.idleCron());
        assertTrue(_subscribed(LASNA, CRON_EMITTER, CRON));
        assertFalse(_subscribed(LASNA, CRON_EMITTER, IDLE_CRON));
        _react(slowTick);
        assertEq(omni.requestCount(), 2);
        _tick();
        assertEq(omni.requestCount(), 3);
        assertEq(bytes4(omni.payload()), RECONCILE);
    }

    function testPausingIdleSchedulerRemovesSlowCronAndResumeStartsFast() public {
        _expectSnapshot();
        _react(_plan(0, 0, 10, 0, false));
        _react(_plan(1, 0, 10, 1, false));
        scheduler.pause();
        assertFalse(_subscribed(LASNA, CRON_EMITTER, IDLE_CRON));
        scheduler.resume();
        assertFalse(scheduler.idleCron());
        assertTrue(_subscribed(LASNA, CRON_EMITTER, CRON));
        _tick();
        assertEq(bytes4(omni.payload()), SYNC);
    }

    function testIgnoresUnrelatedRecordsDeliveredByOmni() public {
        IReactive.LogRecord memory record = _plan(0, 4, 12, 0, true);
        record.contractAddress = address(3);
        _react(record);
        record.contractAddress = VAULT;
        record.chainId = LASNA;
        _react(record);
        record.chainId = BASE;
        record.opCode = 1;
        _react(record);
        _expectSnapshot();
        IReactive.LogRecord memory cronRecord = _cron();
        cronRecord.contractAddress = VAULT;
        _react(cronRecord);
        _tick();
        assertEq(omni.requestCount(), 1);
    }

    function testRoutesOnlyLatestSlotPerPlanInSingleTypedOmniCallback() public {
        vm.warp(1_390);
        _expectSnapshot();
        _react(_plan(1, 7, 11, 1, true));
        _react(_plan(0, 3, 11, 0, true));
        vm.warp(1_410);
        _tick();
        assertEq(omni.chainId(), BASE);
        assertEq(omni.recipient(), VAULT);
        assertGe(omni.gasLimit(), 100_000);
        assertEq(
            omni.payload(), abi.encodeWithSelector(RECONCILE, address(0), uint64(3), uint64(7), uint64(2), uint64(2))
        );
    }

    function testRetriesWithoutAcknowledgementAndStopsAfterPaid() public {
        vm.warp(1_390);
        _expectSnapshot();
        _react(_plan(0, 3, 11, 0, true));
        vm.warp(1_400);
        _tick();
        assertEq(omni.requestCount(), 2);
        vm.warp(1_401);
        _tick();
        assertEq(omni.requestCount(), 2);
        vm.warp(1_420);
        _tick();
        assertEq(omni.requestCount(), 3);
        _react(_paid(0, 3, 2));
        vm.warp(1_440);
        _tick();
        assertEq(omni.requestCount(), 3);
    }

    function testAcknowledgementMayArriveBeforeConfiguration() public {
        vm.warp(1_390);
        _expectSnapshot();
        _react(_paid(0, 3, 2));
        _react(_plan(0, 3, 11, 0, true));
        vm.warp(1_410);
        _tick();
        assertEq(omni.requestCount(), 1);
    }

    function testResumeRepairsMissedCancellationAndIgnoresOlderVersion() public {
        _expectSnapshot();
        _react(_plan(0, 5, 11, 0, true));
        _react(_plan(1, 3, 11, 1, true));
        scheduler.pause();
        _react(_plan(1, 4, 12, 0, false));
        vm.warp(1_450);
        scheduler.resume();
        _expectSnapshot();

        _react(_plan(0, 5, 13, 0, true));
        _react(_plan(1, 4, 13, 1, false));
        _react(_plan(1, 3, 11, 1, true));
        _tick();
        assertEq(
            omni.payload(), abi.encodeWithSelector(RECONCILE, address(0), uint64(5), uint64(4), uint64(2), NO_SLOT)
        );
    }

    function testSnapshotDoesNotRollBackSameVersionBudget() public {
        vm.warp(1_390);
        _expectSnapshot();
        IReactive.LogRecord memory spent = _plan(0, 3, 12, 4, true);
        spent.data =
            abi.encode(address(1), uint128(30), uint64(1_000), uint64(200), uint64(20), uint64(85), uint128(0), true);
        _react(spent);
        _react(_plan(0, 3, 12, 3, true));
        vm.warp(1_450);
        _tick();
        assertEq(omni.requestCount(), 1);
    }

    function testPeriodicSnapshotRepairsMissingInitialPlan() public {
        _expectSnapshot();
        vm.warp(1_300);
        _expectSnapshot();
        _react(_plan(0, 1, 13, 0, true));
        vm.warp(1_410);
        _tick();
        assertEq(
            omni.payload(), abi.encodeWithSelector(RECONCILE, address(0), uint64(1), uint64(0), uint64(2), NO_SLOT)
        );
    }

    function testSmallClockSkewLeavesBaseToDecideDeadline() public {
        _expectSnapshot();
        _react(_plan(1, 1, 11, 0, true));
        vm.warp(1_023);
        _tick();
        assertEq(
            omni.payload(), abi.encodeWithSelector(RECONCILE, address(0), uint64(0), uint64(1), NO_SLOT, uint64(0))
        );
    }

    function _expectSnapshot() private {
        uint256 beforeCount = omni.requestCount();
        _tick();
        assertEq(omni.requestCount(), beforeCount + 1);
        assertEq(omni.chainId(), BASE);
        assertEq(omni.recipient(), VAULT);
        assertGe(omni.gasLimit(), 100_000);
        assertEq(omni.payload(), abi.encodeWithSelector(SYNC, address(0)));
    }

    function _subscribed(uint256 chain, address source, uint256 topic) private view returns (bool) {
        return
            omni.subscriptions(keccak256(abi.encode(address(scheduler), chain, source, topic, IGNORE, IGNORE, IGNORE)));
    }

    function _plan(uint8 id, uint64 version, uint256 originBlock, uint256 index, bool active)
        private
        pure
        returns (IReactive.LogRecord memory log)
    {
        log.chainId = BASE;
        log.contractAddress = VAULT;
        log.topic0 = PLAN_CHANGED;
        log.topic1 = id;
        log.topic2 = version;
        log.opCode = 3;
        log.blockNumber = originBlock;
        log.logIndex = index;
        uint64 window = id == 0 ? 85 : 0;
        log.data =
            abi.encode(address(1), uint128(30), uint64(1_000), uint64(200), uint64(20), window, uint128(30), active);
    }

    function _paid(uint8 id, uint64 version, uint64 slot) private pure returns (IReactive.LogRecord memory log) {
        log.chainId = BASE;
        log.contractAddress = VAULT;
        log.topic0 = SLOT_PAID;
        log.topic1 = id;
        log.topic2 = version;
        log.topic3 = slot;
        log.data = abi.encode(address(1), uint128(30), false, uint128(30));
        log.opCode = 4;
        log.blockNumber = 15;
    }

    function _cron() private view returns (IReactive.LogRecord memory log) {
        log.chainId = LASNA;
        log.contractAddress = CRON_EMITTER;
        log.topic0 = CRON;
        log.opCode = 1;
        log.data = abi.encode(block.number);
    }

    function _tick() private {
        _react(_cron());
    }

    function _react(IReactive.LogRecord memory log) private {
        vm.prank(SYSTEM);
        scheduler.react(log);
    }
}

