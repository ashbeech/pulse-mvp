// Concept: one component for the name and mark, used on the sign-in page and in the header.
// The SVG is inline, so it needs no request.
export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill="var(--accent)" />
        <path d="M5 17h6l3-8 5 15 3-7h5" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      PULSE
    </span>
  );
}
