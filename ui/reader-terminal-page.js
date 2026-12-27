/* Strict citation navigation: a short last page cannot reach the top anchor. */
(() => {
  "use strict";
  const params = new URLSearchParams(location.search);
  if (params.get("strictPage") !== "1" || !/^[a-f0-9]{32}$/.test(params.get("document") || "")) return;
  const viewer = document.getElementById("viewer"), pages = document.getElementById("pages");
  if (!viewer || !pages) return;
  let queued = false;
  const correct = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      queued = false;
      if (typeof state === "undefined" || !state.pdf || !state.numPages) return;
      if (viewer.scrollHeight <= viewer.clientHeight + 2 || viewer.scrollTop <= 0) return;
      if (viewer.scrollHeight - viewer.scrollTop - viewer.clientHeight > 2) return;
      const last = pages.querySelector('.page[data-page="' + state.numPages + '"]');
      if (!last || last.getBoundingClientRect().top >= viewer.getBoundingClientRect().bottom) return;
      state.currentPage = state.numPages;
      document.getElementById("pageInput").value = String(state.numPages);
      const url = new URL(location.href);
      url.searchParams.set("page", String(state.numPages));
      history.replaceState(null, "", url);
    }));
  };
  viewer.addEventListener("scroll", correct, {passive: true});
  new ResizeObserver(correct).observe(pages);
})();
