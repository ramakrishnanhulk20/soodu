// Written by scripts/sync-abi.mjs from packages/contracts/deployments/abi/EntryPoint.json. Run npm run sync:abi to refresh.
export const address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032" as const;
export const abi = [
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "name": "userOpHash",
        "type": "bytes32"
      },
      {
        "indexed": true,
        "name": "sender",
        "type": "address"
      },
      {
        "indexed": true,
        "name": "paymaster",
        "type": "address"
      },
      {
        "indexed": false,
        "name": "nonce",
        "type": "uint256"
      },
      {
        "indexed": false,
        "name": "success",
        "type": "bool"
      },
      {
        "indexed": false,
        "name": "actualGasCost",
        "type": "uint256"
      },
      {
        "indexed": false,
        "name": "actualGasUsed",
        "type": "uint256"
      }
    ],
    "name": "UserOperationEvent",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "name": "userOpHash",
        "type": "bytes32"
      },
      {
        "indexed": true,
        "name": "sender",
        "type": "address"
      },
      {
        "indexed": false,
        "name": "nonce",
        "type": "uint256"
      },
      {
        "indexed": false,
        "name": "revertReason",
        "type": "bytes"
      }
    ],
    "name": "UserOperationRevertReason",
    "type": "event"
  }
] as const;
