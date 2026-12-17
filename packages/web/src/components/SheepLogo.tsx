export function SheepLogo({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Fluffy wool crown */}
      <path d="M6.6 11.1 C5.1 10.5 4.8 8.6 6.0 7.5 C6.8 6.7 8.0 6.7 8.8 7.3 C9.3 5.6 10.5 4.6 12 4.6 C13.5 4.6 14.7 5.6 15.2 7.3 C16.0 6.7 17.2 6.7 18.0 7.5 C19.2 8.6 18.9 10.5 17.4 11.1" />
      {/* Left & right drooping ears */}
      <path d="M6.6 10.7 C4.3 11.1 3.3 12.7 4.0 14.1 C4.6 15.1 6.0 14.7 6.8 13.4" />
      <path d="M17.4 10.7 C19.7 11.1 20.7 12.7 20.0 14.1 C19.4 15.1 18.0 14.7 17.2 13.4" />
      {/* Face contour */}
      <path d="M7.0 11.1 C6.8 15.3 8.6 19.3 12 19.3 C15.4 19.3 17.2 15.3 17.0 11.1" />
      {/* Eyes */}
      <circle cx="9.8" cy="13.7" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="14.2" cy="13.7" r="0.95" fill="currentColor" stroke="none" />
      {/* Nose */}
      <path d="M11.1 16.4 L12 17.2 L12.9 16.4" />
    </svg>
  );
}
