import { readingSources, type ReadingSource } from "../data/reading-sources";
import { articleBody, loadFeed, type ReadingEntry } from "./reading-feed";

const storageKey = "piper-wolf:reading:v1";
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });


interface ReadingState {
  subscriptions?: ReadingSource[];
  view?: string;
  sort?: string;
  read: string[];
  saved: ReadingEntry[];
}

function readState(): ReadingState {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (Array.isArray(value?.read) && Array.isArray(value?.saved)) return value;
  } catch {
    return { read: [], saved: [] };
  }
  return { read: [], saved: [] };
}

class SiteReading extends HTMLElement {
  #initialized = false;

  connectedCallback() {
    if (this.#initialized) return;
    this.#initialized = true;

    const controls = this.querySelector<HTMLElement>(".controls")!;
    const query = this.querySelector<HTMLInputElement>("[name=query]")!;
    const sourceFilter = this.querySelector<HTMLSelectElement>("[name=source]")!;
    const view = this.querySelector<HTMLSelectElement>("[name=view]")!;
    const sort = this.querySelector<HTMLSelectElement>("[name=sort]")!;
    const refresh = this.querySelector<HTMLButtonElement>("[data-refresh]")!;
    const status = this.querySelector<HTMLElement>("[role=status]")!;
    const reader = this.querySelector<HTMLElement>(".reader")!;
    const entries = this.querySelector<HTMLUListElement>(".entries")!;
    const template = this.querySelector<HTMLTemplateElement>("template")!;
    const article = this.querySelector<HTMLElement>(".article")!;
    const heading = article.querySelector<HTMLHeadingElement>("h2")!;
    const original = article.querySelector<HTMLAnchorElement>(".original")!;
    const body = article.querySelector<HTMLElement>(".body")!;
    const readButton = article.querySelector<HTMLButtonElement>("[data-read]")!;
    const saveButton = article.querySelector<HTMLButtonElement>("[data-save]")!;

    const state = readState();
    const sources = this.querySelector(".sources")!;
    const form = sources.querySelector("form")!;
    const message = sources.querySelector("[role=alert]")!;
    const prev = article.querySelector<HTMLButtonElement>("[data-prev]")!;
    const next = article.querySelector<HTMLButtonElement>("[data-next]")!;
    const finish = article.querySelector<HTMLButtonElement>("[data-finish]")!;
    const back = article.querySelector<HTMLButtonElement>("[data-back]")!;
    const sourceById = new Map([...readingSources, ...(state.subscriptions ?? [])].map((source) => [source.id, source]));
    view.value = state.view ?? "unread";
    sort.value = state.sort ?? "newest";
    let visible: ReadingEntry[] = [];
    const read = new Set(state.read);
    const saved = new Map(state.saved.map((item) => [item.id, item]));
    const feeds = new Map<string, ReadingEntry[]>();
    let selected: ReadingEntry | undefined;
    let failed: string[] = [];
    let loading = false;
    let storageUnavailable = false;

    function persist(update: (current: ReadingState) => ReadingState) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(update(readState())));
        storageUnavailable = false;
      } catch {
        storageUnavailable = true;
      }
    }

    function byline(entry: ReadingEntry) {
      const source = sourceById.get(entry.source)?.name ?? entry.source;
      const date = Date.parse(entry.date ?? "");
      return Number.isFinite(date) ? `${source} · ${dateFormat.format(date)}` : source;
    }

    function updateActions(item: ReadingEntry) {
      readButton.textContent = read.has(item.id) ? "Mark unread" : "Mark read";
      saveButton.textContent = saved.has(item.id) ? "Remove from saved" : "Save article";
    }

    function showArticle(item: ReadingEntry) {
      selected = item;
      heading.textContent = item.title;
      article.querySelector(".byline")!.textContent = byline(item);
      const base = sourceById.get(item.source)?.website ?? item.url ?? location.href;
      original.hidden = !item.url;
      if (item.url) original.href = item.url;
      else original.removeAttribute("href");
      if (item.content && !item.plainText) {
        body.replaceChildren(articleBody(item.content, item.url ?? base));
      } else {
        body.textContent = item.content || "This feed doesn’t include article text.";
      }
      updateActions(item);
      article.hidden = false;
    }

    function render() {
      const all = new Map(saved);
      for (const feed of feeds.values()) {
        for (const item of feed) all.set(item.id, item);
      }
      const search = query.value.trim().toLocaleLowerCase();
      const matching = [...all.values()].filter((item) =>
        (!sourceFilter.value || item.source === sourceFilter.value) &&
        item.title.toLocaleLowerCase().includes(search),
      );
      const unread = matching.filter((item) => !read.has(item.id));
      const bookmarks = matching.filter((item) => saved.has(item.id));
      view.options[0].textContent = `Unread (${unread.length})`;
      view.options[1].textContent = `All articles (${matching.length})`;
      view.options[2].textContent = `Saved (${bookmarks.length})`;
      visible = view.value === "unread" ? unread : view.value === "saved" ? bookmarks : matching;
      const direction = sort.value === "oldest" ? 1 : -1;
      visible.sort((a, b) => {
        const first = Date.parse(a.date ?? "");
        const second = Date.parse(b.date ?? "");
        if (Number.isNaN(first)) return Number.isNaN(second) ? 0 : 1;
        if (Number.isNaN(second)) return -1;
        return (first - second) * direction;
      });

      const index = visible.findIndex((item) => item.id === selected?.id);
      const current = visible[index];
      prev.disabled = index <= 0;
      next.disabled = index + 1 >= visible.length;
      if (current && current !== selected) showArticle(current);
      if (!current) {
        selected = undefined;
        article.hidden = true;
        body.replaceChildren();
      }
      const rows = document.createDocumentFragment();
      for (const item of visible) {
        const row = template.content.cloneNode(true) as DocumentFragment;
        const button = row.querySelector("button")!;
        button.dataset.read = String(read.has(item.id));
        button.setAttribute("aria-current", String(selected?.id === item.id));
        row.querySelector(".entry-meta")!.textContent = byline(item) + (saved.has(item.id) ? " · Saved" : "");
        row.querySelector(".entry-title")!.textContent = item.title;
        button.addEventListener("click", () => open(item));
        rows.append(row);
      }
      entries.replaceChildren(rows);
      reader.hidden = !visible.length && !selected;
      entries.hidden = !visible.length;

      const empty = search ? "No titles match your search."
        : view.value === "saved" ? "No saved articles here yet."
        : view.value === "unread" && !failed.length ? "You’re caught up."
        : "No articles to show.";
      const count = visible.length === 1 ? "1 article" : `${visible.length} articles`;
      status.textContent = [
        loading ? "Loading feeds…" : visible.length ? count : empty,
        failed.length ? `Could not load ${failed.join(", ")}. Try refreshing the feeds.` : "",
        storageUnavailable ? "This browser could not save your changes." : "",
      ].filter(Boolean).join(" ");
    }

    function open(item: ReadingEntry) {
      showArticle(item);
      render();
      article.scrollTop = 0;
      heading.focus();
      entries.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }

    function closeArticle() {
      const index = visible.findIndex((item) => item.id === selected?.id);
      selected = undefined;
      render();
      (entries.querySelectorAll("button")[Math.max(0, index)] ?? view).focus();
    }

    function move(offset: number) {
      const item = visible[visible.findIndex((item) => item.id === selected?.id) + offset];
      if (item) open(item);
    }

    async function refreshFeeds() {
      loading = true;
      failed = [];
      refresh.disabled = true;
      render();
      const subscribed = [...sourceById.values()];
      await Promise.all(subscribed.map(async (source) => {
        try {
          const items = await loadFeed(source);
          if (sourceById.get(source.id) === source) feeds.set(source.id, items);
        } catch {
          if (sourceById.get(source.id) === source) failed.push(source.name);
        }
        render();
      }));
      loading = false;
      refresh.disabled = false;
      render();
    }

    function setRead(id: string, markRead: boolean) {
      if (markRead) read.add(id);
      else read.delete(id);
      if (selected) updateActions(selected);
      persist((current) => ({
        ...current,
        read: markRead ? [...new Set([...current.read, id])] : current.read.filter((key) => key !== id),
      }));
    }

    readButton.addEventListener("click", () => {
      if (!selected) return;
      setRead(selected.id, !read.has(selected.id));
      render();
      if (!selected) closeArticle();
    });

    finish.addEventListener("click", () => {
      if (!selected) return;
      const index = visible.findIndex((item) => item.id === selected?.id);
      const following = visible[index + 1] ?? (view.value === "unread" ? visible[0] : undefined);
      setRead(selected.id, true);
      if (following && following.id !== selected.id) open(following);
      else closeArticle();
    });
    back.addEventListener("click", closeArticle);
    next.addEventListener("click", () => move(1));
    prev.addEventListener("click", () => move(-1));
    article.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
      const key = event.key.toLowerCase();
      const action = { j: next, k: prev, s: saveButton, e: finish, escape: back }[key];
      if (action) {
        event.preventDefault();
        action.click();
      }
    });
    saveButton.addEventListener("click", () => {
      if (!selected) return;
      const item = selected;
      const keep = !saved.has(item.id);
      if (keep) saved.set(item.id, item);
      else saved.delete(item.id);
      updateActions(item);
      persist((current) => {
        const remaining = current.saved.filter(({ id }) => id !== item.id);
        return { ...current, saved: keep ? [...remaining, item] : remaining };
      });
      render();
      if (!selected) view.focus();
    });
    controls.addEventListener("input", (event) => {
      if (event.target === view || event.target === sort) {
        persist((current) => ({ ...current, view: view.value, sort: sort.value }));
      }
      render();
    });

    function addSourceControl(source: ReadingSource, personal: boolean) {
      const option = new Option(source.name, source.id);
      sourceFilter.add(option);
      if (!personal) return;
      const row = document.createElement("li");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", "Remove " + source.name);
      row.append(source.name + " ", remove);
      sources.querySelector("ul")!.append(row);
      remove.onclick = () => {
        sourceById.delete(source.id);
        feeds.delete(source.id);
        option.remove();
        row.remove();
        persist((current) => ({ ...current, subscriptions: current.subscriptions?.filter((s) => s.id !== source.id) }));
        render();
        form.querySelector("input")?.focus();
      };
    }
    for (const source of sourceById.values()) addSourceControl(source, !readingSources.some((s) => s.id === source.id));
    form.hidden = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const fields = new FormData(form);
      const button = form.querySelector("button")!;
      if (button.disabled) return;
      const url = new URL(String(fields.get("feed")));
      if (url.protocol !== "https:" || url.username || url.password) {
        message.textContent = "Enter an HTTPS feed URL without credentials.";
        return;
      }
      url.hash = "";
      if ([...sourceById.values()].some((s) => s.feed === url.href)) {
        message.textContent = "You already subscribe to this feed.";
        return;
      }
      const source = { id: url.href, feed: url.href, website: url.origin, name: String(fields.get("name")).trim() || url.hostname };
      button.disabled = true;
      message.textContent = "Checking feed…";
      try {
        const items = await loadFeed(source);
        feeds.set(source.id, items);
        sourceById.set(source.id, source);
        addSourceControl(source, true);
        persist((current) => ({ ...current, subscriptions: [...(current.subscriptions ?? []).filter((s) => s.id !== source.id), source] }));
        form.reset();
        message.textContent = "Added " + source.name + ".";
        render();
      } catch {
        message.textContent = "Could not read this feed. Check the URL and that the host allows cross-origin requests.";
      } finally {
        button.disabled = false;
      }
    };
    refresh.addEventListener("click", refreshFeeds);
    controls.hidden = false;
    void refreshFeeds();
  }
}

customElements.define("site-reading", SiteReading);
