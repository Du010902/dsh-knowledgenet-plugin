import type { EditorView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";

/** Crepe does not update its embedded inputs on read-only changes. */
export function setImageEditing(block: HTMLElement, readonly: boolean): void {
  const caption = block.querySelector<HTMLInputElement>(".caption-input");
  if (caption) caption.readOnly = readonly;
  const link = block.querySelector<HTMLInputElement>(".link-input-area");
  if (link) link.disabled = readonly;
  const file = block.querySelector<HTMLInputElement>('input[type="file"]');
  if (file) file.disabled = readonly || !!file.closest('[aria-busy="true"]');
  for (const item of block.querySelectorAll<HTMLElement>(".operation-item, .uploader, .confirm")) {
    item.tabIndex = readonly ? -1 : 0;
    item.setAttribute("aria-disabled", String(readonly));
  }
}

/** The controls are part of Crepe's node view. Keep their state off the
 * document and attach events to the existing controls, not extra DOM nodes. */
export function createNoteImageControls(
  editor: () => EditorView | null,
  t: (key: string) => string,
  placeholder: string,
) {
  const attached = new WeakSet<HTMLElement>();
  const uploads = new WeakMap<File, HTMLInputElement>();

  function showState(image: HTMLImageElement, state: "loading" | "error" | "ready"): void {
    const wrapper = image.closest<HTMLElement>(".image-wrapper");
    if (!wrapper) return;
    const message = state === "loading" ? t("imageLoading") : state === "error" ? t("imageLoadRetry") : t("imageViewerOpenHint");
    wrapper.dataset.knImage = state;
    wrapper.dataset.knMessage = message;
    wrapper.setAttribute("aria-busy", String(state === "loading"));
    image.title = message;
    image.setAttribute("aria-label", [image.alt, message].filter(Boolean).join(" · "));
  }

  function position(view: EditorView, block: HTMLElement): number | null {
    const parent = block.parentNode;
    if (!parent || !view.dom.contains(block)) return null;
    const pos = view.posAtDOM(parent, Array.prototype.indexOf.call(parent.childNodes, block));
    return view.state.doc.nodeAt(pos)?.type.name === "image-block" && view.nodeDOM(pos) === block ? pos : null;
  }

  // A NodeSelection would replace the just inserted image on the next
  // keystroke. Continue in the next paragraph, creating it only if needed.
  function continueWriting(block: HTMLElement): void {
    const view = editor();
    if (!view?.editable) return;
    const pos = position(view, block);
    if (pos == null) return;
    const tr = view.state.tr;
    const end = pos + tr.doc.nodeAt(pos)!.nodeSize;
    const $end = tr.doc.resolve(end);
    const paragraph = view.state.schema.nodes.paragraph!;
    if ($end.nodeAfter?.type !== paragraph) {
      if (!$end.parent.canReplaceWith($end.index(), $end.index(), paragraph)) return;
      tr.insert(end, paragraph.create());
    }
    tr.setSelection(TextSelection.create(tr.doc, end + 1));
    view.dispatch(tr.scrollIntoView());
    view.focus();
  }

  // The upstream caption input writes after one second. Saving, undoing
  // or toggling the caption before that timeout can lose the latest edit.
  function updateCaption(block: HTMLElement, input: HTMLInputElement): void {
    const view = editor();
    if (!view?.editable) return;
    const pos = position(view, block);
    if (pos == null || view.state.doc.nodeAt(pos)?.attrs.caption === input.value) return;
    view.dispatch(view.state.tr.setNodeAttribute(pos, "caption", input.value));
    const image = block.querySelector<HTMLImageElement>(".image-wrapper img");
    if (image) image.setAttribute("aria-label", [input.value, image.title].filter(Boolean).join(" · "));
  }

  function afterInsert(block: HTMLElement): void {
    requestAnimationFrame(() => {
      const view = editor();
      if (!view?.editable || !block.isConnected || !block.querySelector(".image-wrapper")) return;
      // Upload is asynchronous. Respect a click or typing elsewhere in the meantime.
      const active = view.root.activeElement;
      if (active && active !== document.body && active !== view.dom && !block.contains(active)) return;
      if (active === view.dom && position(view, block) !== view.state.selection.from) return;
      continueWriting(block);
    });
  }

  function connect(block: HTMLElement): void {
    if (attached.has(block)) return;
    attached.add(block);
    let composing = false;
    block.addEventListener("load", event => {
      const target = event.target;
      if (target instanceof HTMLImageElement && target.getAttribute("src") !== placeholder) showState(target, "ready");
    }, true);
    block.addEventListener("error", event => {
      if (event.target instanceof HTMLImageElement) showState(event.target, "error");
    }, true);
    block.addEventListener("compositionstart", () => { composing = true; }, true);
    block.addEventListener("compositionend", event => {
      composing = false;
      const target = event.target;
      if (target instanceof HTMLInputElement && target.matches(".caption-input")) updateCaption(block, target);
    }, true);
    block.addEventListener("input", event => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.matches(".caption-input")) {
        event.stopPropagation();
        if (!composing && !(event as InputEvent).isComposing) updateCaption(block, target);
      } else if (target.matches(".link-input-area")) {
        const form = target.closest<HTMLElement>(".image-edit");
        if (form) delete form.dataset.knUploadError;
      }
    }, true);
    block.addEventListener("blur", event => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || !target.matches(".caption-input")) return;
      event.stopPropagation();
      if (!composing) updateCaption(block, target);
    }, true);
    block.addEventListener("change", event => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.files?.[0]) uploads.set(target.files[0], target);
    }, true);
    block.addEventListener("pointerdown", event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(".image-resize-handle")) {
        // The sidebar may have been resized since load. Keep Crepe's drag
        // origin in sync with the displayed size before it computes a ratio.
        const image = block.querySelector<HTMLImageElement>(".image-wrapper img");
        if (image && image.naturalWidth > 0) {
          const base = Math.min(1, block.getBoundingClientRect().width / image.naturalWidth);
          image.dataset.origin = String(image.naturalHeight * base);
          image.dataset.height = String(image.getBoundingClientRect().height);
        }
      }
      if (!event.target.closest(".operation-item")) return;
      if (block.querySelector(".caption-input")) return;
      // Crepe creates this input on the next Vue render.
      requestAnimationFrame(() => block.querySelector<HTMLInputElement>(".caption-input")?.focus());
    }, true);
    block.addEventListener("click", event => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('[aria-disabled="true"]')) {
        event.preventDefault();
        event.stopPropagation();
      } else if (event.target.closest(".confirm")) {
        const field = block.querySelector<HTMLInputElement>(".link-input-area");
        if (!field?.value.trim()) {
          event.stopPropagation();
          field?.focus();
          return;
        }
        field.value = field.value.trim();
        afterInsert(block);
      }
    }, true);
    block.addEventListener("keydown", event => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const key = event.key;
      if (event.isComposing || event.keyCode === 229 || composing) {
        // In particular the link field's own Enter handler confirms the URL.
        // Suppress that handler while leaving the IME's default action intact.
        event.stopPropagation();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (target instanceof HTMLInputElement) {
        if (key === "Enter" && target.matches(".link-input-area")) {
          const value = target.value.trim();
          if (value) {
            target.value = value;
            afterInsert(block);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          block.querySelector<HTMLInputElement>('input[type="file"]')?.click();
        } else if (key === "Enter" && target.matches(".caption-input")) {
          event.preventDefault();
          event.stopPropagation();
          updateCaption(block, target);
          continueWriting(block);
        } else if (key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (target.matches(".link-input-area") && target.value) {
            target.value = "";
            target.dispatchEvent(new Event("input", { bubbles: true }));
          } else if (target.matches(".caption-input")) {
            block.querySelector<HTMLImageElement>(".image-wrapper img")?.focus();
          } else editor()?.focus();
        }
        return;
      }
      if ((key !== "Enter" && key !== " ") || !target.matches('[role="button"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (target.matches(".operation-item")) target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      else target.click();
    }, true);
  }

  const enhance = (block: HTMLElement, readonly: boolean): void => {
    connect(block);
    const caption = block.querySelector<HTMLInputElement>(".caption-input");
    const link = block.querySelector<HTMLInputElement>(".link-input-area");
    caption?.setAttribute("aria-label", t("imageCaptionPlaceholder"));
    link?.setAttribute("aria-label", t("imageUploadPlaceholder"));
    const operation = block.querySelector<HTMLElement>(".operation-item");
    if (operation) {
      operation.title = t("imageCaptionPlaceholder");
      operation.setAttribute("aria-label", operation.title);
      operation.setAttribute("aria-expanded", String(Boolean(caption)));
    }
    for (const item of block.querySelectorAll<HTMLElement>(".operation-item, .uploader, .confirm, .image-wrapper img")) {
      item.setAttribute("role", "button");
      if (item instanceof HTMLImageElement) item.tabIndex = 0;
    }
    setImageEditing(block, readonly);
  };

  async function track(file: File, result: Promise<string>): Promise<string> {
    const input = uploads.get(file);
    const form = input?.closest<HTMLElement>(".image-edit");
    const block = form?.closest<HTMLElement>(".milkdown-image-block");
    if (!input || !form || !block) return result;
    const link = form.querySelector<HTMLInputElement>(".link-input-area");
    delete form.dataset.knUploadError;
    form.setAttribute("aria-busy", "true");
    form.dataset.knUpload = t("imageInserting");
    input.disabled = true;
    if (link) link.readOnly = true;
    try {
      const src = await result;
      if (!editor()?.editable || !form.isConnected) return "";
      afterInsert(block);
      return src;
    } catch (error) {
      form.dataset.knUploadError = error instanceof Error && error.message !== "image-save-failed" && error.message !== "read-failed"
        ? error.message : t("imageInsertFailed");
      return "";
    } finally {
      form.removeAttribute("aria-busy");
      delete form.dataset.knUpload;
      input.value = "";
      input.disabled = !editor()?.editable;
      if (link) link.readOnly = false;
    }
  }
  return { enhance, track, showState };
}
