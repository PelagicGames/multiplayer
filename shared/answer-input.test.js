// Copyright (C) 2026 Pelagic Games
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalize, search, AnswerInput } = require("./answer-input.js");
const items = [
  { id: "a", name: "Mona Lisa", aliases: ["La Gioconda"] },
  { id: "b", name: "The Starry Night", aliases: ["Starry Night"] },
  { id: "c", name: "Earth", aliases: ["Blue Marble"] }
];

test("shared search handles typos, aliases and punctuation without changing records", () => {
  assert.equal(search(items, "Móna-Lsia")[0].item, items[0]);
  assert.equal(search(items, "Gioconda")[0].alias, "La Gioconda");
  assert.equal(search(items, "Blue marbel")[0].item, items[2]);
  assert.deepEqual(search(items, "unrelated long sentence"), []);
  assert.deepEqual(search(items, "   "), []);
  assert.equal(normalize("Trinidad & Tobago"), "trinidad and tobago");
});

test("shortlists are bounded and tie ordering is stable", () => {
  const options = [{ name: "B", aliases: ["x"] }, { name: "A", aliases: ["x"] }];
  assert.equal(search(options, "x", 1)[0].item.name, "A");
});

class Element extends EventTarget {
  constructor(id = "") { super(); this.id = id; this.value = ""; this.attributes = {}; this.children = []; this.hidden = false; this.disabled = false; this.classList = { toggle() {} }; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
}

test("keyboard selection, editing, clearing and disabled pointer choices share one combobox controller", () => {
  const previousDocument = global.document;
  global.document = { createElement: () => new Element() };
  try {
    const input = new Element("query"), list = new Element("results"), selected = [];
    let edits = 0;
    const control = new AnswerInput({ input, list, getItems: () => items,
      onSelect: (item) => selected.push(item), onChange: () => edits++ });
    input.value = "mona lsia";
    input.dispatchEvent(new Event("input"));
    assert.equal(list.hidden, false);
    assert.equal(input.attributes["aria-activedescendant"], "results-option-0");
    const enter = new Event("keydown", { cancelable: true });
    enter.key = "Enter";
    input.dispatchEvent(enter);
    assert.equal(control.selected, items[0]);
    assert.equal(input.value, "Mona Lisa");
    assert.equal(list.hidden, true);
    assert.equal(enter.defaultPrevented, true);
    input.value = "earth";
    input.dispatchEvent(new Event("input"));
    assert.equal(control.selected, null);
    input.disabled = true;
    list.children[0].children[0].dispatchEvent(new Event("click", { cancelable: true }));
    assert.equal(selected.length, 1);
    control.clear();
    assert.equal(input.value, "");
    assert.equal(list.hidden, true);
    assert.equal(edits, 2);
  } finally { global.document = previousDocument; }
});
