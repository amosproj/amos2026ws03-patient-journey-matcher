import { byId } from "./page.ts";

/** How long the sources of an event stay before the next one. */
const STAY_MS = 1500;
const PLAY =
  "M8 5.2v13.6a1 1 0 0 0 1.5.9l11-6.8a1 1 0 0 0 0-1.8l-11-6.8a1 1 0 0 0-1.5.9z";
const PAUSE = "M7 5h3.6v14H7zM13.4 5H17v14h-3.6z";

/** Plays a journey event by event, as fast as its sources come. */
export function createPlayer({
  next,
}: {
  /** Goes to the next event, at the start from the last to the first; whether to go on. */
  next: (isStart: boolean) => Promise<boolean>;
}) {
  const button = byId("play");
  /** The run in progress; an older one that still waits has ended. */
  let current: symbol | undefined;

  function dress() {
    button.querySelector("path")?.setAttribute("d", current ? PAUSE : PLAY);
    const text = button.querySelector("span");
    if (text) text.textContent = current ? "Pause" : "Play journey";
  }

  function stop() {
    current = undefined;
    dress();
  }

  async function play() {
    const run = Symbol("run");
    current = run;
    dress();
    let more = await next(true);
    while (more && current === run) {
      await new Promise((resolve) => setTimeout(resolve, STAY_MS));
      if (current === run) more = await next(false);
    }
    if (current === run) stop();
  }

  button.addEventListener("click", () => (current ? stop() : play()));
  // the button stands on the map, where a press would move the ring
  button.addEventListener("pointerdown", (event) => event.stopPropagation());
  dress();
  return {
    stop,
    /** Gets ready for a journey; one with a single event has nothing to play. */
    show(events: number) {
      stop();
      button.hidden = events < 2;
    },
  };
}
