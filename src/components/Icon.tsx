import type { SVGProps } from "react";

/** One set of line icons, drawn on a 24 × 24 grid. They take the colour of the text around them. */
const PATHS = {
  home: (
    <>
      <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2"/>
      <path d="M4 10h16M8 3v4M16 3v4"/>
    </>
  ),
  box: (
    <>
      <path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8"/>
    </>
  ),
  tag: (
    <>
      <path d="M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01"/>
    </>
  ),
  scan: (
    <>
      <path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M7 12h10"/>
    </>
  ),
  grid: (
    <>
      <g fill="currentColor" stroke="none">
      <circle cx="6" cy="6" r="2"/>
      <circle cx="12" cy="6" r="2"/>
      <circle cx="18" cy="6" r="2"/>
      <circle cx="6" cy="12" r="2"/>
      <circle cx="12" cy="12" r="2"/>
      <circle cx="18" cy="12" r="2"/>
      <circle cx="6" cy="18" r="2"/>
      <circle cx="12" cy="18" r="2"/>
      <circle cx="18" cy="18" r="2"/>
      </g>
    </>
  ),
  pick: (
    <>
      <path d="M9 5H6a1 1 0 00-1 1v14h14V6a1 1 0 00-1-1h-3"/>
      <rect x="9" y="3" width="6" height="4" rx="1"/>
      <path d="M8.5 14l2.5 2.5 4.5-5"/>
    </>
  ),
  case: (
    <>
      <rect x="3" y="8" width="18" height="12" rx="2"/>
      <path d="M9 8V5h6v3M3 13h18"/>
    </>
  ),
  pin: (
    <>
      <path d="M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11z"/>
      <circle cx="12" cy="10" r="2.5"/>
    </>
  ),
  van: (
    <>
      <path d="M3 6h11v11H3zM14 10h4l3 3v4h-7z"/>
      <circle cx="7.5" cy="17.5" r="2"/>
      <circle cx="17.5" cy="17.5" r="2"/>
    </>
  ),
  count: (
    <>
      <path d="M4 6l1.5 1.5L8 5M4 13l1.5 1.5L8 12M4 20l1.5 1.5L8 19M12 6h8M12 13h8M12 20h8"/>
    </>
  ),
  warning: (
    <>
      <path d="M12 4l9 16H3zM12 10v4M12 17v.5"/>
    </>
  ),
  chart: (
    <>
      <path d="M5 20V10M12 20V4M19 20v-7"/>
    </>
  ),
  "transfer-file": (
    <>
      <path d="M8 4v14M4 8l4-4 4 4M16 20V6M12 16l4 4 4-4"/>
    </>
  ),
  cog: (
    <>
      <circle cx="12" cy="12" r="3"/>
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.200 2.200M16.200 16.200l2.200 2.200M5.600 18.400l2.200-2.200M16.200 7.800l2.200-2.200"/>
      <circle cx="12" cy="12" r="6.200"/>
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9"/>
      <path d="M9.5 9.5a2.5 2.5 0 113.5 2.300c-.7.4-1 .9-1 1.700M12 16.5v.5"/>
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4"/>
      <path d="M4 21c0-4 3.5-7 8-7s8 3 8 7"/>
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5"/>
      <path d="M16 16l5 5"/>
    </>
  ),
  chevron: (
    <>
      <path d="M9 5l7 7-7 7"/>
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8" r="3.5"/>
      <path d="M2.5 20c0-3.500 2.800-6 6.500-6s6.500 2.500 6.500 6M15.500 4.800a3.500 3.500 0 010 6.400M18 14.500c2.200.8 3.500 2.800 3.500 5.500"/>
    </>
  ),
  link: <path d="M10 14a4 4 0 005.700 0l3.500-3.500a4 4 0 00-5.700-5.700L12 6.300M14 10a4 4 0 00-5.700 0l-3.500 3.500a4 4 0 005.700 5.700L12 17.700" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 7v5l3.500 2"/>
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  tick: <path d="M5 12.5l4.5 4.5L19 7" />,
} as const;

export type IconName = keyof typeof PATHS;

/** Decorative: always put words (or an aria-label) next to it. */
export function Icon({ name, className = "h-6 w-6", ...rest }: { name: IconName } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      className={`shrink-0 ${className}`} {...rest}>
      {PATHS[name]}
    </svg>
  );
}
