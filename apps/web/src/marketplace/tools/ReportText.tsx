import {Lexer, type MarkedToken, type Token, type Tokens} from "marked";
import {useMemo, type ReactNode} from "react";

// Read only the built-in tokens. Model text never supplies HTML, image requests or
// navigation targets. Report links come separately from the verified source list.
function content(tokens: Token[], depth = 0): ReactNode {
    if (depth > 16) return tokens.map((t) => t.raw).join("");
    const children = (items: Token[]) => content(items, depth + 1);
    const row = (cells: Tokens.TableCell[], header: boolean) =>
        cells.map((cell, i) =>
            header ? (
                <th key={i} scope="col">
                    {children(cell.tokens)}
                </th>
            ) : (
                <td key={i}>{children(cell.tokens)}</td>
            ),
        );
    return tokens.map((value, key) => {
        const t = value as MarkedToken;
        switch (t.type) {
            case "space":
                return null;
            case "heading":
                return <h4 key={key}>{children(t.tokens)}</h4>;
            case "paragraph":
                return <p key={key}>{children(t.tokens)}</p>;
            case "strong":
                return <strong key={key}>{children(t.tokens)}</strong>;
            case "em":
                return <em key={key}>{children(t.tokens)}</em>;
            case "del":
                return <del key={key}>{children(t.tokens)}</del>;
            case "blockquote":
                return <blockquote key={key}>{children(t.tokens)}</blockquote>;
            case "code":
                return (
                    <pre key={key}>
                        <code>{t.text}</code>
                    </pre>
                );
            case "codespan":
                return <code key={key}>{t.text}</code>;
            case "br":
                return <br key={key} />;
            case "hr":
                return <hr key={key} />;
            case "list": {
                const items = t.items.map((item, i) => <li key={i}>{children(item.tokens)}</li>);
                return t.ordered ? (
                    <ol key={key} start={t.start || 1}>
                        {items}
                    </ol>
                ) : (
                    <ul key={key}>{items}</ul>
                );
            }
            case "table":
                return (
                    <div key={key} className="kit-table" tabIndex={0}>
                        <table>
                            <thead>
                                <tr>{row(t.header, true)}</tr>
                            </thead>
                            <tbody>
                                {t.rows.map((cells, i) => (
                                    <tr key={i}>{row(cells, false)}</tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            case "link":
            case "image":
            case "text":
                return t.tokens ? children(t.tokens) : t.text;
            case "escape":
                return t.text;
            default:
                return t.raw;
        }
    });
}

export function ReportText({text}: {text: string}) {
    const result = useMemo(() => {
        try {
            return content(Lexer.lex(text, {gfm: true}));
        } catch {
            // Even malformed markup must not make the saved report unreadable.
            return text;
        }
    }, [text]);
    return <div className="kit-prose">{result}</div>;
}
