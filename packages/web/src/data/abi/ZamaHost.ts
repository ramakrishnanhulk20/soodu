// Written by scripts/sync-abi.mjs from packages/contracts/deployments/abi/ZamaHost.json. Run npm run sync:abi to refresh.
export const addresses = {
  "ACL": "0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D",
  "FHEVMExecutor": "0x92C920834Ec8941d2C77D188936E1f7A6f49c127",
  "InputVerifier": "0xBBC1fFCdc7C316aAAd72E807D9b0272BE8F84DA0",
  "KMSVerifier": "0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A"
} as const;
export const abi = [
  {
    "type": "error",
    "name": "AccountAlreadyBlocked",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "AccountNotBlocked",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "AlreadyDelegatedOrRevokedInSameBlock",
    "inputs": [
      {
        "name": "delegator",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "delegate",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "contractAddress",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "blockNumber",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "DelegateCannotBeContractAddress",
    "inputs": [
      {
        "name": "contractAddress",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "DelegateCannotBeWildcard",
    "inputs": [
      {
        "name": "delegate",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "EnforcedPause",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ExpectedPause",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ExpirationDateAlreadySetToSameValue",
    "inputs": [
      {
        "name": "delegator",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "delegate",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "contractAddress",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "expirationDate",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "ExpirationDateInThePast",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HandlesListIsEmpty",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotDelegatedYet",
    "inputs": [
      {
        "name": "delegator",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "delegate",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "contractAddress",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotPauser",
    "inputs": [
      {
        "name": "sender",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderCannotBeContractAddress",
    "inputs": [
      {
        "name": "contractAddress",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderCannotBeDelegate",
    "inputs": [
      {
        "name": "delegate",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderDenied",
    "inputs": [
      {
        "name": "sender",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderNotAllowed",
    "inputs": [
      {
        "name": "sender",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ACLNotAllowed",
    "inputs": [
      {
        "name": "handle",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "DivisionByZero",
    "inputs": []
  },
  {
    "type": "error",
    "name": "FHECollectionSizeInvalid",
    "inputs": [
      {
        "name": "size",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "limit",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "IncompatibleTypes",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidType",
    "inputs": []
  },
  {
    "type": "error",
    "name": "IsNotScalar",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotPowerOfTwo",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ScalarByteIsNotBoolean",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ScalarOutOfRange",
    "inputs": []
  },
  {
    "type": "error",
    "name": "UnsupportedType",
    "inputs": []
  },
  {
    "type": "error",
    "name": "UpperBoundAboveMaxTypeValue",
    "inputs": []
  },
  {
    "type": "error",
    "name": "CoprocessorAlreadySigner",
    "inputs": []
  },
  {
    "type": "error",
    "name": "CoprocessorSignerNull",
    "inputs": []
  },
  {
    "type": "error",
    "name": "DeserializingInputProofFail",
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
    "name": "EmptyInputProof",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidChainId",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidHandleVersion",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidIndex",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidInputHandle",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidSigner",
    "inputs": [
      {
        "name": "signerRecovered",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotASigner",
    "inputs": []
  },
  {
    "type": "error",
    "name": "SignatureThresholdNotReached",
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
    "name": "SignaturesVerificationFailed",
    "inputs": []
  },
  {
    "type": "error",
    "name": "SignersSetIsEmpty",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ThresholdIsAboveNumberOfSigners",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ThresholdIsNull",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ZeroSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "AlreadyBlockHCUWhitelisted",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "CallerMustBeFHEVMExecutorContract",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HCUBlockLimitExceeded",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HCUPerBlockBelowMaxPerTx",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HCUTransactionDepthLimitExceeded",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HCUTransactionLimitExceeded",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidZeroHandle",
    "inputs": []
  },
  {
    "type": "error",
    "name": "MaxHCUPerTxBelowDepth",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotBlockHCUWhitelisted",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "OnlyScalarOperationsAreSupported",
    "inputs": []
  },
  {
    "type": "error",
    "name": "UnsupportedOperation",
    "inputs": []
  }
] as const;
