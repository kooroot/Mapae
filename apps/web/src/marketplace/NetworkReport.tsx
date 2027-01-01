import {giwaSepolia, MOCK_USDC} from "@mapae/shared";
import {ARCADE_PAY_TO} from "@mapae/arcade/tickets";
import {useQuery} from "@tanstack/react-query";
import {ArrowUpRightIcon, RefreshIcon} from "../brand/icons";
import {useState, type ReactNode} from "react";
import {formatEther, parseGwei} from "viem";
import {useAccount} from "wagmi";
import {explorerAddressUrl, explorerTxUrl} from "../lib/config";
import {shortAddress} from "../lib/dial";
import {useLocale} from "../lib/locale";
import {FlowReport} from "./FlowReport";
import {marketRequest} from "./client";
import type {MarketData} from "./data-api";
import {dataRequest, type DataTool} from "./data-tools";

type Props = {name?: DataTool; value?: string; actions?: (address: string) => ReactNode};
export function NetworkReport({name = "network", value = "", actions}: Props) {
    const ko = useLocale().locale === "ko";
    const {address} = useAccount();
    const [draft, setDraft] = useState(value),
        [search, setSearch] = useState(value);
    const [units, setUnits] = useState("100000");
    const requiresInput = name === "account" || name === "receipt" || name === "flows";
    const request = (text: string) => dataRequest(requiresInput ? {tool: name, value: text.trim()} : {tool: name});
    const current = request(draft);
    const submitted = request(search);
    const {data, isError, isFetching, refetch} = useQuery({
        queryKey: ["market-giwa", submitted],
        enabled: !!submitted,
        queryFn: async () => (await marketRequest("/data", {method: "POST", body: submitted})) as MarketData,
        retry: false,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        gcTime: 0,
    });
    const label =
        name === "receipt"
            ? ko
                ? "공개 트랜잭션 해시"
                : "Public transaction hash"
            : name === "account"
              ? ko
                  ? "소유자 지갑 주소"
                  : "Owner wallet address"
              : ko
                ? "조회할 계정 주소"
                : "Account address";
    return (
        <div className="mk-network">
            <div className="mk-line">
                <strong>GIWA Sepolia</strong>
                {submitted && (
                    <button className="mk-refresh" type="button" disabled={isFetching} onClick={() => void refetch()}>
                        <RefreshIcon size={14} aria-hidden="true" />
                        {ko ? "새로고침" : "Refresh"}
                    </button>
                )}
            </div>
            {name === "flows" && (
                <p className="mkt-quiet">
                    {ko
                        ? `최근 10,000블록의 ${MOCK_USDC.symbol} 이동을 분석합니다. 동일 주소 간 전송은 제외합니다.`
                        : `Analyze ${MOCK_USDC.symbol} over the latest 10,000 blocks. Self-transfers are excluded.`}
                </p>
            )}
            {requiresInput && (
                <form
                    className="mk-chain-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (!current) return;
                        if (draft === search) void refetch();
                        else setSearch(draft);
                    }}
                >
                    <label>
                        {label}
                        <input
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="0x…"
                            type="text"
                            value={draft}
                            maxLength={66}
                            aria-invalid={!!draft && !current}
                            onChange={(e) => setDraft(e.target.value)}
                        />
                    </label>
                    <button className="mapae-action mapae-action-primary mapae-action-small" disabled={!current || isFetching}>
                        {ko ? "조회" : "Check"}
                    </button>
                    {name === "flows" && !draft && (
                        <button className="mk-refresh" type="button" onClick={() => setDraft(ARCADE_PAY_TO)}>
                            {ko ? "마패 아케이드 주소" : "MAPAE Arcade example"}
                        </button>
                    )}
                    {address && name !== "receipt" && (
                        <button className="mk-refresh" type="button" onClick={() => setDraft(address)}>
                            {ko ? "내 지갑 주소" : "Use wallet"}
                        </button>
                    )}
                    <small>
                        {ko ? "공개된 값만 입력하세요. 개인 키는 절대 입력하지 마세요." : "Public identifiers only. Never enter a private key."}
                    </small>
                    {draft && !current && <small role="alert">{ko ? "입력 형식을 확인하세요." : "Invalid format."}</small>}
                </form>
            )}
            {isFetching && !data && <span role="status">{ko ? "체인에서 조회 중…" : "Reading on-chain data…"}</span>}
            {isError && (
                <span role="alert">{ko ? "조회하지 못했습니다. 잠시 후 다시 시도하세요." : "Could not load data. Try again shortly."}</span>
            )}
            {data && (!requiresInput || draft.trim() === search.trim()) && (
                <>
                    {data.tool === "network" && (
                        <dl className="mk-stats">
                            <div>
                                <dt>{ko ? "블록" : "Block"}</dt>
                                <dd>
                                    <a
                                        href={`${giwaSepolia.blockExplorers.default.url}/block/${data.block}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        #{data.block}
                                        <ArrowUpRightIcon size={14} />
                                    </a>
                                </dd>
                            </div>
                            <div>
                                <dt>{ko ? "트랜잭션" : "Transactions"}</dt>
                                <dd>{data.transactions}</dd>
                            </div>
                            <div>
                                <dt>{ko ? "가스 사용률" : "Gas used"}</dt>
                                <dd>{data.gas}%</dd>
                            </div>
                        </dl>
                    )}
                    {data.tool === "fees" && (
                        <>
                            <label className="mk-gas-input">
                                {ko ? "가스 단위" : "Gas units"}
                                <input inputMode="numeric" value={units} maxLength={9} onChange={(e) => setUnits(e.target.value)} />
                            </label>
                            <dl className="mk-stats">
                                <div>
                                    <dt>{ko ? "가스 가격" : "Gas price"} · Gwei</dt>
                                    <dd>{data.gasPriceGwei}</dd>
                                </div>
                                <div>
                                    <dt>{ko ? "기본 요금" : "Base fee"} · Gwei</dt>
                                    <dd>{data.baseFeeGwei ?? "—"}</dd>
                                </div>
                                <div>
                                    <dt>{ko ? "예상 실행 비용" : "Est. execution"} · ETH</dt>
                                    <dd>{/^[1-9]\d{0,8}$/.test(units) ? formatEther(BigInt(units) * parseGwei(data.gasPriceGwei)) : "—"}</dd>
                                </div>
                            </dl>
                            <small>
                                {ko ? "실행 비용만 계산하며 별도 데이터 수수료는 제외합니다." : "Execution only. Excludes separate data fees."}
                            </small>
                        </>
                    )}
                    {data.tool === "account" && (
                        <>
                            <p>
                                {ko ? "결제 계정" : "Payer"} · {data.deployed ? (ko ? "배포됨" : "Deployed") : ko ? "배포 전" : "Undeployed"}
                                <br />
                                <a href={explorerAddressUrl(data.payer)} target="_blank" rel="noreferrer">
                                    {data.payer} <ArrowUpRightIcon size={15} aria-hidden="true" />
                                </a>
                            </p>
                            <dl className="mk-stats">
                                <div>
                                    <dt>{ko ? "지갑" : "Wallet"} · ETH</dt>
                                    <dd>{data.ownerEth}</dd>
                                </div>
                                <div>
                                    <dt>
                                        {ko ? "지갑" : "Wallet"} · {MOCK_USDC.symbol}
                                    </dt>
                                    <dd>{data.ownerMusdc}</dd>
                                </div>
                                <div>
                                    <dt>
                                        {ko ? "결제 계정" : "Payer"} · {MOCK_USDC.symbol}
                                    </dt>
                                    <dd>{data.payerMusdc}</dd>
                                </div>
                            </dl>
                        </>
                    )}
                    {data.tool === "flows" && <FlowReport data={data} />}
                    {data.tool === "receipt" && (
                        <div>
                            <a href={explorerTxUrl(data.hash)} target="_blank" rel="noreferrer">
                                {shortAddress(data.hash)} <ArrowUpRightIcon size={15} aria-hidden="true" />
                            </a>{" "}
                            ·{" "}
                            {data.state === "unconfirmed"
                                ? ko
                                    ? "미확인 트랜잭션"
                                    : "Unconfirmed"
                                : data.state === "success"
                                  ? ko
                                      ? "성공"
                                      : "Success"
                                  : ko
                                    ? "실패"
                                    : "Reverted"}
                            {"transfers" in data && (
                                <>
                                    <p>
                                        #{data.mined} · {data.gasUsed} gas · {MOCK_USDC.symbol} {ko ? "송금" : "transfers"}{" "}
                                        {data.transfers.length}/{data.count}
                                    </p>
                                    {data.transfers.map((row, i) => (
                                        <p key={i}>
                                            {shortAddress(row.from)} → {shortAddress(row.to)} · {row.amount} {MOCK_USDC.symbol}
                                        </p>
                                    ))}
                                </>
                            )}
                        </div>
                    )}
                    <small>
                        {ko ? "조회 기준 블록" : "As of block"} #{data.block} ·{" "}
                        {new Date(data.timestamp).toLocaleString(ko ? "ko-KR" : "en-GB")}
                    </small>
                </>
            )}
            {actions?.(current?.tool === "flows" ? current.value : "")}
        </div>
    );
}
