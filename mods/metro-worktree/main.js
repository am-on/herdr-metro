// Worktree dialog: { space, action: "new" | "open" | "remove" } or
// { folder, machine } for a repo without a space; optional { branch, tab, argv }.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, agents, exec, home, settings } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  if (!s) return null;
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// The picker's row heights, px.
const ROW = 44, HEAD = 28;

// Checkouts go to <ROOT>/<repo>/<branch, slashes as dashes>.
const ROOT = (home) => `${home}/.herdr/worktrees`;
// Home as ~ (git says C:/Users/x where Windows says C:\Users\x).
const tilde = (path, userHome) => {
  const [p, h] = [path, userHome].map((s) => s.replace(/\\/g, "/"));
  return p.startsWith(h) ? `~${p.slice(h.length)}` : path;
};
const slug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
// A free folder at `base`: itself, else -2, -3 and on when another branch's checkout holds it.
async function freeFolder(base, on) {
  const taken = async (path) => { try { return (await exec("test", ["-e", path], { on })).code === 0; } catch { return false; } };
  for (let n = 1; ; n++) if (!(await taken(n === 1 ? base : `${base}-${n}`))) return n === 1 ? base : `${base}-${n}`;
}
const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};

// Every checkout of a repo (`git worktree list`), the main one first, then
// the most recently committed: { path, branch, main, at }.
async function checkouts(repo, on) {
  const list = await git(repo.main, ["worktree", "list", "--porcelain"], on);
  if (!list.ok) return [];
  const refs = await git(repo.main, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"], on);
  const when = new Map(refs.out.split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) || 0]));
  const out = [];
  for (const block of list.out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path, branch, main: out.length === 0, at: branch ? (when.get(branch) ?? 0) : 0 });
  }
  return out.sort((a, b) => b.main - a.main || b.at - a.at);
}

// The repo's branches, here and on origin, the most recently committed first: { branch, at, local, remote }.
async function branches(repo, on) {
  const r = await git(repo.main, ["for-each-ref", "--format=%(refname)%09%(committerdate:unix)", "refs/heads", "refs/remotes/origin"], on);
  const by = new Map();
  for (const [ref, at] of r.out.split("\n").filter(Boolean).map((l) => l.split("\t"))) {
    const local = ref.startsWith("refs/heads/");
    const branch = ref.replace(/^refs\/(heads|remotes\/origin)\//, "");
    if (branch === "HEAD") continue;
    const b = by.get(branch) ?? { branch, at: 0, local: false, remote: false };
    b[local ? "local" : "remote"] = true;
    b.at = Math.max(b.at, Number(at) || 0);
    by.set(branch, b);
  }
  return [...by.values()].sort((a, b) => b.at - a.at);
}

// The repo's open pull requests, the most recently updated first.
async function pulls(repo, on) {
  const r = await exec("gh", ["pr", "list", "--state", "open", "--limit", "100", "--json", "number,title,headRefName,author,isDraft,updatedAt,isCrossRepository"], { cwd: repo.main, on });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "gh pr list failed.").trim().split("\n")[0]);
  return JSON.parse(r.stdout).map((pr) => ({ ...pr, at: Date.parse(pr.updatedAt) / 1000 || 0 })).sort((a, b) => b.at - a.at);
}

// GitHub over HTTPS with gh's token, so an SSH origin never asks the SSH agent to sign: only here, as another machine
// may have no gh.
const overHttps = (on) => on ? [] : ["-c", "url.https://github.com/.insteadOf=git@github.com:", "-c", "url.https://github.com/.insteadOf=ssh://git@github.com/", "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

// Updates origin's branches without prompting for credentials.
async function fetchOrigin(repo, on) {
  const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes", "git", ...overHttps(on), "fetch", "--quiet", "--prune", "--no-tags", "origin"], { cwd: repo.main, on });
  if (r.code !== 0) throw new Error((r.stderr || "git fetch failed.").trim().split("\n")[0]);
}

// Origin's default branch, asked of origin, as a checkout's origin/HEAD never follows a rename; the local one offline;
// "" when the repo has no origin, null when origin can't say.
async function defaultBranch(repo, on) {
  if (!(await git(repo.main, ["remote", "get-url", "origin"], on)).ok) return "";
  const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes -o ConnectTimeout=5", "git", ...overHttps(on), "ls-remote", "--symref", "origin", "HEAD"], { cwd: repo.main, on });
  const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(r.stdout ?? "");
  if (m) return m[1];
  const head = await git(repo.main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], on);
  return head.ok ? head.out.replace(/^origin\//, "") : null;
}

// The space showing a checkout: its first terminal is in it (the deepest checkout wins).
function spaceOf(path, all, on) {
  const inside = (p, dir) => p === dir || p.startsWith(dir + "/");
  return spaces().find((s) => (s.machine ?? null) === (on ?? null) && (() => {
    const at = place(s)?.replace(/\\/g, "/");
    if (!at || !inside(at, path)) return false;
    return !all.some((c) => c.path !== path && c.path.length > path.length && inside(at, c.path));
  })());
}

async function git(cwd, args, on) {
  const r = await exec("git", args, { cwd, on });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

// The submodule repos git keeps for a checkout (nested ones too, checked out
// or not): { name, dir, pinned }. `config` is the args that read its
// .gitmodules; `pinned` is the commit its parent records ("" if none).
async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out; // no .gitmodules, or no submodules in it
  // -z: "key\nvalue" records ended by NUL, so names and paths may hold spaces.
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue; // never checked out
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    // Names are only unique within their parent: nested ones carry its name.
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok) await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
  }
  return out;
}

// The worktree's submodules, and the names of those with commits that exist
// nowhere else: not on a remote, and not the commit the parent pins (git
// fetches that by hash, so it is often on no remote branch here).
async function submodules(top, on) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"], on);
  if (!gitDir.ok) throw new Error(gitDir.err || "git rev-parse failed.");
  const mods = await modules(gitDir.out, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (!local.ok) throw new Error(local.err || `Couldn't check submodule ${m.name}.`);
    if (local.out) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

// The repo a folder belongs to: its main checkout and name, and whether
// the folder is itself a linked worktree. null outside git.
async function repoOf(folder, on) {
  const top = await git(folder, ["rev-parse", "--show-toplevel"], on);
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  return { top: top.out, main, name: main.split("/").pop(), linked: main !== top.out };
}

export default class Worktree extends View {
  init(_props, cx) {
    this.on = this.space()?.machine;
    this.userHome = this.on ? null : home();
    this.opening = props()?.action === "open";
    this.picking = props()?.action === "new" && !props()?.branch;
    this.text = props()?.branch ?? "";
    this.list = undefined; // open and new: the checkouts, once read
    this.branches = undefined; // new: the branches, once read
    this.prs = undefined; // new: the open pull requests, once read
    this.prError = "";
    this.fetching = false;
    this.fetchError = "";
    this.at = 0;
    this.input = InputState.new({ value: this.text, placeholder: this.opening ? "filter worktrees" : this.picking ? "pull request, branch, or a new branch name" : "branch name" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = ""; this.at = 0; this.scroll = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.picking ? this.choose(this.items()[this.at], cx) : this.go(cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    if (props()?.action !== "remove") {
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
    }
    this.busy = false;
    this.error = "";
    this.repo = undefined; // undefined: looking, null: not in git
    this.dirty = false;
    this.unpushed = [];
    this.handle = cx.focus_handle();
    this.scroll = 0; // new: how far the picker's list is scrolled, px
    this.listHeight = 0;
    if (props()?.action === "remove") this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        if (this.on) {
          let result;
          try { result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }); } catch {}
          if (!result || result.code !== 0 || !result.stdout.trim()) result = await exec("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: this.on });
          if (result.code !== 0 || !result.stdout.trim()) throw new Error("Could not find the remote home folder.");
          this.userHome = result.stdout.trim().replace(/\\/g, "/");
        }
        this.folder = props()?.folder || place(this.space()) || this.userHome;
        // The repo is set last: Enter does nothing until the warnings it consents to are known.
        const repo = await repoOf(this.folder, this.on);
        if (repo && props().action === "remove") {
          this.dirty = (await git(repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on)).out !== "";
          this.unpushed = (await submodules(repo.top, this.on)).unpushed;
        }
        if (repo && (this.opening || this.picking)) this.list = await checkouts(repo, this.on);
        if (repo && this.picking) {
          this.branches = await branches(repo, this.on);
          this.loadRemote(repo, cx);
        }
        this.repo = repo;
        cx.notify();
        if (props().branch) await this.work(cx);
      } catch (error) { this.repo = null; this.error = String(error); cx.notify(); }
    });
  }

  space() {
    const p = props() ?? {};
    return spaces().find((s) => s.id === p.space) ?? (p.folder ? { folder: p.folder, machine: p.machine ?? null, name: "" } : undefined);
  }

  close() {
    closeOverlay(props().overlay);
  }

  go(cx) {
    if (this.busy || !this.repo) return;
    cx.spawn(async (cx) => this.work(cx));
  }

  async work(cx) {
    if (this.busy || !this.repo) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try { this.error = props().action === "remove" ? await this.remove() : await this.create(); }
    catch (error) { this.error = String(error); }
    this.busy = false;
    if (!this.error) this.close();
    cx.notify();
  }

  // The pull requests and origin's branches as they are now, read while the local list already shows.
  loadRemote(repo, cx) {
    cx.spawn(async (cx) => {
      let prs = [];
      try { prs = await pulls(repo, this.on); }
      catch { this.prError = "couldn't load them. Is gh installed and signed in (gh auth status)?"; }
      this.keep(() => { this.prs = prs; });
      cx.notify();
    });
    cx.spawn(async (cx) => {
      this.base = await defaultBranch(repo, this.on);
      cx.notify();
    });
    cx.spawn(async (cx) => {
      this.fetching = true;
      cx.notify();
      try { await fetchOrigin(repo, this.on); const fresh = await branches(repo, this.on); this.keep(() => { this.branches = fresh; }); }
      catch (error) { this.fetchError = String(error.message ?? error); }
      this.fetching = false;
      cx.notify();
    });
  }

  // Changes what the picker lists without moving what's highlighted: once the person has moved through the list, the
  // highlight stays on the same pull request or branch, at the same place on screen, as rows arrive above it.
  keep(update) {
    const id = (i) => i && `${i.kind}\u0000${i.branch}`;
    const topOf = (items, item) => { const l = this.laid(items); return l.tops[l.rows.findIndex((r) => r.item && id(r.item) === id(item))] ?? 0; };
    const before = this.items(), was = before[this.at];
    if (!was || (this.at === 0 && this.scroll === 0)) return update();
    const at = topOf(before, was);
    update();
    const after = this.items(), i = after.findIndex((x) => id(x) === id(was));
    if (i < 0) { this.at = Math.min(this.at, Math.max(0, after.length - 1)); return; }
    this.at = i;
    this.scroll = Math.max(0, this.scroll + topOf(after, after[i]) - at);
  }

  // What the picker lists for the typed text: pull requests, then branches without one, then a new branch.
  items() {
    const prs = this.prs ?? [];
    const own = new Set(prs.filter((pr) => !pr.isCrossRepository).map((pr) => pr.headRefName));
    const all = [
      ...prs.map((pr) => ({ kind: "pr", pr, branch: pr.isCrossRepository ? `pr/${pr.number}` : pr.headRefName, at: pr.at })),
      ...(this.branches ?? []).filter((b) => !own.has(b.branch)).map((b) => ({ kind: "branch", ...b })),
    ];
    const raw = this.text.trim();
    const f = raw.toLowerCase();
    const number = /\/pull\/(\d+)/.exec(raw)?.[1] ?? /^#(\d+)$/.exec(raw)?.[1];
    const hay = (i) => (i.pr ? `#${i.pr.number} ${i.pr.title} ${i.pr.headRefName} ${i.pr.author?.login ?? ""}` : i.branch).toLowerCase();
    let shown = number ? all.filter((i) => i.pr?.number === Number(number)) : all.filter((i) => !f || hay(i).includes(f));
    // Unfiltered, the oldest branches wait for a search.
    if (!f) shown = shown.filter((i, n) => i.kind === "pr" || n < prs.length + 40);
    const fresh = raw && !number && !/^\d+$/.test(raw) && !/[\s~^:?*[\\]/.test(raw) && !all.some((i) => i.branch === raw);
    return fresh ? [...shown, { kind: "create", branch: raw }] : shown;
  }

  choose(item, cx) {
    if (!item || this.busy || !this.repo) return;
    const c = this.list?.find((x) => x.branch === item.branch);
    if (c) return this.open(c);
    this.text = item.branch;
    this.pr = item.kind === "pr" && item.pr.isCrossRepository ? item.pr : null;
    this.go(cx);
  }

  async create() {
    const branch = this.text.trim();
    if (!branch) return "Type a branch name.";
    // Records of checkouts whose folder is gone are dropped first, so their names are free again.
    await git(this.repo.main, ["worktree", "prune"], this.on);
    const path = await freeFolder(`${ROOT(this.userHome)}/${this.repo.name}/${slug(branch)}`, this.on);
    const has = async (ref) => (await git(this.repo.main, ["show-ref", "--verify", "--quiet", ref], this.on)).ok;
    // A pull request from a fork is GitHub's pull/<n>/head, kept here as pr/<n>.
    if (this.pr && !(await has(`refs/heads/${branch}`))) {
      const f = await git(this.repo.main, [...overHttps(this.on), "fetch", "--quiet", "origin", `pull/${this.pr.number}/head:refs/heads/${branch}`], this.on);
      if (!f.ok) return f.err || `Couldn't fetch pull request #${this.pr.number}.`;
    }
    const exists = await has(`refs/heads/${branch}`);
    // A branch only on origin (a teammate's PR) is fetched and checked out tracking it.
    if (!exists) await git(this.repo.main, [...overHttps(this.on), "fetch", "--quiet", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`], this.on);
    const remote = !exists && await has(`refs/remotes/origin/${branch}`);
    let add = exists ? ["worktree", "add", path, branch]
      : remote ? ["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`]
      : null;
    // A new branch starts from origin's default branch as it is now, not tracking it; a repo without origin, from here.
    if (!add) {
      const base = this.base ?? await defaultBranch(this.repo, this.on);
      if (base) {
        const f = await git(this.repo.main, [...overHttps(this.on), "fetch", "--quiet", "--no-tags", "origin", `+refs/heads/${base}:refs/remotes/origin/${base}`], this.on);
        if (!f.ok) return `Couldn't fetch ${base} from origin: ${String(f.err || "git gave no reason").split("\n")[0].replace(/^(fatal|error): /i, "")}. Check your connection, then try again.`;
      } else if (base === null) {
        return "Couldn't tell origin's default branch. Check your connection, then try again.";
      }
      add = ["worktree", "add", "--no-track", "-b", branch, path, base ? `origin/${base}` : "HEAD"];
    }
    const r = await git(this.repo.top, add, this.on);
    if (!r.ok) return `Couldn't make a folder for ${branch}: ${String(r.err || "git gave no reason").split("\n")[0].replace(/^(fatal|error): /i, "")}.`;
    const p = props();
    // Leave spaces unnamed so they follow the checkout folder and nest under the repo.
    run("space.new", { folder: path, machine: this.on, tab: p.tab, argv: p.argv });
    return "";
  }

  shown() {
    const f = this.text.trim().toLowerCase();
    return (this.list ?? []).filter((c) => !f || `${c.branch ?? ""} ${c.path}`.toLowerCase().includes(f));
  }

  open(c) {
    if (!c) return;
    this.close();
    const s = spaceOf(c.path, this.list, this.on);
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: c.path, machine: this.on });
  }

  async remove() {
    const status = await git(this.repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on);
    if (!status.ok) return status.err || "git status failed.";
    // git refuses a worktree with submodules unless forced, because their
    // history goes with it. The popup already showed what's at risk; only
    // risk that appeared since it opened gets one more warning.
    const { mods, unpushed } = await submodules(this.repo.top, this.on);
    const changed = (status.out && !this.dirty) || unpushed.some((name) => !this.unpushed.includes(name));
    this.dirty ||= status.out !== "";
    this.unpushed = [...new Set([...this.unpushed, ...unpushed])];
    if (changed) return "It changed since this opened. Remove worktree again removes it anyway.";
    // git refuses a locked worktree, so it's found before anything closes.
    const list = await git(this.repo.main, ["worktree", "list", "--porcelain"], this.on);
    if (list.out.split("\n\n").some((entry) => entry.startsWith(`worktree ${this.repo.top}\n`) && /^locked/m.test(entry))) {
      return "This worktree is locked, so nothing was closed. Run git worktree unlock on it, then try again.";
    }
    // Terminals first: a shell sitting in the folder keeps it busy on Windows.
    // Each closes by id: an id-less close closes the focused space.
    for (const x of this.spacesIn(this.repo.top)) run("space.close", { id: x.id, confirmed: true });
    const force = this.dirty || mods.length > 0;
    const r = await git(this.repo.main, ["worktree", "remove", ...(force ? ["--force"] : []), this.repo.top], this.on);
    return r.ok ? "" : `Its space closed, but the folder wasn't removed. Git says: ${r.err.replace(/^(error|fatal): /, "") || "git worktree remove failed."}`;
  }

  // The spaces whose terminals are inside a checkout: removing it closes them.
  spacesIn(top) {
    const inside = (p) => p === top || p.startsWith(top + "/");
    return spaces().filter((x) => {
      const at = place(x)?.replace(/\\/g, "/");
      return (x.machine ?? null) === (this.on ?? null) && at && inside(at);
    });
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (this.picking) {
      const items = this.items(), n = items.length;
      if (e.key === "enter") this.choose(items[this.at], cx);
      else if ((e.key === "down" || e.key === "up") && n) {
        this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
        // The list follows the selection.
        const { rows, tops } = this.laid(items), i = rows.findIndex((r) => r.item === items[this.at]);
        const top = i > 0 && rows[i - 1].head ? tops[i - 1] : tops[i];
        if (top < this.scroll) this.scroll = top;
        else if (tops[i] + ROW > this.scroll + this.listHeight) this.scroll = tops[i] + ROW - this.listHeight;
      } else return;
      cx.stop_propagation();
      return cx.notify();
    }
    if (this.opening) {
      const n = this.shown().length;
      if (e.key === "enter") this.open(this.shown()[this.at]);
      else if ((e.key === "down" || e.key === "up") && n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      else return;
      cx.stop_propagation();
      return cx.notify();
    }
    if (e.key === "enter" && props()?.action === "remove") return this.go(cx);
  }

  renderOpen(t) {
    const r = this.repo;
    const rows = this.shown();
    const all = this.list ?? [];
    const row = (c, i) => {
      const on = i === this.at;
      const there = spaceOf(c.path, all, this.on);
      return v_flex()
        .id(`wt-${i}`)
        .flex_none()
        .h(44)
        .px(10)
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => this.open(c))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.branch ?? "detached"))
            .when(c.main, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("main checkout")))
            .when(Boolean(there), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("open")))
            .when(!there && c.at > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.at)))),
        )
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(tilde(c.path, this.userHome ?? "")));
    };
    const count = rows.length === all.length ? `${all.length} checkouts` : `${rows.length}/${all.length} checkouts`;
    return this.card(t, 600, 520, this.heading(t, "git-branch", `Open worktree${r ? ` of ${r.name}` : ""}`, r ? count : ""))
      .when(r === undefined || (r && this.list === undefined), (el) => el.child(div().text_color(t.muted).child("\u2026")))
      .when(r === null, (el) => el.child(div().text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "This folder"} is not in a git repository.`)))
      .when(Boolean(r && this.list), (el) =>
        el
          .child(this.field(t))
          .child(
            div()
              .relative()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .id("wt-list")
                  .size_full()
                  .overflow_y_scroll()
                  .children(rows.map(row))
                  .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child("No matching worktrees."))),
              )
              .child(Scrollbar.vertical("wt-list").absolute().inset_0()),
          ),
      )
      .child(h_flex().mt(6).gap(12).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).child("↑↓ choose"))
        .child(this.buttons(t, r === null, "Open worktree", Boolean(rows[this.at]), () => this.open(rows[this.at]))));
  }

  // The picker's list rows: a heading before each kind, then its items.
  rows(items) {
    const heads = { pr: "PULL REQUESTS", branch: "BRANCHES", create: "NEW BRANCH" };
    const out = [];
    for (const item of items) {
      if (out.at(-1)?.item?.kind !== item.kind) out.push({ head: heads[item.kind], kind: item.kind });
      out.push({ item });
    }
    // The pull requests' heading stays while they load or fail, so it can say so.
    if ((this.prs === undefined || this.prError) && !items.some((i) => i.kind === "pr")) out.unshift({ head: heads.pr, kind: "pr" });
    return out;
  }

  // The picker's rows with the top of each, and the list's whole height.
  laid(items) {
    const rows = this.rows(items), tops = [];
    let y = 0;
    for (const x of rows) { tops.push(y); y += x.head ? HEAD : ROW; }
    return { rows, tops, total: y };
  }

  renderPick(t) {
    const r = this.repo;
    const items = this.items();
    const { rows, tops, total } = this.laid(items);
    const height = this.listHeight;
    const most = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, most));
    const open = (branch) => this.list?.find((c) => c.branch === branch);
    const tag = (text, color) => div().flex_none().text_size(11).text_color(color).child(text);
    const line2 = (text) => div().truncate().text_size(11.5).text_color(t.dim).child(text);
    const row = (x, i) => {
      if (x.head) {
        const note = x.kind === "pr" ? (this.prs === undefined ? "loading…" : this.prError) : "";
        return h_flex().id(`head-${i}`).h(HEAD).px(10).pt(8).gap(8).items_center()
          .child(div().flex_none().text_size(11).text_color(t.dim).child(x.head))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.prError && x.kind === "pr" ? t.blocked : t.dim).child(note));
      }
      const item = x.item;
      const on = item === items[this.at];
      const there = open(item.branch);
      const pr = item.pr;
      const first = item.kind === "create"
        ? h_flex().gap(6).items_center().child(div().flex_none().text_color(t.muted).child("Create")).child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(item.branch))
        : h_flex().gap(8).items_center()
          .when(Boolean(pr), (el) => el.child(div().flex_none().text_color(t.dim).child(`#${pr.number}`)))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(pr ? pr.title : item.branch))
          .when(Boolean(pr?.isDraft), (el) => el.child(tag("draft", t.dim)))
          .child(there ? tag("open", t.accent) : tag(item.at > 0 ? ago(item.at) : "", t.dim));
      const second = item.kind === "create" ? `a new branch from ${this.base === "" ? "here" : this.base ? `origin/${this.base}` : "origin's default branch"}`
        : pr ? `${pr.isCrossRepository ? `${item.branch} (from a fork)` : pr.headRefName} · ${pr.author?.login ?? ""}`
        : there ? tilde(there.path, this.userHome ?? "")
        : item.local && item.remote ? "here and on origin" : item.local ? "here only" : "on origin";
      return v_flex().id(`pick-${i}`).h(ROW).px(10).justify_center().rounded(7).cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.choose(item, cx))
        .child(first)
        .child(line2(second));
    };
    const prs = items.filter((i) => i.kind === "pr").length;
    const count = r && this.branches ? `${this.prs === undefined ? "" : `${prs} pull request${prs === 1 ? "" : "s"} · `}${items.filter((i) => i.kind === "branch").length} branches` : "";
    const status = this.fetching ? "fetching origin…" : this.fetchError ? "couldn't fetch origin: its branches are as of the last fetch" : "↑↓ choose";
    const chosen = items[this.at];
    return this.card(t, 600, 520, this.heading(t, "git-branch", `New worktree${r ? ` of ${r.name}` : ""}`, count))
      .when(r === undefined, (el) => el.child(div().text_color(t.muted).child("…")))
      .when(r === null, (el) => el.child(div().text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "This folder"} is not in a git repository.`)))
      .when(Boolean(r), (el) =>
        el
          .child(this.field(t))
          .child(
            div()
              .id("pick-list")
              .relative()
              .flex_1()
              .min_h(0)
              .overflow_hidden()
              .on_size_change((size, cx) => { this.listHeight = size.height / settings().zoom; cx.notify(); })
              .on_scroll_wheel((e, cx) => { this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, most)); cx.notify(); })
              .children(rows.map((x, i) => tops[i] + (x.head ? HEAD : ROW) > this.scroll && tops[i] < this.scroll + height
                ? row(x, i).absolute().left(0).right(12).top(tops[i] - this.scroll) : null).filter(Boolean))
              .when(most > 0, (el) => el.child(div().absolute().right(2).w(4).rounded(2).bg(t.border)
                .top(height * this.scroll / total).h(Math.max(24, height * height / total))))
              .when(items.length === 0 && this.branches !== undefined && this.prs !== undefined, (el) => el.child(div().absolute().top(40).left(10).text_color(t.dim).child("Nothing matches. A new branch can't contain spaces or ~ ^ : ? * [ \\."))),
          ),
      )
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().mt(6).gap(12).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(this.fetchError ? t.working : t.dim).child(status))
        .child(this.buttons(t, r === null, this.busy ? "Creating…" : chosen && open(chosen.branch) ? "Open worktree" : "Create worktree",
          Boolean(r && chosen && !this.busy), (cx) => this.choose(chosen, cx))));
  }

  render(cx) {
    const t = theme();
    // A dialog keeps the size it opened at, so each opens frameless and tall and draws its own card in the middle.
    return h_flex().id("worktree").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().items_center().justify_center()
      .on_mouse_down("left", () => this.close())
      .child(this.opening ? this.renderOpen(t) : this.picking ? this.renderPick(t) : props()?.action === "remove" ? this.renderRemove(t) : this.renderNew(t));
  }

  // The card every metro dialog is (metro-dialog's too): 14px type, as tall as what it says, or `h` when it holds a
  // list; a press on it stays on it.
  card(t, w, h, heading) {
    return v_flex().id("worktree-card").w(w).when(Boolean(h), (el) => el.h(h)).px(24).pt(22).pb(20).gap(14).rounded(10)
      .bg(t.popover).border(1).border_color(t.border).shadow_lg().text_size(14)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(heading);
  }

  // Its heading: an icon in a tinted circle and the 17px title, with a count at the right when it lists something.
  heading(t, icon, title, note = "", tint = t.foreground) {
    return h_flex().flex_none().gap(12).items_center()
      .child(div().size(34).flex_none().rounded_full().bg(tint + "1f").flex().items_center().justify_center()
        .child(svg(`mods/metro-chrome/icons/${icon}.svg`).size(17).text_color(tint)))
      .child(div().flex_1().min_w(0).truncate().text_size(17).text_color(t.foreground).child(title))
      .when(Boolean(note), (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child(note)));
  }

  // The text field, as tall as the buttons' row is apart.
  field(t) {
    return Input.new(this.input).h(36).px(10).items_center().rounded(7).border(1).border_color(this.inputFocused ? t.accent : t.input)
      .bg(t.background).text_color(t.foreground).flex_none();
  }

  renderNew(t) {
    const s = this.space();
    const r = this.repo;
    const title = `New worktree${r ? ` of ${r.name}` : ""}`;
    const detail =
      r === undefined
        ? "…"
        : r === null
          ? `${this.folder ? tilde(this.folder, this.userHome) : "This folder"} is not in a git repository.`
          : `A new space on a checkout in ${tilde(ROOT(this.userHome), this.userHome)}/${r.name}/. A branch that exists here or on origin is checked out; a new one starts from origin's default branch, fetched first.`;
    const blocked = !r;
    return this.card(t, 480, null, this.heading(t, "git-branch", title))
      .child(div().text_color(t.muted).child(detail))
      .when(!blocked, (el) => el.child(this.field(t)))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().mt(6).child(this.buttons(t, r === null, this.busy ? "Creating…" : "Create worktree", !blocked && !this.busy, (cx) => this.go(cx))));
  }

  // Removing a worktree: a trash icon on red and "Remove <name>?" as the heading, what goes and what stays, each risk
  // in a red box, then Cancel and a red Remove worktree at the bottom right.
  renderRemove(t) {
    const r = this.repo;
    const name = this.space()?.name || (r?.top ?? props()?.folder ?? "").split("/").filter(Boolean).pop() || "this worktree";
    const mono = settings().font ?? "JetBrains Mono";
    // Only a folder outside git or the main checkout can't be removed; while it checks, Remove shows, dimmed.
    const blocked = r === null || (r !== undefined && !r.linked);
    const risk = (id, text) => h_flex().id(id).w_full().px(12).py(9).gap(10).items_start().rounded(8)
      .bg(t.blocked + "14").border(1).border_color(t.blocked + "40").text_color(t.blocked)
      .child(svg("mods/metro-chrome/icons/triangle-alert.svg").size(15).flex_none().mt(1))
      .child(div().flex_1().min_w(0).child(text));
    // What it checks shows from the start in a box the size of the warning it may become, so nothing moves when it's done.
    const quiet = (id, icon, color, text, spin = false) => h_flex().id(id).w_full().px(12).py(9).gap(10).items_start().rounded(8)
      .bg(t.surface).border(1).border_color(t.border).text_color(t.muted)
      .child(svg(`mods/metro-chrome/icons/${icon}.svg`).size(15).flex_none().mt(1).text_color(color).when(spin, (el) => el.spin(900)))
      .child(div().flex_1().min_w(0).child(text));
    const folder = r?.top ?? props()?.folder ?? this.folder ?? "";
    const closing = new Set(this.spacesIn(folder).map((x) => x.id));
    const open = agents().filter((a) => closing.has(a.space)).length;
    const body = r === null ? [div().text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome) : "This folder"} is not in a git repository.`)]
      : r && !r.linked ? [div().text_color(t.muted).child("This is the repository's main checkout, not a worktree, so it can't be removed.")]
      : [
        div().text_color(t.muted).child("Its space closes and this folder is deleted. The branch stays."),
        div().w_full().px(10).py(7).rounded(6).bg(t.surface).border(1).border_color(t.border).text_size(13).text_color(t.foreground)
          .font_family(mono).truncate().child(this.userHome ? tilde(folder, this.userHome) : folder),
        r === undefined ? quiet("checking", "spinner", t.dim, "Checking for uncommitted changes…", true)
          : this.dirty ? risk("risk-dirty", "It has uncommitted changes: they will be lost.")
          : quiet("clean", "check", t.ansi2, "No uncommitted changes."),
        ...(open ? [risk("risk-agents", open === 1 ? "It has an open agent: it will be closed." : `It has ${open} open agents: they will be closed.`)] : []),
        ...(this.unpushed.length ? [risk("risk-submodules", `Submodule ${this.unpushed.join(", ")} has commits that aren't pushed anywhere: they will be lost.`)] : []),
      ];
    return this.card(t, 480, null, this.heading(t, "trash", `Remove ${name}?`, "", t.blocked))
      .children(body)
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().mt(6).child(this.buttons(t, blocked, this.busy ? "Removing…" : "Remove worktree", Boolean(!blocked && r && !this.busy), (cx) => this.go(cx), t.blocked, "#ffffff")));
  }

  // Every dialog asks with buttons as well as keys: Cancel (Esc), and its action (Enter), dimmed until it can act.
  // Where it never can, the one button left is Close.
  buttons(t, blocked, label, ready, action, fill = t.solid, ink = t.solid_foreground) {
    return h_flex().flex_none().gap(8).items_center().justify_end()
      .child(this.keyButton(t, "cancel", blocked ? "Close" : "Cancel", "esc", () => this.close()))
      .when(!blocked, (el) => el.child(this.keyButton(t, "confirm", label, "↵", action, fill, ink).when(!ready, (b) => b.opacity(0.6))));
  }

  // A button names its key in a small label after its words.
  keyButton(t, id, label, key, action, fill = null, ink = null) {
    return h_flex().id(id).h(34).pl(16).pr(8).gap(10).flex_none().items_center().rounded(7).border(1).text_size(14)
      .border_color(fill ?? t.input).bg(fill ?? t.background).text_color(ink ?? t.foreground)
      .hover((st) => (fill ? st.opacity(0.85) : st.bg(t.hover)))
      .role("button").accessibility_label(`${label} (${key === "↵" ? "Enter" : "Esc"})`)
      .on_click((_e, cx) => action(cx))
      .child(label)
      .child(div().h(20).px(6).flex().items_center().rounded(4).text_size(11.5)
        .bg(fill ? "#ffffff2e" : t.surface).border(1).border_color(fill ? "#ffffff40" : t.border).text_color(ink ?? t.muted).child(key));
  }
}
