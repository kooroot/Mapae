import {createFileRoute} from "@tanstack/react-router";
import {MarketplacePage} from "../../marketplace/MarketplacePage";

/** The Korean address for the dev marketplace page. Same component as `/marketplace` — see `ko/index.tsx`. */
export const Route = createFileRoute("/ko/marketplace")({
    component: MarketplacePage,
});
