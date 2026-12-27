import type { Metadata, Viewport } from "next";
import { SHOP_BRANDING } from "@/config/shop";
import { AppShell } from "@/components/AppShell";
import { ShopProvider } from "@/components/ShopProvider";
import { ThemeProvider } from "@/components/ThemeProvider";
import { ToastProvider } from "@/components/ToastProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: `${SHOP_BRANDING.name} — Counter Management`,
  description: `${SHOP_BRANDING.name} (${SHOP_BRANDING.subtitle}) staff counter management system`,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

const themeInitScript = `
(function() {
  try {
    var saved = localStorage.getItem('tcc_theme');
    var mode = (saved === 'dark' || saved === 'light')
      ? saved
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', mode);
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="antialiased">
        <ThemeProvider>
          <ToastProvider>
            <ShopProvider>
              <AppShell>{children}</AppShell>
            </ShopProvider>
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
