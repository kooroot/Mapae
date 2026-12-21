import {useMemo} from "react";
import {useLocale} from "../../lib/locale";

export function ZoneSelect({zone, disabled, change}: {zone: string; disabled?: boolean; change: (zone: string) => void}) {
    const {locale} = useLocale();
    const options = useMemo(
        () => [...new Set(["Asia/Seoul", "Australia/Brisbane", "UTC", zone, ...Intl.supportedValuesOf("timeZone")])],
        [zone],
    );
    return (
        <label className="brief-zone">
            {locale === "ko" ? "시간대" : "Time zone"}
            <select value={zone} disabled={disabled} onChange={(e) => change(e.target.value)}>
                {options.map((value) => (
                    <option key={value}>{value}</option>
                ))}
            </select>
        </label>
    );
}
