/* ============================================================
 * KaliOS Web — Browser Operating System
 * Pure ES6, no frameworks. Modules grouped in one file:
 *   - Storage  : LocalStorage-backed virtual FS
 *   - VFS      : POSIX-like file operations
 *   - Auth     : login (root/toor)
 *   - WM       : window manager
 *   - Apps     : Terminal, Files, Editor, Calc, Notepad,
 *                Browser, Image/Media viewer, Settings,
 *                Task manager, Recycle bin
 *   - Notif    : toast notifications
 *   - Boot     : boot sequence + login
 * ============================================================ */

/* ---------- tiny DOM helpers ---------- */
const $  = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
const el = (tag, attrs={}, ...kids) => {
  const n = document.createElement(tag);
  for (const k in attrs) {
    if (k === "class") n.className = attrs[k];
    else if (k === "style") Object.assign(n.style, attrs[k]);
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), attrs[k]);
    else n.setAttribute(k, attrs[k]);
  }
  for (const k of kids) n.append(k?.nodeType ? k : document.createTextNode(k ?? ""));
  return n;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ============================================================
 * STORAGE + VFS
 * The FS is a tree of nodes:
 *   { type:'dir'|'file', name, children?, content?, perm, owner, mtime }
 * Persisted in localStorage as JSON.
 * ============================================================ */
const FS_KEY = "kalios.fs.v1";
const STATE_KEY = "kalios.state.v1";

function defaultFS() {
  const now = Date.now();
  const f = (name, content="", perm="rw-r--r--") =>
    ({ type:"file", name, content, perm, owner:"root", mtime:now });
  const d = (name, children=[], perm="rwxr-xr-x") =>
    ({ type:"dir", name, children, perm, owner:"root", mtime:now });
  return d("/", [
    d("bin"),
    d("etc", [ f("hostname","kalios"), f("os-release","KaliOS Web 1.0\n") ]),
    d("home", [
      d("root", [
        f("welcome.txt","Welcome to KaliOS Web!\n\nTry the Terminal — type `help` to start.\n"),
        d("Documents", [ f("notes.md","# Notes\n\n- Build cool things\n") ]),
        d("Downloads"),
        d("Pictures"),
      ]),
    ]),
    d("tmp"),
    d("var", [ d("log", [ f("system.log","boot ok\n") ]) ]),
    d(".trash"),
  ]);
}

const VFS = {
  root: null,
  load() {
    try {
      const raw = localStorage.getItem(FS_KEY);
      this.root = raw ? JSON.parse(raw) : defaultFS();
    } catch { this.root = defaultFS(); }
  },
  save() { localStorage.setItem(FS_KEY, JSON.stringify(this.root)); },
  normalize(path, cwd="/") {
    if (!path) path = cwd;
    if (!path.startsWith("/")) path = (cwd === "/" ? "" : cwd) + "/" + path;
    const parts = [];
    for (const p of path.split("/")) {
      if (!p || p === ".") continue;
      if (p === "..") parts.pop();
      else parts.push(p);
    }
    return "/" + parts.join("/");
  },
  resolve(path, cwd="/") {
    path = this.normalize(path, cwd);
    if (path === "/") return this.root;
    const parts = path.split("/").filter(Boolean);
    let n = this.root;
    for (const p of parts) {
      if (n.type !== "dir") return null;
      const next = n.children.find(c => c.name === p);
      if (!next) return null;
      n = next;
    }
    return n;
  },
  parent(path, cwd="/") {
    const norm = this.normalize(path, cwd);
    if (norm === "/") return null;
    const i = norm.lastIndexOf("/");
    return { dir: this.resolve(norm.slice(0,i) || "/", cwd), name: norm.slice(i+1), path: norm };
  },
  mkdir(path, cwd="/") {
    const p = this.parent(path, cwd);
    if (!p || !p.dir || p.dir.type !== "dir") return "no such directory";
    if (p.dir.children.some(c => c.name === p.name)) return "exists";
    p.dir.children.push({ type:"dir", name:p.name, children:[], perm:"rwxr-xr-x", owner:State.user, mtime:Date.now() });
    this.save(); return null;
  },
  touch(path, content="", cwd="/") {
    const p = this.parent(path, cwd);
    if (!p || !p.dir || p.dir.type !== "dir") return "no such directory";
    const ex = p.dir.children.find(c => c.name === p.name);
    if (ex) { ex.mtime = Date.now(); this.save(); return null; }
    p.dir.children.push({ type:"file", name:p.name, content, perm:"rw-r--r--", owner:State.user, mtime:Date.now() });
    this.save(); return null;
  },
  write(path, content, cwd="/") {
    let n = this.resolve(path, cwd);
    if (n && n.type === "dir") return "is a directory";
    if (!n) {
      const err = this.touch(path, content, cwd);
      return err;
    }
    n.content = content; n.mtime = Date.now(); this.save(); return null;
  },
  read(path, cwd="/") {
    const n = this.resolve(path, cwd);
    if (!n) return { err:"no such file" };
    if (n.type !== "file") return { err:"is a directory" };
    return { content: n.content };
  },
  rm(path, cwd="/", recursive=false) {
    const p = this.parent(path, cwd);
    if (!p || !p.dir) return "no such file";
    const idx = p.dir.children.findIndex(c => c.name === p.name);
    if (idx < 0) return "no such file";
    const node = p.dir.children[idx];
    if (node.type === "dir" && node.children.length && !recursive) return "directory not empty";
    p.dir.children.splice(idx,1);
    // move to trash
    const trash = this.resolve("/.trash");
    trash.children.push({ ...node, name:`${Date.now()}_${node.name}`, _origin:p.path });
    this.save(); return null;
  },
  cp(src, dst, cwd="/") {
    const n = this.resolve(src, cwd);
    if (!n) return "no such file";
    const p = this.parent(dst, cwd);
    if (!p || !p.dir) return "destination invalid";
    const clone = JSON.parse(JSON.stringify(n));
    clone.name = p.name;
    if (p.dir.children.some(c => c.name === clone.name)) return "exists";
    p.dir.children.push(clone); this.save(); return null;
  },
  mv(src, dst, cwd="/") {
    const e1 = this.cp(src, dst, cwd); if (e1) return e1;
    return this.rm(src, cwd, true);
  },
  ls(path, cwd="/") {
    const n = this.resolve(path, cwd);
    if (!n) return { err:"no such file" };
    if (n.type === "file") return { items:[n] };
    return { items: n.children };
  },
  chmod(path, mode, cwd="/") {
    const n = this.resolve(path, cwd);
    if (!n) return "no such file";
    n.perm = mode; this.save(); return null;
  },
  find(path, name, cwd="/") {
    const n = this.resolve(path, cwd);
    if (!n) return [];
    const out = [];
    const walk = (node, p) => {
      if (node.name && node.name.includes(name)) out.push(p);
      if (node.type === "dir") for (const c of node.children) walk(c, (p === "/" ? "" : p) + "/" + c.name);
    };
    walk(n, this.normalize(path, cwd));
    return out;
  },
  grep(pattern, path, cwd="/") {
    const r = this.read(path, cwd);
    if (r.err) return r;
    const re = new RegExp(pattern);
    return { lines: r.content.split("\n").filter(l => re.test(l)) };
  },
};

/* ============================================================
 * GLOBAL STATE
 * ============================================================ */
const State = {
  user: "root",
  cwd: "/home/root",
  history: [],
  settings: { theme:"dark", wallpaper:"default", volume:50, lang:"en" },
  notifications: [],
  loggedIn: false,
};
function saveState() { localStorage.setItem(STATE_KEY, JSON.stringify({ settings:State.settings, history:State.history })); }
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STATE_KEY) || "{}");
    if (s.settings) Object.assign(State.settings, s.settings);
    if (s.history) State.history = s.history;
  } catch {}
}

/* ============================================================
 * NOTIFICATIONS
 * ============================================================ */
const Notif = {
  show(title, body="", { type="info", timeout=4000 } = {}) {
    const n = el("div", { class:"notif" },
      el("h4", {}, title),
      body ? el("p", {}, body) : ""
    );
    if (type === "error") n.style.borderLeftColor = "var(--danger)";
    if (type === "ok") n.style.borderLeftColor = "var(--ok)";
    $("#notifications").append(n);
    State.notifications.push({ title, body, time:Date.now() });
    if (timeout) setTimeout(() => { n.style.opacity = 0; setTimeout(() => n.remove(), 300); }, timeout);
  }
};

/* ============================================================
 * WINDOW MANAGER
 * ============================================================ */
const WM = {
  z: 100,
  windows: new Map(),
  nextId: 1,

  open({ title="Window", icon="🪟", width=560, height=400, body, app="" }) {
    const id = "w" + (this.nextId++);
    const tpl = $("#window-tpl").content.cloneNode(true);
    const win = tpl.querySelector(".window");
    win.dataset.id = id;
    win.dataset.app = app;
    win.style.width = width + "px";
    win.style.height = height + "px";
    const offset = (this.windows.size % 8) * 24;
    win.style.left = (60 + offset) + "px";
    win.style.top  = (40 + offset) + "px";
    win.style.zIndex = ++this.z;

    win.querySelector(".win-title").textContent = title;
    win.querySelector(".win-icon").textContent = icon;
    if (body) win.querySelector(".win-body").append(body);

    $("#windows-layer").append(win);

    // controls
    win.querySelector(".win-close").onclick = () => this.close(id);
    win.querySelector(".win-min").onclick = () => this.minimize(id);
    win.querySelector(".win-max").onclick = () => this.toggleMax(id);
    win.addEventListener("mousedown", () => this.focus(id));

    // drag
    const tb = win.querySelector(".win-titlebar");
    tb.addEventListener("mousedown", e => {
      if (e.target.closest("button")) return;
      if (win.classList.contains("maximized")) return;
      const sx = e.clientX, sy = e.clientY;
      const r = win.getBoundingClientRect();
      const onMove = ev => {
        win.style.left = (r.left + ev.clientX - sx) + "px";
        win.style.top  = Math.max(0, r.top + ev.clientY - sy) + "px";
      };
      const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    // resize
    const rz = win.querySelector(".win-resize");
    rz.addEventListener("mousedown", e => {
      e.preventDefault(); e.stopPropagation();
      const sx = e.clientX, sy = e.clientY;
      const r = win.getBoundingClientRect();
      const onMove = ev => {
        win.style.width  = Math.max(280, r.width  + ev.clientX - sx) + "px";
        win.style.height = Math.max(160, r.height + ev.clientY - sy) + "px";
      };
      const onUp = () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    const meta = { id, win, title, icon, minimized:false };
    this.windows.set(id, meta);
    this.renderTaskbar();
    this.focus(id);
    Processes.add(app || title, "user");
    return meta;
  },
  focus(id) {
    const m = this.windows.get(id); if (!m) return;
    m.win.style.zIndex = ++this.z;
    m.minimized = false;
    m.win.classList.remove("minimized");
    this.renderTaskbar();
  },
  close(id) {
    const m = this.windows.get(id); if (!m) return;
    m.win.remove();
    this.windows.delete(id);
    Processes.remove(m.win.dataset.app || m.title);
    this.renderTaskbar();
  },
  minimize(id) {
    const m = this.windows.get(id); if (!m) return;
    m.minimized = true;
    m.win.classList.add("minimized");
    this.renderTaskbar();
  },
  toggleMax(id) {
    const m = this.windows.get(id); if (!m) return;
    m.win.classList.toggle("maximized");
    if (m.win.classList.contains("maximized")) {
      m._prev = { l:m.win.style.left, t:m.win.style.top, w:m.win.style.width, h:m.win.style.height };
      Object.assign(m.win.style, { left:"0px", top:"0px", width:"100vw", height:"calc(100vh - 46px)" });
    } else if (m._prev) {
      Object.assign(m.win.style, { left:m._prev.l, top:m._prev.t, width:m._prev.w, height:m._prev.h });
    }
  },
  renderTaskbar() {
    const root = $("#task-windows");
    root.innerHTML = "";
    for (const m of this.windows.values()) {
      const b = el("div", { class:"task-win" + (m.minimized ? "" : " active"),
        onclick: () => m.minimized ? this.focus(m.id) : this.minimize(m.id),
      }, m.icon + " " + m.title);
      root.append(b);
    }
  },
};

/* ============================================================
 * PROCESSES (simulation)
 * ============================================================ */
const Processes = {
  list: [
    { pid:1, name:"systemd",     user:"root", cpu:0.2, mem:8.4 },
    { pid:2, name:"kernel",      user:"root", cpu:0.1, mem:4.2 },
    { pid:7, name:"NetworkMgr",  user:"root", cpu:0.4, mem:12.1 },
    { pid:9, name:"display-srv", user:"root", cpu:1.1, mem:42.5 },
    { pid:13,name:"audio-srv",   user:"root", cpu:0.3, mem:6.7 },
  ],
  nextPid: 100,
  add(name, user="user") {
    this.list.push({ pid:this.nextPid++, name, user, cpu:Math.random()*4, mem:10+Math.random()*40 });
  },
  remove(name) {
    const i = this.list.findIndex(p => p.name === name && p.pid >= 100);
    if (i >= 0) this.list.splice(i,1);
  },
  tick() {
    for (const p of this.list) {
      p.cpu = Math.max(0, Math.min(100, p.cpu + (Math.random()-.5)*2));
      p.mem = Math.max(0, Math.min(512, p.mem + (Math.random()-.5)*3));
    }
  },
  totals() {
    const cpu = Math.min(100, this.list.reduce((a,p)=>a+p.cpu,0));
    const mem = Math.min(100, this.list.reduce((a,p)=>a+p.mem,0)/8);
    return { cpu, mem };
  }
};

/* ============================================================
 * APPS
 * ============================================================ */
const Apps = {};

/* ---------- Terminal ---------- */
Apps.terminal = () => {
  const root = el("div", { class:"term" });
  const out  = el("div");
  const inputLine = el("div", { class:"term-line" });
  root.append(out, inputLine);

  function prompt() {
    inputLine.innerHTML = "";
    const p = el("span", { class:"prompt" }, `${State.user}@kalios`);
    const c = el("span", {}, ":");
    const path = el("span", { class:"path" }, State.cwd);
    const dollar = el("span", {}, State.user === "root" ? "# " : "$ ");
    const inp = el("input", { type:"text", autocomplete:"off", spellcheck:"false" });
    inputLine.append(p, c, path, dollar, inp);
    inp.focus();
    let hi = State.history.length;
    inp.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        const cmd = inp.value;
        out.append(el("div", {}, `${State.user}@kalios:${State.cwd}${State.user==="root"?"# ":"$ "}${cmd}`));
        if (cmd.trim()) { State.history.push(cmd); saveState(); }
        runCmd(cmd, out);
        prompt();
        root.scrollTop = root.scrollHeight;
      } else if (e.key === "ArrowUp") {
        if (hi > 0) { hi--; inp.value = State.history[hi] || ""; }
        e.preventDefault();
      } else if (e.key === "ArrowDown") {
        if (hi < State.history.length) { hi++; inp.value = State.history[hi] || ""; }
        e.preventDefault();
      } else if (e.key === "l" && e.ctrlKey) {
        out.innerHTML = ""; e.preventDefault();
      }
    });
  }

  function print(text, cls="") {
    out.append(el("div", { class:cls }, text));
  }

  function runCmd(line, out) {
    const parts = line.trim().split(/\s+/);
    const cmd = parts[0]; const args = parts.slice(1);
    if (!cmd) return;
    const c = COMMANDS[cmd];
    if (!c) { print(`${cmd}: command not found`, "err"); return; }
    try { c(args, print, root); } catch(e) { print(String(e), "err"); }
  }

  setTimeout(() => {
    print("KaliOS Web Terminal — type `help` for available commands.", "ok");
    prompt();
  }, 10);

  return root;
};

const COMMANDS = {
  help: (_, print) => {
    print("Available commands:");
    const list = ["ls","pwd","cd","mkdir","touch","cat","nano","vim","cp","mv","rm","grep","find","chmod","whoami","uname","clear","history","echo","date","ps","kill","sudo","exit"];
    print("  " + list.join("  "));
  },
  ls: (args, print) => {
    const path = args.find(a=>!a.startsWith("-")) || State.cwd;
    const r = VFS.ls(path, State.cwd);
    if (r.err) return print("ls: " + r.err, "err");
    const long = args.includes("-l") || args.includes("-la");
    if (long) {
      for (const it of r.items) {
        const t = it.type === "dir" ? "d" : "-";
        const date = new Date(it.mtime).toLocaleString();
        print(`${t}${it.perm} ${it.owner.padEnd(8)} ${date} ${it.name}${it.type==="dir"?"/":""}`);
      }
    } else {
      print(r.items.map(i => i.name + (i.type==="dir"?"/":"")).join("  "));
    }
  },
  pwd: (_, print) => print(State.cwd),
  cd: (args, print) => {
    const path = args[0] || "/home/root";
    const norm = VFS.normalize(path, State.cwd);
    const n = VFS.resolve(norm);
    if (!n) return print("cd: no such directory", "err");
    if (n.type !== "dir") return print("cd: not a directory", "err");
    State.cwd = norm;
  },
  mkdir: (args, print) => { for (const a of args) { const e = VFS.mkdir(a, State.cwd); if (e) print("mkdir: "+e,"err"); } },
  touch: (args, print) => { for (const a of args) { const e = VFS.touch(a, "", State.cwd); if (e) print("touch: "+e,"err"); } },
  cat: (args, print) => {
    for (const a of args) {
      const r = VFS.read(a, State.cwd);
      if (r.err) print(`cat: ${a}: ${r.err}`, "err");
      else print(r.content);
    }
  },
  echo: (args, print) => {
    const i = args.indexOf(">");
    if (i >= 0) {
      const text = args.slice(0,i).join(" ").replace(/^"|"$/g,"");
      const file = args[i+1];
      const e = VFS.write(file, text, State.cwd);
      if (e) print("echo: "+e, "err");
    } else print(args.join(" "));
  },
  nano: (args, _print) => openEditor(args[0]),
  vim:  (args, _print) => openEditor(args[0]),
  cp: (args, print) => { const e = VFS.cp(args[0], args[1], State.cwd); if (e) print("cp: "+e,"err"); },
  mv: (args, print) => { const e = VFS.mv(args[0], args[1], State.cwd); if (e) print("mv: "+e,"err"); },
  rm: (args, print) => {
    const rec = args.includes("-r") || args.includes("-rf");
    for (const a of args.filter(x=>!x.startsWith("-"))) {
      const e = VFS.rm(a, State.cwd, rec); if (e) print("rm: "+e,"err");
    }
  },
  grep: (args, print) => {
    const [pat, ...files] = args;
    for (const f of files) {
      const r = VFS.grep(pat, f, State.cwd);
      if (r.err) print(`grep: ${f}: ${r.err}`, "err");
      else r.lines.forEach(l => print(`${f}: ${l}`));
    }
  },
  find: (args, print) => {
    const path = args[0] || ".";
    const i = args.indexOf("-name");
    const name = i >= 0 ? args[i+1] : "";
    const results = VFS.find(path, name, State.cwd);
    results.forEach(r => print(r));
  },
  chmod: (args, print) => { const e = VFS.chmod(args[1], args[0], State.cwd); if (e) print("chmod: "+e,"err"); },
  whoami: (_, print) => print(State.user),
  uname: (args, print) => {
    if (args.includes("-a")) print("KaliOS 1.0-web x86_64 Browser GNU/Linux-like");
    else print("KaliOS");
  },
  clear: (_, _print, root) => { root.querySelector("div").innerHTML = ""; },
  history: (_, print) => State.history.forEach((c,i) => print(`${(i+1).toString().padStart(4)}  ${c}`)),
  date: (_, print) => print(new Date().toString()),
  ps: (_, print) => {
    print("  PID USER     CPU%  MEM%  CMD");
    Processes.list.forEach(p =>
      print(`${String(p.pid).padStart(5)} ${p.user.padEnd(8)} ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(5)}  ${p.name}`)
    );
  },
  kill: (args, print) => {
    const pid = +args[args.length-1];
    const i = Processes.list.findIndex(p => p.pid === pid);
    if (i < 0) return print("kill: no such process","err");
    if (pid < 100) return print("kill: operation not permitted","err");
    Processes.list.splice(i,1);
    print("ok","ok");
  },
  sudo: (args, print) => {
    if (args[0] === "su") { State.user = "root"; print("now root", "ok"); }
    else COMMANDS[args[0]] ? COMMANDS[args[0]](args.slice(1), print) : print("sudo: " + args[0] + ": command not found", "err");
  },
  exit: () => { /* noop */ },
};

/* ---------- File Manager ---------- */
Apps.files = (startPath="/home/root") => {
  let cwd = startPath;
  const root = el("div", { class:"fm" });
  const bar = el("div", { class:"fm-bar" });
  const list = el("div", { class:"fm-list" });

  const back = el("button", {}, "←");
  const up   = el("button", {}, "↑");
  const home = el("button", {}, "🏠");
  const refresh = el("button", {}, "⟳");
  const pathInp = el("input", { class:"fm-path" });
  const newDir  = el("button", {}, "+ Folder");
  const newFile = el("button", {}, "+ File");
  bar.append(back, up, home, refresh, pathInp, newDir, newFile);
  root.append(bar, list);

  const iconFor = n => {
    if (n.type === "dir") return "📁";
    const ext = n.name.split(".").pop().toLowerCase();
    if (["png","jpg","jpeg","gif","webp","svg"].includes(ext)) return "🖼️";
    if (["mp3","wav","ogg"].includes(ext)) return "🎵";
    if (["mp4","webm"].includes(ext)) return "🎬";
    if (["txt","md","log"].includes(ext)) return "📄";
    if (["js","ts","html","css","json"].includes(ext)) return "📜";
    return "📄";
  };

  function render() {
    pathInp.value = cwd;
    list.innerHTML = "";
    const r = VFS.ls(cwd);
    if (r.err) { list.append(el("div", { class:"muted" }, r.err)); return; }
    for (const n of r.items) {
      const item = el("div", { class:"fm-item", title:n.name },
        el("div", { class:"ico" }, iconFor(n)),
        el("div", {}, n.name),
      );
      item.ondblclick = () => {
        if (n.type === "dir") { cwd = VFS.normalize(cwd + "/" + n.name); render(); }
        else openFile(VFS.normalize(cwd + "/" + n.name));
      };
      item.oncontextmenu = e => {
        e.preventDefault();
        if (confirm(`Delete ${n.name}?`)) { VFS.rm(n.name, cwd, true); render(); }
      };
      list.append(item);
    }
  }
  back.onclick = up.onclick = () => { cwd = VFS.normalize(cwd + "/.."); render(); };
  home.onclick = () => { cwd = "/home/root"; render(); };
  refresh.onclick = render;
  pathInp.onkeydown = e => { if (e.key === "Enter") { const n = VFS.resolve(pathInp.value); if (n?.type === "dir") { cwd = VFS.normalize(pathInp.value); render(); } } };
  newDir.onclick = () => { const n = prompt("Folder name:"); if (n) { VFS.mkdir(n, cwd); render(); } };
  newFile.onclick = () => { const n = prompt("File name:"); if (n) { VFS.touch(n, "", cwd); render(); } };

  render();
  return root;
};

function openFile(path) {
  const n = VFS.resolve(path); if (!n) return;
  const ext = n.name.split(".").pop().toLowerCase();
  if (["png","jpg","jpeg","gif","webp","svg"].includes(ext) && n.content.startsWith("data:")) {
    openApp("viewer", { src:n.content, kind:"image", title:n.name });
  } else if (["mp3","wav","ogg"].includes(ext)) {
    openApp("viewer", { src:n.content, kind:"audio", title:n.name });
  } else if (["mp4","webm"].includes(ext)) {
    openApp("viewer", { src:n.content, kind:"video", title:n.name });
  } else openEditor(path);
}

/* ---------- Editor ---------- */
function openEditor(path) {
  const win = WM.open({ title: path ? `Editor — ${path}` : "Editor", icon:"📝", width:640, height:460, app:"editor" });
  const root = el("div", { class:"editor" });
  const bar  = el("div", { class:"editor-bar" });
  const pathInp = el("input", { value: path || "/home/root/untitled.txt" });
  const save = el("button", {}, "Save");
  const open = el("button", {}, "Open");
  bar.append(pathInp, open, save);
  const ta   = el("textarea", { spellcheck:"false" });
  const stat = el("div", { class:"editor-status" }, "Ready");
  root.append(bar, ta, stat);

  if (path) {
    const r = VFS.read(path);
    if (!r.err) ta.value = r.content;
  }
  ta.addEventListener("input", () => {
    stat.textContent = `${ta.value.length} chars · ${ta.value.split("\n").length} lines`;
  });
  save.onclick = () => {
    const p = pathInp.value;
    const e = VFS.write(p, ta.value, State.cwd);
    if (e) Notif.show("Save failed", e, { type:"error" });
    else { Notif.show("Saved", p, { type:"ok" }); stat.textContent = "Saved " + new Date().toLocaleTimeString(); }
  };
  open.onclick = () => {
    const p = prompt("Path:", pathInp.value);
    if (!p) return;
    const r = VFS.read(p);
    if (r.err) Notif.show("Open failed", r.err, { type:"error" });
    else { pathInp.value = p; ta.value = r.content; win.win.querySelector(".win-title").textContent = "Editor — " + p; }
  };
  win.win.querySelector(".win-body").append(root);
}

/* ---------- Calculator ---------- */
Apps.calc = () => {
  const root = el("div", { class:"calc" });
  const disp = el("div", { class:"calc-display" }, "0");
  const grid = el("div", { class:"calc-grid" });
  let cur = "0";
  const upd = v => { cur = v; disp.textContent = v; };
  const press = k => {
    if (k === "C") return upd("0");
    if (k === "←") return upd(cur.length<=1 ? "0" : cur.slice(0,-1));
    if (k === "=") {
      try { upd(String(Function('"use strict";return ('+cur.replace(/×/g,"*").replace(/÷/g,"/")+')')())); }
      catch { upd("Error"); }
      return;
    }
    if (cur === "0" && /[\d.]/.test(k)) upd(k);
    else upd(cur + k);
  };
  const keys = ["C","←","÷","×","7","8","9","-","4","5","6","+","1","2","3","=","0",".","(",")"];
  for (const k of keys) {
    const b = el("button", { class:("=÷×+-".includes(k) ? "op" : "") + (k==="=" ? " eq" : ""), onclick:() => press(k) }, k);
    grid.append(b);
  }
  root.append(disp, grid);
  document.addEventListener("keydown", e => {
    if (!root.isConnected) return;
    if (/[\d+\-*/.()]/.test(e.key)) press(e.key.replace("*","×").replace("/","÷"));
    else if (e.key === "Enter") press("=");
    else if (e.key === "Backspace") press("←");
    else if (e.key === "Escape") press("C");
  });
  return root;
};

/* ---------- Notepad (quick notes saved to /home/root/Documents/notes.md) ---------- */
Apps.notepad = () => {
  const root = el("div", { class:"editor" });
  const bar  = el("div", { class:"editor-bar" });
  const save = el("button", {}, "Save");
  bar.append(el("span", { style:{padding:"4px 10px",fontSize:"12px",color:"var(--muted)"} }, "~/Documents/notes.md"), save);
  const ta   = el("textarea", { spellcheck:"false" });
  const stat = el("div", { class:"editor-status" }, "");
  const path = "/home/root/Documents/notes.md";
  const r = VFS.read(path); if (!r.err) ta.value = r.content;
  save.onclick = () => { VFS.write(path, ta.value); Notif.show("Saved", "Notes", { type:"ok" }); };
  root.append(bar, ta, stat);
  return root;
};

/* ---------- Browser (iframe) ---------- */
Apps.browser = () => {
  const root = el("div", { class:"browser" });
  const bar = el("div", { class:"browser-bar" });
  const url = el("input", { placeholder:"https://...", value:"https://duckduckgo.com" });
  const go  = el("button", {}, "Go");
  bar.append(url, go);
  const frame = el("iframe", { sandbox:"allow-forms allow-scripts allow-same-origin allow-popups" });
  const load = () => {
    let u = url.value.trim();
    if (!/^https?:\/\//.test(u)) u = "https://" + u;
    frame.src = u;
  };
  go.onclick = load;
  url.onkeydown = e => { if (e.key === "Enter") load(); };
  setTimeout(load, 50);
  root.append(bar, frame);
  return root;
};

/* ---------- Image / Media viewer ---------- */
function openApp(name, opts={}) {
  if (name === "viewer") {
    const wrap = el("div", { class:"viewer" });
    if (opts.kind === "image") wrap.append(el("img", { src:opts.src, alt:opts.title }));
    else if (opts.kind === "audio") wrap.append(el("audio", { src:opts.src, controls:"" }));
    else if (opts.kind === "video") wrap.append(el("video", { src:opts.src, controls:"" }));
    WM.open({ title:opts.title || "Viewer", icon:"🖼️", width:520, height:420, body:wrap, app:"viewer" });
  }
}

/* ---------- Settings ---------- */
Apps.settings = () => {
  const root = el("div", { class:"settings" });
  root.append(el("h3", {}, "Appearance"));

  // Theme
  const themeRow = el("div", { class:"row" });
  const themes = [
    { id:"dark", c:"#0b1320" },
    { id:"light", c:"#f5f7fb" },
    { id:"purple", c:"#3a1f5a" },
    { id:"matrix", c:"#0a1f12" },
  ];
  const swatches = el("div");
  themes.forEach(t => {
    const sw = el("span", { class:"swatch" + (State.settings.theme===t.id?" active":""), style:{background:t.c}, title:t.id });
    sw.onclick = () => { applyTheme(t.id); $$(".swatch", swatches).forEach(s=>s.classList.remove("active")); sw.classList.add("active"); };
    swatches.append(sw);
  });
  themeRow.append(el("label", {}, "Theme"), swatches);
  root.append(themeRow);

  // Wallpaper
  const wpRow = el("div", { class:"row" });
  const wpSel = el("select");
  ["default","sunset","forest","void"].forEach(w => wpSel.append(el("option", { value:w, ...(State.settings.wallpaper===w?{selected:""}:{}) }, w)));
  wpSel.onchange = () => { State.settings.wallpaper = wpSel.value; applyWallpaper(); saveState(); };
  wpRow.append(el("label", {}, "Wallpaper"), wpSel);
  root.append(wpRow);

  root.append(el("h3", { style:{marginTop:"20px"} }, "System"));

  const volRow = el("div", { class:"row" });
  const vol = el("input", { type:"range", min:"0", max:"100", value:State.settings.volume });
  vol.oninput = () => { State.settings.volume = +vol.value; saveState(); };
  volRow.append(el("label", {}, "Volume"), vol);
  root.append(volRow);

  const langRow = el("div", { class:"row" });
  const lang = el("select");
  ["en","fr","ar","es"].forEach(l => lang.append(el("option", { value:l, ...(State.settings.lang===l?{selected:""}:{}) }, l)));
  lang.onchange = () => { State.settings.lang = lang.value; saveState(); };
  langRow.append(el("label", {}, "Language"), lang);
  root.append(langRow);

  root.append(el("h3", { style:{marginTop:"20px"} }, "About"));
  root.append(el("div", { class:"row" }, el("label", {}, "OS"), el("span", {}, "KaliOS Web 1.0")));
  root.append(el("div", { class:"row" }, el("label", {}, "Kernel"), el("span", {}, "browser-js 1.0.0")));

  const resetRow = el("div", { class:"row" });
  const resetBtn = el("button", { style:{background:"var(--danger)",color:"#fff",padding:"6px 14px",borderRadius:"6px"} }, "Reset file system");
  resetBtn.onclick = () => { if (confirm("Erase all files and reset?")) { localStorage.removeItem(FS_KEY); location.reload(); } };
  resetRow.append(el("label", {}, "Danger zone"), resetBtn);
  root.append(resetRow);

  return root;
};

function applyTheme(t) {
  document.body.className = "";
  if (t !== "dark") document.body.classList.add("theme-" + t);
  State.settings.theme = t; saveState();
}
function applyWallpaper() {
  const wp = $("#wallpaper");
  const w = State.settings.wallpaper;
  const presets = {
    default:"radial-gradient(circle at 15% 20%,rgba(0,209,178,.18),transparent 35%),radial-gradient(circle at 85% 80%,rgba(54,123,240,.22),transparent 40%),linear-gradient(135deg,#06101f,#0a1830 50%,#050a14)",
    sunset:"linear-gradient(135deg,#ff7e5f,#feb47b 60%,#3a1f5a)",
    forest:"linear-gradient(135deg,#0b3d2e,#114b3a 60%,#06180f)",
    void:"radial-gradient(circle at center,#1a0033,#000)",
  };
  wp.style.background = presets[w] || presets.default;
}

/* ---------- Task Manager ---------- */
Apps.tasks = () => {
  const root = el("div", { class:"tm" });
  const meters = el("div", { class:"meters" });
  const cpuM = el("div", { class:"meter" });
  const ramM = el("div", { class:"meter" });
  meters.append(cpuM, ramM);
  const tbl = el("table");
  tbl.innerHTML = "<thead><tr><th>PID</th><th>User</th><th>CPU%</th><th>MEM%</th><th>Name</th><th></th></tr></thead>";
  const tbody = el("tbody"); tbl.append(tbody);
  root.append(meters, tbl);

  function render() {
    const t = Processes.totals();
    cpuM.innerHTML = `<div>CPU <strong>${t.cpu.toFixed(1)}%</strong></div><div class="bar"><div style="width:${t.cpu}%"></div></div>`;
    ramM.innerHTML = `<div>RAM <strong>${t.mem.toFixed(1)}%</strong></div><div class="bar"><div style="width:${t.mem}%"></div></div>`;
    tbody.innerHTML = "";
    for (const p of Processes.list) {
      const tr = el("tr");
      tr.innerHTML = `<td>${p.pid}</td><td>${p.user}</td><td>${p.cpu.toFixed(1)}</td><td>${p.mem.toFixed(1)}</td><td>${p.name}</td>`;
      const td = el("td");
      if (p.pid >= 100) {
        const k = el("button", { style:{background:"var(--danger)",color:"#fff",padding:"3px 8px",borderRadius:"4px",fontSize:"11px"} }, "kill");
        k.onclick = () => { Processes.list = Processes.list.filter(x=>x.pid!==p.pid); render(); };
        td.append(k);
      }
      tr.append(td);
      tbody.append(tr);
    }
  }
  render();
  const iv = setInterval(() => { if (!root.isConnected) return clearInterval(iv); render(); }, 1500);
  return root;
};

/* ---------- Recycle bin ---------- */
Apps.bin = () => {
  const root = el("div", { class:"bin" });
  function render() {
    root.innerHTML = "";
    const t = VFS.resolve("/.trash");
    if (!t.children.length) { root.append(el("div", { class:"bin-empty" }, "Trash is empty")); return; }
    const clearAll = el("button", { style:{background:"var(--danger)",color:"#fff",padding:"5px 12px",borderRadius:"4px",margin:"0 0 10px"} }, "Empty trash");
    clearAll.onclick = () => { t.children = []; VFS.save(); render(); };
    root.append(clearAll);
    for (const it of [...t.children].reverse()) {
      const row = el("div", { class:"bin-item" },
        el("span", {}, (it.type==="dir"?"📁 ":"📄 ") + it.name),
        el("button", { onclick: () => { t.children = t.children.filter(x=>x!==it); VFS.save(); render(); } }, "Delete")
      );
      root.append(row);
    }
  }
  render();
  return root;
};

/* ============================================================
 * APP REGISTRY (for menu and desktop)
 * ============================================================ */
const APP_REGISTRY = [
  { id:"terminal", name:"Terminal",     icon:"💻", launch:() => WM.open({ title:"Terminal", icon:"💻", width:680, height:420, body:Apps.terminal(), app:"terminal" }) },
  { id:"files",    name:"Files",        icon:"📁", launch:() => WM.open({ title:"Files",    icon:"📁", width:640, height:440, body:Apps.files(),    app:"files" }) },
  { id:"editor",   name:"Text Editor",  icon:"📝", launch:() => openEditor() },
  { id:"notepad",  name:"Notepad",      icon:"🗒️", launch:() => WM.open({ title:"Notepad",  icon:"🗒️", width:520, height:400, body:Apps.notepad(),  app:"notepad" }) },
  { id:"calc",     name:"Calculator",   icon:"🧮", launch:() => WM.open({ title:"Calculator",icon:"🧮", width:300, height:420, body:Apps.calc(),     app:"calc" }) },
  { id:"browser",  name:"Browser",      icon:"🌐", launch:() => WM.open({ title:"Browser",  icon:"🌐", width:880, height:560, body:Apps.browser(),  app:"browser" }) },
  { id:"settings", name:"Settings",     icon:"⚙️", launch:() => WM.open({ title:"Settings", icon:"⚙️", width:520, height:480, body:Apps.settings(), app:"settings" }) },
  { id:"tasks",    name:"Task Manager", icon:"📊", launch:() => WM.open({ title:"Task Manager", icon:"📊", width:560, height:460, body:Apps.tasks(), app:"tasks" }) },
  { id:"bin",      name:"Trash",        icon:"🗑️", launch:() => WM.open({ title:"Trash",    icon:"🗑️", width:420, height:360, body:Apps.bin(),      app:"bin" }) },
];

/* ============================================================
 * DESKTOP / TASKBAR / APP MENU
 * ============================================================ */
function buildDesktop() {
  const root = $("#desktop-icons");
  root.innerHTML = "";
  const shown = ["terminal","files","editor","browser","settings","bin"];
  for (const id of shown) {
    const a = APP_REGISTRY.find(x=>x.id===id);
    const d = el("div", { class:"desktop-icon", ondblclick: a.launch, onclick: () => {} },
      el("div", { class:"ico" }, a.icon),
      el("div", {}, a.name)
    );
    root.append(d);
  }
}
function buildAppMenu() {
  const grid = $("#app-grid");
  function render(filter="") {
    grid.innerHTML = "";
    for (const a of APP_REGISTRY) {
      if (filter && !a.name.toLowerCase().includes(filter.toLowerCase())) continue;
      const it = el("div", { class:"app-item",
        onclick: () => { a.launch(); $("#app-menu").classList.add("hidden"); }
      },
        el("div", { class:"ico" }, a.icon),
        el("div", {}, a.name)
      );
      grid.append(it);
    }
  }
  render();
  $("#app-search").addEventListener("input", e => render(e.target.value));
}
function setupTaskbar() {
  $("#start-btn").onclick = () => {
    const m = $("#app-menu");
    m.classList.toggle("hidden");
    if (!m.classList.contains("hidden")) $("#app-search").focus();
  };
  document.addEventListener("click", e => {
    if (!e.target.closest("#app-menu") && !e.target.closest("#start-btn"))
      $("#app-menu").classList.add("hidden");
  });
  $("#notif-btn").onclick = () => Notif.show("Notifications", `${State.notifications.length} total this session.`);
  $("#power-btn").onclick = () => {
    if (confirm("Log out and shut down session?")) {
      State.loggedIn = false;
      $("#desktop").classList.add("hidden");
      $("#login-screen").classList.remove("hidden");
      $("#login-pass").value = "";
      $("#login-pass").focus();
    }
  };

  const clock = $("#clock");
  const tick = () => {
    const d = new Date();
    clock.textContent = d.toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" });
  };
  tick(); setInterval(tick, 1000);

  setInterval(() => {
    Processes.tick();
    const t = Processes.totals();
    $("#cpu-meter").textContent = `CPU ${t.cpu.toFixed(0)}%`;
    $("#ram-meter").textContent = `RAM ${t.mem.toFixed(0)}%`;
  }, 1500);
}

/* ============================================================
 * KEYBOARD SHORTCUTS
 * ============================================================ */
function setupShortcuts() {
  document.addEventListener("keydown", e => {
    if (!State.loggedIn) return;
    // Super (meta) or Ctrl+Space toggles app menu
    if ((e.key === " " && e.ctrlKey) || e.key === "Meta") {
      $("#app-menu").classList.toggle("hidden");
      if (!$("#app-menu").classList.contains("hidden")) $("#app-search").focus();
      e.preventDefault();
    }
    // Ctrl+Alt+T terminal
    if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "t") {
      APP_REGISTRY.find(a=>a.id==="terminal").launch();
      e.preventDefault();
    }
  });
}

/* ============================================================
 * BOOT + LOGIN
 * ============================================================ */
async function boot() {
  const log = $("#boot-log");
  const fill = $(".boot-fill");
  const lines = [
    "[ OK ] Reached target Local File Systems.",
    "[ OK ] Started Journal Service.",
    "[ OK ] Started Network Manager.",
    "[ OK ] Mounted /home (virtual).",
    "[ OK ] Started Display Manager.",
    "[ OK ] Started Audio Service.",
    "[ OK ] Reached target Graphical Interface.",
    "[ OK ] Starting KaliOS Web user session...",
  ];
  for (let i = 0; i < lines.length; i++) {
    log.textContent += lines[i] + "\n";
    fill.style.width = ((i+1)/lines.length*100) + "%";
    await sleep(280);
  }
  await sleep(300);
  $("#boot-screen").classList.add("hidden");
  $("#login-screen").classList.remove("hidden");
  $("#login-pass").focus();
}

function setupLogin() {
  $("#login-form").addEventListener("submit", e => {
    e.preventDefault();
    const pw = $("#login-pass").value;
    if (pw === "toor" || pw === "") {
      State.loggedIn = true;
      State.user = "root";
      $("#login-screen").classList.add("hidden");
      $("#desktop").classList.remove("hidden");
      setTimeout(() => Notif.show("Welcome", "Logged in as root", { type:"ok" }), 300);
    } else {
      $("#login-error").textContent = "Wrong password (hint: toor)";
      $("#login-pass").value = "";
    }
  });
}

/* ============================================================
 * INIT
 * ============================================================ */
function init() {
  VFS.load();
  loadState();
  applyTheme(State.settings.theme);
  applyWallpaper();
  buildDesktop();
  buildAppMenu();
  setupTaskbar();
  setupShortcuts();
  setupLogin();
  boot();
}
init();
