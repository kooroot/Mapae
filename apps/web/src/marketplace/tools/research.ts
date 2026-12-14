import type {PublicReader} from "./public-web";
import {extract} from "./extract";
import {type Sample, type Plan, ToolError} from "./model";
import {limit} from "./catalog";

// Budget the excerpt by source, so a long first site cannot crowd out competitors.
export async function research(plan: Plan, reader: PublicReader) {
    const samples: Sample[] = [];
    const max = Math.floor((limit.text - 400) / plan.inputs.length);
    for (const input of plan.inputs) {
        const r = await reader(input);
        const {title, lines} = await extract(r);
        if (!lines.length) throw new ToolError("empty");
        const match = plan.focus ? lines.filter((s) => s.toLowerCase().includes(plan.focus.toLowerCase())) : [];
        const text = [...new Set([...match, ...lines])].join("\n").slice(0, max);
        samples.push({id: r.url, lines: text.split("\n"), output: {title, text, links: [{title, url: r.url}]}});
    }
    return samples;
}
