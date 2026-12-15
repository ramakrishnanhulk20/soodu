import Link from "next/link";
import { Mark } from "@/components/hero/Mark";
import { REPO_URL } from "@/lib/links";
import "./footer.css";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="footer-columns">
        <div className="footer-about">
          <div className="footer-brand">
            <Mark size={22} />
            <span className="footer-wordmark face-display">Soodu</span>
          </div>
          <p className="footer-blurb">A treasure hunt where every clue is yours alone. Soodu is Tamil for heat.</p>
        </div>

        <nav className="footer-group" aria-label="Explore">
          <h2 className="footer-label">Explore</h2>
          <ul className="footer-links">
            <li>
              <a className="footer-link" href="#how">
                How it works
              </a>
            </li>
            <li>
              <a className="footer-link" href="#verify">
                Verify
              </a>
            </li>
            <li>
              <Link className="footer-link" href="/hunt" prefetch={false}>
                Check a hunt
              </Link>
            </li>
            <li>
              <Link className="footer-link" href="/round" prefetch={false}>
                Check a round
              </Link>
            </li>
            <li>
              <Link className="footer-link" href="/peek" prefetch={false}>
                Try to peek
              </Link>
            </li>
            <li>
              <Link className="footer-link" href="/docs" prefetch={false}>
                Docs
              </Link>
            </li>
            <li>
              <Link className="footer-link" href="/play" prefetch={false}>
                Play
              </Link>
            </li>
            <li>
              <Link className="footer-link" href="/island" prefetch={false}>
                Play the shared island
              </Link>
            </li>
            <li>
              <a className="footer-link" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                Code on GitHub
              </a>
            </li>
          </ul>
        </nav>

        <div className="footer-group">
          <h2 className="footer-label">Built on</h2>
          <ul className="footer-built">
            <li>Zama FHEVM</li>
            <li>Ethereum Sepolia</li>
            <li>Privy (sign-in and gas)</li>
          </ul>
        </div>
      </div>

      <div className="footer-fine">
        <p>
          This project is not audited, endorsed or operated by Zama. Use at your own risk. Test money only: cUSDT here is a
          Sepolia test token with no value.
        </p>
      </div>
    </footer>
  );
}
