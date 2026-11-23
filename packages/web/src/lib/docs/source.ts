import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";

const docs = defineDocs({
  dir: "content/docs",
});

/** Every page under content/docs, with the sidebar tree its meta.json files describe. */
export const source = loader({
  baseUrl: "/docs",
  source: docs.toFumadocsSource(),
});
