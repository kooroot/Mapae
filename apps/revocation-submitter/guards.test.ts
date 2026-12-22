import {describe, expect, test} from "bun:test";
import {SPONSORED_REVOCATION_GAS} from "@mapae/delegation";
import {MAX_HANDLE_OPS_GAS, SenderHolds, handleOpsGas} from "./guards.js";
import {address} from "./test-support.js";

describe("handleOpsGas", () => {
    test("leaves the inner call its full limit after both 63/64 cuts", () => {
        const gas = handleOpsGas(SPONSORED_REVOCATION_GAS);
        const {callGasLimit, verificationGasLimit, preVerificationGas} = SPONSORED_REVOCATION_GAS;
        // Everything before the inner call has already burned its own limit by then.
        const innerFrame = ((gas - preVerificationGas) * 63n) / 64n - verificationGasLimit;
        // `innerHandleOp`: gasleft() * 63 / 64 >= callGasLimit + INNER_GAS_OVERHEAD.
        expect((innerFrame * 63n) / 64n).toBeGreaterThanOrEqual(callGasLimit + 10_000n);
    });

    test("fits the profile this repo signs, with the cap a third above it", () => {
        expect(handleOpsGas(SPONSORED_REVOCATION_GAS)).toBe(773_999n);
        expect(MAX_HANDLE_OPS_GAS).toBe(1_000_000n);
    });
});

describe("SenderHolds", () => {
    test("holds a sender for its whole duration and not a millisecond more", () => {
        const holds = new SenderHolds<string>(1_000, 10);
        holds.start(address(1), "reverted", 5_000);

        expect(holds.current(address(1), 5_999)).toBe("reverted");
        expect(holds.current(address(2), 5_999)).toBeUndefined();
        expect(holds.current(address(1), 6_000)).toBeUndefined();
    });

    test("starts over at a second one, with the second one's reason", () => {
        const holds = new SenderHolds<string>(1_000, 10);
        holds.start(address(1), "first", 0);
        holds.start(address(1), "second", 900);

        expect(holds.current(address(1), 1_899)).toBe("second");
    });

    test("ends before its time when told to", () => {
        const holds = new SenderHolds<string>(1_000, 10);
        holds.start(address(1), "first", 0);
        holds.end(address(1));

        expect(holds.current(address(1), 1)).toBeUndefined();
    });

    test("never holds more senders than its bound, and lets the oldest go first", () => {
        const holds = new SenderHolds<string>(1_000, 2);
        holds.start(address(1), "a", 0);
        holds.start(address(2), "b", 1);
        // A second hold makes address(1) the newest, so address(2) is the oldest now.
        holds.start(address(1), "c", 2);
        holds.start(address(3), "d", 3);

        expect([1, 2, 3].map((suffix) => holds.current(address(suffix), 4))).toEqual(["c", undefined, "d"]);
    });
});
