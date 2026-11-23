import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/docs/source";

// The docs search box asks this route. The index is built from the pages in content/docs, nothing else.
export const { GET } = createFromSource(source, {
  language: "english",
});
