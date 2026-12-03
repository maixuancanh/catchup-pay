// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";

interface ICatchUpVaultCallbacks {
    function reconcile(
        address reactiveSender,
        uint64 familyVersion,
        uint64 serviceVersion,
        uint64 familySlot,
        uint64 serviceSlot
    ) external;

    function syncSnapshot(address reactiveSender) external;
}

/// @notice Schedules versioned payment checks against one Base Sepolia vault.
contract CatchUpReactive is AbstractReactive {
    uint256 public constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 public constant LASNA_CHAIN_ID = 5318007;
    address public constant CRON_EMITTER = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant CRON_TOPIC = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 public constant IDLE_CRON_TOPIC = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
    uint256 public constant PLAN_CHANGED_TOPIC =
        uint256(keccak256("PlanChanged(uint8,uint64,address,uint128,uint64,uint64,uint64,uint64,uint128,bool)"));
    uint256 public constant SLOT_PAID_TOPIC =
        uint256(keccak256("SlotPaid(uint8,uint64,uint64,address,uint128,bool,uint128)"));
    uint64 public constant NO_SLOT = type(uint64).max;
    uint256 public constant RETRY_COOLDOWN = 20 seconds;
    uint256 public constant SYNC_INTERVAL = 5 minutes;
    uint256 public constant CLOCK_SKEW_ALLOWANCE = 15 seconds;
    uint64 public constant RECONCILE_GAS_LIMIT = 800_000;
    uint64 public constant SYNC_GAS_LIMIT = 400_000;

    struct PlanSnapshot {
        address recipient;
        uint128 amount;
        uint64 start;
        uint64 period;
        uint64 grace;
        uint64 catchUpWindow;
        uint128 catchUpRemaining;
        bool active;
    }

    struct MirroredPlan {
        PlanSnapshot snapshot;
        uint64 version;
        uint256 originBlock;
        uint256 logIndex;
    }

    struct PaymentAcknowledgement {
        uint64 version;
        uint64 slotPlusOne;
    }

    error OnlyOwner();
    error ZeroAddress();
    error VaultAlreadyConfigured();
    error VaultNotConfigured();
    error AlreadyPaused();
    error NotPaused();

    event VaultConfigured(address indexed vault);
    event SchedulerPaused();
    event SchedulerResumed();

    address public immutable owner;
    address public vault;
    bool public paused;
    bool public idleCron;
    uint256 private _nextSyncAt;
    bool private _syncFirst;
    bytes32 private _lastAttempt;
    uint256 private _retryAt;
    MirroredPlan[2] private _plans;
    PaymentAcknowledgement[2] private _payments;

    constructor(address owner_) payable {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    function configureVault(address vault_) external onlyOwner {
        if (vault != address(0)) revert VaultAlreadyConfigured();
        if (vault_ == address(0)) revert ZeroAddress();

        vault = vault_;
        _syncFirst = true;
        _updateSubscriptions(true);
        emit VaultConfigured(vault_);
    }

    /// @notice Removes notification filters. Callbacks already requested may still reach the vault.
    function pause() external onlyOwner {
        if (vault == address(0)) revert VaultNotConfigured();
        if (paused) revert AlreadyPaused();

        paused = true;
        _updateSubscriptions(false);
        emit SchedulerPaused();
    }

    /// @notice Restores subscriptions and requests a Base snapshot on the first cron tick.
    function resume() external payable onlyOwner {
        if (!paused) revert NotPaused();

        _coverDebt();
        paused = false;
        _syncFirst = true;
        _retryAt = 0;
        idleCron = false;
        _updateSubscriptions(true);
        emit SchedulerResumed();
    }

    function coverDebt() external {
        _coverDebt();
    }

    function mirroredPlan(uint8 planId) external view returns (uint64 version, PlanSnapshot memory snapshot) {
        MirroredPlan storage plan = _plans[planId];
        return (plan.version, plan.snapshot);
    }

    function react(LogRecord calldata log) external override onlySystem {
        if (paused || vault == address(0)) return;

        if (
            log.chainId == LASNA_CHAIN_ID && log.contractAddress == CRON_EMITTER
                && log.topic0 == (idleCron ? IDLE_CRON_TOPIC : CRON_TOPIC)
        ) {
            _tick();
            return;
        }

        if (log.chainId != BASE_SEPOLIA_CHAIN_ID || log.contractAddress != vault) return;
        if (log.topic1 > 1 || log.topic2 > type(uint64).max) return;

        uint8 planId = uint8(log.topic1);
        uint64 version = uint64(log.topic2);
        if (log.topic0 == PLAN_CHANGED_TOPIC && log.opCode == 3 && log.data.length == 8 * 32) {
            _storeSnapshot(log, planId, version);
        } else if (log.topic0 == SLOT_PAID_TOPIC && log.opCode == 4 && log.topic3 < NO_SLOT) {
            _recordPayment(planId, version, uint64(log.topic3));
        }
    }

    function _storeSnapshot(LogRecord calldata log, uint8 planId, uint64 version) private {
        MirroredPlan storage current = _plans[planId];
        if (version < current.version) return;

        if (version == current.version) {
            if (log.blockNumber < current.originBlock) return;
            if (log.blockNumber == current.originBlock && log.logIndex <= current.logIndex) return;
        }

        current.snapshot = abi.decode(log.data, (PlanSnapshot));
        current.version = version;
        current.originBlock = log.blockNumber;
        current.logIndex = log.logIndex;

        // Slow down only after both plans were observed. Plan changes stay subscribed,
        // and the idle tick still allows a periodic snapshot to repair a missed event.
        bool nextIdle = !_plans[0].snapshot.active && !_plans[1].snapshot.active
            && _plans[0].originBlock != 0 && _plans[1].originBlock != 0 && !_syncFirst;
        if (nextIdle != idleCron) {
            _setSubscription(false, LASNA_CHAIN_ID, CRON_EMITTER, idleCron ? IDLE_CRON_TOPIC : CRON_TOPIC);
            idleCron = nextIdle;
            _setSubscription(true, LASNA_CHAIN_ID, CRON_EMITTER, idleCron ? IDLE_CRON_TOPIC : CRON_TOPIC);
        }
    }

    function _recordPayment(uint8 planId, uint64 version, uint64 slot) private {
        PaymentAcknowledgement storage paid = _payments[planId];
        if (version < paid.version || (version == paid.version && slot < paid.slotPlusOne)) return;
        paid.version = version;
        paid.slotPlusOne = slot + 1;
    }

    function _tick() private {
        if (_syncFirst || block.timestamp >= _nextSyncAt) {
            _requestCallback(SYNC_GAS_LIMIT, abi.encodeCall(ICatchUpVaultCallbacks.syncSnapshot, (address(0))));
            _nextSyncAt = block.timestamp + SYNC_INTERVAL;
            if (_syncFirst) {
                _syncFirst = false;
                return;
            }
        }

        uint64 familySlot = _candidate(0);
        uint64 serviceSlot = _candidate(1);
        if (familySlot == NO_SLOT && serviceSlot == NO_SLOT) return;

        uint64 familyVersion = _plans[0].version;
        uint64 serviceVersion = _plans[1].version;
        bytes memory payload = abi.encodeCall(
            ICatchUpVaultCallbacks.reconcile, (address(0), familyVersion, serviceVersion, familySlot, serviceSlot)
        );
        bytes32 attempt = keccak256(payload);
        if (attempt == _lastAttempt && block.timestamp < _retryAt) return;
        _lastAttempt = attempt;
        _retryAt = block.timestamp + RETRY_COOLDOWN;
        _requestCallback(RECONCILE_GAS_LIMIT, payload);
    }

    function _candidate(uint8 planId) private view returns (uint64) {
        MirroredPlan storage plan = _plans[planId];
        PlanSnapshot storage snapshot = plan.snapshot;
        if (!snapshot.active || snapshot.period == 0 || block.timestamp < snapshot.start) return NO_SLOT;

        uint256 elapsed = block.timestamp - snapshot.start;
        uint256 slot = elapsed / snapshot.period;
        if (slot >= NO_SLOT) return NO_SLOT;

        PaymentAcknowledgement storage paid = _payments[planId];
        if (paid.version == plan.version && slot < paid.slotPlusOne) return NO_SLOT;

        uint256 window = snapshot.grace;
        if (snapshot.catchUpWindow > window && snapshot.catchUpRemaining >= snapshot.amount) {
            window = snapshot.catchUpWindow;
        }

        // Lasna only chooses a candidate. Base validates its own time, the expected version, and the slot.
        if (elapsed % snapshot.period >= window + CLOCK_SKEW_ALLOWANCE) return NO_SLOT;
        return uint64(slot);
    }

    function _requestCallback(uint64 gasLimit, bytes memory payload) private {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: BASE_SEPOLIA_CHAIN_ID, recipient: vault, gasLimit: gasLimit, payload: payload
            })
        );
    }

    function _updateSubscriptions(bool subscribe) private {
        _setSubscription(subscribe, BASE_SEPOLIA_CHAIN_ID, vault, PLAN_CHANGED_TOPIC);
        _setSubscription(subscribe, BASE_SEPOLIA_CHAIN_ID, vault, SLOT_PAID_TOPIC);
        _setSubscription(subscribe, LASNA_CHAIN_ID, CRON_EMITTER, idleCron ? IDLE_CRON_TOPIC : CRON_TOPIC);
    }

    function _setSubscription(bool subscribe, uint256 chainId, address source, uint256 topic) private {
        if (subscribe) {
            SYSTEM.subscribe(chainId, source, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(chainId, source, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }
}
