// A scrolling column drawn by the mod itself: only the items in view are built, so a list of any length draws in time,
// and they're ordinary elements, so rows keep their own clicks, hovers and text boxes. The owner gives every item's
// height (measure); the wheel and the always-visible thumb move it; reveal() brings an item into view.
//
// Adapted from herdr-gitview's Scroller (https://github.com/ChmaraX/herdr-gitview):
// MIT License, Copyright (c) 2026 Adam Chmara.
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and
// this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS
// PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
// HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
// ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { settings } from "herdr";

// The lane on the right the thumb runs in, and the thumb, as wide as GPUI's own always-visible bar draws them.
const LANE = 10;
const THUMB = 6;

// A measurement the host gives in zoomed px, in layout px.
export function unzoom(px) {
  const z = Number(settings().zoom);
  return Number.isFinite(z) && z > 0 ? px / z : px;
}

export class Scroller {
  constructor(id) {
    this.id = id;
    this.top = 0;
    this.height = 0; // the viewport, in layout px
    this.width = 0;
    this.sizes = [];
    this.offsets = [0];
    this.dragging = null;
    this.pending = null;
  }

  // Every item's height, in layout px.
  measure(sizes) {
    const offsets = new Array(sizes.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < sizes.length; i++) offsets[i + 1] = offsets[i] + sizes[i];
    this.sizes = sizes;
    this.offsets = offsets;
    this.clamp();
  }

  total() {
    return this.offsets[this.offsets.length - 1];
  }

  clamp() {
    if (!this.height) return;
    this.top = Math.max(0, Math.min(this.top, this.total() - this.height));
  }

  // The item at a y of the content, or -1.
  indexAt(at) {
    let lo = 0, hi = this.sizes.length - 1;
    if (hi < 0 || at < 0 || at >= this.total()) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // Item `i` at the top of the view (`top`), in its middle (`center`), or scrolled just enough to show it: on the next
  // draw that knows the view's height.
  reveal(i, { top = false, center = false, margin = 0 } = {}) {
    this.pending = { i, top, center, margin };
  }

  apply({ i, top, center, margin }) {
    if (i < 0 || i >= this.sizes.length) return;
    const a = this.offsets[i], b = this.offsets[i + 1];
    if (top) this.top = a;
    else if (center) this.top = a - (this.height - (b - a)) / 2;
    else if (a - margin < this.top) this.top = a - margin;
    else if (b + margin > this.top + this.height) this.top = b + margin - this.height;
    this.clamp();
  }

  // The element: `render(i)` builds item i. `onWidth(width, cx)` hears the view's width (zoomed px), for wrapping.
  view(t, render, onWidth) {
    if (this.pending && this.height) {
      const p = this.pending;
      this.pending = null;
      this.apply(p);
    }
    const n = this.sizes.length;
    const start = Math.max(0, this.indexAt(this.top));
    let end = start;
    while (end < n && this.offsets[end] < this.top + this.height + 1) end++;
    if (!this.height) end = Math.min(n, 30);
    const items = [];
    for (let i = start; i < end; i++) items.push(render(i));
    const total = this.total(), over = this.height > 0 && total > this.height + 1;
    const thumb = over ? Math.max(24, (this.height * this.height) / total) : 0;
    const thumbTop = over ? ((this.height - thumb) * this.top) / (total - this.height) : 0;
    return div().id(this.id).relative().size_full().overflow_hidden()
      .on_size_change((size, cx) => {
        const height = unzoom(size.height);
        if (size.width !== this.width) { this.width = size.width; onWidth?.(size.width, cx); }
        if (height === this.height) return;
        this.height = height;
        this.clamp();
        cx.notify();
      })
      .on_scroll_wheel((e, cx) => {
        const before = this.top;
        this.top -= unzoom(e.delta.y);
        this.clamp();
        if (this.top !== before) cx.notify();
      })
      .on_mouse_move((e, cx) => {
        if (!this.dragging) return;
        const d = this.dragging;
        this.top = d.top + (unzoom(e.position.y - d.y) * (total - this.height)) / Math.max(1, this.height - thumb);
        this.clamp();
        cx.notify();
      })
      .on_mouse_up("left", () => { this.dragging = null; })
      .child(v_flex().absolute().left(0).right(LANE).top(this.offsets[start] - this.top).children(items))
      .when(over, (e) => e.child(div().id(`${this.id}-thumb`).absolute().right(LANE - THUMB).top(thumbTop).w(THUMB).h(thumb)
        .bg(t.foreground + "5c").hover((s) => s.bg(t.foreground + "80"))
        .on_mouse_down("left", (ev, cx) => { this.dragging = { y: ev.position.y, top: this.top }; cx.stop_propagation(); })));
  }
}
