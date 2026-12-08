import type { Metadata } from "next";
import { Sidebar } from "@/components/Sidebar";
import { Topbar } from "@/components/Topbar";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "custody-wallet",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko">
      <body>
        <Providers>
          <div className="shell">
            <Sidebar />
            <div className="main">
              <Topbar />
              <main className="content">{children}</main>
            </div>
          </div>
        </Providers>
      </body>
    </html>
  );
}
