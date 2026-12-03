// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {CatchUpVault} from "../src/CatchUpVault.sol";
import {DemoToken} from "../src/DemoToken.sol";
import {CatchUpReactive} from "../src/CatchUpReactive.sol";

interface IFeeLedger {
    function depositTo(address recipient) external payable;
}

contract Deploy is Script {
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant LASNA = 5318007;
    address internal constant BASE_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;
    address internal constant OMNI_SYSTEM = 0x8888888888888888888888888888888888888888;

    function deployReactive() external returns (CatchUpReactive scheduler) {
        require(block.chainid == LASNA && OMNI_SYSTEM.code.length > 0, "Lasna only");
        uint256 feeReserve = vm.envUint("CATCHUP_REACT_FUNDING_WEI");
        vm.startBroadcast();
        scheduler = new CatchUpReactive(vm.envAddress("CATCHUP_OWNER"));
        IFeeLedger(OMNI_SYSTEM).depositTo{value: feeReserve}(address(scheduler));
        vm.stopBroadcast();
    }

    function deployVault() external returns (CatchUpVault vault, DemoToken token) {
        require(block.chainid == BASE_SEPOLIA && BASE_PROXY.code.length > 0, "Base Sepolia only");
        address owner = vm.envAddress("CATCHUP_OWNER");
        require(msg.sender == owner, "Use the payer account");
        uint256 feeReserve = vm.envUint("CATCHUP_CALLBACK_FUNDING_WEI");
        address scheduler = vm.envAddress("CATCHUP_REACTIVE");
        vm.startBroadcast();
        token = new DemoToken(owner, 100 ether);
        vault = new CatchUpVault(token, owner, BASE_PROXY, scheduler);
        IFeeLedger(BASE_PROXY).depositTo{value: feeReserve}(address(vault));
        require(token.transfer(address(vault), 100 ether), "funding failed");
        vm.stopBroadcast();
    }

    function configure() external {
        require(block.chainid == LASNA, "Lasna only");
        vm.broadcast();
        CatchUpReactive(payable(vm.envAddress("CATCHUP_REACTIVE"))).configureVault(vm.envAddress("CATCHUP_VAULT"));
    }
}
