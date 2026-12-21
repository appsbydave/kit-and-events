import type { Metadata, Viewport } from "next";
import "@fontsource-variable/lexend";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Kit & Events", template: "%s · Kit & Events" },
  description: "Equipment, kit and event management",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#4e1f4d" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-GB" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
