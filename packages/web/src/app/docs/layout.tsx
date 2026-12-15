import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { Brand, Out } from "@/components/docs/Brand";
import { FreshLinks } from "@/components/docs/FreshLinks";
import { source } from "@/lib/docs/source";
import "./docs.css";

export default function DocsRootLayout({ children }: { children: ReactNode }) {
  return (
    <RootProvider theme={{ forcedTheme: "dark", defaultTheme: "dark", enableSystem: false, hotKey: false }}>
      <FreshLinks className="docs-root flex min-h-screen flex-col">
        <DocsLayout
          tree={source.getPageTree()}
          nav={{ title: Brand, url: "/" }}
          themeSwitch={{ enabled: false }}
          sidebar={{ defaultOpenLevel: 1 }}
          links={[
            { type: "custom", children: <Out href="/play">Play a hunt</Out> },
            { type: "custom", children: <Out href="/island">Play the shared island</Out> },
            { type: "custom", children: <Out href="/hunt">Check a hunt</Out> },
            { type: "custom", children: <Out href="/round">Check a round</Out> },
            { type: "custom", children: <Out href="/peek">Try to peek</Out> },
          ]}
        >
          {children}
        </DocsLayout>
      </FreshLinks>
    </RootProvider>
  );
}
