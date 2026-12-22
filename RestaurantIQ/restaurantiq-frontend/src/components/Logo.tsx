/**
 * RestaurantIQ brand mark: an R built from a stem, a bowl, and an orange leg.
 *
 *   on="light" → navy mark, for light surfaces (default)
 *   on="dark"  → white mark, for navy surfaces
 */
interface LogoProps {
  /** Height in pixels. The mark is slightly narrower than it is tall. */
  size?: number;
  on?: 'light' | 'dark';
}

export function Logo({ size = 30, on = 'light' }: LogoProps) {
  const main = on === 'dark' ? '#ffffff' : '#1e3a5f';
  return (
    <svg
      width={(size * 42) / 48}
      height={size}
      viewBox="10 8 42 48"
      aria-hidden="true"
      className="flex-shrink-0"
    >
      <rect x="10" y="8" width="12" height="48" rx="2" fill={main} />
      <path d="M25 8H37A15 15 0 0 1 37 38H25Z" fill={main} />
      <path d="M25 41H40L52 56H37Z" fill="#f26b21" />
    </svg>
  );
}

export default Logo;
