import {expect, test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import {claimStage, ethNotOpen, NextSteps} from "./ClaimPanel";

test("ETH leads to the guardian draw and the stablecoin to an outing's allowance, Studio second, in the reader's language", () => {
    const eth = renderToStaticMarkup(<NextSteps kind="eth" locale="ko" />);
    expect(eth).toContain('class="mapae-action mapae-action-primary" href="https://mapae.io/ko/arcade/guardians"');
    expect(eth).toContain("전령 뽑으러 가기");
    expect(eth.indexOf("mapae-action-primary")).toBeLessThan(eth.indexOf("mapae-action-secondary"));
    const musdc = renderToStaticMarkup(<NextSteps kind="musdc" locale="en" />);
    expect(musdc).toContain('href="https://mapae.io/arcade/outings#arcade-allowance"');
    expect(musdc).toContain("Give an allowance in the arcade");
    expect(musdc).toContain('class="mapae-action mapae-action-secondary" href="https://app.mapae.io/"');
});

const open = {pending: false, off: false, coolingDown: false, connected: true, followed: true};
test("the hint and the lit step answer the thing that blocks the claim first", () => {
    expect(claimStage(open)).toBe("ready");
    expect(claimStage({...open, connected: false, followed: false})).toBe("connect");
    // Following first is a finished step, not a reason to ask again.
    expect(claimStage({...open, connected: false})).toBe("connect");
    expect(claimStage({...open, followed: false})).toBe("follow");
    // A reload forgets the follow; while the wait runs it is not what to do next.
    expect(claimStage({...open, followed: false, coolingDown: true})).toBe("cooldown");
    expect(claimStage({...open, followed: false, pending: true})).toBe("pending");
    expect(claimStage({...open, connected: false, followed: false, off: true})).toBe("off");
    expect(claimStage({...open, off: true, pending: true})).toBe("pending");
});

test("only a service that names no ETH mission says the tab has not opened: loading, a failed read and a closed tab do not", () => {
    const status = (missions: "x_follow_mapae"[], enabled: boolean) => ({eth: {missions, enabled}});
    expect(ethNotOpen(undefined)).toBe(false);
    expect(ethNotOpen(status(["x_follow_mapae"], false))).toBe(false);
    expect(ethNotOpen(status(["x_follow_mapae"], true))).toBe(false);
    expect(ethNotOpen(status([], false))).toBe(true);
});
