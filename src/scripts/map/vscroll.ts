// A thin drawn scrollbar along a card's right edge, shown while its contents overflow (Ian, Dec 9:
// like the phone's layer chips, for the desktop layer card and the storm panel). Drawn rather than
// left to the browser, which hides scrollbars until you scroll on phones and most Macs.

/** Track `scroller`'s scroll position with a bar placed in `host` (positioned, and not the scroller). */
export function vscroll(scroller: HTMLElement, host: HTMLElement): () => void {
  const bar = document.createElement("div");
  bar.className = "map-vscroll";
  bar.setAttribute("aria-hidden", "true");
  const thumb = document.createElement("span");
  bar.append(thumb);
  host.append(bar);
  const place = () => {
    const over = scroller.scrollHeight > scroller.clientHeight + 2;
    bar.hidden = !over;
    if (!over) return;
    const h = host.getBoundingClientRect(), s = scroller.getBoundingClientRect();
    bar.style.top = `${Math.round(s.top - h.top + 6)}px`;
    bar.style.height = `${Math.max(0, Math.round(s.height - 12))}px`;
    thumb.style.height = `${((100 * scroller.clientHeight) / scroller.scrollHeight).toFixed(1)}%`;
    thumb.style.top = `${((100 * scroller.scrollTop) / scroller.scrollHeight).toFixed(1)}%`;
  };
  scroller.addEventListener("scroll", place, { passive: true });
  const ro = new ResizeObserver(place);
  ro.observe(scroller);
  // contents that grow or shrink (a chart opening) change what overflows without resizing the card
  const watch = () => { for (const c of scroller.children) ro.observe(c); };
  new MutationObserver(() => { watch(); place(); }).observe(scroller, { childList: true, subtree: true });
  watch();
  place();
  return place;
}
