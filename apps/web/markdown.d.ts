// Markdown files are imported as their text (markdown-loader.cjs).
declare module '*.md' {
  export const text: string;
}
