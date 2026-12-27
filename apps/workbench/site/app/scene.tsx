// This public example is independent of the owner's journal and live room.
export const conversation = [
  {
    id: "maestro",
    en: ["Maestro", "Why does page one disappear?"],
    pt: ["Maestro", "Por que a primeira página some?"],
  },
  {
    id: "dev",
    en: ["Dev", "The filter skips index zero."],
    pt: ["Dev", "O filtro ignora o índice zero."],
  },
  {
    id: "review",
    en: ["Review", "Include zero. What about negatives?"],
    pt: ["Revisão", "Inclua o zero. E os negativos?"],
  },
  {
    id: "qa",
    en: ["QA", "I’ll check both cases before release."],
    pt: ["QA", "Vou testar os dois casos antes da entrega."],
  },
] as const;

const editors = [
  {
    name: "source",
    file: "pages.js",
    x: 1213,
    y: 128,
    rows: [
      "const pages = [",
      "  0, 1, 2, 3",
      "]",
      "function keep(n) {",
      "  return n >= 0",
      "}",
      "pages.filter(keep)",
    ],
  },
  {
    name: "diff",
    file: "git diff",
    x: 1486,
    y: 384,
    rows: [
      "@@ pages.js @@",
      " function keep(n) {",
      "-  return n > 0",
      "+  return n >= 0",
      " }",
      "",
      " +1  -1",
    ],
  },
  {
    name: "tests",
    file: "terminal",
    x: 1910,
    y: 197,
    rows: [
      "$ npm test",
      "  pages.test.js",
      "",
      "✓ keep(0)",
      "✓ reject(-1)",
      "✓ keep(1)",
      "3 passed",
    ],
  },
];

function color(token: string) {
  if (/^(const|function|return)$/.test(token)) return "#e7a2ff";
  if (/^\d+$/.test(token)) return "#ffc688";
  if (/^(keep|filter)$/.test(token)) return "#71dfff";
  return "#dbeafa";
}
export function Screens() {
  return (
    <>
      {editors.map(({ name, file, x, y, rows }) => (
        <g
          key={name}
          data-screen={name}
          transform={`translate(${x} ${y}) skewY(16)`}
          fontFamily="monospace"
          fontSize="8"
          fontWeight="600"
          xmlSpace="preserve"
        >
          <rect width="116" height="78" rx="2" fill="#101d2a" />
          <rect width="116" height="11" fill="#27394b" />
          <circle cx="5" cy="5.5" r="2" fill="#57debf" />
          <text x="12" y="8" fill="#d2eeff">
            {file}
          </text>
          {rows.map((line, j) => {
            const highlight = line.startsWith("+") || line.startsWith("-");
            return (
              <g key={j} transform={`translate(0 ${12 + j * 9})`}>
                {highlight && (
                  <rect
                    width="116"
                    height="9"
                    fill={line.startsWith("+") ? "#19443c" : "#552939"}
                  />
                )}
                {name !== "tests" && (
                  <text x="3" y="7" fill="#849bae">
                    {j + 1}
                  </text>
                )}
                <text
                  x={name === "tests" ? 5 : 14}
                  y="7"
                  fill={
                    line.startsWith("-")
                      ? "#ff9ca9"
                      : line.startsWith("$")
                        ? "#ffd08a"
                        : "#75f7cc"
                  }
                >
                  {name === "source"
                    ? line.split(/(\b\w+\b)/).map((part, k) => (
                        <tspan key={k} fill={color(part)}>
                          {part}
                        </tspan>
                      ))
                    : line}
                </text>
              </g>
            );
          })}
          <rect
            className="cursor"
            x={name === "diff" ? 89 : 105}
            y={name === "tests" ? 67 : 49}
            width="3"
            height="8"
            fill="#8ceaff"
          />
        </g>
      ))}
    </>
  );
}

// The guide moves along the aisle between the three workstations.
export function Guide({ speaker }: { speaker: string }) {
  return (
    <>
      <defs>
        <radialGradient id="shell" cx=".32" cy=".15" r=".85">
          <stop stopColor="#edf8ff" />
          <stop offset=".6" stopColor="#aec7db" />
          <stop offset="1" stopColor="#405163" />
        </radialGradient>
        <linearGradient id="visor" x2="0" y2="1">
          <stop stopColor="#26394d" />
          <stop offset="1" stopColor="#081120" />
        </linearGradient>
        <radialGradient id="floor">
          <stop stopColor="#040615" stopOpacity=".85" />
          <stop offset="1" stopColor="#040615" stopOpacity="0" />
        </radialGradient>
      </defs>
      {[
        [1239, 258],
        [1559, 537],
        [1947, 332],
      ].map(([x, y], i) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <g
            className="typing-hand"
            style={{ animationDelay: -1.27 * i + "s" }}
          >
            <path d="M-11 2 Q-5-9 4-5 Q11-3 10 3 L-3 10Z" fill="#eab47e" />
            {[-2, 2, 6].map((offset) => (
              <path
                key={offset}
                d={`M0 ${offset} q5 -4 11 -1`}
                stroke="#ffd19a"
                strokeWidth="3"
                strokeLinecap="round"
                fill="none"
              />
            ))}
            <path
              d="M-16 14 L-9 9"
              stroke="#5bc5ad"
              strokeWidth="14"
              strokeLinecap="round"
            />
          </g>
        </g>
      ))}
      <g transform="translate(1589 344)">
        <g data-guide="">
          <ellipse rx="48" ry="16" fill="url(#floor)" />
          <g className="hover-guide">
            <ellipse cy="-9" rx="21" ry="6" fill="url(#signal)" opacity=".8" />
            <ellipse cy="-19" rx="14" ry="6" fill="#34c1e2" />
            <path d="M-26-55 Q-28-11 0-17 Q26-15 26-55Z" fill="url(#shell)" />
            <path
              d="M-9-35L0-29 10-36"
              stroke="#145571"
              fill="none"
              strokeWidth="5"
            />
            <g transform="translate(-28 -43)">
              <rect
                x="-6"
                y="-5"
                width="13"
                height="27"
                rx="7"
                fill="url(#shell)"
                transform="rotate(22)"
              />
            </g>
            <g transform="translate(28 -43)">
              <g className="wave">
                <rect
                  x="-6"
                  y="-6"
                  width="13"
                  height="28"
                  rx="7"
                  fill="url(#shell)"
                />
              </g>
            </g>
            <g className="look">
              <rect
                x="-35"
                y="-96"
                width="70"
                height="51"
                rx="22"
                fill="url(#shell)"
              />
              <rect
                x="-40"
                y="-78"
                width="9"
                height="22"
                rx="4"
                fill="#258da9"
              />
              <rect
                x="31"
                y="-78"
                width="9"
                height="22"
                rx="4"
                fill="#258da9"
              />
              <g className="turn">
                <rect
                  x="-27"
                  y="-85"
                  width="54"
                  height="33"
                  rx="14"
                  fill="url(#visor)"
                  stroke="#7396a9"
                  strokeWidth="2"
                />
                <g className="blink" fill="#60edff">
                  <rect x="-14" y="-75" width="6" height="14" rx="3" />
                  <rect x="8" y="-75" width="6" height="14" rx="3" />
                </g>
              </g>
            </g>
            {speaker === "maestro" && <Talking x={53} y={-92} />}
          </g>
        </g>
      </g>
      {speaker === "dev" && <Talking x={1193} y={126} />}
      {speaker === "review" && <Talking x={1434} y={438} />}
      {speaker === "qa" && <Talking x={1865} y={203} />}
    </>
  );
}

function Talking({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        d="M-14-15H14Q27-15 27-1T14 13H-6L-18 22L-16 13Q-27 11-27-1T-14-15"
        fill="#0c3043"
        stroke="#71eaff"
        strokeWidth="2"
      />
      {[-10, 0, 10].map((x, i) => (
        <circle
          className="speaking"
          key={x}
          cx={x}
          cy="-1"
          r="3.5"
          fill="#a5f9ff"
          style={{ animationDelay: i * 0.18 + "s" }}
        />
      ))}
    </g>
  );
}
