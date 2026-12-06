import {createFileRoute} from "@tanstack/react-router";
import {MarketplacePage} from "../marketplace/MarketplacePage";

/**
 * The marketplace on a combined dev server. Production serves it at marketplace.mapae.io's
 * root (`siteSurface === "marketplace"`); this address exists so one `vite dev` shows every
 * site. The title, description and canonical come from the root route, which knows this path.
 */
export const Route = createFileRoute("/marketplace")({
    component: MarketplacePage,
});
