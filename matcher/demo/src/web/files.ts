import { reasonOf } from "./api.ts";
import { byId, h } from "./page.ts";

/** Lets the visitor choose a file with a button or drop one anywhere on the page. */
export function listenForFiles(onFile: (file: File) => void) {
  const chooser = byId<HTMLInputElement>("file");
  const dropArea = byId("drop");
  for (const button of document.querySelectorAll(".open-file")) {
    button.addEventListener("click", () => {
      byId<HTMLDialogElement>("refused").close();
      chooser.click();
    });
  }
  chooser.addEventListener("change", () => {
    const file = chooser.files?.[0];
    if (file) onFile(file);
    // so that the same file again is a change too
    chooser.value = "";
  });

  const holdsFile = (event: DragEvent) =>
    event.dataTransfer?.types.includes("Files") ?? false;
  document.addEventListener("dragenter", (event) => {
    if (!holdsFile(event)) return;
    // it is about an earlier file, and the drop area would lie behind it
    byId<HTMLDialogElement>("refused").close();
    dropArea.hidden = false;
  });
  document.addEventListener("dragover", (event) => event.preventDefault());
  dropArea.addEventListener("dragleave", () => {
    dropArea.hidden = true;
  });
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    dropArea.hidden = true;
    const file = event.dataTransfer?.files[0];
    if (file) onFile(file);
  });
}

/** Says why something cannot be opened. */
export function refuse(error: unknown, name: string) {
  const reason = reasonOf(error, "It cannot be read.");
  byId("refused-text").replaceChildren(h("b", {}, name), "\n", reason);
  const dialog = byId<HTMLDialogElement>("refused");
  if (!dialog.open) dialog.showModal();
}
