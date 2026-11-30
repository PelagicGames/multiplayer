// Copyright (C) 2026 Pelagic Games
((root) => {
  "use strict";

  function normalize(value) {
    return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  }

  function editDistance(left, right) {
    const previous = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i += 1) {
      const current = [i];
      for (let j = 1; j <= right.length; j += 1) {
        current[j] = Math.min(current[j - 1] + 1, previous[j] + 1,
          previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1));
      }
      previous.splice(0, previous.length, ...current);
    }
    return previous[right.length];
  }

  function matchScore(candidate, query) {
    if (candidate === query) return 0;
    if (candidate.startsWith(query)) return 10 + (candidate.length - query.length) / 100;
    if (candidate.split(" ").some((word) => word.startsWith(query))) return 20 + (candidate.length - query.length) / 100;
    if (candidate.includes(query)) return 30 + candidate.indexOf(query) / 100;
    const distance = editDistance(candidate, query);
    const allowed = Math.max(1, Math.min(4, Math.floor(query.length * 0.34)));
    return distance <= allowed ? 40 + distance + candidate.length / 100 : null;
  }

  function search(items, input, limit = 7) {
    const query = normalize(input);
    if (!query) return [];
    return items.map((item) => {
      let best = null;
      for (const name of [item.name, ...(item.aliases || [])]) {
        const score = matchScore(normalize(name), query);
        if (score === null || (best && best.score <= score)) continue;
        best = { item, score, alias: normalize(name) === normalize(item.name) ? null : name };
      }
      return best;
    }).filter(Boolean).sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name)).slice(0, limit);
  }

  class AnswerInput {
    constructor({ input, list, getItems, onSelect, onChange }) {
      Object.assign(this, { input, list, getItems, onSelect, onChange });
      this.matches = [];
      this.activeIndex = -1;
      this.selected = null;
      this.blurTimer = null;
      input.setAttribute("role", "combobox");
      input.setAttribute("aria-autocomplete", "list");
      input.setAttribute("aria-controls", list.id);
      input.setAttribute("aria-expanded", "false");
      list.setAttribute("role", "listbox");
      input.addEventListener("input", () => {
        this.selected = null;
        onChange();
        this.matches = search(getItems(), input.value);
        this.activeIndex = this.matches.length ? 0 : -1;
        this.render();
      });
      input.addEventListener("keydown", (event) => {
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && this.matches.length) {
          event.preventDefault();
          this.activeIndex = (this.activeIndex + (event.key === "ArrowDown" ? 1 : -1) + this.matches.length) % this.matches.length;
          this.render();
        } else if (event.key === "Enter" && !list.hidden) {
          event.preventDefault();
          this.select(this.activeIndex);
        } else if (event.key === "Escape") this.hide();
      });
      input.addEventListener("blur", () => {
        clearTimeout(this.blurTimer);
        this.blurTimer = setTimeout(() => this.hide(), 100);
      });
      input.addEventListener("focus", () => clearTimeout(this.blurTimer));
      this.hide();
    }

    hide() {
      this.list.hidden = true;
      this.input.setAttribute("aria-expanded", "false");
      this.input.removeAttribute("aria-activedescendant");
    }

    clear() {
      this.matches = [];
      this.activeIndex = -1;
      this.selected = null;
      this.input.value = "";
      this.list.replaceChildren();
      this.hide();
    }

    render() {
      this.list.replaceChildren();
      this.matches.forEach((match, index) => {
        const item = document.createElement("li");
        item.id = `${this.list.id}-option-${index}`;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(index === this.activeIndex));
        const button = document.createElement("button");
        button.type = "button";
        button.classList.toggle("is-active", index === this.activeIndex);
        const name = document.createElement("strong");
        name.textContent = match.item.name;
        button.append(name);
        if (match.alias) {
          const alias = document.createElement("small");
          alias.textContent = `(${match.alias})`;
          button.append(alias);
        }
        for (const type of ["pointerdown", "pointerup"]) button.addEventListener(type, (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.select(index);
        });
        item.append(button);
        this.list.append(item);
      });
      this.list.hidden = this.matches.length === 0;
      this.input.setAttribute("aria-expanded", String(this.matches.length > 0));
      if (this.activeIndex >= 0) this.input.setAttribute("aria-activedescendant", `${this.list.id}-option-${this.activeIndex}`);
      else this.input.removeAttribute("aria-activedescendant");
    }

    select(index) {
      const match = this.matches[index];
      if (!match || this.input.disabled) return;
      this.selected = match.item;
      this.input.value = match.item.name;
      this.hide();
      this.onSelect(match.item);
    }
  }

  const api = { normalize, editDistance, search, AnswerInput };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AnswerSearch = api;
})(typeof window === "undefined" ? globalThis : window);
