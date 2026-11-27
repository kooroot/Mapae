import {expect, test} from "bun:test";
import {initialGrantDraft, sameAgentDraft} from "./GrantOnboarding";

const agent = {delegate: "0x00000000000000000000000000000000000000D1", name: "Shopper"} as const;

test("a fresh form starts empty; one opened for an existing agent names that agent", () => {
    expect(initialGrantDraft().delegate).toBe("");
    expect(initialGrantDraft().agentName).toBe("");
    const draft = initialGrantDraft(agent);
    expect(draft.delegate).toBe(agent.delegate);
    expect(draft.agentName).toBe("Shopper");
    // Only the agent is carried over — the limits are the new permission's to choose.
    expect({...draft, delegate: "", agentName: ""}).toEqual(initialGrantDraft());
});

test("the same-agent note holds across casing and drops once the address changes", () => {
    const draft = initialGrantDraft(agent);
    expect(sameAgentDraft(draft, agent)).toBe(true);
    expect(sameAgentDraft({...draft, delegate: ` ${agent.delegate.toLowerCase()} `}, agent)).toBe(true);
    expect(sameAgentDraft({...draft, delegate: "0x00000000000000000000000000000000000000e2"}, agent)).toBe(false);
    expect(sameAgentDraft({...draft, delegate: "0x12"}, agent)).toBe(false);
    expect(sameAgentDraft(draft, undefined)).toBe(false);
});
