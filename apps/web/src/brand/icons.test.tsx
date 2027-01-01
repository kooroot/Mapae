import {expect, test} from "bun:test";
import {renderToStaticMarkup} from "react-dom/server";
import * as icons from "./icons";

test("the icon set shares a grid, inherits colour and stays decorative by default", () => {
    const shapes = new Set<string>();
    for (const Icon of Object.values(icons)) {
        const svg = renderToStaticMarkup(<Icon size={16} />);
        expect(svg).toContain('viewBox="0 0 20 20"');
        expect(svg).toContain('width="16" height="16"');
        expect(svg).toContain('aria-hidden="true"');
        expect(svg).toContain('focusable="false"');
        expect(svg).toContain('stroke="currentColor"');
        expect(svg).toContain('<path d="M');
        expect(shapes.has(svg)).toBe(false);
        shapes.add(svg);
    }
});

test("a labelled status is exposed once and retains its styling hooks", () => {
    const svg = renderToStaticMarkup(
        <icons.VerifiedSealIcon aria-label="인증됨" className="review-mark" data-status="verified" />,
    );
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="인증됨"');
    expect(svg).not.toContain("aria-hidden");
    expect(svg).toContain('class="mapae-icon review-mark"');
    expect(svg).toContain('data-status="verified"');
});

test("small controls gain weight and solid cutouts preserve the background", () => {
    expect(renderToStaticMarkup(<icons.CheckIcon size={15} />)).toContain('stroke-width="1.8"');
    expect(renderToStaticMarkup(<icons.CheckIcon size={20} />)).toContain('stroke-width="1.65"');
    expect(renderToStaticMarkup(<icons.CheckIcon size={32} />)).toContain('stroke-width="1.55"');
    const success = renderToStaticMarkup(<icons.SuccessIcon />);
    expect(success).toContain('fill="currentColor"');
    expect(success).toContain('fill-rule="evenodd"');
});
