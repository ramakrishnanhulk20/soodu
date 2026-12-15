// SPDX-License-Identifier: MIT
pragma solidity 0.8.27;

// Compiles the three audited contracts from the project's own source, unchanged, with the build settings in
// the deployment record. The recon script compares the result with the bytecode that is live.
import { SoloHunt } from "soodu/SoloHunt.sol";
import { Outfitter } from "soodu/Outfitter.sol";
import { SharedIsland } from "soodu/SharedIsland.sol";
