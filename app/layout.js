import Link from "next/link";
import "./globals.css";

export const metadata = {
  title: "Mastering studio · Chosen Masters API",
  description: "Master a track, mix WAV stems and download the result using the Chosen Masters API.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <header className="mast">
          <nav className="wrap">
            <Link href="/" className="brand" aria-label="Chosen Masters studio">
              <span className="wordmark" aria-hidden="true" />
              <span className="brandSuffix">API demo</span>
            </Link>
            <Link href="/mastering-docs" className="guide">
              <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Zm0 0v14"/></svg>
              API guide
            </Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
