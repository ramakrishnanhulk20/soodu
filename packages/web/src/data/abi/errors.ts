// Written by scripts/sync-abi.mjs from packages/contracts/deployments/abi/errors.json. Run npm run sync:abi to refresh.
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
    "inputs": [],
    "name": "AlreadyPublished",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadAmount",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadDigWindow",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadPlayer",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BankFull",
    "type": "error"
  },
  {
    "type": "error",
    "name": "CallerMustBeFHEVMExecutorContract",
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
    "inputs": [],
    "name": "CusdtNotRescuable",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "DataNotEmpty",
    "type": "error"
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
    "name": "DeserializingInputProofFail",
    "inputs": []
  },
  {
    "inputs": [],
    "name": "DigWindowClosed",
    "type": "error"
  },
  {
    "type": "error",
    "name": "DivisionByZero",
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
    "name": "EmptyInputProof",
    "inputs": []
  },
  {
    "inputs": [],
    "name": "EmptyProof",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "EnforcedPause",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "receiver",
        "type": "address"
      }
    ],
    "name": "ERC7984InvalidReceiver",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "sender",
        "type": "address"
      }
    ],
    "name": "ERC7984InvalidSender",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ERC7984TotalSupplyOverflow",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "caller",
        "type": "address"
      }
    ],
    "name": "ERC7984UnauthorizedCaller",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "holder",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "spender",
        "type": "address"
      }
    ],
    "name": "ERC7984UnauthorizedSpender",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "euint64",
        "name": "amount",
        "type": "bytes32"
      },
      {
        "internalType": "address",
        "name": "user",
        "type": "address"
      }
    ],
    "name": "ERC7984UnauthorizedUseOfEncryptedAmount",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "ebool",
        "name": "retval",
        "type": "bytes32"
      },
      {
        "internalType": "address",
        "name": "to",
        "type": "address"
      }
    ],
    "name": "ERC7984UtilsUnauthorizedUseOfEncryptedAmount",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ExpectedPause",
    "type": "error"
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
    "name": "HandlesListIsEmpty",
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
    "inputs": [],
    "name": "HuntAlreadyLive",
    "type": "error"
  },
  {
    "type": "error",
    "name": "IncompatibleTypes",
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
    "inputs": [],
    "name": "InvalidKMSSignatures",
    "type": "error"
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
    "name": "InvalidType",
    "inputs": []
  },
  {
    "inputs": [
      {
        "internalType": "bytes32",
        "name": "unwrapRequestId",
        "type": "bytes32"
      }
    ],
    "name": "InvalidUnwrapRequest",
    "type": "error"
  },
  {
    "type": "error",
    "name": "InvalidZeroHandle",
    "inputs": []
  },
  {
    "type": "error",
    "name": "IsNotScalar",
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
    "name": "MaxHCUPerTxBelowDepth",
    "inputs": []
  },
  {
    "inputs": [],
    "name": "NoOpenRound",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoPayoutPending",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoShovelsLeft",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoSuchDig",
    "type": "error"
  },
  {
    "type": "error",
    "name": "NotASigner",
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
    "inputs": [],
    "name": "NotFinished",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotLive",
    "type": "error"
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
    "inputs": [],
    "name": "NotPlayer",
    "type": "error"
  },
  {
    "type": "error",
    "name": "NotPowerOfTwo",
    "inputs": []
  },
  {
    "inputs": [],
    "name": "NotRevealed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotRevealRequested",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotSettled",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotToken",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotWon",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotYetFinishable",
    "type": "error"
  },
  {
    "type": "error",
    "name": "OnlyScalarOperationsAreSupported",
    "inputs": []
  },
  {
    "inputs": [],
    "name": "OperatorNotAllowed",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "owner",
        "type": "address"
      }
    ],
    "name": "OwnableInvalidOwner",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "account",
        "type": "address"
      }
    ],
    "name": "OwnableUnauthorizedAccount",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "PayoutOutOfCompute",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "PayoutOutOfGas",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ReentrancyGuardReentrantCall",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RenounceDisabled",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RevealDelayTooShort",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RevealTooEarly",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RoundAlreadyOpen",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RoundNotOpen",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "uint8",
        "name": "bits",
        "type": "uint8"
      },
      {
        "internalType": "uint256",
        "name": "value",
        "type": "uint256"
      }
    ],
    "name": "SafeCastOverflowedUintDowncast",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "token",
        "type": "address"
      }
    ],
    "name": "SafeERC20FailedOperation",
    "type": "error"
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
    "inputs": [
      {
        "internalType": "bytes32",
        "name": "handle",
        "type": "bytes32"
      },
      {
        "internalType": "address",
        "name": "sender",
        "type": "address"
      }
    ],
    "name": "SenderNotAllowedToUseHandle",
    "type": "error"
  },
  {
    "type": "error",
    "name": "SignaturesVerificationFailed",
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
    "inputs": [],
    "name": "UnknownBook",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "UnknownHunt",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "UnknownRound",
    "type": "error"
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
  },
  {
    "type": "error",
    "name": "UnsupportedOperation",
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
    "inputs": [],
    "name": "WrongDecimals",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "WrongGame",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "WrongRate",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "WrongUnderlying",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ZamaProtocolUnsupported",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ZeroRecipient",
    "type": "error"
  },
  {
    "type": "error",
    "name": "ZeroSignature",
    "inputs": []
  }
] as const;
