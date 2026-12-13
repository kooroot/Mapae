import {ownerPayerAccount} from "@mapae/delegation/account-bootstrap";
import {fromTokenAmount, giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {
    erc20Abi,
    formatEther,
    formatGwei,
    formatUnits,
    getAbiItem,
    isAddressEqual,
    parseEventLogs,
    TransactionReceiptNotFoundError,
    type Address,
    type PublicClient,
} from "viem";
import {deployment, publicClient} from "../lib/chain-client";
import {body, error, json} from "../lib/siwe-session";
import {marketReader} from "./service";
import {dataRequest, type DataRequest} from "./data-tools";

const transfer = getAbiItem({abi: erc20Abi, name: "Transfer"});
const token = MOCK_USDC.address;

/** Bound every read to one known chain, asset and recent window, with no user-selected RPC or contract call. */
export async function marketData(input: DataRequest, client: PublicClient = publicClient) {
    if ((await client.getChainId()) !== giwaSepolia.id) throw new Error("wrong_chain");
    const block = await client.getBlock({blockTag: "latest"});
    if (block.number === null || block.gasLimit <= 0n || block.gasUsed > block.gasLimit) throw new Error("invalid_block");
    const blockNumber = block.number;
    const base = {block: blockNumber.toString(), timestamp: Number(block.timestamp) * 1000, chainId: giwaSepolia.id};
    switch (input.tool) {
        case "network":
            return {
                ...base,
                tool: input.tool,
                transactions: block.transactions.length,
                gas: Number((block.gasUsed * 10_000n) / block.gasLimit) / 100,
            };
        case "fees": {
            const price = await client.getGasPrice();
            return {
                ...base,
                tool: input.tool,
                gasPriceGwei: formatGwei(price),
                baseFeeGwei: block.baseFeePerGas === null ? null : formatGwei(block.baseFeePerGas),
                executionPer100kEth: formatEther(price * 100_000n),
            };
        }
        case "account": {
            const owner = input.value;
            const {address: payer} = await ownerPayerAccount(deployment.environment, owner);
            const balance = (address: Address) =>
                client.readContract({address: token, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber});
            const [eth, musdc, funds, code] = await Promise.all([
                client.getBalance({address: owner, blockNumber}),
                balance(owner),
                balance(payer),
                client.getCode({address: payer, blockNumber}),
            ]);
            return {
                ...base,
                tool: input.tool,
                owner,
                payer,
                deployed: !!code && code !== "0x",
                ownerEth: formatEther(eth),
                ownerMusdc: fromTokenAmount(musdc),
                payerMusdc: fromTokenAmount(funds),
            };
        }
        case "receipt": {
            const hash = input.value;
            const receipt = await client.getTransactionReceipt({hash}).catch((reason) => {
                if (reason instanceof TransactionReceiptNotFoundError) return null;
                throw reason;
            });
            if (!receipt) return {...base, tool: input.tool, hash, state: "unconfirmed" as const};
            if (receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) throw new Error("wrong_receipt");
            const events = parseEventLogs({abi: [transfer], logs: receipt.logs.filter((l) => isAddressEqual(l.address, token)), strict: true});
            return {
                ...base,
                tool: input.tool,
                hash,
                state: receipt.status,
                mined: receipt.blockNumber.toString(),
                gasUsed: receipt.gasUsed.toString(),
                count: events.length,
                transfers: events.slice(0, 10).map(({args}) => ({from: args.from, to: args.to, amount: fromTokenAmount(args.value)})),
            };
        }
        case "flows": {
            const address = input.value;
            const fromBlock = blockNumber > 9999n ? blockNumber - 9999n : 0n;
            const read = (args: {from: Address} | {to: Address}) =>
                client.getLogs({address: token, event: transfer, args, strict: true, fromBlock, toBlock: blockNumber});
            const [received, sent] = await Promise.all([read({to: address}), read({from: address})]);
            const total = (rows: typeof received) =>
                rows.reduce((n, {args: {from, to, value}}) => (isAddressEqual(from, to) ? n : n + value), 0n);
            const incoming = total(received),
                outgoing = total(sent);
            return {
                ...base,
                tool: input.tool,
                address,
                fromBlock: fromBlock.toString(),
                received: fromTokenAmount(incoming),
                sent: fromTokenAmount(outgoing),
                net: formatUnits(incoming - outgoing, MOCK_USDC.decimals),
            };
        }
    }
}
export type MarketData = Awaited<ReturnType<typeof marketData>>;

export async function readMarketData(request: Request, rpcUrl?: string) {
    const input = dataRequest(await body(request, 256));
    if (!input) return error("invalid_request", 400);
    try {
        return json(await marketData(input, marketReader(rpcUrl)));
    } catch {
        return error("unavailable", 503);
    }
}
