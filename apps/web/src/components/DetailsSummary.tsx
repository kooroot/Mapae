import type {ReactNode} from "react";
import {ChevronDownIcon} from "../brand/icons";

export function DetailsSummary({children}: {children: ReactNode}) {
    return (
        <summary className="mapae-summary">
            {children}
            <ChevronDownIcon size={16} />
        </summary>
    );
}
