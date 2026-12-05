import { readingSources } from "../data/reading-sources";
import { articleBody, loadFeed, type ReadingEntry } from "./reading-feed";

const storageKey = "piper-wolf:reading:v1";
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const sourceById = new Map(readingSources.map((source) => [source.id, source]));

interface ReadingState {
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

function byline(entry: ReadingEntry) {
  const source = sourceById.get(entry.source)?.name ?? entry.source;
  const date = Date.parse(entry.date ?? "");
  return Number.isFinite(date) ? `${source} · ${dateFormat.format(date)}` : source;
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
    const read = new Set(state.read);
    const saved = new Map(state.saved.filter((item) => sourceById.has(item.source)).map((item) => [item.id, item]));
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

    function updateActions(item: ReadingEntry) {
      readButton.textContent = read.has(item.id) ? "Mark unread" : "Mark read";
      saveButton.textContent = saved.has(item.id) ? "Remove from saved" : "Save article";
    }

    function showArticle(item: ReadingEntry) {
      selected = item;
      heading.textContent = item.title;
      article.querySelector(".byline")!.textContent = byline(item);
      const base = sourceById.get(item.source)!.website;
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
      const visible = [...all.values()].filter((item) =>
        (!sourceFilter.value || item.source === sourceFilter.value) &&
        (view.value !== "unread" || !read.has(item.id)) &&
        (view.value !== "saved" || saved.has(item.id)) &&
        item.title.toLocaleLowerCase().includes(search),
      );
      const direction = sort.value === "oldest" ? 1 : -1;
      visible.sort((a, b) => {
        const first = Date.parse(a.date ?? "");
        const second = Date.parse(b.date ?? "");
        if (Number.isNaN(first)) return Number.isNaN(second) ? 0 : 1;
        if (Number.isNaN(second)) return -1;
        return (first - second) * direction;
      });

      const current = selected && all.get(selected.id);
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
        row.querySelector(".entry-meta")!.textContent = byline(item);
        row.querySelector(".entry-title")!.textContent = item.title;
        button.addEventListener("click", () => {
          entries.querySelector('[aria-current="true"]')?.setAttribute("aria-current", "false");
          button.setAttribute("aria-current", "true");
          showArticle(item);
          heading.focus();
        });
        rows.append(row);
      }
      entries.replaceChildren(rows);
      reader.hidden = !visible.length && !selected;
      entries.hidden = !visible.length;

      const count = visible.length === 1 ? "1 article" : `${visible.length} articles`;
      status.textContent = [
        loading ? "Loading feeds…" : visible.length ? count : "No articles to show.",
        failed.length ? `Could not load ${failed.join(", ")}. Try refreshing the feeds.` : "",
        storageUnavailable ? "This browser could not save your changes." : "",
      ].filter(Boolean).join(" ");
    }

    async function refreshFeeds() {
      loading = true;
      failed = [];
      refresh.disabled = true;
      render();
      const results = await Promise.allSettled(readingSources.map(loadFeed));
      results.forEach((result, index) => {
        const source = readingSources[index];
        if (result.status === "fulfilled") feeds.set(source.id, result.value);
        else failed.push(source.name);
      });
      loading = false;
      refresh.disabled = false;
      render();
    }

    readButton.addEventListener("click", () => {
      if (!selected) return;
      const { id } = selected;
      const markRead = !read.has(id);
      if (markRead) read.add(id);
      else read.delete(id);
      updateActions(selected);
      persist((current) => ({
        ...current,
        read: markRead ? [...new Set([...current.read, id])] : current.read.filter((key) => key !== id),
      }));
      render();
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
    controls.addEventListener("input", render);
    refresh.addEventListener("click", refreshFeeds);
    controls.hidden = false;
    void refreshFeeds();
  }
}

customElements.define("site-reading", SiteReading);
