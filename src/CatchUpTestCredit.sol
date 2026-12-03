// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract CatchUpTestCredit is ERC20 {
    address private immutable _issuer = msg.sender;
    error OnlyIssuer();

    constructor() ERC20("CatchUp Test Credit", "TEST") {}

    function issue(address recipient, uint256 amount) external {
        if (msg.sender != _issuer) revert OnlyIssuer();
        _mint(recipient, amount);
    }
}
