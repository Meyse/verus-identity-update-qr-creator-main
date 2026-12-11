// Page shell: the view switch (Requests | Credential lab).
// The view is in the URL (#lab), so a reload and Back keep it.
(() => {
  const $ = (id) => document.getElementById(id);
  const views = { requests: $("view-requests"), lab: $("view-lab") };
  if (!views.requests || !views.lab) return;
  const buttons = Array.from(document.querySelectorAll(".views [data-view]"));
  const signer = $("signer");
  // The network badge: the requests use the configured network; the lab runs on testnet only.
  const badge = document.querySelector(".env");
  const badgeText = badge?.textContent;
  const badgeMainnet = badge?.classList.contains("mainnet");

  const viewFromUrl = () => (window.location.hash.startsWith("#lab") ? "lab" : "requests");

  const show = (name) => {
    views.requests.hidden = name !== "requests";
    views.lab.hidden = name !== "lab";
    buttons.forEach((b) => {
      if (b.dataset.view === name) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    // The signing ID belongs to the requests. The lab picks its identities in its own steps.
    if (signer) signer.hidden = name !== "requests";
    document.title = name === "lab" ? "Credential lab · QR creator" : "QR creator";
    if (badge) {
      badge.textContent = name === "lab" ? "Testnet" : badgeText;
      badge.classList.toggle("mainnet", name !== "lab" && badgeMainnet);
    }
    if (!window.labView) return;
    if (name === "lab") window.labView.activate();
    else window.labView.deactivate();
  };

  buttons.forEach((button) => button.addEventListener("click", () => {
    const name = button.dataset.view;
    if (name === viewFromUrl()) return;
    if (name === "lab") {
      window.location.hash = "lab"; // hashchange shows it
    } else {
      window.history.pushState(null, "", window.location.pathname + window.location.search);
      show("requests");
    }
  }));
  window.addEventListener("hashchange", () => show(viewFromUrl()));
  window.addEventListener("popstate", () => show(viewFromUrl()));
  show(viewFromUrl());
})();
