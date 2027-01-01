import assert from "node:assert/strict";
import {chromium} from "playwright";

// Opening a cold game chunk must position the actual board, not its loading view.
// Use the real landing build and a guest session. No wallet, RPC or outside requests.
export async function checkArcadeLayout(origin) {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({
            viewport: {width: 320, height: 670}, hasTouch: true, reducedMotion: "reduce", serviceWorkers: "block",
        });
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname.startsWith("/api/")) return route.fulfill({status: 503, json: {}});
            return route.continue();
        });
        await page.goto(origin + "/ko/arcade");
        await page.locator(".arc-entry-connect:enabled").first().waitFor();
        const picker = page.locator(".arc-room-dot");
        await picker.last().click();
        await page.locator('.arc-room[data-selected="stamp"] .arc-entry-free button').click();
        await page.locator(".arc-control-deck .mapae-action-primary").click();
        // Do not let a locator click auto-scroll an off-screen window into view.
        await page.locator(".arc-windows:not([inert]) button").first().waitFor();
        const visible = await page.locator(".arc-windows button").evaluateAll(buttons => buttons.map(button => {
            const {top, left, width, height, bottom, right} = button.getBoundingClientRect();
            return top >= 0 && left >= 0 && right <= innerWidth && bottom <= innerHeight &&
                button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }));
        assert.deepEqual(visible, Array(9).fill(true), "All nine windows must be in reach when the game begins");
        console.log("ARCADE_MOBILE_BOARD_OK");
    } finally {
        await browser.close();
    }
}
