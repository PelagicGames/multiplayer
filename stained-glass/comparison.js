// Copyright (C) 2026 Pelagic Games
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const renderer = window.StainedGlassRenderer;
  const bank = window.StainedGlassBank;
  window.StainedGlassImages = bank.questions;
  const answerFor = (question) => window.StainedGlassRules.revealAnswer(question, bank.answers);
  let generation = 0;
  const images = bank.questions.map((image) => ({ image, answer: answerFor(image) }))
    .sort((a, b) => a.answer.name.localeCompare(b.answer.name));
  for (const { image, answer } of images) {
    const option = document.createElement("option");
    option.value = image.id;
    option.textContent = answer.name;
    $("image").append(option);
  }
  async function render() {
    const request = ++generation;
    $("error").hidden = true;
    $("comparison-results").hidden = true;
    $("credit").textContent = "";
    $("less-detail").disabled = $("count").selectedIndex === 0;
    $("more-detail").disabled = $("count").selectedIndex === $("count").options.length - 1;
    $("status").textContent = "Rendering all three algorithms...";
    const id = $("image").value, count = Number($("count").value), seed = Number($("seed").value);
    try {
      if (!Number.isSafeInteger(count) || count < 16 || count > 2048
        || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
        throw new Error("Choose 16-2048 panes and an integer seed from 0 to 4294967295.");
      }
      const frames = await renderer.panes(id, count, seed);
      const { image } = await renderer.load(id);
      if (request !== generation) return;
      for (const mode of window.StainedGlass.modes) renderer.draw($(mode), frames[mode]);
      renderer.draw($("original"), image);
      $("comparison-results").hidden = false;
      const entry = answerFor(bank.questions.find((source) => source.id === id));
      $("credit").textContent = `${entry.name} - ${entry.credit}. See image credits for reuse rights.`;
      $("status").textContent = `Level ${$("count").selectedIndex + 1} of 10: ${count} panes, seed ${seed}. All three algorithms are ready.`;
    } catch (cause) {
      console.error("Stained Glass comparison:", cause);
      if (request !== generation) return;
      $("error").hidden = false;
      $("error").textContent = cause.message;
      $("status").textContent = "Comparison could not be rendered.";
    }
  }
  $("compare-form").addEventListener("submit", (event) => { event.preventDefault(); render(); });
  $("image").addEventListener("change", render);
  $("count").addEventListener("change", render);
  $("reroll").addEventListener("click", () => {
    $("seed").value = String(crypto.getRandomValues(new Uint32Array(1))[0]);
    render();
  });
  $("less-detail").addEventListener("click", () => {
    $("count").selectedIndex -= 1;
    render();
  });
  $("more-detail").addEventListener("click", () => {
    $("count").selectedIndex += 1;
    render();
  });
  render();
})();
