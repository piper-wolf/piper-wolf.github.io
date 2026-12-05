import DOMPurify from "dompurify";
import { parseFeed } from "feedsmith";
import type { ReadingSource } from "../data/reading-sources";

export interface ReadingEntry {
  id: string;
  source: string;
  title: string;
  url?: string;
  date?: string;
  content?: string;
  plainText?: boolean;
}

function webUrl(value: string | undefined, base: string): string | undefined {
  if (!value?.trim()) return;
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

function entry(
  source: ReadingSource,
  fields: Omit<ReadingEntry, "id" | "source" | "title"> & { key?: string; title?: string },
  base = source.feed,
): ReadingEntry {
  const { key, title, url, ...rest } = fields;
  const link = webUrl(url, base);
  return {
    ...rest,
    id: JSON.stringify([source.id, key || link || [title, rest.date, rest.content]]),
    source: source.id,
    title: title?.trim() || "Untitled article",
    url: link,
  };
}

export async function loadFeed(source: ReadingSource): Promise<ReadingEntry[]> {
  const response = await fetch(source.feed, {
    cache: "no-cache",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Feed request returned ${response.status}`);

  const result = parseFeed(await response.text());
  const base = response.url || source.feed;
  switch (result.format) {
    case "rss":
      return (result.feed.items ?? []).map((item) => entry(source, {
        key: item.guid?.value,
        title: item.title,
        url: item.link ?? (item.guid?.isPermaLink !== false ? item.guid?.value : undefined),
        date: item.pubDate ?? item.dc?.dates?.[0],
        content: item.content?.encoded ?? item.description,
      }, webUrl(item.xml?.base, base) ?? base));
    case "rdf":
      return (result.feed.items ?? []).map((item) => entry(source, {
        key: item.rdf?.about,
        title: item.title,
        url: item.link,
        date: item.dc?.dates?.[0],
        content: item.content?.encoded ?? item.description,
      }, webUrl(item.xml?.base, base) ?? base));
    case "atom": {
      const feedBase = webUrl(result.feed.xml?.base, base) ?? base;
      return (result.feed.entries ?? []).map((item) => {
        const content = item.content?.value ? item.content : item.summary;
        const title = item.title;
        return entry(source, {
          key: item.id,
          title: title?.type === "html" || title?.type === "xhtml"
            ? articleBody(title.value, feedBase).textContent ?? undefined
            : title?.value,
          url: item.links?.find((link) => !link.rel || link.rel === "alternate")?.href,
          date: item.published ?? item.updated,
          content: content?.value,
          plainText: !content?.type || content.type === "text" || content.type === "text/plain",
        }, webUrl(item.xml?.base, feedBase) ?? feedBase);
      });
    }
    case "json":
      return (result.feed.items ?? []).map((item) => entry(source, {
        key: item.id,
        title: item.title,
        url: item.url ?? item.external_url,
        date: item.date_published ?? item.date_modified,
        content: item.content_html ?? item.content_text ?? item.summary,
        plainText: item.content_html === undefined,
      }, base));
  }
}

export function articleBody(content: string, base: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(content, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "a", "b", "blockquote", "br", "caption", "code", "dd", "del", "div", "dl", "dt", "em",
      "figcaption", "figure", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre",
      "span", "strong", "sub", "sup", "table", "tbody", "td", "th", "thead", "tr", "ul",
    ],
    ALLOWED_ATTR: ["alt", "colspan", "href", "rowspan", "scope", "src", "title"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  }) ?? document.createDocumentFragment();
  for (const link of fragment.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const url = webUrl(link.getAttribute("href") ?? undefined, base);
    if (url) {
      link.href = url;
      link.rel = "noopener noreferrer";
    } else {
      link.removeAttribute("href");
    }
  }
  for (const image of fragment.querySelectorAll("img")) {
    const url = webUrl(image.getAttribute("src") ?? undefined, base);
    if (url?.startsWith("https:")) {
      image.alt = image.getAttribute("alt") ?? "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.src = url;
    } else {
      image.replaceWith(image.alt);
    }
  }
  return fragment;
}
