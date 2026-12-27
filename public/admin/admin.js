const API_BASE = (window.RELIC_RUSH_ADMIN_API || "").replace(/\/$/, "");
const loginPanel = document.querySelector("#login-panel");
const dashboard = document.querySelector("#dashboard");
const status = document.querySelector("#status");
const tbody = document.querySelector("#entries");
const resetInput = document.querySelector("#confirm-reset");
const resetButton = document.querySelector("#reset");

function setStatus(message, isError = false) {
  status.textContent = message;
  status.dataset.error = String(isError);
}
async function api(path, options = {}) {
  if (!API_BASE) throw new Error("Admin service is not configured. Deploy admin-api and set its HTTPS URL in public/admin-config.js.");
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}
function renderEntries(entries) {
  tbody.replaceChildren();
  if (!entries.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 4;
    cell.textContent = "The leaderboard is empty.";
    row.append(cell);
    tbody.append(row);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement("tr");
    for (const value of [entry.rank ?? "—", entry.name ?? "Unknown player", entry.player_id ?? "—", Number(entry.score ?? entry.stats?.score ?? 0).toLocaleString()]) {
      const cell = document.createElement("td");
      cell.textContent = String(value);
      row.append(cell);
    }
    tbody.append(row);
  }
}
async function loadArchives() {
  const result = await api("/api/admin/leaderboard/archive");
  document.querySelector("#archive-count").textContent = String(result.archives.length);
  const container = document.querySelector("#archives");
  container.replaceChildren();
  if (!result.archives.length) { container.textContent = "No resets have been recorded."; return; }
  for (const archive of result.archives) {
    const item = document.createElement("div");
    item.className = "archive-row";
    const details = document.createElement("span");
    details.textContent = `#${archive.id} · ${new Date(archive.created_at).toLocaleString()} · ${archive.deleted_count}/${archive.entry_count} scores removed`;
    const state = document.createElement("strong");
    state.textContent = archive.status;
    const download = document.createElement("button");
    download.type = "button";
    download.className = "secondary";
    download.textContent = "Export JSON";
    download.addEventListener("click", async () => {
      download.disabled = true;
      try {
        const snapshot = await api(`/api/admin/leaderboard/archive/${encodeURIComponent(archive.id)}`);
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `relic-rush-leaderboard-archive-${archive.id}.json`;
        link.click();
        URL.revokeObjectURL(url);
      } catch (error) { setStatus(error.message, true); }
      finally { download.disabled = false; }
    });
    item.append(details, state, download);
    container.append(item);
  }
}
async function loadDashboard() {
  setStatus("Loading live leaderboard…");
  const result = await api("/api/admin/leaderboard");
  renderEntries(result.entries);
  document.querySelector("#entry-count").textContent = String(result.total);
  await loadArchives();
  setStatus(`Loaded ${result.total} visible leaderboard entries.`);
}
async function showDashboard() {
  await api("/api/admin/session");
  loginPanel.hidden = true;
  dashboard.hidden = false;
  await loadDashboard();
}
document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: document.querySelector("#password").value }) });
    document.querySelector("#password").value = "";
    await showDashboard();
  } catch (error) {
    setStatus(error.message, true);
    dashboard.hidden = true;
    loginPanel.hidden = false;
  } finally { button.disabled = false; }
});
document.querySelector("#refresh").addEventListener("click", () => loadDashboard().catch((error) => setStatus(error.message, true)));
document.querySelector("#logout").addEventListener("click", async () => {
  try { await api("/api/admin/logout", { method: "POST" }); } catch {}
  dashboard.hidden = true;
  loginPanel.hidden = false;
  setStatus("Signed out.");
});
resetInput.addEventListener("input", () => { resetButton.disabled = resetInput.value !== "RESET LEADERBOARD"; });
resetButton.addEventListener("click", async () => {
  if (resetInput.value !== "RESET LEADERBOARD") return;
  if (!window.confirm("This will archive the leaderboard and delete scores for all players on Start.ng. Continue?")) return;
  resetButton.disabled = true;
  setStatus("Archiving scores and resetting the live leaderboard. Do not close this page…");
  try {
    const result = await api("/api/admin/leaderboard/reset", { method: "POST", body: "{}" });
    setStatus(result.message, !result.ok);
    resetInput.value = "";
    await loadDashboard();
  } catch (error) {
    setStatus(error.message, true);
    await loadDashboard().catch(() => {});
  } finally { resetButton.disabled = resetInput.value !== "RESET LEADERBOARD"; }
});
(async function boot() {
  if (!API_BASE) { setStatus("Admin service is not configured. Deploy admin-api and set its HTTPS URL in public/admin-config.js.", true); return; }
  try { await showDashboard(); }
  catch { loginPanel.hidden = false; dashboard.hidden = true; }
})();
