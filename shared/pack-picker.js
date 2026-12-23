// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  function picker({ parent, game, label, session, canEdit, changed, onError }) {
    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = label;
    const mode = document.createElement("select");
    mode.setAttribute("aria-label", legend.textContent);
    for (const [value, label] of [["builtin", "Built-in"], ["file", "Custom: Transfer file"], ["url", "Custom: File URL"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      mode.append(option);
    }
    const files = document.createElement("input");
    files.type = "file";
    files.multiple = true;
    files.accept = ".json,.png,.jpg,.jpeg,.webp";
    files.setAttribute("aria-label", "JSON config and its image files");
    const url = document.createElement("input");
    url.type = "url";
    url.placeholder = "https://example.com/my-pack.json";
    url.setAttribute("aria-label", "Public HTTPS config URL");
    const load = document.createElement("button");
    load.type = "button";
    load.textContent = "Load selected content";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const progress = document.createElement("p");
    progress.setAttribute("role", "status");
    const main = parent.closest("main");
    main.insertBefore(progress, main.children[1]);
    const help = document.createElement("p");
    help.textContent = "Transfer file: select one JSON and all its images together. File URL: public HTTPS with CORS enabled. Images: PNG/JPEG/WebP, 4 MiB each, 16 MiB total.";
    const template = document.createElement("a");
    template.href = "./custom-template.json";
    template.download = `${game}-template.json`;
    template.textContent = "Download template";
    const guide = document.createElement("a");
    guide.href = "../shared/CUSTOM-CONTENT.md";
    guide.textContent = "Instructions and local validator";
    fieldset.append(legend, mode, files, url, load, status, help, template, document.createTextNode(" | "), guide);
    parent.append(fieldset);
    let working = false, previousMode = "builtin";
    function render() {
      fieldset.disabled = working || session.busy || !canEdit();
      files.hidden = mode.value !== "file";
      url.hidden = mode.value !== "url";
      status.textContent = `${session.status}${session.pack && mode.value === "builtin" ? " (custom content loaded)" : ""}`;
      progress.hidden = !session.busy;
      progress.textContent = session.status;
    }
    mode.addEventListener("change", render);
    load.addEventListener("click", async () => {
      if (working || !canEdit()) return;
      working = true;
      render();
      try {
        const pack = mode.value === "builtin" ? null : mode.value === "url"
          ? await window.ContentPacks.fromUrl(url.value, game) : await window.ContentPacks.fromFiles(files.files, game);
        if (!canEdit()) throw new Error("Content can only change in your lobby.");
        await session.select(pack);
        previousMode = mode.value;
        changed();
      } catch (error) { mode.value = previousMode; onError(error); }
      finally { working = false; render(); }
    });
    render();
    return { render, fieldset };
  }
  window.PackPicker = { create: picker };
})();
