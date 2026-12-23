// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  function create({ hostParent, joinParent, enabled }) {
    if (!enabled) return { host: () => "", join: () => "" };
    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "Optional room password";
    const label = document.createElement("label");
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    label.append(toggle, document.createTextNode(" Require a password to join"));
    const host = document.createElement("input");
    host.type = "password";
    host.autocomplete = "new-password";
    host.minLength = 8;
    host.maxLength = 128;
    host.hidden = true;
    host.disabled = true;
    host.setAttribute("aria-label", "New room password (8-128 characters)");
    toggle.addEventListener("change", () => { host.hidden = !toggle.checked; host.disabled = !toggle.checked; host.required = toggle.checked; });
    const note = document.createElement("p");
    note.textContent = "8-128 characters. Share separately; passwords are not included in invite links.";
    fieldset.append(legend, label, host, note);
    hostParent.append(fieldset);
    const guestLabel = document.createElement("label");
    guestLabel.textContent = "Room password (if set by host)";
    const guest = document.createElement("input");
    guest.type = "password";
    guest.autocomplete = "off";
    guest.maxLength = 128;
    guestLabel.append(guest);
    joinParent.append(guestLabel);
    return {
      host() {
        if (!toggle.checked) return "";
        if (host.value.length < 8 || host.value.length > 128) throw new Error("Use a room password of 8-128 characters.");
        return host.value;
      },
      join: () => guest.value
    };
  }
  window.RoomPasswords = { create };
})();
