import {Wordmark} from "../brand/marks";

export function ArcadeBrand() {
    return <span className="arc-brand-lockup">
        <img className="arc-brand-emblem" src="/arcade/arcade-emblem.webp" width={32} height={36} alt="" />
        <span className="arc-brand-type"><Wordmark height={17} /><b>ARCADE</b></span>
    </span>;
}
