import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { MarkdownRichEditorHandle } from "./MarkdownRichEditor.tsx";
import { UiIcon } from "./PanelDetails.tsx";

const HEADING = "h1,h2,h3,h4,h5,h6";
type Entry = { element: HTMLElement; label: string; depth: number };

function headings(root: HTMLElement): Entry[] {
  const result: Entry[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(HEADING)) {
    if (element.closest('.cm-editor, .kn-mermaid, .katex, .milkdown-code-block')) continue;
    const label = element.textContent?.replace(/\s+/gu, " ").trim();
    if (label) result.push({ element, label, depth: Number(element.tagName[1]) });
  }
  return result;
}

// Ordinary typing, code highlighting and image loads don't rebuild the list.
function touchesHeading(record: MutationRecord): boolean {
  const target = record.target;
  if ((target instanceof Element ? target : target.parentElement)?.closest(HEADING)) return true;
  for (const nodes of [record.addedNodes, record.removedNodes]) {
    for (const node of nodes) {
      if (node instanceof HTMLElement && (node.matches(HEADING) || node.querySelector(HEADING))) return true;
    }
  }
  return false;
}

function currentSection(body: HTMLElement, items: Entry[]): number {
  if (body.scrollTop > 1 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) return items.length - 1;
  const top = body.getBoundingClientRect().top + Math.min(84, body.clientHeight * .22);
  let left = 0;
  let right = items.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (items[mid]!.element.getBoundingClientRect().top <= top) left = mid + 1;
    else right = mid;
  }
  return Math.max(0, left - 1);
}

/** The editor retains its single scroll container and ProseMirror tree across
 * all sizes. Only the outline moves between the margin and a popover. */
export function NoteOutline({ content, editor, ready, questionsOpen, label }: {
  content: RefObject<HTMLDivElement | null>;
  editor: RefObject<MarkdownRichEditorHandle | null>;
  ready: boolean;
  questionsOpen: boolean;
  label: string;
}) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLElement>(null);
  const destination = useRef<{ element: HTMLElement; top: number; reached: boolean } | null>(null);
  const [items, setItems] = useState<Entry[]>([]);
  const [active, setActive] = useState(0);
  const [wide, setWide] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [popup, setPopup] = useState(false);
  const dock = wide && pinned;
  const shown = ready && items.length > 0 && (dock || popup);

  useLayoutEffect(() => {
    const root = content.current?.querySelector<HTMLElement>(".kn-editor-body .ProseMirror");
    if (!root || !ready) {
      setItems([]);
      setPopup(false);
      return;
    }
    // Decide the default once. Adding or removing the third heading while
    // typing should not resize the document under the caret.
    const initial = headings(root);
    setItems(initial);
    setPinned(initial.length >= 3);
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = headings(root);
      setItems(next);
      if (!next.length) setPopup(false);
    };
    const observer = new MutationObserver(records => {
      if (!frame && records.some(touchesHeading)) frame = requestAnimationFrame(update);
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [content, ready]);

  useLayoutEffect(() => {
    const host = content.current;
    if (!host || !ready) return;
    const measure = () => setWide(host.clientWidth >= (questionsOpen ? 1420 : 1080));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [content, ready, questionsOpen]);

  useLayoutEffect(() => {
    if (wide) setPopup(false);
    const body = content.current?.querySelector<HTMLElement>(".kn-editor-body");
    if (!body || !shown) return;
    let frame = 0;
    const sync = () => {
      frame = 0;
      // Several headings near the end can share one scroll position. Keep
      // the one chosen by the reader until they scroll away from it.
      const goal = destination.current;
      if (goal && Math.abs(body.scrollTop - goal.top) <= 2) {
        goal.reached = true;
        const index = items.findIndex(item => item.element === goal.element);
        if (index >= 0) { setActive(index); return; }
      }
      if (goal?.reached) destination.current = null;
      setActive(currentSection(body, items));
    };
    const schedule = () => { frame ||= requestAnimationFrame(sync); };
    sync();
    body.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(body);
    if (body.firstElementChild) observer.observe(body.firstElementChild);
    return () => {
      body.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [content, items, shown, wide]);

  useLayoutEffect(() => {
    const nav = list.current;
    const current = nav?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!nav || !current || nav.matches(":focus-within")) return;
    const y = current.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    if (y < 40 || y + current.offsetHeight > nav.clientHeight - 6) nav.scrollTop += y - nav.clientHeight / 2;
  }, [active, shown, items]);

  useEffect(() => {
    if (!popup) return;
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (list.current && !path.includes(list.current) && toggle.current && !path.includes(toggle.current)) setPopup(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setPopup(false);
      toggle.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [popup]);

  const host = content.current;
  if (!host || !ready || !items.length) return <UiIcon name="note" size={17} />;
  const level = items.reduce((minimum, item) => Math.min(minimum, item.depth), 6);
  const focusItem = () => {
    const nav = list.current;
    (nav?.querySelector<HTMLButtonElement>("[aria-current]") ?? nav?.querySelector("button"))?.focus();
  };
  function jump(item: Entry) {
    const body = item.element.closest<HTMLElement>(".kn-editor-body");
    if (!body || !editor.current?.focusHeading(item.element)) return;
    const offset = body.scrollTop + item.element.getBoundingClientRect().top - body.getBoundingClientRect().top - 24;
    const top = Math.max(0, Math.min(offset, body.scrollHeight - body.clientHeight));
    destination.current = { element: item.element, top, reached: Math.abs(body.scrollTop - top) <= 2 };
    setActive(items.indexOf(item));
    body.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    setPopup(false);
  }
  return <>
    <button className="kn-outline-toggle" type="button" title={label} aria-label={label}
      aria-controls={shown ? id : undefined} aria-expanded={shown} ref={toggle}
      onClick={event => {
        if (wide) setPinned(!dock);
        else setPopup(!popup);
        if (!shown && event.detail === 0) requestAnimationFrame(focusItem);
      }}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (wide) setPinned(true);
        else setPopup(true);
        requestAnimationFrame(focusItem);
      }}><UiIcon name="outline" size={17} /></button>
    {shown && createPortal(
      <nav ref={list} className="kn-outline" id={id} data-docked={dock} aria-label={label}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : null;
          if (event.key === "Escape") toggle.current?.focus();
          else if (next !== null) buttons[Math.max(0, Math.min(next, buttons.length - 1))]?.focus();
          else return;
          event.preventDefault();
          event.stopPropagation();
        }}>
        <div className="kn-outline-heading">{label}</div>
        {items.map((item, index) =>
          <button type="button" key={index} title={item.label} aria-current={active === index ? "location" : undefined}
            style={{ paddingInlineStart: 12 + 12 * (item.depth - level) }}
            data-top={item.depth === level} onClick={() => jump(item)}>
            <span>{item.label}</span>
          </button>)}
      </nav>, host)}
  </>;
}
