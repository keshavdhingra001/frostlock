import type { ReactNode } from 'react';

interface Props {
  eyebrow: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}

/** Plain-English page header: what this page is, in one line. */
export function PageIntro({ eyebrow, title, children, actions }: Props) {
  return (
    <header className="page-intro">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
      {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div>}
    </header>
  );
}
