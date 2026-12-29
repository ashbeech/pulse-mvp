// Concept: one component for the name and mark, used on the sign-in page and in the header.
// The mark is a heartbeat drawn in the same ticks as the dashboard's bars. The SVG is inline, so it needs no request.
export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
        <rect width="32" height="32" rx="10" fill="var(--accent)" />
        <path d="M6 15v3M10 15v3M14 6v14M18 12v14M22 14v5M26 15v3" fill="none" stroke="var(--on-accent)" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      PULSE
    </span>
  );
}

/** The sign-in artwork. The wave is decoration and shows no data. */
export function Poster() {
  const wave = 'M-10 420C60 420 90 330 160 330S250 430 320 430 420 250 490 250 570 330 640 330';
  return (
    <div className="poster">
      <svg aria-hidden="true" viewBox="0 0 620 560" preserveAspectRatio="xMidYMax slice">
        <defs>
          <pattern id="poster-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="3" height="9" fill="var(--on-accent)" />
          </pattern>
        </defs>
        <path d={`${wave}V570H-10Z`} fill="url(#poster-hatch)" />
        <path d={wave} fill="none" stroke="var(--on-accent)" strokeWidth="5" />
        <circle cx="490" cy="250" r="15" fill="var(--accent)" stroke="var(--tile)" strokeWidth="7" />
      </svg>
      <span className="poster-name">PULSE</span>
      <span className="poster-line">Live endpoint monitoring</span>
    </div>
  );
}
