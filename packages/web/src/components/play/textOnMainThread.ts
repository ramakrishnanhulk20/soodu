// The game screens' content security policy has no blob: in script-src, so the worker that lays out the signpost
// text cannot start there. This keeps the layout on the main thread; the glyphs still draw on the graphics card.
// @ts-expect-error troika-three-text keeps its types in dist/types but package.json does not point to them
import { configureTextBuilder } from "troika-three-text";

configureTextBuilder({ useWorker: false });
