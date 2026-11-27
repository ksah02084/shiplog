/**
 * A contributor's avatar: the GitHub image when there is one (the CSP allows only GitHub's avatar
 * host), otherwise a neutral disc with the initial. Decorative: the name is always next to it.
 */
export function Avatar({
  name,
  url,
  size = 'md',
}: {
  name: string;
  url: string | null;
  /** `lg` is the profile header's. */
  size?: 'md' | 'lg';
}) {
  const pixels = size === 'lg' ? 56 : 20;
  const disc = size === 'lg' ? 'avatar-disc-lg' : 'avatar-disc';
  if (url) {
    return (
      // biome-ignore lint/performance/noImgElement: avatars are small remote images from a fixed host
      <img
        src={url}
        alt=""
        width={pixels}
        height={pixels}
        loading="lazy"
        referrerPolicy="no-referrer"
        className={disc}
      />
    );
  }
  return (
    <span aria-hidden="true" className={disc}>
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}
