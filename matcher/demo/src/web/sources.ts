import type { MatchResult } from "@matcher/mcp-server/contract";
import { getSource, type Source } from "./api.ts";
import {
  abstractParts,
  fullDate,
  people,
  placeOf,
  sourceLine,
} from "./format.ts";
import { byId, EASE_OUT, h, isStill, shape } from "./page.ts";

/** Why a source fits: terms it shares with one event of the journey. */
export interface Reason {
  terms: string[];
  label: string;
  date: string;
}

const REORDER_MS = 480;
const CHANGE_MS = 280;
const OPEN_MS = 360;

const ICONS = {
  video:
    "M9 7.2v9.6a.8.8 0 0 0 1.2.7l8-4.8a.8.8 0 0 0 0-1.4l-8-4.8A.8.8 0 0 0 9 7.2z",
  podcast_episode:
    "M12 3.5a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3zM5.8 11.2a1 1 0 0 1 2 0 4.2 4.2 0 0 0 8.4 0 1 1 0 0 1 2 0 6.2 6.2 0 0 1-5.2 6.1v2.2a1 1 0 0 1-2 0v-2.2a6.2 6.2 0 0 1-5.2-6.1z",
} as const;

interface Row {
  source: Source;
  item: HTMLElement;
  ring: HTMLElement;
  button: HTMLButtonElement;
  more: HTMLElement;
}

/** The list of matching sources, best first. */
export function createSources({
  onChoose,
  onMove,
  reasonsOf,
}: {
  /** The source that the visitor looks at, if any. */
  onChoose: (source: Source | undefined) => void;
  /** The rings in the list move for so many milliseconds. */
  onMove: (duration: number) => void;
  reasonsOf: (source: Source) => Reason[];
}) {
  const list = byId("list");
  const rows = new Map<string, Row>();
  let opened: Row | undefined;

  function createRow(source: Source): Row {
    const icon = ICONS[source.content_type as keyof typeof ICONS];
    const ring = h(
      "span",
      { class: icon ? "ring filled" : "ring", "aria-hidden": "true" },
      icon &&
        shape("svg", { viewBox: "0 0 24 24" }, shape("path", { d: icon })),
    );
    const more = h("div", { class: "more", inert: true }, h("div"));
    const button = h(
      "button",
      { type: "button", "aria-expanded": "false", onclick: () => toggle(row) },
      source.title,
    );
    const item = h(
      "li",
      {
        class: "source",
        // the row may show a later answer by then
        onpointerenter: () => onChoose(row.source),
        onpointerleave: () => onChoose(opened?.source),
        onfocusin: () => onChoose(row.source),
        onfocusout: () => onChoose(opened?.source),
      },
      ring,
      h(
        "div",
        { class: "head" },
        h("h3", {}, button),
        h("p", {}, sourceLine(source)),
      ),
      source.image_url &&
        h("img", { src: source.image_url, alt: "", loading: "lazy" }),
      more,
    );
    const row = { source, item, ring, button, more };
    return row;
  }

  function toggle(row: Row) {
    const open = opened !== row;
    if (opened) setOpen(opened, false);
    opened = open ? row : undefined;
    if (open) setOpen(row, true);
    onChoose(opened?.source);
    onMove(OPEN_MS + 80);
  }

  function setOpen(row: Row, open: boolean) {
    const box = row.more.firstElementChild;
    if (open && box?.childElementCount === 0) {
      box.append(...details(row.source));
    }
    row.item.classList.toggle("open", open);
    row.button.setAttribute("aria-expanded", String(open));
    row.more.inert = !open;
  }

  function details(source: Source): Node[] {
    const reasons = reasonsOf(source);
    const files = h("div", { class: "files" });
    const link = h(
      "a",
      {
        class: "action",
        href: source.url,
        target: "_blank",
        rel: "noreferrer",
      },
      `Open at ${placeOf(source)}`,
    );
    showFiles(source, files);
    const abstract = abstractParts(source.summary ?? "");
    const { generated } = abstract;
    // episodes often start with their title
    const parts = abstract.parts.filter(({ text }) => text !== source.title);
    return [
      (reasons.length > 0 || source.explanation !== undefined) &&
        h(
          "section",
          {},
          h("h4", {}, "Why it fits"),
          reasons.length > 0 &&
            h(
              "ul",
              { class: "reasons" },
              ...reasons.map(({ terms, label, date }) =>
                h(
                  "li",
                  {},
                  h("b", {}, terms.join(", ")),
                  h("span", {}, `${label}, ${fullDate(date)}`),
                ),
              ),
            ),
          source.explanation !== undefined && h("p", {}, source.explanation),
        ),
      parts.length > 0 &&
        h(
          "section",
          { class: "abstract" },
          h("h4", {}, generated ? "Summary, written by AI" : "Summary"),
          ...parts.map(({ heading, text }) =>
            h("p", {}, heading && h("b", {}, `${heading}. `), text),
          ),
        ),
      h(
        "section",
        { class: "origin" },
        link,
        files,
        source.authors !== undefined &&
          source.authors.length > 0 &&
          h("p", {}, `By ${people(source.authors)}`),
        source.licence !== undefined &&
          h("p", {}, `Licence: ${source.licence}`),
      ),
    ].filter((node): node is HTMLElement => Boolean(node));
  }

  /** Adds the player of an episode and the files of a source once `get_source` has them. */
  async function showFiles(source: Source, box: HTMLElement) {
    const { answer } = await getSource(source.source_id).catch(() => ({
      answer: undefined,
    }));
    if (!answer) return;
    const audio = answer.downloads.find(({ kind }) => kind === "audio");
    const documents = answer.downloads.filter(({ kind }) =>
      ["pdf", "html"].includes(kind),
    );
    box.append(
      ...documents
        .slice(0, 2)
        .map(({ url, kind }) =>
          h(
            "a",
            { href: url, target: "_blank", rel: "noreferrer" },
            kind === "pdf" ? "PDF" : "Full text",
          ),
        ),
    );
    if (audio) {
      box.append(
        h("audio", { controls: true, preload: "none", src: audio.url }),
      );
    }
    onMove(120);
  }

  function clear() {
    rows.clear();
    opened = undefined;
    list.replaceChildren();
  }

  return {
    /** Shows an answer and returns the rings of its sources. */
    show({ results, degraded, degraded_reason }: MatchResult): HTMLElement[] {
      if (opened) setOpen(opened, false);
      opened = undefined;
      const before = new Map(
        [...rows].map(([id, { item }]) => [
          id,
          item.getBoundingClientRect().top,
        ]),
      );
      const next = results.map((source) => {
        const row = rows.get(source.source_id) ?? createRow(source);
        row.source = source;
        // why it fits changes with the event
        row.more.firstElementChild?.replaceChildren();
        return row;
      });
      rows.clear();
      for (const row of next) rows.set(row.source.source_id, row);
      const notice =
        degraded &&
        h("li", { class: "notice" }, degraded_reason ?? "Part of it failed.");
      list.replaceChildren(
        ...(notice ? [notice] : []),
        ...next.map(({ item }) => item),
      );
      list.scrollTop = 0;
      if (!isStill()) {
        next.forEach(({ source, item }, index) => {
          const top = before.get(source.source_id);
          const moved = top && top - item.getBoundingClientRect().top;
          if (moved === undefined) {
            item.animate(
              [{ opacity: 0, transform: "translateX(-10px)" }, { opacity: 1 }],
              {
                duration: before.size > 0 ? CHANGE_MS : REORDER_MS,
                // the first sources come one by one, later ones must not leave a gap
                delay: before.size > 0 ? index * 15 : 160 + index * 45,
                easing: EASE_OUT,
                fill: "backwards",
              },
            );
          } else if (moved !== 0) {
            item.animate(
              [{ transform: `translateY(${moved}px)` }, { transform: "none" }],
              { duration: REORDER_MS, easing: EASE_OUT },
            );
          }
        });
      }
      return next.map(({ ring }) => ring);
    },
    clear,
    /** Says something in place of the sources. */
    tell(
      title: string,
      text: string,
      action?: { label: string; run: () => void },
    ) {
      clear();
      list.replaceChildren(
        h(
          "li",
          { class: "message" },
          h("h3", {}, title),
          h("p", {}, text),
          action &&
            h(
              "button",
              { type: "button", class: "action", onclick: action.run },
              action.label,
            ),
        ),
      );
    },
    all: () => [...rows.values()].map(({ source }) => source),
    /** The place of a source in the list. */
    placeOf: (source: Source) => [...rows.keys()].indexOf(source.source_id),
  };
}
