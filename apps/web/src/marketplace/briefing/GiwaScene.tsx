/** A giwa roofline in the same ink and vermilion as the market landscape. */
export function GiwaScene() {
    return (
        <svg
            aria-hidden="true"
            focusable="false"
            className="brief-scene"
            viewBox="0 0 320 124"
            preserveAspectRatio="xMaxYMax meet"
            fill="none"
        >
            <circle cx="216" cy="34" r="18" fill="#c64736" />
            <path d="M190 35h36m-1 4h26m-69 3h31" stroke="#f8f5ea" strokeWidth="1.35" />
            <path d="M0 102 48 91l26 3 49-21 15 2 25-15 14 3 28-13 18 5 40-21 36-5 21-8v103H0Z" fill="#d4d8c7" />
            <path d="m0 118 54-13 33 1 36-13 22-3 28-13 19 4 20-12 15-4 17-7 16-2 38-15 22-3v86H0Z" fill="#b4c1af" />
            <path d="m0 124 41-10 48 1 72-19 19-1 52-20 32-5 56-19v73Z" fill="#8c9f8d" />
            <path d="M121 124q65-21 105-18l47-16 47-11v45Z" fill="#5e786b" />
            <g stroke="#fdfcf6" strokeWidth="1.25" opacity=".8">
                <path d="M38 103h108m-16 5h50m-77-9h22m55-2h17m-135 18h109m-5 4h33" />
            </g>
            <path d="M149 41q4-1 7 2 1-4 7-5m2-12q4-1 6 2 1-4 6-4" stroke="#4c5d54" strokeWidth="1.25" strokeLinecap="round" />
            <g fill="#344a41">
                <path d="M229 94h91v30h-63l-11-18z" />
                <path d="M197 77c45 13 89-4 123-32v47q-62 17-116-4z" />
                <path d="M194 73q9 8 25 9l-5 8q-17-3-20-17Z" />
            </g>
            <g stroke="#a2b3a2" strokeWidth="1.15">
                <path d="M207 87q49 16 115-3m-105 8q45 15 106-1m-86 9q42 8 85-2m-63 13h61" />
                {Array.from({length: 15}, (_, i) => {
                    const x = i * 8;
                    return (
                        <path
                            key={i}
                            d={`M${207 + x} ${82 + x * 0.15 - x * x * 0.004}l-${1 + x * 0.07} ${3 + x * 0.07 + x * x * 0.0026}`}
                        />
                    );
                })}
                <path d="M254 105v7h8v12m7-12v12m31-12v12m8-12v12" />
            </g>
            <path d="M203 81q59 13 118-35" stroke="#22382f" strokeWidth="3.2" />
            <path d="M203 78q59 12 118-35" stroke="#63796a" strokeWidth="1.6" />
        </svg>
    );
}
