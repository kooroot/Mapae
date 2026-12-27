/** Read-only service preflight. No wallet, transaction submission or public RPC. */
import {createPublicClient} from "viem";
import {giwaSepolia as viemGiwa} from "viem/chains";
import {requireSimulation} from "../../apps/facilitator-erc7710/redemption";
import {throttledHttp} from "../../packages/delegation/src/rpc";
import {assertRpcTarget, giwaSepolia, requireGiwaRpcUrl} from "../../packages/shared/src/chain";

let stage = "GIWA_SEPOLIA_RPC_URL";
try {
    const url = assertRpcTarget(requireGiwaRpcUrl(process.env.GIWA_SEPOLIA_RPC_URL), "live", "production requires QuickNode");
    const client = createPublicClient({
        chain: giwaSepolia,
        transport: throttledHttp(url, {maxAttempts: 2}, {retryCount: 0, timeout: 10_000}),
    });
    stage = "eth_chainId";
    const chain = await client.getChainId();
    if (chain !== giwaSepolia.id) throw new Error();
    stage = "latest and safe blocks";
    const safe = await client.getBlock({blockTag: "safe"});
    const latest = await client.getBlock();
    const age = Math.floor(Date.now() / 1000) - Number(latest.timestamp);
    if (!latest.hash || !safe.hash || safe.number > latest.number || !Number.isFinite(age) || age < -60 || age > 120) throw new Error();
    stage = "Multicall3";
    const code = await client.getCode({address: viemGiwa.contracts.multicall3.address});
    if (!code || code === "0x") throw new Error();
    stage = "eth_simulateV1";
    await requireSimulation(client, "0x000000000000000000000000000000000000dEaD");
    console.log(`PASS QuickNode GIWA ${chain} latest=${latest.number} safe=${safe.number} age=${age}s Multicall3 eth_simulateV1`);
} catch {
    console.error(`FAIL QuickNode GIWA at ${stage}`);
    process.exitCode = 1;
}
