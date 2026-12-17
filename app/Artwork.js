// A record sleeve drawn in the page, separate from the track's actual waveform.
export function Record({ playing = false }) {
  return (
    <div className="record" aria-hidden="true">
      <div className="vinyl"><div className={playing ? "label turning" : "label"} /></div>
      <svg className="sleeve" viewBox="0 0 200 200">
        <defs>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor="#fd633b"/><stop offset=".7" stopColor="#ffa571"/>
          </linearGradient>
          <pattern id="ridges" width="6" height="4" patternUnits="userSpaceOnUse">
            <rect width="6" height="4" fill="#201c23"/>
            <path d="M0 0H6" stroke="#fc794e" strokeWidth="1.7"/>
          </pattern>
          <filter id="paper">
            <feTurbulence baseFrequency=".68" numOctaves="3" stitchTiles="stitch" />
          </filter>
        </defs>
        <rect width="200" height="200" fill="url(#sky)" />
        <circle cx="124" cy="78" r="51" fill="#ffdea4"/>
        <path fill="url(#ridges)" d="M0 86Q26 63 72 90T145 96T200 69V200H0Z"/>
        <path fill="#231e23" d="M0 105C56 66 69 176 136 122S194 111 211 100V200H0Z"/>
        {Array.from({ length: 24 }, (_, i) => (
          <path key={i} d={`M-5 ${115 + i * 3.25} C53 ${65 + i * 6} 76 ${196 + i * 1.2} 142 ${126 + i * 3} S207 ${114 + i * 3.25} 220 ${97 + i * 3.25}`}
            fill="none" stroke="#ff9162" strokeWidth=".95" />
        ))}
        <g fill="#201d20">
          {[9, 19, 13, 24, 10, 16, 7].map((h,i) => <rect key={i} x={14 + i * 4} y={26 - h/2} width="2.4" height={h} rx="1"/>)}
        </g>
        <text x="14" y="186" fill="#fbd9c1" fontSize="8" fontFamily="monospace" letterSpacing="1.8">CM—01</text>
        <rect width="200" height="200" opacity=".21" filter="url(#paper)"/>
      </svg>
    </div>
  );
}

const paths = {
  upload: "M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  download: "M12 3v13m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  classic: "M3 9v6m4-10v14m5-17v20m5-15v10m4-8v6",
  mix: "M5 3v5m0 4v9M3 8h4v4H3zM12 3v10m0 4v4m-2-8h4v4h-4zM19 3v3m0 4v11m-2-15h4v4h-4z",
  native: "M3 4h18v16H3zM7 4v16m10-16v16M12 8v8m-2-4h4",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  back: "M20 12H4m7-7-7 7 7 7",
  replace: "M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6m6 5a9 9 0 0 1-16 4l-2-3m0 6v-6h6",
  check: "m4 12 5 5L20 6",
  close: "m6 6 12 12M6 18 18 6",
  copy: "M9 9h12v12H9Z M5 15H3V3h12v2",
  play: "M7 4v16l13-8z",
  pause: "M6 5h3v14H6zM15 5h3v14h-3z",
};

export function Icon({ name }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="icon">
    <path d={paths[name]} fill={name === "play" || name === "pause" ? "currentColor" : "none"} />
  </svg>;
}
