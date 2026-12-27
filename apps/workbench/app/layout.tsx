import type { ReactNode } from "react";
import "@fontsource-variable/manrope";
import "@fontsource-variable/dm-sans";
import "@vectorplane/workbench-kit/tokens.css";
import "./base.css";
export const metadata = {
  title: "Squadron · VectorPlane",
  robots: { index: false, follow: false },
  icons: { icon: "/mark.png" },
  referrer: "no-referrer",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
