import {
    REDEEMED_DELEGATION_EVENT,
    SPONSORED_REVOCATION_GAS,
    buildD3Policies,
    buildRevocationSubmissionBody,
    buildRevocationUserOperation,
    finalizeRevocationUserOperation,
    parseActiveDeploymentArtifactJson,
    preparePeriodDelegation,
    validateRevocationSubmission,
    type RevocationGas,
    type RevocationSubmissionBody,
    type ValidatedRevocationSubmission,
} from "@mapae/delegation";
import {giwaSepolia} from "@mapae/shared";
import {
    EntryPoint as EntryPointAbi,
    HybridDeleGator as HybridDeleGatorAbi,
} from "@metamask/delegation-abis";
import {ERC1967Proxy as ERC1967ProxyCreationCode} from "@metamask/delegation-abis/bytecode";
import {
    decodeFunctionData,
    encodeAbiParameters,
    encodeEventTopics,
    getAddress,
    keccak256,
    numberToHex,
    pad,
    parseEther,
    parseTransaction,
    recoverTransactionAddress,
    toFunctionSelector,
    type Address,
    type Hex,
    type TransactionSerialized,
} from "viem";

/**
 * What the two suites share: the deployed framework's addresses, a signed-looking revocation,
 * and a node that answers the JSON-RPC calls this service makes.
 *
 * The node is the only fake. viem's encoding, signing, nonce bookkeeping, fee rules and
 * error wrapping all run for real on top of it.
 */
export const DEPLOYMENT_PATH = new URL(
    "../../deployments/giwa-sepolia.framework.json",
    import.meta.url,
).pathname;
export const {environment} = parseActiveDeploymentArtifactJson(await Bun.file(DEPLOYMENT_PATH).text());
export const ENTRY_POINT = getAddress(environment.EntryPoint);
export const DELEGATION_MANAGER = getAddress(environment.DelegationManager);
export const HYBRID_DELEGATOR = getAddress(environment.implementations.HybridDeleGatorImpl!);

export const address = (suffix: number): Address =>
    getAddress(`0x${suffix.toString(16).padStart(40, "0")}`);
export const ALICE = address(0xa11ce);
export const BOB = address(0xb0b);

export const VALID_SIGNATURE = `0x${"ab".repeat(65)}` as Hex;
export const FORGED_SIGNATURE = `0x${"cd".repeat(65)}` as Hex;
const BASE_FEE = 267n;
/** 1,000,267 wei: GIWA's base fee plus the relayer's own tip. */
export const EFFECTIVE_GAS_PRICE = 1_000_267n;
/** The constructor's `fe` ends the creation code; what follows is what a proxy runs. */
const PROXY_CODE = `0x${ERC1967ProxyCreationCode.slice(ERC1967ProxyCreationCode.indexOf("fe6080") + 2)}` as Hex;

export interface RevocationOptions {
    sender?: Address;
    nonce?: bigint;
    signature?: Hex;
    gas?: Partial<RevocationGas>;
    /** Another start is another permission of the same account. */
    startDate?: number;
}

export function revocationBody(options: RevocationOptions = {}): RevocationSubmissionBody {
    const delegation = {
        ...preparePeriodDelegation({
            environment,
            delegator: options.sender ?? ALICE,
            delegate: address(0xa9e47),
            policy: buildD3Policies(address(0x70ce4))["open-agent"],
            startDate: options.startDate ?? 2_000_000_000,
        }),
        signature: VALID_SIGNATURE,
    };
    const built = buildRevocationUserOperation({
        delegation,
        entryPoint: ENTRY_POINT,
        chainId: giwaSepolia.id,
        nonce: options.nonce ?? 0n,
        gas: {...SPONSORED_REVOCATION_GAS, ...options.gas},
    });
    return buildRevocationSubmissionBody({
        // A permission context is the ABI encoding of the tuple array the manager emits.
        permissionContext: encodeAbiParameters(
            [{...REDEEMED_DELEGATION_EVENT.inputs[2], type: "tuple[]"}],
            [[{...delegation, salt: BigInt(delegation.salt)}]],
        ),
        packed: finalizeRevocationUserOperation(built, options.signature ?? VALID_SIGNATURE).packed,
    });
}

/** The same body, past the route's validation and under ceilings no test here is about. */
export function revocation(options: RevocationOptions = {}): ValidatedRevocationSubmission {
    const wide = 10_000_000_000n;
    return validateRevocationSubmission(revocationBody(options), {
        maxCallGasLimit: wide,
        maxVerificationGasLimit: wide,
        maxPreVerificationGas: wide,
        maxFeePerGas: wide,
    });
}

export interface Broadcast {
    from: Address;
    to: Address;
    value: bigint;
    gas: bigint;
    maxFeePerGas: bigint;
    nonce: number;
    kind: "depositTo" | "handleOps";
}

/** Receipt fields as they cross the wire; `undefined` leaves one out. */
export interface ReceiptFields {
    status?: "0x1" | "0x0";
    gasUsed?: Hex | undefined;
    effectiveGasPrice?: Hex | undefined;
    l1Fee?: Hex | undefined;
    logs?: unknown[];
}

/** A JSON-RPC error as a transport raises it, before viem wraps it. */
class RpcFailure extends Error {
    constructor(
        message: string,
        readonly code = -32_000,
    ) {
        super(message);
    }
}

export class FakeNode {
    readonly calls: string[] = [];
    readonly broadcasts: Broadcast[] = [];
    readonly simulatedGas: (bigint | undefined)[] = [];
    readonly deposits = new Map<Address, bigint>();
    readonly balances = new Map<Address, bigint>();
    readonly code = new Map<Address, Hex>();
    readonly implementations = new Map<Address, Address>();
    /** Delegation hashes the manager has disabled. */
    readonly revoked = new Set<Hex>();
    /** The EntryPoint's nonce of each account; zero until a test moves it. */
    readonly accountNonces = new Map<Address, bigint>();
    /** Raised in place of the answer to `eth_getTransactionCount`: nothing was signed yet. */
    nonceFailure: string | undefined;
    /** Raised in place of the answer to `eth_getTransactionReceipt`. */
    receiptFailure: string | undefined;
    /** Set while receipts are read from a node that has not seen the last block. */
    receiptsBehind = false;
    /** The call `eth_sendRawTransaction` fails for, without taking it. */
    sendFailure: Broadcast["kind"] | undefined;
    /** How many posts of it fail before one is taken. */
    sendFailures = Infinity;
    /** What it fails with; by default an answer that settles nothing. */
    sendError = "the request timed out";
    /** The call the node accepts and does not mine before `mineWaiting`. */
    unmined: Broadcast["kind"] | undefined;
    /** What `handleOps` pays the relayer back; defaults to everything it spent. */
    compensation: bigint | undefined;
    depositReceipt: ReceiptFields = {};
    handleOpsReceipt: ReceiptFields = {};
    /** Awaited before `handleOps` is accepted, so a test can hold an operation in flight. */
    gate: Promise<void> | undefined;

    readonly #receipts = new Map<Hex, Record<string, unknown>>();
    readonly #pendingNonces = new Map<Address, number>();
    readonly #minedNonces = new Map<Address, number>();
    readonly #waiting: (() => void)[] = [];

    constructor(...funded: Address[]) {
        for (const account of funded) this.balances.set(account, parseEther("1"));
        for (const account of [ALICE, BOB]) this.deploy(account);
    }

    deploy(account: Address, implementation: Address = HYBRID_DELEGATOR, code: Hex = PROXY_CODE): void {
        this.code.set(account, code);
        this.implementations.set(account, implementation);
    }

    /** Enough deposit for the operation, so nothing has to be sponsored. */
    fund(account: Address, amount = parseEther("0.01")): void {
        this.deposits.set(account, amount);
    }

    sent(kind: Broadcast["kind"]): Broadcast[] {
        return this.broadcasts.filter((broadcast) => broadcast.kind === kind);
    }

    /** The block comes: whatever `unmined` held back is in it. */
    mineWaiting(): void {
        for (const mine of this.#waiting.splice(0)) mine();
    }

    /** The node loses what it had accepted, as one whose mempool was cleared. */
    dropWaiting(): void {
        this.#waiting.length = 0;
        for (const account of this.#pendingNonces.keys()) {
            this.#pendingNonces.set(account, this.#minedNonces.get(account) ?? 0);
        }
    }

    request = async ({method, params}: {method: string; params?: unknown}): Promise<unknown> => {
        this.calls.push(method);
        const args = (params ?? []) as [never, unknown];
        switch (method) {
            case "eth_chainId":
                return numberToHex(giwaSepolia.id);
            case "eth_blockNumber":
                return "0x1";
            case "eth_getBlockByNumber":
                return {number: "0x1", baseFeePerGas: numberToHex(BASE_FEE), transactions: [], timestamp: "0x1"};
            case "eth_getBalance":
                return numberToHex(this.balances.get(getAddress(args[0])) ?? 0n);
            case "eth_getCode":
                return this.code.get(getAddress(args[0])) ?? "0x";
            case "eth_getStorageAt":
                return pad(this.implementations.get(getAddress(args[0])) ?? "0x", {size: 32});
            case "eth_getTransactionCount":
                if (this.nonceFailure) throw new RpcFailure(this.nonceFailure);
                return numberToHex(
                    (args[1] === "pending" ? this.#pendingNonces : this.#minedNonces).get(getAddress(args[0])) ?? 0,
                );
            case "eth_call":
                return this.#call(args[0]);
            case "eth_sendRawTransaction":
                return this.#accept(args[0]);
            case "eth_getTransactionReceipt":
                if (this.receiptFailure) throw new RpcFailure(this.receiptFailure);
                return (this.receiptsBehind ? undefined : this.#receipts.get(args[0])) ?? null;
            case "eth_getTransactionByHash":
                return null;
            default:
                throw new RpcFailure(`method ${method} not found`, -32_601);
        }
    };

    #call(call: {to: Address; data: Hex; gas?: Hex}): Hex {
        const to = getAddress(call.to);
        if (to === DELEGATION_MANAGER) {
            // `disabledDelegations(bytes32)`: the hash is all there is after the selector.
            const disabled = this.revoked.has(`0x${call.data.slice(10)}`);
            return encodeAbiParameters([{type: "bool"}], [disabled]);
        }
        if (to === ENTRY_POINT) {
            const {functionName, args} = decodeFunctionData({abi: EntryPointAbi, data: call.data}) as {
                functionName: string;
                args: readonly unknown[];
            };
            if (functionName === "handleOps") {
                this.simulatedGas.push(call.gas === undefined ? undefined : BigInt(call.gas));
                return "0x";
            }
            const values = functionName === "balanceOf" ? this.deposits : this.accountNonces;
            return encodeAbiParameters([{type: "uint256"}], [values.get(args[0] as Address) ?? 0n]);
        }
        const {functionName, args} = decodeFunctionData({abi: HybridDeleGatorAbi, data: call.data}) as {
            functionName: string;
            args: readonly unknown[];
        };
        if (functionName === "getPackedUserOperationTypedDataHash") return keccak256(call.data);
        const magic = args[1] === VALID_SIGNATURE ? toFunctionSelector("isValidSignature(bytes32,bytes)") : "0xffffffff";
        return pad(magic, {size: 32, dir: "right"});
    }

    async #accept(raw: Hex): Promise<Hex> {
        const transaction = parseTransaction(raw as TransactionSerialized<"eip1559">);
        const call = decodeFunctionData({abi: EntryPointAbi, data: transaction.data!}) as {
            functionName: Broadcast["kind"];
            args: readonly unknown[];
        };
        const broadcast: Broadcast = {
            from: await recoverTransactionAddress({
                serializedTransaction: raw as TransactionSerialized<"eip1559">,
            }),
            to: getAddress(transaction.to!),
            value: transaction.value ?? 0n,
            gas: transaction.gas!,
            maxFeePerGas: transaction.maxFeePerGas!,
            nonce: transaction.nonce ?? 0,
            kind: call.functionName,
        };
        this.broadcasts.push(broadcast);
        if (this.sendFailure === broadcast.kind && this.sendFailures > 0) {
            this.sendFailures -= 1;
            throw new RpcFailure(this.sendError);
        }
        const nextNonce = this.#minedNonces.get(broadcast.from) ?? 0;
        if (broadcast.nonce < nextNonce) {
            throw new RpcFailure(`nonce too low: next nonce ${nextNonce}, tx nonce ${broadcast.nonce}`);
        }
        if (broadcast.kind === "handleOps") await this.gate;

        this.#pendingNonces.set(broadcast.from, broadcast.nonce + 1);
        const hash = keccak256(raw);
        const mine = (): void => {
            this.#minedNonces.set(broadcast.from, broadcast.nonce + 1);
            this.#receipts.set(hash, this.#receipt(hash, broadcast, call.args));
        };
        if (this.unmined === broadcast.kind) this.#waiting.push(mine);
        else mine();
        return hash;
    }

    /** What the transaction did, as its receipt tells it. */
    #receipt(hash: Hex, broadcast: Broadcast, args: readonly unknown[]): Record<string, unknown> {
        const receipt = {
            transactionHash: hash,
            transactionIndex: "0x0",
            blockNumber: "0x1",
            blockHash: hash,
            status: "0x1",
            effectiveGasPrice: numberToHex(EFFECTIVE_GAS_PRICE),
            logs: [],
        };
        if (broadcast.kind === "depositTo") {
            const account = args[0] as Address;
            this.deposits.set(account, (this.deposits.get(account) ?? 0n) + broadcast.value);
            return {...receipt, gasUsed: numberToHex(44_000n), ...this.depositReceipt};
        }
        const gasUsed = 200_000n;
        const operation = (args[0] as {sender: Address; nonce: bigint}[])[0]!;
        const event = userOperationEvent({
            ...operation,
            actualGasCost: this.compensation ?? gasUsed * EFFECTIVE_GAS_PRICE,
        });
        return {...receipt, gasUsed: numberToHex(gasUsed), logs: [event], ...this.handleOpsReceipt};
    }
}

/** `UserOperationEvent` as a node returns it, by default from the EntryPoint itself. */
export function userOperationEvent(event: {
    sender: Address;
    nonce: bigint;
    actualGasCost: bigint;
    emitter?: Address;
}) {
    return {
        address: event.emitter ?? ENTRY_POINT,
        topics: encodeEventTopics({
            abi: EntryPointAbi,
            eventName: "UserOperationEvent",
            args: {userOpHash: keccak256("0x"), sender: event.sender, paymaster: address(0)},
        } as never),
        data: encodeAbiParameters(
            [{type: "uint256"}, {type: "bool"}, {type: "uint256"}, {type: "uint256"}],
            [event.nonce, true, event.actualGasCost, 0n],
        ),
        blockNumber: "0x1",
        blockHash: keccak256("0x"),
        transactionHash: keccak256("0x"),
        transactionIndex: "0x0",
        logIndex: "0x0",
        removed: false,
    };
}
