// Token Usage dashboard — fetches fresh ccusage data, renders chart + daily list.

const content = document.getElementById("content");
const limitsEl = document.getElementById("limits");
const foot = document.getElementById("foot");
const sub = document.getElementById("sub");
const refreshBtn = document.getElementById("refresh");
const rangeSeg = document.getElementById("range");
const tooltip = document.getElementById("tooltip");

let state = { days: [], range: "all" };

const nf = new Intl.NumberFormat("en-US");
const cf = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function fmtTokens(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

// Compact form for axis ticks — kept narrow so labels don't clip.
function fmtAxis(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + "B";
  if (n >= 1e6) return Math.round(n / 1e6) + "M";
  if (n >= 1e3) return Math.round(n / 1e3) + "k";
  return String(Math.round(n));
}

function relativeDay(period) {
  const today = new Date();
  const d = new Date(period + "T00:00:00");
  const days = Math.round((stripTime(today) - stripTime(d)) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return days + " days ago";
  return new Date(period + "T00:00:00").toLocaleDateString(undefined, { weekday: "short" });
}
function stripTime(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

function fmtDate(period) {
  return new Date(period + "T00:00:00").toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
  });
}

function filteredDays() {
  const all = state.days;
  if (state.range === "all") return all;
  const n = Number(state.range);
  return all.slice(-n);
}

async function load() {
  refreshBtn.classList.add("loading");
  refreshBtn.disabled = true;
  refreshBtn.querySelector(".lbl").textContent = "Refreshing…";
  if (!state.days.length) {
    content.innerHTML = `<div class="state">Running ccusage…</div>`;
  }
  try {
    const [usageRes, limitsRes] = await Promise.all([
      fetch("/api/usage", { cache: "no-store" }),
      fetch("/api/limits", { cache: "no-store" }).catch(() => null),
    ]);
    const data = await usageRes.json();
    if (!usageRes.ok) throw new Error(data.error || "Request failed");
    state.days = (data.daily || []).slice().sort((a, b) => a.period.localeCompare(b.period));

    if (limitsRes && limitsRes.ok) {
      const limits = await limitsRes.json();
      renderLimits(limits.providers || []);
    }

    foot.textContent = `Last refreshed ${new Date(data.fetchedAt).toLocaleTimeString()} · ${state.days.length} days of data · ccusage daily (all agents)`;
    render();
  } catch (err) {
    content.innerHTML = `<div class="state err">Could not load usage data.<br><br>${err.message}</div>`;
    foot.textContent = "";
  } finally {
    refreshBtn.classList.remove("loading");
    refreshBtn.disabled = false;
    refreshBtn.querySelector(".lbl").textContent = "Refresh";
  }
}

function tierClass(leftPercent) {
  if (leftPercent <= 10) return "crit";
  if (leftPercent <= 25) return "warn";
  return "ok";
}

function fmtReset(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const mins = Math.round((d - now) / 60000);
  let rel;
  if (mins <= 0) rel = "now";
  else if (mins < 60) rel = `in ${mins}m`;
  else if (mins < 1440) rel = `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  else rel = `in ${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  const when = d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `resets ${when} (${rel})`;
}

// Compare actual usage to where you'd be if the allowance were spent evenly
// across the window. delta > 0 = ahead of (faster than) even pace; < 0 = behind.
function computePace(w) {
  if (!w.resetsAt || !w.windowMinutes) return null;
  const durMs = w.windowMinutes * 60000;
  const start = new Date(w.resetsAt).getTime() - durMs;
  let elapsed = (Date.now() - start) / durMs;
  elapsed = Math.min(1, Math.max(0, elapsed));
  const expected = elapsed * 100; // even-pace utilization by now
  const delta = w.usedPercent - expected;
  const mag = Math.abs(Math.round(delta));
  if (mag < 3) return { expected, cls: "", text: "● on even pace" };
  if (delta > 0) return { expected, cls: "over", text: `▲ ${mag}% ahead of even pace` };
  return { expected, cls: "under", text: `▼ ${mag}% behind even pace` };
}

function renderLimits(providers) {
  if (!providers.length) { limitsEl.innerHTML = ""; return; }
  const cards = providers.map((p) => {
    const head = `<div class="head"><span class="name">${p.label}</span>${p.plan ? `<span class="plan">${p.plan}</span>` : ""}</div>`;
    if (p.available && p.windows?.length) {
      const gauges = p.windows.map((w) => {
        const tier = tierClass(w.leftPercent);
        const pace = computePace(w);
        const marker = pace ? `<div class="marker" title="even-pace mark: ${Math.round(pace.expected)}% by now" style="left:${pace.expected}%"></div>` : "";
        const paceBadge = pace ? `<span class="pace ${pace.cls}">${pace.text}</span>` : "";
        return `<div class="gauge">
          <div class="grow"><span class="gname">${w.label}</span><span class="gleft ${tier}">${Math.round(w.leftPercent)}% left</span></div>
          <div class="track"><div class="fill bg-${tier}" style="width:${Math.max(2, w.usedPercent)}%"></div>${marker}</div>
          <div class="gfoot"><span class="reset">${fmtReset(w.resetsAt)}</span>${paceBadge}</div>
        </div>`;
      }).join("");
      return `<div class="lcard">${head}${gauges}</div>`;
    }
    return `<div class="lcard">${head}<div class="note">${p.note || "No limit data available."}</div></div>`;
  }).join("");

  limitsEl.innerHTML = `<div class="limit-grid">${cards}</div>`;
}

function render() {
  const days = filteredDays();
  if (!days.length) {
    content.innerHTML = `<div class="state">No usage found in this range.</div>`;
    return;
  }

  const totalTokens = days.reduce((s, d) => s + d.totalTokens, 0);
  const totalCost = days.reduce((s, d) => s + d.totalCost, 0);
  const activeDays = days.length;
  const peak = days.reduce((m, d) => (d.totalTokens > m.totalTokens ? d : m), days[0]);
  const agentSet = new Set();
  days.forEach((d) => (d.metadata?.agents || []).forEach((a) => agentSet.add(a)));

  content.innerHTML = `
    <div class="cards">
      <div class="card"><div class="label">Total tokens</div><div class="value">${fmtTokens(totalTokens)} <small>tok</small></div></div>
      <div class="card"><div class="label">Total cost</div><div class="value">${cf.format(totalCost)}</div></div>
      <div class="card"><div class="label">Active days</div><div class="value">${activeDays}</div></div>
      <div class="card"><div class="label">Busiest day</div><div class="value">${fmtTokens(peak.totalTokens)} <small>${relativeDay(peak.period)}</small></div></div>
    </div>

    <div class="panel">
      <h2>Tokens per day</h2>
      <div class="hint">Hover a bar for details. ${[...agentSet].join(", ") || "no agents detected"}.</div>
      <div id="chart"></div>
    </div>

    <div class="list" id="list"></div>
  `;

  renderChart(days, document.getElementById("chart"));
  renderList(days.slice().reverse(), document.getElementById("list"));
  sub.textContent = `${[...agentSet].join(" · ") || "all agents"} · powered by ccusage`;
}

function renderChart(days, mount) {
  const W = mount.clientWidth || 900;
  const H = 240;
  const padL = 52, padR = 8, padT = 12, padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const max = Math.max(...days.map((d) => d.totalTokens), 1);

  const n = days.length;
  const slot = innerW / n;
  const bw = Math.max(2, Math.min(slot * 0.7, 46));

  // y gridlines (4 steps)
  const ticks = 4;
  let grid = "";
  for (let i = 0; i <= ticks; i++) {
    const v = (max / ticks) * i;
    const y = padT + innerH - (v / max) * innerH;
    grid += `<line class="grid-line" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>`;
    grid += `<text class="axis" x="${padL - 8}" y="${y + 3}" text-anchor="end">${fmtAxis(v)}</text>`;
  }

  // bars + sparse x labels
  let bars = "";
  const labelEvery = Math.ceil(n / 10);
  days.forEach((d, i) => {
    const x = padL + slot * i + (slot - bw) / 2;
    const h = (d.totalTokens / max) * innerH;
    const y = padT + innerH - h;
    bars += `<rect class="bar" x="${x}" y="${y}" width="${bw}" height="${Math.max(h, 1)}" rx="3"
      fill="var(--accent)"
      data-period="${d.period}" data-tokens="${d.totalTokens}" data-cost="${d.totalCost}"/>`;
    if (i % labelEvery === 0 || i === n - 1) {
      const cx = padL + slot * i + slot / 2;
      const lbl = new Date(d.period + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
      bars += `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${lbl}</text>`;
    }
  });

  mount.innerHTML = `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${grid}${bars}</svg>`;

  mount.querySelectorAll(".bar").forEach((bar) => {
    bar.addEventListener("mousemove", (e) => {
      const t = Number(bar.dataset.tokens), c = Number(bar.dataset.cost);
      tooltip.innerHTML = `${fmtDate(bar.dataset.period)} — ${nf.format(t)} tok · ${cf.format(c)}`;
      tooltip.style.left = e.clientX + "px";
      tooltip.style.top = e.clientY + "px";
      tooltip.style.opacity = "1";
    });
    bar.addEventListener("mouseleave", () => (tooltip.style.opacity = "0"));
    bar.addEventListener("click", () => {
      const row = document.querySelector(`.row[data-period="${bar.dataset.period}"]`);
      if (row) { row.classList.add("open"); row.scrollIntoView({ behavior: "smooth", block: "center" }); }
    });
  });
}

function renderList(days, mount) {
  mount.innerHTML = days.map((d) => {
    const agents = (d.metadata?.agents || []).map((a) => `<span class="chip">${a}</span>`).join("");
    const models = (d.modelBreakdowns || []).slice().sort((a, b) => b.cost - a.cost);
    const breakdown = models.map((m) => {
      const tok = (m.inputTokens || 0) + (m.outputTokens || 0) + (m.cacheCreationTokens || 0) + (m.cacheReadTokens || 0);
      return `<div class="model">${m.modelName}</div>
        <div class="r">${nf.format(m.inputTokens || 0)} in</div>
        <div class="r">${nf.format(m.outputTokens || 0)} out</div>
        <div class="r">${cf.format(m.cost || 0)}</div>`;
    }).join("");

    return `<div class="row" data-period="${d.period}">
      <div class="row-head">
        <div class="date">${fmtDate(d.period)}<span class="rel">${relativeDay(d.period)}</span><div class="agents">${agents}</div></div>
        <div class="tok">${nf.format(d.totalTokens)}<br><small>tokens</small></div>
        <div class="cost">${cf.format(d.totalCost)}</div>
        <div class="caret">▶</div>
      </div>
      <div class="row-body">
        <div class="bd-grid">
          <div class="h">Model</div><div class="h r">Input</div><div class="h r">Output</div><div class="h r">Cost</div>
          ${breakdown}
          <div class="model" style="opacity:.7">cache read ${fmtTokens(d.cacheReadTokens || 0)} · cache write ${fmtTokens(d.cacheCreationTokens || 0)}</div>
          <div class="r"></div><div class="r"></div><div class="r"></div>
        </div>
      </div>
    </div>`;
  }).join("");

  mount.querySelectorAll(".row-head").forEach((h) => {
    h.addEventListener("click", () => h.parentElement.classList.toggle("open"));
  });
}

rangeSeg.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  state.range = btn.dataset.range;
  [...rangeSeg.children].forEach((b) => b.classList.toggle("active", b === btn));
  render();
});

refreshBtn.addEventListener("click", load);
window.addEventListener("resize", () => { if (state.days.length) render(); });

load();
