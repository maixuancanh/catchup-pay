// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {CatchUpVault} from "../src/CatchUpVault.sol";

contract RunScenario is Script {
    function arm() external {
        require(block.chainid == 84532, "Base Sepolia only");
        CatchUpVault vault = CatchUpVault(payable(vm.envAddress("CATCHUP_VAULT")));
        uint256 startTimestamp = vm.envUint("CATCHUP_START");
        require(startTimestamp <= type(uint64).max, "Start timestamp overflows uint64");
        uint64 start = uint64(startTimestamp);
        uint64 period = 5 minutes;
        uint64 grace = 30 seconds;
        require(start > block.timestamp + grace, "Choose a future start");
        address family = vm.envAddress("CATCHUP_FAMILY");
        address service = vm.envAddress("CATCHUP_SERVICE");
        require(family != service, "Use distinct recipients");
        vm.startBroadcast();
        vault.setPlan(0, family, 30 ether, start, period, grace, 2 days, 30 ether);
        vault.setPlan(1, service, 20 ether, start, period, grace, 0, 0);
        vm.stopBroadcast();
    }

    function cancelService() external {
        require(block.chainid == 84532, "Base Sepolia only");
        vm.broadcast();
        CatchUpVault(payable(vm.envAddress("CATCHUP_VAULT"))).cancelPlan(1);
    }
}
