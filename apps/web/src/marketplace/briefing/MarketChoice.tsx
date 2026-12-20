import {createContext, useContext, useState, type ReactNode} from "react";
import type {Briefing} from "./api";

type Choice = {preferKrw: boolean; choose: (krw: boolean) => void};
const Context = createContext<Choice | null>(null);

// Scope the browsing preference to this marketplace session. Saved notification
// rules belong to the account and must never be changed by navigating between pages.
export function MarketChoice({children}: {children: ReactNode}) {
    const [preferKrw, choose] = useState(true);
    return <Context value={{preferKrw, choose}}>{children}</Context>;
}

export function useMarketChoice() {
    const choice = useContext(Context);
    if (!choice) throw new Error("Missing MarketChoice");
    return choice;
}

export function showKrw(data: Briefing | undefined, preferKrw: boolean) {
    if (data?.mapae !== undefined) return preferKrw && !!data.mapae?.fx;
    return data?.upbit !== undefined && (preferKrw || data.market === undefined);
}
