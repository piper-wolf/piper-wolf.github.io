export interface ReadingSource {
  id: string;
  name: string;
  website: string;
  feed: string;
}

export const readingSources: readonly ReadingSource[] = [
  {
    id: "anthropic-engineering",
    name: "Anthropic Engineering",
    website: "https://www.anthropic.com/engineering",
    // This project generates RSS from the engineering blog: https://github.com/Olshansk/rss-feeds
    feed: "https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_engineering.xml",
  },
];
