// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Fixed-supply ERC-20 for demonstrations on Base Sepolia.
contract DemoToken is ERC20 {
    constructor(address recipient, uint256 supply) ERC20("CatchUp Demo Token", "CATCH") {
        _mint(recipient, supply);
    }
}
