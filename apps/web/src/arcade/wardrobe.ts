export const HATS = ["none", "topknot", "gat", "satgat", "samo", "ikseongwan", "jeonrip", "paeraengi", "headwrap"] as const;
export const OUTFITS = ["gonryongpo", "minister", "official", "military", "scholar", "artisan", "hemp", "performer"] as const;
export const SHOES = ["jipsin", "namaksin", "taesahye", "heukhwa", "beoseon"] as const;
export type Hat = typeof HATS[number];
export type Outfit = typeof OUTFITS[number];
export type Shoes = typeof SHOES[number];
export type Wardrobe = {hat: Hat; outfit: Outfit; shoes: Shoes};
export type WardrobeGroup = "royal" | "yangban" | "jungin" | "sangmin" | "cheonin";
type Label = {ko: string; en: string};
export const WARDROBE_PRESETS: readonly {id: string; group: WardrobeGroup; name: Label; clothes: Wardrobe}[] = [
    {id: "king", group: "royal", name: {ko: "임금님", en: "King"}, clothes: {hat: "ikseongwan", outfit: "gonryongpo", shoes: "heukhwa"}},
    {id: "minister", group: "yangban", name: {ko: "영의정", en: "Chief minister"}, clothes: {hat: "samo", outfit: "minister", shoes: "heukhwa"}},
    {id: "official", group: "yangban", name: {ko: "문관", en: "Civil official"}, clothes: {hat: "samo", outfit: "official", shoes: "heukhwa"}},
    {id: "military", group: "yangban", name: {ko: "무관", en: "Military officer"}, clothes: {hat: "jeonrip", outfit: "military", shoes: "heukhwa"}},
    {id: "scholar", group: "yangban", name: {ko: "선비", en: "Scholar"}, clothes: {hat: "gat", outfit: "scholar", shoes: "taesahye"}},
    {id: "physician", group: "jungin", name: {ko: "의원", en: "Physician"}, clothes: {hat: "topknot", outfit: "artisan", shoes: "beoseon"}},
    {id: "merchant", group: "sangmin", name: {ko: "장터꾼", en: "Market trader"}, clothes: {hat: "paeraengi", outfit: "hemp", shoes: "jipsin"}},
    {id: "traveler", group: "sangmin", name: {ko: "나그네", en: "Wanderer"}, clothes: {hat: "satgat", outfit: "hemp", shoes: "namaksin"}},
    {id: "worker", group: "cheonin", name: {ko: "일꾼", en: "Worker"}, clothes: {hat: "none", outfit: "hemp", shoes: "jipsin"}},
    {id: "performer", group: "cheonin", name: {ko: "재주꾼", en: "Performer"}, clothes: {hat: "headwrap", outfit: "performer", shoes: "taesahye"}},
];
export const wardrobeAsset = (kind: "head" | "hat" | "outfit" | "shoes", item: string) => `/arcade/wardrobe/${kind}-${item}.webp`;
export function validWardrobe(value: unknown): value is Wardrobe {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const w = value as Record<string, unknown>;
    return HATS.some(x => x === w.hat) && OUTFITS.some(x => x === w.outfit) && SHOES.some(x => x === w.shoes);
}
export function projectWardrobe(w: Wardrobe): Wardrobe {return {hat: w.hat, outfit: w.outfit, shoes: w.shoes};}
