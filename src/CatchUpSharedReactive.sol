// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {CatchUpHub} from "./CatchUpHub.sol";

contract CatchUpSharedReactive is AbstractReactive {
    uint256 private constant BASE = 84532;
    uint256 private constant LASNA = 5318007;
    address private constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint256 private constant ACTIVE_TICK = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 private constant RECOVERY_TICK = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint256 private constant NEXT_CHECK = uint256(keccak256("NextCheck(uint256)"));

    address public immutable owner;
    address public hub;
    bool public active;
    uint256 public nextCheck;
    uint256 private _lastRequest;
    uint256 private _lastBlock;
    uint256 private _lastLog;
    error InvalidConfiguration();

    constructor(address operator) {
        if (operator == address(0)) revert InvalidConfiguration();
        owner = operator;
    }

    function configureHub(address hub_) external {
        if (msg.sender != owner || hub != address(0) || hub_ == address(0)) revert InvalidConfiguration();
        hub = hub_;
        SYSTEM.subscribe(BASE, hub_, NEXT_CHECK, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        _subscribe(RECOVERY_TICK);
    }

    function react(LogRecord calldata log) external override onlySystem {
        if (hub == address(0)) return;
        if (log.chainId == BASE && log.contractAddress == hub && log.topic0 == NEXT_CHECK && log.data.length == 32) {
            if (log.blockNumber < _lastBlock || (log.blockNumber == _lastBlock && log.logIndex <= _lastLog)) return;
            _lastBlock = log.blockNumber;
            _lastLog = log.logIndex;
            nextCheck = abi.decode(log.data, (uint256));
            bool next = nextCheck != 0;
            if (next != active) {
                active = next;
                if (active) _subscribe(ACTIVE_TICK);
                else SYSTEM.unsubscribe(LASNA, CRON, ACTIVE_TICK, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
            }
        } else if (
            log.chainId == LASNA && log.contractAddress == CRON
                && (log.topic0 == RECOVERY_TICK || (log.topic0 == ACTIVE_TICK && active && block.timestamp >= nextCheck))
                && block.timestamp >= _lastRequest + 10
        ) {
            _lastRequest = block.timestamp;
            SYSTEM.requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0({
                chainId: BASE, recipient: hub, gasLimit: 2_500_000,
                payload: abi.encodeCall(CatchUpHub.reconcileActive, (address(0), block.timestamp))
            }));
        }
    }

    function _subscribe(uint256 topic) private {
        SYSTEM.subscribe(LASNA, CRON, topic, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }
}
