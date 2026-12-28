import type { ReactNode } from "react";
import "@fontsource-variable/manrope";
import "@fontsource-variable/dm-sans";
import "@vectorplane/workbench-kit/tokens.css";
import "./site.css";

export const metadata = {
  title: "Squadron · VectorPlane",
  description:
    "Plan engineering missions, follow tasks in 3D and review local evidence alongside your editor and AI assistants.",
  openGraph: {
    title: "Squadron · VectorPlane",
    description:
      "Plan local missions, coordinate tasks and review engineering evidence.",
    images: [
      {
        url: "https://vector-plane.github.io/vp-squadron/media/squadron-banner.webp",
        alt: "Illustrated Squadron workspace",
      },
    ],
  },
  referrer: "no-referrer",
  icons: { icon: "/vp-squadron/media/mark.png" },
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark">
      <body>{children}</body>
    </html>
  );
}
