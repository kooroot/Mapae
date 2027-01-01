import {DetailsSummary} from "../components/DetailsSummary";
import {useState} from "react";
import {parseOutputPaths, outputTerms, type OutputTerms} from "@mapae/shared/delivery";
import {useLocale} from "../lib/locale";
import {INPUTS, parseValues, type InputName, type Values} from "./inputs";

export function BuyerInputs({
    fields,
    values,
    change,
    disabled,
}: {
    fields: InputName[];
    values: Values;
    change: (v: Values) => void;
    disabled?: boolean;
}) {
    const ko = useLocale().locale === "ko";
    if (!fields.length) return null;
    return (
        <fieldset className="mk-inputs" disabled={disabled}>
            <legend>{ko ? "API 입력값" : "API inputs"}</legend>
            <p className="mkt-quiet">
                {ko
                    ? "판매자에게 공개되는 값입니다. 개인정보나 비밀키를 입력하지 마세요."
                    : "These values are sent to the seller. Keep secrets and personal information out."}
            </p>
            {fields.map((name) => (
                <label key={name}>
                    <span>
                        {INPUTS[name][ko ? 0 : 1]} · {name}
                    </span>
                    <input
                        type={name === "date" ? "date" : "text"}
                        required
                        autoComplete="off"
                        maxLength={80}
                        aria-invalid={!!values[name] && !parseValues([name], {[name]: values[name]})}
                        value={values[name] ?? ""}
                        placeholder={name === "lang" ? "ko" : name === "page" ? "1" : undefined}
                        onChange={(e) => change({...values, [name]: e.target.value})}
                    />
                </label>
            ))}
            {!parseValues(fields, values) && (
                <small>
                    {ko
                        ? "모든 항목을 80자 이내로 입력하세요. 링크와 특수문자는 제한됩니다."
                        : "Complete all fields in up to 80 characters. Links and special characters are restricted."}
                </small>
            )}
        </fieldset>
    );
}

export function FieldEditor({
    initial,
    save,
}: {
    initial?: OutputTerms & {fields: InputName[]};
    save: (fields: InputName[], terms: OutputTerms) => Promise<void>;
}) {
    const ko = useLocale().locale === "ko";
    const [fields, set] = useState(initial?.fields ?? []);
    const [outputs, setOutputs] = useState(initial?.required.join(", ") ?? "");
    const [timed, setTimed] = useState(!!initial?.timing);
    const [clock, setClock] = useState(initial?.timing?.field ?? "");
    const [minutes, setMinutes] = useState(initial?.timing?.minutes.toString() ?? "");
    const paths = parseOutputPaths(outputs.trim() ? outputs.split(",").map((s) => s.trim()) : []);
    const terms = outputTerms({required: paths, timing: timed ? {field: clock, minutes: Number(minutes)} : undefined});
    const [state, status] = useState<"editing" | "saving" | "saved" | "error">("editing");
    return (
        <details className="mk-input-editor">
            <DetailsSummary>{ko ? "입력값과 결과 검수" : "Inputs and result checks"}</DetailsSummary>
            <p className="mkt-quiet">
                {ko
                    ? "고정 GET 경로에 붙일 필수 쿼리를 4개까지 선택하세요. 서버에서 결제 전에 값을 검사하세요."
                    : "Choose up to four required query fields on your GET route. Validate them before taking payment."}
            </p>
            <div className="mk-buttons">
                {(Object.keys(INPUTS) as InputName[]).map((key) => (
                    <label key={key}>
                        <input
                            type="checkbox"
                            checked={fields.includes(key)}
                            disabled={state === "saving" || (!fields.includes(key) && fields.length >= 4)}
                            onChange={(e) => {
                                set(e.target.checked ? [...fields, key] : fields.filter((f) => f !== key));
                                status("editing");
                            }}
                        />{" "}
                        {INPUTS[key][ko ? 0 : 1]} · {key}
                    </label>
                ))}
            </div>
            <label className="mk-outputs">
                {ko ? "결과에 필요한 JSON 항목" : "Required JSON fields"}
                <input
                    type="text"
                    value={outputs}
                    maxLength={490}
                    autoComplete="off"
                    aria-invalid={!paths}
                    disabled={state === "saving"}
                    placeholder="report.title, report.date"
                    onChange={(e) => {
                        setOutputs(e.target.value);
                        status("editing");
                    }}
                />
                <small>
                    {ko
                        ? "쉼표로 6개까지 구분하세요. 새 주문부터 적용됩니다. 비워 두면 내용은 구매자가 확인해요."
                        : "Up to six comma-separated paths for new orders. Leave blank for manual review."}
                </small>
                {!paths && (
                    <small role="alert">
                        {ko
                            ? "중복 없이 영문으로 작성하세요. 점으로 4단계까지 지정할 수 있어요."
                            : "Use unique paths, up to four levels deep."}
                    </small>
                )}
            </label>
            {(timed || !!paths?.length) && (
                <label className="mk-time-option">
                    <input
                        type="checkbox"
                        disabled={state === "saving"}
                        checked={timed}
                        onChange={(e) => {
                            setTimed(e.target.checked);
                            status("editing");
                        }}
                    />
                    {ko ? "보고서 기준 시각 검사" : "Check report time"}
                </label>
            )}
            {timed && (
                <div className="mk-time-rule">
                    <p>
                        {ko
                            ? "필수 항목 중 날짜와 시간이 들어 있는 항목을 고르세요. 시간대가 포함된 ISO 8601 형식이어야 합니다."
                            : "Choose the required field containing an ISO 8601 timestamp with a time zone."}
                    </p>
                    <div className="mk-buttons">
                        {paths?.map((field) => (
                            <button
                                key={field}
                                type="button"
                                disabled={state === "saving"}
                                className={
                                    "mapae-action mapae-action-small " + (field === clock ? "mapae-action-primary" : "mapae-action-secondary")
                                }
                                aria-pressed={field === clock}
                                onClick={() => {
                                    setClock(field);
                                    status("editing");
                                }}
                            >
                                {field}
                            </button>
                        ))}
                    </div>
                    <label>
                        {ko ? "정산 시각과 허용할 차이(분)" : "Maximum difference from settlement (minutes)"}
                        <input
                            type="number"
                            min="1"
                            max="129600"
                            inputMode="numeric"
                            value={minutes}
                            disabled={state === "saving"}
                            onChange={(e) => {
                                setMinutes(e.target.value);
                                status("editing");
                            }}
                        />
                    </label>
                    {!terms && (
                        <small>
                            {ko
                                ? "시각 항목을 선택하고 1~129,600분 사이의 정수를 입력하세요."
                                : "Select a field and enter 1 to 129,600 whole minutes."}
                        </small>
                    )}
                </div>
            )}
            <button
                className="mapae-action mapae-action-secondary mapae-action-small"
                type="button"
                disabled={state === "saving" || !terms}
                onClick={() => {
                    if (!terms) return;
                    status("saving");
                    void save(fields, terms).then(
                        () => status("saved"),
                        () => status("error"),
                    );
                }}
            >
                {ko ? "설정 저장" : "Save settings"}
            </button>
            {state === "saved" && <span role="status">{ko ? " 저장했습니다." : " Saved."}</span>}
            {state === "error" && (
                <span role="alert" className="mkt-error">
                    {ko ? "저장하지 못했어요." : "Could not save."}
                </span>
            )}
        </details>
    );
}
