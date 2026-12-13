import {useState} from "react";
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

export function FieldEditor({initial, save}: {initial: InputName[]; save: (fields: InputName[]) => Promise<void>}) {
    const ko = useLocale().locale === "ko";
    const [fields, set] = useState(initial);
    const [state, status] = useState<"editing" | "saving" | "saved" | "error">("editing");
    return (
        <details className="mk-input-editor">
            <summary>
                {ko ? "요청별 입력 설정" : "Configure request inputs"} · {fields.length}
            </summary>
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
            <button
                className="mkt-action mkt-action-secondary mkt-action-small"
                type="button"
                disabled={state === "saving"}
                onClick={() => {
                    status("saving");
                    void save(fields).then(
                        () => status("saved"),
                        () => status("error"),
                    );
                }}
            >
                {ko ? "입력 설정 저장" : "Save fields"}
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
