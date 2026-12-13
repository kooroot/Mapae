import {getAddress, isHash, type Address, type Hex} from "viem";
import {parseListingAddress, parseListingPrice} from "@mapae/shared/marketplace";
import {productRef, record, type ProductRef} from "./checkout";

/** One public settlement reference per wallet. No prompt, item body, signature, key, or delegation. */
export type Order = ProductRef & {
    owner: Address; payer: Address; payTo: Address; agent: Address; price: string;
    startBlock: string; expires: number; transaction?: Hex;
    state: "pending" | "settled";
};

const orderKey = (owner: Address) => `mapae.market.order.${getAddress(owner).toLowerCase()}`;

export function orderFields(input: unknown, owner: Address): Order {
    const ref = productRef(input);
    if (!ref || !record(input)) throw new Error("invalid_order");
    const payer = parseListingAddress(input.payer), payTo = parseListingAddress(input.payTo), agent = parseListingAddress(input.agent);
    if (parseListingAddress(input.owner) !== getAddress(owner) || !payer || !payTo || !agent ||
        typeof input.price !== "string" || parseListingPrice(input.price) === null ||
        typeof input.startBlock !== "string" || !/^\d{1,16}$/.test(input.startBlock) ||
        typeof input.expires !== "number" || !Number.isSafeInteger(input.expires) || input.expires <= 0 ||
        (input.transaction !== undefined && (typeof input.transaction !== "string" || !isHash(input.transaction))) ||
        (input.state !== "settled" && input.state !== "pending") || (input.state === "settled" && !input.transaction)) throw new Error("invalid_order");
    return {...ref, owner: getAddress(owner), payer, payTo, agent, price: input.price, startBlock: input.startBlock, expires: input.expires,
        state: input.state, ...(input.transaction ? {transaction: input.transaction} : {})};
}

export function lastOrder(owner: Address): Order | null {
    const raw = localStorage.getItem(orderKey(owner));
    return raw === null ? null : orderFields(JSON.parse(raw), owner);
}

export function saveOrder(order: Order) {
    const key = orderKey(order.owner);
    const data = JSON.stringify(orderFields(order, order.owner));
    localStorage.setItem(key, data);
    if (localStorage.getItem(key) !== data) throw new Error("order_storage");
}

export function clearOrder(order: Order) {
    if (lastOrder(order.owner)?.agent === order.agent) localStorage.removeItem(orderKey(order.owner));
}

export function checkOrderStorage(owner: Address): void {
    if (lastOrder(owner)?.state === "pending") throw new Error("order_pending");
    const key = orderKey(owner) + ".check";
    localStorage.setItem(key, "1");
    if (localStorage.getItem(key) !== "1") throw new Error("order_storage");
    localStorage.removeItem(key);
}
