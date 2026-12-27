const search = document.querySelector("input");
const links = [...document.querySelectorAll("nav a")];
const pages = links.map((link) => document.getElementById(link.hash.slice(1)));
const index = pages.map((page) => page.textContent.toLowerCase());
search.parentElement.hidden = false;
function filter() {
  const query = search.value.trim().toLowerCase();
  let total = 0;
  index.forEach((text, i) => {
    const match = text.includes(query);
    links[i].hidden = pages[i].hidden = !match;
    if (match) total++;
  });
  document.querySelector("output").textContent = !query
    ? ""
    : total
      ? total + (total === 1 ? " result" : " results")
      : "No matches. Try fewer words.";
}
search.addEventListener("input", filter);
search.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    search.value = "";
    filter();
  }
  if (event.key === "Enter") links.find((link) => !link.hidden)?.click();
});
function mark() {
  const active = links.findIndex((link) => link.hash === location.hash);
  if (active >= 0 && pages[active].hidden) {
    search.value = "";
    filter();
    pages[active].scrollIntoView();
  }
  links.forEach((link, i) => {
    if (i === (active < 0 ? links.findIndex((item) => !item.hidden) : active))
      link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}
window.addEventListener("hashchange", mark);
filter();
mark();
