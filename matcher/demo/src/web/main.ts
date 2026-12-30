import type { MatchResult } from "@matcher/mcp-server/contract";
import type { Patient } from "../patients.ts";
import {
  listPatients,
  match,
  openPatient,
  type Reply,
  readFile,
  reasonOf,
  type Source,
} from "./api.ts";
import { showBenchmark } from "./benchmark.ts";
import { createEventPanel } from "./event.ts";
import { evidenceOf, termsOf } from "./evidence.ts";
import { listenForFiles, refuse } from "./files.ts";
import { APPROACH_NAMES, counted, span } from "./format.ts";
import { createGraphView } from "./graph-view.ts";
import {
  type OpenJourney,
  openJourney,
  requestOf,
  switchView,
  type View,
} from "./journey.ts";
import type { Point } from "./line.ts";
import {
  emptyMessage,
  failureMessage,
  LOOKING,
  type Message,
} from "./messages.ts";
import { byId, h } from "./page.ts";
import { createPlayer } from "./player.ts";
import { createSources } from "./sources.ts";
import { createStage } from "./stage.ts";
import { createStart } from "./start.ts";

type Filter = "all" | "papers" | "videos" | "podcasts";
const FILTERS: Record<Filter, { name: string; types?: string[] }> = {
  all: { name: "All" },
  papers: {
    name: "Papers",
    types: [
      "journal_article",
      "preprint",
      "conference_paper",
      "poster",
      "presentation",
      "report",
      "book",
    ],
  },
  videos: { name: "Videos", types: ["video"] },
  podcasts: { name: "Podcasts", types: ["podcast_episode"] },
};
const AUTOMATIC = "";
const APPROACHES = { [AUTOMATIC]: "Automatic", ...APPROACH_NAMES };
/** While the ring moves over the line, only the event it rests on is matched. */
const REST_MS = 140;
/** An answer that is there sooner needs no sign of waiting. */
const SLOW_MS = 220;
const PLAY_MOVE_MS = 700;

const app = byId("app");
const panel = byId("sources");
const status = byId("status");
const approach = byId<HTMLSelectElement>("approach");

let journey: OpenJourney | undefined;
/** The approach of the sources on the page. */
let inUse: MatchResult["algorithm"] | undefined;
let filter: Filter = "all";
/** The answers of this journey, for going back and forth without another search. */
let answers = new Map<string, Reply<MatchResult>>();
let running: AbortController | undefined;
let resting: ReturnType<typeof setTimeout> | undefined;
let remembering: ReturnType<typeof setTimeout> | undefined;

const stage = createStage({
  onMove: (event) => {
    player.stop();
    arrive(event);
    running?.abort();
    clearTimeout(resting);
    resting = setTimeout(search, answers.has(answerKey(event)) ? 0 : REST_MS);
  },
});
const events = createEventPanel();
const graph = createGraphView();
const sources = createSources({
  onMove: stage.follow,
  onChoose: (source) => {
    stage.choose(
      source && {
        end: sources.placeOf(source),
        events: evidence([source]).map(({ event }) => event),
      },
    );
    lightNodes(source ? [source] : sources.all());
  },
  reasonsOf: (source) =>
    evidence([source]).map(({ event, label, terms }) => ({
      terms,
      label,
      date: journey?.track.dates[event] ?? "",
    })),
});
const player = createPlayer({
  async next(isStart) {
    if (!journey) return false;
    const last = journey.track.dates.length - 1;
    const event = isStart && journey.now === last ? 0 : journey.now + 1;
    clearTimeout(resting);
    arrive(event);
    stage.moveTo(event, PLAY_MOVE_MS);
    return (await search()) && event < last;
  },
});
const start = createStart({ onOpen: (id) => open(id) });

const evidence = (from: readonly Source[]) =>
  journey ? evidenceOf(from, journey.passages, journey.now) : [];

/** Marks the nodes of the graph that share a term with these sources. */
function lightNodes(from: readonly Source[]) {
  const { nodes = [], input } = journey ?? {};
  const terms = new Set(from.flatMap(termsOf));
  const shares = ({ id }: { id: string }) =>
    input?.nodeTerms?.[id]?.some(({ term }) => terms.has(term)) ?? false;
  graph.light(nodes.filter(shares).map(({ id }) => id));
}

// ── Opening a patient ──────────────────────────────────────────────────────

interface Place {
  view?: string | null;
  /** The `id` of the event to start on. */
  event?: string | null;
}

/** Opens a synthetic patient. `isNew`: a visit of its own in the history of the browser. */
async function open(id: string, place: Place = {}, isNew = true) {
  try {
    show(await openPatient(id), place);
  } catch (error) {
    refuse(error, id);
    return;
  }
  if (!isNew) return;
  history.pushState(null, "", `?patient=${encodeURIComponent(id)}`);
  byId("now").focus({ preventScroll: true });
}

async function openFile(file: File) {
  try {
    const input = await readFile(await file.text());
    const id = input.journey.patient_id;
    show({ id, title: id, [input.graph ? "graph" : "timeline"]: input });
    history.pushState(null, "", location.pathname);
  } catch (error) {
    refuse(error, file.name);
  }
}

function show(patient: Patient, { view, event }: Place = {}) {
  const from = start.stopsIn(byId("lines"), patient.id);
  setScreen("stage");
  byId("title").textContent = patient.title;
  document.title = `${patient.title} · Journey Matcher`;
  byId("views").hidden = !patient.graph;
  stage.follow(1000);
  const asGraph = patient.graph && (view === "graph" || !patient.timeline);
  showJourney(
    openJourney(patient, asGraph ? "graph" : "timeline", event),
    from,
  );
}

function showJourney(next: OpenJourney | undefined, from?: Point[]) {
  if (!next) return;
  journey = next;
  const { patient, view, track, now, nodes } = next;
  const isGraph = view === "graph";
  answers = new Map();
  const id = patient.id === patient.title ? "" : `${patient.id}, `;
  byId("subtitle").textContent =
    id + span(track.dates, nodes ? "day" : "event");
  app.dataset.view = view;
  check("views", view);
  player.show(track.dates.length);
  sources.clear();
  status.textContent = "";
  events.clear();
  events.show(next);
  stage.show(track, now, isGraph ? undefined : from);
  stage.flatten(isGraph);
  if (nodes) graph.show(nodes, track.dates, track.dates[now]);
  else graph.clear();
  search();
}

function leave() {
  const id = journey?.patient.id;
  player.stop();
  running?.abort();
  journey = undefined;
  inUse = undefined;
  setScreen("start");
  if (id) start.focus(id);
  document.title = "Journey Matcher";
}

function setScreen(screen: "start" | "stage") {
  app.dataset.screen = screen;
  byId("start").inert = screen === "stage";
  byId("stage").inert = screen === "start";
  panel.inert = screen === "start";
}

/** Shows another event of the open journey; its sources come with `search`. */
function arrive(event: number) {
  if (!journey) return;
  journey.now = event;
  events.show(journey);
  if (journey.nodes) graph.moveTo(journey.track.dates[event]);
  remember();
}

/**
 * Keeps the place in the address, so a reload in a presentation returns to it. Only once the
 * ring rests: Safari takes 100 changes in ten seconds and throws an error at the next one.
 */
function remember() {
  clearTimeout(remembering);
  remembering = setTimeout(() => {
    const url = new URL(location.href);
    if (journey?.patient.id !== url.searchParams.get("patient")) return;
    url.searchParams.set("event", journey.input.journey.events[journey.now].id);
    if (journey.view === "graph") url.searchParams.set("view", "graph");
    else url.searchParams.delete("view");
    history.replaceState(null, "", url);
  }, REST_MS);
}

// ── Matching ───────────────────────────────────────────────────────────────

const answerKey = (event: number) => [event, filter, approach.value].join(" ");

/** Matches the current event and shows its sources; `false` if that failed. */
async function search(): Promise<boolean> {
  if (!journey) return false;
  const asked = journey;
  const key = answerKey(asked.now);
  running?.abort();
  const call = new AbortController();
  running = call;
  const slow = setTimeout(() => {
    stage.wait(true);
    panel.classList.add("waiting");
    if (sources.all().length === 0) tell(LOOKING);
  }, SLOW_MS);
  try {
    const { types } = FILTERS[filter];
    const request = {
      ...requestOf(asked),
      ...(types && { content_types: types }),
      ...(approach.value !== AUTOMATIC && { algorithm: approach.value }),
    };
    const reply = answers.get(key) ?? (await match(request, call.signal));
    if (call.signal.aborted) return true;
    if (reply.answer && !reply.answer.degraded) answers.set(key, reply);
    return showReply(asked, reply);
  } catch (error) {
    if (call.signal.aborted) return true;
    inUse = undefined;
    const text = reasonOf(error);
    tell({ title: "The search did not work", text, remedy: "again" });
    return false;
  } finally {
    clearTimeout(slow);
    if (running === call) {
      stage.wait(false);
      panel.classList.remove("waiting");
    }
  }
}

function showReply(asked: OpenJourney, reply: Reply<MatchResult>): boolean {
  inUse = reply.answer?.algorithm;
  if (reply.error) {
    tell(failureMessage(reply.error));
    return false;
  }
  const { answer, seconds } = reply;
  // the approach that the server chose
  if (approach.value === AUTOMATIC) {
    const name = APPROACHES[answer.algorithm];
    approach.options[0].text = `${APPROACHES[AUTOMATIC]} (${name})`;
  }
  if (answer.results.length === 0) {
    const kinds = filter === "all" ? undefined : FILTERS[filter].name;
    const chosen = { approach: approach.value, kinds: kinds?.toLowerCase() };
    tell(emptyMessage(answer, chosen));
    return !answer.degraded;
  }
  stage.choose(undefined);
  stage.connect(sources.show(answer));
  stage.mark(events.match(asked, evidence(answer.results)));
  lightNodes(answer.results);
  const time = Math.max(0.1, seconds).toFixed(1);
  status.textContent = `${counted(answer.results.length, "source")} in ${time} s`;
  return true;
}

/** Says something in place of the sources. */
function tell({ title, text, remedy }: Message) {
  const remedies = {
    again: { label: "Try again", run: search },
    automatic: { label: "Let the server choose", run: chooseAutomatic },
    all: { label: "Show all sources", run: () => setFilter("all") },
  };
  stage.choose(undefined);
  stage.connect([]);
  stage.mark([]);
  sources.tell(title, text, remedy && remedies[remedy]);
  status.textContent = "";
  if (journey) events.match(journey, []);
  lightNodes([]);
}

function chooseAutomatic() {
  approach.value = AUTOMATIC;
  search();
}

// ── Controls ───────────────────────────────────────────────────────────────

function setFilter(next: Filter) {
  filter = next;
  check("filter", next);
  search();
}

/** Checks the choice `value` of a group. */
function check(group: string, value: string) {
  const choice = byId(group).querySelector<HTMLInputElement>(
    `input[value="${value}"]`,
  );
  if (choice) choice.checked = true;
}

byId("filter").append(
  ...Object.entries(FILTERS).map(([value, { name }]) =>
    h(
      "label",
      {},
      h("input", {
        type: "radio",
        name: "filter",
        value,
        checked: value === filter,
        onchange: () => setFilter(value as Filter),
      }),
      h("span", {}, name),
    ),
  ),
);
byId("views").addEventListener("change", (event) => {
  if (!journey) return;
  const { value } = event.target as HTMLInputElement;
  showJourney(switchView(journey, value as View));
  remember();
});
approach.append(
  ...Object.entries(APPROACHES).map(([value, name]) =>
    h("option", { value }, name),
  ),
);
approach.addEventListener("change", () => search());
byId("compare").addEventListener("click", () => showBenchmark(inUse));
byId("back").addEventListener("click", () => {
  leave();
  history.pushState(null, "", location.pathname);
});

// A presenter steps through the journey with the arrow keys or a clicker.
document.addEventListener("keydown", (event) => {
  // the arrow keys also move through a choice, a clicker sends page up and down
  const users = event.key.startsWith("Arrow") ? "input, audio, " : "";
  const isBusy =
    event.target instanceof Element &&
    event.target.closest(`${users}select, dialog`);
  const isShortcut = event.ctrlKey || event.metaKey || event.altKey;
  if (!journey || isBusy || isShortcut) return;
  const steps = { ArrowLeft: -1, PageUp: -1, ArrowRight: 1, PageDown: 1 };
  const step = steps[event.key as keyof typeof steps];
  if (step === undefined) return;
  event.preventDefault();
  stage.step(step);
});

/** Opens what the address names. */
function openAddress() {
  const address = new URLSearchParams(location.search);
  const id = address.get("patient");
  const place = { view: address.get("view"), event: address.get("event") };
  if (id) open(id, place, false);
  else if (journey) leave();
}
window.addEventListener("popstate", openAddress);
listenForFiles(openFile);

listPatients().then(
  (patients) => {
    start.show(patients);
    openAddress();
  },
  (error) => refuse(error, "The patients"),
);
