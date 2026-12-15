/** Decorative controls shared by the graph, editor and portal menus. */
const strokes = {
  outline: "M3 4h1M3 10h1M3 16h1M8 4h9M8 10h6M8 16h8",
  note: "M5 2h6.5L17 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm6.5 0v5H17M6.5 10.5h7m-7 3.2h4.3",
  edit: "M12 4.5l3.5 3.5M3 17l4.3-.9 10-10a1.6 1.6 0 0 0 0-2.2l-1.2-1.2a1.6 1.6 0 0 0-2.2 0l-10 10L3 17ZM11 17h6",
  plus: "M4 10h12M10 4v12",
  close: "M5 5l10 10M5 15 15 5",
  chat: "M5 3h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9l-5 3v-3.2A3 3 0 0 1 2 12V6a3 3 0 0 1 3-3ZM6.5 7.5h7m-7 3.5h4",
  questions: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM7.6 7.8a2.45 2.45 0 1 1 3.7 2c-.9.6-1.3.8-1.3 1.9M10 14.5h.02",
  pre: "M8 4.5h6.5A2.5 2.5 0 0 1 17 7v2a2.5 2.5 0 0 1-2.5 2.5H3m0 0 4-4m-4 4 4 4",
  depend: "M12 15.5H5.5A2.5 2.5 0 0 1 3 13v-2a2.5 2.5 0 0 1 2.5-2.5H17m0 0-4-4m4 4-4 4",
  arrow: "M3 10h14m-5-5 5 5-5 5",
  link: "M7 13l6-6M6 9 4.5 10.5a3.54 3.54 0 1 0 5 5L11 14m-2-8 1.5-1.5a3.54 3.54 0 1 1 5 5L14 11",
  trash: "M3 5.5h14m-10 0V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 13 4v1.5M5 6l.8 10a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L15 6M8.5 9v5m3-5v5",
  enter: "M17 5v6a2 2 0 0 1-2 2H3m0 0 4-4m-4 4 4 4",
  check: "M4 10.5l4 4 8-9",
  quiz: "M3 4h14v12H3zM6 8h.1M9 8h5M6 12h.1M9 12h4",
  explain: "M2 4.5C5 3.5 7 3.5 10 5c3-1.5 5-1.5 8-.5V16c-3-1-5-1-8 .5-3-1.5-5-1.5-8-.5ZM10 5v11.5",
} as const;

export function UiIcon({ name, size = 16 }: { name: keyof typeof strokes; size?: number }) {
  return <svg className="kn-glyph" width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d={strokes[name]} />
  </svg>;
}

/** Retain the translated word order, punctuation and spaces around the counter. */
export function CountLabel({ text, count }: { text: string; count: number }) {
  const value = String(count);
  const index = text.lastIndexOf(value);
  if (index < 0) return <>{text}</>;
  return <span>{text.slice(0, index)}<span className="kn-count">{value}</span>{text.slice(index + value.length)}</span>;
}

/** A fuzzy or alias match may have no literal occurrence in this label. */
export function MatchText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return <>{text}</>;
  const end = index + needle.length;
  if (text.slice(index, end).toLowerCase() !== needle.toLowerCase()) return <>{text}</>;
  return <>{text.slice(0, index)}<mark>{text.slice(index, end)}</mark>{text.slice(end)}</>;
}
