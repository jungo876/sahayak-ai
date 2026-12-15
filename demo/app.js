// Turns the chapter list into a seek bar and highlights the chapter on screen.
// Without JavaScript the video and the text still work.
const video = document.getElementById("video");
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

fetch("/chapters.json").then((r) => (r.ok ? r.json() : [])).then((chapters) => {
  const items = chapters.map(({ id, t }) => {
    const li = document.querySelector(`li[data-id="${id}"]`);
    const title = li.querySelector("h2");
    const button = document.createElement("button");
    const time = document.createElement("time");
    button.type = "button";
    time.textContent = clock(t);
    button.append(time, title.textContent);
    button.addEventListener("click", () => {
      video.currentTime = t + 0.05;
      video.play().catch(() => {});
      if (video.getBoundingClientRect().top < 0) video.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    title.replaceChildren(button);
    return { li, t };
  });
  const mark = () => {
    const now = video.paused && video.currentTime === 0 ? undefined : items.findLast((c) => c.t <= video.currentTime + 0.05);
    for (const c of items) {
      if (c === now) c.li.setAttribute("aria-current", "true");
      else c.li.removeAttribute("aria-current");
    }
  };
  for (const event of ["timeupdate", "seeked", "play"]) video.addEventListener(event, mark);
});
