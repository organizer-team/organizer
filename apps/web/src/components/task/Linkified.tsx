import { Fragment } from 'react';

const URL_RE = /\bhttps?:\/\/[^\s<>"']+/g;
/** Punctuation that usually ends a sentence, not the URL. */
const TRAILING = /[.,;:!?)\]]+$/;

/** Splits plain text into text and `http(s)://` URL parts (no HTML is ever interpreted). */
export function splitLinks(text: string): { text: string; url?: string }[] {
  const out: { text: string; url?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0];
    const trail = TRAILING.exec(url)?.[0] ?? '';
    url = url.slice(0, url.length - trail.length);
    const start = m.index;
    if (start > last) out.push({ text: text.slice(last, start) });
    out.push({ text: url, url });
    last = start + url.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/**
 * Plain text with line breaks kept and `http(s)://` URLs as links; React escapes every part, so the
 * text can never inject markup.
 */
export function Linkified({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((p, i) =>
        p.url ? (
          <a
            key={i}
            href={p.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="break-all text-ink underline"
          >
            {p.text}
          </a>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
