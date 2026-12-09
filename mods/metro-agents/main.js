// Agents in priority sections, each grouped by space; parents take their most urgent sub-agent's place.
// A finished agent stays in Done until left, seen or not.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Button, Scrollbar } from "gpui-base";
import { agents, terminals, panes, spaces, focused, run, hc, home, theme, shared, setShared, setAgentOrder, layout, checking } from "herdr";

// The list's × closes without asking, even a space's last pane, which closes the space (its folder and worktree stay).
function closePane(pane) {
  const ps = panes(), p = ps.find((x) => x.pane === pane), s = p && spaces().find((x) => (x.tabs ?? []).some((c) => c.id === p.tab));
  if (s?.tabs.length === 1 && ps.filter((x) => x.tab === p.tab).length === 1) run("space.close", { id: s.id, confirmed: true });
  else run("pane.close", { pane });
}
import { namer } from "./name.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
// Section headings are bold in the system font, which has weights (the UI font, Geist, has one).
const BOLD = ".SystemUIFont";
// A section heading's mark: the agents' state marks, standing still and full size.
const headingMark = (t, kind) => {
  const box = (el) => div().size(14).flex_none().flex().items_center().justify_center().child(el);
  if (kind === "working") return box(div().size(8).rounded_full().bg(t.ansi2));
  if (kind === "blocked") return box(div().size(8).rounded_full().bg(t.blocked));
  if (kind === "done") return box(div().size(8).rounded_full().bg(t.done));
  if (kind === "idle") return box(div().size(8).rounded_full().border(1.5).border_color(t.dim));
  if (kind === "check") return box(svg("mods/metro-chrome/icons/bookmark-filled.svg").size(11).text_color(t.accent));
  if (kind === "monitoring") return box(svg("mods/metro-chrome/icons/eye.svg").size(12).text_color(t.ansi6));
  if (kind === "pinned") return box(svg("mods/metro-chrome/icons/pin.svg").size(12).text_color(MARK.ansi1));
  if (kind === "review") return box(svg("mods/metro-chrome/icons/git-compare.svg").size(12).text_color(t.muted));
  if (kind === "terminal") return box(svg("mods/metro-chrome/icons/terminal.svg").size(12).text_color(t.muted));
  return null;
};
// How long a box takes to slide to its new place, and to fade in or out.
const MOVE = { duration: 260, easing: "ease-in-out" };
const FADE = 180;
// How long a finished agent you've looked at waits, once you've left it and its rows, before dropping to Idle.
const LINGER = 1000;
const RANK = { blocked: 4, done: 3, check: 2.5, working: 2, monitoring: 1.5, idle: 1 };
// Monitoring: Claude Code still says working after its turn ended, while a background shell or agent it started runs
// ("1 shell still running"); it reports no message while it works itself. herdr-core has that message, agents() doesn't.
const MONITOR_POLL = 2000;
const monitoringOf = (st) => st?.state === "working" && /still running/i.test(st.msg ?? "");
// A turn Claude Code holds open only to wait on a background agent reports working with no message, like real work; its
// screen tells them apart: the last line above the prompt box reads "Waiting for 1 background agent to finish".
const RULE = /^\s*─{20,}\s*$/;
const waitingOf = (screen) => {
  const lines = screen.split("\n");
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  if (rules.length < 2) return false;
  const above = lines.slice(0, rules[rules.length - 2]).findLast((l) => l.trim());
  return /Waiting for \d+ background/i.test(above ?? "");
};
// "Check again": an agent the person marked to come back to, a label on its terminal until the agent works again (metro-tabs clears it).
const CHECK = "metro.check";
const setCheck = (address, on) => hc(["label", address, `${CHECK}=${on ? "1" : ""}`]);
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SECTION = { 4: "Needs you", 3: "Done", 2.5: "Check again", 2: "Working", 1.5: "Monitoring", 1: "Idle" };
// Where each section sits, top first: what needs the person (Needs you, Done, Check again), then Working, Monitoring, Idle.
const PLACE = { 4: 6, 3: 5, 2.5: 4, 2: 3, 1.5: 2, 1: 1 };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2.5: "check", 2: "working", 1.5: "monitoring", 1: "idle" };

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
// The avatar's letter: white, or near-black on a light color such as yellow.
const ink = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) || 0);
  return 0.299 * r + 0.587 * g + 0.114 * b > 170 ? "#1f2328" : "#ffffff";
};

// An agent's state as a badge on its logo, as in the tabs: a 12px notch in the row's color at the logo's
// bottom-right corner, and in it the same marks as elsewhere, smaller. Working breathes inside the notch.
const badge = (t, kind, bg) => {
  const dot = (size) => div().absolute().left(6 - size / 2).top(6 - size / 2).size(size).rounded_full();
  const parts = [div().absolute().left(0).top(0).size(12).rounded_full().bg(bg)];
  if (kind === "working") parts.push(div().absolute().rounded_full().bg(t.ansi2 + "40")
    .loop("width", { from: 6, to: 12, period: 1800 }).loop("height", { from: 6, to: 12, period: 1800 })
    .loop("left", { from: 3, to: 0, period: 1800 }).loop("top", { from: 3, to: 0, period: 1800 }), dot(6).bg(t.ansi2));
  else if (kind === "blocked") parts.push(dot(10).bg(t.blocked));
  else if (kind === "done") parts.push(dot(8).bg(t.done));
  else if (kind === "idle") parts.push(dot(8).border(1.5).border_color(t.idle ?? t.dim));
  else if (kind === "check") parts.push(svg("mods/metro-chrome/icons/bookmark-filled.svg").absolute().left(1).top(1).size(10).text_color(t.accent));
  else if (kind === "monitoring") parts.push(svg("mods/metro-chrome/icons/eye.svg").absolute().left(1).top(1).size(10).text_color(t.ansi6));
  else return null;
  return div().absolute().left(8).top(8).size(12).children(parts);
};

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// At the right of a branch, what isn't on origin, as metro-spaces draws it (metro-projects runs git and shares each
// space's in `projects.git`): commits to push and to pull in the text's grey, then the uncommitted lines in green and red.
function gitMarks(t, g, id) {
  const n = (k, one) => `${k} ${k === 1 ? "commit" : "commits"} ${one}`;
  const arrows = [
    g.ahead > 0 && div().id(`ahead-${id}`).child(`↑${g.ahead}`)
      .tooltip(g.rewritten ? "Amended or rebased since the last push: force-push to update origin" : n(g.ahead, "not pushed")),
    g.behind > 0 && !g.rewritten && div().id(`behind-${id}`).child(`↓${g.behind}`).tooltip(n(g.behind, "to pull")),
  ].filter(Boolean);
  const lines = [
    g.add > 0 && div().text_color(t.ansi2).child(`+${g.add}`),
    g.del > 0 && div().text_color(t.ansi1).child(`−${g.del}`),
  ].filter(Boolean);
  return [
    arrows.length && h_flex().flex_none().gap(4).text_color(t.muted).children(arrows),
    lines.length && h_flex().flex_none().gap(4).children(lines),
  ].filter(Boolean);
}

export default class Agents extends View {
  init(_props, cx) {
    // Agents only monitoring, address -> what they wait on; shared as `agents.monitoring` for the tabs, pane headers and
    // overview.
    this.monitoring = shared("agents.monitoring") ?? {};
    // A turn that ends with a background shell still running keeps reporting working, now with a message.
    // `busy`: agents last polled really working; `ended`: agents seen going from that to monitoring, not looked at since.
    this.busy = new Set();
    this.ended = new Set(JSON.parse(localStorage.getItem("ended") ?? "[]"));
    if (!checking()) cx.timer.every(MONITOR_POLL, (cx) => this.pollMonitoring(cx));
    this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    // Each box's measured height, by key; what left the list, fading where it was.
    this.heights = {};
    this.ghosts = new Map();
    this.born = {};
    this.started = Date.now();
    // Finished agents still shown in Done: held while done, focused or a row is hovered, then when let go; see hold().
    this.doneAt = {};
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    // Each agent's section and its place in it (lowest first), kept across restarts; see slot().
    this.slots = JSON.parse(localStorage.getItem("slots") ?? "{}");
    // Each project's place in each section and its lowest row key, by `<section>|<project>`; see place().
    this.places = new Map();
    // When each agent and project title last changed section (ms): while it slides, it's drawn over the rest.
    this.movedAt = {};
    // Older installs kept pins in this list's storage; move them over once.
    if (shared("agents.pins") == null && localStorage.getItem("pins")) setShared("agents.pins", JSON.parse(localStorage.getItem("pins")));
  }

  // Asks herdr-core what each working agent last said; only agents saying working are asked.
  pollMonitoring(cx) {
    if (this.polling) return;
    const working = agents().filter((a) => a.status === "working").map((a) => a.address);
    for (const address of this.ended) if (!working.includes(address)) this.setEnded(address, false);
    for (const address of this.busy) if (!working.includes(address)) this.busy.delete(address);
    if (!working.length && !Object.keys(this.monitoring).length) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      const next = {}, ended = [...this.ended].join();
      try {
        await Promise.all(working.map(async (address) => {
          const r = await hc(["get", address, "--json"]).catch(() => null);
          let d = null;
          try { d = r?.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
          const tasks = Object.values(d?.records ?? {}).filter((x) => x?.state === "working").map((x) => x.title).filter(Boolean);
          if (!monitoringOf(d?.status)) {
            if (d?.status?.state !== "working" || d.status.msg || !tasks.length) { this.sawWorking(address, d); return; }
            const screen = await hc(["read", address, "--lines", "40"]).catch(() => null);
            if (screen?.code !== 0 || !waitingOf(screen.stdout)) { this.sawWorking(address, d); return; }
          } else if (this.busy.delete(address)) this.setEnded(address, true);
          next[address] = tasks.join(" · ") || d.status.msg;
        }));
      } finally { this.polling = false; }
      const moved = JSON.stringify(next) !== JSON.stringify(this.monitoring);
      if (!moved && [...this.ended].join() === ended) return;
      this.monitoring = next;
      if (moved) setShared("agents.monitoring", next);
      cx.notify();
    });
  }

  // An agent really working: no ended turn waiting to be looked at.
  sawWorking(address, d) {
    if (d?.status?.state !== "working") return;
    this.busy.add(address);
    this.setEnded(address, false);
  }

  setEnded(address, on) {
    if (this.ended.has(address) === on) return;
    if (on) this.ended.add(address); else this.ended.delete(address);
    localStorage.setItem("ended", JSON.stringify([...this.ended]));
  }

  // Pins live in shared `agents.pins`.
  get pins() {
    return shared("agents.pins") ?? [];
  }

  isFolded(id, initial = true) {
    return this.folded[id] ?? initial;
  }

  toggleFold(id, cx, initial = true) {
    this.folded[id] = !this.isFolded(id, initial);
    localStorage.setItem("folded", JSON.stringify(this.folded));
    cx.notify();
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  setPins(pins) {
    setShared("agents.pins", pins);
  }

  // Drops pins of agents that ended. Only for machines the list has heard from:
  // right after a start, or while a machine connects, its agents aren't listed yet.
  prunePins(all) {
    const machine = (addr) => (addr.includes("/") ? addr.split("/")[0] : "");
    const heard = new Set(all.map((k) => machine(k.address)));
    const live = new Set(all.filter((k) => k.state === "live").map((k) => k.address));
    const kept = this.pins.filter((p) => !heard.has(machine(p)) || live.has(p));
    if (kept.length !== this.pins.length) this.setPins(kept);
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Places agents that changed section: one arriving from a section above joins the top of its new one and one
  // from below joins the bottom, so it slides the shortest way; an agent not seen before goes by its last change.
  slot(list, sectionOf) {
    let dirty = false;
    const stays = list.filter((a) => this.slots[a.address]?.s === sectionOf(a));
    for (const a of list) {
      const s = sectionOf(a), was = this.slots[a.address];
      if (was?.s === s) continue;
      const ks = stays.filter((b) => sectionOf(b) === s).map((b) => this.slots[b.address].k);
      const k = !was ? -this.since(a) : !ks.length ? 0 : PLACE[was.s] > PLACE[s] ? Math.min(...ks) - 1 : Math.max(...ks) + 1;
      if (was) this.movedAt[a.address] = Date.now();
      this.slots[a.address] = { s, k };
      stays.push(a);
      dirty = true;
    }
    if (!dirty) return;
    for (const k of Object.keys(this.slots)) if (!this.changed[k]) delete this.slots[k];
    localStorage.setItem("slots", JSON.stringify(this.slots));
  }

  key(a) {
    return this.slots[a.address]?.k ?? 0;
  }

  // A project's place in a section moves only when a row arrives: a project new to a section goes first when its row
  // is the section's first (`top`), else last, and one whose lowest row key `k` drops goes first. A row closing or
  // leaving never moves a project. Without `k` a project keeps the place it came in at, last.
  place(live, section, project, k, top = false) {
    const id = `${section}|${project}`;
    live.add(id);
    const others = [...this.places].filter(([o]) => o !== id && o.startsWith(`${section}|`)).map(([, v]) => v.at);
    const first = others.length ? Math.min(...others) - 1 : 0, last = others.length ? Math.max(...others) + 1 : 0;
    const was = this.places.get(id);
    const at = !was ? (top ? first : last) : k != null && k < was.k ? first : was.at;
    this.places.set(id, { at, k });
    return at;
  }

  // An agent that finishes on screen goes from working straight to idle, and looking at a done agent makes it idle.
  // Either way it stays with Done while it's focused or the pointer is on a row of the list (one just clicked), and
  // drops to Idle a second after both end. Any other change moves it at once. A turn that ended with a background
  // shell still running is done the same way until looked at, then drops to Monitoring.
  hold(list, was, now) {
    const lingering = [];
    for (const a of list) {
      const d = this.doneAt[a.address];
      const resting = this.resting(a);
      const finished = a.status === "done" || (a.status === "idle" && was?.get(a.address) === "working") || (this.ended.has(a.address) && resting);
      if (a.focused) this.setEnded(a.address, false);
      if (finished || (d && resting && (a.focused || this.hovered))) this.doneAt[a.address] = { held: true };
      else if (!resting || !d) delete this.doneAt[a.address];
      // The wait starts on the render that sees it let go.
      else if (d.held) { this.doneAt[a.address] = { at: now }; lingering.push(LINGER); }
      else if (now - d.at < LINGER) lingering.push(LINGER - (now - d.at));
      else delete this.doneAt[a.address];
    }
    return lingering.length && Object.keys(this.doneAt).some((k) => list.some((a) => a.address === k && this.resting(a))) ? Math.min(...lingering) : null;
  }

  // The key of each project run's title and rail. A run keeps its key while it stays in its section; a run new to a
  // section takes the key of a run that just left another one with one of its agents, so the title slides along.
  runKeys(runs) {
    const last = this.runs ?? new Map();
    const keys = new Map(), taken = new Set();
    for (const { name } of runs) if (last.has(name)) { keys.set(name, last.get(name).key); taken.add(last.get(name).key); }
    const left = [...last].filter(([name]) => !runs.some((r) => r.name === name)).map(([, r]) => r);
    for (const { run, name } of runs) {
      if (keys.has(name)) continue;
      const from = left.find((r) => !taken.has(r.key) && run.some((a) => r.agents.includes(a.address)));
      let key = from?.key ?? name;
      if (from) this.movedAt[from.key] = Date.now();
      for (let i = 2; taken.has(key) || (!from && left.some((r) => r.key === key)); i++) key = `${name}~${i}`;
      keys.set(name, key);
      taken.add(key);
    }
    this.runs = new Map(runs.map(({ run, name }) => [name, { key: keys.get(name), agents: run.map((a) => a.address) }]));
    return keys;
  }

  // Idle, or working only to wait on a background task: what a finished agent can be held in Done from.
  resting(a) {
    return a.status === "idle" || (a.status === "working" && this.monitoring[a.address] != null);
  }

  // Its state as shown: an agent held in Done counts as done.
  // A working agent that only waits on a background shell shows as monitoring.
  shownStatus(a) {
    if (this.resting(a) && this.doneAt[a.address] != null) return "done";
    return a.status === "working" && this.monitoring[a.address] != null ? "monitoring" : a.status;
  }

  rank(a) {
    if (this.checked?.has(a.address) && a.status !== "working" && a.status !== "blocked") return RANK.check;
    return RANK[this.shownStatus(a)] ?? 0;
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, depth: lead.length + 1, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    const name = k.name || k.template || k.program?.name || k.address;
    return h_flex()
      .id(`sub-${k.address}`)
      .relative()
      .pl(10)
      .pr(10)
      .rounded(10)
      .h(32)
      .flex_none()
      .items_center()
      .gap(10)
      .text_size(12.5)
      .role("button").accessibility_label(name)
      // The shown agent is a white card, as the active tab and its terminal; a hovered one adds an obvious outline (tracked
      // in on_hover: a hover style can't change a border). Every row keeps a 1px border so none moves.
      .border(1).border_color("#00000000")
      .when(on, (el) => el.bg(t.background).border_color(t.border))
      .when(this.hovered === k.address, el => el.bg(t.background).border_color(t.dim))
      .on_hover((over, cx) => {
        if (over) this.hovered = k.address;
        else if (this.hovered === k.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => this.peek(k.address))
      // Upstream's 9px turn, hung from each ancestor's icon center (19px in, then every 20px), ending short of this icon.
      .children(s.lines.flatMap((l, j) => [
        l === "│" || l === "├" ? div().absolute().left(18.25 + 20 * j).top(0).bottom(0).w(1.5).bg(t.input) : null,
        l === "├" || l === "└" ? div().absolute().left(18.25 + 20 * j).top(-4).h(19).w(9.75).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input) : null,
      ].filter(Boolean)))
      .child(h_flex().flex_1().min_w(0).pl(s.depth * 20).gap(10).items_center()
        .child(h_flex().relative().size(18).flex_none().items_center().justify_center()
          .when(Boolean(pic), el => el.child(pic))
          .children([this.status(t, { status: st }, on || this.hovered === k.address ? t.background : t.chrome)?.id(`sub-status-${k.address}`)].filter(Boolean)))
        .child(h_flex().flex_1().min_w(0).overflow_hidden()
          .child(div().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(name))));
  }

  // The badge on an agent's 18px logo slot, labelled with its section for screen readers.
  status(t, a, bg, note = "") {
    return badge(t, a.status, bg)?.role("status").accessibility_label((SECTION[RANK[a.status]] ?? "Unknown") + note);
  }


  render(cx) {
    const t = theme();
    let list = agents();
    const was = this.listed;
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.checked = new Set(terminals().filter((k) => k.labels?.[CHECK]).map((k) => k.address));
    const all = terminals();
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A finished agent waiting to drop to Idle gets a render when its wait ends.
    const wait = this.hold(list, was, now);
    // The tabs, pane headers and Projects show the agents held in Done as done too.
    const held = list.filter((a) => this.resting(a) && this.doneAt[a.address] != null).map((a) => a.address);
    if (JSON.stringify(held) !== JSON.stringify(shared("agents.finished") ?? [])) setShared("agents.finished", held);
    if (wait != null && !(this.lingerTick && this.lingerAt <= now + wait)) {
      this.lingerTick?.cancel();
      this.lingerAt = now + wait;
      this.lingerTick = cx.timer.after(wait + 30, (cx) => { this.lingerTick = null; cx.notify(); });
    }
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    const sectionOf = (a) => rankOf(a) || RANK.idle;
    const placeOf = (a) => PLACE[sectionOf(a)] ?? 0;
    this.slot(list, sectionOf);
    list = [...list].sort((x, y) => placeOf(y) - placeOf(x) || this.key(x) - this.key(y) || y.seq - x.seq);
    // Within a section an agent joins the others of its project (as Projects groups spaces: a repo's worktrees
    // together), projects in their kept places (see place()).
    const projects = shared("projects.of") ?? {};
    const projectOf = (a) => projects[a.space] ?? { key: a.space, name: a.space_name, lead: a.space };
    const live = new Set(), opened = new Set();
    const firstOf = new Map(), groupOf = new Map();
    list.forEach((a, i) => {
      const k = `${sectionOf(a)}|${projectOf(a).key}`, top = !opened.has(sectionOf(a));
      opened.add(sectionOf(a));
      if (!firstOf.has(k)) { firstOf.set(k, i); groupOf.set(k, this.place(live, sectionOf(a), projectOf(a).key, this.key(a), top)); }
    });
    const groupKey = (a) => `${sectionOf(a)}|${projectOf(a).key}`;
    list.sort((x, y) => placeOf(y) - placeOf(x) || groupOf.get(groupKey(x)) - groupOf.get(groupKey(y)) || firstOf.get(groupKey(x)) - firstOf.get(groupKey(y)));
    this.prunePins(all);
    const pinned = this.pins.map((p) => list.find((a) => a.address === p)).filter(Boolean);
    const rest = list.filter((a) => !this.pins.includes(a.address));
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    // Only folded rows show it: open, the indented children below say so, and the icon folds them.
    // Just a dim count; the row's status carries any hidden child's urgency.
    const fold = (a, subs) => {
      return div()
        .id(`fold-${a.address}`)
        .h(20).min_w(20).flex_none()
        .px(4)
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_size(11)
        .role("button").accessibility_label("Expand sub-agents")
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleFold(a.address, cx);
        })
        .child(String(subs.length));
    };

    // A row's detail is what the agent is on, as tabs and pane headers name it.
    const label = namer();
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const branchOf = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p.branch]));
    const gitOf = shared("projects.git") ?? {};
    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 14, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      const idle = this.shownStatus(a) === "idle" && !a.focused;
      const isPinned = this.pins.includes(a.address);
      // Shown on hover in the status slot: the far edge, nothing moves, no empty gap.
      const pin = Button.new(`pin-${a.address}`)
        .size(20).flex_none().flex().items_center().justify_center()
        .rounded(4).text_color(t.dim)
        .accessibility_label(isPinned ? "Unpin" : "Pin")
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          // Reordering can move the row without a pointer-leave event.
          this.hovered = null;
          this.setPins(isPinned ? this.pins.filter((p) => p !== a.address) : [...this.pins, a.address]);
          cx.notify();
        })
        .child(svg(`mods/metro-chrome/icons/${isPinned ? "pin-off" : "pin"}.svg`).size(14).flex_none());
      // × ends the agent as the pane header's does: its pane closes, or its terminal ends when it has none.
      const close = Button.new(`close-${a.address}`)
        .size(20).flex_none().flex().items_center().justify_center()
        .rounded(4).text_color(t.dim)
        .accessibility_label("Close agent").tooltip("Close agent")
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.hovered = null;
          const pane = panes().find((p) => p.terminal === a.address);
          if (pane) closePane(pane.pane);
          else run("terminal.kill", { terminal: a.address });
          cx.notify();
        })
        .child(svg("mods/metro-chrome/icons/close.svg").size(13).flex_none());
      // A row leads with what the agent is on, under its space's name; an automatic tab number says nothing.
      const name = more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      // Hovering a parent turns its icon into the fold toggle, in the same fixed slot.
      const toggle = subs.length > 0 && this.hovered === a.address
        ? svg(`mods/metro-chrome/icons/chevron-${this.isFolded(a.address) ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.foreground)
        : pic;
      // Folded, the status shows a hidden child when it's more urgent than the agent itself.
      const folded = subs.length > 0 && this.isFolded(a.address);
      const kid = folded ? subs.map((s) => kidStatus(s.t, this.listed)).reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m)) : null;
      const fromKid = (RANK[kid] ?? 0) > (RANK[this.shownStatus(a)] ?? 0);
      const canMark = a.status !== "working" && a.status !== "blocked";
      const marked = canMark && this.checked.has(a.address);
      // Two lines, as Spaces draws a worktree: the mark, icon and name, then the branch it's on.
      const branch = branchOf.get(a.address);
      // Its space's marks, when it's on that checkout's branch.
      const git = branch && gitOf[a.space]?.branch === branch ? gitOf[a.space] : null;
      return v_flex()
        .id(`ag-${a.address}`)
        .relative()
        .w_full().min_w(0)
        .px(10)
        .py(6)
        .gap(2)
        .flex_none()
        .rounded(10)
        // The same type as the Spaces rows above: 12.5 names, 12 dim details.
        .text_size(12.5)
        // The focused agent is a white card, as the active tab and its terminal; a hovered one adds an obvious outline (tracked
        // in on_hover: a hover style can't change a border). Every row keeps a 1px border so none moves.
        .border(1).border_color("#00000000")
        .when(a.focused, (el) => el.bg(t.background).border_color(t.border))
        .role("button").accessibility_label(label(a) || a.program?.name || a.address)
        .when(this.hovered === a.address, el => el.bg(t.background).border_color(t.dim))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        // agent.focus, not pane.focus: in tabs it focuses the pane, and it picks what the agent view shows.
        // The pull requests view and the overview give way to the tabs.
        .on_click(() => {
          if (["prs", "overview"].includes(find(layout(), "view")?.active)) run("layout.select", { stack: "view", child: "main" });
          run("agent.focus", { terminal: a.address });
        })
        .child(h_flex().w_full().min_w(0).gap(10).items_center()
        // The logo carries the state as a badge. An agent at rest's badge is a toggle: keep it as Check again, or clear that.
        .child(h_flex().id(`agent-fold-${a.address}`).relative().size(18).flex_none().items_center().justify_center()
          .when(subs.length > 0, el => el.accessibility_label(this.isFolded(a.address) ? "Expand sub-agents" : "Collapse sub-agents").on_click((_e, cx) => {
            cx.stop_propagation();
            this.toggleFold(a.address, cx);
          })).when(Boolean(toggle), el => el.child(toggle))
          .children([this.status(t, fromKid ? { status: kid } : { status: marked ? "check" : this.shownStatus(a) },
            a.focused || this.hovered === a.address ? t.background : t.chrome, fromKid ? " (sub-agent)" : "")
            ?.id(`status-${a.address}`)
            .when(!fromKid && this.monitoring[a.address] != null, (el) => el.tooltip(`Monitoring: ${this.monitoring[a.address]}`))
            .when(canMark, (el) => el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); setCheck(a.address, !marked); }))].filter(Boolean)))
        .child(h_flex().flex_1().min_w(0).gap(8).items_center()
          .child(div().min_w(0).truncate().text_color(idle ? t.muted : t.foreground).child(name)))
        .when(Boolean(machine), el => el.child(div().text_size(11).text_color(t.dim).child(machine)))
        // The controls keep the line's 18px, so hovering never changes a row's height.
        .child(h_flex().id(`controls-${a.address}`).h(18).flex_none().items_center().gap(4)
          .when(folded, el => el.child(fold(a, subs)))
          .when(this.hovered === a.address, el => el.child(pin).child(close))))
        .when(Boolean(branch), el => el.child(h_flex().w_full().min_w(0).pl(28).gap(8).items_center().text_size(12).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(branch))
          .when(Boolean(git), el => el.children(gitMarks(t, git, a.address)))));
    };

    // Reviews and plain terminals, in panes like the agents: each a pane of a tab, in its space's project.
    const spaceOf = new Map(spaces().flatMap((s) => s.tabs.map((c) => [c.id, s])));
    const tabOf = new Map(spaces().flatMap((s) => s.tabs.map((c) => [c.id, c])));
    const agentPanes = new Set(agents().map((a) => a.pane));
    const focusedPane = focused()?.pane;
    const others = panes().flatMap((p) => {
      const s = spaceOf.get(p.tab);
      const kind = p.mod === "metro-review" ? "review" : p.terminal && p.status == null && !agentPanes.has(p.pane) ? "terminal" : null;
      if (!s || !kind) return [];
      return [{ kind, address: `${kind}:${p.pane}`, p, space: s.id, space_name: s.name, tab: p.tab, focused: p.pane === focusedPane }];
    });
    // A project's panes together, projects in their kept places (see place()).
    const byProject = (section, xs) => {
      const first = new Map(), group = new Map();
      xs.forEach((x, i) => {
        const p = projectOf(x).key;
        if (!first.has(p)) { first.set(p, i); group.set(p, this.place(live, section, p)); }
      });
      return [...xs].sort((x, y) => group.get(projectOf(x).key) - group.get(projectOf(y).key) || first.get(projectOf(x).key) - first.get(projectOf(y).key));
    };
    const homeDir = home();
    const tilde = (dir) => (dir && homeDir && (dir === homeDir || dir.startsWith(homeDir + "/")) ? "~" + dir.slice(homeDir.length) : dir);
    // Two lines, as an agent's: the tab's given name, else Review or the terminal's program or title; then the branch, else the folder.
    const otherRow = (x) => {
      const { p } = x, review = x.kind === "review", hovered = this.hovered === x.address;
      const tab = tabOf.get(p.tab), sum = review ? shared(`metro-review.${p.tab}`) : null;
      const name = tab?.named ? tab.name : review ? "Review" : label(p);
      const pic = review ? svg("mods/metro-chrome/icons/git-compare.svg").size(14).flex_none().text_color(t.foreground)
        : icon(p.program, 14, t.foreground) ?? svg("mods/metro-chrome/icons/terminal.svg").size(14).flex_none().text_color(t.foreground);
      const detail = (review ? sum?.branch ?? spaceOf.get(p.tab)?.branch : p.branch) || tilde(p.cwd) || "";
      const git = review ? (sum ? { add: sum.add, del: sum.del } : null)
        : p.branch && gitOf[x.space]?.branch === p.branch ? gitOf[x.space] : null;
      const close = Button.new(`close-${x.address}`)
        .size(20).flex_none().flex().items_center().justify_center()
        .rounded(4).text_color(t.dim)
        .accessibility_label(review ? "Close review" : "Close terminal").tooltip(review ? "Close review" : "Close terminal")
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.hovered = null; closePane(p.pane); cx.notify(); })
        .child(svg("mods/metro-chrome/icons/close.svg").size(13).flex_none());
      return v_flex()
        .id(`other-${x.address}`)
        .w_full().min_w(0).px(10).py(6).gap(2).flex_none().rounded(10).text_size(12.5)
        .border(1).border_color("#00000000")
        .when(x.focused, (el) => el.bg(t.background).border_color(t.border))
        .when(hovered, (el) => el.bg(t.background).border_color(t.dim))
        .role("button").accessibility_label(name)
        .on_hover((on, cx) => {
          if (on) this.hovered = x.address;
          else if (this.hovered === x.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => {
          if (["prs", "overview"].includes(find(layout(), "view")?.active)) run("layout.select", { stack: "view", child: "main" });
          run("tab.select", { id: p.tab });
          run("pane.focus", { pane: p.pane });
        })
        .child(h_flex().w_full().min_w(0).gap(10).items_center()
          .child(h_flex().size(18).flex_none().items_center().justify_center().child(pic))
          .child(div().flex_1().min_w(0).truncate().text_color(x.focused ? t.foreground : t.muted).child(name))
          .child(h_flex().h(18).flex_none().items_center().when(hovered, (el) => el.child(close))))
        .child(h_flex().w_full().min_w(0).pl(28).gap(8).items_center().text_size(12).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(detail))
          .when(Boolean(git), (el) => el.children(gitMarks(t, git, x.address))));
    };

    // Priority sections in list order, pinned agents first in their own; then reviews and terminals.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: "pinned", members: pinned }] : [];
    for (const a of rest) {
      const r = sectionOf(a);
      const id = `sec-${r}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: SECTION[r], status: SECTION_STATUS[r], members: [a] });
    }
    const reviews = byProject("review", others.filter((x) => x.kind === "review")), shells = byProject("terminal", others.filter((x) => x.kind === "terminal"));
    for (const id of this.places.keys()) if (!live.has(id)) this.places.delete(id);
    if (reviews.length) groups.push({ id: "sec-review", label: "Reviews", status: "review", members: reviews });
    if (shells.length) groups.push({ id: "sec-terminal", label: "Terminals", status: "terminal", members: shells });

    // A section's header, its still state mark and its name in bold, in its status color. Later ones keep 8px above.
    const header = (g, i) => {
      return h_flex()
        .id(g.id)
        .px(8)
        // 34px above every section but the first: the card above's 10px of padding, 14px between cards, this card's 10px.
        .when(i > 0, (el) => el.pt(34))
        .h(i > 0 ? 58 : 24)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        // Working is green, as its spinner; Idle's theme color is a faint grey meant for marks, so its header is a dark grey.
        .children([headingMark(t, g.status)].filter(Boolean))
        .child(div().min_w(0).truncate().font_family(BOLD).font_weight(700).text_size(14).text_color({ check: t.accent, working: t.ansi2, monitoring: t.ansi6, pinned: MARK.ansi1, idle: t.foreground + "bb", review: t.foreground + "bb", terminal: t.foreground + "bb" }[g.status] ?? t[g.status] ?? t.dim).child(g.label))
        // A count only where the rows don't show it at a glance: past five. Ringed, as Spaces' hidden worktrees.
        .when(g.members.length > 5, (el) => el.child(div().size(22).flex_none().rounded_full().border(1).border_color(t.border)
          .flex().items_center().justify_center().text_size(11).text_color(t.muted).child(String(g.members.length))));
    };
    // A project's avatar, in its color from Projects, and title above each run of its agents. The run hangs from
    // a rail in that color, starting under the avatar, the rows indented past it, as Projects draws a project.
    const colors = shared("space.colors") ?? {};
    const fillOf = (a) => { const c = colors[projectOf(a).lead] ?? "ansi6"; return c.startsWith("#") ? c : MARK[c] ?? t[c]; };
    const spaceTitle = (g, a, first) => {
      const fill = fillOf(a), name = projectOf(a).name || "", letter = [...(projectOf(a).initial ?? name)][0]?.toUpperCase() ?? "?";
      return h_flex().id(`${g.id}-${projectOf(a).key}-${a.address}`).h(first ? 28 : 32).pt(first ? 4 : 8).pl(8).pr(10).gap(10).flex_none().items_center()
        // The same avatar as Projects: 18px, 5px corners, an 11px letter, 8px in.
        .child(div().size(18).flex_none().rounded(5).bg(fill).flex().items_center().justify_center().text_size(11)
          .text_color(fill?.startsWith("#") ? ink(fill) : "#ffffff").child(letter))
        .child(div().min_w(0).truncate().text_size(13).text_color(t.foreground).child(name));
    };
    // The list is laid out by hand: every heading, project title, rail and row is a box at its own `top`, keyed so the
    // same box moves when its agent changes section, and slides there.
    const items = [];
    // Each box knows its section (`sec`, the section's status); `spans` are each section's first and last item.
    let sec = null; const spans = [];
    const put = (key, make, est, left = 0) => items.push({ key, make, est, left, sec });
    // A section's agents in runs of one project each, every run named by its section and project.
    const runsOf = (g, as) => {
      const runs = [];
      for (const a of as) { if (runs.at(-1) && projectOf(runs.at(-1)[0]).key === projectOf(a).key) runs.at(-1).push(a); else runs.push([a]); }
      const used = {};
      return runs.map((run) => {
        const pk = projectOf(run[0]).key, n = used[pk] = (used[pk] ?? 0) + 1;
        return { run, name: `${g.id}-${pk}${n > 1 ? `-${n}` : ""}` };
      });
    };
    const runKey = this.runKeys(groups.flatMap((g) => runsOf(g, g.members)));
    const bySpace = (g, as) => {
      runsOf(g, as).forEach(({ run, name }, ri) => {
        const key = runKey.get(name);
        put(`title-${key}`, () => spaceTitle(g, run[0], ri === 0), ri === 0 ? 28 : 32);
        // A title is always this tall, so one that moves to a section's first place or away from it slides there at once.
        items.at(-1).fixed = true;
        const from = items.length;
        run.forEach((a, i) => {
          if (a.kind) return put(`ag-${a.address}`, () => otherRow(a), 54, 26);
          const subs = this.tree(all, a.address);
          put(`ag-${a.address}`, () => row(a, i, subs), branchOf.get(a.address) ? 54 : 32, 26);
          if (!this.isFolded(a.address)) for (const sub of subs) put(`sub-${sub.t.address}`, () => this.subRow(t, sub, shown), 32, 26);
        });
        items.push({ key: `rail-${key}`, rail: true, from, to: items.length - 1, color: fillOf(run[0]) + "73", sec });
      });
    };
    groups.forEach((g, i) => {
      sec = g.status; const span = { g, i, from: items.length }; spans.push(span);
      put(`head-${g.id}`, () => header(g, i), i > 0 ? 58 : 24);
      bySpace(g, g.members);
    });
    for (let s = 0; s < spans.length; s++) spans[s].to = (spans[s + 1]?.from ?? items.length) - 1;
    // The first heading sits 18px down: the first section's card starts 8px under the bar above, as far as from the sides.
    let y = 18;
    const heightOf = (it) => (it.fixed ? it.est : this.heights[it.key] ?? it.est);
    for (const it of items) if (!it.rail) { it.top = y; y += heightOf(it); }
    // A rail runs from 2px above its first row to 4px above the end of its last.
    for (const it of items) if (it.rail) {
      const first = items[it.from], last = items[it.to];
      it.top = first.top - 2;
      it.h = last.top + heightOf(last) - first.top - 2;
    }
    // Include the last card's 10px lower edge plus 24px of scrollable space below it.
    const height = items.length ? y + 10 + 24 : y;
    // Each section sits on a light card, a third of the way from white to the sidebar's grey, tinted 4% with its color (7%
    // for Working, the one to watch), mixed solid: rows are opaque boxes so a sliding one hides what it passes, and they
    // take the card's color.
    const SEC_COLOR = { blocked: t.blocked, working: t.ansi2, monitoring: t.ansi6, pinned: MARK.ansi1, check: t.accent, done: t.done, idle: t.foreground, terminal: t.foreground, review: t.ansi5 };
    const mix = (a, b, f) => { const p = (h, i) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16); return "#" + [0, 1, 2].map((i) => Math.round(p(a, i) * (1 - f) + p(b, i) * f).toString(16).padStart(2, "0")).join(""); };
    const secBg = (s) => mix(mix(t.background, t.chrome, 0.33), SEC_COLOR[s] ?? t.foreground, s === "working" ? 0.07 : 0.04);
    const secEdge = (s) => mix(t.chrome, SEC_COLOR[s] ?? t.foreground, s === "working" ? 0.2 : 0.12);
    const bands = spans.map(({ g, i, from, to }) => {
      const head = items[from], last = items.slice(from, to + 1).filter((it) => !it.rail).at(-1);
      // A card has 10px of padding above its heading and under its last row (the heading's box holds the space above it), the
      // first 8px under the list's top. It runs 8px from both sides of the sidebar, under the scrollbar's lane on the
      // right, edged in its color a step stronger than its fill.
      const top = head.top + (i > 0 ? 24 : -10), bottom = last.top + heightOf(last) + 10;
      return div().id(`band-${g.id}`).absolute().left(-2).right(-7).top(top).h(bottom - top).rounded(8).bg(secBg(g.status))
        .border(1).border_color(secEdge(g.status))
        .transition("top", MOVE).transition("height", MOVE);
    });

    // What left the list fades where it was; what arrived fades in once it has been drawn invisible.
    const keys = new Set(items.map((it) => it.key));
    if (this.prev) {
      for (const [k, it] of this.prev) if (!keys.has(k) && !this.ghosts.has(k)) this.ghosts.set(k, { ...it, until: now + FADE + 60 });
      for (const it of items) if (!this.prev.has(it.key)) { it.arriving = true; this.born[it.key] = now; }
    }
    // What arrived fades in once what moved is nearly in place, so it never shows over a box still sliding by.
    for (const it of items) it.late = now - (this.born[it.key] ?? 0) < MOVE.duration + FADE;
    for (const k of Object.keys(this.born)) if (now - this.born[k] > 2000) delete this.born[k];
    for (const [k, g] of this.ghosts) if (keys.has(k) || g.until <= now) this.ghosts.delete(k);
    this.prev = new Map(items.map((it) => [it.key, it]));
    for (const k of Object.keys(this.heights)) if (!keys.has(k) && !this.ghosts.has(k)) delete this.heights[k];
    if ((this.ghosts.size || items.some((it) => it.arriving)) && !this.tick) {
      this.tick = cx.timer.after(items.some((it) => it.arriving) ? 20 : FADE + 80, (cx) => { this.tick = null; cx.notify(); });
    }
    // Right after the list starts, boxes snap to their measured heights; later every change slides, so a height
    // corrected mid-slide never cuts the other slides short.
    const move = now - this.started < 800 ? 0 : MOVE;
    const box = (it, gone) => {
      const shown = !gone && !it.arriving;
      const fade = it.late && !gone ? { duration: FADE, delay: MOVE.duration * 0.7 } : FADE;
      if (it.rail) return div().id(`box-${it.key}`).absolute().left(16).top(it.top).w(2).h(Math.max(0, it.h)).rounded(1).bg(it.color)
        .opacity(shown ? 1 : 0).transition("top", move).transition("height", move).transition("opacity", fade);
      // Boxes are opaque in the sidebar's color, so one sliding past another hides behind it rather than through it.
      return div().id(`box-${it.key}`).absolute().left(it.left).right(0).top(it.top).bg(it.key.startsWith("head-") ? "#00000000" : it.sec ? secBg(it.sec) : t.chrome)
        .opacity(shown ? 1 : 0).transition("top", move).transition("opacity", fade)
        .on_size_change((size, cx) => {
          if (it.fixed) return;
          if (Math.abs((this.heights[it.key] ?? -1) - size.height) < 0.5) return;
          this.heights[it.key] = size.height;
          cx.notify();
        })
        .child(it.make());
    };
    // Drawn bottom to top: what is fading out, rails, headings and titles, then agents, which pass over the rest;
    // an agent that changed section and the project title that went with it pass over everything while they slide.
    for (const k of Object.keys(this.movedAt)) if (now - this.movedAt[k] > 2000) delete this.movedAt[k];
    const moving = (it) => now - (this.movedAt[it.key.replace(/^(ag|title|rail)-/, "")] ?? -Infinity) < MOVE.duration + 200;
    const layer = (it) => (it.rail ? 0 : it.key.startsWith("ag-") || it.key.startsWith("sub-") ? 2 : 1) + (moving(it) ? 3 : 0);
    const boxes = [
      ...bands,
      ...[...this.ghosts.values()].map((it) => box(it, true)),
      ...[0, 1, 2, 3, 4, 5].flatMap((l) => items.filter((it) => layer(it) === l).map((it) => box(it, false))),
    ];

    return v_flex()
      .id("metro-agents-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      // No heading: the sections say what the list is. The line between this list and Projects is the layout's divider.
      .when(list.length === 0 && !others.length, (el) =>
        el.child(div().px(16).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      // The list scrolls beside an always-visible 10px bar on its right edge, 5px clear of it.
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("ag-list").size_full().pl(10).pr(15).overflow_y_scroll()
          .child(div().relative().w_full().h(height).flex_none().children(boxes)))
        .child(div().absolute().top(0).bottom(0).right(0).w(10).child(Scrollbar.vertical("ag-list").size_full().mode("always"))));
  }
}
