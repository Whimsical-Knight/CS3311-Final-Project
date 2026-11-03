const graphsList = document.getElementById("saved-graphs-list");
const datasetsList = document.getElementById("saved-datasets-list");
const statusMessage = document.getElementById("saved-graphs-status");
const loginNotice = document.getElementById("saved-data-login");
const savedDataContent = document.getElementById("saved-data-content");

function makeRecordCard(record, kind) {
  const card = document.createElement("article");
  card.className = "saved-graph-card";

  const heading = document.createElement("h3");
  heading.textContent = record.name;

  const savedDate = new Date(record.savedAt);
  const date = document.createElement("p");
  date.className = "saved-graph-date";
  date.textContent = Number.isNaN(savedDate.getTime())
    ? "Saved date unavailable"
    : `Saved ${savedDate.toLocaleString()}`;

  const detail = document.createElement("p");
  detail.textContent = kind === "graph"
    ? `${record.pointCount} plotted data points · ${record.chartType} chart`
    : `${record.pointCount} rows · ${record.xLabel} / ${record.yLabel}`;

  const actions = document.createElement("div");
  actions.className = "page-actions";

  const openButton = document.createElement("button");
  openButton.className = "primary-button";
  openButton.type = "button";
  openButton.dataset.action = `open-${kind}`;
  openButton.dataset.recordId = record.id;
  openButton.textContent = kind === "graph" ? "Open graph" : "Load dataset";

  const deleteButton = document.createElement("button");
  deleteButton.className = "secondary-button";
  deleteButton.type = "button";
  deleteButton.dataset.action = `delete-${kind}`;
  deleteButton.dataset.recordId = record.id;
  deleteButton.textContent = "Delete";

  actions.append(openButton, deleteButton);
  card.append(heading, date, detail, actions);
  return card;
}

function renderRecords(graphs, datasets) {
  graphsList.replaceChildren(...graphs.map(graph => makeRecordCard(graph, "graph")));
  datasetsList.replaceChildren(...datasets.map(dataset => makeRecordCard(dataset, "dataset")));
  document.getElementById("saved-graphs-empty").hidden = graphs.length > 0;
  document.getElementById("saved-datasets-empty").hidden = datasets.length > 0;
  statusMessage.textContent =
    `${graphs.length} saved ${graphs.length === 1 ? "graph" : "graphs"} and ` +
    `${datasets.length} saved ${datasets.length === 1 ? "dataset" : "datasets"}.`;
}

async function loadSavedData() {
  statusMessage.textContent = "Loading your saved data…";
  try {
    const { user } = await DataUnicornApi.get("/api/auth/me");
    if (!user) {
      loginNotice.hidden = false;
      savedDataContent.hidden = true;
      statusMessage.textContent = "";
      return;
    }

    const [{ graphs }, { datasets }] = await Promise.all([
      DataUnicornApi.get("/api/graphs"),
      DataUnicornApi.get("/api/datasets")
    ]);
    loginNotice.hidden = true;
    savedDataContent.hidden = false;
    renderRecords(graphs, datasets);
  } catch (error) {
    console.error("Unable to load saved account data.", error);
    statusMessage.textContent = error.message;
  }
}

async function handleRecordAction(event) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const { action, recordId } = button.dataset;
  if (action === "open-graph") {
    window.location.href = `index.html?graph=${encodeURIComponent(recordId)}`;
    return;
  }
  if (action === "open-dataset") {
    window.location.href = `index.html?dataset=${encodeURIComponent(recordId)}`;
    return;
  }

  const kind = action === "delete-graph" ? "graph" : "dataset";
  button.disabled = true;
  try {
    await DataUnicornApi.delete(`/api/${kind === "graph" ? "graphs" : "datasets"}/${encodeURIComponent(recordId)}`);
    await loadSavedData();
  } catch (error) {
    console.error(`Unable to delete saved ${kind}.`, error);
    statusMessage.textContent = error.message;
    button.disabled = false;
  }
}

graphsList.addEventListener("click", handleRecordAction);
datasetsList.addEventListener("click", handleRecordAction);
loadSavedData();
