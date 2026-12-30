// [INPUT]: Optional className for the inline Wemux mark.
// [OUTPUT]: Decorative inline SVG logo that does not depend on a public image URL.
// [POS]: Shared brand mark for public pages such as /download.
// [PROTOCOL]: Update this header when responsibilities change, then check AGENTS.md.

export function BrandLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      viewBox="0 0 512 512"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill="#000000" height="448" rx="104" width="448" x="32" y="32" />
      <rect fill="none" height="444" rx="102" stroke="#ffffff" strokeWidth="2" width="444" x="34" y="34" />
      <path d="M126 182C188 182 208 236 256 256C304 276 324 330 386 330" stroke="#ffffff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="28" />
      <path d="M126 330C188 330 208 276 256 256C304 236 324 182 386 182" stroke="#ffffff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="18" />
      <circle cx="126" cy="182" fill="#ffffff" r="20" />
      <circle cx="126" cy="330" fill="#ffffff" r="20" />
      <circle cx="386" cy="182" fill="#ffffff" r="20" />
      <circle cx="386" cy="330" fill="#ffffff" r="24" />
      <rect fill="#000000" height="108" rx="24" stroke="#ffffff" strokeWidth="12" width="108" x="202" y="202" />
      <path d="M235 238L263 256L235 274" stroke="#ffffff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="12" />
      <path d="M271 274H283" stroke="#ffffff" strokeLinecap="round" strokeWidth="12" />
    </svg>
  )
}
