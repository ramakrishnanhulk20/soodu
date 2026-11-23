// Written by scripts/sync-abi.mjs from packages/contracts/deployments/abi/KMSVerifier.json. Run npm run sync:abi to refresh.
export const address = "0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A" as const;
export const abi = [
  {
    "type": "function",
    "name": "verifyDecryptionEIP712KMSSignatures",
    "inputs": [
      {
        "name": "handlesList",
        "type": "bytes32[]",
        "internalType": "bytes32[]"
      },
      {
        "name": "decryptedResult",
        "type": "bytes",
        "internalType": "bytes"
      },
      {
        "name": "decryptionProof",
        "type": "bytes",
        "internalType": "bytes"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "error",
    "name": "DeserializingDecryptionProofFail",
    "inputs": []
  },
  {
    "type": "error",
    "name": "DeserializingExtraDataFail",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignatureLength",
    "inputs": [
      {
        "name": "length",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignatureS",
    "inputs": [
      {
        "name": "s",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ]
  },
  {
    "type": "error",
    "name": "EmptyDecryptionProof",
    "inputs": []
  },
  {
    "type": "error",
    "name": "KMSInvalidSigner",
    "inputs": [
      {
        "name": "invalidSigner",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "KMSSignatureThresholdNotReached",
    "inputs": [
      {
        "name": "numSignatures",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "KMSZeroSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "UnsupportedExtraDataVersion",
    "inputs": [
      {
        "name": "version",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  }
] as const;
