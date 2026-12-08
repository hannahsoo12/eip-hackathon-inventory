import type { Metadata, Viewport } from "next";
import "./globals.css";
import { StoreProvider } from "@/lib/store";
import { SwRegister } from "@/components/SwRegister";

export const metadata: Metadata = {
  title: "MediMove",
  description: "Move IV drip sets between wards before they run out or expire.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0b6e75",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <StoreProvider>
          <div className="shell">{children}</div>
        </StoreProvider>
        <SwRegister />
      </body>
    </html>
  );
}
