export function SheepLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Left & right sculpted lamb ears */}
      <path d="M5.6 10.7 C2.7 11.0 1.7 13.1 2.6 14.8 C3.4 16.1 5.4 15.2 6.3 13.4" />
      <path d="M18.4 10.7 C21.3 11.0 22.3 13.1 21.4 14.8 C20.6 16.1 18.6 15.2 17.7 13.4" />

      {/* Smooth tapered lamb face */}
      <path d="M6.4 11.3 C6.1 16.3 8.3 20.6 12.0 20.6 C15.7 20.6 17.9 16.3 17.6 11.3" />

      {/* 5-puff scalloped fluffy fleece crown */}
      <path
        fill="currentColor"
        fillOpacity="0.09"
        d="M5.2 11.7 C3.3 10.6 3.5 8.2 5.2 7.4 C5.7 5.1 7.9 4.2 9.4 4.9 C10.3 3.1 13.7 3.1 14.6 4.9 C16.1 4.2 18.3 5.1 18.8 7.4 C20.5 8.2 20.7 10.6 18.8 11.7 C17.6 10.5 16.1 10.5 15.2 11.3 C14.1 10.1 12.7 10.1 12.0 10.8 C11.3 10.1 9.9 10.1 8.8 11.3 C7.9 10.5 6.4 10.5 5.2 11.7 Z"
      />

      {/* Delicate fleece curl accent */}
      <path d="M10.5 7.2 C11.2 6.3 12.8 6.3 13.5 7.2" strokeWidth="1.35" opacity="0.65" />

      {/* Expressive eyes */}
      <circle cx="9.4" cy="14.3" r="1.05" fill="currentColor" stroke="none" />
      <circle cx="14.6" cy="14.3" r="1.05" fill="currentColor" stroke="none" />

      {/* Refined lamb nose & gentle smile */}
      <path d="M10.9 16.9 L12.0 17.8 L13.1 16.9" strokeWidth="1.5" />
      <path d="M12.0 17.8 L12.0 18.6" strokeWidth="1.4" />
    </svg>
  );
}
