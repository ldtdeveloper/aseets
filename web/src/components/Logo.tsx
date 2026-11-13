import { useId } from 'react';

/** Brand colours. Indigo carries text and buttons; saffron is the accent; white text never sits on saffron or gold. */
export const BRAND = {
  indigo: '#1F2A6B', saffron: '#F28C28', gold: '#E8B023', teal: '#0F8B8D', rose: '#D9455F', grey: '#6B7280',
};

const PETAL = 'M50,86 C37,66 39,36 50,14 C61,36 63,66 50,86 Z';

/** The lotus mark (same drawing as public/parisampat-mark.svg). `base` recolours the base arc, e.g. white on indigo. */
export function LogoMark({ size = 40, base = BRAND.indigo, title = 'Parisampat' }: { size?: number; base?: string; title?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={title} style={{ flex: 'none', display: 'block' }}>
      <defs>
        <linearGradient id={`${id}rs`} x1="0" y1="1" x2="0" y2="0"><stop offset="0" stopColor={BRAND.rose} /><stop offset="1" stopColor={BRAND.saffron} /></linearGradient>
        <linearGradient id={`${id}sg`} x1="0" y1="1" x2="0" y2="0"><stop offset="0" stopColor={BRAND.saffron} /><stop offset="1" stopColor={BRAND.gold} /></linearGradient>
      </defs>
      <g transform="translate(50 54) scale(0.8) translate(-50 -54)">
        <path d={PETAL} transform="rotate(-62 50 86)" fill={BRAND.teal} fillOpacity={0.95} />
        <path d={PETAL} transform="rotate(62 50 86)" fill={BRAND.teal} fillOpacity={0.95} />
        <path d={PETAL} transform="rotate(-31 50 86)" fill={`url(#${id}rs)`} />
        <path d={PETAL} transform="rotate(31 50 86)" fill={`url(#${id}rs)`} />
        <path d={PETAL} fill={`url(#${id}sg)`} />
        <path d="M18,88 Q50,100 82,88" fill="none" stroke={base} strokeWidth={6} strokeLinecap="round" />
      </g>
    </svg>
  );
}

/**
 * Mark plus wordmark. `compact`: mark and "Parisampat" on one line (sidebar). `large`: with the Sanskrit
 * name and "ASSET MANAGEMENT" (login page). `inverse` for indigo backgrounds.
 */
export function Logo({ variant = 'compact', inverse = false, tagline = true }: { variant?: 'compact' | 'large'; inverse?: boolean; tagline?: boolean }) {
  const name = inverse ? '#FFFFFF' : BRAND.indigo;
  if (variant === 'compact') {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
        <LogoMark size={34} base={inverse ? '#FFFFFF' : BRAND.indigo} />
        <span style={{ fontFamily: 'Poppins, sans-serif', fontWeight: 600, fontSize: 19, color: name, letterSpacing: '-0.2px', lineHeight: 1 }}>Parisampat</span>
      </span>
    );
  }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 16 }}>
      <LogoMark size={84} base={inverse ? '#FFFFFF' : BRAND.indigo} />
      <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.1 }}>
        <span style={{ fontFamily: 'Poppins, sans-serif', fontWeight: 600, fontSize: 34, color: name, letterSpacing: '-0.5px' }}>Parisampat</span>
        {/* as in the master logo: the Sanskrit name, then the tagline on the same line */}
        <span style={{ display: 'flex', alignItems: 'baseline', gap: 14, marginTop: 2, flexWrap: 'wrap' }}>
          <span lang="sa" style={{ fontFamily: "'Tiro Devanagari Sanskrit', serif", fontWeight: 400, fontSize: 24, color: BRAND.saffron }}>परिसम्पत्</span>
          {tagline && <span style={{ fontFamily: 'Poppins, sans-serif', fontWeight: 500, fontSize: 9.5, color: inverse ? '#C9CEE6' : BRAND.grey, letterSpacing: '3px', whiteSpace: 'nowrap' }}>ASSET MANAGEMENT</span>}
        </span>
      </span>
    </span>
  );
}
