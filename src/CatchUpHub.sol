// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {CatchUpVault} from "./CatchUpVault.sol";
import {CatchUpTestCredit} from "./CatchUpTestCredit.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Shared entry point. Each payer's escrow is a separate instance of the existing vault policy.
contract CatchUpHub is AbstractCallback {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_ACTIVE_PAYERS = 8;
    IERC20 public immutable token;
    mapping(address => CatchUpVault) public vaultOf;
    mapping(address => bool) public paused;
    mapping(address => bool) public claimed;
    mapping(address => uint256) private _index;
    address[] private _active;

    error InvalidAmount();
    error InvalidSchedule();
    error NoVault();
    error CapacityReached();
    error AlreadyClaimed();
    event ActivityChanged(bool active);
    event NextCheck(uint256 timestamp);
    event PayerVaultCreated(address indexed payer, address vault);
    event PayerReconcileFailed(address indexed payer);

    constructor(address proxy, address scheduler)
        AbstractCallback(IPayable(payable(proxy)), scheduler)
    {
        token = new CatchUpTestCredit();
    }

    function claimTestCredit() external {
        if (claimed[msg.sender]) revert AlreadyClaimed();
        claimed[msg.sender] = true;
        CatchUpTestCredit(address(token)).issue(address(_ensureVault(msg.sender)), 100 ether);
    }

    function deposit(uint256 amount) external {
        if (amount == 0) revert InvalidAmount();
        token.safeTransferFrom(msg.sender, address(_ensureVault(msg.sender)), amount);
        _announceNextCheck();
    }

    function withdraw(uint256 amount) external {
        _existingVault(msg.sender).withdraw(msg.sender, amount);
    }

    function setPlan(uint8 id, address recipient, uint128 amount, uint64 start, uint64 period, uint64 grace,
        uint64 window, uint128 budget) external
    {
        // A cron round and cross-chain delivery need room inside the on-time window.
        if (grace < 45 || period < 90 || recipient == address(this)) revert InvalidSchedule();
        _ensureVault(msg.sender).setPlan(id, recipient, amount, start, period, grace, window, budget);
        _updateActivity(msg.sender);
    }

    function cancelPlan(uint8 id) external {
        _existingVault(msg.sender).cancelPlan(id);
        _updateActivity(msg.sender);
    }

    function setPaused(bool value) external {
        _existingVault(msg.sender);
        paused[msg.sender] = value;
        _updateActivity(msg.sender);
    }

    function reconcileActive(address sender, uint256 tickTime) external onlyServiceProvider onlyCallbackSender(sender) {
        if (tickTime > block.timestamp + 15 || block.timestamp > tickTime + 45) return;
        for (uint256 i; i < _active.length; ++i) {
            CatchUpVault vault = vaultOf[_active[i]];
            (uint64 familySlot,, CatchUpVault.SlotState family) = vault.preview(0);
            (uint64 serviceSlot,, CatchUpVault.SlotState service) = vault.preview(1);
            if (!_actionable(family) && !_actionable(service)) continue;
            // One payer's failed execution must leave the rest of the round available.
            try vault.reconcile{gas: 180_000}(address(this), vault.getPlan(0).version, vault.getPlan(1).version,
                familySlot, serviceSlot) {} catch {
                emit PayerReconcileFailed(_active[i]);
            }
        }
        emit ActivityChanged(_active.length != 0);
        _announceNextCheck();
    }

    function activePayerCount() external view returns (uint256) {
        return _active.length;
    }

    function _actionable(CatchUpVault.SlotState state) private pure returns (bool) {
        return state == CatchUpVault.SlotState.OnTime || state == CatchUpVault.SlotState.CatchUp
            || state == CatchUpVault.SlotState.Expired || state == CatchUpVault.SlotState.BudgetExceeded;
    }

    function _announceNextCheck() private {
        uint256 earliest = type(uint256).max;
        for (uint256 i; i < _active.length; ++i) {
            CatchUpVault vault = vaultOf[_active[i]];
            for (uint8 id; id < 2; ++id) {
                (, uint256 due, CatchUpVault.SlotState state) = vault.preview(id);
                if (state == CatchUpVault.SlotState.Inactive) continue;
                uint256 next = block.timestamp;
                if (state == CatchUpVault.SlotState.NotDue) {
                    next = due;
                } else if (!_actionable(state)) {
                    next = due + vault.getPlan(id).period;
                    if (state == CatchUpVault.SlotState.InsufficientFunds
                        || state == CatchUpVault.SlotState.PriorityBlocked) {
                        // Direct token transfers do not call the hub. Recheck outstanding obligations
                        // periodically even if no deposit event updated the schedule.
                        uint256 retry = block.timestamp + 15;
                        if (retry < next) next = retry;
                    }
                }
                if (next < earliest) earliest = next;
            }
        }
        emit NextCheck(earliest == type(uint256).max ? 0 : earliest);
    }

    function _ensureVault(address payer) private returns (CatchUpVault vault) {
        vault = vaultOf[payer];
        if (address(vault) != address(0)) return vault;
        vault = new CatchUpVault(token, address(this), address(this), address(this));
        vaultOf[payer] = vault;
        emit PayerVaultCreated(payer, address(vault));
    }

    function _existingVault(address payer) private view returns (CatchUpVault vault) {
        vault = vaultOf[payer];
        if (address(vault) == address(0)) revert NoVault();
    }

    function _updateActivity(address payer) private {
        CatchUpVault vault = vaultOf[payer];
        bool active = !paused[payer] && (vault.getPlan(0).active || vault.getPlan(1).active);
        bool wasIdle = _active.length == 0;
        uint256 index = _index[payer];
        if (active && index == 0) {
            if (_active.length == MAX_ACTIVE_PAYERS) revert CapacityReached();
            _active.push(payer);
            _index[payer] = _active.length;
        } else if (!active && index != 0) {
            address last = _active[_active.length - 1];
            _active[index - 1] = last;
            _index[last] = index;
            _active.pop();
            delete _index[payer];
        }
        if (wasIdle != (_active.length == 0)) emit ActivityChanged(_active.length != 0);
        _announceNextCheck();
    }
}
