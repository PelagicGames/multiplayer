// Copyright (C) 2026 Pelagic Games
// Public relay (signaling) service used by game pages opened with ?relay.
// Set to the HTTPS origin of the deployed service, without a trailing slash,
// for example "https://my-relay.azurewebsites.net". Empty disables relay mode.
window.RelayConfig = Object.freeze({
  url: "https://pelagic-games-relay-server-b7d8cqcwe5ekhwcf.ukwest-01.azurewebsites.net",
});
