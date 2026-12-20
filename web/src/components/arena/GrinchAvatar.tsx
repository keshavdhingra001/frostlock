export function GrinchAvatar({ mood = 'scheming', size = 40 }: { mood?: 'scheming' | 'foiled'; size?: number }) {
  return (
    <svg className={`grinch-avatar grinch-avatar--${mood}`} width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <radialGradient id="gr-face" cx="50%" cy="40%" r="60%">
          <stop offset="0%" stopColor="#b9d46e" />
          <stop offset="100%" stopColor="#6f8f34" />
        </radialGradient>
      </defs>
      {/* Santa hat */}
      <path d="M14 22 C18 6, 40 2, 50 12 L56 26 Z" fill="#ff5a36" />
      <circle cx="57" cy="27" r="4.5" fill="#f1eadb" />
      <rect x="10" y="20" width="42" height="7" rx="3.5" fill="#f1eadb" />
      {/* face */}
      <ellipse cx="31" cy="40" rx="20" ry="17" fill="url(#gr-face)" />
      {/* brows */}
      <path d="M17 33 L28 36" stroke="#1f3d14" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M45 33 L34 36" stroke="#1f3d14" strokeWidth="2.6" strokeLinecap="round" />
      {/* eyes */}
      <ellipse cx="24" cy="39" rx="3.6" ry="2.6" fill="#f2b84b" />
      <ellipse cx="38" cy="39" rx="3.6" ry="2.6" fill="#f2b84b" />
      <circle cx="24.6" cy="39.2" r="1.3" fill="#7f1d1d" />
      <circle cx="38.6" cy="39.2" r="1.3" fill="#7f1d1d" />
      {/* mouth */}
      {mood === 'scheming' ? (
        <path d="M19 47 Q31 56 44 46" fill="none" stroke="#1f3d14" strokeWidth="2.6" strokeLinecap="round" />
      ) : (
        <path d="M21 52 Q31 45 42 52" fill="none" stroke="#1f3d14" strokeWidth="2.6" strokeLinecap="round" />
      )}
    </svg>
  );
}
