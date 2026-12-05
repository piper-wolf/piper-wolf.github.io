import { expect, test } from "./helpers/browser";
import AxeBuilder from "@axe-core/playwright";
import { readingSources } from "../src/data/reading-sources";

test("missing pages return an accessible 404 with working recovery links", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const response = await page.goto("/a-page-that-does-not-exist/");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await page.getByRole("link", { name: "Browse pigeon photos" }).click();
  await expect(page).toHaveURL("/pigeons/");
});

test("sitemap pages, internal links, fragments, images, and metadata are valid", async ({ page, request }) => {
  test.setTimeout(120_000);
  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.ok()).toBeTruthy();
  const urls = [...(await sitemap.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => new URL(match[1]));
  expect(urls.length).toBeGreaterThan(2);
  expect(urls.map((url) => url.pathname)).not.toContain("/reading/");
  const robots = await request.get("/robots.txt");
  expect(await robots.text()).toContain("Sitemap: https://piper-wolf.com/sitemap.xml");
  const pages = new Map<string, string[]>();
  const links: URL[] = [];
  const assets = new Set<string>();
  await page.goto("/");
  for (const url of urls) {
    expect(url.origin).toBe("https://piper-wolf.com");
    const response = await request.get(url.pathname);
    expect(response.status(), url.pathname).toBe(200);
    const result = await page.evaluate((html) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      return {
        headings: doc.querySelectorAll("h1").length,
        title: doc.title,
        canonical: doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
        pigeonCaption: doc.querySelector("main article header > p")?.textContent,
        pigeonAlt: doc.querySelector<HTMLImageElement>("main article img")?.alt,
        description: doc.querySelector('meta[name="description"]')?.getAttribute("content"),
        structuredData: [...doc.querySelectorAll('script[type="application/ld+json"]')].map((script) => JSON.parse(script.textContent!)),
        ids: [...doc.querySelectorAll("[id]")].map((element) => element.id),
        links: [...doc.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")!),
        assets: [...doc.querySelectorAll('img[src], link[rel="stylesheet"], link[rel="icon"]')].map((element) => element.getAttribute("src") ?? element.getAttribute("href")!),
        missingAlt: doc.querySelectorAll('img:not([alt]), img[alt=""]').length,
      };
    }, await response.text());
    expect(result.headings).toBe(1);
    if (url.pathname === "/") {
      expect(result.title).toBe("Seattle Pigeon Photography — Piper Wolf");
    } else if (/^\/pigeons\/\d+\/$/.test(url.pathname)) {
      expect(result.title).toMatch(/^Seattle pigeons: .+ — Pigeon no\. \d+ — Piper Wolf$/);
      expect(result.description, url.pathname).toBe(result.pigeonCaption ?? result.pigeonAlt);
    }
    expect(result.canonical).toBe(url.href);
    expect(result.description).toBeTruthy();
    expect(result.structuredData.length).toBeGreaterThan(0);
    expect(result.missingAlt).toBe(0);
    expect(new Set(result.ids).size).toBe(result.ids.length);
    pages.set(url.pathname, result.ids);
    links.push(...result.links.map((link) => new URL(link, url)).filter((link) => link.origin === url.origin));
    for (const asset of result.assets) assets.add(new URL(asset, url).pathname);
  }
  for (const link of links) {
    if (link.pathname === "/pigeons/rss.xml") {
      expect((await request.get(link.pathname)).status()).toBe(200);
      continue;
    }
    expect(pages.has(link.pathname), link.href).toBeTruthy();
    if (link.hash) expect(pages.get(link.pathname), link.href).toContain(decodeURIComponent(link.hash.slice(1)));
  }
  for (const asset of assets) expect((await request.get(asset)).status(), asset).toBe(200);
});

test("reading loads lazily and keeps read and saved articles across visits", async ({ page }) => {
  const source = readingSources.find((entry) => entry.id === "anthropic-engineering")!;
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  let failFeed = false;
  let showLatest = true;
  await page.route(source.feed, (route) => route.fulfill({
    status: failFeed ? 503 : 200,
    headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/rss+xml" },
    body: `<?xml version="1.0"?><rss version="2.0"><channel>
      <title>Engineering</title><link>https://www.anthropic.com/engineering</link><description>Updates</description>
      <item><title>Earlier post</title><link>https://www.anthropic.com/engineering/earlier</link>
        <pubDate>Mon, 23 Nov 2026 12:00:00 GMT</pubDate></item>
      ${showLatest ? `<item><title>Latest post</title><link>https://www.anthropic.com/engineering/latest</link>
        <pubDate>Wed, 25 Nov 2026 12:00:00 GMT</pubDate>
        <description><![CDATA[<p>A feed excerpt with <a href="./related">a related post</a>.</p><iframe src="https://example.com"></iframe>]]></description>
      </item>` : ""}
    </channel></rss>`,
  }));

  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/");
  expect(requests).not.toContain(source.feed);
  expect(requests.some((url) => /\/_astro\/reading[.-]/i.test(url))).toBeFalsy();

  await page.goto("/reading/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reading");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  const structuredData = await page.locator('script[type="application/ld+json"]').textContent();
  expect(JSON.parse(structuredData!)).toMatchObject({ "@type": "WebPage", url: "https://piper-wolf.com/reading/" });
  await expect(page.getByRole("status")).toHaveText("2 articles");
  expect(requests).toContain(source.feed);
  expect(requests.some((url) => /\/_astro\/reading[.-]/i.test(url))).toBeTruthy();
  const articles = page.getByRole("list", { name: "Articles" });
  await expect(articles.getByRole("button").first()).toContainText("Latest post");
  await page.getByLabel("Sort").selectOption("oldest");
  await expect(articles.getByRole("button").first()).toContainText("Earlier post");
  await page.getByRole("searchbox", { name: "Search titles" }).fill("latest");
  await expect(articles.getByRole("button")).toHaveCount(1);
  await articles.getByRole("button", { name: /Latest post/ }).click();
  await expect(page.getByRole("heading", { name: "Latest post" })).toBeFocused();
  await expect(page.getByRole("link", { name: "a related post" })).toHaveAttribute("href", "https://www.anthropic.com/engineering/related");
  await expect(page.locator("main iframe")).toHaveCount(0);
  await expect(articles).toBeHidden();
  await page.keyboard.press("s");
  await expect(page.getByRole("button", { name: "Remove from saved" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(articles.getByRole("button").first()).toBeFocused();
  await page.getByRole("searchbox").fill("");
  await articles.getByRole("button", { name: /Earlier post/ }).click();
  await page.keyboard.press("j");
  await expect(page.getByRole("heading", { name: "Latest post" })).toBeFocused();
  await page.keyboard.press("e");
  await expect(page.getByRole("heading", { name: "Earlier post" })).toBeFocused();
  await page.getByRole("button", { name: "Article list" }).click();
  await page.getByLabel("Show").selectOption("all");
  failFeed = true;
  await page.getByRole("button", { name: "Refresh feeds" }).click();
  await expect(page.getByRole("status")).toContainText("Could not load Anthropic Engineering");
  await expect(articles.getByRole("button", { name: /Latest post/ })).toBeVisible();
  failFeed = false;
  await page.reload();
  await expect(page.getByLabel("Show")).toHaveValue("all");
  await expect(page.getByLabel("Sort")).toHaveValue("oldest");
  await page.getByLabel("Show").selectOption("unread");
  await expect(articles.getByRole("button")).toHaveCount(1);
  await expect(articles).toContainText("Earlier post");
  showLatest = false;
  await page.getByRole("button", { name: "Refresh feeds" }).click();
  await expect(page.getByRole("button", { name: "Refresh feeds" })).toBeEnabled();
  await page.getByLabel("Show").selectOption("saved");
  await articles.getByRole("button", { name: /Latest post/ }).click();
  await expect(page.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await page.getByRole("button", { name: "Remove from saved" }).click();
  await expect(page.getByRole("status")).toHaveText("No saved articles here yet.");

  const customFeed = "https://example.org/feed.json";
  await page.route(customFeed, (route) => route.fulfill({
    contentType: "application/feed+json",
    headers: { "Access-Control-Allow-Origin": "*" },
    json: { version: "https://jsonfeed.org/version/1.1", title: "Personal", items: [{ id: "story", title: "Field notes", content_text: "Today’s story." }] },
  }));
  await page.getByText("Feed sources", { exact: true }).click();
  await page.getByLabel("Feed URL").fill(customFeed);
  await page.getByLabel("Name (optional)").fill("Personal");
  await page.getByRole("button", { name: "Add feed" }).click();
  await expect(page.getByRole("alert")).toHaveText("Added Personal.");
  await page.reload();
  await page.getByLabel("Show").selectOption("unread");
  await page.getByRole("combobox", { name: "Source", exact: true }).selectOption({ label: "Personal" });
  await expect(articles.getByRole("button")).toHaveText(/Field notes/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await articles.getByRole("button").click();
  await expect(page.getByRole("heading", { name: "Field notes" })).toBeVisible();
  await expect(articles).toBeVisible();
  await page.getByText("Feed sources", { exact: true }).click();
  await page.getByRole("button", { name: "Remove Personal" }).click();
  await expect(articles.getByRole("button", { name: /Field notes/ })).toHaveCount(0);
});

test("pigeon RSS includes every post with photos and can be discovered", async ({ page, request }) => {
  await page.goto("/pigeons/");
  const feedPath = "/pigeons/rss.xml";
  await expect(page.getByRole("link", { name: "Subscribe via RSS" })).toHaveAttribute("href", feedPath);
  await expect(page.locator('link[rel="alternate"][type="application/rss+xml"]')).toHaveAttribute("href", `https://piper-wolf.com${feedPath}`);
  const posts = await page.locator("article").evaluateAll((articles) => articles.map((article) => ({
    title: article.querySelector("h2")!.textContent!.trim(),
    date: article.querySelector("time")!.dateTime,
    caption: article.querySelector("p")?.textContent,
    alt: article.querySelector("img")!.alt,
    link: new URL(article.querySelector("h2 a")!.getAttribute("href")!, "https://piper-wolf.com").href,
  })));
  const response = await request.get(feedPath);
  expect(response.status()).toBe(200);
  const feed = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    return {
      error: doc.querySelector("parsererror")?.textContent,
      items: [...doc.querySelectorAll("item")].map((item) => {
        const content = item.getElementsByTagNameNS("http://purl.org/rss/1.0/modules/content/", "encoded")[0]?.textContent ?? "";
        const html = new DOMParser().parseFromString(content, "text/html");
        return {
          title: item.querySelector("title")?.textContent,
          date: new Date(item.querySelector("pubDate")!.textContent!).toISOString().slice(0, 10),
          description: item.querySelector("description")?.textContent,
          alt: html.querySelector("img")?.alt,
          link: item.querySelector("link")?.textContent,
          image: html.querySelector("img")?.getAttribute("src"),
          contentCaption: html.querySelector("p + p")?.textContent,
        };
      }),
    };
  }, await response.text());
  expect(feed.error).toBeUndefined();
  expect(feed.items.map(({ image, ...post }) => post)).toEqual(
    posts.map(({ caption, ...post }) => ({ ...post, description: caption ?? post.alt, contentCaption: caption })),
  );
  for (const item of feed.items) {
    const image = new URL(item.image!);
    expect(image.origin).toBe("https://piper-wolf.com");
    expect((await request.get(image.pathname)).status()).toBe(200);
  }
});

test("photos without EXIF retain their post date and omit photography details", async ({ page }) => {
  await page.goto("/pigeons/015/");
  const details = page.getByRole("region", { name: "Behind the photograph" });
  await expect(details).toHaveCount(0);
  await expect(page.locator('time[datetime="2026-09-06"]')).toHaveText("September 6, 2026");
  const data = await page.locator('script[type="application/ld+json"]').allTextContents();
  expect(data.some(value => {
    const parsed = JSON.parse(value);
    return parsed.datePublished === "2026-09-06" && parsed.dateCreated === undefined;
  })).toBeTruthy();
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("photos and navigation work through the full browsing flow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator('.pigeon-perch')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.pigeon-visitor').first()).toHaveCSS('visibility', 'hidden');
    const latest = page.getByRole("link", { name: /^View pigeon no\./ });
    const detailPath = await latest.getAttribute("href");
    await latest.click();
    await expect(page).toHaveURL(detailPath!);
    await expect(page.locator("main img")).toBeVisible();
    await page.getByRole("link", { name: "All pigeons" }).click();
    expect(new URL(page.url()).hash).toBeTruthy();
    for (const photo of await page.locator("main img").all()) {
      await photo.scrollIntoViewIfNeeded();
      await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBeTruthy();
    }
    await page.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL("/");
  });
});

test("existing pigeon URLs retain their original publication dates", async ({ request }) => {
  const originals = {
    "001": "2026-05-14", "002": "2026-07-21", "003": "2026-08-01",
    "004": "2026-08-06", "005": "2026-08-07", "006": "2026-08-11",
    "007": "2026-08-13", "008": "2026-08-17", "026": "2026-09-20",
  };
  for (const [number, date] of Object.entries(originals)) {
    const response = await request.get(`/pigeons/${number}/`);
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain(`datetime="${date}"`);
  }
});
