import {z} from "zod";
import type {Venue} from "./venue-settings";
import {symbols, type Coin} from "./watch";

export const majors = ["BTC", "ETH"] as const;
export type Major = (typeof majors)[number];
export const assets = symbols.filter((s) => s !== "USDT");
export type Perp = {mark: number; funding: number; interest: number; basis: number};
export type Reading = {at: number; day?: number; usd?: number; usdt?: number; perp?: Perp};
export type Readings = Partial<Record<Coin, Reading>>;
export type Observation = {venue: Venue; checked: number; coins: Readings};
export type VenueResult = Observation | {venue: Venue; limited: true} | null;

export const positive = z.number().positive().max(1e14);
export const decimal = z
    .string()
    .regex(/^-?\d{1,16}(?:\.\d{1,22})?$/)
    .transform(Number);
export const price = decimal.pipe(positive);
