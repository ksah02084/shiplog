import 'server-only';
import { readFile } from 'node:fs/promises';

// The fonts of the generated images, read once from `assets/fonts`. The renderer (Satori) reads
// TTF, OTF and WOFF but not WOFF2, which the pages use, so the images use static TTF instances of
// the same Inter and JetBrains Mono files at the two weights they draw (regular and semibold), cut
// from the variable fonts with fontTools (OFL licenses sit beside them). Latin Extended is a
// separate file registered as the family "Inter Ext", listed after "Inter" in every font stack
// (`cards.tsx`), so a name such as "Zażółć" is drawn in the real face: the renderer takes each
// glyph from the first family that has it. Reading local files is all there is: the image routes
// make no network request.

export interface OgFont {
  name: string;
  data: Buffer;
  weight: 400 | 600;
  style: 'normal';
}

// Each file is read with a literal `new URL(..., import.meta.url)` inside `readFile`, which is the
// form the bundler can follow: it copies exactly these files into the build output.
const FONT_FILES: readonly { name: string; weight: 400 | 600; read: () => Promise<Buffer> }[] = [
  {
    name: 'Inter',
    weight: 400,
    read: () => readFile(new URL('../../assets/fonts/inter-latin-400.ttf', import.meta.url)),
  },
  {
    name: 'Inter Ext',
    weight: 400,
    read: () => readFile(new URL('../../assets/fonts/inter-latin-ext-400.ttf', import.meta.url)),
  },
  {
    name: 'Inter',
    weight: 600,
    read: () => readFile(new URL('../../assets/fonts/inter-latin-600.ttf', import.meta.url)),
  },
  {
    name: 'Inter Ext',
    weight: 600,
    read: () => readFile(new URL('../../assets/fonts/inter-latin-ext-600.ttf', import.meta.url)),
  },
  {
    name: 'JetBrains Mono',
    weight: 400,
    read: () =>
      readFile(new URL('../../assets/fonts/jetbrains-mono-latin-400.ttf', import.meta.url)),
  },
  {
    name: 'JetBrains Mono',
    weight: 600,
    read: () =>
      readFile(new URL('../../assets/fonts/jetbrains-mono-latin-600.ttf', import.meta.url)),
  },
];

let loaded: Promise<OgFont[]> | undefined;

/** The fonts, read on first use and kept for the life of the process. */
export function loadOgFonts(): Promise<OgFont[]> {
  loaded ??= Promise.all(
    FONT_FILES.map(async ({ name, weight, read }) => ({
      name,
      data: await read(),
      weight,
      style: 'normal' as const,
    })),
  ).catch((error: unknown) => {
    loaded = undefined;
    throw error;
  });
  return loaded;
}
